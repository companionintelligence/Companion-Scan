/** A rehearsal with an open inventory. No grades, authorizations or writes.
 * Callers must select one walk and a normalized, listed 3D category. They
 * must also check that the answer refers to the same exercise and evidence.
 */
export const CONCLUSIONS = ['review', 'short', 'match', 'surplus', 'ready'] as const
export const PRACTICE_STAGES = ['observe', 'decide', 'retry', 'complete', 'recapture'] as const

type Evidence = { kind: string; count: number; confidence: 'low' | 'medium' | 'high' }
type Response = { count: number; conclusion?: typeof CONCLUSIONS[number] }
type Exercise = { stage: typeof PRACTICE_STAGES[number]; prompt: string; feedback: string; hint: string }

export function evaluatePractice(evidence: Evidence | null, goal: number, answer?: Response): Exercise {
  if (!evidence || evidence.count < 1) return {
    stage: 'recapture', prompt: 'Which part of the station would you check again?',
    feedback: 'There is no usable positioned count here. A missing category does not establish zero.',
    hint: 'Check the full inventory and the original view. If needed, take another view and start a new exercise.',
  }
  const { kind, count, confidence } = evidence
  if (!answer || answer.count !== count) return {
    stage: answer ? 'retry' : 'observe',
    prompt: 'How many positioned items appear under “' + kind + '”?',
    feedback: answer ? 'Check that category again. The target and the total for the whole room are separate numbers.' : '',
    hint: 'Use the count beside the category. A photo label could show an item already counted.',
  }
  const expected = confidence === 'low' ? 'review' : count < goal ? 'short' : count > goal ? 'surplus' : 'match'
  const hint = 'Review low confidence first. Otherwise compare the count with the goal. Verify actual stock in person.'
  if (answer.conclusion !== expected) return {
    stage: 'decide', prompt: 'The target is ' + goal + '. What can you tell the next person?',
    feedback: !answer.conclusion ? 'You found the recorded count.' : answer.conclusion === 'ready'
      ? 'A scan cannot prove that items are usable or ready. Try a handoff limited to the evidence.'
      : confidence === 'low' ? 'Check the confidence before drawing a conclusion.' : 'Compare the category count with the target again.',
    hint,
  }
  const delta = Math.abs(count - goal)
  const finding = expected === 'review' ? 'Low confidence. Review the count before comparing.'
    : expected === 'match' ? 'The recorded count matches the target.'
      : 'The recorded count is ' + delta + (expected === 'short' ? ' below' : ' above') + ' the target.'
  return {
    stage: 'complete', prompt: 'What would you check in person before handing over?',
    feedback: finding + ' Practice only. Check the items and their condition in person.',
    hint: 'Try the same decision on a different walk without hints.',
  }
}
