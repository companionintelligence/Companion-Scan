// The MX Ink layer's OpenXR glue. The loader finds the layer through its manifest
// (assets/openxr/1/api_layers/implicit.d/ci_mxink_layer.json), negotiates with xrNegotiateLoaderApiLayerInterface, the
// one OpenXR symbol this library exports, and reaches everything else through LayerGetInstanceProcAddr. The decisions
// are made in decisions.cpp, mirror.cpp and snapshot.cpp, which the host tests (src/test/cpp) cover; this file reads
// their inputs from the app's calls and makes the calls they decide on.
//
// It must never crash the app, block it, or change what the app's own calls return. So every pointer and result is
// checked, the frame paths (xrWaitFrame, xrSyncActions, xrPollEvent) allocate nothing and hold no lock while the next
// layer runs, and whatever fails leaves the instance or the session forwarding only, with the app's own call. The app's
// suggestions go to the next layer unchanged and at once; the layer's MX Ink suggestion waits for the instance's first
// xrAttachSessionActionSets, the last point a suggestion is allowed (MxInkPlan, in decisions.h, says why and decides
// each step), and the layer adds its set to that attach only once its own work there has all gone through.
//
// Locks: g.mutex guards the records of instances and sessions, each instance's plan among them, and g.snapshotMutex
// the snapshot Kotlin reads. Where both are held, g.mutex is taken first. Neither is held while the next layer runs.
// An instance's `suggesting` lock is, but only the app's suggestions and attaches take it, and the app makes those
// before its first frame.
#include <openxr/openxr.h>
#include <openxr/openxr_loader_negotiation.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <iterator>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "decisions.h"
#include "layer_state.h"
#include "log.h"
#include "mirror.h"
#include "snapshot.h"
#include "snapshot_layout.h"

namespace ci_mxink {
namespace {

// The layer's name, as its manifest gives it; MxInkFilesTest checks that the two agree.
constexpr char kLayerName[] = "XR_APILAYER_CI_mxink_stylus";
constexpr char kExtension[] = XR_LOGITECH_MX_INK_STYLUS_INTERACTION_EXTENSION_NAME;

// The layer's own action set, as a runtime would list it.
constexpr char kOwnSetName[] = "ci_mxink";
constexpr char kOwnSetLocalizedName[] = "MX Ink";

// How many active action sets a sync can carry with the layer's own added. They are put on the stack, so a sync
// allocates nothing; Spatial SDK syncs far fewer, and a sync with more goes through unchanged.
constexpr uint32_t kSyncCapacity = 16;

constexpr int kLeft = 0;
constexpr int kRight = 1;
constexpr int kHands[] = {kLeft, kRight};

const char* HandWord(int hand) { return hand == kLeft ? "left" : "right"; }

// An OpenXR structure of `type`, every other field zero.
template <typename T>
T Make(XrStructureType type) {
  T value{};
  value.type = type;
  return value;
}

// The next layer's functions: the runtime's, through the loader, when this is the only layer. The layer forwards the
// app's calls to them and makes its own calls with them, never through the loader's exports.
struct Next {
  PFN_xrGetInstanceProcAddr GetInstanceProcAddr = nullptr;
  // The ones the layer intercepts.
  PFN_xrDestroyInstance DestroyInstance = nullptr;
  PFN_xrCreateSession CreateSession = nullptr;
  PFN_xrDestroySession DestroySession = nullptr;
  PFN_xrCreateActionSet CreateActionSet = nullptr;
  PFN_xrSuggestInteractionProfileBindings SuggestInteractionProfileBindings = nullptr;
  PFN_xrAttachSessionActionSets AttachSessionActionSets = nullptr;
  PFN_xrSyncActions SyncActions = nullptr;
  PFN_xrWaitFrame WaitFrame = nullptr;
  PFN_xrPollEvent PollEvent = nullptr;
  PFN_xrGetCurrentInteractionProfile GetCurrentInteractionProfile = nullptr;
  // The ones it only calls for itself.
  PFN_xrStringToPath StringToPath = nullptr;
  PFN_xrPathToString PathToString = nullptr;
  PFN_xrDestroyActionSet DestroyActionSet = nullptr;
  PFN_xrCreateAction CreateAction = nullptr;
  PFN_xrDestroyAction DestroyAction = nullptr;
  PFN_xrCreateActionSpace CreateActionSpace = nullptr;
  PFN_xrDestroySpace DestroySpace = nullptr;
  PFN_xrGetActionStateFloat GetActionStateFloat = nullptr;
  PFN_xrGetActionStateBoolean GetActionStateBoolean = nullptr;
  PFN_xrLocateSpace LocateSpace = nullptr;
};

template <typename Function>
bool Load(PFN_xrGetInstanceProcAddr getInstanceProcAddr, XrInstance instance, const char* name, Function* out) {
  PFN_xrVoidFunction function = nullptr;
  if (getInstanceProcAddr == nullptr || XR_FAILED(getInstanceProcAddr(instance, name, &function)) ||
      function == nullptr) {
    return false;
  }
  *out = reinterpret_cast<Function>(function);
  return true;
}

// Reads every function of Next for `instance`. False when one is missing: the app's calls to the others still go
// through, and the layer does nothing more for the instance.
bool LoadNext(PFN_xrGetInstanceProcAddr getInstanceProcAddr, XrInstance instance, Next* next) {
  next->GetInstanceProcAddr = getInstanceProcAddr;
  const PFN_xrGetInstanceProcAddr gipa = getInstanceProcAddr;
  bool all = true;
  all &= Load(gipa, instance, "xrDestroyInstance", &next->DestroyInstance);
  all &= Load(gipa, instance, "xrCreateSession", &next->CreateSession);
  all &= Load(gipa, instance, "xrDestroySession", &next->DestroySession);
  all &= Load(gipa, instance, "xrCreateActionSet", &next->CreateActionSet);
  all &= Load(gipa, instance, "xrSuggestInteractionProfileBindings", &next->SuggestInteractionProfileBindings);
  all &= Load(gipa, instance, "xrAttachSessionActionSets", &next->AttachSessionActionSets);
  all &= Load(gipa, instance, "xrSyncActions", &next->SyncActions);
  all &= Load(gipa, instance, "xrWaitFrame", &next->WaitFrame);
  all &= Load(gipa, instance, "xrPollEvent", &next->PollEvent);
  all &= Load(gipa, instance, "xrGetCurrentInteractionProfile", &next->GetCurrentInteractionProfile);
  all &= Load(gipa, instance, "xrStringToPath", &next->StringToPath);
  all &= Load(gipa, instance, "xrPathToString", &next->PathToString);
  all &= Load(gipa, instance, "xrDestroyActionSet", &next->DestroyActionSet);
  all &= Load(gipa, instance, "xrCreateAction", &next->CreateAction);
  all &= Load(gipa, instance, "xrDestroyAction", &next->DestroyAction);
  all &= Load(gipa, instance, "xrCreateActionSpace", &next->CreateActionSpace);
  all &= Load(gipa, instance, "xrDestroySpace", &next->DestroySpace);
  all &= Load(gipa, instance, "xrGetActionStateFloat", &next->GetActionStateFloat);
  all &= Load(gipa, instance, "xrGetActionStateBoolean", &next->GetActionStateBoolean);
  all &= Load(gipa, instance, "xrLocateSpace", &next->LocateSpace);
  return all;
}

struct Instance {
  XrInstance handle = XR_NULL_HANDLE;
  Next next;
  // Whether the layer does more than forward for this instance: the extension is on, and the next layer's functions
  // and the paths below were read. Fixed once the instance is created.
  bool intercepting = false;
  XrPath hand[2] = {XR_NULL_PATH, XR_NULL_PATH};
  XrPath mxInkProfile = XR_NULL_PATH;
  XrPath touchProfile = XR_NULL_PATH;
  XrPath touchPlusProfile = XR_NULL_PATH;
  XrPath touchProProfile = XR_NULL_PATH;

  // Held through each app suggestion and each attach, the forwarded call included, so that the layer's MX Ink
  // suggestion is built from the Touch suggestion the runtime holds when the attach is made, and only once.
  std::mutex suggesting;

  MxInkPlan plan;  // guarded by g.mutex
};

// The layer's set and its actions, as one attach makes or reuses them.
struct OwnActions {
  XrActionSet set = XR_NULL_HANDLE;
  XrAction actions[kOwnActionCount] = {};
};

// The layer's pose spaces in one session, for each hand: the tip's, and the aim and grip poses it is located in.
struct PoseSpaces {
  XrSpace tip[2] = {XR_NULL_HANDLE, XR_NULL_HANDLE};
  XrSpace aim[2] = {XR_NULL_HANDLE, XR_NULL_HANDLE};
  XrSpace grip[2] = {XR_NULL_HANDLE, XR_NULL_HANDLE};
};

struct Session {
  XrSession handle = XR_NULL_HANDLE;
  std::shared_ptr<Instance> instance;
  std::atomic<XrTime> predictedDisplayTime{0};  // from the last xrWaitFrame

  // Set by the attach that took the layer's own set, before ownSyncing turns true. The sync path reads them only after
  // it reads ownSyncing true.
  XrActionSet ownSet = XR_NULL_HANDLE;
  XrAction own[kOwnActionCount] = {};
  PoseSpaces spaces;
  std::atomic<bool> ownSyncing{false};
  std::atomic<bool> firstSyncLogged{false};

  // Guarded by g.snapshotMutex.
  bool ownActionsSynced = false;
  bool profileKnown[2] = {false, false};
  XrPath realProfile[2] = {XR_NULL_PATH, XR_NULL_PATH};
  HandReading reading[2];  // the last, with each hand's profile and its dock latch
};

struct Globals {
  std::atomic<bool> negotiated{false};
  // The next layer's xrGetInstanceProcAddr from the latest xrCreateApiLayerInstance, for a handle the layer holds no
  // record of (only when memory ran out as it was made): the next layer is the same for every instance.
  std::atomic<PFN_xrGetInstanceProcAddr> nextGetInstanceProcAddr{nullptr};

  std::mutex mutex;
  std::unordered_map<XrInstance, std::shared_ptr<Instance>> instances;
  std::unordered_map<XrSession, std::shared_ptr<Session>> sessions;
  std::shared_ptr<Instance> latest;  // the latest instance created, whose state Kotlin reads

  std::mutex snapshotMutex;
  const Session* snapshotSession = nullptr;  // the session the snapshot describes: the latest created
  float snapshot[layout::kLength] = {};
  int64_t sequence = 0;
};

// Never destroyed, since the runtime's threads may still call the layer while the process exits.
[[clang::no_destroy]] Globals g;

std::shared_ptr<Instance> FindInstance(XrInstance handle) {
  std::lock_guard<std::mutex> lock(g.mutex);
  const auto found = g.instances.find(handle);
  return found == g.instances.end() ? nullptr : found->second;
}

// A session-level call's session, and the instance it is forwarded through: the session's own, or the latest one's
// for a session the layer holds no record of.
struct SessionRef {
  std::shared_ptr<Session> session;
  std::shared_ptr<Instance> instance;
};

SessionRef FindSession(XrSession handle) {
  std::lock_guard<std::mutex> lock(g.mutex);
  const auto found = g.sessions.find(handle);
  if (found == g.sessions.end()) return {nullptr, g.latest};
  return {found->second, found->second->instance};
}

// Writes `path` as a string into `out`, or "" for XR_NULL_PATH or when the runtime cannot say. Allocates nothing.
void PathName(const Instance& inst, XrPath path, char (&out)[XR_MAX_PATH_LENGTH]) {
  out[0] = '\0';
  uint32_t count = 0;
  if (path == XR_NULL_PATH || inst.next.PathToString == nullptr ||
      XR_FAILED(inst.next.PathToString(inst.handle, path, XR_MAX_PATH_LENGTH, &count, out)) || count == 0 ||
      count > XR_MAX_PATH_LENGTH) {
    out[0] = '\0';
    return;
  }
  out[count - 1] = '\0';
}

// The paths the layer compares against, read once for the instance.
bool ReadPaths(Instance* inst) {
  const struct {
    const char* name;
    XrPath* path;
  } paths[] = {
      {kLeftHandPath, &inst->hand[kLeft]},
      {kRightHandPath, &inst->hand[kRight]},
      {kMxInkProfile, &inst->mxInkProfile},
      {kTouchProfile, &inst->touchProfile},
      {kTouchPlusProfile, &inst->touchPlusProfile},
      {kTouchProProfile, &inst->touchProProfile},
  };
  for (const auto& entry : paths) {
    if (XR_FAILED(inst->next.StringToPath(inst->handle, entry.name, entry.path))) return false;
  }
  return true;
}

// `profile` by name when it is one the plan knows, MX Ink's or one of the three Touch profiles the layer can mirror;
// else "".
const char* ProfileName(const Instance& inst, XrPath profile) {
  if (profile == XR_NULL_PATH) return "";
  if (profile == inst.mxInkProfile) return kMxInkProfile;
  if (profile == inst.touchProfile) return kTouchProfile;
  if (profile == inst.touchPlusProfile) return kTouchPlusProfile;
  if (profile == inst.touchProProfile) return kTouchProProfile;
  return "";
}

int HandIndex(const Instance& inst, XrPath topLevelUserPath) {
  if (topLevelUserPath == XR_NULL_PATH) return -1;
  if (topLevelUserPath == inst.hand[kLeft]) return kLeft;
  if (topLevelUserPath == inst.hand[kRight]) return kRight;
  return -1;
}

// Whether the app is told the mirrored Touch profile for MX Ink's now, and which.
struct MirrorNow {
  bool mirroring = false;
  XrPath touch = XR_NULL_PATH;
};

MirrorNow Mirroring(const Instance& inst) {
  std::lock_guard<std::mutex> lock(g.mutex);
  if (!inst.plan.Mirroring()) return {};
  return {inst.plan.MirroredTouch() != XR_NULL_PATH, inst.plan.MirroredTouch()};
}

// The layer's own work failed: it only forwards for the instance from now on (MxInkPlan::Fail).
void FailInstance(Instance& inst, int reason) {
  std::lock_guard<std::mutex> lock(g.mutex);
  inst.plan.Fail(reason);
}

// Writes `s`'s readings into the snapshot Kotlin reads, when it is the session the snapshot describes.
// g.snapshotMutex is held.
void PublishLocked(const Session& s) {
  if (g.snapshotSession != &s) return;
  Snapshot snapshot;
  snapshot.ownActionsSynced = s.ownActionsSynced;
  snapshot.left = s.reading[kLeft];
  snapshot.right = s.reading[kRight];
  WriteSnapshot(snapshot, g.snapshot);
  ++g.sequence;
}

// Starts the snapshot over for `session`, which may be none. g.snapshotMutex is held.
void ResetSnapshotLocked(const Session* session) {
  g.snapshotSession = session;
  WriteSnapshot(Snapshot{}, g.snapshot);
  ++g.sequence;
}

// Records the runtime's real interaction profile for a hand, and whether the app is told `answer` (the mirrored Touch
// profile) for it instead, and logs a change once. Allocates nothing.
void Record(Session& s, const Instance& inst, int hand, XrPath real, const ProfileAnswer& answer) {
  {
    std::lock_guard<std::mutex> lock(g.snapshotMutex);
    if (s.profileKnown[hand] && s.realProfile[hand] == real &&
        s.reading[hand].answeredAsTouch == answer.answeredAsTouch) {
      return;
    }
  }
  char name[XR_MAX_PATH_LENGTH];
  PathName(inst, real, name);
  bool changed;
  {
    std::lock_guard<std::mutex> lock(g.snapshotMutex);
    changed = !s.profileKnown[hand] || s.realProfile[hand] != real ||
              s.reading[hand].answeredAsTouch != answer.answeredAsTouch;
    if (changed) {
      s.profileKnown[hand] = true;
      s.realProfile[hand] = real;
      KeepProfile(&s.reading[hand], name, answer.answeredAsTouch);
      PublishLocked(s);
    }
  }
  if (!changed) return;
  if (answer.answeredAsTouch) {
    char touch[XR_MAX_PATH_LENGTH];
    PathName(inst, answer.answer, touch);
    MXINK_LOG("%s hand: %s, answered to the app as %s", HandWord(hand), name, touch);
  } else {
    MXINK_LOG("%s hand: %s", HandWord(hand), name[0] != '\0' ? name : "no interaction profile");
  }
}

// Asks the next layer for each hand's real interaction profile and records it, after the runtime said it changed.
void RefreshProfiles(Session& s, const Instance& inst) {
  const MirrorNow mirror = Mirroring(inst);
  for (const int hand : kHands) {
    auto state = Make<XrInteractionProfileState>(XR_TYPE_INTERACTION_PROFILE_STATE);
    if (XR_FAILED(inst.next.GetCurrentInteractionProfile(s.handle, inst.hand[hand], &state))) continue;
    const XrPath real = state.interactionProfile;
    Record(s, inst, hand, real, AnswerProfile(real, inst.mxInkProfile, mirror.touch, mirror.mirroring));
  }
}

// Destroys the layer's set, which destroys its actions.
void DestroyOwnActions(const Instance& inst, OwnActions* own) {
  if (own->set != XR_NULL_HANDLE && inst.next.DestroyActionSet != nullptr) inst.next.DestroyActionSet(own->set);
  *own = OwnActions{};
}

// Makes the layer's set at `priority`, and its actions. False when one could not be made, and then none is left.
bool CreateOwnActions(const Instance& inst, uint32_t priority, OwnActions* out) {
  auto setInfo = Make<XrActionSetCreateInfo>(XR_TYPE_ACTION_SET_CREATE_INFO);
  std::strncpy(setInfo.actionSetName, kOwnSetName, XR_MAX_ACTION_SET_NAME_SIZE - 1);
  std::strncpy(setInfo.localizedActionSetName, kOwnSetLocalizedName, XR_MAX_LOCALIZED_ACTION_SET_NAME_SIZE - 1);
  setInfo.priority = priority;
  XrResult result = inst.next.CreateActionSet(inst.handle, &setInfo, &out->set);
  if (XR_FAILED(result) || out->set == XR_NULL_HANDLE) {
    MXINK_WARN("the layer's action set %s could not be created (%d)", kOwnSetName, result);
    *out = OwnActions{};
    return false;
  }
  for (int i = 0; i < kOwnActionCount; ++i) {
    auto actionInfo = Make<XrActionCreateInfo>(XR_TYPE_ACTION_CREATE_INFO);
    std::strncpy(actionInfo.actionName, kOwnActions[i].name, XR_MAX_ACTION_NAME_SIZE - 1);
    std::strncpy(actionInfo.localizedActionName, kOwnActions[i].localizedName, XR_MAX_LOCALIZED_ACTION_NAME_SIZE - 1);
    actionInfo.actionType = kOwnActions[i].type;
    actionInfo.countSubactionPaths = 2;
    actionInfo.subactionPaths = inst.hand;
    result = inst.next.CreateAction(out->set, &actionInfo, &out->actions[i]);
    if (XR_FAILED(result)) {
      MXINK_WARN("the layer's action %s could not be created (%d)", kOwnActions[i].name, result);
      DestroyOwnActions(inst, out);
      return false;
    }
  }
  return true;
}

void DestroyPoseSpaces(const Instance& inst, PoseSpaces* spaces) {
  for (const int hand : kHands) {
    for (XrSpace* space : {&spaces->tip[hand], &spaces->aim[hand], &spaces->grip[hand]}) {
      if (*space != XR_NULL_HANDLE && inst.next.DestroySpace != nullptr) inst.next.DestroySpace(*space);
      *space = XR_NULL_HANDLE;
    }
  }
}

// Makes `session`'s spaces for the layer's tip, aim and grip actions in each hand, each at its pose. A space may be
// made before its action's set is attached, as hello_xr does. False when one could not be made, and then none is left.
bool CreatePoseSpaces(const Instance& inst, XrSession session, const XrAction* actions, PoseSpaces* out) {
  for (const int hand : kHands) {
    const struct {
      int action;
      XrSpace* space;
    } poses[] = {{kOwnTipPose, &out->tip[hand]}, {kOwnAimPose, &out->aim[hand]}, {kOwnGripPose, &out->grip[hand]}};
    for (const auto& pose : poses) {
      auto info = Make<XrActionSpaceCreateInfo>(XR_TYPE_ACTION_SPACE_CREATE_INFO);
      info.action = actions[pose.action];
      info.subactionPath = inst.hand[hand];
      info.poseInActionSpace.orientation.w = 1.0f;
      const XrResult result = inst.next.CreateActionSpace(session, &info, pose.space);
      if (XR_FAILED(result) || *pose.space == XR_NULL_HANDLE) {
        MXINK_WARN("the layer's %s space could not be created in the %s hand (%d)", kOwnActions[pose.action].name,
                   HandWord(hand), result);
        *pose.space = XR_NULL_HANDLE;
        DestroyPoseSpaces(inst, out);
        return false;
      }
    }
  }
  return true;
}

// Suggests on MX Ink's profile the app's Touch bindings in `touch` through the mirror table, then the layer's own
// actions `own`. Returns the runtime's answer, and how many of the app's bindings and of the layer's it carried
// (`mirrored`, `owned`). Throws only std::bad_alloc, and then before it suggests anything.
XrResult SuggestMxInk(const Instance& inst, const TouchSuggestion& touch, const XrAction* own, size_t* mirrored,
                      size_t* owned) {
  std::vector<Binding> touchBindings;
  touchBindings.reserve(touch.bindings.size());
  for (const XrActionSuggestedBinding& binding : touch.bindings) {
    char path[XR_MAX_PATH_LENGTH];
    PathName(inst, binding.binding, path);
    if (path[0] != '\0') touchBindings.push_back({binding.action, path});
  }
  const std::vector<Binding> bindings = MxInkBindings(touchBindings, own);
  std::vector<XrActionSuggestedBinding> suggested;
  suggested.reserve(bindings.size());
  *mirrored = 0;
  for (const Binding& binding : bindings) {
    XrPath path = XR_NULL_PATH;
    if (XR_FAILED(inst.next.StringToPath(inst.handle, binding.path.c_str(), &path))) continue;
    suggested.push_back({binding.action, path});
    if (std::find(own, own + kOwnActionCount, binding.action) == own + kOwnActionCount) ++*mirrored;
  }
  *owned = suggested.size() - *mirrored;
  auto mxInk = Make<XrInteractionProfileSuggestedBinding>(XR_TYPE_INTERACTION_PROFILE_SUGGESTED_BINDING);
  mxInk.interactionProfile = inst.mxInkProfile;
  mxInk.countSuggestedBindings = static_cast<uint32_t>(suggested.size());
  mxInk.suggestedBindings = suggested.data();
  return inst.next.SuggestInteractionProfileBindings(inst.handle, &mxInk);
}

// The layer's own work at the instance's first attach (an AttachStep::kCreate), before the attach is forwarded: its set
// at `priority` and its actions, `session`'s pose spaces, and the MX Ink suggestion that mirrors the Touch suggestion
// the plan kept. True when all of it went through, and the suggestion stands. Otherwise whatever was made is
// destroyed, nothing was suggested, and the instance only forwards from now on. inst.suggesting is held.
bool MakeMxInk(Instance& inst, XrSession session, uint32_t priority, OwnActions* own, PoseSpaces* spaces) {
  TouchSuggestion touch;
  try {
    std::lock_guard<std::mutex> lock(g.mutex);
    touch = inst.plan.Touch();
  } catch (...) {
    FailInstance(inst, layout::kStateSuggestionFailed);
    MXINK_WARN("the MX Ink suggestion could not be built (out of memory), so the layer suggests nothing and only "
               "forwards");
    return false;
  }
  if (!CreateOwnActions(inst, priority, own) || !CreatePoseSpaces(inst, session, own->actions, spaces)) {
    DestroyOwnActions(inst, own);
    FailInstance(inst, layout::kStateOwnActionsFailed);
    MXINK_WARN("without its own actions and pose spaces the layer suggests nothing for MX Ink, and only forwards: the "
               "app keeps its Touch bindings alone");
    return false;
  }
  size_t mirrored = 0;
  size_t owned = 0;
  XrResult result = XR_ERROR_RUNTIME_FAILURE;
  bool built = true;
  try {
    result = SuggestMxInk(inst, touch, own->actions, &mirrored, &owned);
  } catch (...) {
    built = false;
  }
  if (!built || XR_FAILED(result)) {
    DestroyPoseSpaces(inst, spaces);
    DestroyOwnActions(inst, own);
    FailInstance(inst, layout::kStateSuggestionFailed);
    if (built) {
      MXINK_WARN("MX Ink suggestion refused (%d), so the layer only forwards: the app keeps its Touch bindings alone",
                 result);
    } else {
      MXINK_WARN("the MX Ink suggestion could not be built (out of memory), so the layer suggests nothing and only "
                 "forwards");
    }
    return false;
  }
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    inst.plan.Stands(own->set, own->actions, priority, touch.path);
  }
  MXINK_LOG("MX Ink suggestion accepted (%d): %zu of the app's %zu %s bindings mirrored, and %zu of the layer's own",
            result, mirrored, touch.bindings.size(), touch.profile.c_str(), owned);
  return true;
}

// The tip located in `base`'s space at `time`; not valid when either space is missing, there is no frame time yet, or
// the runtime cannot locate it.
TipPose Locate(const Instance& inst, XrSpace tip, XrSpace base, XrTime time) {
  TipPose pose;
  if (tip == XR_NULL_HANDLE || base == XR_NULL_HANDLE || time <= 0) return pose;
  auto location = Make<XrSpaceLocation>(XR_TYPE_SPACE_LOCATION);
  if (XR_FAILED(inst.next.LocateSpace(tip, base, time, &location))) return pose;
  const XrSpaceLocationFlags needed = XR_SPACE_LOCATION_POSITION_VALID_BIT | XR_SPACE_LOCATION_ORIENTATION_VALID_BIT;
  if ((location.locationFlags & needed) != needed) return pose;
  pose.valid = true;
  pose.position[0] = location.pose.position.x;
  pose.position[1] = location.pose.position.y;
  pose.position[2] = location.pose.position.z;
  pose.orientation[0] = location.pose.orientation.x;
  pose.orientation[1] = location.pose.orientation.y;
  pose.orientation[2] = location.pose.orientation.z;
  pose.orientation[3] = location.pose.orientation.w;
  return pose;
}

// Reads the layer's own actions for one hand, after a sync. Allocates nothing. `docked` is the raw reading; the latch
// is applied when it is stored.
void ReadHand(const Session& s, const Instance& inst, int hand, XrTime time, HandReading* out) {
  const XrPath subaction = inst.hand[hand];
  bool active = false;
  auto readFloat = [&](int action) {
    auto info = Make<XrActionStateGetInfo>(XR_TYPE_ACTION_STATE_GET_INFO);
    info.action = s.own[action];
    info.subactionPath = subaction;
    auto state = Make<XrActionStateFloat>(XR_TYPE_ACTION_STATE_FLOAT);
    if (XR_FAILED(inst.next.GetActionStateFloat(s.handle, &info, &state)) || !state.isActive) return 0.0f;
    active = true;
    return state.currentState;
  };
  auto readBoolean = [&](int action) {
    auto info = Make<XrActionStateGetInfo>(XR_TYPE_ACTION_STATE_GET_INFO);
    info.action = s.own[action];
    info.subactionPath = subaction;
    auto state = Make<XrActionStateBoolean>(XR_TYPE_ACTION_STATE_BOOLEAN);
    if (XR_FAILED(inst.next.GetActionStateBoolean(s.handle, &info, &state)) || !state.isActive) return false;
    active = true;
    return state.currentState == XR_TRUE;
  };
  out->tipForce = readFloat(kOwnTipForce);
  out->middleForce = readFloat(kOwnMiddleForce);
  out->frontClick = readBoolean(kOwnFrontClick);
  out->frontDoubleTap = readBoolean(kOwnFrontDoubleTap);
  out->backClick = readBoolean(kOwnBackClick);
  out->backDoubleTap = readBoolean(kOwnBackDoubleTap);
  out->docked = readBoolean(kOwnDocked);
  out->active = active;
  out->tipInAim = Locate(inst, s.spaces.tip[hand], s.spaces.aim[hand], time);
  out->tipInGrip = Locate(inst, s.spaces.tip[hand], s.spaces.grip[hand], time);
}

// After a sync that carried the layer's own set: reads both hands and publishes them. Allocates nothing.
void ReadAndPublish(Session& s, const Instance& inst) {
  const XrTime time = s.predictedDisplayTime.load(std::memory_order_relaxed);
  HandReading read[2];
  for (const int hand : kHands) ReadHand(s, inst, hand, time, &read[hand]);
  std::lock_guard<std::mutex> lock(g.snapshotMutex);
  for (const int hand : kHands) {
    HandReading& kept = s.reading[hand];
    read[hand].profile = kept.profile;
    read[hand].answeredAsTouch = kept.answeredAsTouch;
    read[hand].docked = DockedLatch(kept.docked, read[hand].active, read[hand].docked);
    kept = read[hand];
  }
  s.ownActionsSynced = true;
  PublishLocked(s);
}

// --- The functions the layer gives the loader and the app. ---

XRAPI_ATTR XrResult XRAPI_CALL LayerDestroyInstance(XrInstance instance) {
  std::shared_ptr<Instance> inst;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    const auto found = g.instances.find(instance);
    if (found != g.instances.end()) {
      inst = found->second;
      g.instances.erase(found);
      for (auto it = g.sessions.begin(); it != g.sessions.end();) {
        if (it->second->instance != inst) {
          ++it;
          continue;
        }
        {
          std::lock_guard<std::mutex> snapshotLock(g.snapshotMutex);
          if (g.snapshotSession == it->second.get()) ResetSnapshotLocked(nullptr);
        }
        it = g.sessions.erase(it);
      }
      if (g.latest == inst) g.latest = nullptr;
    }
  }
  if (inst == nullptr) {
    PFN_xrDestroyInstance destroy = nullptr;
    if (!Load(g.nextGetInstanceProcAddr.load(), instance, "xrDestroyInstance", &destroy)) {
      return XR_ERROR_HANDLE_INVALID;
    }
    return destroy(instance);
  }
  OwnActions own;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    own.set = inst->plan.Set();
    std::copy(inst->plan.Actions(), inst->plan.Actions() + kOwnActionCount, std::begin(own.actions));
    inst->plan.ForgetSet();
  }
  for (XrAction action : own.actions) {
    if (action != XR_NULL_HANDLE && inst->next.DestroyAction != nullptr) inst->next.DestroyAction(action);
  }
  if (own.set != XR_NULL_HANDLE && inst->next.DestroyActionSet != nullptr) inst->next.DestroyActionSet(own.set);
  return inst->next.DestroyInstance(instance);
}

XRAPI_ATTR XrResult XRAPI_CALL LayerCreateSession(XrInstance instance, const XrSessionCreateInfo* createInfo,
                                                  XrSession* session) {
  const std::shared_ptr<Instance> inst = FindInstance(instance);
  if (inst == nullptr) return XR_ERROR_HANDLE_INVALID;
  const XrResult result = inst->next.CreateSession(instance, createInfo, session);
  if (XR_FAILED(result) || session == nullptr || !inst->intercepting) return result;
  try {
    auto created = std::make_shared<Session>();
    created->handle = *session;
    created->instance = inst;
    {
      std::lock_guard<std::mutex> lock(g.mutex);
      g.sessions[*session] = created;
    }
    std::lock_guard<std::mutex> lock(g.snapshotMutex);
    ResetSnapshotLocked(created.get());
  } catch (...) {
    MXINK_WARN("the session could not be recorded, so the layer only forwards for it");
  }
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerDestroySession(XrSession session) {
  std::shared_ptr<Session> s;
  std::shared_ptr<Instance> inst;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    const auto found = g.sessions.find(session);
    if (found != g.sessions.end()) {
      s = found->second;
      g.sessions.erase(found);
      std::lock_guard<std::mutex> snapshotLock(g.snapshotMutex);
      if (g.snapshotSession == s.get()) ResetSnapshotLocked(nullptr);
    }
    inst = s != nullptr ? s->instance : g.latest;
  }
  if (inst == nullptr || inst->next.DestroySession == nullptr) return XR_ERROR_HANDLE_INVALID;
  if (s != nullptr) {
    s->ownSyncing.store(false);
    DestroyPoseSpaces(*inst, &s->spaces);
  }
  return inst->next.DestroySession(session);
}

XRAPI_ATTR XrResult XRAPI_CALL LayerCreateActionSet(XrInstance instance, const XrActionSetCreateInfo* createInfo,
                                                    XrActionSet* actionSet) {
  const std::shared_ptr<Instance> inst = FindInstance(instance);
  if (inst == nullptr) return XR_ERROR_HANDLE_INVALID;
  const XrResult result = inst->next.CreateActionSet(instance, createInfo, actionSet);
  if (XR_FAILED(result) || createInfo == nullptr || !inst->intercepting) return result;
  bool recorded = true;
  bool outranks = false;
  uint32_t ownPriority = 0;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    try {
      inst->plan.SetCreated(createInfo->priority);
    } catch (...) {
      // With this priority unknown, a set of the layer's made later could outrank this one.
      recorded = false;
      inst->plan.Fail(layout::kStateOwnActionsFailed);
    }
    outranks = inst->plan.Outranks(createInfo->priority);
    ownPriority = inst->plan.Priority();
  }
  if (!recorded) {
    MXINK_WARN("the app's action set at priority %u could not be recorded (out of memory): unless its MX Ink "
               "suggestion already stands, the layer makes no set, which could outrank this one, and only forwards",
               createInfo->priority);
  }
  if (outranks) {
    MXINK_WARN("the app made an action set at priority %u after the layer's, at %u: on an input both bind in a later "
               "session, the layer's set outranks it",
               createInfo->priority, ownPriority);
  }
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerSuggestInteractionProfileBindings(
    XrInstance instance, const XrInteractionProfileSuggestedBinding* suggestedBindings) {
  const std::shared_ptr<Instance> inst = FindInstance(instance);
  if (inst == nullptr) return XR_ERROR_HANDLE_INVALID;
  if (suggestedBindings == nullptr || !inst->intercepting) {
    return inst->next.SuggestInteractionProfileBindings(instance, suggestedBindings);
  }
  // Held through the app's call and the plan's copy of it, so that an attach on another thread sees both or neither.
  std::lock_guard<std::mutex> suggesting(inst->suggesting);
  const XrResult result = inst->next.SuggestInteractionProfileBindings(instance, suggestedBindings);
  const XrPath profile = suggestedBindings->interactionProfile;
  const char* name = ProfileName(*inst, profile);
  bool stoodAside = false;
  bool kept = true;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    try {
      stoodAside = inst->plan.Suggested(name, profile, suggestedBindings->suggestedBindings,
                                        suggestedBindings->countSuggestedBindings, result);
    } catch (...) {
      // The Touch suggestion the runtime now holds could not be copied, so the layer could only mirror an older one.
      kept = false;
      inst->plan.Fail(layout::kStateSuggestionFailed);
    }
  }
  if (stoodAside) {
    MXINK_LOG("the runtime took the app's own suggestion for MX Ink's profile, so the layer stands aside: it suggests "
              "nothing for MX Ink, answers its profile as it is, and only forwards");
  }
  if (!kept) {
    MXINK_WARN("the app's %s suggestion could not be copied (out of memory), so the layer only forwards", name);
  }
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerAttachSessionActionSets(XrSession session,
                                                            const XrSessionActionSetsAttachInfo* attachInfo) {
  const SessionRef ref = FindSession(session);
  if (ref.instance == nullptr || ref.instance->next.AttachSessionActionSets == nullptr) return XR_ERROR_HANDLE_INVALID;
  Instance& inst = *ref.instance;
  // The layer works only on a list it can read, with a set or more in it, so the app's call goes as it would alone.
  if (ref.session == nullptr || !inst.intercepting || attachInfo == nullptr ||
      attachInfo->type != XR_TYPE_SESSION_ACTION_SETS_ATTACH_INFO || attachInfo->countActionSets == 0 ||
      attachInfo->actionSets == nullptr) {
    return inst.next.AttachSessionActionSets(session, attachInfo);
  }
  // Held through the layer's own work and the forwarded call, which together end the app's suggestions.
  std::lock_guard<std::mutex> suggesting(inst.suggesting);
  AttachStep step;
  bool active;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    step = inst.plan.AtAttach();
    active = inst.plan.PassThrough() == layout::kStateActive;
  }
  OwnActions own;
  PoseSpaces spaces;
  switch (step.kind) {
    case AttachStep::kForward:
      if (active) {
        MXINK_LOG("the app attaches its action sets with no Touch suggestion made, so the layer has nothing to mirror "
                  "and adds nothing");
      }
      return inst.next.AttachSessionActionSets(session, attachInfo);
    case AttachStep::kCreate:
      if (!MakeMxInk(inst, session, step.priority, &own, &spaces)) {
        return inst.next.AttachSessionActionSets(session, attachInfo);
      }
      break;
    case AttachStep::kReuse: {
      {
        std::lock_guard<std::mutex> lock(g.mutex);
        own.set = inst.plan.SetToAttach();
        std::copy(inst.plan.Actions(), inst.plan.Actions() + kOwnActionCount, std::begin(own.actions));
      }
      if (own.set == XR_NULL_HANDLE) return inst.next.AttachSessionActionSets(session, attachInfo);
      if (!CreatePoseSpaces(inst, session, own.actions, &spaces)) {
        MXINK_WARN("without its pose spaces in this session the layer adds nothing to its attach and reads nothing in "
                   "it; its MX Ink suggestion stands, so the app is still told Touch for MX Ink");
        return inst.next.AttachSessionActionSets(session, attachInfo);
      }
      break;
    }
  }
  std::vector<XrActionSet> sets;
  try {
    if (AppendOwnSet(attachInfo->actionSets, attachInfo->countActionSets, own.set)) {
      sets = SetsWithOwn(attachInfo->actionSets, attachInfo->countActionSets, own.set);
    }
  } catch (...) {
    sets.clear();
    MXINK_WARN("the attach could not be built with the layer's set (out of memory)");
  }
  if (sets.empty()) {
    DestroyPoseSpaces(inst, &spaces);
    MXINK_WARN("the app's %u sets are attached alone, and the layer reads nothing in this session",
               attachInfo->countActionSets);
    return inst.next.AttachSessionActionSets(session, attachInfo);
  }
  XrSessionActionSetsAttachInfo withOwn = *attachInfo;
  withOwn.countActionSets = static_cast<uint32_t>(sets.size());
  withOwn.actionSets = sets.data();
  const XrResult result = inst.next.AttachSessionActionSets(session, &withOwn);
  if (RetryWithoutOwn(true, result)) {
    DestroyPoseSpaces(inst, &spaces);
    const XrResult alone = inst.next.AttachSessionActionSets(session, attachInfo);
    MXINK_WARN("attach with the layer's set failed (%d); the app's %u sets were attached alone (%d), and the layer "
               "reads nothing in this session",
               result, attachInfo->countActionSets, alone);
    return alone;
  }
  Session& s = *ref.session;
  s.ownSet = own.set;
  std::copy(std::begin(own.actions), std::end(own.actions), std::begin(s.own));
  s.spaces = spaces;
  s.ownSyncing.store(true, std::memory_order_release);
  PriorityRange app;
  {
    std::lock_guard<std::mutex> lock(g.mutex);
    app = inst.plan.AppPriorities();
  }
  MXINK_LOG("attached the app's %u action sets and the layer's, with its 6 pose spaces (%d): %s at priority %u, the "
            "app's %zu sets so far at %u to %u",
            attachInfo->countActionSets, result, kOwnSetName, step.priority, app.count, app.lowest, app.highest);
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerSyncActions(XrSession session, const XrActionsSyncInfo* syncInfo) {
  const SessionRef ref = FindSession(session);
  if (ref.instance == nullptr || ref.instance->next.SyncActions == nullptr) return XR_ERROR_HANDLE_INVALID;
  const Instance& inst = *ref.instance;
  Session* s = ref.session.get();
  if (s == nullptr || syncInfo == nullptr || !s->ownSyncing.load(std::memory_order_acquire)) {
    return inst.next.SyncActions(session, syncInfo);
  }
  XrActiveActionSet active[kSyncCapacity];
  const uint32_t count =
      ActiveSetsWithOwn(syncInfo->activeActionSets, syncInfo->countActiveActionSets, s->ownSet, active, kSyncCapacity);
  if (count == 0) return inst.next.SyncActions(session, syncInfo);
  XrActionsSyncInfo withOwn = *syncInfo;
  withOwn.countActiveActionSets = count;
  withOwn.activeActionSets = active;
  const XrResult result = inst.next.SyncActions(session, &withOwn);
  if (RetryWithoutOwn(true, result)) {
    s->ownSyncing.store(false);
    const XrResult alone = inst.next.SyncActions(session, syncInfo);
    {
      std::lock_guard<std::mutex> lock(g.snapshotMutex);
      s->ownActionsSynced = false;
      PublishLocked(*s);
    }
    MXINK_WARN("sync with the layer's set failed (%d); the app's sets were synced alone (%d), and the layer's set is "
               "no longer synced in this session",
               result, alone);
    return alone;
  }
  ReadAndPublish(*s, inst);
  if (!s->firstSyncLogged.exchange(true)) MXINK_LOG("first sync with the layer's set (%d)", result);
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerWaitFrame(XrSession session, const XrFrameWaitInfo* frameWaitInfo,
                                              XrFrameState* frameState) {
  const SessionRef ref = FindSession(session);
  if (ref.instance == nullptr || ref.instance->next.WaitFrame == nullptr) return XR_ERROR_HANDLE_INVALID;
  const XrResult result = ref.instance->next.WaitFrame(session, frameWaitInfo, frameState);
  if (XR_SUCCEEDED(result) && frameState != nullptr && ref.session != nullptr) {
    ref.session->predictedDisplayTime.store(frameState->predictedDisplayTime, std::memory_order_relaxed);
  }
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerPollEvent(XrInstance instance, XrEventDataBuffer* eventData) {
  const std::shared_ptr<Instance> inst = FindInstance(instance);
  if (inst == nullptr) return XR_ERROR_HANDLE_INVALID;
  const XrResult result = inst->next.PollEvent(instance, eventData);
  if (result != XR_SUCCESS || eventData == nullptr || !inst->intercepting ||
      eventData->type != XR_TYPE_EVENT_DATA_INTERACTION_PROFILE_CHANGED) {
    return result;
  }
  const auto* changed = reinterpret_cast<const XrEventDataInteractionProfileChanged*>(eventData);
  const SessionRef ref = FindSession(changed->session);
  if (ref.session != nullptr) RefreshProfiles(*ref.session, *ref.instance);
  return result;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerGetCurrentInteractionProfile(XrSession session, XrPath topLevelUserPath,
                                                                 XrInteractionProfileState* interactionProfile) {
  const SessionRef ref = FindSession(session);
  if (ref.instance == nullptr || ref.instance->next.GetCurrentInteractionProfile == nullptr) {
    return XR_ERROR_HANDLE_INVALID;
  }
  const Instance& inst = *ref.instance;
  const XrResult result = inst.next.GetCurrentInteractionProfile(session, topLevelUserPath, interactionProfile);
  if (XR_FAILED(result) || interactionProfile == nullptr || ref.session == nullptr || !inst.intercepting) {
    return result;
  }
  const MirrorNow mirror = Mirroring(inst);
  const XrPath real = interactionProfile->interactionProfile;
  const ProfileAnswer answer = AnswerProfile(real, inst.mxInkProfile, mirror.touch, mirror.mirroring);
  const int hand = HandIndex(inst, topLevelUserPath);
  if (hand >= 0) Record(*ref.session, inst, hand, real, answer);
  interactionProfile->interactionProfile = answer.answer;
  return result;
}

// The loader hands each layer its Android init info (XR_KHR_loader_init) right after negotiation, through
// xrGetInstanceProcAddr. The layer needs none of it, and answering lets the loader go on.
XRAPI_ATTR XrResult XRAPI_CALL LayerInitializeLoader(const XrLoaderInitInfoBaseHeaderKHR* /*loaderInitInfo*/) {
  return XR_SUCCESS;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerGetInstanceProcAddr(XrInstance instance, const char* name,
                                                        PFN_xrVoidFunction* function);

// The layer's own function for `name`, or nullptr to forward the name. xrDestroyInstance is the layer's for every
// instance it knows, so it forgets the instance; the others only while it intercepts, and only where the next layer
// has the function to forward to.
PFN_xrVoidFunction Intercept(const char* name, const Instance& inst) {
  if (std::strcmp(name, "xrDestroyInstance") == 0) {
    return inst.next.DestroyInstance != nullptr ? reinterpret_cast<PFN_xrVoidFunction>(LayerDestroyInstance) : nullptr;
  }
  if (!inst.intercepting) return nullptr;
  const Next& next = inst.next;
  const struct {
    const char* name;
    PFN_xrVoidFunction own;
    bool forwards;
  } intercepted[] = {
      {"xrCreateSession", reinterpret_cast<PFN_xrVoidFunction>(LayerCreateSession), next.CreateSession != nullptr},
      {"xrDestroySession", reinterpret_cast<PFN_xrVoidFunction>(LayerDestroySession), next.DestroySession != nullptr},
      {"xrCreateActionSet", reinterpret_cast<PFN_xrVoidFunction>(LayerCreateActionSet),
       next.CreateActionSet != nullptr},
      {"xrSuggestInteractionProfileBindings",
       reinterpret_cast<PFN_xrVoidFunction>(LayerSuggestInteractionProfileBindings),
       next.SuggestInteractionProfileBindings != nullptr},
      {"xrAttachSessionActionSets", reinterpret_cast<PFN_xrVoidFunction>(LayerAttachSessionActionSets),
       next.AttachSessionActionSets != nullptr},
      {"xrSyncActions", reinterpret_cast<PFN_xrVoidFunction>(LayerSyncActions), next.SyncActions != nullptr},
      {"xrWaitFrame", reinterpret_cast<PFN_xrVoidFunction>(LayerWaitFrame), next.WaitFrame != nullptr},
      {"xrPollEvent", reinterpret_cast<PFN_xrVoidFunction>(LayerPollEvent), next.PollEvent != nullptr},
      {"xrGetCurrentInteractionProfile", reinterpret_cast<PFN_xrVoidFunction>(LayerGetCurrentInteractionProfile),
       next.GetCurrentInteractionProfile != nullptr},
  };
  for (const auto& entry : intercepted) {
    if (std::strcmp(name, entry.name) == 0) return entry.forwards ? entry.own : nullptr;
  }
  return nullptr;
}

XRAPI_ATTR XrResult XRAPI_CALL LayerGetInstanceProcAddr(XrInstance instance, const char* name,
                                                        PFN_xrVoidFunction* function) {
  if (name == nullptr || function == nullptr) return XR_ERROR_VALIDATION_FAILURE;
  *function = nullptr;
  // Answered for completeness, with the layer's own: the Khronos loader never asks a layer for this name, since its
  // dispatch table keeps the topmost layer's (GeneratedXrPopulateDispatchTable) and it answers the name itself
  // (LoaderXrGetInstanceProcAddr).
  if (std::strcmp(name, "xrGetInstanceProcAddr") == 0) {
    *function = reinterpret_cast<PFN_xrVoidFunction>(LayerGetInstanceProcAddr);
    return XR_SUCCESS;
  }
  if (instance == XR_NULL_HANDLE && std::strcmp(name, "xrInitializeLoaderKHR") == 0) {
    *function = reinterpret_cast<PFN_xrVoidFunction>(LayerInitializeLoader);
    return XR_SUCCESS;
  }
  const std::shared_ptr<Instance> inst = instance == XR_NULL_HANDLE ? nullptr : FindInstance(instance);
  if (inst == nullptr) {
    const PFN_xrGetInstanceProcAddr next = g.nextGetInstanceProcAddr.load();
    return next != nullptr ? next(instance, name, function) : XR_ERROR_HANDLE_INVALID;
  }
  if (const PFN_xrVoidFunction own = Intercept(name, *inst)) {
    *function = own;
    return XR_SUCCESS;
  }
  return inst->next.GetInstanceProcAddr(instance, name, function);
}

// Whether the runtime offers the extension, from the next layer's xrEnumerateInstanceExtensionProperties (the
// loader's next is the runtime's). kUnknown when the list cannot be read: the layer then asks for the extension and
// falls back to the app's own list if that fails.
enum class Offer { kYes, kNo, kUnknown };

Offer RuntimeOffers(PFN_xrGetInstanceProcAddr next) {
  PFN_xrEnumerateInstanceExtensionProperties enumerate = nullptr;
  if (!Load(next, XR_NULL_HANDLE, "xrEnumerateInstanceExtensionProperties", &enumerate)) return Offer::kUnknown;
  uint32_t count = 0;
  if (XR_FAILED(enumerate(nullptr, 0, &count, nullptr))) return Offer::kUnknown;
  if (count == 0) return Offer::kNo;
  try {
    std::vector<XrExtensionProperties> properties(count, Make<XrExtensionProperties>(XR_TYPE_EXTENSION_PROPERTIES));
    if (XR_FAILED(enumerate(nullptr, count, &count, properties.data()))) return Offer::kUnknown;
    const uint32_t listed = std::min<uint32_t>(count, static_cast<uint32_t>(properties.size()));
    return ListsExtension(properties.data(), listed, kExtension) ? Offer::kYes : Offer::kNo;
  } catch (...) {
    return Offer::kUnknown;
  }
}

XRAPI_ATTR XrResult XRAPI_CALL LayerCreateApiLayerInstance(const XrInstanceCreateInfo* info,
                                                           const XrApiLayerCreateInfo* apiLayerInfo,
                                                           XrInstance* instance) {
  if (apiLayerInfo == nullptr || apiLayerInfo->structType != XR_LOADER_INTERFACE_STRUCT_API_LAYER_CREATE_INFO ||
      apiLayerInfo->structVersion != XR_API_LAYER_CREATE_INFO_STRUCT_VERSION ||
      apiLayerInfo->structSize != sizeof(XrApiLayerCreateInfo)) {
    MXINK_WARN("xrCreateApiLayerInstance: the loader's create info is not the one these headers describe");
    return XR_ERROR_INITIALIZATION_FAILED;
  }
  const XrApiLayerNextInfo* nextInfo = apiLayerInfo->nextInfo;
  if (nextInfo == nullptr || nextInfo->structType != XR_LOADER_INTERFACE_STRUCT_API_LAYER_NEXT_INFO ||
      nextInfo->structVersion != XR_API_LAYER_NEXT_INFO_STRUCT_VERSION ||
      nextInfo->structSize != sizeof(XrApiLayerNextInfo) || nextInfo->nextGetInstanceProcAddr == nullptr ||
      nextInfo->nextCreateApiLayerInstance == nullptr) {
    MXINK_WARN("xrCreateApiLayerInstance: the loader gave no next layer to call down to");
    return XR_ERROR_INITIALIZATION_FAILED;
  }
  if (std::strncmp(nextInfo->layerName, kLayerName, XR_MAX_API_LAYER_NAME_SIZE) != 0) {
    MXINK_WARN("xrCreateApiLayerInstance: the loader's next info names %.*s, not %s; following it all the same",
               XR_MAX_API_LAYER_NAME_SIZE, nextInfo->layerName, kLayerName);
  }

  // The standard advance: the next layer gets this create info with the next info after this layer's.
  XrApiLayerCreateInfo nextApiLayerInfo = *apiLayerInfo;
  nextApiLayerInfo.nextInfo = nextInfo->next;
  const PFN_xrGetInstanceProcAddr nextGetInstanceProcAddr = nextInfo->nextGetInstanceProcAddr;
  const PFN_xrCreateApiLayerInstance nextCreate = nextInfo->nextCreateApiLayerInstance;
  g.nextGetInstanceProcAddr.store(nextGetInstanceProcAddr);
  if (info == nullptr || instance == nullptr) return nextCreate(info, &nextApiLayerInfo, instance);

  int passThrough = layout::kStateActive;
  XrResult result;
  XrResult refused = XR_SUCCESS;
  if (RuntimeOffers(nextGetInstanceProcAddr) == Offer::kNo) {
    passThrough = layout::kStateExtensionMissing;
    result = nextCreate(info, &nextApiLayerInfo, instance);
  } else {
    // `names` points at the app's strings and at kExtension, which outlive the call.
    std::vector<const char*> names;
    try {
      names = ExtensionsWith(info->enabledExtensionNames, info->enabledExtensionCount, kExtension);
    } catch (...) {
      names.clear();
    }
    if (names.empty()) {
      passThrough = layout::kStateExtensionListUnread;
      result = nextCreate(info, &nextApiLayerInfo, instance);
    } else {
      XrInstanceCreateInfo withExtension = *info;
      withExtension.enabledExtensionCount = static_cast<uint32_t>(names.size());
      withExtension.enabledExtensionNames = names.data();
      result = nextCreate(&withExtension, &nextApiLayerInfo, instance);
      if (XR_FAILED(result)) {
        refused = result;
        passThrough = layout::kStateInstanceRefused;
        result = nextCreate(info, &nextApiLayerInfo, instance);
      }
    }
  }
  if (XR_FAILED(result)) return result;

  std::shared_ptr<Instance> created;
  try {
    created = std::make_shared<Instance>();
  } catch (...) {
    MXINK_WARN("instance created, but it could not be recorded (out of memory), so the layer only forwards");
    return result;
  }
  created->handle = *instance;
  const bool loaded = LoadNext(nextGetInstanceProcAddr, *instance, &created->next);
  if (passThrough == layout::kStateActive && (!loaded || !ReadPaths(created.get()))) {
    passThrough = layout::kStateSetupFailed;
  }
  created->intercepting = passThrough == layout::kStateActive;
  if (passThrough != layout::kStateActive) created->plan.Fail(passThrough);
  try {
    std::lock_guard<std::mutex> lock(g.mutex);
    g.instances[*instance] = created;
    g.latest = created;
  } catch (...) {
    MXINK_WARN("instance created, but it could not be recorded (out of memory), so the layer only forwards");
    return result;
  }

  switch (passThrough) {
    case layout::kStateActive:
      MXINK_LOG("instance created with %s on", kExtension);
      break;
    case layout::kStateExtensionMissing:
      MXINK_LOG("instance created with %s off: the runtime does not offer it, so the layer only forwards", kExtension);
      break;
    case layout::kStateInstanceRefused:
      MXINK_WARN("instance created with %s off: creating it with the extension failed (%d), so it was created as the "
                 "app asked and the layer only forwards",
                 kExtension, refused);
      break;
    case layout::kStateExtensionListUnread:
      MXINK_WARN("instance created with %s off: the app's extension list could not be read, so the layer only "
                 "forwards",
                 kExtension);
      break;
    default:
      MXINK_WARN("instance created with %s on, but the next layer's functions or the paths could not be read, so the "
                 "layer only forwards",
                 kExtension);
      break;
  }
  return result;
}

}  // namespace

int CurrentState() {
  LayerFlags flags{g.negotiated.load(), false, layout::kStateActive, false};
  std::lock_guard<std::mutex> lock(g.mutex);
  if (g.latest != nullptr) {
    flags.hasInstance = true;
    flags.passThrough = g.latest->plan.PassThrough();
    flags.mxInkSuggested = g.latest->plan.MxInkSuggested();
  }
  return LayerState(flags);
}

int64_t CopySnapshot(float* out) {
  std::lock_guard<std::mutex> lock(g.snapshotMutex);
  std::copy(std::begin(g.snapshot), std::end(g.snapshot), out);
  return g.sequence;
}

}  // namespace ci_mxink

// The loader's entry point, the only OpenXR symbol the library exports (mxink/exports.map). It checks the loader's
// structures against these headers, and answers with this layer's xrGetInstanceProcAddr and xrCreateApiLayerInstance.
extern "C" __attribute__((visibility("default"))) XRAPI_ATTR XrResult XRAPI_CALL xrNegotiateLoaderApiLayerInterface(
    const XrNegotiateLoaderInfo* loaderInfo, const char* layerName, XrNegotiateApiLayerRequest* apiLayerRequest) {
  using namespace ci_mxink;
  if (loaderInfo == nullptr || apiLayerRequest == nullptr ||
      loaderInfo->structType != XR_LOADER_INTERFACE_STRUCT_LOADER_INFO ||
      loaderInfo->structVersion != XR_LOADER_INFO_STRUCT_VERSION ||
      loaderInfo->structSize != sizeof(XrNegotiateLoaderInfo) ||
      apiLayerRequest->structType != XR_LOADER_INTERFACE_STRUCT_API_LAYER_REQUEST ||
      apiLayerRequest->structVersion != XR_API_LAYER_INFO_STRUCT_VERSION ||
      apiLayerRequest->structSize != sizeof(XrNegotiateApiLayerRequest)) {
    MXINK_WARN("negotiation refused: the loader's structures are not the ones these headers describe");
    return XR_ERROR_INITIALIZATION_FAILED;
  }
  if (!LoaderAdmits(loaderInfo->minInterfaceVersion, loaderInfo->maxInterfaceVersion, loaderInfo->minApiVersion,
                    loaderInfo->maxApiVersion)) {
    MXINK_WARN("negotiation refused: the loader takes interface %u to %u and API %u.%u to %u.%u, and the layer "
               "speaks interface %u from API 1.0",
               loaderInfo->minInterfaceVersion, loaderInfo->maxInterfaceVersion,
               static_cast<unsigned>(XR_VERSION_MAJOR(loaderInfo->minApiVersion)),
               static_cast<unsigned>(XR_VERSION_MINOR(loaderInfo->minApiVersion)),
               static_cast<unsigned>(XR_VERSION_MAJOR(loaderInfo->maxApiVersion)),
               static_cast<unsigned>(XR_VERSION_MINOR(loaderInfo->maxApiVersion)), XR_CURRENT_LOADER_API_LAYER_VERSION);
    return XR_ERROR_INITIALIZATION_FAILED;
  }
  if (layerName == nullptr || std::strncmp(layerName, kLayerName, XR_MAX_API_LAYER_NAME_SIZE) != 0) {
    MXINK_WARN("the loader negotiates for %s, not %s; answering all the same",
               layerName != nullptr ? layerName : "no layer name", kLayerName);
  }
  const XrVersion apiVersion = LayerApiVersion(loaderInfo->maxApiVersion);
  apiLayerRequest->layerInterfaceVersion = XR_CURRENT_LOADER_API_LAYER_VERSION;
  apiLayerRequest->layerApiVersion = apiVersion;
  apiLayerRequest->getInstanceProcAddr = LayerGetInstanceProcAddr;
  apiLayerRequest->createApiLayerInstance = LayerCreateApiLayerInstance;
  g.negotiated.store(true);
  MXINK_LOG("negotiated with the OpenXR loader as %s: interface %u, API %u.%u.%u", kLayerName,
            XR_CURRENT_LOADER_API_LAYER_VERSION, static_cast<unsigned>(XR_VERSION_MAJOR(apiVersion)),
            static_cast<unsigned>(XR_VERSION_MINOR(apiVersion)), static_cast<unsigned>(XR_VERSION_PATCH(apiVersion)));
  return XR_SUCCESS;
}
