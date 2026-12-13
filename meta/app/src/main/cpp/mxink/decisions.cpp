#include "decisions.h"

#include <openxr/openxr_loader_negotiation.h>

#include <algorithm>
#include <cstring>
#include <iterator>
#include <utility>

#include "mirror.h"
#include "snapshot_layout.h"

namespace ci_mxink {

std::vector<const char*> ExtensionsWith(const char* const* names, uint32_t count, const char* extension) {
  if (extension == nullptr || (count > 0 && names == nullptr)) return {};
  std::vector<const char*> list;
  list.reserve(count + 1);
  bool listed = false;
  for (uint32_t i = 0; i < count; ++i) {
    if (names[i] == nullptr) return {};
    if (std::strcmp(names[i], extension) == 0) listed = true;
    list.push_back(names[i]);
  }
  if (!listed) list.push_back(extension);
  return list;
}

bool ListsExtension(const XrExtensionProperties* extensions, uint32_t count, const char* name) {
  if (extensions == nullptr || name == nullptr) return false;
  for (uint32_t i = 0; i < count; ++i) {
    if (std::strncmp(extensions[i].extensionName, name, XR_MAX_EXTENSION_NAME_SIZE) == 0) return true;
  }
  return false;
}

bool AppendOwnSet(const XrActionSet* appSets, uint32_t count, XrActionSet own) {
  if (own == XR_NULL_HANDLE || count == 0 || appSets == nullptr) return false;
  for (uint32_t i = 0; i < count; ++i) {
    if (appSets[i] == own) return false;
  }
  return true;
}

std::vector<XrActionSet> SetsWithOwn(const XrActionSet* appSets, uint32_t count, XrActionSet own) {
  std::vector<XrActionSet> sets(appSets, appSets + count);
  sets.push_back(own);
  return sets;
}

bool AppendOwnActiveSet(const XrActiveActionSet* appSets, uint32_t count, uint32_t capacity) {
  if (count > 0 && appSets == nullptr) return false;
  return count < capacity;
}

uint32_t ActiveSetsWithOwn(const XrActiveActionSet* appSets, uint32_t count, XrActionSet own, XrActiveActionSet* out,
                           uint32_t capacity) {
  if (out == nullptr || !AppendOwnActiveSet(appSets, count, capacity)) return 0;
  for (uint32_t i = 0; i < count; ++i) out[i] = appSets[i];
  out[count] = {own, XR_NULL_PATH};
  return count + 1;
}

bool RetryWithoutOwn(bool ownAppended, XrResult result) { return ownAppended && XR_FAILED(result); }

uint32_t OwnSetPriority(const std::vector<uint32_t>& appPriorities) {
  if (appPriorities.empty()) return 0;
  return *std::min_element(appPriorities.begin(), appPriorities.end());
}

void MxInkPlan::SetCreated(uint32_t priority) { appPriorities_.push_back(priority); }

bool MxInkPlan::Suggested(std::string_view profile, XrPath path, const XrActionSuggestedBinding* bindings,
                          uint32_t count, XrResult result) {
  if (XR_FAILED(result)) return false;
  if (profile == kMxInkProfile) {
    const bool first = passThrough_ != layout::kStateStoodAside;
    passThrough_ = layout::kStateStoodAside;
    return first;
  }
  if (passThrough_ != layout::kStateActive || mxInkSuggested_ || !IsMirrorSource(touch_.profile, profile)) {
    return false;
  }
  TouchSuggestion kept;
  kept.profile.assign(profile.data(), profile.size());
  kept.path = path;
  if (bindings != nullptr) kept.bindings.assign(bindings, bindings + count);
  touch_ = std::move(kept);
  return false;
}

AttachStep MxInkPlan::AtAttach() const {
  if (passThrough_ != layout::kStateActive) return {AttachStep::kForward, 0};
  if (mxInkSuggested_) return {AttachStep::kReuse, priority_};
  if (touch_.profile.empty()) return {AttachStep::kForward, 0};
  return {AttachStep::kCreate, OwnSetPriority(appPriorities_)};
}

void MxInkPlan::Stands(XrActionSet set, const XrAction* actions, uint32_t priority, XrPath mirrored) {
  set_ = set;
  priority_ = priority;
  for (int i = 0; i < kOwnActionCount; ++i) actions_[i] = actions != nullptr ? actions[i] : XR_NULL_HANDLE;
  mirrored_ = mirrored;
  mxInkSuggested_ = true;
}

void MxInkPlan::Fail(int reason) {
  if (passThrough_ == layout::kStateActive && !mxInkSuggested_) passThrough_ = reason;
}

void MxInkPlan::ForgetSet() {
  set_ = XR_NULL_HANDLE;
  std::fill(std::begin(actions_), std::end(actions_), XR_NULL_HANDLE);
}

XrActionSet MxInkPlan::SetToAttach() const { return Mirroring() ? set_ : XR_NULL_HANDLE; }

bool MxInkPlan::Outranks(uint32_t priority) const { return set_ != XR_NULL_HANDLE && priority < priority_; }

bool MxInkPlan::Mirroring() const { return passThrough_ == layout::kStateActive && mxInkSuggested_; }

PriorityRange MxInkPlan::AppPriorities() const {
  if (appPriorities_.empty()) return {0, 0, 0};
  const auto range = std::minmax_element(appPriorities_.begin(), appPriorities_.end());
  return {appPriorities_.size(), *range.first, *range.second};
}

ProfileAnswer AnswerProfile(XrPath real, XrPath mxInk, XrPath touch, bool mirroring) {
  if (mirroring && real != XR_NULL_PATH && real == mxInk && touch != XR_NULL_PATH) return {touch, true};
  return {real, false};
}

bool DockedLatch(bool latched, bool active, bool docked) {
  if (!active) return latched;
  return docked;
}

bool LoaderAdmits(uint32_t minInterface, uint32_t maxInterface, XrVersion minApi, XrVersion maxApi) {
  return minInterface <= XR_CURRENT_LOADER_API_LAYER_VERSION && XR_CURRENT_LOADER_API_LAYER_VERSION <= maxInterface &&
         minApi <= XR_CURRENT_API_VERSION && maxApi >= XR_MAKE_VERSION(1, 0, 0);
}

XrVersion LayerApiVersion(XrVersion loaderMaxApi) { return std::min<XrVersion>(XR_CURRENT_API_VERSION, loaderMaxApi); }

int LayerState(const LayerFlags& flags) {
  if (!flags.negotiated) return layout::kStateNotNegotiated;
  if (!flags.hasInstance) return layout::kStateNoInstance;
  if (flags.passThrough != layout::kStateActive) return flags.passThrough;
  return flags.mxInkSuggested ? layout::kStateActive : layout::kStateNoTouchSuggestion;
}

}  // namespace ci_mxink
