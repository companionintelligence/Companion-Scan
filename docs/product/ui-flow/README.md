# Historical mobile flow before wave 29

For the present menus, pairing, room coverage and Ask Companion, use the [current screen tour](../../images/screens/current/README.md). The [ordered workflow gallery](../../ui-flow/README.md) includes save failures and small screens.

| Current phone | Current tablet | Current desktop |
| --- | --- | --- |
| [![Phone Home showing a selected sofa](../../ui-flow/mobile/glance-picked.png)](../../ui-flow/mobile/glance-picked.png) | [![Tablet Home showing the same sofa](../../ui-flow/tablet/glance-picked.png)](../../ui-flow/tablet/glance-picked.png) | [![Plan view in the editor](../../ui-flow/desktop/07-plan.png)](../../ui-flow/desktop/07-plan.png) |

## Earlier screens

These mobile scanner and uploader screenshots were captured from the earlier app in the deterministic mock
runtime (`?mock=xr8`, `INFERENCE_MODE=mock`).

See the [design history](../UX_FLOW.md#design-history), [control catalog](../UI_MANUAL.md) and [system design](../../architecture.md).

> **Refreshing the gallery.** The [current gallery](../../ui-flow/README.md) lists the current filenames and setup instructions. Some of the mobile images on this page use earlier filenames. Review the generated files before replacing them.

---

## 📱 Mobile — the phone scanner (`index.html`)

UX_FLOW **Phase 0 (Install / FTUE)** and **Phase 1 (Scan a room)**.

### Phase 0 — Install / FTUE

| Start screen | Onboarding 1/3 | Onboarding 2/3 | Onboarding 3/3 |
|---|---|---|---|
| ![start screen](mobile/01-start-screen.png) | ![onboarding step 1](mobile/02-onboarding-step-1.png) | ![onboarding step 2](mobile/03-onboarding-step-2.png) | ![onboarding step 3](mobile/04-onboarding-step-3.png) |
| `#start-screen`: title, subtitle, **Start AR**, and the quiet *upload a walkthrough video* path. | **Camera & Motion Access** — the permission-priming step. | **Scan Your Space** — how to sweep the room. | **Export & View in 3D** — the payoff; button reads **Get Started**. |

### Phase 1 — Scan a room

| Live scanning HUD | Capture → detection | Review & Export panel |
|---|---|---|
| ![scanning HUD](mobile/05-scanning-hud.png) | ![capture dialog](mobile/06-capture-dialog.png) | ![detections panel](mobile/07-detections-panel.png) |
| Status `Tracking — tap to capture`, live point count, the coverage bar (`Low — keep scanning`), *N areas missing*, and the action rail (`☰ 🖥 ☁️ 📷 🕒`). | Tapping the capture button runs `/infer` and pops the **Latest scan** card with the detected object. | The `☰` side panel: per-object cards, **Export GLB / Summary**, Server Processing actions, and the `Server / WebGPU` engine toggle. |

| History drawer | Walkthrough-video upload |
|---|---|
| ![history drawer](mobile/08-history-drawer.png) | ![video upload](mobile/09-video-upload.png) |
| `🕒` **Scan Memory** — past sessions + a geomap of where they were captured. | The no-AR path: upload a walkthrough video, which `/ingest-video` turns into a session scan, then **View in 3D →**. |

---

## The desktop editor

Its pictures are in [docs/ui-flow/](../../ui-flow/README.md), made again whenever the editor changes.
