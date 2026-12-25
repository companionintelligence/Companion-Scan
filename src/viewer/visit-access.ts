import type { WhoAmI } from '../ui/account-chip.ts'

/**
 * What Compare visits says when the server refuses the comparison. The server compares only for a signed-in person or
 * a saved Place's editing grant, even with sign-in off (server/main.ts, `registerSceneAgent`'s `canEdit`). There the
 * page can move and rename things with no link, so it says which link lets it compare and where that link is. A page
 * opened with a link the server refused holds one that can't edit. Share isn't shown there, so it asks for editor access.
 */
export function compareRefused(signIn: WhoAmI, link: boolean): string {
  return signIn === 'off' && !link
    ? 'With sign-in off, comparing visits needs this Place’s Can edit link. Copy it from Share, open it and compare again.'
    : 'Open this Place with editor access.'
}
