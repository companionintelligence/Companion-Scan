/**
 * How many uploads POST /ingest-video and /ingest-photos take at once (S-08 of the 2026-12-02 iOS review).
 *
 * Each upload is written to the scans folder as it arrives (server/multipart_stream.ts), up to 1.5 GB, and then runs
 * an ingest script, ffmpeg included for a video. Nothing limited how many ran together, so a burst of uploads could
 * fill the disk and the processor. One upload takes a slot from the moment it is let in until it is answered; one that
 * finds every slot taken is answered 503 with Retry-After, before a byte of it is read.
 *
 * A slot is held through the ingest script too, since that is where the processor goes. So the default is twice
 * MAX_TAKE_MEMBERS, the most devices one person take may have (server/world/rtc_rooms.ts): the phones of a take upload
 * their clips together when it stops, and a full take still finds a slot for each phone while a walkthrough, another
 * take's clips or a stuck upload hold some. A page that is refused tries the clip again after Retry-After
 * (src/capture/clip-upload.ts). INGEST_MAX_CONCURRENT sets another number. tests/unit/server/ingest_slots.test.ts covers
 * it.
 */
import type { MiddlewareHandler } from 'hono'
import { MAX_TAKE_MEMBERS } from './world/rtc_rooms.ts'

export const INGEST_MAX_CONCURRENT_ENV = 'INGEST_MAX_CONCURRENT'
export const DEFAULT_INGEST_MAX_CONCURRENT = 2 * MAX_TAKE_MEMBERS
/** The Retry-After a refused upload is given, in seconds. */
export const INGEST_RETRY_AFTER_S = 30

/** The slot count a value of INGEST_MAX_CONCURRENT comes to: a whole number of 1 or more, or the default. */
export function ingestSlotLimit(raw: string | undefined): number {
  const value = Number(raw?.trim() || NaN)
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_INGEST_MAX_CONCURRENT
}

/** A fixed number of slots, taken and given back. */
export interface IngestSlots {
  readonly limit: number
  /** How many are taken. */
  readonly taken: number
  /** Takes a slot and returns the function that gives it back (once, however often it is called), or null when none is free. */
  take(): (() => void) | null
}

export function createIngestSlots(limit: number): IngestSlots {
  let taken = 0
  return {
    limit,
    get taken() {
      return taken
    },
    take() {
      if (taken >= limit) return null
      taken += 1
      let given = false
      return () => {
        if (given) return
        given = true
        taken -= 1
      }
    },
  }
}

/** The answer to an upload that found every slot taken. */
export function busyBody(limit: number): { error: string; code: string; retryAfterSeconds: number } {
  return {
    error: `The server is already taking ${limit} uploads, its most at once. Try again in ${INGEST_RETRY_AFTER_S} seconds.`,
    code: 'busy',
    retryAfterSeconds: INGEST_RETRY_AFTER_S,
  }
}

/** Middleware that holds a slot for each POST it lets through, and answers 503 when there is none. */
export function ingestSlotGuard(slots: IngestSlots): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== 'POST') return await next()
    const giveBack = slots.take()
    if (!giveBack) {
      c.header('Retry-After', String(INGEST_RETRY_AFTER_S))
      return c.json(busyBody(slots.limit), 503)
    }
    try {
      await next()
    } finally {
      giveBack()
    }
  }
}
