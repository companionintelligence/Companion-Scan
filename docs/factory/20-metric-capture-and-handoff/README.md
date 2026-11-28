# Wave 20 — Metric capture and handoff

This is Sprint 1, planned on 2026-11-27 after the [mobile room-scan parity
review](../../audits/2026-11-27-mobile-room-scan-parity.md). It keeps more of what a phone measured, gets a plan out in a
form other tools open, lets a person measure more than a straight line, and corrects what the documents said.

- Depth: the review's first priority. At planning time the native bridges could return depth, and the capture path
  asked for none and uploaded only the JPEG and its metadata.
- DXF: the floor-plan job wrote JSON and SVG. Neither is a CAD drawing format.
- Area and angle: the editor's measure tool read one distance, and labelled every reading in metres.
- Documents: three statements corrected, each now held by a test. The second also records that strict world
  authorisation covers only the `/worlds/<slug>` routes.

## Tickets

| # | Ticket | Status |
|---|---|---|
| 0001 | [Depth kept with its keyframe, opt-in](0001-depth-persistence-opt-in.md) | planned |
| 0002 | [DXF floor-plan export](0002-dxf-floor-plan-export.md) | planned |
| 0003 | [Area and angle measurement](0003-area-and-angle-measurement.md) | planned |
| 0004 | [Documentation honesty fixes](0004-documentation-honesty.md) | in review, not merged |

0001 to 0003 do not depend on each other. Each one's boxes stay open until its branch is checked against its ticket.

## Atlas

This wave's atlas pass:

- a wave card;
- a planned diff on "Keyframe streaming" and on the `FrameObservation` row (0001);
- a planned diff on "Floor plan from a LingBot-Map cloud" and on the `FloorPlanManifest` row (0002);
- a planned diff on "Distance measurement tool" (0003);
- a diff on the `WORLD_STRICT_AUTH` row, which had said the flag alone "enforces world member-role tokens on every
  route" (0004). It is marked in flight; when 0004 merges, flip it and the wave card to done and add the PR number.

## Verification available on this machine

- Type-checks, the node and server unit suites, and the floor-plan worker where Python and numpy are installed.
- No phone was used. Depth on a device, and a DXF opened in a CAD program, are manual checks named in their tickets.

## Decisions for the owner

1. Whether the iOS app should delete a Place's ARKit world map, and when. Open in
   [PRIVACY.md](../../operations/PRIVACY.md), section 10; ADR 0010 is unchanged.
2. Whether depth raises the keyframe consent words' version (0001; the ticket proposes no).
3. What a measurement says on a scan with no recorded unit (0003; the ticket proposes `m`, as today).
4. Whether the `/projects`, `/scans`, `/sessions` and `/process-scan` routes should ask for a world token. Today they do
   not: with sign-in on, any allowlisted account can rename a Place, delete scans and an emptied Place with its world,
   and queue jobs into a world; with only `WORLD_STRICT_AUTH=1`, anyone who can reach the server can (README, "Strict
   world authorisation"). A change here is a behaviour change with its own ticket.
5. The roadmap's Shipped section says editor measurement is recorded as append-only `EditPatch` records. The measure
   tool read at planning time records nothing. This wave does not edit the roadmap.
