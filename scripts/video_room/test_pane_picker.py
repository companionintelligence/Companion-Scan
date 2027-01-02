"""Offline picker tests. Set SCAN_PICKER_BROWSER=chromium or webkit for Playwright."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from . import pane_picker, panes
from .test_panes import camera


class PickerTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.train = root/'private-training'
        self.page = root/'picker.html'
        self.manifest = self.train/'transforms.json'
        self.images = self.train/'images'
        self.images.mkdir(parents=True)
        self.frames = []
        for i in range(4):
            row = dict(camera(.4*i, width=1800, height=900), fl_x=1000., fl_y=1000.,
                       file_path=f'images/{i:04d}.png')
            self.frames.append(row)
            image = np.full((900, 1800, 4), [20+i*30, 70, 90, 255], np.uint8)
            cv2.rectangle(image, (720-100*i, 350), (1080-100*i, 550), (230, 240, 245, 255), -1)
            self.assertTrue(cv2.imwrite(str(self.train/row['file_path']), image))
        self.record()

    def record(self):
        self.manifest.write_text(json.dumps(dict(camera_model='PERSPECTIVE', frames=self.frames,
                                                 note='NEVER_EXPOSE_THIS</script>')))

    def test_includes_only_selected_corrected_training_pixels_and_no_paths(self):
        (self.images/'9999.png').write_bytes(b'not part of the training set')
        pane_picker.write_picker(self.train, self.page)
        html = self.page.read_text()
        if os.name == 'posix':
            self.assertEqual(self.page.stat().st_mode & 0o777, 0o600)
        for forbidden in (str(self.train), 'NEVER_EXPOSE_THIS', 'transform_matrix',
                          'images/0000.png', 'localStorage', 'fetch(', 'https:'):
            self.assertNotIn(forbidden, html)
        self.assertIn("default-src 'none'", html)
        script = html.split('<script>')[1].split('</script>')[0]
        self.assertIn("'sha256-"+base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()+"'", html)
        data = json.loads(re.search(r'type="application/json">(.*?)</script>', html, re.S)[1])
        self.assertEqual(data['calibration'], pane_picker.calibration(self.train))
        self.assertEqual(len(data['photos']), 4)
        for i, (w, h, raw) in enumerate(data['photos']):
            self.assertEqual((w, h), (1800, 900))
            jpeg = base64.b64decode(raw, validate=True)
            self.assertTrue(jpeg.startswith(b'\xff\xd8'))
            pixels = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_UNCHANGED)
            self.assertEqual(pixels.shape, (720, 1440, 3))
            np.testing.assert_allclose(pixels[10, 10], [20+30*i, 70, 90], atol=3)
        with self.assertRaises(FileExistsError):
            pane_picker.write_picker(self.train, self.page)
        self.assertEqual(html, self.page.read_text())

    def test_calibration_binds_manifest_and_every_png_byte_in_order(self):
        original = self.manifest.read_bytes()
        raw = [original]+[(self.train/f['file_path']).read_bytes() for f in self.frames]
        digest = hashlib.sha256(b''.join(raw)).hexdigest()
        self.assertEqual(pane_picker.calibration(self.train), digest)
        self.manifest.write_bytes(original+b'\n')
        self.assertNotEqual(pane_picker.calibration(self.train), digest)
        self.manifest.write_bytes(original)
        (self.images/'0003.png').write_bytes(raw[1])
        self.assertNotEqual(pane_picker.calibration(self.train), digest)

    def test_bad_inputs_do_not_leave_a_partial_copy(self):
        for bad in ('../other.png', 'images/0001.png', '/tmp/test.png', None):
            self.frames[-1]['file_path'] = bad
            self.record()
            with self.assertRaises(ValueError):
                pane_picker.write_picker(self.train, self.page)
            self.assertFalse(self.page.exists())
        self.frames[-1]['file_path'] = 'images/0003.png'
        self.record()
        path = self.images/'0003.png'
        invalid = np.zeros((900, 1800, 4), np.uint8)
        self.assertTrue(cv2.imwrite(str(path), invalid))
        with self.assertRaises(ValueError):
            pane_picker.write_picker(self.train, self.page)
        self.assertFalse(self.page.exists())
        path.write_bytes(b'not a png')
        with self.assertRaises(ValueError):
            pane_picker.calibration(self.train)
        if os.name == 'posix':
            path.unlink()
            path.symlink_to(self.images/'0001.png')
            with self.assertRaises(ValueError):
                pane_picker.write_picker(self.train, self.page)
            self.assertFalse(self.page.exists())

    if os.getenv('SCAN_PICKER_BROWSER'):
        def test_offline_browser_round_trip(self):
            engine = os.environ['SCAN_PICKER_BROWSER']
            self.assertIn(engine, ('chromium', 'webkit', 'firefox'))
            pane_picker.write_picker(self.train, self.page)
            for width in ('390', '1366'):
                with self.subTest(engine=engine, width=width):
                    out = subprocess.check_output(
                        ['node', '-e', _BROWSER, engine, self.page.as_uri(), width],
                        cwd=Path(__file__).resolve().parents[2], text=True, timeout=60)
                    doc = json.loads(out)
                    self.assertEqual(doc['calibration'], pane_picker.calibration(self.train))
                    self.assertEqual(len(doc['panes']), 1)
                    views = doc['panes'][0]['views']
                    self.assertEqual([view['frame'] for view in views], [0, 2])
                    np.testing.assert_allclose(views[0]['corners'][0], [720, 350], atol=7)
                    result = panes.triangulate(self.frames, doc)
                    self.assertEqual(len(result), 1)


_BROWSER = """
const assert = require('node:assert/strict')
const [engine,url,width] = process.argv.slice(1)
;(async () => {
  const browser = await require('playwright')[engine].launch()
  try {
    const context = await browser.newContext({offline:true, acceptDownloads:true,
      viewport:{width:Number(width),height:900}})
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => {if (r.url()!==url && !r.url().startsWith('blob:')) errors.push(r.url().slice(0,60))})
    await page.goto(url)
    const photos = page.locator('article img')
    const selects = page.locator('article select')
    await photos.first().waitFor()
    assert.equal(await photos.count(), 2)
    assert(await page.locator('#download').isDisabled())
    assert(await selects.nth(1).locator('option[value="0"]').isDisabled())
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await selects.nth(1).selectOption('1')
    await selects.nth(1).selectOption('2')
    await page.locator('article button').first().click()
    await page.locator('article button').first().click()
    const point = async (i,x,y) => {
      const image = photos.nth(i)
      await image.scrollIntoViewIfNeeded()
      const b = await image.boundingBox()
      await page.mouse.click(b.x+b.width*x/1800,b.y+b.height*y/900)
    }
    const pane = async shift => {
      for (let i=0;i<2;i++) {
        for (const [x,y] of [[720,350],[1080,350],[1080,550],[720,550]]) await point(i,x-200*i+shift,y)
      }
    }
    await point(0,720,350)
    assert(await selects.first().isDisabled())
    await page.click('#undo')
    assert(await selects.first().isEnabled())
    await pane(0)
    await page.click('#add')
    assert(await page.locator('#download').isEnabled())
    await pane(0)
    assert(await page.locator('#add').isDisabled())
    assert.match(await page.textContent('#status'), /already/)
    await page.click('#clear')
    await pane(430)
    await page.click('#add')
    assert.equal(await page.locator('li').count(), 2)
    await page.locator('li button').last().click()
    const [download] = await Promise.all([page.waitForEvent('download'),page.click('#download')])
    assert.equal(download.suggestedFilename(), 'panes.json')
    assert.deepEqual(errors, [])
    process.stdout.write(require('fs').readFileSync(await download.path(), 'utf8'))
    await context.close()
  } finally { await browser.close() }
})().catch(e => {console.error(e);process.exitCode=1})
"""
