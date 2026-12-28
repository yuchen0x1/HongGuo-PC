// HongGuo Android 系客户端（手机/平板/折叠屏 + Android TV 系 + Android Automotive OS）源码脚手架。
// 本机（Windows，无 Android SDK/Gradle/网络）无法编译，本文件仅作为标准 Gradle 工程入口。
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "hongguo-android"
include(":core", ":app", ":tv", ":automotive")
