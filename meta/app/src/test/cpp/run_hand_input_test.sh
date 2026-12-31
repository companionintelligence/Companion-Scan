#!/bin/sh
# From the repository root on macOS, Linux or Windows (Git Bash) with a JDK and C++17 compiler:
# sh meta/app/src/test/cpp/run_hand_input_test.sh
# Set JAVA_HOME or CXX to choose an alternate JDK or compiler.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
case "$(uname -s)" in
    Darwin)
        platform=darwin
        : "${JAVA_HOME:=$(/usr/libexec/java_home)}"
        ;;
    Linux)
        platform=linux
        : "${JAVA_HOME:=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}"
        ;;
    MINGW*|MSYS*)
        platform=win32
        : "${JAVA_HOME:=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}"
        ;;
    *)
        echo 'This native test supports macOS, Linux and Git Bash on Windows.' >&2
        exit 1
        ;;
esac
if [ ! -f "$JAVA_HOME/include/jni.h" ]; then
    echo 'Set JAVA_HOME to a JDK with JNI headers.' >&2
    exit 1
fi
out=$(mktemp -d "${TMPDIR:-/tmp}/scan-hand-input.XXXXXX")
trap 'rm -rf "$out"' EXIT  # a Windows linker leaves files of its own beside the test
"${CXX:-c++}" -std=c++17 -Wall -Wextra -Werror \
    -I"$here/../../main/cpp/third_party/openxr/include" \
    -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$platform" \
    "$here/hand_input_host_test.cpp" -o "$out/test"
"$out/test"
echo 'OpenXR hand input mock passed.'
