/**
 * What the editor's right panel says of what is picked (./picked-panel.ts draws it): a thing, a scan, a photo, the place's
 * own settings, or the move being made. Each page starts with parts worked out here. Below them are its forms, which are in
 * viewer.html and are bound by the modules that own them.
 *
 * The words are the phone's, from its thing's sheet, its Room page and its Place settings (src/ui/fp/view-copy.ts,
 * room-copy.ts, settings-copy.ts). The ones here are the editor's own.
 *
 * DOM-free: tests/unit/node/picked_panel.test.ts reads it.
 */
import { needsNewWalk } from '../project/job-problem.ts'
import type { MakeKind, MakeRow, RoomPhoto } from '../project/room-model.ts'
import { JOB_PROBLEM_COPY, jobProblemText } from '../ui/fp/problem-copy.ts'
import { notOnServer, ROOM_COPY, scanLine, scanWhen } from '../ui/fp/room-copy.ts'
import type { LucideName } from '../ui/icons.ts'
import { thingQuestion, thingRows, viewThingUnsure, type ViewThing } from './room-view-model.ts'
import { VIEW_COPY } from '../ui/fp/view-copy.ts'
import { ownScanName, type ScanNameAbout } from '../world/scan-name.ts'
import type { ScanManifest } from '../world/types.ts'

export type PickedPage = 'thing' | 'move' | 'lineup' | 'scan' | 'photo' | 'place'

export interface PanelAction {
  /** Its element's id, which also keeps the keyboard on it when the panel is drawn again. */
  id: string
  word: string
  icon?: LucideName
  look?: 'fill' | 'line' | 'text' | 'danger'
  disabled?: boolean
  run(): void
}

export interface PanelFact {
  label: string
  /** Nothing, when only a button answers. */
  value?: string
  /** Muted words after the value: "(AI guess)". */
  note?: string
  action?: PanelAction
}

/** Where in a whole photo its thing is, in the photo's pixels. */
export type PhotoAim = Pick<RoomPhoto, 'u' | 'v' | 'width' | 'height'>

export type PanelPart =
  | { kind: 'photo'; key: string; label: string; read(): Promise<string | null>; open: (() => void) | null; at?: PhotoAim }
  | { kind: 'ask'; lead: string; question: string; actions: readonly PanelAction[] }
  | { kind: 'facts'; rows: readonly PanelFact[] }
  | { kind: 'pills'; pills: ReadonlyArray<{ word: string; look: 'ok' | 'warn' | 'info'; run?: () => void }> }
  | { kind: 'group'; title: string }
  /** With `action`, the button that does what it says. */
  | { kind: 'text'; text: string; action?: PanelAction }
  | { kind: 'row'; key: string; title: string; sub?: string; photo?: () => Promise<string | null>; action?: PanelAction; pill?: string; run?: () => void }
  | { kind: 'fade'; label: string; value: number; set(value: number): void }

/** One page of the panel. */
export interface PickedView {
  page: PickedPage
  /** What it is about. The same one drawn again keeps its scroll, its open folds and what is being typed. */
  key: string
  title: string
  where: string
  top: readonly PanelPart[]
  foot: readonly PanelAction[]
  /** Nothing to close it with but the buttons at its foot. */
  held?: boolean
}

export const PICKED_COPY = {
  close: 'Close',
  isIt: 'The AI isn\'t sure what this is.',
  lastAsked: 'That was the last question in this scan.',
  move: 'Move',
  /** A guessed place, on the page of a thing that isn't in the view to move. */
  guessedNoMove: 'Its place was guessed. Scan that spot again.',
  photos: 'Photos',
  seeIt: 'See it',
  thingsInIt: 'Things in it',
  nothingInIt: 'Nothing named in this photo.',
  in3d: 'In 3D',
  whereTaken: 'Where it was taken',
  whereTakenMore: 'Turns the 3D view to look from there.',
  look: 'Look',
  seeThrough: 'See through it',
  show: 'Show',
  makeMore: 'Make more from this scan',
  madeFrom: 'Made from this scan',
  thisScan: 'This scan',
  notBuilt: 'This scan isn\'t in the 3D view yet.',
  change: 'Change',
  aiName: 'Use the AI\'s name',
  matchNeeds: 'Once it lies over another scan of the same room, Match fits the walls for you.',
  matchFits: 'Fits the walls for you.',
} as const

/** "Move Desk" */
export function moveTitle(name: string): string {
  return `${VIEW_COPY.move} ${name}`
}
export const MOVE_HINT = 'Drag it along the floor. Drag the ring to turn it.'

/** "Drag Bedroom into place. Drag the ring to turn it." */
export function lineUpHint(room: string): string {
  return `Drag ${room} into place. Drag the ring to turn it.`
}

/** "Photo 3 of 9" */
export function photoTitle(number: number, count: number): string {
  return `Photo ${number} of ${count}`
}

/** "Living room, today at 21:20" */
export function photoWhere(room: string, at: number | null, now: number): string {
  return at === null ? room : `${room}, ${lowerFirst(scanWhen(at, now))}`
}

/** "A scan of Living room. 18 things.", or "A scan in no room. 0 things." when it is in none (null). */
export function scanWhereLine(room: string | null, things: number): string {
  return `${room === null ? 'A scan in no room' : `A scan of ${room}`}. ${things} ${things === 1 ? 'thing' : 'things'}.`
}

type ListedScan = Pick<ScanManifest, 'name' | 'filename' | 'capturedAt' | 'source'>

/**
 * A scan's title in a room's Scans: its own name, else when it was made ("15 Jan at 21:19"), else its name or file name.
 * The name a walk's file gets ("room-scan-2026-12-16T08-44-33") is not a name of its own, nor a session's id nor, for one
 * sent from the phone's upload page or tripod, the name of the room it is in, unless a person saved that name (ownScanName,
 * with `about`).
 */
export function scanListTitle(scan: ListedScan, now: number, about: ScanNameAbout = {}): string {
  const at = Date.parse(scan.capturedAt ?? '')
  const when = Number.isFinite(at) ? scanWhen(at, now) : null
  return ownScanName(scan, about) || when || scan.name || scan.filename
}

/**
 * A row of a room's Scans: "15 Jan at 21:19" and "8 things. Not lined up." One with a name of its own goes by that, with
 * when it was made in the second line (`scanListTitle`).
 */
export function scanRowWords(scan: ListedScan, things: number, linedUp: boolean, now: number, about: ScanNameAbout = {}): { title: string; line: string } {
  const at = Date.parse(scan.capturedAt ?? '')
  const when = Number.isFinite(at) ? scanWhen(at, now) : null
  const title = scanListTitle(scan, now, about)
  const state = linedUp ? ROOM_COPY.linedUp : ROOM_COPY.notLinedUp
  return { title, line: [...(when && when !== title ? [`${when}.`] : []), scanLine(things), `${state}.`].join(' ') }
}

/** The scan page's pill for the things in doubt: to check, for somebody who may answer, and only what is there for the rest. */
export function thingsToCheck(count: number, canEdit = true): string {
  return `${count} ${count === 1 ? 'thing' : 'things'} ${canEdit ? 'to check' : 'in doubt'}`
}

const lowerFirst = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1)

export interface ThingPanel {
  thing: ViewThing
  /** Whether names, places and notes can be changed. */
  canEdit: boolean
  now: number
  /** How many scans it was seen in. `thing.capturedAt` is when the last one was made. */
  scans: number
  /** How many photos show it, or null when it isn't in the view to tell. */
  photos: number | null
  seePhotos: () => void
  /** Its biggest photo and what opens it. */
  photo: { read(): Promise<string | null>; open: (() => void) | null; at?: PhotoAim } | null
  /** Null when it isn't in the view, so there is nothing to keep a note on. */
  notes: string | null
  editNote: () => void
  /** Opens its brand in More details, or null when that can't be. */
  addBrand: (() => void) | null
  yes: () => void
  rename: () => void
  remove: () => void
  /**
   * What its scan's checks found to look at on it (`objectFindings`, ./scan-health.ts), the scan page's "things to
   * check": its code and what to do, in the checklist's own words. Where the page has no Move, a guessed place is
   * worded without it.
   */
  doubts?: ReadonlyArray<{ code: string; suggestion: string }>
  /** Starts moving it, or null when it isn't in the view to move. */
  move?: (() => void) | null
}

/**
 * A picked thing's page, above More details: its photo, the one question when the AI isn't sure, what else is in doubt
 * about it (for someone who can answer) and what is known.
 */
export function thingParts(view: ThingPanel): PanelPart[] {
  const { thing } = view
  const question = view.canEdit ? thingQuestion(thing) : null
  // The question asks the model's doubt itself. A name somebody gave or confirmed (Yes keeps the AI's own) has answered it,
  // though the list still counts one confirmed under the AI's own name as unsure.
  const doubts = view.canEdit ? (view.doubts ?? []).filter((doubt) => !((question || thing.named) && doubt.code === 'object-unsure')) : []
  const rows: PanelFact[] = thingRows(thing, view.now)
    // The question says so already.
    .filter((row) => !(question && row.key === 'what' && !thing.description?.trim()))
    .flatMap((row): PanelFact[] => {
      if (row.key !== 'seen') return [{ label: row.label, value: row.value, ...(row.note ? { note: row.note } : {}) }]
      const seen = { label: row.label, value: view.scans > 1 ? `In ${view.scans} scans, last ${lowerFirst(row.value)}` : row.value }
      return view.canEdit && view.addBrand && !question && !thing.facts?.brand
        ? [{ label: VIEW_COPY.brand, action: { id: 'thing-add-brand', word: VIEW_COPY.add, look: 'text', run: view.addBrand } }, seen]
        : [seen]
    })
  if (view.photos !== null) {
    rows.push({
      label: PICKED_COPY.photos,
      ...(view.photos === 0 ? { value: 'None' } : {
        action: { id: 'thing-photos', word: view.photos === 1 ? PICKED_COPY.seeIt : `See all ${view.photos}`, look: 'text', run: view.seePhotos },
      }),
    })
  }
  const note = view.notes?.trim() ?? ''
  if (view.notes === null) { /* Nothing to say. */ } else if (view.canEdit) {
    rows.push({ label: VIEW_COPY.notes, ...(note ? { value: note } : {}), action: { id: 'thing-add-note', word: note ? PICKED_COPY.change : VIEW_COPY.addNote, look: 'text', run: view.editNote } })
  } else rows.push({ label: VIEW_COPY.notes, value: note || 'None' })
  return [
    ...(view.photo ? [{ kind: 'photo' as const, key: thing.id, label: `Photo of ${thing.name}`, ...view.photo }] : []),
    ...(question ? [{
      kind: 'ask' as const, lead: PICKED_COPY.isIt, question,
      actions: [
        { id: 'thing-yes', word: VIEW_COPY.yes, look: 'fill' as const, run: view.yes },
        { id: 'thing-ask-rename', word: VIEW_COPY.rename, look: 'line' as const, run: view.rename },
        { id: 'thing-ask-remove', word: VIEW_COPY.remove, look: 'line' as const, run: view.remove },
      ],
    }] : []),
    ...doubts.map((doubt): PanelPart => {
      if (doubt.code !== 'object-position-guessed') return { kind: 'text', text: doubt.suggestion }
      if (!view.move) return { kind: 'text', text: PICKED_COPY.guessedNoMove }
      // The question leaves the foot without Move, so the line has it.
      return { kind: 'text', text: doubt.suggestion, ...(question ? { action: { id: 'thing-move', word: PICKED_COPY.move, icon: 'move', look: 'line', run: view.move } } : {}) }
    }),
    { kind: 'facts', rows },
  ]
}

/** "Toy?" for a thing the AI isn't sure of. */
export function thingPanelTitle(thing: ViewThing): string {
  return viewThingUnsure(thing) && !thing.name.endsWith('?') ? `${thing.name}?` : thing.name
}

export interface ThingRecord {
  /** Across, up and deep, in the scan's own measure. Null for one added by hand, whose marker is only drawn. */
  size: { w: number; h: number; d: number } | null
  /** The exporter could only place its box, not measure it. */
  estimated: boolean
  /** Whether the scan's measure is metres: 'metric', 'arbitrary', 'resized' or not known. */
  scale: string
  /** The AI's own word for it and how sure it was. */
  ai: string | null
  confidence: number | null
  origin: 'vision' | 'user' | 'scene' | null
}

/** What the scan recorded of a thing, for Advanced: its size and who found it. */
export function recordLines({ size, estimated, scale, ai, confidence, origin }: ThingRecord): string[] {
  const lines: string[] = []
  if (size) {
    const measure = `${size.w} × ${size.h} × ${size.d}`
    const units = scale === 'metric' ? `${measure} m` : scale === 'arbitrary' || scale === 'resized' ? `${measure} units` : `about ${measure} m`
    lines.push(`${estimated ? 'Estimated size' : 'Size'}: ${units}.`)
  }
  if (origin === 'user') lines.push('Added by hand.')
  else if (origin === 'scene') lines.push('From the room\'s own setup.')
  else if (ai) lines.push(`The AI called it ${ai}${confidence === null ? '' : `, ${Math.round(confidence * 100)}% sure`}.`)
  return lines
}

const MAKE_COPY: Readonly<Record<MakeKind, { title: string; meta: string }>> = {
  model: ROOM_COPY.model, photoReal: ROOM_COPY.photoReal, floorPlan: ROOM_COPY.floorPlan, deeper: ROOM_COPY.deeper,
}

export interface MakeRowsView {
  rows: readonly MakeRow[]
  server: string
  canEdit: boolean
  now: number
  madeAt(kind: MakeKind): number | null
  /** Whether what was made is in the view already. */
  shown(kind: MakeKind): boolean
  make(row: MakeRow): void
  show(kind: MakeKind): void
  /** The scan came from a video, photos or a tripod: a row says its photos were too few, not a walk's (`jobProblemText`). */
  fromPictures: boolean
  /** A new walk of the scan's room, for a row the same photos can't build. */
  scanAgain(): void
}

/** What can be made from a scan, each by what comes out of it. Someone who can't make any has what's made already. */
export function makeParts(view: MakeRowsView): PanelPart[] {
  const rows = view.canEdit ? view.rows : view.rows.filter((row) => row.state === 'ready' || row.state === 'building')
  if (!rows.length) return []
  return [
    { kind: 'group', title: view.canEdit ? PICKED_COPY.makeMore : PICKED_COPY.madeFrom },
    ...rows.map((row): PanelPart => {
      const { title, meta } = MAKE_COPY[row.kind]
      const base = { kind: 'row' as const, key: `make-${row.kind}`, title, sub: meta }
      const make = (word: string): PanelAction => ({ id: `make-${row.kind}`, word, look: 'text', run: () => view.make(row) })
      switch (row.state) {
        case 'building': return { ...base, pill: ROOM_COPY.building }
        case 'ready': {
          const at = view.madeAt(row.kind)
          return {
            ...base,
            sub: at === null ? `${ROOM_COPY.ready}.` : `${ROOM_COPY.ready}. Built ${lowerFirst(scanWhen(at, view.now))}.`,
            action: { id: `make-${row.kind}`, word: view.shown(row.kind) ? VIEW_COPY.hide : PICKED_COPY.show, look: 'text', run: () => view.show(row.kind) },
          }
        }
        case 'failed': {
          // The same photos fail the same way, so a scan whose photos were too few or unclear is scanned again: a walk's, a
          // video's or a tripod's alike.
          const reason = row.problem?.reason ?? 'failed'
          return {
            ...base,
            sub: `${JOB_PROBLEM_COPY.didntBuild}. ${jobProblemText(row.kind, reason, view.server, view.fromPictures)}`,
            action: needsNewWalk(reason)
              ? { id: `make-${row.kind}`, word: JOB_PROBLEM_COPY.scanAgain, icon: 'footprints', look: 'text', run: () => view.scanAgain() }
              : make(JOB_PROBLEM_COPY.tryAgain),
          }
        }
        case 'needs-model': return { ...base, sub: `${ROOM_COPY.needsModel}.` }
        case 'needs-photos': return { ...base, sub: ROOM_COPY.noPhotosButOn }
        case 'not-here': return { ...base, sub: notOnServer(view.server) }
        default: return row.soon ? { ...base, sub: ROOM_COPY.makesItself, action: make(ROOM_COPY.makeNow) } : { ...base, action: make(ROOM_COPY.makeIt) }
      }
    }),
  ]
}
