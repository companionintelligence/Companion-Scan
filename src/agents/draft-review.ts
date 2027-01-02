import type { SceneReply } from './scene-companion.ts'
import { checkedChoice, nextChecks, type DraftMetrics } from '../shared/draft-review.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { placeOwnerHeaders, type ScanDestination } from '../shared/scan-destination.ts'
import type { FitReport, FitStats } from '../shared/surface-fit.ts'

type Review = { report:FitReport, baseline:FitReport, edits:number, current:()=>boolean, inspect:()=>void }
type Target = { key:string; allowModels:boolean; owner:Promise<ScanDestination | null> }

/** Leave all samples, labels and coordinates behind. Rebuild the visible
 * measurements from the same local evidence even when the Hub is unavailable. */
export function draftMetrics({report,baseline,edits}:Review): DraftMetrics | null {
  const rate = (s:FitStats) => Math.round(100*s.within/s.count)
  if (baseline.toleranceM !== report.toleranceM ||
      [baseline.observation,baseline.model,report.observation,report.model].some(s =>
        !(s.count > 0 && Number.isSafeInteger(s.count) && Number.isSafeInteger(s.within) && s.within >= 0 && s.within <= s.count))) return null
  return {
    toleranceMm:Math.round(report.toleranceM*1000), edits,
    beforeObserved:rate(baseline.observation), afterObserved:rate(report.observation),
    beforeSupported:rate(baseline.model), afterSupported:rate(report.model),
    issue: !report.next ? 'none' : report.next.state === 'unsupported' ? 'gap' : 'offset',
  }
}

export const requestDraftReview = (q:string) => /^ask hub to review (?:my|the) draft[.!?]?$/i.test(q.trim())

export function draftReviewer() {
  let pending: { id:string; valid:()=>boolean; inspect:()=>void } | undefined
  function clear() { pending = undefined }
  function inspect(id:string) {
    const cue = pending
    clear()
    if (cue && cue.id === id && cue.valid()) { cue.inspect(); return true }
    return false
  }
  async function ask(review:Review|null, target:()=>Target|null, modelId:string|null|undefined, signal:AbortSignal):Promise<SceneReply> {
    clear()
    const local = (answer:string):SceneReply => ({local:true,source:'Draft review · On this device',answer})
    const stale = () => local('The draft or account changed. Review the current fit and ask again.')
    const scene = target()
    if (!review || !review.current()) return local('Open Surface check and preview a connected room draft first.')
    const stats = draftMetrics(review)
    if (!stats) return local('Wait for the draft and original to finish comparison at the same tolerance.')
    if (!scene?.allowModels) return local('Sign in to review fit with the Hub. Verify my draft still works locally.')
    if (modelId === null) return local('Choose an available model or the server default.')
    const valid = () => {
      const now = target()
      return !signal.aborted && !!now?.allowModels && now.key === scene.key && now.owner === scene.owner && review.current()
    }
    const change = (before:number, after:number) => before === after
      ? 'stayed at '+after+'%' : 'went from '+before+'% to '+after+'%'
    const evidence = 'Within '+stats.toleranceMm+' mm, measured points near the design '+
      change(stats.beforeObserved,stats.afterObserved)+'. Supported design samples '+
      change(stats.beforeSupported,stats.afterSupported)+'. Percentages are rounded.'
    try {
      const owner = await scene.owner
      if (!owner?.subject || !valid()) return stale()
      const response = await fetch(apiUrl('/capture/ask/draft-review'), {
        method:'POST',credentials:apiCredentials(),redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal,
        headers:{'Content-Type':'application/json',...noQueueHeaders(),...placeOwnerHeaders(owner)},
        body:JSON.stringify({stats,...(modelId ? {modelId} : {})}),
      })
      if (!valid() || [401,403,409].includes(response.status)) return stale()
      if (!response.ok) throw Error()
      const data:unknown = await response.json()
      if (!valid()) return stale()
      const choice = checkedChoice(stats,data && typeof data === 'object' && 'choice' in data ? data.choice : undefined)
      if (!choice) throw Error()
      // Suppress the fit report from all later conversational history.
      const reply:SceneReply = {local:true, source:'Local fit · Next check from Companion Hub',answer:evidence+' '+nextChecks[choice]}
      if (stats.issue !== 'none') {
        const id='review-fit:'+crypto.getRandomValues(new Uint32Array(4)).join('-')
        pending={id,valid,inspect:review.inspect}
        reply.actions=[{id,label:'Show target',icon:'scan-line'}]
      }
      return reply
    } catch {
      signal.throwIfAborted()
      return valid() ? local(evidence+' Hub review is unavailable. Check the draft in Surface check.') : stale()
    }
  }
  return {ask,inspect,clear}
}
