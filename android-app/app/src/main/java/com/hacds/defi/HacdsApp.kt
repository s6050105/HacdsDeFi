package com.hacds.defi

import android.app.Application
import com.hacds.defi.ui.Strings

/**
 * 全局 Application：注入 i18n 的 app context（供非 Composable 场景取词）。
 * 语言落实在 MainActivity.attachBaseContext（见 LocaleHelper）。
 */
class HacdsApp : Application() {
    override fun onCreate() {
        super.onCreate()

        // ⚠ 2026-12-08 用户反馈「点钱包管理闪退」但拿不到日志。
        //   这里装一个兜底处理器：未捕获异常先写进 crash log 文件，
        //   用户可以直接把文件发过来。不吞异常（仍交给系统默认处理，
        //   保证不掩盖真实问题），只是多留一份可读记录。
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, t ->
            try {
                val f = java.io.File(filesDir, "last_crash.txt")
                f.writeText(buildString {
                    append("time: ").append(java.util.Date().toString()).append('\n')
                    append("thread: ").append(thread.name).append('\n')
                    append("type: ").append(t.javaClass.name).append('\n')
                    append("message: ").append(t.message ?: "(null)").append("\n\n")
                    append(android.util.Log.getStackTraceString(t))
                })
                android.util.Log.e("HacdsApp", "崩溃已记录到 ${f.absolutePath}", t)
            } catch (ignored: Throwable) {
                // 记录本身失败不能影响原有处理
            }
            prev?.uncaughtException(thread, t)
        }

        Strings.appContext = this
        // 2026-11-15 审计 M-8 / A-50：把 context 交给 TxEngine，
        // 供它在 loadLibrary 之前校验 .so 哈希。
        TxEngine.attachContext(this)
        // 2026-12-08：KeyVault 需要 context 判断本机是否支持 Class 3 生物识别 ——
        // 不支持时不能生成「要求认证」的强密钥，否则那条钱包永远打不开。
        com.hacds.defi.wallet.AndroidKeyVault.attachContext(this)
        // 冷启动即应用已保存的语言（写进程级 Resources）
        val saved = com.hacds.defi.ui.LocaleHelper.saved(this)
        if (saved.isNotEmpty()) com.hacds.defi.ui.LocaleHelper.applyToResources(this, saved)
    }
}
