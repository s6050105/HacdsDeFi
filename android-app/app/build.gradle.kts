import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.hacds.defi"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.hacds.defi"
        minSdk = 24
        targetSdk = 36
        // v0.2.0（2026-11-11）：UI 与网页端统一（7 页签 + 深蓝色板）、
        //   HACD 单笔 200 颗批量存取、移除 #3000 已取消的管理员操作。
        // v0.2.1：加流动性改为**双向**配平（改 hacds 侧也能反算 HAC 侧）；
        //   输入框标签从 "atoms" 改为 "个"（#3000 是 decimal 0）。
        // v0.2.2（2026-11-12 审计）：密码框全部掩码（keystore 口令、口令钱包
        //   passphrase）；默认节点改为 HTTPS 域名，不再硬编码运维 IP。
        // v0.4.0（2026-12-19）：以 PC 端 0.4.8 UI 为基准重构整体界面
        //   （侧滑抽屉三组 11 项导航 / 顶栏地址复制 / 交易历史表格+详情 / 资产/协议页）。
        // versionCode 必须递增才能覆盖安装。
        versionCode = 13
        versionName = "0.4.0"

        // 只保留 arm64-v8a（D-A4）：正式分发。模拟器为 x86_64，构建时通过 -Pabi=x86_64 覆盖。
        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    // 允许命令行覆盖 ABI（本机模拟器为 x86_64，仅用于开发测试）
    if (project.hasProperty("abi")) {
        defaultConfig.ndk.abiFilters.clear()
        defaultConfig.ndk.abiFilters.add(project.property("abi") as String)
    }

    signingConfigs {
        // 发布签名（D-A6：APK 直接分发）。口令来源优先级：
        //   1) 仓库外/未入库的 keystore.properties（推荐）
        //   2) 环境变量 HACDS_KS_PASS / HACDS_KEY_ALIAS
        // 仓库内**不含**任何口令。见 tools/gen_keystore.py 与 README。
        val ksPropsFile = rootProject.file("keystore.properties")
        val props = Properties()
        if (ksPropsFile.exists()) FileInputStream(ksPropsFile).use { props.load(it) }
        val ksPass: String? = props.getProperty("storePassword") ?: System.getenv("HACDS_KS_PASS")
        val ksAlias: String = props.getProperty("keyAlias") ?: System.getenv("HACDS_KEY_ALIAS") ?: "hacds"

        // ⚠ 2026-11-15 审计 H-1：签名私钥库**必须**放在项目树之外。
        //
        //   原来路径硬编码成 `keystore/hacds-release.jks`，而
        //   `sync_to_release.sh` 的白名单含整个 `android-app/` 目录 ——
        //   只要有人把 android-app 加进同步白名单，私钥就进公开仓库了。
        //   （实测：目前未泄露，本地全历史与远端都没有。）
        //
        //   现在按优先级取：
        //     ① HACDS_KEYSTORE 环境变量（推荐，CI/本地构建都走这个）
        //     ② keystore.properties 里的 storeFile
        //     ③ 回退到旧的树内路径（仅为兼容，会打印警告）
        val envKs = System.getenv("HACDS_KEYSTORE")
        val propKs = props.getProperty("storeFile")
        val ksFile: File = when {
            !envKs.isNullOrBlank() -> File(envKs)
            !propKs.isNullOrBlank() -> File(propKs)
            else -> rootProject.file("keystore/hacds-release.jks").also {
                logger.warn(
                    "⚠ 使用树内签名密钥（${it}）。建议移到项目树外并用 " +
                    "HACDS_KEYSTORE 环境变量指定 —— 见审计 H-1。"
                )
            }
        }

        create("release") {
            storeFile = ksFile
            storePassword = ksPass
            keyAlias = ksAlias
            keyPassword = ksPass
            // 同时启用 v1/v2/v3：v1 兼容 Android 7 等老设备，v2/v3 更安全
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            // 2026-11-15 审计 M-8 / A-51：开启 R8 混淆 + 资源收缩。
            // 原实现 isMinifyEnabled=false，release 包完整暴露类名与字符串，
            // 逆向成本极低。规则见 proguard-rules.pro。
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.03")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.8.4")

    // 网络：节点 / 预言机 / 索引器 HTTP
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // 二维码（分片方案，D-A3）：生成用 zxing core，扫描用 zxing-android-embedded
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    implementation("androidx.fragment:fragment-ktx:1.8.5")

    // 生物识别（可选解锁，D-A5/D-A12）
    implementation("androidx.biometric:biometric:1.1.0")

    // 注：曾引入 androidx.security:security-crypto（alpha）作为 EncryptedSharedPreferences 兼容层，
    // 但代码实际未使用（钱包加密由 Keystore.kt 自实现 scrypt+AES-GCM）。2026-10-22 审计移除该未用依赖。

    debugImplementation("androidx.compose.ui:ui-tooling")

    // 纯算法单测（Sha3 / Scrypt / DiamondScore / Fee / Units）——与 PC 端向量交叉验证
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
