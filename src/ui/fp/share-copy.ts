/** The words of Share Home (A29) and Ask an AI about Home (A30), the design's word for word (wave 29's 0015). */
import type { ModelLeftOut } from '../../project/share-model.ts'
import { MONTHS } from './finish-copy.ts'

export type LinkRole = 'viewer' | 'commenter' | 'editor'

export const LINK_ROLES: readonly LinkRole[] = ['viewer', 'commenter', 'editor']

export const SHARE_COPY = {
  share: 'Share',
  sendLink: 'Send a link',
  roles: { viewer: 'Can look', commenter: 'Can comment', editor: 'Can edit' } satisfies Record<LinkRole, string>,
  copyLink: 'Copy link',
  showCode: 'Show code',
  linkCopied: 'Link copied',
  cantSwitchOff: 'You can\'t switch a link off from this phone yet. Send it only to people you trust.',
  cantSwitchOffHere: 'You can\'t switch a link off here yet. Send it only to people you trust.',
  trust: 'Send it only to people you trust.',
  linksInUse: 'Links in use',
  turnOff: 'Turn off',
  keepOn: 'Keep it on',
  helperHow: 'Open Companion Scan on the other phone and scan this code.',
  scanGone: 'This scan is no longer available. Open the room again to see its current scans.',
  helperScope: 'Share only with someone you trust. Your server settings decide who can view or change existing rooms.',
  copyInstead: 'Copy link instead',
  startScanning: 'Start scanning',
  cancel: 'Cancel',
  memory: 'Send to Companion Memory',
  memorySending: 'Sending',
  memorySent: 'Sent to Companion Memory.',
  download: 'Download',
  roomFile: '3D file of this room',
  placeFile: '3D file of the whole place',
  glb: '(.glb)',
  building: 'Building',
  summary: 'Summary',
  floorPlan: 'Floor plan',
  tryAgain: 'Try again',
} as const

export function shareTitle(place: string): string {
  return `Share ${place}`
}

/** What a role's link lets people do. */
export function roleLine(role: LinkRole, place: string): string {
  switch (role) {
    case 'viewer':
      return `They can look around ${place} in 3D and see its things.`
    case 'commenter':
      return 'They can also add notes.'
    case 'editor':
      return 'They can also rename, move and remove things.'
  }
}

export function linkReach(place: string): string {
  return `People with a link see ${place} in their browser. They don't need the app.`
}

export function letAnotherPhone(place: string): string {
  return `Let another phone scan into ${place}`
}

export function helperTitle(place: string): string {
  return `Scan into ${place} from another phone`
}

/** The other phone's question before its camera (A09). */
export function scanInto(place: string): string {
  return `Scan into ${place}?`
}

export function scanIntoBody(place: string, server: string): string {
  return `This link opens the scanner for ${place} on ${server}. Your access depends on the server settings.`
}

/** The question it opens says what goes (memoryQuestion in ./memory-keep.ts). */
export function memoryLine(place: string): string {
  return `Sends every scan of ${place} once. You see what goes first.`
}

export function memoryFailed(place: string, server: string): string {
  return `${server} couldn't send ${place} to Companion Memory. Try again.`
}

/**
 * Sent, but `left` of the `of` scans went without their 3D model, for `why` (modelLeftOut in share-model.ts). Memory has
 * their rooms and things, not the model to look at, so "Sent to Companion Memory." alone would say more than happened.
 */
export function memorySentWithoutModels(left: number, of: number, why: ModelLeftOut, server: string): string {
  const which = of === 1 ? 'the scan\'s 3D model' : left === of ? 'the scans\' 3D models' : `${left} of the ${of} scans' 3D models`
  const one = left === 1
  const reason = {
    'too-big': one ? `It's bigger than ${server} sends to Memory.` : `They're bigger than ${server} sends to Memory.`,
    missing: one ? `${server} no longer has its file.` : `${server} no longer has their files.`,
    refused: one ? 'Memory didn\'t take it.' : 'Memory didn\'t take them.',
    failed: one ? `${server} couldn't send it.` : `${server} couldn't send them.`,
  }[why]
  return `Sent to Companion Memory without ${which}. ${reason}`
}

/**
 * Where Companion Memory gets connected, for the row with none. Nothing in the app connects it: on a Companion Hub the
 * Hub does, with its Connect Memory button on the app's page. Elsewhere the server reads CI_SERVER_URL and
 * CI_SERVER_TOKEN (server/memory_push.ts). `hub` is null from a server too old to say which.
 */
export function memoryNotConnected(server: string, hub: boolean | null): string {
  if (hub === true) return 'Connect Memory on Companion Scan\'s page in Companion Hub first.'
  if (hub === false) return `Whoever set up ${server} can connect it with CI_SERVER_URL and CI_SERVER_TOKEN.`
  return `Whoever set up ${server} can connect it.`
}

/** On a server whose world routes take a request with no token (sign-in off), a link is not what keeps a place unchanged. */
export function openInstallLine(server: string, place: string): string {
  return `Sign-in is off on ${server}, so anyone who can open it can change ${place}, with or without a link.`
}

export function turnOffLinkTitle(role: LinkRole): string {
  return `Turn off ${SHARE_COPY.roles[role]}?`
}

/**
 * The editor link's words also say that the keys made with it stop: the server turns those off with the link
 * (server/world/world_members.ts, `revokeMember`). The other links can't make a key.
 */
export function turnOffLinkBody(place: string, role: LinkRole): string {
  const keys = role === 'editor' ? ' Keys made with this link stop working too.' : ''
  return `Anyone with the link now loses access to ${place}.${keys} You can copy a new one.`
}

/** Can look turned off. Laptop turned off. */
export function turnedOff(name: string): string {
  return `${name} turned off.`
}

/** Why the sheet or the page has nothing to show yet. */
export function cantReach(server: string): string {
  return `Can't reach ${server}.`
}

export function fileFailed(server: string): string {
  return `${server} couldn't make the file. Try again.`
}

/** What an app says while it saves a file of the server (./download-file.ts). */
export const DOWNLOAD_COPY = {
  preparing: 'Preparing file…',
  started: 'Download started.',
  inBrowser: 'This file is too large for the app. Your browser downloads it.',
  notShared: 'Couldn\'t share the file. Try again.',
} as const

// ── Ask an AI about Home (A30) ──────────────────────────────────────────────────

export const ASK_COPY = {
  cost: 'What it reads goes on to the company that runs the assistant.',
  choose: 'Choose your assistant',
  connect: 'Connect',
  connecting: 'Connecting',
  keyFirst: 'Connect first.',
  options: 'Options',
  name: 'Name',
  lasts: 'Lasts',
  reads: 'What the assistant can read',
  setUp: 'Set it up on your computer',
  send: 'Send the setup to my computer',
  copy: 'Copy setup',
  copied: 'Setup copied',
  show: 'Show setup',
  holdsKey: 'The setup holds the key. Send it only to yourself.',
  test: 'Test again',
  testing: 'Testing',
  refused: 'That key didn\'t work. Connect again.',
  turnOff: 'Turn off',
  details: 'Details',
  // Private mode, which the agent setup docs (docs/operations/AGENT_MCP.md) start from. AGENT_MCP=1 alone is the older
  // compatibility mode, in which a view link's token also works as an agent key.
  setting: 'AGENT_MCP_PRIVATE=1',
} as const

/** How long a key lasts, in the order the field lists them. 30 days is the one it starts on. */
export const KEY_LASTS: ReadonlyArray<{ days: number, label: string }> = [
  { days: 1, label: '1 day' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
]
export const KEY_DAYS_FIRST = 30

export function askTitle(place: string): string {
  return `Ask an AI about ${place}`
}

export function askIntro(place: string, server: string): string {
  return `An assistant on your computer can answer questions about ${place}, like what's in the living room. It reads ${place} through ${server} and can't change anything.`
}

/** A key's end: 11 Jan. The year comes with one about a year away, which the day alone wouldn't tell from this year's. */
export function keyEnd(at: number, now: number): string {
  const date = new Date(at)
  const year = at - now > 300 * 24 * 60 * 60 * 1000 ? ` ${date.getFullYear()}` : ''
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year}`
}

export function keyMade(name: string, at: number, now: number): string {
  return `Key made for ${name}. It ends ${keyEnd(at, now)}.`
}

/** A key's line in the list. */
export function endsWhen(at: number, now: number): string {
  return `Ends ${keyEnd(at, now)}.`
}

/** A key's line when the account that made it is no longer let in, so the key opens nothing and has nothing to turn off. */
export function stoppedKey(server: string): string {
  return `Stopped. ${server} no longer lets in the account that made it.`
}

export function chatGptReach(server: string): string {
  return `Use a one-day facts key on a bridge computer that can reach ${server}. ChatGPT sees only object types from this Place. Photos, positions and edits stay private.`
}

export function keyWorks(place: string, server: string): string {
  return `It works. The key can read ${place} on ${server}.`
}

export function noAnswer(server: string): string {
  return `${server} didn't answer the test. Try again in a moment.`
}

export function keysFor(place: string): string {
  return `Keys for ${place}`
}

export function ownerOnly(place: string): string {
  return `Only ${place}'s owner can turn keys off. Each key stops on its end date.`
}

/**
 * In place of {@link ownerOnly} where sign-in is off: nothing there gives anyone the owner's link (src/shared/sign-in-status.ts).
 * `throughEditorLink` where the keys are made with the editor link: the server turns those off with the link
 * (server/world/world_members.ts, `revokeMember`).
 */
export function keysNeedSignIn(server: string, throughEditorLink = false): string {
  const link = throughEditorLink ? ' It also stops if the editor link is turned off.' : ''
  return `Turning keys off needs sign-in, which is off on ${server}. Each key stops on its end date.${link}`
}

export function accessOff(server: string): string {
  return `AI access is off on ${server}. Whoever set up ${server} can turn it on.`
}

/** A sign-in page stands in front of the server's agent address, so no key is read. */
export function accessSignIn(server: string): string {
  return `${server} asks for a sign-in before it reads a key, so an assistant can't get in.`
}

export function keysFull(place: string): string {
  return `${place} has 20 keys in use, the most it can hold. A place frees up when a key ends.`
}

export function keyNotMade(server: string): string {
  return `${server} didn't make the key. Try again.`
}

export function turnOffKeyTitle(name: string): string {
  return `Turn off ${name}?`
}

export function turnOffKeyBody(place: string): string {
  return `The assistant set up with this key can't read ${place} any more.`
}
