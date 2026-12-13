/**
 * Help, in the scanner's More sheet and the editor's Navigate menu (G2, GAP-13): how to scan (the onboarding overlay's
 * two steps, word for word), how to sign in with a code or a QR code, and what each main control does. Short and plain:
 * a line or two each.
 *
 * The words are here, in helpSections(), which tests/unit/node/help_page.test.ts reads: it holds the scanning steps to
 * index.html's .onboard-step, and each control named to the page that has it. openHelp() only draws them, with
 * textContent, in the shells' dialog (./shell-dialog.ts). Where the page offers no sign-in, Help says so instead of
 * pointing at a control that is not there ({@link signInOffered}).
 */
import { appHasNoServer, isCapacitorShell, isDesktopShell } from '../shared/api-base.ts'
import { openShellDialog } from './shell-dialog.ts'

/** The page Help is opened from. */
export type HelpSurface = 'scanner' | 'editor'
/** Where it runs: a phone app, the desktop app, or a browser. Sign-in differs between them. */
export type HelpPlace = 'phone' | 'desktop' | 'browser'

/** One line: `name` (a control, drawn in bold) and the words after it, or words alone. */
export interface HelpLine {
  name?: string
  text: string
}

export interface HelpSection {
  heading: string
  lines: HelpLine[]
}

/** The onboarding overlay's steps (index.html, .onboard-step): the title, then each bullet. */
export const ONBOARDING_STEPS = [
  { title: 'Before you scan', points: ['Camera sees the room', 'Motion tracks where you stand', 'Your phone asks when you start'] },
  { title: 'Walk slowly', points: ['Move steadily, camera up', 'Moving fast loses tracking', 'Coverage fills in as you go'] },
] as const

function scanningSection(): HelpSection {
  return {
    heading: 'Scanning',
    lines: ONBOARDING_STEPS.map((step) => ({ name: `${step.title}.`, text: step.points.map((point) => `${point}.`).join(' ') })),
  }
}

/** What Help says where the page offers no sign-in: the account controls are hidden, or the editor's chip removed. */
export const NO_SIGN_IN_TEXT = 'There is no sign-in here now: the Scan server has sign-in off, or did not answer.'

/**
 * Signing in at the Companion Portal with a code (./portal-sign-in-dialog.ts), or on the Scan server's page in a browser.
 * With `offered` false the page has no way in to sign-in, and Help says that alone.
 */
function signInSection(surface: HelpSurface, place: HelpPlace, offered: boolean): HelpSection {
  if (!offered) return { heading: 'Signing in', lines: [{ text: NO_SIGN_IN_TEXT }] }
  const where = surface === 'scanner'
    ? 'Tap the round account button at the top left of the start screen, or Account under More.'
    : 'Open the Navigate menu, and tap your account at the bottom of it.'
  const after = 'Signed in, it says who you are, with Sign out.'
  if (place === 'browser') {
    return {
      heading: 'Signing in',
      lines: [{ text: `${where} You sign in on your Scan server's own page, which brings you back.` }, { text: after }],
    }
  }
  const code = place === 'phone'
    ? 'The app shows a code. Tap Open sign-in page to approve it, or enter the code on another device at the address shown. Copy code copies it.'
    : 'The app shows a code and a QR code. Open the sign-in page in your browser, enter the code on another device at the address shown, or scan the QR code with your phone.'
  return {
    heading: 'Signing in',
    lines: [
      { text: where },
      { text: code },
      { text: 'A code runs out after a few minutes. New code gets another.' },
      { text: `Signing in finds your Scan server and Memory. ${after}` },
    ],
  }
}

/**
 * A control's line, and where the control shows: every place where `places` is absent. A phone app with no Scan server
 * hides what needs one (.needs-server in index.html, src/ui/no-server.ts): `needsServer` marks such a control, and
 * `withoutServer` is what a line says there when the control stays and only a choice of it goes.
 */
interface ControlLine extends HelpLine {
  places?: readonly HelpPlace[]
  needsServer?: boolean
  withoutServer?: string
}

/** The scanner's start screen, capture bar and More sheet (index.html). */
const SCANNER_CONTROLS: ControlLine[] = [
  {
    name: 'What are you capturing?',
    text: 'Pick Room, Building, Object or Person. The ways to capture it follow, the best one here first.',
    withoutServer: 'Pick Room, Building or Object. The ways to capture it follow, the best one here first.',
  },
  { name: 'Objects', text: 'shows the objects found so far.' },
  { name: 'Tag', text: 'tags an object by hand: tap it on the camera view.' },
  { name: 'Capture', text: '(the round button) takes a photo for the scan.' },
  { name: 'Stop', text: 'ends the scan and saves it.' },
  { name: 'More', text: 'holds the rest:' },
  { name: 'Auto', text: 'takes photos by itself as you move or turn.' },
  { name: 'Stream', text: 'sends keyframes to the server as you scan.', needsServer: true },
  { name: 'Person', text: 'records a person, as a 4D clip.', needsServer: true },
  // Shown only where the iOS plugin says RoomPlan runs (roomModelOffered in src/main.ts).
  { name: 'Room', text: '(an iPhone with LiDAR) also takes the room with RoomPlan when you tap Stop, while it is on.', places: ['phone'] },
  { name: 'History', text: 'shows the scans kept on this device.' },
  { name: '3D', text: 'opens the 3D viewer.', needsServer: true },
  { name: 'Export', text: 'opens the Export tab, to save the scan as a 3D file.' },
  // A browser's alone: src/main.ts hides it under the apps' native runtime, and under 8th Wall wherever WebXR is
  // missing, as it is in the apps' web views (updateXrModeLink).
  { name: 'Switch', text: 'switches between the 8th Wall and WebXR scanners, where this browser runs both.', places: ['browser'] },
  { name: 'Account', text: 'signs you in, or says who is signed in.' },
  { name: 'Help', text: 'opens this page.' },
]

/** The Navigate line's last words, left out where the editor has no account chip. */
const NAVIGATE_ACCOUNT = 'Your account is at the bottom of it.'

/** The editor's view, menus, side panel and tools (viewer.html). */
const EDITOR_CONTROLS: HelpLine[] = [
  { name: 'Moving around.', text: 'Drag to turn the view, right-drag (two fingers on a touch screen) to move it, and scroll or pinch to zoom.' },
  { name: 'Reset', text: 'brings the place, or what you selected, back into view.' },
  { name: 'View', text: 'sets which layers show, and how: a filter, the render mode, the map, the grid and the tags.' },
  { name: 'Navigate', text: `goes to the scanner and the other pages. ${NAVIGATE_ACCOUNT}` },
  { name: 'Share', text: 'copies a link to view, comment on or edit this place, or connects an AI agent.' },
  { name: 'Project, Scans, Things, Layers and Edit', text: "are the side panel's tabs. They process the scans, pick which show, find objects, show a scan's layers and run jobs on it, and change what you selected." },
  { name: 'Measure', text: 'measures a distance, or an area and its angles.' },
  { name: 'Add an object', text: 'places one: click a scanned surface where it is.' },
  { name: 'Map', text: 'shows the room from above, with every tagged object.' },
  { name: 'Cloud, Labels and Bounds', text: 'show or hide the points, the labels and the boxes.' },
  { name: 'Save Tags', text: 'sends every tag and note not saved yet.' },
]

/**
 * The page's words, in order: scanning, signing in, then the controls of `surface`. `signIn` is whether the page offers
 * sign-in ({@link signInOffered}), and `server` is false in a phone app with no Scan server.
 */
export function helpSections(surface: HelpSurface, place: HelpPlace, signIn = true, server = true): HelpSection[] {
  return [
    scanningSection(),
    signInSection(surface, place, signIn),
    { heading: surface === 'scanner' ? 'The controls' : 'The editor', lines: controlLines(surface, place, signIn, server) },
  ]
}

/**
 * The controls of `surface` that `place` shows. Without sign-in the account control is hidden or gone, and without a
 * Scan server so is what needs one, so Help leaves those out too.
 */
function controlLines(surface: HelpSurface, place: HelpPlace, signIn: boolean, server: boolean): HelpLine[] {
  if (surface === 'scanner') {
    return SCANNER_CONTROLS
      .filter((line) => !line.places || line.places.includes(place))
      .filter((line) => signIn || line.name !== 'Account')
      .filter((line) => server || !line.needsServer)
      .map(({ name, text, withoutServer }) => {
        const words = server ? text : withoutServer ?? text
        return name ? { name, text: words } : { text: words }
      })
  }
  if (signIn) return EDITOR_CONTROLS
  return EDITOR_CONTROLS.map((line) => (line.name === 'Navigate' ? { ...line, text: line.text.replace(` ${NAVIGATE_ACCOUNT}`, '') } : line))
}

/** This page's place: a phone app, the desktop app, or a browser. */
export function helpPlace(): HelpPlace {
  if (isCapacitorShell()) return 'phone'
  return isDesktopShell() ? 'desktop' : 'browser'
}

/**
 * The scanner's Account item in More (ACCOUNT_ITEM_ID in ./account-chip.ts, named here so the editor's bundle does not
 * take in the scanner's account code), and the editor's account chip (viewer.html).
 */
export const SCANNER_ACCOUNT_ID = 'account-rail-btn'
export const EDITOR_ACCOUNT_ID = 'account-chip'

/**
 * Whether the page Help opens over offers sign-in. The scanner draws its Account item hidden where there is nothing to
 * sign in to (./account-chip.ts), and the editor removes its chip when the server has sign-in off (src/viewer/viewer.ts).
 * An item whose state is not read yet counts as offered.
 */
export function signInOffered(surface: HelpSurface, doc: Pick<Document, 'getElementById'>): boolean {
  if (surface === 'editor') return doc.getElementById(EDITOR_ACCOUNT_ID) !== null
  const item = doc.getElementById(SCANNER_ACCOUNT_ID) as { dataset?: DOMStringMap } | null
  return item?.dataset?.['state'] !== 'hidden'
}

/** Opens the help page over `surface`. */
export function openHelp(surface: HelpSurface, doc: Document = document): HTMLDialogElement {
  const nodes: Node[] = []
  for (const section of helpSections(surface, helpPlace(), signInOffered(surface, doc), !appHasNoServer())) {
    const heading = doc.createElement('h3')
    heading.textContent = section.heading
    nodes.push(heading)
    for (const line of section.lines) {
      const paragraph = doc.createElement('p')
      if (line.name) {
        const name = doc.createElement('strong')
        name.textContent = line.name
        paragraph.append(name, ` ${line.text}`)
      } else {
        paragraph.textContent = line.text
      }
      nodes.push(paragraph)
    }
  }
  return openShellDialog('Help', nodes, doc)
}
