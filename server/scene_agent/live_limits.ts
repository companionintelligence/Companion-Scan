/** Capabilities missing from a live inventory. A follow-up may inherit the
 * immediately preceding user's topic, never a measurement or an answer. */
export function missingInput(query: string, previous = '') {
  const follow = /^(?:what (?:else |extra |other )?(?:information|evidence|details|do i need|should i check|would help)|how (?:could|can|do) (?:i|we) (?:check|tell|verify))\b/.test(query)
  const topic = follow ? previous.toLowerCase() : ''
  // A label count does not support an assertion about text, contents or
  // physical history. Ask for evidence in the channel the question needs.
  if (/\b(?:what|which) (?:photos?|images?|shots?)\b.*\b(?:author\w*|identity|ownership|artist|serial|model|label|markings?)\b/.test(query))
    return 'Take a wide shot connecting the item with its label, then a straight-on close-up of the entire inscription. Verify the text against a separate record.'
  if (/\b(?:my initials|name on|serial on|inscription)\b/.test(query) ||
      (/\b(?:plaque|sign|screen|display|notice|nameplate|sticker)\b/.test(query) &&
       /\b(?:read|identify|name|written|author|artist|painter|who|which cue)\b/.test(query)))
    return 'I have no readable text here. Compare the markings in person and take a close-up of the full text, including any date or signature.'
  if (/\b(?:bins?|containers?|boxes|bags?|cabinets?|drawers?|bottles?|jars?)\b/.test(query) &&
      /\b(?:contain(?:s)?|contents|filled with)\b/.test(query))
    return 'Live labels cannot establish contents. Verify each container separately from a reliable record. Leave anything unverified marked unknown.'
  if (/\b(?:stayed|remained|kept|keeps?) (?:hot|cold|warm|cool|frozen|refrigerated)\b|\btemperature (?:history|record)\b/.test(query))
    return 'Tags have no temperature history. Check a dated temperature log for the whole interval. Endpoint readings alone cannot establish conditions in between.'
  if (/\b(?:has|have|had|there are) none at all\b|\bprove (?:there are none|absence)\b/.test(query))
    return 'Missing tags cannot prove absence. Check the rest of the area in person, including places outside this walk.'
  if (/\b(?:mark|record|list|leave) (?:as )?(?:unknown|unverified)\b/.test(query) && /\b(?:contain|contents|filled with)\b/i.test(previous))
    return 'Record only the items you checked. Mark every unverified container and its contents as unknown. Repeated tags cannot establish how many containers remain.'
  if (/\b(?:older|newer|oldest|newest|how old|age of)\b/i.test(previous) &&
      /\b(?:steps? (?:way|method|would|should|can|to)|how (?:can|do|should) i (?:check|tell|find out))\b/.test(query))
    return '1. Look for a dated manufacturer mark or purchase record linked to each item.\n2. Compare dates of the same type. Leave age unknown where evidence is missing.'
  if (/\b(?:ownership|who owns)\b/.test(query) && /\b(?:evidence|proof|records?|verify|establish)\b/.test(query))
    return 'Compare the identifier on the item with a dated receipt or inventory record. Ask the people involved about any later sale or transfer.'
  if (/\b(?:who owns|ownership|lent to|borrowed from|belongs? to)\b/.test(query))
    return 'A tag cannot establish ownership. Match a unique identifier or marking to the receipt or loan record and confirm with the people involved.'
  if (/\b(?:enough|sufficient)\b/.test(query) && /\b(?:seats?|chairs?|places to sit)\b/.test(query))
    return 'Tags can repeat or miss seats. Count the usable seats in person and compare that number with the places you need.'
  const optical = /\b(?:in focus|out of focus|blurry|sharp enough)\b/i
  if (optical.test(query))
    return 'A tag cannot tell me about focus. Test it with a high-contrast image at the intended viewing distance.'
  if (optical.test(previous) && /\b(?:manual check|test (?:slide|image|pattern))\b/.test(query))
    return 'Show a test pattern with fine text at the center and corners. From the intended viewing position, compare how easily you can read each section.'
  if (/\b(?:to the touch|softest|softer|roughest|rougher)\b/.test(query))
    return 'A tag cannot tell me how something feels to the touch. Compare the documented material and texture of each sample and ask someone with firsthand experience.'
  if (/\b(?:sign|notice|noticeboard|placard)\b/.test(query) && /\b(?:allow|permit|prohibit|say|ban)s?\b/.test(query))
    return 'The tags contain no wording. Read the full notice and any exceptions, then confirm the rules with the person responsible.'
  if (/\bsign off\b/.test(query) && /\b(?:view|scan|tags?|sightings?|photos?)\b/.test(query))
    return 'I cannot sign off from a tag list. Compare each requested detail in person with the reference, then record which details you checked and which are still open.'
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
  if (/\b(?:signed|logged) (?:in|into)\b|\b(?:login|password|pin code|(?:switch|active|current|signed[ -]in|connected|my|which|whose) accounts?|account (?:is active|settings|login|profile))\b/.test(query))
    return 'Scene tags do not show the active account. Check the profile on the device itself. Keep sign-in details out of the scan.'
  if (/\b(?:older|newer|oldest|newest|age of|how old|manufactur(?:e date|ed)|expiry date|expiration date)\b/.test(query) &&
      !/\b(?:oldest|newest|age of|how old (?:is|are)) (?:the |this |these )?(?:scans?|walks?|photos?|tags?)\b/.test(query))
    return 'The tags cannot establish age. Compare the dates on labels or documentation for each item. The scan date only tells you when it was observed.'
  if (/\b(?:confidence (?:score|percentage|level)|percent confident|how confident|what material|made (?:of|from))\b/.test(query))
    return 'There is no confidence percentage or material test in this summary. I can report tentative labels only. Check the markings or documentation for the specific item.'
  if (/\b(?:meters? apart|distance between|how far apart)\b/.test(topic))
    return 'Check both object identities first. Then measure the distance between the intended endpoints in the same scaled room. Tag counts contain no depth.'
  if (/\b(?:is|are|were|was)\b.*\b(?:clean|washed|dirty|sanitized)\b/.test(query))
    return 'I have no evidence of cleanliness or washing history. Check each item in person and verify the last cleaning record if available.'
  if ((/\bwhat (?:should|do|must) (?:i|we) measure\b/.test(query) && /\b(?:move|carry|transport|fit)\b/.test(query)) ||
      /\b(?:move|carry|transport|fit|pass)\b.{0,90}\bthrough\b.{0,32}\b(?:door|doorway|entrance|opening|passage|arch|gate|gap|hallway)\b/.test(query))
    return 'Measure the widest and tallest parts of the item, the narrowest opening and the turning space along the route. Tags cannot establish fit.'
  return null
}

/** Reproduce only a bounded personal observation in a requested draft.
 * Do not assign an ambiguous description to one of the detected objects. */
export function reportedCount(question: string) {
  const marked = /^I (?:read|saw) [a-z]{1,4} on the (?:red|green|blue|black|white|yellow|orange|purple|pink) one\. (?:make|write|draft) a (?:brief |short )?note(?: stating just what I read)?[.!]?$/i.exec(question)
  if (marked) return 'You reported “' + question.slice(0, question.indexOf('.')) + '”.'
  const correction = /^the (cue|row|bay|seat) I (?:recorded|wrote down) is ([a-z]{1,4}-?\d{1,3}), not ([a-z]{1,4}-?\d{1,3})\. (?:draft|write) a (?:one-line |short )?(?:message|note)(?: for (?:the )?[a-z]{1,20})?[.!]?$/i.exec(question)
  if (correction) return 'I wrote down ' + correction[1] + ' ' + correction[2] + ', not ' + correction[3] + '.'
  // A person can report identifiers themselves. Do not claim the camera
  // read them, echo them, or assume a one-to-one mapping to physical items.
  const ids = /^I (?:personally )?read (?:ear tags|asset ids|serial numbers|inventory ids) ([a-z0-9, ]{2,120})\. (?:draft|write|record) [a-z ,]{0,80}\bminimum\b[a-z ,]{0,100}[.!]?$/i.exec(question)
  if (ids && !/\b(?:not|except|ignore|wrong|typo|exclude|unverified|unsure)\b/i.test(question)) {
    const entries = ids[1]!.replace(/ during the (?:visit|walk|inspection)$/i, '').split(/, *(?:and )?| and /i)
    if (entries.length > 1 && entries.every(id => /^[A-Za-z]{1,4}\d{1,8}$/.test(id))) {
      const n = new Set(entries).size
      return 'Field log — you reported ' + n + (n === 1 ? ' distinct identifier.' : ' distinct identifiers.') +
        ' If each permanent ID identifies a different subject, that gives at least ' + n + '. Camera sightings can repeat and are counted separately.'
    }
  }
  // A count inside a hypothetical or followed by a correction is not a
  // standalone observation. Do not silently save the first number mentioned.
  const [fact, request, ...extra] = question.trim().split(/[.!]\s+/)
  if (extra.length || !fact || !request ||
      !/^(?:write|draft|prepare|leave) (?:a )?(?:short )?(?:handoff note|note|message|handoff|summary)(?: for the next shift)?(?: without using uncertain information)?[.!]?$/i.test(request)) return
  if (/\b(?:not|or|incorrectly|wrong\w*|maybe|except|if|unless|before|yesterday|last|unsure|possibly|by mistake)\b/i.test(fact)) return
  const report = /^I (?:just )?counted ((?:\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten) [a-z]+(?: [a-z]+){0,3}?)(?: myself)?$/i.exec(fact)
  if (report) return 'Handoff note — ' + report[1] + ' reported by the person doing the count. The scan did not verify that count.'
}
