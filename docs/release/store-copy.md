# Companion Scan store copy

English release candidates · 0.2.4 build 34 · [Review checklist](README.md)

Use the product text below only with a matching, tested build. The machine-readable [listing fields](store-copy.json) are the source for individual consoles. Keep existing app identifiers and approved names. Review the [walkthrough](../product/SCAN_A_ROOM.md) and [device checks](../testing/SCAN_CONTROLS.md) before replacing images. These drafts make no change to a submission.

## iPhone and Android

**Companion Scan** · Map rooms and find objects

Walk through a room and revisit it later. See where you put a tool, check a furniture layout or leave a visual record for the next person working in the space.

- Follow the prompts to include the floor, walls and ceiling. Check the coverage map for places you missed.
- Review the objects Scan suggests. Correct a name or remove a mistaken tag.
- Ask Companion about a tag or get a suggestion for the next view on a compatible server. Check suggestions against the room.
- Save the room and open it on a larger screen. Compare the floor plan with the 3D view.

You need a compatible camera and access to a Companion Scan server. Check the destination before scanning. Your selected server can be Companion-hosted or self-hosted. Processing depends on the services enabled there. Get permission before capturing a space. Verify measurements on site.

## PICO

**Companion Scan** · Explore a practice room and inspect its floor plan on PICO 4 Ultra.

Explore a practice room on PICO 4 Ultra. Check the floor and ceiling, inspect the floor plan and try immersive preview in a compatible browser. Return to the window to review the room.

If camera access is unavailable, enter the sign-in code. A browser may track movement without providing images. In that case use preview and manual controls. Photo reconstruction requires captured images.

## Meta Quest

**Scan for Quest** · Tag objects and check your room map from your wrist.

Choose a wrist for the controls. Start a walk, check how many images have reached your server and inspect the room map. Point at a tag to review its label or adjust the box. Set a sync point to help line up another walk. Choose Stop & save and check the result on your server.

Room geometry requires supported hardware, room setup and permission. Object suggestions can be wrong. Check the result before using it.

## Desktop

**Companion Scan Editor** · Review room scans, edit tags and compare views on a larger screen.

Open a saved space, find an object on its floor plan and inspect it in 3D. Correct a label or position, then save your edits. Available layers depend on what you captured and what the server processed. Use a compatible phone or headset to capture a walk.

## What’s new by channel

**Apple**

You can still scan without location. If you allow it, Scan now looks for a location fix only during the first minute of a walk. Opening review or leaving the app stops those requests. Saved scans also keep the distinction between true and magnetic north.

**Google Play**

You can still scan without location. If you allow it, Scan now looks for a location fix only during the first minute of a walk. Opening review or leaving the app stops those requests. Saved scans also keep the distinction between true and magnetic north.

**PICO Global**

Explore a sample room and check its floor plan. When the runtime offers location and you allow it, the scanner limits requests to the first minute of a walk. Camera access depends on the runtime.

**Quest · held**

Review tags and check the room map from your wrist. Optional error reports include the app version so support can identify the affected build. Reporting starts off.

**Desktop**

Open a saved room, inspect tags and compare the plan with the available 3D layers. Optional error reports identify the Editor version and start off.

[Location review note](location-behavior.md) · [Optional error reporting](optional-error-reports.md). Capture fresh, uncropped screenshots on each target. Keep the sample campaign films separate from store evidence.

## Before showing Ask in a listing

Use the release notes in [the listing fields](store-copy.json). Verify the answer against the selected tag and reproduce it on the signed app with the server a reviewer can reach. Check the [device load walkthrough](device-load.md). Leave out voice, camera capture and reconstruction claims on runtimes where you only verified the preview. For the desktop package, verify Ask in the installed editor before using that line.

Keep promotional scenes separate from store evidence. Record real navigation on the approved build, obscure accounts and pairing codes, and keep object labels legible. Clear the voice, music and footage for public use before uploading.

## Release checks

- Use the shared server and consent disclosure in [the listing fields](store-copy.json) for every client. Keep reviewer credentials, private addresses and room imagery out of public copy.
- Test phone framing, coverage, save and reopen on the signed build. The Apple target is iPhone. Check compatibility mode separately on iPad. Do not advertise native iPad support.
- Check PICO sign-in, camera availability, entry, exit and browser save on the submitted runtime. Android XR and XREAL remain compatibility tests. The offline probe is a diagnostic.
- Keep the Quest release on hold unless the 18+ audience requirement can be met. Capture actual in-headset images before updating that record. Do not substitute mock images for device screenshots.
- Verify the appropriate installer signature, launch, server selection and reopening a saved room on each desktop OS. Keep reconstruction and splat output conditional on configured workers and successful jobs.

## Evidence

[Walk and map](../../tests/mock-footprint-walk.spec.ts) · [Object review](../../tests/mock-footprint-things.spec.ts) · [Save flow](../../tests/mock-footprint-finish.spec.ts) · [PICO](../../tests/mock-pico-webxr.spec.ts) · [WebXR controls](../../tests/mock-webxr-session-panel.spec.ts) · [Quest panel fixtures](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) · [Editor views](../../tests/mock-editor-space-views.spec.ts) · [Device support](../targets/README.md)

[Account access](../../tests/mock-account-chip.spec.ts) · [Camera guidance](../../tests/mock-phone-guide-dock.spec.ts) · [Ask on headsets](../../tests/mock-webxr-conversation.spec.ts) · [Ask with saved scans](../../tests/unit/node/scene_client.test.ts) · [Listing fields](../../tests/unit/node/scan_release_materials.test.ts)
