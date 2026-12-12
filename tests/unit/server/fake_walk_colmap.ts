/**
 * A COLMAP that is an executable, for a route test that has to see a walk's camera solve finish: it answers `-h`, lets
 * extraction and matching pass, and has the first `mapper` place every picture it finds along a line. `COLMAP_BIN` is a
 * one-line shell script that runs this with the command line it was given.
 *
 * Not a test file: `npm run test:server` runs only `*.test.ts`. It reads and writes the folders the command line names.
 */
import { answerHelp } from './colmap_help_fixtures.ts'
import { encodeCamerasBin, encodeImagesBin, encodePoints3DBin } from './colmap_model_fixtures.ts'
import * as fs from 'node:fs/promises'

const args = process.argv.slice(2)
if (await answerHelp(args)) process.exit(0)
const value = (flag: string): string => args[args.indexOf(flag) + 1]!

// A test that needs a solve still running names the stage to stop in, until the server stops this process.
if (args[0] === process.env['FAKE_WALK_COLMAP_HANG_ON']) await new Promise<never>(() => setInterval(() => {}, 1000))

// The second mapper grows the first one's model. This one leaves it nothing, so the first is the answer.
if (args[0] === 'mapper' && !args.includes('--input_path')) {
  const names = (await fs.readdir(value('--image_path'))).filter((name) => name.endsWith('.jpg')).sort()
  const model = `${value('--output_path')}/0`
  await fs.mkdir(model, { recursive: true })
  await fs.writeFile(`${model}/images.bin`, encodeImagesBin(names.map((name, i) => ({ id: i + 1, q: [1, 0, 0, 0], t: [-0.4 * i, 0, 0], cam: 1, name }))))
  await fs.writeFile(`${model}/cameras.bin`, encodeCamerasBin([{ id: 1, w: 640, h: 480, params: [500, 320, 240, 0] }]))
  await fs.writeFile(`${model}/points3D.bin`, encodePoints3DBin(400))
}
