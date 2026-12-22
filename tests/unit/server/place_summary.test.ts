/**
 * Share > Download > Summary (wave 29's 0015): the Markdown server/world/place_summary.ts writes for a place and for the
 * room of one scan.
 */
import { test } from 'node:test'
import { assertEquals } from './assert.ts'
import { placeSummary, type PlaceSummaryInput } from '../../../server/world/place_summary.ts'

const HOME: PlaceSummaryInput = {
  placeName: 'Home',
  areas: [
    { areaId: 'site', name: 'Home', kind: 'site' },
    { areaId: 'living', name: 'Living room', kind: 'room' },
    { areaId: 'hall', name: 'Hall', kind: 'room' },
    { areaId: 'loft', name: 'Loft', kind: 'room' },
  ],
  scans: [
    { scanId: 's1', capturedAt: '2026-12-13T09:00:00.000Z', areaId: 'living' },
    { scanId: 's2', capturedAt: '2026-12-15T16:20:30.000Z', areaId: 'living' },
    { scanId: 's3', capturedAt: '2026-12-14T10:00:00.000Z', areaId: 'hall' },
    { scanId: 's4', capturedAt: '2026-12-12T10:00:00.000Z', areaId: null },
  ],
  things: [
    { label: 'cabinet', description: 'White, with two doors.', scanId: 's2' },
    { label: 'chair', description: 'Oak.', scanId: 's2' },
    { label: 'Chair', description: 'Green, with arms.', scanId: 's1' },
    { label: 'lamp', description: null, scanId: 's3' },
    { label: 'box', description: null, scanId: 's4' },
  ],
}

test('a place: its rooms in order with their scans and things, the ones with no scan left out, then the scans with no room', () => {
  assertEquals(placeSummary(HOME), [
    '# Home',
    '',
    '2 rooms. 5 things.',
    '',
    '## Living room',
    '',
    'Scanned 2026-12-15 16:20 UTC, 2026-12-13 09:00 UTC. 3 things.',
    '',
    '- Chair (2)',
    '  - Oak.',
    '  - Green, with arms.',
    '- Cabinet: White, with two doors.',
    '',
    '## Hall',
    '',
    'Scanned 2026-12-14 10:00 UTC. 1 thing.',
    '',
    '- Lamp',
    '',
    '## No room',
    '',
    'Scanned 2026-12-12 10:00 UTC. 1 thing.',
    '',
    '- Box',
    '',
  ].join('\n'))
})

test('one scan: its room alone, with every scan of that room', () => {
  assertEquals(placeSummary({ ...HOME, scanId: 's3' }), '# Hall\n\nA room in Home.\n\nScanned 2026-12-14 10:00 UTC. 1 thing.\n\n- Lamp\n')
  assertEquals(placeSummary({ ...HOME, scanId: 's1' })?.split('\n')[0], '# Living room')
})

test('a scan the place does not have gets nothing', () => {
  assertEquals(placeSummary({ ...HOME, scanId: 'other' }), null)
})

test('what a person typed stays words: no heading, link or second line of its own', () => {
  const written = placeSummary({
    ...HOME,
    placeName: '# Home\n[x](http://x.test)',
    things: [{ label: '*lamp*', description: 'one\n# two', scanId: 's3' }],
    scanId: 's3',
  })
  assertEquals(written?.split('\n').slice(2, 3), ['A room in \\# Home \\[x\\](http://x.test).'])
  assertEquals(written?.split('\n').slice(-2), ['- \\*lamp\\*: one \\# two', ''])
})

// The route reads the Place through loadProjects (server/main.ts), which serves a name that is not text as text, or leaves
// out one that cannot be read as text (withTextNames, server/wp-a-projects.ts). An Area with no name used to throw here.
test('a room with no name is written with an empty heading, with the rest of the place as before', () => {
  const unnamed = { ...HOME, areas: HOME.areas.map((area) => (area.areaId === 'hall' ? { areaId: 'hall', kind: 'room' } as unknown as typeof area : area)) }
  const summary = placeSummary(unnamed)!
  assertEquals(summary.split('\n').filter((line) => line.startsWith('## ')), ['## Living room', '## ', '## No room'])
  assertEquals(summary.replace('## \n', '## Hall\n'), placeSummary(HOME))
  assertEquals(placeSummary({ ...unnamed, scanId: 's3' })!.split('\n')[0], '# ')
})

test('an empty place', () => {
  assertEquals(placeSummary({ placeName: 'Workshop', areas: [], scans: [], things: [] }), '# Workshop\n\n0 rooms. 0 things.\n')
})
