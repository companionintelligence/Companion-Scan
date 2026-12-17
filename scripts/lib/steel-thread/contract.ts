/**
 * The client side of the Scan contract (tests/fixtures/scan-contract, read by its README's "How a file reads"): what a
 * request the steel thread sends must fit. The rules are those of tests/unit/server/scan_contract.test.ts, which checks
 * the server against the same files. Nothing here reads the disk; the caller passes the fixtures in.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Fields = Record<string, string>
export type Values = Record<string, Json[]>

interface FieldSpec {
  types: string[]
  optional: boolean
}

function specOf(text: string): FieldSpec {
  const optional = text.endsWith('?')
  return { types: (optional ? text.slice(0, -1) : text).split('|'), optional }
}

function jsonType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

/** The path a field sits under: `a.b` is under `a`, `a[]` under `a`, `a[].b` under `a[]`, and `b` under the document (''). */
function parentOf(path: string): string {
  if (path.endsWith('[]')) return path.slice(0, -2)
  const dot = path.lastIndexOf('.')
  return dot < 0 ? '' : path.slice(0, dot)
}

/**
 * What in `value` does not fit `fields`: a missing required field, a field of another type, and, when `closed` (a
 * request), a field the contract does not list. An object or array with nothing listed under it is not looked into.
 */
export function shapeProblems(value: unknown, fields: Fields, closed: boolean): string[] {
  const specs = new Map(Object.entries(fields).map(([path, text]) => [path, specOf(text)]))
  const members = new Map<string, string[]>()
  for (const path of specs.keys()) {
    if (path.endsWith('[]')) continue
    const parent = parentOf(path)
    members.set(parent, [...(members.get(parent) ?? []), path])
  }
  const problems: string[] = []
  const walk = (node: unknown, path: string): void => {
    const type = jsonType(node)
    if (path !== '') {
      const spec = specs.get(path)
      if (!spec) {
        if (closed) problems.push(`${path} is not in the contract`)
        return
      }
      if (!spec.types.includes(type) && !(type === 'integer' && spec.types.includes('number'))) {
        problems.push(`${path} is ${type}, and the contract says ${spec.types.join('|')}`)
        return
      }
    }
    if (type === 'object') {
      const listed = members.get(path) ?? []
      if (listed.length === 0 && path !== '') return
      const object = node as Record<string, unknown>
      for (const child of listed) {
        const key = child.slice(path === '' ? 0 : path.length + 1)
        if (!(key in object) && !specs.get(child)!.optional) problems.push(`${child} is missing`)
      }
      for (const [key, child] of Object.entries(object)) walk(child, path === '' ? key : `${path}.${key}`)
    } else if (type === 'array') {
      if (path === '' ? !specs.has('[]') : !specs.has(`${path}[]`)) return
      for (const item of node as unknown[]) walk(item, `${path}[]`)
    }
  }
  walk(value, '')
  return problems
}

/** Every value at `path` in `value` (`[]` steps into each element). */
export function valuesAt(value: unknown, path: string): unknown[] {
  const steps: string[] = []
  for (const token of path.split('.')) {
    let name = token
    let arrays = 0
    while (name.endsWith('[]')) {
      name = name.slice(0, -2)
      arrays++
    }
    if (name) steps.push(name)
    for (let i = 0; i < arrays; i++) steps.push('[]')
  }
  let found: unknown[] = [value]
  for (const step of steps) {
    const next: unknown[] = []
    for (const node of found) {
      if (step === '[]') {
        if (Array.isArray(node)) next.push(...node)
      } else if (node && typeof node === 'object' && !Array.isArray(node) && step in node) {
        next.push((node as Record<string, unknown>)[step])
      }
    }
    found = next
  }
  return found
}

/** What in `value` is not one of the values the contract lists for a field. */
export function valueProblems(value: unknown, values: Values | undefined): string[] {
  const problems: string[] = []
  for (const [path, allowed] of Object.entries(values ?? {})) {
    for (const found of valuesAt(value, path)) {
      if (!allowed.some((one) => JSON.stringify(one) === JSON.stringify(found))) {
        problems.push(`${path} is ${JSON.stringify(found)}, not one of ${JSON.stringify(allowed)}`)
      }
    }
  }
  return problems
}

/** Every way `value` fails the contract: its shape and its listed values. An empty list is a value that fits. */
export function contractProblems(value: unknown, fields: Fields, closed: boolean, values?: Values): string[] {
  return [...shapeProblems(value, fields, closed), ...valueProblems(value, values)]
}
