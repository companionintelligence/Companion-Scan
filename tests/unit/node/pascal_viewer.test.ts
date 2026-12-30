import { test } from 'node:test'
import assert from 'node:assert/strict'
import { publicPascalViewer } from '../../../src/viewer/pascal-viewer.ts'

test('a public Pascal project has only the read-only embed and camera options', () => {
  for (const id of ['A_b-1', 'p'.repeat(128)]) {
    const viewer = publicPascalViewer(' https://editor.pascal.app/viewer/' + id + '/ ')
    assert.equal(viewer?.project, id)
    assert.equal(viewer.url.href, 'https://editor.pascal.app/viewer/' + id + '?embed=1&camera=saved')
  }
})

test('refuse other origins, private links, paths, normalization and user parameters', () => {
  for (const link of [
    'http://editor.pascal.app/viewer/1', 'https://editor.pascal.app.example.org/viewer/1',
    'https://editor.pascal.app@other.example/viewer/1', 'https://editor.pascal.app/editor/1',
    ...['', '/', '../viewer/1', 'x/2', 'x?token=hidden', 'x#pass', 'x%2fy', 'x\ny', 'p'.repeat(129)]
      .map(suffix => 'https://editor.pascal.app/viewer/' + suffix),
  ]) assert.equal(publicPascalViewer(link), undefined)
})
