/**
 * The names the editor's "Part of a bigger place" fields offer and match (src/viewer/viewer.ts): every building or floor
 * a Place, its hierarchy fields, its Areas or its floors name.
 *
 * Each name is read through `textOf` (./html.ts). The server takes only text for these since it refused anything else
 * (`placeBodyError`, server/wp-a-projects.ts), but a Place saved before that, or written by hand, can name a floor 5,
 * and one such name must not stop the editor loading.
 *
 * DOM-free: tests/unit/node/web_markup_escaping.test.ts reads it.
 */
import type { Project } from '../world/types.ts'
import { textOf } from './html.ts'

/** A name as the fields compare it: trimmed, any case. */
export function normalizedHierarchyName(value: unknown): string {
  return textOf(value).trim().toLocaleLowerCase()
}

/** Every building (or floor) name the Places hold, once each, sorted. */
export function hierarchyNameCandidates(projects: readonly Project[], kind: 'building' | 'floor'): string[] {
  const names = new Set<string>()
  const add = (value: unknown): void => {
    const name = textOf(value).trim()
    if (name) names.add(name)
  }
  for (const project of projects) {
    add(kind === 'building' ? project.buildingName : project.floorName)
    if (project.placeType === kind) add(project.name)
    for (const area of project.areas ?? []) {
      if (area.kind === kind) add(area.name)
    }
    if (kind === 'floor') {
      for (const floor of project.floors ?? []) add(floor.name)
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}
