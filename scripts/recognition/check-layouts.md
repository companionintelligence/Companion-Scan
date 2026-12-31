# Optional private layout regression

Run [check-layouts.sh](check-layouts.sh) after [replay.sh](replay.sh) has produced the simulated exports and Memory feeds for all 15 catalog scenes. It reads the replay without changing it. It returns nonzero on failure. Progress goes to stderr and the JSON summary goes to stdout.

Use Node 26, npm, and matching local checkouts with dependencies installed. Memory needs its Yarn PnP loader and API dependencies. Compass needs esbuild, Playwright and its Chromium browser. The runner creates a fresh temporary directory, installs only `@electric-sql/pglite@0.6.3` there with package scripts disabled, and removes the directory on exit. To keep the entire run offline, first cache the package using `npm cache add @electric-sql/pglite@0.6.3` and set `npm_config_offline=true`.

From the Scan checkout, substitute the three local paths below.

```sh
MEMORY_SOURCE=../CI-Memory COMPASS_SOURCE=../Companion-Compass \
  scripts/recognition/check-layouts.sh /path/to/replay > /tmp/layout-summary.json
```

- Scan’s [fixture builder](layout-fixtures.mjs) matches GLB nodes to export coordinates and simulated Memory IDs and labels. It imports a generated metric floor plan, verifies axis conversion, excludes a window, discards a file-supplied frame ID and explicitly confirms a synthetic frame. For each scene it moves a linked chair, cabinet or table by 25 cm or adds a new chair. It also adds a one-metre hinged door.
- Memory’s `scripts/scanned-places/check-layouts.cjs` loads the four spatial SQL migrations in an in-memory database with a minimal users table. It runs the actual review and visit services. It checks plan receipts, grant expiry on plan changes, owner isolation, preview redaction, idempotent saves, version revocation, immutable observations and cleanup on withdrawal. The second visit has an independent floor plan. Saving its unlinked draft must succeed, while linking observations and previewing it must fail.
- Compass’s `scripts/test-layouts.mjs` runs the private packet reader and layout renderer in Chromium at 390 × 844. It checks each original dot count, linked displacement, door bounds, return to Observed and unchanged source data. At least one linked move must be exercised. Total tag and move counts depend on the replay.

The two visits reuse one simulated pose. The room, confirmation, door and design are synthetic. This test measures data handling and rendering. It cannot verify recognition accuracy, real room registration, physical clearance, device behavior, browser sign-in or a deployed HTTP service. No real account or production database is required.
