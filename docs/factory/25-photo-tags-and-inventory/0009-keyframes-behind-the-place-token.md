> **Type:** Backend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `fix/keyframes-place-token`
> **Commit style:** `fix(server): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0004 and 0005 (the routes whose photos this opens)

## Goal

A person a Place was shared with sees its photos. `GET /worlds/:slug/frames/:scanId` and `/inventory` take the Place's
viewer token and name keyframes at `GET /sessions/:id/keyframes/:file`. That route sits behind the session gate, which
reads no world token. So once sign-in was on, a viewer with the Place's link got the list of photos and a 401 for every
image.

## Non-goals

- Do not change the keyframe URL: `rgbUrl` keeps `/sessions/:id/keyframes/kf-NNNNN.jpg`, which `mac-splat-plan.ts`
  parses and the inventory's CSV writes.
- Do not scope the other session and scan routes to a Place. A signed-in account still reads any session's files, and an
  open install still serves them to anyone. Both are as the README's "Strict world authorisation" states. Scoping them
  is a change of its own.
- Do not gate keyframes with `WORLD_STRICT_AUTH=1` alone. Strict world authorisation leaves the session and scan routes
  open, so a scan's GLB is as open as its photos.

## Pinned conventions

- **ADR 0001:** reuses the world access rules (`worldRequestTokens`, `worldCallerFor`, `worldRoleDenial`,
  `server/world/world_access.ts`) and the session gate's admit hook, which `isPersonClipFetch` already uses. It adds no
  token, env var or route.
- Rule, where the gate is on (sign-in on, or `SCAN_REQUIRE_AUTH=1`): a Companion session, as before, or a viewer token or
  higher of a world whose file lists a scan with that `sessionId`. A real token of another Place gets a 403. A token no
  Place knows, and no credential, get the gate's 401: the 4D service's token, which opens only a take's clip and pose
  track, still gets a 401 here (`server_core_requests.test.ts`, F-10).
- The gate lets a keyframe GET through to the route (`isKeyframeFetch`), and the route decides (`keyframeDenial`). No
  other session path gets through.
- `server/main.ts` is covered by the `world-hand-over` spec: `npm run spec:world` must pass.

## Open questions & answers

- Q: A token for the default world when that world lists no scan of the session? — A: 403. A token opens only its own
  Place's photos.

## Files impacted

- Changed: `server/main.ts` (`KEYFRAME_PATH`, `isKeyframeFetch`, `worldsListingSession`, `keyframeDenial`, the keyframe
  route), `README.md` ("Strict world authorisation")
- Tests: `tests/unit/server/server_core_world_access.test.ts`

## Schema required

None.

## Definition of Done

- [x] Under sign-in, the Place's viewer, commenter, editor and owner tokens open its keyframes, as `?token=` or Bearer.
- [x] A session still opens them, as a cookie, a Bearer header or `?token=`.
- [x] Another Place's token is a 403. A made-up token, the 4D service's token and no credential are a 401. Another
  session route stays behind the gate.
- [x] With `WORLD_STRICT_AUTH=1` alone, keyframes stay open like the scan routes.

## Tests

- [x] `server_core_world_access.test.ts`: "a keyframe opens with a session, or with a token of a Place it is a photo of,
  and with no other" (sign-in on), and the keyframe line in the `WORLD_STRICT_AUTH=1` alone test.

```
npm run typecheck:server && npm run test:server && npm run spec:world
```

## Acceptance Criteria

- [ ] With sign-in on, the editor opened from a Place's view-only link shows the Photos tab's images.

## Risks / potential issues

- **Risk:** every gated keyframe request without a session reads each world file. — **Mitigation:** a few worlds per
  install, and only token-only callers pay it. A session returns before the read.

## Subtasks

1. [x] Gate hook and route check. 2. [x] Tests. 3. [x] README. 4. [ ] The acceptance run with sign-in on.
