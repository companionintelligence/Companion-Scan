#!/usr/bin/env node
// Export local review copy. No API client or scheduling credentials are involved.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { destination, edits, formats } from '../../video/campaign/plan.mjs'

export const campaign = JSON.parse(readFileSync(new URL('../../docs/release/social.json', import.meta.url), 'utf8'))
const fields = ['status', 'launchDay', 'network', 'time', 'timezone', 'placement', 'video', 'captions',
  'title', 'copy', 'alt', 'link', 'kpi']

export function rows(plan = campaign) {
  assert.equal(plan.status, 'draft')
  assert.equal(plan.timezone, 'America/Los_Angeles')
  assert.equal(plan.destination, 'https://' + destination)
  const seen = new Set()
  const required = new Set(edits.flatMap(({ id }) => formats.map(f => id + '-' + f)))
  const posts = plan.posts.map(p => {
    assert(Number.isInteger(p.day) && p.day >= 0 && p.day < 14)
    assert(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.time))
    assert(/^(Instagram|Facebook|YouTube|TikTok|Threads|LinkedIn|X)$/.test(p.network))
    const slot = [p.day, p.network, p.time].join('-')
    assert(!seen.has(slot), 'Two posts share a slot')
    seen.add(slot)
    const id = p.film + '-' + p.orientation
    const film = plan.films[p.film]
    assert(film && formats.includes(p.orientation) && edits.some(e => e.id === p.film && e.title === film.title))
    required.delete(id)
    const url = new URL(plan.destination)
    url.search = new URLSearchParams({
      utm_source: p.network.toLowerCase(), utm_medium: 'organic_social', utm_campaign: 'scan_024',
      utm_content: id + '-d' + p.day,
    })
    const row = [plan.status, 'D' + p.day, p.network, p.time, plan.timezone, p.placement, id + '.mp4',
      p.film + '.srt', film.title, p.copy, film.alt, url.href, p.kpi]
    for (const value of row) assert(typeof value === 'string' && value.trim() && !/^[=+@-]|[\r\n\t]/.test(value.trim()), 'Unsafe or missing field')
    return Object.fromEntries(fields.map((k, i) => [k, row[i]]))
  })
  assert.equal(required.size, 0, 'A campaign cut is unused')
  return posts
}

export function csv(plan = campaign) {
  const records = [fields, ...rows(plan).map(row => fields.map(k => row[k]))]
  return records.map(record => record.map(s => '"' + s.replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3 || !process.argv[2].endsWith('.csv')) throw new Error('Supply a new .csv review file')
  writeFileSync(process.argv[2], csv(), { flag: 'wx' })
}
