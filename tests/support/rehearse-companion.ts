/** Disposable Scan server + synthetic walks. No devices, real accounts, or production Hub. */
import { startSceneFixture, type HubBody } from '../unit/server/scene_agent_fixture.ts'
import { rehearsals } from './companion-cases.ts'
import { briefKind } from '../../src/shared/scene-tasks.ts'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values } = parseArgs({ options: {
  model: { type: 'string' }, port: { type: 'string', default: '11434' },
  followups: { type: 'boolean', default: false }, scene: { type: 'string' },
} })
const port = Number(values.port)
assert(Number.isInteger(port) && port > 0 && port < 65536)
const model = values.model
if (model) assert(/^[a-z0-9._-]+(:[a-z0-9._-]+)?$/i.test(model) && !/cloud/i.test(model), 'Use a local model')
async function complete(body: HubBody) {
  const res = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, model, temperature: 0, ...(/^qwen[34]/i.test(model!) ? { reasoning_effort: 'none' } : {}) }),
    redirect: 'error', signal: AbortSignal.timeout(75_000),
  })
  assert.equal(res.status, 200)
  return res.json()
}

const selected = rehearsals.filter(s => !values.scene || s.title.toLowerCase().includes(values.scene.toLowerCase()))
assert(selected.length, 'Unknown scenario. Choose words from a rehearsal title.')
const fx = await startSceneFixture(model ? complete : undefined)
try {
  for (const scene of selected) {
    const history: { role: string; content: string }[] = []
    for (const question of values.followups ? [scene.question, scene.follow] : [scene.question]) {
      const followUp = history.length > 0
      const tags = followUp && 'after' in scene ? scene.after : scene.tags
      const observations = new Map<string, {kind: string; count: number; uncertain: number}>()
      for (const tag of tags) {
        const kind = briefKind(tag.replace(/\?$/, ''))
        assert.notEqual(kind, 'object', tag)
        const row = observations.get(kind) ?? { kind, count: 0, uncertain: 0 }
        row.count++
        if (tag.endsWith('?')) row.uncertain++
        observations.set(kind, row)
      }
      const live = { observations: [...observations.values()], truncated: false, tracking: true, photos: 12,
        planes: scene.task === 'garden' || 'outdoors' in scene ? null : { floors: 1, walls: 3, ceilings: 0 } }
      const before = Date.now()
      const response = await fetch('http://127.0.0.1:' + fx.server.port + '/capture/ask', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(95_000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + fx.bearer },
        body: JSON.stringify({ live, history, question }),
      })
      const reply = await response.json() as {
        answer?: string; code?: string; toolsUsed?: string[]; mode?: string; actions?: {id: string}[]
      }
      const ok = response.ok && typeof reply.answer === 'string' && !!reply.answer.trim()
      console.log(JSON.stringify({ title: scene.title, tags, engine: model || 'scripted',
        question, status: response.status, ms: Date.now() - before, mode: reply.mode,
        tools: reply.toolsUsed, actions: reply.actions?.map((a: {id: string}) => a.id),
        answer: ok ? reply.answer : undefined, error: ok ? undefined : reply.code || 'empty' }))
      if (!ok) { process.exitCode = 1; break }
      for (const action of reply.actions ?? []) {
        if (action.id.startsWith('find:')) assert(observations.has(action.id.slice(5)), 'Unknown target in ' + scene.title)
      }
      // These answers must come from current evidence even when using a local model.
      if (followUp && 'check' in scene) {
        assert.equal(reply.mode, 'evidence', scene.title)
        assert(reply.answer!.includes(scene.check.phrase), scene.title + ' — ' + reply.answer)
        const expected = 'find' in scene.check ? ['find:' + scene.check.find] : []
        assert.deepEqual(reply.actions?.map(a => a.id).filter(id => id.startsWith('find:')), expected, scene.title)
      }
      history.push({ role: 'user', content: question }, { role: 'assistant', content: reply.answer!.slice(0, 1000) })
    }
  }
} finally { await fx.stop() }
