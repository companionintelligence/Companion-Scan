// Synthetic account and camera, real local SQLite receipt and share routes.
// Run from the repository root with the output of render-geometry-pairs.mjs.
import path from 'node:path'
import * as fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { createServer as stub } from 'node:http'
import { once } from 'node:events'
import { registerObservations } from '../../server/observations/routes.ts'
import { ObservationStore } from '../../server/observations/store.ts'
import { Hono } from 'hono'
import { chromium, webkit } from '@playwright/test'
import { createServer } from 'vite'

const [inputs, output] = process.argv.slice(2)
assert(inputs && output, 'Provide rendered room inputs and a new output directory')
fs.mkdirSync(output)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'scan-visits-'))
const api = stub((req,res) => {
  const responses = {'/authenticate/status':{enabled:false},'/projects':[],'/health':{ok:true},
    '/capabilities?versions=0':{pipelines:[]},'/project-locations':[]}
  res.writeHead(Object.hasOwn(responses, req.url) ? 200 : 404, {'Content-Type':'application/json'})
  res.end(JSON.stringify(responses[req.url] ?? {}))
})
api.listen(0,'127.0.0.1')
let vite
try {
  await once(api, 'listening')
  process.env.TAILSCALE_HOSTNAME = 'localhost'
  process.env.API_TARGET = 'http://127.0.0.1:'+api.address().port
  vite = await createServer({cacheDir:path.join(tmp,'cache'),
    server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,watch:null}})
  await vite.listen()
  const base = vite.resolvedUrls.local[0]
  for (const [engine, driver] of [['chromium',chromium],['webkit',webkit]]) {
    const target = path.join(output,engine)
    fs.mkdirSync(target)
    const store = new ObservationStore(path.join(tmp,engine))
    const browser = await driver.launch()
    try {
      const app=new Hono()
      const owner={sub:'scan-simulator',email:'test@example.invalid'}
      registerObservations(app,{store,owner:async()=>owner,matches:c=>c.req.header('X-Scan-Owner')===owner.sub,allowed:()=>true})

      const rows=[]
      const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,colorScheme:'dark',ignoreHTTPSErrors:true,serviceWorkers:'block'})
      const p=await context.newPage()
      await p.route('**/*',route => new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort())
      p.setDefaultTimeout(45000)
      p.on('pageerror',e=>console.log('page error',e.stack?.split('\n').slice(0,4).join(' ')))
      await p.routeWebSocket('**/*',()=>{})
      await p.route('**/authenticate/status',r=>r.fulfill({json:{enabled:true}}))
      await p.route(/\/authenticate\/whoami(?:\?optional=1)?$/,r=>r.fulfill({json:owner}))
      await p.route('**/api/scan/obs**',async r=>{
        const req=r.request()
        const resp=await app.request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()||undefined})
        return r.fulfill({status:resp.status,contentType:'application/json',body:await resp.text()})
      })
      const button=name=>p.getByRole('button',{name,exact:true})
      const snap=name=>p.screenshot({path:path.join(target,name+'.png')})
      await p.goto(base+'?mock=xr8')
      await p.locator('#home-place-meta').waitFor({timeout:40000})
      await snap('home')
      for(const room of fs.readdirSync(inputs).filter(r=>!r.startsWith('.'))){
        const first=path.join(inputs,room,'first','kf-00003.jpg')
        if(!fs.existsSync(first))continue
        await p.locator('#home-ways-more').click()
        await p.locator('#home-quick-capture').click()
        await button('Inbox').waitFor()
        if(!rows.length) await snap('quick')
        const block = route=>route.abort('internetdisconnected')
        if(engine==='webkit')await p.route(/^https?:/,block)
        else await context.setOffline(true)
        await p.locator('[data-obs="photo"]').setInputFiles({name:'view.jpg',mimeType:'image/jpeg',buffer:fs.readFileSync(first)})
        const photo=p.locator('.obs-photo')
        await photo.waitFor()
        await p.waitForFunction(()=>document.querySelector('.obs-photo').width!==300)
        const box=await photo.boundingBox()
        await p.mouse.move(box.x+box.width*.49,box.y+box.height*.47)
        await p.mouse.down()
        await p.mouse.move(box.x+box.width*.59,box.y+box.height*.52)
        await p.mouse.up()
        assert(await button('Undo mark').isEnabled())
        await p.getByLabel('Title',{exact:true}).fill(room+' · first visit')
        await p.getByLabel('Required detail').fill('Check the marked detail')
        await button('Add').click()
        await button('Attach').click()
        await p.getByText('Saved on this device',{exact:true}).waitFor()
        if(engine==='webkit')await p.unroute(/^https?:/,block)
        else await context.setOffline(false)
        await button('Send').click()
        await p.getByText(/Received by server/).waitFor()
        const item=store.list(owner).find(o=>o.title===room+' · first visit')
        const d=store.read(owner,item.id,Date.now())
        assert.equal(d.observation.marks.length,1)
        assert.equal(d.observation.checklist[0].review,'attached')
        await p.locator('.fp-observation .fp-page-body').evaluate(el=>el.scrollTop=0)
        await snap(room)
        await button('Visit brief').click()
        await button('View photo [A]').click()
        await p.locator('.fp-observation img[alt*="Photo A"]').waitFor()
        if(room==='GameRoom') await snap('brief')
        await button('Capture').click()
        await button('Preview & share').click()
        await button('Create 1-hour link').waitFor()
        await p.locator('.fp-observation img[alt*="Photo as"]').waitFor()
        if(room==='GameRoom') await snap('preview')
        await button('Create 1-hour link').click()
        await button('Copy link').waitFor()
        const secret=new URL(await p.locator('input[aria-label="One-hour link"]').inputValue()).hash.slice(1)
        const read=()=>app.request('/api/scan/observation-view',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret})})
        const before=await read()
        assert.equal(before.status,200)
        const evidence=await before.json()
        assert(!JSON.stringify(evidence).includes('Check the marked detail'))
        await button('Stop sharing').click()
        await p.getByText(/Link turned off/).waitFor()
        assert.equal((await read()).status,404)
        await button('Capture').click()
        await button('Done').click()
        rows.push({room,offline:engine==='webkit'?'block HTTP while capturing':'setOffline',receipt:true,marks:d.observation.marks.length,task:d.observation.checklist[0].review,brief:true,preview:true,revoked:true})
        console.log(engine,room,'OK')
        fs.writeFileSync(path.join(target,'rooms.json'),JSON.stringify(rows,null,2))
      }
      assert.equal(rows.length,9)
    } finally {
      store.close()
      await browser.close()
    }
  }
} finally {
  await vite?.close()
  api.close()
  fs.rmSync(tmp,{recursive:true,force:true})
}
