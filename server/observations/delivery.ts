import type { Hono, Context } from 'hono'
import { isJsonContentType, readTextCapped } from '../wp-a-body.ts'
import type { ScanOwner } from '../scan_owner.ts'
import { record, validObservation, validObservationId } from './evidence.ts'
import type { ObservationStore } from './store.ts'

async function json(c: Context, limit: number): Promise<unknown> {
  if (!isJsonContentType(c.req.header('Content-Type'))) return null
  const text = await readTextCapped(c.req.raw, limit)
  try { return text && JSON.parse(text) } catch { return null }
}

export function registerDelivery(
  app: Hono, privateApi: Hono<{ Variables: { owner: ScanOwner } }>,
  store: ObservationStore, allowed: (email:string)=>boolean, now: ()=>number,
) {
  privateApi.post('/delivery/:action{reserve|cancel|status}', async c => {
    const body = await json(c,512)
    if (!record(body) || typeof body.id !== 'string' || !validObservationId(body.id) ||
      typeof body.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(body.fingerprint)) {
      return c.json({error:'Check the delivery reference.'},400)
    }
    const owner = c.get('owner')
    const action = c.req.param('action')
    if (action === 'reserve') {
      const result = store.reserveDelivery(owner,body.id,body.fingerprint,now())
      return result ? c.json(result) : c.json({error:'Check existing deliveries first.'},409)
    }
    return c.json(store.deliveryState(owner,body.id,body.fingerprint,now(),action==='cancel'))
  })

  // No ambient login, cookies or redirects. Only the single-use job grants a
  // write. Possessing one cannot disclose whether an unrelated item exists.
  app.post('/api/scan/observation-delivery', async c => {
    c.header('Cache-Control','private, no-store')
    const grant = c.req.header('X-Scan-Delivery') ?? ''
    if (c.req.header('Authorization') || c.req.header('Cookie') || !/^[0-9a-f]{64}$/.test(grant) ||
        !store.deliveryAllowed(grant,now(),allowed)) return c.body(null,403)
    const body = await json(c,4 * 1024 * 1024)
    if (!validObservation(body) || !store.deliver(grant,body,now(),allowed)) return c.body(null,403)
    return c.body(null,204)
  })
}
