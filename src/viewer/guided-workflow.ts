/**
 * Queuing one of a scan's guided steps, under Advanced on its page (Prepare, Understand, Reconstruct, Publish: `GUIDED_WORKFLOWS` in
 * viewer.ts), job by job, in order.
 *
 * A step's jobs are independent requests. One the server refuses with 401 is a job the caller has no credential for:
 * on an install without strict world auth that is a job sending data off this server, such as Publish's `memory-push`
 * to Companion Memory (`jobNeedsCredential`, server/world/job_request.ts). That refusal is reported, and the jobs after
 * it are still queued, because none of them waits on it. Until this module, Publish stopped at the refused push and
 * never queued its `export-world`, so on an open install the step could not make the Place's `.world.glb` at all.
 * Any other failure still stops the step where it happened, as before.
 *
 * Browser-safe and free of the DOM, so tests/unit/node/guided_workflow.test.ts runs it under Node.
 */
import type { WorldJobType } from '../world/types.ts'

/** A job request the server answered with an error, keeping its status, so a caller can tell a refusal from a fault. */
export class JobRequestRefused extends Error {
  readonly status: number
  /**
   * Whether `message` is the Scan server's own sentence, the `error` of its JSON reply (`serverRefusal`). A proxy in
   * front of a server that is down answers with a page of its own, which is no sentence to show a person.
   */
  readonly serverSaid: boolean

  constructor(status: number, message: string, serverSaid = false) {
    super(message)
    this.name = 'JobRequestRefused'
    this.status = status
    this.serverSaid = serverSaid
  }
}

/** The `error` field of a job route's JSON reply (every job route answers `{ error }`), or null for any other body. */
export function serverRefusal(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as unknown
    if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
      return (parsed as { error: string }).error
    }
  } catch {
    // not JSON
  }
  return null
}

/**
 * The sentence a refused job request carries: the `error` field of the server's JSON reply (`serverRefusal`), else the
 * body as it came, else the status.
 */
export function refusalMessage(status: number, body: string): string {
  return serverRefusal(body) ?? (body.trim() || `HTTP ${status}`)
}

/**
 * The error to throw for a request the server refused, where its message goes on screen: the Scan server's own sentence
 * (`serverRefusal`), else the status alone. The reply as it came would show its braces and quotes. A proxy in front of a
 * server that is down answers with a page of its own.
 */
export async function refusalError(response: Response): Promise<JobRequestRefused> {
  const body = await response.text().catch(() => '')
  const said = serverRefusal(body)
  return new JobRequestRefused(response.status, said ?? `the server answered ${response.status}`, said !== null)
}

export interface GuidedQueueResult {
  /** The jobs the server accepted, in the step's order. */
  queued: WorldJobType[]
  /** The jobs it refused for want of a credential, each with the server's sentence. */
  needsCredential: Array<{ type: WorldJobType; message: string }>
}

/**
 * Queues `types` in order through `queue`. A 401 from one job is collected and the rest still go; any other error
 * stops here and is thrown, with the jobs before it already queued.
 */
export async function queueGuidedJobs(
  types: readonly WorldJobType[],
  queue: (type: WorldJobType) => Promise<void>,
): Promise<GuidedQueueResult> {
  const result: GuidedQueueResult = { queued: [], needsCredential: [] }
  for (const type of types) {
    try {
      await queue(type)
      result.queued.push(type)
    } catch (error) {
      if (error instanceof JobRequestRefused && error.status === 401) {
        result.needsCredential.push({ type, message: error.message })
        continue
      }
      throw error
    }
  }
  return result
}

/** The line under the guided steps once a step has been queued, or null when every job went. */
export function guidedStatusLine(result: GuidedQueueResult): string | null {
  if (result.needsCredential.length === 0) return null
  const sent = result.queued.length > 0 ? `Queued ${result.queued.join(', ')}. ` : 'Nothing was queued. '
  // The server's sentence names the job first (credentialRequiredMessage); one that does not gets the name put before it.
  return sent + result.needsCredential
    .map(({ type, message }) => `Not queued: ${message.startsWith(type) ? message : `${type}: ${message}`}`)
    .join(' ')
}
