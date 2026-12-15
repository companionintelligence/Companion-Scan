/**
 * The footprint (wave 29, docs/factory/29-footprint-redesign/0006), src/ui/fp/footprint.ts, drawn in Chromium at the
 * Fold7's width in the dark and light themes: the camera panel at each moment of the canonical walk and paused, the
 * Floor map with its legend, the Finish hero, the Room page plan with its compass, row thumbnails (one not lined up),
 * Home's place plan and its place card, the floor plan with a wall tapped, the empty plan and A01's drawing. Each size
 * is checked, the theme's colours, Manrope on the names and names that never overlap with the real font's widths. A
 * screenshot of the page and of each part goes to the test's output folder, to set beside the mockups (A07, A10, A15,
 * A18, A21). What the drawing puts on the page is unit-tested in tests/unit/node/footprint_drawing.test.ts.
 *
 * The drawings are made on the agents page with its own script turned away and its body given the scan page's class,
 * so nothing else draws over them.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-drawing
 */
import { test, expect, type Page } from '@playwright/test'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
})

type Theme = 'dark' | 'light'

const SEEN: Record<Theme, string> = { dark: 'rgb(197, 232, 220)', light: 'rgb(10, 99, 88)' }
const DOT: Record<Theme, string> = { dark: 'rgb(4, 22, 32)', light: 'rgb(243, 250, 247)' }

type Fp = typeof import('../src/ui/fp/footprint')
type Rooms = typeof import('../src/ui/fp/footprint-rooms')
type Art = typeof import('../src/ui/fp/room-art')

/** A blank scan-page body in `theme`, with Manrope loaded and every footprint drawn on it. */
async function drawAll(page: Page, theme: Theme): Promise<void> {
  await page.route('**/src/agents/agents-page.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export {}' }))
  await page.goto('/agents.html')
  await page.evaluate(async (chosen) => {
    document.documentElement.setAttribute('data-theme', chosen)
    document.body.className = 'page-scan'
    document.body.replaceChildren()
    await document.fonts.load('600 13px Manrope')
    await document.fonts.load('600 14px Manrope')
    // @ts-expect-error browser-runtime specifier: Vite resolves it in the page, tsc can't
    const fp = await import('/src/ui/fp/footprint.ts') as Fp
    // @ts-expect-error browser-runtime specifier: Vite resolves it in the page, tsc can't
    const rooms = await import('/src/ui/fp/footprint-rooms.ts') as Rooms
    // @ts-expect-error browser-runtime specifier: Vite resolves it in the page, tsc can't
    const art = await import('/src/ui/fp/room-art.ts') as Art
    const d = document
    const el = (tag: string, className: string, style = '', children: Node[] = []): HTMLElement => {
      const node = d.createElement(tag)
      node.className = className
      if (style) node.style.cssText = style
      node.append(...children)
      return node
    }
    const caption = (text: string): HTMLElement => el('p', 'fp-t-secondary', 'margin:16px 0 8px', [d.createTextNode(text)])
    const frame = (part: string, child: Node, style = ''): HTMLElement => {
      const box = el('div', 'fp-footprint-frame', `background:var(--card);border:1px solid var(--border);border-radius:var(--radius-xl);overflow:hidden;${style}`, [child])
      box.dataset['part'] = part
      return box
    }
    const part = (name: string, child: HTMLElement): HTMLElement => {
      child.dataset['part'] = name
      return child
    }

    // The camera panel is on the stage, Night in both themes: 136 px on glass, radius 14.
    const panel = (name: string, room: ReturnType<Rooms['canonicalRoom']>, options: Parameters<Fp['drawFootprint']>[2]): HTMLElement => {
      const glass = el('div', 'fp-panel-mock', 'width:136px;height:136px;border-radius:var(--radius-xl);overflow:hidden;background:var(--scan-hud-glass)', [
        fp.fpFootprint(d, room, { preset: 'panel', gap: room.gap, ...options }),
      ])
      glass.dataset['part'] = name
      return glass
    }
    const stage = el('section', 'fp-stage', 'display:grid;grid-template-columns:136px 136px;gap:16px 24px;padding:16px;background:var(--scan-stage)', [
      panel('panel-start', rooms.canonicalRoom('living', 0), {}),
      panel('panel-gap', rooms.canonicalRoom('living', 0.15), {}),
      panel('panel-a10', rooms.canonicalRoom('living', 0.5), {}),
      panel('panel-nearly', rooms.canonicalRoom('living', 0.88), {}),
      panel('panel-ready', rooms.canonicalRoom('living', 1), { state: 'ready' }),
      panel('panel-paused', rooms.canonicalRoom('living', 0.62), { state: 'paused' }),
    ])

    const living = rooms.canonicalRoom('living')
    const thumb = (name: string, room: ReturnType<Rooms['canonicalRoom']>, state?: 'notLinedUp'): HTMLElement =>
      part(name, el('div', 'fp-thumb-mock', 'width:48px;height:48px;border-radius:var(--radius-md);overflow:hidden;background:var(--card)', [
        fp.fpFootprint(d, room, { preset: 'thumb', state }),
      ]))
    // A page is fixed over the screen in the app (page.ts); here it sits in the flow under the stage.
    const page = el('main', 'fp-page', 'position:static;display:block;overflow:visible;padding:0 16px 24px', [
      caption('Floor map'),
      part('map', fp.fpFootprint(d, rooms.canonicalRoom('living', 0.52), { preset: 'map', width: 379 })),
      part('legend', fp.fpFootprintLegend(d)),
      caption('Finish'),
      part('hero', fp.fpFootprint(d, living, { preset: 'hero', width: 379, names: ['tv', 'lamp', 'rug', 'cabinet'] })),
      caption('Room page and Plan'),
      frame('plan', fp.fpFootprint(d, living, { preset: 'plan', width: 377, names: ['tv', 'desk', 'lamp', 'rug', 'cabinet'], compass: -20 })),
      caption('Names chosen by the rule: biggest and surest first'),
      frame('plan-auto', fp.fpFootprint(d, living, { preset: 'plan', width: 377 })),
      caption('Rows'),
      el('div', '', 'display:flex;gap:20px', [
        thumb('thumb-living', living), thumb('thumb-kitchen', rooms.canonicalRoom('kitchen')), thumb('thumb-hall', rooms.canonicalRoom('hall')),
        thumb('thumb-bedroom', rooms.canonicalRoom('bedroom'), 'notLinedUp'),
        part('place-card', el('div', '', 'width:64px;height:64px;border-radius:var(--radius-xl);overflow:hidden;background:var(--card)', [
          fp.fpPlacePlan(d, rooms.canonicalPlace(), { place: 'Home', width: 64, height: 64, thumb: true }),
        ])),
      ]),
      caption('Home'),
      frame('place', fp.fpPlacePlan(d, rooms.canonicalPlace(), { place: 'Home', width: 377 })),
      caption('Floor plan'),
      frame('floor-plan', fp.fpPlacePlan(d, rooms.canonicalPlace({ rooms: ['living', 'hall'] }), {
        place: 'Home', width: 377, height: 198, walls: true, tileOpacity: 0.25, dots: false, wallTap: ['living', 3],
      })),
      caption('Home before its first room'),
      frame('empty', fp.fpEmptyPlan(d, { width: 377, height: 96 })),
      caption('Welcome'),
      part('art', art.fpRoomArt(d)),
    ])
    page.id = 'drawings'
    document.body.append(stage, page)
    // The scan page's body doesn't scroll, so it grows to the drawings for the picture.
    document.documentElement.style.cssText = 'height:auto;overflow:visible'
    document.body.style.cssText = 'height:auto;overflow:visible'
  }, theme)
}

const svgSize = (page: Page, part: string): Promise<string> =>
  page.locator(`[data-part="${part}"] svg`).first().evaluate((svg) => `${svg.getAttribute('width')} x ${svg.getAttribute('height')}`)

const fill = (page: Page, selector: string): Promise<string> =>
  page.locator(selector).first().evaluate((element) => getComputedStyle(element).fill)

for (const theme of ['dark', 'light'] as const) {
  test(`every size and state of the footprint, ${theme}, at the Fold7's width`, async ({ page }) => {
    await drawAll(page, theme)

    // Sizes: the camera panel, the Floor map, the Finish hero, the Room page plan, rows, the place card and A01.
    for (const name of ['panel-start', 'panel-gap', 'panel-a10', 'panel-nearly', 'panel-ready', 'panel-paused']) {
      expect(await svgSize(page, name)).toBe('136 x 136')
    }
    expect(await svgSize(page, 'map')).toBe('379 x 324')
    expect(await svgSize(page, 'hero')).toBe('379 x 200')
    expect(await svgSize(page, 'plan')).toBe('377 x 240')
    expect(await svgSize(page, 'thumb-bedroom')).toBe('48 x 48')
    expect(await svgSize(page, 'place-card')).toBe('64 x 64')
    expect(await svgSize(page, 'place')).toBe('377 x 216')
    expect(await svgSize(page, 'art')).toBe('260 x 176')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(411)

    // Colours: pages follow the theme, the camera stays Night.
    expect(await fill(page, '[data-part="hero"] .fp-seen')).toBe(SEEN[theme])
    expect(await fill(page, '[data-part="plan"] .fp-dot')).toBe(DOT[theme])
    expect(await fill(page, '[data-part="panel-a10"] .fp-seen')).toBe(SEEN.dark)
    expect(await fill(page, '[data-part="panel-a10"] .fp-dot')).toBe(DOT.dark)

    // The states on the panel: you live and ready, the word Paused and faded tiles when paused.
    await expect(page.locator('[data-part="panel-a10"] .fp-you')).toHaveCount(1)
    await expect(page.locator('[data-part="panel-a10"] .fp-wedge')).toHaveCount(1)
    await expect(page.locator('[data-part="panel-ready"] .fp-you')).toHaveCount(1)
    await expect(page.locator('[data-part="panel-paused"] .fp-you')).toHaveCount(0)
    await expect(page.locator('[data-part="panel-paused"] .fp-paused-t')).toHaveText('Paused')
    expect(await page.locator('[data-part="panel-paused"] .fp-tiles').evaluate((g) => getComputedStyle(g).opacity)).toBe('0.5')
    await expect(page.locator('[data-part="thumb-bedroom"] .fp-dash')).toHaveCount(1)
    expect(await page.locator('[data-part="panel-a10"] svg').getAttribute('aria-label'))
      .toBe('Floor map. Mostly seen. Some floor to your left isn\'t covered yet.')
    expect(await page.locator('[data-part="place"] svg').getAttribute('aria-label')).toBe('Plan of Home: Living room, Kitchen and Hall.')

    // Names: Manrope 600 at 13 px, inside their frame and never on each other.
    const name = page.locator('[data-part="plan"] .fp-name').first()
    expect(await name.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/^Manrope/)
    expect(await name.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('600')
    await expect(page.locator('[data-part="plan"] .fp-name')).toHaveText(['TV', 'Desk', 'Lamp', 'Rug', 'Cabinet'])
    await expect(page.locator('[data-part="hero"] .fp-name')).toHaveText(['tv', 'lamp', 'rug', 'cabinet'])
    for (const part of ['plan', 'plan-auto', 'hero', 'art']) {
      const boxes = await page.locator(`[data-part="${part}"] .fp-plate`).evaluateAll((plates) => plates.map((plate) => {
        const r = plate.getBoundingClientRect()
        const t = plate.nextElementSibling!.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height, textRight: t.right, textBottom: t.bottom }
      }))
      expect(boxes.length).toBeGreaterThan(0)
      expect(boxes.length).toBeLessThanOrEqual(8)
      const frameBox = await page.locator(`[data-part="${part}"] svg`).first().evaluate((svg) => svg.getBoundingClientRect().toJSON())
      for (const [i, a] of boxes.entries()) {
        expect(a.textRight, `${part} name ${i} fits its plate`).toBeLessThanOrEqual(a.x + a.w)
        expect(a.x + a.w, `${part} name ${i} inside`).toBeLessThanOrEqual(frameBox.x + frameBox.width)
        for (const b of boxes.slice(i + 1)) {
          expect(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y, `${part} names overlap`).toBe(false)
        }
      }
    }

    // A picture of everything and of each part, to set beside the mockups.
    const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight))
    await page.setViewportSize({ width: 411, height })
    await page.screenshot({ path: test.info().outputPath(`fp-footprint-${theme}.png`) })
    for (const part of ['panel-a10', 'panel-gap', 'panel-paused', 'map', 'hero', 'plan', 'place', 'floor-plan', 'art']) {
      await page.locator(`[data-part="${part}"]`).screenshot({ path: test.info().outputPath(`fp-${part}-${theme}.png`) })
    }
  })
}
