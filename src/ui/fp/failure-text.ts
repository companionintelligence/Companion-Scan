/**
 * What an app says of a request to its Scan server that failed. A login in front of the server may have turned it away,
 * which a phone's page can't tell from no answer (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 * So that login is asked before the server is said to be away.
 */
import { apiBase } from '../../shared/api-base.ts'
import { loginAsks } from '../server-setting.ts'
import { fpButton } from './button.ts'
import { fpErrorCard } from './notices.ts'
import { SERVER_PROBLEM_COPY, serverProblemText } from './problem-copy.ts'
import { serverName } from './sign-in-page.ts'

/** beta-red asks you to sign in again. */
export const signInAsked = (): string => serverProblemText({ kind: 'sign-in' }, serverName(apiBase()))

/** `otherwise`, unless that login asks for a sign-in. `status` is what the request got, 0 for no answer. */
export async function failureText(status: number, otherwise: string): Promise<string> {
  return await loginAsks(status) ? signInAsked() : otherwise
}

/** The card that says so in a page or a sheet, with the button that opens a sign-in. */
export function signInCard(doc: Document, signIn: () => void, next?: string): HTMLElement {
  const button = fpButton(doc, { label: SERVER_PROBLEM_COPY.signIn, onClick: signIn })
  button.classList.add('is-small')
  return fpErrorCard(doc, { message: next ? `${signInAsked()} ${next}` : signInAsked(), actions: [button] })
}
