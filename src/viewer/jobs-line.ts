/**
 * What the Scan server is making for this place: one line in the top bar while it makes something, or when something didn't
 * build and the list it opens (wave 30, docs/factory/30-editor-redesign/0006). A scan's own panel has the same things with
 * what can still be made (`makeParts`, ./picked-panel-model.ts); this is all the rooms' together.
 */
import { jobProblem, needsNewWalk, rowReason } from '../project/job-problem.ts'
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
  /** It didn't build because the walk sent too few photos, so its room is scanned again: the same photos fail the same way. */
  scanAgain: boolean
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
 * thing, as on the scan's own panel (`madeState`): made once, it stays ready when a later try fails. `fromPictures` says
 * which scans came from a video or photos, which have no walk to scan again (`rowReason`).
 */
export function jobLines(
  jobs: readonly WorldJob[], roomOf: (scanId: string) => string | null, server: string, now: number,
  fromPictures: (scanId: string) => boolean,
): JobLine[] {
  const all: Array<NonNullable<ReturnType<typeof madeState>> & { kind: MakeKind; room: string }> = []
  const asked = new Set<string>()
  for (const job of jobs) {
    const kind = kindOf(job.type)
    const room = job.scanId ? roomOf(job.scanId) : null
    const key = `${job.scanId} ${kind}`
    if (kind === null || room === null || asked.has(key)) continue
    asked.add(key)
    const said = madeState(kind, jobs, job.scanId!)
    if (said) all.push({ ...said, kind, room })
  }
  all.sort((a, b) => time(b.job.createdAt) - time(a.job.createdAt))
  const line = ({ job, kind, room }: (typeof all)[number], state: JobLine['state'], sub: string): JobLine =>
    ({ id: job.jobId, kind, scanId: job.scanId!, job: job.type, state, title: madeFor(room, kind), sub, scanAgain: false })
  const lowerWhen = (stamp: string | undefined): string => seenWhen(time(stamp), now).replace(/^./, (first) => first.toLowerCase())
  const building = all.filter(({ state, job }) => state === 'building' && job.status === 'processing')
    .map((one) => line(one, 'building', `Started ${lowerWhen(one.job.updatedAt ?? one.job.createdAt)}.`))
  const waiting = all.filter(({ state, job }) => state === 'building' && job.status !== 'processing').reverse()
    .map((one, index) => line(one, 'waiting', building.length + index > 0 ? 'Waits for the one above.' : 'Starts next.'))
  const failed = all.filter(({ state }) => state === 'failed').map((one) => {
    const reason = rowReason(jobProblem(one.job.error).reason, fromPictures(one.job.scanId!))
    return { ...line(one, 'failed', jobProblemText(one.kind, reason, server)), scanAgain: needsNewWalk(reason) }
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
