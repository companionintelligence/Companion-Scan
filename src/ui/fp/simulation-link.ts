import { h, iconEl } from './dom.ts'

/** Open a fresh page so starting the practice environment never requests camera permissions. */
export function simulationLink(doc: Document, id: 'onboard-simulation' | 'first-room-simulation' | 'start-simulation'): HTMLAnchorElement {
  return h(doc, 'a', 'fp-simulation-link', { id, href: '?simulation=1' }, [
    iconEl(doc, 'rotate-3d', 20),
    'Try a simulated room',
  ])
}
