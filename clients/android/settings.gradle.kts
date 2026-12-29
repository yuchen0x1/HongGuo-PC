// HongGuo Android 系客户端（手机/平板/折叠屏 + Android TV 系 + Android Automotive OS）Gradle 工程入口。
// AGP 插件来自 google()，Kotlin/JUnit 等插件与依赖来自 mavenCentral()；
// 不启用 gradlePluginPortal() 以避免本机网络下该源超时拖慢配置（所需插件标记均在前两个仓库中）。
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
