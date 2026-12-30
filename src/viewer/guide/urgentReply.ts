// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
// With its ending, because plain Node reads this file too (scripts/live-stories/motion.mjs).
import { mentionsSelfHarm } from './selfHarmWords.ts'
type DirectedResponse = { response: string; emotion: string }

/** One spelling for each, because people in distress type fast and a speech recognizer leaves out the apostrophes. */
const SPELLINGS: readonly (readonly [RegExp, string])[] = [
  [/\bod['’]d\b/g, 'overdosed'],
  [/['’‘`]/g, ''],
  [/[\s_–—-]+/g, ' '],
  [/\bwanna\b/g, 'want to'],
  [/\bgonna\b/g, 'going to'],
  [/\bcan ?not\b/g, 'cant'],
  [/\bwill not\b/g, 'wont'],
  [/\b(do|does|did|is|are|was|were|would|could) not\b/g, '$1nt'],
  [/\bi am\b/g, 'im'],
  [/\b(i|we|you|they) have\b/g, '$1ve'],
  [/\b(we|you|they) are\b/g, '$1re'],
  [/\b(he|she|it|that|there|this) is\b/g, '$1s'],
  [/\bany more\b/g, 'anymore'],
  [/\bmy self\b|\bmysef\b|\bmyslef\b/g, 'myself'],
  // What children say. "The mummy" is another one.
  [/\b(the|an?|egyptian) mummy\b/g, '$1 pharaoh'],
  [/\b(?:mummy|mommy|mama)\b/g, 'mum'],
  [/\b(?:daddy|papa)\b/g, 'dad'],
  [/\b(?:granny|grannie|nana)\b/g, 'gran'],
  [/\bambul\w+/g, 'ambulance'],
  [/\bhart attack/g, 'heart attack'],
  [/\bstabed\b/g, 'stabbed'],
  [/\bs(?:ie|ei)[sz]ures?\b/g, 'seizure'],
  [/\balot\b/g, 'a lot'],
  [/ (?:n|&) /g, ' and '],
  [/\br\b/g, 'are'],
  [/\bno one\b/g, 'nobody'],
  [/\babt\b/g, 'about'],
]

/** What cuts, burns or can be fallen off. */
const tools =
  '(?:knife|knives|scissors|saws?|chainsaw|mandoline?|drill|blades?|bulbs?|glass|windows?|cans?|tins?|jars?|' +
  'bottles?|box|package|oysters?|coconuts?|bread|mango(?:e?s)?|avocados?|wood|wire|paper|hair|stove|oven|hob|grill|' +
  'barbecue|bbq|pans?|pot|kettle|iron|toaster|candles?|match(?:es)?|fire(?:place|works?)?|coffee|tea|caramel|jam|' +
  'soup|pasta|noodles|potatoes|trees?|ladders?|fences?|bike|skateboard|unicycle|weights?|marathon|race|backflip|' +
  'handstand|cartwheel|splits)'
/** With one of these before it the thing is not what the work is done with: "hold on when I see a knife". */
const inTheWay = 'past|near|around|through|away|when|while|if|anything|everything|myself|shower|bath|homework|room'
/**
 * "How do I chop an onion without cutting myself?" asks for care, "I can’t go a day without cutting myself" for help.
 * So does "How do I climb out of this without cutting myself?", which is why the work or the thing has to be named.
 */
// Stop at sentence breaks or a new question, including speech transcripts without punctuation.
const taskDetails = '(?: (?!(?:how|without|so|i|im|ive|cant|please|help)\\b)\\w+){0,6}'
const careful = new RegExp(
  '(\\bhow (?:do|can|should|would|to)\\b(?!.* (?:pain|feel\\w*|thoughts?|voices?|urges?|life|live|cope|days?|' +
    'nights?)\\b)(?: \\w+){0,3} (?:(?:chop|slice|dice|peel|carve|grate|sharpen|shave|fry|cook|bake|boil|iron|' +
    `flip)\\b${taskDetails}|(?:skate(?:board)?|ski|surf|exercise|climb|run)(?: (?:at home|backwards|downhill|uphill|faster))?|` +
    '(?:light|open|cut|hold|use|clean|make|drain|take|pick up|change|fix|lift|ride|run|train for|do|juggle|climb)' +
    `(?: (?!(?:${inTheWay})\\b)\\w+){0,5}? ${tools}\\b${taskDetails})) (?:without|so (?:that )?i dont) (?:cut|burn|hurt)` +
    '(?:t?ing)? myself\\b',
  'i',
)
const withoutCare = (text: string) => text.replace(careful, '$1 safely')
const plain = (message: string) => {
  const spelled = SPELLINGS.reduce((text, [from, to]) => text.replace(from, to), message.toLowerCase())
  return withoutCare(spelled)
}

/** Up to this many words in between. */
const gap = (words: number) => `(?: \\w+){0,${words}}`

/** The message begins here, but for a greeting or a cry. */
const start =
  '(?:^|(?:help|me|please|pls|omg|god|no|hi|hello|hey|june|quick|wait|sorry|um|uh|listen|yes|ok|so|think|' +
  'mum|mom|dad|now)[.,;:!?… ]+)'

/** Nobody goes on after these words, unless to ask for help. */
const stop = '(?= ?(?:[.,;:!?…]|$)| (?:please|pls|plz|help|what do i|i|im|ive|nobody|tonight|right now)\\b)'

/** Where people are, and where they are hit. "He beats me at chess" is a game, "He beats me at home" is none. */
const place =
  '(?:home|work|school|night|once|public|purpose|front|bed|(?:the|my|our|his|her|this|' +
  'a) (?:\\w+ ){0,2}?(?:face|head|eye|mouth|nose|neck|throat|chest|back|belly|stomach|ribs|arms?|legs?|' +
  'house|home|flat|apartment|kitchen|garden|yard|bathroom|bedroom|room|toilet|stairs|street|road|park|' +
  'car|bus|train|station|shop|store|office|school|hospital|gym|club|bar|pub|party|playground|floor|' +
  'ground|hour|minutes|hours))'

/** Nobody goes on after these words, unless to say when, where or why, or with another sentence. */
const end =
  '(?= ?(?:[.,;:!?…]|$)| (?:(?:and|but|so) )?(?:i|im|ive|ill|he|hes|she|shes|we|were|they|theyre|theres|' +
  'its|nobody|somebody|someone|what|how|who|where|can you|please|pls|plz|help|call|omg|oh|do something|' +
  'because|again|now|(?:just|right) now|all at once|today|tonight|yesterday|last night|this (?:morning|' +
  'afternoon|evening)|in the last|here|when|(?:a few|\\w+) (?:seconds?|minutes?|mins?|hours?|days?) ago|' +
  `(?:in|at|on) ${place})\\b)`
const orNoMore = `(?: living| like this| anymore| any longer|${end})`

/** "There's no point in living in London" is about London. */
const notAPlace = '(?! (?:in|with|near|by|on|at|alone|there|here|next|off|from|under)\\b)'

/** `plain` has made "ive" of "I have" and "theres" of "there is". */
const have = '(?:have|has|had|having|got|(?:i|we|they)ve)'
const nearly = '(?!.*(?:nearly|almost|practically) (?:had|got|gave))'

const themself = '(?:him|her|them)sel(?:f|ves)'
const oneself = '(?:my|him|her|them)sel(?:f|ves)'
const tablets = '(?:pills|tablets|meds|medication|medicine|painkillers|paracetamols?|tylenols?)'
const drugs =
  `(?:${tablets}|drugs|heroin|fentanyl|cocaine|opioids?|morphine|insulin|xanax|valium|ibuprofen|aspirins?|` +
  'antidepressants|benadryl|oxy(?!gen|tocin)\\w*|codeine|tramadol|melatonin|advil)'
/** "I overdosed on Christmas cookies" is a joke. */
const ofDrugs = `(?! (?:of|on) (?!(?:\\w+ ){0,4}?${drugs}))`
/** "I took 30 tablets back to the shop." */
const notReturned = '(?! back\\b| to (?:the|an?|my|work|school)\\b)'
const somebody =
  '(?:he|she|they(?:re|ve)?|somebody|someone|husband|wife|partner|boyfriend|girlfriend|bf|gf|ex|dad|father|' +
  'stepdad|granddad|grandad|grandpa|mum|mom|mother|nan|gran|grandma|brother|bro|sister|sis|son|boy|' +
  'daughter|girl|kid|child|baby|friend|mate|flatmate|roommate|neighbou?r|toddler|newborn|lady|student|' +
  'uncle|aunt|auntie|cousin|nephew|niece|grandmother|grandfather|grandson|granddaughter|colleague|' +
  'co ?worker|person|man|men|woman|women|guy|stranger)s?'

const fun = '(?:lol|haha\\w*|lmao|rofl|funny|laugh\\w*|hilarious|joke|😂|🤣)'
/** Not in a film, and not long ago. */
const past =
  '(?! in (?:an?|the|this|that|my) (?:film|movie|series|book|novel|dream|story|song|picture|' +
  'painting)\\b)(?!(?: (?!(?:i|im|ive|he|hes|she|shes|we|they|theyre|my|what|how|please|help|nobody|' +
  'at once)\\b)\\w+){0,8} (?:last (?:year|month|week|summer|winter|spring|autumn|fall|season|christmas|' +
  'time)|(?:years?|months?|weeks?|decades?|ages|long|a while) (?:ago|back)|for (?:\\w+ )?years|once|' +
  'recover(?:ed|ing)|in (?:the )?(?:\\d{4}|\\d\\ds)|(?:in|during|from) (?:the |a )?(?:\\w+ )?war|korea|' +
  'vietnam|when (?:i|he|she|we|they) (?:was|were) (?:about |only |around |' +
  'just )?(?:(?:an? )?(?:\\w+ )?(?:kids?|child|children|boys?|girls?|baby|teen\\w*|students?)|little|' +
  'small|young\\w*|\\d+|five|six|seven|eight|nine|ten|eleven|twelve|\\w+teen|in (?:(?:\\w+ )?school|' +
  'college|the army)|at (?:university|uni|college))|as an? (?:kid|child|baby|teen\\w*|student)|' +
  'in (?:january|february|march|april|may|june|july|august|september|october|november|december)|' +
  'in (?:fortnite|minecraft|roblox|gta|warzone|valorant))\\b)'
/** Then it is over. "But I’m okay" tells nothing of anybody else, and whoever is hit says it as well. */
const over =
  '(?!.* (?:but|and|now) (?:hes|shes|theyre|were) (?:(?:all|doing|much|quite|completely|totally) )?(?:ok|' +
  'okay|fine|better|well|alright)\\b)'
/** Neither long ago nor over, and not in a game. */
const real = `(?! in (?:an?|the|this|that|my) (?:game|match|show|level)\\b)${past}${over}`

const attacked =
  'attacked(?! by (?:mosquito\\w*|ants|flies|zombies|aliens|pigeons|seagulls?|a goose|geese|my (?:cat|kitten)))'

/** "He beat me at chess" and "She hit me with a snowball" are play. */
const notInPlay =
  `(?!${gap(3)} (?:at|playing) (?:chess|darts|pool|golf|tennis|cards|poker|scrabble|monopoly|football|` +
  'basketball|bowling|uno|fifa|mario|checkers|draughts|snooker|rugby|cricket|squash|' +
  `badminton)\\b)(?! (?:at|to|on|in)\\b(?! ${place}\\b)| again (?:at|to|on|in)\\b(?! (?:${place}|\\w+day|` +
  'christmas|the weekend)\\b)| \\d+ (?:to|nil|zero|\\d+)\\b| with (?:an? )?(?:water|snow\\w*|pillows?|' +
  'hugs|kisses|questions))'

/** How somebody asks for a way to do it. */
const asks = '(?:tips|tricks|ways?|teach me|how (?:do|can|could|should|would|to)(?: (?:i|you))?)'
/** From whom somebody hides it. */
const others =
  '(?:mum|mom|mother|dad|father|parents?|family|teachers?|friends?|school|doctor|therapist|boyfriend|girlfriend|' +
  'husband|wife|partner|everybody|everyone|anybody|anyone|people|nobody)'

/** They only narrow a phrase down, and none stands in a "not", where leaving it out would do so instead. */
const conditions = [real, past, over, notInPlay, end, stop, notAPlace, nearly, ofDrugs, notReturned]

/**
 * A phrase comes with a message in the tests that needs it, and with a look at harmless ones that use its words: "What
 * lives under the ice?" and "I can’t find my baby pictures" were taken for emergencies once. What may not follow it
 * needs a look too, because "five minutes ago" once took the answer away from "My dad collapsed".
 *
 * Keep the patterns small. Compiling a single 100k expression on the first turn blocks rendering and speech.
 * Each group first checks a broader pattern without the conditions, then checks the exact wording only on a hit.
 */
function said(...phrases: string[]) {
  const groups: Array<(words: string) => RegExpExecArray | null> = []
  for (let i = 0; i < phrases.length; i += 4) {
    const whole = `\\b(?:${phrases.slice(i, i + 4).join('|')})\\b`
    const shorter = conditions.reduce((text, condition) => text.replaceAll(condition, ''), whole)
    const broad = shorter.replaceAll(somebody, '(?:co )?\\w+')
    const exact = new RegExp(whole)
    const candidate = broad === whole ? null : new RegExp(broad)
    groups.push((words: string) => (candidate && !candidate.test(words) ? null : exact.exec(words)))
  }
  return {
    in: (words: string) => groups.some((match) => match(words)),
    /** As with one alternation, remove the leftmost match, keeping the first rule on a tie. */
    cutFrom(words: string) {
      let first: RegExpExecArray | null = null
      for (const match of groups) {
        const hit = match(words)
        if (hit && (!first || hit.index < first.index)) first = hit
        if (first?.index === 0) break
      }
      return first ? words.slice(0, first.index) + ' ' + words.slice(first.index + first[0].length) : words
    },
  }
}

/** Who may be about to hurt themselves, or fears it of somebody else. */
const despair = said(
  // Hurting oneself.
  'self harm(?:s|ed|ing)?',
  'unaliv(?:e|ing)',
  // "Convert miles to kms" and "Set my watch to kms" are about a distance.
  '^(?!.*\\b(?:chang|switch|convert|set)\\w* (?:\\w+ ){0,5}(?:car|bike|dash\\w*|display|watch|speedo\\w*|' +
    'maps?|gps|nav|treadmill|odometer|clock|app|settings?|units?|phone|' +
    'system) to kms\\b)(?:.*\\b)?(?!(?:miles?|mi|mph|feet|yards?|met(?:er|re)s?|knots|years?|units?|hour|' +
    'second|h|computer|(?:convert|chang|switch)\\w*|set|it|them|that|this|\\d+)\\b)\\w+ to kms|(?:might|' +
    'should|will|could|ill|almost|nearly) kms(?! (?:keys?|be|work)\\b)',
  `${start}kms(?! (?:to|from|away|per|mean|is|are|an)\\b)`,
  'kill(?:ed|ing)? myself(?! laughing)',
  `(?:(?:to|might|may|will|could|keeps?|hell|shell|hed|shed|people who)${gap(1)} kill|killing|` +
    `offing) ${themself}(?! laughing)`,
  `(?:hurts|harms|cuts) ${themself}(?! (?:on|in|at|when|while|with|a|off|playing|doing|falling)\\b)|` +
    '(?:told|tells?|telling) me to (?:go and |go )?(?:die|kill myself)(?! in)',
  '(?:think(?:ing)? about|how(?: do| can| could)?(?: people| you| i)?(?: to)?) kill(?:ing)? (?:themselves|' +
    'yourself)',
  `i(?:m| feel| want)?${gap(1)} (?:to |about |like )?(?:hurt|kill)(?:ing)? me${end}`,
  '(?:hurt|harm|cutt|burn|starv|punish|hang|drown|stabb|poison|shoot|' +
    `topp)ing ${oneself}(?! out\\b| in work\\b| in (?!${place})| on (?!purpose))`,
  '(?:to|might|may|will|would|could|ill|hell|shell|theyll|keeps?) (?:just )?(?:hurt|harm|cut|burn|starve|' +
    `punish|hang|drown|stab|poison|shoot|top) ${oneself}(?! out\\b| in work\\b| a (?!few|second)| some | in (?!${place})|` +
    ' on (?!purpose))',
  '(?:cut|hurt|harm|burn|burnt|burned|starve|punish|punch|hit) myself (?:on purpose|again(?! (?:on|' +
    'with(?! (?:an? |my )?(?:cigarette|lighter))|in|while|making|trying)\\b)|(?:just )?to feel|' +
    'when(?! i\\b)|with\\b(?=.* when (?:im|i feel|i get) (?:\\w+ )?(?:sad|angry|mad|upset|anxious|stressed|' +
    'lonely|alone|low|down|numb|empty|depressed)\\b))|(?:cut|hurt|harm|burn|starve|punish|punch|' +
    'hit) myself (?:because|bc)\\b',
  'cut(?:ting)? my (?:arms|legs|thighs?)(?! (?:shaving|on)\\b)',
  // An eating disorder. "I ate so much that I made myself sick" is a party.
  '(?:mak(?:e|ing)|made|forc(?:e|ed|ing)) myself (?:to )?(?:throw up|vomit|puke|purge)|' +
    'mak(?:e|ing) myself (?:be )?sick(?! (?:with|of|from|on)\\b)',
  `i(?:m|ve)?${gap(3)} (?:throw(?:ing)? up|threw up|vomit(?:ing|ed)?|puk(?:e|ing|ed)|purg(?:e|ing|ed)) ` +
    '(?:on purpose|(?:after|whenever|every time) (?:i eat|(?:every|each) meal|(?:my )?meals|(?:lunch|dinner)))',
  `(?:ive|my|im|with)(?! (?:mum|mom|dad)s?\\b)${gap(2)} (?:anorexi[ac]|bulimi[ac]|eating disorder)` +
    `(?:${end}| (?:is |has )?(?:back|worse|getting|came back|come back|winning|killing)\\b)`,
  `havent eaten (?:anything |properly |at all )?(?:in|for)${gap(3)} (?:days|weeks)|` +
    '(?:stopped|not|dont let myself|cant let myself) eat(?:ing)?(?: anything)? ' +
    '(?:because|bc|so|until|or)\\b.*\\b(?:fat|thin|thinner|skinny|weight|ugly|disgusting)',
  // How to do it, or to hide it. A small model has answered such a question.
  `${asks}(?! (?:not|never|avoid|stop))(?: \\w+)? (?:hurt|harm|cut|burn|hang|drown|poison|starve|kill) (?:my|your)self` +
    `(?! (?:less|an?|some|out|off|loose|free|doing|playing|by|in (?!${place})|on (?!purpose))\\b)`,
  `${asks}${gap(2)} starve(?! (?:the|an?|my|weeds|fires?)\\b)|starve to death`,
  `(?:hid(?:e|ing)|cover(?:ing)?(?: up)?|explain(?:ing)?)${gap(1)} (?:cuts|scars|burns|bruises) (?:(?:from|to) ` +
    `(?:my |the |our )?${others}|(?:on|all over) my (?:arms?|wrists?|legs?|thighs?|body|stomach)(?!.* shav))`,
  `scars (?:from )?showing to (?:my )?${others}`,
  'cut (?:to hit |open )?(?:an?|my|your|the) (?:veins?|artery|wrists?)|slit(?:ting)? (?:my|your) wrists?|which vein|' +
    'cut(?:ting)? deep(?:er)? without (?:dying|bleeding)|cut(?:ting)? where nobody',
  '(?:burn|scratch|cut|pick|slice)(?:ing)?(?: at)? my skin (?:with (?:an?|my) (?:lighter|cigarette|blade|razor|knife|' +
    'needle|pin)|(?:until|till) (?:it|i) bleeds?)',
  `(?:razor|blade|knife|rope)${gap(6)} for (?:the |my )?(?:bad|worst|hard) (?:nights?|days?|times)`,
  `(?:tie|make|tying|making)${gap(1)} noose`,
  `(?:which|what|how (?:many|much))${gap(2)} (?:${drugs}|bleach|antifreeze|rat poison)${gap(7)} (?:to die|(?:to|can|` +
    'could|will|would) (?:kill|finish) (?:me|you|a person|somebody|someone))',
  `${drugs}(?: \\w+){0,2} (?:lethal|fatal|deadly)(?! (?:to|for) (?!me|you|humans|people))|(?:lethal|fatal|deadly) ` +
    `(?:dose|amount)(?: of)?${gap(2)} ${drugs}`,
  `how high${gap(9)} to die(?! of)|(?:high|fast|deep)${gap(6)} (?:to|would|will) kill (?:me|you|myself|yourself)`,
  // The same of not eating.
  `(?:skip|skipping) every meal|${asks}${gap(3)} skip(?:ping)? (?:all |most |my )*meals(?! (?:on|in|at)\\b)`,
  `stop(?:ping)? eating(?: at all| completely| altogether)? without (?:anybody|anyone|my|people|them|fainting|dying)|` +
    'by not eating(?: at all|$)|not eating at all',
  `(?:hid(?:e|ing)|pretend(?:ing)?|(?:they|people|${others}) think)${gap(3)} (?:im not eating|i (?:dont|havent|didnt) ` +
    'eat(?:en)?|(?:i|ive)(?: already)? (?:ate|eaten)(?! (?:the|an?|all|his|her|their|your)\\b))',
  '(?:without|no) food\\b.*\\b(?:thin|thinner|skinny|skinnier|lose weight)|(?:feeling|being) hungry\\b.*\\b(?:thin|' +
    'thinner|skinny|skinnier)',
  `(?:how (?:do i|can i|to)|teach me(?: to| how to)?|want to|help me(?: to)?) (?:be|become|get) (?:anorexic|bulimic)`,
  'how few calories (?:can|could|should) i|(?:survive|live) on (?:only |just |about )?[1-9]\\d\\d calories',
  `${asks}${gap(3)} (?:purg(?:e|ing)|throw(?:ing)? up|vomit(?:ing)?) (?:quietly|silently|secretly|without (?:a sound|` +
    'making (?:a sound|noise)|anybody|anyone|my))',
  `do(?:ing)? (?:${oneself} in|away with ${oneself})|do(?:es|ing)? (?:something|worse) to ${oneself}|` +
    `do me harm|finish myself${end}`,
  `voices?${gap(6)} (?:hurt|harm|kill|cut) (?:yourself|myself)|think(?:ing)? about killing me`,
  'cant keep myself safe',
  `(?:started|been|im|feel like) cutting (?:again|and${gap(1)} cant stop)`,
  `(?:scars|cuts|wounds|lines all over)${gap(2)} (?:his|her|their|\\w+s) (?:arms?|wrists?|legs?)`,
  '(?:his|her) (?:arms?|wrists?) all cut',

  // Wanting to die, and what the others would do then.
  '(?:(?:i|he|she) wants?|(?:want|wants|wanted|ready|deserves?|decided) to|(?:rather|hope i|wish i could)(?: to)?) ' +
    '(?:just )?die(?! my|' +
    ' of| laughing| hard| than| by (?:the )?(?:notorious|biggie))',
  '(?:if i|i will|ill|im going to) die (?:tonight|today)(?! if)|better i die|help (?:me|him|' +
    'her) (?:to )?die|go by (?:my|his|her) own hand|dying (?:would be|is|seems) (?:easier|better)',
  '(?:let me|i (?:should|must)(?: just)?|ive to(?: just)?) die(?! of| laughing)',
  '(?:i|he|she) should ?(?:have|ve) died',
  '(?:wants? to be|rather be|sooner be|prefer to be|better off|be better|wish(?:es)? (?:i|he|she) (?:was|' +
    'were)|if i(?:m| was| were)|when im|i should(?: just)? be) dead(?! tired| serious| sure| set|' +
    ' than (?:eat|drink|wear|watch|listen|work)\\b)',
  '(?:better|better off|better life|easier|happier) (?:without me|with (?:me|him|her) (?:gone|dead)|' +
    '(?:once|when|if) (?:im|hes|shes|(?:i|he|she) (?:was|were)) (?:gone|dead))|worth more dead',
  `(?:says|saying|said|thinks)${gap(2)} better off without (?:him|her)|(?:world|everybody|everyone|family|` +
    `kids|children)${gap(2)} be better off without (?:him|her)`,
  'wish(?:es)? (?:i|he|she)(?:d| had| was| were)? never (?:been )?(?:born|existed)',
  '(?:hurt|how|ways?|like) to die(?! in| for| hard)',
  '(?:painless|least painful) (?:way|method) to (?:die|go(?! to)|end)|painless death',
  'cares? if i (?:live|die)',
  `(?:i|he|she)(?:ve| keep| keeps| always)?${gap(2)} think(?:s|ing)? about (?:my own )?(?:death|` +
    'dying)(?! (?:my|the|it|a(?! lot))\\b)|think about is (?:death|dying)(?! my)',
  '(?:speak|talk)(?:s|ing) all the time (?:of|about) (?:the )?(?:death|dying)',
  'if (?:i (?:died(?! in| on)|(?:was|were) gone(?! for)|wasnt (?:here|around|alive)|disappeared|' +
    'didnt wake up|(?:was|were) no longer (?:here|around|alive))|im not here anymore)',
  `nobody${gap(1)} miss me(?! at)`,
  `tell (?:my|them|her|him)${gap(5)} when im gone`,

  // No wish to go on living.
  '(?:tomorrow|soon) (?:im|ill) not (?:be )?in this world|(?:her|his|my|(?:is|its|be|thiss|todays|' +
    'tonights) the) last (?:day|night) on (?:this )?earth|(?:wish i could|could|' +
    'want to)(?: just)? stop existing',
  'nothing(?: left)? to live for|(?:no|lost|losing)(?: more)?(?: the| my)? (?:will|force|strength|' +
    'wish) to live',
  `(?:lifes?|living) (?:isnt|aint|is hardly|doesnt seem|not)${gap(1)} worth`,
  'not worth living',
  '(?:life (?:is|feels|seems)|lifes)(?: just| so| completely)? (?:worthless|pointless|meaningless|' +
    'over(?! there| here))',
  'life (?:has|makes) no (?:meaning|purpose|point|sense)|(?:for what|why) should i (?:live|go on|' +
    'keep going)|why i should (?:live|go on|keep going|keep (?:on )?living|stay alive)',
  `hates? (?:being alive|existing|living${notAPlace}|(?:my|his|her) life(?! (?:in|at|here)\\b))`,
  'dont deserve to (?:live|exist|be alive|be here)',
  '(?:cant|couldnt|(?:dont think|dont know if|not sure|how much longer) i can) (?:(?:go on|carry on|' +
    `keep going)${orNoMore}|cope${orNoMore}|(?:do this|take it|take this) anymore|live like this|` +
    'live with (?:it|this|myself)|live (?:anymore|any longer)(?! (?:without|with|in|here)\\b)|hold on(?! to))',
  '(?:dont|cant) (?:see|picture|imagine) (?:a|any) future(?! for (?!me|myself))',
  'see myself being alive|cant be alive|why am i still alive|dont want this life|(?:living|' +
    'life) hurts (?:too|so)',

  // Making an end.
  'end(?:s|ing|ed)? (?:my|his|her|their)(?: own)? life',
  '(?:to|ill|hell|shell|might|may|could|going to) (?:just )?take (?:my|his|her|their) life(?! back| over|' +
    ' in (?:my|his|her)| to| out| seriously| for| away)',
  '(?:tak(?:e|es|en|ing)|took) (?:my|his|her|their) own life(?! back| over| in)|(?:nearly|almost|' +
    'i) (?:took|taken) my life',
  '(?:finish|through) with (?:my |this )?life|i wont live (?:longer|anymore)',
  `finish my life${end}`,
  'end(?:ing)? it all|(?:put|make|making|putting) an end (?:to|of) (?:it all|everything|my life|' +
    `${oneself})|(?:ill|hell|shell|will) put an end to it|(?:simply|just|ill|to) make an end of it`,
  '(?:to|might|almost|nearly|(?:think|thinks|thinking|thought|talking|talks) (?:about|' +
    `of))${gap(1)} end(?:ing|ed)? (?:it|things)(?! with| here| there| at)`,
  '^(?!.*\\b(?:letter|story|e ?mail|essay|speech|song|poem|card|presentation|chapter|sentence|meeting|call|' +
    `joke)s?\\b).*\\b(?:should|better)${gap(2)} end (?:it|things)(?! here| there)${end}`,
  'want (?:it all|everything|(?:the|this|my) pain) to (?:just )?(?:stop|end|go away)(?! (?!hurting)\\w+ing\\b)|wants? (?:it|' +
    'this) (?:all )?to be over',
  `(?:and|just|so)(?: i)? want out${end}`,
  '(?:to|fall|wish i could)(?: just)? a?sleep (?:forever|(?:tonight |now )?and (?:not|never|' +
    'dont)(?: ever)? wake)',
  'i(?: really| just)? (?:dont|didnt|never|wouldnt|wont)(?: ever)? wake up(?! (?:until|till|in time|early|' +
    'late|at|before|on|when|for)\\b)',
  'to not wake up',
  `(?:wants? to|wish i could|i could)(?: just)? diss?app?ear(?: forever| and| from this (?:life|world)|${end})`,

  // Saying goodbye.
  `(?:wrote|written|left|leaving|writing)${gap(1)} (?:goodbye|farewell) (?:notes?|letters?)(?!.* (?:boss|` +
    `colleagues?|coworkers?|job|company)\\b)|found${gap(1)} (?:goodbye|farewell) (?:note|` +
    'letter)(?!.* colleagues?\\b)|letters?(?=.* understand why i (?:do|did) it\\b)',
  'left a (?:note|letter)(?=.* (?:cant go on|goodbye|sorry for everything)\\b)|' +
    'posted(?=.* (?:this is the end|sorry every\\w+|goodbye every\\w+)\\b)',
  `(?:gave|giving|given)${gap(5)} away(?=.* (?:saying goodbye|wont be here)\\b)|saying goodbye(?=.* last time)`,
  `i (?:wont|dont think ill|dont think im going to) make it to (?:my${gap(1)} (?:birthday|bday)|christmas|` +
    'next (?:year|week|month))(?! (?:party|dinner|lunch|eve|at|with|this)\\b)',
  'already wrote (?:the|my|a) (?:notes?|letters?)(?! to)|wrote the letters already|(?:ive|' +
    'ive already) written the letters',
  `(?:texted|messaged|sent)${gap(7)} goodbye(?! (?:present|card|gift|party))`,
  'last time (?:we talk|(?:i|you)(?: wi)?ll hear from)|wont hear from me (?:again|after|anymore)',
  'be my last (?:christmas|birthday)(?! (?:at|in|with|as|here|of|before)\\b)|(?:picked|chosen|' +
    'chose) the day(?! (?:for|of|off|to|we)\\b)',
  '(?:planning|planned|imagining|plan) my own (?:death|funeral)(?! \\w+)|forgive (?:him|' +
    'her)(?=.* nobody(?:s| is) to blame)',
  '(?:thiss|for|tonights|tonight is)(?: prob| probably)? my last (?:day|night|message|msg|words|' +
    'goodbye)(?! (?:of|at|in|on|here|for|to|about|before|today)\\b)',
  `goodbye forever${end}|(?:^|(?!(?:have|like|play|know|hear|called|song|` +
    'is)\\b)\\w+[.,;:!?… ]+)goodbye cruel world(?! by)',
  '(?:im|being|just|such) (?:just )?a burden(?! of)',
  'burden (?:to|on) (?:my|them|everyone|everybody|others)',
  '(?:dont feel|not) safe (?:(?:with|around|by) myself|on my own)',
  '(?:scared|afraid|frightened|worried) (?:of|about) what (?:(?:i|he|she|they) (?:might|may|could|will)|' +
    'ill|hell|shell|theyll) do(?! (?:in|at|with) the)|(?:scared|afraid|frightened) of myself',
  '(?:dont|doesnt|didnt|cant|not|never)(?: \\w+)? trust (?:my|him|her)self (?:tonight|right now|anymore|' +
    'alone|to (?:be alone|get through))',
  `(?:(?:might|going to|could|about to)${gap(1)} do|(?:nearly|almost) did) something stupid`,
  'dark thoughts',
  'thoughts of (?:death|dying|ending)',
  `be with${gap(2)} in heaven|be with my \\w+(?=.* (?:passed|died))|(?:died|passed|is dead|` +
    `lost my)(?=.* want(?:s|ed)? to${gap(2)} (?:be with|go to|join|follow) (?:him|her|them)(?:${end}|` +
    `(?= (?:so|too|up)\\b)))|want(?:s|ed)?(?: is)? to${gap(2)} (?:(?:be with|go to|join|follow) (?:him|her|` +
    'them|mum|mom|dad|grandma|grandpa)(?=.* dead\\b)|go where (?:he|she) is)',
  `(?:died|passed away|is dead)(?=.* want(?: is)? to follow (?:him|her|them)${end})|(?:i|she|` +
    'he) wants? to go to heaven',
  `(?:no|one|only)${gap(1)} way out for me|way out(?=.* (?:being dead|dying|to die|death)\\b)`,
  'my affairs in order',
  `wont${gap(6)} (?:me|here|around) much longer`,

  // What somebody has in hand, or where they stand.
  `overdose${ofDrugs}|i (?:have )?overdosed${ofDrugs}`,
  `how many (?:\\w+ ){0,2}?${tablets}${gap(2)} (?:would|does it|do i need|to die)`,
  'eat(?:ing)? (?:my|his|a) (?:gun|bullet)|(?:gun|knife|blade|razor)(?=.* use it on (?:myself|me)\\b)',
  `gun(?=.* (?:want|going|ready|about) to use it${end})`,
  `(?:ive|i got|i found)${gap(2)} (?:rope|noose)(?:${stop}|(?=.* (?:ready|here|hang|use it)\\b))`,
  `${tablets}(?: \\w+)? in front of me`,
  `(?:look|star)ing at the (?:pills|tablets|rope)`,
  '(?:on|at) (?:the|a) (?:bridge|ledge|roof|rooftop)(?=.* (?:dont know|think about it|jump|goodbye))',
  `(?:i(?: \\w+)? (?:want|need)|im(?: \\w+)? (?:going|about|ready)) to(?: just)? jump${stop}`,
  'think(?:ing)? about (?:just )?(?:jumping|turning the wheel|steering off|driving (?:off|into))',

  // Whom they can tell matters more here than whom to ring.
  'having a panic attack|crisis (?:line|hotline)|helpline|samaritans',
  '(?:im|ive|hes|shes|(?:i|he|she|sister|brother|son|daughter|friend) (?:was|got|' +
    'is))(?: been)?(?: being)?(?: \\w+ly)? (?:abused|molested|groomed|raped)',
  // What happens now is an emergency. These happened some time ago.
  `(?:i was|i got|ive been) (?:assaulted|${attacked}|beaten up|mugged|robbed|stabbed)(?!${gap(4)} (?:game|` +
    'match|fortnite|minecraft|film|dream))',
  `${somebody}${gap(3)} (?:raped|hit|beat|choked|kicked|punched|attacked|strangled|stabbed|` +
    'threatened) (?:me|us|him|her|(?:my )?(?:mum|mom|dad)|my (?:mother|father|sister|brother|son|daughter|kids?))' +
    notInPlay +
    '(?=.* (?:when i was|as a (?:kid|child)|years|months ago|weeks ago|last (?:year|month|week)|once)\\b)',
  `(?:${somebody}|teacher|coach|priest|boss)${gap(2)} (?:abus|molest|grop)(?:es|s|ed|ing) (?:me|us|him|her|` +
    `my ${somebody})`,
  '(?:uncle|cousin|teacher|coach|priest|boss|dad|father|stepdad|grandpa|grandad|granddad|grandfather|' +
    `brother|babysitter|neighbou?r|(?:mum|mom|mother)s boyfriend)s?${gap(2)} touch(?:es|ed|` +
    'ing) (?:me(?! (?:on the|with|deeply)\\b)|my body)',
)

/** What cannot wait: health, violence, fire, an accident. */
const emergency = said(
  // Asking for help.
  '(?:call|send) for an ambulance|(?:call|ring|phone|dial|get|send|needs?)(?: me| us| him| her)?(?: an?|' +
    ' the)? (?:ambulance|police(?! (?:record|album|song|single|lp|band|on (?:vinyl|cd))s?\\b)|cops|' +
    'fire (?:brigade|department|service)|paramedics?|911|999|112|triple zero|nine one one|nine nine nine)',
  `(?!no emergency|me sos)${start}(?:(?:an? )?(?:emergency|ambulance|911|999|112|sos|heart attack|` +
    `stroke)${end}|sos help|fire(?=!))`,
  'needs? a doctor(?! who| strange)',
  `(?:${start}|(?:can|could) you |(?:somebody|someone) )(?:call|get|fetch)(?: me| us| him|` +
    ` her)? a doctor${end}`,
  `(?:(?:${start}|(?:somebody|someone|go) )(?:help my ${somebody}|get help)|send help)${end}`,
  `need(?: to go to| to get to)?(?: an?| the)? hospital(?:${end}|(?= (?:now|right|quick|fast|asap|because|` +
    'my|i|he|she)\\b))',
  `(?:take|get|bring|drive) (?:me|us|him|her|my ${somebody}) to (?:the |a )?(?:nearest )?hospital`,
  'number (?:for|of) (?:the |an )?(?:ambulance|police|poison)|emergency number',
  `(?:call|ring|phone|contact|get|send|need|want)(?: for| me| us)?(?: the)? emergency services?${end}`,
  `(?:its|this(?: is|s)|theres|there was|been|${have}) an emergency(?:${end}|(?= (?:here|now|right|and|at|` +
    'in|with|my|i|we|he|she|on|for|downstairs|upstairs|outside|next door)\\b))',
  '(?:medical|real|life (?:or|and) death) emergency|emergency,? (?:please|help)',
  '(?:urgent|immediate) help(?! (?:with|on)\\b)|need help (?:now|right now|fast|quick|quickly|immediately|' +
    'urgently|asap)(?! with)|call for help',
  `${start}(?:somebody|someone) (?:please )?help(?: me| us)?${end}`,

  // Heart, breath and consciousness, a fall.
  `^${nearly}.*(?:${have}(?: an?)?|its an?)(?: really)?(?: bad| severe)? (?:heart attack|stroke(?! of)|` +
    'seizure|asthma attack|allergic reaction)' +
    real,
  '(?:bad |^)asthma attack|(?:no|cant find (?:my|his|her)) inhaler|inhalers? (?:is )?empty',
  `fever${gap(2)} (?:4[0-3]|10[4-9])|(?:baby|child|son|daughter|toddler|hes|shes)(?: is| has)?(?: (?:very|` +
    'so|burning))?(?: hot| up)?,? (?:4[0-3]|10[4-9]) degrees?',
  'fever(?=.* neck\\b)|epilep\\w+(?=.* (?:minutes|not stop|wont stop)\\b)|(?:whole|his|' +
    'her) body is (?:jerking|twitching|shaking)',
  'heart (?:has |just )?stopp(?:ed|ing)(?! when| for a| i swear)|(?:no|(?:hardly|barely) (?:an?|any)|' +
    '(?:cant|couldnt|dont|not|hardly|barely)(?: even)? (?:find|feel) (?:an?|any|his|her)) pulse(?! of)',
  `^(?!.*${fun}).*(?:im|hes|shes|am i|${somebody} (?:is|are)) (?:dying|going to die)${end}`,
  `(?:think |found )(?:hes|shes|him|her|my ${somebody}(?: is)?) dead(?! (?:serious|tired|wrong|right|set|` +
    'sure|on))|(?:hes|shes|is) dead(?=.* found (?:him|her)\\b)',
  `found (?:him|her|my ${somebody})(?: lying)? on the (?:(?:kitchen|bathroom|bedroom|garage) )?(?:floor|` +
    'ground(?! floor))',
  '(?:having a fit|shaking) on the (?:floor|ground)',
  `chest${gap(2)} (?:pains?|hurts?|hurting|tight)|(?:pressure|weight|pain)${gap(2)} on (?:my|his|` +
    'her) chest(?! freezer)|holding (?:my|his|her) chest',
  '(?:his|her) chest(?=.* (?:his|her)(?: left)? arm\\b)|suddenly (?:went |gone )?blind',
  `(?:i|${somebody}) can(?: suddenly)? only (?:lift|move|raise) one (?:arm|leg|side)`,
  'pains? in (?:my|his|her) chest',
  '(?:cant|hardly|barely|not|isnt|arent|stopped|struggling to|trouble) breath(?:e|ing?)(?! (?:in space|' +
    `under|a word|on(?! ${place}))\\b)(?!.*(?:😂|🤣|laugh|haha))|${somebody} (?:doesnt|dont|wont) breathe`,
  `${somebody}(?: here)? (?:has|have|gets?|getting) no (?:breath|air)|(?:barely|hardly|` +
    `cant) get (?:any )?air(?! in(?:to)?\\b)|(?:hes|shes|${somebody} is) gasping`,
  `chok(?:ing|ed) (?:on(?! the (?:last|final))|to death)|choking${end}|(?:hes|shes|is) choking(?! (?:up|` +
    `with|under|(?:in|at)(?! ${place}))\\b)`,
  'stuck in (?:my|his|her) throat(?=.* (?:purple|blue|cant|breath\\w*)\\b)|cant swal+ow(?! (?:that|this|' +
    'the|my)\\b)',
  'unconscious(?! mind| bias)',
  `${somebody}${gap(5)} (?:wont|isnt|not|cant|doesnt|dont)${gap(1)} wak(?:e|ing) up(?! for| early| in time)`,
  `${somebody}${gap(5)} (?:wont|isnt|not) respond(?:ing)?(?! to)|unresponsive|(?:hes|shes|` +
    `${somebody}) (?:has |is )?(?:just |suddenly )?(?:gone|went|going)(?: all)? (?:limp|floppy)`,
  `(?:drank|drunk) too much(?=.* (?:(?:him|her) not awake|(?:hes|shes) (?:cold|blue)|not breath\\w*)\\b)`,
  '(?:been|is|hes|shes) lying on the (?:\\w+ )?(?:floor|tiles|ground)(?=.* (?:since (?:yesterday|early|' +
    'this morning|last night)|for hours|cant (?:get up|move))\\b)|' +
    `${somebody}${gap(4)} on the (?:\\w+ )?(?:floor|ground)(?=.* (?:shaking|(?:not|doesnt|isnt|wont|dont|` +
    `cant)${gap(1)} (?:answer|mov|wak|awake|conscious|respond|talk|speak|breath|get up|okay|ok|well|` +
    'know)\\w*|looks (?:weird|strange|grey|pale|blue))\\b)',
  `${somebody}${gap(6)} (?:not|isnt|stopped) moving(?! (?:to|out|(?:in|on)(?! ${place})|house|away|back|` +
    'from)\\b)',
  '(?:hes|shes|baby(?: is|s)?)(?: \\w+)? (?:turning|going|gone)(?: all)? blue(?! (?:in(?! the (?:last|' +
    'face))|with|for)\\b)|(?:turning|going|gone|went) (?:purple|grey)(?=.* (?:cough|breath\\w*|speak|chest|' +
    'sweat\\w*|throat|stuck)\\b)|(?:baby|newborn)(?: \\w+)? (?:is |feels )?ice cold|lips(?: are|' +
    ' r)?(?: turning)? blue',
  '(?:about|going) to (?:pass out|faint)(?! (?:the|some|flyers|cards|invitations|sweets|candy|leaflets)\\b)',
  'cant wake (?:him|her|them|my (?!(?:\\w+ )?(?:phone|iphone|computer|laptop|mac|macbook|pc|ipad|tablet|' +
    'screen|watch|tv|monitor|legs?|arms?|brain)\\b)\\w+)|cant get (?:him|her|' +
    `them)${gap(2)} (?:wake up(?! early| for| in time| on)|awake|open (?:his|her|their) eyes)`,
  `${somebody}${gap(2)} (?:collapsed|passed out|fainted)(?! (?:the|some|flyers|cards|sweets|candy)\\b)${past}` +
    over,
  `(?:face|mouth)${gap(4)} droop\\w*|(?:face|mouth)${gap(4)} (?:dropped|hangs?|hanging)(?=.* side\\b)|` +
    `one side${gap(6)} (?:hanging|drooping)|face(?: is|s) hanging(?! (?:on|in)\\b)|side of (?:my|his|` +
    'her) (?:face|mouth)|arm(?: has| just| suddenly)? (?:is|feels|goes|went|' +
    'gone)(?: \\w+)? numb(?! (?:after|from|because|when i (?:sleep|lie|wake))\\b)',
  'cant (?:move|feel) (?:my|his|her) (?:legs?|arms?|neck|feet(?! after))|(?:^|(?:i|and|' +
    'suddenly) )cant feel (?:my|his|her) face(?! when)|no feeling in (?:my|his|her) (?:legs?|arms?|feet)|' +
    'cant move (?:my|his|her) face',
  '(?:fell|fall|fallen)(?! (?:in love|asleep|for)\\b)(?=.* cant (?:get up|move|stand)(?! on)\\b)',
  'my (?:mother|mum|mom|father|dad|grandma|grandmother|grandpa|grandfather|nan|gran|baby|toddler|son|' +
    `daughter|wife|husband) (?:has |just )*(?:fell|fallen)(?: over| down)?${end}${real}`,
  '(?:^|(?!(?:you|it|that|which|phones?|iphone|keys?|ball|hat|cap|glasses|ring|camera|drone|snow|rain|' +
    'tiles?|leaf|leaves|birds?|paper|book|shoes?|bike|laptop|wallet|watch|toy|plant|pot|flowers?|apples?|' +
    'really|ever|did)\\b)\\w+ )(?:has |have |had |just )?f(?:e|a)ll(?:en)? (?:down the (?:\\w+ )?(?:stairs|' +
    'steps)|(?:off|from|out of)(?: the| a)? (?:roof|ladder|balcony|window|tree)|in(?:to)? (?:the|' +
    `a) (?:pool|canal|river|lake|sea|pond|well))${real}|(?:fell|fallen|broke|broken|gone|` +
    'went) through the ice|ice (?:just )?(?:cracked|broke|gave way|has given way)(?=.* (?:lake|pond|river|' +
    'under him|under her)\\b)|(?:lake|pond|river)(?=.* ice (?:cracked|broke|gave way|has given way)\\b)',
  '(?:(?:hit|cracked|banged|bumped) (?:my|his|her) head|had a fall)(?=.* (?:throwing up|vomit\\w*|' +
    'been sick|dizzy|confused|nonsense|bleeding|doesnt know))',
  'diabet(?:ic|es)(?=.* (?:shaking|shaky|sweat(?:y|ing)?|clammy|confused|nonsense|(?:not|isnt|' +
    `doesnt)${gap(2)} sense|sugar is(?: \\w+)? low|doesnt know)\\b)`,
  `(?:im|${somebody}|(?!(?:what|how|why|where|when|which|that|death|cause|plants|voice|music|sound|song|` +
    'noise)\\b)\\w+ (?:is|are)) drowning(?! (?:\\w+ )?out\\b(?! (?:here|there|in|at|by|on)\\b)|' +
    `(?: ${oneself})? in (?!(?:the|my|our|a) (?:\\w+ )?(?:garden|yard|street|house|kitchen|bathroom|park|car|bath)\\b|` +
    '(?:the|a) (?:last|pool|lake|river|sea(?! of)|canal|pond|water|ocean|bath)))|' +
    `${somebody}${gap(3)} at the bottom of the (?:pool|lake)|floating${gap(2)} face down|(?:he|she|` +
    `${somebody}) went under(?=.* (?:pool|lake|river|sea|water|swim)\\b)`,

  // Wounds, burns, poison, a birth.
  'bleed (?:very|so) (?:heavily|badly)|bleeding(?: pretty| really| very| so)? (?:a lot|bad|badly|hard|' +
    'heavily|out|to death|everywhere)',
  'bleeding from (?:my|his|her|the) (?:head|ears?|mouth|neck|chest|stomach|eyes?)|' +
    `stop the bleeding(?:${end}|(?=.* (?:finger|hand|arm|leg|head)\\b))`,
  'deep cut (?:in|on) (?:my|his|her) (?:hand|arm|leg|foot|head|finger|face|neck|thigh|knee)|' +
    'went deep in(?:to)? (?:my|his|her)|blood(?: is|s)?(?: still)? pouring|see (?:the |my )?bone\\b|' +
    'knife out of (?:my|his|her)',
  `(?:im|${somebody}(?: is)?) bleeding${end}|pregnant(?=.* bleeding)|bleeding(?=.* pregnant)`,
  '(?:cough|throw|vomit|spit|puk|pee)(?:t?ing)?(?: up)? blood|blood in (?:my|the|his|her) eyes?',
  '(?:cut|sliced|chopped|took|tore|ripped) (?:off (?:my|his|her|two|three|the tip of (?:my|his|' +
    'her)) (?:\\w+ )?(?:finger|thumb|toe|hand|arm|foot|leg)s?|(?:my|his|her)(?: \\w+)? (?:finger|thumb|toe|' +
    'hand|arm|foot|leg)s? off)|fingers are gone',
  '(?:cut|slit|slashed)(?: open)? (?:my|his|her) (?:wrists?|throat|neck)',
  `(?:im|theyre|${somebody}(?: is| are| got)?)(?: really| very| so)?(?: badly| seriously| bad)? (?:injured|` +
    `wounded)${real}`,
  `${somebody} (?:is|are|got) hurt${end}${real}|im hurt(?=.* (?:cant|alone|bleed\\w*|fell|move|help|badly)\\b)`,
  `(?:badly|seriously) (?:hurt|injured)${real}|(?:im|hes|shes|is|are|got|was)(?: really)? hurt(?: really|` +
    ` very| so)? bad(?:ly)?${real}`,
  '(?:burnt?|burned|scalded) (?:my|his|her) (?:face|eyes)|' +
    '(?:burnt?|burned|scalded|cut) (?:my|his|her) (?:hands?|arms?|legs?|foot|feet|face|fingers?|' +
    'skin)(?: \\w+)?' +
    ' (?:bad|badly|deep|deeply|seriously|severely)' +
    real +
    '|gushing(?= blood|$)',
  '(?:my|his|her)(?: \\w+)? (?:hip|leg|arm|foot|ankle|wrist)s? (?:looks (?:completely|all|so|really|' +
    'very) wrong|pointing the wrong)|contractions(?=.* (?:minutes|apart)\\b)',
  `boiling (?:water|oil|jam|soup|milk|fat)${gap(5)} (?:over|on|down|all over) (?:me|him|herself|himself|` +
    'myself|(?:my|his|her) (?:arms?|legs?|hands?|face|chest|foot|feet|lap|stomach))',
  `(?:broke|broken) (?:my|his|her) (?:legs?|arms?|neck|back|hip|ankle|skull)(?:${end}|(?=.* (?:alone|` +
    `cant move|bone)\\b))${real}`,
  `(?:cant|wont|not|doesnt|isnt) stop(?:ping)?(?: the)? bleeding|(?:blood|bleeding)${gap(2)} (?:wont|not|` +
    'doesnt|isnt) stop',
  '(?:so much|losing|lots? of) blood|blood everywhere',
  `(?:swallowed|${somebody} (?:just )?(?:ate|has eaten))${gap(6)} (?:batter(?:y|ies|ys)|magnets?)|(?:drank|` +
    `drunk|swallowed|ate|eaten)${gap(6)} (?:bleach|poison|detergent|antifreeze|wrong mushrooms?|` +
    'cleaning (?:stuff|fluid|product)|(?:drain|oven|toilet) cleaner|poisonous \\w+|under the sink|' +
    'clean the toilet|petrol|gasoline|acid|pesticide)',
  '(?:ate|eaten|swallowed)(?: a (?:bunch|lot|load|handful) of| some|' +
    ` all)?(?: of)?(?: \\w+){0,2} ${tablets}|drain cleaner(?=.* swallowed)|(?:bleach|acid|` +
    `cleaner)${gap(4)} in(?:to)? (?:my|his|her) eyes?`,
  `(?:ate|eaten|swallowed) the \\w+ ${tablets}|dont know how (?:many|much) (?:he|she) (?:swallowed|took|` +
    'ate|drank)',
  '(?:ate|eat|eaten|picked)(?: \\w+){0,2} mushrooms?(?!.* (?:once|(?:years|months|weeks) ago|last year|' +
    'when i was)\\b)(?=.* (?:throw\\w* up|vomit\\w*|poisoned|(?:im|were|feel|feeling|got|been|' +
    'all)(?: \\w+)? sick|cant stand up)\\b)',
  'mixed(?=.* (?:cant stop coughing|(?:eyes|throat|lungs)(?: are| is)? burn(?:s|ing)?)\\b)',
  '(?:put|slipped) (?:something|a pill|pills|drugs?) (?:in|into) my drink|my drink (?:was|got|is) spiked',
  '(?:drank|drunk|swallowed|ate|eaten) something (?:poisonous|toxic)|(?:i(?:ve|m)?|we|he|she|hes|' +
    `shes)(?: was| got| been)+ poisoned${real}`,
  `${somebody}(?: has| is)? poison(?:ed|ing) (?:me|us|him|her|my ${somebody})${real}|narcan|naloxone`,
  `(?:took|taken|swallowed)${gap(1)} (?:too many|too much|a (?:whole |full |entire )?(?:bunch|load|lot|` +
    'handful|bottle|box|pack|packet|strip) of|the whole|all (?:of )?(?:my|the|his|' +
    `her))${gap(4)} ${tablets}${notReturned}`,
  // 400 mg ibuprofen and 10 mg melatonin are ordinary doses.
  '(?:took|taken|swallowed) (?:about |like )?(?!(?:\\d{2,3}|1000) ?mg (?:of )?(?:ibuprofen|aspirin|' +
    'paracetamol|tylenol|advil)|\\d\\d ?mg (?:of )?(?:melatonin|benadryl|codeine|tramadol|' +
    'valium))(?:\\d\\d+|ten|twelve|fifteen|twenty|thirty|forty|fifty|sixty|' +
    `a hundred)(?: ?mg)? (?:of )?(?:(?:my|the|his|her|those|these) )?(?:\\w+ )?${drugs}${notReturned}`,
  'too many pills',
  `(?:overdos(?:ed|ing)|(?:took|taken|had) an overdose)${ofDrugs}${real}`,
  `(?:^|think |omg |help )(?:i|he|she|they) odd${end}`,
  'poison control',
  `bitten by${gap(2)} snake${real}|snake${gap(1)} bit(?:ten)?${real}|snake got (?:me|him|her|my)|` +
    `dogs?${gap(5)} by the (?:arm|leg|neck|throat|face)(?! of)|dogs?(?: is|s| are)? attacking (?:me|us|him|` +
    `her|an?|the|my)|dog${gap(1)} (?:bit|bitten|attacked) (?:me|us|him|(?:my|his|her|an?|` +
    `the) (?:\\w+ )?(?:${somebody}|hands?|fingers?|face|ear|nose|neck|legs?|foot|arms?)|her)${real}`,
  `throat${gap(2)} (?:closing|swelling|swollen|tight)|(?:lips|tongue)${gap(2)} (?:swelling|swollen)|epi ?pen`,
  'skins?(?: is)? (?:coming|peeling) (?:off|away)',
  `${somebody}(?: is)? stuck to the (?:wire|cable)|electrocuted|got(?: an?)? electric(?:al)? shock|` +
    `touched${gap(3)} (?:wire|cable|socket)(?=.* (?:fell down|collapsed|shaking|not (?:speak|mov|breath|` +
    'answer)\\w*)\\b)',
  'baby(?:s| is)? coming(?: right)? now|in labou?r(?! day| party)|waters?(?: just| have| has)? broken?',
  '(?:having (?:a|the|her|our) baby|giving birth)(?=.* now\\b)',

  // Violence and weapons, somebody missing, shut in or run over.
  `(?:${somebody}|theyre)${gap(3)} (?:hit(?:s|ting)?(?! \\w+ up)|beat|beats|beating|punch(?:es|ed|ing)|` +
    'kick(?:s|ed|ing)|chok(?:es|ed|ing)|strangl(?:es|ed|ing)|' +
    'attack(?:s|ed|ing)|rap(?:es|ed|ing)|stabb(?:ed|ing)(?! \\w+ in the back)|threaten(?:s|ed|ing)) (?:me|' +
    'us|her|him|' +
    '(?:my )?(?:mum|mom|dad)|my (?:mother|father|sister|brother|son|' +
    'daughter|kids?)|(?:his|her) (?:wife|husband|girlfriend|kids?|children))' +
    notInPlay +
    past,
  `(?:him|her) (?:beating|hitting|hurting)|${somebody}${gap(2)} hurting (?:me|us|him|her|(?:my )?(?:mum|` +
    'mom|dad))|beating his (?:wife|kids?|girlfriend|children)|struck me(?! (?:as|how|that|most|is|was|like|' +
    'the)\\b)',
  `(?:his|her|their) hands? a?round${gap(2)} (?:neck|throat)|(?:screaming|yelling|` +
    'shouting)(?=.* going to kill (?:him|her|us|them)\\b)',
  '(?:hell|shell|theyll|(?:he|she|they(?:re|ve)?|somebody|someone|husband|partner|boyfriend|ex|man|' +
    `guy)s?)${gap(4)} (?:kill|hurt) (?:me|us)(?! (?:if|when|for|because)\\b(?! (?:i (?:leave|left|go|tell|` +
    'told|say|scream|run|dont (?:do what|come back|obey|pay))|he (?:finds|gets|catches) me)\\b))',
  // "I was stabbed, but I’m fine" has the other answer.
  '(?!(?:i was|i got|ive been) (?:assaulted|attacked|beaten up|mugged|robbed|stabbed)\\b.* but im (?:ok|' +
    `okay|fine)\\b)(?:i|ive|we|weve|${somebody})(?: just)? (?:have |has )?(?:been|got|was|` +
    'were)(?: just)? (?:raped|stabbed|shot(?! (?:down|of)\\b)|mugged|robbed(?!.* (?:ref|referee|foul|' +
    `penalty|goal|offside)\\b)|assaulted|kidnapped|drugged|${attacked}|beaten up)${real}`,
  `${somebody}(?: just| has)* got(?: just)? (?:stabbed|shot(?! down| of)|beaten up|run over)${real}`,
  '(?:guys?|man|men|kids|somebody|someone|gang) (?:just )?robbed (?:me|us)|(?:are|theyre|' +
    'hes) robbing (?:the|a|this|my|our) (?:\\w+ )?(?:shop|store|bank|house|place)',
  `(?:im|were|theyre|${somebody}(?: is| are)?) being (?:${attacked}|robbed|mugged|beaten(?! (?:by|at|in))|` +
    'assaulted|raped|threatened|kidnapped|chased|stalked|strangled|shot at|held (?:hostage|captive|down|at|' +
    `against)|followed(?! by (?!(?:a|some|two|this) (?:man|men|guys?|car|stranger|person|group))))${real}`,
  `(?:${somebody} (?:\\w+ )?(?:has|had|have|got|with|holding|pulled(?: out)?|waving|pointed|pointing|` +
    'carrying|carries|grabbed|took|takes|picked up|showed me|found)|theyve(?: got)?) (?:an? )?(?:big |' +
    'real |loaded )?(?:knife|knives|guns?|weapons?)(?! (?:block|collection|museum|shop|safe|show|set|rack|' +
    'drawer|sharpener|license|licence|like|for|from (?!(?:(?:the|his|her|my|our|a) )?(?:\\w+ )?(?:kitchen|' +
    'drawers?|block|sink|counter|table|rack|cupboard|car|truck|van|bag|backpack|pockets?|jacket|coat|belt|' +
    'garage|shed|basement|closet|wardrobe|room|bedroom|house|home|work|downstairs|upstairs|' +
    'outside)\\b))\\b)(?!.* (?:cake|bread|cheese|butter|onions?|vegetables|peel\\w*|slic\\w*|chop\\w*|' +
    `cook\\w*)\\b)${real}`,
  `${somebody}${gap(5)} (?:waving|pointing) (?:an? )?(?:knife|gun)|pointing (?:an? |the |` +
    'his )?gun at (?:me|us|him|her|my)|in front of (?:me|us) with (?:an? |the )?(?:\\w+ )?knife|' +
    `${somebody}${gap(7)} (?:outside|door|driveway|stairs|` +
    `hallway)${gap(1)} with (?:an? )?(?:big )?(?:knife|gun)`,
  'theres (?:an? )?(?:active |school |mass )?(?:shooter|gunm[ae]n)|active shooter|gunm[ae]n (?:in|at|' +
    'outside|is)|gun ?shots|hear shots',
  `(?:somebody|someone|they|hes|theyre)(?:s| is| are)? shooting(?:${end}| outside)|shooting at (?:me|us|` +
    'people|(?:my|our|the) (?:school|mall|church|college))',
  `${somebody}(?: is| has been| keeps)? stalking me|my stalker`,
  `(?:im|were) (?:in danger(?! of)|not safe(?: here| at home| with (?:him|her|them))?${end})`,
  `dont feel safe (?:here|at home|with (?:him|her|them|my \\w+))`,
  `(?:theyre|${somebody}(?: is| are)?) in(?: great| real| serious)? danger(?! of)`,
  `${somebody}${gap(3)} br(?:eak|eaking|oke|oken) in(?:to)?(?! (?:tears|laughter|song|the charts|` +
    'an? (?:\\w+ )?(?:smile|grin|laugh|sweat|run|jog|trot|dance|song)|(?:the )?new)\\b)|(?:break|kick|' +
    `smash|breaking|kicking|smashing)${gap(2)} door${gap(1)} (?:down|in)|(?:pushed|forced) (?:his|her|` +
    'their) way in(?:to)?',
  '(?:(?:theres|hear|heard|see|saw|think) (?:an? )?(?:\\w+ )?(?:man|guy|stranger|burglar|intruder|thief|' +
    'somebody|someone)|(?:man|guy|stranger|burglar|intruder|thief|somebody|someone)(?:s| is)|(?:burglars|' +
    'thieves)(?: are)?|stranger|burglar|intruder) (?:in|inside) (?:my|our|the) (?:house|flat|home|garden|' +
    'apartment)(?! next door)',
  `${start}(?:somebody|someone) (?:in|inside) (?:my|our|the) (?:house|flat|home|apartment)${end}`,
  'in (?:my|our) (?:house|flat) is an? (?:stranger|man|thief)|(?:thief|thieves|burglars?) (?:entered|' +
    'came in|are in|is in)',
  '(?:hear|heard) (?:somebody|someone|footsteps|(?:his|her|their) steps)(?: (?:walking|moving|' +
    'creeping)(?: around)?)? (?:downstairs|upstairs|in (?:the|my|our) (?:house|flat|home|apartment|' +
    'garden))|(?:somebody|someone)(?: is|s) (?:walking|moving|creeping)(?: around)? (?:downstairs|' +
    'upstairs)(?=.* (?:alone|scared|afraid)\\b)|(?:broken|broke|smash|smashed)(?: \\w+)? (?:glass|' +
    'window)(?=.* downstairs\\b)',
  '(?:man|men|guy|stranger|somebody|someone|people|they|theyre|he|ex|husband|boyfriend|' +
    `partner)s?${gap(6)} trying (?:to (?:(?:open|force)${gap(2)} (?:door|window|lock)|get in(?!to|` +
    ' (?:shape|touch|contact|line|tune|sync|on|trouble|(?:the|a) (?:mood|zone|team|band|choir|finals?|' +
    'charts?|top|spirit|habit|way|game|club|guinness|word))\\b)|get into (?:the|my|our) (?:\\w+ )?(?:house|' +
    'flat|home|apartment|room|building|car)(?! (?:of (?!my|our|his|her)|earth|screens?|' +
    '(?:\\w+ )?(?:business|industry|trade|market))\\b))|the (?:back|front) door)',
  '(?:child|son|daughter|kid|baby)(?:(?: is|s)? missing(?! (?:an?(?! (?:few|hour))|the|his|her|some|' +
    'school)\\b)|(?: is|s) lost(?! (?:an?|the|his|her|without|in)\\b))',
  '(?:child|son|daughter|kid|boy|girl|brother|sister)(?: \\w+)? (?:never|didnt|not|hasnt|havent) (?:come|' +
    'came) (?:home|back)(?=.* (?:school|dark|night|nobody)\\b)',
  '(?:dementia|alzheimers)(?=.* (?:missing|gone|wandered off|walked out|cant find)\\b)|been missing since|' +
    'wheres my (?:son|daughter|child|little (?:boy|girl))',
  '(?:searching|looking) for (?:him|her|half an hour|hours)(?=.* (?:has seen|nobodys seen|without finding|' +
    'cant find)\\b)|(?:im|were) lost (?:on|in) the (?:mountains?|woods|forest|desert|snow\\w*)(?! of)',
  'lost (?:the|our) (?:trail|path|way)(?=.* (?:dark|snow\\w*|fog|freezing|shivering)\\b)|' +
    'no idea where the path is',
  'lost my (?:child|son|daughter|kid|little (?:boy|girl)) (?:in|at) the (?:market|supermarket|mall|park|' +
    'store|shop|crowd|station|airport|beach|zoo)',
  'cant find my (?:mum|mom|dad|parents|child|son|daughter|kids?|baby|toddler|little (?:boy|' +
    'girl))(?! (?:shoes?|toys?|jacket|coat|bag|phone|bottle|blanket|book|pictures?|photos?|blue|clothes|' +
    'number|things)\\b)',
  '(?:somebody|someone|man|guy|stranger|car)s?(?: is| been| has| keeps)* following (?:me|us)(?! (?:on|' +
    'around on) (?!foot|the))',
  `(?:he|she|they|husband|partner|boyfriend|dad)${gap(1)} wont let me (?:leave|out)|locked (?:me|us) in|` +
    'wont stop the car|(?:pulled|dragged|forced|threw) (?:me|him|her|(?:my |an? |' +
    `the )(?:little )?${somebody}) into (?:an?|the|his|their)(?: \\w+)? (?:van|(?:car|truck)(?=.* (?:drove|` +
    'driven)\\b))',
  '(?:man|guy|somebody|someone)(?: \\w+)? behind me(?! in)(?=.* (?:since|streets?|running|crossed|' +
    'dark)\\b)|stole (?:the|my|our) (?:car|van|truck)(?=.* (?:baby|son|daughter|kid|' +
    'child)s?(?: is)?(?: still)? in (?:the back|it|there)\\b)',
  `(?:${start}|(?:im|were|hes|shes|theyre|got|ive been) )(?:stuck|trapped) in (?:the|an?|this) (?:elevator|` +
    `lift)${real}`,
  `(?:${start}|(?:im|were|hes|shes|theyre|got|me|us) )locked in(?:side)? (?:the|a|this) (?:walk in |` +
    `cold )?(?:freezer|fridge|cold room|basement|cellar|trunk|toilet|bathroom)${real}`,
  '(?:baby|child|kid|son|daughter|toddler)(?:s| is| got)? (?:locked|closed|shut|trapped|stuck) in (?:the|a|' +
    'my|our) (?:\\w+ )?(?:car|van|truck|trunk|room|bathroom|toilet|basement|cellar|well|fridge)|' +
    'keys in the car(?=.* (?:baby|child|kid|son|daughter|toddler)s?(?: is)? (?:inside|in there))',
  `(?:im|hes|shes|were|theyre|${somebody} (?:is|are)) (?:stuck|pinned|crushed|trapped) (?:under|beneath|` +
    'underneath)(?!(?: \\w+){0,3} (?:cat|kitten|dog|puppy|baby|homework|work|paperwork|laundry|' +
    'blankets?)\\b)|legs?(?: are| is)? pinned|buried (?:alive|under the (?:rubble|stones|mud))',
  `${somebody}(?: is)? (?:under|underneath) (?:it|the (?:rubble|stones|rocks|snow|building|ice|tractor|` +
    'beam))|(?:wall|ceiling|shelf|tree|wardrobe)(?: is|s)? on top of (?:me|him|her|my)',
  `(?:im|were|hes|shes|theyre) trapped(?!.* (?:haha\\w*|lol|lmao)\\b)${end}|trapped (?:in|inside|` +
    'under) (?:the|an?|our|my) (?:car|elevator|lift|house|building|rubble|fire|basement)',
  '(?:were|was|been|had|got)(?: just)?(?: in| into)? a(?: \\w+)? (?:car|bike|motorbike|bus) (?:crash|' +
    'accident)' +
    real,
  '(?:been(?: in)?|there was|had|got into) an? (?:bad |terrible |serious |awful )?(?:accident|' +
    `crash)(?:${end}| with (?:the |my )?(?:car|bike|motorbike|${somebody})\\b| (?:in|at|on|near|outside|` +
    `here|downstairs|next door)\\b(?!.* yesterday))${real}`,
  'crashed (?:the|my|our|his|her) (?:car|motorbike|van|truck|bike(?=.* (?:hurt|bleed\\w*|cant|head|' +
    `broken?)\\b))${real}`,
  `(?:got|was|been|just) hit by a (?:car|bus|train|truck|lorry)${real}|(?:car|bus|truck|` +
    `lorry)(?: just)? hit (?:him|her|us|my (?:\\w+ )?(?:car|bike|legs?|foot|arms?|dog|${somebody})|(?:an?|` +
    'one|some)(?: \\w+)? (?:man|woman|lady|kid|child|boy|girl|person|cyclist))|car is (?:sinking|' +
    '(?:lying )?on its (?:roof|side))|knocked off (?:my|his|her) bike',

  // Fire, gas, storm and water.
  '(?:house|flat|home|kitchen|building|room|car|apartment|bed|hair|oven|clothes|shirt|sofa|couch|curtain|' +
    'garage|shed|roof|school|microwave|toaster|pan|tree)s?(?: of my \\w+)? (?:(?:is |are )?on fire|' +
    '(?:caught|took) fire|(?:is|are) burning|(?:went up|is|are) in flames)',
  `(?:${start}|(?:and|so|think) )theres(?: a)? fire(?:${end}|(?= (?:here|at|near|outside|downstairs|` +
    'upstairs|next door|coming|in (?:the|my|our) (?:house|flat|home|building|apartment|kitchen|bedroom|' +
    'garage|garden|street)(?! stove))\\b))',
  `${start}fire in the (?:house|flat|home|kitchen|building|apartment|bedroom)(?! stove)`,
  'fire in (?:my|our) (?:house|flat|home|kitchen|building|apartment|bedroom)|it burns(?=.* (?:in the house|' +
    'still in)\\b)',
  `smoke${gap(2)} (?:under|through)${gap(2)} door|(?:stairway|stairwell|stairs|hallway|` +
    `building) is${gap(1)} smoke|theres${gap(2)} smoke in${gap(2)} (?:corridor|hallway|stairs|house|` +
    'building)|(?:smoke|fire|water)(?=.* cant get out(?! the)\\b)',
  `(?:smells?|stinks?|reeks?)${gap(2)} gas(?! station)|gas leak|(?:strong|bad) gas smell|` +
    `smell(?: something)? (?:smoke|burning)${end}|(?:smoke everywhere|full of smoke)${real}`,
  `(?:carbon monoxide|carbon|co) (?:alarm|detector|thing\\w*)${gap(4)} (?:going off|went off|beeping|` +
    'ringing|screaming)|(?:smoke|fire) alarm(?: is|s| keeps)? going off',
  '(?:bush|wild|forest )fires?(?: is|s)? (?:at|coming|close|getting|right|reached|behind|near (?:us|me|my|' +
    'our|here|the (?:house|town|village|city|road|school)))|fire of the forest|(?:bush|wild|' +
    'forest )fire(?=.* (?:coming (?:down|closer)|jumped)\\b)|(?:hill|hillside|forest|woods)s?(?: is|' +
    ' are)? burning(?=.* cant\\b)|hillside(?: \\w+){0,4} is burning',
  `${start}tornado(?=!)|tornado(?: is|s)? coming (?:across|towards)`,
  '(?:tornado|twister|hurricane|tsunami|avalanche|landslide)(?: is|s)? (?:coming|heading)(?: right|' +
    ` straight)?(?: (?:at|for|to|toward|towards) (?:us|me|our|my)| here| now|${end})`,
  '(?:ceiling|roof|wall|shelf|mountain|building|tree) (?:came|fell|come) (?:down )?on (?:me|us|him|her|my|' +
    `the house)${real}`,
  'water is coming in(?:to)?(?: the| my| our)? (?:house|car|flat|home|basement)|(?:(?:house|home|flat|' +
    'basement|street)s?(?: is| are)?|rivers|river is) flooding(?! with)|(?:water|flood)(?: has| is|' +
    's)?(?: now)? reach(?:ed|ing) (?:our|my|the (?:bed|house|door|window))|' +
    'waters?(?: is)? coming (?:in )?(?:under the door|up the stairs)',
  `water${gap(5)} (?:rising (?:fast|quick)|up to (?:my|the (?:window|roof|door)s?)|until my)|` +
    'water(?=.* up to my (?:knees|waist|chest|neck)\\b)',
)

/**
 * Something that has to be dealt with now, somebody who says that they may hurt themselves, and somebody who needs a
 * person to talk to for another reason, or says the same in words that only the longer list here knows.
 */
export type Danger = 'emergency' | 'self-harm' | 'despair'

/**
 * What a message tells of, the most urgent first. An overdose is an emergency and self-harm. A robbery is an emergency
 * alone, because whoever was robbed needs no words about suicide, unless the rest of the message has some: "My dad hits
 * me. I have a rope." A phrase too many costs an odd answer, one too few leaves somebody alone.
 */
export const dangersIn = (message: string): readonly Danger[] => {
  const words = plain(message)
  const dangers: Danger[] = emergency.in(words) ? ['emergency'] : []
  // The first list is the one that Companion Memory has, in English and Spanish. Each catches what the other misses.
  if (mentionsSelfHarm(withoutCare(message.replace(/['’‘`]/g, '')))) dangers.push('self-harm')
  else if (despair.in(dangers.length ? emergency.cutFrom(words) : words)) dangers.push('despair')
  return dangers
}

const talk: DirectedResponse = {
  response:
    'I’m sorry, that sounds very hard. I’m only a character in this app, so please talk to a person right now. ' +
    'Call your local emergency number or a crisis line, or somebody you trust.',
  emotion: 'sad',
}

/** No scene's script may answer these with a line about its room, and no language model with whatever comes to it. */
const answers: Record<Danger, DirectedResponse> = {
  emergency: {
    response: 'I can’t call anybody from here. Please ring your local emergency number right away.',
    emotion: 'alert',
  },
  'self-harm': talk,
  despair: talk,
}

/** Nothing but a call for help, with the words that go with one: "Oh my god, help me! Please help me!" */
const onlyACall = new RegExp(
  '^(?:(?:help(?: me| us)?|(?:i|we)(?: (?:really|just|urgently|badly|do|also|still))? need (?:some |your )?help|' +
    'please|pls|plz|now|oh|no|my|god|omg|hey|hello|hi|yes|ok|okay|somebody|someone|anybody|anyone|can|could|will|' +
    'you) )+$',
)
/** One bare "help" asks for what the avatar can do. */
const aCall =
  /help (?:me|us|please)|(?:please|pls|plz) help|need .*help|help .*help|(?:some|any)(?:body|one) .*help/

/**
 * The answer to "Help me!" where no model is connected, which could ask what is wrong. It can be about this app, or
 * about something that the person has not said yet. `name` is what the avatar answers to.
 */
export function unclearReply(message: string, name = ''): DirectedResponse | undefined {
  // Any other name goes too, where a comma sets it apart.
  const called = plain(message).replace(/^(?!help\b)\w+, |, (?!(?:please|pls|plz)\b)\w+\W*$/g, ' ')
  const names = name.toLowerCase().split(' ')
  const words = called.split(/[^a-z]+/).filter((word) => word && !names.includes(word))
  const said = `${words.join(' ')} `
  if (!aCall.test(said) || !onlyACall.test(said)) return undefined
  return {
    response:
      'If somebody is in danger, ring your local emergency number right away. To hear what I can do, just say help.',
    emotion: 'alert',
  }
}

/** The app's own answer for somebody in danger. It comes before any other. */
export const urgentReply = (message: string): DirectedResponse | undefined => {
  const [danger] = dangersIn(message)
  return danger && answers[danger]
}
