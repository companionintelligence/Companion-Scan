/**
 * What the Scan server is making for this place: one line in the top bar while it makes something, or when something didn't
 * build and the list it opens (wave 30, docs/factory/30-editor-redesign/0006). A scan's own panel has the same things with
 * what can still be made (`makeParts`, ./picked-panel-model.ts); this is all the rooms' together.
 */
import { jobProblem, needsNewWalk } from '../project/job-problem.ts'
import { MAKE_JOBS, madeState, type MakeKind } from '../project/room-model.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { JOB_PROBLEM_COPY, jobProblemText } from '../ui/fp/problem-copy.ts'
import { ROOM_COPY } from '../ui/fp/room-copy.ts'
import { seenWhen } from '../ui/fp/view-copy.ts'
import type { WorldJob, WorldJobType } from '../world/types.ts'

/** What each is called after its room's name: Kitchen's 3D model. */
const MADE_WORDS: Readonly<Record<MakeKind, string>> = {
  model: '3D model', photoReal: 'photo-real 3D', floorPlan: 'floor plan', deeper: 'deeper analysis',
}
/** The list keeps this many that are done, the newest first. */
const DONE_LISTED = 8

export interface JobLine {
  id: string
  kind: MakeKind
  scanId: string
  job: WorldJobType
  state: 'building' | 'waiting' | 'failed' | 'ready'
  /** Kitchen's 3D model */
  title: string
  sub: string
  /** It didn't build because its photos were too few or unclear, so its room is scanned again: the same photos fail the same way. */
  scanAgain: boolean
}

/** What the list knows of a job's scan. */
export interface JobScan {
  /** The room it is filed in, or null when it is in none: two scans in no room aren't the same room. */
  roomId: string | null
  /** The room's name, or the scan's own in no room: Kitchen's 3D model. */
  room: string
  /** It came from a video, photos or a tripod, whose rows say their photos were too few, not a walk's. */
  fromPictures: boolean
}

/** Kitchen's 3D model, Stairs' 3D model. */
export function madeFor(room: string, kind: MakeKind): string {
  return `${room}${room.endsWith('s') ? '\'' : '\'s'} ${MADE_WORDS[kind]}`
}

const kindOf = (type: WorldJobType): MakeKind | null =>
  (Object.keys(MAKE_JOBS) as MakeKind[]).find((kind) => MAKE_JOBS[kind].includes(type)) ?? null

const time = (stamp: string | undefined): number => Date.parse(stamp ?? '') || 0

/**
 * The list's rows: what is being made, what waits, what didn't build and what is ready. Each scan's jobs of a kind say one
 * thing, as on the scan's own panel (`madeState`): made once, it stays ready when a later try fails. A failure leaves the
 * list once a later try in the same room makes that thing or is making it, as after Scan again. The room has it then, while
 * the scan's own panel still says it didn't build. `scanOf` is null for a scan that isn't here.
 */
export function jobLines(jobs: readonly WorldJob[], scanOf: (scanId: string) => JobScan | null, server: string, now: number): JobLine[] {
  const all: Array<NonNullable<ReturnType<typeof madeState>> & { kind: MakeKind; scan: JobScan }> = []
  const asked = new Set<string>()
  for (const job of jobs) {
    const kind = kindOf(job.type)
    const scan = job.scanId ? scanOf(job.scanId) : null
    const key = `${job.scanId} ${kind}`
    if (kind === null || scan === null || asked.has(key)) continue
    asked.add(key)
    const said = madeState(kind, jobs, job.scanId!)
    if (said) all.push({ ...said, kind, scan })
  }
  all.sort((a, b) => time(b.job.createdAt) - time(a.job.createdAt))
  const line = ({ job, kind, scan }: (typeof all)[number], state: JobLine['state'], sub: string): JobLine =>
    ({ id: job.jobId, kind, scanId: job.scanId!, job: job.type, state, title: madeFor(scan.room, kind), sub, scanAgain: false })
  // A later try in the same room, by its id: two rooms of one name are two rooms.
  const replaced = (one: (typeof all)[number]): boolean => one.scan.roomId !== null && all.some((other) =>
    other.state !== 'failed' && other.kind === one.kind && other.scan.roomId === one.scan.roomId && time(other.job.createdAt) > time(one.job.createdAt))
  const lowerWhen = (stamp: string | undefined): string => seenWhen(time(stamp), now).replace(/^./, (first) => first.toLowerCase())
  const building = all.filter(({ state, job }) => state === 'building' && job.status === 'processing')
    .map((one) => line(one, 'building', `Started ${lowerWhen(one.job.updatedAt ?? one.job.createdAt)}.`))
  const waiting = all.filter(({ state, job }) => state === 'building' && job.status !== 'processing').reverse()
    .map((one, index) => line(one, 'waiting', building.length + index > 0 ? 'Waits for the one above.' : 'Starts next.'))
  const failed = all.filter((one) => one.state === 'failed' && !replaced(one)).map((one) => {
    const { reason } = jobProblem(one.job.error)
    return { ...line(one, 'failed', jobProblemText(one.kind, reason, server, one.scan.fromPictures)), scanAgain: needsNewWalk(reason) }
  })
  const ready = all.filter(({ state }) => state === 'ready').slice(0, DONE_LISTED)
    .map((one) => line(one, 'ready', `${seenWhen(time(one.job.updatedAt ?? one.job.createdAt), now)}.`))
  return [...building, ...waiting, ...failed, ...ready]
}

/** What the top bar says: what is being made, else what didn't build. Null with neither. */
export function jobsHeadline(lines: readonly JobLine[]): { words: string; busy: boolean } | null {
  const busy = lines.find((line) => line.state === 'building' || line.state === 'waiting')
  if (busy) return { words: `${ROOM_COPY.building} ${busy.title}`, busy: true }
  const failed = lines.find((line) => line.state === 'failed')
  return failed ? { words: `${failed.title.replace(/^./, (first) => first.toUpperCase())} didn't build`, busy: false } : null
}

export interface JobsLineHost {
  lines(): readonly JobLine[]
  serverName(): string
  canEdit(): boolean
  again(line: JobLine): void
  /** A new walk of the room a row's scan is in, for a row that says to scan again. */
  scanAgain(line: JobLine): void
  /** Opens the scan a row is about. */
  open(line: JobLine): void
}

/** Draws the line and its list (`#jobs-menu`, viewer.html). Call the answer when the jobs changed. */
export function mountJobsLine(host: JobsLineHost, doc: Document = document): () => void {
  const menu = doc.getElementById('jobs-menu') as HTMLDetailsElement
  const summary = doc.getElementById('toolbar-jobs')!
  const list = doc.getElementById('jobs-list')!
  return () => {
    const lines = host.lines()
    const headline = jobsHeadline(lines)
    // An open list stays until it is closed, so what was being read doesn't go with the last job.
    menu.hidden = headline === null && !menu.open
    const words = headline?.words ?? ROOM_COPY.ready
    if (summary.dataset['words'] !== words) {
      summary.dataset['words'] = words
      summary.title = words
      summary.replaceChildren(headline?.busy ? h(doc, 'span', 'ed-spin') : iconEl(doc, headline ? 'triangle-alert' : 'check', 18), h(doc, 'span', 'ed-bar-word', {}, [words]))
    }
    const end = (line: JobLine): HTMLElement | null => {
      if (line.state === 'building' || line.state === 'ready') {
        return h(doc, 'span', `ed-pill${line.state === 'building' ? ' is-info' : ''}`, {}, [h(doc, 'span', 'dot'), line.state === 'building' ? ROOM_COPY.building : ROOM_COPY.ready])
      }
      if (line.state === 'waiting' || !host.canEdit()) return null
      const word = line.scanAgain ? JOB_PROBLEM_COPY.scanAgain : JOB_PROBLEM_COPY.tryAgain
      const again = h(doc, 'button', 'ed-btn is-line is-small', { type: 'button', 'aria-label': `${word}, ${line.title}` }, [word])
      again.addEventListener('click', () => {
        if (line.scanAgain) {
          // The phone's link into the room opens over the editor, as Scan again in a room's More does.
          menu.open = false
          host.scanAgain(line)
        } else host.again(line)
      })
      return again
    }
    list.replaceChildren(
      h(doc, 'h2', 'ed-pop-title', {}, [`What ${host.serverName()} is making`]),
      ...lines.map((line) => {
        const main = h(doc, 'button', 'ed-row-main', { type: 'button' }, [
          h(doc, 'span', 'ed-row-words', {}, [h(doc, 'span', 'ed-row-title', {}, [line.title]), h(doc, 'span', 'ed-row-sub', {}, [line.sub])]),
        ])
        main.addEventListener('click', () => {
          menu.open = false
          host.open(line)
        })
        return h(doc, 'div', 'ed-row', { 'data-job': line.id }, [main, end(line)])
      }),
    )
  }
}
