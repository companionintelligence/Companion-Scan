import { expect, test } from '@playwright/test'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

for (const platform of ['android', 'ios']) test(platform + ' Quick capture requires explicit dispatch and reconciles from a receipt only', async ({ page }) => {
  test.setTimeout(90_000)
  const server = 'https://field.example.invalid'
  let sends = 0
  let cancelled = 0
  const generation = '6636C69B-9A05-47B8-B59E-C71BBC420137'
  let saved = false
  let received: { id:string, updatedAt:number } | undefined
  const grant = 'c'.repeat(64)
  await page.route(server + '/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/authenticate/whoami') return route.fulfill({ json: { sub: 'one', name: 'Observer' } })
    if (path === '/authenticate/status') return route.fulfill({ json: { enabled:true } })
    if (path === '/authenticate/logout') return route.fulfill({json:{}})
    if (path.includes('/delivery/')) {
      expect(req.headers()['x-scan-owner']).toBe('one')
      expect(req.headers().authorization).toBe('Bearer fixture-login')
      expect(req.headers().cookie).toBeUndefined()
      expect(req.url()).not.toContain('fixture-login')
      if (path.endsWith('/reserve')) {
        expect(await page.evaluate(() => Reflect.get(window,'preflight'))).toBe(true)
        sends++
        return route.fulfill({ json: { grant, expires:Date.now()+600_000 } })
      }
      if (path.endsWith('/cancel')) {
        cancelled++
        expect(req.postDataJSON().id).toBe(received?.id)
        // A receipt raced with the OS dropping the packet.
        return route.fulfill({ json:{status:'received', ...received, receivedAt:Date.now()} })
      }
      if (path.endsWith('/status')) {
        return route.fulfill({ json:saved ? { status:'received', ...received, receivedAt:Date.now() } : {status:'waiting'} })
      }
    }
    return route.abort()
  })
  await page.routeWebSocket('**/*', () => {})
  await page.goto('/404.html')
  await page.evaluate(async ({ serverKey, sessionKey, server, entry, platform, generation }) => {
    localStorage.setItem(serverKey,server)
    localStorage.setItem(sessionKey,'fixture-login')
    document.body.replaceChildren()
    Object.assign(window,{ Capacitor:{
      isNativePlatform:()=>true, getPlatform:()=>platform,
      Plugins:{ ScanDelivery:{
        generation: async () => {
          Object.assign(window,{preflight:true})
          return {generation}
        },
        state: async (target: {origin:string,id:string}) => {
          Object.assign(window,{target})
          if (Reflect.get(window,'unreadable')) throw Error('Protected file locked')
          return { pending: !Reflect.get(window,'gone') }
        },
        cancelAll: () => new Promise<void>(resolve => { Object.assign(window,{releaseCancel:resolve}) }),
        stage:async (packet:unknown)=>{ Object.assign(window,{packet}) },
      } },
    } })
    const { openQuickCapture } = await import(/* @vite-ignore */ entry)
    await openQuickCapture(document,{ placeName:'Exercise' })
  },{ serverKey:SCAN_SERVER_KEY, sessionKey:SHELL_SESSION_KEY, server, platform, generation, entry:'/src/ui/fp/quick-capture.ts' })
  const action = page.getByRole('button',{name:'Send in background'})
  await page.getByLabel('Title',{exact:true}).fill('South door')
  await action.click()
  await page.getByRole('button',{name:'Keep local'}).click()
  await expect(page.getByRole('alertdialog')).toBeHidden()
  expect(sends).toBe(0)
  await action.click()
  await page.getByRole('alertdialog').getByRole('button',{name:'Allow one send'}).click()
  const check = page.getByRole('button',{name:'Check delivery'})
  await expect(check).toBeEnabled()
  expect(sends).toBe(1)
  const packet = await page.evaluate(()=>(window as unknown as {packet:{ origin:string, body:string, grant:string, generation?: string }}).packet)
  expect(packet.origin).toBe(server)
  expect(packet.grant).toBe(grant)
  expect(packet.generation).toBe(generation)
  expect(JSON.stringify(packet)).not.toContain('fixture-login')
  received = JSON.parse(packet.body)
  expect(received).toMatchObject({title:'South door'})
  await check.click()
  await expect(page.locator('.obs-error')).toContainText('Still waiting')
  expect(await page.evaluate(() => Reflect.get(window,'target'))).toEqual({origin:server, id:received?.id})
  if (platform === 'ios') {
    await page.evaluate(() => { Object.assign(window,{unreadable:true}) })
    await check.click()
    await expect(page.locator('.obs-error')).toContainText('Still waiting')
    await page.evaluate(() => { Object.assign(window,{unreadable:false,gone:true}) })
  } else saved = true
  expect(cancelled).toBe(0)
  await check.click()
  await expect(page.locator('.obs-state')).toContainText('Received by server')
  await expect(check).toBeHidden()
  expect(cancelled).toBe(platform === 'ios' ? 1 : 0)
  await page.evaluate(async entry => {
    const { signOut } = await import(/* @vite-ignore */ entry)
    void signOut().then(() => { Object.assign(window,{logoutFinished:true}) })
  }, '/src/shared/sign-out.ts')
  await page.waitForFunction(() => !!Reflect.get(window,'releaseCancel'))
  expect(await page.evaluate(() => !!Reflect.get(window,'logoutFinished'))).toBe(false)
  await page.evaluate(() => Reflect.get(window,'releaseCancel')())
  await page.waitForFunction(() => !!Reflect.get(window,'logoutFinished'))
  expect(sends).toBe(1)
})
