/** Build one short-lived private review package from explicitly selected trusted local inputs. */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import sharp from 'sharp'
import {
  applyReviews,
  selection,
  projectScan,
  maxEvidenceBytes,
  evidenceSchema,
} from '../server/agent_mcp/scan_evidence.ts'

async function main() {
  const [input, out] = process.argv.slice(2)
  if (!input || !out) throw Error()
  const json = async (f: string) => JSON.parse(await readFile(f, 'utf8')) as unknown
  const { expires, scans } = selection.parse(await json(input))
  const deadline = Date.parse(expires)
  if (deadline <= Date.now() || deadline > Date.now() + 86400000) throw Error()
  const selected = []
  for (const s of scans) {
    const base = resolve(dirname(input), s.base)
    const photos = []
    for (const { file, frame } of s.photos) {
      const data = await readFile(resolve(dirname(input), file))
      if (data.length > 16 * 1024 * 1024 || data[0] !== 255 || data[1] !== 216) throw Error()
      const jpeg = await sharp(data, { limitInputPixels: 25000000 })
        .rotate()
        .resize(960, 960, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer()
      photos.push({ frame, jpeg: jpeg.toString('base64') })
    }
    const metadata = await json(base + '.json'),
      plan = await json(base + '.floor-plan.json')
    selected.push({
      walk: projectScan(s.scan, metadata, plan, s.objectIds, photos),
      plan,
      metadata,
      ids: s.objectIds,
      review: s.reviewFile ? await json(resolve(dirname(input), s.reviewFile)) : undefined,
    })
  }
  const data = JSON.stringify(evidenceSchema.parse({ expires, scans: applyReviews(selected) }))
  if (Buffer.byteLength(data) > maxEvidenceBytes) throw Error()
  await writeFile(out, data, { mode: 0o600, flag: 'wx' })
  console.log(
    'Exported',
    selected.length,
    'walks with',
    selected.reduce((n, s) => n + s.walk.photos.length, 0),
    'reviewed photos. Expires',
    expires,
  )
}
main().catch(() => {
  console.error(
    'Export failed. Check selection, metric scan sidecars, matching tags, JPEG size, expiry and unused output path. See docs/operations/CHATGPT_BRIDGE.md.',
  )
  process.exitCode = 1
})
