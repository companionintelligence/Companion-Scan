import { isAndroidShell } from '../../shared/api-base.ts'
import { matchesReceipt, privateRequest, readDraft, type Draft, type ObservationScope } from './observation-store.ts'

import { nativeDelivery } from '../../shared/field-dispatch.ts'
export { nativeDelivery }

const staging = new Set<string>()

export async function packetFor(draft:Draft) {
  if (draft.baseUpdatedAt !== undefined || draft.receivedAt || draft.conflict || draft.queued) throw Error('Use Send for existing captures.')
  const body=JSON.stringify(draft.data)
  const bytes=new TextEncoder().encode(body)
  if (bytes.byteLength>4*1024*1024) throw Error('Use Send for larger files.')
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  const fingerprint=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
  return {body,fingerprint}
}

/** Store only an opaque fingerprint in IndexedDB. No login or grant enters
 * browser storage. Wait for a private receipt even when the OS accepts work. */
export async function beginDelivery(scope:ObservationScope,draft:Draft,body:string) {
  const key=draft.delivery
  if (!key || staging.has(key)) throw Error('Delivery busy')
  staging.add(key)
  try { await stageDelivery(scope,draft,body) }
  finally { staging.delete(key) }
}

async function stageDelivery(scope:ObservationScope,draft:Draft,body:string) {
  const plugin=nativeDelivery()
  const origin=scope.owner?.server
  const {id,updatedAt}=draft.data
  const reference={id,fingerprint:draft.delivery}
  if (!origin?.startsWith('https://') || !plugin || !draft.delivery) throw Error('Unavailable')
  if (!scope.current()) throw Error('Changed')
  // iOS rotates a native generation on any credential change, including one
  // occurring while the grant request is in flight. Android checks its own gate.
  const generation = isAndroidShell() ? undefined : (await plugin.generation?.())?.generation
  if (!scope.current() || (!isAndroidShell() && (typeof generation !== 'string' ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(generation)))) throw Error('Changed')
  const response=await privateRequest(scope,'/delivery/reserve','POST',reference,draft.data)
  if (!response.ok) throw Error('Hold')
  const result=await response.json()
  const latest=await readDraft(scope.key,id)
  if (!scope.current() || latest?.delivery!==draft.delivery || latest.data.updatedAt!==updatedAt ||
      !Number.isSafeInteger(result?.expires) || typeof result?.grant!=='string' || !/^[a-f0-9]{64}$/.test(result.grant)) {
    throw Error('Changed')
  }
  try {
    await plugin.stage({id,origin,body,...(generation ? {generation} : {}),grant:result.grant,expires:result.expires})
  } catch {
    if (scope.current()) await privateRequest(scope,'/delivery/cancel','POST',reference).catch(()=>{})
    throw Error('Hold')
  }
  if (!scope.current()) await plugin.cancelOne({id,origin})
}

export async function checkDelivery(scope:ObservationScope,draft:Draft,cancel:boolean):Promise<Draft> {
  const {data,delivery}=draft
  if (!scope.owner || !delivery) throw Error('Unavailable')
  if (!scope.current()) throw Error('Changed')
  const plugin = nativeDelivery()
  const target = {origin:scope.owner.server,id:data.id}
  const request = async (action: 'cancel' | 'status') => {
    const response = await privateRequest(scope,'/delivery/'+action,'POST',{id:data.id,fingerprint:delivery})
    if (!response.ok) throw Error('Unavailable')
    const result = await response.json()
    if (!scope.current()) throw Error('Changed')
    return result
  }
  if (cancel) await plugin?.cancelOne(target)
  let result = await request(cancel ? 'cancel' : 'status')
  // A missing packet can mean OS cleanup or a lost acknowledgement. Only a
  // second authenticated server decision may put the draft back on hold.
  if (!cancel && result?.status === 'waiting' && plugin?.state && !staging.has(delivery)) {
    const state = await plugin.state(target).catch(() => undefined)
    if (!scope.current()) throw Error('Changed')
    if (state?.pending === false) {
      const latest = await readDraft(scope.key,data.id)
      if (!scope.current() || latest?.delivery !== delivery || latest.data.updatedAt !== data.updatedAt ||
          staging.has(delivery)) throw Error('Changed')
      result = await request('cancel')
    }
  }
  if (result?.status==='held') return {data}
  if (result?.status==='conflict') return {data,conflict:true}
  if (result?.status==='received' && matchesReceipt(data,result)) return {data,receivedAt:result.receivedAt}
  return draft
}
