/**
 * The redesign's tokens, typeface, themes and icons (docs/factory/29-footprint-redesign/0001).
 *
 * The colour, type, spacing, radius and motion values below are the design's tables, copied here once. Canon roles
 * keep @companionintelligence/tokens 1.6.0's values for its `.dark` and `:root` sets; the scan-only roles are
 * `--scan-*`. A change to any of them is a change to the design, so this test changes with it.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { LUCIDE_STROKE, lucideIcon, type LucideName } from '../../../src/ui/icons.ts'
import { followTheme, readThemeChoice, resolveTheme, saveThemeChoice } from '../../../src/ui/theme.ts'
import { THEME_KEY } from '../../../src/shared/storage-keys.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const css = read('public/styles/app.css')

/** The declarations of the one rule whose selector is exactly `selector`. */
function declarations(selector: string): Map<string, string> {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((match) => match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector)
  assert.equal(rules.length, 1, `one rule is ${selector}`)
  const out = new Map<string, string>()
  for (const declaration of rules[0][2].replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    out.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim())
  }
  return out
}

const SCAN_ROOT = 'html:has(> body.page-scan)'
/** What the editor shares with it (wave 30): the redesign's own roles. The canon ones are in both pages' blocks. */
const SHARED_ROOT = 'html:has(> body:is(.page-scan, .page-viewer))'
const rootDeclarations = (): Map<string, string> => new Map([...declarations(SCAN_ROOT), ...declarations(SHARED_ROOT)])
const LIGHT_SCOPE = 'html[data-theme="light"]:has(> body.page-scan) :is(.fp-page, .fp-sheet, .fp-menu-layer, .fp-toast)'
const STAGE_SCOPE = 'html:has(> body.page-scan) .fp-stage'

/** The design's colour roles: [dark, light]. */
const COLOUR_ROLES: Record<string, [string, string]> = {
  '--background': ['#041620', '#f3faf7'],
  '--foreground': ['#e8f2f4', '#0a222e'],
  '--muted-foreground': ['#a3babf', '#3a524b'],
  '--card': ['#0c323c', '#f0f9f5'],
  '--scan-sheet': ['#0c323c', '#ffffff'],
  '--popover': ['#143e48', '#f4fdfa'],
  '--border': ['#073038', '#dfece6'],
  '--scan-control-line': ['#4c9aa3', '#4c9aa3'],
  '--primary': ['#c5e8dc', '#0a6358'],
  '--primary-foreground': ['#041620', '#f0fdf4'],
  '--ring': ['#c5e8dc', '#0a6358'],
  '--destructive': ['#ef7070', '#da302f'],
  '--destructive-foreground': ['#041620', '#f8fafc'],
  '--success': ['#34d399', '#0f5132'],
  '--warning': ['#fbbf24', '#855500'],
  '--info': ['#38bdf8', '#0272ad'],
  '--scan-stage': ['#041620', '#041620'],
  '--scan-hud-glass': ['rgb(4 22 32 / 0.88)', 'rgb(4 22 32 / 0.88)'],
  '--scan-tile-seen': ['#c5e8dc', '#0a6358'],
  '--scan-tile-unseen': ['#a3babf', '#3a524b'],
  '--scan-trail': ['#3ae7ba', '#066c80'],
  '--scan-height-low': ['#1fa89e', '#1fa89e'],
  '--scan-height-high': ['#c5e8dc', '#c5e8dc'],
  '--qr-plate': ['#ffffff', '#ffffff'],
  '--qr-module': ['#041620', '#041620'],
}

/** Canon roles the design uses without a row of its own, at tokens 1.6.0's values: [dark, light]. */
const CANON_ONLY: Record<string, [string, string]> = {
  '--secondary': ['#073038', '#e8f2ec'],
  '--accent': ['#0a2e38', '#edf6f0'],
}

/** Type roles: weight, size and line height, as the design's type table gives them. */
const TYPE_ROLES: Record<string, string> = {
  '--scan-type-display': '500 32px/36px',
  '--scan-type-title': '500 26px/32px',
  '--scan-type-coach': '600 20px/26px',
  '--scan-type-sheet': '600 20px/26px',
  '--scan-type-heading': '600 17px/24px',
  '--scan-type-body': '400 17px/24px',
  '--scan-type-row': '500 17px/24px',
  '--scan-type-secondary': '400 15px/21px',
  '--scan-type-button': '600 16px/20px',
  '--scan-type-chip': '500 15px/20px',
  '--scan-type-label': '600 13px/16px',
}

const SIZES: Record<string, string> = {
  '--scan-space-1': '4px',
  '--scan-space-2': '8px',
  '--scan-space-3': '12px',
  '--scan-space-4': '16px',
  '--scan-space-6': '24px',
  '--scan-space-8': '32px',
  '--scan-space-12': '48px',
  '--scan-gutter': '16px',
  '--scan-radius-tile': '2px',
  '--radius-md': '8px',
  '--radius-lg': '10px',
  '--radius-xl': '14px',
  '--radius-2xl': '20px',
  '--radius-full': '9999px',
  '--scan-ease': 'cubic-bezier(0.2, 0, 0, 1)',
  '--scan-ease-grow': 'cubic-bezier(0.22, 1, 0.36, 1)',
  '--scan-ease-pop': 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  '--scan-dur-chrome': '200ms',
  '--scan-dur-sheet': '240ms',
  '--scan-dur-grow': '320ms',
  '--scan-dur-fade': '150ms',
  '--scan-dur-pop': '380ms',
}

test('the scan page holds every colour role at its dark value, and a redesigned page reads the light ones', () => {
  const root = rootDeclarations()
  const light = declarations(LIGHT_SCOPE)
  for (const [role, [dark, lightValue]] of Object.entries({ ...COLOUR_ROLES, ...CANON_ONLY })) {
    assert.equal(root.get(role), dark, `${role} on the scan page`)
    // A role the light block leaves alone is inherited from the page, so it reads the same in both themes.
    assert.equal(light.get(role) ?? root.get(role), lightValue, `${role} inside a redesigned page in light`)
  }
  assert.equal(light.get('color-scheme'), 'light')
})

test('the camera and the 3D view keep the dark values in both themes', () => {
  const stage = declarations(STAGE_SCOPE)
  const light = declarations(LIGHT_SCOPE)
  for (const role of light.keys()) {
    if (!role.startsWith('--')) continue
    const dark = COLOUR_ROLES[role]?.[0] ?? CANON_ONLY[role]?.[0] ?? rootDeclarations().get(role)
    // Shadows and the decoration a stage never draws (sheet edges, pills, segments, tracks, the footprint's ink) are
    // not re-declared there; every colour a stage draws with is.
    if (/^--(shadow-md|scan-(sheet-edge|fp-dot|fp-ink|fp-ink-text|pill|seg-on|track|track-sheet))$/.test(role)) continue
    assert.equal(stage.get(role), dark, `${role} on a stage`)
  }
  assert.equal(stage.get('color-scheme'), 'dark')
})

test('no light value reaches today\'s screens: the light rule is the one that names data-theme, and it is scoped to the redesign', () => {
  const lightRules = [...css.matchAll(/([^{}]+)\{/g)].map((match) => match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim())
    .filter((selector) => /data-theme|prefers-color-scheme:\s*light/.test(selector))
  assert.deepEqual(lightRules, [LIGHT_SCOPE])
  assert.doesNotMatch(css, /@media[^{]*prefers-color-scheme/, 'the stylesheet does not follow the phone by itself; theme.ts does')
})

test('the type, spacing, radius and motion tokens are the design\'s', () => {
  const root = rootDeclarations()
  for (const [role, value] of Object.entries(TYPE_ROLES)) assert.equal(root.get(role), `${value} var(--font-sans)`, role)
  for (const [role, value] of Object.entries(SIZES)) assert.equal(root.get(role), value, role)
  assert.match(root.get('--font-sans') ?? '', /^'Manrope', /)
  // Tracking: -0.02em display, -0.015em title, 0.2pt on body text, none elsewhere.
  for (const [role, tracking] of [['display', '-0.02em'], ['title', '-0.015em'], ['body', '0.2pt'], ['secondary', '0.2pt'], ['label', '0']]) {
    assert.match(css, new RegExp(`\\.page-scan \\.fp-t-${role} \\{ font: var\\(--scan-type-${role}\\); letter-spacing: ${tracking.replace('.', '\\.')};`), role)
  }
})

test('Manrope is served by the app, byte for byte the fonts package\'s file, at 400 to 700', () => {
  const face = /@font-face\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.match(face, /font-family: 'Manrope';/)
  assert.match(face, /font-weight: 400 700;/, 'the design uses 400, 500, 600 and 700, and no 800')
  assert.match(face, /font-display: swap;/)
  const url = /url\('([^']+)'\)/.exec(face)?.[1] ?? ''
  const path = new URL(url, 'https://scan.example/styles/app.css').pathname
  assert.equal(path, '/fonts/manrope-latin-var.woff2')
  const file = join(ROOT, 'public', path)
  assert.ok(existsSync(file))
  // @companionintelligence/fonts 1.0.0, files/manrope-latin-var.woff2.
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), 'a30ddcd349703aff7464c34bef3fffdff405ee50c113440d7c8693c02d210972')
  assert.match(read('public/fonts/LICENSE-Manrope.txt'), /SIL OPEN FONT LICENSE Version 1\.1/)
})

test('JetBrains Mono is served by the app, with its licence, for the setup an assistant is given', () => {
  const face = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => match[1] ?? '').find((rule) => rule.includes('JetBrains Mono')) ?? ''
  const url = /url\('([^']+)'\)/.exec(face)?.[1] ?? ''
  const path = new URL(url, 'https://scan.example/styles/app.css').pathname
  assert.equal(path, '/fonts/jetbrains-mono-latin-var.woff2')
  assert.equal(createHash('sha256').update(readFileSync(join(ROOT, 'public', path))).digest('hex'), '18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e')
  assert.match(read('public/fonts/LICENSE-JetBrains-Mono.txt'), /SIL OPEN FONT LICENSE Version 1\.1/)
})

test('no page of the app asks Google Fonts for anything', () => {
  const pages = [
    ...readdirSync(ROOT).filter((name) => name.endsWith('.html')),
    ...readdirSync(join(ROOT, 'public')).filter((name) => name.endsWith('.html')).map((name) => `public/${name}`),
    ...readdirSync(join(ROOT, 'mobile')).filter((name) => name.endsWith('.html')).map((name) => `mobile/${name}`),
  ]
  assert.ok(pages.includes('index.html') && pages.includes('viewer.html') && pages.includes('agents.html'))
  for (const page of pages) assert.doesNotMatch(read(page), /fonts\.(googleapis|gstatic)\.com/, page)
  assert.doesNotMatch(css, /fonts\.(googleapis|gstatic)\.com/)
})

test('a stored choice is light, dark or system, and system follows the phone', () => {
  assert.equal(readThemeChoice('light'), 'light')
  assert.equal(readThemeChoice('dark'), 'dark')
  assert.equal(readThemeChoice('system'), 'system')
  assert.equal(readThemeChoice(null), 'system')
  assert.equal(readThemeChoice(undefined), 'system')
  assert.equal(readThemeChoice('Light'), 'system', 'junk is system')
  assert.equal(resolveTheme('system', true), 'light')
  assert.equal(resolveTheme('system', false), 'dark')
  assert.equal(resolveTheme('light', false), 'light')
  assert.equal(resolveTheme('dark', true), 'dark')
  assert.equal(THEME_KEY, 'vite-ui-theme', 'the key Companion Memory keeps its theme under')
})

/** A phone whose setting the test flips, and a page root that records data-theme. */
function phone(prefersLight: boolean, stored: string | null, opts: { refuse?: boolean } = {}) {
  const listeners = new Set<() => void>()
  const query = {
    matches: prefersLight,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }
  const store = new Map<string, string>(stored === null ? [] : [[THEME_KEY, stored]])
  const storage = {
    getItem: (key: string) => {
      if (opts.refuse) throw new Error('SecurityError')
      return store.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (opts.refuse) throw new Error('SecurityError')
      store.set(key, value)
    },
    removeItem: (key: string) => store.delete(key),
  }
  const attrs = new Map<string, string>()
  const root = { setAttribute: (name: string, value: string) => attrs.set(name, value) } as unknown as HTMLElement
  const media = { matchMedia: () => query } as unknown as Pick<typeof globalThis, 'matchMedia'>
  return {
    storage, root, media, store, listeners,
    theme: () => attrs.get('data-theme'),
    flip(light: boolean) {
      query.matches = light
      for (const fn of listeners) fn()
    },
  }
}

test('followTheme writes data-theme now and follows the phone while the choice is system', () => {
  const p = phone(false, null)
  const stop = followTheme(p.root, p.storage, p.media)
  assert.equal(p.theme(), 'dark')
  p.flip(true)
  assert.equal(p.theme(), 'light')
  stop()
  assert.equal(p.listeners.size, 0)
  p.flip(false)
  assert.equal(p.theme(), 'light', 'stopped')

  const kept = phone(true, 'dark')
  followTheme(kept.root, kept.storage, kept.media)
  assert.equal(kept.theme(), 'dark', 'a saved choice wins over the phone')
  kept.flip(false)
  assert.equal(kept.theme(), 'dark')

  const refused = phone(true, 'dark', { refuse: true })
  followTheme(refused.root, refused.storage, refused.media)
  assert.equal(refused.theme(), 'light', 'storage that throws reads as system')

  const bare = phone(true, null)
  followTheme(bare.root, bare.storage, undefined)
  assert.equal(bare.theme(), 'dark', 'no matchMedia is dark, the default')
})

test('saveThemeChoice keeps light and dark, forgets system, and applies at once', () => {
  const p = phone(true, null)
  saveThemeChoice('dark', p.root, p.storage, p.media)
  assert.equal(p.store.get(THEME_KEY), 'dark')
  assert.equal(p.theme(), 'dark')
  saveThemeChoice('system', p.root, p.storage, p.media)
  assert.equal(p.store.has(THEME_KEY), false)
  assert.equal(p.theme(), 'light')
  const refused = phone(false, null, { refuse: true })
  saveThemeChoice('light', refused.root, refused.storage, refused.media)
  assert.equal(refused.theme(), 'light', 'a refused write still applies for this run')
})

test('index.html sets data-theme in its head before first paint, with the same choice as theme.ts', () => {
  const html = read('index.html')
  const head = html.slice(0, html.indexOf('</head>'))
  const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).filter((body) => body.includes(THEME_KEY))
  assert.equal(scripts.length, 1, 'one boot script names the key')
  assert.ok(head.indexOf(scripts[0]) < head.indexOf('rel="stylesheet"'), 'before the stylesheet, so the first paint is themed')
  const cases: Array<[string | null, boolean, boolean]> = []
  for (const stored of [null, 'light', 'dark', 'system', 'junk']) {
    for (const prefersLight of [true, false]) cases.push([stored, prefersLight, false])
  }
  cases.push(['dark', true, true], [null, true, true])
  for (const [stored, prefersLight, refuse] of cases) {
    const p = phone(prefersLight, stored, { refuse })
    const context: Record<string, unknown> = {
      URLSearchParams, location: { search: '' },
      localStorage: p.storage,
      matchMedia: (q: string) => ({ matches: q === '(prefers-color-scheme: light)' && prefersLight }),
      document: { documentElement: p.root },
    }
    context.window = context
    vm.runInNewContext(scripts[0], context)
    const expected = resolveTheme(refuse ? 'system' : readThemeChoice(stored), prefersLight)
    assert.equal(p.theme(), expected, `stored ${stored}, phone ${prefersLight ? 'light' : 'dark'}${refuse ? ', storage refused' : ''}`)
  }
  const noMedia = phone(true, null)
  const context: Record<string, unknown> = { URLSearchParams, location: { search: '' }, localStorage: noMedia.storage, document: { documentElement: noMedia.root } }
  context.window = context
  vm.runInNewContext(scripts[0], context)
  assert.equal(noMedia.theme(), 'dark')

  const classes = new Set<string>()
  let reads = 0
  const simulation = phone(true, 'light')
  vm.runInNewContext(scripts[0], {
    URLSearchParams, location: { search: '?mock=xr8&simulation=1' },
    localStorage: { getItem() { reads++; return 'light' } },
    document: { documentElement: { ...simulation.root, classList: classes } },
  })
  assert.ok(classes.has('scan-simulation'))
  assert.equal(simulation.theme(), 'dark')
  assert.equal(reads, 0)
})

test('main.ts follows the theme as it starts', () => {
  const main = read('src/main.ts')
  const body = main.slice(main.indexOf('async function main() {'))
  const follows = body.search(/^ {2}followTheme\(\)$/m)
  assert.ok(follows > 0 && follows < body.search(/^ +(?!\/\/|\*).*\bawait /m), 'before main() waits for anything')
})

/** The design's icon table, by the names it uses. */
const DESIGN_ICONS: LucideName[] = [
  'footprints', 'box', 'settings', 'share-2', 'ellipsis', 'circle-check', 'cloud-upload', 'cloud-off', 'moon', 'locate-off',
  'map', 'ruler', 'layers', 'locate-fixed', 'house', 'orbit', 'person-standing', 'rotate-3d', 'video', 'images', 'map-pin',
  'move', 'qr-code', 'keyboard', 'message-circle-question', 'send', 'download', 'trash-2', 'circle-alert',
  'triangle-alert', 'camera-off', 'search',
]

test('every icon in the design\'s table is drawn, at Lucide\'s 1.75 stroke in currentColor', () => {
  assert.equal(DESIGN_ICONS.length, 32)
  assert.equal(LUCIDE_STROKE, 1.75)
  for (const name of [...DESIGN_ICONS, 'chevron-left', 'chevron-right', 'chevron-down', 'x', 'check', 'pause', 'camera'] as LucideName[]) {
    const svg = lucideIcon(name, { size: '20px' })
    assert.match(svg, /^<svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1\.75" /, name)
    assert.match(svg, /aria-hidden="true"/, name)
    assert.match(svg, /<(path|circle|rect|line|polyline|polygon|ellipse) [^>]+\/>/, `${name} has geometry`)
  }
  assert.match(lucideIcon('check', { className: 'fp-icon' }), /^<svg class="fp-icon" width="1em"/)
})
