// The MX Ink layer's snapshot as Kotlin reads it: one float array, filled by WriteSnapshot (snapshot.cpp) and copied
// out by MxInkLayer.read through JNI (jni.cpp), laid out by the constants below. The layer's state codes, which
// MxInkLayer.state reads, are here too. Kotlin mirrors every constant in MxInk.kt (MxInkSnapshot, MxInkProfile and
// MxInkState), and MxInkFilesTest reads this file and checks that the two agree, so change both together.
#ifndef CI_MXINK_SNAPSHOT_LAYOUT_H
#define CI_MXINK_SNAPSHOT_LAYOUT_H

namespace ci_mxink {
namespace layout {

// 1 while the layer's own action set is synced each frame; 0 before its first sync, and for the rest of the session
// once a sync with it failed.
constexpr int kOwnActionsSynced = 0;

// Where each hand's block starts.
constexpr int kLeftHand = 1;
constexpr int kRightHand = 27;

// Within a hand's block.
constexpr int kProfile = 0;          // a kProfile… code: the runtime's real answer for this hand
constexpr int kAnsweredAsTouch = 1;  // 1 while Spatial SDK is given the mirrored Touch profile for it instead
constexpr int kActive = 2;           // 1 when the layer's own actions read active for this hand
constexpr int kTipForce = 3;         // 0 to 1
constexpr int kMiddleForce = 4;      // 0 to 1
constexpr int kFrontClick = 5;       // 0 or 1, as are the four after it
constexpr int kFrontDoubleTap = 6;
constexpr int kBackClick = 7;
constexpr int kBackDoubleTap = 8;
constexpr int kDocked = 9;           // kept from the dock's reading true until the stylus is active out of it
constexpr int kTipInAim = 10;        // a pose: the tip in the aim pose's space
constexpr int kTipInGrip = 18;       // a pose: the tip in the grip pose's space
constexpr int kHandLength = 26;

// Within a pose: 1 when its position and orientation are both valid, then the position in metres and the rotation as
// a quaternion, x, y, z, w.
constexpr int kPoseValid = 0;
constexpr int kPoseX = 1;
constexpr int kPoseY = 2;
constexpr int kPoseZ = 3;
constexpr int kPoseQx = 4;
constexpr int kPoseQy = 5;
constexpr int kPoseQz = 6;
constexpr int kPoseQw = 7;
constexpr int kPoseLength = 8;

constexpr int kLength = 53;

static_assert(kTipInAim + kPoseLength == kTipInGrip, "the two poses follow each other");
static_assert(kTipInGrip + kPoseLength == kHandLength, "the grip pose ends a hand's block");
static_assert(kLeftHand + kHandLength == kRightHand, "the right hand's block follows the left's");
static_assert(kRightHand + kHandLength == kLength, "the snapshot's length, MxInkSnapshot.LENGTH in Kotlin");

// The profile codes (kProfile): which interaction profile the runtime reports for a hand.
constexpr int kProfileNone = 0;  // none (XR_NULL_PATH), or not asked yet
constexpr int kProfileMxInk = 1;
constexpr int kProfileTouch = 2;
constexpr int kProfileTouchPlus = 3;
constexpr int kProfileTouchPro = 4;
constexpr int kProfileHand = 5;  // ext/hand_interaction_ext
constexpr int kProfileOther = 6;

// The layer's state codes. Active: its MX Ink suggestion stands, so Spatial SDK's actions read the stylus and the
// MX Ink profile is answered as Touch. Every other code but kStateNotNegotiated is a reason the layer only forwards.
constexpr int kStateNotNegotiated = 0;     // the loader never negotiated with this copy of the library
constexpr int kStateActive = 1;
constexpr int kStateNoInstance = 2;        // negotiated, and no instance yet
constexpr int kStateExtensionMissing = 3;  // the runtime does not offer XR_LOGITECH_mx_ink_stylus_interaction
constexpr int kStateInstanceRefused = 4;   // creating the instance with it failed, so it was created as the app asked
constexpr int kStateExtensionListUnread = 5;  // the app's extension list could not be read, so it was left alone
constexpr int kStateNoTouchSuggestion = 6;    // no MX Ink suggestion yet: no attach yet, or no Touch suggestion by it
constexpr int kStateOwnActionsFailed = 7;     // the layer's action set, actions or pose spaces could not be created
constexpr int kStateSuggestionFailed = 8;     // the runtime refused the layer's MX Ink bindings, or they were not built
constexpr int kStateStoodAside = 9;           // the runtime took Spatial SDK's own suggestion for MX Ink's profile
constexpr int kStateSetupFailed = 10;         // the next layer's functions or the paths could not be read

}  // namespace layout
}  // namespace ci_mxink

#endif  // CI_MXINK_SNAPSHOT_LAYOUT_H
