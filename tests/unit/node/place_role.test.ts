/** What a link may do in a place (src/viewer/place-role.ts), from the server's two answers that say it. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mayFromLink, mayFromShare, mayFromToken, mayWith, PUBLISH_NEEDS_OWNER_TEXT, PUBLISH_NEEDS_SIGN_IN_TEXT, publishRefusal } from '../../../src/viewer/place-role.ts'
import { canEditPlace } from '../../../src/project/place-list.ts'
import { detailsInWords } from '../../../src/viewer/object-details.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

/** Each element of `html` with an id, and whether it or an element around it carries `data-edit`. */
function editOnly(html: string): Map<string, boolean> {
  const found = new Map<string, boolean>()
  const open: boolean[] = []
  const empty = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
  for (const [, close, name, attrs] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*)>/g)) {
    if (close) {
      open.pop()
      continue
    }
    const edit = /\sdata-edit(?=[\s=/]|$)/.test(attrs!) || open.some(Boolean)
    const id = /\sid="([^"]+)"/.exec(attrs!)?.[1]
    if (id) found.set(id, edit)
    if (!empty.has(name!.toLowerCase()) && !attrs!.trimEnd().endsWith('/')) open.push(edit)
  }
  assert.equal(open.length, 0, 'every element read is closed')
  return found
}

/** A function of `source`, from its `function name(` to the brace that closes it at the start of a line. */
function fn(source: string, name: string): string {
  const start = source.search(new RegExp(`\\bfunction ${name}\\b`))
  assert.ok(start >= 0, name)
  return source.slice(start, source.indexOf('\n}\n', start) + 2)
}

test('an owner and an editor change a place, a commenter adds notes and the rest look', () => {
  assert.deepEqual((['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const).map(mayWith), ['edit', 'edit', 'comment', 'look', 'look'])
})

test('who may change a place is the phone\'s rule, asked of the link\'s role', () => {
  for (const role of ['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const) {
    assert.equal(mayWith(role) === 'edit', canEditPlace({ access: { owned: false, role } }), role)
  }
  assert.match(fn(read('src/viewer/place-role.ts'), 'mayWith'), /canEditPlace\(\{ access: \{ owned: false, role \} \}\)/)
})

test('a link\'s token says its role before the server answers: the server makes each one `<role>-<uuid>`', () => {
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'
  assert.deepEqual((['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const).map((role) => mayFromToken(`${role}-${uuid}`)), ['edit', 'edit', 'comment', 'look', 'look'])
  assert.equal(mayFromToken(''), 'edit', 'a page with no link of its own')
  assert.equal(mayFromToken('some-other-key'), 'edit', 'a token that says nothing')
  assert.equal(mayFromToken(`Viewer-${uuid}`), 'edit')
  assert.match(read('server/main.ts'), /token: `\$\{role\}-\$\{crypto\.randomUUID\(\)\}`/, 'what the server makes')
  // The page starts there, and the top bar and `data-may` say it before the world has loaded.
  const viewer = read('src/viewer/viewer.ts')
  assert.match(viewer, /\nlet may: PlaceMay = mayFromToken\(accessToken\)\n/)
  assert.match(viewer, /\n\}\ndrawMay\(\)\n/)
  assert.match(fn(viewer, 'drawMay'), /document\.body\.dataset\['may'\] = may/)
  assert.match(fn(viewer, 'setMay'), /may = next\n {2}drawMay\(\)/)
})

test('a link\'s role is its own member\'s, the one whose token the server left in the world', () => {
  const members = [{ role: 'owner' as const, token: '' }, { role: 'commenter' as const, token: '' }, { role: 'viewer' as const, token: 'look-key' }]
  assert.equal(mayFromLink(members, 'look-key'), 'look')
  assert.equal(mayFromLink(members, null), 'edit', 'a page with no link of its own')
  assert.equal(mayFromLink(members, 'another'), 'edit', 'a session, which is no member of the world')
  assert.equal(mayFromLink([{ role: 'viewer', token: '' }], ''), 'edit', 'a blanked token is nobody\'s')
})

test('the share route counts the account too: a link that can look is an editor\'s once they sign in', () => {
  assert.equal(mayFromShare(200, 'editor', 'look'), 'edit')
  assert.equal(mayFromShare(403, 'viewer', 'edit'), 'look')
  assert.equal(mayFromShare(403, 'commenter', 'look'), 'comment')
  assert.equal(mayFromShare(401, undefined, 'edit'), 'look', 'no link and nobody signed in, where the server asks for one')
})

test('an answer that says nothing of a role changes nothing', () => {
  for (const known of ['edit', 'comment', 'look'] as const) {
    assert.equal(mayFromShare(500, undefined, known), known)
    assert.equal(mayFromShare(404, undefined, known), known)
    assert.equal(mayFromShare(403, undefined, known), known)
  }
})

test('Publish to Memory is the owner\'s: anyone else the share route names is told why, a page it names nobody waits for the server', () => {
  assert.equal(publishRefusal('owner', false), null)
  assert.equal(publishRefusal('owner', true), null, 'an owner link with sign-in off still publishes')
  assert.equal(publishRefusal('editor', false), "Only the Place's owner can publish it to Memory.")
  for (const role of ['commenter', 'viewer', 'scanner']) assert.equal(publishRefusal(role, false), PUBLISH_NEEDS_OWNER_TEXT, role)
  // With sign-in off the share route answers every caller with no token as the open install's editor. Nobody can sign in
  // to be the owner there: the route says publishing needs sign-in, so the page says the same.
  assert.equal(publishRefusal('editor', true), 'Publishing needs sign-in, which is off on this server.')
  for (const role of [null, undefined, '', 'Owner', 'admin', 3]) {
    assert.equal(publishRefusal(role, false), null, String(role))
    assert.equal(publishRefusal(role, true), null, String(role))
  }
})

test('the words beside Publish to Memory are the publish route\'s own for the same caller', () => {
  const server = read('server/main.ts')
  const quoted = (name: string) => new RegExp(`\\nconst ${name} = (['"])([^\\n]*)\\1\\n`).exec(server)?.[2]
  assert.equal(quoted('PUBLISH_NEEDS_OWNER'), PUBLISH_NEEDS_OWNER_TEXT)
  assert.equal(quoted('PUBLISH_NEEDS_SIGN_IN'), PUBLISH_NEEDS_SIGN_IN_TEXT)
  const route = server.slice(server.indexOf("app.post('/worlds/:slug/scene-graph/publish'"))
  assert.match(route, /worldAccess\(c,current,'owner'\)/, 'the route asks for the owner')
  assert.match(route, /!signInEnabled\(scanAuthCfg\) && heldRole\(caller\) !== 'owner'[^\n]*\n\s*return c\.json\(\{error:PUBLISH_NEEDS_SIGN_IN\},403\)/)
})

test('the page keeps the share route\'s role for the Place on screen and greys Publish to Memory with why beside it', () => {
  const viewer = read('src/viewer/viewer.ts')
  const load = fn(viewer, 'loadShareLinks')
  assert.match(load, /setMay\(mayFromShare\(response\.status, payload\.role, may\)\)\n\s*shareRole = \{ slug, role: response\.ok \? payload\.role : null \}\n\s*sceneAuthoring\.drawPublish\(\)/)
  // An answer for another Place says nothing of the one on screen.
  assert.match(viewer, /publishRefusal: \(\) => publishRefusal\(world && shareRole\?\.slug === world\.shareSlug \? shareRole\.role : null, accountState === 'off'\)/)
  // Sign-in being off is said by whoami, which can answer after the share route.
  assert.match(viewer, /\nvoid refreshAccountChip\(\)\.then\(\(\) => sceneAuthoring\.drawPublish\(\)\)\n/)

  const panel = read('src/viewer/scene-authoring.ts')
  const draw = /const drawPublish = \(\) => \{[\s\S]*?\n {2}\}\n/.exec(panel)?.[0] ?? ''
  assert.match(draw, /button\('publish'\)\.disabled = why !== null/)
  assert.match(draw, /at\('publish-note'\)\.textContent = why \?\? ''/)
  assert.match(draw, /at\('publish-note'\)\.hidden = why === null/)
  // Nobody it refuses is asked the question: the check is the handler's first line, before window.confirm.
  const press = panel.slice(panel.indexOf("button('publish').onclick"))
  assert.match(press, /^button\('publish'\)\.onclick = async \(\) => \{\n\s*if \(drawPublish\(\) !== null\) return\n/)
  assert.ok(press.indexOf('drawPublish()') < press.indexOf('window.confirm('))
  assert.match(panel, /loaded\(world: WorldProject\) \{\n\s*slug = world\.shareSlug\n\s*drawPublish\(\)/)
  // Opening Spatial authoring draws it with what the page knows by then, sign-in being off among it.
  assert.match(panel, /panel\.ontoggle = \(\) => \{\n\s*\/\/[^\n]*\n\s*drawPublish\(\)\n/)

  const page = read('viewer.html')
  assert.match(page, /<button type="button" id="sa-publish" data-edit aria-describedby="sa-publish-note">Publish to Memory<\/button>\n\s*<p id="sa-publish-note" data-edit hidden><\/p>/)
  const edit = editOnly(page)
  assert.equal(edit.get('sa-publish-note'), true, 'the line goes with the button for a link that can only look')
})

test('what is filled in of a thing is said in words, without what its page has already', () => {
  const facts = { name: 'Desk', brand: 'Ikea', condition: 'good' as const, category: 'Furniture', colors: ['white'], lengthMm: 1400, widthMm: 600, heightMm: 750, massG: 22_000, estimatedValue: 90, currency: 'EUR' }
  assert.deepEqual(detailsInWords(facts, 'metric'), [
    { label: 'Category', value: 'Furniture' },
    { label: 'Colours', value: 'white' },
    { label: 'Size L × W × H', value: '140 × 60 × 75 cm' },
    { label: 'Mass', value: '22 kg' },
    { label: 'Value', value: '90 EUR' },
  ])
  assert.deepEqual(detailsInWords({}, 'metric'), [])
})

// ── What the page leaves out for a link that can only look or comment (src/viewer/viewer.ts, setMay) ─────────────────

test('Spatial authoring\'s Remove on a saved overlay or relationship goes with the forms around it', () => {
  // The forms carry `data-edit` in viewer.html. The Remove buttons are drawn into rows, each straight under its row.
  const entry = fn(read('src/viewer/scene-authoring.ts'), 'entry')
  assert.match(entry, /row\.className = 'sa-entry'/)
  assert.match(entry, /row\.append\(remove\)/)
  assert.match(read('public/styles/app.css'), /\.page-viewer\[data-may\] #scene-authoring \.sa-entry > button \{ display: none !important; \}/)
})

test('the corner card\'s Scan and Line up is an editor\'s, like the panel\'s own', () => {
  const card = read('viewer.html').match(/<button[^>]*\bid="room-here-do"[^>]*>/)?.[0]
  assert.ok(card)
  assert.match(card, /\sdata-edit[\s>]/)
})

test('an empty place is drawn again when the share route changes the role', () => {
  const viewer = read('src/viewer/viewer.ts')
  assert.match(fn(viewer, 'setMay'), /if \(world\?\.scans\.length === 0\) showNoScans\(\)/)
  assert.match(fn(viewer, 'showNoScans'), /if \(canEdit\(\)\) showPlaceholder\([^\n]*'Scan this Place'/)
  assert.match(fn(viewer, 'loadWorldProject'), /if \(scopedWorld\.scans\.length === 0\) showNoScans\(\)/)
})

test('the share route is asked again when its request drops in the place\'s load burst', () => {
  const load = fn(read('src/viewer/viewer.ts'), 'loadShareLinks')
  assert.match(load, /await withTransientRetry\(\(\) => fetch\(sharePath\)\)/)
  assert.doesNotMatch(load, /await fetch\(/)
})

test('Place settings has nothing that changes the place for a link that can\'t, and says what is set instead', () => {
  const html = read('viewer.html')
  const page = html.slice(html.indexOf('id="picked-place"'), html.indexOf('id="picked-foot"'))
  const tag = (pattern: string): string => {
    const found = page.match(new RegExp(`<[a-z]+ [^>]*${pattern}[^>]*>`))?.[0]
    assert.ok(found, pattern)
    return found
  }
  for (const id of ['place-name', 'place-address', 'place-bigger', 'place-rooms', 'georef-place-on-map', 'georef-estimate', 'georef-save', 'georef-confirm', 'georef-clear']) {
    assert.match(tag(`id="${id}"`), /\sdata-edit[\s>]/, id)
  }
  assert.match(tag('for="place-kind"'), /\sdata-edit[\s>]/, 'the Type line')
  const viewer = read('src/viewer/viewer.ts')
  const place = fn(viewer, 'placePage')
  assert.match(place, /field\.readOnly = !canEdit\(\)/)
  assert.match(place, /const known = !canEdit\(\) && place \? \[\{ kind: 'facts'/)
  for (const label of ['name', 'type', 'address', 'bigger', 'rooms']) assert.match(place, new RegExp(`label: PLACE_SETTINGS_COPY\\.${label}, value: `), label)
  assert.match(place, /top: known,/)
  // The placement flag's action opens it: not for a link that can't change the place.
  assert.match(fn(viewer, 'renderPlacementFlag'), /if \(canEdit\(\) && \(event\.target as HTMLElement\)\.closest\('\[data-action="replace-by-gps"\]'\)\) locationPanel\?\.open\(\)/)
})

test('External splat shows a splat to a link that can only look without keeping it, and leaves a kept one in the Place', () => {
  const viewer = read('src/viewer/viewer.ts')
  const add = fn(viewer, 'addSplat')
  // Asked before the branch that writes the Place's record of it.
  const look = add.indexOf('if (!kept && !canEdit()) {')
  assert.ok(look > 0 && look < add.indexOf('void keepSplatInPlace('))
  assert.match(add, /setSplatStatus\('Shown in this window only: this link can\\'t keep anything in the Place\.'\)/)
  const list = fn(viewer, 'renderSplatList')
  assert.match(list, /if \(kept\) remove\.dataset\['edit'\] = ''/)
  assert.equal(list.match(/remove\.dataset\['edit'\] = ''/g)?.length, 2, 'a drawn kept splat\'s Remove and a kept row\'s')
  const edit = editOnly(read('viewer.html'))
  for (const id of ['splat-url-input', 'btn-load-splat-url', 'splat-file-input', 'splat-list']) assert.equal(edit.get(id), false, id)
})

test('a scan\'s Advanced keeps what it shows for a link that can only look, without what starts a job', () => {
  const edit = editOnly(read('viewer.html'))
  const shown = [
    'scan-advanced', 'quality-stepper', 'quality-verdict', 'world-export-link', 'lingbot-map-points-toggle', 'lingbot-map-path-toggle',
    'floor-plan-preview', 'btn-floor-plan-map', 'splat-layer-toggle', 'splat-detect-toggle',
  ]
  for (const id of shown) assert.equal(edit.get(id), false, id)
  const jobs = [
    'quality-next', 'guided-section', 'btn-memory-summary', 'queue-section', 'btn-queue-job', 'job-target-plan', 'btn-floor-plan',
    'sensenova-section', 'btn-sensenova-run', 'mac-splat', 'btn-mac-splat-solve', 'btn-mac-splat-send', 'job-target-splat',
    'btn-splat-train', 'splat-check-views', 'splat-check-help', 'splat-detect-prompt', 'btn-splat-detect',
  ]
  for (const id of jobs) assert.equal(edit.get(id), true, id)
})

test('More has no Account while the Account menu is hidden or gone', () => {
  const viewer = read('src/viewer/viewer.ts')
  const draw = fn(viewer, 'drawBarSignIn')
  assert.match(draw, /document\.querySelector<HTMLElement>\('#rest-menu \[data-opens="account-menu"\]'\)/)
  assert.match(draw, /if \(more\) more\.hidden = !account \|\| account\.hidden/)
  // Sign-in off: the menu is taken away, and More's Account with it.
  assert.match(fn(viewer, 'refreshAccountChip'), /document\.getElementById\('account-menu'\)!\.remove\(\)\n {6}drawBarSignIn\(\)\n {6}return/)
  assert.match(read('viewer.html'), /<button [^>]*data-opens="account-menu"/)
})

test('the server\'s part is said as it is: the routes that ask for a role and the ones that ask for none', () => {
  for (const path of ['src/viewer/place-role.ts', 'docs/product/UI_MANUAL.md']) {
    const text = read(path).replace(/\s+/g, ' ')
    assert.doesNotMatch(text, /refuses a save as before|still refuses what isn't allowed/, path)
    assert.match(text, /`\/worlds\/[^`]*`/, path)
    assert.match(text, /`\/projects\/\.\.\.` and `DELETE \/scans\/[^`]+`, which ask for no role/, path)
  }
})

test('the words of an empty place, a room with no scan, a photo and the things in doubt say what is there to a link that can\'t change it', () => {
  const panel = read('src/viewer/home-panel.ts')
  assert.match(panel, /\[noRoomsLine\(host\.canEdit\(\)\)\]/)
  assert.match(panel, /room\.scans === 0 \? notScannedLine\(host\.canEdit\(\)\)/)
  assert.doesNotMatch(panel, /PANEL_COPY\.(scanIt|noRoomsMore)/)
  // Set each time the photo is drawn, so it follows the role.
  const photos = read('src/viewer/photo-inventory.ts')
  const picture = fn(photos, 'renderViewer')
  assert.match(picture, /const positioned = framePosed\(frame\) && frameImageCorners\(frame, 1\) !== null/)
  assert.match(picture, /if \(!positioned \|\| !host\.canEdit\(\) \|\| box\.width <= 0 \|\| box\.height <= 0\) return/)
  assert.match(picture, /image\.title = positioned && host\.canEdit\(\) \? 'Click something with no name to add it' : image\.alt/)
  const viewer = read('src/viewer/viewer.ts')
  assert.match(fn(viewer, 'scanPage'), /thingsToCheck\(doubts, canEdit\(\)\)/)
  const none = fn(viewer, 'showNoScans')
  assert.match(none, /setText\('scan-list-empty', `No scans here yet\. \$\{noScansHint\(\)\}`\)/)
  assert.match(none, /roomView\?\.failed\(`No scans here yet\. \$\{noScansHint\(\)\}`\)/)
  assert.match(fn(viewer, 'buildScanList'), /No scans here yet\. \$\{noScansHint\(\)\}/)
  assert.match(fn(viewer, 'noScansHint'), /canEdit\(\) \? 'Scan a room with your phone or headset, and it appears here\.' : 'Scans made of this place appear here\.'/)
  assert.equal(viewer.match(/phone or headset/g)?.length, 1, 'said in one place')
})
