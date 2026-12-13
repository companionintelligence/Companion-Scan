package com.companionintelligence.scan.quest

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.lang.reflect.Modifier

/**
 * The files that make the MX Ink layer and its Kotlin agree with each other: the layer's manifest, which the OpenXR
 * loader reads from the APK's assets, against the CMake target that builds the library it names; the snapshot's layout
 * in C++ against [MxInkSnapshot], [MxInkProfile] and [MxInkState]; and the library's exports against [MxInkLayer]'s
 * native methods. Gradle runs unit tests from meta/app, so the paths start there.
 */
class MxInkFilesTest {
    private fun read(path: String): String {
        val file = File(path)
        assertTrue("$path is there, from ${File("").absolutePath}", file.isFile)
        return file.readText()
    }

    private val manifest: JsonObject by lazy {
        Json.parseToJsonElement(read("src/main/assets/openxr/1/api_layers/implicit.d/ci_mxink_layer.json")).jsonObject
    }
    private val layer: JsonObject by lazy { assertNotNull(manifest["api_layer"]); manifest.getValue("api_layer").jsonObject }

    private fun JsonObject.text(key: String): String {
        val value = this[key]
        assertTrue("$key is a string: $value", value is JsonPrimitive && value.isString)
        return (value as JsonPrimitive).content
    }

    /** The name the CMake target builds its library under: add_library's, with no OUTPUT_NAME to change it. */
    private fun cmakeTarget(): String {
        val cmake = read("src/main/cpp/CMakeLists.txt")
        assertFalse("the library keeps its target's name", Regex("OUTPUT_NAME|\\bPREFIX\\b|\\bSUFFIX\\b").containsMatchIn(cmake))
        return Regex("""add_library\(\s*(\w+)\s+SHARED""").find(cmake)!!.groupValues[1]
    }

    @Test
    fun theManifestNamesTheLibraryTheCmakeTargetBuildsByItsBareFileName() {
        val target = cmakeTarget()
        assertEquals("ci_mxink_layer", target)
        val path = layer.text("library_path")
        assertEquals("lib$target.so", path)
        // A path with a slash is joined to the app's native library folder and must be a file there, which an APK whose
        // libraries stay in the APK does not give; a bare name goes to dlopen as it is.
        assertFalse(path, '/' in path)
        val loads = Regex("""System\.loadLibrary\("([^"]+)"\)""").findAll(read("src/main/java/com/companionintelligence/scan/quest/MxInk.kt"))
        assertEquals("Kotlin loads the library the loader opens", listOf(target), loads.map { it.groupValues[1] }.toList())
    }

    @Test
    fun theManifestIsAnImplicitLayerThatCanBeDisabledAndNeedsNoVariableToBeEnabled() {
        assertEquals("1.0.0", manifest.text("file_format_version"))
        assertEquals("XR_APILAYER_CI_mxink_stylus", layer.text("name"))
        assertEquals("1.0", layer.text("api_version"))
        assertEquals("1", layer.text("implementation_version"))
        assertTrue(layer.text("description").isNotBlank())
        assertEquals("DISABLE_XR_APILAYER_CI_MXINK_STYLUS", layer.text("disable_environment"))
        // An enable_environment disables the layer unless it is set, and an app cannot set one on Android.
        fun keys(element: JsonElement): List<String> = (element as? JsonObject)?.flatMap { (key, value) -> listOf(key) + keys(value) } ?: emptyList()
        assertFalse(keys(manifest).toString(), "enable_environment" in keys(manifest))
        assertEquals(setOf("file_format_version", "api_layer"), manifest.keys)
        // The loader reads implicit layers from this folder of the APK's assets.
        assertTrue(File("src/main/assets/openxr/1/api_layers/implicit.d").isDirectory)
    }

    @Test
    fun theLayersOwnNameIsTheManifests() {
        val name = Regex("""constexpr char kLayerName\[\] = "([^"]+)";""").find(read("src/main/cpp/mxink/layer.cpp"))!!.groupValues[1]
        assertEquals(layer.text("name"), name)
    }

    @Test
    fun gradleBuildsTheLayerWithTheNdkAndCmakeItNamesStaticLibcxxAndSixteenKilobytePages() {
        val gradle = read("build.gradle.kts")
        assertTrue(gradle, "ndkVersion = \"27.3.13750724\"" in gradle)
        assertTrue(gradle, Regex("""externalNativeBuild \{\s*cmake \{\s*path = file\("src/main/cpp/CMakeLists.txt"\)\s*version = "3.22.1"""").containsMatchIn(gradle))
        assertTrue(gradle, "\"-DANDROID_STL=c++_static\"" in gradle)
        assertTrue(gradle, "\"-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON\"" in gradle)
        assertTrue("arm64 only", Regex("""abiFilters \+= "arm64-v8a"\s*\n""").containsMatchIn(gradle))
        val cmake = read("src/main/cpp/CMakeLists.txt")
        assertTrue(cmake, "cmake_minimum_required(VERSION 3.22.1)" in cmake)
        for (source in Regex("""mxink/\w+\.cpp""").findAll(cmake).map { it.value }) assertTrue(source, File("src/main/cpp/$source").isFile)
        assertTrue(cmake, "--version-script=\${CMAKE_CURRENT_SOURCE_DIR}/mxink/exports.map" in cmake)
        assertTrue(cmake, "CXX_VISIBILITY_PRESET hidden" in cmake)
    }

    @Test
    fun theSnapshotsLayoutInCppIsTheOneKotlinReads() {
        val constants = Regex("""constexpr int k(\w+) = (-?\d+);""").findAll(read("src/main/cpp/mxink/snapshot_layout.h"))
            .associate { it.groupValues[1] to it.groupValues[2].toInt() }
        assertTrue(constants.toString(), constants.size > 40)
        fun upper(name: String) = name.replace(Regex("([a-z0-9])([A-Z])"), "$1_$2").uppercase()
        val states = mutableMapOf<String, Int>()
        val profiles = mutableMapOf<String, Int>()
        val layout = mutableMapOf<String, Int>()
        for ((name, value) in constants) {
            when {
                name.startsWith("State") -> states[upper(name.removePrefix("State"))] = value
                name.startsWith("Profile") && name != "Profile" -> profiles[upper(name.removePrefix("Profile"))] = value
                else -> layout[upper(name)] = value
            }
        }
        assertEquals(states, MxInkState.entries.filter { it != MxInkState.NOT_LOADED && it != MxInkState.UNKNOWN }.associate { it.name to it.code })
        assertEquals(profiles, MxInkProfile.entries.associate { it.name to it.code })
        val kotlin = MxInkSnapshot::class.java.declaredFields
            .filter { Modifier.isStatic(it.modifiers) && it.type == Int::class.javaPrimitiveType }
            .associate { it.name to it.getInt(null) }
        assertEquals(layout, kotlin)
        assertEquals(53, MxInkSnapshot.LENGTH)
        assertTrue("the codes Kotlin adds are not the layer's", MxInkState.NOT_LOADED.code < 0 && MxInkState.UNKNOWN.code < 0)
    }

    @Test
    fun theLibraryExportsTheNegotiationAndTheNativeMethodsMxInkLayerDeclaresAndNothingElse() {
        val map = read("src/main/cpp/mxink/exports.map").replace(Regex("""/\*[\s\S]*?\*/"""), "")
        val global = Regex("""global:([\s\S]*?)local:""").find(map)!!.groupValues[1]
            .split(';').map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        assertTrue(map, Regex("""local:\s*\*;""").containsMatchIn(map))
        val owner = MxInkLayer::class.java
        val natives = owner.declaredMethods.filter { Modifier.isNative(it.modifiers) }
        assertEquals(setOf("nativeRead", "nativeState"), natives.map { it.name }.toSet())
        assertTrue("static, so JNI passes the class", natives.all { Modifier.isStatic(it.modifiers) })
        val jni = natives.map { "Java_${owner.name.replace('.', '_')}_${it.name}" }.toSet()
        assertEquals(jni + "xrNegotiateLoaderApiLayerInterface", global)
        val defined = read("src/main/cpp/mxink/jni.cpp")
        for (name in jni) assertTrue("$name is defined in jni.cpp", Regex("""JNICALL\s+$name\(""").containsMatchIn(defined))
        assertTrue(Regex("""XRAPI_CALL\s+xrNegotiateLoaderApiLayerInterface\(""").containsMatchIn(read("src/main/cpp/mxink/layer.cpp")))
    }
}
