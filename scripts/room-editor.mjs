#!/usr/bin/env node
/** Package a single validated proposal with the real Scan page. No dev server or project plugins. */
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { readBundle } from '../src/viewer/proposal/compare-model.ts'
import { MAX_ROOM_BYTES, readProposal } from '../src/viewer/proposal/model.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const text = (file) => readFile(resolve(root, file), 'utf8')
const digest = (value) => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'"

// Fail closed when the shared page changes. The script is bundled unchanged.
function replaceOnce(html, marker, replacement) {
  const halves = html.split(marker)
  if (halves.length !== 2) throw new Error('Room template changed')
  return halves.join(replacement)
}

async function editor(entry = 'page') {
  const result = await build({
    root,
    configFile: false,
    envDir: false,
    publicDir: false,
    mode: 'room-offline',
    // Both dependencies have transitive account and storage imports. Resolve
    // their public entry points to a file-only platform at compile time.
    plugins: [
      {
        name: 'room-file-platform',
        enforce: 'pre',
        resolveId(source, importer) {
          if (!importer || !source.startsWith('.')) return
          const path = resolve(dirname(importer), source)
          // The embedded editor has no pairing UI. Keep the receiver, its
          // account imports and the upload client out of the offline script.
          if (path === resolve(root, 'src/ui/gpu-room.ts')) return '\0room-file-no-gpu'
          if (path === resolve(root, 'src/ui/gpu-room.css')) return '\0room-file-no-style'
          if (path === resolve(root, 'src/pwa.ts') || path === resolve(root, 'src/shared/api-base.ts')) {
            return '\0room-file-platform'
          }
        },
        load(id) {
          if (id === '\0room-file-no-gpu') return 'export function gpuButton() {}'
          if (id === '\0room-file-no-style') return ''
          if (id === '\0room-file-platform') {
            return 'export const isCapacitorShell = () => false; export function registerPWA() {}'
          }
        },
      },
    ],
    logLevel: 'silent',
    build: {
      write: false,
      target: 'es2021',
      minify: true,
      lib: {
        entry: resolve(root, 'src/viewer/proposal/' + entry + '.ts'),
        formats: ['iife'],
        name: 'ScanRoom',
      },
    },
  })
  const { output } = Array.isArray(result) ? result[0] : result
  const chunks = output.filter((part) => part.type === 'chunk')
  const [main] = chunks
  if (
    chunks.length !== 1 ||
    main.imports.length ||
    main.dynamicImports.length ||
    /<\/script/i.test(main.code)
  ) {
    throw new Error('Expected one self-contained script')
  }
  return main.code.replaceAll('\r\n', '\n')
}

async function frame(page, script) {
  const font = await readFile(resolve(root, 'public/fonts/manrope-latin-var.woff2'))
  const css = replaceOnce(
    (await text('public/styles/' + page + '.css')).replaceAll('\r\n', '\n'),
    '/fonts/manrope-latin-var.woff2',
    'data:font/woff2;base64,' + font.toString('base64'),
  )
  const licenses = [await text('node_modules/three/LICENSE'), await text('public/fonts/LICENSE-Manrope.txt')]
    .join('\n')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "worker-src 'none'",
    'img-src blob:',
    'font-src data:',
    'style-src ' + digest(css),
    'script-src ' + digest(script),
  ].join('; ')
  return { css, licenses, policy }
}

async function bundleComparison(output, paths) {
  if (!output || !/\.html$/i.test(output) || paths.length < 3 || paths.length > 8) {
    throw Error('Choose a new HTML, the original rooms, their alignment and optional labels.')
  }
  let remaining = 3 * MAX_ROOM_BYTES + 5 * 256 * 1024
  const parts = []
  for (const path of paths) {
    const info = await lstat(path)
    remaining -= info.size
    if (!info.isFile() || remaining < 0 || info.size > MAX_ROOM_BYTES) throw Error('Invalid comparison file')
    parts.push(await readFile(path))
  }
  // Validate before writing. Only the model bytes and fields used by the reader
  // are needed. Discard unknown report fields, source IDs and paths.
  const pairs = await readBundle(parts.map((data) => new Blob([data])))
  // Re-encode each GLB, dropping duplicate JSON keys and rebinding its reports.
  const safe = []
  const hashes = new Map()
  for (const visit of [pairs[0].reference, ...pairs.map((p) => p.moving)]) {
    const clean = visit.proposal.copy(visit.proposal.parts.map(() => [0, 0, 0]))
    const bytes = Buffer.from(await clean.arrayBuffer())
    safe.push(bytes)
    hashes.set(visit, createHash('sha256').update(bytes).digest('hex'))
  }
  if (new Set(hashes.values()).size !== hashes.size) throw Error('Identical rooms')
  const encode = (obj) => Buffer.from(JSON.stringify(obj))
  for (const { moving, reference, regions, checks, held, matches, inliers, transform, residual } of pairs) {
    const row = parts
      .filter((data) => data.toString('latin1', 0, 4) !== 'glTF')
      .map((data) => JSON.parse(data.toString()))
      .find((doc) => doc.movingSHA256 === moving.digest && doc.schema === 'companion.visit-alignment.v1')
    safe.push(
      encode({
        schema: 'companion.visit-alignment.v1',
        measured: false,
        accepted: true,
        reason: row.reason,
        regionDriftFraction: row.regionDriftFraction,
        movingSHA256: hashes.get(moving),
        referenceSHA256: hashes.get(reference),
        regions,
        heldOutMatches: checks,
        heldOutInliers: held,
        matches,
        inliers,
        medianErrorFraction: residual,
        p90ErrorFraction: row.p90ErrorFraction,
        scale: row.scale,
        movingToReference: [0, 4, 8, 12].map((i) => transform.slice(i, i + 4)),
      }),
    )
  }
  for (const visit of [pairs[0].reference, ...pairs.map((pair) => pair.moving)]) {
    if (visit.labels.size)
      safe.push(
        encode({
          schema: 'companion.room-segments.v1',
          measured: false,
          modelSha256: hashes.get(visit),
          segments: [...visit.labels.values()].map(({ id, label, editable, views, triangles }) => ({
            id,
            label,
            editable,
            views,
            triangles,
          })),
        }),
      )
  }
  const script = await editor('compare')
  const { css, licenses, policy } = await frame('room-compare', script)
  let html = await text('room-compare.html')
  html = replaceOnce(
    html,
    '<meta charset="utf-8" />',
    '<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="' + policy + '" />',
  )
  html = replaceOnce(
    html,
    '<link rel="stylesheet" href="/styles/room-compare.css" />',
    '<style>' + css + '</style>',
  )
  html = replaceOnce(html, '<a id="home" href="/room-proposal.html">‹ Room editor</a>', '')
  html = replaceOnce(html, 'Local only', 'Private · Offline')
  const files = safe
    .map(
      (data) => '<script type="application/octet-stream" data-part>' + data.toString('base64') + '</script>',
    )
    .join('')
  html = replaceOnce(
    html,
    '<script type="module" src="/src/viewer/proposal/compare.ts"></script>',
    '<pre hidden>' + licenses + '</pre>' + files + '<script>' + script + '</script>',
  )
  await writeFile(output, html, { flag: 'wx', mode: 0o600 })
  console.log('Private comparison ready. This file includes the room textures.')
}

async function run([input, output, ...extra]) {
  if (input === '--compare') return bundleComparison(output, extra)
  if (!input || !output || extra.length || !/\.html$/i.test(output)) {
    console.error('Usage: node scripts/room-editor.mjs PATH_TO_ROOM.glb PATH_TO_NEW.html')
    process.exitCode = 2
    return
  }
  const info = await lstat(input)
  if (!info.isFile() || info.size > MAX_ROOM_BYTES) throw new Error('Invalid room')
  const data = await readFile(input)
  // Re-encode the parsed document so only the accepted scene and atlas travel with it.
  const proposal = readProposal(Uint8Array.from(data).buffer)
  const model = proposal.copy(proposal.parts.map(() => [0, 0, 0]))
  const bytes = Buffer.from(await model.arrayBuffer())
  const script = await editor()
  const { css, licenses, policy } = await frame('room-proposal', script)
  let html = await text('room-proposal.html')
  html = replaceOnce(
    html,
    '<meta charset="utf-8" />',
    '<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="' + policy + '" />',
  )
  html = replaceOnce(html, '<link rel="icon" href="/icon-192.png" />', '')
  html = replaceOnce(
    html,
    '<link rel="stylesheet" href="/styles/room-proposal.css" />',
    '<style>' + css + '</style>',
  )
  html = replaceOnce(
    html,
    '<a href="/viewer.html" id="back"><span aria-hidden="true">‹</span> Scan editor</a>',
    '<strong>Companion Scan</strong>',
  )
  html = replaceOnce(html, 'Local only', 'Private · Offline')
  const start = html.indexOf('<main id="intro">')
  const end = html.indexOf('</main>', start)
  if (start < 0 || end < 0) throw new Error('Missing intro')
  html = html.slice(0, start) + '<main id="intro">Opening private room…' + html.slice(end)
  html = replaceOnce(
    html,
    '<script type="module" src="/src/viewer/proposal/page.ts"></script>',
    '<pre hidden>' +
      licenses +
      '</pre><script type="application/octet-stream" id="embedded-room">' +
      bytes.toString('base64') +
      '</script><script>' +
      script +
      '</script>',
  )
  await writeFile(output, html, { flag: 'wx', mode: 0o600 })
  console.log('Private room editor ready. Keep the HTML private. It contains room imagery.')
}

run(process.argv.slice(2)).catch((error) => {
  console.error(
    error.code === 'EEXIST'
      ? 'Choose a new HTML file. Existing files are never replaced.'
      : 'Could not package this room. Check the local room.glb, Scan dependencies and output folder.',
  )
  process.exitCode = 1
})
