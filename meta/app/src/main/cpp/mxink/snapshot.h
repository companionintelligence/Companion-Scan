// What the MX Ink layer knows of each hand, and how it is laid out for Kotlin (snapshot_layout.h). No OpenXR runtime
// call is made here, so the host tests (src/test/cpp) compile it on their own.
#ifndef CI_MXINK_SNAPSHOT_H
#define CI_MXINK_SNAPSHOT_H

#include <string_view>

#include "snapshot_layout.h"

namespace ci_mxink {

// The tip located in another pose's space: valid when both its position and its orientation are.
struct TipPose {
  bool valid = false;
  float position[3] = {0.0f, 0.0f, 0.0f};        // metres
  float orientation[4] = {0.0f, 0.0f, 0.0f, 1.0f};  // x, y, z, w
};

// One hand, as of the last sync and the last profile change.
struct HandReading {
  int profile = layout::kProfileNone;
  bool answeredAsTouch = false;
  bool active = false;
  float tipForce = 0.0f;
  float middleForce = 0.0f;
  bool frontClick = false;
  bool frontDoubleTap = false;
  bool backClick = false;
  bool backDoubleTap = false;
  bool docked = false;
  TipPose tipInAim;
  TipPose tipInGrip;
};

struct Snapshot {
  bool ownActionsSynced = false;
  HandReading left;
  HandReading right;
};

// Writes `snapshot` into `out`, which holds layout::kLength floats, where snapshot_layout.h puts each field.
void WriteSnapshot(const Snapshot& snapshot, float* out);

// The profile code (layout's kProfile…) of an interaction profile's path, "" for none.
int ProfileCode(std::string_view profile);

// Puts a hand's interaction profile in its reading: the code of `realProfile`, the runtime's real answer (its path,
// "" for none), even while the app is told the mirrored Touch profile for it instead, which `answeredAsTouch` records
// beside it. So Kotlin finds MX Ink in the hand that holds it while Spatial SDK is told Touch there.
void KeepProfile(HandReading* reading, std::string_view realProfile, bool answeredAsTouch);

}  // namespace ci_mxink

#endif  // CI_MXINK_SNAPSHOT_H
