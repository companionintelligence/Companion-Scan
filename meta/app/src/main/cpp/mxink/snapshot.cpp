#include "snapshot.h"

#include "mirror.h"

namespace ci_mxink {
namespace {

float Flag(bool value) { return value ? 1.0f : 0.0f; }

void WritePose(const TipPose& pose, float* out) {
  out[layout::kPoseValid] = Flag(pose.valid);
  out[layout::kPoseX] = pose.position[0];
  out[layout::kPoseY] = pose.position[1];
  out[layout::kPoseZ] = pose.position[2];
  out[layout::kPoseQx] = pose.orientation[0];
  out[layout::kPoseQy] = pose.orientation[1];
  out[layout::kPoseQz] = pose.orientation[2];
  out[layout::kPoseQw] = pose.orientation[3];
}

void WriteHand(const HandReading& hand, float* out) {
  out[layout::kProfile] = static_cast<float>(hand.profile);
  out[layout::kAnsweredAsTouch] = Flag(hand.answeredAsTouch);
  out[layout::kActive] = Flag(hand.active);
  out[layout::kTipForce] = hand.tipForce;
  out[layout::kMiddleForce] = hand.middleForce;
  out[layout::kFrontClick] = Flag(hand.frontClick);
  out[layout::kFrontDoubleTap] = Flag(hand.frontDoubleTap);
  out[layout::kBackClick] = Flag(hand.backClick);
  out[layout::kBackDoubleTap] = Flag(hand.backDoubleTap);
  out[layout::kDocked] = Flag(hand.docked);
  WritePose(hand.tipInAim, out + layout::kTipInAim);
  WritePose(hand.tipInGrip, out + layout::kTipInGrip);
}

}  // namespace

void WriteSnapshot(const Snapshot& snapshot, float* out) {
  out[layout::kOwnActionsSynced] = Flag(snapshot.ownActionsSynced);
  WriteHand(snapshot.left, out + layout::kLeftHand);
  WriteHand(snapshot.right, out + layout::kRightHand);
}

int ProfileCode(std::string_view profile) {
  if (profile.empty()) return layout::kProfileNone;
  if (profile == kMxInkProfile) return layout::kProfileMxInk;
  if (profile == kTouchProfile) return layout::kProfileTouch;
  if (profile == kTouchPlusProfile) return layout::kProfileTouchPlus;
  if (profile == kTouchProProfile) return layout::kProfileTouchPro;
  if (profile == kHandInteractionProfile) return layout::kProfileHand;
  return layout::kProfileOther;
}

void KeepProfile(HandReading* reading, std::string_view realProfile, bool answeredAsTouch) {
  reading->profile = ProfileCode(realProfile);
  reading->answeredAsTouch = answeredAsTouch;
}

}  // namespace ci_mxink
