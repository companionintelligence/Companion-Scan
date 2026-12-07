// Host tests for the MX Ink layer's decisions (meta/app/src/main/cpp/mxink/): the mirror table for each hand, the
// extension list, when and from what the layer makes its MX Ink suggestion, the attach and sync lists with their retry
// decisions, the priority, the profile answer and the snapshot layout. They make no OpenXR runtime call, so this Mac's
// clang++ builds them against the vendored headers; run_host_tests.sh beside this file says how.
#include <cstdint>
#include <cstdio>
#include <sstream>
#include <string>
#include <vector>

#include "decisions.h"
#include "mirror.h"
#include "snapshot.h"
#include "snapshot_layout.h"

using namespace ci_mxink;

namespace {

int failedChecks = 0;

template <typename T>
std::string Show(const T& value) {
  std::ostringstream out;
  out << value;
  return out.str();
}

std::string Show(const std::string& value) { return '"' + value + '"'; }

void Fail(const char* file, int line, const std::string& what) {
  ++failedChecks;
  std::fprintf(stderr, "    %s:%d: %s\n", file, line, what.c_str());
}

#define CHECK(condition)                                         \
  do {                                                           \
    if (!(condition)) Fail(__FILE__, __LINE__, #condition);      \
  } while (0)

#define CHECK_EQ(expected, actual)                                                                    \
  do {                                                                                                \
    const auto& expectedValue = (expected);                                                           \
    const auto& actualValue = (actual);                                                               \
    if (!(expectedValue == actualValue)) {                                                            \
      Fail(__FILE__, __LINE__, std::string(#actual) + " is " + Show(actualValue) + ", not " + Show(expectedValue)); \
    }                                                                                                 \
  } while (0)

int passed = 0;
int failed = 0;

void Test(const char* sentence, void (*body)()) {
  failedChecks = 0;
  body();
  if (failedChecks == 0) {
    ++passed;
    std::printf("ok   %s\n", sentence);
  } else {
    ++failed;
    std::printf("FAIL %s\n", sentence);
  }
}

// Stand-ins for handles the runtime would make; only their identity matters here.
template <typename Handle>
Handle Fake(uintptr_t value) {
  return reinterpret_cast<Handle>(value);
}

const std::string kRight = "/user/hand/right/";
const std::string kLeft = "/user/hand/left/";

// Stand-ins for the paths of the interaction profiles the plan tells apart.
constexpr XrPath kMxInkPath = 11;
constexpr XrPath kTouchPath = 22;
constexpr XrPath kTouchPlusPath = 23;
constexpr XrPath kHandsPath = 33;

// Two of the app's Touch bindings, as it would suggest them.
const XrActionSuggestedBinding kTouchBindings[] = {{Fake<XrAction>(0x10), 101}, {Fake<XrAction>(0x11), 102}};

// The layer's own actions, as made at the attach.
struct FakeOwn {
  XrAction actions[kOwnActionCount];
  FakeOwn() {
    for (int i = 0; i < kOwnActionCount; ++i) actions[i] = Fake<XrAction>(0x100 + i);
  }
};

// The state Kotlin would read for an instance with this plan.
int StateOf(const MxInkPlan& plan) { return LayerState({true, true, plan.PassThrough(), plan.MxInkSuggested()}); }

// What every Touch component Spatial SDK might bind maps to in one hand, "" for not mirrored.
void MirrorsInBothHands(const char* touch, const char* mxInk) {
  CHECK_EQ(mxInk[0] == '\0' ? std::string() : kRight + mxInk, MirrorPath(kRight + touch));
  CHECK_EQ(mxInk[0] == '\0' ? std::string() : kLeft + mxInk, MirrorPath(kLeft + touch));
}

}  // namespace

int main() {
  // --- The mirror table. ---

  Test("the right hand mirrors trigger, squeeze, A, B, the aim and grip poses and haptics by Logitech's legacy mapping",
       [] {
         CHECK_EQ(kRight + "input/cluster_middle_logitech/force", MirrorPath(kRight + "input/trigger/value"));
         CHECK_EQ(kRight + "input/cluster_front_logitech/click", MirrorPath(kRight + "input/squeeze/value"));
         CHECK_EQ(kRight + "input/cluster_back_logitech/click", MirrorPath(kRight + "input/a/click"));
         CHECK_EQ(kRight + "input/cluster_back_logitech/double_tap_logitech", MirrorPath(kRight + "input/b/click"));
         CHECK_EQ(kRight + "input/aim/pose", MirrorPath(kRight + "input/aim/pose"));
         CHECK_EQ(kRight + "input/grip/pose", MirrorPath(kRight + "input/grip/pose"));
         CHECK_EQ(kRight + "output/haptic", MirrorPath(kRight + "output/haptic"));
       });

  Test("the left hand mirrors X and Y where the right mirrors A and B, and the rest alike", [] {
    CHECK_EQ(kLeft + "input/cluster_middle_logitech/force", MirrorPath(kLeft + "input/trigger/value"));
    CHECK_EQ(kLeft + "input/cluster_front_logitech/click", MirrorPath(kLeft + "input/squeeze/value"));
    CHECK_EQ(kLeft + "input/cluster_back_logitech/click", MirrorPath(kLeft + "input/x/click"));
    CHECK_EQ(kLeft + "input/cluster_back_logitech/double_tap_logitech", MirrorPath(kLeft + "input/y/click"));
    CHECK_EQ(kLeft + "input/aim/pose", MirrorPath(kLeft + "input/aim/pose"));
    CHECK_EQ(kLeft + "input/grip/pose", MirrorPath(kLeft + "input/grip/pose"));
    CHECK_EQ(kLeft + "output/haptic", MirrorPath(kLeft + "output/haptic"));
  });

  Test("A and B are not mirrored in the left hand, nor X and Y in the right, where a Touch controller has none", [] {
    CHECK_EQ(std::string(), MirrorPath(kLeft + "input/a/click"));
    CHECK_EQ(std::string(), MirrorPath(kLeft + "input/b/click"));
    CHECK_EQ(std::string(), MirrorPath(kRight + "input/x/click"));
    CHECK_EQ(std::string(), MirrorPath(kRight + "input/y/click"));
  });

  Test("nothing else is mirrored: no thumbstick, menu, system, touch, thumbrest, trigger touch or trigger force", [] {
    for (const char* touch : {"input/thumbstick", "input/thumbstick/x", "input/thumbstick/y", "input/thumbstick/click",
                              "input/thumbstick/touch", "input/menu/click", "input/system/click", "input/trigger/touch",
                              "input/trigger/force", "input/trigger/proximity_meta", "input/thumbrest/touch",
                              "input/thumbrest/force", "input/a/touch", "input/b/touch", "input/x/touch",
                              "input/y/touch", "input/squeeze/force", "input/trigger", "input/squeeze",
                              "input/aim", "input/grip", "input/palm_ext/pose", "input/thumb_meta/proximity_meta",
                              "output/haptic_trigger", "output/haptic_thumb"}) {
      MirrorsInBothHands(touch, "");
    }
  });

  Test("an unknown or malformed path is ignored", [] {
    CHECK_EQ(std::string(), MirrorPath(""));
    CHECK_EQ(std::string(), MirrorPath(kRight + "input/unknown/click"));
    CHECK_EQ(std::string(), MirrorPath("/user/head/input/system/click"));
    CHECK_EQ(std::string(), MirrorPath("/user/gamepad/input/trigger_right/value"));
    CHECK_EQ(std::string(), MirrorPath("/user/hand/right"));
    CHECK_EQ(std::string(), MirrorPath(kRight));
    CHECK_EQ(std::string(), MirrorPath("/user/hand/rightinput/trigger/value"));
    CHECK_EQ(std::string(), MirrorPath("/user/hand/both/input/trigger/value"));
    CHECK_EQ(std::string(), MirrorPath(kRight + "input/trigger/value/extra"));
    CHECK_EQ(std::string(), MirrorPath("input/trigger/value"));
  });

  Test("the MX Ink suggestion lists the mirrored bindings in the app's order, then the layer's own, left hand first",
       [] {
         const XrAction trigger = Fake<XrAction>(0x10);
         const XrAction aim = Fake<XrAction>(0x20);
         const XrAction thumbstick = Fake<XrAction>(0x30);
         XrAction own[kOwnActionCount];
         for (int i = 0; i < kOwnActionCount; ++i) own[i] = Fake<XrAction>(0x100 + i);
         const std::vector<Binding> touch = {
             {trigger, kRight + "input/trigger/value"},
             {thumbstick, kRight + "input/thumbstick"},
             {aim, kLeft + "input/aim/pose"},
             {trigger, kRight + "input/trigger/value"},  // listed twice by the app: suggested once
             {XR_NULL_HANDLE, kRight + "input/squeeze/value"},
         };
         const std::vector<Binding> bindings = MxInkBindings(touch, own);
         CHECK_EQ(static_cast<size_t>(2 + 2 * kOwnActionCount), bindings.size());
         if (bindings.size() != static_cast<size_t>(2 + 2 * kOwnActionCount)) return;
         CHECK(bindings[0].action == trigger);
         CHECK_EQ(kRight + "input/cluster_middle_logitech/force", bindings[0].path);
         CHECK(bindings[1].action == aim);
         CHECK_EQ(kLeft + "input/aim/pose", bindings[1].path);
         for (int i = 0; i < kOwnActionCount; ++i) {
           CHECK(bindings[2 + i].action == own[i]);
           CHECK_EQ(kLeft + kOwnActions[i].component, bindings[2 + i].path);
           CHECK(bindings[2 + kOwnActionCount + i].action == own[i]);
           CHECK_EQ(kRight + kOwnActions[i].component, bindings[2 + kOwnActionCount + i].path);
         }
       });

  Test("without its own actions, the MX Ink suggestion is the mirror alone", [] {
    const std::vector<Binding> touch = {{Fake<XrAction>(0x10), kLeft + "input/x/click"}};
    const std::vector<Binding> bindings = MxInkBindings(touch, nullptr);
    CHECK_EQ(static_cast<size_t>(1), bindings.size());
    if (!bindings.empty()) CHECK_EQ(kLeft + "input/cluster_back_logitech/click", bindings[0].path);
  });

  Test("the layer's own actions read the tip, the middle button, the front and back buttons, the dock and three poses",
       [] {
         CHECK_EQ(std::string("tip_force"), std::string(kOwnActions[kOwnTipForce].name));
         CHECK_EQ(std::string("input/tip_logitech/force"), std::string(kOwnActions[kOwnTipForce].component));
         CHECK(kOwnActions[kOwnTipForce].type == XR_ACTION_TYPE_FLOAT_INPUT);
         CHECK_EQ(std::string("middle_force"), std::string(kOwnActions[kOwnMiddleForce].name));
         CHECK_EQ(std::string("input/cluster_middle_logitech/force"),
                  std::string(kOwnActions[kOwnMiddleForce].component));
         CHECK(kOwnActions[kOwnMiddleForce].type == XR_ACTION_TYPE_FLOAT_INPUT);
         const struct {
           int index;
           const char* name;
           const char* component;
         } booleans[] = {
             {kOwnFrontClick, "front_click", "input/cluster_front_logitech/click"},
             {kOwnFrontDoubleTap, "front_double_tap", "input/cluster_front_logitech/double_tap_logitech"},
             {kOwnBackClick, "back_click", "input/cluster_back_logitech/click"},
             {kOwnBackDoubleTap, "back_double_tap", "input/cluster_back_logitech/double_tap_logitech"},
             {kOwnDocked, "docked", "input/dock_logitech/docked_logitech"},
         };
         for (const auto& expected : booleans) {
           CHECK_EQ(std::string(expected.name), std::string(kOwnActions[expected.index].name));
           CHECK_EQ(std::string(expected.component), std::string(kOwnActions[expected.index].component));
           CHECK(kOwnActions[expected.index].type == XR_ACTION_TYPE_BOOLEAN_INPUT);
         }
         const struct {
           int index;
           const char* name;
           const char* component;
         } poses[] = {
             {kOwnTipPose, "tip_pose", "input/tip_logitech/pose"},
             {kOwnAimPose, "aim_pose", "input/aim/pose"},
             {kOwnGripPose, "grip_pose", "input/grip/pose"},
         };
         for (const auto& expected : poses) {
           CHECK_EQ(std::string(expected.name), std::string(kOwnActions[expected.index].name));
           CHECK_EQ(std::string(expected.component), std::string(kOwnActions[expected.index].component));
           CHECK(kOwnActions[expected.index].type == XR_ACTION_TYPE_POSE_INPUT);
         }
         CHECK_EQ(10, static_cast<int>(kOwnActionCount));
       });

  Test("oculus/touch_controller is the Touch profile mirrored, else the first of touch_controller_plus and _pro", [] {
    CHECK(IsMirrorSource("", kTouchProfile));
    CHECK(IsMirrorSource(kTouchPlusProfile, kTouchProfile));
    CHECK(IsMirrorSource(kTouchProfile, kTouchProfile));
    CHECK(IsMirrorSource("", kTouchPlusProfile));
    CHECK(IsMirrorSource("", kTouchProProfile));
    CHECK(IsMirrorSource(kTouchProProfile, kTouchProProfile));
    CHECK(!IsMirrorSource(kTouchProProfile, kTouchPlusProfile));
    CHECK(!IsMirrorSource(kTouchProfile, kTouchPlusProfile));
    CHECK(!IsMirrorSource(kTouchProfile, kTouchProProfile));
    CHECK(!IsMirrorSource("", kHandInteractionProfile));
    CHECK(!IsMirrorSource("", "/interaction_profiles/ext/eye_gaze_interaction"));
    CHECK(!IsMirrorSource("", kMxInkProfile));
  });

  // --- The extension list. ---

  Test("the extension is added once, after the app's own, which keep their order", [] {
    const char* app[] = {"XR_KHR_android_create_instance", "XR_FB_passthrough", "XR_EXT_hand_tracking"};
    const std::vector<const char*> names = ExtensionsWith(app, 3, "XR_LOGITECH_mx_ink_stylus_interaction");
    CHECK_EQ(static_cast<size_t>(4), names.size());
    if (names.size() != 4) return;
    for (int i = 0; i < 3; ++i) CHECK(names[i] == app[i]);
    CHECK_EQ(std::string("XR_LOGITECH_mx_ink_stylus_interaction"), std::string(names[3]));
  });

  Test("the extension is kept where it is when the app already asks for it, and not added twice", [] {
    const char* app[] = {"XR_KHR_android_create_instance", "XR_LOGITECH_mx_ink_stylus_interaction",
                         "XR_FB_passthrough"};
    const std::vector<const char*> names = ExtensionsWith(app, 3, "XR_LOGITECH_mx_ink_stylus_interaction");
    CHECK_EQ(static_cast<size_t>(3), names.size());
    if (names.size() != 3) return;
    for (int i = 0; i < 3; ++i) CHECK(names[i] == app[i]);
  });

  Test("the extension is the whole list when the app asks for none", [] {
    const std::vector<const char*> names = ExtensionsWith(nullptr, 0, "XR_LOGITECH_mx_ink_stylus_interaction");
    CHECK_EQ(static_cast<size_t>(1), names.size());
  });

  Test("an app list that cannot be read is left alone", [] {
    const char* withHole[] = {"XR_FB_passthrough", nullptr};
    CHECK(ExtensionsWith(nullptr, 2, "XR_LOGITECH_mx_ink_stylus_interaction").empty());
    CHECK(ExtensionsWith(withHole, 2, "XR_LOGITECH_mx_ink_stylus_interaction").empty());
    CHECK(ExtensionsWith(withHole, 1, nullptr).empty());
  });

  Test("the runtime's list is searched for the extension by its whole name", [] {
    XrExtensionProperties properties[2] = {};
    std::snprintf(properties[0].extensionName, XR_MAX_EXTENSION_NAME_SIZE, "%s", "XR_FB_passthrough");
    std::snprintf(properties[1].extensionName, XR_MAX_EXTENSION_NAME_SIZE, "%s",
                  "XR_LOGITECH_mx_ink_stylus_interaction");
    CHECK(ListsExtension(properties, 2, "XR_LOGITECH_mx_ink_stylus_interaction"));
    CHECK(!ListsExtension(properties, 1, "XR_LOGITECH_mx_ink_stylus_interaction"));
    CHECK(!ListsExtension(properties, 2, "XR_LOGITECH_mx_ink"));
    CHECK(!ListsExtension(nullptr, 2, "XR_LOGITECH_mx_ink_stylus_interaction"));
  });

  // --- When and from what the layer makes its MX Ink suggestion: at the app's first attach, not before. ---

  Test("a set the app makes after its first Touch suggestion, before its first attach, gives the layer's set its "
       "lower priority",
       [] {
         MxInkPlan plan;
         plan.SetCreated(5);
         plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         plan.SetCreated(2);
         plan.SetCreated(7);
         const AttachStep step = plan.AtAttach();
         CHECK(step.kind == AttachStep::kCreate);
         CHECK_EQ(2u, step.priority);
       });

  Test("the layer's set takes priority 0 when the app made no set by its attach", [] {
    MxInkPlan plan;
    plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
    const AttachStep step = plan.AtAttach();
    CHECK(step.kind == AttachStep::kCreate);
    CHECK_EQ(0u, step.priority);
  });

  Test("the Touch suggestion mirrored is the app's last one the runtime took, not a refused one or another profile",
       [] {
         MxInkPlan plan;
         const XrActionSuggestedBinding first[] = {{Fake<XrAction>(0x20), 201}};
         plan.Suggested(kTouchProfile, kTouchPath, first, 1, XR_SUCCESS);
         plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         plan.Suggested(kTouchProfile, kTouchPath, first, 1, XR_ERROR_PATH_UNSUPPORTED);  // refused: replaces nothing
         plan.Suggested(kTouchPlusProfile, kTouchPlusPath, first, 1, XR_SUCCESS);  // not after oculus/touch_controller
         plan.Suggested("", kHandsPath, first, 1, XR_SUCCESS);                    // a profile the layer does not mirror
         CHECK_EQ(std::string(kTouchProfile), plan.Touch().profile);
         CHECK_EQ(kTouchPath, plan.Touch().path);
         CHECK_EQ(static_cast<size_t>(2), plan.Touch().bindings.size());
         if (plan.Touch().bindings.size() != 2) return;
         for (int i = 0; i < 2; ++i) {
           CHECK(plan.Touch().bindings[i].action == kTouchBindings[i].action);
           CHECK_EQ(kTouchBindings[i].binding, plan.Touch().bindings[i].binding);
         }
       });

  Test("until its suggestion stands, the layer has no set to add, answers MX Ink's profile as it is, and reads as "
       "waiting",
       [] {
         MxInkPlan plan;
         plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         CHECK(plan.SetToAttach() == XR_NULL_HANDLE);
         CHECK(!plan.Mirroring());
         CHECK_EQ(layout::kStateNoTouchSuggestion, StateOf(plan));
       });

  Test("with no Touch suggestion by the attach, the layer adds nothing to it, then or later", [] {
    MxInkPlan plan;
    plan.SetCreated(0);
    plan.Suggested("", kHandsPath, kTouchBindings, 2, XR_SUCCESS);                       // hands only
    plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_ERROR_PATH_INVALID);  // refused
    CHECK(plan.AtAttach().kind == AttachStep::kForward);
    const XrActionSet app[] = {Fake<XrActionSet>(0x1), Fake<XrActionSet>(0x2)};
    CHECK(!AppendOwnSet(app, 2, plan.SetToAttach()));
    CHECK(!plan.Mirroring());
    CHECK_EQ(layout::kStateNoTouchSuggestion, StateOf(plan));
    CHECK(plan.AtAttach().kind == AttachStep::kForward);
  });

  Test("once the layer's own work at the attach fails, as when the runtime refuses its MX Ink suggestion, it only "
       "forwards: no set to add, the app's list alone, and MX Ink's profile answered as it is",
       [] {
         const XrActionSet app[] = {Fake<XrActionSet>(0x1), Fake<XrActionSet>(0x2)};
         for (const int reason : {layout::kStateSuggestionFailed, layout::kStateOwnActionsFailed}) {
           MxInkPlan plan;
           plan.SetCreated(1);
           plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
           CHECK(plan.AtAttach().kind == AttachStep::kCreate);
           plan.Fail(reason);
           CHECK(plan.SetToAttach() == XR_NULL_HANDLE);
           CHECK(!AppendOwnSet(app, 2, plan.SetToAttach()));
           CHECK(!plan.Mirroring());
           CHECK_EQ(kMxInkPath, AnswerProfile(kMxInkPath, kMxInkPath, plan.MirroredTouch(), plan.Mirroring()).answer);
           CHECK_EQ(reason, StateOf(plan));
           CHECK(plan.AtAttach().kind == AttachStep::kForward);
           plan.Fail(layout::kStateStoodAside);  // the first reason is kept
           CHECK_EQ(reason, plan.PassThrough());
         }
       });

  Test("once its suggestion stands, the layer adds its set, answers MX Ink as Touch, reuses the set at a later "
       "attach, and keeps mirroring through a later failure",
       [] {
         MxInkPlan plan;
         plan.SetCreated(3);
         plan.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         const AttachStep first = plan.AtAttach();
         CHECK(first.kind == AttachStep::kCreate);
         const XrActionSet own = Fake<XrActionSet>(0x9);
         const FakeOwn actions;
         plan.Stands(own, actions.actions, first.priority, kTouchPath);
         CHECK(plan.SetToAttach() == own);
         const XrActionSet app[] = {Fake<XrActionSet>(0x1)};
         CHECK(AppendOwnSet(app, 1, plan.SetToAttach()));
         CHECK(plan.Mirroring());
         CHECK_EQ(kTouchPath, AnswerProfile(kMxInkPath, kMxInkPath, plan.MirroredTouch(), plan.Mirroring()).answer);
         CHECK_EQ(layout::kStateActive, StateOf(plan));
         for (int i = 0; i < kOwnActionCount; ++i) CHECK(plan.Actions()[i] == actions.actions[i]);
         // A set made after the attach could only be attached in a later session, where the layer's would outrank it.
         plan.SetCreated(1);
         CHECK(plan.Outranks(1));
         CHECK(!plan.Outranks(3));
         const PriorityRange range = plan.AppPriorities();
         CHECK_EQ(static_cast<size_t>(2), range.count);
         CHECK_EQ(1u, range.lowest);
         CHECK_EQ(3u, range.highest);
         const AttachStep later = plan.AtAttach();
         CHECK(later.kind == AttachStep::kReuse);
         CHECK_EQ(3u, later.priority);
         // The suggestion cannot be withdrawn, so a later session's failure leaves the app told Touch for MX Ink.
         plan.Fail(layout::kStateOwnActionsFailed);
         CHECK(plan.Mirroring());
         CHECK_EQ(layout::kStateActive, StateOf(plan));
         plan.ForgetSet();
         CHECK(plan.SetToAttach() == XR_NULL_HANDLE);
       });

  Test("an MX Ink suggestion of the app's that the runtime refuses leaves the layer mirroring; one it takes makes the "
       "layer stand aside, once",
       [] {
         MxInkPlan refused;
         refused.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         CHECK(!refused.Suggested(kMxInkProfile, kMxInkPath, kTouchBindings, 2, XR_ERROR_PATH_UNSUPPORTED));
         CHECK_EQ(layout::kStateActive, refused.PassThrough());
         const AttachStep step = refused.AtAttach();
         CHECK(step.kind == AttachStep::kCreate);
         const FakeOwn actions;
         refused.Stands(Fake<XrActionSet>(0x9), actions.actions, step.priority, kTouchPath);
         CHECK(AnswerProfile(kMxInkPath, kMxInkPath, refused.MirroredTouch(), refused.Mirroring()).answeredAsTouch);

         MxInkPlan taken;
         taken.Suggested(kTouchProfile, kTouchPath, kTouchBindings, 2, XR_SUCCESS);
         CHECK(taken.Suggested(kMxInkProfile, kMxInkPath, kTouchBindings, 2, XR_SUCCESS));
         CHECK(!taken.Suggested(kMxInkProfile, kMxInkPath, kTouchBindings, 2, XR_SUCCESS));
         CHECK_EQ(layout::kStateStoodAside, StateOf(taken));
         CHECK(taken.AtAttach().kind == AttachStep::kForward);
         CHECK(taken.SetToAttach() == XR_NULL_HANDLE);
         CHECK(!taken.Mirroring());
       });

  // --- The attach and sync lists, and when to call again without the layer's set. ---

  Test("the layer's set is attached after the app's, only when it exists and the app's list is readable and not empty",
       [] {
         const XrActionSet app[] = {Fake<XrActionSet>(0x1), Fake<XrActionSet>(0x2)};
         const XrActionSet own = Fake<XrActionSet>(0x9);
         CHECK(AppendOwnSet(app, 2, own));
         CHECK(!AppendOwnSet(app, 2, XR_NULL_HANDLE));
         CHECK(!AppendOwnSet(app, 0, own));
         CHECK(!AppendOwnSet(nullptr, 2, own));
         const XrActionSet listed[] = {Fake<XrActionSet>(0x1), own};
         CHECK(!AppendOwnSet(listed, 2, own));
         const std::vector<XrActionSet> sets = SetsWithOwn(app, 2, own);
         CHECK_EQ(static_cast<size_t>(3), sets.size());
         if (sets.size() == 3) CHECK(sets[0] == app[0] && sets[1] == app[1] && sets[2] == own);
       });

  Test("the layer's set is synced after the app's, for every subaction path, while it fits on the stack", [] {
    const XrActionSet own = Fake<XrActionSet>(0x9);
    const XrActiveActionSet app[] = {{Fake<XrActionSet>(0x1), XR_NULL_PATH}, {Fake<XrActionSet>(0x2), 42}};
    XrActiveActionSet out[4] = {};
    CHECK_EQ(3u, ActiveSetsWithOwn(app, 2, own, out, 4));
    CHECK(out[0].actionSet == app[0].actionSet && out[0].subactionPath == XR_NULL_PATH);
    CHECK(out[1].actionSet == app[1].actionSet && out[1].subactionPath == 42);
    CHECK(out[2].actionSet == own && out[2].subactionPath == XR_NULL_PATH);
    CHECK_EQ(1u, ActiveSetsWithOwn(nullptr, 0, own, out, 4));
    CHECK(out[0].actionSet == own);
    CHECK_EQ(0u, ActiveSetsWithOwn(app, 2, own, out, 2));
    CHECK_EQ(0u, ActiveSetsWithOwn(nullptr, 2, own, out, 4));
    CHECK_EQ(0u, ActiveSetsWithOwn(app, 2, own, nullptr, 4));
    CHECK(AppendOwnActiveSet(app, 2, 3));
    CHECK(!AppendOwnActiveSet(app, 3, 3));
  });

  Test("a failed attach or sync with the layer's set is made again with the app's list alone, and a success is not",
       [] {
         CHECK(RetryWithoutOwn(true, XR_ERROR_VALIDATION_FAILURE));
         CHECK(RetryWithoutOwn(true, XR_ERROR_ACTIONSET_NOT_ATTACHED));
         CHECK(RetryWithoutOwn(true, XR_ERROR_RUNTIME_FAILURE));
         CHECK(!RetryWithoutOwn(true, XR_SUCCESS));
         CHECK(!RetryWithoutOwn(true, XR_SESSION_NOT_FOCUSED));
         CHECK(!RetryWithoutOwn(true, XR_SESSION_LOSS_PENDING));
         CHECK(!RetryWithoutOwn(false, XR_ERROR_VALIDATION_FAILURE));
         CHECK(!RetryWithoutOwn(false, XR_SUCCESS));
       });

  // --- The priority. ---

  Test("OwnSetPriority is the lowest of the priorities given, or 0 for none, so never above any of them", [] {
    CHECK_EQ(0u, OwnSetPriority({}));
    CHECK_EQ(0u, OwnSetPriority({0}));
    CHECK_EQ(1u, OwnSetPriority({3, 1, 2}));
    CHECK_EQ(5u, OwnSetPriority({5, 5}));
    const std::vector<uint32_t> app = {7, 4, 9, 4};
    for (uint32_t priority : app) CHECK(OwnSetPriority(app) <= priority);
  });

  // --- The profile answer. ---

  Test("MX Ink's profile is answered as the mirrored Touch profile while the layer mirrors", [] {
    const XrPath mxInk = 11;
    const XrPath touch = 22;
    const ProfileAnswer answer = AnswerProfile(mxInk, mxInk, touch, true);
    CHECK_EQ(touch, answer.answer);
    CHECK(answer.answeredAsTouch);
  });

  Test("every other answer passes unchanged", [] {
    const XrPath mxInk = 11;
    const XrPath touch = 22;
    const XrPath hands = 33;
    for (XrPath real : {touch, hands, static_cast<XrPath>(XR_NULL_PATH)}) {
      const ProfileAnswer answer = AnswerProfile(real, mxInk, touch, true);
      CHECK_EQ(real, answer.answer);
      CHECK(!answer.answeredAsTouch);
    }
  });

  Test("once the layer stands aside, or never mirrored, MX Ink's profile reaches the app as it is", [] {
    const XrPath mxInk = 11;
    const ProfileAnswer stoodAside = AnswerProfile(mxInk, mxInk, 22, false);
    CHECK_EQ(mxInk, stoodAside.answer);
    CHECK(!stoodAside.answeredAsTouch);
    const ProfileAnswer noTouch = AnswerProfile(mxInk, mxInk, XR_NULL_PATH, true);
    CHECK_EQ(mxInk, noTouch.answer);
    CHECK(!noTouch.answeredAsTouch);
  });

  Test("a hand's reading keeps the real profile's code, MX Ink's, beside the flag that the app is told Touch for it",
       [] {
         HandReading reading;
         KeepProfile(&reading, kMxInkProfile, AnswerProfile(kMxInkPath, kMxInkPath, kTouchPath, true).answeredAsTouch);
         CHECK_EQ(layout::kProfileMxInk, reading.profile);
         CHECK(reading.answeredAsTouch);
         KeepProfile(&reading, kTouchProfile, AnswerProfile(kTouchPath, kMxInkPath, kTouchPath, true).answeredAsTouch);
         CHECK_EQ(layout::kProfileTouch, reading.profile);
         CHECK(!reading.answeredAsTouch);
         KeepProfile(&reading, "", false);
         CHECK_EQ(layout::kProfileNone, reading.profile);
       });

  // --- The snapshot, its dock latch, and the state. ---

  Test("the snapshot puts each field where snapshot_layout.h says, in 53 floats", [] {
    CHECK_EQ(53, layout::kLength);
    Snapshot snapshot;
    snapshot.ownActionsSynced = true;
    snapshot.left.profile = layout::kProfileHand;
    snapshot.right.profile = layout::kProfileMxInk;
    snapshot.right.answeredAsTouch = true;
    snapshot.right.active = true;
    snapshot.right.tipForce = 0.25f;
    snapshot.right.middleForce = 0.5f;
    snapshot.right.frontClick = true;
    snapshot.right.frontDoubleTap = false;
    snapshot.right.backClick = true;
    snapshot.right.backDoubleTap = true;
    snapshot.right.docked = false;
    snapshot.right.tipInAim = {true, {0.001f, -0.002f, -0.15f}, {0.1f, 0.2f, 0.3f, 0.9f}};
    snapshot.right.tipInGrip = {true, {0.0f, -0.03f, -0.1f}, {0.0f, 0.0f, 0.0f, 1.0f}};
    float out[layout::kLength + 1];
    for (float& value : out) value = -7.0f;
    WriteSnapshot(snapshot, out);
    CHECK_EQ(-7.0f, out[layout::kLength]);  // nothing past the end
    CHECK_EQ(1.0f, out[layout::kOwnActionsSynced]);
    const float* left = out + layout::kLeftHand;
    const float* right = out + layout::kRightHand;
    CHECK_EQ(1, layout::kLeftHand);
    CHECK_EQ(27, layout::kRightHand);
    CHECK_EQ(static_cast<float>(layout::kProfileHand), left[layout::kProfile]);
    CHECK_EQ(0.0f, left[layout::kActive]);
    CHECK_EQ(0.0f, left[layout::kTipInAim + layout::kPoseValid]);
    CHECK_EQ(1.0f, left[layout::kTipInAim + layout::kPoseQw]);
    CHECK_EQ(static_cast<float>(layout::kProfileMxInk), right[layout::kProfile]);
    CHECK_EQ(1.0f, right[layout::kAnsweredAsTouch]);
    CHECK_EQ(1.0f, right[layout::kActive]);
    CHECK_EQ(0.25f, right[layout::kTipForce]);
    CHECK_EQ(0.5f, right[layout::kMiddleForce]);
    CHECK_EQ(1.0f, right[layout::kFrontClick]);
    CHECK_EQ(0.0f, right[layout::kFrontDoubleTap]);
    CHECK_EQ(1.0f, right[layout::kBackClick]);
    CHECK_EQ(1.0f, right[layout::kBackDoubleTap]);
    CHECK_EQ(0.0f, right[layout::kDocked]);
    const float* aim = right + layout::kTipInAim;
    CHECK_EQ(1.0f, aim[layout::kPoseValid]);
    CHECK_EQ(0.001f, aim[layout::kPoseX]);
    CHECK_EQ(-0.002f, aim[layout::kPoseY]);
    CHECK_EQ(-0.15f, aim[layout::kPoseZ]);
    CHECK_EQ(0.1f, aim[layout::kPoseQx]);
    CHECK_EQ(0.2f, aim[layout::kPoseQy]);
    CHECK_EQ(0.3f, aim[layout::kPoseQz]);
    CHECK_EQ(0.9f, aim[layout::kPoseQw]);
    const float* grip = right + layout::kTipInGrip;
    CHECK_EQ(1.0f, grip[layout::kPoseValid]);
    CHECK_EQ(-0.03f, grip[layout::kPoseY]);
    CHECK_EQ(-0.1f, grip[layout::kPoseZ]);
    CHECK_EQ(1.0f, grip[layout::kPoseQw]);
    CHECK_EQ(layout::kLength, layout::kRightHand + layout::kHandLength);
    CHECK_EQ(layout::kHandLength, layout::kTipInGrip + layout::kPoseLength);
  });

  Test("each interaction profile has its code, and an unknown one is other", [] {
    CHECK_EQ(layout::kProfileNone, ProfileCode(""));
    CHECK_EQ(layout::kProfileMxInk, ProfileCode("/interaction_profiles/logitech/mx_ink_stylus_logitech"));
    CHECK_EQ(layout::kProfileTouch, ProfileCode("/interaction_profiles/oculus/touch_controller"));
    CHECK_EQ(layout::kProfileTouchPlus, ProfileCode("/interaction_profiles/meta/touch_controller_plus"));
    CHECK_EQ(layout::kProfileTouchPro, ProfileCode("/interaction_profiles/facebook/touch_controller_pro"));
    CHECK_EQ(layout::kProfileHand, ProfileCode("/interaction_profiles/ext/hand_interaction_ext"));
    CHECK_EQ(layout::kProfileOther, ProfileCode("/interaction_profiles/khr/simple_controller"));
  });

  Test("docked is kept once the dock reads true, until the stylus is active out of it", [] {
    bool docked = false;
    docked = DockedLatch(docked, true, false);
    CHECK(!docked);
    docked = DockedLatch(docked, true, true);  // set in the dock, still active
    CHECK(docked);
    docked = DockedLatch(docked, false, false);  // then inactive: kept
    CHECK(docked);
    docked = DockedLatch(docked, true, false);  // taken out
    CHECK(!docked);
    CHECK(!DockedLatch(false, false, true));  // an inactive reading changes nothing
  });

  Test("the loader's ranges admit the layer from API 1.0, and the layer answers the lower of the two API versions", [] {
    CHECK(LoaderAdmits(1, 1, XR_MAKE_VERSION(1, 0, 0), XR_MAKE_VERSION(1, 0x3ff, 0xfff)));
    CHECK(LoaderAdmits(1, 1, XR_MAKE_VERSION(1, 0, 0), XR_MAKE_VERSION(1, 0, 34)));
    CHECK(!LoaderAdmits(2, 2, XR_MAKE_VERSION(1, 0, 0), XR_MAKE_VERSION(1, 0x3ff, 0xfff)));
    CHECK(!LoaderAdmits(1, 1, XR_MAKE_VERSION(2, 0, 0), XR_MAKE_VERSION(2, 0, 0)));
    CHECK(!LoaderAdmits(1, 1, XR_MAKE_VERSION(1, 0, 0), XR_MAKE_VERSION(0, 9, 0)));
    CHECK_EQ(XR_CURRENT_API_VERSION, LayerApiVersion(XR_MAKE_VERSION(1, 0x3ff, 0xfff)));
    CHECK_EQ(XR_MAKE_VERSION(1, 0, 34), LayerApiVersion(XR_MAKE_VERSION(1, 0, 34)));
  });

  Test("the state is not negotiated, no instance, why the layer only forwards, waiting for Touch, or active", [] {
    CHECK_EQ(layout::kStateNotNegotiated, LayerState({false, true, layout::kStateActive, true}));
    CHECK_EQ(layout::kStateNoInstance, LayerState({true, false, layout::kStateActive, false}));
    CHECK_EQ(layout::kStateExtensionMissing, LayerState({true, true, layout::kStateExtensionMissing, false}));
    CHECK_EQ(layout::kStateStoodAside, LayerState({true, true, layout::kStateStoodAside, true}));
    CHECK_EQ(layout::kStateSuggestionFailed, LayerState({true, true, layout::kStateSuggestionFailed, false}));
    CHECK_EQ(layout::kStateNoTouchSuggestion, LayerState({true, true, layout::kStateActive, false}));
    CHECK_EQ(layout::kStateActive, LayerState({true, true, layout::kStateActive, true}));
  });

  std::printf("%d passed, %d failed\n", passed, failed);
  return failed == 0 ? 0 : 1;
}
