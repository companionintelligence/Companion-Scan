/**
 * A test page's own list of permissions replaces the project's (playwright.config.ts), so it has to name what a walk needs
 * itself (tests/support/walk-permissions.ts): refused motion access, the app opens no camera. An empty list is the test of a
 * browser that grants nothing.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/walk_permissions.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WALK_PERMISSIONS } from '../../support/walk-permissions.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

test('a test page that is given permissions of its own is still given the ones a walk asks for', () => {
  const files = globSync(['playwright*.config.ts', 'tests/*.spec.ts', 'tests/support/*.{ts,mjs}', 'scripts/*.mjs', 'video/campaign/*.mjs'], { cwd: ROOT })
  const lists = files.flatMap((file) => [...readFileSync(join(ROOT, file), 'utf8').matchAll(/\bpermissions: (WALK_PERMISSIONS|\[[^\]]*\])/g)]
    .map(([, list]) => ({ file, list: list! })))
  assert.ok(lists.length > 4, 'the lists are found')
  const short = lists.filter(({ list }) => list !== '[]' && !list.includes('WALK_PERMISSIONS') && !WALK_PERMISSIONS.every((name) => list.includes(`'${name}'`)))
  assert.deepEqual(short, [])
})
