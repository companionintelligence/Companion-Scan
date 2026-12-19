# Can Scan recognize a room from a different approach?

19 December 2026 · [Indoor feature matrix](INDOOR_MAPPING_MATRIX.md) · [Pilot criteria](../pipelines/openvps.md#pilot-acceptance)

**Only 23 of 72 attempts succeeded after removing close reference views.** The ordinary 32-view run looks much better, but 69 of its 72 query pairs have a similar view in the reference set. None of the three tests produced a wrong-room offer on the same 72 negative pairs. Keep the existing placement until the user accepts a verified match. Offer manual floor selection and sync marks on refusal.

## Matched runs

| Map sampling | Same room accepted | Wrong room accepted | P90 position and heading on accepted queries | Warm P50 and P95 |
| --- | ---: | ---: | ---: | ---: |
| 16 evenly spread images | 47/72 (65.3%) | 0/72 | 0.024 m · 0.45° | 232 / 538 ms |
| 30–32 evenly spread images | 60/72 (83.3%) | 0/72 | 0.013 m · 0.24° | 269 / 980 ms |
| 27–32 after excluding close views | 23/72 (31.9%) | 0/72 | 0.026 m · 0.40° | 286 / 737 ms |

Each room contributes eight disjoint two-photo queries per run. Here are the accepted counts. A refusal stays in the denominator.

| Room | 16 | Up to 32 | Close views excluded |
| --- | ---: | ---: | ---: |
| Bedroom | 5 | 8 | 0 |
| Corridor | 3 | 8 | 0 |
| Furniture-filled | 8 | 8 | 8 |
| Game Room | 3 | 1 | 0 |
| High ceiling | 7 | 7 | 7 |
| L-shape | 2 | 5 | 0 |
| Living Room | 8 | 7 | 0 |
| Office | 8 | 8 | 8 |
| Trapezoidal | 3 | 8 | 0 |

- In Game Room the larger map produced five ambiguous refusals. More photos alone did not fix repeated detail. Six rooms accepted no query at all after excluding close views. Across the strict run there were 46 no-match and three weak-match refusals.
- The 16-image sample had 30 pairs with at least one close reference. The larger sample had 69. The stress run discards map views closer than **both** 20 cm and 12° to any same-room query image before resampling. This changes the reference set and sometimes its size. It tests viewpoint dependence, without estimating the distribution of real visits.
- Timings are one local CPU run per configuration. They cover [locateInScan](../../server/vps/rgbd.ts), excluding the first query on each map. Each timing distribution mixes 63 positive and 72 negative calls and excludes network, decoding the archive and generating the depth maps. Percentiles use nearest ranks. Position and heading errors are measured only for accepted positive queries.

## Reproduce offline

Use separate directories of [Meta simulator replays](META_SIMULATOR_REPLAY.md). The map set used the [longer sweeps](SCENE_REVIEW_PARITY.md#nine-room-follow-up) with 712 total left-eye views. The visit set used the earlier 16-view arc in each room. Install [CPU dependencies](../../scripts/requirements-vps-cpu.txt) in an isolated Python environment. Run from the repository root with Node supporting TypeScript.

```sh
node --test tests/unit/node/indoor_position_replay.test.ts tests/unit/node/room_seed.test.ts
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 16 even > even16.json
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 even > even32.json
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel > novel32.json
```

The [runner](../../scripts/replay-indoor-position.mjs) checks identical room metadata and rejects repeated JPEGs within each map and its query sets. Reference depth comes from the [projected simulator mesh](../../scripts/replay-mask-depth.mjs). The local RGB-D matcher sees relative camera motion in a two-frame pair. The evaluation uses the second camera’s absolute pose for scoring. The stress filter alone also sees absolute visit poses when choosing the reference set. Negative pairs come from the next room in the fixed list, wrapping at the end. All runs reuse the same queries. JSON contains the sampling counts, per-room refusals, warm timings and individual outcomes.

These are recorded synthetic scenes with ideal relative tracking and unchanged geometry. They cannot establish physical accuracy or performance on a changed building. The experiment uses Scan’s local matcher. It does not exercise a hosted OpenVPS service, floor inference, radios or a live headset.

## Next experiment

Select reference images by visual diversity and spatial coverage without seeing query poses. Compare against the three controls above. Retain refusal thresholds and record each false offer, especially for look-alike rooms on different levels. Obtain at least 30 independent physical checkpoints across three passes with changed lighting and directions before enabling automatic suggestions. Apply the [positioning pilot criteria](../pipelines/openvps.md#pilot-acceptance) to device results.
