plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.yuesf.remotecontrol"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.yuesf.remotecontrol"
        // minSdk 25（Android 7.1）：兼容 vivo X9 等老机。所有高版本 API 均已在
        // 代码里做了 SDK_INT 守卫（通知渠道 26、未知来源安装 26、java.time 用
        // SimpleDateFormat 替代），第三方库最低要求都 ≤21。
        minSdk = 25
        targetSdk = 34
        versionCode = 67
        versionName = "1.0.0"

        // 更新检查与下载走自有服务器 /version、/apk，见 UpdateChecker。
        // 信令服务器地址与令牌一律在 App 设置页手动填写，不编译进 APK。
        // 令牌由服务端自动生成（server/data/auth-token），部署后在本机
        // curl http://127.0.0.1:8787/admin/token 取得。APK 里查不到任何密钥。
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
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
        viewBinding = true
        buildConfig = true
    }

    // APK 统一命名 remote-control.apk（用户约定）：本地构建产物和 GitHub Release
    // 的 asset 都用这个名字，应用内更新检查按它找下载地址。
    applicationVariants.all {
        outputs.all {
            (this as com.android.build.gradle.internal.api.BaseVariantOutputImpl).outputFileName =
                "remote-control.apk"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.github.webrtc-sdk:android:125.6422.07")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    testImplementation("junit:junit:4.13.2")
}
