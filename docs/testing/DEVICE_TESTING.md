# On-device testing over Tailscale

Manual test protocol for real phones against a tailnet server (see
[DEPLOY.md](../operations/DEPLOY.md) for standing the server up). Two device paths in a
browser: **iPhone Safari** runs the 8th Wall SLAM scanner; **Android Chrome** runs the
native WebXR scanner. The Scan shells (the iOS and Android apps) start on a third, the
phone's own ARKit or ARCore session through the `ScanAR` plugin, and fall back to 8th Wall,
then WebXR, when it cannot start for any reason but a refused camera: Checklist D for the iOS
app, Checklist E for the Android app.
A Meta Quest 3 runs the WebXR scanner in scene mode, on the room the headset already knows,
from `/quest.html`: Checklist F.

## Current controls

Use [the first walk](../product/SCAN_A_ROOM.md) for the current menus. In older procedures “Start AR” and “Walk the room” refer to **Scan a room** on Home (`#start-ar-btn`). Select the Place before starting. On an already paired phone check **Settings → Account** first. For a fresh connection choose **Type the address** or **Sign in with Companion Account**. [Home](../../tests/mock-footprint-home.spec.ts) · [First run](../../tests/mock-footprint-first-run.spec.ts) · [Account](../../tests/mock-pair-entry.spec.ts)

Start with [capture and recovery](SCAN_CONTROLS.md) and [the native Quest checklist](FIRST_RUN_QUEST_3.md) when applicable. Use a disposable test installation for reset, delete or reinstall cases. Keep a paired device’s unsent scans intact. [Recovery tests](../../tests/mock-native-ar.spec.ts)

## Prerequisites

- Phone has the Tailscale app installed, logged into the tailnet, VPN **on**.
- Server healthy: `curl -fs https://<host>:5173/health` shows
  `"engineLoadState":"ready"` (or `systemctl --user status cscan-server cscan-web` on a Linux box; on a Mac,
  `launchctl print gui/$(id -u)/com.companionintelligence.cscan-server | grep -E 'state|last exit'`, and the same
  for `cscan-web`).
- Run `npm run device:preflight`. When Scan asks for a session and reports that sign-in is enabled, the projects check warns. Sign in on the device and open Places to verify access (`tests/unit/node/wp-docs-device-preflight.test.ts`).
- Get URLs onto the phone with a terminal QR code:

  ```bash
  npm run qr -- "/smoke.html?debug=remote"        # diagnostics page
  npm run qr -- "/scanner.html?world=default"               # scanner / uploader entry
  npm run qr -- "/webxr.html"                     # WebXR entry (Android)
  ```

  On a Quest 3, type the address into the Quest Browser instead: `https://<host>:5173/quest.html`.

- To see the phone's console on the box, start the server with `CLIENT_LOGS_BROADCAST=1`, run
  `npm run logs:watch`, and load pages with `?debug=remote` appended. Without that setting
  the server keeps the lines in `scans/client-logs.jsonl` and sends `logs:watch` nothing.

## 60-second triage — /smoke.html

Open `https://<host>:5173/smoke.html?debug=remote` on the device first. All
rows should be PASS (Service Worker may WARN on first visit; XR8 reports n/a —
it only loads in the scanner). Results also reach the box: `scans/client-logs.jsonl`, and `npm run logs:watch` with `CLIENT_LOGS_BROADCAST=1` on the server.
If anything fails here, fix it before AR testing — see Triage below.

## Checklist A — iPhone Safari (8th Wall SLAM)

Suggested devices: an iPhone and an iPad Pro.

| # | Step | Expected result |
|---|------|-----------------|
| 1 | Open the scanner URL in Safari | Page loads with **no certificate warning** (Tailscale cert is CA-trusted) |
| 2 | Select or create a **Place**, optionally choose an Area, and complete calibration | GPS/history may suggest a Place; Place selection and alignment are explicit before the scanner opens |
| 3 | Tap **Scan a room** on Home and grant permissions | Camera + motion permission prompts appear immediately (they must originate from the tap) |
| 4 | Grant both permissions | Camera feed visible; status HUD shows SLAM initialising, then tracking |
| 4 | Walk slowly around the room | The floor map at the bottom left fills in, and the coach moves on from its start lines |
| 5 | In Settings > About > **Developer tools**, turn **Auto photos** off. Start a walk and tap the shutter (`#capture-btn`) | Progress sweep → detection labels pinned in 3D within ~5–30 s (model-dependent; watch `X-Inference-Ms` in server logs) |
| 6 | Turn **Auto photos** back on and keep walking | The shutter is gone and photos are taken as you walk. The shutter shows only while Auto photos is off. [Settings](../../tests/mock-footprint-settings.spec.ts) · [Shutter](../../tests/ar-scan.spec.ts) |
| 7 | Open **More** and turn **Photos for 3D** on. A device that hasn't agreed yet asks first | More's row says it is sending to the server and the camera view shows the Sending pill; box side: `journalctl --user -u cscan-server -f` shows `POST /sessions/<id>/keyframes` |
| 8 | Tap **Finish**, then **Save room** | The scan is sent and lands in `scans/` on the box; optimization job logs run (Draco + LODs) |
| 10 | On a desktop browser open `/editor?world=default` | The new scan appears in the selected Place; LODs load progressively |
| 10 | Share-sheet → Add to Home Screen, launch the PWA | Standalone app opens to the scanner with the same session history |
| 11 | Airplane-mode ON (keep Wi-Fi off), capture | HUD shows offline/queue messaging rather than a spinner hang |
| 12 | Airplane-mode OFF | Queued uploads flush (watch server logs); no data lost |

### A-origin — calibrated origin: ground plane, decal, return visit

Wave 12 ticket 0001, in the words wave 29 gave the card (ticket 0010). Run after step 2. Use a Place
with **no** stored frame for the first pass, then the same Place again for the return visit. Mock tests
prove the decal is in the scene; only a phone shows whether it lands on the floor.

On a first visit the card asks whether to line up the rooms. Press **Leave marks**. Each mark is tapped
on the floor, then named (or left as Mark 1 or Mark 2), then **Next**, and **Start the walk** is on the
card only once both are named, so a commit is: **Leave marks**, mark 1, **Next**, mark 2, **Next**,
**Start the walk**. **Add a third mark** beside it takes a check point first. A return visit says
"Find the marks first." and asks for the marks in the same order; it asks for mark 3 only on a Place
whose frame has one. The tap on the last mark checks them by itself: the walk is lined up and starts, or the
card says they don't match. **Start the walk** shows on a return visit only when there is something to
read or wait for first (a mark measured off the floor, a map that is not steady, a third mark skipped). Commit the first pass without a third mark, so that the Place's frame is two
points, which is the Place O7 starts with. Three rows change what a Place holds, so run them on a scratch Place (a new Place costs nothing,
and calibrate it once first where the row says it needs a frame): O8 rewrites the Place's reference if
you keep the pair, O10 puts a floor-check bypass on the marker it accepts, and O12 is a bypass on
purpose. A status line holds for 4 s, then the scanner's ordinary messages return: read it as the card closes.

| # | Step | Expected result |
|---|------|-----------------|
| O1 | First visit to a Place with no stored frame: wait for the readiness step to lock | The teal floor grid appears under the feed, dim until the floor estimate settles, then solid |
| O2 | Press **Leave marks**, tap mark 1 on the floor and press **Next**, tap mark 2 (at least 1 m from it) and press **Next**, then press **Start the walk** | One origin appears on the floor (`calibration origin`): a teal ring and a white crosshair on mark 1, and a teal arrow whose tip sits on mark 2. Mark 2 has no ring of its own: no second ring. Pressing **Add a third mark** and placing mark 3 before **Start the walk** leaves one more ring and crosshair where you tapped it (`calibration anchor check`): that is mark 3's own marker, not a second origin |
| O3 | Walk 3–4 m away and look back at the origin from two sides | Decal stays fixed on the floor; it does not float or swim with the camera. The arrow still points at the heading point |
| O4 | Turn slowly through 360° with the origin in view | The red north tick stays on the bearing the compass read at commit. The status line after the commit ends "North tick is session-local" and holds for 4 s. The tick is where the phone's compass put north, which is magnetic north (no declination is applied), so set the compass app to magnetic north for the cross-check. With no compass reading there is no tick and no note, and after a floor-check bypass (O12) the status is the bypass line and has no note. Cross-check the first reading against the compass app |
| O5 | Keep scanning for several minutes | The floor grid is still visible at low opacity for the whole scan (a re-anchor ends the scan and takes the grid down with it). Before ticket 0001 it was removed at commit |
| O6 | Export the scan (step 8), then open the World file for this Place | The scan's `calibrationGroundY` is a number in metres, not null. It is the height the origin decal and the kept floor grid stand at: the landmark's datum (while the points are placed the grid is at the landmark's own tap, up to 2.5 cm away) |
| O7 | Second visit, same Place: go through the reference photos and tap the marks; the tap on the last one commits. Do it twice: on a Place whose frame has two marks (the card asks for marks 1 and 2) and on one whose frame was made with a third mark (the card also asks for mark 3, "Mark 2 found. Now find mark 3.") | After the check passes, a pill at the top of the camera reads "Lined up with" and the Place's name and a dimmer stored origin (`calibration stored origin`) is drawn beside the committed one, with a dim ring at each stored point (`calibration stored reference`). Two points: the status reads "Frame set. Distance checked, direction not checked" over "N cm off the stored distance" (a distance is never `verified`) and the stored arrow is N cm longer or shorter than the committed one. Three points: the status reads "✓ 3 points are N cm off the stored ones" over "Not checked: that these are the same physical spots. Compare with the photos." (or "Frame set. 3 points are N cm off the stored ones" over "Not verified: the points agreed, but the check could not be relied on"), the stored origin and the rings sit where the fit puts the stored points, an amber line joins a ring to the marker you placed when they are 1 mm or more apart and N is the average over the three points: it is not the gap between the two arrows |
| O8 | Second visit, on a scratch Place whose frame has two marks: deliberately tap mark 2 about 0.5 m nearer to or farther from mark 1, along the line from mark 1 (a shift to the side is accepted: only the distance is compared and it passes inside about 17 cm). The tap is checked by itself | The card reads "Find the marks first." over "These marks don't match last time's. Check you tapped the same spots." with both marks' photos and names and no figures. Nothing is committed and no stored origin is drawn. **Try again** sends you back to mark 1. **Replace this Place's reference** asks you to confirm, then commits one origin and rewrites the Place's frame (earlier scans are listed as "previous reference"), so choose it only on the scratch Place |
| O9 | Press **Not now** on a Place before any commit. Then, on a Place with a two-point frame and a committed calibration, bring up the sheet that says the phone lost its place (cover the camera with a hand for 3 s, as Procedure 6 does: it appears when the runtime reports the loss), press **Save this part, then line up again**, and press **Skip lining up** in the card that follows | The floor grid is removed with the flow. No origin appears, and scanning proceeds without lining up. The sheet is titled "Your phone lost its place for a moment" and says "Parts after this may be shifted. Nothing is added until you choose." After the re-anchor leg nothing of the earlier calibration is left in the scene (no origin, check marker, stored-point ring or floor grid), and Developer tools has no Frame heading row |
| O10 | On a scratch Place, press **Leave marks** and tap a point on a tabletop (~75 cm up) as mark 1 | The existing floor gate rejects it: the card says how many cm above or below the floor the tap looked, then "Aim at the floor, or tap the same height again to use it anyway". It still accepts a same-height retry, and from then on a commit that keeps that marker is a floor-check bypass: its status reads "Floor check bypassed — provisional, and this scan does not set the Place frame." Moving mark 1 onto the floor clears the bypass: before **Next** just tap the floor; after it, tap the mark twice (the first tap gets the floor message, the second at the same height selects it), then tap the floor, or press **Cancel** and leave the marks again |
| O11 | Press **Not now** on a Place with no frame, or **Skip lining up** on one with a frame | The status reads "⚠ No project alignment" over "• Scanning without it. This scan does not set the Place frame", and holds for 4 s. No origin, floor grid or stored-point ring is shown, and Developer tools has no Frame heading row. The Place's stored frame is unchanged on the next visit |
| O12 | (a) On a scratch Place, press **Leave marks** and keep the phone aimed at a blank wall or the ceiling for 20 s after tracking starts, until the card says "The floor isn't found yet. Point the phone at the floor or set the mark anyway.", then press **Set the mark anyway**, leave both marks and press **Start the walk**. (b) On a Place with no frame, press **Leave marks**, tap mark 1 and read the one-point button | (a) The status reads "Floor check bypassed — provisional, and this scan does not set the Place frame." The record has `floorCheckBypassed: true` and status `provisional`. The Place's frame is not written: a first visit leaves the Place with no frame, and a return visit keeps the frame it has and is never `verified`. If the points land on the mismatch screen, the button that reads **Replace this Place's reference** otherwise reads **Record as unverified**: it asks no question and replaces nothing, and the editor then lists that scan as "not in Place frame". (b) The button reads "Continue with one point (this scan will not line up with other scans)". It is offered once mark 1 is placed, only on a Place with no frame or a one-point frame, and not on a Place whose frame has two points |
| O13 | Commit an origin with a compass fix, then open Settings > About > Developer tools. The row is known only during that walk and Settings can't be opened from the camera (wave 29, ticket 0007's open questions), so this can't be run until the owner decides where it is read | The **Frame heading** row reads the origin's arrow as a compass bearing (`N° magnetic`, or `N° true`). Face along the arrow with a compass app beside you: the two agree within the compass error. It is read from the north the device's compass turns from, and names it (G31). In a browser that is magnetic. In the iOS app the device's compass is Core Location's heading, from true north once Core Location has worked out the declination; the frame heading, which the page's magnetic compass measured, is then turned to true with WMM2025's declination at the location fix, and reads `true` (Core Location's own declination may not match WMM2025's to the degree). Where WMM2025 has none (NOAA's blackout zone near a magnetic pole, or a date from 2030 on), it stays magnetic and says so. It shows without a location fix, from magnetic north. It also appears after a return-visit commit. There is no row after a one-point commit, after a commit with no compass fix, or after **Not now** or **Skip lining up**, including one that follows a re-anchor (**Save this part, then line up again**). It goes again when the Place's frame loses a conflict with another device |

The same checks apply on Android WebXR (Checklist B2). The decal is the same code path on both
runtimes.

**Watch the box side throughout:** `journalctl --user -u cscan-server -f` for
API traffic and inference timing; `npm run logs:watch` for on-device console
errors (page loaded with `?debug=remote`, server started with `CLIENT_LOGS_BROADCAST=1`).

## Checklist B — Android Chrome (WebXR)

Suggested devices: `hanzlas-z-fold7`, `tab-s8-ultra`. The latter can also be
driven remotely over MCP for the UI/permission steps — see
[Remote-controlled testing](#remote-controlled-testing-android-remote-control-mcp)
below.

| # | Step | Expected result |
|---|------|-----------------|
| 1 | Open `/webxr.html` in Chrome | Support probe passes and forwards to `/?ar=webxr` (needs ARCore / Play Services for AR). With sign-in on and no session the page stays on **WebXR scanner** with **Sign in with QR or code** and **Start WebXR scan**: sign in, or press **Start WebXR scan** to go on without signing in (`detect()` in `webxr.html`, `offersSignIn` in `src/ui/xr-account.ts`) |
| 2 | Tap **Scan a room**, then grant the camera | Native `immersive-ar` session starts; HUD (dom-overlay) stays visible over the camera |
| 3 | Sweep the camera slowly across surfaces | Point count grows from hit-test samples (slower than SLAM — expected) |
| 4 | The shutter with Auto photos off, Auto photos, **Photos for 3D**, then **Finish** and **Save room** | Same expectations as Checklist A steps 5 to 8 |
| 5 | Look for a runtime switch on the scanner | There is none since wave 29 (the comment above `buildForcedRuntime` in `src/main.ts`). `/webxr.html` opens the WebXR scanner and `/?ar=8thwall` opens the 8th Wall one |
| 6 | Open `/` with no `ar`, with `?debug=remote`, and tap **Scan a room** | The page starts on WebXR (`✓ WebXR ready`), and the `[webxr] session:` line lists `camera-access` among what was granted |
| 7 | Hold the phone upright with readable text in view, capture, and open the uploaded keyframe picture | The picture is upright and not mirrored, and a detection's pin lands on the object it names. Upright on a tablet in landscape on 2026-12-08 ([that run](#browser-ar-on-an-android-tablet-2026-12-08)). **Not yet checked on a phone, or in portrait** |
| 8 | On a phone or browser that grants no `camera-access`, open `/` and tap **Scan a room** | The page moves to 8th Wall, and the console says the first AR runtime did not start. Under `?ar=webxr` it stays on WebXR, with the companion camera |

### B2 — calibration anchor decal (WebXR renderer verification)

**Why this exists as its own checklist.** PR #141 gave `WebXRProvider` a
`THREE.WebGLRenderer` bound to the session's GL context so the calibration decal
can draw over the passthrough. `src/ar/webxr.ts`'s own header says that half
"needs verification on a real WebXR device, not just review" — it replaced the
hand-rolled `session.requestAnimationFrame` loop with
`renderer.xr.setSession()` + `setAnimationLoop()`, added a `local-floor`/`local`
reference-space fallback on two independent request paths, added a guard for
Three's non-XR rAF firing with `frame === undefined`, and reordered renderer
disposal to follow `session.end()`. None of that is reachable from a unit test;
the automated coverage in `anchor_calibration.test.ts` deliberately does not
touch the renderer at all.

Needs an **ARCore-backed Android** (the Galaxy Tab S9 Ultra or
the Tab S8 Ultra). iPhone/Safari does *not* exercise this code — no
`immersive-ar`, so it runs the 8th Wall provider instead. Quest browser is a
useful second data point because its controller-driven input hits the
`pointerdown` path a touchscreen never does, but is not required.

| # | Step | Expected result | Checks |
|---|---|---|---|
| 1 | Open `/webxr.html`, start AR, leave the marks (**Leave marks**, mark 1 and **Next**, mark 2 and **Next**, **Start the walk**) | The origin decal (`calibration origin`) appears on the ground at mark 1: a ring and a crosshair on it, a teal arrow to mark 2, and a red north tick | the renderer draws at all |
| 2 | Walk around the decal | Stays on the same physical spot; does not slide with the camera | world-locking via the per-view pose/projection |
| 3 | Watch the camera feed during step 1–2 | No blanking, flicker or black frames | `renderer.autoClear = false` and the `frame === undefined` skip |
| 4 | Turn at least 90° from where AR started, then compare the north tick against a phone compass app | Tick points the way the compass app says north is, and the spin test below passes | the sign of the yaw correction (a tick checked at the start orientation cannot tell the right rule from the wrong one) and the 0°=north/90°=east claim, end to end through a real magnetometer |
| 5 | Continue scanning after calibration | Point count grows; capture still works | the `setAnimationLoop` swap did not disturb the frame loop's other work |
| 6 | Stop AR and start a second session **in the same page load** | Second session tracks and renders normally | renderer disposal ordering in `stop()` |
| 7 | Record runtime versions | Android / Chrome / ARCore versions noted below | — |

#### B2 step 4: the compass spin test

`sessionFrameBearingDeg()` joins the compass bearing `B` and the camera's yaw in the session. A session
direction at yaw `y` has bearing `B_Z − y`, so turning right by `t` raises `B` by `t` and lowers the yaw by `t`:
the **sum** `B + yaw` is the bearing of the session's +Z axis and must not move while the phone turns on the
spot. The **difference** `B − yaw` is what an earlier build used, and it moves by twice the turn. At the
orientation AR started in, the two give the same number, so a check made there passes under either rule. The
turn is the test. This is computed, not measured: the unit tests use a physical model of a perfect compass, and
this step is what says whether a phone's compass behaves like it.

Open the page with `?debug=pose`. The pose readout's last line reads
`compass B · yaw Y · B+yaw S · B-yaw D · rule R · via V`, in whole degrees; `rule 2` is the current sign rule.
`B` is the bearing the calibration is given: the direction the camera faces, paired with the camera's pose.
`via` says how: `camera` (the camera's own bearing, while the camera is within 60° of level), `top` (the
camera's bearing worked out from the phone's top edge through the AR pose, while the camera points more than
60° up or down, as far as about 72° from level), `platform` (an iPhone's own heading, or any heading under
`?compass=alpha`: its axis is not known) or `withheld` (the compass has a reading that cannot be paired with
this pose: the camera looks nearly at the floor or the ceiling, or the browser and the AR runtime disagree
about how the phone is tipped or turned; the line then reads `compass none`). Add `&bearing=1` to run the previous sign
rule for the whole calibration (the tick, the one-point frame and the stored numbers, which are stamped `1`),
and `&compass=alpha` to run the earlier `360 − alpha` heading instead of the camera's, so each can be compared
with the new rule on one phone.

1. Stand still where AR started and note `B+yaw` and `B-yaw`. Hold the phone steady for a few seconds: the
   compass should not go to `none` (Android Chrome sends no event while the phone is still, and the last
   reading stands).
2. Turn 90° to the right on the spot, then hold still. Pass: `B+yaw` is within 5° of the first reading and
   `B-yaw` has moved by about 180°. Repeat for 90° to the left and for 180°.
3. Repeat with the phone tilted down 60° (the posture for tapping the floor), once more tilted down about 70°,
   and once about 80°, and note each separately. On Android `B` is where the camera points: its own bearing
   while the camera is within 60° of level (`via camera`), the same bearing worked out from the top edge past
   that, as far as about 72° (`via top`), and none beyond it (`via withheld`: a camera that looks nearly at the
   floor has no bearing to speak of). `B+yaw` should hold still in all of them: if it holds in `camera` and
   not in `top`, that is the finding, and `line.turn` (Procedure 4) says how the browser's frame and the AR
   pose's are turned against each other. On an iPhone which axis the heading follows
   is not known (`via platform`), and that is one of the things this test finds out. At 60° the camera's yaw
   is read from half of its forward direction's length, and nearer straight down from less, so it is the
   noisiest there. Write the numbers down and do not round them away. On a tablet, do one run in landscape
   too.
4. Calibrate, then compare the red north tick with a compass app, after turning. A constant `B+yaw` says the
   sign is right, not that it points at north: a constant offset (true against magnetic north, the phone's axis)
   shows only here, or against two surveyed points.

The spin test is the same on every runtime, so it is not only for the B2 device: run it on iPhone Safari
(8th Wall), on Android Chrome through `webxr.html` and on Android Chrome (8th Wall). Record, for each, the
readout lines and the compass app's reading.

#### Results — B2

| Device | Android | Chrome | ARCore | 1 decal | 2 world-locked | 3 no flicker | 4 north | 5 scan ok | 6 restart | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| Galaxy Tab S8 Ultra | 16 | 151.0.7922.169 | 1.55.261550593 | — | — | — | — | — | — | 2026-08-23, driven over MCP. Session reached, decal not: see below. |

**Partial run, 2026-08-23 — what a remote MCP session can and cannot reach.**
Driven from a desk, device stationary. Established:

- `/webxr.html` loads over the Tailscale cert, the `immersive-ar` support probe
  passes, and it forwards into the scanner — **Checklist B step 1 ✅**.
- An `immersive-ar` session starts and the dom-overlay HUD composites over it:
  `#status-text`, the coverage chip and the capture button are all live in the
  accessibility tree while the session runs — **Checklist B step 2 ✅**.
- HUD read *"Tracking lost — move slowly"* throughout, which is correct for a
  device that never moved.

**Steps 1–6 of B2 remain unverified, and cannot be reached this way.** Every one
of them is downstream of a calibration tap; a tap needs a hit-test, a hit-test
needs tracking, and tracking needs the device carried through a textured room.
That is a hard boundary, not a tooling gap — B2 needs a person holding the
tablet.

One further remote-only caveat: `#pose-readout` is `aria-hidden="true"` by
design (it changes every tick and would flood a screen reader), so it never
appears in the accessibility tree and its content cannot be read over MCP at
all. Confirm the readout visually on the device.

```bash
npm run qr -- "webxr.html"
```

## Checklist C — 4D person capture

**Status: unrun.** Every item below needs a person holding a phone (two, for C3). That is a
hard boundary, not a tooling gap. The wave-10 code landed with these outstanding, and they are
tracked here rather than quietly assumed — the same way wave 09 tracks its B2 item.

### C1 — 8th Wall camera contention *(blocking; may reorder the feature)*

The person recorder opens its own `getUserMedia` stream at portrait 1080p, deliberately not
the AR canvas (which has the HUD composited into it and is unusable as a reconstruction
input). On the 8th Wall path the camera is owned by `XR8`, and iOS Safari has historically
allowed only one active capture per page.

1. iPhone → `/` (8th Wall path), start a scan, wait for tracking.
2. Tap **More**, then **Record a person here**.
3. Record the outcome:
   - [ ] Recording starts and the AR session keeps tracking → **coexists**, nothing to change.
   - [ ] Recording fails with a camera error → **does not coexist.** Person capture is
         WebXR/Android-only until the 8th Wall path records from `XR8.CameraPixelArray`
         instead, which is lower resolution and may fall below 4DAnyone's 720p floor. Say so
         in the UI rather than failing obscurely.
4. Note the resolution actually delivered (`getSettings()` in the recorder status).

### C2 — Clip quality

1. Record a 6-second clip on iPhone and on Android.
2. Pull the clip (`GET /sessions/<id>/clip/clip.mp4`) and run `ffprobe` on it.
3. Confirm, per device:
   - [ ] Resolution ≥720p on the short edge, ideally 1080p
   - [ ] Portrait, roughly 9:16
   - [ ] Frame count ≥121 (`ffprobe -count_frames`)
   - [ ] The container actually decodes — the client-side count is an estimate from
         duration × nominal fps, and ffprobe is the authority
4. Confirm `pose-track.json` timestamps span the clip and `hasArSession` is true.
5. Note thermal behaviour: an AR session plus a separate camera capture is a heavy load, and
   sustained recording may throttle the tracking the pose track depends on.

### C3 — Multi-device sync residual *(supplies a constant)*

`DEFAULT_SYNC_TOLERANCE_MS` (`src/world/types.ts`) is currently **adopted at 50ms, not
measured**. ADR 0005 rule 5 says a tolerance must cite a measurement; this is the measurement.

1. Two phones on the same tailnet, both calibrated to the **same two ground markers** for one
   Place (this is what puts them in a shared frame — ADR 0005).
2. Both join one take; record a clip on each.
3. Read the residual back: `GET /takes/<takeId>` → each member's `sync.residualMs`.
4. Repeat ≥10 times and record the spread here:

   | Run | residualMs | Notes |
   | --- | --- | --- |
   |  |  |  |

5. Set `DEFAULT_SYNC_TOLERANCE_MS` from the observed spread and cite this table at its
   definition. **If the measured floor exceeds what a moving subject needs** (100ms at 1m/s is
   already 10cm of disagreement), the honest finding is that network round-trip sync is
   insufficient for multi-camera takes and only the single-clip densify path is viable — which
   would make 4DAnyone a dependency rather than a swappable densifier, and falsify ADR 0006's
   central claim. That is a real possible outcome, not a failure of the procedure.

### C4 — Playback

1. With the subsystem in stub mode (`cd subsystems/4d-capture && npm run stub`), queue a
   `person-4d-reconstruct` job for a person scan.
2. In the World Editor, open the scan's splat panel:
   - [ ] A "4D person" layer appears and animates on a loop
   - [ ] Toggling scan-splat visibility hides it and pauses playback
   - [ ] Resident memory stays bounded over a few minutes of looping (the windowed loader)
3. Where the subsystem fetches clips from, with `FDANYONE_CALLBACK_BASE` unset on the Scan server. The
   default is the page origin, `https://<this server's Tailscale name>:5173`, which Vite forwards to
   the API (`tests/unit/server/ingest_stream_server.test.ts` holds the URL; nothing has fetched
   through it from the subsystem's machine). The stub does not download clips, so on the machine the
   subsystem runs on:
   - [ ] `curl -fsS -o /dev/null -w '%{http_code}\n' https://<host>:5173/sessions/<sessionId>/clip/clip.mp4`
         prints `200` or `206` (with sign-in on, add `-H "Authorization: Bearer $FDANYONE_TOKEN"`, as
         the subsystem does)
   - [ ] On the GPU box, one take run without `--stub` does not fail with `could not download
         clip 1`, the error the subsystem gives when that fetch fails

### C5 — Upload limits *(S-08)*

The API takes at most `INGEST_MAX_CONCURRENT` uploads at once (default 16, twice the eight phones a
take may have), answers one more `503` with `Retry-After: 30`, and ends an upload that stops
arriving for 2 minutes, or arrives slower than 32 KiB a second on average after its first minute,
with `408` (`server/ingest_slots.ts`, `server/multipart_stream.ts`). The page sends a refused person
clip again after the wait (`src/capture/clip-upload.ts`). The unit tests run these on one machine;
these rows run them with phones.

1. Eight phones join one take and stop it together, so all eight clips upload at once:
   - [ ] Every phone ends on "Person clip uploaded", and none shows "Clip upload waiting"
2. Restart the server with `INGEST_MAX_CONCURRENT=1`. Start a walkthrough video upload on one phone,
   and while it runs, stop a person clip on a second phone:
   - [ ] The second phone shows "Clip upload waiting" with the server's reason and "Trying again in
         30 s (try 2 of 5)"
   - [ ] Its clip lands once the first upload is done, without anyone touching the phone
   - [ ] Unset `INGEST_MAX_CONCURRENT` and restart afterwards
3. Lock a phone partway through a large clip upload, and keep it locked for more than 2 minutes.
   Watch `ls -l "$SCANS_DIR/tmp"` on the server while it is locked:
   - [ ] The upload's `ingest-…` file stops growing and is gone within about 2 minutes: at once if
         the phone closed the connection, or once nothing has arrived for 2 minutes (`408`). No log
         line says which
   - [ ] Unlocked, the phone sends the clip again or says why it failed; record which
4. From a phone on the tailnet and off the LAN, upload a walkthrough video of more than 1 GB through
   `https://<host>:5173`:
   - [ ] It lands, however long it takes. Record the time, and the protocol Safari used (Web
         Inspector, Network, Protocol column): Vite's server ends an HTTP/1.1 upload through it after
         300 s (`server/http_server_options.ts`), and an HTTP/2 one has no such limit

---

## Checklist D — native ARKit (Scan iOS shell)

The Capacitor iOS shell runs `ScanARPlugin.swift` (ARKit) in place of the 8th
Wall engine, which starts only when the native session cannot. Build it on a Mac: `npx cap sync ios` in `mobile/`, open
`mobile/ios/App/App.xcodeproj`, set **your** Apple development team under
Signing & Capabilities, and run it on the phone. Use an iPhone with LiDAR for
the depth rows, and one without for the rest.

To drive the plugin directly, turn on **Settings → Safari → Advanced → Web
Inspector** on the phone, then open the app's page from Safari's **Develop**
menu on the Mac and use the console. The commands below run there.

| # | Step | Expected result |
|---|------|-----------------|
| 1 | Launch the app, start the scanner, grant camera permission | The camera shows behind the web view, fitted whole (contain fit); the HUD sits on top |
| 2 | Walk slowly around a room | Pose events move the overlay; the HUD tracking reads NORMAL |
| 3 | Aim at a wall: `await Capacitor.Plugins.ScanAR.hitTest({ x: 0.5, y: 0.5 })` | `rotation` is not `[0,0,0,1]`; its Y axis is horizontal (the wall's normal), so a placed item faces the wall |
| 4 | Background the app for 10 s, then return | The Web Inspector shows the state after return: the first `tracking` event is `notAvailable`, then pose events carry `normal` or `limited.relocalizing`. The page logs each change as `[native-ar] trackingStatus: NOT_AVAILABLE`, then `NORMAL` (or `LIMITED (RELOCALIZING)`), and, because tracking was missing for more than a second (`RECOVERY_SUSPECT_MS`), a suspect epoch: `[native-ar] frame discontinuity <n>: recovered`. That line says the coordinates may have moved, not that they did: judge whether the scan keeps its coordinates by the overlay, which should sit on the same spot of the floor. Whether a loss this long should open an epoch for the native session, as it does for the web runtimes, is the owner's call; until it is made, record what the log shows. Since wave 14 a session with no named Place (`?world=default`) does not relocalize: ARKit restarts it at once in a new frame, so expect a fresh start there instead of `limited.relocalizing` (`sessionShouldAttemptRelocalization`). The plugin says so with a `reset` event before the new frame's first pose, and the page logs `[native-ar] the native session started again in a new frame: interruption`, then `[native-ar] frame discontinuity <n>: reset`. If that `reset` line is missing after a return to a `default` scan, record it: ARKit did not ask the plugin before it restarted |
| 5 | Walk the room for a few seconds, then `await Capacitor.Plugins.ScanAR.saveWorldMap({ name: 'room-7' })` | Resolves with `{ name, bytes }`. Right after start it rejects with ARKit's reason, so save once the room is mapped |
| 6 | Quit the app fully, relaunch, stand where the map was saved, and run `await Capacitor.Plugins.ScanAR.start({ depth: false, hitGrid: 20, worldMap: 'room-7' })` before the scanner starts | Resolves with `worldMap: "loaded"`; `tracking` events go `limited.relocalizing`, then `normal`, and the overlay lines up with the saved room |
| 7 | Quit the app fully again, relaunch, and run the same start with `worldMap: 'room-none'` | Resolves with `worldMap: "missing"`, and the session runs fresh |
| 8 | `await Capacitor.Plugins.ScanAR.saveWorldMap({ name: '../x' })` | Rejects: "A world map name may only use letters, digits, dashes and underscores" |
| 9 | On a LiDAR phone, quit the app and relaunch, then run `await Capacitor.Plugins.ScanAR.start({ depth: true, hitGrid: 20 })` and `await Capacitor.Plugins.ScanAR.captureFrame({ depth: true })` | The start resolves, and the result has a `depth` payload with `width`, `height` and `metersBase64` |
| 10 | With row 6's session running, background the app, wait 10 s, return, then open Xcode → Devices and Simulators → the app → Download Container | `AppData/Library/Application Support/ScanWorldMaps/room-7.worldmap` exists: the autosave ran when the app went to the background |
| 11 | Start the scanner, wait 3 s after tracking reads NORMAL, then run `(await Capacitor.Plugins.ScanAR.captureFrame({ depth: false, maxLongEdge: 1280, jpegQuality: 0.8 })).exposure`. Glance at a bright window for 2 s. Then walk into a much darker room, stay 10 s, and run it again. Background the app, return, and run it at once and after 3 s | `locked: true` and `whiteBalanceLocked: true`, with `durationS` 0.004 or less in a lit room. Exposure and colour do not drift while locked, nor with the glance. The darker room relocks after about 5 s (a visible step, then `locked: true` again). Just after the return it reads `locked: false`, and `true` after 3 s |
| 12 | Same call, standing still, then while turning quickly | `width` 960, `height` 1280, `intrinsics` with `fx` near `fy`, `cx` near 480 and `cy` near 640; `motionBlurPx` under 1 standing still and well over 3 in a quick turn. Save the `jpegBase64` and check it is upright and sharp |
| 13 | Turn **Camera frames** on and stream a walk around a room, once in good light and once with the lights low | The server's `keyframes.jsonl` lines carry `fx`, `fy`, `cx`, `cy`, `perFrame`, `exposure` and `motionBlurPx`; most `motionBlurPx` are 4.5 or less in good light, the gate's limit for the app's 1920 px keyframes (`NATIVE_MAX_MOTION_BLUR_PX` in `src/capture/keyframes.ts`: 3 px at 1280, scaled; `tests/unit/node/wp-ios-capture.test.ts`); in low light frames still arrive, with `[keyframes] no sharp frame in 4 tries` lines in the console. Record the number of frames, bytes per frame and any skipped count |
| 14 | Leave a scan without End scan. Open the scanner on a Place name this phone has never saved: `location.assign('/?world=leave-1')`. Tap Scan a room and walk the room for half a minute with tracking NORMAL. Leave the page from the console with `location.assign('/viewer.html')`. Open the geo view with `location.assign('/locar-viewer.html')`, which hands it the Places, and close it. Then `location.assign('/')`, tap "Photo-real on this iPhone" under Ways to scan, and close that. Before any other scan, run `await Capacitor.Plugins.ScanAR.start({ depth: false, hitGrid: 20, worldMap: 'leave-1' })`, then `await Capacitor.Plugins.ScanAR.stop()`. Repeat with `leave-2`, leaving by `location.reload()` instead | The camera indicator (the green dot at the top of the screen) goes off a few seconds after the scanner closes, once the map is saved. The geo view and the splat capture both open; neither is refused with "Stop the scan before…". The start resolves with `worldMap: "loaded"`: the map was saved as the scan ended. The same after the reload |
| 15 | The hit grid's cost, over a 10-minute walk. Profile the app from Xcode (Product → Profile, Time Profiler) and walk a named Place with tracking NORMAL. Then, standing still and aimed at a wall: `let grid; await Capacitor.Plugins.ScanAR.addListener('hits', (e) => { grid = e })`, wait a second, and compare `grid.samples[10 * grid.cols + 10]` with `await Capacitor.Plugins.ScanAR.hitTest({ x: 0.525, y: 0.525 })` | On the main thread, `castHitGrid` only builds rays: no ARKit `raycast` runs under `session(_:didUpdate:)`. The raycasts run on another thread, the `com.companionintelligence.scan.hits` queue. Write down their share of the CPU, the frame rate, the battery drop and the thermal state, and that the app did not crash. Both samples hit, within a few centimetres of each other: the grid cell and the hit test aim at the same point of the overlay |
| 16 | ARKit failing the session. Turn the app's camera off (Settings > Privacy & Security > Camera > Companion Scan), open the app and tap Walk the room. Then run `await Capacitor.Plugins.ScanAR.captureFrame({ depth: false })`. Turn the camera back on and start again. If ARKit ever fails a scan under way in any row (the console line below, after poses), record it | The scanner's status line reads "Camera access is blocked", whatever the phone's language. The console shows `[native-ar] the native session failed:` with `{"code":103,"domain":"com.apple.arkit.error"}`, and no `[native-ar] trackingStatus: NORMAL`. The capture rejects with "AR stopped: …". The next start runs. A failure after poses opens the "AR stopped" sheet; "Save and end" saves the scan so far and ends it |
| 17 | A saved map ARKit refuses. ARKit gives no way to make it refuse one on purpose, so watch every start from a saved map (rows 6 and 14, and each scan of a saved Place) for `[native-ar] the native session started again in a new frame: worldMapRejected` | Where it appears: tracking starts afresh, the overlay does not line up with the saved room, and the scan goes on. The usual refusal comes while the session is still relocalizing (`LIMITED (RELOCALIZING)`), before tracking has read NORMAL: then the `worldMapRejected` line is all the page logs of it, and the scan stays in its first epoch, because nothing was recorded in the refused map's frame. Only when ARKit refuses the map after tracking has read NORMAL does the console also log `[native-ar] frame discontinuity <n>: reset` and the scan start a new epoch. A start run from the console (row 6) resolves with `worldMap: "rejected"`, or with `"loaded"` when ARKit refused the map only after the session's first frame. After the first autosave that follows, the refused map is the `.previous` copy beside the Place's map in the container (row 10); the next autosave replaces it. Write down the Place, the phone, and whether tracking had read NORMAL before the line |
| 18 | The geo view with something open over the app. From the console, open the sheet sign-in uses: `await Capacitor.Plugins.Browser.open({ url: 'https://example.com' })`. While it is up, run `await Capacitor.Plugins.ScanAR.openGeoView({ places: [] })`. Close the sheet, and run it again; then `await Capacitor.Plugins.ScanAR.closeGeoView()`. Then run `Capacitor.Plugins.ScanAR.openGeoView({ places: [] }); await Capacitor.Plugins.ScanAR.closeGeoView()` in one line, then `await Capacitor.Plugins.ScanAR.start({ depth: false, hitGrid: 20 })` and `await Capacitor.Plugins.ScanAR.stop()`. Last, open the sheet again and run `location.assign('/locar-viewer.html')`; once that page has loaded under the sheet, close the sheet and tap **Show Places again** | Over the sheet, the call rejects at once with "Close what is open over the app before opening the geo view." and nothing opens. With the sheet closed it resolves `{ shown: 0 }` once the geo view is up, and `closeGeoView()` closes it. Opened and closed at once, the geo view comes up and goes, and both calls resolve. The start after it resolves: nothing is left open that would refuse it with "Close the geo view before starting a scan". Under the sheet, the geo-view page reads "could not open the native geo view (Close what is open over the app before opening the geo view.)" and shows **Show Places again**, which opens the geo view with the Places once the sheet is closed |
| 19 | Leaving the app while a map is being saved, and how long a save takes. With row 6's session running and the room mapped, run `Capacitor.Plugins.ScanAR.saveWorldMap({ name: 'room-7' }).then(console.log, console.error)` and go to the home screen at once. Wait 30 s, return, and download the container (row 10). Also pull Control Center down and back during a scan, and run two saves at once: `await Promise.all([Capacitor.Plugins.ScanAR.saveWorldMap({ name: 'room-7' }), Capacitor.Plugins.ScanAR.saveWorldMap({ name: 'room-7' })])`. Last, on the largest Place at hand, walk all of it for 10 minutes with tracking NORMAL, then tap Stop | On return the console shows the first save's `{ name, bytes }`, and Xcode's console has no `out of background time` line. Both of the two saves resolve, one after the other. The container has `room-7.worldmap` with the time of the last save and `room-7.worldmap.previous` beside it, and a start with `worldMap: 'room-7'` resolves `loaded`. With Control Center, Xcode's console logs `[ScanAR] autosave skipped:` only while tracking is not NORMAL or the room is not mapped. Each save logs `[ScanAR] world map handed over in <s> s: <n> bytes written`: write down the longest time and its bytes, on the large Place above all. A handover slower than the 10 s wait logs `after the wait` in that line, and its map is still written |

Rows 5–10 test the plugin directly. In the app, the native session takes its
map name from the page's `?world=` Place (never `default`), so these rows are
the check of relocalization until the Place flow is confirmed on a phone (see
ADR 0010).

**The app around the scan.** Rows 20 to 22 time the app's start and check which runtime may have the camera.

| # | Step | Expected result |
|---|------|-----------------|
| 20 | Launch time (N-01 of the iOS review). Delete the app, install a debug build, and launch it from the home screen while a screen recording with a clock runs. Read the console in Web Inspector, or launch with `xcrun devicectl device process launch --console --terminate-existing --device <id> com.companionintelligence.scan` in place of the tap. Quit the app from the app switcher and launch it again, then run `location.reload()` in the console. Make one of the launches with Xcode's debugger detached: install with `xcrun devicectl device install app`, not Xcode's Run | The start screen shows within 5 s of the tap, both times. The console has one line each time the Start button is ready: `[launch] first launch: Start ready <ms> ms after the page began loading (first paint <ms> ms; page began <time>)` on the first launch, `[launch] relaunch: …` after the relaunch, and `[launch] page load: …` after the reload. Write down the three times, the time from the tap to the start screen in the recording, and which launches had the debugger attached. A first launch that stays blank for long, as the Simulator's did for over a minute, is a finding: record it in Web Inspector's Timelines tab |
| 21 | Person capture while ARKit scans. Tap Walk the room, pick a Place, and walk until tracking reads NORMAL. Tap **More** and look at the Person button, then tap it. Read `document.getElementById('person-capture-btn').title` in the console | The Person button is dimmed and reads Off. The tap shows `✕ Person capture is off while ARKit runs the scan: both need the camera` in the status line and does nothing else: no camera prompt, no recording, and the camera picture keeps moving. Tracking stays NORMAL, with no `[native-ar] trackingStatus: NOT_AVAILABLE` line. The title is the same sentence, without the ✕ |
| 22 | 8th Wall in the app. With Web Inspector's Network tab open, run `location.reload()` and wait at the start screen, then run `await XR8.loadChunk('slam')`. Next, run `location.assign('/?ar=8thwall')`, tap Walk the room, pick a Place and walk until tracking reads NORMAL. Tap **More**, then **Record a person here**; wait 6 s, tap **More** and the row again. Wherever a native start fails in another row (`[native-ar] the native session did not start; using the web runtime:`), look at the row there too | At the start screen the Network tab lists `xr.js` and no `xr-slam.js`, and the `loadChunk` call fetches `xr-slam.js` and resolves. With `?ar=8thwall` the status line reads "8th Wall ready", the console shows `[8thwall] Camera status:` lines, then `[8thwall] trackingStatus: NORMAL`, and no `[native-ar] trackingStatus:` line. The **Record a person here** row is not dimmed and has no "Not during a walk on this phone" line, and the first tap reaches the recorder: record whether it records ("Recording a person") and whether 8th Wall keeps tracking, as Checklist C1 asks. After a failed native start the row is not dimmed either, and `xr-slam.js` is fetched only then |

Rows 20 to 22 check on the phone what the tests read in the code. Row 20: the scanner logs one launch line each time its
Start button is ready: `first launch` until this phone has logged one, then `relaunch` in a new run of the app and
`page load` within a run (`tests/unit/node/launch_timing.test.ts`). Row 21: while the native runtime has the scan, the
Person button is off and a tap never asks for the camera (`tests/unit/node/person_clip_camera.test.ts`). Row 22: the iOS
app loads the engine without its SLAM chunk, which `src/ar/eighthwall.ts` loads when 8th Wall starts
(`tests/unit/node/desktop_engine_state.test.ts`), and a scan on 8th Wall offers person capture again
(`person_clip_camera.test.ts`). Not run on a device.

**Room outline, RoomPlan** (on by default on a device with LiDAR; [docs/targets/ios.md](../targets/ios.md)).
Row 23 needs an iPhone with LiDAR, a tape measure, the Mac's server log, and an iPhone without LiDAR for its last step.

| # | Step | Expected result |
|---|------|-----------------|
| 23 | On the LiDAR iPhone, tap Walk the room, pick a scratch Place, walk until tracking reads NORMAL, and tap **More**: **Room outline** is On. Close it, scan the room for a minute, then tap **Finish** and **Save room**. RoomPlan's screen opens: walk the walls as its coaching says, tap **Done**, and time how long until the finished room shows. It is sent by itself about 2.5 s later, or at once with **Save room**. On the Mac, open the scan's room, the newest `*.roomplan.json` in the server's scans folder (`SCANS_DIR`, `./scans` by default), and measure two walls and a door with the tape. Open the scan's floor plan and its things. Then scan again and tap **Skip** on RoomPlan's screen. Scan a third time, swipe the app away while RoomPlan's screen is open, and open the app again. Then walk three rooms, tap **Save room** in the last one, and measure that one. Last, on the iPhone without LiDAR, open **More** | The server log says `[scan] Saved the RoomPlan room of <scan>: <n> surfaces`, and the file holds `walls`, `doors`, `windows`, `openings`, `floors` and `objects`, `roomPlanVersion`, `osVersion` and `frame`. Write down the build time after Done (after 30 s the room as it grew is sent instead), `frame` (`scan` is expected; `unverified` means RoomPlan's room cannot be placed in the scan), which entry of a wall's `dimensions` is its width, and each measured length against the tape. The floor plan has the room's walls, doors and windows where they stand, an open doorway as a gap, and the furniture as things with sizes that match the tape. The scan's `roomOutline` extra says `kept`, with a `reason` when RoomPlan did not finish. With Skip the scan is saved with no room, `roomOutline` says `cancelled`, and the page logs `[room] no room goes with this scan: cancelled`. The scan that was open when the app was swiped away reaches the server once, with its 3D points and without a room. The floor plan of the three rooms has the floor of all three (write down its area against the tape), and no piece of furniture is on it twice. On the iPhone without LiDAR More has no **Room outline** row |
| 24 | The LiDAR layer, on a LiDAR iPhone with a scratch Place, and again on a LiDAR iPad Pro (held upright and on its side: see whether a walk sends `lidar` events, and whether the points sit on the camera picture both ways). Open the start screen: **LiDAR depth points** is shown and **on**, with "Saved in the 3D model, in colour." under it. Walk the room until tracking reads NORMAL for a minute, then **Finish** and save, and run `node scripts/audit-scan-glb.mjs` on the saved GLB. Turn **LiDAR depth points** off, quit the app and open it again: it is still off. Turn it back on. Walk for three minutes at an even pace, close to a wall once, past a window and a mirror, round a corner, and with the app sent to the background for a minute and brought back. With the Xcode console open, count the `lidar` events in ten seconds, and read the first one's `depthWidth` and `depthHeight` and `count`. In Xcode's debug navigator write down the app's memory at the start and after three minutes, and the thermal state after ten. **Finish**, read the LiDAR line on the sheet, tap **Save room**, open the scan in the editor and turn **Depth** on. Rotate the view, turn Depth off and on, and tap on the points. On an iPhone without LiDAR, open the start screen | The switch is shown only on the LiDAR device and is on until turned off. The scan made with it off has no `lidar-points` node, no `lidarPointCount` in its extras, and the audit names no LiDAR layer. With it on the Finish sheet's LiDAR line says how many points were kept and where, the GLB has a group `lidar-points` with one `lidar-points-e<k>` child for each tracking epoch (the background pass may start a second), `lidarPointCount` and `lidar` in the extras, and the audit counts the layer apart from the feature cloud. Roughly two `lidar` events a second while tracking reads NORMAL, none while it does not, and none with the switch off. Write down: the first event's depth map size (the code assumes 256 x 192 only from a comment), the points per event, the point count and file size after three minutes, whether the points lie on the walls and the colours sit where they belong (a window frame's colour on the glass, a ghost of the room beside the real one is a registration or epoch fault), the memory and thermal figures, and how the editor draws and picks with the layer on. The Depth row is in the editor only for this scan and starts off. The iPhone without LiDAR shows no switch. On the iPad Pro the code expects the same as on the iPhone, but no iPad run is recorded: write down whether the switch is shown, whether events come, and how the page and the camera image sit in the window |

Row 23 checks on the phone what `tests/unit/node/native_ar_room_plan.test.ts` reads in the Swift and runs against a
stand-in plugin, and what `tests/unit/server/room_plan.test.ts` runs on the server: Room is offered only where the plugin
says RoomPlan runs and stays on until turned off; the whole scan is kept on the phone before RoomPlan's screen opens
(`tests/unit/node/scan_outbox_page.test.ts`); RoomPlan runs on the scan's own session after a named Place's map is
saved, and the page ends the session after the room whatever happened on RoomPlan's screen; the room goes up as the
upload's `roomPlan` part, and the server keeps it beside the scan, serves it, deletes it with the scan, and never refuses
a scan for its room. RoomPlan's own behaviour on that session, the room's frame and its accuracy are what only a phone
can show. Not run on a device.

Row 24 checks on the device what the tests read and run without one: `tests/unit/node/lidar_layer_ios.test.ts` reads the Swift
(the capability, the option, the cadence, the event's fields), `ios/SplatKit/Tests/SplatSolveTests/LidarLayerTests.swift`
unprojects synthetic buffers on a Mac, `tests/unit/node/lidar_layer_setting.test.ts` and `native_ar_provider.test.ts` run the
switch and the provider against a stand-in plugin, and `lidar_layer_glb.test.ts`, `lidar_layer_optimize.test.ts` and
`lidar_layer_editor.test.ts` hold the layer's shape through the exporter, the server's optimize pass and the editor. What only
a LiDAR phone can show is the density of a real depth map, whether a depth pixel and the colour at the same place in the
captured image are the same surface, and what three minutes of it cost in memory, heat and battery. Not run on a device.

Row 14 checks on the phone what `tests/unit/node/wp-leave-scanner.test.ts` reads in the code: the page stops the AR
provider on `pagehide`, and the plugin ends its session itself when the web view loads another page, after it saves a
named Place's map. Not run on a device.

Rows 15 to 19 check on the phone what the tests read in the Swift and run against a stand-in plugin. Row 15: the hit
grid's raycasts run off the main queue, one grid at a time, with the event's shape unchanged
(`tests/unit/node/native_provider.test.ts`). Rows 16 and 17: ARKit's failure ends the session as `stop()` does, and
the page ends the scan; a refused map restarts the session without it, and the page starts a new epoch only when
tracking had read NORMAL before the refusal (`tests/unit/node/wp-leave-scanner.test.ts`,
`tests/unit/node/native_ar_provider.test.ts`). Row 18: the geo view opens only over nothing, and the geo-view page offers
it again after a refusal (`wp-leave-scanner.test.ts`). Row 19: one save at a time, each with background time, and a map
ARKit hands over after the wait still written (`tests/unit/node/mobile_shell_config.test.ts`). The cost the old hit grid
had on the main queue was never measured, so row 15 records the new one rather than a gain, and how long ARKit takes to
hand over a large Place's map was never measured either, so row 19 records it. Not run on a device.

**In the Android app**, row 4 reads differently. ARCore has no relocalization state, so after a
resume a session that had already tracked reports `notAvailable`, then plain `limited`, with no
reason, until it tracks again; the page reads that as LIMITED with no reason
(`ScanARRules.java`, `everTracked`). Not run on a device. The Android app has a checklist of its
own: Checklist E.

### D-sign-in — the Companion session on the iPhone

Rows S1 to S4 check on the phone what the tests read in the code and run against stand-ins. The app keeps its session in
the Keychain, bound to this phone (`ScanKeychainPlugin.swift`, `src/shared/shell-session-store.ts`;
`tests/unit/node/shell_session_keychain.test.ts`, `tests/unit/node/mobile_shell_config.test.ts`), and moves there a token
an older build kept in `localStorage`. It signs in with a state of its own (`tests/unit/node/shell_sign_in.test.ts`). It
reads the editor's pictures and downloads with the session in a header (`tests/unit/node/editor_hub_login.test.ts`). A
socket carries a URL token of five minutes, never the session (`tests/unit/node/url_token.test.ts`). The rows need a Scan server with sign-in on (`PORTAL_OIDC_ENABLED` on and
`OIDC_ISSUER_URL` set), updated with this build (`mobile/README.md`, *Companion Account sign-in*), and the Web Inspector
console as above. None has run on a device.

| # | Step | Expected result |
|---|------|-----------------|
| S1 | Tap Sign in with Companion Account and finish the sign-in. Run `localStorage.getItem('companion-scan-shell-session')`, then `await Capacitor.Plugins.ScanKeychain.get({ key: 'companion-scan-shell-session' })`. Quit the app fully, relaunch it, and read the Sign-in row again | The sheet closes by itself and the Sign-in row reads "Signed in." The first command gives `null`. The second gives `{ value }`, and `JSON.parse(value)` holds `server`, the Scan server's address, and `token`. After the relaunch the row still reads "Signed in." |
| S2 | Install a build from before the Keychain store, which kept the token in `localStorage`, and sign in with it. Install this build over it without deleting the app, launch it, and run row S1's two commands | Still signed in, with no new sign-in: the Sign-in row reads "Signed in." `localStorage` gives `null`, and the Keychain holds the token, with this server |
| S3 | After row S1, make an encrypted backup of the phone in Finder, or an iCloud backup, and restore it to a second iPhone. Open the app there | The app's Places and its saved Scan server came back with the backup, and the Sign-in row offers sign-in again: the session did not come with them. If the app or its Places did not come back (a restore does not download a development build again), the row shows nothing: record it as blocked |
| S4 | Open a scan in the editor that has a LAS, floor-plan or splat download. Wait more than 5 minutes, then tap one of its download links | "Preparing file…" shows, then the share sheet opens with the file, and Save to Files keeps it whole. For a file over 32 MiB the app says that your browser downloads it, and it does, without a `401`: the app signed its address at the tap. The Web Inspector's network list shows a `POST /authenticate/url-token` for that one alone |
| S5 | In both phone apps, with sign-in on or off: open a room on the 3D rooms page (`explore.html`) and press **Tour**. Press **Save frame** and save the picture from the share sheet, with Save Image on iOS. Set **Seconds** to 60, press **Save video** and save that too. Close the tour and press **Save 3D file** | The share sheet opens with `room-tour.png`, then with `room-tour.mp4` or `room-tour.webm`, then with the room's `.glb`. iOS asks once to add to Photos, in the words of `Info.plist`. Both files open where they were saved, and the video plays for the whole minute |

Row S4 applies to the Android app too: run it there after row 11 of Checklist E. So do rows S1 and S2, with
`ScanKeystore` in place of `ScanKeychain`: that app seals the session with an Android Keystore key, and moves there a
token an older build kept in `localStorage`.

## Checklist E — native ARCore (Scan Android app)

The Android app (`mobile/android`) runs `ScanARPlugin.java` (ARCore) and falls back to 8th Wall,
then WebXR, when the native session cannot start, unless the camera was refused (row 10). Install the debug APK with `adb install -r`:
`mobile/android/app/build/outputs/apk/debug/app-debug.apk`, or the device kit's ARCore build. Use
a phone or tablet with Google Play Services for AR installed (the Galaxy Tab S8 Ultra and S9
Ultra) for every row but row 13, which needs a device without ARCore, such as a Beam Pro.

To drive the plugin, open `chrome://inspect` in Chrome on the Mac with the device on adb, choose
the app's WebView, and use its console: a debug build lets Chrome inspect it. The commands below
run there.

| # | Step | Expected result |
|---|------|-----------------|
| 1 | Launch the app | Check the connection options on a fresh install or verify the server and account in Settings on a configured device. Record any permission prompts |
| 2 | Before AR starts: `await Capacitor.Plugins.ScanAR.capabilities()` | `platform` is `android`, `engine` is `arcore`, `supported` is true and `checking` is false. `depth` says whether the device has the ARCore depth API, and `planes` is true (row 14). Right after launch `checking` can still be true: ask again a second later, as the page does |
| 3 | Read the status line before AR starts | It reads "ARCore ready", which says only that the native runtime was chosen |
| 4 | Select the test Place on Home, tap **Scan a room** and allow the camera | Record when location and camera prompts appear. The camera shows behind the web view, fitted whole (contain fit), with the HUD on top. The console shows `[native-ar] trackingStatus:` lines and no `[native-ar] the native session did not start; using the web runtime:` warning |
| 5 | Walk slowly around the room | The overlay moves with the phone and the HUD tracking reads NORMAL. The point cloud and the hit samples grow |
| 6 | Aim at a wall: `await Capacitor.Plugins.ScanAR.hitTest({ x: 0.5, y: 0.5 })` | `hit` is true; `rotation` is not `[0,0,0,1]`, and its Y axis is horizontal (the wall's normal), so a placed item faces the wall |
| 7 | Press Home, wait 10 s, then return to the app | While the app is away, another camera app can open the camera: the paused session released it. On return the console logs `[native-ar] trackingStatus: NOT_AVAILABLE`, then `LIMITED` with no reason, then `NORMAL` once ARCore tracks again. Record whether the overlay sits on the same spot of the floor |
| 8 | With the floor in the middle of the view: `await Capacitor.Plugins.ScanAR.setOriginAnchor({ x: 0.5, y: 0.5, heading: 0 })`, then `await Capacitor.Plugins.ScanAR.getOriginAnchor()` | Both resolve with `anchor` set; the second gives the pose as ARCore last refined it. `adb shell run-as com.companionintelligence.scan ls files` lists `scan-origin-anchor.json`. Pointed at empty sky, `setOriginAnchor` rejects |
| 9 | Only where row 2 said `depth: true`: quit the app, relaunch, then `await Capacitor.Plugins.ScanAR.start({ depth: true, hitGrid: 20 })` and `await Capacitor.Plugins.ScanAR.captureFrame({ depth: true })` | The start resolves, and the frame has a `depth` payload with `width`, `height` and `metersBase64`. Where row 2 said `depth: false`, the start rejects: "This device has no ARCore depth support, so depth capture is unavailable." |
| 10 | Take the camera back (`adb shell pm revoke com.companionintelligence.scan android.permission.CAMERA`), relaunch, start AR and choose Don't allow | `start()` rejects with "Camera permission was not granted, so AR cannot start." Android asks once: the scanner does not try 8th Wall, whose camera request would ask again. The start screen says "Camera access is blocked" and tells you to turn Camera on in the app's permissions in Settings |
| 11 | On a Scan server with sign-in on (`PORTAL_OIDC_ENABLED`), tap Sign in with Companion Account | Custom Tabs opens the server's sign-in. After CI-Portal, Android returns to the app on `com.companionintelligence.scan://auth`, the tab closes and the Sign-in row reads "Signed in." Skip it on a server with sign-in off |
| 12 | Install the separate **Scan 8W** build (`scan-android-8thwall-debug.apk`, or `npm run build:8thwall` in `mobile/` and Gradle) and repeat rows 3 to 5 | The status line reads "8th Wall ready", and no `[native-ar] trackingStatus:` line appears. `[8thwall] Camera status:` lines say whether the start got past `hasStream` to `hasVideo`, then `[8thwall] trackingStatus:` reads NORMAL. Press Start again if it stalls at `hasStream` (on a Beam Pro in Chrome, about 2 starts in 8 reach video) |
| 13 | On a device without ARCore, or with Google Play Services for AR uninstalled: launch, read `capabilities()` and the status line, then start AR | `supported` is false, and `reason` says why: "This device does not support ARCore.", "ARCore is not installed. Install or update Google Play Services for AR." or, where ARCore could not find out, "ARCore couldn't check this device. Install or update Google Play Services for AR." Ten seconds after launch `checking` is false. Where ARCore can run but is missing, `installable` is true and the status line reads "ARCore is not installed, using 8th Wall". The scanner runs on 8th Wall |
| 14 | Planes. With AR running, in the console: `await Capacitor.Plugins.ScanAR.addListener('planes', (e) => console.log(e.planes.length, JSON.stringify(e.planes.map((p) => [p.id, p.type, p.polygon.length])), e.subsumed ?? []))`, then walk the floor and pass a wall and a table | One line at most every second, and only while a plane grows or a new one appears. Each plane has an `arplane-<n>` id that stays the same from line to line, a `type` of `HORIZONTAL_UPWARD_FACING`, `HORIZONTAL_DOWNWARD_FACING` or `VERTICAL`, and at most 64 outline vertices. When two floor planes merge, the one taken over is named once in `subsumed` and is not listed again. Write down how many seconds pass before the floor's first line, and whether a table top comes up as its own upward plane |
| 15 | Leave a scan without End scan. Start AR as in row 4 and walk until tracking reads NORMAL. Then run `location.reload()` in the console. Start AR again, and repeat with `location.assign('/')` | Within a second or two of the page going, the green camera dot at the top of the screen goes off, and another camera app can open the camera. The page that loads hears nothing from the old session: no `[native-ar] trackingStatus:` line until AR is started from it, and AR starts from it as in row 4 |

Rows 2, 6, 8, 9 and 14 test the plugin directly. The [Android configuration tests](../../mobile/tests/native-config.test.mjs) check distinct IDs for the phone, 8th Wall and WebXR packages. Check the signature before updating an existing package. Preserve pending scans on any conflict. The [Galaxy Z Fold7 record](../targets/android-arcore.md#status) covers an earlier walk.

Row 15 checks on the device what `tests/unit/node/wp-leave-scanner.test.ts` reads in the Java and in Capacitor's Android
bridge: the bridge calls each plugin's `removeAllListeners()` as the WebView starts to load another page, and the plugin
then releases ARCore and the camera as `stop()` does. Not run on a device.

The scanner turns row 14's planes into the scan's room structure (`src/ar/native-scene.ts`): a vertical plane is a
wall, a downward one the ceiling, an upward one the floor when it lies within 15 cm of the lowest upward plane, and any
other upward plane a raised surface with no tag. Planes alone cannot see the object itself, so a detection is placed on
them (`src/spatial/scene-raycast.ts`) only when ARCore's hit test and feature points miss it, and they ride in the
scan's upload as its `sceneGraph`. Nothing about them has run on a device.

**Person capture beside ARCore.** Row 16 checks which runtime may have the camera, as Checklist D row 21 does on iOS.

| # | Step | Expected result |
|---|------|-----------------|
| 16 | Person capture while ARCore scans. Start AR as in row 4 and walk until tracking reads NORMAL. Tap **More** and look at the Person button, then tap it. Do the same on the 8th Wall build (row 12) | Under ARCore the Person button is dimmed and reads Off. The tap shows `✕ Person capture is off while ARCore runs the scan: both need the camera` in the status line and does nothing else: no camera prompt, no recording, and the camera picture keeps moving, with no `[native-ar] trackingStatus: NOT_AVAILABLE` line. On the 8th Wall build the button is not dimmed and the tap reaches the recorder: record whether it records and whether 8th Wall keeps tracking, as Checklist C1 asks |

Row 16 checks on the device what `tests/unit/node/person_clip_camera.test.ts` reads in the code: while ARCore has the
scan, from the moment the native runtime is chosen, the Person button is off and a tap never asks for the camera; on a
web runtime it is on. Not run on a device.

**A turned display.** Android 16 does not hold an app to portrait on a display of 600 dp or more, so the app can turn.

| # | Step | Expected result |
|---|------|-----------------|
| 17 | A tablet, or an unfolded foldable, with Android 16, held upright. Start AR as in row 4 and walk until tracking reads NORMAL. Choose a spot on the floor you can tell again, such as the leg of a table, and aim at it so that the overlay marks it. Turn the device a quarter, half a turn from that, and back. In each position look at the overlay on that spot, capture with readable text in view, and open the uploaded keyframe picture. Repeat with AR started while the device lies on its side | In every position the camera picture is upright and whole, and the overlay stays on the spot. Each keyframe picture is upright, wide or tall as the device was held. No `[native-ar] frame discontinuity` line comes with a turn |

Row 17 checks on the device what `ScanARDisplayTurnTest.java`, `tests/unit/node/native_ar_codec.test.ts` and
`tests/unit/node/native_ar_provider.test.ts` check without one. Not run on a device.

**Coming back to a walk, and location.** Rows 18 and 19 are for the Android app. Run row 18 in Chrome at `/?ar=8thwall` too.

| # | Step | Expected result |
|---|------|-----------------|
| 18 | On the 8th Wall build (row 12), walk until tracking reads NORMAL. Lock the phone for 30 s, unlock it and walk on. Then finish and save | The camera picture moves again by itself within a few seconds. Where Android had ended the camera, the console logs `[8thwall] The camera ended while the page was away — starting the engine again` and new `[8thwall] Camera status:` lines. Either way a `[8thwall] frame discontinuity` line follows, photos are taken again, and the scan has what was seen before and after the lock. If the camera cannot be opened again, the "AR stopped" sheet opens, and **Save and end** keeps the walk |
| 19 | On a fresh install, allow **Location** for the app in Android's settings, with **Use precise location** on: a walk never asks for it. In Scan, turn on **Settings > Location > Suggest the nearest place**. Tap **Scan a room**, walk for a minute, finish and save. Within 10 minutes make a place with **New place** on Home. Do it all again with **Use precise location** off | No question about location comes up. Each scan's `.json` sidecar in the scans folder has `geoLat` and `geoLng`, and `GET /projects/<id>` gives the new place a `geoPose` |

Row 18 checks on the device what `tests/unit/node/frame_epoch_eighthwall.test.ts` plays with a stand-in for the engine, and
row 19 what `tests/unit/node/wp-walk-location.test.ts` and `tests/unit/node/mobile_shell_config.test.ts` read in the code. Not
run on a device.

**Android's Back.**

| # | Step | Expected result |
|---|------|-----------------|
| 20 | On Home, tap **Scan a room** and press Back at once, before the first camera picture. Open the app again. Then open Help in Settings and press Back while it shows | Nothing is open that Back could close while the camera starts, so the app goes to the background. Opened again, it shows the walk or Home and both answer to taps. Record what Back does under Help: Help has no Back step of its own, so what lies under it may close |

Row 20 comes from reading `src/ui/fp/back-stack.ts`. Not run on a device or an emulator.

## Checklist F — Meta Quest 3 scene scanner (WebXR, `/quest.html`)

The web scanner in scene mode: the WebXR session asks for the room the headset already knows from Space Setup
(`plane-detection` and `mesh-detection`) and requires nothing (`src/ar/xr-session-features.ts`). Walls, floor, ceiling,
doors and windows arrive as planes; Space Setup furniture and the room mesh as meshes; furniture meshes are also the
scan's scene objects (`src/ar/xr-scene.ts`). Quest Browser draws no `dom-overlay`, so the in-session panel is the HUD
(`src/ar/xr-session-panel.ts`). None of this has run on a headset: every row below is to be recorded, and a result
that differs from the expected one is a finding to write down, not a reason to stop.

Before the run: on the Quest, run Space Setup (Settings, Physical space, Space Setup) in the test room, and mark at least
the walls, the floor, one table and one couch. Put the Quest on the tailnet. Load pages with `?debug=remote` and run
`npm run logs:watch` on the box (server with `CLIENT_LOGS_BROADCAST=1`); for the page's own console, use
`chrome://inspect/#devices` with the headset on USB in developer mode.

| # | Step | Expected result |
|---|------|-----------------|
| 1 | In the Quest Browser open `https://<host>:5173/quest.html?debug=remote` | "Ready to scan." and an enabled **Allow camera and start** button. If it says scanning with a headset is not supported, write down the browser version (`chrome://version`) |
| 2 | Tap **Allow camera and start** and answer the browser's prompt | The prompt appears here, outside the immersive session. Allowed: the page opens `/?ar=webxr&xrscene=on&debug=remote`. Refused: it names the error and offers **Start without the camera**. Write down which prompt appeared and its wording |
| 3 | Tap **Scan a room** (`#start-ar-btn`) | Passthrough shows and the panel appears about 0.75 m ahead. The console has one `[webxr] session:` line: `mode scene`, what was asked for (`required []`, optional `local-floor, hit-test, anchors, plane-detection, mesh-detection, dom-overlay, hand-tracking`) and what was `granted`. Write down the granted list exactly: whether `plane-detection`, `mesh-detection`, `hit-test`, `anchors`, `dom-overlay` and `hand-tracking` are in it |
| 4 | Look around for 5 s | **More** on the panel counts planes, meshes and objects on its Room line (shown under `?debug=`), and the console has `[webxr] scene: <n> planes, <m> meshes, <k> volumes`. Each label the headset reports is logged once as `[webxr] scene label "<raw>" → <tag>`: write every raw string down with its casing. Write down how long after **Scan a room** the first count was above zero, and whether a `global mesh` is listed |
| 5 | Read the panel's Camera line | `Camera: on (REC)` in red while the companion camera stream runs; `Camera: off, so nothing can be captured` if it was refused or never opened. If it reads off after step 2 allowed the camera, write down that the in-session request did not reuse the answer |
| 6 | If the panel offers **Set up room**, press it (trigger or pinch) | The headset's own Space Setup opens. Finish it and return: write down whether the session ended or was hidden, whether a `[webxr] frame discontinuity` line followed, and whether `[webxr] scene: room setup finished` was logged. It is offered once per session and never starts by itself. Not offered: write that down (the browser has no `initiateRoomCapture`) |
| 7 | Stand 2 m from the Space Setup table and press **Capture**, then the couch | Each detection is placed by the scene tier: a table or desk label on the table takes the table's measured box, a sofa or couch label the couch's. In the editor later, those objects sit on the furniture with their size and are not placeholders. Write down where the others landed |
| 8 | Press **More**, then **Add a thing**: the card reads `Furniture`, the first group of the one tag menu. Press **Next** and **Previous** to step the groups, back to Furniture, then **Open** (or pull the trigger with the ray off the card). Press **Next** once, so the card reads `Table`, aim the ray at the floor and pull the trigger | A dot follows the ray on the room and the card reads `Aiming at: floor`. The trigger places the tag: the card says `Placed: table`, and the scan gains a user object there, filed under Furniture. A trigger on the card presses its buttons and never places a tag. With a controller, a thumbstick flick up or down steps the groups, and in an open group its labels. **Groups** goes back to the groups, **Done** out of tag mode. Write down whether stepping groups with the stick and opening one with the trigger was easy: wave 27's ticket 0004 leaves that open until this run |
| 9 | Press **More**, then **Export** | The page's own export runs, as **Export GLB** would. **Start photos** and **Stop photos** control the 3D photo stream when supported. Check that **Finish & exit** is available on the scan and both tag menus even in a preview without a camera. Press it and verify the browser offers a separate choice to save or discard the walk. Upload the scan and open it in the editor: the floor and walls are there as planes, the furniture as scene objects |
| 10 | Survey, in a new tab: `/quest.html?debug=remote&xrdepth=on&xrcam=on`, then steps 2 and 3 | The `[webxr] session:` line lists `depth-sensing` and `camera-access` among what was asked for, and the depth usage and format when depth was granted. Write down the granted list. Leave the WebXR depth points switch off. The survey alone adds no depth samples. Test the separate choice with the [depth checklist](../pipelines/webxr-depth.md). A granted `camera-access` does: captures then come from the session's own camera picture, and the companion camera is not opened |

Record in the results: the headset (Quest 3 or 3S), Horizon OS and Quest Browser versions, the granted feature list of
step 3, every raw label of step 4, and steps 6 to 9 as pass or fail with what was seen. Nothing in this checklist has run
on a Quest; the iwer emulator runs the same code against an emulated room in `tests/mock-webxr-scene.spec.ts`.

## Server restart on the Mac (LaunchAgents)

When the Scan server is a Mac that runs the LaunchAgents ([DEPLOY.md](../operations/DEPLOY.md#macos-launchd)), this
checks what they promise: after a restart and a log-in the server is back by itself, a phone signed in before is still
signed in, and the certificate agent has run. Use a server with sign-in on (`PORTAL_OIDC_ENABLED`) and `SESSION_SECRET`
unset in `~/.config/cscan/env`, so that sessions are signed with the key the server keeps in its worlds folder
(`.session-secret`).

| # | Step | Expected result |
|---|------|-----------------|
| 1 | On the phone, in the Scan app, tap Sign in with Companion Account and finish the sign-in (Checklist E row 11 on Android). Then tap Walk the room | The Sign-in row reads "Signed in.", and the Place picker lists the Places |
| 2 | Restart the Mac and log in. Wait a minute, then on the Mac run `launchctl print gui/$(id -u)/com.companionintelligence.cscan-server \| grep -E 'state\|last exit'`, the same for `cscan-web`, and `curl -fs https://<host>:5173/health` | Both agents read `state = running`, and `/health` answers. `~/Library/Logs/cscan/server.log` has `[server] Sign-in sessions are signed with the key kept in <worlds folder>/.session-secret.`, and never the key itself |
| 3 | Open the app on the phone again, without signing in, and tap Walk the room | Still signed in: the Sign-in row reads "Signed in.", with no sign-in link, and the Place picker lists the Places |
| 4 | On the Mac: `tail -n 2 ~/Library/Logs/cscan/cert.log`, now and again a week later | A `[renew-cert] PASS https certificate` row from the run at log-in, or WARN in the certificate's last 30 days, with the command that renews it. A week later there is a row from Monday at 04:17, or from the first wake after it if the Mac slept then |

Not run on a Mac yet. In the tests, `tests/unit/server/session_secret.test.ts` restarts a real server and a token from
before the restart is still accepted after it, and `tests/unit/node/wp-launchd-services.test.ts` checks the agents and
the installer against stand-in programs; neither loads an agent.

## Simulator and emulator run, 2026-12-07 and 2026-12-08

What ran with no physical phone or headset: the test suites, simulators, emulators and harnesses, on this repository
with the one web client, on companion-unity `caa0fe4` and on Companion-Scan-Meta `8de7e42`. None of it fills a row of
the checklists above or of the results matrix below, which are for hardware. The screens it showed are pictured in the
[README](../../README.md#screens).

| What | Where it ran | Result |
|---|---|---|
| Web client and server | `npm run verify` | Passed |
| Web client and server, in browsers | `npm run test:box` and the UI-flow run | Chromium: 291 passed, 16 skipped, 2 did not run, 2 failed (`mock-scan-load-dedup.spec.ts`, a timing failure under load; `mock-editor-homes.spec.ts`, which fails on `main` too). WebKit, as iPhone 15 and desktop Safari: 345 passed, 22 skipped, 1 passed on a retry. UI flow: 27 of 27 |
| Server container | Docker, on this Mac | `/smoke.html` over HTTPS: no failures, two warnings |
| Scan Web on a phone | Chrome on an Android emulator without ARCore | Chrome offers to install ARCore. With that bar dismissed, 8th Wall captures |
| Scan Web in a headset browser | An emulated Quest 3 (IWER) in headless Chromium | A scene-mode capture ran and the headset editor opened |
| Scan 8W | Android emulator, a test build | A capture saved to the local container and opened in 3D |
| Scan for Android | The same emulator, which has no ARCore | Fell back to 8th Wall. JVM tests: 24 of 24; `mobile/` Node tests: 4 of 4 |
| Scan WebXR | The same emulator | No live capture, as that WebView has no WebXR; it points to `/webxr.html` |
| Scan for iPhone | iOS Simulator, iPhone 17 Pro, no ARKit | Captured on 8th Wall and saved to the local server. SplatKit tests: 28, 3 of them skipped |
| Scan Editor | A test copy of the macOS app, against the local container | The editor loads, and the Navigate menu and the phone QR code work. *Phone on this network* answered over loopback (`/`, `/health`, `/editor` 200; a foreign `Host` 421; a foreign `Origin` 403). Its network addresses did not answer while a macOS prompt was open and unanswered, so no phone has reached it. It now skips a port that another program already answers on, a fault found here and fixed, unit-tested only. `cargo test`: 17 of 17; Node tests: 13 of 13 |
| Scan for Quest | JVM tests, and a panel harness on a phone emulator | 108 JVM tests (one timed out under load and passed on a rerun). The app has not run on a headset |
| Scan Probe | Android XR emulator | 710 head poses at 47 Hz, all tracked, clock drift −2.67 µs, no camera frames: that emulator offers no rear camera. JVM tests: 49 of 49 |
| Scan Unity | Unity 6000.6.10f1 test runner | EditMode: 3044 passed, 1 skipped. PlayMode: 297 passed, 1 skipped, 1 failed (`QuestRigTouchTests.AnXrHandsFingertip_PressesAButton_AndIsPreferred`). With the line [companion-unity#66](https://github.com/companionintelligence/companion-unity/pull/66) changed in `WorldPanel` put back, all 14 tests of that class pass. [companion-unity#68](https://github.com/companionintelligence/companion-unity/pull/68) has since put it back |
| Scan Sessions | Unity test runner, against the local container | Lists the sessions and their keyframes, drawn mirrored (companion-unity#66; fixed since in companion-unity#68) |
| Scan Mapper | Installed Chrome with an emulated Quest 3 | vitest: 601 of 601; Playwright: 113 of 113. Playwright's own Chromium made no WebGL context on this Mac |
| PICO 4 and PICO Space Pro | Nothing | No hardware here, and no PICO Emulator was downloaded |

Faults seen on screens in this run, and where each stands.

Fixed with this web client, after the runs in the table:

- The editor's header sat under the Dynamic Island. Seen clear of it on an iOS Simulator, iPhone 17 Pro Max.
- On a phone, the editor's collapsed toolbar overlapped a status card. Seen fixed in a browser at a phone's size.
- The editor's floor map cut its own title short. Seen fixed in a desktop browser.
- On an iPhone with no server set, a capture said "Capture failed • Try again". It now says that no Scan server is
  set. Unit-tested, not seen on screen.
- Where a phone has no live capture (Scan WebXR on a phone without WebXR), the note "This phone cannot capture live;
  this one does." was drawn under all the cards. It now names the card it means.

For these fixes `npm run verify` passed again. With `main` merged in (#360, and #361, which corrected
`mock-editor-homes.spec.ts`), both browser suites ran again on 2026-12-08 on a heavily loaded Mac:

- Chromium: 285 passed, 16 skipped, 2 failed, 3 passed on a retry and 7 did not run. The 7 and one of the failures
  passed when their specs ran again. The other, `mock-scan-load-dedup.spec.ts`, also failed on `main` on that Mac, a
  timing failure under load.
- WebKit: 345 passed, 22 skipped and 1 failed, a viewer test in `ar-scan.spec.ts` that also failed on `main`: since
  #360 a phone opens the editor with its panels closed. With this change the test opens the panel first, and it passes
  on both Safari profiles.

The UI-flow run was not repeated.

Fixed in [Companion-Scan#360](https://github.com/companionintelligence/Companion-Scan/pull/360), not in this change:

- The app's dialogs open at the top left, under an iPhone's status bar (`.cs-dialog` sets no `margin: auto`). On the
  Scan server dialog a tap did not reach the close button there.
- On a phone, the editor's bottom sheet covers the scene.
- The Place sheet keeps "Location unavailable" when the location prompt is answered after 8 s.
- Scan Probe's text is very faint on the see-through display.

Not fixed:

- Android Chrome without ARCore moves to 8th Wall only after its install bar is dismissed.

## Simulator and emulator run, 2026-12-13: the editor's menus and the launch rule

What ran with no physical phone, tablet or headset, on the editor and on the rule that camera frames kept on a device
are deleted, unsent, when the app is next opened (`src/shared/app-launch.ts`, `docs/operations/PRIVACY.md` section 3).
None of it fills a row of the checklists or the results matrix, which are for hardware. The pages were served over plain
HTTP by `vite.http.config.ts` (a secure context on `localhost`, and no certificate for a simulator to trust) in front of
a server started with `INFERENCE_MODE=mock`. The iOS Simulator reaches the Mac as `localhost`; the Android emulator
needs `adb reverse tcp:5199 tcp:5199`. Taps and drags were real: `axe tap` and `axe swipe` on iOS, DevTools
`Input.dispatchTouchEvent` on Android.

| What | Where it ran | Result |
|---|---|---|
| The editor's top-bar menus on a phone | iOS Simulator, iPhone 17 Pro, Safari on iOS 27 | **Found a fault no Chromium run showed.** Help, View, Share and Navigate opened (`toggle` fired, the panel was `display:block` and `visible`) and drew nothing. On a phone each panel is `position: fixed` under a top bar that scrolls sideways (`overflow-x: auto`), and iOS Safari clips a fixed panel to the bar that scrolls; Chrome does not. With the bar's `overflow` removed in the test page, the same panel drew. |
| The same, after the change | The same, and Chrome 134 on an Android 16 emulator | `wireMenuPanels` (`src/viewer/editor-layout.ts`) draws an open phone-layout panel as a popover, in the browser's top layer, which no bar can clip. All four menus draw in the right place on both; a tap outside closes one; opening another closes the first. `tests/mock-editor-panel-reach.spec.ts` holds it in Chromium (fails with the wiring removed) |
| The editor's touch editing | The same iPhone | Move mode with its arrows, a drag that moved a scan and turned the banner to "moved · not saved" with Discard, Save and Done, and Discard putting it back |
| The editor on a tablet | iPad Pro 11-inch (M5) simulator | The wide layout draws, with the scan status chips. Its Help panel, placed under its button, draws unclipped (opened from script: touch was not delivered in that session) |
| The launch rule in Safari | iOS Simulator: a page running the real `appLaunch()`, `forgetFramesFromBeforeLaunch()` and IndexedDB, leaving for another origin and returning by address | Opens the app again, a new run, the earlier frame deleted. Through the real `/scanner.html`: the start screen says "Deleted 1 camera frame not sent before the app closed." Safari has `window.navigation`, `navigation.activation` and `navigator.locks`. **The page Safari kept in its page cache (`pagehide` with `persisted: true`) was not holding the lock** when the app was reopened, even with the release removed, so the Chromium fault that `holdOpen` guards against did not show in Safari and the guard changes nothing there |
| The launch rule on Android | Chrome 134, Android 16 emulator | The returning page opens the app again and the frame is deleted. The emulator's Chrome did not use its page cache (`persisted: false`), so the cache case was not exercised there: `tests/mock-held-frames.spec.ts` runs it in desktop Chromium with the cache on |
| A headset | Not run | Meta Spatial Simulator runs Android app panels and Meta XR Simulator runs native OpenXR apps; neither is Quest Browser's WebXR. The headset editor is covered by the IWER specs. The Quest (Kotlin) and Unity clients keep no camera frame across launches: a bounded queue in memory, nothing written |
| The world hand-over spec | `npm run spec:world`, with `QUINT_HOME` seeded from the registry's evaluator archive after its sha256 was checked | 67 of 67 steps |
| Saving from a signed-in browser (SSO-01) | Chromium and the iOS Simulator, against a server with sign-in on and two allowlisted accounts | Before the change a signed-in account was refused: `POST /worlds/default/patches` answered 401 and the editor said "Not saved. This link cannot save changes." After it, each account gets 200 and "Saved" in Chromium. Safari on iOS 27 sends the session cookie on a same-origin write: a patch 200, the share links as owner, a comment 201. With no cookie, every one of them 401 |

The Android emulator draws the 3D canvas dark under software rendering, and Playwright's own `page.goBack()` hangs on a
page restored from the page cache: a test reads that from another tab (`tests/mock-held-frames.spec.ts`).

## Simulator and emulator run, 2026-12-13: the native shells

The launch rule (`src/shared/app-launch.ts`, `docs/operations/PRIVACY.md` sections 2, 3 and 8) had run in Safari and
Chrome and never in the apps. This is what "opening the app" turned out to mean inside a WKWebView and an Android
WebView. Nothing here fills a row of the checklists or the results matrix, which are for hardware. No camera, ARKit or
ARCore was used.

**What ran.** The Capacitor 8.6.0 shells of this branch (`mobile/`, `npm ci` there, `npm run build`, then the Debug builds):

- *iOS*: `xcodebuild -scheme App -configuration Debug` for the Simulator with `CODE_SIGNING_ALLOWED=NO`, Xcode 27.2
  (27B52), SDK 27.2, a derived-data folder outside the repository. It built, packages (mlx-swift, spz-swift, swift-numerics,
  capacitor-swift-pm) included; the machine was at a load average of 300 to 800 and it took about 17 minutes. Run on the
  iPhone 17 simulator, iOS 27.0 runtime.
- *Android*: `./gradlew assembleDebug` in `mobile/android` (JDK 21, Gradle 8.14.3, Android Gradle plugin 8.13.0): built in
  1 min 48 s. Run on the AVD `Medium_Phone_API_36.1` (Android 16, API 36, emulator 37.4.3.0), started with `-port 5570
  -no-snapshot-save`. Its WebView was Chrome 134.0.6998.135, and **the emulator's Play Store updated it to 158.0.8127.92
  while the run was under way**, which stopped the app (`am_kill: stop com.google.android.webview due to installPackageLI`).
  The Store was disabled after that. The first pass (home, back) was seen on 134 and on 158 with the same result; every
  other row was seen on 158.
- *Server*: `INFERENCE_MODE=mock`, sign-in on (`PORTAL_OIDC_ENABLED=1`, an issuer address nothing answers on, one allowed
  `example.com` account, a random `SESSION_SECRET`), so that the app's frame uploads are refused. From the page of each
  shell `GET /authenticate/status` answered 200 and `POST /sessions` answered 401 `needs-session`.
- *Reaching it*: the shells take https only, so a throwaway CA and a certificate for `localhost` stood in front of the
  server's port in a small forwarder. iOS: `xcrun simctl keychain <udid> add-root-cert`. Android: a debug-only network
  security config that trusts the CA (`mobile/android/app/src/debug`, not committed) and `adb reverse`. The server address
  was saved on the device by script (`localStorage` key `companion-scan-server`). The first-run screen then read
  "Server localhost:8181" and "Model mock/color-blob-v1 loaded" on both.
- *Reading the store*: iOS, the Web Inspector protocol over the Simulator's `webinspectord` socket, from a small script.
  Android, the DevTools protocol over `adb forward tcp:9444 localabstract:webview_devtools_remote_<pid>` (Capacitor's
  debug build makes the WebView debuggable). Neither script is committed. Each read the run's name (`localStorage`
  `companion-scan-app-run-id`), the keys of `sessionStorage`, `navigator.locks.query()`, the ids in the held-frames
  database, and the notice on the start screen. A read straight after a page loads can list a frame the page is about to
  delete: read the ids after the notice is up.
- *The held frame* was written by hand, as `tests/mock-held-frames.spec.ts` writes one (`keepFrameOfThisRun`): the app took
  none. The XR8 mock is left out of the shell bundle by design (`scripts/native/build-web.mjs`), and a simulator has no
  camera. So the refusal itself was reached, but the streamer never ran, and what was tested is the rule, not the path
  that keeps a frame.

Both shells: `navigator.locks` and `window.navigation` exist, the page is a secure context, and the rule sees no arrival
(`isNativeShell()`), so the tab's mark in `sessionStorage` and the lock decide.

| What was done to the app | iOS Simulator (WKWebView) | Android emulator (WebView) |
|---|---|---|
| Installed, opened, first-run screens | Yes | Yes |
| To the background with the home button, then back | The app is not listed by the inspector while suspended, so nothing was read there. Back: the same page (a marker set from the console was still there), the same run, the frame kept, both locks held, the same process | 5 s in: the page answers, `companion-scan-app-open` is still held. About 60 s in: **the page does not answer until the app is back**: `dumpsys activity processes` says the process is cached and `isFrozen=true`. Back: the same page, run and frame, the lock held. The page was never replaced, so the lock was never let go |
| `location.reload()` | Same run, frame kept, navigation type `reload` | The same |
| A step to `/viewer.html` and back | Same run, frame kept; the editor holds `companion-scan-app-open` | The same |
| Swiped away. A real swipe did not register under automation on either, so: | `simctl terminate`, then open: a new process, **a new run, the frame deleted unsent**, "Deleted 1 camera frame not sent before the app closed." | `am force-stop`, then open: the same |
| The process killed while in the background | `kill -9` of the app: a new run, the frame deleted, the notice | `am kill` after the home button: a new process, a new run, the frame deleted, the notice |
| The web view's own process ended by the system, app still alive | `kill -9` of the WebContent process, with the app in front and again in the background: the app **reloaded its page by itself** (a new WebContent process), the same run, the frame kept, the locks taken again, `sessionStorage` kept | A renderer crash (`Page.crash`): **the app's process died with it** (the shell registers no handler for it, so Android's WebView ends the app). Opened again: a new run, the frame deleted |
| The activity rebuilt, with a new web view, in the same process | Not applicable | The font size changed (`settings put system font_scale 1.3`, a change `MainActivity` does not handle itself in `configChanges`): the same process, **a new page, `sessionStorage` gone, a new run, the frame deleted**. "Don't keep activities" did not rebuild it, so this is the one way seen |
| The sign-in return `com.companionintelligence.scan://auth` while in the background | Not run | The same page, run and frame |

So the rule holds inside both shells. A reload, the app going to the background and back, and a step between the app's own
pages do not open the app; ending the process does. Two results are not in `PRIVACY.md` section 3, which says only that a
native app's new process opens the app:

- **On Android a rebuilt activity opens the app, in the same process.** The new web view has no `sessionStorage`, and no
  page holds the lock, so a font-size change, and so presumably the system destroying a backgrounded activity under memory
  pressure (not tried), deletes the frames kept, unsent, with the notice "not sent before the app closed". That is the
  safe direction for a photograph of a home, and the notice is true, but it is a loss the person did not ask for. Keeping
  the run across a rebuilt activity needs the shell to carry it (`MainActivity`, a saved instance state), which is a
  design question, so nothing was changed.
- **On iOS a web view the system ended and the app reloaded does not.** The page comes back by itself, with its
  `sessionStorage`, so the run is the same.

Not checked: a frame the app took itself, and the held frames' sending, retry and 30-day limits in a shell; a swipe in the
app switcher or in Android's recents, which did not register under automation, so `terminate`, `force-stop` and `kill`
stand for them; the Android Back key, which did nothing on the first screen; the system ending a backgrounded app or its
activity under real memory pressure (jetsam, the low-memory killer) and Android's own restore after it; a device of either
kind, and iOS before 27; a long stay in the background; the iOS browser-sheet sign-in return and the Portal code sign-in;
the release builds; the desktop app. Under the host's load the emulator's System UI stopped responding for minutes and lost
taps, so the steps ran slowly, with settle times of 30 to 60 s.

## The editor's menus on the iOS Simulator, run by a script

The check that found the clipped menus in the run above can be repeated by anyone with a Mac, with no phone:

```bash
brew install cameroncooke/axe/axe      # once; AXe taps and reads the Simulator's accessibility tree
npm run test:ios-sim
npm run test:ios-sim -- --device "iPhone 17 Pro" --out /tmp/ios-sim-shots --keep
```

`scripts/ios-sim-smoke.mjs` starts a mock API server and the editor over plain HTTP (`vite.http.config.ts`) on free ports,
seeds eight test homes, boots the simulator if it is not already booted, and opens the editor in Safari. It waits until
the page is drawn, then taps More and Share in turn. For each it takes a screenshot and prints one row:
the menu, whether it **opened**, whether it **drew**, the share of the area under the top bar that changed, and the
screenshot's path. It exits 1 if any menu does not draw, and 2, with the install command, when `xcrun`, AXe or the
simulator is missing. `--device` takes a simulator's name or UDID (default: the booted iPhone, else iPhone 17 Pro; with
two iPhones booted it asks you to choose, and iPads are refused because their menus are laid out another way), `--out`
the screenshot folder (default `.test-run/ios-sim-smoke`), and `--keep` leaves what the script started running.

It stops only what it started: its two servers and, when the run booted it and `--keep` is not given, the simulator. A
simulator that was booted already stays booted, and no other simulator or process is touched. It is not part of
`npm run verify`; the checks that need no simulator are in `tests/unit/node/ios_sim_smoke.test.ts`.

*Drawn* is decided from pixels: the area under the bar, where a phone shows every panel, is compared with a screenshot
taken just before the tap, and a panel that is drawn changes between a sixth and two fifths of it (5% counts). The
accessibility tree is not used for this because it is wrong in exactly the case the check exists for: with `wireMenuPanels`
removed, AXe still names every panel's text at the right place, and no pixel changes. *Opened* is the page's own answer:
a label under the bar that was not there with the menus closed. A row that reads opened *yes*, drawn *NO* is the clipped
menu. Two screenshots of the closed editor must agree, or the script reports that the scene was moving and gives no
verdict.

What it proves: that in Safari on this simulator's iOS, on this Mac's graphics, each of the two reaches the screen. What
it does not prove: anything about a physical phone, whose Safari, GPU and browser bars differ; the editor's other
controls; the iPad layout; or Chrome on Android. It looks for the menu buttons on one row near the top of an iPhone
screen and does not scroll the bar, so on a narrow iPhone it may report that a button was not found.

Time: a fresh simulator and a first page load took 40 to 90 seconds on a busy Mac, and a whole run about four minutes. The
script waits up to a minute for a just-booted simulator to take input and up to two and a half minutes for the page. Leave
the port to the script. Once, a run on a port that an earlier run had used reported every menu as not drawn with the fix
in place, and the same code on a new port drew them. The cause was not found; the simulator's Safari may have kept a page
from before the source changed. A "not drawn" row is worth one repeat, on another port, before it is believed.

## The splat solve on an iPhone, 2026-12-08

*Make a splat on this iPhone* on hardware: an iPhone 17 Pro Max. The run of 2026-12-08 used a development build of
2026-12-07 with this change's splat code. The phone also held two splats made on 2026-11-29 with an earlier build.
The numbers are from the app's own logs.

| Date | Quality | Frames used / taken | Iterations | Gaussians | Solve time | Peak memory |
|---|---|---|---|---|---|---|
| 2026-11-29 | Standard | 133 / 202 | 950 | 306,000 | 35 s | 0.8 GB |
| 2026-11-29 | High | 86 / 132 | 3,000 | 150,000 | 80 s | 0.9 GB |
| 2026-12-08 | High | 227 / 348 | 3,300 | 121,000 | 112 s | 1.6 GB |

No run crashed or left the thermal state *nominal*, and each wrote a PLY and an SPZ. The capture of 2026-12-08 was
taken in low light, and the frames it dropped were motion-blurred. Its crash-recovery copy of the frames, about 1.6 GB,
was gone after the solve, and iOS logged a disk-writes report for the app (no action taken).

Not checked: *View*, *Share*, a pause in the background, heat over a longer solve, and a phone with less memory.

## The splat solve on a Mac, with a synthetic capture, 2026-12-11

The solver the iPhone app and the Mac app share (`mobile/ios/SplatKit`, the command `scan-splat-solve`), built and run
on an M2 Max (macOS and Xcode 27.2) from `main` after #387. **No real capture took part.** Every number is from the
package's own synthetic scene: a textured box rendered into 60 frames of 480 x 360, with exact poses
(`SessionFolderTests/testExportASyntheticSession`, 60 frames).

- `node scripts/native/build-splat-solver.mjs` built it in 2 min 19 s, and `scan-splat-solve --check` answered
  *supported* on this Mac (exit 0).
- The solver's end-to-end tests (`TEST_RUNNER_SPLATKIT_E2E=1 ... -only-testing:SplatSolveTests/SplatSolveEndToEndTests`)
  passed. A capture became a splat of 26,000 Gaussians (20,000 and the 6,000 of the background shell) in 40 s at the
  test's small settings, and a cancelled solve left no splat and kept its recovery copy for a resume. The test checks
  counts, the order of the stages and the scene's centre and size, not picture quality.
- The command on the exported session, run one at a time with `--holdout 8`: 8 of the 60 frames kept out of training and
  scored. The scores are the trainer's raw ones, not its colour-corrected pair.

| Quality | Iterations | Gaussians (6,000 are the shell) | Time | Held-out PSNR / SSIM | Training PSNR / SSIM | Peak memory |
|---|---|---|---|---|---|---|
| High | 12,000 | 195,849 | 196 s | 27.31 dB / 0.915 | 28.94 dB / 0.943 | 4.7 GB |
| High | 12,000 | 196,641 | 215 s | 27.16 dB / 0.916 | 28.66 dB / 0.943 | 4.7 GB |
| High | 12,000 | 203,565 | 208 s | 27.50 dB / 0.917 | 29.12 dB / 0.946 | 4.5 GB |
| Standard | 500 | 293,659 | 14 s | 26.92 dB / 0.888 | 27.17 dB / 0.891 | 2.9 GB |

Every run exited 0 and wrote a PLY, an SPZ and a view SPZ. The thermal state stayed *nominal* or *fair*. The Mac was in
ordinary use, with other programs open, so the times are indicative, not a benchmark. High took about 15 times as long
as Standard for 0.2 to 0.6 dB more. The desktop app asks for High.

### The same scene again, with the guards

The guards (the empty-splat floor, the errors in place of the traps, the note of a failed solve) were then added, the
command was rebuilt, and the same session was solved again, one run at a time. The command of `main` was rebuilt as well
and run twice at High, with one run of the guarded command between them, to see whether anything moved:

| Command | Quality | Gaussians | Time | Held-out PSNR / SSIM | Peak memory |
|---|---|---|---|---|---|
| With the guards | Standard | 295,712 | 12 s | 26.97 dB / 0.887 | 2.9 GB |
| With the guards | High | 196,244 | 251 s | 27.02 dB / 0.913 | 4.8 GB |
| With the guards | High | 202,954 | 228 s | 26.87 dB / 0.912 | 4.3 GB |
| With the guards | High | 196,401 | 231 s | 27.24 dB / 0.915 | 4.4 GB |
| `main`, rebuilt | High | 193,008 | 213 s | 25.29 dB / 0.909 | 4.4 GB |
| `main`, rebuilt | High | 192,835 | 260 s | 27.00 dB / 0.914 | 4.8 GB |

All exited 0. With every number masked, the log of a solve with the guards has the same lines as the log of one without
them, except for the folder it wrote to and the lines that set a speed against the baseline. So the guards left the path
that works as it was.

The eight runs at High (three in the first table, five here) scored 25.3 to 27.5 dB on the held-out frames. Seven of
them span 26.9 to 27.5 dB. The odd one is a run of `main` that scored 1.1 dB higher after
the trainer's colour correction (for the others it moved the score by -0.1 to +0.2 dB), so its colours sat off from the
pictures it was scored against; why was not looked into. The Gaussians at High vary by 6% between runs. So a difference
of a dB or less between two runs of one scene is not evidence of anything, and a held-out number from one run of a real
capture is a rough reading, not a measurement.

Not checked: a real capture (a room's noise, light and pose drift, and the size of splat it asks for), a signed build on
a phone and its memory limit, more than 60 frames in this run, Brush or Spirula on a Linux GPU, and the handler for a GPU
error (`SplatSolver.terminatingOnMLXError`: a test shows it writes its note before the app ends, with a stand-in for the
ending; no MLX failure was provoked, on a Mac or on a phone).

## Browser AR on an Android tablet, 2026-12-08

The scanner at `/` on a Galaxy Tab S8 Ultra (Android 16, Chrome 158, ARCore 1.57), served over USB from the one-client build (#362),
first without the fixes below and then with them. It started on WebXR and was granted `camera-access`. No real model took part: the test computer was too busy to answer
within the server's 55 s, so the tags came from a stand-in that names every picture "test tag".

- *Send camera frames?* did not show in the AR session, and the page behind it took no taps: this browser did not draw a
  modal dialog over the DOM overlay. During a session the dialog is now drawn in the page. Checked on the tablet.
- A teal sheet built up over the camera in the Place setup, which draws a floor grid. The likely cause is that the AR
  canvas was not cleared between frames, and it is now. **Not checked on the tablet since:** the later runs skipped the
  Place setup.
- The camera picture came out upright with the tablet in landscape: six frames of 1730 x 1080, with the principal point
  in the middle.
- One slow sweep saved 1,587 surface points. An earlier walk round the room saved 1.
- Tags appeared, and most sat at the 2 m default. The app uses its live hit test only if the tablet has held still since
  the picture; otherwise it needs a saved surface point near the tag, and without one it uses 2 m. A later sighting does
  not move such a tag. This code is the same as on `main`.

Not checked: an Android phone, portrait, tags from a real model, Export, and the same walk on 8th Wall to compare.

## Results matrix

Copy per test session:

| Step | iPhone | iPad Pro | Z Fold7 | Tab S8 Ultra | Notes |
|------|-----------|---------------|---------|--------------|-------|
| Smoke page all green | | | | | |
| A2/B2 permissions from tap | | | | | |
| Tracking + point growth | | | | | |
| Capture → detection latency | | | | | |
| Keyframe streaming | | | | | |
| Export → viewer visible | | | | | |
| PWA install | | | | | |
| Offline queue + flush | | | | | |

## Room-loop benchmark — SLAM drift and calibration repeatability

A measurement protocol, not a pass/fail checklist (Procedures 2 to 4, 6 and 8 each end with the
decision rule that goes with the question they answer, and say what to change and what not to).
It exists because three tolerance constants in the calibration system
(`GROUND_TAP_TOLERANCE_M`, `DEFAULT_SEPARATION_TOLERANCE_M`,
`MIN_POINT_SEPARATION_M`) are all bounded by one quantity nothing measures:
how repeatably this app places a point in a room. See
`docs/factory/09-ground-anchor-calibration/0006-room-loop-drift-benchmark.md`.

The pass lines in Procedures 2 to 4, 6 and 8 (15 cm, 3%, 2%, 5%, 5°, and the figures those last
two give) were set before any data existed: they are **adopted, not measured** (ADR 0005 rule 5).
They say which result to act on and which to record and ask about. No constant in the code takes
its value from them; each constant has to cite the numbers this protocol produces.

**Record every run, not a best or a mean.** Drift is stochastic — lighting,
pace and feature density vary — so five runs showing 4/4/5/4/19 cm is a
completely different finding from five showing 8/9/8/9/8 cm, and averaging
both to ~7 cm hides it.

### The instrument

Load the scanner with **`?debug=pose`** to show a live readout under the status
line:

```
pos 1.24 -0.03 -2.10
Δ 6cm · 2.4° · x0.03 y-0.01 z0.05
```

`pos` is the raw camera position in session-local metres. `Δ` is displacement,
yaw difference and per-axis offset **from the session's first tracked pose** —
so walking back to where you started should read near zero, with no arithmetic
in the field. The reference is taken from the first pose after tracking locks,
not at t=0, since the pre-lock pose is meaningless.

`?debug=` is a comma-separated list, so `?debug=pose,remote` shows the readout
*and* mirrors the console to the box (`npm run logs:watch`, with `CLIENT_LOGS_BROADCAST=1` on the server) — useful for recording
numbers without stopping to write them down.

```bash
npm run qr -- "?debug=pose,remote"                 # 8th Wall path
npm run qr -- "webxr.html?debug=pose,remote"       # WebXR path (Android)
```

The WebXR form only started working on 2026-08-23. `/webxr.html` forwarded with
a hard-coded `location.replace('/?ar=webxr')`, which dropped the entire query
string — so the documented Android entry point silently disarmed the very
readout this benchmark is built on, and `?project=` / `?world=` with it. It now
carries the incoming params through. If you are testing an older build, reach
the scanner as `/?ar=webxr&debug=pose,remote` directly.

### Apparatus

Tape a marker on the floor at **Point A** and note a fixed facing direction
(a wall, a doorway). Tape a second marker at **Point B**, at least 1 m away.
Pick three fixed objects as capture targets. Define a perimeter path
A → B → C → D → A around the room.

One piece of tape does three jobs: it is the loop test's return point, the
calibration landmark, and the cross-session re-placement target.

### Procedure 1 — within-session loop drift

Repeat 5× per device. Note held-height and facing each run; both affect the
result and neither is fixed by the tape.

| Step | Action | Record |
|---|---|---|
| 1 | Stand on Point A, tap **Start AR** (`#start-ar-btn`) | Seconds from tap to tracking |
| 2 | Walk the perimeter at **< 0.8 m/s** (the speed above which the app itself warns) | Point count at each waypoint |
| 3 | Return to Point A, same facing | **`Δ` straight off the HUD** — distance and yaw |
| 4 | Exercise capture (`#capture-btn`), auto-capture (`#auto-capture-btn`), keyframe streaming (`#stream-btn`), WebRTC (`#rtc-stream-btn`) | Keyframe upload latency; any dropped frames |
| 5 | Capture one target object from two angles ≥ 60° apart | Did the two detections merge? (dedup radius is 0.4 m) |
| 6 | Tap **Done** (`#finish-scan-btn`) → export | Quality verdict; upload success |

**Targets, not thresholds.** < 10 cm translational and < 5° rotational is a
reasonable expectation. If real drift is consistently worse, that is a finding
about this app's tracking — record it and widen the calibration tolerances
accordingly. Do not treat it as a broken device.

**Point-accumulation rate is a baseline to measure, not a bar to clear.** The
two providers differ by construction: WebXR samples a 6×6 probe grid every
750 ms — a ceiling of 48 probes/sec before 5 cm voxel dedup discards repeats —
while 8th Wall harvests per-frame SLAM world points and can go substantially
higher. Record each separately; a number from one says nothing about the other.

#### Results — Procedure 1

| Run | Device | Held height | Facing | Time to track | Points @ A→B→C→D | Δ distance | Δ yaw | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | |
| 2 | | | | | | | | |
| 3 | | | | | | | | |
| 4 | | | | | | | | |
| 5 | | | | | | | | |

### The probe line

Procedures 2, 3 and 4 read their numbers off one instrument, **`?debug=probe`**. Once
calibration has finished, every tap on the camera view logs one line:

```
[probe] {"v":1,"n":1,"rt":"8thwall","scale":"responsive-unconfigured","method":"two-point-ground","status":"provisional","sepM":2.003,"resM":0,"hit":1,"px":-0.412,"py":0.011,"pz":3.121,"hx":1.302,"hy":-1.289,"hz":0.512,"rng":2.31,"camY":0.203,"pitch":-52.4,"tx":0.512,"ty":0.731,"trk":"NORMAL","why":"UNSPECIFIED","jumps":0,"B":211.4,"yaw":-35.2,"Bplus":176.2,"Bminus":246.6,"scr":0,"y0":1.25,"ax":"camera","alpha":148.6,"beta":37.6,"gamma":0,"abs":1,"wkHead":null,"wkAcc":null,"turn":0,"kept":12,"sprM":0.011,"src":"burst","flrM":0.043,"rej":null,"chk":null,"fitN":null,"fitRms":null,"fitRes":null}
```

That line is an invented example of the shape, not a measurement. The code is
`src/capture/probe-log.ts`, and a test (`tests/unit/node/probe_log.test.ts`) keeps the
table below equal to the keys it writes.

**Arm it.** `probe` makes the lines and `remote` is what sends them off the phone, to the
box: `scans/client-logs.jsonl`, and `npm run logs:watch` when the server runs with `CLIENT_LOGS_BROADCAST=1`.
Without `remote` they stay in the phone's console.

```bash
npm run qr -- "?debug=remote,probe"                 # 8th Wall path (iPhone, Android)
npm run qr -- "webxr.html?debug=remote,probe"       # WebXR path (Android)
```

**Collect it.** Live, while the phone is being tapped:
`npm run logs:watch | grep --line-buffered '\[probe\]'`. Afterwards, on the box that
serves the app, from the repo root (or wherever `SCANS_DIR` points: the relay's lines are kept
in `client-logs.jsonl` there), this prints, for each probe line, the time on the phone's own
clock when the phone logged it, the address the server saw it come from, and then the line:

```bash
node -e 'const last = {}; for (const l of require("fs").readFileSync("scans/client-logs.jsonl","utf8").split("\n")) { try { const e = JSON.parse(l); if (!e.msg.startsWith("[probe] ")) continue; const p = JSON.parse(e.msg.slice(8)); const who = e.ip + " " + e.ua; const gap = p.n > 1 && last[who] !== p.n - 1 ? "GAP " : ""; last[who] = p.n; console.log(new Date(e.ts).toISOString(), e.ip, gap + JSON.stringify(p)) } catch {} }'
```

A new page starts again at `line.n` 1, and the lines come out in the order they arrived, so a
drop back to 1 is where one session ends and the next begins. Two phones tapped at once are
told apart by the second column: each phone reaches the server from its own address.

**Check for gaps.** Within one session `line.n` counts 1, 2, 3 with nothing skipped, and the
command puts `GAP` in front of a line whose predecessor from the same phone is missing. A
missing line is a missing measurement. The relay keeps the last 50 messages and sends a batch
every 3 s, so a tab closed too soon, a page that logs a lot, or a tap whose line could not be
written all leave a hole. Do not fill one by hand: run that session again.

**Wait five seconds after your last tap before you close the tab**: the last batch can
still be on the phone for 3 s. A tap that arrives before the runtime has a pose is ignored, a
tap on anything but the camera view (a button, the panel) is not a probe, and a second tap
while the first is still being measured is dropped: one tap is one line.

**What is in a line.** Numbers and short words from the code, never a GPS position, a photo,
a name, a street address or an id. The relay adds a timestamp, the page path and the phone's
user agent, and the server adds the network address it was reached from, as it does for any
remote log.
`null` means "not available", never zero: `line.B` is `null` without a compass reading, and
`line.px`, `line.py` and `line.pz` are `null` when you continued without a calibration.
`line.scale` is `null` only for a provider that names no scale mode, and `line.jumps` only for
one that keeps no count of frame shifts. All three runtimes the line is written for (native, 8th
Wall and WebXR) name a scale mode and keep a count, so on any of them a `line.jumps` of 0 means
none counted.
`line.chk` is `null` on a Place's first calibration, which compared nothing, and `line.fitN`,
`line.fitRms` and `line.fitRes` are `null` there and on any visit with no fit: one that tapped two
points (`chk` is then `separation`) and one whose points could not be fitted at all (a check point
on the wrong side, the pair tapped the other way round: `chk` is `constellation`). The
raw compass columns (`line.alpha` to `line.wkAcc`) are `null` until the page has had an
orientation event that says something about the compass, which a browser that sends only
relative orientation never has, `line.wkHead` and `line.wkAcc` are `null` on Android, which
has no such fields, and `line.abs` is `null` on an iPhone, whose events have no such property.
`line.turn` is `null` when gravity cannot be read in the screen's plane (the phone lies nearly
flat) or there is no orientation sample. A number the line has no room for (a thousand metres or
more, or a count over 99 999) is `null` too.
`line.kept`, `line.sprM`, `line.src`, `line.flrM` and `line.rej` are `null` when the tap was not read through
the sampler (see the table).

| Field | Unit | What it is |
|---|---|---|
| `v` | | Line format. Always 1. |
| `n` | | Which tap this is since the page loaded. The first tap after calibration is 1. It counts the taps that were measured, so a gap in the numbers is a line that is missing. |
| `rt` | | The AR runtime: `native` (the ARKit or ARCore session of the mobile shell), `8thwall` or `webxr`. A shell whose native session did not start reads the web runtime that took over, `8thwall` or `webxr`. |
| `scale` | | The scale mode the provider reports. On 8th Wall `responsive-unconfigured`, `responsive-originY:<n>`, `absolute-ready`, `absolute-notready` or `absolute-notapplied` (the arms of Procedure 3 are told apart by it), on WebXR `webxr-metric`, in the shell's native session `native-metric` (the metre by the platform SDKs' contract: adopted, not measured). `null` is "not reported", **not** "metres". |
| `method`, `status` | | The calibration this session used: `two-point-ground`, `ground-tap-compass` or `known-distance`; `provisional` or `verified`. `null` when you continued without one. |
| `sepM` | m | `separationM`: the distance between this session's two calibration taps. `null` on the one-point tier. |
| `resM` | m | `residualM`: that distance minus the stored pair's. 0 on a Place's first calibration, because nothing was compared. |
| `chk` | | The check the calibration's status rests on: `constellation` (three or more points were fitted to the Place's stored ones) or `separation` (only the distance between two was compared). `null` on a Place's first calibration, which compared nothing. |
| `fitN` | | How many points the fit used (3 for a landmark, a heading marker and one check point). `null` without a fit. |
| `fitRms` | m | The fit's root-mean-square horizontal residual: how far this session's points landed from the Place's stored ones on average. DX2 reads it, over five sessions, to set the tap noise (`SIGMA0_M`). `null` without a fit. |
| `fitRes` | m | Each point's horizontal residual after the fit, in the order the points were tapped: the landmark, the heading marker, then the check point. A list of numbers, or `null` without a fit. |
| `hit` | | 1 when the tap found a point (a surface hit, or the median of a burst of them), 0 when it found nothing or the sampler could place no point for it (`rej` says why). Every coordinate below is then `null`. A probe tap is read with the calibration's range and scatter limits lifted, so a tap beyond them still has `hit` 1. |
| `px`, `py`, `pz` | m | The tapped point in the **Place frame**: origin at the landmark, +Z towards the heading marker, +Y up. |
| `hx`, `hy`, `hz` | m | The same point in the **session frame**: the frame of this AR session, origin wherever AR started. |
| `rng` | m | How far from the camera the runtime says the hit is; for a burst, the median over the hits kept. |
| `camY` | m | The camera's height in the session frame at the tap. |
| `pitch` | deg | The camera's pitch at the tap: 0 level, −90 straight down, positive looks up. |
| `tx`, `ty` | 0 to 1 | Where on the camera view the tap landed, from the left and from the top. |
| `trk` | | The tracking status the runtime reported at the tap (`NORMAL`, `LIMITED`, ...). |
| `why` | | The runtime's tracking reason, when it gives one. 8th Wall documents `INITIALIZING` and `UNSPECIFIED`; the line writes whatever name the runtime reports. Which names a phone does report is for the walks of device experiment DX4 to list, from the `[8thwall] trackingStatus:` lines (not yet written up in this file). |
| `jumps` | | Frame shifts the provider has counted so far: measured pose jumps and the resets the runtime reports (the same count as the calibration card's "frame shifts"). A recovery or a resume that came with no measured step is not in it: the card shows those as "tracking interrupted", and the line does not carry them. Every runtime the line is written for counts, so 0 is "none counted". `null` only for a provider that keeps no count: that is not "no shifts". |
| `B` | deg | The compass bearing the calibration is given (0 north, 90 east), clockwise from **magnetic** north: no declination is applied, so it is not a bearing from true north. It is the direction the camera faces, paired with this tap's pose (`GeoTracker.pairedCompass`): `webkitCompassHeading` on iOS, whose axis is not known, and on Android the direction the back camera points, worked out from `alpha`, `beta` and `gamma`. While the camera points more than 60° up or down the reading is the phone's top edge's, and `line.B` is the camera's bearing worked out from it through the AR pose, or `null` when that cannot be done (the camera looks within about 17° of straight up or down, or the browser and the AR runtime disagree about how the phone is tipped or turned). `line.ax` says which axis the reading follows. It does not wait for a GPS fix. |
| `yaw` | deg | Which way the camera faces in the session frame: 0 is session +Z, 90 is session +X. |
| `Bplus` | deg | `B + yaw`, folded into 0 to 360. This is what `sessionFrameBearingDeg` in `src/world/geo.ts` computes under the current sign rule (`bearingConvention` 2). |
| `Bminus` | deg | `B − yaw`, folded into 0 to 360. What `sessionFrameBearingDeg` computed under the earlier rule (convention 1), which `?bearing=1` still selects. |
| `scr` | deg | `screen.orientation.angle`: 0 upright, 90 or 270 on its side. |
| `y0` | m | The camera's height in the session frame at the first pose the scanner recorded once the runtime reported tracking: the height AR started from, as the runtime counts it. It starts again if you clear the session, so a fresh page per run keeps it the start height. |
| `ax` | | Which axis of the phone the compass reading follows: `camera` (where the back camera points), `top` (where the top edge of the screen points: the reading when the camera points more than 60° up or down, and for a phone that reports no tilt; `line.B` is then worked out from it through the AR pose, or `null`) or `unknown` (an iPhone's own heading, or any heading under `?compass=alpha`: which axis an iPhone's follows is what Procedure 4 is for). `null` when there is no compass sample or it was refused. |
| `alpha`, `beta`, `gamma` | deg | The raw angles of the last orientation event that said something about the compass, as the browser delivered them: Euler angles of type Z-X'-Y'' (`alpha` 0 to 360, `beta` −180 to 180, `gamma` −90 to 90). On Android that is the last *absolute* event, not whichever of the two streams spoke last. On an iPhone `alpha` counts from an arbitrary direction. |
| `abs` | | That event's `absolute` flag: 1 when its angles are measured from the earth's frame, 0 when from an arbitrary one, `null` when the event has no such property, which is every event on an iPhone (Safari on iOS does not implement it). |
| `wkHead`, `wkAcc` | deg | That event's `webkitCompassHeading` (the heading iOS reports for itself, from magnetic north) and `webkitCompassAccuracy` (the error iOS claims; **negative means iOS says the heading is invalid**, and then `line.B` is `null`). |
| `turn` | deg | How far the AR pose's camera frame is turned from the browser's orientation frame about the screen's normal, from −180 to 180, read from the direction gravity has in the plane of the screen in each (`screenTurnDeg` in `src/geo/compass-heading.ts`). About 0 when the two frames are the same, about 90 or −90 when one of them follows the screen into landscape and the other does not. In the Scan apps it should read about 0: since wave 14 both plugins send display-oriented poses and both apps are locked to portrait, so the two frames coincide on a phone whose natural orientation is portrait; about ±90 there would mean sensor-oriented poses. Not run on a device. The pairing of a top-edge heading rests on it, and this is the only measurement of it: Procedure 4 reads it. `null` when gravity cannot be read in the screen's plane (the phone lies nearly flat) or there is no sample. |
| `kept` | | The hits the tap's point is the median of: 12 for a burst of twelve usable hits, 1 for a tap read with one hit (`tap=single`, or a runtime whose burst saw no frame), 0 for a tap the floor ray placed with no hit at all. For a refused tap, the usable hits the sampler had counted when it refused it (none are counted for `tracking`). |
| `sprM` | m | How far the kept hits scatter: the root-mean-square distance from their median. `null` for one hit, which has no scatter to measure. For a tap refused for scatter (`rej` `unsteady`), the scatter that refused it. It is the jitter inside one tap, which `TAP_SPREAD_MAX_M` (4 cm, adopted) limits. It is not how far two visits' taps land from each other, and nothing here feeds it into the noise figure a verdict is judged by. |
| `src` | | Where the point came from: `burst` (the median of a burst of hits), `single-hit` (one hit) or `floor-ray` (the camera ray through the pixel met the fitted floor, which only `tap=floor` lets set the point). `null` for a refused tap. |
| `flrM` | m | How far the floor ray through the same pixel lay from the median of the hits, when the fitted floor was locked, supported and level enough to cast one (`floorFitIsReliable`); `null` otherwise. A feature-point hit that slid along the ray shows here. |
| `rej` | | Why a calibration tap at this spot would have been refused. With `hit` 1 it names the limit the tap was over, and the point is kept: `too-far` (`rng` beyond `TAP_RANGE_MAX_M`, 3 m, adopted) or `unsteady` (`sprM` beyond `TAP_SPREAD_MAX_M`, 4 cm, adopted), the range first if both. With `hit` 0 it names why no point could be placed: `tracking` (the map was not stable), `no-hit`, `too-few-hits`, or `unsteady` (too many of the hits were strays). `null` for a tap inside both limits. |

### Procedure 2 — probe-point protocol (DX2)

*This replaces the earlier Procedure 2, which recorded only the spread of `separationM`.* That
number is blind to what goes wrong: two taps the same distance apart give the same
`separationM` whether the frame sits where it did last time or half a metre away and turned a
few degrees. This procedure taps points the frame was **not** built from and asks where the
frame says they are. It is the first measurement of how repeatably this app places a point in
a room, and the tolerances should be set from it, not from a guess.

**Marks.** On a hard floor, put a tape cross at each:

| Mark | Where |
|---|---|
| **A** | The landmark. |
| **B** | 2 m from A. Moved to 1.2 m and to 4 m for the repeats. |
| **C** | About 4 m from A and about 2.5 m off the A–B line. |
| **D** | About 6 m from A, on either side of the line. |

With a tape, write down five distances to the centimetre: **A–B, A–C, B–C, A–D and B–D**. They
are the ground truth, and no coordinates are needed. They change when B moves, so measure
them again for each baseline.

**Which side.** For C and for D also write down which side of the line from A to B the mark is
on, as you see it standing on A and looking at B: **left** or **right**. The tape cannot tell
them apart; your eyes can, and it is the only thing that settles handedness. The Place frame is
right-handed (origin at A, +Z towards B, +Y up), so a mark on your left must come out with a
positive `line.px` and one on your right with a negative one. Moving B can change which side C
is on, so write it down again for each baseline.

**Why the short baseline is 1.2 m and not 1 m.** The scanner will not accept a pair of marks
closer than 1.0 m (`MIN_POINT_SEPARATION_M`). Leaving marks, the card says how far mark 2 is from
mark 1, then "Walk a bit further.", and offers no **Next** for mark 2. Finding them on a return
visit, it says "The markers are too close together to fix a reliable heading" and keeps
**Start the walk** off. A baseline taped at exactly
1.000 m is read as shorter than 1.0 m in about half of all sessions, whatever the tap noise is,
because the reading is as likely to land under the tape as over it. A 1 m arm would be blocked
in half its sessions, and measured only in those where the taps happened to read long. 1.2 m
leaves 20 cm. That margin is adopted, not measured (ADR 0005 rule 5): how often it still blocks
a session is one of the results of this procedure.

**One session.** Each session is a fresh page: close the tab between them.

| Step | Action | Record |
|---|---|---|
| 1 | Close the browser tab completely. Open the scanner from the QR code with `?debug=remote,probe`. Choose this runtime and baseline's Place. Make one new Place for each runtime and baseline (for example `iphone-2m`, `android8w-2m`, `androidxr-2m`), so a return visit is compared with a pair of the same length that the same runtime made | — |
| 2 | Stand on A and tap **Start AR** (`#start-ar-btn`, the **Walk the room** card) | — |
| 3 | Calibrate the default way. Sweep the floor until the grid settles. On the first visit press **Leave marks**, tap A and choose **Next**, walk to B, tap it and choose **Next** (this is the two-point arm; the three-point arm is under "Later repeats"), then choose **Start the walk**. On a return visit tap A, then tap B: neither needs a **Next** and the tap on B commits. One tap each, from no more than 2 m away, the phone looking steeply down and held still while the ring on the card fills (about half a second: the tap is read as a burst of hits). If the card says a spot did not read steadily, or is too far away, hold still or move closer and tap again. A second tap is judged by the limits first: inside them it is an ordinary tap. Only where it exceeds the same limit again, at the same spot (its hits land within 10 cm of where the refused ones did, wherever on the screen your finger was), is it taken anyway and the card says "Used anyway" and what it measured (that is not the **Replace this Place's reference** button of the mismatch screen below, which you must not choose). Write that down: for mark 1, the saved calibration then shows a scatter or a range past the limit; mark 2's tap is not saved, so the card is the only record of it. If it says the marks don't match last time's, choose **Try again** and tap A and B again. **Do not choose "Replace this Place's reference"**: it rewrites the Place's frame. (If the floor check was bypassed, by **Set the mark anyway** or by an off-floor tap accepted by a same-height retry and still placed, the same button reads **Record as unverified**: it asks no question and replaces nothing and the editor then lists that scan as "not in Place frame".) If it says mark 2 is too close (leaving marks, how far it is from mark 1 and "Walk a bit further."; on a return visit, that the markers are too close together), the session is **blocked**: write down the separation the card shows, close the tab and start the session again. Do not walk further and tap again, because that measures a longer baseline than the one you taped | Whether a mismatch appeared; whether it was blocked and the separation shown |
| 4 | Walk to about 2 m from C, hold the phone looking steeply down, and tap the middle of the C cross once, holding still for half a second while the tap is read | That is `line.n` 1 |
| 5 | Walk to about 2 m from D and tap the middle of the D cross once | That is `line.n` 2 |
| 6 | Optional. Walk back to A and tap C, then D, from there | `line.n` 3 and 4: the long-range taps. They are read with the range and scatter limits lifted, so they keep their position, and `line.rej` says `too-far` for a tap beyond 3 m: `line.rng` is how far |
| 7 | Wait five seconds after the last tap, then close the tab | — |

A tap with `line.hit` 0 found no surface or no point the sampler could place (`line.rej` says
why), and a tap that missed the cross is not a measurement. Tap the same cross again and note
which `line.n` is the real one for that mark. A tap with `line.rej` set and `line.hit` 1 is a
measurement all the same: it is the one a calibration tap would have been turned away for, so
keep it apart when you compare against the 2 m taps.

**Copy** the lines (see "The probe line") and, for each tap you keep: `line.n`, `line.px`,
`line.pz`, `line.rng`, `line.pitch`, `line.sepM`, `line.hit`, `line.rej`, `line.src`,
`line.kept`, `line.sprM` and `line.trk`. A `line.pitch` above −45 means the phone was not looking
steeply down: say so in the notes.

**Repeat.** Baselines of 2 m, 1.2 m and 4 m, five sessions each, on each of iPhone Safari (8th
Wall), Android Chrome (8th Wall) and Android Chrome through `webxr.html` (WebXR). That is 45
sessions; the 2 m baseline on one runtime is a good first day. A blocked session is not one of
the five: run another, and count the blocked ones for each baseline.

**The single-hit arm.** This build reads every tap as a burst of hits, so the sessions above are
the sampled arm (`line.src` `burst`). For the arm without sampling, repeat the 2 m baseline,
five sessions on each runtime, with `&tap=single` added to the address (`?debug=remote,probe&tap=single`):
one hit per tap, and `line.src` says `single-hit`. It is the burst without the burst, not the burst
without the median: there is no outlier rejection, no scatter to turn a tap away for (`line.sprM` is
`null`) and no wait for the phone to be held still. What it shares with the sampled arm is the tracking
gate, the 3 m range limit (on a calibration tap), the floor datum and the evidence the calibration
saves. The floor ray (`line.flrM`) is logged beside the hits in both arms and sets nothing;
for the arm where it sets the point, where the fitted floor is reliable, add `&tap=floor`
(`line.src` `floor-ray`). Whether sampling, or the floor ray, helps at all is what these sessions
decide, and a median removes the jitter inside one tap and not a feature that sits off the surface
in every frame, or a second tap that lands somewhere else.

**Later repeats.** With the three-point fit, repeat the 2 m baseline and probe D only: calibrate A and B
as above, then, before **Start the walk**, press **Add a third mark**, tap the middle of the C cross
and choose **Next** (C should be 3 m or more from A and 2 m off the line; C is about that), and
choose **Start the walk**. On the return visits the card asks for mark 3 after mark 2 and the tap on mark 3 commits. The return visits to that Place are then fitted (`line.chk`
is `constellation`, with `line.fitRms` and `line.fitRes`). Same marks, same five-session rule,
compared with the sessions above.

**Reading it.** For each runtime, baseline and mark, from the five sessions:

1. **Truth.** Let *s* be A–B and *dA*, *dB* the tape distances from A and from B to the mark.
   Then `z_true = (dA² − dB² + s²) / (2s)` and `x_true = √(dA² − z_true²)`. The tape cannot
   tell left from right, so give `x_true` the sign of the mean `line.px` of the five sessions.
2. **Error of a session** is the distance between (`line.px`, `line.pz`) and (`x_true`,
   `z_true`), in centimetres. Write all five down: do not average them.
3. **Spread** is the sample standard deviation (n − 1) of the five `line.px` and of the five
   `line.pz`. Call them σx and σz. The 1 m and 4 m baselines show what baseline length does.
4. **Bias** is the mean `line.px` minus `x_true`, and the mean `line.pz` minus `z_true`. A bias
   that is the same in every session is a constant offset (a unit or a heading error); the
   scatter around it is tap noise.
5. **Handedness.** Put the side you wrote down for each mark beside the sign of its five
   `line.px`. They agree when left is positive and right is negative in every session. If they
   disagree on a runtime, its Place frame comes out mirrored: that is the finding, and its x
   errors are not to be read until it is explained. (Step 1 took the sign of `x_true` from
   `line.px`, which cannot show this: the side you wrote down is what does.)

**Pass** when the largest of the five errors at D is **15 cm or less**. With five sessions the
95th percentile is the largest of them (nearest rank). The product's target for repeat captures
is 30.5 cm (`docs/product/PLACE_SCAN_DESIGN.md`), so an error between 15 and 30.5 cm meets the
product target and fails this one: record it. **Fail** when it is more than 15 cm. A fail is a
finding, not a broken device. Do not change `DEFAULT_SEPARATION_TOLERANCE_M`,
`MIN_POINT_SEPARATION_M` or `GROUND_TAP_TOLERANCE_M` from one runtime or one baseline: each
constant has to cite the measurement it came from (ADR 0005 rule 5).

#### Results — Procedure 2

Copy one block per runtime and baseline.

| Session | Mark | Side of A→B (L or R) | `line.n` | `line.px` (m) | `line.pz` (m) | `line.rng` (m) | `line.pitch` (°) | Error (cm) | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 1 | C | | | | | | | | |
| 1 | D | | | | | | | | |
| 2 | C | | | | | | | | |
| 2 | D | | | | | | | | |
| 3 | C | | | | | | | | |
| 3 | D | | | | | | | | |
| 4 | C | | | | | | | | |
| 4 | D | | | | | | | | |
| 5 | C | | | | | | | | |
| 5 | D | | | | | | | | |

Runtime: ______ · Baseline A–B (tape): ______ m · A–C ______ B–C ______ A–D ______ B–D ______ m

Sessions blocked as too close together: ______ of ______ started (separations shown: ______)

| Mark | σx (cm) | σz (cm) | Bias x (cm) | Bias z (cm) | Largest of five errors (cm) | Side agrees with the sign of `line.px` in all five? |
|---|---|---|---|---|---|---|
| C | | | | | | |
| D | | | | | | |

Pass (largest error at D ≤ 15 cm)? ______ · Handedness (left positive, right negative, every session)? ______

### Procedure 2a — repeatability and floor-gate characterisation, on today's build

The older, cheaper measurement of the same repeatability, read from the `?debug=pose` delta
instead of the probe line. Two independent measurements share one set of runs. Procedure 2
above taps points the frame was not built from; this one is a proxy for that.

Each run is a **separate session** — fully stop and restart AR between runs.

**Where the numbers come from.** `pos` is session-local, so it means nothing
across sessions; `Δ` is anchored to the session's *first tracked pose*, so it is
comparable across sessions only if that first pose is on a fixed physical spot.
**Stand on taped Point A when you tap Start AR, and do not move until the HUD
shows a pose.** That is what makes run 3 comparable to run 1.

| Step | Action | Record |
|---|---|---|
| 1 | Stand on taped Point A. Tap **Start AR** (`#start-ar-btn`) and hold still until the readout appears | Seconds to tracking |
| 2 | Sweep the floor until calibration says *"Floor found"* | **Seconds to ground lock** |
| 3 | Aim at a table or counter (~0.75 m) and tap it | The **cm figure in the rejection message** — and that it *was* rejected |
| 4 | Aim at a chair seat (~0.45 m) and tap it | Same — this is the tight end of the margin |
| 5 | Tap taped Point A on the floor | Whether a correct floor tap is ever falsely rejected |
| 6 | Walk the perimeter loop, return to Point A, same facing | `Δ` distance and yaw (this is Procedure 1's number, for free) |
| 7 | Walk to taped Point B, stand on it, same facing every run | **`Δ` distance** — the measured A→B baseline |

**Step 7 is the repeatability figure.** The tape does not move, so the true A→B
distance is identical in all five runs; every centimetre of spread in `Δ` is the
system's own. Set `DEFAULT_SEPARATION_TOLERANCE_M` above that spread.

Read it as a **conservative proxy, not the real thing**: it measures pose
repeatability at a fixed physical offset, where Procedure 2 measures hit-test
repeatability against a visible mark. It carries operator noise (where exactly
you stand, how you hold the device) that aiming at a taped cross does not, so it
should if anything over-estimate the spread. That direction is the safe one — a
tolerance set too tight is what makes correct repeat visits report false
mismatches. Confirm it with Procedure 2.

**Steps 3–5 are the floor gate.** `GROUND_TAP_TOLERANCE_M = 0.25` is live on
`main` as a guess, and the rejection message already reports the measured height
in centimetres, so the gate characterises itself. What matters:

- A chair seat (~0.45 m) must report comfortably more than 25 cm. If it reports
  30 cm the margin is 5 cm, not the 20 cm the constant's comment assumes.
- A real floor tap must never be rejected. One false rejection in five runs is a
  finding, not noise — the gate is on the path to every scan.

#### Results — Procedure 2a

| Run | Device | Time to track | Time to ground lock | Table tap (cm) | Chair tap (cm) | Floor tap rejected? | Loop `Δ` (dist / yaw) | A→B `Δ` distance |
|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | |
| 2 | | | | | | | | |
| 3 | | | | | | | | |
| 4 | | | | | | | | |
| 5 | | | | | | | | |

Tape-measured true A→B distance: ______ m (for reference; the spread is what matters, not the absolute error)

Spread (max − min A→B `Δ`): ______ m → proposed `DEFAULT_SEPARATION_TOLERANCE_M`: ______ m

Smallest reported chair-tap height: ______ cm → margin to `GROUND_TAP_TOLERANCE_M` (25 cm): ______ cm

`MIN_POINT_SEPARATION_M` follows from the spread rather than being measured
directly: two markers must be far enough apart that the spread is small relative
to the baseline, or the heading derived from them is noisy. The proposed 1.0 m
holds only if the spread is well under ~10 cm.

### Procedure 3 — units tape test (DX1)

*Is a session metre a metre?* Every length in the calibration system, from the 0.15 m
separation gate to the size of a scan, assumes the runtime's unit is a metre. On the 8th Wall
path nothing checks that, and unless the address asks for one (`?scale=`, in the arms below)
the app sets no scale mode (it does not call `XrController.configure`), so the engine runs its
default. `separationM` cannot answer it: two taps in one session share one unit, so a
consistent error cancels. A tape can, in about an hour. If the unit turns out to depend on how
high the phone was when AR started, this moves to the top of the list: no tolerance should be
tuned before it is settled.

**Marks and devices.** Tape exactly **3.000 m** between two floor marks, **A** and **B**, on a
hard floor, and write the tape reading down. Use iPhone Safari (8th Wall), Android Chrome
(8th Wall), and Android Chrome through `webxr.html` (WebXR, whose unit is the metre by
definition, so it is the control). Use one scratch Place for the whole procedure.

**One run.** Each run is a fresh page. Do **5 runs at each of three start heights, 1.0 m, 1.3
m and 1.6 m, on each runtime**: 45 runs for the arm described by the steps below (arm R0, the
build as it is). The other two arms follow the table.

| Step | Action | Record |
|---|---|---|
| 1 | Close the tab completely. Open the scanner from the QR code with `?debug=remote,probe`. Choose the scratch Place | — |
| 2 | Hold the phone level and still at the start height, and **measure the height of the camera above the floor with the tape**. Tap **Start AR** (`#start-ar-btn`, the **Walk the room** card) and keep still until it tracks (in arm A the phone is moved instead, as the arm says below) | **Start height** (m, by tape) |
| 3 | Calibrate: sweep the floor until the grid settles. On the first visit press **Leave marks**, tap A and choose **Next**, walk to B, tap it and choose **Next**, then choose **Start the walk**; on a return visit tap A, then tap B, which commits. One tap each, from no more than 2 m away, the phone looking steeply down. If it says the marks don't match last time's, write that down, choose **Replace this Place's reference** and confirm (it only rewrites the scratch Place) and carry on (if the floor check was bypassed the button reads **Record as unverified** and replaces nothing: the scan is then listed as "not in Place frame") | Whether a mismatch appeared |
| 4 | Tap the floor once anywhere. That tap is the line that carries the numbers | — |
| 5 | Wait five seconds, then close the tab | — |

From the line: `line.sepM` (the distance between your two taps, which the tape says is
3.000 m), `line.y0` (the engine's own number for where the first pose is: whatever it is,
write it next to the tape's start height), `line.rt` and `line.scale`. `line.scale` says which
configuration produced the unit, so it tells the arms below apart.

#### Arms: R0, R1 and A

The runs above are arm **R0**. Two more arms use the switches the build now has, on the two 8th
Wall runtimes only. Android Chrome through `webxr.html` is the metric control, and runs arm R0
alone: WebXR defines positions in metres, so no switch applies to it. Do the arms in this order,
because each one says whether the next is worth the hour. Each arm is 15 runs per runtime, 5 at
each start height.

| Arm | Address | `line.scale` must read | What it tests |
|---|---|---|---|
| **R0** | `?debug=remote,probe` | `responsive-unconfigured` on an 8th Wall runtime, `webxr-metric` on WebXR | The build as it is: the engine's own scale, left alone. |
| **A** | `?scale=absolute&debug=remote,probe,pose,verbose` | `absolute-ready`, or `absolute-notready` if tracking was not NORMAL when you tapped | The engine's own metric estimate ([configure](https://8thwall.org/docs/api/engine/xrcontroller/configure)): Niantic describes the phone as moved back and forth until it settles ([announcement](https://info.nianticspatial.com/blog/introducing-absolute-scale)). |
| **R1** | `?originY=<h>&debug=remote,probe`, with `<h>` the nominal start height of the run (1.0, 1.3 or 1.6), typed into the address before the run | `responsive-originY:1`, `responsive-originY:1.3` or `responsive-originY:1.6` | Responsive scale with the camera origin set to the height the phone really starts at, by the pattern of Niantic's own [onStart example](https://8thwall.org/docs/api/engine/camerapipelinemodule/onstart): if the unit follows the origin height, a unit is a metre when `<h>` is the true start height. Optional and cheap. |

`?originY=` takes 0.3 to 3 m and is ignored in absolute scale. In arm R1 `<h>` is the nominal
height, and the camera is held to it, not the other way round: the arm treats `<h>` as the true
start height, so every centimetre between the two is an error in the unit (2 cm at 1.0 m is 2%,
against the 3% this procedure judges by). Make a QR code for each height
(`npm run qr -- "?originY=1.3&debug=remote,probe"`), hold the camera within 2 cm of `<h>` by the
tape before **Start AR** (adopted, not measured), hold it again if it is not, and write the tape
reading beside `<h>`. If `line.scale` reads anything else, the run was not an arm run:
`responsive-unconfigured` in arm R1 means the height was not applied, and `absolute-notapplied` in
arm A means the engine did not take the setting. Write the run down and run it again. `verbose` in
arm A is for the lines below, and it fills the relay's 50-message buffer with the scanner's ticks,
so leave it out of the other arms.

**In arm A** the engine settles its estimate while the phone is moved, so step 2's "keep still"
does not apply: after **Start AR** move the phone gently back and forth until the calibration card's
tracking line reads `Tracking NORMAL`, then bring it back to the start height and hold it still. That
line is the live cue (start a stopwatch at the tap and stop it there; the log has the exact times
afterwards). Also write down, for each run:

1. The time from the camera starting (the `[8thwall] Camera status: hasStream` line) to the first
   `[8thwall] trackingStatus: NORMAL` line (a reason can follow the status in parentheses), and how many
   `trackingStatus` lines before it were not NORMAL. Read them with
   `grep -h '\[8thwall\]' scans/client-logs.jsonl`: each row's `ts` is the phone's clock in
   milliseconds. If the relay dropped one, take the stopwatch's time from the tap on
   **Start AR** instead, and say so.
2. The camera's height right after the first NORMAL: with the phone back at the start height you
   measured and held still, read `pos` (the second number is the height) in the `?debug=pose`
   readout. This is the direct check of the engine's own scale. `line.y0` is not this: it is the
   first pose the scanner recorded, which can come before NORMAL.
3. The time from **Start AR** (the **Walk the room** card) until the calibration lets you tap, and
   the motion it asked for: the card's words, and what you did. The build's own coaching prompt, and
   the time to ready, come with WP-06b; until then this is a stopwatch and what you did.
4. Whether a `[8thwall] frame discontinuity` line appears in the 60 s after the first NORMAL, which
   you spend still at the start height before step 3 of the table. Write down its `cause`,
   `translationM` and `yawDeg`.

#### Results — Procedure 3

Copy these tables for each runtime and arm. The start height is the nominal one first (the address
of arm R1 has it in it), then the tape's reading.

| Run | Arm | Runtime | Start height: nominal / tape (m) | `line.sepM` (m) | `line.y0` (m) | `line.scale` | Mismatch dialog? | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | | | 1.0 / | | | | | |
| 2 | | | 1.0 / | | | | | |
| 3 | | | 1.0 / | | | | | |
| 4 | | | 1.0 / | | | | | |
| 5 | | | 1.0 / | | | | | |
| 6 | | | 1.3 / | | | | | |
| 7 | | | 1.3 / | | | | | |
| 8 | | | 1.3 / | | | | | |
| 9 | | | 1.3 / | | | | | |
| 10 | | | 1.3 / | | | | | |
| 11 | | | 1.6 / | | | | | |
| 12 | | | 1.6 / | | | | | |
| 13 | | | 1.6 / | | | | | |
| 14 | | | 1.6 / | | | | | |
| 15 | | | 1.6 / | | | | | |

Arm A, per run (the same runs as above):

| Run | Runtime | Start height: nominal / tape (m) | Time to NORMAL (s) | `trackingStatus` lines before it that were not NORMAL | Camera height after NORMAL (m, `pos`) | Time to tap-ready (s) and the motion asked for | Discontinuity lines in the 60 s (`cause`, `translationM`, `yawDeg`) | `line.sepM` (m) | `line.scale` | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | | 1.0 / | | | | | | | | |
| 2 | | 1.0 / | | | | | | | | |
| 3 | | 1.0 / | | | | | | | | |
| 4 | | 1.0 / | | | | | | | | |
| 5 | | 1.0 / | | | | | | | | |
| 6 | | 1.3 / | | | | | | | | |
| 7 | | 1.3 / | | | | | | | | |
| 8 | | 1.3 / | | | | | | | | |
| 9 | | 1.3 / | | | | | | | | |
| 10 | | 1.3 / | | | | | | | | |
| 11 | | 1.6 / | | | | | | | | |
| 12 | | 1.6 / | | | | | | | | |
| 13 | | 1.6 / | | | | | | | | |
| 14 | | 1.6 / | | | | | | | | |
| 15 | | 1.6 / | | | | | | | | |

For each runtime, arm and start height, take the five `line.sepM`: the **mean**, and the
**spread**, which is (largest − smallest) divided by the tape's 3.000 m, as a percentage.

**Decision**, per runtime and arm:

- **Units are fine** when, at every start height, the mean is within 3% of the tape (between
  2.910 and 3.090 m) and the spread is under 2% (under 0.060 m), **and** the three means do not
  rise or fall with the start height by more than the largest of the three spreads.
- **Units are suspect** when `line.sepM` tracks the start height (the means at 1.0, 1.3 and
  1.6 m move together with the height) or the spread at any height is over 5% (over 0.150 m).
  Send the table. This promotes unit handling above every other calibration change: a real
  scale has to ship before any tolerance is tuned.
- **Anything in between** is not a decision. Record it and ask; change no constant.

**Decision for arm A: flipping the default.** `DEFAULT_ENGINE_SCALE` in `src/ar/engine-config.ts`
becomes `'absolute'` only if, on each 8th Wall runtime, all of these hold. The figures are
**adopted, not measured** (ADR 0005 rule 5): this experiment is what replaces them.

- The mean `line.sepM` is within 3% of the tape and the spread is under 2% at every start height,
  and the means do not follow the start height (the rule above, for arm A).
- At least 4 of the 5 runs at each height reach NORMAL within 20 s of the camera starting, and the
  median time to NORMAL is 10 s or less.
- The camera's height right after the first NORMAL is within 5 cm of the start height you
  measured with the tape.
- No `frame discontinuity` line in the 60 s hold after the first NORMAL. (The build calls a step of
  0.30 m a jump: `FRAME_JUMP_TRANSLATION_M` in `src/ar/frame-epoch.ts`.)

If arm R0 already passes the first bullet, keep it: the default stays and `line.scale` is still
recorded. If arm A fails on time or reliability, the unit has to be fixed at the source instead,
with a printed tag of known size (Procedure 8) or a tape length typed in at the first calibration
(owner decision D3). Arm R1 passing while arm R0 fails says the unit follows the origin height,
and that a known start height would fix it. Flipping the default is the owner's decision D3: this
procedure supplies the table, and the flip is one line, recorded with the results.

### Procedure 4 — compass sign, handedness and offset (DX3)

*Does the compass turn the same way the session does?* `sessionFrameBearingDeg` in
`src/world/geo.ts` joins a compass bearing and a camera yaw, and it **adds** the yaw (the sign rule
`bearingConvention` 2; the earlier build subtracted it, and `?bearing=1` still selects that). In a
right-handed session, turning right raises the compass bearing and lowers the yaw, so it is the
**sum** that should hold still while turning on the spot, and the difference that should move
by twice the turn. If a real phone does that, adding cancels the turn; if it does the opposite,
the sign rule is wrong for that runtime. The arithmetic is checked by a test
(`tests/unit/node/probe_log.test.ts`). This procedure checks whether a real phone's compass and
a real session agree with it: about two minutes per posture, then a survey.

**Part 1: the spin test.** Use iPhone Safari (8th Wall), Android Chrome through `webxr.html`
(WebXR) and Android Chrome (8th Wall). Mark four facings on the floor from one spot with tape,
at 90° steps (use the corner of a room, or a square): **M0** is where you start, **M90** is
90° to the right of it, **M180** is behind, **M270** is 90° to the left.

| Step | Action | Record |
|---|---|---|
| 1 | Close the tab. Open the scanner with `?debug=remote,probe`. Stand on the spot facing M0, hold the phone the way you hold it to tap the floor, and tap **Start AR** (`#start-ar-btn`, the **Walk the room** card). If the app asks for a Place, choose one, and either line up or choose **Not now** (**Skip lining up** on a Place with marks): the compass columns are logged either way | — |
| 2 | Facing M0, tap the floor once | Line **T0** |
| 3 | Turn right on the spot to face M90. Tap | **T1** (turned +90°) |
| 4 | Turn back to M0. Tap | **T2** (turned 0°: it should repeat T0) |
| 5 | Turn left to face M270. Tap | **T3** (turned −90°) |
| 6 | Turn back to M0, then turn all the way round to face M180. Tap | **T4** (turned 180°) |
| 7 | Wait five seconds, then close the tab | — |

Do the whole list twice: once with the phone held as you would hold it level (`line.pitch`
near 0), once **tilted down about 60°** (`line.pitch` near −60: it is the posture of a tap). On
a tablet, or any device you can turn, do it again **in landscape** (`line.scr` reads 90 or
270). Check `line.pitch` and `line.scr` on the lines: they say what posture you really held. To compare the
camera's bearing with the earlier `360 − alpha` heading on one phone, do the list a third time with
`&compass=alpha` added to the address: its lines say `line.ax` `unknown`, and the pass rule below applies to
them too.

From each line: `line.B`, `line.yaw`, `line.Bplus` and `line.Bminus`, `line.ax`, the axis of the
phone the compass reading followed (on Android `camera` while the camera points within 60° of level
and `top` beyond it, so a tap at `line.pitch` −60 is on the line: write down which one you got), and
`line.turn`. Keep the whole line too: `line.alpha`, `line.beta`, `line.gamma`, `line.abs`,
`line.wkHead` and `line.wkAcc` are the raw sensor values `line.B` was worked out from. A level phone usually
finds no floor (`line.hit` 0), and that is fine here: the compass columns are logged for every
tap. If `line.B` is `null` the page had no compass reading on that device: write that down, and
open `/compass-bench.html` to see whether the browser gives one at all. If `line.wkAcc` is
negative, iOS says its compass is not calibrated and gives no usable heading: write that down
(`line.B` is `null` for that tap).

**Reading it.** Take T0 as the reference. For each later tap the turn *t* is the one in the
table (+90, 0, −90, 180). Compare around the circle (359° and 1° are 2° apart):

- `line.Bplus` should be within **5°** of its value at T0.
- `line.Bminus` should be within **5°** of its value at T0 **plus 2 × *t***.

**Pass** when both hold for every tap, in every posture, on that runtime. That confirms the
sign: the sum holds still and the difference moves by twice the turn. If it is the other way
round (`line.Bminus` holds still and `line.Bplus` moves by 2 × *t*), the sign is the other way
on that runtime: write it down as the finding, not as a pass. If neither holds, compare `line.B` at T0
and at T2, which are the same facing: if they differ by more than 5° the compass does not
repeat in this spot.

**The turn between the frames.** `line.turn` is read for every tap, and it is the number the pairing of
a top-edge heading rests on: it says how the AR runtime's camera frame is turned from the browser's about
the screen's normal. Write it down next to `line.scr` for each posture. In portrait (`line.scr` 0) it
should read about 0. In landscape it reads about 0 if both frames follow the phone, and about 90 or −90 if
one follows the screen and the other does not; either is fine: the app measures it, and uses it when the
camera points more than 60° up or down (`via top` in the pose readout), where `B+yaw` should hold still. A
reading that is not within 20° of
a multiple of 90° means the two do not describe one attitude: write it down, and expect `line.B` to be
`null` where `line.ax` is `top`. `line.turn` is `null` for a phone lying nearly flat, which is not a
finding.

**Which axis an iPhone follows.** Apple documents `webkitCompassHeading` as a direction relative to
magnetic north and says nothing about which axis of a tilted phone it follows, so an iPhone's lines
say `line.ax` `unknown` and the app gives them at least 25° of uncertainty
(`IOS_COMPASS_SIGMA_FLOOR_DEG` in `src/geo/compass-heading.ts`, adopted, not measured). The raw columns
settle it. On an iPhone `line.alpha` is not from north: it counts from an arbitrary direction, so it
differs from a compass bearing by an amount that should stay the same within one page (a reload, or slow
drift, changes it), and that is what lets two candidates be compared. For each tap work out the two
candidates from `line.alpha`, `line.beta` and `line.gamma` with
`axisHeadingsFromAttitude(line.alpha, line.beta, line.gamma)` in `src/geo/compass-heading.ts`: it gives
the camera's bearing (`camera.headingDeg`) and the top edge's (`top.headingDeg`, which is
`360 − line.alpha` when `line.beta` is between −90 and 90), each with the part of the axis that is
horizontal (`horizontal`). It is not `headingFromAttitude`, which picks one axis and so gives the
top edge for both candidates once the camera points more than 60° up or down. An axis that is nearly
vertical has a bearing that moves with the smallest tilt error: leave a candidate out of the
comparison for a tap where its `horizontal` is under 0.5. Subtract each candidate from `line.wkHead`
(round the circle: 359° and 1° are 2° apart). The candidate whose difference stays the same from tap
to tap, in every posture (level, tilted 60°, landscape), is the axis the compass follows; if neither
does, write that down. Taps made on one page only: a reload changes the constant.

#### Results — Procedure 4, part 1

| Runtime | Posture (`line.pitch`, `line.scr`) | Tap | Turn *t* | `line.B` | `line.ax` | `line.turn` | `line.yaw` | `line.Bplus` | `line.Bminus` | Bplus within 5° of T0? | Bminus within 5° of T0 + 2*t*? |
|---|---|---|---|---|---|---|---|---|---|---|---|
| | | T0 | 0 | | | | | | | — | — |
| | | T1 | +90 | | | | | | | | |
| | | T2 | 0 | | | | | | | | |
| | | T3 | −90 | | | | | | | | |
| | | T4 | 180 | | | | | | | | |

**Part 2: offset and spread (a survey, not a pass or fail).** These are the numbers a
compass-based georeference would be judged by. They need a true bearing, so they take a map. The
instrument is `/compass-bench.html`: it shows the compass reading the app would take and where the
browser got it (`webkitCompassHeading` on iOS; on Android the direction the camera points, worked
out from `alpha`, `beta` and `gamma`, or the top edge's when the camera points more than 60° up or
down, as `src/geo/compass-heading.ts` reads them). Every bearing it shows is from magnetic north.

1. **Outdoors**, pick two points, P1 and P2, about 50 m apart that you can place on a map (two
   corners of a building will do). From the map get the **true** bearing from P1 to P2, and
   call it *T*.
2. Stand at P1. Mark four facings on the ground: along the line towards P2 (*T*), the two
   directions at right angles to it (a carpenter's square, or a taped 3-4-5 triangle with its
   4 m side along the line, gives the right angle) and back along the line. Their true bearings
   are *T*, *T* + 90, *T* + 180 and *T* + 270.
3. Open `/compass-bench.html` (on an iPhone, tap **Enable motion sensors** first). Face one
   mark with the phone held upright and its back camera pointing at the mark, hold still for ten
   seconds, tap **Mark spot**, and write down the `mean` and `sd` it shows for that mark. Do the
   same for the other three facings.
4. Do steps 2 and 3 again at P2, whose line back to P1 has true bearing *T* + 180.
5. **Indoors**, do steps 2 and 3 at **three** spots in the building, using walls whose true
   bearing you have from the map or the plan as the facings.

For each facing the **offset** is `mean − true bearing`, taken into the range −180 to 180. The
average offset over one spot's four facings is what the magnetic declination and a constant
bias add. How far apart the four offsets are is how much the compass bends with the way you
face. An indoor spot whose average offset differs from the outdoor one by more than its own
`sd` points at steel in the building.

#### Results — Procedure 4, part 2

| Place | Facing | True bearing | Bench `mean` | Bench `sd` | Offset |
|---|---|---|---|---|---|
| Outdoors, point 1 | 1 | | | | |
| | 2 | | | | |
| | 3 | | | | |
| | 4 | | | | |
| Indoors, spot 1 | 1 | | | | |

(Copy the facing rows for each spot: outdoors point 2, and indoors spots 1 to 3.)

### Procedure 5 — return-visit aids on and off (DX10)

*Does what a return visit is now shown make a person tap the same two spots again? Nothing has measured it.* A return visit
to a Place that holds a pair, as every session of Procedure 2 after the first is, is the measurement; this procedure takes it
twice, once with the aids and once without.

**The aids** are on by default. The card says to tap Point A again, the same spot as the photo (or "as last time" when the
photo is not on screen), and how far Point B was from A; once Point A is confirmed a white ring on the floor round it marks that
distance; in review a chip says whether the two markers are the stored distance apart (and that direction is not checked);
and review and the mismatch screen show both stored photos side by side, when the screen has room for them above the card
(on a phone about 650 px high or less they are left out). **`returnaids=off`** switches all of that off and gives the card the
words it had before: add it to the address (`npm run qr -- "?returnaids=off"`, or `&returnaids=off` after another parameter).
How a photo is taken does not change: that is a record, not an aid.

**Procedure.** Per runtime and baseline, make a Place and set its frame in session 1, as Procedure 2 does. Then run ten return
visits, each as a session of Procedure 2 is (its steps 1 to 7), alternating the arms (aids on, then off, and so on, so that
neither arm always goes first). Five sessions of each. Read the error at D from each as Procedure 2's "Reading it" does. Write
down, for each session, whether a mismatch appeared, which photo (if any) the person says they used, how long the card was open
from first tap to commit, and whether it stopped once to say a point had no photo and asked for a second press. Write down once
per phone whether the ring can be seen on the floor at about 3 m and whether the photos can be read at their size. Do not use
the mismatch screen's button that keeps the pair anyway: it rewrites the Place's frame.

**Reading it.** Write down the five errors of each arm: do not average them. No pass line is set, because there is no earlier
figure for it to come from; record which arm had the larger errors and by how much. The ring's radius assumes this session's
unit is the one the points were stored in, as every distance on the card does (Procedure 3 measures that).
### Procedure 6 — WebXR runtimes: resets, tracking loss and anchors (DX6)

*Does a WebXR runtime tell the app when its frame moves, and does a runtime anchor stay put?* The
app counts a frame shift only when the runtime shows one: a reference-space `reset` event, no
viewer pose, an emulated pose, a return from `hidden`, or a step in the pose
(`src/ar/frame-epoch.ts`). Nobody has measured how often Chrome with ARCore or a Quest does any of
that, whether Chrome ever fires `reset`, whether the same anchor comes back after a loss, or how
many persistent anchors a Quest Browser keeps (reports say 5, 6 and 8). The figures below are
**adopted, not measured** (ADR 0005 rule 5): this procedure is what replaces them. Anchors exist
only in Chrome on Android (ARCore), Quest Browser and Android XR Chrome, so there is nothing to run
on an iPhone or in the Capacitor shells.

**Devices.** A Chrome phone with ARCore (two models if you have them), a Quest 3 (a 3S or a 2 too,
if there is one) and, for step 6, a phone with no ARCore (the Beam Pro has none). For each, write
down the OS version (Android or Horizon OS), the browser version and, on the phones, the version of
Google Play Services for AR.

**Arm it.** `npm run qr -- "webxr.html?debug=remote,pose,probe"` for the phone, and the same address
typed into the headset's browser. Lines the page writes with `console.warn` reach
`npm run logs:watch` and `scans/client-logs.jsonl` under `remote` alone (`logs:watch` gets them only from a server started with `CLIENT_LOGS_BROADCAST=1`). Add `verbose` only to see
every status change (`[webxr] trackingStatus: ...`): it also fills the relay's 50-message buffer with
the scanner's ticks. Afterwards, on the box,
`grep -h '\[webxr\]\|\[scan\] tracking' scans/client-logs.jsonl`: each row's `ts` is the phone's clock
in milliseconds. The scan's upload metadata keeps the same events in `frameEpochs.jumps` (the most
recent 64, `FRAME_LOG_MAX`). Steps 1 and 6 need the page's console: `chrome://inspect/#devices` in a
desktop Chrome with the phone on USB, and for the headset the same with developer mode on and `adb`
running ([Meta's page](https://developers.meta.com/horizon/documentation/web/browser-remote-debugging/)).

**What the build writes today.** `[webxr] frame discontinuity <n>: <cause>` (warn) and a JSON object.
`cause` is `reset`, `recovered`, `resumed` or `jump`, and with WP-17b also `anchor` (an anchor
stepped, or the runtime stopped locating one) *(after WP-17b)*. A `reset` carries `transform`, the
runtime's own description of the move, or `null` when it gave none; `recovered` carries `degradedMs`,
`resumed` carries `hiddenMs`, and `jump` carries `translationM` and `yawDeg`. A
`[webxr] trackingStatus:` line reading `NOT_AVAILABLE` means no viewer pose, and one reading
`LIMITED` an emulated position. `[scan] tracking degraded (<status>)` and `[scan] tracking recovered`
(warn) bracket a stretch in either state. The calibration card's `Tracking <status>` line is the
same status live, while the card is open; the scanner and the pose readout run from the start of AR,
behind the card. `Δ` in the `?debug=pose` readout is the distance and yaw from the first pose
the page saw, and nothing moves that reference: not a loss, not a frame shift. So read `Δ` only
where AR was started, and judge a loss by the change in `Δ` across it. A new reference needs a new
page: close the tab.

**What steps 7 to 13 need.** The build creates no anchor: every readout about an anchor comes with
WP-17b and is marked *(after WP-17b)*. The features the session granted are written once, when it
starts, as the console's `[webxr] session:` line (its `granted` list is the session's
`enabledFeatures`). The wiring alone is not enough for these steps: they need a DX6 kit in
the build. That is a line for each anchor event, with the time, the anchor's identity, whether it is
in `trackedAnchors` and whether its pose is null, whether the viewer pose is null or emulated, how
many resets have fired and whether the last had a `transform`, the page's visibility, and how many
anchors are tracked; the anchor's drift from where it was made, readable while you walk; a switch
that makes 1, 5, 20 or 50 anchors in one scan; the outcome of every persistence request (`store-full`
or `runtime-refused` when it failed); and the error name of every anchor or persistence request the
browser refuses (the build treats a refusal as "no" and keeps no name). Until WP-17b adds it, steps 7
to 13 cannot be run. Where the build's names differ from the ones below, the build's own
names win and this page is changed to match. The other features a Quest may grant
(`plane-detection`, `depth-sensing`, `light-estimation`) are not asked for by the
build in phone mode with the WebXR depth switch off, the mode this procedure runs (`/webxr.html`), so no run of it can say whether
they are granted. Phone mode does ask for `camera-access`. Scene mode (`/quest.html`, Checklist F) is
the switch that asks for the rest: `plane-detection` and `mesh-detection` always, `depth-sensing`
under `?xrdepth=on` or the separate per-walk depth choice and `camera-access` under `?xrcam=on`, never `light-estimation`, and its
`[webxr] session:` line says what was granted. That survey is Checklist F's, not this procedure's.

| Step | Action | Write down | Pass when |
|---|---|---|---|
| 1 | Features, at the desk and before AR. In the page's console run `[typeof self.XRAnchor, typeof self.XRAnchor?.prototype.requestPersistentHandle, typeof self.XRSession?.prototype.restorePersistentAnchor]`. Do not tap **Start AR** yet | The three answers | The phone answers `function`, `undefined`, `undefined` and the headset `function`, `function`, `function`: the build assumes only a Quest can keep an anchor. Anything else is a finding: write it up before going on |
| 2 | Unplug. Stand on a taped mark A, facing the marked direction, tap **Start AR** (`#start-ar-btn`) there, grant the camera and choose a scratch Place if the app asks. Leave the calibration card open through step 5 (step 7 is where you calibrate): its `Tracking` line is on screen only while it is. Do not move until the pose readout shows a pose: that first pose is the one `Δ` is read from. Then hold still for 60 s | Every `frame discontinuity` line; `Δ` at the end of the 60 s; any prompt beyond the camera; the features the session granted (the `[webxr] session:` line's `granted` list: the build asks for `hit-test`, `dom-overlay`, `local-floor`, `anchors` and `camera-access`) | No line in the 60 s. A line here is the epoch rule firing on nothing: write down its `cause` and size. `anchors` is among the granted features on both; anything else is a finding |
| 3 | Losses, on A, facing the marked direction. Phone: for each loss read `Δ` (all of it) and write it down, then cover the camera with a hand for 3 s, then 10 s, then 30 s, twice each with 20 s of normal tracking between; then switch to another app for 10 s and come back. After each, hold the phone where it was (a stand is better than a hand), wait until the card's tracking line reads `Tracking NORMAL`, and read `Δ` again. Quest: the same with the headset off for 10 s, and again for as long as it takes to go to sleep, put back on at A facing the same way | For each loss: its lines in order (status, `cause`, `degradedMs` or `hiddenMs`, whether a `reset` had a `transform`); `Δ` before and after; and the change, which is the distance between the two readings' x, y and z and the difference of their yaws. If the session ends instead of resuming, write that down as the result, close the tab and start AR on A again for the next loss | Every loss leaves at least one line, or the change is within 10 cm and 5°. These are this step's own figures (adopted: Procedure 1's targets for a whole walk, used here for one loss). A loss that leaves no line and a larger change is invisible to the one-scan-one-frame rule on that runtime: **fail**; write down how long it lasted |
| 4 | Close the tab and open the page again, so that `Δ` starts again: stand on A facing the marked direction and tap **Start AR** there. Walk 10 minutes through three rooms, back to A with the same facing every 2 to 3 minutes, holding the phone as for a scan | `Δ` distance and yaw at each return; the lines by `cause` for the whole walk; how many were `reset`, and how many of those had a `transform` | Record only: Procedure 1 judges `Δ` (targets of 10 cm and 5°, not thresholds), and the counts are the result. No `reset` line at all is a result, not a fault: say so |
| 5 | Quest only: standing on A, read `Δ`, long-press the Meta button to recenter, and read `Δ` again | The `reset` line and whether `transform` was there; `Δ` before and after; where the `anchors` entry sits before and after, against the physical mark *(after WP-17b)* | Record only: there is no figure to adopt a pass line from |
| 6 | A phone with no ARCore: in the console run `await navigator.xr.isSessionSupported('immersive-ar')`, then tap **Start AR** | The answer, and the error name and message the start ends with | Record only: it is the answer a real device gives, which `tests/mock-webxr-session-failure.spec.ts` imitates from the report that one said `true` and then refused the session |
| 7 | *(after WP-17b)* Anchor creation. Calibrate on A, so that the build asks the runtime for an anchor at the landmark. Take the readings in the next column for every anchor the build makes in steps 8 to 13 too | For each: the time from the request to the anchor being tracked, any failure with its error name (the kit logs it), and what happens to a request that has waited 3 s (Chrome's own limit: its ARCore code fails a creation request older than that, `kOutdatedAnchorCreationRequestThreshold` in `device/vr/android/arcore/arcore_impl.cc`). The hit-result route (`XRHitTestResult.createAnchor`) is not in the build and is compared only if WP-17b adds it | Record only. If the 95th percentile of the times is over 2 s, `ANCHOR_REQUEST_TIMEOUT_MS` (2 s, adopted) is too short: the build gives up on an anchor the runtime would still make |
| 8 | *(after WP-17b)* Drift. With the anchor from step 7, stay still for 60 s, then walk step 4's route and read the anchor at each return. Tape a mark E 9 m from A and tap it, and a mark D within 8 m, for probe lines | The `anchors` entry's `driftM` and `driftDeg` at 60 s, at each return and at 10 min, and at each return how far the landmark's decal sits from the tape on A (by rule); the probe's `line.px` and `line.pz` at E and at D against the tape | `driftM` within 0.10 m and `driftDeg` within 2° at 10 min (the drift flag WP-17b adopts). E against D: record only; the 8 m guidance is Google's, and this is its first check here |
| 9 | *(after WP-17b)* Loss with an anchor live: repeat step 3's losses (the phone's covers, the headset's time off) | Whether the anchor came back, as the same entry or a new one, how many seconds after the loss ended, how long its pose was null, and `driftM` on return | `driftM` within 0.10 m on return (adopted). The longest return time is recorded and sets how many seconds the build waits before it treats a missing anchor as gone. One that never comes back is a finding: the app re-places |
| 10 | *(after WP-17b)* Many anchors, made with the kit's switch: one short scan each with 1, 5, 20 and 50 anchors | The time between frames in each scan's `frameEpochs.motion.dtMs` histogram | Record only |
| 11 | *(Quest only, after WP-17b)* Calibrate on A and choose the build's "Remember this spot on this headset". Then, each time standing on A: (a) close the tab and open the page again, (b) restart the browser, (c) reboot the headset, (d) redo Space Setup. After each, start a return visit and let the build restore; then recenter once more and read it again | For each: restored or not, the error name if not (the kit logs it), the time to restore, and how far from A the restored ghost sits, from three start poses, and again after the recenter | Restores after (a) and (b) with the ghost within 0.10 m of A from every start pose (adopted). A refusal (`InvalidStateError`) means "re-place": write down which of (a) to (d) caused it |
| 12 | *(Quest only, after WP-17b)* Cap. Calibrate a new scratch Place and choose "Remember this spot on this headset" again, and again, until the build stops you or the browser refuses; repeat from the same page on a second origin (another port or host); delete one and add another; clear the site's history; try a private window | How many were kept before the first refusal, and whether it was the build's (`store-full`, which it answers at 5 without asking the browser) or the browser's (`runtime-refused`, with its error name from the kit); whether the second origin shares the count; whether a delete frees a slot; what clearing the history and a private window leave | Five kept from one origin and no refusal by the browser: `MAX_PERSISTENT_ANCHORS` (5) stays. A refusal by the browser before 5 is the evidence for a lower cap, and is the only one: set it to the count. The build never asks the browser for a sixth from one origin, so 6 and 8 are not reached from this page |
| 13 | *(Quest only, after WP-17b)* A second headset: open the page on it and let the build restore what the first one remembered | Whether anything restores | Nothing restores: no handle is synced by this app. Record it if something does |

If the page's overlay cannot be seen inside the headset's session (that the Quest Browser draws it
there is not confirmed), write that down: on the headset every `Δ` reading is then missing, steps 7
to 13 cannot be done (they need the page's buttons), and the lines of steps 2 to 5 are all there is.
The table, with Procedures 2 and 3 run on the same phone through `webxr.html` and through
`?ar=8thwall`, is the measurement behind owner decision D11: Android Chrome now starts on WebXR where
it has it, and a bad result here would be a reason to change that back. A fail in step 3 says
what the one-scan-one-frame rule cannot see on that runtime, not that the runtime is broken.

#### Results — Procedure 6

| Device | OS, browser, ARCore | Step | What you saw | Pass or fail |
|---|---|---|---|---|
| | | 1 | | |
| | | 2 | | |
| | | 3 | (see the table below) | |
| | | 4 | | |
| | | 5 | | |
| | | 6 | | |
| | | 7 to 10 | | |
| | | 11 to 13 | | |

Step 3, one row for each loss:

| Loss | `Δ` before | `Δ` after | Change (cm, °) | Lines, in order | Pass or fail |
|---|---|---|---|---|---|
| Cover 3 s | | | | | |
| Cover 3 s | | | | | |
| Cover 10 s | | | | | |
| Cover 10 s | | | | | |
| Cover 30 s | | | | | |
| Cover 30 s | | | | | |
| Other app 10 s | | | | | |
| Headset off 10 s | | | | | |
| Headset off until it sleeps | | | | | |

### Procedure 8 — reading a printed marker (DX8)

*Can a phone read a printed marker well enough, and rarely enough wrongly, to place a Place's frame on it?* The marker
reader (`src/ar/fiducial/`, fed by the camera frames `ARProvider.onCameraFrame` hands it) is built, and has been tested on
synthetic frames only: nothing has measured it on a phone. Every limit it applies is **adopted, not measured** (ADR 0005
rule 5): the tag 40 px across for a pose and 24 px for an identity alone, 12 frames over 1 s, the camera moved 0.2 m or
turned 15°, the frames' heading agreeing to 1° (and the whole orientation to 3°), a tag seen no more than 70° off its
face and between 0.3 m and 10 m away, a scale check at 3%, 8 frames a second, and a lag of one frame between the pixels
and the pose. This procedure measures what those assume. No constant changes until it has: a number that looks wrong is a finding to
send, not a reason to retune. What it cannot yet measure is at the end.

**Which runtimes.** The reader needs the camera's pixels. The 8th Wall path (iPhone Safari, or `?ar=8thwall` on Android Chrome) hands the page
one frame per engine tick. A WebXR session granted `camera-access` hands it the session's own camera picture; one without
it hands none, and there the kit writes one line of each kind it was asked for, with `un` `webxr-no-camera-access`,
and those lines are the whole result for that path. Nor do the native shells (ScanAR): there the lines say `rt` `native` and `un` `no-frame-feed`. Run each once to see them; do everything else on the 8th Wall path.

#### The instruments

`?debug=tag` writes one **`[tag]` line a second** (of the camera's own clock) saying what the reader saw and what reading cost,
and a **`[tagcam]` line** saying which camera and canvas it was (at the first frame, every 30 s, and when the sizes or the fit change).
`?debug=tagneg` writes a **`[tagneg]` line every 30 s** of counts for the false-accept gate. All are tokens of the usual
`?debug=` list: `remote` carries them off the phone to `npm run logs:watch`, as it does the probe line, and they go together.
Neither changes what the scanner does. **No image leaves the phone and nothing is stored**: a line is numbers and short
words, and the code that makes them keeps no frame, corner or crop, in either mode and however long the walk
(`tests/unit/node/fiducial_tag_debug.test.ts` holds that, by counting what a collection of garbage leaves reachable).
A line crosses the relay whole: the relay cuts a message at 880 characters, which would leave invalid JSON, so every column is bounded
(a number beyond its column's range is `null`, never a clipped figure that reads as a measurement, and a word is cut at its column's length), and
a test holds the longest line the bounds allow under that cap. **One run follows another**: when the reader's session ends (`done`,
`failed` or `timed-out`) the next line says so (`ph`, and `ver` and `q`: it is the line written when its second is up), and the lines after it are about a new session, so
a phone held at one mark and walked to the next on the same page load reads the next mark.

```bash
npm run qr -- "?debug=remote,tag&tagsize=200&tagheight=1.2"     # the reading runs
npm run qr -- "?debug=remote,tagneg"                            # the false-accept run
npm run qr -- "?debug=remote,tag&tagsize=200&tagheight=1.2&tagrate=10"   # the five-minute run
```

Page parameters, all optional and checked; one that is present and wrong writes a single `[tag]` line saying which, and
starts nothing:

| Parameter | What it is | Default |
|---|---|---|
| `tagsize` | The printed edge of the black square, in millimetres, 40 to 600. Use what a ruler says on the sheet, not what the file says | 200 |
| `tagfamily` | `cscan-6x6-v1` or `cscan-5x5-v1` | `cscan-6x6-v1` (`DEFAULT_TAG_FAMILY_NAME`, `src/ar/fiducial/families.ts`) |
| `taglag` | How many frames the pixels are taken to trail the pose, 0 to 8 | 1 (`DEFAULT_PIXEL_LAG_FRAMES`, adopted) |
| `tagrate` | Frames a second asked of the camera feed, 1 to 30 | 8 (`DEFAULT_TAG_MAX_HZ`, adopted) |
| `tagid` | Read only this tag, with no bit errors allowed: the way the scanner reads a Place's registered tag | any id of the family, one bit error allowed |
| `tagheight` | The tag centre's height above the floor, in metres, 0 to 4, so that a frame can be placed without a fitted floor | none |

**Collect it.** From the repo root on the box that serves the app (or where `SCANS_DIR` points), this prints, for each
`[tag]` line, the phone's own time, the address the server saw, and the line, with `GAP` in front of a line whose predecessor
from the same phone is missing. Give it `'[tagneg] '` for the other line. The notes under *The probe line* about gaps, the
relay's 50 messages and the five seconds to wait before closing the tab apply unchanged: a missing line is a missing
measurement, so run that again.

```bash
node -e 'const pre = process.argv[1]; const last = {}; for (const l of require("fs").readFileSync("scans/client-logs.jsonl","utf8").split("\n")) { try { const e = JSON.parse(l); if (!e.msg.startsWith(pre)) continue; const p = JSON.parse(e.msg.slice(pre.length)); const who = e.ip + " " + e.ua; const gap = p.n > 1 && last[who] !== p.n - 1 ? "GAP " : ""; last[who] = p.n; console.log(new Date(e.ts).toISOString(), e.ip, gap + JSON.stringify(p)) } catch {} }' '[tag] '
```

#### The `[tag]` line

```
[tag] {"v":1,"n":12,"rt":"8thwall","mode":"worker","fb":null,"un":null,"fr":8,"hit":8,"drop":0,"id":7,"side":61.3,"amb":1.8,"vang":38.2,"rng":2.41,"rms":0.31,"spd":4.2,"roi":0.88,"tCopy":0.62,"tRound":19.4,"tDet":11.8,"tWorker":12.6,"tPose":0.4,"tLuma":1.1,"tPyr":0.9,"tQuad":3.2,"tRefine":1.8,"tDecode":4.3,"fuseN":18,"fuseSpreadM":0.0123,"fuseRotDeg":0.84,"fuseHeadDeg":0.31,"fuseRms":0.29,"upm":1.0212,"upmBase":0.62,"lagRms0":0.74,"lagRms1":0.31,"lagRms2":0.69,"lagSpread0":0.0141,"lagSpread1":0.0123,"lagSpread2":0.0138,"lagBest":1,"lagTurn":24.6,"ph":"collecting","pr":0.67,"hint":"reading","ver":null,"q":null}
```

That line is an invented example of the shape, not a measurement. The code is `src/ar/fiducial/tag-debug.ts`, and a
test (`tests/unit/node/fiducial_device_doc.test.ts`) keeps the table below equal to the keys it writes. A field that is not
available is `null`, never zero. The medians are over the frames read since the last line, so one slow frame does not move
them.

| Field | Unit | What it is |
|---|---|---|
| `v` | | Line format. Always 1. |
| `n` | | Which `[tag]` line this is since the page loaded. A gap in the numbers is a line that is missing. |
| `rt` | | The AR runtime, as the probe line's `rt` names it: `8thwall`, `webxr` or `native` (a ScanAR shell). |
| `mode` | | Where frames are read: `worker` (a Web Worker) or `main-thread` (the fallback). `null` when nothing started. |
| `fb` | | Why the worker was given up for the main thread, when it was: `no-worker`, `worker-error`, `transfer-failed`, `init-failed` or `stalled`. `null` when it was not. |
| `un` | | Why no frame is read at all: `webxr-no-camera-access`, `no-frame-feed` or `cover-fit` (the view crops the camera). `null` when frames are read. |
| `fr` | | Frames read since the last line. |
| `hit` | | Of those, frames in which a tag was found (with `tagid`, only that tag counts). `hit / fr` is the detection rate. |
| `drop` | | Frames not read since the last line: the reader was still busy with the one before, or they came faster than the main thread takes them. |
| `id` | | The id of the tag found in the latest frame that found one. |
| `side` | px | Median, over the frames with a tag, of the mean side of its quad. |
| `amb` | | Median ambiguity ratio, at most 10: the worse of the two mirror solutions' reprojection error over the better's. Near 1, one frame cannot tell them apart. |
| `vang` | deg | Median angle between the tag's normal and the line to the camera: 0 is face-on. |
| `rng` | m | Median distance from the camera to the tag's centre, from the printed size (`tagsize`) and the intrinsics. |
| `rms` | px | Median reprojection error of the best pose. |
| `spd` | deg/s | Median angular speed of the camera. |
| `roi` | 0 to 1 | The share of frames read in the window round the last find, not the whole frame. |
| `tCopy` | ms | Mean time the feed took to copy a frame's pixels, since the page loaded. |
| `tRound` | ms | Median time from a frame being handed to the reader to its answer: how much older the pose has got by then. |
| `tDet` | ms | Median time in the detector. |
| `tWorker` | ms | Median time the worker took in all: the detector, and getting the frame in and the answer out. |
| `tPose` | ms | Median time the page took to hand an answer to the session. |
| `tLuma`, `tPyr`, `tQuad`, `tRefine`, `tDecode` | ms | Median time of the detector's own stages: grey conversion, the pyramid, finding quads, refining their edges, reading and matching them. |
| `fuseN` | | Frames in the kit's rolling fusion: the latest 40 with the tag 40 px across or more, with the pose gates off. |
| `fuseSpreadM` | m | The fused tag position's robust scatter over those frames. |
| `fuseRotDeg` | deg | The fused orientation's, the whole rotation: tilt and spin as well as heading. |
| `fuseHeadDeg` | deg | The fused **heading's**: the bearing of the axis the Place frame is built on (a wall tag's normal, a flat tag's printed up), the one rotation a tag fixes for the frame. `null` when the tag reads as neither upright nor flat. It is what the 1° gate judges. |
| `fuseRms` | px | The fusion's median reprojection error. |
| `upm` | | How many session units make a metre, as the printed size implies it, from the frames in the fusion. `null` until the camera has travelled 0.3 m across them (`MIN_SCALE_BASELINE_M`, adopted). About 1 where the unit is a metre. |
| `upmBase` | m | The camera travel `upm` rests on. |
| `lagRms0`, `lagRms1`, `lagRms2` | px | The lag fit: the median reprojection error when the pixels are paired with the pose of the same frame, of one frame older and of two. |
| `lagSpread0`, `lagSpread1`, `lagSpread2` | m | The fused tag position's scatter at each of those lags. |
| `lagBest` | | The lag with the smallest `lagRms0` to `lagRms2`: the fit's answer. `null` until it has 8 frames. |
| `lagTurn` | deg | The largest turn between any two camera orientations in the frames of the fit. A fit means something only when this is not near zero, and only while the camera's speed changes (see Part D). |
| `ph` | | The session's phase: `searching`, `collecting`, `done`, `failed` or `timed-out`. A session that ended is said in the next line written, and the lines after it are a new session's. |
| `pr` | 0 to 1 | Its progress. |
| `hint` | | The live hint code the session would show: `no-tag`, `move-closer`, `keep-uncovered`, `too-fast`, `ambiguous-view`, `sweep`, `move-for-scale`, `spread`, `steep-view`, `range`, `poor-fit`, `reading`, `bad-intrinsics`, `frame-shifted`, `other-tag`, `tilted`, `mount-mismatch`, `bad-height` or `need-floor`. |
| `ver`, `q` | | When the session is done: its verdict (`verified` or `provisional`) and the quality of the read (`good`, `fair` or `poor`). |

#### The `[tagcam]` line

```
[tagcam] {"v":1,"n":1,"rt":"8thwall","un":null,"p0":1.7578,"p5":2.3438,"p8":0,"p9":0,"cols":640,"rows":480,"cw":640,"ch":480,"fit":"contain","held":0,"unp":1}
```

An invented example, not a measurement. It says which camera and which canvas the `[tag]` lines were made through, and how often the feed could not
deliver a frame (counts since the page loaded), so it is written once, when the first frame is read, then every 30 s, and when the pixel array, the canvas or the fit
changes (not oftener than once a second). It is also what a view the reader
refuses looks like: a page loaded with `?camerafit=cover` writes one `[tag]` line, one `[tagcam]` line and nothing more, with `un` `cover-fit` and the view that was refused.

| Field | Unit | What it is |
|---|---|---|
| `v`, `n`, `rt` | | As in the `[tag]` line. |
| `un` | | Why no frame is read at all, as in the `[tag]` line: `webxr-no-camera-access`, `no-frame-feed` or `cover-fit`. `null` when frames are read. |
| `p0`, `p5`, `p8`, `p9` | | Entries 0, 5, 8 and 9 of the projection matrix the engine published for the frame (column-major, as in three.js): the two focal terms and the two principal-point offsets of the clip square. |
| `cols`, `rows` | px | The camera pixel array the frames came with. |
| `cw`, `ch` | px | The canvas the page draws the camera in. |
| `fit` | | How the canvas shows the camera: `contain` (all of it) or `cover` (cropped: the reader refuses it, and `un` says `cover-fit`). |
| `held` | | Ticks the feed did not deliver because the runtime held its pose over (it had none for that tick), since the page loaded. The feed forgets the poses before such a tick, so the frames that follow wait `taglag` ticks for the history to fill: if `held` is large against the frames read (`fr` over the run), pairing with a lagged pose is being starved. |
| `unp` | | Due ticks the feed could not pair with a pose `taglag` ticks back, for want of that much history, since the page loaded. A few at the start and a few after each `held` tick are expected. |

#### The `[tagneg]` line

```
[tagneg] {"v":1,"n":4,"rt":"8thwall","mode":"worker","fb":null,"un":null,"s":120,"frames":1190,"cand":41872,"groups":30211,"attempts":9640,"reach":2108,"det":0,"capped":0,"maxCand":212,"rejOff":0,"rejContrast":3012,"rejBorder":4520,"rejQuiet":0,"rejMatch":2108,"rejIds":0,"drop":14,"cols":640,"rows":480}
```

Another invented example, not a measurement. Every number in it is a **count since the page loaded**, so the last line of
a run is the run, and a lost line costs nothing but its own moment.

| Field | Unit | What it is |
|---|---|---|
| `v`, `n`, `rt`, `mode`, `fb`, `un` | | As in the `[tag]` line. |
| `s` | s | Seconds of the camera's clock since the first frame counted. |
| `frames` | | Frames read. |
| `cand` | | Quads the geometry stage found, in all frames (`DetectorStats.candidates`): the number the false-accept gate counts. |
| `groups` | | Of those, groups at one place and size. |
| `attempts` | | Quads decoded (`DetectorStats.decodeAttempts`). Fewer than `cand`: the decode budget is 64 a frame, and quads in one group are tried until one reads. |
| `reach` | | Decoded quads that got as far as the dictionary: `attempts` less those refused earlier for being off the frame, low contrast, a bad border or a noisy margin. |
| `det` | | Tags reported. On a walk with no tag in view, every one is a false accept. |
| `capped` | | Frames on which the decode budget ran out with quads unread. |
| `maxCand` | | The most quads one frame had. |
| `rejOff`, `rejContrast`, `rejBorder`, `rejQuiet`, `rejMatch`, `rejIds` | | Quads refused at each check: the sampled grid fell off the frame, the contrast was too low, the border was not black, the margin was not white, no code matched, or the code was another id than `tagid`. |
| `drop` | | Frames not read, as in the `[tag]` line, since the page loaded. |
| `cols`, `rows` | px | The camera pixel array. |

#### Print and set up

Print three sheets, one Place, three ids, **at 100% (actual size), never fit to page**, on a hard flat board: a curled
sheet moves the corners. The sheet says what it is; measure its 100 mm bar with a ruler, and if the bar is not 100 mm, the black
square is the bar's length over 100 times the size on the sheet: give *that* to the kit as `tagsize`.

```bash
npm run print:fiducial -- --id 3 --size-mm 160 --place-id dx8 --mount wall --mount-height-mm 1200 --out dx8-160.svg
npm run print:fiducial -- --id 4 --size-mm 200 --place-id dx8 --mount wall --mount-height-mm 1200 --out dx8-200.svg
npm run print:fiducial -- --id 5 --size-mm 230 --place-id dx8 --mount wall --mount-height-mm 1200 --out dx8-230.svg
npm run print:fiducial -- --id 6 --size-mm 200 --place-id dx8 --mount horizontal --mount-height-mm 750 --out dx8-200-flat.svg
```

The 160 and 200 mm sheets print on A3 and the 230 mm one on A2 (an A4 sheet holds a tag up to 144 mm: the
generator picks the smallest page that fits). The fourth lies on a table 0.75 m high. Fix one wall sheet at a time to a wall with the **centre of the black square 1.2 m above the floor**, with its edges straight and
the wall around it plain (a marker in a busy scene is a harder read, and that is a different experiment).

**Stand-on marks.** The wall's line on the floor, a mark at the point directly below the tag's centre (the *foot*), and for each run a
mark at *d* out from the wall and *s* along it from the foot, so that you are *R* from the foot with the tag *θ* off straight
ahead. (The tag is at 1.2 m and a phone at about 1.3 m: the line of sight is under 1% longer than *R* at every mark.) Mark them
with tape once and measure them with the tape, not by eye.

| Mark | Range *R* | View angle *θ* | Out from the wall *d* = *R* cos *θ* | Along the wall *s* = *R* sin *θ* |
|---|---|---|---|---|
| P1 | 1 m | 40° | 0.77 m | 0.64 m |
| P2 | 2 m | 40° | 1.53 m | 1.29 m |
| P3 | 3 m | 40° | 2.30 m | 1.93 m |
| P5 | 5 m | 40° | 3.83 m | 3.21 m |
| P3a | 3 m | 10° | 2.95 m | 0.52 m |
| P3b | 3 m | 60° | 1.50 m | 2.60 m |

**Devices.** Three phones: the oldest iPhone you have, the oldest Android phone, and one of each current kind, all on the
8th Wall path (see *Devices* below for the fleet), each from a fresh page load.

#### Part A — range, size and angle

Hold the phone at about 1.3 m, the tag in the middle of the view and the phone still, for **4 s** at each run, and use the
middle two lines. Do the runs in the table on each phone; the 200 mm sheet is the base case (P3, 40°). `tagsize` belongs to the
sheet: load the page again with the size of the sheet you are about to read (the `id` column says which one was in view: 3, 4, 5 or 6).

| Run | Sheet | Mark | Notes |
|---|---|---|---|
| A1 to A4 | 200 mm, wall | P1, P2, P3, P5 | range |
| A5, A6 | 200 mm, wall | P3a, P3b | angle (A3 is the 40° one) |
| A7, A8 | 160 mm, wall | P3, P5 | size |
| A9, A10 | 230 mm, wall | P3, P5 | size |
| A11 to A13 | 200 mm, **horizontal** (id 6), on a table 0.75 m high (`tagheight=0.75`) | 1, 2 and 3 m from the table's edge, on the floor | a flat tag seen from a standing phone is seen at 60° to 80° (`vang`): the finding is how far out it reads at all (beyond 70° the reader uses no frame, and `hint` says `steep-view`) |

From the two lines of a run: `hit` over `fr` (the detection rate over both), `side`, `vang`, `rng` against the tape range,
`amb`, `rms`, `fuseSpreadM`, `fuseHeadDeg` and `fuseRotDeg`, `ph` and `hint`. Write the tape range and the sheet beside them. A run starts at its own
session (the line of a session that ended is the last of its run), so the `ph` and `hint` of a run are that run's.

#### Results — Procedure 8, Part A

| Phone | Run | Tape range (m) | Detection rate | `side` | `vang` | `rng` | `amb` | `rms` | `fuseSpreadM` | `fuseHeadDeg` | `fuseRotDeg` | `hint` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| | A1 | | | | | | | | | | | |
| | A2 | | | | | | | | | | | |

(Copy the row for each run on each phone.)

**Decision.** From the plan, adopted and not measured: the in-house detector ships if the **detection rate at P3 is 90% or
more on every one of the three phones**. Below that on any phone, the contingency (a self-built AprilTag behind the same
`TagDetector` seam) is back on the table: send the table and ask. The rest are things to record: the tag side the detection
rate falls off at (24 px is the identity limit, 40 px the pose limit; at a focal length of 720 px a 200 mm tag is 40 px across at 3.6 m face-on, and at
3.2 m seen 40° to the side, because the side that turns away shortens), and `rng` against the tape, which Part E reads as a factor.
The base case P3 (3 m, 40°) is 42 px across at a focal length of 720 px, and 40 px at 679 px: on a phone whose focal length is under about 680 px
(`fx` in Part E) P3 is below the pose limit, and `hint` says `move-closer`. Read `side` before judging the scatter there.

#### Part B — what reading costs, on the oldest phones

From any run's lines, on the oldest iPhone and the oldest Android phone: the medians of `tCopy`, `tRound`, `tDet`, `tWorker`,
`tPose`, `tLuma`, `tPyr`, `tQuad`, `tRefine` and `tDecode`, with `mode` (and `fb` if it is not `null`), `roi`, and `drop`. These
are the numbers `DEFAULT_TAG_MAX_HZ` (8) and the search window (`src/ar/fiducial/tag-runner.ts`) are to be set from. The plan sets no limit,
so none is judged here: record them and ask.

**The five-minute run.** On each of those two phones, from full charge or the same battery level, with the page open for the run
and `tagrate=10`: hold the phone at P2 and move it slowly about, the tag in view, for **300 s**. Write the battery level and
whether the phone is warm before and after, and from the lines the median `tDet`, `tRound` and `drop` over the first 60 lines against the last
60. A `tDet` that climbs over the five minutes is the phone slowing itself down; a `drop` over a fifth of `fr` is a phone that cannot take 10 a second.

#### Part C — pose scatter against range

From Part A, `fuseSpreadM`, `fuseHeadDeg` and `fuseRotDeg` against the tape range, per phone, for the 200 mm sheet at 40°, and the same for the 160 and
230 mm sheets at P3 and P5. `fuseHeadDeg` is the one the 1° gate judges (the heading is the only angle the frame takes from the tag); `fuseRotDeg` includes the
tilt, which the frame does not use (in synthetic frames, with 0.3 px of corner noise on a 20 cm tag at 2 to 3 m, the whole orientation scatters about
1.5 times the heading for a wall tag and 2.5 to 5 times for a flat one; that is a simulation, and these columns are what measures it). They are the scatter of the tag's own pose in one session, the input to the plan's question about
the frame the tag defines at a probe 5 m away, which this kit cannot answer (see the end).

#### Part D — the lag between pixels and pose

Which of the engine's poses goes with the pixels of a frame is a hypothesis (`pose-history.ts`: the pixels of a frame trail the pose
by one frame), and `lagBest` is the instrument that fits it. It can fit only while the camera's *speed changes*: a phone held
still fits every lag alike, and so does one swept at a steady speed along a steady arc about the tag (a lag only shifts such a
path in time). So **swing the phone past the tag and back, over and over**, about once in two seconds, from P2, the tag staying in view, for 30 s, on
each phone. `lagTurn` says how far it turned (the fit's own error columns, `lagRms0` to `lagRms2`, say whether it speeded up and slowed down: they
differ between the lags only then).

Take the lines with `lagTurn` of at least 15° (adopted). **The one-frame lag stands** when `lagBest` is 1 in at least 80% of them on
every phone, and `lagRms1` is at least 0.1 px under the other two in most. If `lagBest` is 0 or 2 in most lines, change
`DEFAULT_PIXEL_LAG_FRAMES` in `src/ar/fiducial/pose-history.ts`: it is one constant, and the tests fit the lag in a world built with each lag. If the two
runtimes disagree there is no per-runtime value: send the table. `taglag` sets the lag a run's session is paired at, so that a run can be
repeated at the other lags and `fuseRotDeg` and `fuseRms` compared.

#### Part E — the camera model

For each phone from the `[tagcam]` line: `p0`, `p5`, `p8`, `p9`, `cols`, `rows`, `cw`, `ch` and `fit`. The app takes the focal lengths
as `fx` = `p0` × `cols` / 2 and `fy` = `p5` × `rows` / 2 (pixels), and the principal point as (1 − `p8`) × `cols` / 2 and
(1 + `p9`) × `rows` / 2. Check that `fx` and `fy` agree within 2% (the session refuses a frame when they do not, with the hint
`bad-intrinsics`), that `p8` and `p9` are near 0, that `cw` / `ch` match `cols` / `rows`, and that `fit` is `contain`.

**The focal factor.** Put the phone's back camera exactly **2.000 m** from the sheet along its normal (tape, from the sheet's surface
to the camera lens, the phone square to the sheet), hold still for 10 s, and take the median `rng` over those lines. The ratio
`rng` / 2.000 is how far the focal length the app derives is from the camera's: the range is proportional to it. Record it
per phone. **Between 0.97 and 1.03** (adopted) the intrinsics are the camera's; outside it, ask before trusting any range or scale taken from a tag on that phone.

#### Part F — the unit from the print

The runtime's unit is a metre only if it says so (Procedure 3 is the tape test that checks), and the printed size is a second
ruler: `upm` is what it implies. Arm `?debug=remote,probe,tag&tagsize=200` and do one run of Procedure 3 (arm R0) at the 1.3 m start height; after its
single floor tap, swing the phone past the 200 mm sheet for 10 s at P2. In that one session compare **`upm`** (the last line, with `upmBase` at
least 0.3) with the tape's units, `sepM` / 3.000 from the probe line. **They agree** when within 3% (adopted). Then the **mis-scaled prints**: print
the 200 mm sheet again at 95% and at 105% (the printer's scale setting, and measure the bars), and in one session read
the exact print and then each of those, all told `tagsize=200`: the ratio of each `upm` to the exact print's is the print's own scale (the kit
takes a smaller print for a farther one, so the metres it measures come out longer and a smaller print reads as fewer units to the metre), **about 0.95 for the 95% print and 1.05 for the
105% one**. A ratio more than 0.02 from those means the print's size cannot be read back from the frames on that phone, and a mis-scaled print would not be caught there.

#### Part G — false accepts

The reader's identity is a dictionary of 128 codes whose arithmetic (`families.ts`: 128 codes × 4 turns × 37 grids within one bit, over 2^36) says about
2.8 false accepts in 10 million quads that reach the matcher, one bit read loosely. That is a calculation. This part counts. **Walk a long way with no marker in view**: no
sheet, no QR code and no printed tag in the room or on a screen, through the places a Place's tag would not be, with `?debug=remote,tagneg`, for
as long as you can. Put the sheets away first. Then again with `&tagid=4`, the way a Place's registered tag is read (exact, that id only).
The last `[tagneg]` line of each is the run: `frames`, `cand` and `det`.

With no detections the 95% upper bound on the false-accept rate per quad is 3 / `cand` (the rule of three). **The plan's gate is a bound at or under 1 in
a million per candidate quad**, adopted, not measured: that needs `cand` of at least 3,000,000 with `det` 0, which is about 100,000 frames at the
plan's estimate of 30 quads a frame (your own lines show the real one: `cand` over `frames`). **One `det` is a failure to send**, with where it was. Count the places you walked and say so: the quads of one wall
in consecutive frames are not independent draws, so 3 / `cand` is an optimistic bound and "none in this many quads, in these rooms" is the claim.

#### Not measured here

The plan also asks for the **repeatability of the tag-defined frame over five sessions at a probe 5 m away** and the fused error there
(the plan's contingency line: more than 10 cm at the 95th percentile after the gates). They need the frame the tag defines, built by the flow stage that asks the
person to scan the marker, which is a later package. Nothing here measures them, and nothing in the app says they were.

When that stage lands, the run is this. Lay the probe mark P first: F is the floor point under the tag's centre (a plumb line), Q is
3.000 m from F along the foot of the wall, and P is where a tape from F reading 5.000 m crosses a tape from Q reading 5.831 m (the
square root of 34), on the tag's side of the wall. Define the frame from the 200 mm wall tag with the marker step, from about 2 m,
40° to the side, sweeping sideways: its origin is F and its +Z the tag's outward normal. Then walk to about 3 m from the tag on the
normal, hold the phone looking steeply down about 2 m from P, and tap the middle of P once, as in Procedure 2. Five sessions, closing
the tab between them. Write down the probe line's `px` and `pz` (the tap across and out in the frame), `rng` and `pitch` in each
session, as Procedure 2 reads them (a `pitch` above −45 means the phone was not looking steeply down: say so), and the spread of the five. Each is to be within 10 cm of P's true place, 0 m
across and 5.000 m out along the normal (adopted: the plan's 10 cm at a 5 m probe; with five sessions the p95 is the largest). P is
laid to within 2 cm sideways and 0.5 cm out with each tape read to 5 mm, and that comes out of the 10 cm.

### Procedure 9 — server registration on real scans (DX9)

*Does the server's registration say the right thing about real scans?* The `place-register` job
([`place-register.md`](../pipelines/place-register.md)) proposes a move that would line a scan
up with the Place's earlier scans, by their walls and, with `PLACE_REGISTER_SFM=1`, by their camera
photographs. Every value it holds a pair to is **adopted, not measured** (ADR 0005 rule 5): set
against synthetic rooms, where it accepted none of 480 negatives and 69.8% of the true pairs, and
where the study itself says real clouds will score lower. Only real scans of real rooms can say
whether they are right, and only enough of them can set a value.

**How many: at least 8 rooms of 3 sessions each**, which is 24 scans, **24 same-room pairs and 252
cross-room pairs**. **One scan pair is a smoke test, not data**: it shows that the pipeline runs on
real scans and tunes nothing. Zero false accepts in n independent negatives bounds the true rate
below 10% at n of 29, 5% at 59, 2% at 149 and 1% at 299 (95% confidence), and a success rate to
+-10% needs about 97 independent pairs (worst case). Three sessions of one room make only three
same-room pairs, which is why there are eight rooms; pairs that share a session are not independent,
so 252 is the most the data can show, not a guarantee.

**Capture.** Eight rooms that differ the way real ones do: at least one with a twin elsewhere in the
set (the same plan, such as two bedrooms of one house), one nearly symmetric and nearly empty, one
corridor, one cluttered. Each room three times, on different days or in different light, with some
furniture moved between visits, each visit calibrated as usual. Turn **Camera frames** on, so the
scans have photographs for the photo method to read.

**Run.** Put every scan in one scratch Place with no areas, so the job compares each scan with the
others (scans filed under another area are left out). Start the server with `PLACE_REGISTER_SFM=1`
and COLMAP installed ([`COLMAP_SETUP.md`](../operations/COLMAP_SETUP.md)); the card's **Check with
photos** asks for the photo method on a scan the wall match already proposed a move for. A job
searches at most four earlier scans (`MAX_REFERENCE_SCANS`) and reads at most eight, so a job per scan
does not make the matrix: the collector below counts the distinct pairs it finds, and says whether
that reaches 24 and 252.

**Record.** Write each scan's room in a file, `{ "<scan id>": "kitchen", ... }`, and run

```bash
node scripts/dx9-collect.ts --labels rooms.json
```

(`--json` for the rows as data, `--all` for every run of a pair and not the newest.) It reads what the
job stored and nothing else: per pair the overlap, inlier residual, score, query inliers, reference
coverage, observability, field score, peak ratio, whether it was flagged symmetric, which starting values it
missed and the time; for the photo method the photographs registered, inliers, the photographs left out of
the fit, RMS, the unit mismatch with how well the camera path fixes the size and the turn (`size +-`, `turn +- deg`:
one standard error each) and the time; how far apart the two methods put the scan, size included; the gap between the registration and the
scan's own constellation fit; and the keyframes' count and bytes. Paste the table. **Every pair, refused
or proposed, is a row: do not drop a refusal and do not average.**

For each pair the card proposed a move for, measure the truth (a floor mark both scans saw, or a
measured wall distance) and write the proposal's real error beside its row.

**Decision.** Nothing here moves a constant by itself; the owner does, with the table in hand.

- **Under 24 same-room or under 252 cross-room pairs**: a smoke test. Record it and ask; change no constant.
- **A cross-room pair that was proposed** is a false accept, the finding that matters most. Send its row, with both
  rooms' names, whatever the count.
- **With the full sample and no cross-room proposal**: the false-accept rate is below 1.2% (95% confidence, the
  most 252 pairs can show). Read the same-room refusals reason by reason before any value is loosened: a value
  is revisited with the pair's numbers, which row says which one it missed.

#### Results — Procedure 9

| | Wall match | Photo match |
|---|---|---|
| Same-room pairs searched | | |
| Same-room pairs proposed (true accepts) | | |
| Cross-room pairs searched | | |
| Cross-room pairs proposed (false accepts) | | |
| Refusals, by reason | | |
| Median and 95th percentile time per pair or run | | |
| Proposals' real error against the measured truth (median, worst) | | |
| Photo match: refused as `turn-uncertain`, and the `turn +- deg` of the proposals (median, worst) | | |

### Devices

At minimum one of each provider path — they share no tracking source:

- **8th Wall SLAM**: an iPhone or an iPad Pro (Safari)
- **WebXR**: the Galaxy Tab S9 Ultra or the Tab S8 Ultra (Chrome, needs ARCore)
- **Native ARKit and ARCore** (the Scan shells, `ScanAR`): an iPhone with ARKit, with and without LiDAR (Checklist D), and an ARCore phone or tablet with Google Play Services for AR installed (the Galaxy Tab S9 Ultra, in the Android shell)

## Remote-controlled testing (android-remote-control-mcp)

For Android devices, [android-remote-control-mcp](https://github.com/danielealbano/android-remote-control-mcp)
lets Claude Code drive Checklist B's UI steps directly — tapping **Start AR**,
granting the camera permission, hitting capture — without a human holding the
device for every run. It can't replace the physical "sweep the camera around
the room" steps, so use it for the repeatable UI/permission-flow parts and for
unattended `/smoke.html` checks, not as a full substitute for a walked run.

### One-time device setup

1. Install the `gms` build (or `foss`, on devices without Google Play
   services): `adb install -r android-remote-control-mcp-<version>-gms-release.apk`
2. **Settings → Apps → Android Remote Control MCP → ⋮ → Allow restricted
   settings**, confirm with PIN/biometric (Android 13+ blocks sideloaded apps
   from requesting Accessibility by default), then enable the **Accessibility
   Service** toggle. Nothing works without this — it's how the app reads the
   screen and injects taps.
3. In **Settings → Security**, confirm the **HTTPS** toggle is off (plain HTTP
   is the documented default, but the `edge` channel has been observed with
   it on). If it's on, Windows Node clients — including Claude Code's own
   runtime — complete the TLS handshake against the app's auto-generated
   self-signed cert and then get cleanly rejected (`self-signed certificate`)
   or reset, and the app documents no way for a client to trust or pin that
   cert. Plain HTTP avoids the whole problem.
4. Open the app's **Server** tab → **Start**. Note the bearer token under
   **Settings → Access**.

### The test fleet

Every device runs its own server with its own bearer token, reachable on the
tailnet at port 8080. There is no shared token — one per device, supplied via
the matching environment variable below.

| Tailnet host | Tailscale IP | Device | `.mcp.json` server | Token env var |
|---|---|---|---|---|
| `<tab-s8-host>` | `<tailnet IP>` | Galaxy Tab S8 Ultra (SM-X900) | `android-tab-s8-ultra` | `ANDROID_MCP_TOKEN_TAB_S8_ULTRA` |
| `<tab-s9-host>` | `<tailnet IP>` | Galaxy Tab S9 Ultra (SM-X910) | `android-tab-s9-ultra` | `ANDROID_MCP_TOKEN_TAB_S9_ULTRA` |
| `<beam-pro-1-host>` | `<tailnet IP>` | XREAL X4000 | `android-beam-pro-1` | `ANDROID_MCP_TOKEN_BEAM_PRO_1` |
| `<beam-pro-host>` | `<tailnet IP>` | XREAL X4200 | `android-beam-pro` | `ANDROID_MCP_TOKEN_BEAM_PRO` |

### Connecting Claude Code (tailnet — preferred)

`.mcp.json` names no machine: each server's `url` is a
`${ANDROID_MCP_URL_<DEVICE>}` placeholder and every token a
`${ANDROID_MCP_TOKEN_<DEVICE>}` one. Claude Code expands those placeholders from
its process environment, so each address is the `http://<host>.<tailnet>.ts.net:8080/mcp`
of the "Tailnet host" column above, set on your machine. On Windows, persist the
eight values for your user account:

```powershell
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_TAB_S8_ULTRA", "http://<tab-s8-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_TAB_S9_ULTRA", "http://<tab-s9-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_BEAM_PRO_1", "http://<beam-pro-1-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_BEAM_PRO", "http://<beam-pro-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_TAB_S8_ULTRA", "<tab-s8 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_TAB_S9_ULTRA", "<tab-s9 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_BEAM_PRO_1", "<beam-pro-1 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_BEAM_PRO", "<beam-pro token>", "User")
```

Close and reopen the terminal after setting them. A `.mcp.local.json` file is
git-ignored (safe to keep tokens in), but Claude Code does not read it at all —
the env-var placeholders above are the mechanism that works. A server whose
`ANDROID_MCP_URL_*` is unset shows as missing that variable and does not
connect; the others are unaffected.

### The scripted path

`scripts/android-mcp.sh` does all of the below, and diagnoses it when it does
not work:

```bash
scripts/android-mcp.sh check     # probe every device: token, tailnet, MCP handshake
scripts/android-mcp.sh persist   # write the tokens into your shell profile, idempotently
scripts/android-mcp.sh launch    # or: exec `claude` with them loaded, without persisting
```

It reads tokens from the environment first, falling back to a gitignored `.env`
(the variable names are in `.env.example`). Two behaviours worth knowing:

- **`check` prefers the environment; `persist`/`launch`/`env` prefer `.env`.**
  `check` reports what Claude Code is *actually* using, while the other three
  build a new environment from the file you just edited. Preferring the shell
  there would re-persist a stale token over the corrected one.
- **`check` flags the case where they disagree.** A rotated token written to
  `.env` while the old value is still exported looks fine from either source
  alone — the shell silently wins, and the device keeps returning 401. That
  comparison is the only thing that reveals it.

`check` reads a 503 as a pass: the app caps concurrent MCP sessions, so
"Too many active sessions" means the token was accepted and the server is
healthy — usually your own Claude Code session already holding the connection.

For a temporary Bash session, export only the devices you need, each with its address and its token:

```bash
export ANDROID_MCP_URL_TAB_S8_ULTRA=http://<tab-s8-host>.<tailnet>.ts.net:8080/mcp
export ANDROID_MCP_URL_TAB_S9_ULTRA=http://<tab-s9-host>.<tailnet>.ts.net:8080/mcp
export ANDROID_MCP_URL_BEAM_PRO_1=http://<beam-pro-1-host>.<tailnet>.ts.net:8080/mcp
export ANDROID_MCP_URL_BEAM_PRO=http://<beam-pro-host>.<tailnet>.ts.net:8080/mcp
export ANDROID_MCP_TOKEN_TAB_S8_ULTRA=<token from that device's Settings → Access>
export ANDROID_MCP_TOKEN_TAB_S9_ULTRA=<token from that device's Settings → Access>
export ANDROID_MCP_TOKEN_BEAM_PRO_1=<token from that device's Settings → Access>
export ANDROID_MCP_TOKEN_BEAM_PRO=<token from that device's Settings → Access>
```

Export only the devices you actually need — a server whose variable is unset
simply fails to authenticate, it does not break the others.

Either way the tokens are read when the session starts, so a value supplied
mid-session does not take effect until Claude Code is restarted. **Never
hardcode them into `.mcp.json` itself** — that file is tracked, and a token
granting tap and screen-read control of a device is permanent once committed.

With the environment variables set, start Claude Code from the repository root
and accept the workspace trust prompt. Approve the project MCP servers when
Claude Code asks; otherwise `claude mcp list` can show them as pending or omit
them from the active session even though the JSON is valid. If the choices are
stale, run `claude mcp reset-project-choices`, restart Claude Code in this
repository, and approve the servers again. `claude_desktop_config.json` is for
Claude Desktop and does not replace this project-level Claude Code setup.

**The server must be bound to `0.0.0.0`, not `127.0.0.1`, or the tailnet address
refuses connections.** Set this in **Settings → General**. This is a deliberate
exposure tradeoff: on the tailnet, any peer can drive the device with just the
bearer token. See "Security notes" below.

### Connecting over adb (fallback, USB only)

Useful when a device isn't on the tailnet, or when you don't want to widen its
bind address. Forward a free host port to the device's 8080 — one host port per
device, since several devices cannot share one:

```bash
adb -s <serial> forward tcp:8081 tcp:8080
```

The tracked `.mcp.json` takes that server's address from
`ANDROID_MCP_URL_TAB_S9_ULTRA`, so the forward alone is not enough — point the
variable at the forward for this machine:

```bash
export ANDROID_MCP_URL_TAB_S9_ULTRA=http://127.0.0.1:8081/mcp
```

Restart Claude Code afterward — MCP config is read at session start. Set the
variable back to the tailnet address to return to the tailnet path.

Use the literal `127.0.0.1`, not `localhost`, and choose the host port
deliberately rather than defaulting to 8080. On a machine that also runs Docker
Desktop and/or WSL, `:8080` is frequently already taken on
`0.0.0.0`/`[::]`/`[::1]` — verified here, Docker Desktop held `0.0.0.0:8080`
and `[::]:8080` while wslrelay held `[::1]:8080`, which is why the example
forwards to 8081 instead. An IPv6-first resolver will happily route `localhost`
to that unrelated service instead of the adb forward, which only binds
`127.0.0.1` (IPv4). If a forward seems to hang or reset, run
`netstat -ano | findstr :<host-port>` and check which PID actually owns
`127.0.0.1:<host-port>` before assuming the phone is the problem.

### Diagnosing "connection refused"

Work down this list — the layers fail differently and the symptoms overlap.

**1. Is the host reachable at all?** `tailscale ping <host>`.

- *A pong, but the port still refuses* — the network is fine and the app is the
  problem. Skip to step 3.
- *No reply at all* — the device is not on the tailnet, and no amount of
  app-side debugging will help. `tailscale status` showing `offline, last seen
  <N>h ago` together with `tx <n> rx 0` means you are transmitting into a void.
  **A device can be awake, on Wi-Fi, and serving MCP perfectly while being
  completely absent from the tailnet** — observed on the tab-s8-ultra, which
  answered 200 with all 57 tools on its LAN address while its tailnet name was
  unreachable. Go to step 2.

**2. Is Tailscale actually running on the device?** Installed is not the same as
connected — the Android client is an app that has to be launched, and it does
not reliably survive the device sleeping. With the device on USB:

```bash
adb -s <serial> shell "pidof com.tailscale.ipn || echo NOT RUNNING"
```

```bash
adb -s <serial> shell "ip -4 addr show | grep -A1 tun"
```

No pid, or no `100.x` address on a `tun` interface, means the VPN is down. Open
the Tailscale app on the device and turn it on — that needs Android's
VPN-consent dialog and possibly a re-login, so it cannot be driven over adb.

To prove the app itself is healthy while the tunnel is down, probe the device's
LAN address directly. A 200 there isolates the fault to Tailscale:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://<lan-ip>:8080/mcp -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"cc","version":"1"}}}'
```

**3. Is the server actually listening?** Check the socket *state*, not just the
address:

```bash
adb -s <serial> shell "cat /proc/net/tcp6 | awk '\$2 ~ /:1F90/ {print \$2, \$4}'"
```

`1F90` is port 8080 hex; state `0A` is LISTEN. **Anything else is not a
listener** — `06` is TIME_WAIT, and stale TIME_WAIT rows from earlier
connections look identical in the address column. Grepping the address alone
will tell you the server is bound to loopback when in fact it is not running at
all. Address `00000000...0000` is the `0.0.0.0` wildcard;
`0000...FFFF00000100007F` is `::ffff:127.0.0.1`.

**4. Is it bound to loopback?** Then only on-device clients reach it. Change the
bind in **Settings → General**.

### Tunnels (Cloudflare / ngrok) — read before trusting one

The app has a **Settings → Tunnel** page with an **Enable Remote Access**
toggle; `cloudflared` is bundled inside the app itself (`libcloudflared.so`,
spawned as a child of the app process), not installed separately. Three
non-obvious behaviors, all observed:

- **A dead tunnel URL does not mean the tunnel is off.** In Cloudflare "Free /
  Random temporary URL" mode, every reconnect mints a *brand-new* hostname. An
  old URL returning 530/1033 while a fresh one silently serves traffic is the
  normal state, not an anomaly. Check the app's **Public URL** row or the
  `libcloudflared.so` process — never a URL you saved earlier.
- **The Enable Remote Access toggle is inert while the server is running.** It
  reports `clickable` but not `enabled`, so both accessibility clicks and
  coordinate taps are silently no-ops. Stop the MCP server first, flip the
  toggle, then start the server again. Confirm with the node attribute, not the
  pixels — the switch renders almost identically on and off in dark mode:

  ```bash
  adb -s <serial> shell "uiautomator dump /sdcard/ui.xml >/dev/null; cat /sdcard/ui.xml" | tr '<' '
' | grep 'checkable="true"'
  ```

- **Stopping the MCP server kills the tunnel** (cloudflared is its child), but
  starting the server respawns it unless the toggle was turned off in between.
  `adb shell kill <cloudflared-pid>` fails with "Operation not permitted" — it
  runs as the app's UID, not shell's.

A `trycloudflare` quick tunnel is reachable by **anyone on the internet** with
the URL; the bearer token is the only control. Prefer the tailnet.

### Driving a device / taking screenshots

- `android_open_uri` opens a URL via `ACTION_VIEW`. It routes to the installed
  app when one claims the domain (reddit.com opens the Reddit app, not Chrome).
- `android_get_screen_state` with `include_screenshot=true` returns a JPEG with
  the accessibility node tree **drawn over it** in red. It is a debug aid, not a
  clean screenshot. For a real one use `adb exec-out screencap -p > out.png`,
  which needs USB.
- **An all-black screencap almost always means the screen is off, not a capture
  failure.** Check `dumpsys display | grep committedState` and wake with
  `input keyevent KEYCODE_WAKEUP`. Some devices (the XREAL X4000) re-sleep
  within seconds, so chain wake, swipe, and capture in one `adb shell`
  invocation rather than as separate commands.
- A device with a set lock screen (`locksettings get-disabled` → `false`,
  `dumpsys trust` → `deviceLocked=1`) cannot be driven past the keyguard
  without its PIN. Leave those devices unlocked before an unattended run.

### Security notes (from upstream)

- Upstream default bind is `127.0.0.1`. Widening it to `0.0.0.0` for tailnet
  access means any tailnet peer can read the screen and inject taps, with only
  the bearer token in the way. Do it deliberately, not by habit.
- The server is fully open to anyone who can reach it if both bearer-token and
  OAuth auth are disabled — don't disable both.
- Rotate a token that has been pasted into chat, a ticket, or a log.
- Stop the server (and any tunnel) when you're done testing.

## Triage

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Certificate warning on device | Cert missing/expired or hostname mismatch | `tailscale cert <host>` in the repo root, then `systemctl --user restart cscan-web`. On a Mac: `launchctl kickstart gui/$(id -u)/com.companionintelligence.cscan-cert` renews it into the repo root (`~/Library/Logs/cscan/cert.log` says what it did), and a running cscan-web serves it without a restart; if the warning stays, `launchctl kickstart -k gui/$(id -u)/com.companionintelligence.cscan-web` |
| Page loads over `http://` or "HTTPS required" banner | Opened via IP or wrong scheme | Use the `https://<host>.ts.net:5173` URL (npm run qr) |
| `Can't reach <server>` toast during a walk, with "Check Tailscale is on" for a tailnet address that gave no answer at all and "Check that it's running" for any other or when a proxy in front of it answered 502 (`tests/unit/node/server_not_answering.test.ts`); the Sending pill reads Not sending | VPN off on the phone, or cscan-server down | Tailscale app → VPN on; `systemctl --user status cscan-server`, or on a Mac `launchctl print gui/$(id -u)/com.companionintelligence.cscan-server \| grep -E 'state\|last exit'` and `~/Library/Logs/cscan/server.log` |
| `<server> asks you to sign in again` toast during a walk in an app (`tests/mock-walk-hub-login.spec.ts`) | The sign-in at a login in front of the server has ended, such as a Companion Hub's ([COMPANION_HUB.md](../operations/COMPANION_HUB.md)) | Finish the walk. The scan waits on the phone. Then choose **Sign in** on Home |
| "Model warming up — retry in a few seconds" | First inference after idle loads weights into VRAM | Retry; check `journalctl -u ollama -f` |
| Detections very slow (>30 s) or 504 | Model too large / running on CPU | `ollama ps` should show 100% GPU; install/re-pick via `npm run setup:models` + `npm run bench:models`, set `OLLAMA_MODEL` in `~/.config/cscan/env` |
| Camera prompt never appears | Not a secure context, or Start not triggered by a user tap | Check /smoke.html Secure Context row; don't script the tap |
| HMR/live-reload dead on phone (dev mode) | `TAILSCALE_HOSTNAME` mismatch pins HMR to the wrong host | Export the right hostname before `npm start` (auto-detect usually handles it) |
| 🥽 toggle missing on iPhone Safari | Correct behavior — Safari has no WebXR `immersive-ar` | Use HelloXR (App Store id6757726359) for the WebXR path on iOS |
| No console output in `logs:watch` | Page loaded without `?debug=remote`, or the server started without `CLIENT_LOGS_BROADCAST=1` | Reload with the query param (or set `localStorage['remote-log']='1'`), and restart the server with the setting. With the query param the lines also reach `scans/client-logs.jsonl` |
