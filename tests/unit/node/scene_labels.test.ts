/**
 * Scene labels: WebXR, Meta and ARCore names for room structure and furniture, folded onto the editor's
 * semantic tag words.
 *
 * Run: npm run test:scene-labels
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SCENE_TAGS, defaultCategoryForTag, isStructuralTag, labelForArcorePlane, normalizeSceneLabel,
} from '../../../src/shared/scene-labels.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('WebXR and Meta spellings of the same thing give one tag', () => {
  for (const raw of ['wall', 'WALL_FACE', 'wall face', 'INVISIBLE_WALL_FACE']) assert.equal(normalizeSceneLabel(raw).tag, 'wall', raw)
  for (const raw of ['couch', 'COUCH', 'Sofa']) assert.equal(normalizeSceneLabel(raw).tag, 'sofa', raw)
  assert.equal(normalizeSceneLabel('DOOR_FRAME').tag, 'door')
  assert.equal(normalizeSceneLabel('window frame').tag, 'window')
  assert.equal(normalizeSceneLabel('screen').tag, 'tv')
  assert.equal(normalizeSceneLabel('wall art').tag, 'picture')
  assert.equal(normalizeSceneLabel('STORAGE').tag, 'cabinet')
  assert.equal(normalizeSceneLabel('SEAT').tag, 'chair')
})

test('the raw label is kept, the room mesh has no tag, and an unknown single word survives', () => {
  assert.deepEqual(normalizeSceneLabel('WALL_FACE'), { tag: 'wall', raw: 'WALL_FACE' })
  assert.deepEqual(normalizeSceneLabel('global mesh'), { tag: null, raw: 'global mesh' })
  assert.deepEqual(normalizeSceneLabel('OTHER'), { tag: 'unknown', raw: 'OTHER' })
  assert.deepEqual(normalizeSceneLabel('piano'), { tag: 'piano', raw: 'piano' })
  assert.deepEqual(normalizeSceneLabel('grand piano!'), { tag: null, raw: 'grand piano!' })
  assert.deepEqual(normalizeSceneLabel(''), { tag: null, raw: null })
  assert.deepEqual(normalizeSceneLabel(null), { tag: null, raw: null })
})

test('every tag is an editor semantic tag, or the vision prompt\'s "picture"', () => {
  const editor = readFileSync(join(ROOT, 'src/viewer/editor.ts'), 'utf8')
  const block = editor.slice(editor.indexOf('export const SEMANTIC_TAGS'), editor.indexOf('] as const'))
  const semantic = [...block.matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
  for (const tag of SCENE_TAGS) assert.ok(semantic.includes(tag) || tag === 'picture', `${tag} is not in SEMANTIC_TAGS`)
})

test('ARCore planes: walls, the ceiling, the floor near the lowest plane, and unclassed raised surfaces', () => {
  assert.equal(labelForArcorePlane('VERTICAL', 1.2, 0), 'wall')
  assert.equal(labelForArcorePlane('HORIZONTAL_DOWNWARD_FACING', 2.5, 0), 'ceiling')
  assert.equal(labelForArcorePlane('HORIZONTAL_UPWARD_FACING', 0.05, 0), 'floor')
  assert.equal(labelForArcorePlane('HORIZONTAL_UPWARD_FACING', -1.4, null), 'floor')
  assert.equal(labelForArcorePlane('HORIZONTAL_UPWARD_FACING', 0.74, 0), null)
})

test('structure and categories', () => {
  assert.equal(isStructuralTag('wall'), true)
  assert.equal(isStructuralTag('table'), false)
  assert.equal(isStructuralTag(null), false)
  assert.equal(defaultCategoryForTag('sofa'), 'furniture')
  assert.equal(defaultCategoryForTag('tv'), 'electronics')
  assert.equal(defaultCategoryForTag('wall'), undefined)
})
