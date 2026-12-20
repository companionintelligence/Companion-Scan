/** Read a meta-scene-replay suite. Run the scanner projection, API schema,
 * deterministic count handler and local camera command on the same anchors.
 * Unclassified volumes are reported separately and never counted as tasks.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askScene, summarizeWalk } from '../src/agents/scene-client.ts'
import { liveFacts, liveQuestion } from '../server/scene_agent/scene.ts'
import { evidenceAnswer } from '../server/scene_agent/evidence.ts'

const root = process.argv[2]
if (!root) throw new Error('Expected a replay directory with suite.json')
const read = (...parts) => JSON.parse(readFileSync(join(root, ...parts), 'utf8'))
const queries = new Map([
  ['wall art', 'artworks'], ['storage', 'storage units'], ['screen', 'screens'],
  ['lamp', 'lamps'], ['bed', 'beds'], ['couch', 'couches'], ['table', 'tables'],
])
const rooms = []
const suite = read('suite.json')
if (suite.runs.length !== 9 || new Set(suite.runs.map(r => r.name)).size !== 9)
  throw new Error('Expected nine different rooms')
for (const run of suite.runs) {
  if (!run.simulated || !/^[a-z-]+$/i.test(run.name)) throw new Error('Invalid simulator room')
  const { objects } = read(run.name, 'expected.json')
  const { planes } = read(run.name, 'room.json')
  if (objects.length !== run.objects || planes.length !== run.planes) throw new Error('Mismatched room')
  const surfaceCount = label => planes.filter(p => p.label === label).length
  const surfaces = { floors: surfaceCount('Floor'), walls: surfaceCount('Wall'), ceilings: surfaceCount('Ceiling') }
  const live = summarizeWalk(objects, () => false, true, run.poses, surfaces)
  const labels = objects.map(o => o.label.toLowerCase())
  const target = { live, walkLabels: () => labels }
  function count(question) {
    const input = liveQuestion.parse({ question, live })
    return evidenceAnswer(liveFacts(input.live, 'overview'), input.question)
  }
  const checks = []
  for (const label of new Set(labels)) {
    if (['other', 'unlabelled volume'].includes(label)) continue
    const phrase = queries.get(label)
    if (!phrase) throw new Error('Choose a user phrase for ' + label)
    const expected = labels.filter(x => x === label).length
    const question = 'How many ' + phrase + ' are there?'
    const reply = count(question)
    const action = await askScene(target, 'Find the ' + phrase, [], new AbortController().signal)
    checks.push({ label, question, expected, answer: reply?.answer ?? null,
      counted: reply?.kind === label && reply.answer.startsWith('I found ' + expected + ' match'),
      action: action.cameraAction ?? null, found: action.local && action.cameraAction === 'find:' + label })
  }
  const coverage = Object.entries(surfaces).map(([plural, expected]) => {
    const name = plural.slice(0, -1)
    const question = 'How many ' + name + ' planes did you detect?'
    const reply = count(question)
    return { question, expected, answer: reply?.answer ?? null,
      counted: !!reply?.answer.includes('detected ' + expected + ' ' + name + ' plane') }
  })
  const absent = await askScene(target, 'Highlight the red couches', [], new AbortController().signal)
  if (!absent.local || absent.cameraAction) throw new Error('Incorrect highlight in ' + run.name)
  rooms.push({ name: run.name, surfaces, checks, coverage, unknown: labels.filter(x => !queries.has(x)).length })
}
const checks = rooms.flatMap(r => r.checks)
const coverage = rooms.flatMap(r => r.coverage)
const totals = { categories: checks.length, counted: checks.filter(c => c.counted).length,
  found: checks.filter(c => c.found).length, planes: coverage.length, reported: coverage.filter(c => c.counted).length,
  unknown: rooms.reduce((sum, r) => sum + r.unknown, 0) }
console.log(JSON.stringify({ rooms, totals }, null, 2))
if (process.argv.includes('--check') && (totals.categories === 0 || totals.counted !== totals.categories ||
  totals.found !== totals.categories || totals.reported !== totals.planes)) process.exitCode = 1
