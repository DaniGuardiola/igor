// Places in igor with an address of their own, and what they're called: in ⌘K and in the browser's tab.
import { useMachine } from '@client/queries'

const SECTIONS = [
  { id: 'you', name: 'You', words: 'name timezone about me profile' },
  { id: 'brains', name: 'Providers', words: 'claude chatgpt anthropic openai model account sign in' },
  { id: 'voice', name: 'Voice notes', words: 'microphone speak record groq transcription' },
  { id: 'calls', name: 'Calls', words: 'voice mode talk speak listen phone hands free' },
  { id: 'matrix', name: 'Matrix', words: 'beeper element messages accounts' },
  { id: 'phones', name: 'Phones', words: 'app android iphone qr pair device notifications' },
  { id: 'web', name: 'Web access', words: 'browser address link anywhere internet' },
  { id: 'machine', name: 'Machine', words: 'mac start at login version update command logs' },
  { id: 'backups', name: 'Backups', words: 'restore copy move' },
  { id: 'appearance', name: 'Appearance', words: 'theme dark light' },
] as const

export type SettingsId = (typeof SECTIONS)[number]['id']

/** igor's own settings; the one about its machine is called after it */
export function useSettingsSections() {
  const machine = useMachine()
  return SECTIONS.map((s) => (s.id === 'machine' ? { ...s, name: machine[0].toUpperCase() + machine.slice(1) } : s))
}

export const COMPUTER = [
  { id: 'screen', name: 'Screen', words: 'computer desktop view browser' },
  { id: 'terminal', name: 'Terminal', words: 'computer shell command line' },
  { id: 'files', name: 'Files', words: 'computer folders documents downloads' },
  { id: 'health', name: 'Health', words: 'computer disk memory space' },
] as const

export const PANELS = [
  { id: 'background', name: 'Background', words: 'tasks helpers running' },
  { id: 'later', name: 'Later', words: 'reminders schedules watches planned' },
  { id: 'todos', name: 'Todos', words: 'list tasks' },
] as const
