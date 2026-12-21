/**
 * Every script and worker a page of the Scan origin can run comes from this origin, or from a CDN at an exact version
 * with integrity, so the browser refuses any other bytes. A script from anywhere else runs as the Scan origin: it can
 * call the API with the visitor's cookie and read IndexedDB and Cache Storage. It can also write itself into the service
 * worker's cache so it runs again on later visits.
 *
 * What is read: every root page (each Vite input is one; the build carries its inline scripts into assets/), every
 * page, SVG and script of public/ (copied into the build as it is) and the app's source and SVGs under src/ (bundled
 * into the pages). URLs and attributes are read as the browser reads them, so a backslash, a character reference or a
 * second copy of an attribute cannot hide a host.
 * The XR Engine in public/ is Niantic's bytes and may not be edited (scripts/native/check-xr-engine.mjs), so the URLs
 * written into it are held to what the engine does with them instead.
 *
 * Run: node --test tests/unit/node/external_scripts.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENGINE_SHA256 } from '../../../scripts/native/check-xr-engine.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

function filesUnder(dir: string, extensions: readonly string[]): string[] {
  if (!existsSync(join(ROOT, dir))) return []
  const out: string[] = []
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !extensions.some((ext) => entry.name.endsWith(ext))) continue
    out.push(relative(ROOT, join(entry.parentPath, entry.name)).split('\\').join('/'))
  }
  return out.sort()
}

const ROOT_PAGES = readdirSync(ROOT).filter((name) => name.endsWith('.html')).sort()
// An SVG opened on its own is a page too. Its <script> runs as the Scan origin. public/ serves SVGs as they are. An SVG
// that src/ imports is served from assets/.
const PAGES = [...ROOT_PAGES, ...filesUnder('public', ['.html', '.svg']), ...filesUnder('src', ['.svg'])]
const SCRIPTS = [...filesUnder('public', ['.js', '.mjs', '.cjs']), ...filesUnder('src', ['.ts', '.js', '.mjs'])]
const ENGINE_SCRIPTS = Object.keys(ENGINE_SHA256).filter((file) => file.endsWith('.js')).map((file) => `public/${file}`)

/** The origin a page's URLs are resolved against here. */
const PAGE_ORIGIN = 'https://scan.invalid'

/**
 * A URL on a host other than the page's. It is resolved as the browser resolves it, so `\\host/a.js`, `/\host/a.js`,
 * `http:host/a.js` and a URL with a tab or newline inside all name the host they name there.
 */
function isExternal(url: string): boolean {
  let resolved: URL
  try {
    resolved = new URL(url, `${PAGE_ORIGIN}/page.html`)
  } catch {
    return false
  }
  return (resolved.protocol === 'https:' || resolved.protocol === 'http:') && resolved.origin !== PAGE_ORIGIN
}

/** An exact package version in the URL, as `name@1.2.3/`. A range (`@1`, `@^1.0`, `@latest`) can change under the page. */
const isPinned = (url: string): boolean => /@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\//.test(url)

/** One or more `sha256-`, `sha384-` or `sha512-` hashes, the form browsers enforce. */
const isIntegrity = (value: string | undefined): boolean =>
  !!value && value.trim().split(/\s+/).every((token) => /^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(token))

/**
 * The script and worker URLs a piece of JavaScript names: module specifiers, worker sources, any URL given to a `src`
 * (a script's address need not end in .js, as `https://host/api/js?key=` does not) and any URL string ending in .js.
 */
function scriptUrlsInCode(code: string): string[] {
  const urls: string[] = []
  const patterns = [
    /\b(?:import|export)\s[^'"`;]*?\bfrom\s*(['"])([^'"]+)\1/g,
    /\bimport\s*(['"])([^'"]+)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`]+)\1/g,
    /\b(?:new\s+(?:Shared)?Worker|importScripts|serviceWorker\.register)\s*\(\s*(['"`])([^'"`]+)\1/g,
    /(['"`])((?:https?:)?\/\/[^'"`\s]*?\.m?js(?:[?#][^'"`\s]*)?)\1/g,
    /(?:\.src\s*=|\bsrc\s*:|\bsetAttribute\(\s*['"]src['"]\s*,)\s*(['"`])([^'"`]+)\1/g,
  ]
  for (const pattern of patterns) for (const match of code.matchAll(pattern)) urls.push(match[2])
  return [...new Set(urls)]
}

/** The character references a URL can be spelled with. Any other named one is left as it is written. */
const NAMED_REFERENCES: Record<string, string> = {
  amp: '&', apos: "'", bsol: '\\', colon: ':', commat: '@', gt: '>', lt: '<', newline: '\n', period: '.', quot: '"', sol: '/', tab: '\t',
}

/** An attribute value as the browser reads it, with its character references (`&#58;`, `&colon;`, `&sol;`) decoded. */
const decodeReferences = (value: string): string =>
  value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));?/gi, (whole, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (hex === undefined && decimal === undefined) return NAMED_REFERENCES[name!.toLowerCase()] ?? whole
    const code = hex !== undefined ? parseInt(hex, 16) : Number(decimal)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD'
  })

/** A tag's attributes by name. An attribute written twice keeps its first value, the one the browser uses. */
function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>()
  for (const m of tag.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1].toLowerCase()
    if (!attributes.has(name)) attributes.set(name, decodeReferences(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return attributes
}

interface PageScript { page: string; url: string; problems: string[] }

/** The external scripts of a page, each with what it lacks: an exact version, integrity, crossorigin. */
function externalScriptsOfPage(page: string, source = read(page)): PageScript[] {
  let html = source.replace(/<!--[\s\S]*?-->/g, '')
  // An SVG is XML, where <script href="..."/> is a whole element with no end tag.
  if (page.endsWith('.svg')) html = html.replace(/<script\b([^>]*?)\/>/gi, '<script$1></script>')
  const found: PageScript[] = []
  // A <base> on another host moves every relative script of the page there, /xr.js included.
  for (const [tag] of html.matchAll(/<base\b[^>]*>/gi)) {
    const href = attributesOf(tag.slice(5, -1)).get('href') ?? ''
    if (isExternal(href)) found.push({ page, url: href, problems: ['base on another host'] })
  }
  for (const [, rawAttributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = attributesOf(rawAttributes)
    // An SVG script names its file with href (or xlink:href), not src.
    const src = attributes.get('src') ?? attributes.get('href') ?? attributes.get('xlink:href')
    if (src !== undefined) {
      if (!isExternal(src)) continue
      const problems: string[] = []
      if (!isPinned(src)) problems.push('no exact version')
      if (!isIntegrity(attributes.get('integrity'))) problems.push('no integrity')
      if (!attributes.has('crossorigin')) problems.push('no crossorigin')
      found.push({ page, url: src, problems })
      continue
    }
    // The browser strips the spaces around a type before it reads it.
    const type = (attributes.get('type') ?? '').trim().toLowerCase()
    // An import map points a bare specifier at a URL. The page's module scripts then load it. It is how a plain page
    // (public/ is copied as it is) loads three.js from a CDN, so an entry on another host counts as an inline import
    // does.
    if (type === 'importmap') {
      for (const [, , url] of body.matchAll(/(["'])((?:https?:)?\/\/[^"'\s]+)\1/g)) found.push({ page, url, problems: ['import map entry'] })
      continue
    }
    // Every other inline script is read whatever its type. The browser runs more types than module and text/javascript
    // (text/ecmascript, application/x-javascript, text/jscript and others). A data block such as JSON-LD names no import
    // or worker to find.
    // An inline import, worker or injected script has nowhere to carry integrity.
    for (const url of scriptUrlsInCode(body).filter(isExternal)) found.push({ page, url, problems: ['inline, cannot carry integrity'] })
  }
  // Code in an attribute runs as the page too: an event handler (onload, onerror), a javascript: URL and an iframe's
  // srcdoc, which is a document of this origin. Script bodies are left out first, so a `<` in their code is not read as
  // a tag.
  const markup = html.replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, '$1$2')
  for (const [, rawAttributes] of markup.matchAll(/<[a-z][\w:-]*((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    for (const [name, value] of attributesOf(rawAttributes)) {
      // The browser drops tabs and newlines from a URL, so `java\tscript:` is a javascript: URL.
      const url = value.replace(/[\t\n\r]/g, '').trim()
      const code = name.startsWith('on') ? value : /^javascript:/i.test(url) ? url.slice('javascript:'.length) : ''
      for (const external of scriptUrlsInCode(code).filter(isExternal)) found.push({ page, url: external, problems: ['in an attribute, cannot carry integrity'] })
      if (name === 'srcdoc') found.push(...externalScriptsOfPage(page, value))
    }
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = attributesOf(tag.slice(5, -1))
    const rel = attributes.get('rel') ?? ''
    const href = attributes.get('href') ?? ''
    if (!(rel === 'modulepreload' || (rel === 'preload' && attributes.get('as') === 'script')) || !isExternal(href)) continue
    found.push({ page, url: href, problems: isPinned(href) && isIntegrity(attributes.get('integrity')) ? [] : ['preload with no exact version or integrity'] })
  }
  return found
}

test('the pages read here include every page the web build makes', () => {
  const inputs = [...read('vite.config.ts').matchAll(/path\.resolve\(process\.cwd\(\), '([^']+\.html)'\)/g)].map((m) => m[1])
  assert.ok(inputs.length >= 12, `found ${inputs.length} Vite inputs`)
  for (const input of inputs) assert.ok(ROOT_PAGES.includes(input), `${input} is a Vite input but not a root page`)
  assert.ok(PAGES.includes('ar-hittest-sphere.html') && PAGES.includes('ar-ground-anchor.html') && PAGES.includes('public/smoke.html'))
})

test('a page is read for each way it can name a script on another host', () => {
  const html = [
    '<!-- <script src="https://cdn.example.com/commented-out.js"></script> -->',
    '<script src="/same-origin.js"></script>',
    '<script src="https://cdn.example.com/a@1/a.js"></script>',
    '<script type="module">import "https://cdn.example.com/b.js"</script>',
    '<script type="importmap">{ "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.184.0/build/three.module.js" },',
    '  "scopes": { "/x/": { "c": "//cdn.example.com/c" } } }</script>',
    '<link rel="modulepreload" href="https://cdn.example.com/d.js">',
  ].join('\n')
  assert.deepEqual(externalScriptsOfPage('example.html', html).map((s) => `${s.url} (${s.problems.join(', ')})`), [
    'https://cdn.example.com/a@1/a.js (no exact version, no integrity, no crossorigin)',
    'https://cdn.example.com/b.js (inline, cannot carry integrity)',
    'https://cdn.jsdelivr.net/npm/three@0.184.0/build/three.module.js (import map entry)',
    '//cdn.example.com/c (import map entry)',
    'https://cdn.example.com/d.js (preload with no exact version or integrity)',
  ])
})

test('a page is read as the browser reads it, so no spelling of a URL or a tag hides its host', () => {
  const html = [
    '<base href="https://cdn.example.com/">',
    '<script src="\\\\cdn.example.com/backslashes.js"></script>',
    '<script src="/\\cdn.example.com/slash-backslash.js"></script>',
    '<script src="/\t/cdn.example.com/tab.js"></script>',
    '<script src="https&#58;//cdn.example.com/reference.js"></script>',
    '<script src="https&colon;&sol;&sol;cdn.example.com/named-reference.js"></script>',
    '<script src="https://cdn.example.com/twice.js" src="/same-origin.js"></script>',
    '<script src="/same-origin.js" src="https://cdn.example.com/second-is-ignored.js"></script>',
    '<script type=" module ">import "https://cdn.example.com/padded-type.js"</script>',
    '<script type="text/ecmascript">import("https://cdn.example.com/ecmascript.js")</script>',
    '<script>document.head.append(Object.assign(document.createElement("script"), { src: "https://cdn.example.com/api/js?key=1" }))</script>',
    '<script>s.src = "https://cdn.example.com/loader"</script>',
    '<svg><script href="https://cdn.example.com/svg.js"></script></svg>',
    '<img src="/a.png" onerror="import(\'https://cdn.example.com/handler.js\')">',
    '<a href="java\tscript:import(\'https://cdn.example.com/javascript-url.js\')">a</a>',
    '<iframe srcdoc="&lt;script src=&quot;https://cdn.example.com/srcdoc.js&quot;&gt;&lt;/script&gt;"></iframe>',
  ].join('\n')
  assert.deepEqual(externalScriptsOfPage('example.svg', '<svg><script href="https://cdn.example.com/self-closed.js"/></svg>').map((s) => s.url), [
    'https://cdn.example.com/self-closed.js',
  ])
  assert.deepEqual(externalScriptsOfPage('example.html', html).map((s) => s.url), [
    'https://cdn.example.com/',
    '\\\\cdn.example.com/backslashes.js',
    '/\\cdn.example.com/slash-backslash.js',
    '/\t/cdn.example.com/tab.js',
    'https://cdn.example.com/reference.js',
    'https://cdn.example.com/named-reference.js',
    'https://cdn.example.com/twice.js',
    'https://cdn.example.com/padded-type.js',
    'https://cdn.example.com/ecmascript.js',
    'https://cdn.example.com/api/js?key=1',
    'https://cdn.example.com/loader',
    'https://cdn.example.com/svg.js',
    'https://cdn.example.com/handler.js',
    'https://cdn.example.com/javascript-url.js',
    'https://cdn.example.com/srcdoc.js',
  ])
})

test('every external script of a page is at an exact version and carries integrity and crossorigin', () => {
  const scripts = PAGES.flatMap((page) => externalScriptsOfPage(page))
  assert.deepEqual(scripts.filter((s) => s.problems.length).map((s) => `${s.page}: ${s.url} (${s.problems.join(', ')})`), [])
  // The whole list, so a new one is a decision someone makes here. The engine and three.js come from this origin.
  assert.deepEqual(scripts.map((s) => `${s.page}: ${s.url}`), [
    'ar-ground-anchor.html: https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1.0.0/dist/xrextras.js',
    'ar-ground-anchor.html: https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1.0.0/dist/landing-page.js',
    'ar-hittest-sphere.html: https://cdn.jsdelivr.net/npm/@8thwall/xrextras@1.0.0/dist/xrextras.js',
    'ar-hittest-sphere.html: https://cdn.jsdelivr.net/npm/@8thwall/landing-page@1.0.0/dist/landing-page.js',
  ])
  // One file, one hash: two pages that disagree mean one of them is refused.
  const integrity = new Map<string, Set<string>>()
  for (const page of ['ar-ground-anchor.html', 'ar-hittest-sphere.html']) {
    for (const [, attributes] of read(page).matchAll(/<script\b([^>]*)>/gi)) {
      const parsed = attributesOf(attributes)
      const src = parsed.get('src')
      if (src && isExternal(src)) integrity.set(src, (integrity.get(src) ?? new Set()).add(parsed.get('integrity') ?? ''))
    }
  }
  for (const [src, hashes] of integrity) assert.equal(hashes.size, 1, src)
})

test('the 8th Wall diagnostics run the engine this origin serves, which is the one Niantic publishes', () => {
  for (const page of ['ar-hittest-sphere.html', 'ar-ground-anchor.html']) {
    const html = read(page)
    assert.ok(html.includes('<script src="/xr.js" async data-preload-chunks="slam"></script>'), `${page} loads /xr.js`)
    assert.ok(!/<script[^>]*engine-binary/.test(html), `${page} loads the engine from a CDN`)
    assert.ok(html.includes("import * as THREE from 'three'\n"), `${page} bundles the app's three.js`)
    // Integrity covers XRExtras and the landing page themselves, not the scripts they add later. The landing page appends
    // three.js r131's OrbitControls and GLTFLoader from cdn.jsdelivr.net/gh when its media is a .glb or .gltf (its
    // mediaSrc, or else the page's og:image). window.THREE here has neither of them. XRExtras.Stats appends stats.js from
    // XRExtras's own folder. Neither carries integrity, so neither page may reach them.
    assert.doesNotMatch(html.replace(/<!--[\s\S]*?-->/g, ''), /og:image|mediaSrc|LandingPage\.configure|XRExtras\.Stats/, page)
  }
  assert.ok(ENGINE_SCRIPTS.includes('public/xr.js') && ENGINE_SCRIPTS.includes('public/xr-slam.js'))
})

test('no script in public/ or src/ names a script or worker on another host, apart from what the engine cannot reach', () => {
  const external = SCRIPTS.flatMap((file) => scriptUrlsInCode(read(file)).filter(isExternal).map((url) => `${file}: ${url}`))
  assert.deepEqual(external, [
    'public/resources/semantics-worker.js: https://cdn.8thwall.com/web/resources/draco-worker-l5sniji5.js',
    'public/resources/semantics-worker.js: https://cdn.8thwall.com/web/resources/draco_wasm_wrapper-l325u8do.js',
    'public/xr-face.js: https://cdn.8thwall.com/web/resources/draco-worker-l5sniji5.js',
    'public/xr-face.js: https://cdn.8thwall.com/web/resources/draco_wasm_wrapper-l325u8do.js',
    'public/xr-slam.js: https://cdn.8thwall.com/web/resources/draco-worker-l5sniji5.js',
    'public/xr-slam.js: https://cdn.8thwall.com/web/resources/draco_wasm_wrapper-l325u8do.js',
    'public/xr.js: https://cdn.8thwall.com/web/resources/draco-worker-l5sniji5.js',
    'public/xr.js: https://cdn.8thwall.com/web/resources/draco_wasm_wrapper-l325u8do.js',
    'public/xr.js: https://cdn.rawgit.com/mrdoob/three.js/r${I}/examples/js/loaders/GLTFLoader.js',
  ])
  for (const entry of external) assert.ok(ENGINE_SCRIPTS.includes(entry.split(': ')[0]), `${entry} is outside the XR Engine`)
})

test("the engine's Draco worker URLs are never fetched: the resolver they are given to throws", () => {
  for (const file of ENGINE_SCRIPTS) {
    const engine = read(file)
    const uses = [...engine.matchAll(/(['"`])https:\/\/cdn\.8thwall\.com\/[^'"`]*\1/g)]
    for (const use of uses) {
      const call = /resolveDraco(?:Worker|Wrapper):(\w+)\($/.exec(engine.slice(use.index - 60, use.index))
      assert.ok(call, `${file}: a cdn.8thwall.com URL outside the Draco resolvers`)
      // In this build a resolver for a resource it does not support is `R=A=>()=>{throw new Error(...)}`.
      assert.match(engine, new RegExp(`[,;{ ]${call[1]}=A=>\\(\\)=>\\{throw new Error\\(\`\\[XR\\] Resource "\\$\\{A\\}" is not supported`), file)
    }
  }
})

test("the engine adds cdn.rawgit.com's GLTFLoader only when it has none, which every page that runs it gives", () => {
  const engine = read('public/xr.js')
  const sites = [...engine.matchAll(/https:\/\/cdn\.rawgit\.com\//g)].map((m) => engine.slice(m.index - 400, m.index))
  assert.equal(sites.length, 2)
  // XR8.Threejs's headset session: the check honours window.GLTFLoader, which a module namespace does not stop.
  const threejs = /Threejs:(\w+)\(\),CloudStudioThreejs:(\w+)\(\)/.exec(engine)
  assert.ok(threejs)
  const guard = /(\w+)\(\)\|\|\(h=new Promise\(\(\(A,g\)=>\{const I=THREE\.REVISION;[^]*$/.exec(sites[0])
  assert.ok(guard, 'the first injection sits behind a check')
  assert.ok(engine.includes(`,${guard[1]}=()=>{var A;return!!(null===(A=window.THREE)||void 0===A?void 0:A.GLTFLoader)||!!window.GLTFLoader}`))
  const threejsAt = engine.indexOf(`function ${threejs[1]}(`)
  const studioAt = engine.indexOf(`function ${threejs[2]}(`)
  const [first, second] = [...engine.matchAll(/https:\/\/cdn\.rawgit\.com\//g)].map((m) => m.index)
  assert.ok(threejsAt < first && first < studioAt && studioAt < second, 'one site in XR8.Threejs, the other in XR8.CloudStudioThreejs')
  // XR8.CloudStudioThreejs reads only window.THREE.GLTFLoader, which nothing here can set. Nothing here uses it.
  assert.match(sites[1], /window\.THREE\.GLTFLoader\|\|\(h=new Promise\(/)
  for (const file of [...PAGES, ...SCRIPTS].filter((f) => !ENGINE_SCRIPTS.includes(f))) {
    assert.doesNotMatch(read(file), /CloudStudioThreejs/, file)
  }

  // Each caller of XR8.run sets window.GLTFLoader, from the three.js the app ships, before it.
  const callers = [...PAGES, ...SCRIPTS].filter((file) => !ENGINE_SCRIPTS.includes(file) && /\bXR8\.run\(\{/.test(read(file)))
  assert.deepEqual(callers, ['ar-ground-anchor.html', 'ar-hittest-sphere.html', 'src/ar/eighthwall.ts'])
  for (const file of callers) {
    const code = read(file)
    assert.match(code, /import \{ GLTFLoader \} from 'three\/addons\/loaders\/GLTFLoader\.js'\n/, file)
    const given = code.search(/(?:window|\(window as unknown as \{ GLTFLoader: typeof GLTFLoader \}\))\.GLTFLoader = GLTFLoader\n/)
    assert.ok(given > 0 && given < code.indexOf('XR8.run({'), `${file} gives the engine a GLTFLoader before XR8.run`)
  }
})
