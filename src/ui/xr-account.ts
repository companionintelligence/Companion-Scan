/** A browser can sign in before immersive mode, even if no XR runtime or camera is exposed. */
import { browserPairOptions } from './browser-pair.ts'
import { browserPairButton } from './browser-pair-dialog.ts'

async function mount(): Promise<boolean> {
  const host = document.getElementById('xr-account')
  if (!host) return false
  const options = await browserPairOptions()
  if (!options) return false
  host.replaceChildren(browserPairButton(options))
  host.hidden = false
  return true
}

// WebXR waits before its automatic handoff. Guests and signed-in users go straight through.
export const offersSignIn = mount()
