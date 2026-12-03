/**
 * The refinement's stand-in COLMAP as an executable, for the test that runs the real server (pose_refine_server.test.ts).
 * `FAKE_REFINE_WORLD` names a JSON file `{ truth: [[file, { centre, rotation }], ...] }`. Not a test file.
 */
import * as fs from 'node:fs/promises'

import { answerHelp } from './colmap_help_fixtures.ts'
import { fakeRefineColmap, type TruePose } from './pose_refine_fixtures.ts'

const args = process.argv.slice(2)
// The server reads which options a COLMAP takes from `<command> -h` first (server/colmap/colmap_options.ts): answer as 3.13.
if (await answerHelp(args)) process.exit(0)
// The stand-in keeps the image names between commands, and each command here is a process: keep them beside the world.
const worldPath = process.env.FAKE_REFINE_WORLD!
const world = JSON.parse(await fs.readFile(worldPath, 'utf8')) as { truth: Array<[string, TruePose]> }
const fake = fakeRefineColmap({ truth: new Map(world.truth) })
const namesPath = `${worldPath}.names`
if (args[0] === 'bundle_adjuster') {
  await fake.spawn('colmap', ['feature_extractor', '--image_list_path', namesPath, '--database_path', `${namesPath}.${process.pid}.db`])
}
if (args[0] === 'feature_extractor') await fs.copyFile(args[args.indexOf('--image_list_path') + 1]!, namesPath)
const answer = await fake.spawn('colmap', args)
if (answer.stderr) console.error(answer.stderr)
process.exit(answer.code)
