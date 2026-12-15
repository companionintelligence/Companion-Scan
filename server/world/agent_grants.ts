import { createHash, randomUUID } from 'node:crypto'
import type { WorldMember, WorldProject } from '../../src/world/types.ts'
import { isActiveMember } from './world_members.ts'

export type AgentScope = 'facts' | 'spatial'
export function scopedToken(token: string): AgentScope | null {
  if (token.startsWith('viewer-facts-')) return 'facts'
  if (token.startsWith('viewer-spatial-')) return 'spatial'
  return null
}

function digest(token: string): string {
  return 'sha256-' + createHash('sha256').update(token).digest('hex')
}

/** A one-time secret. Neither it nor the stored digest works as an editor or photo credential. */
export function issueGrant(member: WorldMember, scope: AgentScope): string {
  const token = 'viewer-' + scope + '-' + randomUUID()
  member.agentScope = scope
  member.token = digest(token)
  return token
}

export function findGrant(world: WorldProject, tokens: readonly string[], now = Date.now()): WorldMember | null {
  for (const token of tokens) {
    const scope = scopedToken(token)
    if (!scope || token.length > 70) continue
    const hash = digest(token)
    const match = world.members.find(m => m.agentScope === scope && m.role === 'viewer' && m.token === hash &&
      !!m.expiresAt && isActiveMember(m, now))
    if (match) return match
  }
  return null
}
