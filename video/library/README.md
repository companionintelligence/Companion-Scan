# Return to a saved space

These four short films are for editorial review. Start with the question that comes up after someone has left the room. The first three stories use a saved view. The fourth uses a separate 3D model.

| Cut | What to show | Evidence to check | Duration at 30 fps |
| --- | --- | --- | --- |
| Studio move | Find a visit by tag, enable photo requests and check the desk in the editor. | The photo shows two monitors on the middle desk. A label alone gives no count. | 35.53 s |
| Garden handoff | Ask which bed, then ask what spans the path. | The first reply mentions a hedge. Face the wooden pergola to make “right” meaningful. The gardener supplies the task. | 31.03 s |
| Café layout | Decide where to measure before ordering a table. | The chairs, doorway and wall help plan an on-site check. The photo cannot confirm fit. | 25.87 s |
| Behind the chair | Rotate a sample reconstruction in the web editor. | The keyboard becomes visible behind the chair. The model uses 24 rendered color and depth views, separate from the panoramic studio. | 21.07 s |

## What the film demonstrates

The Studio consent capture uses a test account. Keep the illustrated search labeled and use icons before photo access. The read-only grant covers current and future visits owned on that server for its lifetime. Optional access allows repeated requests for individual indexed photos. The connection does not ask again for each image. See the [operator guide](../../docs/operations/SCAN_LIBRARY.md), [consent tests](../../tests/unit/server/library_login.test.ts) and [ownership checks](../../tests/unit/server/account_source.test.ts).

Saved detections and one photo per scene went through the account tools in a three-visit local test. The returned photos went separately to Companion Hub. The voiceover edits the replies for length. Only the Studio story walks through the permission choice. The other two photo stories assume it is on. For assistant coverage, follow the [five-client test](../../docs/testing/SCAN_LIBRARY.md). Do not label these films as live third-party chat recordings.

## Editorial handoff

[The edit list](edits.json) stores each shot as a name, frame count and caption. The [draft posts](campaign.md) pair each film with copy and alt text. The final renders stay outside this repository. The website has a separate smaller Studio MP4 with selectable English captions. Social versions include captions in the picture.

Run these commands from the Scan checkout. The second takes an extracted review folder with the two aspect ratios, VTT and SRT files, and the export manifest.

```sh
node video/library/verify.mjs
node video/library/verify.mjs /path/to/extracted-review
node --test video/library/verify.test.mjs
```

The first check verifies frame counts and the order of the permission story. The second requires a complete film list. It checks each caption against its shot and matches the VTT and SRT timestamps to the manifest at millisecond precision. It also compares MP4 hashes, recorded export measurements and the sample references in Hub replies. The last command tests the verifier without any media files. Media decoding and browser playback are separate production checks. Review those results in the package before distribution.

Scenes use [Poly Haven Studio](https://polyhaven.com/a/poly_haven_studio), [Symmetrical Garden 02](https://polyhaven.com/a/symmetrical_garden_02), [Comfy Cafe](https://polyhaven.com/a/comfy_cafe) and a [city backdrop](https://polyhaven.com/a/buikslotermeerplein) for the separate desk. The production uses Companion marks, the Scan editor, synthetic narration from the Brand Studio pipeline and CI Common video tooling. Keep private scans, raw chat logs, account details and credentials out of the package. Confirm sample, voice, music and brand clearance before publishing.
