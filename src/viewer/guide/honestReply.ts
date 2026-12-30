// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
const AI_NOTICE = 'I’m an AI guide in Companion Scan.'
const plain = (s: string) =>
  s
    .normalize('NFD')
    .toLowerCase()
    .replace(/[\p{M}'’]/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')

const really = '(?: (?:really|actually|even|just|also|maybe))*'
const real = '(?:(?:real|actual|living|live) )*'
const somebody = '(?:person|human(?: being)?|ai|bot|chat ?bot)'
const manOrWoman = '(?:man|woman|guy|girl|boy|lady)'
const kind =
  `(?:an? |another )?(?:${real}(?:real|alive|robot|computer|machine|program|${somebody})|` +
  `(?:real|actual|living|live) ${manOrWoman})`
const doing = '(?:there|here|typing|writing|answering|talking|speaking|behind this|on the other (?:end|side))'

/**
 * A few words may come before the question, such as "Hey, wait", and next to nothing after it. "I like you even if you
 * are a robot" asks nothing, and "Is it a person?" alone is asked in a guessing game.
 */
const asked = new RegExp(
  '^(?!(?:why|how|when|since|what|where|who) )(?!.*\\b(?:even|care|mind|matters?) (?:if|whether) )(?:\\w+ ){0,4}?' +
    `(?:(?:are you|(?:if|whether|(?:prove|swear|promise|admit|sure)(?: to me| me)?(?: that)?) you are(?: not)?)${really} ${kind}|` +
    `are you${really} (?:an? )?${manOrWoman} or${really} ${kind}|` +
    `you are(?: not)?${really} ${kind} (?:are(?:nt)? you(?: not)?|right|correct|huh|yes|no)|` +
    `am i${really} (?:talking|speaking|chatting|writing|typing) (?:to|with) ${kind}|` +
    `is (?:this|there)${really} (?:an?|any) ${real}${somebody}|` +
    `is it${really} (?:an?|any) (?:${real}(?:ai|bot|chat ?bot)|(?:real|actual|living|live) ${somebody}|` +
    `${somebody}(?= (?:or|${doing})\\b))|` +
    `is (?:(?:an?|any) ${real}${somebody}|somebody|someone)${really} (?:typing|writing|answering|talking|speaking|behind)(?: to me)?)` +
    `(?: ${doing})*(?: (?:this|these|that))?(?: or${really} (?:not|what|${kind}))*(?: (?:then|though|too|now))?$`,
)

/** "So you are human?" Without the question mark somebody only says so. */
const supposed = new RegExp(`^(?:(?:so|wait|then|and|but|oh|okay) )*you are(?: not)?${really} ${kind}(?: then)?$`)

/**
 * The app's own answer to whether this is a person, for when a model is connected. The smallest cannot be trusted with
 * it. Told to be honest, they still claimed to be one now and then. Told the words to use, they had them for Abraham
 * Lincoln as well: "No, I’m an AI." `name` is what the avatar answers to.
 */
export const honestReply = (message: string, name = ''): string | undefined => {
  // "Is June a real person?" asks the same of June as "Are you?"
  const [is, called] = name ? [` is ${plain(name)} `, ` ${plain(name)} `] : [/^$/, /^$/]
  const words = ` ${plain(message)} `.replace(is, ' are you ').replace(called, ' ').trim()
  const question = asked.test(words) || (/\?\W*$/.test(message) && supposed.test(words))
  return question ? AI_NOTICE : undefined
}
