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
import { serverProblemText } from '../ui/fp/problem-copy.ts'
import { cantReach } from '../ui/fp/share-copy.ts'
import { loginAsks } from '../ui/server-setting.ts'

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

/**
 * A job request that never reached the Scan server: it was down, or the network dropped. The editor asks for a job only of
 * the server itself (viewer.ts queueJob sends it marked not to queue), so nothing was sent and nothing waits to be sent.
 * The service worker would otherwise keep it and answer 202, which is no job, then send it only when a page loads again.
 */
export class JobRequestUnsent extends Error {
  /** The jobs of a guided step that the server took before this one did not reach it (queueGuidedJobs). */
  readonly queued: readonly WorldJobType[]
  /** A login in front of the server turned it away, as a Companion Hub's does in an app. */
  readonly signIn: boolean

  constructor(queued: readonly WorldJobType[] = [], signIn = false) {
    super('The job request did not reach the server.')
    this.name = 'JobRequestUnsent'
    this.queued = queued
    this.signIn = signIn
  }
}

/** The server's answer to a job request, or JobRequestUnsent where the request never got to it. */
export async function reached(request: Promise<Response>): Promise<Response> {
  const response = await request.catch(() => null)
  const signIn = await loginAsks(response?.status ?? 0)
  if (response && !signIn) return response
  throw new JobRequestUnsent([], signIn)
}

/** What the editor says of a job request that never reached the server, naming the jobs of its step that did. */
export function unsentLine(server: string, { queued, signIn }: Pick<JobRequestUnsent, 'queued' | 'signIn'>): string {
  const why = signIn ? serverProblemText({ kind: 'sign-in' }, server) : cantReach(server)
  const again = signIn ? 'try again once you have' : "try again once it's back"
  if (queued.length > 0) return `Queued ${queued.join(', ')}. ${why} The rest was not sent, so ${again}.`
  return `${why} Nothing was sent, so ${again}.`
}

/** The line under Send summary when its job was not queued, for the error queueJob threw. */
export function summaryNotQueuedLine(error: unknown, server: string): string {
  if (error instanceof JobRequestUnsent) return unsentLine(server, error)
  const status = error instanceof JobRequestRefused ? error.status : null
  if (status === 401 || status === 403) return 'Sign in or open an editor link to share a summary.'
  // A scan gone since it was selected, or a world with as many jobs waiting as it takes: the server says which. A proxy's
  // 503 page while the server is down is not the server's sentence. It gets the line below.
  if ((status === 404 || status === 503) && error instanceof JobRequestRefused && error.serverSaid) return error.message
  return 'Summary could not be queued. Check that your Scan server supports summaries.'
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
      // The jobs before it did go, which "Nothing was sent" would deny.
      if (error instanceof JobRequestUnsent && result.queued.length > 0) throw new JobRequestUnsent(result.queued, error.signIn)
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
