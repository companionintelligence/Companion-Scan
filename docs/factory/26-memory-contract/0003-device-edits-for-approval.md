> **Type:** Backend + Frontend
> **Wave:** 26-memory-contract
> **Branch:** `feat/device-edit-approval`
> **Commit style:** `feat(world): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001

## Goal

The owner's decision 2 (2026-12-08). Edits to a saved scan are made through the server. When a device updates a scan
that was already saved and pushes it again, the edits it carries are collected as proposals. A person approves or
rejects each one in the server editor. An approved one becomes the object's patch, and the record connected to Memory
is updated (0002).

## Non-goals

- Do not let a device's re-upload overwrite a person's patches.
- Do not add a second edit log: a proposal is not a patch until it is approved.

## Pinned conventions

- **ADR 0001:** a proposal is an `EditPatch` the server has not applied: the same fields, with a status, kept beside
  `editPatches` in the world file. Approving it moves it into `editPatches` through the one patch route. No new job
  queue. A push after approval is the existing `memory-push` WorldJob.
- What counts as "a device's edits" comes from the upload's own record: a re-upload of a scan id already in the world,
  whose sidecar's labels, categories or user objects differ from the resolved tags.
- `server/main.ts` (the upload and patch routes) is covered by the `world-hand-over` spec: `npm run spec:world` must pass.

## Open questions & answers

- Q: Where does a person see proposals? — OPEN. Proposed: the Edit tab of the object, and a count on the scan's row.
- Q: What if a proposal conflicts with a person's later patch? — OPEN. Proposed: the person's patch stands, and the
  proposal shows as outdated.

## Files impacted

- Changed: `src/world/types.ts` (the proposal list on `WorldProject`), `server/main.ts` (upload, patch routes),
  `server/world/patch_validate.ts`, `src/viewer/viewer.ts`

## Schema required

`WorldProject.proposedPatches?: Array<EditPatch & { proposedBy: 'device'; status: 'open' | 'approved' | 'rejected' }>`.
This is to be confirmed in review against ADR 0001.

## Definition of Done

- [ ] A device's second push of an edited scan writes proposals and no patch.
- [ ] Approving writes the patch, and the next Memory push carries it (0002).

## Tests

- [ ] Server: a re-upload with a changed label gives one open proposal, and `editPatches` is unchanged.
- [ ] Server: approve gives the patch, and reject gives no patch.
- [ ] Mock spec: the proposal shows on the object and approves from the Edit tab.

```
npm run typecheck:server && npm run test:server && npm run spec:world
```

## Acceptance Criteria

- [ ] On the tablet, an edited saved scan pushed again shows its edit for approval in the server editor, and nothing
  changes until it is approved.

## Risks / potential issues

- **Risk:** every autosave of a long walkthrough is a re-upload. — **Mitigation:** only a scan already saved and pushed
  collects proposals. An autosave of an open session replaces the scan as it does today.

## Subtasks

1. [ ] Schema and validation. 2. [ ] Upload diff to proposals. 3. [ ] Approve and reject. 4. [ ] Editor UI. 5. [ ] Tests.
