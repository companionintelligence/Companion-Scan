/** `file`, a path in this repository, from its root and with forward slashes: how the tests name files, on Windows as well. */
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

export function repoPath(file: string): string {
  return relative(ROOT, resolve(ROOT, file)).split(sep).join('/')
}
