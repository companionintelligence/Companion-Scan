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
import { worldSlugFrom } from './world-rules.ts'

/**
 * The editor address for the Place on screen, with no key. `shareLink` is any of the Place's share links (GET
 * /worlds/:slug/share), which names the world and the server's own address; without one, the page's query and
 * `fallbackBase` are used. A Place is named by `?project=`, any other world by `?world=`.
 */
export function deviceEditorLink(shareLink: string | undefined, pageSearch: string, fallbackBase: string): string {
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
  const project = new URLSearchParams(pageSearch).get('project')
  const query = new URLSearchParams()
  if (project && world === `project-${project}`) {
    query.set('project', project)
  } else if (/^project-proj-\d+$/.test(world)) {
    query.set('project', world.slice('project-'.length))
  } else {
    query.set('world', world)
    if (project) query.set('project', project)
  }
  return `${base.replace(/\/+$/, '')}/editor?${query.toString()}`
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
