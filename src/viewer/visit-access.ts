import type { WhoAmI } from '../ui/account-chip.ts'

/**
 * What Compare visits says when the server refuses the comparison. The server compares only for a signed-in person or
 * a saved Place's editing grant, even with sign-in off (server/main.ts, `registerSceneAgent`'s `canEdit`). With sign-in
 * on, or when the page can't tell, it says the two ways to editor access. With sign-in off the page can move and rename
 * things with no link, so it says which link lets it compare and where that link is. A page opened with a link the
 * server refused holds one that can't edit. Share isn't shown there and nobody can sign in, so it asks for the link alone.
 */
export function compareRefused(signIn: WhoAmI, link: boolean): string {
  if (signIn !== 'off') {
    return 'Compare visits needs editor access. Sign in as an editor or open the Place’s “Can edit” link, even if other edits work without signing in.'
  }
  return link
    ? 'Compare visits needs editor access. Open the Place’s “Can edit” link.'
    : 'With sign-in off, comparing visits needs this Place’s Can edit link. Copy it from Share, open it and compare again.'
}
