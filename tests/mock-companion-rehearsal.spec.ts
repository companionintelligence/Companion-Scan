/** Browser side of the rehearsals. Only sightings and replies are scripted, no model or account. */
import { test, expect } from '@playwright/test'
import { rehearsals } from './support/companion-cases'
import { startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block', viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
test.describe.configure({ mode: 'parallel' })
test.beforeEach(withoutSavedPlaces)

// Short, distinct fixtures make swapped conversations and stale history visible in the screenshots.
const scripts: Record<typeof rehearsals[number]['title'], [string, string]> = {
  'Garden poem': [
    'A fern unfolds beside a tree,\nA bench invites a pause for tea.\nA flower, maybe, near the ground,\nA little world without a sound.',
    'I used the fern, tree and bench. Check the flower tag up close. Their arrangement is imagined.',
  ],
  'Pillow fort': [
    'Check the doorway stays clear. Try a sofa fort with the two pillow tags. Verify the blanket first.',
    'Leave the blanket out. Start with a pillow wall beside the sofa.',
  ],
  'Workshop checks': [
    'Verify the possible heater. Check its distance from the paint can and inspect the cable and power strip.',
    'No. Tags alone cannot confirm the wiring, clearances or condition of equipment.',
  ],
  'Office inventory': [
    'The desk, laptop and keyboard each have one tag. The two monitor sightings may be the same screen.',
    'Check the monitor from another angle. One of its two tags is uncertain.',
  ],
  'Remodel preparation': [
    'Measure the cabinet, sink and window. Confirm the doorway tag and measure the opening.',
    'There is no doorway width in these tags. Measure the clear opening in person.',
  ],
  'Party layout': [
    'Consider shifting the two tagged chairs. How wide is the route from the sofa to the doorway?',
    'I need the table dimensions and the narrowest gap along its path.',
  ],
  'Dinner ideas': [
    'Which ingredients can you confirm? I see tomato, pasta and egg tags. The garlic tag is uncertain.',
    'For tomato pasta, cook the pasta and toss it with the chopped tomato.',
  ],
  'PC bench check': [
    'Check off the computer, monitor, keyboard and cable. Confirm the screwdriver. Photograph each model label.',
    'No. These tags only name the equipment. Check the printed label on the computer.',
  ],
  'Packing for a trip': [
    'Check the suitcase, headphones and book. Confirm the possible charger before leaving.',
    'The charger tag is uncertain and the tags do not show what is inside the suitcase.',
  ],
  'Move-in walkthrough': [
    'Photograph the door, window and wall. Check the possible outlet. I have no floor or ceiling tags.',
    'Inspect the window seal, door latch and wall condition in person.',
  ],
}

for (const [index, scene] of rehearsals.entries()) {
  test('rehearse a live walk • ' + scene.title, async ({ page }) => {
    const name = String(index + 1).padStart(2, '0') + '-' + scene.title.toLowerCase().replaceAll(' ', '-') + '.png'
    const behind = scene.title === 'Move-in walkthrough'
    const sightings = scene.tags.map((tag, i) => ({
      label: tag.replace(/\?$/, ''), confidence: tag.endsWith('?') ? .28 : .95,
      x: i === 0 ? 0 : i % 2 ? -1 : 1, y: i === 0 ? 1.3 : i < 3 ? .4 : 2.2, z: behind && i === 0 ? 8 : -8,
    }))
    const target = sightings[0]!.label
    const observations = [...new Set(sightings.map(s => s.label))].map(kind => ({
      kind, count: scene.tags.filter(t => t === kind || t === kind + '?').length,
      uncertain: scene.tags.filter(t => t === kind + '?').length,
    })).sort((a, b) => b.count - a.count)
    const live = { observations, truncated: false, tracking: true, photos: 0, planes: null }
    const evidence = observations.map(row => row.kind + ' · ' + row.count + (row.uncertain ? ' (' + row.uncertain + ' uncertain)' : ''))
    const requests: unknown[] = []
    const [answer, follow] = scripts[scene.title]
    const turns = [[scene.question, answer], [scene.follow, follow]]
    // Carry a longer conversation past the two-exchange window in one walk.
    if (scene.title === 'Office inventory') turns.push(
      ['What should I photograph?', 'Photograph the two monitor tags together.'],
      ['What else do I need to verify?', 'Check whether the laptop and keyboard are separate assets.'],
    )
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return route.abort()
      if (url.pathname !== '/capture/ask') return route.fallback()
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: {
        answer: turns[requests.length - 1]?.[1], mode: 'evidence', evidence, actions: [{ id: 'find:' + target }],
      } })
    })
    await startArScan(page)
    await page.evaluate(things => {
      type Hooks = { placeThings(input: typeof things): Promise<boolean> }
      return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(things)
    }, sightings)
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, ' + sightings.length)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = page.getByRole('dialog', { name: 'Ask Companion' })
    const log = chat.getByRole('log')
    async function send(text: string) {
      await chat.getByRole('textbox', { name: 'Question' }).fill(text)
      await chat.getByRole('button', { name: 'Send question' }).tap()
    }
    for (const [i, [question, reply]] of turns.entries()) {
      await send(question)
      await expect(log.getByText(reply, { exact: true })).toBeVisible()
      const history = turns.slice(Math.max(0, i - 2), i).flatMap(([q, a]) => [
        { role: 'user', content: q }, { role: 'assistant', content: a },
      ])
      expect(requests[i]).toEqual({ question, live, history })
      if (i === 0) {
        await log.getByText(question, { exact: true }).scrollIntoViewIfNeeded()
        await page.screenshot({ path: test.info().outputPath(name), animations: 'disabled' })
      }
      if (i === 1) {
        await log.getByText('Scene evidence (' + evidence.length + ')').last().tap()
        const facts = log.locator('details[open] li')
        await expect(facts).toHaveText(evidence)
        await facts.last().scrollIntoViewIfNeeded()
        await expect(facts.last()).toBeInViewport()
        await page.screenshot({ path: test.info().outputPath('evidence-' + name), animations: 'disabled' })
      }
    }

    // The direct instruction must not need a second tap on Find or make another HTTP call.
    await send('Highlight the ' + target)
    await expect(chat).toBeHidden()
    const guide = page.getByRole('region', { name: 'Companion guide' })
    const ring = page.locator('.is-companion-match[aria-label="' + target + '"] .fp-ar-dot')
    if (behind) {
      await expect(guide).toContainText('Open List')
      await expect(ring).toBeHidden()
    } else {
      await expect(guide).toContainText('Follow the rings')
      await expect(ring).toBeInViewport()
    }
    await page.screenshot({ path: test.info().outputPath('highlight-' + name), animations: 'disabled' })
    await guide.getByRole('button', { name: 'List' }).tap()
    await expect(page.locator('dialog.fp-things-sheet[open]')).toContainText(new RegExp(target, 'i'))
    expect(requests).toHaveLength(turns.length)
  })
}
