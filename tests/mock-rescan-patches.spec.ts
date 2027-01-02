/** Real HUD and camera projection with synthetic plane metadata and photo acknowledgements. */
import { test, expect } from '@playwright/test'

test.use({ serviceWorkers: 'block', viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })

test('camera and XR card agree on which patch needs another view and when it was photographed @rescan-replay', async ({page}, info) => {
  // Keep this in-memory camera session alive if Vite reloads clients as
  // another test imports a new dependency. The fixture has no server events.
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/rescan-fixture', route => route.fulfill({contentType:'text/html', body:
    '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/styles/app.css">' +
    '<body class="page-scan"><canvas id="camerafeed" style="height:524px;width:393px;top:0;left:0;margin:0"></canvas><main></main></body>'}))
  await page.goto('/rescan-fixture')
  await page.evaluate(async () => {
    const mod = (name: string) => import(/* @vite-ignore */ '/src/' + name)
    await mod('ui/fp/rescan-guide.css')
    const { mountCamera } = await mod('ui/fp/camera.ts') as typeof import('../src/ui/fp/camera')
    const { verdictLine } = await mod('capture/coach.ts') as typeof import('../src/capture/coach')
    const { mountRescanGuide } = await mod('ui/fp/rescan-guide.ts') as typeof import('../src/ui/fp/rescan-guide')
    const { AROverlay } = await mod('ui/overlay.ts') as typeof import('../src/ui/overlay')
    const { readWalk } = await mod('ar/xr-walk-hud.ts') as typeof import('../src/ar/xr-walk-hud')
    const { RoomPhotoViews } = await mod('capture/room-photo-views.ts') as typeof import('../src/capture/room-photo-views')
    const { coverageDepth } = await mod('capture/coverage-depth.ts') as typeof import('../src/capture/coverage-depth')
    const idle = () => {}
    const cam = mountCamera(document, document.querySelector('main')!, {
      sending:idle, things:idle, more:idle, thing:idle, bubble:idle, cancelAdding:idle,
    })
    cam.show()
    cam.update({loading:false, walkMs:12500, sending:'sending', coach:verdictLine('needs-rescan'), hint:null,
      context:'Test room', things:0, verdict:'needs-rescan', points:200, shutter:false})
    let epoch = 2
    const pose = (x = 0) => ({ position:{ x,y:0,z:0 }, rotation:{ x:0,y:0,z:0,w:1 } })
    const provider = { isTracking:()=>true, trackingStatus:()=> 'NORMAL', getPose: pose, getCameraFovY:()=>60,
      getFrameEpoch:()=>epoch, getCameraAspect:()=>393/524 }
    const overlay = new AROverlay({ arRunId:'run', currentRunDetections:()=>new Map() } as unknown as import('../src/scene/store').DetectionStore,
      false, provider as unknown as import('../src/ar/provider').ARProvider)
    const wall = {id:'a', semanticLabel:'wall', areaM2:4, epoch,
      pose:{position:{x:0,y:0,z:-4}, rotation:{x:Math.SQRT1_2,y:0,z:0,w:Math.SQRT1_2}},
      polygon:[[-1,-1],[1,-1],[1,1],[-1,1]]} as import('../src/world/types').ScenePlane
    const views = new RoomPhotoViews()
    cam.drawFootprint({
      name:'Test', cols:5, rows:4, tiles:[
        'unseen','unseen','unseen','unseen','unseen',
        'unseen','little','little','little','unseen',
        'unseen','seen','seen','little','unseen',
        'unseen','unseen','unseen','unseen','unseen',
      ], you:{x:2.5,y:2.5,heading:[0,-1]},
    }, { state:'live' }, performance.now())
    let requested = 0
    const lens = {width:1280,height:960,fx:830,fy:830,cx:640,cy:480}
    const depth = coverageDepth({width:128,height:96,meters:new Float32Array(128*96).fill(4),
      registration:'color-frame',intrinsics:lens}, lens)
    const photo = (x: number, registered = false) => views.accept({pose:pose(x), scaleMode:'webxr-metric',
      index:requested, requested:++requested, epoch, coverageDepth:registered ? depth : undefined,
      arRunId:'run',intrinsics:{...lens,fovYDeg:60}},epoch,'run')
    photo(6)
    const guide = mountRescanGuide(cam.element, () => ({
      scope:'run-'+epoch, walkKey:'walk', tracking:true, tags:[], gap:null, captureIndex:0, seen:requested,
      patches:views.patches([wall],epoch,'run',requested,pose()),
    }),idle,idle,patch => { overlay.patch=patch })
    guide.start()
    overlay.frame()
    Object.assign(window,{ fixtureStep:(action: string) => {
      if (action==='wrong') photo(6)
      if (action==='first') photo(0)
      if (action==='side') photo(.45)
      if (action==='depth') photo(.45,true)
      if (action==='reset') epoch++
      if (action.startsWith('fit-')) {
        const initial = action === 'fit-start'
        if (initial) {
          guide.close()
          wall.epoch = epoch
          views.reset()
        }
        const x = initial || action==='fit-same' ? 0 : .45
        const z = initial || action==='fit-still' ? 4.05 : 4.01
        const pin = overlay.patch
        const focus = !initial && pin ? {key:pin.key,u:lens.cx+(pin.point.x-x)*lens.fx/4,
          v:lens.cy-pin.point.y*lens.fy/4,depthM:4} : undefined
        const grid = coverageDepth({width:128,height:96,meters:new Float32Array(128*96).fill(z),
          registration:'color-frame',intrinsics:lens},lens,focus)
        views.accept({pose:pose(x),scaleMode:'webxr-metric',index:requested,requested:++requested,
          epoch,coverageDepth:grid,arRunId:'run',intrinsics:{...lens,fovYDeg:60}},epoch,'run')
        if (initial) {
          requested++ // A later shutter is still waiting for upload acknowledgement.
          guide.start()
        }
      }
      guide.update()
      overlay.frame()
      return readWalk(cam.element,'walk',[],0)
    } })
  })
  const step = (action: string) => page.evaluate(name =>
    (window as unknown as {fixtureStep: (action:string)=>import('../src/ar/xr-panel-layout').PanelWalk}).fixtureStep(name), action)
  const reticle = page.locator('.fp-patch-reticle')
  const guide = page.getByRole('region', {name:'Companion guide'})
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-layout','bottom')
  await expect(reticle).toBeVisible()
  await expect(page.locator('#scan-more-btn')).toBeVisible()
  const guideRect = await guide.boundingBox()
  const controlsRect = await page.locator('#scan-more-btn').boundingBox()
  expect(guideRect!.y + guideRect!.height).toBeLessThan(controlsRect!.y)
  await expect(guide).toContainText('Need photo')
  await expect(guide.getByRole('button',{name:'Skip'})).toBeVisible()
  expect((await step('wrong')).guide).toBe('skippable')
  await expect(reticle).toBeVisible()
  expect((await step('first')).guide).toBe('skippable')
  await expect(guide).toHaveAttribute('data-evidence','image')
  await expect(guide).toContainText('Need side view · Photo 3')
  await expect(guide.getByRole('button',{name:'Next'})).toHaveCount(0)
  await expect(reticle).toBeVisible()
  await page.screenshot({path:info.outputPath('target.png')})
  const result = await step('side')
  expect(result.guide).toBe('done')
  expect(result.coach).toBe('Second angle saved')
  expect(result.context).toContain('depth unverified · Photo 4')
  await expect(guide).toHaveAttribute('data-evidence','angles')
  await expect(guide.locator('.fp-guide-proof')).toHaveText('Two views')
  await expect(reticle).toBeHidden()
  await page.screenshot({path:info.outputPath('angles.png')})
  expect((await step('depth')).context).toContain('Photo and depth agree · Photo 5')
  await expect(guide.locator('.fp-guide-proof')).toHaveText('Depth verified')
  await page.screenshot({path:info.outputPath('verified.png')})
  await guide.getByRole('button',{name:'Next'}).tap()
  expect((await step('reset')).coach).toBe('Tracking changed')
  await expect(reticle).toBeHidden()
  expect((await step('fit-start')).context).toContain('Check depth from the side')
  await expect(reticle).toBeVisible()
  await page.screenshot({path:info.outputPath('fit-start.png')})
  expect((await step('fit-same')).guide).not.toBe('done')
  expect((await step('fit-still')).context).toContain('Depth still differs')
  await expect(guide).toContainText('Depth still differs')
  expect((await step('fit-confirm')).guide).toBe('done')
  await expect(guide.locator('.fp-guide-proof')).toHaveText('Depth verified')
  await expect(reticle).toBeHidden()
  await page.screenshot({path:info.outputPath('fit-confirm.png')})
})
