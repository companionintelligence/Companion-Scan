/**
 * Writes public/tag-menu.json: the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27, ticket 0004) as
 * data, beside the app's other static files, so the Unity app reads the menu the web scanners and the editor offer
 * rather than keep a copy by hand. Vite serves it at /tag-menu.json and copies it into the build.
 *
 * The module is the one source. tests/unit/server/thing_categories.test.ts fails while the file differs from it, so a
 * change to the menu is a change to the module followed by this script.
 *
 * Run: npm run gen:tag-menu
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NO_CATEGORY_GROUP, OTHER_LABEL, TAG_MENU, type TagMenuGroup } from '../src/shared/thing-categories.ts'

export const TAG_MENU_FILE = resolve(import.meta.dirname, '../public/tag-menu.json')

/** What the file holds: the menu's groups in order, and the two words a reader needs to draw them. */
export interface TagMenuDocument {
  about: string
  /** The catch-all label, in every group. */
  otherLabel: string
  /** The name of the group whose `category` is null. */
  noCategoryGroup: string
  groups: readonly TagMenuGroup[]
}

export function tagMenuDocument(): TagMenuDocument {
  return {
    about: 'The one tag menu: Companion Memory\'s categories as groups, quick ones first, each with the labels filed '
      + 'under it. A label picked in a group is written with the group\'s category as its `category` fact (none for the '
      + 'group whose category is null). Generated from src/shared/thing-categories.ts (TAG_MENU) by npm run '
      + 'gen:tag-menu; do not edit by hand.',
    otherLabel: OTHER_LABEL,
    noCategoryGroup: NO_CATEGORY_GROUP,
    groups: TAG_MENU,
  }
}

/** The file's text: two-space JSON and a final newline. */
export function tagMenuFileText(): string {
  return `${JSON.stringify(tagMenuDocument(), null, 2)}\n`
}

if (import.meta.main) {
  writeFileSync(TAG_MENU_FILE, tagMenuFileText())
  console.log(`wrote ${TAG_MENU_FILE}: ${TAG_MENU.length} groups`)
}
