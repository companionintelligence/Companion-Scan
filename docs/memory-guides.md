# Review two visits in Companion Scan

## From Memory

Open **Compare visits** and **Open visit workspace** in Memory. For the saved plans and conversation, choose **Save conversations with my guides in Memory** and a guide. Open the Scan editor, check the displayed Memory origin and choose **Open in Scan**. Keep Memory open. The URL by itself cannot reopen a private review. See [the end-to-end review test](../tests/mock-guide-handoff.spec.ts).

- Switch between **Record A** and **Record B**. **Scan plan** shows a saved outline with illustrative wall heights. **Reviewed points** uses its own coordinate frame. A measurement at a landmark does not locate it on the drawing. The editor labels upload times separately. [Evidence checks](../tests/unit/node/guide_review.test.ts)
- Choose Oscar, June or Iris. Ask what changed, how far apart two reviewed landmarks are or what you told a guide. The built-in responses cover this pair, saved notes and follow-ups. They cannot see your camera or reconstruct missing geometry. An interrupted save is confirmed by reading the thread. If it cannot be confirmed, check **Refresh conversation** before resending. [Conversation checks](../tests/unit/node/guide_review.test.ts)
- Choose **Voice chat**. Check the local speech options and consent to transcript handling before starting. When downloadable models are offered, the editor explains the download sizes and hosts. **Dictate** lets you correct a draft. **Interrupt and listen** cuts off a reply. **Stop voice chat** ends listening. The review can still be used by typing. [Voice tests](../tests/unit/node/guide_voice.test.ts)
- On a headset with immersive AR support, set up speech first, then choose **Place in my room**. Look at the floor and select a valid target. Use **Talk**, **Stop**, **Move** or **Exit** in the session. Placement lasts for this session. It does not register the floor plan to the physical room. [Placement tests](../tests/mock-guide-ar.spec.ts)
- End the review before leaving the device. Hiding the review, losing the grant or ending access in Memory clears the session. Open the visits again from Memory to reconnect. [Revocation test](../tests/mock-guide-handoff.spec.ts)

## From an editable Scan project

Choose **Guide** in the editor toolbar. Choose **Move here** to bring the figure near the camera target or **Face guide** for a closer view. The figure is drawn during the editor render pass only. Discussion of the visible project stays in that tab. To use saved history, start from Memory as above. [Project tests](../tests/mock-guide-editor.spec.ts)

## Source and verification

The review protocol, local dialogue, safety handling, animated guide assets and speech pipeline adapt Companion Intelligence's [Companion Avatar at 3b4575e2](https://github.com/companionintelligence/Companion-Avatar/tree/3b4575e2), under the repository licence and required notices. The body conversion is in [guide-actor.mjs](../scripts/guide-actor.mjs). The WebP fallback uses the same source rigs and the original guide-frames.mjs sheets. See [model terms](../public/guides/LICENSE.txt), [notices](../NOTICE.md) and [guide motion tests](../tests/unit/node/guide_actor.test.ts).

Run with Node 26 and installed dependencies. Start the Vite development server for the mock tests, including the WebXR emulator. Use its origin as VITE_URL.

```sh
node --test tests/unit/node/guide_*.test.ts tests/unit/node/lidar_layer_editor.test.ts
npx playwright test --project=chromium-mock tests/mock-guide-*.spec.ts
```

Simulated headset and speech tests exercise lifecycle and motion. Use a physical device for a final check of floor tracking, microphone permissions, acoustic echo and lip timing.
