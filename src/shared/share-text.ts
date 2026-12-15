/**
 * The phone's share sheet, for text: Capacitor's Share plugin in the app, where the WebView has no `navigator.share`,
 * and the browser's own elsewhere. `unavailable` where there is neither (a desktop browser), for the caller to copy the
 * text instead.
 */
export interface SharedText {
  title: string
  text: string
}

/** `closed`: the person left the share sheet without choosing. */
export type ShareOutcome = 'shared' | 'closed' | 'unavailable'

/** The part of @capacitor/share's plugin this module calls. A web page has none of it. */
interface NativeShare {
  share(options: { title: string, text: string, dialogTitle: string }): Promise<unknown>
}

export interface ShareEnv {
  plugin?: NativeShare | undefined
  share?: ((data: { title: string, text: string }) => Promise<void>) | undefined
}

function pageEnv(): ShareEnv {
  const plugin = (globalThis as { Capacitor?: { Plugins?: { Share?: NativeShare } } }).Capacitor?.Plugins?.Share
  const page = globalThis.navigator as Navigator | undefined
  return { plugin, share: typeof page?.share === 'function' ? (data) => page.share(data) : undefined }
}

export async function shareText(shared: SharedText, env: ShareEnv = pageEnv()): Promise<ShareOutcome> {
  const { title, text } = shared
  try {
    if (env.plugin) {
      await env.plugin.share({ title, text, dialogTitle: title })
      return 'shared'
    }
    if (!env.share) return 'unavailable'
    await env.share({ title, text })
    return 'shared'
  } catch (error) {
    // Left without choosing: the plugin says "Share canceled", a browser throws AbortError.
    if (error instanceof Error && (error.name === 'AbortError' || /cancel/i.test(error.message))) return 'closed'
    return 'unavailable'
  }
}
