/**
 * The rules of "Open on another device" (./device-entry.ts): this Place's editor address with no key on it, and what a
 * device that opens it gets.
 *
 * The link holds no key on purpose: a role link never expires (viewer.ts, buildQrDisclosure), and a code on a screen can
 * be photographed. So what the other device may do is what this server gives someone without one. That is asked, and said
 * under the code. With sign-in on, that device signs in first, and the code is offered only to someone signed in here.
 * The role links stay the Share menu's own entries, to copy.
 */
import type { AddressReach } from '../agents/agent-setup.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { placeName, placeNamesIn, placeSearchOf } from '../shared/place-link.ts'
import { worldSlugFrom } from './world-rules.ts'

/**
 * The server's own address with no page on it, the world on screen and the Place it is filtered to. `shareLink` is any of
 * the Place's share links (GET /worlds/:slug/share), which names the world and the server's own address; without one, the
 * page's query and `fallbackBase` are used. Nothing of a link's key is read.
 */
function placeAddress(shareLink: string | undefined, pageSearch: string, fallbackBase: string): { base: string; world: string; project: string | null } {
  let base = fallbackBase
  let world = worldSlugFrom(pageSearch)
  if (shareLink) {
    try {
      const link = new URL(shareLink)
      const named = link.searchParams.get('world')
      if (named) {
        base = `${link.origin}${link.pathname.replace(/\/(editor|scanner\.html)\/?$/, '')}`
        world = named
      }
    } catch { /* not a link: the page's own address and world */ }
  }
  const page = new URLSearchParams(pageSearch).get('project')
  let project = page
  if (!(page && world === `project-${page}`) && /^project-proj-\d+$/.test(world)) project = world.slice('project-'.length)
  return { base: base.replace(/\/+$/, ''), world, project }
}

/**
 * The editor address for the Place on screen, with no key. A Place is named by `?project=`, any other world by `?world=`.
 */
export function deviceEditorLink(shareLink: string | undefined, pageSearch: string, fallbackBase: string): string {
  const { base, world, project } = placeAddress(shareLink, pageSearch, fallbackBase)
  const query = new URLSearchParams()
  if (project && world === `project-${project}`) {
    query.set('project', project)
  } else {
    query.set('world', world)
    if (project) query.set('project', project)
  }
  return `${base}/editor?${query.toString()}`
}

/**
 * The scanner address for the Place on screen, with no key: the Place's name and nothing else. `?project=` is what picks
 * the Place the scanner works in, and `?world=` is the world the scanner's live view meets the editor in (src/main.ts, the
 * room of the live feed; the editor's own room is the same world). A phone that is not signed in is asked to sign in there
 * and comes back to the same Place (src/shared/sign-in-link.ts, `signInHref`). Only a well-formed name goes in
 * (src/shared/place-link.ts); a name that is not one is left out, so the scanner asks which Place.
 */
export function phoneScanLink(shareLink: string | undefined, pageSearch: string, fallbackBase: string): string {
  const { base, world, project } = placeAddress(shareLink, pageSearch, fallbackBase)
  return `${base}/scanner.html${placeSearchOf({ world: placeName(world), project: placeName(project) })}`
}

/** What this server gives a device that opens the link, as far as it could be asked. */
export interface DeviceAccess {
  /** GET /authenticate/status. */
  signIn: 'on' | 'off' | 'unknown'
  /** GET /authenticate/whoami, asked only with sign-in on. */
  signedIn: boolean
  /** What a request with no key may do with this Place. `none`: not even see its 3D model. */
  keyless: 'change' | 'look' | 'none' | 'unknown'
}

export interface DeviceNote {
  /** Whether the code and the link are offered. */
  offer: boolean
  tone: 'info' | 'check'
  text: string
}

/**
 * What to say under the code, or why there is none. `reach` is who can open the link's address. `editLink` is whether
 * the Share menu has an Edit link to point to: it has none for someone who may not read this Place's share links.
 */
export function deviceNote(access: DeviceAccess, reach: AddressReach, editLink: boolean): DeviceNote {
  // Names and positions only: a keyless device may still be able to delete scans and Places.
  const toChange = editLink ? 'use the Edit link above' : 'an Edit link is needed'
  if (reach === 'this-computer') {
    return { offer: false, tone: 'check', text: 'This address works only on this computer. Open the editor at the server\'s network or tailnet address, then come back here for a code.' }
  }
  if (access.signIn === 'on') {
    if (!access.signedIn) {
      return { offer: false, tone: 'check', text: 'Sign in with your Companion Account on this device first. The link holds no key, so it is only of use to someone who signs in.' }
    }
    // An account may edit every Place on the server (SSO-01), so signing in there is what lets that device change things.
    return { offer: true, tone: 'info', text: 'On that device, open the link, then sign in with your Companion Account (Navigate > Connect account). Signed in, it can see the 3D model and change names and positions, as you can here.' }
  }
  if (access.signIn === 'off' && access.keyless === 'none') {
    const instead = editLink ? 'Copy one of the links above instead.' : 'Use one of this place\'s own links instead.'
    return { offer: false, tone: 'check', text: `This server shows the 3D model only with a key, and this link would hold none. ${instead}` }
  }
  if (access.signIn === 'off' && access.keyless === 'change') {
    return { offer: true, tone: 'info', text: 'This server has no sign-in: anyone who can reach this address can open this place and change it.' }
  }
  if (access.signIn === 'off' && access.keyless === 'look') {
    return { offer: true, tone: 'check', text: `The link holds no key, so names and positions cannot be changed with it. This server has no sign-in, though: anyone who can reach this address can still delete its scans and Places. To change names or positions there, ${toChange}.` }
  }
  return { offer: true, tone: 'check', text: 'The link holds no key. What the other device may do with it could not be checked.' }
}

/** What "Scan with a phone" gives: the address, whether it holds a key, and what to say about it. */
export interface PhoneScan {
  url: string
  /** The address is the Place's scanner link as the server gave it, key and all. See {@link phoneScan}. */
  holdsKey: boolean
  tone: 'info' | 'check'
  /** What the phone needs, said under "Scan with a phone". */
  text: string
  /** Said under the code; null for the share codes' own words, which say the code holds a role. */
  caption: string | null
}

const SCAN_PLAIN = 'Point a phone camera here to capture into this place.'

/**
 * The phone-scan link, the code and what is said of them. With sign-in on, the link names the Place and holds no key: a
 * phone signs in, and a signed-in account holds a role on every Place (server/world/world_access.ts, `accountRole`), so
 * its scans land in the Place the link names, with nothing secret in an address that is logged or a code that can be
 * photographed. The scanner page reads no `?token=`, so the key the server's scanner link holds does nothing there.
 *
 * `links` are the Place's share links (GET /worlds/:slug/share). Only the server's address and the Place's name are read
 * from them, and never the key of the link this page was opened with: a page opened on a share link with no session
 * gives a link with none, and says the phone has to sign in.
 *
 * With sign-in off the link holds no key either where a device with none may change the Place (`keyless` is 'change').
 * Where a server has no sign-in and still asks for a world's key (the strict settings, `keyless` 'look' or 'none'), or
 * could not be asked, the link is the scanner link the server gave, as it was, with the Place named as well.
 */
export function phoneScan(
  links: Partial<Record<string, string>> | null | undefined,
  pageSearch: string,
  fallbackBase: string,
  access: DeviceAccess,
): PhoneScan {
  const shareLink = links?.['scanner'] ?? links?.['editor'] ?? links?.['commenter'] ?? links?.['viewer']
  const plain = phoneScanLink(shareLink, pageSearch, fallbackBase)
  if (access.signIn === 'on') {
    return {
      url: plain,
      holdsKey: false,
      tone: access.signedIn ? 'info' : 'check',
      text: access.signedIn
        ? 'Point a phone camera here. The link holds no key: sign in on the phone with your Companion Account, and its scans go into this place.'
        : 'Point a phone camera here. The link holds no key, so the phone has to sign in with a Companion Account to scan into this place.',
      caption: 'Opens the scanner for this place. The code holds no key: the phone signs in with a Companion Account.',
    }
  }
  if (access.signIn === 'off' && access.keyless === 'change') {
    return { url: plain, holdsKey: false, tone: 'info', text: SCAN_PLAIN, caption: 'Opens the scanner for this place. The code holds no key.' }
  }
  let url = plain
  let holdsKey = false
  try {
    const link = new URL(links?.['scanner'] ?? '')
    const project = placeNamesIn(new URL(plain).search).project
    if (project && !link.searchParams.has('project')) link.searchParams.set('project', project)
    if (link.searchParams.get('token')) {
      url = link.toString()
      holdsKey = true
    }
  } catch { /* no scanner link to keep: the one with no key */ }
  return { url, holdsKey, tone: 'info', text: SCAN_PLAIN, caption: holdsKey ? null : 'Opens the scanner for this place. The code holds no key.' }
}

/** Asks the server what the link gives: whether sign-in is on, whether this page is signed in, what no key may do. */
export async function fetchDeviceAccess(worldSlug: string, request: typeof fetch = fetch): Promise<DeviceAccess> {
  const ask = async (path: string): Promise<Response | null> => {
    try {
      return await request(apiUrl(path), { credentials: apiCredentials() })
    } catch {
      return null
    }
  }
  const status = await ask('/authenticate/status')
  const reply = status?.ok ? await status.json().catch(() => null) as { enabled?: unknown } | null : null
  const signIn = reply?.enabled === true ? 'on' : reply?.enabled === false ? 'off' : 'unknown'
  const signedIn = signIn === 'on' && (await ask('/authenticate/whoami'))?.status === 200
  // Sent with no token, whatever key this page holds, so the answer is what a device without one gets. The share route
  // asks for an editor: an answer means such a device may change this Place. A signed-in page's session goes with it and
  // is a role of its own (SSO-01), so with sign-in on that page reads 'change'; the note for sign-in on does not use it.
  const share = await ask(`/worlds/${encodeURIComponent(worldSlug)}/share`)
  let keyless: DeviceAccess['keyless'] = share?.ok ? 'change' : share?.status === 401 || share?.status === 403 ? 'look' : 'unknown'
  // Refused there does not yet mean it can look: with SCAN_REQUIRE_AUTH=1 and no sign-in, /scans is refused too. The
  // Places list sits behind the same guard (server/main.ts, SESSION_GUARDED_PATHS), so it says whether the 3D can load.
  if (signIn === 'off' && keyless === 'look') {
    const places = await ask('/projects')
    keyless = places?.ok ? 'look' : places?.status === 401 ? 'none' : 'unknown'
  }
  return { signIn, signedIn, keyless }
}
