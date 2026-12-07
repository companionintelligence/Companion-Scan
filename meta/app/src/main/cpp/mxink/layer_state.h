// What the JNI functions (jni.cpp) read from the OpenXR glue (layer.cpp).
#ifndef CI_MXINK_LAYER_STATE_H
#define CI_MXINK_LAYER_STATE_H

#include <cstdint>

namespace ci_mxink {

// The layer's state now, a layout::kState… code. kStateNotNegotiated in a copy of the library the loader never
// negotiated with, which is how a second copy shows itself instead of reading as zeros.
int CurrentState();

// Copies the latest snapshot, layout::kLength floats, into `out`, and returns its sequence number: 0 before the first,
// one more for each snapshot since.
int64_t CopySnapshot(float* out);

}  // namespace ci_mxink

#endif  // CI_MXINK_LAYER_STATE_H
