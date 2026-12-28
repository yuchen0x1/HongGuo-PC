// Android Automotive OS 车载模块（驻车/UX 限制安全门骨架；不含视频播放器实现）。
// 政策/类别/OEM 审核通过前不得发布本模块。源码脚手架，未编译验证。
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.hongguo.automotive"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.hongguo.automotive"
        // Android Automotive OS 从 API 29（Android 10）起；实际最低版本以目标 OEM/商店要求为准。
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-scaffold"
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
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(project(":core"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    // 注意：本模块当前不依赖 Media3 / ExoPlayer —— 在视频类别与 OEM 审核通过前不提供任何播放器实现。
}
