/** A room draft stays in the editor. These statistics are the only inputs
 * the editor can opt into sharing with the operator's Hub. */
export interface DraftMetrics {
  toleranceMm: number
  edits: number
  beforeObserved: number
  afterObserved: number
  beforeSupported: number
  afterSupported: number
  issue: 'gap' | 'offset' | 'none'
}

export const nextChecks = {
  inspect: 'Inspect the highlighted deviation from another angle.',
  rescan: 'Capture the gap from another angle before revising the design.',
  compare: 'Compare the changed surfaces with the original room before keeping this draft.',
  check: 'Check the dimensions in the room before using this draft.',
} as const
export type NextCheck = keyof typeof nextChecks

export function allowedChecks(s: DraftMetrics): NextCheck[] {
  const choices: NextCheck[] = []
  if (s.issue === 'gap') choices.push('rescan')
  if (s.issue === 'offset') choices.push('inspect')
  if (s.edits > 0) choices.push('compare')
  // An observable problem should always get a concrete next step.
  if (s.issue === 'none') choices.push('check')
  return choices
}

export function checkedChoice(s: DraftMetrics, value: unknown): NextCheck | undefined {
  return allowedChecks(s).find(k => k === value)
}
