# Scan across devices

**UI review · 31 December 2026**

Reviewed the merged [Scan release](https://github.com/companionintelligence/Companion-Scan/commit/ab6c374bf98ae1b27d939f90641a0b0a8ba2032d) and the changes in this branch. The strongest match is the Place workflow on phone and tablet. Camera capabilities, the layout of the controls and the steps to place a design vary by runtime. These screens use test data.

[Take the full walk](../ui-flow/README.md) · [Find a control](../images/screens/current/README.md) · [Native apps](../images/screens/devices/README.md) · [Browser tools](../images/screens/browser/README.md) · [Review two visits](../images/screens/editor/README.md) · [Headsets](../images/screens/xr/README.md)

**Offline review.** From a [local checkout](../../README.md#quick-setup), run `npm run docs:gallery` and open `.test-run/scan-gallery.html`. Search for a device or guide, filter by surface and select an image. Arrow keys switch screens and Escape returns to the grid. The [builder](../../scripts/ui-gallery.mjs) embeds the current tracked images. It needs no server or sign-in.

## 1. Compare the same action

| Phone | Tablet |
| --- | --- |
| [![Home with a Place selected](../ui-flow/mobile/glance.png)](../ui-flow/mobile/glance.png) | [![The same Home and room list at tablet width](../ui-flow/tablet/glance.png)](../ui-flow/tablet/glance.png) |
| [![Phone capture choices](../ui-flow/mobile/glance-ways.png)](../ui-flow/mobile/glance-ways.png) | [![Capture choices at tablet width](../ui-flow/tablet/glance-ways.png)](../ui-flow/tablet/glance-ways.png) |

Use the same Place, room and evidence for each comparison. Follow [the matched layouts](../ui-flow/README.md#phone-and-tablet) for the selected room, Things, Places and Ask. Check the task outcome before comparing colour or spacing.

| Action | Mobile and tablet | Desktop | Headset | Evidence and limits |
| --- | --- | --- | --- | --- |
| Open a Place | The phone uses a sheet. A tablet centers the dialog. | Open a Place in the editor and inspect the room list. | Pair in the client and verify the destination before capture. | [Home](../../tests/mock-footprint-home.spec.ts) · [Tablet dialogs](../../tests/mock-tablet-dialogs.spec.ts) · [Connections](../images/screens/devices/README.md) |
| Record and save | Follow camera guidance, check coverage, finish and inspect the receipt. | Use the keyboard rehearsal for the walk and the editor for saved work. | Native Quest uses a wrist panel. WebXR uses a panel in the scene. | [Walk and recovery](../ui-flow/README.md) · [XR controls](../images/screens/xr/README.md) · [Receipts](../architecture.md#native-capture-receipts) |
| Inspect a room | Expand the room drawer, search or rotate. | Keep the plan, scene and details side by side. | Inspect selected objects in the headset editor. | [Navigation](../../tests/mock-editor-navigation.spec.ts) · [Floor selection](../../tests/mock-editor-indoor.spec.ts) · [XR editor](../../tests/mock-xr-world.spec.ts) |
| Ask about evidence | Ask about a walk or saved Place. | Compare selected walks with citations. | Check which scene and model the client offers. | [Ask and sources](../operations/SCENE_COMPANION.md) · [Guide versus Ask](../images/screens/editor/README.md) |
| Explore a Memory proposal | Switch visits and views, inspect a draft and ask a guide. | The same views keep the design beside the scene. | A supported immersive browser must check physical references before showing the registered layout. | [Editor checks](../../tests/mock-guide-layout.spec.ts) · [Simulated placement](../../tests/mock-guide-design-anchors.spec.ts). This does not establish native Quest, Unity or Mapper feature equivalence. |

| Android emulator | WebKit tablet | Native Linux |
| --- | --- | --- |
| [![Android Home](../images/screens/devices/android-home.png)](../images/screens/devices/android-home.png) | [![WebKit tablet Home](../images/screens/devices/ipad-home.png)](../images/screens/devices/ipad-home.png) | [![Linux desktop editor](../images/screens/devices/linux-editor.png)](../images/screens/devices/linux-editor.png) |

## 2. Review the merged UI changes

| Pull requests | Review and repeatable check |
| --- | --- |
| [#986](https://github.com/companionintelligence/Companion-Scan/pull/986), [#1000](https://github.com/companionintelligence/Companion-Scan/pull/1000), [#1001](https://github.com/companionintelligence/Companion-Scan/pull/1001) | Reopen Places, keep a manual first choice and compare the map and list. Check the [Home tests](../../tests/mock-footprint-home.spec.ts) and [Place settings](../../tests/mock-footprint-settings.spec.ts). |
| [#977](https://github.com/companionintelligence/Companion-Scan/pull/977), [#984](https://github.com/companionintelligence/Companion-Scan/pull/984), [#999](https://github.com/companionintelligence/Companion-Scan/pull/999) | Compare [phone and tablet sheets](../images/screens/devices/README.md), contrast on light Android pages and [rotated Finish](../ui-flow/tablet/03-finish-landscape.png). A WebKit viewport cannot establish iPad hardware behaviour. |
| [#994](https://github.com/companionintelligence/Companion-Scan/pull/994), [#996](https://github.com/companionintelligence/Companion-Scan/pull/996), [#983](https://github.com/companionintelligence/Companion-Scan/pull/983), [#1006](https://github.com/companionintelligence/Companion-Scan/pull/1006) | Check Object guidance, Past scans, [return to the scanner](../../tests/mock-editor-shell-back.spec.ts) and [editor navigation](../../tests/mock-editor-navigation.spec.ts) after integration. |
| [#972](https://github.com/companionintelligence/Companion-Scan/pull/972), [#1005](https://github.com/companionintelligence/Companion-Scan/pull/1005) | [Phone pairing](../../tests/mock-pair-entry.spec.ts) and [headset permission choices](../targets/meta-quest.md) use different input paths. Verify the recipient on both. |
| [#1004](https://github.com/companionintelligence/Companion-Scan/pull/1004), [#1009](https://github.com/companionintelligence/Companion-Scan/pull/1009) | Compare a proposed layout, reopen a saved design and check the numbered points. [What if](../../tests/mock-guide-design.spec.ts) · [Restoration](../../tests/mock-guide-design-anchors.spec.ts) · [Memory handoff](https://github.com/companionintelligence/Companion-Memory/pull/4143) |

## 3. Inspect the fixes

| Priority | Finding | Change and verification |
| --- | --- | --- |
| High | The private review toolbar overflowed by 147 CSS pixels at 320 px and 77 at 390 px. Instructions covered the room. | Separate visit and view groups wrap. Advice and camera controls sit below the canvas. [Six viewport checks](../../tests/mock-guide-layout.spec.ts) · [320 px result](../images/screens/editor/compact.png) |
| High | Camera and editing actions competed in What if. The question was below the long layout form. | Use **Top view**, **Ask guide** and **Back to design**. Test keyboard focus and confirm that a design question writes nothing to Memory. [Review steps](../images/screens/editor/README.md) |
| Medium | The empty Place title lost 60 px on Linux. A duplicate strip of Photos could appear under the Android menu. | Reserve title space in the wide shell and isolate the touch menu when painting. [Title and menu checks](../../tests/mock-device-ui.spec.ts) · [Rebuilt Linux and Android views](../images/screens/devices/README.md) |
| Medium | The phone test could inspect a detached floor picker during the opening animation. | Verify the selected floor and the entire replacement control in the [indoor test](../../tests/mock-editor-indoor.spec.ts). |
| Medium | The gallery expected 21 phone steps after a 22nd was added. One Place displayed 1969. | [Stage and validate the full capture set](../../tests/support/refresh-gallery.ts), use a dated [fixture](../../tests/mock-footprint-settings.spec.ts) and inspect [Details](../images/screens/current/place-settings.png). |
| Medium | Headset tests could pick before the controller pose was ready. | [Check the immersive editor](../../tests/mock-xr-world.spec.ts) and [PICO fallback](../../tests/mock-pico-webxr.spec.ts) with the current controls. |

| Room review | Floor check | Immersive draft |
| --- | --- | --- |
| [![What if on a landscape phone](../images/screens/editor/landscape.png)](../images/screens/editor/landscape.png) | [![Numbered floor point check](../images/screens/xr/floor-check.jpg)](../images/screens/xr/floor-check.jpg) | [![Simulated placement of a kitchen draft](../images/screens/xr/what-if.jpg)](../images/screens/xr/what-if.jpg) |

## 4. Check on hardware before release

The [device gallery](../images/screens/devices/README.md) identifies the Android emulator, WebKit viewport and Linux desktop. The [XR gallery](../images/screens/xr/README.md) labels panel renders and simulated sessions. Older iOS, Windows, macOS, Unity and Probe images remain [historical references](../../README.md#screens).

Use the [physical device kit](../testing/DEVICE_TEST_KIT.md) for camera tracking, microphone permission, readability in motion, larger text, screen readers and anchor drift across restarts. Verify a real iPhone and iPad, Android phone and tablet, Windows and macOS shells and each target headset before making a hardware parity claim. Store no personal images, account codes or private visit links in these galleries.
