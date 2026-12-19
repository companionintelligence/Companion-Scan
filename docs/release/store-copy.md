# Companion Scan store copy

English release candidates · 18 December 2026

Use the product text below only with a matching, tested build. The machine-readable [listing fields](store-copy.json) are the source for individual consoles. Keep existing app identifiers and approved names. Review the [walkthrough](../product/SCAN_A_ROOM.md) and [device checks](../testing/SCAN_CONTROLS.md) before replacing images. These drafts make no change to a submission.

## iPhone and Android

**Companion Scan** · Map rooms and find objects

Walk through a room and revisit it later. See where you put a tool, check a furniture layout or leave a visual record for the next person working in the space.

- Follow the prompts to include the floor, walls and ceiling. Check the coverage map for places you missed.
- Review the objects Scan suggests. Correct a name or remove a mistaken tag.
- Save the room and open it on a larger screen. Compare the floor plan with the 3D view.

You need a compatible camera and access to a Companion Scan server. Check the destination before scanning. Your selected server can be Companion-hosted or self-hosted. Processing depends on the services enabled there. Get permission before capturing a space. Verify measurements on site.

## PICO

**Companion Scan** · Walk a room in a compatible headset and review it in your browser.

Connect to your Scan server, allow the requested permissions and enter the room view. Follow the prompts, check coverage and review the objects you mark. Finish and exit to review the walk in the browser, then save it. Camera access and immersive features depend on your headset and runtime. If a camera is unavailable, use the manual controls offered on your device.

## Meta Quest

**Scan for Quest** · Tag objects and check your room map from your wrist.

Choose a wrist for the controls. Start a walk, check how many images have reached your server and inspect the room map. Point at a tag to review its label or adjust the box. Set a sync point to help line up another walk. Choose Stop & save and check the result on your server.

Room geometry requires supported hardware, room setup and permission. Object suggestions can be wrong. Check the result before using it.

## Desktop

**Companion Scan Editor** · Review room scans, edit tags and compare views on a larger screen.

Open a saved space, find an object on its floor plan and inspect it in 3D. Correct a label or position, then save your edits. Available layers depend on what you captured and what the server processed. Use a compatible phone or headset to capture a walk.

## Release checks

- Use the shared server and consent disclosure in [the listing fields](store-copy.json) for every client. Keep reviewer credentials, private addresses and room imagery out of public copy.
- Test phone framing, coverage, save and reopen on the signed build. The Apple target is iPhone. Check compatibility mode separately on iPad. Do not advertise native iPad support.
- Check PICO sign-in, camera availability, entry, exit and browser save on the submitted runtime. Android XR and XREAL remain compatibility tests. The offline probe is a diagnostic.
- Keep the Quest release on hold unless the 18+ audience requirement can be met. Capture actual in-headset images before updating that record. Do not substitute mock images for device screenshots.
- Verify the appropriate installer signature, launch, server selection and reopening a saved room on each desktop OS. Keep reconstruction and splat output conditional on configured workers and successful jobs.

## Evidence

[Walk and map](../../tests/mock-footprint-walk.spec.ts) · [Object review](../../tests/mock-footprint-things.spec.ts) · [Save flow](../../tests/mock-footprint-finish.spec.ts) · [PICO](../../tests/mock-pico-webxr.spec.ts) · [WebXR controls](../../tests/mock-webxr-session-panel.spec.ts) · [Quest panel fixtures](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) · [Editor views](../../tests/mock-editor-space-views.spec.ts) · [Device support](../targets/README.md)
