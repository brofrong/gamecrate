import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// Версия одна на все системы — в Cargo.toml. Сам Tauri берёт её для Android только из
// tauri.conf.json, а без неё ставит всем сборкам код 1, и обновление не отличить от старой версии.
val appVersion = providers
    .fileContents(layout.projectDirectory.file("../../../Cargo.toml")).asText.get()
    .let { Regex("""(?m)^version = "(\d+)\.(\d+)\.(\d+)"""").find(it) }
    ?.destructured?.toList()
    ?: error("в Cargo.toml нет версии вида X.Y.Z")

// Постоянный ключ: с другой подписью Android не поставит обновление поверх. Ключ — в Bitwarden
// («GameCrate Android signing key») и секретах GitHub; без переменных release-APK не подписан.
val keystoreFile = providers.environmentVariable("ANDROID_KEYSTORE_FILE").orNull

android {
    compileSdk = 37
    namespace = "ru.brofrong.gamecrate"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "ru.brofrong.gamecrate"
        minSdk = 26
        targetSdk = 37
        versionCode = appVersion.fold(0) { code, part -> code * 1000 + part.toInt() }
        versionName = appVersion.joinToString(".")
    }
    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = file(keystoreFile)
                storePassword = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").get()
                keyAlias = "gamecrate"
                keyPassword = storePassword
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
