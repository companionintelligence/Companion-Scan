/**
 * Room evaluation harness: scores predictions (boxes, planes, named distances) against hand-checked rooms and prints
 * F1 and AP at overlap thresholds, identity across scans, layout and scale error. docs/testing/EVALUATION_ROOMS.md has the
 * formats, the definitions and what the synthetic rooms do and do not show.
 *
 *   node scripts/eval-rooms.mjs --synthetic --seed 1                 # the three synthetic rooms, medium noise
 *   node scripts/eval-rooms.mjs --synthetic --noise all --json out.json
 *   node scripts/eval-rooms.mjs --truth test-data/eval-rooms/truth --pred test-data/eval-rooms/pred/my-pipeline
 *   node scripts/eval-rooms.mjs --help
 *
 * The code is in scripts/lib/eval-rooms/ (TypeScript, erasable syntax only, no dependencies).
 */
import { main } from './lib/eval-rooms/cli.ts'

process.exitCode = main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
})
