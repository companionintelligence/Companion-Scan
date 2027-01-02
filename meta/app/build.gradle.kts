import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.companionintelligence.scan.quest"
    buildFeatures { buildConfig = true }
    compileSdk = 36
    sourceSets["main"].java.srcDir("../../android-local/src")
    if (providers.gradleProperty("scanModesTest").isPresent) {
        buildTypes.getByName("debug").applicationIdSuffix = ".modestest"
    }
    // The MX Ink OpenXR layer (src/main/cpp) is built with this NDK and the CMake version below.
    ndkVersion = "27.3.13750724"

    defaultConfig {
        applicationId = "com.companionintelligence.scan.quest"
        minSdk = 34
        targetSdk = 34
        versionCode = 45
        versionName = "0.2.11"
        // Only public Sentry ingest DSNs may enter the binary. Never accept an auth token or secret DSN.
        val dsn = providers.environmentVariable("SENTRY_DSN").orNull?.trim().orEmpty()
        require(dsn.isEmpty() || Regex("https://[a-fA-F0-9]{32}@o[0-9]+[.]ingest(?:[.][a-z0-9-]+)?[.]sentry[.]io/[1-9][0-9]*").matches(dsn)) {
            "SENTRY_DSN must be an HTTPS Sentry Cloud public project DSN or empty"
        }
        buildConfigField("String", "SENTRY_DSN", "\"$dsn\"")

        // The instrumented tests (src/androidTest) run on a plain Android emulator: meta/emulator-tests.sh.
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Quest 3 and 3S run arm64 only. Without this filter ONNX Runtime would add its armeabi-v7a, x86 and
        // x86_64 libraries to the APK as well. Filtering needs no NDK.
        ndk {
            abiFilters += "arm64-v8a"
        }

        // The layer links libc++ statically and keeps it hidden (src/main/cpp/mxink/exports.map), and its loadable
        // segments are aligned for 16 KB pages, which scripts/native/check-page-size.mjs checks.
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_static", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON")
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The panel's screenshot test (ControlPanelScreensTest) draws the panel with Robolectric, which needs the app's
    // and the Spatial SDK's resources. It writes its PNGs to -PuiScreensDir=<folder>, by default build/outputs/ui-screens.
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                val screens = (findProperty("uiScreensDir") as String?)?.let { file(it) }
                    ?: layout.buildDirectory.dir("outputs/ui-screens").get().asFile
                test.systemProperty("uiScreensDir", screens.absolutePath)
                // The server and headset exercise the same room and camera payload.
                val roomFixture = rootDir.parentFile.resolve("tests/fixtures/quest-room.json")
                test.inputs.file(roomFixture)
                test.systemProperty("questRoomFixture", roomFixture.absolutePath)
                val environments = rootDir.parentFile.resolve("public/simulation/environments.json")
                test.inputs.file(environments)
                test.systemProperty("scanEnvironments", environments.absolutePath)
                val maps = layout.buildDirectory.dir("outputs/test-local-maps").get().asFile
                test.systemProperty("scanMapOutput", maps.absolutePath)
                test.outputs.dir(maps)
                test.outputs.dir(screens)
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

// The libraries in the release APK are locked in app/gradle.lockfile, and the app's third-party
// notices list them from it (scripts/native/third-party-notices.mjs --shell quest). The release
// build uses the versions locked there, and fails when it would take in a library the lockfile
// does not list or leave out one it does, so the notices cannot fall behind the APK. After
// changing a dependency, run here in meta/:
//   ./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks
configurations.matching { it.name == "releaseRuntimeClasspath" }.configureEach {
    resolutionStrategy.activateDependencyLocking()
}

// Resolve the locked AARs before reading their licences, including on a clean release builder.
// The generator also checks the SDK notices in every cached copy and the root npm licence text.
val generateQuestNotices = tasks.register<Exec>("generateQuestNotices") {
    inputs.files(configurations.named("releaseRuntimeClasspath"))
    outputs.dir(rootProject.layout.buildDirectory.dir("third-party-notices"))
    outputs.upToDateWhen { false }
    workingDir(rootDir.parentFile)
    environment("GRADLE_USER_HOME", gradle.gradleUserHomeDir.absolutePath)
    commandLine("node", "scripts/native/third-party-notices.mjs", "--shell", "quest")
}

val legalAssetsDirectory = layout.buildDirectory.dir("generated/questLegalAssets")
val collectQuestLegalAssets = tasks.register<Sync>("collectQuestLegalAssets") {
    from(rootDir.parentFile.resolve("LICENSE")) { rename { "LICENSE.txt" } }
    from(generateQuestNotices) {
        include("THIRD-PARTY-NOTICES.txt", "META-SPATIAL-SDK-NOTICES.html")
    }
    into(legalAssetsDirectory)
}
android.sourceSets.getByName("release").assets.srcDir(legalAssetsDirectory)
tasks.matching { it.name == "preReleaseBuild" }.configureEach { dependsOn(collectQuestLegalAssets) }

dependencies {
    implementation("com.meta.spatial:meta-spatial-sdk:0.15.0")
    implementation("com.meta.spatial:meta-spatial-sdk-toolkit:0.15.0")
    implementation("com.meta.spatial:meta-spatial-sdk-vr:0.15.0")
    implementation("com.meta.spatial:meta-spatial-sdk-splat:0.15.0")
    implementation("com.meta.spatial:meta-spatial-sdk-mruk:0.15.0")

    // Both are already compile dependencies of meta-spatial-sdk 0.15.0 (its POM), declared here because this code
    // calls them directly. OkHttp is at the phone app's version (mobile/android/app/build.gradle): the SDK asks for
    // 4.9.1 with Okio 2.8.0, which have known advisories (CVE-2021-0341 and CVE-2023-3635). The other one is at the
    // SDK's own version.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")

    // The headset reads sign-in QR codes locally from luma only. No Google Play services required.
    implementation("com.google.zxing:core:3.5.3")

    // On-device detection uses the bundled NanoDet model (vision/OnnxVisionModel.kt).
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.21.0")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("com.squareup.okhttp3:okhttp-tls:4.12.0")

    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("junit:junit:4.13.2")
    // Newer than androidx.test 1.7 asks for.
    androidTestImplementation("androidx.annotation:annotation:1.8.1")
    androidTestImplementation("androidx.tracing:tracing:1.2.0")
    androidTestImplementation("androidx.lifecycle:lifecycle-common:2.6.2")
}
