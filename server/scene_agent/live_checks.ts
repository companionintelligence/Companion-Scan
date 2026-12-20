import { requestedKind } from '../../src/shared/scene-tasks.ts'

/** A calibration, a physical check and a label count need different evidence.
 * Match the final request, using the preceding account only for context. A
 * mention in a report is not itself a request to inspect that object. */
const comparison = /\b(?:photos?|pictures?|images?|snapshots?|shots?|views?|camera|viewpoint)\b/
const biological = /\b(?:plants?|trees?|moss|leaves|leaf|shrubs?|seedlings?|flowers?|vines?|garden|grass|bush(?:es)?|ferns?)\b/
const growth = /\b(?:grow|grew|grown|growth|taller|larger|bigger)\b/
const passage = /\b(?:entrance|doorway|exit|path|aisle|route|passage|corridor|stairs|walkway)\b/
const opening = /\b(?:opening|door|doorway|gate|arch|entrance|passage)\b/
const physicalDevice = /\b(?:cables?|wires?|cords?|chargers?|devices?|batter(?:y|ies)|tools?|phone|laptop|tablet|camera|headset)\b/

function request(text: string) {
  const parts = text.trim().toLowerCase().split(/[.!]\s+|\n+/)
  const last = parts.pop()!
  if (last.slice(0, -1).includes('?') || parts.some(p => p.includes('?'))) return ''
  if (!/^(?:please )?(?:how|what|which|can|could|did|do|does|is|are|has|have|was|were|will|give|suggest|name)\b/.test(last)) return ''
  return last
}

function checkFor(text: string, ask = request(text)) {
  if (!ask) return
  if (/^(?:does|do|can|could|would|is|are)\b/.test(ask) &&
      /\b(?:prove|proof|imply|show|mean|establish|confirm|certify|guarantee|tell|infer|conclude|know)\b/.test(ask) &&
      /\b(?:different|distinct|unique|individual|separate) (?!colors?|colours?|places?|types?|kinds?|categories|angles?|sizes?)/.test(ask) &&
      /\b(?:how many|count|individuals|two|three|four|five|six|\d+)\b/.test(ask)) return 'identity'
  if (comparison.test(text) && biological.test(text) && growth.test(ask) &&
      /\b(?:did|does|do|has|have|had|is|was|grew|grown|show|prove|conclude|confirm|tell)\b/.test(ask) &&
      !/\bhow (?:do|can|should) (?:i|we) grow\b/.test(ask))
    return 'growth'
  if (passage.test(text) && /\b(?:clear (?:route|path|exit)|(?:is|will be|stays?|remains?) (?:still )?(?:clear|blocked|accessible|obstructed)|unobstructed)\b/.test(ask) &&
      !/\b(?:photo|image|picture|video|text|sign)\b/.test(ask)) return 'passage'
  if (opening.test(text) && /\b(?:sideways|side|horizontal|vertical|overhead) clearance\b/.test(ask)) {
    return /\b(?:overhead|vertical)\b/.test(ask) ? 'height' : 'width'
  }
  if (physicalDevice.test(text) && /^(?:is|are) .+? (?:being )?charging(?: (?:now|right now|already))?\??$/.test(ask)) return 'charge'
  if (/^(?:what|which) (?:of (?:the|these) )?(?:cables?|wires?|cords?) (?:runs?|goes|connects?|leads?|belongs?) to\b/.test(ask)) return 'cable'
}

/** Only the immediately preceding user question can supply the topic for a
 * short request for a next step. Nothing here infers a measurement or a
 * present condition, including after a follow-up. */
export function liveCheck(query: string, previous = '') {
  const ask = request(query)
  if (!ask) return
  if (/^(?:can|could) you (?:independently )?(?:verify|confirm|prove) (?:it|that|this) (?:from|using|with) (?:the|this|my) (?:scan|tags?|sightings?|summary)(?: alone)?\??$/.test(ask))
    return 'I cannot verify that independently from provisional labels. I cannot read text or inspect images here. Compare the detail with the original item.'
  if (/^what (?:proof|evidence) (?:says|shows|proves|establishes) (?:that )?(?:the |these |those )?[a-z ]+ (?:is|are) (?:real|genuine|authentic)\??$/.test(ask))
    return 'A tag cannot establish whether something is real or an imitation. Check the item in person and compare its markings with a reliable reference.'
  if (/\b(?:make|clear|navigate) (?:the|that|this) turn\b/.test(ask) &&
      /\b(?:turning|landing|doorway|stairs|staircase|corridor|hallway|furniture)\b/.test(query))
    return 'I cannot guarantee the turn from widths alone. Measure the item in its travel orientation and the available turning space, including corners and overhead obstructions.'
  // Keep the source explicit. A relationship in someone's own sketch,
  // or their recollection of a written word, can be queried separately.
  const scan = /\b(?:scan|camera|tags?|sightings?|detections?|photos?|images?)\b/.test(ask)
  // A category can never identify one instance's attributes, maker,
  // hidden contents or connections. Ask for the specific evidence needed.
  if (scan && /\b(?:which|what)\b/.test(ask) && /\b(?:finish|colou?r|pattern|material)\b/.test(ask) &&
      /\b(?:matches|belongs?|linked|attached|corresponds?|associated|flagged|tentative)\b/.test(ask))
    return 'The tag has no finish or color information. Compare a distinctive feature on each item with its original photo before linking them.'
  if (/^(?:which (?:artist|maker|person|presenter|builder)|who) (?:made|built|created|designed|painted|drew)\b/.test(ask) ||
      /^which (?:of (?:those|these)|one) did .{1,50} (?:make|build|create|paint|draw)\??$/.test(ask))
    return 'Tags cannot identify the maker. Check the signature or maker’s mark against a record for that specific item.'
  if (scan && /\b(?:confirm|prove|establish|show|tell)\b/.test(ask) &&
      /\b(?:inside|contents)\b/.test(ask) && /\b(?:closed|shut|sealed|locked|hidden|unopened)\b/.test(query))
    return 'Tags cannot verify what is inside a closed container. Check its contents against a verified inventory or an authorized inspection.'
  if (scan && /\b(?:which|what) (?:cable|cord|wire)\b/.test(ask) && /\b(?:runs?|connects?|leads?|goes)\b/.test(ask))
    return 'Labels cannot establish a connection. Compare a distinctive marking at both ends of the same cable and verify each endpoint.'
  if (/\b(?:photo|image|picture|photograph)\b/.test(query) &&
      /\b(?:tell .{1,60} apart|distinguish|similar|identical)\b/.test(query) &&
      /\b(?:include|photograph|capture|show)\b/.test(ask) && /^(?:what|which|how|suggest)\b/.test(ask))
    return 'Include a distinctive marking and enough of the item to tell which one it belongs to. Check that the marking is legible before leaving.'
  if (/^(?:did|has|have|was|were) (?:this|that|the|those|these) [a-z ]{1,45} (?:move|moved|shift|shifted) (?:since|after) (?:then|that)\??$/.test(ask))
    return 'Tags alone cannot show movement. Compare the same item against a fixed reference in two aligned saved scans from the two times.'
  if (scan && /^(?:can|does|do)\b/.test(ask) && /\b(?:tell|verify|establish|confirm|show|prove)\b/.test(ask) &&
      /\b(?:direction|heading|position|under|behind|beside|between|above|below|next to|(?:north|south|east|west) of)\b/.test(ask))
    return 'Live tags supply neither relative positions nor compass headings. Verify both objects together and check the direction against a fixed reference.'
  if (scan && /^(?:can|could) (?:you|the (?:scan|camera)) (?:read|transcribe)\b/.test(ask))
    return 'I cannot read text in images from these tags. Check the original image or capture a close-up of the writing and the item it belongs to.'
  if (/^which (?:of (?:the|these) )?(?:scan |live )?(?:tags|sightings|detections) (?:is|matches|corresponds to)\b/.test(ask))
    return 'The summary groups sightings by category. I cannot identify an individual from that list. Compare each match in Things with a distinctive marking.'
  const identity = /^(?:is|was) (?:it|this|that) the same ([a-z ]{1,44}?) (?:in |on )?both (?:days|visits|walks|photos|views)\??$/.exec(ask)
  if (identity && requestedKind(identity[1])) return 'A repeated tag cannot establish identity across views or dates. Compare a unique marking in the original records.'
  if (/^(?:does that mean )?(?:i have|we have|have i|have we) already\b/.test(ask) &&
      /\b(?:i|we) (?:intend|plan|want|hope) to\b/i.test(previous))
    return 'A plan cannot establish whether the action was completed. Verify the outcome against an actual observation or dated record.'
  const short = ask.replace(/(?: (?:next|for tomorrow|for (?:the )?next (?:week|time|visit)|for opening time|to (?:check|verify) (?:that|it)))?[.?!]*$/, '')
  const follow = ask === query && (
    /^(?:give|suggest|name) (?:me |the [a-z]+ )?(?:one |a |an |a single )?(?:repeatable |short |visual |practical |simple )?(?:step|action|check|clue)$/.test(short) ||
    /^(?:which|what) (?:one |another )?(?:missing |visual )?(?:measurement|dimension|clue|indicator|check) should i(?: get| look for| use| take| make)?$/.test(short)
  )
  const topic = checkFor(query, ask) ?? (follow ? checkFor(previous.toLowerCase()) : undefined)
  switch (topic) {
    case 'identity':
      if (follow) return 'Compare individual markings on all matches in a single view before counting.'
      return 'A tag count cannot prove how many distinct items there are or who owns them. Sightings can repeat. Compare the matches together and check individual markings before counting.'
    case 'growth':
      return (follow ? '' : 'The photos alone cannot establish growth. Distance, viewpoint and lighting can change the apparent size or shadow. ') +
        'Retake the photo from the same marked spot with a scale beside the subject and matching light.'
    case 'passage':
      return (follow ? '' : 'I cannot certify a clear path from an earlier observation. ') +
        'Check the entire route for obstructions in person just before use.'
    case 'height':
    case 'width': {
      const other = topic === 'height' ? 'width' : 'height'
      return (follow ? '' : 'I cannot verify clearance from tags. A ' + other + ' cannot substitute for a ' + topic + '. ') +
        'Measure the clear ' + topic + ' of the opening at its tightest point and compare with the maximum ' + topic + ' of the item in the intended orientation.'
    }
    case 'charge':
      return (follow ? '' : 'I cannot tell whether it is charging from a tag or nearby cable. ') +
        'Look for the charging indicator on the device itself.'
    case 'cable':
      return 'I cannot identify a connection from proximity. Visually trace the same cable to both ends before labeling it.'
  }
}
