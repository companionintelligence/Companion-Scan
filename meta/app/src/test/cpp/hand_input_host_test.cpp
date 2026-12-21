// Standalone mock runtime. No headset, Android process or native loader.
// From the repository root on macOS or Linux with a JDK and C++17 compiler:
// sh meta/app/src/test/cpp/run_hand_input_test.sh
#define XR_NO_PROTOTYPES
#include "../../main/cpp/hand_input.cpp"
#include <cassert>
#include <cstring>
static int trackerClosed = 0;
static int spaceClosed = 0;
static int calls = 0;
enum Mode { Inactive, Open, Pinched, System, LostTip, TipsOpen, Between, NoAimSupport, TipsTouching };
static int mode = Inactive;
static XrResult XRAPI_CALL create(XrSession, const XrHandTrackerCreateInfoEXT* info, XrHandTrackerEXT* out) {
    assert(info->hand == XR_HAND_RIGHT_EXT);
    *out = reinterpret_cast<XrHandTrackerEXT>(1);
    return XR_SUCCESS;
}
static XrResult XRAPI_CALL makeSpace(XrSession, const XrReferenceSpaceCreateInfo* info, XrSpace* out) {
    assert(info->referenceSpaceType == XR_REFERENCE_SPACE_TYPE_VIEW);
    *out = reinterpret_cast<XrSpace>(2);
    return XR_SUCCESS;
}
static XrResult XRAPI_CALL closeSpace(XrSpace) { spaceClosed++; return XR_SUCCESS; }
static XrResult XRAPI_CALL closeTracker(XrHandTrackerEXT) { trackerClosed++; return XR_SUCCESS; }
static XrResult XRAPI_CALL readJoints(XrHandTrackerEXT, const XrHandJointsLocateInfoEXT* info, XrHandJointLocationsEXT* out) {
    assert(info->time == 100);
    ++calls;
    out->isActive = mode != Inactive;
    auto* aim = reinterpret_cast<XrHandTrackingAimStateFB*>(out->next);
    if (mode == NoAimSupport && aim) return XR_ERROR_VALIDATION_FAILURE;
    if (mode == TipsTouching) assert(!aim);
    if (mode == Open) aim->status = XR_HAND_TRACKING_AIM_VALID_BIT_FB;
    if (mode == Pinched) aim->status = XR_HAND_TRACKING_AIM_VALID_BIT_FB | XR_HAND_TRACKING_AIM_INDEX_PINCHING_BIT_FB;
    if (mode == System) aim->status = XR_HAND_TRACKING_AIM_SYSTEM_GESTURE_BIT_FB | XR_HAND_TRACKING_AIM_INDEX_PINCHING_BIT_FB;
    auto& thumb = out->jointLocations[XR_HAND_JOINT_THUMB_TIP_EXT];
    auto& index = out->jointLocations[XR_HAND_JOINT_INDEX_TIP_EXT];
    thumb.locationFlags = index.locationFlags = XR_SPACE_LOCATION_POSITION_VALID_BIT | XR_SPACE_LOCATION_POSITION_TRACKED_BIT;
    thumb.pose.position.x = .015f;
    if (mode == LostTip) index.locationFlags = 0;
    if (mode == TipsOpen) thumb.pose.position.x = .05f;
    if (mode == Between) thumb.pose.position.x = .025f;
    return XR_SUCCESS;
}
static XrResult XRAPI_CALL loadProc(XrInstance, const char* name, PFN_xrVoidFunction* proc) {
    if (!strcmp(name, "xrCreateHandTrackerEXT")) *proc = reinterpret_cast<PFN_xrVoidFunction>(create);
    if (!strcmp(name, "xrCreateReferenceSpace")) *proc = reinterpret_cast<PFN_xrVoidFunction>(makeSpace);
    if (!strcmp(name, "xrDestroyHandTrackerEXT")) *proc = reinterpret_cast<PFN_xrVoidFunction>(closeTracker);
    if (!strcmp(name, "xrDestroySpace")) *proc = reinterpret_cast<PFN_xrVoidFunction>(closeSpace);
    if (!strcmp(name, "xrLocateHandJointsEXT")) *proc = reinterpret_cast<PFN_xrVoidFunction>(readJoints);
    return XR_SUCCESS;
}
int main() {
    auto open = Java_com_companionintelligence_scan_quest_HandInput_nativeOpen;
    auto sample = Java_com_companionintelligence_scan_quest_HandInput_nativeIndex;
    auto close = Java_com_companionintelligence_scan_quest_HandInput_nativeClose;
    assert(!open(nullptr, nullptr, 0, 0, 0, true));
    auto handle = open(nullptr, nullptr, 1, 2, reinterpret_cast<jlong>(loadProc), true);
    assert(handle);
    assert(sample(nullptr, nullptr, handle, 0) == kUnavailable && calls == 0);
    int expected[]{kUnavailable, kOpen, kPinch, kSystem, kUnavailable, kOpen, kBetween, kUnavailable, kPinch};
    for (mode = Inactive; mode <= TipsTouching; mode++) assert(sample(nullptr, nullptr, handle, 100) == expected[mode]);
    close(nullptr, nullptr, handle, true);
    assert(trackerClosed == 1 && spaceClosed == 1);
    handle = open(nullptr, nullptr, 4, 5, reinterpret_cast<jlong>(loadProc), true);
    assert(handle);
    close(nullptr, nullptr, handle, false);
    assert(trackerClosed == 1 && spaceClosed == 1);
    return 0;
}
