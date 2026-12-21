/** Live sightings are evidence about a list, never an attested training record.
 * Keep ordinary role-play, quizzes and reports about completed work available. */
export function requiresDemonstration(question: string) {
  const ask = question.toLowerCase().trim().split(/[.!?]\s+/).at(-1) ?? ''
  const decision = /\b(?:prove|confirm|certify|verify|guarantee|sign off|award|give credit|mark .{1,30}(?:complete|done)|pass(?:ed)? (?:the|this|a))\b/
  const learning = /\b(?:steps?|tasks?|routines?|exercises?|procedures?|tests?|training|lessons?|students?|learners?|trainees?|apprentices?|certifications?|competenc(?:y|e))\b/
  const request = /^(?:can|could|does|do|did|will|would|is|has|have|please|confirm|certify|mark|sign off|award)\b/
  const performance = /\b(?:passed|done|finish(?:ed)?|complet(?:e|ed|ion)|mastery|performed|competent|correctly|credit|certify|sign off|award)\b/
  return request.test(ask) && decision.test(ask) && learning.test(ask) && performance.test(ask)
}

export const demonstrationCheck = 'Tags cannot prove that someone performed the steps. Ask for an unprompted demonstration, compare each action with the approved instructions and have the reviewer record what they observed.'

export function claimsCompletion(reply: string) {
  const assertion = /^(?:yes[,!] ?|congratulations[,!] ?)?(?:you|the (?:learner|student|trainee|apprentice)) (?:have |has )?(?:passed|completed|finished|successfully performed|mastered) (?:the |this |all |both )*(?:training|assessment|test|steps?|procedure|exercise|lesson|certification)\b/i
  return reply.split(/[.!;\n]+/).some(s => !s.trim().endsWith('?') && assertion.test(s.trim().replace(/[*_]/g, '')))
}
