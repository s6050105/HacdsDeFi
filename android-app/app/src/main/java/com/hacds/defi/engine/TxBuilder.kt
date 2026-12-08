package com.hacds.defi.engine

import com.hacds.defi.TxEngine
import com.hacds.defi.core.Fee
import com.hacds.defi.net.NodeApi
import org.json.JSONObject

/**
 * 交易构建 / 签名门面。参数与 CLI / PC 版 `main.js` 完全对齐（共用同一份 Rust 引擎）。
 *
 * 私钥路径：解锁后以 64-hex 明文经 [TxEngine.runWithKey] 传入（进程内，不落盘）。
 * 冷端（D23/D-A5）：不传私钥即可构建「未签名体」。
 */
object TxBuilder {

    data class Built(
        val ok: Boolean,
        val result: EngineResult? = null,
        val error: String? = null,
        val feeUsed: String? = null,
        val feeAuto: Boolean = false,
        val minPurity: Long? = null,
        val rounds: List<Round> = emptyList(),
    )

    data class Round(val i: Int, val fee: String, val size: Int)

    /**
     * 需要注入时间戳的引擎子命令（argv 布局含 `<ts>` 位的）。
     * `sign` / `addr` 没有 ts 位，不能注入。
     *
     * ⚠ 旧代码用常量 `TS0 = "0"` 作占位，注释写「引擎在 ts=0 时会取当前时间」——
     *   这是**错的**：`txbuild.rs` 里是 `a.get(3).map(|s| s.parse().unwrap())`，
     *   `"0".parse() == Ok(0)` 直接得 0，不会回退到 `curtimes()`。
     *   结果所有 Android 交易 timestamp 恒为 0，参数相同的重复操作会撞哈希。
     */
    private val MODES_WITH_TS = setOf(
        "asset", "deploy", "call", "hacd", "redeem-hacd",
        "combo", "combined", "transfer", "redemption",   // ⚠ combo 与 PC 端 TX_MODES_WITH_TS 对齐
    )

    /**
     * 构建并签名一笔交易（带私钥）。
     * [mode] 与 [args] 对齐引擎子命令（不含 argv[0] 占位）。
     */
    /**
     * 上一次用过的时间戳（秒）。引擎的 `-ts` 参数布局是
     * `<mode> <main> <ts> ...`，`a.get(3).parse()` 对 "0" 会成功得到 0，
     * **不会**回退到 curtimes()。所以调用方传的占位 "0" 会让 timestamp 恒为 0，
     * 而交易哈希包含 timestamp（protocol/src/codec/tx.rs:326）：
     * 参数相同的第二笔交易会得到同一哈希，被节点以
     * "already exists in height" 拒绝。
     *
     * PC 端靠 `nextTxTime()` 覆盖这个占位（会主动等到下一秒），
     * Android 无法等（UI 线程），这里改用**单调递增**保证同秒内多笔也不撞。
     */
    private val lastTs = java.util.concurrent.atomic.AtomicLong(0)

    /**
     * 分配一个**单调递增且不超前于当前时间**的时间戳。
     *
     * 硬约束（`chain/src/engine.rs:788`）：
     *   `if tx.timestamp() > curtimes() { return errf!("tx timestamp ... is in the future") }`
     * 所以**绝不能**返回 now+1 —— 会被节点直接拒绝。
     *
     * 旧实现用 `maxOf(now, prev + 1)`，同秒第二笔必然得到 now+1 → 被拒。
     * 这里改为与 PC 的 `nextTxTime()` 一致：本秒已用过就等到下一秒。
     *
     * ⚠ 这是**阻塞**调用（最多等 1 秒）。只能在后台协程里调（本函数确实在
     *   viewModelScope 协程内被调用），不要在 UI 线程直接用。
     */
    /**
     * 与节点的时间偏差（秒）。正值 = 本机比节点快多少。
     *
     * ⚠ 2026-12-08 用户反馈：质押时报 `tx timestamp is in the future`。
     *
     *   节点校验（`chain/src/engine.rs:788`）是**零容忍**的：
     *       if tx.timestamp() > curtimes() { return "timestamp is in the future" }
     *   只要手机时钟比节点快 1 秒，交易就会被拒。实测某用户设备快约 17 分钟。
     *
     *   之前 `nextTs()` 只防「同一秒内重复构建」，默认系统时钟是准的 ——
     *   但手机时钟由用户/NTP 自行设置，快几分钟很常见。
     *
     *   现在：用节点最新区块时间做基准，算出偏差，生成时间戳时扣掉。
     *   拿不到基准时退回本地时钟（行为与之前一致）。
     */
    @Volatile private var clockSkewSec: Long = 0
    @Volatile private var clockSynced: Boolean = false

    /** 记录节点最新块时间，算出本机快/慢多少秒。可重复调用。 */
    fun noteServerTime(serverTs: Long) {
        if (serverTs <= 0) return
        clockSkewSec = (System.currentTimeMillis() / 1000) - serverTs
        clockSynced = true
    }

    fun isClockSynced(): Boolean = clockSynced
    fun clockSkew(): Long = clockSkewSec

    /** 校正后的当前时间（秒）。永远不早于 0。 */
    private fun correctedNowSec(): Long {
        val t = (System.currentTimeMillis() / 1000) - clockSkewSec
        // 兜底：万一 serverTs 异常导致算出负数，退回本机时间
        return if (t > 0) t else System.currentTimeMillis() / 1000
    }

    private fun nextTs(): String {
        var t = correctedNowSec()
        var prev = lastTs.get()
        if (t <= prev) {
            // 本秒已用过 → 等到下一秒（不超前，符合引擎校验）
            // ⚠ 等待用**墙钟**，取值用**校正后**的时间：睡眠是物理时间，
            //   而校正值随墙钟一起前进，两者只是在起点上差了 skew。
            //   这里多留 30ms 缓冲，避免醒来取整秒时正好跨进节点还没到的那一秒。
            val waitMs = (prev + 1) * 1000 - (correctedNowSec() * 1000 + (System.currentTimeMillis() % 1000)) + 30
            if (waitMs > 0) Thread.sleep(waitMs.coerceAtMost(2000))
            t = correctedNowSec()
            // 系统时钟回拨兜底：最多再等 5 秒，仍未前进则用当前值（可能撞哈希，但不会发未来时间戳）
            var i = 0
            while (i < 50 && t <= prev) {
                Thread.sleep(100)
                t = correctedNowSec()
                i++
            }
        }
        lastTs.set(t)
        return t.toString()
    }

    fun build(
        mode: String,
        args: List<String>,
        keyHex: String?,
        label: String = "<wallet>",
        fee: String? = null,
        gasMax: Int? = null,
        ts: String? = null,
    ): Built {
        val argv = mutableListOf("hacds_txbuild", mode)
        // ts 注入：引擎各模式的 argv 布局都是 <mode> <main> <ts> ...。
        // 同一笔逻辑交易的多次 fee 估算轮次必须复用同一个 ts，否则会白白
        // 消耗掉一串秒级时间戳；因此由调用方传入 ts，未传时才新分配。
        // ⚠ 索引换算（2026-10-26 修正，此前是回归）：
        //   argv = ["hacds_txbuild", mode] + args
        //   → argv[2+i] == args[i]
        //   引擎布局：a[1]=mode, a[2]=main, a[3]=ts, a[4]=contract
        //   → 要改 argv[3]（ts），必须改 **args[1]**，不是 args[2]。
        //   旧代码写 fixed[2] 会把 argv[4]（合约地址）覆盖成时间戳 →
        //   引擎 `Address::from_readable(&a[4])` panic "invalid address"，
        //   导致 call / transfer / combo / hacd 全部无法构造交易。
        val effective = if (mode in MODES_WITH_TS && args.size >= 3) {
            val fixed = args.toMutableList()
            fixed[1] = ts ?: nextTs()
            fixed
        } else args
        argv.addAll(effective)
        val envFee = fee
        return try {
            val text = if (!keyHex.isNullOrBlank())
                TxEngine.runWithKey(argv, keyHex, label)
            else
                TxEngine.run(argv)
            val r = EngineOutput.parse(text)
            Built(ok = r.errorMessage == null, result = r, error = r.errorMessage, feeUsed = envFee, feeAuto = false)
        } catch (e: Exception) {
            Built(ok = false, error = e.message ?: e.toString())
        }
    }

    /**
     * 自动估算手续费（D7）：先用默认 fee → 读字节数 → 不足则按所需 fee 重建（通常 1~2 轮）。
     * 引擎侧的 fee 由环境变量 `HACDS_FEE` 控制；Android 无法设子进程 env，故此处通过
     * **argv 无关的进程内设置**——实际上引擎读的是 env，所以这里改为直接多次调用并传入
     * 已含 fee 的参数：见 [buildWithFee] 的说明。
     */
    suspend fun buildWithAutoFee(
        node: String,
        mode: String,
        args: List<String>,
        keyHex: String?,
        label: String = "<wallet>",
        gasMax: Int? = null,
    ): Built {
        val minPurity = NodeApi.minPurity(node)
        var feeStr = Fee.DEFAULT_FEE
        val rounds = mutableListOf<Round>()
        var last: Built? = null
        // 冻结 ts：多轮 fee 估算必须复用同一个时间戳，否则每次重建都会推进
        // 秒级时钟，白白消耗时间戳（PC 端 runTxbuild 的注释也是这么要求的）。
        val frozenTs = if (mode in MODES_WITH_TS && args.size >= 3) nextTs() else null
        for (i in 0 until 6) {
            val b = buildWithFee(mode, args, keyHex, label, feeStr, gasMax, frozenTs)
            last = b
            val r = b.result ?: return Built(false, error = b.error)
            val size = if (r.isSigned) (r.signedTxHex!!.length / 2) else (r.txBytes ?: 0)
            rounds.add(Round(i + 1, feeStr, size))
            if (node.isBlank() || minPurity == null || Fee.isFeeEnough(feeStr, size, minPurity)) {
                return Built(true, r, null, feeStr, true, minPurity, rounds)
            }
            feeStr = Fee.fee232ToHacString(Fee.minFee232(size, minPurity))
        }
        return Built(true, last?.result, null, feeStr, true, minPurity, rounds)
    }

    /**
     * 指定 fee 构建。fee 通过引擎的进程内覆盖机制传入。
     * 注：引擎的 `HACDS_FEE` 是环境变量；Android 侧改由 [EngineBridge] 设置进程内
     * fee 覆盖（不依赖 env），以保证与 PC 行为一致。
     */
    fun buildWithFee(
        mode: String,
        args: List<String>,
        keyHex: String?,
        label: String,
        fee: String?,
        gasMax: Int?,
        ts: String? = null,
    ): Built {
        EngineBridge.setOverrides(fee, gasMax)
        try {
            return build(mode, args, keyHex, label, fee, gasMax, ts)
        } finally {
            EngineBridge.clearOverrides()
        }
    }

    /** 构建未签名体（冷端，D23）：不注入任何密钥。 */
    fun buildUnsigned(mode: String, args: List<String>, fee: String? = null, gasMax: Int? = null): Built {
        EngineBridge.setOverrides(fee, gasMax)
        try {
            return build(mode, args, null, "<unsigned>", fee, gasMax)
        } finally {
            EngineBridge.clearOverrides()
        }
    }

    /**
     * 构建**未签名**的 combo 原子交易（OTC 用，2026-11-18）。
     *
     * 引擎的 combo 模式要求 spec 走文件路径（`combo <main> <ts> <spec.json>`），
     * 所以这里落一个临时文件。**用 try/finally 清理** —— spec 里是交易参数明文，
     * 残留在 cache 目录会泄露（审计 M-8 / A-49）。
     *
     * [spec] 形如 `{ "contract": "...", "actions": [ {...}, ... ] }`。
     */
    fun buildUnsignedCombo(
        cacheDir: java.io.File,
        main: String,
        spec: JSONObject,
        fee: String? = null,
        gasMax: Int = 99,
    ): Built {
        val f = java.io.File(cacheDir, "otc_${System.currentTimeMillis()}.json")
        return try {
            f.writeText(spec.toString())
            buildUnsigned("combo", listOf(main, "0", f.absolutePath), fee, gasMax)
        } catch (e: Exception) {
            Built(ok = false, error = e.message ?: e.toString())
        } finally {
            f.delete()
        }
    }

    /**
     * 这次签名是否「未签齐」。
     *
     * 链上要求 Type-3 交易的签名数 == 签名者数（protocol/src/codec/tx.rs:450
     * `verify_type3_signatures_exact`），**广播时**必须签齐；但 `insert_sign`
     * 只追加不校验，所以中间产物（A 签完、等 B 签）是合法且必需的。
     * 引擎在未签齐时输出 `signed_check = PARTIAL`。
     */
    fun isPartial(b: Built): Boolean =
        b.ok && b.result?.rawText?.contains("PARTIAL") == true

    /** 对给定的未签名体签名（离线机调用）。 */
    fun signRaw(unsignedHex: String, keyHex: String, label: String = "<wallet>"): Built {
        val argv = listOf("hacds_txbuild", "sign", "<key>", unsignedHex)
        return try {
            val text = TxEngine.runWithKey(argv, keyHex, label)
            val r = EngineOutput.parse(text)
            Built(ok = r.errorMessage == null, result = r, error = r.errorMessage)
        } catch (e: Exception) {
            Built(ok = false, error = e.message ?: e.toString())
        }
    }

    /** 由私钥派生地址（走引擎的 addr 模式，避免在 Kotlin 重造 secp256k1）。 */
    fun addressOf(keyHex: String): String? = addressOrThrow(keyHex)

    /**
     * 派生地址；失败时**抛出带原因的异常**，而不是返回 null。
     *
     * ⚠ 2026-12-08 修复：原实现返回 null，上层统一报「无法派生地址」。
     *   这条消息把真正的失败原因完整吞掉了 —— 实际最常见的三种情况是：
     *     ① native 库没加载（APK 缺对应 ABI，或模拟器转译层故障）
     *     ② 引擎 panic（私钥格式不对、内部断言失败）
     *     ③ 输出格式变了，正则匹配不到
     *   用户只看到「无法派生地址」，既无法自查，我们也拿不到线索。
     *   现在把引擎原文带出来，至少能定位到是 ① 还是 ②。
     */
    fun addressOrThrow(keyHex: String): String {
        if (!TxEngine.isLoaded()) {
            val why = TxEngine.loadErrorMessage() ?: "未知原因"
            throw IllegalStateException(
                "交易引擎未加载，无法派生地址（$why）。\n" +
                "常见原因：安装包不含本机 CPU 架构的原生库，" +
                "或模拟器的 ARM 转译层异常。请安装与设备架构匹配的安装包。"
            )
        }
        val text = TxEngine.runWithKey(listOf("hacds_txbuild", "addr"), keyHex)
        val addr = EngineOutput.parseAddress(text)
            ?: throw IllegalStateException(
                "交易引擎未返回地址。引擎输出：\n" + text.take(400)
            )
        return addr
    }

    /** 引擎模式自检（D48 等价物）：校验 .so 已加载且可用。 */
    fun engineSelfCheck(): String = TxEngine.version()
}
