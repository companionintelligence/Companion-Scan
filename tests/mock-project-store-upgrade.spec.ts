/**
 * `ci-xr-projects` v1 → v4, v2 → v4 and v3 → v4: v2 is the upgrade wave 09 ticket 0007
 * introduced, v3 adds the `pendingFrame` store (src/project/frame-sync.ts) and v4 the
 * `things` store that Home's search reads offline (wave 29's 0013).
 *
 * This database holds the **Place records themselves** — not regenerable session
 * data. A botched `onupgradeneeded` makes an existing user's Places unreadable, and
 * there is no server copy of a Place that was never synced. The ticket calls this out
 * as a risk and asks for the upgrade to be tested against a **populated old
 * database**, not just a fresh one, because a fresh database exercises the
 * creation path and nothing else — every store is missing, so the `contains()`
 * guards that protect real data never even run.
 *
 * tests/unit/node/wp-place-frame-sync.test.ts runs the same upgrades against an
 * in-memory IndexedDB on every `npm run verify` (through `test:wave`, which globs `wp-*.test.ts`).
 * This file is the browser's own.
 *
 * The database name is on CLAUDE.md's protected-identifier list: renaming it
 * orphans every existing user's Places. This test would keep passing through
 * such a rename, so it asserts the name explicitly too.
 *
 * Run: npx playwright test --project=chromium-mock mock-project-store-upgrade
 */
import { test, expect, type Page } from '@playwright/test'
import { ONBOARDING_KEY } from '../src/shared/storage-keys'

const DB_NAME = 'ci-xr-projects'

// The start button can become available before ProjectStore.open() finishes.
// Opening the older DB ourselves in that window can even block the upgrade.
// Observe its version without creating, upgrading or holding a connection.
async function bootAndWaitForUpgrade(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await expect.poll(
    () => page.evaluate(async name => (await indexedDB.databases()).find(entry => entry.name === name)?.version, DB_NAME),
    { timeout: 30_000, message: 'the app upgrades ci-xr-projects to v4' },
  ).toBe(4)
}

/** A Place and a scan as v1 wrote them — the records that must survive. */
const V1_PROJECT = {
  projectId: 'proj-1700000000000',
  name: 'zz-upgrade-fixture',
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  floors: [{ floorId: 'floor-1', name: 'Ground Floor', level: 0, rooms: [{ roomId: 'room-1', name: 'Kitchen' }] }],
}

const V1_SCAN = {
  scanId: 'scan-1700000000000-abcd',
  projectId: 'proj-1700000000000',
  sessionId: 'sess-1700000000000-aaaaaa',
  capturedAt: 1700000000000,
  status: 'complete',
}

test.describe('ci-xr-projects v1 → v4', () => {
  test.setTimeout(120_000)

  test('an existing v1 database keeps its Places and gains the referencePhotos, pendingFrame and things stores', async ({ page }) => {
    await page.context().addInitScript((key) => {
      window.localStorage.setItem(key, '1')
    }, ONBOARDING_KEY)

    // A page on the app's origin that does NOT boot the app, so the v1 fixture
    // is in place before anything opens the database at today's version.
    await page.goto('/camera-check.html')

    const seeded = await page.evaluate(async ({ dbName, project, scan }) => {
      await new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase(dbName)
        del.onsuccess = () => resolve()
        del.onerror = () => reject(del.error)
        del.onblocked = () => resolve()
      })
      // Exactly the v1 schema, written by hand — importing the current
      // ProjectStore would create today's version and test nothing.
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName, 1)
        req.onupgradeneeded = () => {
          const d = req.result
          d.createObjectStore('projects', { keyPath: 'projectId' })
          const s = d.createObjectStore('scans', { keyPath: 'scanId' })
          s.createIndex('byProject', 'projectId', { unique: false })
          s.createIndex('bySession', 'sessionId', { unique: false })
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['projects', 'scans'], 'readwrite')
        tx.objectStore('projects').put(project)
        tx.objectStore('scans').put(scan)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      const version = db.version
      db.close()
      return version
    }, { dbName: DB_NAME, project: V1_PROJECT, scan: V1_SCAN })

    expect(seeded, 'fixture must really be at v1').toBe(1)

    // Boot the app. `ProjectStore.open()` runs during startup and is what
    // performs the upgrade.
    await bootAndWaitForUpgrade(page)

    const after = await page.evaluate(async (dbName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const read = <T>(store: string, key: string) =>
        new Promise<T | null>((resolve, reject) => {
          const req = db.transaction(store, 'readonly').objectStore(store).get(key)
          req.onsuccess = () => resolve((req.result ?? null) as T | null)
          req.onerror = () => reject(req.error)
        })
      const byIndex = <T>(store: string, index: string, key: string) =>
        new Promise<T[]>((resolve, reject) => {
          const req = db.transaction(store, 'readonly').objectStore(store).index(index).getAll(key)
          req.onsuccess = () => resolve(req.result as T[])
          req.onerror = () => reject(req.error)
        })

      const result = {
        version: db.version,
        stores: Array.from(db.objectStoreNames),
        project: await read<{ name: string; floors: unknown[] }>('projects', 'proj-1700000000000'),
        scan: await read<{ sessionId: string }>('scans', 'scan-1700000000000-abcd'),
        scansByProject: (await byIndex<{ scanId: string }>('scans', 'byProject', 'proj-1700000000000')).length,
        photoIndexes: Array.from(
          db.transaction('referencePhotos', 'readonly').objectStore('referencePhotos').indexNames,
        ),
        photoKeyPath: db.transaction('referencePhotos', 'readonly').objectStore('referencePhotos').keyPath,
      }
      db.close()
      return result
    }, DB_NAME)

    expect(after.version).toBe(4)
    expect(after.stores.sort()).toEqual(['pendingFrame', 'projects', 'referencePhotos', 'scans', 'things'])

    // The existing data is the whole point. A v1 Place must come through byte
    // for byte, not merely "the store still exists".
    expect(after.project).toEqual(V1_PROJECT)
    expect(after.scan).toEqual(V1_SCAN)
    // Indexes are re-derived on upgrade in some implementations; a lookup
    // proves the scan is still reachable the way the app reaches it.
    expect(after.scansByProject).toBe(1)

    // And the new stores match what the schema promises.
    expect(after.photoKeyPath).toBe('localKey')
    expect(after.photoIndexes).toEqual(['byProject'])
  })
})

test.describe('ci-xr-projects v2 → v4', () => {
  test.setTimeout(120_000)

  test('an existing v2 database keeps its Places and reference photos and gains the pendingFrame and things stores', async ({ page }) => {
    await page.context().addInitScript((key) => {
      window.localStorage.setItem(key, '1')
    }, ONBOARDING_KEY)
    await page.goto('/camera-check.html')

    const frame = {
      version: 1, createdAt: '2026-11-10T08:00:00.000Z', method: 'two-point-ground', landmark: { x: 0, y: 0, z: 0 },
      headingMarker: { x: 0, y: 0, z: 2.5 }, separationM: 2.5, toleranceM: 0.15, anchorBearingDeg: null,
    }
    const project = { ...V1_PROJECT, spatialFrame: frame }
    const photoBytes = 'jpeg bytes standing in for a reference photo'

    const seeded = await page.evaluate(async ({ dbName, project, scan, photoBytes }) => {
      await new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase(dbName)
        del.onsuccess = () => resolve()
        del.onerror = () => reject(del.error)
        del.onblocked = () => resolve()
      })
      // Exactly the v2 schema, written by hand: importing the current ProjectStore would create today's version and test nothing.
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName, 2)
        req.onupgradeneeded = () => {
          const d = req.result
          d.createObjectStore('projects', { keyPath: 'projectId' })
          const s = d.createObjectStore('scans', { keyPath: 'scanId' })
          s.createIndex('byProject', 'projectId', { unique: false })
          s.createIndex('bySession', 'sessionId', { unique: false })
          const p = d.createObjectStore('referencePhotos', { keyPath: 'localKey' })
          p.createIndex('byProject', 'projectId', { unique: false })
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['projects', 'scans', 'referencePhotos'], 'readwrite')
        tx.objectStore('projects').put(project)
        tx.objectStore('scans').put(scan)
        tx.objectStore('referencePhotos').put({
          localKey: `${project.projectId}:landmark`,
          projectId: project.projectId,
          role: 'landmark',
          blob: new Blob([photoBytes], { type: 'image/jpeg' }),
          thumbDataUrl: 'data:image/jpeg;base64,AAAA',
          capturedAt: '2026-11-10T08:00:00.000Z',
        })
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      const version = db.version
      db.close()
      return version
    }, { dbName: DB_NAME, project, scan: V1_SCAN, photoBytes })
    expect(seeded, 'fixture must really be at v2').toBe(2)

    await bootAndWaitForUpgrade(page)

    const after = await page.evaluate(async (dbName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const read = <T>(store: string, key: string) =>
        new Promise<T | null>((resolve, reject) => {
          const req = db.transaction(store, 'readonly').objectStore(store).get(key)
          req.onsuccess = () => resolve((req.result ?? null) as T | null)
          req.onerror = () => reject(req.error)
        })
      const photo = await read<{ blob: Blob }>('referencePhotos', 'proj-1700000000000:landmark')
      const result = {
        version: db.version,
        stores: Array.from(db.objectStoreNames),
        project: await read<unknown>('projects', 'proj-1700000000000'),
        scan: await read<unknown>('scans', 'scan-1700000000000-abcd'),
        photoText: photo ? await photo.blob.text() : null,
        pendingKeyPath: db.transaction('pendingFrame', 'readonly').objectStore('pendingFrame').keyPath,
      }
      db.close()
      return result
    }, DB_NAME)

    expect(after.version).toBe(4)
    expect(after.stores.sort()).toEqual(['pendingFrame', 'projects', 'referencePhotos', 'scans', 'things'])
    expect(after.project, 'the Place and its frame, byte for byte').toEqual(project)
    expect(after.scan).toEqual(V1_SCAN)
    expect(after.photoText, 'the reference photo bytes').toBe(photoBytes)
    expect(after.pendingKeyPath).toBe('projectId')
  })
})

test.describe('ci-xr-projects v3 → v4', () => {
  test.setTimeout(120_000)

  test('an existing v3 database keeps its Places, photos and waiting frame and gains the things store', async ({ page }) => {
    await page.context().addInitScript((key) => {
      window.localStorage.setItem(key, '1')
    }, ONBOARDING_KEY)
    await page.goto('/camera-check.html')

    const photoBytes = 'jpeg bytes standing in for a reference photo'
    // A frame the server refused for good: the boot sends nothing of it, so the row stays as it was written.
    const waiting = {
      projectId: V1_PROJECT.projectId,
      frame: {
        version: 1, createdAt: '2026-11-10T08:00:00.000Z', method: 'two-point-ground', landmark: { x: 0, y: 0, z: 0 },
        headingMarker: { x: 0, y: 0, z: 2.5 }, separationM: 2.5, toleranceM: 0.15, anchorBearingDeg: null,
      },
      expectedRevision: 0, syncState: 'failed', recordedAt: 1700000000000, updatedAt: 1700000000000, attempts: 3, permanent: true,
    }

    const seeded = await page.evaluate(async ({ dbName, project, scan, photoBytes, waiting }) => {
      await new Promise<void>((resolve, reject) => {
        const del = indexedDB.deleteDatabase(dbName)
        del.onsuccess = () => resolve()
        del.onerror = () => reject(del.error)
        del.onblocked = () => resolve()
      })
      // Exactly the v3 schema, written by hand: the one every phone has before this wave.
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName, 3)
        req.onupgradeneeded = () => {
          const d = req.result
          d.createObjectStore('projects', { keyPath: 'projectId' })
          const s = d.createObjectStore('scans', { keyPath: 'scanId' })
          s.createIndex('byProject', 'projectId', { unique: false })
          s.createIndex('bySession', 'sessionId', { unique: false })
          const p = d.createObjectStore('referencePhotos', { keyPath: 'localKey' })
          p.createIndex('byProject', 'projectId', { unique: false })
          d.createObjectStore('pendingFrame', { keyPath: 'projectId' })
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['projects', 'scans', 'referencePhotos', 'pendingFrame'], 'readwrite')
        tx.objectStore('projects').put(project)
        tx.objectStore('scans').put(scan)
        tx.objectStore('referencePhotos').put({
          localKey: `${project.projectId}:landmark`,
          projectId: project.projectId,
          role: 'landmark',
          blob: new Blob([photoBytes], { type: 'image/jpeg' }),
          thumbDataUrl: 'data:image/jpeg;base64,AAAA',
          capturedAt: '2026-11-10T08:00:00.000Z',
        })
        tx.objectStore('pendingFrame').put(waiting)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      const version = db.version
      db.close()
      return version
    }, { dbName: DB_NAME, project: V1_PROJECT, scan: V1_SCAN, photoBytes, waiting })
    expect(seeded, 'fixture must really be at v3').toBe(3)

    await bootAndWaitForUpgrade(page)

    const after = await page.evaluate(async (dbName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const read = <T>(store: string, key: string) =>
        new Promise<T | null>((resolve, reject) => {
          const req = db.transaction(store, 'readonly').objectStore(store).get(key)
          req.onsuccess = () => resolve((req.result ?? null) as T | null)
          req.onerror = () => reject(req.error)
        })
      const photo = await read<{ blob: Blob }>('referencePhotos', 'proj-1700000000000:landmark')
      const result = {
        version: db.version,
        stores: Array.from(db.objectStoreNames),
        project: await read<unknown>('projects', 'proj-1700000000000'),
        scan: await read<unknown>('scans', 'scan-1700000000000-abcd'),
        photoText: photo ? await photo.blob.text() : null,
        waiting: await read<unknown>('pendingFrame', 'proj-1700000000000'),
        thingsKeyPath: db.transaction('things', 'readonly').objectStore('things').keyPath,
      }
      db.close()
      return result
    }, DB_NAME)

    expect(after.version).toBe(4)
    expect(after.stores.sort()).toEqual(['pendingFrame', 'projects', 'referencePhotos', 'scans', 'things'])
    expect(after.project).toEqual(V1_PROJECT)
    expect(after.scan).toEqual(V1_SCAN)
    expect(after.photoText, 'the reference photo bytes').toBe(photoBytes)
    expect(after.waiting, 'the frame still waiting').toEqual(waiting)
    expect(after.thingsKeyPath).toBe('projectId')
  })
})

test('a late transaction abort is not a save and a forced close permits a retry', async ({ page }) => {
  await page.goto('/camera-check.html')
  const result = await page.evaluate(async () => {
    const url = '/src/project/project-store.ts'
    const { ProjectStore } = await import(/* @vite-ignore */ url) as typeof import('../src/project/project-store.ts')
    const store = new ProjectStore()
    await store.open()
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof original>) {
      const req = original.apply(this, args)
      req.addEventListener('success', () => this.transaction.abort())
      return req
    }
    const aborted = await store.createProject('Incomplete').then(() => false, () => true)
    IDBObjectStore.prototype.put = original
    const db = (store as unknown as { db: IDBDatabase }).db
    db.close()
    db.dispatchEvent(new Event('close'))
    const restored = await store.createProject('Kept').then(record => store.getProject(record.projectId)).catch(() => null)
    return { aborted, restored: restored?.name }
  })
  expect(result).toEqual({ aborted: true, restored: 'Kept' })
})
