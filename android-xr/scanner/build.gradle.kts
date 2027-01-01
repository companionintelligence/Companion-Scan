import java.security.MessageDigest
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
        versionCode = 44
        versionName = "0.2.10"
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

// Release notices and the Home Space package must describe the same runtime graph.
configurations.matching { it.name == "releaseRuntimeClasspath" }.configureEach {
    resolutionStrategy.activateDependencyLocking()
}

// Require explicit review of every change to the shipped libraries, including version changes.
// A BOM only aligns dependency versions. It contributes no code to the APK.
abstract class ScannerNotices : DefaultTask() {
    @get:InputFile abstract val lockFile: RegularFileProperty
    @get:InputFile abstract val arTerms: RegularFileProperty
    @get:InputFile abstract val apache: RegularFileProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun generate() {
        val coordinates = lockFile.get().asFile.readLines()
            .filter { it.endsWith("=releaseRuntimeClasspath") }
            .map { it.substringBefore('=') }.filterNot { it.substringBeforeLast(':').endsWith("-bom") }
            .sorted()
        val fingerprint = MessageDigest.getInstance("SHA-256")
            .digest(coordinates.joinToString("\n").toByteArray()).joinToString("") { "%02x".format(it) }
        check(fingerprint == "e98dbec09fc3b114a797d4d89016696af447f74dd64a29c2bd74933a2cddf72d") {
            "The Home Space dependency set changed ($fingerprint). Review the licences and notices before updating ScannerNotices."
        }
        // The Impress binary is Apache-2.0. Only the ARCore SDK declares the additional terms.
        val sdk = coordinates.single { it.startsWith("com.google.ar:core:") }
        val notices = buildString {
            appendLine("Companion Scan for XREAL · Home Space")
            appendLine("Copyright LifeScope INC, DBA Companion Intelligence (https://ci.computer).")
            appendLine("Licensed under the PolyForm Noncommercial License 1.0.0.")
            appendLine("https://polyformproject.org/licenses/noncommercial/1.0.0")
            appendLine()
            appendLine("Third-party software in the Android release runtime")
            appendLine()
            appendLine(sdk)
            appendLine("https://developers.google.com/ar/develop/terms")
            appendLine("https://developers.google.com/terms/")
            appendLine(arTerms.get().asFile.readText().trim())
            appendLine()
            appendLine("Apache License 2.0")
            appendLine("Library coordinates (group, artifact and version)")
            for (entry in coordinates) if (entry != sdk) appendLine(entry)
            appendLine()
            appendLine(apache.get().asFile.readText().trim())
        }
        output.file("THIRD-PARTY-NOTICES.txt").get().asFile.writeText(notices)
    }
}

val scannerNotices = tasks.register<ScannerNotices>("scannerNotices") {
    lockFile.set(layout.projectDirectory.file("gradle.lockfile"))
    arTerms.set(rootProject.layout.projectDirectory.file("../scripts/native/licence-texts/arcore-additional-terms.txt"))
    // Reuse the repository's full Apache 2.0 text without linking any Quest or Meta SDK code.
    apache.set(rootProject.layout.projectDirectory.file("../meta/app/src/main/cpp/third_party/openxr/LICENSE"))
    output.set(layout.buildDirectory.dir("generated/scanNotices"))
}
androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(scannerNotices, ScannerNotices::output)
}
