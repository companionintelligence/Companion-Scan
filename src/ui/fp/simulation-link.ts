import { h, iconEl } from './dom.ts'

/** The link's words. The startup word budget reads them too (tests/support/startup-budget.ts). */
export const SIMULATION_LINK_LABEL = 'Try a simulated room'

/** Open a fresh page so starting the practice environment never requests camera permissions. */
export function simulationLink(doc: Document, id: 'onboard-simulation' | 'first-room-simulation' | 'start-simulation' | 'cant-start-simulation'): HTMLAnchorElement {
  return h(doc, 'a', 'fp-simulation-link', { id, href: '?simulation=1' }, [
    iconEl(doc, 'rotate-3d', 20),
    SIMULATION_LINK_LABEL,
  ])
}
