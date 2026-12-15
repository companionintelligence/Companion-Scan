/**
 * Whether the phone lets this page use the camera now, read without asking for it: an app's page from its ScanAR plugin
 * (Capacitor's checkPermissions) and a browser's from the Permissions API. A phone or a browser that can't say counts as
 * no, so nothing starts on a guess. It is how the page that says the camera is refused knows it was turned on in
 * Settings (A32, src/ui/fp/cant-start.ts).
 */
import { scanARPlugin, type ScanARPlugin } from './native-bridge.ts'

export async function cameraAllowed(
  plugin: Pick<ScanARPlugin, 'checkPermissions'> | null = scanARPlugin(),
  permissions: Pick<Permissions, 'query'> | undefined = globalThis.navigator?.permissions,
): Promise<boolean> {
  try {
    if (plugin?.checkPermissions) return (await plugin.checkPermissions()).camera === 'granted'
    return (await permissions?.query({ name: 'camera' as PermissionName }))?.state === 'granted'
  } catch {
    return false
  }
}
