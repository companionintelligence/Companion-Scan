# Architecture Decision Records

Decisions that outlive a single ticket live here. Each ADR is an immutable,
numbered record of one significant choice: the context, the decision, and its
consequences. Supersede an ADR with a newer one rather than editing history.

- New ADR: `scripts/factory/factory.sh adr new "Short title" --issue 42`
- Template: [`0000-adr-template.md`](0000-adr-template.md)

When a ticket's decision comment (`🧭 Decision`) captures something that will
shape future work, promote it to an ADR and link back to the issue.

## Find the decision behind a current workflow

- **Capture on a phone or Quest.** Read 0009, 0012 and 0013 alongside [the target matrix](../targets/README.md) and [runtime selection tests](../../tests/unit/node/native_ar_runtime_select.test.ts).
- **Save, retry and reopen.** Start with 0019 and [the outbox tests](../../tests/unit/node/scan_outbox.test.ts). For concurrent writes, see 0004 and [the lock tests](../../tests/unit/server/world_lock.test.ts).
- **Compare walks or ask a question.** Read 0001 and 0011 with [paired-room evidence](../../tests/mock-editor-paired-walks.spec.ts) and [conversation scope tests](../../tests/mock-scene-companion.spec.ts).

The index preserves each decision’s recorded status. Use the linked checks when evaluating a new build.

## Index

<!-- Add the ADR number, title, relative file link and recorded status in order. -->

- [0001. Reuse existing schema, variables, and connections — organize around things and places](0001-reuse-existing-domain-model.md) — Accepted
- [0002. Shared types importable by the browser must live in Deno-API-free files](0002-shared-types-importable-by-the-browser-must-live-in-deno-api-free-files.md) — Accepted; its rule is restated by 0016
- [0003. Merged job system: WorldJob absorbs JobQueue](0003-merged-job-system.md) — Accepted
- [0004. World-file writes are serialized per slug](0004-world-file-writes-are-serialized-per-slug.md) — Accepted
- [0005. Spatial frames are established by geometry and verified by measurement](0005-spatial-frames-are-established-by-geometry-and-verified-by-measurement.md) — Proposed
- [0006. A person capture is a calibrated take; view densification is a subsystem](0006-person-capture-is-a-calibrated-take-and-densification-is-a-subsystem.md) — Accepted
- [0007. Splat backends are selectable; a rotation-only sweep is not a reconstruction capture](0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md) — Proposed
- [0008. Station-dome capture is a supported path, and its baseline comes from moving the tripod](0008-station-dome-capture-is-a-supported-path-and-its-baseline-comes-from-moving-the-tripod.md) — Proposed
- [0009. Native ARKit and ARCore runtimes sit beside the 8th Wall provider](0009-native-ar-runtime-beside-8th-wall.md) — Accepted
- [0010. iOS world maps stay on the phone, keyed by world slug](0010-ios-world-maps-stay-on-the-phone.md) — Accepted
- [0011. A Place's frame is replaced by a new generation, never edited](0011-frame-generations.md) — Proposed
- [0012. The iOS shell draws its native AR view with RealityKit](0012-the-ios-shell-draws-its-native-ar-view-with-realitykit.md) — Accepted
- [0013. The Quest app is a native Spatial SDK app that feeds the same server](0013-the-quest-app-is-a-native-spatial-sdk-app-that-feeds-the-same-server.md) — Accepted
- [0014. locar.js is a geo viewer beside the AR runtimes, not a scanning provider](0014-locar-js-is-a-geo-viewer-not-a-scanning-provider.md) — Accepted; its iOS geo view (point 4, ARKit-CoreLocation on SceneKit) is superseded by 0017
- [0015. The scene is right-handed (x east, y up, z south), and a Place has one georeference](0015-scene-convention-and-georeference.md) — Proposed
- [0016. The server runs on Node 26, and the repo has no Deno](0016-the-server-runs-on-node-26.md) — Accepted
- [0017. The iOS geo view uses ARKit geo tracking in RealityKit, not ARKit-CoreLocation](0017-ios-geo-view-on-arkit-geo-tracking.md) — Accepted
- [0018. Places join a Place network through measured Place links, and visual maps stay private revisions](0018-place-network-and-visual-localization.md) — Proposed
- [0019. A scan stays on the device until the server holds it](0019-scans-stay-on-the-device-until-the-server-holds-them.md) — Accepted; device checks pending
