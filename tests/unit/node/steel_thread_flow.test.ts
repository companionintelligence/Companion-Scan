/**
 * The steel thread's pure parts of the flow (scripts/lib/steel-thread/poll.ts, args.ts, report.ts): the polling loop and
 * its timeout, the command line's rules and defaults, and the record and summary of a run. The clock and the sleep are
 * passed in, so nothing waits and nothing touches the network.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/steel_thread_flow.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseArgs, USAGE, UsageError } from '../../../scripts/lib/steel-thread/args.ts'
import { pollUntil, PollTimeout } from '../../../scripts/lib/steel-thread/poll.ts'
import { buildRunReport, REPORT_FORMAT, type RoomReport, StepLog, summaryLines } from '../../../scripts/lib/steel-thread/report.ts'

function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let clock = 0
  const slept: number[] = []
  return {
    now: () => clock,
    sleep: async (ms: number) => {
      slept.push(ms)
      clock += ms
    },
    slept,
  }
}

test('the polling loop asks again until the answer is settled, and says how many checks it took', async () => {
  const clock = fakeClock()
  let calls = 0
  const result = await pollUntil({
    what: 'a job', timeoutMs: 10_000, intervalMs: 1000, now: clock.now, sleep: clock.sleep,
    check: async () => {
      calls++
      return calls < 3 ? { done: false, detail: `status ${calls}` } : { done: true, value: 'done' }
    },
  })
  assert.equal(result.value, 'done')
  assert.equal(result.attempts, 3)
  assert.equal(result.elapsedMs, 2000)
  assert.deepEqual(clock.slept, [1000, 1000])
})

test('the polling loop gives up at its timeout, naming what it waited for and the last thing it heard', async () => {
  const clock = fakeClock()
  await assert.rejects(
    pollUntil({ what: 'the job j1', timeoutMs: 2500, intervalMs: 1000, now: clock.now, sleep: clock.sleep, check: async () => ({ done: false, detail: 'status queued' }) }),
    (error) => error instanceof PollTimeout && error.message === 'the job j1 was not settled within 2500 ms: status queued',
  )
  assert.deepEqual(clock.slept, [1000, 1000, 500], 'the last pause is cut short at the timeout')
})

test('a check that fails stops the wait at once, and its own error is the one reported', async () => {
  const clock = fakeClock()
  let calls = 0
  await assert.rejects(
    pollUntil({ what: 'x', timeoutMs: 5000, intervalMs: 1000, now: clock.now, sleep: clock.sleep, check: async () => { calls++; throw new Error('HTTP 500') } }),
    /HTTP 500/,
  )
  assert.equal(calls, 1)
})

test('the command line has the defaults the steel thread runs with', () => {
  const options = parseArgs([])
  assert.equal(options.server, 'http://127.0.0.1:19100')
  assert.deepEqual(options.seeds, [1, 2])
  assert.equal(options.noise, 'medium')
  assert.equal(options.keyframes, 6)
  assert.deepEqual(options.rooms, ['living-rect', 'office-l', 'bedroom-narrow'])
  assert.equal(options.timeoutMs, 240000)
  assert.equal(options.intervalMs, 1000)
  assert.equal(options.out, null)
  assert.equal(options.help, false)
})

test('the options are read as given, and the server is kept to its origin', () => {
  const options = parseArgs(['--server', 'http://127.0.0.1:19100/', '--seeds', '3,4', '--noise', 'none', '--rooms', 'office-l', '--keyframes=4', '--timeout-ms', '5000', '--interval-ms', '250', '--out', 'x.json'])
  assert.equal(options.server, 'http://127.0.0.1:19100')
  assert.deepEqual(options.seeds, [3, 4])
  assert.equal(options.noise, 'none')
  assert.deepEqual(options.rooms, ['office-l'])
  assert.equal(options.keyframes, 4)
  assert.equal(options.timeoutMs, 5000)
  assert.equal(options.intervalMs, 250)
  assert.equal(options.out, 'x.json')
})

test('a wrong option is refused, and the message names the option', () => {
  const refused: Array<[string[], string]> = [
    [['--seeds', 'x'], '--seeds'],
    [['--seeds'], '--seeds needs a value'],
    [['--noise', 'loud'], '--noise'],
    [['--server', 'ftp://127.0.0.1:19100'], '--server'],
    [['--server', 'not a url'], '--server'],
    [['--server', 'https://example.org'], '--server'],
    [['--server', 'http://user@localhost/'], '--server'],
    [['--server', 'http://127.0.0.1/path'], '--server'],
    [['--rooms', 'attic'], '--rooms'],
    [['--keyframes', '0'], '--keyframes'],
    [['--keyframes', '2001'], '--keyframes'],
    [['--timeout-ms', '0'], '--timeout-ms'],
    [['--bogus', '1'], 'unknown option --bogus'],
    [['stray'], 'unexpected argument "stray"'],
  ]
  for (const [argv, text] of refused) {
    assert.throws(() => parseArgs(argv), (error) => error instanceof UsageError && error.message.includes(text), argv.join(' '))
  }
})

test('--help asks for the usage, which names the options and the no-noise control', () => {
  assert.equal(parseArgs(['--help']).help, true)
  for (const name of ['--server', '--seeds', '--noise', '--rooms', '--keyframes', '--timeout-ms', '--interval-ms', '--out']) assert.ok(USAGE.includes(name), name)
  assert.ok(USAGE.includes('none is the control'))
})

test('a step log is ok only when every step is, and a failure keeps its cause', () => {
  const log = new StepLog()
  log.record('a', true, 'fine', undefined, 3)
  log.record('b', false, 'upload answered 500: boom', undefined, 4)
  assert.equal(log.ok, false)
  assert.deepEqual(log.failures.map((step) => [step.name, step.detail]), [['b', 'upload answered 500: boom']])
})

test('a run with no rooms is not ok, and its summary says so', () => {
  const report = buildRunReport({ startedAt: 'a', finishedAt: 'b', server: {}, options: {}, contract: {}, rooms: [] })
  assert.equal(report.format, REPORT_FORMAT)
  assert.equal(report.ok, false)
  assert.match(summaryLines(report).at(-1)!, /FAIL.*0 of 0 rooms passed/)
})

test('the summary names each failing step with its cause, and prints the scores of a room that was scored', () => {
  const room: RoomReport = {
    seed: 1, noise: 'medium', roomId: 'living-rect', title: 'Living room', placeId: 'proj-1', worldSlug: 'project-proj-1', ok: false,
    steps: [
      { name: 'upload[scan-a]', ok: true, ms: 1, detail: 'stored' },
      { name: 'upload[scan-b]', ok: false, ms: 1, detail: 'the server kept 10 bytes of a 20-byte GLB' },
    ],
    scores: { server: { count: 9, f1At25: 0.74, f1At50: 0.53 } } as unknown as RoomReport['scores'],
    identity: null,
    calibration: null,
  }
  const report = buildRunReport({ startedAt: 'a', finishedAt: 'b', server: {}, options: {}, contract: {}, rooms: [room] })
  const lines = summaryLines(report)
  assert.ok(lines.some((line) => line.includes('FAIL') && line.includes('upload[scan-b]') && line.includes('the server kept 10 bytes')), lines.join('\n'))
  assert.ok(lines.some((line) => line.includes('server: F1@.25 0.74  F1@.5 0.53')), lines.join('\n'))
  assert.equal(report.ok, false)
  assert.equal(lines.at(-1), 'FAIL  0 of 1 rooms passed')
})
