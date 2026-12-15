import type {Mode} from './store'

export const commands = {
  '/chat': 'Chat', '/ask': 'Ask', '/plan': 'Plan', '/review': 'Review',
  '/research': 'Research', '/agents': 'Swarm', '/custom': 'Custom',
  '/auto': 'Auto', '/agent': 'Agent',
} as const satisfies Record<string, Mode>
export type Command = keyof typeof commands
export function suggestions(draft:string) {
  if (!/^\/[a-z]*$/i.test(draft)) return []
  return (Object.keys(commands) as Command[]).filter(key=>key.startsWith(draft.toLowerCase()))
}
export function parseCommand(text:string) {
  const match = text.trim().match(/^(\/[a-z]+)(?:\s+([\s\S]*))?$/i)
  const key = match?.[1].toLowerCase() as Command | undefined
  if (!key) return {mode:'Agent' as Mode, goal:text.trim()}
  if (!(key in commands)) throw Error(`Unknown command ${key}. Type / for commands.`)
  const goal = match?.[2]?.trim()
  if (!goal) throw Error(`Add a message after ${key}.`)
  return {mode:commands[key], goal:key==='/agents'?`/agents ${goal}`:goal}
}
