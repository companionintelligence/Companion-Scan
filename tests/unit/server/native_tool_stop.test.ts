/**
 * A native tool a job started stops with the server, and a restart does not run a second copy beside it.
 *
 * Brush, Spirula, splat-transform and COLMAP were started without a process group of their own, so what the server did
 * when it stopped (server/subprocess.ts `stopProcessGroupsOnExit`) and what its next boot did before it requeued the
 * jobs it found unfinished (`stopLeftoverProcessGroups`) never reached them. A tool that writes nothing to its pipes,
 * so never dies of a broken one, kept the GPU or the CPU after `node --watch` or a crash, and the restarted server
 * requeued its job and started another beside it.
 *
 * The tool here is a shell script that stands in for the node binary splat-finish runs (SPLAT_FINISH_NODE). It writes
 * only its pid, to a file of its own, and sleeps. The server is the real one the harness starts, twice, on one folder.
 *
 * POSIX only: there are no process groups on Windows here.
 *
 * Run: node --test tests/unit/server/native_tool_stop.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import { scanIdFor } from '../../../server/scan_id.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { runCommand } from '../../../server/subprocess.ts'
import { gone, isRunning, recordWritten } from './fake_worker.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const skip = process.platform === 'win32'
const SESSION = 'sess-native-stop'
const BASE = '1700000000003_native'

/** The smallest valid GLB: a header and an asset-only JSON chunk. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

interface Box {
  dir: string
  env: Record<string, string>
  /** The pids the tool has been started with, oldest first. */
  runs(): Promise<number[]>
  /** Resolves with the pids once the tool has been started `count` times. */
  started(count: number): Promise<number[]>
}

/** A folder holding the stand-in tool, and the environment that makes the server run it for splat-finish. */
async function toolBox(): Promise<Box> {
  const dir = await makeTempDir({ prefix: 'native-stop-' })
  const log = `${dir}/runs`
  const tool = `${dir}/silent-tool.sh`
  // Silent: it writes nothing to its stdout or stderr, so a server that is gone cannot kill it with a broken pipe.
  await fs.writeFile(tool, `#!/bin/sh\necho $$ >> '${log}'\nexec sleep 600\n`)
  await fs.chmod(tool, 0o755)
  const runs = async () => {
    const text = await fs.readFile(log, 'utf8').catch(() => '')
    return text.split('\n').filter(Boolean).map(Number)
  }
  return {
    dir,
    env: { SPLAT_FINISH_NODE: tool },
    runs,
    started: async (count) => {
      const until = Date.now() + 45_000
      for (;;) {
        const pids = await runs()
        if (pids.length >= count) return pids
        if (Date.now() > until) throw new Error(`the tool was started ${pids.length} time(s), not ${count}`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    },
  }
}

/** Boots the server on `box.dir`, with the scan whose splat the job finishes in place the first time. */
function boot(box: Box, first: boolean): Promise<RunningServer> {
  return startServer(box.env, first
    ? async ({ scansDir, sessionsDir }) => {
      await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
      await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
      await fs.writeFile(`${scansDir}/${BASE}.glb`, glb())
      await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
      await fs.writeFile(`${scansDir}/${BASE}.splat.ply`, 'ply\nformat ascii 1.0\nend_header\n')
    }
    : undefined, { appDir: box.dir })
}

async function queueFinish(server: RunningServer): Promise<void> {
  const reply = await server.post('/worlds/default/jobs', { type: 'splat-finish', scanId: scanIdFor(`${BASE}.glb`) })
  assertEquals(reply.status, 202, `${reply.text}\n${server.log()}`)
}

/** The process group `pid` is in. */
async function groupOf(pid: number): Promise<number> {
  const out = await runCommand('ps', { args: ['-o', 'pgid=', '-p', String(pid)], stdin: 'null' })
  return Number(new TextDecoder().decode(out.stdout).trim())
}

function killAll(pids: number[]): void {
  for (const pid of pids) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch { /* not a group leader, or gone */ }
    try {
      process.kill(pid, 'SIGKILL')
    } catch { /* gone */ }
  }
}

test('a tool the server started leads a group of its own, which the server records', { skip }, async () => {
  const box = await toolBox()
  let server: RunningServer | null = null
  try {
    server = await boot(box, true)
    await queueFinish(server)
    const [pid] = await box.started(1)
    assertEquals(await groupOf(pid!), pid, 'the tool leads a process group of its own, so a stop reaches it and what it starts')
    await recordWritten(`${box.dir}/worker-groups`, pid!)
    const record = JSON.parse(await fs.readFile(`${box.dir}/worker-groups/${pid}.json`, 'utf8')) as { pid: number; command: string[] }
    assertEquals(record.pid, pid, 'and its group is on record, for the next boot to stop if this server is killed')
  } finally {
    await server?.stop()
    killAll(await box.runs())
    await fs.rm(box.dir, { recursive: true, force: true })
  }
})

test('stopping the server stops the tool, and the restart runs one copy', { skip }, async () => {
  const box = await toolBox()
  let server: RunningServer | null = null
  try {
    server = await boot(box, true)
    await queueFinish(server)
    const [first] = await box.started(1)
    await server.stop() // SIGTERM, as `node --watch` sends it
    server = null
    assert(await gone(first!, 5_000), `the tool ${first} was still running after the server stopped`)

    server = await boot(box, false)
    const [, second] = await box.started(2)
    assertEquals(isRunning(first!), false, 'the first tool is not running beside the second')
    assert(isRunning(second!), 'the requeued job runs')
    assertEquals((await box.runs()).filter(isRunning).length, 1, 'one copy of the tool is running')
    // The job the boot requeued is started after the groups are set up, so it is stopped with this server too.
    assertEquals(await groupOf(second!), second, 'the requeued job\'s tool leads a group of its own')
    await server.stop()
    server = null
    assert(await gone(second!, 5_000), `the requeued job's tool ${second} was still running after its server stopped`)
  } finally {
    await server?.stop()
    killAll(await box.runs())
    await fs.rm(box.dir, { recursive: true, force: true })
  }
})

test('a server that was killed outright leaves a tool the next boot stops before it requeues the job', { skip }, async () => {
  const box = await toolBox()
  let server: RunningServer | null = null
  try {
    server = await boot(box, true)
    await queueFinish(server)
    const [first] = await box.started(1)
    await recordWritten(`${box.dir}/worker-groups`, first!)
    const { serverPid } = JSON.parse(await fs.readFile(`${box.dir}/worker-groups/${first}.json`, 'utf8')) as { serverPid: number }
    // No handler runs for a SIGKILL: only the record is left of the server, and the tool is still running.
    process.kill(serverPid, 'SIGKILL')
    await server.stop()
    server = null
    assert(isRunning(first!), 'the tool outlives a server that is killed outright')

    server = await boot(box, false)
    // Boot stops it before it requeues, so the tool is gone by the time the server listens.
    assertEquals(isRunning(first!), false, 'the next boot stopped the tool before it requeued the job')
    assertStringIncludes(server.log(), `[workers] stopped process group ${first}, left running by server ${serverPid}`)
    const [, second] = await box.started(2)
    assert(isRunning(second!), 'the requeued job runs')
    assertEquals((await box.runs()).filter(isRunning).length, 1, 'one copy of the tool is running')
  } finally {
    await server?.stop()
    killAll(await box.runs())
    await fs.rm(box.dir, { recursive: true, force: true })
  }
})
