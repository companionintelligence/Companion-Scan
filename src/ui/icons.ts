/**
 * The Companion Scan icon set — inline, monochrome, `currentColor`.
 *
 * Every one of these replaces an OS emoji. Emoji were doing icon duty on the
 * onboarding hero art, the start-screen paths, the AR action rail, the Review &
 * Export actions and the World Editor toolbar, and on a store listing they read
 * as placeholder for three separate reasons:
 *
 *   1. They render in the OS's own colour palette. A grey-and-white satellite
 *      dish and a sepia film strip inside teal-branded cards are the two loudest
 *      things on the start screen, and neither colour is ours.
 *   2. They are the OS's artwork, not the product's, so the app looks different
 *      on macOS, iOS, Android and Windows — a screenshot is not reproducible
 *      across capture machines.
 *   3. Several of them are near-illegible at the size we use them. The AR rail's
 *      44 px dark circles carried a dark 🖥 and a dark 🕒 that all but vanished.
 *
 * Inline SVG rather than an icon font or an npm dependency: no extra request, no
 * FOIT on a capture, nothing to resolve at build time, and the strokes inherit
 * the button's colour so hover/active states already work. Geometry follows the
 * lucide conventions companion-avatar standardised on (24-unit box,
 * 1.8 stroke, round caps and joins), so the two products read as one family.
 */
import { escapeHtml } from '../viewer/html.ts'

export type IconName =
  | 'camera'
  | 'sweep'
  | 'capture-modes'
  | 'gauge'
  | 'monitor'
  | 'broadcast'
  | 'film'
  | 'headset'
  | 'layers'
  | 'cloud-up'
  | 'clock'
  | 'pin'
  | 'map'
  | 'floorplan'
  | 'text-lines'
  | 'chart'
  | 'bolt'
  | 'ruler'
  | 'tag'
  | 'save'
  | 'cloud'
  | 'box'
  | 'points'
  | 'home'
  | 'trash'
  // Status marks and editor actions
  | 'check'
  | 'warning'
  | 'stop'
  | 'help'
  | 'info'
  | 'refresh'
  | 'pencil'
  | 'eye'
  | 'eye-off'
  | 'move'
  | 'undo'
  | 'close'
  | 'plus'
  | 'more'
  | 'target'
  | 'hand'
  | 'menu'
  | 'share'
  | 'list'
  | 'link'
  | 'qr'

/** Path/shape bodies, drawn in a 24x24 box. */
const PATHS: Record<IconName, string> = {
  // Onboarding 1 — camera & motion access
  camera:
    '<path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.7l1.2-2h6.2l1.2 2h2.7A1.5 1.5 0 0 1 20 8.5v9A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="11.75" cy="13" r="3.4"/>',
  // Onboarding 2 — sweep the room slowly
  sweep:
    '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.4 4.2v4.2h-4.2"/><circle cx="12" cy="12" r="1.6"/>',
  // Onboarding 3 — three ways to capture
  'capture-modes':
    '<rect x="3" y="5" width="8.5" height="7" rx="1.4"/><rect x="14" y="5" width="7" height="7" rx="1.4"/><rect x="3" y="15" width="18" height="4.5" rx="1.4"/>',
  // Onboarding 4 — track scan quality live
  gauge:
    '<path d="M4 17a8.5 8.5 0 1 1 16 0"/><path d="m12 17 4-5.4"/><circle cx="12" cy="17" r="1.4"/>',
  // Onboarding 5 / viewer link / AI engine — desktop
  monitor:
    '<rect x="3" y="4.5" width="18" height="12" rx="1.6"/><path d="M9 20h6M12 16.5V20"/>',
  // Start path 1 / live stream — a signal going out
  broadcast:
    '<circle cx="12" cy="12" r="2.2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 16.2a6 6 0 0 0 0-8.4"/><path d="M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 19.2a10.2 10.2 0 0 0 0-14.4"/>',
  // Start path 2 — upload a walkthrough video
  film:
    '<rect x="3" y="5" width="18" height="14" rx="1.8"/><path d="M8 5v14M16 5v14M3 9.7h5M3 14.3h5M16 9.7h5M16 14.3h5"/>',
  // WebXR runtime
  headset:
    '<path d="M3.4 9.6A1.7 1.7 0 0 1 5.1 8h13.8a1.7 1.7 0 0 1 1.7 1.6v4.3a1.7 1.7 0 0 1-1.7 1.7h-3.2l-1.9-2.2h-3.6l-1.9 2.2H5.1a1.7 1.7 0 0 1-1.7-1.7z"/>',
  // Detections panel
  layers:
    '<path d="m12 3.4 8.4 4.3-8.4 4.3-8.4-4.3z"/><path d="m4.4 12 7.6 3.9 7.6-3.9"/><path d="m4.4 16.2 7.6 3.9 7.6-3.9"/>',
  // Stream keyframes to the server
  'cloud-up':
    '<path d="M7 18.5a4 4 0 0 1-.3-8A5.2 5.2 0 0 1 17 10.9a3.8 3.8 0 0 1 .3 7.6"/><path d="M12 21v-7.4M9.4 15.8 12 13.2l2.6 2.6"/>',
  // Session history
  clock: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.2V12l3.2 2"/>',
  // Geo fix
  pin: '<path d="M12 21s6.4-5.6 6.4-10.2A6.4 6.4 0 0 0 5.6 10.8C5.6 15.4 12 21 12 21z"/><circle cx="12" cy="10.6" r="2.4"/>',
  map:
    '<path d="m3.4 6.6 5.6-2.2v13l-5.6 2.2z"/><path d="M9 4.4l6 2.2v13L9 17.4z"/><path d="m15 6.6 5.6-2.2v13L15 19.6z"/>',
  // Generate Floor Plan
  floorplan:
    '<rect x="3.4" y="3.4" width="17.2" height="17.2" rx="1.4"/><path d="M3.4 13.4H12M12 3.4v17.2M16 13.4h4.6M12 8.6h8.6"/>',
  // Scene Description
  'text-lines': '<path d="M5 6.6h14M5 11h14M5 15.4h9M5 19.8h5"/>',
  // Object Report
  chart: '<path d="M4 20h16"/><rect x="5.6" y="11" width="3.4" height="6"/><rect x="10.3" y="6.6" width="3.4" height="10.4"/><rect x="15" y="13.6" width="3.4" height="3.4"/>',
  // WebGPU engine
  bolt: '<path d="M13.4 2.8 5 13.4h5.6L10 21.2 19 10.6h-5.6z"/>',
  // Measure distance
  ruler:
    '<rect x="1.8" y="8.4" width="20.4" height="7.2" rx="1.2" transform="rotate(-45 12 12)"/><path d="m9.2 7.8 1.6 1.6M12 5l1.6 1.6M14.8 2.2l1.6 1.6M6.4 10.6 8 12.2"/>',
  tag: '<path d="M11.2 3.4H20v8.8l-8.8 8.8-8.8-8.8z"/><circle cx="16.2" cy="7.8" r="1.5"/>',
  save:
    '<path d="M4.4 5.8a1.4 1.4 0 0 1 1.4-1.4h10l4 4v9.8a1.4 1.4 0 0 1-1.4 1.4H5.8a1.4 1.4 0 0 1-1.4-1.4z"/><path d="M8 4.4v5h7v-5M8 19.6v-5.4h8v5.4"/>',
  cloud: '<path d="M7.2 19a4.4 4.4 0 0 1-.3-8.8A5.6 5.6 0 0 1 17.6 11a4.2 4.2 0 0 1 .3 8z"/>',
  // Solid / bounds
  box: '<path d="m12 3 8 4.4v9.2L12 21l-8-4.4V7.4z"/><path d="M4 7.4 12 12l8-4.6M12 12v9"/>',
  // Point cloud
  points:
    '<circle cx="6.2" cy="7.4" r="1.5"/><circle cx="12" cy="4.8" r="1.5"/><circle cx="17.8" cy="7.8" r="1.5"/><circle cx="4.9" cy="14.2" r="1.5"/><circle cx="10.6" cy="11.6" r="1.5"/><circle cx="16.6" cy="14" r="1.5"/><circle cx="8" cy="19.2" r="1.5"/><circle cx="14.4" cy="19.4" r="1.5"/>',
  home: '<path d="M4 10.6 12 4l8 6.6V19a1.4 1.4 0 0 1-1.4 1.4H5.4A1.4 1.4 0 0 1 4 19z"/><path d="M9.8 20.4v-6h4.4v6"/>',
  // Delete — a lid, a handle, the bin, and two lines inside it
  trash:
    '<path d="M4 6.8h16"/><path d="M9.5 6.8V4.6c0-.5.4-.9.9-.9h3.2c.5 0 .9.4.9.9v2.2"/><path d="M6.2 6.8l.9 12.1c.1 1 .9 1.7 1.9 1.7h5.9c1 0 1.8-.7 1.9-1.7l.9-12.1"/><path d="M10.2 11v5.6M13.8 11v5.6"/>',
  check: '<path d="m4.5 12.5 4.8 4.8L19.5 7"/>',
  warning: '<path d="M12 3.8 21.3 19.6a1 1 0 0 1-.9 1.5H3.6a1 1 0 0 1-.9-1.5z"/><path d="M12 9.8v4.6"/><circle cx="12" cy="17.6" r="0.7"/>',
  stop: '<path d="M8.4 3.4h7.2l5 5v7.2l-5 5H8.4l-5-5V8.4z"/><path d="M12 7.8v5"/><circle cx="12" cy="16" r="0.7"/>',
  help: '<circle cx="12" cy="12" r="8.6"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.5"/><circle cx="12" cy="16.9" r="0.7"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.4"/><circle cx="12" cy="7.8" r="0.7"/>',
  refresh: '<path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.3"/><path d="M19.6 3.9v4.3h-4.3"/>',
  pencil: '<path d="m4.2 19.8 1-4.2L15.8 5a2.1 2.1 0 0 1 3 3L8.4 18.8z"/><path d="m14 6.8 3 3"/>',
  eye: '<path d="M2.6 12S6 5.8 12 5.8 21.4 12 21.4 12 18 18.2 12 18.2 2.6 12 2.6 12z"/><circle cx="12" cy="12" r="2.8"/>',
  'eye-off':
    '<path d="M4.2 4.2 19.8 19.8"/><path d="M9.8 6a9 9 0 0 1 2.2-.2c6 0 9.4 6.2 9.4 6.2a17 17 0 0 1-2.6 3.3M6.4 7.7A17 17 0 0 0 2.6 12S6 18.2 12 18.2a9 9 0 0 0 4-.9"/><path d="M10 10.2a2.8 2.8 0 0 0 3.9 3.9"/>',
  move: '<path d="M12 3v18M3 12h18"/><path d="M9.6 5.4 12 3l2.4 2.4M9.6 18.6 12 21l2.4-2.4M5.4 9.6 3 12l2.4 2.4M18.6 9.6 21 12l-2.4 2.4"/>',
  undo: '<path d="M8.6 5.2 4.2 9.6l4.4 4.4"/><path d="M4.6 9.6h9.6a5.4 5.4 0 0 1 0 10.8H11"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  target: '<circle cx="12" cy="12" r="7.4"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2.4v3.2M12 18.4v3.2M2.4 12h3.2M18.4 12h3.2"/>',
  hand: '<path d="M8 12.6V6.4a1.4 1.4 0 0 1 2.8 0v4.8M10.8 10.4V4.8a1.4 1.4 0 0 1 2.8 0v5.8M13.6 10.8V6.2a1.4 1.4 0 0 1 2.8 0v6.6M16.4 9.8a1.4 1.4 0 0 1 2.8 0v4.4a6.6 6.6 0 0 1-6.6 6.6h-.8a5.6 5.6 0 0 1-4.6-2.4l-3-4.4a1.4 1.4 0 0 1 2.2-1.7L8 14.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  share: '<path d="M12 15V4M8 7.6 12 3.6l4 4"/><path d="M6.4 11h-.8A1.6 1.6 0 0 0 4 12.6v6a1.6 1.6 0 0 0 1.6 1.6h12.8a1.6 1.6 0 0 0 1.6-1.6v-6a1.6 1.6 0 0 0-1.6-1.6h-.8"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.6" cy="6.5" r="1"/><circle cx="4.6" cy="12" r="1"/><circle cx="4.6" cy="17.5" r="1"/>',
  qr: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4M14 18v3h3M21 21h.01M21 14h.01M6.5 6.5h.01M17.5 6.5h.01M6.5 17.5h.01"/>',
  link: '<path d="M10.2 13.8a4 4 0 0 0 5.7 0l2.7-2.7a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M13.8 10.2a4 4 0 0 0-5.7 0l-2.7 2.7a4 4 0 0 0 5.7 5.7l1.2-1.2"/>'
}

export interface IconOptions {
  /** CSS length for width and height. Default `1em`, so it tracks font-size. */
  size?: string
  /** Extra class on the <svg>. */
  className?: string
}

/**
 * Inline SVG markup for `name`. Safe to interpolate into innerHTML: the output
 * holds the fixed geometry above, and the caller's size and class strings are
 * escaped (../viewer/html.ts), so a value that came from data stays text.
 */
export function icon(name: IconName, options: IconOptions = {}): string {
  const size = escapeHtml(options.size ?? '1em')
  const cls = options.className ? ` class="${escapeHtml(options.className)}"` : ''
  return (
    `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"` +
    ' stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"' +
    ` aria-hidden="true" focusable="false">${PATHS[name]}</svg>`
  )
}

/** `icon()` plus a label, laid out inline: the shape almost every button wants. The label is escaped as text. */
export function iconLabel(name: IconName, label: string, options: IconOptions = {}): string {
  return `<span class="ui-icon-label">${icon(name, options)}<span>${escapeHtml(label)}</span></span>`
}

/**
 * Lucide's icons, for the redesigned screens (wave 29). The design allows Lucide only, at a 1.75 stroke, so these
 * are Lucide's own geometry (ISC licence, from lucide 1.52.0) and not drawn here. Today's screens keep `icon()`
 * above until the ticket that replaces each one.
 *
 * Keys are the names the design uses. Two of them are older Lucide names: `trash-2` is drawn as 1.52.0's `trash`
 * and `message-circle-question` as its `message-circle-question-mark`. Add an icon when a screen needs it, copied
 * from the same Lucide version.
 */
export type LucideName =
  | 'footprints'
  | 'box'
  | 'settings'
  | 'share-2'
  | 'ellipsis'
  | 'circle-check'
  | 'cloud-upload'
  | 'cloud-off'
  | 'moon'
  | 'locate-off'
  | 'map'
  | 'ruler'
  | 'layers'
  | 'locate-fixed'
  | 'house'
  | 'orbit'
  | 'person-standing'
  | 'rotate-3d'
  | 'video'
  | 'images'
  | 'map-pin'
  | 'move'
  | 'qr-code'
  | 'keyboard'
  | 'mic'
  | 'message-circle-question'
  | 'send'
  | 'download'
  | 'trash-2'
  | 'circle-alert'
  | 'triangle-alert'
  | 'camera-off'
  | 'move-3d'
  | 'circle-x'
  | 'search'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'x'
  | 'check'
  | 'pause'
  | 'camera'
  | 'info'
  | 'log-in'
  | 'external-link'
  | 'copy'
  | 'smartphone'
  | 'grid-2x2-check'
  | 'plus'
  | 'aperture'
  | 'server'
  | 'circle-help'
  | 'square-dashed'
  | 'clock'
  | 'circle-slash'
  | 'notebook-pen'
  | 'pencil'
  | 'eye-off'
  | 'map-pin-off'
  | 'magnet'
  | 'rotate-ccw'
  | 'rotate-cw'
  | 'key-round'
  | 'laptop'
  | 'globe'
  | 'panel-left-close'
  | 'panel-left-open'
  | 'undo-2'
  | 'circle-user-round'
  | 'scan-line'
  | 'rectangle-goggles'
  | 'log-out'
  | 'shield-check'
  | 'file-text'
  | 'room-outline'
  | 'armchair'
  | 'sofa'
  | 'bed-double'
  | 'lamp'
  | 'tv'
  | 'door-open'
  | 'sprout'
  | 'utensils'
  | 'refrigerator'
  | 'bath'
  | 'toilet'
  | 'book-open'
  | 'archive'
  | 'wrench'
  | 'car'
  | 'bike'
  | 'washing-machine'
  | 'shirt'
  | 'paw-print'
  | 'plug'
  | 'gamepad-2'
  | 'table-legs'
  | 'frame'
  | 'cooking-pot'
  | 'backpack'
  | 'list'

/** Element bodies in Lucide's 24x24 box. */
const LUCIDE: Record<LucideName, string> = {
  list: '<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>',
  'shield-check': '<path d="M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5Z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
  'file-text': '<path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM13 2v6h6M8 12h7m-7 4h5"/>',
  'room-outline': '<path d="M10 21H3V3h18v18h-5M3 10h7V3M16 21v-6a6 6 0 0 0-6 6"/>',
  // The design's icon table
  footprints:
    '<path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/><path d="M16 17h4"/><path d="M4 13h4"/>',
  box:
    '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  settings:
    '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>',
  'share-2':
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  ellipsis:
    '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  'circle-check':
    '<circle cx="12" cy="12" r="10"/><path d="m16 9-5.5 5.5L8 12"/>',
  'cloud-upload':
    '<path d="M12 13v8"/><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="m8 17 4-4 4 4"/>',
  'cloud-off':
    '<path d="M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057"/><path d="M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78"/><path d="m2 2 20 20"/>',
  moon:
    '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  'locate-off':
    '<path d="M12 19v3"/><path d="M12 2v3"/><path d="M18.89 13.24a7 7 0 0 0-8.13-8.13"/><path d="M19 12h3"/><path d="M2 12h3"/><path d="m2 2 20 20"/><path d="M7.05 7.05a7 7 0 0 0 9.9 9.9"/>',
  map:
    '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
  ruler:
    '<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/>',
  layers:
    '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  'locate-fixed':
    '<line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/>',
  house:
    '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  orbit:
    '<path d="M20.341 6.484A10 10 0 0 1 10.266 21.85"/><path d="M3.659 17.516A10 10 0 0 1 13.74 2.152"/><circle cx="12" cy="12" r="3"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="19" r="2"/>',
  'person-standing':
    '<circle cx="12" cy="5" r="1"/><path d="m9 20 3-6 3 6"/><path d="m6 8 6 2 6-2"/><path d="M12 10v4"/>',
  'rotate-3d':
    '<path d="m15.194 13.707 3.814 1.86-1.86 3.814"/><path d="M16.47214 7.52786 A 5 10 0 1 0 13 21.79796"/><path d="M21.79796 11 A 10 5 0 1 0 19 15.57071"/>',
  video:
    '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  images:
    '<path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16"/><path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2"/><circle cx="13" cy="7" r="1" fill="currentColor"/><rect x="8" y="2" width="14" height="14" rx="2"/>',
  'map-pin':
    '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  move:
    '<path d="M12 2v20"/><path d="m15 19-3 3-3-3"/><path d="m19 9 3 3-3 3"/><path d="M2 12h20"/><path d="m5 9-3 3 3 3"/><path d="m9 5 3-3 3 3"/>',
  'qr-code':
    '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
  keyboard:
    '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
  mic:
    '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
  'message-circle-question':
    '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  send:
    '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  download:
    '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  'trash-2':
    '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  'circle-alert':
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  'triangle-alert':
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  'camera-off':
    '<path d="M14.564 14.558a3 3 0 1 1-4.122-4.121"/><path d="m2 2 20 20"/><path d="M20 20H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 .819-.175"/><path d="M9.695 4.024A2 2 0 0 1 10.004 4h3.993a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v7.344"/>',
  'move-3d':
    '<path d="M5 3v16h16"/><path d="m5 19 6-6"/><path d="m2 6 3-3 3 3"/><path d="m18 16 3 3-3 3"/>',
  'circle-x':
    '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  search:
    '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
  // Component glyphs: Back, Close, row chevrons, selection, the paused pill, the camera line, the info toast
  'chevron-left':
    '<path d="m15 18-6-6 6-6"/>',
  'chevron-right':
    '<path d="m9 18 6-6-6-6"/>',
  'chevron-down':
    '<path d="m6 9 6 6 6-6"/>',
  plus:
    '<path d="M5 12h14"/><path d="M12 5v14"/>',
  aperture:
    '<circle cx="12" cy="12" r="10"/><path d="m14.31 8 5.74 9.94"/><path d="M9.69 8h11.48"/><path d="m7.38 12 5.74-9.94"/><path d="M9.69 16 3.95 6.06"/><path d="M14.31 16H2.83"/><path d="m16.62 12-5.74 9.94"/>',
  x:
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check:
    '<path d="M20 6 9 17l-5-5"/>',
  pause:
    '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
  camera:
    '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  info:
    '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  // The first run (0003)
  'log-in':
    '<path d="m10 17 5-5-5-5"/><path d="M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>',
  'external-link':
    '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  copy:
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  smartphone:
    '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  'grid-2x2-check':
    '<path d="M12 3v17a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1H3"/><path d="m16 19 2 2 4-4"/>',
  // Settings (0005)
  server:
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  // Things and More during the walk (0008), as the kit draws Scanning tips, Room outline and Rename
  'circle-help':
    '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  pencil:
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  'square-dashed':
    '<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h1"/><path d="M14 3h1"/><path d="M14 21h1"/><path d="M3 9v1"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M21 14v1"/>',
  // The 3D view (0012): Hide; a thing whose spot wasn't found
  'eye-off':
    '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  'map-pin-off':
    '<path d="M12.75 7.09a3 3 0 0 1 2.16 2.16"/><path d="M17.072 17.072c-1.634 2.17-3.527 3.912-4.471 4.727a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 1.432-4.568"/><path d="m2 2 20 20"/><path d="M8.475 2.818A8 8 0 0 1 20 10c0 1.183-.31 2.377-.81 3.533"/><path d="M9.13 9.13a3 3 0 0 0 3.74 3.74"/>',
  // Lining up by hand (0013), as the kit draws Turn and Match
  magnet:
    '<path d="m12 15 4 4"/><path d="M2.352 10.648a1.205 1.205 0 0 0 0 1.704l2.296 2.296a1.205 1.205 0 0 0 1.704 0l6.029-6.029a1 1 0 1 1 3 3l-6.029 6.029a1.205 1.205 0 0 0 0 1.704l2.296 2.296a1.205 1.205 0 0 0 1.704 0l6.365-6.367A1 1 0 0 0 8.716 4.282z"/><path d="m5 8 4 4"/>',
  'rotate-ccw':
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'rotate-cw':
    '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  // Ask an AI (0015)
  'key-round':
    '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  laptop:
    '<path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z"/><path d="M20.054 15.987H3.946"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  // The Room page (0011), as the kit draws Make more's reasons and the empty notes
  clock:
    '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  'circle-slash':
    '<circle cx="12" cy="12" r="10"/><line x1="9" x2="15" y1="15" y2="9"/>',
  'notebook-pen':
    '<path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>',
  // The editor (wave 30)
  'panel-left-close':
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
  'panel-left-open':
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
  'undo-2':
    '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  'circle-user-round':
    '<path d="M17.925 20.056a6 6 0 0 0-11.851.001"/><circle cx="12" cy="11" r="4"/><circle cx="12" cy="12" r="10"/>',
  'scan-line':
    '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  'rectangle-goggles':
    '<path d="M20 6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-4a2 2 0 0 1-1.6-.8l-1.6-2.13a1 1 0 0 0-1.6 0L9.6 17.2A2 2 0 0 1 8 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/>',
  'log-out':
    '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  // What a marker on Home's map stands for (src/ui/fp/thing-icon.ts)
  armchair:
    '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2"/><path d="M19 18v2"/>',
  sofa:
    '<path d="M20 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v3"/><path d="M2 16a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M4 18v2"/><path d="M20 18v2"/><path d="M12 4v9"/>',
  'bed-double':
    '<path d="M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8"/><path d="M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="M12 4v6"/><path d="M2 18h20"/>',
  lamp:
    '<path d="M12 12v6"/><path d="M4.077 10.615A1 1 0 0 0 5 12h14a1 1 0 0 0 .923-1.385l-3.077-7.384A2 2 0 0 0 15 2H9a2 2 0 0 0-1.846 1.23Z"/><path d="M8 20a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1z"/>',
  tv:
    '<path d="m17 2-5 5-5-5"/><rect width="20" height="15" x="2" y="7" rx="2"/>',
  'door-open':
    '<path d="M11 20H2"/><path d="M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z"/><path d="M11 4H8a2 2 0 0 0-2 2v14"/><path d="M14 12h.01"/><path d="M22 20h-3"/>',
  sprout:
    '<path d="M14 9.536V7a4 4 0 0 1 4-4h1.5a.5.5 0 0 1 .5.5V5a4 4 0 0 1-4 4 4 4 0 0 0-4 4c0 2 1 3 1 5a5 5 0 0 1-1 3"/><path d="M4 9a5 5 0 0 1 8 4 5 5 0 0 1-8-4"/><path d="M5 21h14"/>',
  utensils:
    '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  refrigerator:
    '<path d="M5 6a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6Z"/><path d="M5 10h14"/><path d="M15 7v6"/>',
  bath:
    '<path d="M10 4 8 6"/><path d="M17 19v2"/><path d="M2 12h20"/><path d="M7 19v2"/><path d="M9 5 7.621 3.621A2.121 2.121 0 0 0 4 5v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  toilet:
    '<path d="M7 12h13a1 1 0 0 1 1 1 5 5 0 0 1-5 5h-.598a.5.5 0 0 0-.424.765l1.544 2.47a.5.5 0 0 1-.424.765H5.402a.5.5 0 0 1-.424-.765L7 18"/><path d="M8 18a5 5 0 0 1-5-5V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8"/>',
  'book-open':
    '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  archive:
    '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  wrench:
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>',
  car:
    '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
  bike:
    '<circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/>',
  'washing-machine':
    '<path d="M3 6h3"/><path d="M17 6h.01"/><rect width="18" height="20" x="3" y="2" rx="2"/><circle cx="12" cy="13" r="5"/><path d="M12 18a2.5 2.5 0 0 0 0-5 2.5 2.5 0 0 1 0-5"/>',
  shirt:
    '<path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/>',
  'paw-print':
    '<circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>',
  plug:
    '<path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/>',
  'gamepad-2':
    '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/>',
  // Ours: Lucide's table is a grid of cells, not a piece of furniture.
  'table-legs':
    '<rect width="20" height="4" x="2" y="6" rx="1"/><path d="M5 10v9"/><path d="M19 10v9"/><path d="M5 14h14"/>',
  frame:
    '<line x1="22" x2="2" y1="6" y2="6"/><line x1="22" x2="2" y1="18" y2="18"/><line x1="6" x2="6" y1="2" y2="22"/><line x1="18" x2="18" y1="2" y2="22"/>',
  'cooking-pot':
    '<path d="M2 12h20"/><path d="M20 12v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8"/><path d="m4 8 16-4"/><path d="m8.86 6.78-.45-1.81a2 2 0 0 1 1.45-2.43l1.94-.48a2 2 0 0 1 2.43 1.46l.45 1.8"/>',
  backpack:
    '<path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
}

/** The element bodies of a Lucide icon, for code that builds its own <svg> (src/ui/fp/dom.ts). Fixed geometry only. */
export function lucideBody(name: LucideName): string {
  return LUCIDE[name]
}

/** The design's stroke for every Lucide icon. */
export const LUCIDE_STROKE = 1.75

/**
 * Inline SVG markup for a Lucide icon. 20 px in buttons, rows and bars and 16 px inline, as the design sets; the
 * default `1em` tracks the font size. Safe to interpolate into innerHTML for the same reason as `icon()`.
 */
export function lucideIcon(name: LucideName, options: IconOptions = {}): string {
  const size = escapeHtml(options.size ?? '1em')
  const cls = options.className ? ` class="${escapeHtml(options.className)}"` : ''
  return (
    `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"` +
    ` stroke="currentColor" stroke-width="${LUCIDE_STROKE}" stroke-linecap="round" stroke-linejoin="round"` +
    ` aria-hidden="true" focusable="false">${LUCIDE[name]}</svg>`
  )
}
