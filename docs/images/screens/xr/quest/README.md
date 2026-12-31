# Quest wrist controls

These are renders of the native panel from [Scan for Quest](../../../../../meta/README.md). The gestures, room, account and replies are test inputs. Use the [browser walkthrough](../README.md) if you launched Scan from a URL.

## Set up a walk

| Choose where to save | Request room access | Recover from a refusal |
| --- | --- | --- |
| ![Offline, with Sign in and Settings available](01a-main-no-server.png) | ![Allow room offers floor marks and explains photo-only capture](01-setup-access.png) | ![Room permission was denied, with the Settings path and photo-only option](01-setup-refused.png) |

**Allow room** reads the headset’s map. If no map exists, **Space Setup** comes first. Starting with photos alone leaves the map out of the walk. Check **Send camera frames?** separately before enabling server capture. A room permission grant does not answer that question.

| No floor plan | Room loaded | Server consent |
| --- | --- | --- |
| ![Space Setup is available when the floor plan is missing](01-setup-setup.png) | ![Ready state with a floor, four walls, ceiling and two openings](01i-mapped-room-ready.png) | ![Sending camera frames has separate Allow and Not now choices](08-consent.png) |

## Review what leaves the headset

Compare the **Before you scan** panels. The mesh option adds geometry to the room outline. Read the destination and the sharing text before choosing either. **Photos only** excludes room geometry but can still send images on the server path.

| Room outline | Optional mesh | Recording |
| --- | --- | --- |
| ![Start with a room or photos only](08a-add-room.png) | ![Room plus mesh includes a separate description of the 3D geometry](08b-add-room-mesh.png) | ![Recording with 39 sent and 3 queued, the room preview and Stop and save](../../scan-controls/quest.png) |

## Align and save

Mark the same two spots on the floor in the same order across walks. Keep them at least 60 cm apart. If you stop after the first mark, **Resume to mark 2** finishes the pair. **Save without sync** keeps the walk without claiming alignment. Inspect both the room and sync status on the receipt.

| Start marking | Set the direction | Save interrupted |
| --- | --- | --- |
| ![Sync point is available with no saved marks](02g-room-sync.png) | ![The second floor point is 105 cm from the first](02h1-room-heading-ready.png) | ![Photos are paused until the user resumes or saves without sync](02h3-confirm-save.png) |

| Saved | Still on the headset | Local storage |
| --- | --- | --- |
| ![Review beside Start scan with room planes and sync point saved](../../scan-controls/quest-review.png) | ![Retry save with the walk no longer on the server](03e-main-lost-walk-without-photos.png) | ![Local maps and scan mode in Settings](06l-settings-local-maps.png) |

An **On headset** message needs attention. If the walk no longer exists on the server and the photos are missing here, retry cannot recreate them. Keep the app installed while investigating. In Settings, **Delete maps** affects local maps. Withdrawing a server walk is a separate decision.

## Inspect the room and ask for help

| Freeze and inspect | Edit a box | Ask about a tag |
| --- | --- | --- |
| ![Scene with the cup selected in a frozen frame](11-scene-selection.png) | ![Rename, move or fit a measured cup box](14-box-edit.png) | ![Ask suggests a kitchen question from a banana tag before Send](11h-ask-kitchen.png) |

| Tracking lost | Tracking recovered | Dictation failed |
| --- | --- | --- |
| ![Find chair is disabled while no live chair tag is available](11j-ask-tracking-lost.png) | ![Find chair becomes available again](11k-ask-tracking-recovered.png) | ![No speech recognized with retry and text entry available](11r-retry-dictation.png) |

Use **Help** to practice with either hand or a controller. Check that **Find** waits for a live tag and that a failed dictation leaves a text entry path. The [controls card](../../scan-controls/quest-controls.png) lists both input methods. These wrist controls differ from the browser’s [What if guide](../README.md#check-a-placement).

## Recreate and verify

From the repository root with the [Quest toolchain](../../../../../meta/README.md) installed, run the [panel suite](../../../../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt).

```sh
(cd meta && ./gradlew :app:testDebugUnitTest \
  --tests '*ControlPanelScreensTest' \
  -PuiScreensDir="$PWD/app/build/outputs/ui-screens")
```

Use the original filenames here. Under `../../scan-controls/`, use `02f-room-coverage.png` for `quest.png`, `03d-scan-review.png` for `quest-review.png` and `06g-controller-guide.png` for `quest-controls.png`. Leave pairing codes, sign-in grants, QR codes and personal captures out of the gallery.

The refresh used Scan `ab6c374` and the production Kotlin renderer in a Robolectric host build. The test copy used installed Android Build Tools 36.0.0 and omitted the CMake build because the pinned NDK was unavailable. The suite passed 79 cases and produced 114 images. These selected states establish panel layout only. Check passthrough, permissions, readability, handedness, save recovery and pose accuracy with the [Quest 3 device checklist](../../../../testing/FIRST_RUN_QUEST_3.md).
