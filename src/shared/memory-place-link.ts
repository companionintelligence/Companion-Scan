import { isDesktopShell } from './api-base.ts'
import { lookUpApps, rankApps, MEMORY_APP_SLUG } from './portal-device-sign-in.ts'
import { portalTransport } from './portal-http.ts'
import { loadPortalSession, portalSession } from './portal-session.ts'

// Use the device addressed by Portal. Memory authenticates the browser itself.
export async function memoryPlaceLink(space: string) {
  await loadPortalSession()
  const session = portalSession()
  if (!session?.device) return null
  const apps = await lookUpApps(session.portal, session.accessToken, MEMORY_APP_SLUG, portalTransport())
  const [app] = rankApps(apps ?? [], session.device, { desktop: isDesktopShell(), portal: session.portal })
  if (!app || portalSession()?.device !== session.device) return null
  return app.origin + '/spaces?place=' + encodeURIComponent(space)
}
