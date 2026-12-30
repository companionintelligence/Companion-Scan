// Replay known simulator fixtures in a private test server. No real account or device.
// See docs/pipelines/pascal-editor.md for the input layout and the optional MCP check.
import { readFile, writeFile, copyFile, mkdir, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium, webkit } from '@playwright/test'
import { startServer } from '../unit/server/server_core_harness.ts'
import { questCamera, questRoom } from '../../server/quest_room.ts'
import { scenePlanSource, buildScenePlan } from '../../server/floor_plan.ts'

const [rooms, fused, destination] = process.argv.slice(2)
const { SCAN_TAGS_PYTHON, SCAN_PASCAL_BUN } = process.env
assert(rooms && fused && destination && SCAN_TAGS_PYTHON && SCAN_PASCAL_BUN,
  'Expected simulator rooms, fused rooms and a new output directory. Configure IFC and Pascal first.')
const output = resolve(destination)
await mkdir(output)
const host = await startServer({ SCAN_TAGS_PYTHON, SCAN_PASCAL_BUN })
let vite
try {
  const plans = new Map()
  for (const name of (await readdir(fused)).sort()) {
    if (!/^[a-z0-9_-]+$/i.test(name)) continue
    const room = join(rooms, name)
    const meta = JSON.parse(await readFile(join(room, 'room.json'), 'utf8'))
    const frames = await readFile(join(room, 'sess-meta-posed/keyframes.jsonl'), 'utf8')
    const graph = questRoom(meta, frames.trim().split('\n').map(row => questCamera(JSON.parse(row))))
    assert.notEqual(typeof graph, 'string', 'Invalid room ' + name)
    const source = scenePlanSource({sceneGraph: graph})
    assert(source, 'Missing scene planes for ' + name)
    const text = JSON.stringify(buildScenePlan(source))
    plans.set(name, text)
    await copyFile(join(fused, name, 'room.glb'), join(host.scansDir, name+'.glb'))
    await writeFile(join(host.scansDir, name+'.floor-plan.json'), text)
  }
  assert(plans.size, 'No rooms found')
  vite = await createServer({ configFile:false, cacheDir:join(output, 'cache'),
    server:{ host:'127.0.0.1', port:0, hmr:false,
      proxy:{'/scans':{target:'http://127.0.0.1:'+host.port, changeOrigin:true}} } })
  await vite.listen()
  const base = vite.resolvedUrls.local[0]
  const checks = []
  for (const [engine, browser, width] of [['chromium', chromium, 1300], ['webkit', webkit, 390]]) {
    const b = await browser.launch()
    try {
      const p = await b.newPage({viewport:{width, height:width === 390 ? 844 : 945}, acceptDownloads:true})
      const errors = []
      p.on('pageerror', e => errors.push(e.message))
      p.setDefaultTimeout(40000)
      await p.route('**/scan-review', r => r.fulfill({contentType:'text/html', body:'<body style="background:#101a22"></body>'}))
      await p.goto(new URL('scan-review', base).href)
      for (const [name, text] of plans) {
        await p.evaluate(async ({name, text}) => {
          const {reviewFloorPlan} = await import('/src/viewer/floor-plan-review.ts')
          await reviewFloorPlan(new Response(text), name+'.glb', () => true)
        }, {name, text})
        if (name === plans.keys().next().value) {
          const section = p.locator('.pr-handoff summary').first()
          await section.click()
          const height = p.locator('.pr-height input')
          const previous = await height.inputValue()
          const next = (Number(previous)+.1).toFixed(3)
          await height.fill(next)
          await p.locator('.pr-change').click()
          await p.locator('.pr-versions input[type=text]').fill('Proposal')
          const drawing = p.waitForEvent('download')
          await p.locator('.pr-view').click()
          assert.match(await readFile(await (await drawing).path(), 'utf8'), /Dashed outline shows the original/)
          await section.locator('..').screenshot({path:join(output,engine+'-wall.png')})
          const revision = p.waitForEvent('download')
          await p.locator('.pr-save').click()
          const file = await (await revision).path()
          await p.locator('.pr-undo').click()
          assert.equal(await height.inputValue(), previous)
          const upload = p.locator('.pr-versions input[type=file]')
          const changed = {...JSON.parse(await readFile(file, 'utf8')), revision:'0'.repeat(64)}
          await upload.setInputFiles({name:'stale.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(changed))})
          await p.getByText('Cannot open this revision.', {exact:false}).waitFor()
          assert.equal(await height.inputValue(), previous)
          await upload.setInputFiles(file)
          await p.getByText('Opened Proposal.').waitFor()
          assert.equal(await height.inputValue(), next)
          await p.locator('.pr-undo').click()
          await section.click()
        }
        await p.locator('.pr-handoff summary').last().click()
        if (name === plans.keys().next().value) {
          const requests = []
          await p.route('https://editor.pascal.app/**', r => {
            requests.push([r.request().url(),r.request().headers().referer])
            return r.fulfill({contentType:'text/html',body:
              '<script>parent.postMessage({type:"pascal:viewer-ready",projectId:"demo-123"},"*")</script>'})
          })
          const view = p.locator('.pr-public-view')
          const link = view.locator('input')
          await view.locator('button').first().click()
          await link.fill('https://editor.pascal.app/viewer/x?secret=user')
          await view.locator('.pr-load-view').click()
          assert.equal(await view.locator('iframe').count(),0)
          assert.equal(requests.length,0)
          await link.fill('https://editor.pascal.app/viewer/demo-123')
          await view.locator('.pr-load-view').click()
          await view.getByText('Public project · read only').waitFor()
          assert.deepEqual(requests,[['https://editor.pascal.app/viewer/demo-123?embed=1&camera=saved',undefined]])
          await view.locator('button').first().click()
          assert.equal(await view.locator('iframe').count(),0)
        }
        const fit = p.locator('.pr-fits input')
        assert.equal(await fit.isChecked(), false)
        if (await fit.isVisible()) await fit.check()
        await p.locator('.pr-export').click()
        await p.locator('.pr-get').waitFor({timeout:150000})
        await p.locator('.pr-get').scrollIntoViewIfNeeded()
        assert(await p.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        await p.locator('dialog').screenshot({path:join(output,engine+'-'+name+'.png')})
        const download = p.waitForEvent('download')
        await p.locator('.pr-get').click()
        const bytes = await readFile(await (await download).path())
        const g = JSON.parse(bytes)
        const record = g.nodes[g.rootNodeIds[0]].metadata.companionScan
        assert.equal(record.hosted, JSON.parse(text).openings?.length ?? 0)
        assert.equal(record.changedWalls.length, 0)
        assert.equal(record.editableWalls, JSON.parse(text).walls.length)
        assert.equal(record.meshFallbacks, 0)
        if (name === 'Office') {
          assert.deepEqual(record.nearbyFaces, [['Wall 3','Wall 7']])
          await p.getByText(/Wall bodies may overlap/).waitFor()
        }
        assert.equal(await readFile(join(host.scansDir,name+'.floor-plan.json'),'utf8'), text)
        await writeFile(join(output,engine+'-'+name+'.pascal.json'), bytes)
        checks.push({engine,name,hash:createHash('sha256').update(bytes).digest('hex'), ...record})
        console.log(engine,name,record.editableWalls,record.hosted,record.unmatchedWalls)
        await p.locator('.pr-close').click()
      }
      assert.deepEqual(errors, [])
    } finally { await b.close() }
  }
  await writeFile(join(output,'audit.json'), JSON.stringify(checks, null, 2))
} finally { await vite?.close(); await host.stop() }
