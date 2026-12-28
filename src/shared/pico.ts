import { isAndroidShell } from './api-base.ts'

/** A headset hint for camera setup and recovery. The WebXR probes decide whether to try a session. */
export function isPicoHeadset(ua: string): boolean {
  return /\bPICO(?:\b|\d|Browser|Neo)/i.test(ua)
}

/** The Android WebXR-only APK can report a plain Android WebView UA, even on PICO 4 Ultra.
 * A phone visiting ?ar=webxr has neither this build marker nor this combination of shell and runtime.
 */
export function isHeadsetBundle(doc: Document = globalThis.document): boolean {
  return isAndroidShell() && doc?.querySelector?.('meta[name="scan-ar-runtime"]')?.getAttribute('content') === 'webxr'
}

/** The headset can grant an immersive XR image without exposing a regular Android camera.
 * Do not infer phone capture support from a permission grant or the presence of getUserMedia.
 */
export function headsetImportsOnly(doc: Document = globalThis.document): boolean {
  const ua = doc?.defaultView?.navigator?.userAgent ?? globalThis.navigator?.userAgent ?? ''
  return isPicoHeadset(ua) || isHeadsetBundle(doc)
}
