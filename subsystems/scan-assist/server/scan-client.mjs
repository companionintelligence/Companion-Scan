// The only way this server talks to a Companion Scan server: GET, to the two assist reads of one Place
// (server/assist/assist_routes.ts), always with that Place's viewer token as a Bearer header.
//
// It never asks for /worlds, /worlds/:slug or /projects/:id/world: with sign-in off those answer without a token, and
// they build a world that does not exist, with new member tokens, on a first read.
import { safeSlug } from '../../../server/scan_id.ts';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const VIEWER_TOKEN = new RegExp(`^viewer-${UUID}$`);
const ANY_MEMBER_TOKEN = new RegExp(`\\b(?:owner|editor|commenter|viewer|scanner)-${UUID}\\b`, 'gi');
const SCHEMA_VERSION = 1;
const TIMEOUT_MS = 20_000;

/**
 * The configuration from the environment, or an Error that says what to set. A credential that is not a viewer member
 * token is refused here, so it is never sent anywhere. No message repeats a value it was given.
 */
export function configFromEnv(env) {
  const url = (env.SCAN_ASSIST_URL ?? '').trim();
  const projectId = (env.SCAN_ASSIST_PROJECT_ID ?? '').trim();
  const token = (env.SCAN_ASSIST_TOKEN ?? '').trim();
  if (!url) throw new Error('Set SCAN_ASSIST_URL to the Scan server, for example http://127.0.0.1:8000.');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('SCAN_ASSIST_URL is not a URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('SCAN_ASSIST_URL must be an http or https address with no user, query or fragment.');
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) {
    throw new Error('Set SCAN_ASSIST_PROJECT_ID to the id of the one Place to read.');
  }
  if (!token) throw new Error('Set SCAN_ASSIST_TOKEN to the viewer token of that Place\'s world. This server sends nothing without one.');
  if (!VIEWER_TOKEN.test(token)) {
    throw new Error('SCAN_ASSIST_TOKEN is not a viewer member token. Owner, editor, commenter and scanner tokens and Companion sessions are refused.');
  }
  return { baseUrl: parsed.href.replace(/\/+$/, ''), projectId, slug: safeSlug(`project-${projectId}`), token };
}

/** Text that is about to be handed to the model, with the configured token and anything shaped like a member token cut. */
export function withoutTokens(text, config) {
  return text.split(config.token).join('[redacted]').replace(ANY_MEMBER_TOKEN, '[redacted]');
}

export function createScanClient(config) {
  async function get(path) {
    let response;
    try {
      response = await fetch(`${config.baseUrl}/worlds/${config.slug}/assist${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json' },
        // A redirect would send the token somewhere that was not configured.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // The cause names the address, which is the owner's and no business of the model's.
      throw new Error('Cannot reach the Scan server at SCAN_ASSIST_URL, or it answered with a redirect.');
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      if (body && typeof body.error === 'string') throw new Error(`The Scan server answered ${response.status}: ${body.error}`);
      if (response.status === 404) {
        throw new Error('The Scan server does not offer assist reads. Its owner turns them on with SCAN_ASSIST=1; an older server has none.');
      }
      throw new Error(`The Scan server answered ${response.status}.`);
    }
    if (!body || body.schemaVersion !== SCHEMA_VERSION) throw new Error('The Scan server answered in a form this server does not read.');
    if (body.place?.projectId !== config.projectId || body.place?.worldSlug !== config.slug) {
      throw new Error('The Scan server answered for another Place than the configured one. Nothing of it is passed on.');
    }
    return body;
  }

  return {
    place: () => get(''),
    scan: (scanId) => get(`/scans/${encodeURIComponent(scanId)}`),
  };
}
