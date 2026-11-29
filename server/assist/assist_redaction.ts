/**
 * What is cut from an assist reply (server/assist/assist_routes.ts) before it leaves the server. The reply is read by
 * an assistant that may be a hosted model, so what a device, a tool or a person wrote into a job or a manifest must
 * not carry credentials, server paths or the owner's host names with it.
 *
 * The reply is built field by field, so member tokens, geo poses, address fields and image URLs are never copied into
 * it. This is the second line: free text (a name, an error, a remediation, a label) can quote any of them. It is a
 * match against the strings and shapes below. It does not find a secret with no recognisable shape, a bare host name,
 * an address the server does not store in that wording, or all of a path whose names contain spaces.
 */
import { isIPv6 } from 'node:net'
import { jsonWithoutServerPaths, redactTokens } from '../wp-a-log.ts'

/** The longest string a reply carries. A runner's log can be megabytes. */
export const ASSIST_TEXT_MAX = 2000

/** A stored address shorter than this is left: cutting it would damage ordinary words. */
const ADDRESS_MIN = 4

/** An IPv6 address, bracketed with a port or not. The match is wider than the address, so `isIPv6` decides. */
const IPV6 = /\[?(?<![\w:.])((?:[0-9a-f]{0,4}:){2,7}(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{0,4})(?:%[\w-]+)?)(?![\w:])(?:\](?::\d+)?)?/gi

const cutIPv6 = (text: string): string => text.replace(IPV6, (whole, address: string) =>
  /[0-9a-f]/i.test(address) && isIPv6(address.split('%')[0]!) ? '[host]' : whole)

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // A world member token, whichever world it opens (createWorldMembers, server/main.ts).
  [/\b(?:owner|editor|commenter|viewer|scanner)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[redacted]'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[url]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  // Base64, told from an ordinary word after "Basic" by a digit, a sign or a capital inside it.
  [/\b([Bb]asic)\s+(?=[A-Za-z0-9+/]*(?:[0-9+/=]|[a-z][A-Z]))[A-Za-z0-9+/]{8,}={0,2}/g, '$1 [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[redacted]'],
  [/\b(?:sk|hf|ghp|gho|ghs|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}/g, '[redacted]'],
  // A setting quoted by name, in either case, as `NAME=value`, `name: value` or a JSON field, the value quoted or not.
  [/((?:token|secret|password|passwd|api[_-]?key)["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;"']+)/gi, '$1[redacted]'],
  // A path after `<`, which the server's path cutter does not start at. A closing tag has one segment and stays.
  [/<(?:\/[^\s'"`/<>)\],;:]+)+\/([^\s'"`/<>)\],;:]+)/g, '<$1'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\b(?:[a-z0-9-]+\.)+(?:ts\.net|local|internal|lan)\b(?::\d+)?/gi, '[host]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, '[host]'],
]

function redactText(text: string, secrets: readonly string[], addresses: readonly RegExp[]): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join('[redacted]')
  for (const address of addresses) out = out.replace(address, '[address]')
  // Before the IPv4 pattern, which would take the tail of a mapped address and leave the rest.
  out = cutIPv6(out)
  // Before the patterns: run after them it would cut `?token=[redacted]` a second time and leave a stray bracket.
  out = redactTokens(out)
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement)
  return out.length > ASSIST_TEXT_MAX ? `${out.slice(0, ASSIST_TEXT_MAX)}…` : out
}

/**
 * A copy of `value` with every string and key cut. `secrets` are strings known to be credentials (the member tokens of
 * the worlds read), removed wherever they stand and whatever their shape. `addresses` are the street addresses the
 * server stores, removed wherever they stand, in any case.
 */
export function redactForAssist<T>(value: T, secrets: readonly string[], addresses: readonly string[] = []): T {
  // Longest first, so a secret that contains another goes whole. A very short value is not a credential, and
  // replacing it would damage ordinary words.
  const known = [...secrets].filter((secret) => secret.length >= 8).sort((a, b) => b.length - a.length)
  const places = addresses.map((address) => address.trim()).filter((address) => address.length >= ADDRESS_MIN)
    .sort((a, b) => b.length - a.length)
    .map((address) => new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'))
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return redactText(item, known, places)
    if (Array.isArray(item)) return item.map(walk)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [redactText(key, known, places), walk(entry)]))
    }
    return item
  }
  // The path cutter leaves a URL whole (the tests hold it to that), so the URL pattern sees all of one.
  return walk(jsonWithoutServerPaths(value).value) as T
}
