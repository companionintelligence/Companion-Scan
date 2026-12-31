import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPersistentAnchorStore,
  type AnchorCapability,
  type AnchorHandle,
} from '../../../src/ar/anchors.ts'
import type { PoseLike } from '../../../src/capture/pose-delta.ts'
import {
  fitGuideRoom,
  guideRoomSession,
  usableGuideMarks,
  validGuideMarks,
  type GuideARRoom,
} from '../../../src/viewer/guide-ar-room.ts'
import { transformPoint } from '../../../src/world/geo.ts'

const marks: GuideARRoom['marks'] = [
  [3, 4],
  [5, 4],
  [4, 5.5],
]
const controls = () =>
  ({
    scope: 'https://memory.example:opaque-review-id',
    marks: structuredClone(marks),
    labels: ['door', 'fridge', 'cabinet'],
    position: [4, 4.55],
    contains: ([x, z]) => x >= 3 && x <= 5 && z >= 4 && z <= 5.5,
    current: () => true,
    save: async () => true,
  }) as GuideARRoom
const tap = ([x, z]: number[]) => ({ x: z - 6, y: -1.6, z: 1 - x })
const samples = () => marks.map(tap)

test('registration recovers a shifted room and a quarter turn without changing its scale', () => {
  assert.ok(validGuideMarks(marks))
  const frame = fitGuideRoom(marks, samples())!
  const at = transformPoint(frame.toXR, { x: 4, y: 0, z: 4.55 })
  assert.ok(Math.abs(at.x + 1.45) < 1e-6 && Math.abs(at.z + 3) < 1e-6)
  const original = transformPoint(frame.toRoom, at)
  assert.ok(Math.abs(original.x - 4) < 1e-6 && Math.abs(original.z - 4.55) < 1e-6)
})
test('reject malformed, tightly bunched, ambiguous or nearly collinear marks and mismatched taps', () => {
  for (const m of [
    [
      [0, 0],
      [0, 0.5],
      [1, 1],
    ],
    [
      [0, 0],
      [1, 0],
      [2, 0.1],
    ],
    [
      [0, 0],
      [Infinity, 0],
      [1, 1],
    ],
    [
      [0, 0],
      [1, 0],
    ],
    Array(3),
  ]) {
    assert.equal(validGuideMarks(m), false)
  }
  const symmetric: GuideARRoom['marks'] = [
    [0, 0],
    [2, 0],
    [1, Math.sqrt(3)],
  ]
  assert.equal(usableGuideMarks(symmetric), false)
  assert.equal(fitGuideRoom(symmetric, symmetric.map(tap)), null)
  const off = samples()
  off[2].y += 0.3
  for (const taps of [
    samples().reverse(),
    off,
    samples().map((p) => ({ ...p, x: -p.x })),
    samples().map((p) => ({ ...p, x: 2 * p.x, z: 2 * p.z })),
  ])
    assert.equal(fitGuideRoom(marks, taps), null)
})
test('a save uses room coordinates, keeps the prior spot until a receipt and rejects out-of-room taps', async () => {
  let ack!: (ok: boolean) => void
  const room = controls()
  const writes: number[][] = []
  room.save = (p) => {
    writes.push(p)
    return new Promise<boolean>((r) => {
      ack = r
    })
  }
  const session = guideRoomSession(room, null)
  session.track(-1.6)
  session.select(tap([3, 4]))
  assert.equal(session.feet(), null)
  session.lost()
  assert.equal(session.track(-1.6), true)
  assert.equal(session.prompt()!.index, 0)
  samples().forEach(session.select)
  const before = session.feet()
  assert.ok(before)
  session.move()
  session.select(tap([20, 4]))
  assert.equal(writes.length, 0)
  session.select(tap([4.5, 5]))
  session.select(tap([3.9, 4.2]))
  assert.equal(writes.length, 1)
  assert.ok(Math.abs(writes[0][0] - 4.5) < 1e-6 && Math.abs(writes[0][1] - 5) < 1e-6)
  assert.deepEqual(session.feet(), before)
  ack(false)
  await Promise.resolve()
  assert.deepEqual(session.feet(), before)
  assert.match(session.detail(), /not confirmed/)
  session.move()
  session.select(tap([4, 4.25]))
  assert.equal(writes.length, 1)
  assert.equal(session.track(-1.25), false)
  assert.equal(session.feet(), null)
})

test('grant loss while saving ignores the late receipt and blocks further placement', async () => {
  const room = controls()
  let calls = 0
  room.position = null
  room.save = async () => {
    calls++
    room.current = () => false
    return true
  }
  const session = guideRoomSession(room, null)
  session.track(-1.6)
  samples().forEach(session.select)
  session.select(tap([4, 5]))
  await Promise.resolve()
  assert.equal(session.feet(), null)
  session.select(tap([4, 5]))
  assert.equal(calls, 1)
})

function capability() {
  let data: PoseLike | null = null
  let restored = 0
  let text: string | null = null
  const store = createPersistentAnchorStore({
    getItem: () => text,
    setItem: (_, v) => {
      text = v
    },
    removeItem: () => {
      text = null
    },
  })
  const anchor = { id: 'temporary' } as AnchorHandle
  const anchors = {
    supportsPersistence: true,
    createAnchor: async (p: PoseLike) => {
      data = p
      return anchor
    },
    anchorPose: () => data,
    release() {},
    requestPersistentHandle: async () => 'runtime-handle',
    restorePersistentAnchor: async (id: string) => {
      restored++
      assert.equal(id, 'runtime-handle')
      return { status: 'restored', handle: anchor }
    },
  } as unknown as AnchorCapability
  return {
    anchors,
    store,
    get: () => data,
    put: (pose: PoseLike | null) => {
      data = pose
    },
    restores: () => restored,
  }
}
async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(done())
}
async function paired() {
  const env = capability()
  const session = guideRoomSession(controls(), env.anchors, env.store)
  session.track(-1.6)
  await until(() => session.needsPoint())
  samples().forEach(session.select)
  await Promise.resolve()
  session.track(-1.6)
  await until(() => env.store.list().length === 1)
  session.dispose()
  return env
}

test('same account can restore after two checks, tracking loss or a shifted anchor hides the guide', async () => {
  const env = await paired()
  const opaque = JSON.stringify(env.store.list())
  for (const privateText of ['fridge', 'opaque-review-id', 'memory.example', '4.55'])
    assert.ok(!opaque.includes(privateText))
  for (const failure of ['pose loss', 'shift', 'tilt']) {
    const original = structuredClone(env.get()!)
    const session = guideRoomSession(controls(), env.anchors, env.store)
    await until(() => {
      session.track(-1.6)
      return session.needsPoint()
    })
    assert.match(session.hint(), /Check 1\/2/)
    assert.equal(session.feet(), null)
    session.select(samples()[0])
    assert.equal(session.feet(), null)
    session.select(samples()[1])
    assert.ok(Math.abs(session.feet()!.x + 1.45) < 1e-6)
    if (failure === 'pose loss') env.put(null)
    if (failure === 'shift') env.get()!.position.x += 0.35
    if (failure === 'tilt') env.get()!.rotation.z = 0.07
    session.track(-1.6)
    assert.equal(session.feet(), null)
    session.dispose()
    env.put(original)
  }
})
test('wrong room, changed controls and another account cannot silently reuse a headset placement', async () => {
  const env = await paired()
  const room = controls()
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  session.select(samples()[1])
  session.track(-1.6)
  assert.equal(session.feet(), null)
  assert.match(session.hint(), /Mark 1\/3/)
  assert.equal(env.restores(), 1)
  room.scope = 'other'
  assert.equal(session.current(), false)
  session.dispose()
  const revised = controls(),
    relabelled = controls()
  revised.marks[2][1] = 5.25
  relabelled.labels[0] = 'sink'
  for (const input of [room, revised, relabelled]) {
    const other = guideRoomSession(input, env.anchors, env.store)
    await until(() => {
      other.track(-1.6)
      return other.needsPoint()
    })
    assert.equal(env.restores(), 1)
    input.marks[0][0] += 0.05
    assert.equal(other.current(), false)
    other.dispose()
  }
})

test('an anchor diagnoses drift but can never move the tapped frame or a guide', async () => {
  const env = await paired()
  const session = guideRoomSession(controls(), env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  // Both measured points are 3 cm to the right of the headset estimate.
  for (const p of samples().slice(0, 2)) session.select({ ...p, x: p.x + 0.03 })
  const before = session.feet()
  assert.ok(before && Math.abs(before.x + 1.42) < 1e-6)
  env.get()!.position.x += 0.045
  session.track(-1.6)
  assert.deepEqual(session.feet(), before)
  env.get()!.position.x += 0.09
  session.track(-1.6)
  assert.equal(session.feet(), null)
  session.dispose()
})

test('revocation during a persistence request discards its late handle', async () => {
  const env = capability()
  const room = controls()
  let complete!: (id: string) => void
  const discarded: string[] = []
  env.anchors.requestPersistentHandle = () =>
    new Promise<string>((r) => {
      complete = r
    })
  env.anchors.deletePersistentAnchor = async (id) => {
    discarded.push(id)
    return true
  }
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  samples().forEach(session.select)
  await Promise.resolve()
  session.track(-1.6)
  room.current = () => false
  complete('unowned-handle')
  await Promise.resolve()
  assert.deepEqual(discarded, ['unowned-handle'])
  assert.equal(env.store.list().length, 0)
  assert.equal(session.feet(), null)
  session.dispose()
})

test('a tiny heading error near the floor marks cannot offset a distant guide', async () => {
  const env = await paired()
  const room = controls()
  room.contains = () => true
  room.position = [4, 14]
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  const [a, b] = samples()
  session.select(a)
  session.select({ ...b, x: b.x + 0.06 })
  session.track(-1.6)
  assert.equal(session.feet(), null)
  assert.match(session.hint(), /Mark 1\/3/)
  session.dispose()
})

test('confirmed cleanup targets this headset and visit, including old marks, without touching Memory', async () => {
  const env = await paired()
  const existing = env.store.list()[0]
  const deleted: string[] = []
  env.anchors.deletePersistentAnchor = async (uuid) => {
    deleted.push(uuid)
    return true
  }
  const room = controls()
  room.save = async () => assert.fail('Local cleanup must not change Memory')
  env.store.save({ ...existing, uuid: 'older-geometry', frameId: 'prior' })
  env.store.save({ ...existing, uuid: 'other-visit', projectId: 'different' })
  env.store.save({ ...existing, uuid: 'other-feature', role: 'landmark' })
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  assert.equal(session.forgetLabel(), 'Forget anchors')
  await session.forget()
  assert.equal(session.forgetLabel(), 'Confirm')
  assert.equal(session.needsPoint(), false)
  session.move() // Cancel
  assert.deepEqual(deleted, [])
  await session.forget()
  await session.forget()
  assert.deepEqual(deleted, ['runtime-handle', 'older-geometry'])
  assert.deepEqual(
    env.store.list().map((e) => e.uuid),
    ['other-visit', 'other-feature'],
  )
  assert.equal(session.forgetLabel(), undefined)
  session.track(-1.6)
  samples().forEach(session.select)
  await Promise.resolve()
  session.track(-1.6)
  await Promise.resolve()
  assert.equal(env.store.list().length, 2)
  assert.ok(session.feet())
  session.dispose()
})

test('a refused deletion retains the local handle and revocation cancels further attempts', async () => {
  const env = await paired()
  let calls = 0
  env.anchors.deletePersistentAnchor = async () => {
    calls++
    return false
  }
  const room = controls()
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  await session.forget()
  await session.forget()
  assert.equal(env.store.list().length, 1)
  assert.match(session.detail(), /Could not confirm/)
  await session.forget()
  room.current = () => false
  await session.forget()
  assert.equal(calls, 1)
  session.dispose()
})

function furnishing(): NonNullable<GuideARRoom['proposal']> {
  return {
    items: [
      {
        id: 'dishwasher',
        kind: 'dishwasher',
        x: 4,
        z: 4.5,
        width: 0.6,
        height: 0.85,
        depth: 0.6,
        projection: 0.6,
        rotation: 0,
        open: true,
      },
    ],
    report: { conflicts: [], warnings: [], gap: null, front: null },
  }
}

test('What if waits for the saved snapshot and three marks, even without a saved guide position', () => {
  const room = controls()
  let ready = false
  room.ready = () => ready
  room.position = null
  room.proposal = furnishing()
  const session = guideRoomSession(room, null)
  assert.equal(session.track(-1.6), false)
  assert.match(session.hint(), /Checking saved design/)
  assert.equal(session.prompt(), undefined)
  samples().forEach(session.select)
  ready = true
  assert.equal(session.track(-1.6), true)
  assert.equal(session.prompt()?.index, 0)
  const [a, b, c] = samples()
  session.select(a)
  session.select(b)
  assert.equal(session.proposalTransform(), null)
  session.select(c)
  assert.equal(session.feet(), null)
  const transform = session.proposalTransform()
  assert.ok(transform)
  const door = transformPoint([...transform], { x: 4, y: 0, z: 5.4 })
  assert.ok(Math.abs(door.x + 0.6) < 1e-6 && Math.abs(door.z + 3) < 1e-6)
  assert.equal(session.track(undefined), false)
  assert.equal(session.proposalTransform(), null)
  session.track(-1.6)
  samples().forEach(session.select)
  assert.ok(session.proposalTransform())
  session.lost()
  assert.equal(session.proposalTransform(), null)
  session.track(-1.6)
  samples().forEach(session.select)
  room.current = () => false
  assert.equal(session.proposalTransform(), null)
  session.dispose()
})

test('a proposal ends when its snapshot is replaced, and a guide-only session never exposes a layout transform', () => {
  for (const proposal of [undefined, furnishing()]) {
    const room = { ...controls(), proposal }
    const session = guideRoomSession(room, null)
    session.track(-1.6)
    samples().forEach(session.select)
    assert.ok(session.feet())
    assert.equal(!!session.proposalTransform(), !!proposal)
    room.proposal = furnishing()
    assert.equal(session.current(), false)
    assert.equal(session.proposalTransform(), null)
    session.dispose()
  }
})

test('reject conflicted, non-finite and outside footprints, including an opened panel alone outside', () => {
  for (const reason of ['conflict', 'nonfinite', 'panel', 'empty']) {
    const room = controls()
    const proposal = furnishing()
    if (reason === 'conflict') proposal.report.conflicts.push('dishwasher')
    if (reason === 'nonfinite') proposal.items[0].width = NaN
    if (reason === 'panel') proposal.items[0].z += 0.2
    if (reason === 'empty') proposal.items = []
    room.proposal = proposal
    assert.throws(() => guideRoomSession(room, null), /Invalid/)
  }
})

test('a restored anchor checks far open-panel corners before showing a proposal and throughout tracking', async () => {
  const env = await paired()
  for (const mode of ['closed', 'open', 'shift']) {
    const room = controls()
    room.contains = () => true
    const proposal = furnishing()
    proposal.items[0].z = 7.5
    proposal.items[0].open = mode !== 'closed'
    room.proposal = proposal
    const session = guideRoomSession(room, env.anchors, env.store)
    await until(() => {
      session.track(-1.6)
      return session.needsPoint()
    })
    const [a, b] = samples()
    const shift = mode === 'shift' ? 0 : 0.03
    session.select({ ...a, x: a.x - shift })
    assert.equal(session.proposalTransform(), null)
    session.select({ ...b, x: b.x + shift })
    assert.equal(!!session.proposalTransform(), mode !== 'open')
    if (mode === 'shift') {
      // A small rotation near the controls, and enough drift at the open door.
      const half = Math.PI / 4 + 0.015
      env.get()!.rotation = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
      assert.equal(session.track(-1.6), false)
      assert.equal(session.proposalTransform(), null)
    }
    if (mode !== 'closed') {
      session.track(-1.6)
      assert.equal(session.prompt()!.index, 0)
    }
    session.dispose()
  }
  assert.equal(env.store.list().length, 1)
  assert.doesNotMatch(JSON.stringify(env.store.list()), /dishwasher/)
})

test('an occupied guide spot is withheld, and only a new clear floor point is saved', async () => {
  const room = controls()
  room.proposal = furnishing()
  room.canStand = ([x]) => x < 3.5
  const writes: number[][] = []
  room.save = async (p) => {
    writes.push(p)
    return true
  }
  const session = guideRoomSession(room, null)
  session.track(-1.6)
  samples().forEach(session.select)
  assert.equal(session.feet(), null)
  assert.ok(session.proposalTransform())
  session.select(tap([4.1, 4.7]))
  assert.match(session.detail(), /clear of the proposed items/)
  assert.equal(writes.length, 0)
  const free = tap([3.2, 4.7])
  session.select(free)
  await Promise.resolve()
  assert.equal(writes.length, 1)
  assert.ok(Math.abs(session.feet()!.x - free.x) < 1e-6)
  assert.deepEqual(room.position, [4, 4.55])
  session.dispose()
})

test('the headset waits for Memory before looking up even a previously saved room anchor', async () => {
  const env = await paired()
  const room = controls()
  room.proposal = furnishing()
  let ready = false
  room.ready = () => ready
  const session = guideRoomSession(room, env.anchors, env.store)
  assert.equal(session.track(-1.6), false)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(env.restores(), 0)
  assert.equal(session.needsPoint(), false)
  ready = true
  await until(() => {
    session.track(-1.6)
    return session.needsPoint()
  })
  assert.equal(env.restores(), 1)
  assert.match(session.hint(), /Check 1\/2/)
  samples().slice(0, 2).forEach(session.select)
  assert.ok(session.proposalTransform())
  ready = false
  assert.equal(session.track(-1.6), false)
  assert.equal(session.proposalTransform(), null)
  assert.equal(session.feet(), null)
  session.dispose()
})

test('tracking resumes only after two fresh taps, even across floor resets and interrupted checks', async () => {
  const env = await paired()
  const room = controls()
  room.proposal = furnishing()
  room.contains = () => true
  const session = guideRoomSession(room, env.anchors, env.store)
  const original = structuredClone(env.get()!)
  await until(() => session.track(-1.6) && session.needsPoint())
  const [a, b] = samples()
  session.select(a)
  session.select(b)
  assert.ok(session.feet() && session.proposalTransform())
  for (const kind of ['anchor', 'floor', 'viewer']) {
    if (kind === 'anchor') {
      env.put(null)
      assert.equal(session.track(-1.6), false)
      env.put(original)
    } else if (kind === 'floor') {
      assert.equal(session.track(undefined), false)
    } else session.lost()
    assert.equal(session.feet(), null)
    assert.equal(session.proposalTransform(), null)
    session.track(-1.6)
    assert.match(session.hint(), /Check 1\/2/)
    session.select(a)
    assert.equal(session.feet(), null)
    session.lost()
    session.track(-1.6)
    assert.match(session.hint(), /Check 1\/2/)
    session.select(a)
    session.select(b)
    assert.ok(session.feet() && session.proposalTransform())
    assert.equal(env.restores(), 1)
  }
  session.lost()
  env.get()!.position.x += 0.4
  session.track(-1.6)
  session.select(a)
  session.track(-1.6)
  assert.match(session.hint(), /Mark 1\/3/)
  assert.equal(session.feet(), null)
  assert.equal(session.proposalTransform(), null)
  session.dispose()
})

test('device save failure offers a single-flight retry without moving or saving the guide', async () => {
  const env = capability()
  const room = controls()
  room.save = async () => assert.fail('Anchor repair may not change a Memory record')
  let calls = 0
  let done!: (value: string) => void
  env.anchors.requestPersistentHandle = async () => {
    if (++calls === 1) return null
    return new Promise((resolve) => {
      done = resolve
    })
  }
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => session.track(-1.6) && session.needsPoint())
  samples().forEach(session.select)
  await until(() => session.track(-1.6) && session.canRemember())
  const first = session.feet()
  assert.ok(first)
  assert.match(session.detail(), /Session only/)
  session.remember()
  session.remember()
  assert.equal(calls, 2)
  assert.equal(session.canRemember(), false)
  assert.equal(session.forgetLabel(), undefined)
  assert.match(session.detail(), /Checking/)
  done('runtime-handle')
  await until(() => env.store.list().length === 1)
  assert.match(session.detail(), /saved on this headset/)
  assert.equal(session.forgetLabel(), 'Forget anchors')
  assert.deepEqual(session.feet(), first)
  session.dispose()
})

test('a local write without a readable receipt never claims that the anchor survived', async () => {
  const env = capability()
  const deleted: string[] = []
  env.store.save = () => ({ ok: true })
  env.anchors.deletePersistentAnchor = async (id) => {
    deleted.push(id)
    return true
  }
  const session = guideRoomSession(controls(), env.anchors, env.store)
  await until(() => session.track(-1.6) && session.needsPoint())
  samples().forEach(session.select)
  await until(() => session.track(-1.6) && session.canRemember())
  assert.deepEqual(deleted, ['runtime-handle'])
  assert.match(session.detail(), /Session only/)
  assert.equal(session.forgetLabel(), undefined)
  assert.ok(session.feet())
  session.dispose()
})

test('an unavailable persistent anchor falls back to three marks and respects the refusal grace period', async () => {
  const env = await paired()
  const kept = env.store.list()[0]
  const old = { ...kept, savedAtMs: Date.now() - 10 * 86400000 }
  env.store.save(old)
  env.store.save({ ...old, uuid: 'elsewhere', role: 'other' })
  for (const [index, status] of (['refused', 'no-answer', 'refused', 'refused'] as const).entries()) {
    const session = guideRoomSession(
      controls(),
      { ...env.anchors, restorePersistentAnchor: async () => ({ status }) },
      env.store,
    )
    await until(() => session.track(-1.6) && session.needsPoint())
    assert.match(session.hint(), /Mark 1\/3/)
    const ours = env.store.list().find((e) => e.uuid === kept.uuid)
    assert.equal(ours?.refusals, [1, 1, 2, undefined][index])
    assert.equal(env.store.list().find((e) => e.uuid === 'elsewhere')?.refusals, undefined)
    if (index === 3) {
      assert.equal(ours, undefined)
      samples().forEach(session.select)
      await until(() => session.track(-1.6) && !!session.forgetLabel())
      assert.match(session.detail(), /saved on this headset/)
    }
    session.dispose()
  }
})

test('a handle reassigned while restore or deletion is pending belongs only to the new record', async () => {
  for (const action of ['restore', 'delete']) {
    const env = await paired()
    const record = env.store.list()[0]
    const replacement = { ...record, projectId: 'other-owner' }
    const restore = env.anchors.restorePersistentAnchor
    if (action === 'restore')
      env.anchors.restorePersistentAnchor = async (uuid) => {
        env.store.save(replacement)
        return restore(uuid)
      }
    else
      env.anchors.deletePersistentAnchor = async () => {
        env.store.save(replacement)
        return true
      }
    const session = guideRoomSession(controls(), env.anchors, env.store)
    await until(() => session.track(-1.6) && session.needsPoint())
    if (action === 'delete') {
      await session.forget()
      await session.forget()
      session.track(-1.6)
    }
    assert.match(session.hint(), /Mark 1\/3/)
    assert.deepEqual(env.store.list(), [replacement])
    assert.equal(session.forgetLabel(), undefined)
    session.dispose()
  }
})

test('forgetting the active anchor in another tab hides the layout and suppresses automatic recreation', async () => {
  const env = await paired()
  const room = controls()
  room.contains = () => true
  room.proposal = furnishing()
  const session = guideRoomSession(room, env.anchors, env.store)
  await until(() => session.track(-1.6) && session.needsPoint())
  const [a, b] = samples()
  session.select(a)
  session.select(b)
  assert.ok(session.feet() && session.proposalTransform())
  session.storageChanged()
  assert.ok(session.feet())
  env.store.remove('runtime-handle')
  session.storageChanged()
  assert.equal(session.feet(), null)
  assert.equal(session.proposalTransform(), null)
  session.track(-1.6)
  samples().forEach(session.select)
  await until(() => session.track(-1.6) && session.canRemember())
  assert.equal(env.store.list().length, 0)
  session.remember()
  await until(() => env.store.list().length === 1)
  session.dispose()
})
