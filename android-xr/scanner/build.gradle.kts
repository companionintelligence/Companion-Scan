import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.companionintelligence.scan.aura"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.companionintelligence.scan.aura"
        minSdk = 34
        targetSdk = 36
        versionCode = 43
        versionName = "0.2.9"
        ndk { abiFilters += "arm64-v8a" }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets.getByName("main").res.srcDir("../probe/src/main/res")
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    // Share the tested sensor implementations, without packaging the timed diagnostic activity.
    sourceSets.getByName("main").kotlin.apply {
        srcDir("../probe/src/main/java")
        exclude("**/ProbeActivity.kt")
    }
}

dependencies {
    implementation(project(":quest-shared"))
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.xr.runtime:runtime:1.0.0")
    implementation("androidx.xr.scenecore:scenecore:1.0.0")
    implementation("androidx.xr.arcore:arcore:1.0.0")
    implementation("androidx.activity:activity-ktx:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")
    testImplementation("junit:junit:4.13.2")
}
