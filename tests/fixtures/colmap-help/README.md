# COLMAP help fixtures

What `colmap <command> -h` printed, for `tests/unit/server/colmap_options.test.ts` and the runner tests that read a
COLMAP's options the way `server/colmap/colmap_options.ts` does.

From the repository root run `node --test tests/unit/server/colmap_options.test.ts` to verify option selection against the [captured help](../../unit/server/colmap_options.test.ts). This checks CLI compatibility without solving a scene. For a reconstruction run follow [COLMAP setup](../../../docs/operations/COLMAP_SETUP.md) and record the actual executable and version separately.

`4.1.1/` is Homebrew's COLMAP 4.1.1 (`/opt/homebrew/Cellar/colmap/4.1.1_3`, built without CUDA) on an Apple M2 Max,
captured on 2026-12-02 with `colmap <command> -h 2>&1`, one file per command the stages run. Only trailing spaces were
removed. That build prints its help on stderr.

There is no 3.13 capture: no 3.13 binary was at hand. The tests build a 3.13 help from the option names the code
documents for 3.13 (`colmap313Help` in `tests/unit/server/colmap_help_fixtures.ts`).
