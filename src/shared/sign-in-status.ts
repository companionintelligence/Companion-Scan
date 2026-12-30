/**
 * Whether the Scan server has sign-in on, as every Scan server answers it: `GET /authenticate/status`, `{ enabled }`.
 *
 * With sign-in off nothing hands out a Place's owner link. Share gives a caller only the links at or below its own role,
 * which on an open install is an editor's (server/world/world_access.ts). So a page that would send someone to the
 * owner for an owner's action says that action needs sign-in instead. Null when the server gave no such answer: the
 * page then keeps the words it uses without knowing.
 */
import { apiCredentials, apiUrl } from './api-base.ts'

export async function serverSignInOn(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<boolean | null> {
  try {
    const response = await fetchFn(apiUrl('/authenticate/status'), { credentials: apiCredentials() })
    const reply = response.ok ? await response.json().catch(() => null) as { enabled?: unknown } | null : null
    return typeof reply?.enabled === 'boolean' ? reply.enabled : null
  } catch {
    return null
  }
}
