#include "mirror.h"

namespace ci_mxink {
namespace {

enum class Side { kEither, kLeft, kRight };

struct MirrorRow {
  Side side;
  const char* touch;  // the component of Spatial SDK's Touch binding, after /user/hand/<side>/
  const char* mxInk;  // the MX Ink component that drives the same action
};

// The mirror table, the one place it is kept. It makes Logitech's legacy Touch mapping real: under that mapping the
// MX Ink reads as a Touch controller, the middle (pressure) button as the trigger, the front button as the grip, a back
// click as A and a back double tap as B, X and Y in the left hand. With these rows Spatial SDK's actions read the
// stylus's own inputs instead, and nothing more reaches them: no thumbstick (the tip under the legacy mapping), menu,
// system, touch, thumbrest, proximity, trigger touch or trigger force. The Touch components are the ones
// libMetaSpatialSDK.so 0.15.0 suggests: input/trigger/value, input/squeeze/value, input/a/click, input/b/click,
// input/x/click, input/y/click, input/aim/pose, input/grip/pose and output/haptic.
//
// Spatial SDK's ray and its touch point ride the aim and grip poses. If the headset shows that its touch point needs
// the tip, change "input/aim/pose" (or "input/grip/pose") in the right-hand column to "input/tip_logitech/pose": that
// one line is the switch.
constexpr MirrorRow kMirror[] = {
    {Side::kEither, "input/trigger/value", "input/cluster_middle_logitech/force"},
    // A float action bound to a boolean input reads 0.0 or 1.0.
    {Side::kEither, "input/squeeze/value", "input/cluster_front_logitech/click"},
    {Side::kRight, "input/a/click", "input/cluster_back_logitech/click"},
    {Side::kRight, "input/b/click", "input/cluster_back_logitech/double_tap_logitech"},
    {Side::kLeft, "input/x/click", "input/cluster_back_logitech/click"},
    {Side::kLeft, "input/y/click", "input/cluster_back_logitech/double_tap_logitech"},
    {Side::kEither, "input/aim/pose", "input/aim/pose"},
    {Side::kEither, "input/grip/pose", "input/grip/pose"},
    {Side::kEither, "output/haptic", "output/haptic"},
};

constexpr std::string_view kLeftPrefix = "/user/hand/left/";
constexpr std::string_view kRightPrefix = "/user/hand/right/";

}  // namespace

const OwnActionSpec kOwnActions[kOwnActionCount] = {
    {"tip_force", "Tip force", XR_ACTION_TYPE_FLOAT_INPUT, "input/tip_logitech/force"},
    {"middle_force", "Middle button force", XR_ACTION_TYPE_FLOAT_INPUT, "input/cluster_middle_logitech/force"},
    {"front_click", "Front button", XR_ACTION_TYPE_BOOLEAN_INPUT, "input/cluster_front_logitech/click"},
    {"front_double_tap", "Front button double tap", XR_ACTION_TYPE_BOOLEAN_INPUT,
     "input/cluster_front_logitech/double_tap_logitech"},
    {"back_click", "Back button", XR_ACTION_TYPE_BOOLEAN_INPUT, "input/cluster_back_logitech/click"},
    {"back_double_tap", "Back button double tap", XR_ACTION_TYPE_BOOLEAN_INPUT,
     "input/cluster_back_logitech/double_tap_logitech"},
    {"docked", "Docked", XR_ACTION_TYPE_BOOLEAN_INPUT, "input/dock_logitech/docked_logitech"},
    {"tip_pose", "Tip pose", XR_ACTION_TYPE_POSE_INPUT, "input/tip_logitech/pose"},
    {"aim_pose", "Aim pose", XR_ACTION_TYPE_POSE_INPUT, "input/aim/pose"},
    {"grip_pose", "Grip pose", XR_ACTION_TYPE_POSE_INPUT, "input/grip/pose"},
};

std::string MirrorPath(std::string_view touchBinding) {
  Side side;
  std::string_view prefix;
  if (touchBinding.substr(0, kLeftPrefix.size()) == kLeftPrefix) {
    side = Side::kLeft;
    prefix = kLeftPrefix;
  } else if (touchBinding.substr(0, kRightPrefix.size()) == kRightPrefix) {
    side = Side::kRight;
    prefix = kRightPrefix;
  } else {
    return {};
  }
  const std::string_view component = touchBinding.substr(prefix.size());
  for (const MirrorRow& row : kMirror) {
    if ((row.side == Side::kEither || row.side == side) && component == row.touch) {
      std::string path(prefix);
      path += row.mxInk;
      return path;
    }
  }
  return {};
}

bool IsMirrorSource(std::string_view current, std::string_view suggested) {
  if (suggested == kTouchProfile) return true;
  if (suggested != kTouchPlusProfile && suggested != kTouchProProfile) return false;
  return current.empty() || current == suggested;
}

std::vector<Binding> MxInkBindings(const std::vector<Binding>& touch, const XrAction* own) {
  std::vector<Binding> bindings;
  auto add = [&bindings](XrAction action, std::string path) {
    for (const Binding& listed : bindings) {
      if (listed.action == action && listed.path == path) return;
    }
    bindings.push_back({action, std::move(path)});
  };
  for (const Binding& binding : touch) {
    if (binding.action == XR_NULL_HANDLE) continue;
    std::string path = MirrorPath(binding.path);
    if (!path.empty()) add(binding.action, std::move(path));
  }
  if (own != nullptr) {
    for (const char* hand : {kLeftHandPath, kRightHandPath}) {
      for (int i = 0; i < kOwnActionCount; ++i) {
        if (own[i] == XR_NULL_HANDLE) continue;
        std::string path(hand);
        path += '/';
        path += kOwnActions[i].component;
        add(own[i], std::move(path));
      }
    }
  }
  return bindings;
}

}  // namespace ci_mxink
