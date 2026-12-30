// Run from the repository root after building this optional workspace.
const { chromium } = require('@playwright/test')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname,'dist')
const [file, output] = process.argv.slice(2)
assert(file && output && fs.existsSync(path.join(root,'index.html')))
const source = JSON.parse(fs.readFileSync(file))
fs.mkdirSync(output)
const srv = http.createServer((req,res) => {
  const name = req.url.split('?')[0]
  const p = path.resolve(root, '.'+(name==='/'?'/index.html':name))
  if (!p.startsWith(root+path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404)
    return res.end()
  }
  const mime = {'.js':'application/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm'}
  res.setHeader('Content-Type', mime[path.extname(p)] || 'application/octet-stream')
  fs.createReadStream(p).pipe(res)
})
srv.listen(0,'127.0.0.1',async () => {
  let browser
  try {
    const url = 'http://127.0.0.1:'+srv.address().port+'/'
    browser = await chromium.launch({args:['--enable-unsafe-webgpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']})
    const page = await browser.newPage({viewport:{width:1400,height:900}})
    page.setDefaultTimeout(90000)
    const errors = [], outbound = []
    page.on('pageerror',e => errors.push(e.message))
    await page.route('**/*',r => {
      if (r.request().url().startsWith(url)) return r.continue()
      outbound.push(r.request().method())
      return r.abort()
    })
    await page.goto(url)
    const input = page.getByLabel('Open Scan scene')
    await input.setInputFiles({name:'bad.json', mimeType:'application/json',buffer:Buffer.from('{}')})
    await page.getByText('Choose the .pascal.json', {exact:false}).waitFor()
    await input.setInputFiles(file)
    await page.getByLabel('Level name').fill('Local review')
    await page.getByText('Wall 1',{exact:true}).first().waitFor()
    const [download] = await Promise.all([page.waitForEvent('download'),page.locator('.savecopy').click()])
    const copy = path.join(output,'edited.pascal.json')
    await download.saveAs(copy)
    const edited = JSON.parse(fs.readFileSync(copy))
    assert.equal(Object.values(edited.nodes).find(n=>n.type==='level').name,'Local review')
    for (const wall of Object.values(source.nodes).filter(n=>n.type==='wall')) {
      assert.equal(edited.nodes[wall.id].type,'wall')
      assert.equal(edited.nodes[wall.id].height,wall.height)
    }
    await page.evaluate(async () => { await document.fonts.ready })
    await page.waitForTimeout(3500) // Pascal animates the first transition from site to building.
    const visibleLabel = page.locator('button[class~="bg-neutral-950/75"]').first()
    if (await visibleLabel.count()) {
      assert.notEqual(await visibleLabel.evaluate(el => getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
    }
    await page.screenshot({path:path.join(output,'editor.png')})
    assert.deepEqual(errors,[])
    assert.deepEqual(outbound,[])
    console.log('Local edit retained source wall IDs and heights. No requests left the origin.')
  } finally { await browser?.close(); srv.close() }
})
