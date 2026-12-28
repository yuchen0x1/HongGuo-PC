// 根构建脚本：只声明插件版本（apply false），具体模块各自 apply。
// 版本统一在 gradle/libs.versions.toml 中管理。
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.compose) apply false
}
