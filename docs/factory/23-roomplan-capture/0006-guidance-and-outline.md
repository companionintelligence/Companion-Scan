# 0006 — Walking guidance and a room outline

> **Type:** Frontend (scanner UI)
> **Wave:** 23-roomplan-capture
> **Branch:** `feat/scan-guidance`
> **Commit style:** `feat(scanner): summary`
> **Design:** [wave README](README.md)
> **Dependencies:** 0002, 0003.

## Goal

While walking, the scanner shows Apple's guidance in plain words and a small top-down outline of the walls seen so far,
so a person knows what is still missing.

## Non-goals

- No 3D overlay in the camera view, no new permission and no sound.
- No coverage scoring; the existing coverage row stays.

## Pinned conventions

- [ADR 0001](../../adr/0001-reuse-existing-domain-model.md): the outline draws from `provider.sceneGraph`, so it also
  works for ARCore, ARKit and Quest planes. No second room model.
- Optional `ARProvider.onRoomGuidance?(listener): () => void`; `NativeARProvider` forwards `roomGuidance`.
- Words: `moveCloseToWall` "Move closer to the wall"; `moveAwayFromWall` "Step back from the wall"; `slowDown`
  "Slow down"; `turnOnLight` "Turn on more light"; `lowTexture` "This surface is hard to see"; `normal` clears.
- Show through `overlay.setStatus(line)` at normal priority, never over a held message, at most one new line per 3 s.
- Outline: new pure module `src/ui/room-outline.ts` projects wall and opening planes to the horizontal plane, with the
  phone's position and heading from the latest pose. A canvas in a corner of the scan screen, hidden until there is a
  wall, using the theme's colours.

## Before implementation

- The scan screen's bottom bar and status row in `index.html` and `src/main.ts`.
- `src/ar/provider.ts` and the pose events in `src/ar/native.ts`.

## Open questions & answers

- Q: Where does the outline sit with the bottom sheets open? — A: hidden while a sheet is open (proposed 2026-11-29).

## Files impacted

New: `src/ui/room-outline.ts`, `tests/unit/node/room_outline.test.ts`.
Changed: `src/ar/provider.ts`, `src/ar/native.ts`, `src/main.ts`, `index.html`, `package.json` (a `test:room-outline`
script in `verify`), and a mock-native Playwright spec.

## Schema required

None.

## Definition of Done

- [ ] Guidance shows and clears as pinned.
- [ ] The outline appears with the first wall and follows the phone.

## Tests

- [ ] The projection of the synthetic room gives its four walls and the gap.
- [ ] Mock native shell: a `slowDown` event shows "Slow down"; held messages are not replaced.
- [ ] Screenshots at phone size, light and dark, show no overlap with the bar or sheets.

```
npx tsc --noEmit
npm run typecheck:tests
npm run test:room-outline
npm run test:native-provider
TEST_BOX_PROJECTS=chromium-mock npm run test:box
```

## Acceptance Criteria

- [ ] On a LiDAR iPhone, moving fast shows "Slow down", and the outline matches the room.

## Risks / potential issues

- **Risk:** guidance crowds the status row. **Mitigation:** the 3 s limit and normal priority.
- **Risk:** the start-screen word budget test fails. **Mitigation:** nothing is added to the start screen.

## Subtasks

1. [ ] Guidance plumbing and words.
2. [ ] Outline projection with tests.
3. [ ] Canvas and states.
4. [ ] Mock test and screenshots.
