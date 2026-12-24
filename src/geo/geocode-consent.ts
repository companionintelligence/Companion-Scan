/**
 * The address question (wave 14, ticket 0004; F-08; wave 32, ticket 0003). A scan's street address is looked up by the
 * Scan server after upload (server/gis/scan_address.ts): from its Place, from a scan beside it, or with one lookup of
 * its position rounded to about 11 m, at OpenCage, through the Hub and Companion Portal or with the server's own key.
 * The phone looks nothing up. It asks the person once whether the server may and sends the answer with each scan
 * (`geoAddressLookup` in the sidecar). Until wave 32 the phone asked OpenStreetMap's Nominatim itself, with the position
 * to six decimals.
 *
 * The question names where the position would go, which the server's capability report says (`addressLookup`,
 * src/shared/server-capabilities.ts). A server with no lookup is asked nothing about it, so the card does not show. One
 * answer for one route, kept in localStorage (GEOCODE_CONSENT_KEY, through ./consent.ts) in the basemap's pattern
 * (./basemap-layer.ts): a route that changes is asked about again. So is a device whose answer was for Nominatim.
 *
 * No answer means the scan goes without `geoAddressLookup`, which the server reads as a no. A no is kept and never asked
 * again on this device; the scan keeps its coordinates and has no address. Blocked storage (a private window) cannot
 * keep an answer, so the tracker holds it for the page.
 *
 * The question is a small card this module draws itself, as the basemap draws its status box: the pages that start a
 * GeoTracker (src/main.ts) are another session's files. It sits fixed at the top of the window above every layer the
 * scanner draws (their highest is the basemap's 900), so it shows over the start screen as well as over the AR view. The
 * top, because the bottom is where the scanner's own controls are: the Scan cards, the capture button, the calibration
 * card, the re-anchor banner and the drift check. Needs a device run: that the card is readable and reachable there has
 * not been seen on a phone.
 */
import type { AddressLookup } from '../shared/server-capabilities.ts'
import { GEOCODE_CONSENT_KEY } from '../shared/storage-keys.ts'
import { browserConsentStorage, readConsent, writeConsent, type ConsentStorage } from './consent.ts'

export type { AddressLookup }

/** OpenCage's API host, which a server with its own key asks directly. */
export const OPENCAGE_HOST = 'api.opencagedata.com'

/**
 * The name an answer is kept under: the provider and the route. A yes to the Hub's route, through Companion's cloud, is
 * not a yes to a server that asks OpenCage directly. Neither is a yes given to Nominatim before wave 32.
 */
export function addressLookupHost(lookup: AddressLookup): string {
  return lookup.via === 'companion-hub' ? `${OPENCAGE_HOST} via Companion Hub` : OPENCAGE_HOST
}

/** The card's element id, so a second ask on the same page finds the card that is already up. */
export const GEOCODE_CONSENT_CARD_ID = 'geocode-consent'

/** The words on the card. Its question, what the yes sends and to whom, and what a no keeps. */
export const GEOCODE_CONSENT_TITLE = 'Look up the street address?'
export function geocodeConsentText(lookup: AddressLookup): string {
  const where = lookup.via === 'companion-hub'
    ? 'to OpenCage\'s address lookup through Companion\'s cloud'
    : `to OpenCage's address lookup (${OPENCAGE_HOST})`
  return `To name the street, your Scan server sends your position, rounded to about 11 m, ${where}. Without it, the scan keeps its coordinates and has no address.`
}
export const GEOCODE_CONSENT_YES = 'Look it up'
export const GEOCODE_CONSENT_NO = 'No address'
export const GEOCODE_CONSENT_NOTE = 'Asked once on this device.'

/** What GeoTracker asks before a scan may go with a yes. */
export interface GeocodeConsent {
  /** This device's answer for the lookup's route: true for a yes, false for a no, null when it has not been asked. */
  answer(lookup: AddressLookup): boolean | null
  /** Asks the person, saves the answer, and resolves with it. */
  ask(lookup: AddressLookup): Promise<boolean>
}

/** This device's saved answer for `host` ({@link addressLookupHost}), or null when there is none for that host. */
export function savedGeocodeAnswer(storage: ConsentStorage | null, host: string): boolean | null {
  const answer = readConsent(storage, GEOCODE_CONSENT_KEY)
  return answer && answer.host === host ? answer.allowed : null
}

/** Saves an answer for `host`. A page that offers to change one (a setting) writes it through here. */
export function saveGeocodeAnswer(storage: ConsentStorage | null, host: string, allowed: boolean): void {
  writeConsent(storage, GEOCODE_CONSENT_KEY, { host, allowed })
}

/** The part of a document the card needs. */
export interface CardDocument {
  getElementById(id: string): unknown
  createElement(tag: string): HTMLElement
  body: { appendChild(node: HTMLElement): unknown } | null
}

/**
 * Shows the card on `doc` and resolves with the person's answer, removing the card. Resolves false at once where there
 * is no page to ask on. Requests for the same route share one card. A different route needs its own answer.
 */
export function askOnPage(doc: CardDocument | null | undefined, lookup: AddressLookup): Promise<boolean> {
  if (!doc?.body) return Promise.resolve(false)
  const pending = pendingAsks.get(doc)
  const host = addressLookupHost(lookup)
  if (pending) {
    if (pending.host === host) return pending.answer
    return pending.answer.then(() => askOnPage(doc, lookup))
  }
  const asked = new Promise<boolean>((resolve) => {
    const card = doc.createElement('div')
    card.id = GEOCODE_CONSENT_CARD_ID
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-labelledby', `${GEOCODE_CONSENT_CARD_ID}-title`)
    card.className = 'geo-consent-card'
    const title = doc.createElement('div')
    title.id = `${GEOCODE_CONSENT_CARD_ID}-title`
    title.className = 'geo-consent-title'
    title.textContent = GEOCODE_CONSENT_TITLE
    const text = doc.createElement('div')
    text.textContent = geocodeConsentText(lookup)
    const note = doc.createElement('div')
    note.className = 'geo-consent-note'
    note.textContent = GEOCODE_CONSENT_NOTE
    const choose = (allowed: boolean): void => {
      card.remove()
      pendingAsks.delete(doc)
      resolve(allowed)
    }
    const yes = doc.createElement('button')
    yes.setAttribute('type', 'button')
    yes.className = 'geo-consent-btn'
    yes.textContent = GEOCODE_CONSENT_YES
    yes.addEventListener('click', () => choose(true))
    const no = doc.createElement('button')
    no.setAttribute('type', 'button')
    no.className = 'geo-consent-btn'
    no.textContent = GEOCODE_CONSENT_NO
    no.addEventListener('click', () => choose(false))
    card.append(title, text, yes, no, note)
    doc.body!.appendChild(card)
  })
  pendingAsks.set(doc, { host, answer: asked })
  return asked
}

const pendingAsks = new WeakMap<object, { host: string; answer: Promise<boolean> }>()

/** The page's own: localStorage for the answer and a card on this document for the question. */
export function pageGeocodeConsent(
  deps: { storage?: ConsentStorage | null; document?: CardDocument | null } = {},
): GeocodeConsent {
  const storage = deps.storage !== undefined ? deps.storage : browserConsentStorage()
  const doc = deps.document !== undefined ? deps.document : (globalThis as { document?: CardDocument }).document ?? null
  return {
    answer: (lookup) => savedGeocodeAnswer(storage, addressLookupHost(lookup)),
    ask: async (lookup) => {
      const allowed = await askOnPage(doc, lookup)
      // No page to ask on is no answer, not a no: nothing is saved, and a page that can ask will.
      if (doc?.body) saveGeocodeAnswer(storage, addressLookupHost(lookup), allowed)
      return allowed
    },
  }
}
