/** A headset hint for camera setup and recovery. The WebXR probes decide whether to try a session. */
export function isPicoHeadset(ua: string): boolean {
  return /\bPICO(?:\b|\d|Browser|Neo)/i.test(ua)
}
