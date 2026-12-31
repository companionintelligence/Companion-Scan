# Inspect a scan without the editor panels

In a Place with a visible scan, select **Show → Scene preview**. Finish active tools and save pending edits first. The street map is left out of the preview and its picture: map imagery stays with its attribution, and it shows where the Place is. It is back when you return to the editor.

| Action | Phone or tablet | Desktop |
| --- | --- | --- |
| Orbit | Drag with one finger | Drag or press the arrow keys |
| Zoom | Pinch | Scroll or use + and − |
| Frame visible scans | Tap **Fit scene** or **Top view** | Click **Fit scene** or **Top view** |
| Return to your editing camera | Tap **Back to editor** or use Android Back | Select **Back to editor** or press Escape |

**Save PNG** renders the visible 3D scene without the controls and labels. The browser downloads `scan-view.png`. In the phone app, **Share PNG** opens the system share sheet. Check the picture before sharing it with anyone. Furnishings, textures and other details can identify a private space.

The scene uses the scans already open in the editor. A higher pixel count cannot restore missing surfaces or turn points into a photograph. The image uses up to twice the viewport width and height, capped at 8 million pixels and 4096 pixels per side. Export requires a confirmed editor or owner role for this Place. It is unavailable on shared links, while access is unknown or with the camera frame layer enabled. If the server is still checking your role, reopen the preview after it responds. Closing the preview while the image is being prepared cancels the pending export.

[Browser tests](../../tests/mock-editor-scene-preview.spec.ts) use a synthetic four-room Place, Chromium touch emulation and simulated native sharing. They exercise the standard WebGL editor. [Device checks](DEVICE_PARITY.md) cover the separate headset experience.
