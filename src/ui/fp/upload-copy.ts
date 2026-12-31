/**
 * The Video and Photos pages' words (A28, docs/factory/29-footprint-redesign/0014), the design's word for word. The few
 * the design has none for are marked Ours; the ticket lists them. Pure, so tests/unit/node/footprint_upload.test.ts
 * reads them as the pages do.
 */
import { FINISH_COPY } from './finish-copy.ts'
import { megabytes } from './tripod-copy.ts'

export type UploadKind = 'video' | 'photos'

/** The words both pages share. */
export const UPLOAD_COPY = {
  back: 'Home',
  filmNow: 'Film now',
  limit: "Nothing in the room gets named or placed and its size isn't measured.",
  walk: 'To get the things in it, scan the room as you walk. Both end up in the same room.',
  savesAs: 'Saves as',
  change: 'Change',
  chosen: 'Chosen',
  cancel: 'Cancel',
  waiting: "Waiting for a connection. It sends by itself when you're back online.",
  roomName: FINISH_COPY.roomName,
  place: FINISH_COPY.place,
  /** No place yet: the send makes Home, as Finish's save does (0009). */
  newHome: FINISH_COPY.newHome,
  tryAgain: 'Try again',
  details: 'Details',
  // Ours: the Saves as sheet's button and the question before a video filmed here is left behind.
  done: 'Done',
  discardTitle: 'Discard this video?',
  discardBody: "It hasn't been sent. It is deleted from this phone.",
  discard: 'Discard video',
  chooseAgain: 'After signing in, choose the files again.',
  signInBody: 'This recording is only here. Continuing will discard it without sending it.',
  signInAction: 'Discard and sign in',
  keep: 'Keep it',
} as const

/** What differs between them. */
export const UPLOAD_KIND_COPY = {
  video: {
    title: 'Video',
    intro: 'Film or choose a video of the floor, walls and ceiling. Show furniture from both sides.',
    choose: 'Choose a video',
    before: 'Before you send it',
    none: 'No video chosen.',
    // The design gives the can't-walk line for Video alone, so Photos keeps the walk line.
    noWalk: "This phone can't scan as you walk, so a video is the most it can give.",
    /** The chosen row's picture, for a screen reader. */
    thumb: 'First frame of the video, blurred',
  },
  photos: {
    title: 'Photos',
    intro: 'Choose 20 or more overlapping photos. Include the floor, walls and ceiling, with furniture from multiple angles.',
    choose: 'Choose photos',
    before: 'Before you send them',
    none: 'No photos chosen.',
    noWalk: UPLOAD_COPY.walk,
    thumb: 'Four of the chosen photos, blurred',
  },
} as const satisfies Record<UploadKind, Record<string, string>>

/** Film now's stage. */
export const FILM_COPY = {
  back: 'Video',
  title: 'Film now',
  hint: 'Walk slowly. Include the floor and ceiling. Pause at corners.',
  record: 'Record',
  stop: 'Stop',
  use: 'Use this video',
  again: 'Film again',
  // Ours: what the pictures are, for a screen reader.
  seen: 'What the phone sees',
  filmed: 'The video you filmed',
  // Ours: over a video whose recording ended before Stop, and when there is none.
  cut: 'The recording stopped by itself. This is what was filmed.',
  nothing: 'Nothing was filmed. Film again.',
} as const

/** The first line of Before you send it: beta-red builds the room's shape from it. */
export function buildsLine(kind: UploadKind, server: string): string {
  return `${server} builds the room's shape from ${kind === 'video' ? 'it' : 'them'}.`
}

/** The Saves as row: Living room in Home, or the place alone while no room is named. */
export function savesAsLine(room: string, place: string): string {
  return room.trim() ? `${room.trim()} in ${place}` : place
}

/** A video's length: 1 min 48 s, 48 s, 2 min. */
export function durationText(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return [minutes ? `${minutes} min` : '', seconds ? `${seconds} s` : ''].filter(Boolean).join(' ')
}

/** Under a chosen video's name: 1 min 48 s. 310 MB. The length is left out when the phone can't read it. */
export function videoMeta(durationMs: number | null, bytes: number): string {
  const size = `${megabytes(bytes)} MB.`
  return durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0 ? size : `${durationText(durationMs)}. ${size}`
}

/** 32 photos chosen. */
export function photosChosen(count: number): string {
  return `${count} ${count === 1 ? 'photo' : 'photos'} chosen.`
}

/** A 413. The design gives the video's line; the photos' is ours. */
export function tooBig(kind: UploadKind, server: string): string {
  return kind === 'video'
    ? `This video is bigger than ${server} takes. Choose a shorter one or trim it first.`
    : `These photos are bigger than ${server} takes. Choose fewer.`
}

/** A server whose report says it builds nothing in 3D. The design gives the video's line; the photos' is ours. */
export function cantBuild(kind: UploadKind, server: string): string {
  return `${server} can't build rooms from ${kind === 'video' ? 'a video' : 'photos'} yet.`
}

// Ours: how a send ends when it is none of the design's states. Nothing is kept on the phone after the page closes, so
// these don't borrow Tripod's "Scans save on this phone".

/** No answer once some of it was taken, or a gateway's 502. */
export function noAnswer(server: string): string {
  return `${server} isn't answering.`
}

/** 503: the server takes a set number of uploads at once. */
export function busyServer(server: string): string {
  return `${server} is busy with other uploads. Try again in a minute.`
}

/** Any other refusal. Its reason is under Details. */
export function refusedUpload(kind: UploadKind, server: string): string {
  return `${server} couldn't build a room from ${kind === 'video' ? 'this video' : 'these photos'}.`
}

/** A filmed video's name: the room's, or Video: living-room.webm. */
export function filmName(room: string, extension: string): string {
  const slug = room.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return `${slug || 'video'}.${extension}`
}
