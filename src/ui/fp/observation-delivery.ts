import { isAndroidShell } from '../../shared/api-base.ts'
import { matchesReceipt, privateRequest, readDraft, type Draft, type ObservationScope } from './observation-store.ts'

interface DeliveryPlugin {
  stage(options:{ origin:string, grant:string, id:string, expires:number, body:string }):Promise<void>
  cancelAll(): Promise<void>
  cancelOne(options:{origin:string,id:string}): Promise<void>
}

export function androidDelivery(): DeliveryPlugin | undefined {
  const plugin = (globalThis as {Capacitor?:{Plugins?:{ScanDelivery?:DeliveryPlugin}}}).Capacitor?.Plugins?.ScanDelivery
  return isAndroidShell() && typeof plugin?.stage === 'function' ? plugin : undefined
}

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
 * browser storage. Wait for a private receipt even when Android accepts work. */
export async function beginDelivery(scope:ObservationScope,draft:Draft,body:string) {
  const plugin=androidDelivery()
  const origin=scope.owner?.server
  const {id,updatedAt}=draft.data
  const reference={id,fingerprint:draft.delivery}
  if (!origin?.startsWith('https://') || !plugin || !draft.delivery) throw Error('Unavailable')
  const response=await privateRequest(scope,'/delivery/reserve','POST',reference,draft.data)
  if (!response.ok) throw Error('Hold')
  const result=await response.json()
  const latest=await readDraft(scope.key,id)
  if (!scope.current() || latest?.delivery!==draft.delivery || latest.data.updatedAt!==updatedAt ||
      !Number.isSafeInteger(result?.expires) || typeof result?.grant!=='string' || !/^[a-f0-9]{64}$/.test(result.grant)) {
    throw Error('Changed')
  }
  try {
    await plugin.stage({id,origin,body,grant:result.grant,expires:result.expires})
  } catch {
    if (scope.current()) await privateRequest(scope,'/delivery/cancel','POST',reference).catch(()=>{})
    throw Error('Hold')
  }
  if (!scope.current()) await plugin.cancelOne({id,origin})
}

export async function checkDelivery(scope:ObservationScope,draft:Draft,cancel:boolean):Promise<Draft> {
  const {data,delivery}=draft
  if (!scope.owner || !delivery) throw Error('Unavailable')
  if (cancel) await androidDelivery()?.cancelOne({origin:scope.owner.server,id:data.id})
  const response=await privateRequest(scope,'/delivery/'+(cancel?'cancel':'status'),'POST',{id:data.id,fingerprint:delivery})
  if (!response.ok) throw Error('Unavailable')
  const result=await response.json()
  if (!scope.current()) throw Error('Changed')
  if (result?.status==='held') return {data}
  if (result?.status==='conflict') return {data,conflict:true}
  if (result?.status==='received' && matchesReceipt(data,result)) return {data,receivedAt:result.receivedAt}
  return draft
}
