/** Capabilities missing from a live inventory. A follow-up may inherit the
 * immediately preceding user's topic, never a measurement or an answer. */
export function missingInput(query: string, previous = '') {
  const follow = /^(?:what (?:else |extra |other )?(?:information|evidence|details|do i need|should i check|would help)|how (?:could|can|do) (?:i|we) (?:check|tell|verify))\b/.test(query)
  const topic = follow ? previous.toLowerCase() : ''
  if (/\b(?:price|cost|cheapest|more expensive)\b/.test(query) && /\b(?:per (?:kg|kilo|unit|pound)|which|how much)\b/.test(query))
    return 'A tag contains no price or quantity for sale. Compare the posted prices in the same units and check which item each sign applies to.'
  if (/\b(?:faulty|defective|malfunctioning|which machine|which device)\b/.test(query) &&
      /\b(?:which|identify|tell)\b/.test(query))
    return 'Tags cannot identify the unit responsible. Match the printed identifier to the job or fault record and test one unit at a time.'
  if (/\b(?:which|identify)\b.*\b(?:bus|train|tram|flight|ferry)\b/.test(query))
    return 'Vehicle tags cannot identify your service. Compare the route number, destination and departure time on the sign with your ticket.'
  if (/\bempty\b/.test(query) && /\b(?:weighs?|weighed|mass|weight)\b/.test(query) &&
      /\b(?:how much|how heavy|net weight)\b/.test(query))
    return 'The empty weight you gave is only the starting value. Weigh the same container with its contents and subtract the empty weight. The scan has no scale reading.'
  const compass = /\b(?:north|south|east|west|northwest|northeast|southwest|southeast)(?:ern|ward)?\b/
  if ((compass.test(query) || compass.test(topic)) && /\b(?:view|direction|spot|face|facing|heading|sky|compass)\b/.test(query + ' ' + topic))
    return 'The tags have no compass heading or clear sight lines. Check the direction with a compass and look for obstructions from each candidate spot.'
  if (/\b(?:echo(?:es)?|acoustics?|soundproof|noisy|background noise|how (?:loud|quiet))\b/.test(query))
    return 'The scan has no audio. Record the same short phrase at a normal volume in two spots. Pause after each phrase and listen back for lingering sound before choosing.'
  if (/\b(?:signed|logged) (?:in|into)\b|\b(?:login|account|password|pin code)\b/.test(query))
    return 'Scene tags do not show the active account. Check the profile on the device itself. Keep sign-in details out of the scan.'
  if (/\b(?:oldest|newest|age of|how old|manufactur(?:e date|ed)|expiry date|expiration date)\b/.test(query) &&
      !/\b(?:oldest|newest|age of|how old (?:is|are)) (?:the |this |these )?(?:scans?|walks?|photos?|tags?)\b/.test(query))
    return 'The tags cannot establish age. Compare the dates on labels or documentation for each item. The scan date only tells you when it was observed.'
  if (/\b(?:confidence (?:score|percentage|level)|percent confident|how confident|what material|made (?:of|from))\b/.test(query))
    return 'There is no confidence percentage or material test in this summary. I can report tentative labels only. Check the markings or documentation for the specific item.'
  if (/\b(?:meters? apart|distance between|how far apart)\b/.test(topic))
    return 'Check both object identities first. Then measure the distance between the intended endpoints in the same scaled room. Tag counts contain no depth.'
  if (/\b(?:is|are|were|was)\b.*\b(?:clean|washed|dirty|sanitized)\b/.test(query))
    return 'I have no evidence of cleanliness or washing history. Check each item in person and verify the last cleaning record if available.'
  if (/\bwhat (?:should|do|must) (?:i|we) measure\b/.test(query) && /\b(?:move|carry|transport|fit)\b/.test(query))
    return 'Measure the widest and tallest parts of the item, the narrowest opening and the turning space along the route. Tags cannot establish fit.'
  return null
}

/** Reproduce only a short reported count, not arbitrary instructions from
 * the user or device. A partial tag list can neither verify nor refute it. */
export function reportedCount(question: string) {
  if (!/\b(?:write|draft|prepare|leave)\b.*\b(?:note|message|handoff|summary)\b/i.test(question)) return
  const report = /\bI (?:just )?counted ((?:\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten) [a-z]+(?: [a-z]+){0,3}?)(?: myself)?[.!?]/i.exec(question)
  if (report) return 'Handoff note — ' + report[1] + ' reported by the person doing the count. The scan did not verify that count.'
}
