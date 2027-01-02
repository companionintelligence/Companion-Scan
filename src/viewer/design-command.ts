import type { FitReport } from '../shared/surface-fit.ts'

type Request =
  | { kind:'start' | 'explain' | 'verify' | 'reset' | 'undo' | 'redo' | 'save' | 'help' }
  | { kind:'offset', part:'wall' | 'floor' | 'ceiling' | 'group', number:number, mm:number }

/** Narrow local grammar. No model text is parsed as a change. Signed offsets
 * for walls mean outward, and floor/ceiling directions use vertical words. */
export function designCommand(text:string, editing:boolean): Request | null {
  const phrase = text.toLowerCase().trim().replace(/^please\s+/,'').replace(/[.!?]+$/,'').replace(/\s+/g,' ')
  if (/^(make|build|start|create|show) (?:me )?(?:(?:a|the) )?(?:connected )?room draft$/.test(phrase)) return {kind:'start'}
  if (/^(?:verify|compare|check) (?:the |my )?(?:(?:room )?draft|design)(?: (?:against|with|to) (?:the )?scan)?$/.test(phrase) ||
      (editing && /^(?:did (?:that|it) (?:help|fit)|verify (?:that|it)|does it fit|what changed)$/.test(phrase))) return {kind:'verify'}
  if (/^(?:explain|describe) (?:the |my )?(?:design|(?:room )?draft)$/.test(phrase)) return {kind:'explain'}
  if (/^reset (?:the |my )?(?:design|draft)(?: (?:change|preview))?$/.test(phrase)) return {kind:'reset'}
  if (editing && /^(undo|redo)(?: (?:the |my )?(?:last )?(?:(?:design|draft) )?(?:change|preview|offset)| (?:the |my )?(?:design|draft))?$/.test(phrase))
    return {kind:phrase.startsWith('undo') ? 'undo' : 'redo'}
  if (/^(?:save|export|download) (?:the |my )?(?:design|draft)(?: obj)?$/.test(phrase)) return {kind:'save'}
  const match = /^(?:move|offset|shift) (?:the )?(?:design |draft )?(wall [1-9]\d{0,2}|group [1-9]\d{0,3}|ceiling|floor)(?: (in|out|inward|outward|up|down))? (?:by )?([+-]?\d{1,4}(?:\.\d{1,3})?) ?(mm|cm|m|millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?)(?: (in|out|inward|outward|up|down))?$/.exec(phrase)
  if (match) {
    const [part, ordinal] = match[1]!.split(' ') as ['wall'|'floor'|'ceiling'|'group',string?]
    const direction = match[2] ?? match[5]
    const distance = Number(match[3]) * (match[4]!.startsWith('c') ? 10 : /^m(?:et(?:er|re)s?)?$/.test(match[4]!) ? 1000 : 1)
    if ((match[2] && match[5]) || (direction && /^[+-]/.test(match[3]!)) ||
        Math.abs(distance - Math.round(distance)) > 1e-8 || !distance || Math.abs(distance) > 1000) return {kind:'help'}
    if (part === 'group' && direction || part === 'wall' && (direction === 'up' || direction === 'down') ||
      (part === 'floor' || part === 'ceiling') && direction !== 'up' && direction !== 'down') return {kind:'help'}
    const reverse = part === 'floor' ? direction === 'up' : direction === 'in' || direction === 'inward' || direction === 'down'
    return {kind:'offset',part,number:Number(ordinal ?? '1'),mm:Math.round(distance)*(reverse ? -1 : 1)}
  }
  // Never send malformed local design instructions or the draft to the Hub.
  if (/\b(?:room draft|design group|design plane|draft wall)\b/.test(phrase) ||
      (editing && /\b(?:draft|design)\b|^(?:move|offset|shift) (?:the )?(?:wall|ceiling|floor|group)\b/.test(phrase))) return {kind:'help'}
  return null
}

export function compareDesign(before:FitReport, after:FitReport) {
  // A tolerance change must reclassify both sets of samples. Surface area can
  // change, so never subtract raw counts across separate drafts.
  const pct = (report:FitReport, dir:'observation'|'model') => {
    const pts = report.samples.filter(s=>s.direction === dir)
    const matches = pts.filter(s=>s.distanceM !== null && s.distanceM <= after.toleranceM)
    return (100 * matches.length / pts.length).toFixed(1) + '%'
  }
  return 'Within ' + Math.round(after.toleranceM*1000) + ' mm · recorded points ' +
    pct(before,'observation') + ' → ' + pct(after,'observation') + ' · supported design area ' +
    pct(before,'model') + ' → ' + pct(after,'model') + '.'
}

/** Counts come directly from the comparison, reclassified at one tolerance
 * for both reports. Model samples follow area, so report both denominators. */
export function designEvidence(original:FitReport, preview:FitReport):string[] {
  const pair = (s:FitReport, direction:'observation'|'model') => {
    const values = s.samples.filter(v=>v.direction===direction)
    return values.filter(v=>v.distanceM!==null && v.distanceM<=preview.toleranceM).length + ' of ' + values.length
  }
  return [
    'Recorded points within tolerance · ' + pair(original,'observation') + ' originally, ' + pair(preview,'observation') + ' now.',
    'Sampled design points near the scan · ' + pair(original,'model') + ' originally, ' + pair(preview,'model') + ' now.',
    'Both comparisons use ' + Math.round(preview.toleranceM*1000) + ' mm. Changing the surface area can change where the draft is sampled.',
  ]
}
