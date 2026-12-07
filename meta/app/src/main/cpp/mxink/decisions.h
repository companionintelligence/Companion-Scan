// The MX Ink layer's decisions that are not about paths (those are in mirror.h): the instance's extension list, when
// and from what the layer makes its MX Ink suggestion (MxInkPlan), the lists the layer attaches and syncs with its own
// set added and when to call again without it, its set's priority, the interaction profile the app is told, the dock
// latch, the negotiation's versions and the state Kotlin reads. None of them makes an OpenXR runtime call, so the host
// tests (src/test/cpp) compile them on their own; layer.cpp calls them.
#ifndef CI_MXINK_DECISIONS_H
#define CI_MXINK_DECISIONS_H

#include <openxr/openxr.h>

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "mirror.h"
#include "snapshot_layout.h"

namespace ci_mxink {

// The extensions to create the instance with: the app's `names` in their order, then `extension` unless the app already
// names it, so it is never there twice. The pointers are the app's and `extension` itself, which the caller keeps alive
// for the call. Empty when the app's list cannot be read (a count with no array, or a null name): the layer then leaves
// the app's call as it is. A readable list never gives an empty result, since `extension` is in it.
std::vector<const char*> ExtensionsWith(const char* const* names, uint32_t count, const char* extension);

// Whether `name` is among the `count` extensions a runtime lists.
bool ListsExtension(const XrExtensionProperties* extensions, uint32_t count, const char* name);

// Whether to attach the layer's own set (`own`) after the app's sets: only when it exists, and the app's list is
// readable, not empty and without it, so the app's call succeeds or fails as it would have alone.
bool AppendOwnSet(const XrActionSet* appSets, uint32_t count, XrActionSet own);

// The app's sets in their order, then the layer's own.
std::vector<XrActionSet> SetsWithOwn(const XrActionSet* appSets, uint32_t count, XrActionSet own);

// Whether to sync the layer's own set too: only when the app's list is readable and one more fits in the `capacity`
// the layer keeps for it, so a sync allocates nothing.
bool AppendOwnActiveSet(const XrActiveActionSet* appSets, uint32_t count, uint32_t capacity);

// Fills `out` with the app's active sets in their order, then the layer's own with XR_NULL_PATH, for every subaction
// path. Returns how many it wrote, or 0 when they do not fit in `capacity`.
uint32_t ActiveSetsWithOwn(const XrActiveActionSet* appSets, uint32_t count, XrActionSet own, XrActiveActionSet* out,
                           uint32_t capacity);

// After an attach or a sync made with the layer's own set added: whether to call again with the app's list unchanged.
// It is when that call failed. The second call's result is the app's, and the own set is then dropped for the session
// (attach) or no longer synced in it (sync).
bool RetryWithoutOwn(bool ownAppended, XrResult result);

// The layer's own set's priority: the lowest the app gave any of its sets, or 0 when it made none. It is never above
// any of them: on an input both bind, equal priorities both receive it, and a lower set loses only its own reading.
uint32_t OwnSetPriority(const std::vector<uint32_t>& appPriorities);

// The app's suggestion that the layer's MX Ink suggestion mirrors: the last the runtime took for the Touch profile to
// mirror (IsMirrorSource), copied as the app gave it.
struct TouchSuggestion {
  std::string profile;                             // the interaction profile's name, "" while there is none
  XrPath path = XR_NULL_PATH;                      // the same profile, as a path
  std::vector<XrActionSuggestedBinding> bindings;  // in the app's order
};

// What the layer does at an xrAttachSessionActionSets, before it forwards the call (MxInkPlan::AtAttach).
struct AttachStep {
  enum Kind {
    kForward,  // nothing: the app's list goes alone
    kCreate,   // make the set at `priority`, its actions and the session's pose spaces, suggest MX Ink from
               // MxInkPlan::Touch, then add the set to the list
    kReuse,    // the set and the MX Ink suggestion stand from an earlier attach: make the session's pose spaces, then
               // add the set to the list
  };
  Kind kind;
  uint32_t priority;  // the set's: the one to make it at (kCreate) or the one it has (kReuse); 0 for kForward
};

// The priorities of the action sets the app made, for the log: how many, the lowest and the highest (0 for none).
struct PriorityRange {
  size_t count;
  uint32_t lowest;
  uint32_t highest;
};

// The layer's MX Ink suggestion for one instance, and what decides it. The layer makes it at the instance's first
// xrAttachSessionActionSets, before forwarding that call, which is the last point a suggestion is allowed: so its set
// takes the lowest priority of every set the app made by then, and its bindings mirror the app's last Touch suggestion.
// Until then the app's suggestions reach the runtime unchanged and at once, and the layer keeps a copy of the Touch
// one. Every failure of the layer's own work at that attach leaves the instance only forwarding, with nothing
// suggested. layer.cpp keeps one plan per instance, tells it what the app did and how the layer's own calls went, and
// makes the calls it decides on; the plan makes none itself.
class MxInkPlan {
 public:
  // The app made an action set at `priority`. Throws only std::bad_alloc, and then records nothing.
  void SetCreated(uint32_t priority);

  // The runtime answered `result` to an app suggestion for the interaction profile `profile` (by name: "" for one the
  // layer does not know) at `path`, with `count` `bindings`. A refused one replaces nothing at the runtime, so it
  // changes nothing here either. An accepted one for MX Ink's profile makes the layer stand aside, since the app binds
  // the stylus itself. An accepted one for the Touch profile to mirror is kept in place of the one kept before, until
  // the layer's own suggestion is made. Returns whether the layer stood aside with this call. Throws only
  // std::bad_alloc, and then keeps what it kept before.
  bool Suggested(std::string_view profile, XrPath path, const XrActionSuggestedBinding* bindings, uint32_t count,
                 XrResult result);

  // What to do at an attach: kForward while the layer only forwards, or when no Touch suggestion was kept; kReuse once
  // the layer's MX Ink suggestion stands; else kCreate, at the lowest priority of every set the app made, or 0.
  AttachStep AtAttach() const;

  // The Touch suggestion kept, which a kCreate step mirrors.
  const TouchSuggestion& Touch() const { return touch_; }

  // The layer's MX Ink suggestion stands, mirroring the Touch profile `mirrored`, with its set `set` made at `priority`
  // and its kOwnActionCount `actions`.
  void Stands(XrActionSet set, const XrAction* actions, uint32_t priority, XrPath mirrored);

  // The layer's own work failed, or the instance was made without it, for `reason` (a layout::kState… code): from now
  // on the layer only forwards for the instance. The first reason is kept. Once the layer's MX Ink suggestion stands it
  // cannot be withdrawn, and the app must still be told Touch for it, so a failure then changes nothing here: it costs
  // only the session it happens in.
  void Fail(int reason);

  // The instance ends, and the layer destroys its set: Set() and SetToAttach() are XR_NULL_HANDLE from now on.
  void ForgetSet();

  // The set to add to an attach: the layer's while its MX Ink suggestion stands and it has neither stood aside nor
  // failed; else XR_NULL_HANDLE, and the app's list goes alone.
  XrActionSet SetToAttach() const;

  // Whether the layer's set, made before, outranks a set the app makes now at `priority`: on an input both bind, the
  // app's set then reads inactive.
  bool Outranks(uint32_t priority) const;

  // Whether the app is told the mirrored Touch profile, MirroredTouch(), for MX Ink's: while the layer's MX Ink
  // suggestion stands and it has neither stood aside nor failed.
  bool Mirroring() const;
  XrPath MirroredTouch() const { return mirrored_; }

  int PassThrough() const { return passThrough_; }  // why the layer only forwards, or layout::kStateActive
  bool MxInkSuggested() const { return mxInkSuggested_; }
  XrActionSet Set() const { return set_; }  // the layer's set once made, whatever happened since
  const XrAction* Actions() const { return actions_; }
  uint32_t Priority() const { return priority_; }
  PriorityRange AppPriorities() const;

 private:
  std::vector<uint32_t> appPriorities_;  // of every action set the app made
  TouchSuggestion touch_;
  int passThrough_ = layout::kStateActive;
  bool mxInkSuggested_ = false;
  XrPath mirrored_ = XR_NULL_PATH;
  XrActionSet set_ = XR_NULL_HANDLE;
  uint32_t priority_ = 0;
  XrAction actions_[kOwnActionCount] = {};
};

// What xrGetCurrentInteractionProfile tells the app for a hand.
struct ProfileAnswer {
  XrPath answer;
  bool answeredAsTouch;
};

// The runtime's `real` answer, unless it is MX Ink's profile (`mxInk`) while the layer mirrors (its MX Ink suggestion
// stands, and it has not stood aside); then the Touch profile it mirrors (`touch`), which Spatial SDK knows. Any other
// answer passes unchanged.
ProfileAnswer AnswerProfile(XrPath real, XrPath mxInk, XrPath touch, bool mirroring);

// The docked state kept for a hand. MX Ink's dock input reads true only just before the stylus goes inactive, so the
// reading is kept: set when the dock reads true while active, cleared when the stylus is active out of its dock, and
// otherwise left as it was.
bool DockedLatch(bool latched, bool active, bool docked);

// Whether the loader's ranges admit this layer: its interface version (XR_CURRENT_LOADER_API_LAYER_VERSION) is in
// [minInterface, maxInterface], and the API versions overlap from 1.0 up to the headers' XR_CURRENT_API_VERSION.
bool LoaderAdmits(uint32_t minInterface, uint32_t maxInterface, XrVersion minApi, XrVersion maxApi);

// The API version the layer answers negotiation with: XR_CURRENT_API_VERSION, or the loader's maxApiVersion when that
// is lower, since the loader in Spatial SDK may be older than these headers.
XrVersion LayerApiVersion(XrVersion loaderMaxApi);

// What the layer's state comes from (layout's kState… codes).
struct LayerFlags {
  bool negotiated;
  bool hasInstance;
  int passThrough;      // the reason the instance only forwards, or layout::kStateActive when there is none
  bool mxInkSuggested;  // an MX Ink suggestion of the layer's stands at the runtime
};

// The state Kotlin reads: not negotiated, no instance, the reason the instance only forwards, active once an MX Ink
// suggestion of the layer's stands, or none yet (kStateNoTouchSuggestion: no attach yet, or no Touch suggestion by it).
int LayerState(const LayerFlags& flags);

}  // namespace ci_mxink

#endif  // CI_MXINK_DECISIONS_H
