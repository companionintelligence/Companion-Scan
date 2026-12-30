import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { drafts, exportDrafts, HOSTED_OFFER, reviewFields } from '../../../scripts/release/store-copy.mjs'

const docs = new URL('../../../docs/', import.meta.url)
const read = (name: string) => readFileSync(new URL(name, docs), 'utf8')
const listings: Record<string, Record<string, string>> = JSON.parse(read('release/store-copy.json'))

test('store drafts ask for a self-hosted server and fit the release kit field budgets', () => {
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
    assert.match(listing.description, /\bself-hosted Scan server\b/i, name)
    for (const value of Object.values(listing)) assert.doesNotMatch(value, HOSTED_OFFER, name)
    assert.doesNotMatch(JSON.stringify(listing), /@|https?:\/\/|demo-[12]|\.ts\.net|localhost/i)
  }
})

test('listing drafts separate preview, capture and conditional processing claims', () => {
  // The storefront title and installed app label differ.
  assert.equal(listings.meta_horizon.appName, 'Companion Scan')
  assert.match(read('../meta/app/src/main/AndroidManifest.xml'), /android:label="Scan for Quest"/)
  assert.match(listings.meta_horizon.description, /Start \+ room[\s\S]+Photos only[\s\S]+Stop & save/)
  assert.doesNotMatch(listings.meta_horizon.description, /Add room/i)
  assert.equal(listings.microsoft_store_and_desktop.appName, 'Companion Scan Editor')
  for (const key of ['apple_app_store', 'google_play', 'pico']) {
    assert.equal(listings[key].appName, 'Companion Scan')
  }
  for (const key of ['apple_app_store', 'google_play']) {
    assert.match(listings[key].description, /location is optional/i)
    assert.match(listings[key].releaseNotes, /first minute/i)
    assert.match(listings[key].releaseNotes, /second photo.*depth uncertain/i)
  }
  assert.match(listings.pico.description, /practice room/i)
  // The sample panorama opens Scene, Depth and Mesh. A saved plan is a different flow.
  assert.doesNotMatch(JSON.stringify(listings.pico), /floor[ -]?plan/i)
  assert.match(listings.pico.description, /WebXR[\s\S]+without providing camera images/i)
  assert.match(listings.microsoft_store_and_desktop.description, /when a compatible server.*Gaussian splat/i)
})

test('no listing, page, reply or release note offers a hosted Scan server', () => {
  const review = (channel: string, changes: Record<string, string>) =>
    reviewFields({ ...drafts, [channel]: { ...drafts[channel], ...changes } })
  for (const channel of Object.keys(drafts)) {
    for (const offer of ['Companion-hosted or self-hosted Scan server', 'hosted Scan server', 'Scan server we host', 'managed server']) {
      const description = `Connect to a self-hosted Scan server or a ${offer}.`
      assert.throws(() => review(channel, { description }), /offers a hosted server/, `${channel}: ${offer}`)
    }
    assert.throws(() => review(channel, { description: 'Connect to a Scan server.' }), /must ask for a self-hosted server/, channel)
  }
  assert.throws(() => review('google_play', { releaseNotes: 'Now you can use our Scan server.' }), /offers a hosted server/)
  // The exporter doesn't read these files, so the test does.
  for (const path of ['release/marketing.md', '../.github/native-release-notes.md', '../index.html', '../public/llms.txt']) {
    assert.match(read(path), /\bself-hosted Scan server\b/, path)
    assert.doesNotMatch(read(path), HOSTED_OFFER, path)
  }
})

test('Quest listing checks the tighter long description budget', () => {
  const input = structuredClone(drafts)
  const lead = 'Self-hosted Scan server '
  input.meta_horizon.description = lead.padEnd(1500, 'a')
  reviewFields(input)
  input.meta_horizon.description += 'b'
  assert.throws(() => reviewFields(input), /exceeds the review budget/)
})

test('the Scan Web manifest, previews and structured descriptions agree', () => {
  const html = read('../index.html')
  const { name, description } = JSON.parse(read('../public/manifest.json'))
  assert.deepEqual(drafts.browser, { appName: 'Scan Web', description })
  assert.equal(name, drafts.browser.appName)
  for (const label of ['description', 'og:description', 'twitter:description']) {
    assert.ok(html.includes(`"${label}" content="${description}"`), label)
  }
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1])
  for (const type of ['WebPage', 'WebApplication']) {
    assert.equal(data['@graph'].find((entry: Record<string, string>) => entry['@type'] === type)?.description, description)
  }
  assert.ok(read('../public/llms.txt').includes('> ' + description + '\n'))
})

test('listing checks reject malformed fields, private review notes and multibyte overflow', () => {
  for (const changes of [
    { subtitle: 'é'.repeat(16) }, { subtitle: 'One\nTwo' }, { releaseNotes: ' ' },
    { description: 'A room map' }, { privateNotes: 'only for review' }, { appName: 'draft' },
    { keywords: 'https://example.org' }, { promotionalText: 'Contact review@example.org' },
  ]) {
    assert.throws(() => reviewFields({ ...drafts, apple_app_store: { ...drafts.apple_app_store, ...changes } }))
  }
})

test('Apple keywords have separate term and total byte limits', () => {
  const review = (keywords: string) => reviewFields({
    ...drafts, apple_app_store: { ...drafts.apple_app_store, keywords },
  })
  for (const value of ['tools,AR', 'tools,éé', 'tools,👩‍💻x', 'room,,tags', 'room, room', 'room,ROOM', 'café,cafe\u0301']) {
    assert.throws(() => review(value), /keywords/)
  }
  assert.doesNotThrow(() => review('floor plan,office'))
  assert.doesNotThrow(() => review('é'.repeat(50)))
  assert.throws(() => review('é'.repeat(50) + 'a'), /exceeds the review budget/)
})

test('offline listing handoff preserves exact copy, separates holds and refuses to overwrite', () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-listings-'))
  try {
    const folder = join(root, 'fields')
    const output = (path: string) => readFileSync(join(folder, path), 'utf8')
    const receipt = exportDrafts(folder)
    assert.equal(receipt.status, 'draft')
    assert.match(receipt.holds.meta_horizon, /18\+/)
    assert.deepEqual(JSON.parse(output('receipt.json')), receipt)
    assert.deepEqual(JSON.parse(output('drafts.json')), drafts)
    assert.equal(receipt.checks.length, 24)
    assert.equal(new Set(receipt.checks.map(({ path }) => path)).size, 24)
    for (const { path, channel, field, bytes, budget } of receipt.checks) {
      assert.equal(output(path), drafts[channel][field])
      assert.equal(bytes, Buffer.byteLength(output(path)))
      assert.ok(bytes <= budget)
    }
    assert.throws(() => exportDrafts(folder), { code: 'EEXIST' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('release guides link to existing evidence and illustrations', () => {
  for (const name of ['product/SCAN_A_ROOM.md', 'testing/SCAN_CONTROLS.md', 'partners/amd-evaluation.md', 'release/store-copy.md', 'release/README.md', 'release/notes/README.md']) {
    const doc = new URL(name, docs)
    for (const match of read(name).matchAll(/(?:\]\(|<img src=")([^)"#\s]+)/g)) {
      const target = new URL(match[1]!, doc)
      if (target.protocol === 'file:') assert.ok(statSync(target).isFile(), target.href)
    }
  }
})
