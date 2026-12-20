# Wave 28 — Tags in Gaussian space

> **Reviewing splats.** Follow a label through [mask matching](../../../tests/unit/server/splat_mask_match.test.ts) and [the splat review in the editor](../../../tests/mock-splat-object-review.spec.ts).

Drafted as wave 24; renumbered 28 on rebasing onto main at `a65547f`, whose waves 21 to 24 are its own (wave 25's README).

Planned on 2026-12-08, split out of wave 25. The owner asked for "tags to be persistent from the real world to the
gaussian render space". Wave 25 puts a tag and its photos in the scan frame, and the editor draws a trained splat in
the same frame through `splat-align`'s `projectTransform` (`server/splat/splat_align.ts`, applied in
`src/viewer/splat-viewer.ts`). The two should line up. That rests on the transform alone, because no splat has been
trained on this box, so wave 25 never ran it. This wave trains one and measures it, then makes the photo and tag tools
work against the splat.

## What is true today (2026-12-08)

| Fact | Where |
| --- | --- |
| `splat-align` fits the splat to the scan and refuses a fit whose RMS residual is above `maxResidualM`. It writes `projectTransform`. | `server/splat/splat_align.ts` |
| The editor applies `projectTransform` to the splat, so a tag in the scan frame is drawn over the splat. | `src/viewer/splat-viewer.ts` |
| No splat has been trained on this box. The Mac splat solve exists (`src/viewer/mac-splat-plan.ts`). | wave 25 README, "Not checked" |
| A splat passes a pick through (`spark.raycast = () => {}`), so nothing reads depth from it. | `src/viewer/splat-viewer.ts` |
| "View from here" puts the camera at a photo's pose over the mesh and points. | `25-photo-tags-and-inventory/0004` |

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [Train one splat, and measure a tag through `projectTransform` against the fit residual](0001-tag-lands-in-splat.md) | a trained splat (this box or the Mac) | planned |
| 0002 | ["View from here" on a splat](0002-view-from-here-on-splat.md) | 0001 | planned |
| 0003 | [Place a tag from the splat's depth](0003-tag-from-splat-depth.md) | 0001; `25-photo-tags-and-inventory/0007` | planned |

## Order

0001 first: every other ticket assumes the alignment it measures. 0002 and 0003 can then run in parallel.

## Atlas

A wave card (0 / 3, planned), and planned diffs on the splat viewer card (a tag measured over a splat, and depth read
from it).

## Test plan

- 0001: on one trained splat, every tagged thing's position through `projectTransform` lands within the fit's RMS
  residual (times a stated factor) of the splat's surface. A fixture test holds the arithmetic with a synthetic splat
  and transform.
- 0002: "View from here" over the splat lines the splat's render up with the photo (a mock spec on the camera pose, and
  a screenshot on the real splat).
- 0003: a click on a photo or on the splat places a create patch at the splat's depth. It refuses where the splat has
  no surface within 6 m.
