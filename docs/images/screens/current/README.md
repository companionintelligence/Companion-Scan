# Companion Scan screen tour

Start with a room, check the floor and follow one object into the editor. These are captures of the running app with simulated inputs. The rooms and answers come from separate fixtures. No household photos, real pairing invitations or user accounts are needed.

[Scan a room](../../../product/SCAN_A_ROOM.md) · [Phone, tablet and desktop workflows](../../../ui-flow/README.md) · [Menu audit](#menu-and-layout-audit) · [Architecture](../../../architecture.md) · [Release gates](../../../roadmap.md#release-gates)

[Compare devices](../../../product/DEVICE_PARITY.md) · [Android, WebKit and Linux](../devices/README.md) · [Browser tools](../browser/README.md) · [Headsets](../xr/README.md) · [Memory and What if](../editor/README.md)

## Choose a Place

| Home | Places | A place's menu | Details |
| --- | --- | --- | --- |
| [![Plan and a bedroom waiting to be lined up](home.png)](home.png) | [![Switch between Home and Workshop](places.png)](places.png) | [![Rename, Details and Delete beside a place](place-menu.png)](place-menu.png) | [![Place details, marks and suggested fixes](place-settings.png)](place-settings.png) |

Press the app icon, or the Place name, for **Places**: every Place as a list or on a map, with **New place**, and **Rename**, **Details** and **Delete** beside each. An open Place has three tabs, **Details**, **Rooms** and **Things**. The separate **Settings** button controls the app. [Home and Places](../../../../tests/mock-footprint-home.spec.ts) · [Place menu checks](../../../../tests/mock-footprint-settings.spec.ts)

## Sign in or change accounts

<table>
<tr>
<td width="29%"><a href="settings.png"><img src="settings.png" width="245" alt="Settings on a local test server where Memory is unreachable"></a></td>
<td width="29%"><a href="account.png"><img src="account.png" width="245" alt="Account actions for Ada, a paired test user"></a></td>
<td valign="top">
<p><strong>Local server.</strong> Check the server and photo destination first. The Memory warning in this example is intentional. The app hides Account when sign-in is off and it uses no Companion Account for the server.</p>
<p><strong>Paired phone.</strong> Open <strong>Settings → Account</strong> for QR sign-in, manual code entry and switching accounts. Cancel to keep the existing account. Sign out is a separate action.</p>
<p><a href="../../../../tests/mock-pair-entry.spec.ts">Paired phone test</a> · <a href="../../../../tests/mock-footprint-settings.spec.ts">Settings tests</a></p>
</td>
</tr>
</table>

<a href="switch-account.png"><img src="switch-account.png" width="240" alt="Switch account on a small phone, with the server name and approval instructions above the three options"></a>

On a short screen, scroll the [account choices](../../../../tests/mock-pair-entry.spec.ts) to see **Change server**. Check the server and the account before approving a sign-in. **Cancel** remains at the bottom.

### Let an assistant read saved visits

[Check the consent screen](library-consent.png) before granting [Companion Scan Library](../../../operations/SCAN_LIBRARY.md) access. The account shown here is a browser fixture. Its photo checkbox is empty. A library grant is separate from pairing a phone or sharing a Place. [Consent tests](../../../../tests/unit/server/library_login.test.ts)

## Walk the room

| Camera | Second floor mark | Coverage |
| --- | --- | --- |
| [![Portrait camera with map and scan controls below](camera.png)](camera.png) | [![Direction from point one to point two](sync.png)](sync.png) | [![Map with one measured floor, one wall and a missing ceiling](coverage.png)](coverage.png) |

For matching walks, use the same two floor points in the same order. Tap the map to see where to look next. Here the scanner has seen one wall and still needs the ceiling. The dark preview behind the sync ring has no camera stream. [Native bridge fixtures](../../../../tests/mock-native-ar.spec.ts)

<a href="landscape.png"><img src="landscape.png" width="720" alt="Landscape camera with the map and controls on the right"></a>

## Ask, find and verify

| Ask during a walk | Find the desk | Ask in a narrow editor |
| --- | --- | --- |
| [![Ask Companion with Find a tag and Guide rescan](ask.png)](ask.png) | [![Desk highlighted among other tags](find.png)](find.png) | [![Saved Place prompts at 320 pixels](narrow.png)](narrow.png) |

Try “Highlight the desk” during a walk. The rings point to matching tags. For a saved Place, select the room first. Inspect the evidence before following a match or reviewing a rename. [Walk scenarios](../../../product/SCANNER_REHEARSALS.md) · [Live and saved context](../../../../tests/mock-scene-companion.spec.ts)

When comparing angles, keep the scanner panel open and [check the earlier and current sightings](../../../operations/SCENE_COMPANION.md#compare-live-counts). For the editor, compare two dated scans and verify the underlying photos. The images here illustrate separate fixtures. [Tracking gap tests](../../../../tests/mock-rescan-guide.spec.ts) · [Photo evidence](../../../../tests/unit/node/photo_viewer.test.ts)

[![Saved room with evidence for the desk and lamp](evidence.png)](evidence.png)

| Start at the whole Place | Find a desk across the Place |
| --- | --- |
| [![Rooms, plan and 3D labels in a saved Place](editor.png)](editor.png) | [![Find desk in Place searches across rooms](result.png)](result.png) |

## Keep walking when the view changes

| [Filter live tags](tag-filter.png) | [Defer a missing ceiling](defer-ceiling.png) |
| --- | --- |
| ![Local tag search with a draft still in progress](tag-filter.png) | ![Ceiling prompt with the option to skip](defer-ceiling.png) |

[Search in Find a tag](../../../../tests/mock-rescan-guide.spec.ts) updates as the scanner sees new objects. [Skip](../../../../tests/mock-native-ar.spec.ts) moves past a difficult view for this guide only. Restart the guide to revisit missing surfaces.

[![Room list in the landscape editor](editor-landscape.png)](editor-landscape.png)

The [landscape navigation check](../../../../tests/mock-editor-navigation.spec.ts) rotates the editor and checks access to rooms, layers and object details.

## Menu and layout audit

The main usability risk was losing the current task while changing views. The highest priority fixes keep account actions together, keep controls reachable and distinguish missing data from measured geometry.

| Priority | Finding | Change and regression check |
| --- | --- | --- |
| High | At 320 × 568 the account choices hid the sign-in server and approval steps. | Scroll instructions and actions together, pin Cancel and check both orientations in the [pairing test](../../../../tests/mock-pair-entry.spec.ts). |
| Medium | Offline server actions started in the icon column. | Give Try again and setup a leading icon and align the text with the server. Check the [retry target](../../../../tests/mock-footprint-settings.spec.ts) and [setup row](../../../../tests/unit/node/footprint_settings.test.ts). |
| High | An open sheet could crowd room labels or clip the last editor tool on a narrow phone. | Fit the view above the tools. Omit colliding labels from the canvas while keeping rooms in the list. Check [320 and 390 pixel layouts](../../../../tests/mock-editor-navigation.spec.ts). |
| High | A missing room plan looked like an empty measured grid. | Show loading and unavailable states separately. Draw the full plan only after tiles arrive. [Missing and unreadable models](../../../../tests/mock-footprint-room.spec.ts) |
| High | An account change could be confused with sign-out or opening account management. | Group pairing and switching above access and data controls. Verify cancellation on a [paired phone fixture](../../../../tests/mock-pair-entry.spec.ts). |
| Medium | Settings icons, text, and values with and without chevrons started at different positions. | Use a 20 px icon column, 12 px gap and aligned values. Measure rows at 320, 393 and 768 px in [Settings](../../../../tests/mock-footprint-settings.spec.ts). |
| Medium | A menu could drift beyond a window edge after rotation. | Keep a 12 px edge inset, scroll long menus and return focus on Escape. [Rotation and keyboard checks](../../../../tests/mock-footprint-settings.spec.ts) |
| Medium | Keyboard users could lose focus when opening editor submenus. | Return to the visible trigger and skip hidden tabs. [Editor navigation](../../../../tests/mock-editor-navigation.spec.ts) |

**Next checks.** Rehearse with larger system text and a screen reader. Verify touch, sunlight readability, camera tracking, voice and aligned saves on hardware before recording a device result in the [test kit](../../../testing/DEVICE_TEST_KIT.md). These images cannot establish recognition accuracy, alignment quality or real inference latency.

## Refresh the images

The [library consent test](../../../../tests/mock-scan-library-consent.spec.ts) supplies a synthetic owner. Check that the photo option starts unchecked. Keep real accounts, invitations and scan files out of these examples.

Use [repository setup](../../../../README.md#quick-setup) with Node 26 and Playwright Chromium installed. Run from the repository root.

```sh
npm run docs:screens
npm run docs:editor
node tests/support/refresh-browser-gallery.ts
npm run docs:gallery
git diff --stat -- docs/ui-flow docs/images/screens
```

The [runner](../../../../tests/support/refresh-gallery.ts) starts its own loopback API and Vite, generates test homes if missing, and runs Chromium with one worker. Set `SCAN_GALLERY_PORT` to change the default port of 5475. The script checks for the named captures, all three workflow series, matched phone and tablet views and the viewport measurements before copying them. A failed run leaves its staging directory under `.test-run` for inspection.

Review the images side by side before committing. The [splat](../../../pipelines/splat-train.md) and [LingBot-Map](../../../pipelines/lingbot-map.md) walkthroughs, [historical mobile gallery](../../../product/ui-flow/README.md) and device evidence have separate sources. Keep their provenance intact.
