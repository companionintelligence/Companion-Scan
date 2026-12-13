// What Kotlin's MxInkLayer (MxInk.kt) calls. Its System.loadLibrary("ci_mxink_layer") and the OpenXR loader's dlopen of
// the manifest's bare "libci_mxink_layer.so" name the same file in the app's own namespace, so they share one copy of
// the library, and what these return is what the loader's copy saw. If they ever did not, this copy would report
// kStateNotNegotiated rather than a silent empty snapshot.
#include <jni.h>

#include <cstdint>

#include "layer_state.h"
#include "snapshot_layout.h"

// Copies the latest snapshot into `out`, which holds at least MxInkSnapshot.LENGTH floats, and returns its sequence
// number (0 before the first). -1 when `out` is missing or too short.
extern "C" JNIEXPORT jlong JNICALL Java_com_companionintelligence_scan_quest_MxInkLayer_nativeRead(JNIEnv* env,
                                                                                                    jclass /*type*/,
                                                                                                    jfloatArray out) {
  if (env == nullptr || out == nullptr || env->GetArrayLength(out) < ci_mxink::layout::kLength) return -1;
  float snapshot[ci_mxink::layout::kLength];
  const int64_t sequence = ci_mxink::CopySnapshot(snapshot);
  env->SetFloatArrayRegion(out, 0, ci_mxink::layout::kLength, snapshot);
  return static_cast<jlong>(sequence);
}

// The layer's state, a kState… code of snapshot_layout.h (MxInkState in Kotlin).
extern "C" JNIEXPORT jint JNICALL Java_com_companionintelligence_scan_quest_MxInkLayer_nativeState(JNIEnv* /*env*/,
                                                                                                    jclass /*type*/) {
  return static_cast<jint>(ci_mxink::CurrentState());
}
