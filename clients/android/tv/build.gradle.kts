// Android TV / Google TV / Fire TV 客户端模块（10 英尺界面，Compose for TV + Media3）。源码脚手架，未编译验证。
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

val hongguoApiBase: String = (providers.gradleProperty("hongguoApiBase").orNull ?: "https://hongguo.example.invalid")
    .trim()
    .trimEnd('/')

android {
    namespace = "com.hongguo.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.hongguo.tv"
        // Android TV 8.0 (API 26) 起；Fire TV 为 Android 分支，最低版本以实际上架设备为准。
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-scaffold"
        buildConfigField("String", "HONGGUO_API_BASE", "\"$hongguoApiBase\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
        // androidx.tv:tv-material 1.0.0-alpha10 的组件标注为实验性，需显式 opt-in 才能编译。
        freeCompilerArgs += listOf(
            "-opt-in=androidx.tv.material3.ExperimentalTvMaterial3Api",
            "-opt-in=androidx.tv.foundation.ExperimentalTvFoundationApi",
        )
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(project(":core"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.foundation)

    // Compose for TV：10 英尺组件与 TvLazyRow/TvLazyColumn（不使用手机底部导航）
    implementation(libs.androidx.tv.foundation)
    implementation(libs.androidx.tv.material)

    implementation(libs.androidx.media3.exoplayer)
    implementation(libs.androidx.media3.ui)
}
