import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { allowedChecks, checkedChoice, nextChecks } from '../../src/shared/draft-review.ts'
import { isJsonContentType, readTextCapped } from '../wp-a-body.ts'
import { askSceneHub, SceneHubError } from './hub.ts'

const percent = z.number().int().min(0).max(100)
const request = z.object({
  modelId: z.string().min(1).max(200).optional(),
  stats: z.object({
    toleranceMm: z.number().int().refine(n => [5,10,20,30,50,75,100,150,250].includes(n)),
    edits: z.number().int().min(0).max(130),
    beforeObserved: percent, afterObserved: percent,
    beforeSupported: percent, afterSupported: percent,
    issue: z.enum(['gap','offset','none']),
  }).strict(),
}).strict()

/** No scene path, chat history, names, URLs, mesh data, write actions or tool calls.
 * Treat the model as a ranker of locally verifiable next steps. */
export function registerDraftReview(app: Hono, env: (key:string) => string | undefined,
  owner: (c:Context) => Promise<string | undefined>) {
  app.post('/capture/ask/draft-review', async c => {
    c.header('Cache-Control','private, no-store')
    if (c.req.query('token') !== undefined || !c.req.header('X-Scan-Owner')) return c.json({code:'account'},403)
    const account = await owner(c)
    if (!account) return c.json({code:'account'},403)
    if (!isJsonContentType(c.req.raw.headers.get('content-type'))) return c.json({code:'invalid'},415)
    const text = await readTextCapped(c.req.raw, 1024).catch(() => '')
    if (text === null) return c.json({code:'invalid'},413)
    let body: unknown
    try { body = JSON.parse(text) } catch { return c.json({code:'invalid'},400) }
    const parsed = request.safeParse(body)
    if (!parsed.success) return c.json({code:'invalid'},400)
    const { stats, modelId } = parsed.data
    const current = async () => !c.req.raw.signal.aborted && await owner(c) === account
    try {
      const choices = allowedChecks(stats).map(id => ({id, action:nextChecks[id]}))
      const result = await askSceneHub(env, {
        modelId, signal:c.req.raw.signal, current, tools:[], call:async () => { throw new SceneHubError('invalid') },
        context:{ stats, choices },
        question:'Choose the single most useful next inspection for this room draft. Observed is the percentage of measured points near the design. Supported is the percentage of design samples near measured points. Both use the same tolerance. A gap may need a new view. When an edit worsens agreement consider comparing with the original. Return only one lowercase id from choices without punctuation.',
      })
      if (!await current()) return c.json({code:'stale'},409)
      const choice = checkedChoice(stats,result.answer.trim().toLowerCase())
      if (!choice || result.toolsUsed.length) return c.json({code:'unverified'},502)
      return c.json({choice})
    } catch (error) {
      const code = error instanceof SceneHubError ? error.code : 'unavailable'
      return c.json({code}, code === 'invalid-model' ? 400 : code === 'stale' ? 409 :
        code === 'busy' ? 429 : code === 'timeout' ? 504 : code === 'cancelled' ? 408 : 503)
    }
  })
}
