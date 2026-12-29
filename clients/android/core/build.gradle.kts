// 纯 Kotlin/JVM 核心模块：与 JS 共享核心（src/core/*.mjs）语义一致的模型与规则。
// 不引用任何 Android API，便于 JVM 单元测试与后续跨语言一致性夹具比对。
plugins {
    `java-library`
    alias(libs.plugins.kotlin.jvm)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    // 产出 JVM 17 字节码；不强制要求本机安装 JDK 17，JDK 21 亦可编译（见 README 工具链说明）。
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    testImplementation(libs.junit)
}

tasks.test {
    useJUnit()
}
