import { Hono, type Context } from 'hono'
import { registerDelivery } from './delivery.ts'
import { OBSERVATIONS_PATH } from '../../src/shared/field-observation.ts'
import type { ScanOwner } from '../scan_owner.ts'
import { isJsonContentType, readTextCapped } from '../wp-a-body.ts'
import { OBSERVATION_BYTES, previewOf, record, validObservation } from './evidence.ts'
import { buildObservationBrief, selection } from './brief.ts'
import type { ObservationDetail, ObservationStore } from './store.ts'
import { observationView } from './view.ts'
import { validPin } from './work.ts'

const VIEW = '/api/scan/observation-view'

interface Options {
  store: ObservationStore
  /** Must read a verified header or cookie session. Never a URL or Place token. */
  owner: (c: Context) => Promise<ScanOwner | null>
  matches: (c: Context, owner: ScanOwner) => boolean
  allowed: (email: string) => boolean
  now?: () => number
}

function privateResponse(c: Context): void {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
}

async function parse(c: Context, maxBytes: number): Promise<{ data: unknown } | { refusal: Response }> {
  if (!isJsonContentType(c.req.header('Content-Type'))) return { refusal: c.json({ error: 'Expected JSON.' }, 415) }
  try {
    const text = await readTextCapped(c.req.raw, maxBytes)
    if (text === null) return { refusal: c.json({ error: 'The observation is too large.' }, 413) }
    return { data: JSON.parse(text) }
  } catch {
    return { refusal: c.json({ error: 'Could not read this observation.' }, 400) }
  }
}

export function registerObservations(app: Hono, options: Options): void {
  const { store, now = Date.now } = options
  const missing = (c: Context) => c.json({ error: 'Observation unavailable.' }, 404)
  const conflict = (c: Context) => c.json({ error: 'The saved observation changed. Check the server copy.' }, 409)
  const api = new Hono<{ Variables: { owner: ScanOwner } }>()
  api.use('*', async (c, next) => {
    privateResponse(c)
    const owner = await options.owner(c)
    if (!owner?.sub || !options.allowed(owner.email)) return c.json({ error: 'Sign in to sync observations.' }, 401)
    if (!c.req.header('X-Scan-Owner') || !options.matches(c, owner)) {
      return c.json({ error: 'Return to the original scan account.' }, 403)
    }
    c.set('owner', owner)
    await next()
  })

  api.get('/', c => c.json({ observations: store.list(c.get('owner')) }))
  api.post('/', async c => {
    const body = await parse(c, OBSERVATION_BYTES)
    if ('refusal' in body) return body.refusal
    if (!validObservation(body.data)) return c.json({ error: 'Invalid field observation.' }, 400)
    const base = c.req.query('baseUpdatedAt')
    if (base !== undefined && (!/^(?:0|[1-9][0-9]*)$/.test(base) || !Number.isSafeInteger(Number(base)))) {
      return c.json({ error: 'Specify the original observation revision.' }, 400)
    }
    const receipt = store.save(c.get('owner'), body.data, now(), base === undefined ? undefined : Number(base))
    return receipt ? c.json(receipt) : conflict(c)
  })
  api.post('/brief', async c => {
    const body = await parse(c, 1024)
    if ('refusal' in body) return body.refusal
    const selected = selection(body.data)
    if (!selected) return c.json({ error: 'Choose one or two saved observations.' }, 400)
    const rows: ObservationDetail[] = []
    for (const ref of selected) {
      const row = store.read(c.get('owner'), ref.id, now())
      if (!row) return missing(c)
      if (row.observation.updatedAt !== ref.updatedAt ||
          (ref.receivedAt !== undefined && row.receivedAt !== ref.receivedAt)) return conflict(c)
      rows.push(row)
    }
    return c.json(buildObservationBrief(rows))
  })
  api.post('/pair/:action{share|revoke}', async c => {
    const action = c.req.param('action')
    const body = await parse(c, 1024)
    if ('refusal' in body) return body.refusal
    const refs = selection(body.data)
    if (refs?.length !== 2) return c.json({ error: 'Choose two different saved photos.' }, 400)
    const owner = c.get('owner')
    if (action === 'revoke') {
      store.revokePair(owner, refs)
      return c.json({ revoked: true })
    }
    const photos: string[] = []
    for (const ref of refs) {
      const source = store.read(owner, ref.id, now())
      if (!source) return missing(c)
      if (source.observation.updatedAt !== ref.updatedAt ||
          (ref.receivedAt !== undefined && source.receivedAt !== ref.receivedAt)) return conflict(c)
      const preview = await previewOf(source.observation).catch(() => null)
      if (!preview?.photo) return c.json({ error: 'Both captures must contain photos.' }, 422)
      photos.push(preview.photo)
    }
    const issued = now()
    const token = store.issuePair(owner, refs, photos, issued)
    return token ? c.json({ path: VIEW + '#' + token, expiresAt: issued + 3600000 }) : conflict(c)
  })

  store.enableWorkExpiry(now)
  api.post('/pins/list', async (c) => {
    const body = await parse(c, 256)
    if ('refusal' in body) return body.refusal
    const source = record(body.data) && body.data.source
    if (typeof source !== 'string' || !/^[0-9a-f]{64}$/.test(source)) return c.json({ error: 'Choose a plan.' }, 400)
    return c.json({ pins: store.work().pins(c.get('owner'), source) })
  })
  api.post('/pins/move', async (c) => {
    const body = await parse(c, 1024)
    if ('refusal' in body) return body.refusal
    if (!record(body.data) || !validPin(body.data.pin) || !validPin(body.data.previous))
      return c.json({ error: 'Check the manual reference.' }, 400)
    return store.work().move(c.get('owner'), body.data.pin, body.data.previous) ? c.json({ saved: true }) : conflict(c)
  })
  api.on('POST', ['/pins', '/pins/remove'], async (c) => {
    const body = await parse(c, 1024)
    if ('refusal' in body) return body.refusal
    if (!validPin(body.data)) return c.json({ error: 'Check the manual reference.' }, 400)
    return store.work().pin(c.get('owner'), body.data, c.req.path.endsWith('/remove'))
      ? c.json({ saved: true })
      : conflict(c)
  })
  api.get('/team', (c) => c.json(store.work().team(c.get('owner'), now(), options.allowed)))
  api.post('/team/:action{code|cancel|assign|report|revoke|valid}', async (c) => {
    const body = await parse(c, 2048)
    if ('refusal' in body) return body.refusal
    const data = body.data,
      action = c.req.param('action'),
      owner = c.get('owner')
    const invalid = () => c.json({ error: 'Check the task and receiving code.' }, 400)
    if (!record(data)) return invalid()
    if (action === 'valid')
      return c.json({ valid: typeof data.code === 'string' && store.work().activeCode(owner, data.code, now()) })
    if (action === 'code' || action === 'cancel')
      return c.json(store.work().receive(owner, now(), action === 'cancel'))
    if (action === 'assign') {
      const { id, taskId, updatedAt, code } = data
      if (
        typeof id !== 'string' ||
        typeof updatedAt !== 'number' ||
        typeof taskId !== 'string' ||
        typeof code !== 'string' ||
        !/^[a-f0-9]{24}$/.test(code)
      )
        return invalid()
      const source = store.read(owner, id, now())?.observation
      const task = source?.checklist.find((t) => t.id === taskId)
      if (!task || task.text !== data.text || task.review === 'verified' || source?.updatedAt !== updatedAt)
        return conflict(c)
      const result = store
        .work()
        .assign(owner, now(), options.allowed, { id, taskId, updatedAt, code, text: task.text })
      return result ? c.json(result) : conflict(c)
    }
    return typeof data.ticket === 'string' &&
      store.work().change(owner, now(), options.allowed, data.ticket, action === 'revoke')
      ? c.json({ changed: true })
      : missing(c)
  })

  api.get('/:id', c => {
    const item = store.read(c.get('owner'), c.req.param('id'), now())
    return item ? c.json(item) : missing(c)
  })
  api.delete('/:id', c => {
    const revision = c.req.query('updatedAt')
    if (!revision || !/^(?:0|[1-9][0-9]*)$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
      return c.json({ error: 'Specify a saved observation revision.' }, 400)
    }
    return store.forget(c.get('owner'), c.req.param('id'), Number(revision)) ? c.json({ deleted: true }) : conflict(c)
  })
  api.delete('/:id/share', c => store.revoke(c.get('owner'), c.req.param('id')) ? c.json({ revoked: true }) : missing(c))

  api.get('/:id/preview', async c => {
    const item = store.read(c.get('owner'), c.req.param('id'), now())
    if (!item) return missing(c)
    try {
      const evidence = await previewOf(item.observation)
      return c.json({ updatedAt: item.observation.updatedAt, evidence })
    } catch {
      return c.json({ error: 'Photo preview unavailable. No link created.' }, 422)
    }
  })
  api.post('/:id/share', async c => {
    const body = await parse(c, 1024)
    if ('refusal' in body) return body.refusal
    if (!record(body.data) || Object.keys(body.data).some(k => k !== 'minutes' && k !== 'updatedAt') ||
        !Number.isSafeInteger(body.data.updatedAt)) return c.json({ error: 'Specify a saved revision.' }, 400)
    const minutes = body.data.minutes === undefined ? 60 : body.data.minutes
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return c.json({ error: 'Choose 1 to 1440 minutes.' }, 400)
    }
    const owner = c.get('owner')
    const id = c.req.param('id')
    const item = store.read(owner, id, now())
    if (!item) return missing(c)
    if (item.observation.updatedAt !== body.data.updatedAt) return conflict(c)
    const evidence = await previewOf(item.observation).catch(() => null)
    if (!evidence) return c.json({ error: 'Photo preview unavailable. No link created.' }, 422)
    const expiresAt = now() + minutes * 60_000
    const token = store.issue(owner, id, item.observation.updatedAt, evidence, expiresAt)
    return token ? c.json({ path: VIEW + '#' + token, expiresAt }) : conflict(c)
  })
  registerDelivery(app, api, store, options.allowed, now)
  app.route(OBSERVATIONS_PATH, api)

  app.get(VIEW, c => {
    privateResponse(c)
    return observationView(c)
  })
  app.post(VIEW, async c => {
    privateResponse(c)
    const body = await parse(c, 256)
    if ('refusal' in body) return body.refusal
    if (!record(body.data) || typeof body.data.secret !== 'string' || !/^[\w-]{43}$/.test(body.data.secret)) return missing(c)
    const result = store.resolve(body.data.secret, now(), options.allowed)
    return result ? c.json(result) : missing(c)
  })
}
