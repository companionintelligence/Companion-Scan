/**
 * The editor's LAS downloads (src/viewer/point-cloud-las-links.ts): the URL of each, which are offered for a scan, and
 * that the section viewer.html gives them is the LingBot-Map one, where the point clouds are.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import * as fs from 'node:fs/promises'
import { test } from 'node:test'

import {
  type LasElements,
  pointCloudLasUrl,
  showPointCloudLasLinks,
} from '../../../src/viewer/point-cloud-las-links.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

const scan = (over: Partial<ScanManifest> = {}) =>
  ({ scanId: 'scan-a', name: 'Kitchen', filename: '1700000000000_kitchen #2.glb', pointCount: 1200, ...over }) as ScanManifest

function link() {
  const attributes: Record<string, string> = {}
  return {
    hidden: true as boolean | string,
    attributes,
    setAttribute: (name: string, value: string) => { attributes[name] = value },
    removeAttribute: (name: string) => { delete attributes[name] },
  }
}

function elements() {
  return { lingbot: link(), live: link(), note: { hidden: true as boolean | string } } satisfies LasElements
}

const withToken = (url: string) => `${url}&token=t`

test('each download asks the gated route for its scan\'s file, and which cloud', () => {
  assertEquals(
    pointCloudLasUrl(scan(), 'lingbot-map'),
    '/scans/1700000000000_kitchen%20%232.glb/point-cloud.las?source=lingbot-map',
  )
  assertEquals(pointCloudLasUrl(scan(), 'live'), '/scans/1700000000000_kitchen%20%232.glb/point-cloud.las?source=live')
})

test('a scan is offered the clouds it has, and what was offered for the last scan does not stay behind', () => {
  const els = elements()
  showPointCloudLasLinks(els, scan(), 5000, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [false, false, false])
  assertEquals(els.lingbot.attributes['href'], `${pointCloudLasUrl(scan(), 'lingbot-map')}&token=t`)
  assertEquals(els.live.attributes['href'], `${pointCloudLasUrl(scan(), 'live')}&token=t`)

  // No reconstruction loaded yet: only the live cloud.
  showPointCloudLasLinks(els, scan(), 0, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [true, false, false])
  assertEquals(els.lingbot.attributes['href'], undefined)

  // A video ingest has no cloud from the scanner.
  showPointCloudLasLinks(els, scan({ pointCount: null }), 10, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [false, true, false])
  assertEquals(els.live.attributes['href'], undefined)

  showPointCloudLasLinks(els, scan({ pointCount: 0 }), 0, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [true, true, true])

  showPointCloudLasLinks(els, null, 10, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [true, true, true])
})

test('a page the scan routes refused is offered neither file nor a link to one', () => {
  // A Can look link's visitor with sign-in on: /scans answers 401, so its scans load through the Place. The LAS files
  // come only from /scans, so a link would get "Sign in with your Companion Account to use this Scan." instead.
  const els = elements()
  showPointCloudLasLinks(els, scan(), 5000, withToken, false)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [false, false, false])
  showPointCloudLasLinks(els, scan(), 5000, withToken, true)
  assertEquals([els.lingbot.hidden, els.live.hidden, els.note.hidden], [true, true, true])
  assertEquals([els.lingbot.attributes['href'], els.live.attributes['href']], [undefined, undefined])
})

test('the downloads are with the scan\'s other files, hidden until viewer.ts offers them', async () => {
  const html = await fs.readFile(new URL('../../../viewer.html', import.meta.url), 'utf8')
  const start = html.indexOf('id="scan-download"')
  const section = html.slice(start, html.indexOf('</details>', start))
  for (const id of ['lingbot-map-download-las', 'live-cloud-download-las', 'point-cloud-las-note']) {
    assertStringIncludes(section, `id="${id}"`)
    assert(new RegExp(`id="${id}"[^>]*\\shidden`).test(section), `${id} starts hidden`)
  }
  assertStringIncludes(section, 'estimated, not surveyed')
})
