# Local species suggestions

Use this option to compare a clear close-up against **482 species**. The result is a lead to review. A similar relative can win when the actual species is missing from the list. Keep the field observation even when no suggestion appears.

## Try it

1. Provision [BioCLIP 2 on the Scan server](scan-tags.md). Open **World → Advanced queue → Object masks**. Choose Grounded SAM 2 and enter a short list of visible subjects such as `flower, tree, leaf, butterfly, bee, bird`. Include multiple close-ups from different angles.
2. Enable **BioCLIP 2**, then **Suggest species from iNaturalist names**. Queue the job and inspect the mask over each source photo. If it spans two subjects, use another view. Compare leaf, bark or flower details with a reliable guide before editing the label. [Editor flow test](../../tests/mock-editor-inventory.spec.ts).
3. For API jobs, send `"bioclip": true` and `"species": true` in the existing [object masks payload](grounded-sam2.md). The [queue tests](../../tests/unit/server/grounded_sam2.test.ts) cover request validation. Save the current mask result before rerunning the session.

The [offline tests](../../tests/unit/python/test_inat_species.py) cover opt-in behavior and the per-mask result. The selected Scan server runs [Imageomics BioCLIP 2](https://huggingface.co/imageomics/bioclip-2) on the photo crop. The comparison makes no request to iNaturalist and uses no coordinates, account or location filter. Normal client uploads to the selected server still apply. Keep home and sensitive wildlife locations private, including photo metadata.

## What the worker compares

The [catalog](../../scripts/inat-field-v1.json) is a frozen subset of the [public iNaturalist model files, v25.01.15](https://github.com/inaturalist/model-files/releases/tag/v25.01.15). iNaturalist [describes the limits of its public models](https://github.com/inaturalist/inatVisionAPI). Scan uses the public taxonomy for names and IDs. The full iNaturalist classifier, geographic model and community review are separate services.

- A plant crop competes against **186** names. An animal crop competes against **296**. See the [exact subject labels](../../scripts/inat_species.py). If a detector calls something a bird but an insect leads the animal list, the worker abstains.
- Food, fungi, people, equipment and unsupported labels receive no species comparison. Some have separate broad BioCLIP descriptions. Never use a suggestion to decide what to eat. See [public health guidance on wild mushrooms](https://www.cdph.ca.gov/chc/deodc/ehib/eis/poisonous-mushrooms/).
- Both sides of the mask bounds must reach 64 pixels. The worker checks the padded and tighter rectangular crops from the same image. Both must have the same leader, a raw cosine similarity of at least 0.69 and a lead of at least 0.025. These are uncalibrated heuristics. Two crops can reproduce the same mistake.
- The [ranking tests](../../tests/unit/python/test_inat_species.py) check that suggestions leave the detector label and score intact. Inspect the private session mask file for `species.status = "unconfirmed"`, the catalog version, comparison group and count, and up to three candidates with `taxonId`, scientific `name` and raw `cosine`. Use the ID to look up the taxon, for example [Helianthus annuus](https://www.inaturalist.org/taxa/57983). A skipped comparison records `speciesSkipped` as `unsupported`, `review`, `small-crop` or `ambiguous`.

## Repeat the development check

The [26-example manifest](../../scripts/inat-replay.tsv) pins the photo hashes and observation IDs for public CC0 pictures from Research Grade observations, selected via the [iNaturalist API](https://www.inaturalist.org/pages/api%2Brecommended%2Bpractices). No images ship with Scan. The [replay](../../scripts/inat_replay.py) takes a supplied broad label and the whole photo as its crop. With the local weights installed, choose one command.

```sh
.runtime/scan-tags/bin/python -B scripts/inat_replay.py --photos /path/to/verified-fixtures
.runtime/scan-tags/bin/python -B scripts/inat_replay.py --public-cc0 --device mps
```

The first command reads local files named after each photo ID with a `.jpg` extension. The second fetches only the listed public medium images into memory. Omit the device flag for CPU. A changed image digest stops the replay.

| Apple MPS development sample | Leading name matched | Withheld | Incorrect name |
| --- | ---: | ---: | ---: |
| 16 photos of 8 listed species | 16 | 0 | 0 |
| 10 photos of 10 unlisted relatives | 0 | 8 | 2 |

The incorrect suggestions were *Liriodendron tulipifera* for [*L. chinense*](https://www.inaturalist.org/observations/412208528) and *Bombus terrestris* for [*B. lapidarius*](https://www.inaturalist.org/observations/410060761). These examples informed development. The replay does not measure detection, mask placement or general field accuracy. For a release decision, hold out new sites, local lookalikes and seasonal changes using the [field survey plan](nature-mapping.md).

## What happens with automatic detection

In a separate [worker](../../scripts/grounded_sam2_worker.py) run, use the first 16 medium photos from the [manifest](../../scripts/inat-replay.tsv) as a single session with Grounded SAM 2 on MPS, threshold 0.3, the shared prompt `flower, tree, bird, squirrel, butterfly, bee` and both BioCLIP options enabled. Leave focus labels off. Count a photo once when any top candidate in it matches the recorded organism.

The development run matched **10 of 16 photos** that way. Neither duck nor either squirrel was recovered. Of 41 masks, 15 produced suggestions, 17 were ambiguous, five were too small and four needed review. Some subjects had multiple masks. A detector labelled sunflowers as trees and a butterfly as a bee, even when the species shortlist contained the expected name. Inspect both outputs independently. These RGB-only fixtures yielded no 3D objects.

## Maintain the catalog

Read the [release CSV](https://github.com/inaturalist/model-files/releases/download/v25.01.15/taxonomy.csv) in source order. Keep rows with a populated `leaf_class_id`, `rank_level` 10 and these `iconic_class_id` values.

| ID | 0 | 1 | 2 | 4 | 5 | 6 | 7 | 8 | 9 | 11 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Group | insect | other animals | arachnid | mollusk | bird | plant | fish | reptile | amphibian | mammal |

Preserve the source digest and [iNaturalist MIT notice](https://github.com/inaturalist/model-files/blob/v25.01.15/LICENSE) with each snapshot. Check current taxonomy before adopting changes. Publish a new catalog ID for changed names, membership or prompts. Update the parser and viewer together and compare both known and out-of-list examples.
