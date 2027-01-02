import { registerChecks } from './checks.ts'
import type { Context, Hono } from 'hono'
import type { WorldProject } from '../../src/world/types.ts'
import { wantsPreviousLive } from '../../src/shared/previous-live.ts'
import { compareLiveReports, withholdLiveInventory } from './live_comparison.ts'
import { compareVisits, editorComparison } from '../agent_mcp/compare_visits.ts'
import { cutNames } from '../agent_mcp/answer_contract.ts'
import { sceneForTask } from '../agent_mcp/scene_brief.ts'
import type { PlaceSource } from '../agent_mcp/mcp_server.ts'
import { isJsonContentType, readTextCapped } from '../wp-a-body.ts'
import { roomIdeaLabels, wantsRoomIdea } from './room_idea.ts'
import { askSceneHub, sceneHubModels, SceneHubError } from './hub.ts'
import { asksForChanges, boundsFor, checkLiveAnswer, compareScans, evidenceAnswer, followUp, mentionedKinds } from './evidence.ts'
import { savedMemoryAnswer } from './saved_memory.ts'
import { describedAnswer, describedNote, describedSubject, personDescriptions, withoutDescriptions } from './described.ts'
import { captureAnswer } from './capture.ts'
import { savedSightings, sightingQuery, supportingExamples, type SavedSightings } from './saved_sightings.ts'
import { focusAnswer, liveFacts, liveQuestion, savedFacts, savedQuestion, sceneTurn, taskFor } from './scene.ts'

export interface Dependencies {
  worldsDir: string
  agentAvailable(world: WorldProject): boolean
  checkOwner(c: Context): Promise<string | undefined>
  env: (name: string) => string | undefined
  signedIn(c: Context): Promise<boolean>
  findWorld(slug: string): Promise<WorldProject | null>
  canEdit(c: Context, world: WorldProject): Promise<boolean>
  source(c: Context, canRead: (world: WorldProject) => Promise<boolean>): PlaceSource
}

const stale = { error: 'The scene or access changed. Reopen it and ask again.', code: 'stale' }
const invalid = { error: 'Check the question and scene fields.', code: 'invalid' }
const unconfigured = { error: new SceneHubError('unconfigured').message, code: 'unconfigured' }

/** The client supplies either a bounded live snapshot or a saved scan selector, never a model destination. */
export function registerSceneAgent(app: Hono, deps: Dependencies) {
  registerChecks(app, deps)
  app.get('/capture/ask/models', async c => {
    c.header('Cache-Control', 'private, no-store')
    if (c.req.query('token') !== undefined) return c.json({ error: 'Use a session or Authorization header.' }, 403)
    if (!await deps.signedIn(c)) return c.json({ error: 'Sign in to see available models.' }, c.req.header('Authorization') ? 403 : 401)
    const catalog = sceneHubModels(deps.env)
    return catalog ? c.json(catalog) : c.json(unconfigured, 503)
  })
  const handle = (live: boolean) => async (c: Context) => {
    c.header('Cache-Control', 'private, no-store')
    if (c.req.query('token') !== undefined) return c.json({ error: 'Use a session or Authorization header.' }, 403)
    const world = live ? null : await deps.findWorld(c.req.param('slug')!)
    if (!live && !world) return c.json({ error: 'Place unavailable.' }, 404)
    const canRead = async (w: WorldProject) => !!world && w.worldId === world.worldId && w.shareSlug === world.shareSlug &&
      await deps.canEdit(c, w)
    if (world ? !await canRead(world) : !await deps.signedIn(c)) {
      return c.json({ error: 'Sign in or open the Place with editor access.' }, c.req.header('Authorization') ? 403 : 401)
    }
    if (!isJsonContentType(c.req.raw.headers.get('content-type'))) return c.json(invalid, 415)
    const text = await readTextCapped(c.req.raw, 32 * 1024).catch(() => '')
    if (text === null) return c.json(invalid, 413)
    let input: unknown
    try { input = JSON.parse(text) } catch { return c.json(invalid, 400) }
    const parsed = (live ? liveQuestion : savedQuestion).safeParse(input)
    if (!parsed.success) return c.json(invalid, 400)
    const { modelId } = parsed.data
    // A Place edit link alone does not grant access to the operator's model list.
    // Reject the field before looking it up, including on evidence-only paths.
    if (world && modelId !== undefined && !await deps.signedIn(c)) return c.json(invalid, 400)
    const catalog = sceneHubModels(deps.env)
    if (!catalog) return c.json(unconfigured, 503)
    // Stale or fabricated selections must fail even on evidence-only answers.
    if (modelId !== undefined && !catalog.models.includes(modelId))
      return c.json({ error: new SceneHubError('invalid-model').message, code: 'invalid-model' }, 400)
    const source = deps.source(c, canRead)
    const worlds = world ? [world] : []
    const turn = parsed.data
    const correlation = 'live' in turn && turn.live.focus ? { focus: turn.live.focus } : {}
    let changed = false
    try {
      // A fresh request for a room idea resets an earlier inventory topic.
      // Keep explicit task choices and safety questions on their normal paths.
      const task = 'live' in turn && !turn.task && wantsRoomIdea(turn.question, turn.history)
        ? 'overview' : taskFor(turn)
      let compare: (() => ReturnType<typeof compareScans>) | undefined
      let memory: SavedSightings | undefined
      let facts: ReturnType<typeof liveFacts | typeof savedFacts>
      let check: () => Promise<boolean>
      if ('live' in turn) {
        if (turn.previousLive && (!turn.live.tracking || !wantsPreviousLive(turn.question) ||
          turn.history.at(-2)?.role !== 'user' || turn.history.at(-1)?.role !== 'assistant')) {
          return c.json(invalid, 400)
        }
        facts = liveFacts(turn.live, task, turn.question)
        check = () => deps.signedIn(c)
      } else {
        if (!world) return c.json(stale, 409)
        const ids = turn.scanId ? [turn.scanId] : turn.scanIds
        const selected = ids && new Set(ids)
        // Redaction also reads the request's cached scan inputs. Bind them to the selection first.
        const inputs = await source.scans(selected ? { ...world, scans: world.scans.filter(s => selected.has(s.scanId)) } : world)
        if (selected && (inputs.some(row => !selected.has(row.scan.scanId)) || inputs.length !== selected.size ||
          new Set(inputs.map(row => row.scan.scanId)).size !== selected.size)) return c.json(stale, 409)
        check = async () => (modelId === undefined || await deps.signedIn(c)) &&
          !!await source.observationsCurrent?.(world, inputs)
        const { brief, index } = cutNames(await source.redact(sceneForTask(world, inputs, task), worlds))
        facts = savedFacts(brief, inputs.length, index)
        compare = () => compareScans(world, inputs)
        memory = savedSightings(world, inputs, await source.areas(world))
        facts.context.notes.push(...describedNote(memory))
      }
      const safe = await source.redact({ question: turn.question, history: turn.history }, worlds)
      if ('live' in turn && withholdLiveInventory(safe.question)) {
        const reply = await source.redact({
          answer: 'I left the scan details out. Which manual count or list should I use instead?',
          source: 'Your request', evidence: [], actions: [], toolsUsed: [], mode: 'evidence',
        }, worlds)
        if (!await check()) return c.json(stale, 409)
        return c.json({ ...reply, ...correlation })
      }
      const earlier = followUp(task, safe.question, safe.history, memory ? describedSubject(memory) : undefined)
      const focus = ('live' in turn ? turn.live.focus?.kind : undefined) ?? earlier?.kind
      const current = async () => {
        if (!await check()) changed = true
        return !changed
      }
      const { tools, call, actions } = sceneTurn(facts, current)
      const previous = 'live' in turn && turn.previousLive && task !== 'workshop' && wantsPreviousLive(safe.question)
        ? compareLiveReports(turn.previousLive, turn.live) : null
      const diagnostic = task !== 'workshop' && !previous ? captureAnswer(safe.question, facts.diagnostic) : null
      // Redacted before it is matched or cut: a cut through an address would leave a part the redaction does not know.
      const said = memory ? await source.redact(personDescriptions(memory), worlds) : []
      // "It" keeps the words of the earlier questions, "load-bearing" among them, so their limit is kept too.
      const limit = boundsFor(task, [safe.question, ...earlier?.questions ?? []].join('\n').toLowerCase())
      const recall = memory && !diagnostic && task !== 'workshop'
        ? describedAnswer(memory, said, safe.question, earlier, limit) ?? savedMemoryAnswer(memory, safe.question, focus, said)
        : null
      const selected = 'live' in turn && task !== 'workshop' ? focusAnswer(turn.live, safe.question) : null
      const direct: ReturnType<typeof evidenceAnswer> = selected ?? previous ?? diagnostic ?? recall ?? (compare && task !== 'workshop' && asksForChanges(safe.question)
        ? compare() : evidenceAnswer(facts, safe.question, focus, safe.history))
      const subject = focus && facts.index.find(row => row.kind === focus)
      if (direct?.kind) await call('find_kind', { kind: direct.kind }, c.req.raw.signal)
      const replyFromScene = direct ?? await askSceneHub(deps.env, {
        ...safe, history: withoutDescriptions(safe.history), modelId, context: subject ? { ...facts.context, focus: subject } : facts.context, tools, call, current, signal: c.req.raw.signal,
      })
      const result = direct ?? checkLiveAnswer(facts, replyFromScene.answer, safe.question, safe.history) ?? replyFromScene
      // Only observed category names. The editor resolves actual objects in its current scope.
      // An answer from descriptions names other things too ("by the table"), which are not what was asked for.
      const references = recall?.about ? [recall.about] : !live && !diagnostic ? [...mentionedKinds(result.answer.slice(0, 2000))]
        .filter(kind => facts.index.some(row => row.kind === kind)).slice(0, 4) : []
      // Model prose is never a source of target IDs. Only point back to
      // visible sightings in the authorized snapshot. Cards stay out of history.
      const citations = recall?.citations ?? (memory ? supportingExamples(memory, references) : [])
      const idea = roomIdeaLabels(facts.context, safe.question, safe.history)
      const reply = await source.redact({
        ...(citations.length ? { citations } : {}),
        ...(references.length ? { references } : {}),
        ...(recall?.savedText ? { savedText: true } : {}),
        answer: result.answer, toolsUsed: result.toolsUsed, mode: result.mode,
        source: facts.source + (result.mode === 'evidence' ? ' · Scan evidence' : ' · Companion Hub'),
        evidence: idea ?? facts.evidence,
        // Only retain model suggestions when the user actually sees its answer.
        // Direct evidence still owns its explicit Find action.
        actions: result === replyFromScene ? actions() : sceneTurn(facts, current).actions(),
      }, worlds)
      if (!await current()) return c.json(stale, 409)
      return c.json({ ...reply, ...correlation })
    } catch (error) {
      if (changed || (error instanceof SceneHubError && error.code === 'stale')) return c.json(stale, 409)
      if (error instanceof SceneHubError) {
        const code = error.code
        return c.json({ error: error.message, code },
          code === 'invalid-model' ? 400 : code === 'busy' ? 429 : code === 'timeout' ? 504 : code === 'cancelled' ? 408 : 502)
      }
      // Neither scanner metadata, prompts nor vendor errors belong in HTTP logs.
      return c.json({ error: 'Could not read this scene. Refresh and try again.', code: 'scene-unavailable' }, 503)
    }
  }
  // An editor-only read of the same comparison as MCP, with the exact GLB
  // endpoints for highlighting. No Hub, submitted coordinates or writes.
  const inspect = (sighting: boolean) => async (c: Context) => {
    c.header('Cache-Control', 'private, no-store')
    if (c.req.query('token') !== undefined) return c.json({ error: 'Use a session or Authorization header.' }, 403)
    const world = await deps.findWorld(c.req.param('slug')!)
    if (!world) return c.json({ error: 'Place unavailable.' }, 404)
    const canRead = async (w: WorldProject) => w.worldId === world.worldId && w.shareSlug === world.shareSlug &&
      await deps.canEdit(c, w)
    if (!await canRead(world)) return c.json({ error: 'Open the Place with editor access.' }, 403)
    if (!isJsonContentType(c.req.raw.headers.get('content-type'))) return c.json(invalid, 415)
    const body = await readTextCapped(c.req.raw, sighting ? 32 * 1024 : 4096).catch(() => '')
    if (body === null) return c.json(invalid, 413)
    let input: unknown
    try { input = JSON.parse(body) } catch { return c.json(invalid, 400) }
    try {
      const source = deps.source(c, canRead)
      if (sighting) {
        const parsed = sightingQuery.safeParse(input)
        if (!parsed.success) return c.json(invalid, 400)
        const { reference, fromReference, scanIds } = parsed.data
        const ids = scanIds && new Set(scanIds)
        const inputs = await source.scans(ids ? { ...world, scans: world.scans.filter(s => ids.has(s.scanId)) } : world)
        if (ids && (inputs.length !== ids.size || inputs.some(i => !ids.has(i.scan.scanId)) ||
            new Set(inputs.map(i => i.scan.scanId)).size !== ids.size)) return c.json(stale, 409)
        const { rows } = savedSightings(world, inputs, await source.areas(world))
        const matches = rows.filter(row => row.citation.reference === reference)
        if (matches.length !== 1) return c.json(stale, 409)
        const { scanId, targetId } = matches[0]!.observation
        // Resolve both sides from one authorized revision. Never substitute the
        // newest item with this label, or trust coordinates from the client.
        let from
        if (fromReference) {
          const origins = rows.filter(row => row.citation.reference === fromReference)
          const origin = origins[0], hit = matches[0]!
          if (origins.length !== 1 || !origin?.point || !hit.point || origin === hit ||
              origin.citation.needsReview || hit.citation.needsReview || origin.point.scope !== hit.point.scope)
            return c.json(stale, 409)
          const sameVisit = origin.observation.scanId === scanId
          if (sameVisit ? origin.objectId === hit.objectId : origin.objectId !== hit.objectId ||
              origin.time >= hit.time || (origin.point.session && origin.point.session === hit.point.session))
            return c.json(stale, 409)
          from = { reference: fromReference, scanId: origin.observation.scanId, targetId: origin.observation.targetId }
        }
        const result = await source.redact({ reference, scanId, targetId, ...(from && { from }) }, [world])
        if (!await source.observationsCurrent?.(world, inputs)) return c.json(stale, 409)
        return c.json(result)
      }
      const parsed = editorComparison.safeParse(input)
      if (!parsed.success) return c.json({ error: 'Choose two dated scans.' }, 400)
      const scans = await source.scans(world)
      const result = compareVisits(world, scans, parsed.data, true)
      const safe = cutNames(await source.redact(result, [world]))
      if (!await source.observationsCurrent?.(world, scans)) return c.json(stale, 409)
      return c.json(safe)
    } catch {
      return c.json({ error: 'Could not compare visits. Reopen the Place.' }, 503)
    }
  }

  app.post('/worlds/:slug/ask-evidence', inspect(true))
  app.post('/worlds/:slug/visit-comparison', inspect(false))
  app.post('/capture/ask', handle(true))
  app.post('/worlds/:slug/ask', handle(false))
}
