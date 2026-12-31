/**
 * Every control the editor had before wave 30 is still in it, or is on the list of those another one took the place of
 * (tests/support/editor-controls.ts). Each is looked for on the screen the list names: it can be scrolled to and it takes
 * the pointer.
 */
import { test, expect, type Page } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { openSampleHome, sampleHome } from './support/sample-home'
import { GONE, NEEDS, ON_SCREEN, SCREENS, type ScreenName } from './support/editor-controls'

test.use({ serviceWorkers: 'block' })

const BEFORE = JSON.parse(readFileSync(new URL('./fixtures/editor-controls.json', import.meta.url), 'utf8')) as string[]

const meant = (line: string): string[] => (line.endsWith('*') ? BEFORE.filter((one) => one.startsWith(line.slice(0, -1))) : [line])

/** Those of `controls` that cannot be pressed on the page as it is, each with why. */
const notReached = (page: Page, controls: string[]): Promise<string[]> => page.evaluate((all) => all.flatMap((control) => {
  const found = control.startsWith('summary: ')
    ? [...document.querySelectorAll<HTMLElement>('summary')].filter((one) => one.innerText.trim().startsWith(control.slice(9)))
    : [...document.querySelectorAll<HTMLElement>(control)]
  if (found.length === 0) return [`${control}: not on the page`]
  let why = 'is not shown'
  for (const one of found) {
    // A switch or a file field can be drawn by its label alone.
    for (const part of [one, ...((one as HTMLInputElement).labels ?? [])]) {
      part.scrollIntoView({ block: 'center', inline: 'nearest' })
      const box = part.getBoundingClientRect()
      if (box.width < 2 || box.height < 2) continue
      // The two ends of the range lie on one track, and only their handles take the pointer.
      const range = part instanceof HTMLInputElement && part.type === 'range' ? part : null
      const along = range ? (Number(range.value) - Number(range.min)) / (Number(range.max) - Number(range.min) || 1) : 0.5
      const hit = document.elementFromPoint(range ? box.x + 8 + (box.width - 16) * along : box.x + box.width / 2, box.y + box.height / 2)
      if (hit && part.contains(hit)) return []
      why = `is under ${hit ? `${hit.tagName.toLowerCase()}#${hit.id}.${hit.className}` : 'nothing, off the screen'}`
    }
  }
  return [`${control}: ${why}`]
}), controls)

const pair = (line: string | readonly [string, string]): Array<[was: string, now: string]> => (typeof line === 'string' ? meant(line).map((one) => [one, one]) : [[...line]])

test('the list names every control the editor had, once', () => {
  const named = [...Object.values(ON_SCREEN).flat().flatMap(pair).map(([was]) => was), ...Object.values(NEEDS).flat().flatMap(pair).map(([was]) => was), ...Object.keys(GONE)]
  expect(named.filter((one) => !BEFORE.includes(one)), 'not a control the editor had').toEqual([])
  expect(named.filter((one, index) => named.indexOf(one) !== index), 'named twice').toEqual([])
  expect(BEFORE.filter((one) => !named.includes(one)), 'missing from the list').toEqual([])
})

test('each control that waits for something is still in the source', () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
  // The editor's files, those in its folders too. A folder's own name has no dot.
  const files = readdirSync(new URL('../src/viewer', import.meta.url), { encoding: 'utf8', recursive: true }).filter((name) => name.includes('.'))
  const source = [read('../viewer.html'), ...files.map((name) => read(`../src/viewer/${name}`))].join('\n')
  // Its id, the name of its data attribute or its words.
  const mark = (control: string): string => (control.startsWith('summary: ') ? control.slice(9).replace('&', '&amp;') : /#([\w-]+)/.exec(control)?.[1] ?? /\[([\w-]+)/.exec(control)![1]!)
  expect(Object.values(NEEDS).flat().flatMap(pair).map(([, now]) => now).filter((control) => !source.includes(mark(control)))).toEqual([])
})

for (const name of Object.keys(SCREENS) as ScreenName[]) {
  test(`${name}: each of its controls takes the pointer`, async ({ page }) => {
    await page.setViewportSize({ width: 1536, height: 649 })
    // Copy is beside the link a phone opens, which the server gives.
    await sampleHome(page, { photos: name === 'A photo', account: true, share: { status: 200, json: { role: 'editor', worldId: 'w', shareSlug: 'project-home', links: { scanner: 'https://scan.example/scanner.html?world=project-home&token=key' } } } })
    await openSampleHome(page)
    await SCREENS[name](page)
    const controls = ON_SCREEN[name].flatMap(pair).map(([, now]) => now)
    // Prepare is a placeholder. Keep it out of normal builds and verify the preview path too.
    if (name === 'A scan' && process.env.VITE_ENABLE_PLACEHOLDER_JOBS !== 'true') {
      const selector = '[data-workflow="prepare"]'
      expect(controls).toContain(selector)
      await expect(page.locator(selector)).toHaveCount(0)
      controls.splice(controls.indexOf(selector), 1)
    }
    await expect(async () => { expect(await notReached(page, controls)).toEqual([]) }).toPass({ timeout: 10_000 })
  })
}

test('an upload elsewhere does not erase a Place hierarchy draft', async ({ page }) => {
  let announce: (() => void) | undefined
  await page.routeWebSocket('**/events', socket => {
    announce = () => socket.send(JSON.stringify({ type: 'scan-added', filename: 'other.glb', size: 100 }))
  })
  await sampleHome(page)
  await openSampleHome(page)
  await SCREENS['Place settings'](page)
  const field = page.locator('#project-floor-name')
  await field.fill('Upstairs')
  await expect.poll(() => typeof announce).toBe('function')
  const world = page.waitForResponse(response => new URL(response.url()).pathname === '/projects/home/world')
  const projects = page.waitForResponse(response => new URL(response.url()).pathname === '/projects')
  announce!()
  await Promise.all([world, projects].map(async response => (await response).finished()))
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await expect(page.locator('#project-place-type')).toHaveValue('room')
  await expect(field).toHaveValue('Upstairs')
})

test('a deletion elsewhere leaves the active Place and its draft open', async ({ page }) => {
  let announce: (() => void) | undefined
  await page.routeWebSocket('**/events', socket => {
    announce = () => {
      socket.send(JSON.stringify({ type: 'scan-deleted', filename: 'elsewhere.glb' }))
      // An ordered follow-up gives us a read to wait for even when the deletion is ignored.
      socket.send(JSON.stringify({ type: 'scan-added', filename: 'new.glb', size: 100 }))
    }
  })
  await sampleHome(page)
  await openSampleHome(page)
  await SCREENS['Place settings'](page)
  const field = page.locator('#project-floor-name')
  await field.fill('Upstairs')
  await expect.poll(() => typeof announce).toBe('function')
  const reloads: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/project-locations') reloads.push(request.url())
  })
  const projects = page.waitForResponse(response => new URL(response.url()).pathname === '/projects')
  announce!()
  await (await projects).finished()
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Upstairs')
  expect(reloads, 'no full reload when another Place loses a scan').toEqual([])
})
