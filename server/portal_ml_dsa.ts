/**
 * portal_ml_dsa.ts — checks a CI-Portal token signed ML-DSA-65 (FIPS 204, in JOSE as RFC 9964), the post-quantum
 * signature the Portal can use instead of Ed25519 (Companion Hub ADR 004, "A post-quantum signature on Portal login
 * tokens").
 *
 * jose 5 knows no ML-DSA, so node:crypto checks the signature (Node 24.7 and later; package.json asks for 26). jose
 * still does the rest: its remote key set fetches and caches the JWKS, and `UnsecuredJWT.decode` applies the claim
 * checks `jwtVerify` applies to a payload whose signature this file has already checked.
 */
import { createPublicKey, type JsonWebKeyInput, verify } from 'node:crypto'
import {
  errors, type JSONWebKeySet, type JWTPayload, type JWTClaimVerificationOptions, jwtVerify, type JWTVerifyGetKey, UnsecuredJWT,
} from 'jose'

/** The JWS `alg` (RFC 9964) of the Portal's post-quantum tokens. */
export const ML_DSA_65 = 'ML-DSA-65'

/** The part of jose's remote key set this reads: the cached keys, and a way to fetch them again. */
export interface MlDsaKeySource {
  jwks(): JSONWebKeySet | undefined
  reload(): Promise<void>
  readonly fresh: boolean
  readonly coolingDown: boolean
}

/** A Portal's published keys: `ed25519` answers jose, `mlDsa` the check in this file. */
export interface PortalKeys {
  ed25519: JWTVerifyGetKey
  mlDsa(): Promise<MlDsaKeySource>
}

/** A token this server refuses for its signature alone, while it takes only ML-DSA-65. */
export class MlDsaRequiredError extends Error {
  constructor() {
    super('it is not signed ML-DSA-65. Sign in again to get one that is. If your CI-Portal has no ML-DSA-65 key, set PORTAL_ML_DSA_REQUIRED=off')
    this.name = 'MlDsaRequiredError'
  }
}

/** The length of an ML-DSA-65 signature, in bytes (FIPS 204, table 2). */
const SIGNATURE_BYTES = 3309
/** Strict base64url, as RFC 7515 requires: no padding, no other alphabet. */
const BASE64URL = /^[A-Za-z0-9_-]+$/
const UNSECURED_HEADER = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')

/** The token's protected header, or null when it has none that can be read. Nothing in it is verified yet. */
function headerOf(token: string): Record<string, unknown> | null {
  const segment = token.split('.', 1)[0] ?? ''
  if (!BASE64URL.test(segment)) return null
  try {
    const header = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as unknown
    return header !== null && typeof header === 'object' && !Array.isArray(header) ? header as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** Whether the token says it is signed ML-DSA-65. */
export function saysMlDsa(token: string): boolean {
  return headerOf(token)?.['alg'] === ML_DSA_65
}

/** A published key, with the member that holds an AKP public key, which jose 5's type lacks. */
type PublishedKey = JSONWebKeySet['keys'][number] & { pub?: unknown }

/** The published ML-DSA-65 keys that may check a token with this `kid`, chosen as jose chooses the others. */
function candidates(keySet: JSONWebKeySet | undefined, kid: string | undefined) {
  return (keySet?.keys ?? []).filter((key: PublishedKey) =>
    key.kty === 'AKP' && key.alg === ML_DSA_65 && typeof key.pub === 'string' &&
    (kid === undefined || key.kid === kid) &&
    (key.use === undefined || key.use === 'sig') &&
    (key.key_ops === undefined || (Array.isArray(key.key_ops) && key.key_ops.includes('verify'))))
}

/**
 * The one key that checks this token. As jose's remote key set does, it fetches a stale set again first, and fetches
 * again for a key id it does not know unless it did so moments ago. More than one match is refused.
 */
async function keyFor(source: MlDsaKeySource, kid: string | undefined) {
  if (!source.fresh || source.jwks() === undefined) await source.reload()
  let found = candidates(source.jwks(), kid)
  if (found.length === 0 && !source.coolingDown) {
    await source.reload()
    found = candidates(source.jwks(), kid)
  }
  if (found.length > 1) throw new errors.JWKSMultipleMatchingKeys()
  if (!found[0]) throw new errors.JWKSNoMatchingKey()
  const { pub } = found[0] as PublishedKey
  // @types/node's key type does not list `pub`; Node reads it (RFC 9964).
  return createPublicKey({ key: { kty: 'AKP', alg: ML_DSA_65, pub }, format: 'jwk' } as JsonWebKeyInput)
}

/** The claims of an ML-DSA-65 token whose signature is the Portal's. Throws a jose error otherwise. */
async function verifyMlDsa(token: string, source: MlDsaKeySource): Promise<JWTPayload> {
  const [head = '', body = '', sig = '', ...rest] = token.split('.')
  const header = headerOf(token)
  if (rest.length > 0 || !header || !BASE64URL.test(body) || !BASE64URL.test(sig)) throw new errors.JWSInvalid('Not a compact JWS')
  if (header['alg'] !== ML_DSA_65) throw new errors.JOSEAlgNotAllowed('"alg" (Algorithm) Header Parameter value not allowed')
  // The Portal sets neither. jose refuses a `crit` it does not know and reads `b64: false` differently, so refusing both
  // keeps this no more permissive than jose.
  if ('crit' in header || 'b64' in header) throw new errors.JWSInvalid('Unsupported JWS header parameter')
  const kid = header['kid']
  if (kid !== undefined && typeof kid !== 'string') throw new errors.JWSInvalid('"kid" must be a string')
  const key = await keyFor(source, kid)
  const signature = Buffer.from(sig, 'base64url')
  // Pure ML-DSA with an empty context, which RFC 9964 asks for and node:crypto uses.
  if (signature.length !== SIGNATURE_BYTES || !verify(null, Buffer.from(`${head}.${body}`, 'ascii'), key, signature)) {
    throw new errors.JWSSignatureVerificationFailed()
  }
  return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as JWTPayload
}

/** The claim checks jose's jwtVerify makes (issuer, audience, expiry, required claims), on claims already authenticated. */
export function checkClaims(claims: JWTPayload, options: JWTClaimVerificationOptions): JWTPayload {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return UnsecuredJWT.decode(`${UNSECURED_HEADER}.${body}.`, options).payload
}

/**
 * The claims of a Portal token: its signature is one of the Portal's published keys, and the claims pass `options`.
 * `requireMlDsa` refuses every other signature, because taking Ed25519 beside ML-DSA-65 protects nothing: whoever can
 * forge Ed25519 just sends an Ed25519 token (ADR 004, decision 4). Throws when the token is not one to take.
 */
export async function verifyPortalToken(
  token: string,
  keys: PortalKeys,
  options: JWTClaimVerificationOptions,
  requireMlDsa: boolean,
): Promise<JWTPayload> {
  if (saysMlDsa(token)) return checkClaims(await verifyMlDsa(token, await keys.mlDsa()), options)
  if (requireMlDsa) throw new MlDsaRequiredError()
  return (await jwtVerify(token, keys.ed25519, options)).payload
}
