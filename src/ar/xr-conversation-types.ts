/** The panel layout is also imported by server-side room replays. Keep it free of browser dependencies. */
export type ChatAction = 'chat-overview' | 'chat-focus' | 'chat-ready' | 'chat-change' | 'chat-next' |
  'chat-mic' | 'chat-send' | 'chat-discard' | 'chat-again' | 'chat-read' | 'chat-stop' | 'chat-find' | 'chat-rescan' | 'chat-check' |
  'chat-follow' | 'chat-clear' | 'chat-hold' | 'chat-release' | 'chat-look' | 'chat-held' | 'chat-selected' | 'chat-guide' |
  'chat-retry-pin' | 'chat-aim-help' | 'chat-model' | 'chat-prev-model' | 'chat-next-model' | 'chat-use-model' |
  'chat-things' | 'chat-scan-next'
export type Choice = { action: ChatAction; label: string }
export interface ConversationPage {
  title: string
  lines: string[]
  choices: Choice[]
  tools: Choice[]
  revision: number
}
