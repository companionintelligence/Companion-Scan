import { test, expect } from '@playwright/test'
import { openSampleHome, sampleHome } from './support/sample-home'
import { openEditorTab } from './support/editor-page'

test.use({ serviceWorkers:'block', viewport:{width:1440,height:940} })

test('remember one dated sighting, without a second walk or a blanket room upload', async ({page,context}) => {
  const { writes } = await sampleHome(page)
  const meta = { placeName:'Practice home',roomName:'Kitchen',simulated:true,observedAt:'2026-12-02T09:00:00.000Z' }
  const reference = '8'.repeat(32)
  const origin = 'https://memory.example'
  let stale = false
  await page.route('**/worlds/project-home/activity-transfer', async route => {
    const {action} = route.request().postDataJSON()
    const json = action === 'list'
      ? {...meta, choices:[{label:'Table',reference,targetId:'s-kitchen:table:lod',canLocate:true}]}
      : {schema:'companion.activity.v1',visit:{...meta,visitId:'1'.repeat(32),revision:2,
        placeId:'3'.repeat(32),roomId:'4'.repeat(32),frameId:null,aligned:false,
        objects:[{objectId:'5'.repeat(32),label:'Table',confirmed:true,earth:null,evidenceId:null,positionM:null,accuracyM:null}]}}
    return route.fulfill({headers:{'X-Companion-Memory-Origin':origin},status:stale?409:200,json})
  })
  await openSampleHome(page)
  const scanOrigin = new URL(page.url()).origin
  await context.route(origin + '/places**', route => route.fulfill({contentType:'text/html',body:`<body></body><script>
    window.onmessage = event => {
      if (event.origin !== ${JSON.stringify(scanOrigin)}) return
      document.body.textContent = JSON.stringify(event.data)
      const {visitId, revision} = event.data.visit
      event.ports[0].postMessage({visitId, revision})
    }
    opener.postMessage('companion.activity.ready.v1',${JSON.stringify(scanOrigin)})
  </script>`}))
  await openEditorTab(page,'scans',{room:'Kitchen'})
  const root = page.locator('.remember-sighting')
  await root.locator('summary').click()
  await root.getByText('Review sightings').click()
  await expect(root).toContainText('Simulated walk')
  const open = root.getByRole('button',{name:/Open Memory/})
  await expect(open).toBeDisabled()
  await expect(root.getByRole('checkbox',{name:/Include measured/})).not.toBeChecked()
  await root.getByRole('checkbox',{name:/I checked/}).check()
  const popup = page.waitForEvent('popup')
  await open.click()
  const memory = await popup
  await expect(root).toContainText('Sighting saved in Memory.')
  expect(memory.url()).toBe(origin + '/places#activities')
  const packet = JSON.parse(await memory.locator('body').innerText())
  expect(packet.visit.objects).toHaveLength(1)
  expect(packet.visit.objects[0]).toMatchObject({label:'Table',positionM:null,accuracyM:null,earth:null,evidenceId:null})
  expect(writes.map(w=>w.body)).toEqual([
    {action:'list',scanId:'s-kitchen'},
    {action:'confirm',scanId:'s-kitchen',reference,confirmed:true,includePosition:false},
  ])
  stale = true
  await root.getByRole('checkbox',{name:/Include measured/}).check()
  await expect(open).toBeDisabled()
  await root.getByRole('checkbox',{name:/I checked/}).check()
  await root.getByRole('button',{name:'Download private sighting'}).click()
  await expect(root).toContainText('Access or evidence changed')
  await expect(open).toHaveCount(0)
})
