/**
 * How long a tag's texts may be, wherever a tag is made or edited (TAM-11): the phone's add-tag sheet and edit form, the
 * scene store, the editor's panels, the patch route and the Memory push. One module, so a label the server accepts is one
 * every client can hold.
 *
 * Each limit is the strictest a client already had: the phone's add-tag sheet and the Quest's TagBook cut a label at 80
 * characters, and the Quest caps a description at 500, as the patch route did. The editor's category input held 80. No
 * client capped notes, and the patch route's tests keep a 5,000-character note working (tests/unit/server/
 * patch_routes.test.ts), so notes get 10,000: a page of text, which still keeps a pasted document out of the world file.
 *
 * Node-API-free (ADR 0002): the browser and the server import it.
 */

/** A tag's label: a short name, the 80 characters a fact's short text is held to too (src/shared/object-facts.ts). */
export const MAX_LABEL_CHARS = 80

/** A tag's category, as the editor's category input and the `category` fact hold it. */
export const MAX_CATEGORY_CHARS = 80

/** A tag's description: what it is, in a sentence or two (the Quest's TagBook, the editor's details form). */
export const MAX_DESCRIPTION_CHARS = 500

/** A tag's notes, in the editor. */
export const MAX_NOTES_CHARS = 10_000

/** White space squeezed to single spaces and trimmed: how a label is compared and stored. */
export function squeezeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** A label as stored: squeezed, at most MAX_LABEL_CHARS. Null for one with no text. */
export function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const label = squeezeText(raw)
  if (label === '') return null
  return label.length > MAX_LABEL_CHARS ? label.slice(0, MAX_LABEL_CHARS).trim() : label
}

/** `text` cut to `max` characters, for a reader that shows or forwards what an older client stored without a limit. */
export function capText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max).trimEnd() : text
}

/**
 * The problem with one text field of an edit, or null: too long once trimmed. Only a string is checked here; a missing
 * value or a `null` (a clear) is for the caller.
 */
export function textLimitProblem(name: string, value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  return value.trim().length > max ? `${name} must be at most ${max} characters` : null
}
