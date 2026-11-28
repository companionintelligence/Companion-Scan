/**
 * What is cut from an assist reply (server/assist/assist_routes.ts) before it leaves the server. The reply is read by
 * an assistant that may be a hosted model, so what a device, a tool or a person wrote into a job or a manifest must
 * not carry credentials, server paths or the owner's host names with it.
 *
 * The reply is built field by field, so member tokens, geo poses, addresses and image URLs are never copied into it.
 * This is the second line: free text (an error, a remediation, a label) can quote any of them. It is a pattern match,
 * and does not find a secret that has no recognisable shape, or a name or street address a person typed.
 */
import { jsonWithoutServerPaths, redactTokens } from '../wp-a-log.ts'

/** The longest string a reply carries. A runner's log can be megabytes. */
export const ASSIST_TEXT_MAX = 2000

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // A world member token, whichever world it opens (createWorldMembers, server/main.ts).
  [/\b(?:owner|editor|commenter|viewer|scanner)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[redacted]'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[url]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[redacted]'],
  [/\b(?:sk|hf|ghp|gho|ghs|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}/g, '[redacted]'],
  // A setting quoted by name, upper case only: a lower-case `?token=` is redactTokens' to cut.
  [/\b((?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|APIKEY))\s*[=:]\s*)[^\s,;"']+/g, '$1[redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\b(?:[a-z0-9-]+\.)+(?:ts\.net|local|internal|lan)\b(?::\d+)?/gi, '[host]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, '[host]'],
]

function redactText(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join('[redacted]')
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement)
  out = redactTokens(out)
  return out.length > ASSIST_TEXT_MAX ? `${out.slice(0, ASSIST_TEXT_MAX)}…` : out
}

/**
 * A copy of `value` with every string and key cut. `secrets` are strings known to be credentials (the member tokens of
 * the worlds read), removed wherever they stand and whatever their shape.
 */
export function redactForAssist<T>(value: T, secrets: readonly string[]): T {
  // Longest first, so a secret that contains another goes whole. A very short value is not a credential, and
  // replacing it would damage ordinary words.
  const known = [...secrets].filter((secret) => secret.length >= 8).sort((a, b) => b.length - a.length)
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return redactText(item, known)
    if (Array.isArray(item)) return item.map(walk)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [redactText(key, known), walk(entry)]))
    }
    return item
  }
  // The path cutter leaves a URL whole (the tests hold it to that), so the URL pattern sees all of one.
  return walk(jsonWithoutServerPaths(value).value) as T
}
