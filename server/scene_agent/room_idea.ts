type History = readonly { role: 'user' | 'assistant'; content: string }[]

// Scope a short follow-up only to a user request for ideas. A new topic,
// including an inventory or safety question, ends that context.
const request = /^(?:please |(?:can|could) you )?(?:suggest|give me|propose) (?:a |one )?(?:creative |new )?(?:(?:use for|idea for|way to use) (?:this|the|my) (?:space|room)|room idea(?: based on (?:the )?tag types)?)(?:[.!?] *(?:use [“"‘']?if[”"’']? and )?leave out counts)?[.!?]*$/i
const followUp = /^(?:please )?(?:(?:give me |suggest )?another (?:one|idea)|one more (?:idea|suggestion))[.!?]*$/i

export function wantsRoomIdea(question: string, history: History = []): boolean {
  if (typeof question !== 'string') return false
  if (request.test(question.trim())) return true
  if (!followUp.test(question.trim())) return false
  for (const turn of history.slice(-6).reverse()) {
    if (turn.role !== 'user') continue
    if (typeof turn.content !== 'string') return false
    if (!followUp.test(turn.content.trim())) return request.test(turn.content.trim())
  }
  return false
}

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

// Use the same projection for the Hub and the on-server fallback. An empty
// list still means the question is a creative request. Never send raw counts.
export function roomIdeaLabels(context: unknown, question: string, history?: History): string[] | null {
  if (!record(context) || context.source !== 'live' || context.task !== 'overview' ||
      !record(context.inventory) || !Array.isArray(context.inventory.observations) ||
      !wantsRoomIdea(question, history)) return null
  return context.inventory.observations.flatMap((row: unknown) =>
    record(row) && row.uncertain === 0 && typeof row.kind === 'string' && row.kind !== 'object' ? [row.kind] : [])
}
