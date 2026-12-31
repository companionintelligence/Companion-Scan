# Inspect a scan without the editor panels

In a Place with a visible scan, select **Show → Scene preview**. Finish active tools and save pending edits first. Turn off **Map under the scans** so map imagery stays with its attribution.

| Action | Phone or tablet | Desktop |
| --- | --- | --- |
| Orbit | Drag with one finger | Drag or press the arrow keys |
| Zoom | Pinch | Scroll or use + and − |
| Frame visible scans | Tap **Fit scene** or **Top view** | Click **Fit scene** or **Top view** |
| Return to your editing camera | Tap **Back to editor** or use Android Back | Select **Back to editor** or press Escape |

**Save PNG** renders the visible 3D scene without the controls and labels. The browser downloads `scan-view.png`. In the phone app, **Share PNG** opens the system share sheet. Check the picture before sharing it with anyone. Furnishings, textures and other details can identify a private space.

The scene uses the scans already open in the editor. A higher pixel count cannot restore missing surfaces or turn points into a photograph. The image uses up to twice the viewport width and height, capped at 8 million pixels and 4096 pixels per side. Export requires full editing access without a shared link and is unavailable with the camera frame layer enabled. Closing the preview while the image is being prepared cancels the pending export.

[Browser tests](../../tests/mock-editor-scene-preview.spec.ts) use a synthetic four-room Place, Chromium touch emulation and simulated native sharing. They exercise the standard WebGL editor. [Device checks](DEVICE_PARITY.md) cover the separate headset experience.
