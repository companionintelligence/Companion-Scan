// The MX Ink layer's log: Android's, under the one tag CIMxInk. The layer logs at negotiation, at instance creation,
// for each suggestion, the attach, the first sync and each real profile change, and never per frame.
#ifndef CI_MXINK_LOG_H
#define CI_MXINK_LOG_H

#include <android/log.h>

#define MXINK_LOG(...) __android_log_print(ANDROID_LOG_INFO, "CIMxInk", __VA_ARGS__)
#define MXINK_WARN(...) __android_log_print(ANDROID_LOG_WARN, "CIMxInk", __VA_ARGS__)

#endif  // CI_MXINK_LOG_H
