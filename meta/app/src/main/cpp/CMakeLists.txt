# The MX Ink OpenXR API layer, libci_mxink_layer.so. The APK carries it with its manifest,
# src/main/assets/openxr/1/api_layers/implicit.d/ci_mxink_layer.json, which names this library by its bare file name.
# Gradle builds it (app/build.gradle.kts, externalNativeBuild) with NDK 27.3.13750724 and CMake 3.22.1, static libc++
# (ANDROID_STL=c++_static) and 16 KB pages (ANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES). The parts of mxink/ that make no
# OpenXR runtime call are also compiled on the host by src/test/cpp/run_host_tests.sh.
cmake_minimum_required(VERSION 3.22.1)
project(ci_mxink_layer LANGUAGES CXX)

add_library(ci_mxink_layer SHARED
    mxink/decisions.cpp
    mxink/jni.cpp
    mxink/layer.cpp
    mxink/mirror.cpp
    mxink/snapshot.cpp)

set_target_properties(ci_mxink_layer PROPERTIES
    CXX_STANDARD 17
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
    CXX_VISIBILITY_PRESET hidden
    VISIBILITY_INLINES_HIDDEN ON
    LINK_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/mxink/exports.map)

target_include_directories(ci_mxink_layer PRIVATE third_party/openxr/include)
# The layer reaches OpenXR only through the function pointers the loader gives it, so no prototype is declared that
# could leave an undefined xr* symbol behind.
target_compile_definitions(ci_mxink_layer PRIVATE XR_NO_PROTOTYPES)
target_compile_options(ci_mxink_layer PRIVATE -Wall -Wextra -ffunction-sections -fdata-sections)
# Only the symbols exports.map names leave the library: the negotiation function and the JNI functions.
target_link_options(ci_mxink_layer PRIVATE
    -Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/mxink/exports.map
    -Wl,--exclude-libs,ALL
    -Wl,--gc-sections
    -Wl,--no-undefined)
target_link_libraries(ci_mxink_layer PRIVATE log)

# Independent from the MX Ink API layer. Resolve optional hand-tracking
# functions on the Spatial SDK's existing session without linking a loader.
add_library(ci_hand_input SHARED hand_input.cpp)
set_target_properties(ci_hand_input PROPERTIES CXX_STANDARD 17 CXX_VISIBILITY_PRESET hidden)
target_include_directories(ci_hand_input PRIVATE third_party/openxr/include)
target_compile_definitions(ci_hand_input PRIVATE XR_NO_PROTOTYPES)
target_compile_options(ci_hand_input PRIVATE -Wall -Wextra)
target_link_options(ci_hand_input PRIVATE -Wl,--exclude-libs,ALL -Wl,--no-undefined)
