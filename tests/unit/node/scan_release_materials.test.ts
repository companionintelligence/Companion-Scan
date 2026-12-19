import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'

const docs = new URL('../../../docs/', import.meta.url)
const read = (name: string) => readFileSync(new URL(name, docs), 'utf8')
const listings: Record<string, Record<string, string>> = JSON.parse(read('release/store-copy.json'))

test('store drafts include a server choice and fit the release kit field budgets', () => {
  assert.deepEqual(Object.keys(listings).sort(), [
    'apple_app_store', 'google_play', 'meta_horizon', 'microsoft_store_and_desktop', 'pico',
  ])
  // Conservative internal limits for the English release kit, counted in UTF-8 bytes.
  const budgets = { appName: 30, description: 4000, releaseNotes: 500 }
  for (const [name, listing] of Object.entries(listings)) {
    const fields = name === 'apple_app_store'
      ? { ...budgets, subtitle: 30, keywords: 100, promotionalText: 170 }
      : { ...budgets, shortDescription: 80 }
    for (const [key, limit] of Object.entries(fields)) {
      const value = listing[key]
      assert.ok(value?.trim() && Buffer.byteLength(value) <= limit, name + '.' + key)
    }
    assert.match(listing.description, /Companion-hosted or self-hosted/i)
    assert.doesNotMatch(JSON.stringify(listing), /@|https?:\/\/|demo-[12]|\.ts\.net|localhost/i)
  }
})

test('release guides link to existing evidence and illustrations', () => {
  for (const name of ['product/SCAN_A_ROOM.md', 'testing/SCAN_CONTROLS.md', 'partners/amd-evaluation.md', 'release/store-copy.md']) {
    const doc = new URL(name, docs)
    for (const match of read(name).matchAll(/(?:\]\(|<img src=")([^)"#\s]+)/g)) {
      const target = new URL(match[1]!, doc)
      if (target.protocol === 'file:') assert.ok(statSync(target).isFile(), target.href)
    }
  }
})
