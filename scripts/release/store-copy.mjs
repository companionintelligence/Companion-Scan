#!/usr/bin/env node
// Offline review only. Each text file is a single field, with no Markdown or final newline.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, androidVersionCode, appVersions, versionProblems } from '../native/check-versions.mjs'

const json = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
const { name, description } = json('public/manifest.json')
export const drafts = {
  ...json('docs/release/store-copy.json'),
  browser: { appName: name, description },
}

// Conservative UTF-8 byte budgets for the English handoff. Check each destination separately.
const common = { appName: 30, description: 4000, releaseNotes: 500 }
const standard = { ...common, shortDescription: 80 }
const channels = {
  apple_app_store: { ...common, subtitle: 30, promotionalText: 170, keywords: 100 },
  google_play: standard,
  pico: standard,
  meta_horizon: standard,
  microsoft_store_and_desktop: standard,
  browser: { appName: 30, description: 160 },
}

export function reviewFields(listings) {
  assert.deepEqual(Object.keys(listings).sort(), Object.keys(channels).sort(), 'Unexpected listing set')
  const checks = []
  for (const [channel, limits] of Object.entries(channels)) {
    const fields = listings[channel]
    assert.deepEqual(Object.keys(fields).sort(), Object.keys(limits).sort(), 'Unexpected fields in ' + channel)
    for (const [field, budget] of Object.entries(limits)) {
      const text = fields[field]
      const path = channel + '/' + field + '.txt'
      assert(typeof text === 'string' && text.trim() && text.trim() === text, path)
      assert.doesNotMatch(text, /@|https?:\/\/|demo-[12]|\.ts\.net|localhost|\b(?:password|draft)\b|\r|\t/i, path)
      if (!['description', 'releaseNotes'].includes(field)) assert.doesNotMatch(text, /\n/, path)
      const bytes = Buffer.byteLength(text)
      assert(bytes <= budget, path + ' exceeds the review budget')
      checks.push({ channel, field, path, bytes, budget })
    }
    assert.match(fields.description, /Companion-hosted or self-hosted/i, channel)
  }
  return checks
}

export function exportDrafts(directory) {
  assert.deepEqual(versionProblems(), [])
  const checks = reviewFields(drafts)
  const receipt = {
    status: 'draft',
    version: Object.values(appVersions())[0],
    build: androidVersionCode(),
    locale: 'en-US',
    budgets: 'Internal UTF-8 byte limits. Verify against the destination before use.',
    holds: { meta_horizon: '18+ audience required. Keep private.' },
    checks,
  }
  // Never replace an existing handoff, even if its version number matches.
  mkdirSync(directory)
  for (const key of Object.keys(drafts)) mkdirSync(join(directory, key))
  for (const { channel, field, path } of checks) {
    writeFileSync(join(directory, path), drafts[channel][field], { flag: 'wx' })
  }
  for (const [key, data] of Object.entries({ drafts, receipt })) {
    writeFileSync(join(directory, key + '.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  }
  return receipt
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [flag, output, ...extra] = process.argv.slice(2)
  if (flag === '--check' && process.argv.length === 3) {
    console.log('Draft listing fields checked', reviewFields(drafts).length)
  } else if (flag === '--export' && output && !extra.length) {
    console.log('Draft listing fields exported', exportDrafts(output).checks.length)
  } else {
    throw new Error('Use --check or --export path/to/new-directory')
  }
}
