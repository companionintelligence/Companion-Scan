/**
 * The app's one HTML escape (FN-086: the Places panel, the map popup and viewer.ts each had a copy; the map plane panel,
 * the QR code's label and the icons use it too).
 *
 * For text and attribute values written into markup with innerHTML, in double or single quotes. A record that did not
 * come from this build is data, not markup, so everything the server returns goes through this before it is written.
 * A value that is not text is written as its text, and null or undefined as nothing: a hand-written Place can name a
 * floor 5, and one such field must not stop the list or the map it is drawn in.
 */
export function escapeHtml(value: unknown): string {
  return (value === null || value === undefined ? '' : String(value))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
