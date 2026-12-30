// Each view's name as it reads inside a sentence. Lower-casing the button
// labels turned "3D room" into "3d room" and "NeRF tour" into "nerf tour".
const inSentence = {
  room: '3D room',
  points: 'point cloud',
  fusion: 'fused depth',
  video: 'NeRF tour',
  live: 'live NeRF',
  plan: 'floor plan',
  bounds: 'measurements',
} as const

export type ViewMode = keyof typeof inSentence

export const loadingNotice = (mode: ViewMode) => 'Loading ' + inSentence[mode] + '…'

// When the 3D code itself fails to download, Chromium keeps that failure for
// the rest of the page's life: importing it again, even under a new address,
// fails at once because the chunks it imports stay failed. Only a reload
// fetches it again, so say that instead of pointing at the floor plan alone.
export function sceneFailureNotice(codeLoaded: boolean, localFile: boolean) {
  if (codeLoaded) return '3D could not load. Try the floor plan.'
  return localFile
    ? 'The 3D viewer did not finish downloading. Reload the page and open the file again, or use the floor plan.'
    : 'The 3D viewer did not finish downloading. Reload the page to try again, or use the floor plan.'
}
