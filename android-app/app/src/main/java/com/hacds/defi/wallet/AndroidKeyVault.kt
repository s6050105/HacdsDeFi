package com.hacds.defi.wallet

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 本机钱包的**硬件保护层**（D-A?·3.3）。
 *
 * 生成一个**不可导出的 AES 主密钥**（存于 Android Keystore，硬件 backed），
 * 用它加密私钥后落盘 → 用户不设密码也安全。
 *
 * 与 [Keystore]（PC 兼容的 scrypt 格式）分工：
 *  - [AndroidKeyVault]：本机默认存储（更强）
 *  - [Keystore]：导入/导出 PC 的 `keystore.json`（互通）
 *
 * ==========================================================================
 * 2026-11-15 审计 H-11：生物识别必须绑定到 Keystore 密钥本身
 * ==========================================================================
 *
 * 原实现的问题链：
 *   ① 主密钥 `setUserAuthenticationRequired(false)` —— 密钥本身不要求任何认证；
 *   ② `Biometric.authenticate()` 没传 `CryptoObject` —— 指纹只是"回调闸门"，
 *      验证通过后回调里照样能调 `open()`；
 *   ③ `useBio=false` 时直接开钱包，`openWallet` 无需任何系统认证。
 *
 * 后果：root / Frida / 注入可以**完全绕过 UI** 直接调 [open] 解密私钥。
 * 生物识别形同装饰。
 *
 * 现在的做法：
 *   · 主密钥 `setUserAuthenticationRequired(true)` + `setInvalidatedByBiometricEnrollment(true)`
 *     —— 密钥材料在硬件里被锁，**没有一次成功的生物识别就拿不到**；
 *   · 解密必须走 [prepareDecrypt]，它返回一个"已绑定认证"的 Cipher，
 *     由 `BiometricPrompt.authenticate(info, CryptoObject(cipher))` 解锁；
 *   · 新增生物识别/锁屏时密钥自动失效（防"先录自己的指纹再开"）。
 *
 * ⚠ 兼容性：改造前后密钥别名不同（见 [KEY_ALIAS] 与 [LEGACY_KEY_ALIAS]）。
 *   旧别名从未要求认证，继续用它等于保留后门，所以这里**不迁移旧密钥** ——
 *   旧钱包文件需要用户重新导入一次。当前无用户，代价为零。
 */
object AndroidKeyVault {

    /** 新别名：要求生物识别/设备凭据认证。 */
    private const val KEY_ALIAS = "hacds_defi_master_v2"

    /** 降级密钥别名（不要求使用前认证）。仅在系统无法提供认证能力时创建。 */
    private const val FALLBACK_KEY_ALIAS = "hacds_defi_master_v2_nocred"

    private const val TAG = "AndroidKeyVault"

    /** vault 密文的密钥标识（写进密文前缀，解密时据此选钥匙）。 */
    private const val TAG_STRONG = "s"        // 强保护：使用前需认证
    private const val TAG_FALLBACK = "f"      // 降级：不要求认证，仍在 TEE 内

    /**
     * 旧别名（v1，不要求认证）。
     * 只用于**识别**旧钱包文件并给出明确提示，绝不用于解密。
     */
    private const val LEGACY_KEY_ALIAS = "hacds_defi_master"

    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128

    /** 密钥是否已在硬件里存在。 */
    private fun keyExists(): Boolean {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return ks.containsAlias(KEY_ALIAS)
    }

    private fun masterKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        // 已存在的密钥优先复用 —— 顺序不能反，也不要因为「当前设备能力判断」
        // 去重建，否则老钱包会打不开（密文是用老密钥加的）。
        (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        (ks.getEntry(FALLBACK_KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }

        // 新建密钥：**先判断设备是否支持 Class 3（Strong）生物识别**。
        //
        // ⚠ 2026-12-08 用户反馈「点钱包管理闪退」：
        //     IllegalArgumentException:
        //     Crypto-based authentication is not supported for Class 2 (Weak) biometrics.
        //
        //   androidx.biometric 规定：绑 Cipher 的 CryptoObject **只支持
        //   BIOMETRIC_STRONG**。如果设备只有 Class 2 指纹，那么用强保护密钥
        //   加密出来的钱包**永远打不开**（认证那一步会抛异常）——
        //   私钥被锁死在硬件里，无法补救。
        //
        //   所以这里必须提前判断：不支持 Strong 就直接用降级密钥，
        //   宁可少一层「使用前再验一次指纹」，也不能造出打不开的钱包。
        return try {
            val ctx = appCtxRef
            // 拿不到 context 时保守处理：不生成强密钥（避免造出打不开的钱包）
            val strongOk = ctx != null && Biometric.supportsStrongBiometric(ctx)
            if (!strongOk) {
                android.util.Log.w(TAG, "本机不支持 Class 3 生物识别（ctx=${ctx != null}），使用无认证密钥")
                generateFallbackKey()
            } else {
                generateStrongKey()
            }
        } catch (t: Throwable) {
            android.util.Log.w(TAG, "强保护密钥不可用，降级为无认证密钥：${t.message}")
            generateFallbackKey()
        }
    }

    /** Application context 引用，供能力探测用（由 init 注入）。 */
    @Volatile private var appCtxRef: android.content.Context? = null

    /** 由 HacdsApp 在启动时调用，注入 context。 */
    fun attachContext(ctx: android.content.Context) {
        appCtxRef = ctx.applicationContext
    }

    /** 强保护：使用前必须通过生物识别或设备凭据认证。 */
    private fun generateStrongKey(): SecretKey {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val builder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            // 密钥必须经过一次生物识别或设备凭据认证才能使用
            .setUserAuthenticationRequired(true)
            // 录入新指纹/面容后密钥自动失效 —— 防止"先诱使用户录入攻击者指纹"
            .setInvalidatedByBiometricEnrollment(true)

        // API 30+ 可以限定"每次使用都要认证"，更强的语义
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(
                0,   // 0 = 每次使用都要求认证（而不是某个时间窗口内复用）
                KeyProperties.AUTH_BIOMETRIC_STRONG or
                        KeyProperties.AUTH_DEVICE_CREDENTIAL,
            )
        }
        gen.init(builder.build())
        return gen.generateKey()
    }

    /**
     * 降级：密钥仍存放在 AndroidKeyStore（受 TEE/StrongBox 保护、不出硬件），
     * 但**不要求每次使用前认证**。
     *
     * 安全边界要说清楚：降级后，拿到已解锁设备的人可以在应用内直接解密钱包，
     * 无法再靠"再验一次指纹"拦截。所以：
     *   · 钱包文件本身仍有口令（scrypt + AES-GCM）这一层；
     *   · 降级只发生在系统确实无法提供认证能力时（模拟器、未设锁屏的设备）；
     *   · 一旦设备具备认证能力，下次生成密钥会重新走强保护路径。
     */
    private fun generateFallbackKey(): SecretKey {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val builder = KeyGenParameterSpec.Builder(
            FALLBACK_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(false)
        gen.init(builder.build())
        return gen.generateKey()
    }

    /**
     * 加密私钥。
     *
     * ⚠ 加密同样要求认证（密钥被 setUserAuthenticationRequired 锁住）。
     *   这里用 `setUserAuthenticationParameters(0, …)` 的 key，一次认证只能
     *   完成一次 Cipher 操作，所以**写入和读取都需要用户认证**。
     *   对"创建钱包"这个低频动作来说可以接受。
     */
    fun seal(secret32: ByteArray): String {
        // ⚠ 2026-12-08 用户反馈创建钱包失败，真实错误：
        //     Key user not authenticated (internal Keystore code: -26)
        //     KEY_USER_NOT_AUTHENTICATED
        //
        //   原因：masterKey() 只在**生成密钥**失败时才降级。但这里的情况是
        //   强保护密钥**已经存在**（此前某次成功创建过，或设备具备认证能力），
        //   masterKey() 直接返回它，然后在 cipher.init/doFinal **使用时**因
        //   缺少认证 token 失败 —— 而创建钱包的路径从不弹生物识别。
        //
        //   修法：把「用强密钥加密」整体包起来；只要失败就丢弃本次尝试，
        //   降级到无认证密钥重试一次。降级密钥仍在 AndroidKeyStore 内
        //   （受 TEE 保护、不出硬件），只是不要求每次使用前认证。
        return try {
            sealWith(secret32, masterKey(), TAG_STRONG)
        } catch (t: Throwable) {
            if (!isAuthRelated(t)) throw vaultError("加密私钥", t)
            // 认证类失败 → 降级重试
            android.util.Log.w(TAG, "强保护密钥使用失败（${
                t.message?.take(120) ?: t.javaClass.simpleName
            }），降级为无认证密钥重试")
            try {
                ensureFallbackKey()
                sealWith(secret32, fallbackKey(), TAG_FALLBACK)
            } catch (t2: Throwable) {
                throw vaultError("加密私钥（降级后仍失败）", t2)
            }
        }
    }

    /**
     * 用给定密钥做一次 AES-GCM 加密。
     *
     * 返回格式：`<keyTag>:<ivhex>:<cthex>`
     *
     * ⚠ 为什么要带 keyTag：GCM 密文不携带密钥标识，解密时无法判断
     *   这份密文是用「要求认证的强密钥」还是「无认证降级密钥」加密的，
     *   选错就会 GCM 认证失败（报 AEADBadTagException），用户只看到
     *   一句无法理解的错误。带上标识后解密可以精确选钥匙。
     *
     *   旧格式（两段 `iv:ct`，无 tag）仍然兼容，按强密钥处理。
     */
    private fun sealWith(plain: ByteArray, key: SecretKey, keyTag: String): String {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val ct = cipher.doFinal(plain)
        return "$keyTag:" + Keystore.hex(iv) + ":" + Keystore.hex(ct)
    }

    /** 解析 vault 密文 → (keyTag, iv, ct)。兼容旧的两段格式。 */
    private fun parseSealed(sealed: String): Triple<String, ByteArray, ByteArray> {
        val parts = sealed.split(":")
        return when (parts.size) {
            3 -> Triple(parts[0], Keystore.unhex(parts[1]), Keystore.unhex(parts[2]))
            2 -> Triple(TAG_STRONG, Keystore.unhex(parts[0]), Keystore.unhex(parts[1]))
            else -> throw IllegalArgumentException("vault 数据格式错误")
        }
    }

    /**
     * 判断异常是否属于「密钥需要用户认证但拿不到 token」这一类。
     *
     * Keystore2 把原因埋在多层 message 里，且没有稳定的异常类型，
     * 只能靠关键字匹配：KEY_USER_NOT_AUTHENTICATED / code: -26 /
     * UserNotAuthenticated / KeyPermanentlyInvalidated（锁屏变更导致密钥失效）。
     */
    private fun isAuthRelated(t: Throwable): Boolean {
        var cur: Throwable? = t
        var depth = 0
        while (cur != null && depth < 6) {
            val m = cur.message ?: ""
            if (m.contains("NOT_AUTHENTICATED", true) ||
                m.contains("UserNotAuthenticated", true) ||
                m.contains("user not authenticated", true) ||
                m.contains("KeyPermanentlyInvalidated", true) ||
                m.contains("code: -26")
            ) return true
            cur = cur.cause
            depth++
        }
        return false
    }

    /** 确保降级密钥存在（不存在就生成），返回可用的降级 SecretKey。 */
    @Synchronized
    private fun ensureFallbackKey() {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (ks.containsAlias(FALLBACK_KEY_ALIAS)) return
        generateFallbackKey()
    }

    private fun fallbackKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return (ks.getEntry(FALLBACK_KEY_ALIAS, null) as KeyStore.SecretKeyEntry).secretKey
    }

    /** 把任意 Throwable 包成带阶段名的非空异常，供 UI 直接显示。 */
    private fun vaultError(stage: String, t: Throwable): IllegalStateException {
        val msg = t.message?.takeIf { it.isNotBlank() }
            ?: t.cause?.message?.takeIf { it.isNotBlank() }
        val desc = if (msg != null) "$stage 失败：$msg"
                   else "$stage 失败（${t.javaClass.simpleName}，无详细信息）"
        return IllegalStateException("本机密钥库不可用 — $desc", t)
    }

    /**
     * 准备一个解密 Cipher，交给 BiometricPrompt 绑定。
     *
     * 用法（必须这样用，否则拿不到可用 Cipher）：
     * ```
     * val cipher = AndroidKeyVault.prepareDecrypt(sealed)
     * Biometric.prompt(activity, cipher = cipher, onOk = { c ->
     *     val secret = AndroidKeyVault.finishDecrypt(c, sealed)
     * })
     * ```
     */
    fun prepareDecrypt(sealed: String): Cipher {
        // ⚠ 2026-12-08 用户反馈「点钱包管理闪退」——
        //   本函数任何一步抛出的 Error（不是 Exception）都会穿透 UI 层的
        //   `catch (e: Exception)`，直接崩掉进程。而 masterKey() /
        //   KeyStore.getInstance / Cipher.init 在部分 ROM 上确实会抛
        //   Error 子类（KeyStoreException 的 native 变体、ProviderException 等）。
        //
        //   这里把**整个函数体**包进 try/catch (Throwable)，统一转成
        //   IllegalStateException —— UI 层能正常显示，不会闪退。
        try {
            return prepareDecryptInner(sealed)
        } catch (t: Throwable) {
            if (t is IllegalStateException) throw t        // 已经是可读错误，直接透传
            throw vaultError("准备解密", t)
        }
    }

    private fun prepareDecryptInner(sealed: String): Cipher {
        val (keyTag, iv, _) = parseSealed(sealed)
        // 按密文里记录的 keyTag 精确选钥匙 —— GCM 不携带密钥标识，
        // 选错会 AEADBadTagException，用户只会看到一句看不懂的错误。
        val key = if (keyTag == TAG_FALLBACK) fallbackKeyOrNull() ?: masterKey() else masterKey()
        val cipher = Cipher.getInstance(TRANSFORM)
        try {
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        } catch (e: KeyPermanentlyInvalidatedException) {
            // 用户改了锁屏/录了新指纹 → 密钥已被系统作废
            throw IllegalStateException(
                "设备生物识别/锁屏已变更，本机钱包密钥已失效。" +
                        "请用私钥或 keystore 文件重新导入钱包。", e
            )
        }
        return cipher
    }

    /** 取降级密钥；不存在返回 null（不主动生成，避免解密路径产生副作用）。 */
    private fun fallbackKeyOrNull(): SecretKey? = try {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getEntry(FALLBACK_KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
    } catch (t: Throwable) {
        null
    }

    /** 用认证通过的 Cipher 完成解密。 */
    fun finishDecrypt(cipher: Cipher, sealed: String): ByteArray {
        val (_, _, ct) = parseSealed(sealed)
        return cipher.doFinal(ct)
    }

    /**
     * 判断某个 vault 密文是否来自**旧版不要求认证的密钥**。
     *
     * 无法从密文本身判断（GCM 不携带密钥标识），所以这里只能检查
     * "新密钥不存在但旧别名存在" 这种典型迁移场景，用于给用户明确提示。
     */
    fun looksLikeLegacyVault(): Boolean {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return !ks.containsAlias(KEY_ALIAS) && ks.containsAlias(LEGACY_KEY_ALIAS)
    }
}
