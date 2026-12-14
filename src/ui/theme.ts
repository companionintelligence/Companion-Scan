/**
 * Light or dark for the redesign's pages (wave 29, docs/factory/29-footprint-redesign/0001).
 *
 * Pages follow the phone's setting unless the person picked one under Settings > Appearance, kept under THEME_KEY.
 * The answer is written to `html[data-theme]`, which public/styles/app.css reads for `.fp-page`, `.fp-sheet` and
 * `.fp-toast`. The camera and the 3D view (`.fp-stage`) stay dark either way, and so do today's screens, which carry
 * none of those classes.
 *
 * index.html sets the attribute in its head before first paint with a few lines of plain script that make the same
 * choice; this module keeps it in step while the app runs. The two are checked against each other in
 * tests/unit/node/footprint_tokens.test.ts.
 */
import { THEME_KEY } from '../shared/storage-keys.ts'

export type ThemeChoice = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

const LIGHT_QUERY = '(prefers-color-scheme: light)'

/** A stored choice, with anything that isn't one read as `system`. */
export function readThemeChoice(raw: string | null | undefined): ThemeChoice {
  return raw === 'light' || raw === 'dark' ? raw : 'system'
}

/** The theme a choice gives, where `system` follows the phone. */
export function resolveTheme(choice: ThemeChoice, phonePrefersLight: boolean): Theme {
  if (choice === 'system') return phonePrefersLight ? 'light' : 'dark'
  return choice
}

function storedChoice(storage: Pick<Storage, 'getItem'> | undefined): ThemeChoice {
  try {
    return readThemeChoice(storage?.getItem(THEME_KEY))
  } catch {
    return 'system'
  }
}

/**
 * Writes the theme to `html[data-theme]` now, and again whenever the phone's setting changes while the choice is
 * `system`. Returns a function that stops following.
 */
export function followTheme(
  root: HTMLElement = document.documentElement,
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
  media: Pick<typeof globalThis, 'matchMedia'> | undefined = globalThis,
): () => void {
  const query = media?.matchMedia?.(LIGHT_QUERY)
  const apply = () => {
    root.setAttribute('data-theme', resolveTheme(storedChoice(storage), query?.matches ?? false))
  }
  apply()
  query?.addEventListener?.('change', apply)
  return () => query?.removeEventListener?.('change', apply)
}

/** Saves an Appearance choice and applies it at once. */
export function saveThemeChoice(
  choice: ThemeChoice,
  root: HTMLElement = document.documentElement,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = globalThis.localStorage,
  media: Pick<typeof globalThis, 'matchMedia'> | undefined = globalThis,
): void {
  try {
    if (choice === 'system') storage?.removeItem(THEME_KEY)
    else storage?.setItem(THEME_KEY, choice)
  } catch {
    // A refused write keeps the choice for this run only.
  }
  const prefersLight = media?.matchMedia?.(LIGHT_QUERY).matches ?? false
  root.setAttribute('data-theme', resolveTheme(choice, prefersLight))
}
