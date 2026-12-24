/**
 * The credit for the OpenStreetMap data a scan's street address comes from (wave 32, ticket 0001).
 *
 * The phone's address lookup asks OpenStreetMap's own geocoder. From wave 32 the Scan server asks OpenCage, whose
 * answers are OpenStreetMap data too. The data is under the Open Database License. The OpenStreetMap Foundation's
 * Attribution Guidelines ask an app that shows geocoding results to credit OpenStreetMap "in the vicinity of the produced
 * work or in a location where customarily attribution would be expected", with a link that makes the licence clear. So
 * the credit sits under an address wherever one is shown (the map popups, the downloaded summary) and in Legal notices.
 * OpenCage asks for no credit of its own: "There is no need to attribute us, it's not our data" (its FAQ).
 */

/** The words and the link, as the guidelines give them. */
export const OSM_CREDIT = {
  text: '© OpenStreetMap contributors',
  href: 'https://www.openstreetmap.org/copyright',
} as const

/** The credit as a link, for a popup built as DOM. */
export function osmCreditElement(doc: Document, className: string): HTMLElement {
  const line = doc.createElement('div')
  line.className = className
  const link = doc.createElement('a')
  link.href = OSM_CREDIT.href
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = OSM_CREDIT.text
  line.append(link)
  return line
}

/** The same, as markup for a popup built as HTML. Both strings are this module's own, so nothing needs escaping. */
export function osmCreditHtml(className: string): string {
  return `<div class="${className}"><a href="${OSM_CREDIT.href}" target="_blank" rel="noopener noreferrer">${OSM_CREDIT.text}</a></div>`
}

/** The line a Markdown document puts under an address. */
export function osmCreditMarkdown(): string {
  return `Address data [${OSM_CREDIT.text}](${OSM_CREDIT.href}), under the Open Database License.`
}
