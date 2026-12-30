// Optional Khronos validation. Install gltf-validator outside the app and point NODE_PATH at it.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { validateBytes } = require('gltf-validator')

async function validate(dir) {
  const rows = []
  for (const name of fs.readdirSync(join(dir, 'exports')).sort()) {
    if (!name.endsWith('_4k')) continue
    const bytes = fs.readFileSync(join(dir, 'exports', name, 'scan.glb'))
    const { issues } = await validateBytes(bytes)
    const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
    const count = doc.nodes.filter(n => n.extras?.objectId).length
    rows.push({ name, count, errors: issues.numErrors, warnings: issues.numWarnings })
    if (issues.numErrors) console.error(name, issues.messages.slice(0, 3))
  }
  fs.writeFileSync(join(dir, 'validation.json'), JSON.stringify(rows, null, 2))
  console.log(dir, rows.length, 'GLBs', rows.reduce((n,r) => n+r.count,0), 'tags',
    rows.reduce((n,r) => n+r.errors,0), 'errors', rows.reduce((n,r) => n+r.warnings,0), 'warnings')
  assert.equal(rows.length, 15)
  assert.ok(rows.every(r => !r.errors))
}
validate(process.argv[2]).catch(err => { console.error(err); process.exitCode = 1 })
