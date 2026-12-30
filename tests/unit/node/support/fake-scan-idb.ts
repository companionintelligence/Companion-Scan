/**
 * A small in-memory IndexedDB for the tests that run the scan store (src/scene/store.ts) for real: the three object
 * stores it creates, requests that take effect when they are made and report on a later task, transactions that commit
 * once every request has reported and undo their writes if one fails, and records copied in and out so no store can
 * reach another's objects. The same shape as the one in wp-store-erase.test.ts and wp-ar-run-reload.test.ts, without the
 * holds and injected failures those use to reach interleavings between two tabs: the tests that use this one ask what
 * was written and what the store does once the browser closes or deletes its database or the disk is full (`lose`,
 * `refuseOpens`, `fullDisk`).
 *
 * Not a test file: it has no `.test.ts` name, so no runner collects it.
 */
type Row = Record<string, unknown>

interface FakeRequest {
  result: unknown
  error: unknown
  onsuccess: (() => void) | null
  onerror: (() => void) | null
  onupgradeneeded?: (() => void) | null
}

interface FakeTx {
  /** The connection it was made on. */
  connection: { closed: boolean, onclose: (() => void) | null }
  pending: number
  state: 'active' | 'done' | 'aborted'
  undo: Array<() => void>
  error: unknown
  oncomplete: (() => void) | null
  onabort: (() => void) | null
  abort(): void
  objectStore(name: string): unknown
}

/** The key path each object store is created with, as src/scene/store.ts declares them. */
const KEY_PATHS: Record<string, string> = { sessions: 'sessionId', captures: 'captureId', tripod: 'id' }

export interface FakeScanIdb {
  /** Installed as the global `indexedDB` that the store opens. */
  factory: unknown
  /** Copies of the rows now in an object store, for checking what was written. */
  rows(storeName: string): Row[]
  /**
   * The browser closing the open connection itself, as it does when the storage under it fails: `close` fires. That
   * connection refuses every transaction from then on. With `deleted` the database goes too, as DevTools' Delete
   * database does, so the next open makes it anew.
   */
  lose(options?: { deleted?: boolean }): void
  /** While true, every open fails, as one does while the storage is still failing. */
  refuseOpens: boolean
  /**
   * While true, the disk is full: a transaction that wrote anything fails as it commits, with QuotaExceededError, and
   * the browser then closes the connection. Opening still works.
   */
  fullDisk: boolean
  /** An IndexedDB clone refusal can throw before put returns a request. */
  beforePut?: (store: string, row: Row) => void
}

export function fakeScanIdb(): FakeScanIdb {
  const stores = new Map<string, Map<unknown, Row>>()
  for (const name of Object.keys(KEY_PATHS)) stores.set(name, new Map())
  const state = { refuseOpens: false, fullDisk: false }

  function settle(tx: FakeTx): void {
    if (tx.state !== 'active' || tx.pending > 0) return
    setTimeout(() => {
      if (tx.state !== 'active' || tx.pending > 0) return
      if (state.fullDisk && tx.undo.length > 0) {
        abort(tx, new DOMException('The disk is full.', 'QuotaExceededError'))
        setTimeout(() => closeConnection(tx.connection), 0)
        return
      }
      tx.state = 'done'
      tx.oncomplete?.()
    }, 0)
  }

  function abort(tx: FakeTx, error: unknown): void {
    if (tx.state !== 'active') return
    tx.state = 'aborted'
    tx.error = error
    for (const undo of tx.undo.reverse()) undo()
    tx.onabort?.()
  }

  function request(tx: FakeTx, run: () => unknown): FakeRequest {
    const req: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null }
    tx.pending++
    let outcome: { ok: true; value: unknown } | { ok: false; error: unknown }
    try {
      if (tx.state !== 'active') throw new Error('transaction is not active')
      outcome = { ok: true, value: run() }
    } catch (error) {
      outcome = { ok: false, error }
    }
    setTimeout(() => {
      if (tx.state === 'active') {
        if (outcome.ok) {
          req.result = outcome.value
          req.onsuccess?.()
        } else {
          req.error = outcome.error
          req.onerror?.()
          abort(tx, outcome.error)
        }
      }
      tx.pending--
      settle(tx)
    }, 0)
    return req
  }

  function storeOf(tx: FakeTx, name: string) {
    const rows = stores.get(name)
    if (!rows) throw new Error('no object store ' + name)
    const keyPath = KEY_PATHS[name] ?? 'id'
    const write = (key: unknown, next: Row | null): void => {
      if (tx.state !== 'active') return
      const before = rows.get(key)
      tx.undo.push(() => {
        if (before) rows.set(key, before)
        else rows.delete(key)
      })
      if (next) rows.set(key, next)
      else rows.delete(key)
    }
    return {
      put: (record: Row) => {
        api.beforePut?.(name, record)
        return request(tx, () => {
          const copy = structuredClone(record)
          write(copy[keyPath], copy)
          return copy[keyPath]
        })
      },
      getAll: () => request(tx, () => [...rows.values()].map((row) => structuredClone(row))),
      // With no key, every row, as a real store's count() does.
      count: (key?: unknown) => request(tx, () => (key === undefined ? rows.size : rows.has(key) ? 1 : 0)),
      delete: (key: unknown) => request(tx, () => {
        write(key, null)
      }),
      openCursor: () => openCursor(tx, rows, write),
    }
  }

  function openCursor(tx: FakeTx, rows: Map<unknown, Row>, write: (key: unknown, next: Row | null) => void): FakeRequest {
    const req: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null }
    const keys = [...rows.keys()]
    let at = 0
    const cursorOn = (key: unknown) => ({
      key,
      value: structuredClone(rows.get(key) as Row),
      delete: () => write(key, null),
      update: (next: Row) => write(key, structuredClone(next)),
      continue: () => walk(),
    })
    const deliver = () => {
      if (tx.state === 'active') {
        while (at < keys.length && !rows.has(keys[at])) at++
        req.result = at < keys.length ? cursorOn(keys[at++]) : null
        req.onsuccess?.()
      }
      tx.pending--
      settle(tx)
    }
    const walk = () => {
      tx.pending++
      setTimeout(deliver, 0)
    }
    tx.pending++
    setTimeout(deliver, 0)
    return req
  }

  /** One connection: its own `closed`, the database's stores. */
  const connect = () => {
    const connection = {
      closed: false,
      onclose: null as (() => void) | null,
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map())
        return {}
      },
      transaction: () => {
        // As a real connection does once it is closing.
        if (connection.closed) throw new DOMException('The database connection is closing.', 'InvalidStateError')
        return newTransaction(connection)
      },
      close: () => { connection.closed = true },
    }
    return connection
  }
  let current = connect()

  /** The browser closing a connection: `close` fires once. */
  function closeConnection(connection: FakeTx['connection']): void {
    if (connection.closed) return
    connection.closed = true
    connection.onclose?.()
  }

  function newTransaction(connection: FakeTx['connection']): FakeTx {
    const tx: FakeTx = {
      connection,
      pending: 0,
      state: 'active',
      undo: [],
      error: null,
      oncomplete: null,
      onabort: null,
      abort: () => abort(tx, new DOMException('Transaction aborted.', 'AbortError')),
      objectStore: (name: string) => storeOf(tx, name),
    }
    settle(tx)
    return tx
  }

  const api: FakeScanIdb = {
    factory: {
      open: (): FakeRequest => {
        const req: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null }
        setTimeout(() => {
          if (state.refuseOpens) {
            req.error = new DOMException('Internal error opening backing store for indexedDB.open.', 'UnknownError')
            req.onerror?.()
            return
          }
          if (current.closed) current = connect()
          req.result = current
          req.onupgradeneeded?.()
          req.onsuccess?.()
        }, 0)
        return req
      },
    },
    rows: (name: string) => [...(stores.get(name)?.values() ?? [])].map((row) => structuredClone(row)),
    lose: (options = {}) => {
      if (options.deleted) stores.clear()
      current.closed = true
      current.onclose?.()
    },
    get refuseOpens() { return state.refuseOpens },
    set refuseOpens(on: boolean) { state.refuseOpens = on },
    get fullDisk() { return state.fullDisk },
    set fullDisk(on: boolean) { state.fullDisk = on },
  }
  return api
}
