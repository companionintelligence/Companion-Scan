import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('a room pass updates the live phone and headset lines, then stops on tracking loss', async ({
  page,
}) => {
  await page.route('**/capture-test.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/styles/app.css"><div id="ar-overlay"></div>',
    }),
  )
  await page.goto('/capture-test.html')
  for (const [width, height] of [
    [375, 812],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height })
    const result = await page.evaluate(async () => {
      // Exercise the production renderer with synthetic tracking, without a test API on the app.
      const load = (url: string) => import(url)
      const { ReturnPass } = (await load(
        '/src/capture/return-pass.ts',
      )) as typeof import('../src/capture/return-pass.ts')
      const { Coach } = (await load('/src/capture/coach.ts')) as typeof import('../src/capture/coach.ts')
      const { roomCoverage } = (await load(
        '/src/capture/room-coverage.ts',
      )) as typeof import('../src/capture/room-coverage.ts')
      const { mountCamera } = (await load('/src/ui/fp/camera.ts')) as typeof import('../src/ui/fp/camera.ts')
      const { readWalk } = (await load('/src/ar/xr-walk-hud.ts')) as typeof import('../src/ar/xr-walk-hud.ts')
      const host = document.querySelector('#ar-overlay')!
      host.replaceChildren()
      const hud = mountCamera(document, host, {
        sending() {},
        things() {},
        more() {},
        thing() {},
        bubble() {},
        cancelAdding() {},
      })
      hud.show()
      const pass = new ReturnPass(),
        coach = new Coach()
      const lines: string[] = []
      for (let step = 0; step <= 18; step++) {
        const i = Math.min(3, Math.floor(step / 4)),
          t = step * 750
        const angle = (-i * Math.PI) / 8
        const pose = {
          position: { x: i * 0.6, y: 0, z: 0 },
          rotation: { x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) },
        }
        const tracking = step !== 18
        const coverage = roomCoverage({
          planes: undefined,
          epoch: 0,
          tracking,
          trackingOnly: false,
          photosSent: 0,
          setupAvailable: false,
          revisit: pass.observe('run', 0, 'webxr-metric', tracking ? pose : null, t, false),
        })
        const line = coach.update(
          {
            loading: false,
            walkMs: t,
            lighting: 'ok',
            lostSustained: !tracking,
            driftRisk: 'low',
            reflective: false,
            notReaching: false,
            serverName: '',
            gap: null,
            directionTrusted: true,
            trackingUsable: tracking,
            verdict: 'needs-review',
            posed: true,
            frameShifts: 0,
            unreadAtCap: false,
            revisit: coverage.revisit,
          },
          t,
        )
        hud.update({
          loading: false,
          walkMs: t,
          sending: 'off',
          coach: line,
          hint: null,
          context: 'Room',
          things: 0,
          verdict: 'needs-review',
          points: 0,
          shutter: false,
          coverage,
        })
        const actual = hud.element.querySelector<HTMLElement>('.fp-coach-line')!
        if (actual.textContent !== readWalk(hud.element, 'walk', [], 0).coach) throw Error('guidance differs')
        if (
          line.id === 'revisit' &&
          (!actual.getClientRects().length || actual.scrollWidth > actual.clientWidth + 1)
        )
          throw Error('guidance clipped')
        lines.push(actual.textContent!)
      }
      return lines
    })
    expect(result.some((s) => s.includes('revisit your starting spot'))).toBe(true)
    expect(result.at(-1)).toMatch(/Tracking lost/)
  }
})
