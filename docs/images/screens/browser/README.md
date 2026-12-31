# Browser tools and diagnostics

[Screen tour](../current/README.md) · [Room workflow](../../../ui-flow/README.md) · [Device gallery](../devices/README.md)

These are entry and permission states in Chromium. The pages run locally with a synthetic Place and no Scan server. Choose a screenshot to see it full size.

## Open a room or connect a device

| Connect an assistant · 1280 × 900 | Explore a file · 1280 × 800 |
| --- | --- |
| [![Agent connection page with Sample studio available](agents.png)](agents.png) | [![Explore waiting for a local room file](explore.png)](explore.png) |
| [agents.html](../../../../agents.html) shows the Place chooser. No connection was created. [Agent permissions](../../../operations/AGENT_MCP.md) | [explore.html?local=1](../../../../explore.html) opens the local viewer before file selection. [Local GLB checks](../../../../tests/mock-explore-room-model.spec.ts) |

| Sign in · 393 × 852 | Places around you · 393 × 852 |
| --- | --- |
| [![Empty eight-letter entry on the receiving device](pair.png)](pair.png) | [![LocAR waiting for motion access after simulated camera denial](locar-viewer.png)](locar-viewer.png) |
| [pair.html?enter=1](../../../../src/pair/main.ts) waits for the letters shown on your own computer. The field is empty. The example letters are a placeholder. [Pairing checks](../../../../tests/mock-qr-sign-in.spec.ts) | [locar-viewer.html](../../../../locar-viewer.html) shows a denied camera and an unanswered motion prompt. No GPS fix or live pins were used. [Pin and bearing checks](../../../../tests/mock-locar-viewer.spec.ts) |

## Check device inputs

| Compass bench · 820 × 1180 | Camera check · 393 × 852 |
| --- | --- |
| [![Compass bench waiting for an orientation event](compass-bench.png)](compass-bench.png) | [![Camera probe reporting a simulated NotAllowedError](camera-check.png)](camera-check.png) |
| [compass-bench.html](../../../../public/compass-bench.html) is waiting for sensor data. No magnetic bearing was measured. | [camera-check.html](../../../../public/camera-check.html) requests a stream on load. The test simulates a refusal and an empty device list. |

## Reproduce

After installing [the gallery dependencies](../../../ui-flow/README.md#what-produced-these), run from the repository root.

```bash
node tests/support/refresh-browser-gallery.ts
```

The [script](../../../../tests/support/refresh-browser-gallery.ts) starts an isolated Vite instance on loopback with the project proxy disabled. Each route opens in a fresh context. It rejects off-origin requests and writes, supplies fixture responses for read requests, and replaces camera and device enumeration calls before loading any page. It never enters a code, starts pairing or accepts a motion prompt.
