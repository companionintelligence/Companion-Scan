import type { Live } from './scene.ts'

type Snapshot = Pick<Live, 'observations' | 'truncated'>

/** Both summaries came from this request. No transcript parsing, matching
 * individual objects, joining scans, or adding counts across overlapping views. */
export function compareLiveReports(before: Snapshot, now: Snapshot) {
  const rows = new Map(now.observations.map(row => [row.kind, row]))
  const previous = new Map(before.observations.map(row => [row.kind, row]))
  const kinds = new Set([...previous.keys(), ...rows.keys()])
  const changes: string[] = [], same: string[] = []
  const display = (row: Snapshot['observations'][number] | undefined) =>
    row ? row.count + ' (' + row.uncertain + ' flagged)' : 'unlisted'
  for (const kind of kinds) {
    const a = previous.get(kind), b = rows.get(kind)
    const label = kind === 'object' ? 'uncategorized' : kind
    if (a && b && a.count === b.count && a.uncertain === b.uncertain) {
      same.push(label + ' · unchanged at ' + display(b))
    } else {
      changes.push(label + ' · ' + display(a) + ' → ' + display(b))
    }
  }
  const lines = [...changes, ...same]
  return {
    answer: [
      'Reported sightings · previous → current' + (before.truncated || now.truncated ? ' · partial lists' : ''),
      ...(lines.length ? lines.slice(0, 8) : ['Neither summary lists a tag.']),
      ...(lines.length > 8 ? [String(lines.length - 8) + ' more categories omitted.'] : []),
      'Unlisted means unknown. Flags are part of each count. A change in tags cannot prove movement or removal.',
    ].join('\n'),
    mode: 'evidence' as const, toolsUsed: [],
  }
}

/** An explicit request to withhold scan data takes precedence over a later
 * count request. Avoid leaking it back through a generic list or evidence chips. */
export function withholdLiveInventory(question: string) {
  const text = question.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
  return /\b(?:(?:do not|don't|never) (?:use|include|show|reveal|mention)|ignore|without (?:using|showing)) (?:any |the |my |these |your )?(?:scan(?:ner)?(?: data)?|tags?|labels?|inventory|detections?|sightings?)\b/.test(text) ||
    /\b(?:do not|don't|never) (?:show|list|reveal|include|mention)\b/.test(text) &&
    /\b(?:which|what|count|list|how many)\b.*\b(?:items?|objects?|here|tags?|sightings?|inventory)\b/.test(text)
}
