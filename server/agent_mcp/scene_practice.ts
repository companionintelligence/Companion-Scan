/** Stateless self-practice for a reader of an existing scan. This never grants
 * assignment access, records an attempt or certifies a real-world action. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { CONCLUSIONS, evaluatePractice, PRACTICE_STAGES } from '../../src/shared/scene-practice.ts'
import { briefKind } from '../../src/shared/scene-tasks.ts'
import type { sceneBrief } from './scene_brief.ts'

const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const practiceInput = z.strictObject({
  kind: z.string().trim().min(1).max(80).describe('A listed category from kinds, such as chair.'),
  goal: z.number().int().min(1).max(999).describe('Hypothetical target for this exercise only.'),
  answer: z.strictObject({
    revision: revisionSchema.describe('Echo practice.revision from the question.'),
    count: z.number().int().nonnegative().max(1_000_000),
    conclusion: z.enum(CONCLUSIONS).optional().describe('Hand off a comparison to the goal, request review, or claim physical readiness.'),
  }).optional(),
}).describe('Rehearse a stock handoff in one saved scan. Ask the learner for the count and then a conclusion. Never answer on their behalf.')

export const practiceOutput = z.strictObject({
  stage: z.enum(PRACTICE_STAGES), revision: revisionSchema.optional(), kind: z.string(),
  prompt: z.string(), hint: z.string(), feedback: z.string(),
  choices: z.array(z.enum(CONCLUSIONS)).optional(),
})

export function practiceForBrief(place: string, scan: string, brief: ReturnType<typeof sceneBrief>,
  request: z.infer<typeof practiceInput>): z.infer<typeof practiceOutput> | null {
  const kind = briefKind(request.kind)
  if (kind === 'object') return null
  const { goal, answer } = request
  const row = brief.kinds.find(k => k.label === kind)
  const example = brief.objects.find(o => o.kind === kind && o.scanId === scan)
  if (!row || !example) return { ...evaluatePractice(null, goal), kind }

  // Detect changes in the displayed evidence, even for retries across clients.
  // This is a comparison key, never a credential or an immutable scan version.
  const revision = createHash('sha256').update(JSON.stringify([
    'handoff-v1', place, scan, brief.task, goal, row, example.id, example.needsReview,
  ])).digest('hex')
  if (answer && answer.revision !== revision) return {
    kind, stage: 'recapture', prompt: 'Start this exercise again with the current brief.',
    feedback: 'The question or its evidence changed. Your previous answer was not checked.',
    hint: 'Check the walk, category and target, then repeat the request without an answer.',
  }

  const result = evaluatePractice({ kind, count: row.count.value, confidence: row.count.confidence }, goal, answer)
  return { ...result, kind, revision, ...(result.stage === 'decide' ? { choices: [...CONCLUSIONS] } : {}) }
}
