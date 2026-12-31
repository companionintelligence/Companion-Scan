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
  meta_horizon: { ...standard, description: 1500 },
  microsoft_store_and_desktop: standard,
  browser: { appName: 30, description: 160 },
}

// No Scan server is hosted for customers. scan.ci.computer is a static page with nothing behind it
// (docs/operations/DEPLOY.md). So "self-hosted" is the only hosting word a listing may use.
export const HOSTED_OFFER = /(?<!\bself-)\bhost(?:s|ed|ing)?\b|\b(?:our|managed|cloud) (?:Scan )?servers?\b/i

// What no store field may hold: an address, a test host, a password or the word draft, a tab or a carriage return.
// scripts/release/release-plan.mjs holds a release's Play and App Store text to the same rule.
export const PRIVATE_TEXT = /@|https?:\/\/|demo-[12]|\.ts\.net|localhost|\b(?:password|draft)\b|\r|\t/i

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
      assert.doesNotMatch(text, PRIVATE_TEXT, path)
      assert.doesNotMatch(text, HOSTED_OFFER, path + ' offers a hosted server')
      if (!['description', 'releaseNotes'].includes(field)) assert.doesNotMatch(text, /\n/, path)
      if (channel === 'apple_app_store' && field === 'keywords') {
        // Apple requires each keyword to exceed two characters. Count graphemes,
        // separately from the 100-byte budget for the entire comma-separated field.
        const seen = new Set()
        const units = new Intl.Segmenter('en', { granularity: 'grapheme' })
        for (const term of text.split(',')) {
          const word = term.trim().normalize('NFC')
          const key = word.toLowerCase()
          assert(key && term === term.trim() && [...units.segment(word)].length >= 3, path + ' needs terms of at least 3 characters without padding')
          assert(!seen.has(key), path + ' contains a repeated keyword')
          seen.add(key)
        }
      }
      const bytes = Buffer.byteLength(text)
      assert(bytes <= budget, path + ' exceeds the review budget')
      checks.push({ channel, field, path, bytes, budget })
    }
    assert.match(fields.description, /\bself-hosted Scan server\b/i, channel + ' must ask for a self-hosted server')
  }
  return checks
}

/** Stores an app must not go to yet. release.yml leaves the Quest app out of a release while Meta Horizon is one. */
export const STORE_HOLDS = { meta_horizon: '18+ audience required. Keep private.' }

export function exportDrafts(directory) {
  assert.deepEqual(versionProblems(), [])
  const checks = reviewFields(drafts)
  const receipt = {
    status: 'draft',
    version: Object.values(appVersions())[0],
    build: androidVersionCode(),
    locale: 'en-US',
    budgets: 'Internal UTF-8 byte limits. Verify against the destination before use.',
    holds: STORE_HOLDS,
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
