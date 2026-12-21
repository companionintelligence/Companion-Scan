// Optional index-pinch signal. The host keeps control of all OpenXR actions,
// reference frames and input routing. No hand positions cross JNI or get logged.
#include <jni.h>
#include <openxr/openxr.h>
#include <new>

namespace {
struct HandInput {
    XrHandTrackerEXT tracker = XR_NULL_HANDLE;
    XrSpace space = XR_NULL_HANDLE;
    PFN_xrLocateHandJointsEXT locate = nullptr;
    PFN_xrDestroyHandTrackerEXT destroyTracker = nullptr;
    PFN_xrDestroySpace destroySpace = nullptr;
    bool requestAim = true;
};

template<class T>
bool load(PFN_xrGetInstanceProcAddr get, XrInstance instance, const char* name, T& out) {
    PFN_xrVoidFunction proc = nullptr;
    if (XR_FAILED(get(instance, name, &proc)) || !proc) return false;
    out = reinterpret_cast<T>(proc);
    return true;
}

// See HandPinch.kt. Hysteresis between 18 and 34 mm avoids multiple taps
// when the runtime supplies tracked tips but no native index pinch bit.
constexpr jint kUnavailable = 0, kOpen = 1, kPinch = 2, kBetween = 3, kSystem = 4;
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_companionintelligence_scan_quest_HandInput_nativeOpen(
        JNIEnv*, jobject, jlong instance, jlong session, jlong loader, jboolean right) {
    if (!instance || !session || !loader) return 0;
    const auto xr = reinterpret_cast<XrInstance>(instance);
    const auto active = reinterpret_cast<XrSession>(session);
    const auto get = reinterpret_cast<PFN_xrGetInstanceProcAddr>(loader);
    HandInput h;
    PFN_xrCreateHandTrackerEXT createTracker = nullptr;
    PFN_xrCreateReferenceSpace createSpace = nullptr;
    if (!load(get, xr, "xrCreateHandTrackerEXT", createTracker) ||
        !load(get, xr, "xrLocateHandJointsEXT", h.locate) ||
        !load(get, xr, "xrDestroyHandTrackerEXT", h.destroyTracker) ||
        !load(get, xr, "xrCreateReferenceSpace", createSpace) ||
        !load(get, xr, "xrDestroySpace", h.destroySpace)) return 0;
    const XrHandTrackerCreateInfoEXT trackerInfo{
        XR_TYPE_HAND_TRACKER_CREATE_INFO_EXT, nullptr,
        right ? XR_HAND_RIGHT_EXT : XR_HAND_LEFT_EXT, XR_HAND_JOINT_SET_DEFAULT_EXT};
    if (XR_FAILED(createTracker(active, &trackerInfo, &h.tracker))) return 0;
    // Only relative tip distances are read, so no independent STAGE transform.
    const XrReferenceSpaceCreateInfo base{
        XR_TYPE_REFERENCE_SPACE_CREATE_INFO, nullptr, XR_REFERENCE_SPACE_TYPE_VIEW,
        {{0.f, 0.f, 0.f, 1.f}, {0.f, 0.f, 0.f}}};
    if (XR_FAILED(createSpace(active, &base, &h.space))) {
        h.destroyTracker(h.tracker);
        return 0;
    }
    auto* owned = new(std::nothrow) HandInput(h);
    if (!owned) {
        h.destroyTracker(h.tracker);
        h.destroySpace(h.space);
    }
    return reinterpret_cast<jlong>(owned);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_companionintelligence_scan_quest_HandInput_nativeIndex(
        JNIEnv*, jobject, jlong handle, jlong time) {
    auto* h = reinterpret_cast<HandInput*>(handle);
    if (!h || time <= 0) return kUnavailable;
    XrHandJointLocationEXT joints[XR_HAND_JOINT_COUNT_EXT]{};
    XrHandTrackingAimStateFB aim{};
    aim.type = XR_TYPE_HAND_TRACKING_AIM_STATE_FB;
    XrHandJointLocationsEXT locations{
        XR_TYPE_HAND_JOINT_LOCATIONS_EXT, h->requestAim ? &aim : nullptr,
        XR_FALSE, XR_HAND_JOINT_COUNT_EXT, joints};
    const XrHandJointsLocateInfoEXT info{XR_TYPE_HAND_JOINTS_LOCATE_INFO_EXT, nullptr, h->space, time};
    const XrResult result = h->locate(h->tracker, &info, &locations);
    if (result == XR_ERROR_VALIDATION_FAILURE || result == XR_ERROR_FUNCTION_UNSUPPORTED)
        h->requestAim = false;
    if (result != XR_SUCCESS || !locations.isActive) return kUnavailable;
    if (aim.status & (XR_HAND_TRACKING_AIM_SYSTEM_GESTURE_BIT_FB |
                      XR_HAND_TRACKING_AIM_MENU_PRESSED_BIT_FB)) return kSystem;
    if (aim.status & XR_HAND_TRACKING_AIM_VALID_BIT_FB)
        return (aim.status & XR_HAND_TRACKING_AIM_INDEX_PINCHING_BIT_FB) ? kPinch : kOpen;
    if (aim.status & XR_HAND_TRACKING_AIM_COMPUTED_BIT_FB) return kUnavailable;
    const auto& thumb = joints[XR_HAND_JOINT_THUMB_TIP_EXT];
    const auto& index = joints[XR_HAND_JOINT_INDEX_TIP_EXT];
    constexpr auto valid = XR_SPACE_LOCATION_POSITION_VALID_BIT | XR_SPACE_LOCATION_POSITION_TRACKED_BIT;
    if ((thumb.locationFlags & index.locationFlags & valid) != valid) return kUnavailable;
    const auto& a = thumb.pose.position;
    const auto& b = index.pose.position;
    const auto dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    const auto d2 = dx*dx + dy*dy + dz*dz;
    if (d2 > .034f * .034f) return kOpen;
    if (d2 > 0 && d2 <= .018f * .018f) return kPinch;
    return kBetween;
}

extern "C" JNIEXPORT void JNICALL
Java_com_companionintelligence_scan_quest_HandInput_nativeClose(
        JNIEnv*, jobject, jlong handle, jboolean sameSession) {
    auto* h = reinterpret_cast<HandInput*>(handle);
    if (!h) return;
    // If the session was already replaced, OpenXR destroyed its children.
    if (sameSession) {
        h->destroyTracker(h->tracker);
        h->destroySpace(h->space);
    }
    delete h;
}
