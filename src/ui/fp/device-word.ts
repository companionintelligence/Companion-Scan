/**
 * The screens' words are written for a phone. On a tablet they name the tablet: "Hold your phone up" reads "Hold your
 * iPad up". Only words about the device in hand change, so "from another phone" stays as it is.
 */
export type DeviceWord = 'phone' | 'iPad' | 'tablet'

export function deviceWord(doc: Document = globalThis.document): DeviceWord {
  const nav = doc?.defaultView?.navigator ?? globalThis.navigator
  const ua = nav?.userAgent ?? ''
  // Safari and the app's web view on an iPad can both say Macintosh. No Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1)) return 'iPad'
  if (/Android/.test(ua) && !/Mobile/.test(ua)) return 'tablet'
  return 'phone'
}

export function namingDevice(text: string, word: DeviceWord = deviceWord()): string {
  return word === 'phone' ? text : text.replace(/\b(this|your|the|match) phone\b/gi, (_, before: string) => `${before} ${word}`)
}
