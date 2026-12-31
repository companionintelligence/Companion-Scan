/**
 * "Photo-real on this iPhone": the row under Home's Ways to scan (src/ui/fp/home.ts), in the iOS app only. It opens
 * the native splat solve (ScanAR.openSplatSolve, mobile/ios/SplatKit): guided capture, then training on the phone. When that
 * closes with a splat, the editor shows it (/viewer.html?solvedSplat=<id>, src/viewer/solved-splat.ts). Nothing is
 * uploaded: this path needs no Scan server.
 */
import { probeNativeAR, scanARPlugin, type ScanARPlugin } from './native-bridge.ts'
import { isAndroidShell, isCapacitorShell } from '../shared/api-base.ts'
import { leavePage } from '../shared/portal-session.ts'
import { solvedSplatPage } from '../viewer/solved-splat.ts'

export const SPLAT_CARD_ID = 'start-splat-card'
export const SPLAT_NOTE_ID = 'start-splat-note'

export interface SplatCardOptions {
  doc?: Pick<Document, 'getElementById'>
  plugin?: ScanARPlugin | null
  /** True in the iOS app: the one build whose native layer has the splat solve. */
  iosShell?: boolean
  navigate?: (url: string) => void
}

/**
 * Shows the row when this phone can solve splats, and wires it. Answers whether it did. Never throws: without the
 * row, Home is as it is in every other build.
 */
export async function mountSplatSolveCard(options: SplatCardOptions = {}): Promise<boolean> {
  const doc = options.doc ?? document
  const iosShell = options.iosShell ?? (isCapacitorShell() && !isAndroidShell())
  const plugin = options.plugin === undefined ? scanARPlugin() : options.plugin
  const card = doc.getElementById(SPLAT_CARD_ID) as HTMLButtonElement | null
  if (!iosShell || !card || !plugin?.openSplatSolve) return false
  const capabilities = await probeNativeAR(plugin)
  if (capabilities?.splatSolve !== true) return false

  const navigate = options.navigate ?? ((url: string) => leavePage(() => location.assign(url)))
  const note = (text: string): void => {
    const line = doc.getElementById(SPLAT_NOTE_ID)
    if (!line) return
    line.textContent = text
    line.hidden = text === ''
  }
  try {
    // Kept by the native layer until a listener takes it: a splat finished while the page was gone still opens.
    await plugin.addListener('splatSolveClosed', ({ splatId }) => {
      if (splatId) navigate(solvedSplatPage(splatId))
    })
  } catch (error) {
    console.warn('[splat-solve] no splatSolveClosed listener:', error)
  }
  card.addEventListener('click', () => {
    card.disabled = true
    note('')
    Promise.resolve(plugin.openSplatSolve?.())
      .catch((error: unknown) => note(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        card.disabled = false
      })
  })
  card.hidden = false
  return true
}
