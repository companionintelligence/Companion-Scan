/**
 * The record of a steel-thread run: each step's result with its numbers, the room's verdict, the run's report as JSON
 * (format companion-scan/steel-thread-report, version 1) and the lines printed at the end. A step says what it checked and
 * what it found; the report holds no secret and no path of the machine.
 */
import type { Json } from './contract.ts'

export const REPORT_FORMAT = 'companion-scan/steel-thread-report'
export const REPORT_VERSION = 1

export interface StepResult {
  name: string
  ok: boolean
  ms: number
  detail: string
  data?: Json
}

export class StepLog {
  readonly steps: StepResult[] = []

  record(name: string, ok: boolean, detail: string, data?: Json, ms = 0): StepResult {
    const step: StepResult = data === undefined ? { name, ok, ms, detail } : { name, ok, ms, detail, data }
    this.steps.push(step)
    return step
  }

  get ok(): boolean {
    return this.steps.every((step) => step.ok)
  }

  get failures(): StepResult[] {
    return this.steps.filter((step) => !step.ok)
  }
}

export interface RoomReport {
  seed: number
  noise: string
  roomId: string
  title: string
  placeId: string | null
  worldSlug: string | null
  ok: boolean
  steps: StepResult[]
  /** The scores, when the room got as far as scoring: the server's reconstruction, the client's sightings and the ceiling. */
  scores: Json | null
  identity: Json | null
  calibration: Json | null
}

export interface RunReport {
  format: typeof REPORT_FORMAT
  version: typeof REPORT_VERSION
  startedAt: string
  finishedAt: string
  server: Json
  options: Json
  contract: Json
  rooms: RoomReport[]
  ok: boolean
}

export function buildRunReport(input: Omit<RunReport, 'format' | 'version' | 'ok'>): RunReport {
  return {
    format: REPORT_FORMAT,
    version: REPORT_VERSION,
    ...input,
    ok: input.rooms.length > 0 && input.rooms.every((room) => room.ok),
  }
}

const mark = (ok: boolean): string => (ok ? 'pass' : 'FAIL')

const pct = (value: number | null | undefined): string => (typeof value === 'number' ? value.toFixed(2) : '-')

/** The lines printed at the end of a run: one row per room and step, the scores, and every failure with its cause. */
export function summaryLines(report: RunReport): string[] {
  const lines: string[] = []
  for (const room of report.rooms) {
    lines.push(`${mark(room.ok)}  seed ${room.seed}  ${room.noise.padEnd(6)}  ${room.roomId}`)
    for (const step of room.steps) lines.push(`        ${mark(step.ok)}  ${step.name}: ${step.detail}`)
    const scores = room.scores as Record<string, Record<string, Json>> | null
    if (scores) {
      for (const [label, row] of Object.entries(scores)) {
        lines.push(`        ${label}: F1@.25 ${pct(row['f1At25'] as number | null)}  F1@.5 ${pct(row['f1At50'] as number | null)}  things ${String(row['count'])}`)
      }
    }
  }
  lines.push(`${mark(report.ok)}  ${report.rooms.filter((room) => room.ok).length} of ${report.rooms.length} rooms passed`)
  return lines
}
