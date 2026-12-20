# Garden and forest surveys

A useful field map should answer three questions. What did I observe, where was it, and what changed since the last visit? Keep the evidence when a name is unknown.

## Try a survey today

1. Choose a small garden bed or trail segment. Record a wide pass, then return to the same trunk or planting from a second angle. Photograph a leaf, flower or bark separately. Keep a note linking those views. Avoid including neighbours, addresses or bystanders.
2. On a [provisioned Scan server](scan-tags.md), select the scan and open **World → Advanced queue → Object masks**. Choose Grounded SAM 2, enter one of the prompts below, enable BioCLIP and select **Queue Job**. Plan for the selected server to handle prompted and BioCLIP jobs. Save the previous mask download before rerunning because the session's latest result is replaced. See the [editor](../../tests/mock-editor-inventory.spec.ts), [queue](../../tests/unit/server/grounded_sam2.test.ts) and [pool tests](../../tests/unit/server/compute_pool.test.ts).

   | Survey | Starting prompt |
   | --- | --- |
   | Garden | flower, leaf, seedling, shrub, fruit, vegetable, plant pot, raised bed, watering can, garden tool |
   | Forest | tree trunk, fallen log, stump, fern, moss, mushroom, pine cone, wildflower, rock, trail sign |

3. Check the source image and mask before accepting even a broad label. The proposed field ranker distinguishes separate tree, wood, plant, leaf, flower, cone, fruit, vegetable and fungal forms. In the pilot, the worker ranks a short list on a padded rectangular crop. Up to three suggestions stay unconfirmed. A nonpositive leader, invalid scores or a gap below 0.01 between the best two suppresses the list. This margin is a heuristic. Raw cosine similarity cannot establish species or probability.
4. Check [registered depth and tracking continuity](../../tests/unit/python/test_mask_geometry.py) before treating a mask as a 3D location. Review RGB-only masks in the session. Use [animal sightings](scan-tags.md#animal-sightings) separately. One moving animal can produce several sightings, so avoid population counts.

## What to build next

| Priority and reference | Proposed Scan workflow | Constraint or release check |
| --- | --- | --- |
| P0 · [Flora Incognita](https://floraincognita.com/flora-incognita-app/) | Save an offline observation with plot, date, tracking segment, subject ID, images, masks, pose uncertainty and reviewer edits. Ask for the next useful organ based on growth form and season. Retry after reconnecting. | Keep roots or trunks as stable landmarks. Treat moving foliage as evidence. Split neighbouring plants and never merge by GPS alone. |
| P0 · [PlantSnap map](https://plantsnap.com/explore-map) and [iNaturalist geoprivacy](https://www.inaturalist.org/pages/geoprivacy) | Connect a private map, list and evidence drawer. Distinguish observed, inferred and unvisited areas. | Default to plot-relative positions. Suppress homes, rare sightings, exact coordinates, tracks, identifying imagery and EXIF from shared exports and MCP. No public feed or data reuse assumed. |
| P1 · [iNaturalist v2.31, May 20, 2026](https://www.inaturalist.org/blog/130939-updated-computer-vision-model-and-geomodel-with-over-1-300-new-taxa) | Its vision and geomodel snapshot covered 118,700 taxa. Compare visual-only rankings with an optional coarse-region prior. Keep cultivated, transplanted, introduced and wandering organisms eligible. | Record model and taxonomy versions with each visit. Preserve prior decisions as names change. This snapshot is a design reference with no live integration assumed. |
| P1 · [Pl@ntNet identification](https://my.plantnet.org/doc/api/identify) | Offer an optional second opinion using one to five organ-labelled views of one plant, with a preview and explicit provider consent. | Send metadata-stripped image bytes. Avoid URLs because query history retains them. Enforce quotas and retry limits. [Terms](https://my.plantnet.org/terms_of_use) require a paid agreement for commercial use above 500 identifications per day. |
| Later · [BioCLIP 2](https://github.com/Imageomics/bioclip-2) and [Pl@ntNet datasets](https://github.com/plantnet) | Test local regional shortlists with an unknown option against a held-out long-tail split. | Retain [model notices](https://huggingface.co/imageomics/bioclip-2). Check [PlantNet-300K](https://github.com/plantnet/PlantNet-300K) image licences and backbone access separately from code rights. |
| Later · [LeafVision](https://github.com/LABA-SNU/LeafVision) | Evaluate crop-leaf representations for visible change between visits. | Research only until redistribution rights and performance on local crops are verified. Avoid diagnosis claims. |

## Evidence before release

Use [James Common's plant comparison](https://commonbynature.com/2025/05/15/the-best-plant-app-comprehensive/) and [fungi comparison](https://commonbynature.com/2026/11/15/the-best-fungi-identificaton-apps/) for examples of how people inspect alternatives. Each trial used ten subjects and partial credit. Keep fungus suggestions descriptive only. Never infer edibility or route a sighting to cooking recommendations. See [California public health guidance](https://www.cdph.ca.gov/chc/deodc/ehib/eis/poisonous-mushrooms/).

Use [Poly Haven panoramas](https://polyhaven.com/hdris) to check prompt coverage, seams, small crops and abstention. Multiple projections share one viewpoint. Test depth, revisit alignment and recognition on independent walks. Reserve entire sites and visits for evaluation, including new seasons, wind, shadows, adjacent lookalikes and empty plots. Compare against independently reviewed specimens and measured landmarks. Report mask precision and recall, duplicate and false-merge rates, position error, top-three recall, abstention rate and latency per device. Count misses and unknowns. Verify offline recovery and redact a sample export before sharing.
