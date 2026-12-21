import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { edits, formats } from './plan.mjs'
import { sha, save } from './audio.mjs'

const json = (f) => JSON.parse(readFileSync(f))
const run = (name, ...args) => execFileSync(name, args, { encoding: 'utf8' })
const ff = (...args) => run('ffmpeg', '-v', 'error', '-y', '-nostdin', '-xerror', ...args)
const rev = (dir) => run('git', '-C', dir, 'rev-parse', 'HEAD').trim()

export async function verifyMovies({ common, engine, output, scan, waitForEncoder }) {
  const src = join(common, 'packages/video-kit/src')
  const { verify } = await import(join(engine, 'tools/product-video/promos/render.mjs'))
  const { checkRights } = await import(join(engine, 'lib/rights.mjs'))
  const { measure, silenceSpans } = await import(join(src, 'loudness.ts'))
  const { promoCaptions, promoCanvas } = await import(join(src, 'promo.ts'))
  const rights = checkRights(
    [
      { id: 'studio-and-window-camera-stills', kind: 'footage' },
      { id: 'app-artwork-and-interface', kind: 'footage' },
      { id: 'kokoro-voice', kind: 'audio' },
      {
        id: 'score',
        kind: 'music',
        rights: { licence: 'owned', source: 'Brand Studio procedural score.py without samples' },
      },
    ],
    { purpose: 'publish' },
  )
  const at = (name) => join(output, name)
  const capture = json(at('work/ui/capture.json'))
  assert.deepEqual(capture.blocked, [])
  const report = {
    approved: false,
    rights,
    common: rev(common),
    studio: rev(engine),
    scan: rev(scan),
    capture,
    plates: json(new URL('plates.json', import.meta.url)),
    frames: 0,
    films: [],
  }
  report.screens = Object.fromEntries(
    Object.keys(capture.shots).map((key) => [key, sha(at('work/ui/' + key + '.png'))]),
  )
  for (const { id, title, shots } of edits) {
    const dir = at('work/' + id)
    const plan = json(join(dir, 'plan.json'))
    const cues = json(join(dir, 'cues.json'))
    const takes = json(join(dir, 'takes.json'))
    for (const [key, filename] of [
      ['plan', 'plan.json'],
      ['voice', 'dialogue.wav'],
      ['master', 'master.m4a'],
    ])
      assert.equal(sha(join(dir, filename)), takes[key])
    assert.equal(id, plan.story)
    assert.equal(plan.frames, 450)
    assert.equal(plan.shots.length, shots.length)
    assert.deepEqual(plan.check.errors, [])
    const film = { id, title, seconds: plan.seconds, cues, versions: {} }
    for (const [i, [key, plate, text, frames, read]] of shots.entries()) {
      const shot = plan.shots[i]
      assert.deepEqual(
        [shot.id, shot.plate, shot.text, shot.frames, shot.read],
        [key, plate, text, frames, read ?? text.replaceAll('\n', ' ')],
      )
    }
    assert.equal(promoCaptions(plan, cues), readFileSync(at(id + '.vtt'), 'utf8'))
    ff('-i', at(id + '.vtt'), at(id + '.srt'))
    for (const form of formats) {
      const stem = id + '-' + form,
        file = at(stem + '.mp4')
      await waitForEncoder?.(stem)
      const { streams } = JSON.parse(run('ffprobe', '-v', 'error', '-show_streams', '-of', 'json', file))
      const audio = measure(file)
      const silence = silenceSpans(file, { minSeconds: 0.8 })
      assert.deepEqual(silence.spans, [])
      verify(streams, promoCanvas(form), plan, audio)
      const video = streams.find((s) => s.codec_type === 'video')
      assert.equal(video.color_space, 'bt709')
      const progress = ff(
        '-threads',
        '2',
        '-i',
        file,
        '-progress',
        'pipe:1',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-f',
        'null',
        '-',
      )
      const frames = Number([...progress.matchAll(/^frame=\s*(\d+)$/gm)].at(-1)?.[1])
      assert.equal(frames, plan.frames)
      ff('-ss', '1.5', '-i', file, '-frames:v', '1', '-q:v', '2', at(stem + '.jpg'))
      film.versions[form] = {
        file: stem + '.mp4',
        frames,
        size: [video.width, video.height],
        audio,
        sha256: sha(file),
        bytes: statSync(file).size,
      }
      report.frames += frames
      console.log(stem, frames, audio)
    }
    report.films.push(film)
  }
  const page = readFileSync(new URL('player.html', import.meta.url), 'utf8')
  const data = JSON.stringify(report.films).replaceAll('<', '\\u003c')
  writeFileSync(
    at('index.html'),
    page.replace('/*__FILMS__*/[]', () => data),
  )
  save(at('qa/manifest.json'), report)
  return report
}

export async function playback({ scan, output }) {
  const { chromium } = createRequire(join(scan, 'package.json'))('playwright')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const results = []
    for (const [width, height, shape] of [
      [1366, 855, 'landscape'],
      [390, 844, 'portrait'],
    ]) {
      const page = await browser.newPage({ viewport: { width, height } })
      page.setDefaultTimeout(35000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.context().setOffline(true)
      await page.goto(pathToFileURL(join(output, 'index.html')).href)
      for (const [i, { id }] of edits.entries()) {
        await page.locator('nav button').nth(i).click()
        await page.waitForFunction(
          (stem) =>
            document.querySelector('video').src.endsWith(stem + '.mp4') &&
            document.querySelector('video').readyState >= 2,
          id + '-' + shape,
        )
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        assert.equal(await page.locator('#lines button').count(), 5)
        if (i === 0)
          await page.screenshot({ path: join(output, 'qa', shape + '-player.png'), fullPage: true })
        const ok = await page.locator('video').evaluate(async (v) => {
          v.muted = true
          v.currentTime = 0
          v.playbackRate = 2
          await v.play()
          return v.duration === 15
        })
        assert.ok(ok)
        await page.waitForFunction(() => document.querySelector('video').ended)
        const [frames, dropped] = await page.locator('video').evaluate((v) => {
          const q = v.getVideoPlaybackQuality()
          return [q.totalVideoFrames, q.droppedVideoFrames]
        })
        assert.ok(frames > 0)
        await page.locator('#lines button').nth(2).click()
        await page.waitForFunction(() => document.querySelector('video').currentTime >= 5)
        await page.locator('video').evaluate((v) => v.pause())
        results.push({ id, shape, width, height, frames, dropped })
      }
      const alternate = shape === 'portrait' ? 'landscape' : 'portrait'
      await page.locator('#' + alternate).click()
      await page.waitForFunction(
        (s) =>
          document.querySelector('video').src.endsWith(s + '.mp4') &&
          document.querySelector('video').readyState >= 2 &&
          document.querySelector('video').currentTime >= 5,
        alternate,
      )
      await page.close()
      assert.deepEqual(errors, [])
    }
    save(join(output, 'qa/playback.json'), {
      browser: browser.version(),
      speed: 2,
      muted: true,
      offline: true,
      results,
    })
  } finally {
    await browser.close()
  }
}
