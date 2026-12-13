// What the MX Ink layer suggests on MX Ink's interaction profile, worked out from path strings alone: the mirror of
// Spatial SDK's Touch bindings, the layer's own actions, and which Touch profile is mirrored. No OpenXR runtime call is
// made here, so the host tests (src/test/cpp) compile it on their own; layer.cpp turns XrPaths into strings and back.
#ifndef CI_MXINK_MIRROR_H
#define CI_MXINK_MIRROR_H

#include <openxr/openxr.h>

#include <string>
#include <string_view>
#include <vector>

namespace ci_mxink {

// Interaction profiles: OpenXR 1.1's, and XR_LOGITECH_mx_ink_stylus_interaction's.
inline constexpr char kMxInkProfile[] = "/interaction_profiles/logitech/mx_ink_stylus_logitech";
inline constexpr char kTouchProfile[] = "/interaction_profiles/oculus/touch_controller";
inline constexpr char kTouchPlusProfile[] = "/interaction_profiles/meta/touch_controller_plus";
inline constexpr char kTouchProProfile[] = "/interaction_profiles/facebook/touch_controller_pro";
inline constexpr char kHandInteractionProfile[] = "/interaction_profiles/ext/hand_interaction_ext";

inline constexpr char kLeftHandPath[] = "/user/hand/left";
inline constexpr char kRightHandPath[] = "/user/hand/right";

// The MX Ink binding that drives the same action as Spatial SDK's Touch binding `touchBinding` (a full path, such as
// /user/hand/right/input/a/click), or "" when the mirror table has no row for it.
std::string MirrorPath(std::string_view touchBinding);

// Whether the app's suggestion for `suggested` is the one to mirror, given the Touch profile mirrored so far (`current`,
// "" for none). oculus/touch_controller always is. Of meta/touch_controller_plus and facebook/touch_controller_pro,
// the first the app suggests is, again when the app suggests it again, until it suggests oculus/touch_controller.
// Any other profile is not.
bool IsMirrorSource(std::string_view current, std::string_view suggested);

// The layer's own actions, in its "ci_mxink" action set: what Spatial SDK has no action for.
enum OwnActionIndex : int {
  kOwnTipForce,
  kOwnMiddleForce,
  kOwnFrontClick,
  kOwnFrontDoubleTap,
  kOwnBackClick,
  kOwnBackDoubleTap,
  kOwnDocked,
  kOwnTipPose,
  kOwnAimPose,
  kOwnGripPose,
  kOwnActionCount,
};

struct OwnActionSpec {
  const char* name;           // the action's name in the set
  const char* localizedName;  // as a runtime would show it
  XrActionType type;
  const char* component;      // what it is bound to on each hand, after /user/hand/<side>/
};

// The own actions, in the order of OwnActionIndex.
extern const OwnActionSpec kOwnActions[kOwnActionCount];

// One binding, with its path as a string.
struct Binding {
  XrAction action;
  std::string path;
};

// The MX Ink suggestion's bindings: Spatial SDK's Touch bindings (`touch`) through the mirror, in their order, then each
// own action (`own`, kOwnActionCount of them, or null for none) on the left hand and then on the right. A binding the
// mirror has no row for, or with no action, is left out, and a pair already listed is not listed twice.
std::vector<Binding> MxInkBindings(const std::vector<Binding>& touch, const XrAction* own);

}  // namespace ci_mxink

#endif  // CI_MXINK_MIRROR_H
