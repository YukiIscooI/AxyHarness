import {it,expect} from 'vitest'
import {commands,parseCommand,suggestions} from './commands'

it('runs commands for a single message and keeps the next prompt independent',()=>{
 for(const [key,mode] of Object.entries(commands)){
  expect(parseCommand(key+' task').mode).toBe(mode)
  expect(parseCommand('next task').mode).toBe('Agent')
 }
 expect(parseCommand('/plan do this\nin steps').goal).toBe('do this\nin steps')
 expect(parseCommand('/agents 4 test').goal).toBe('/agents 4 test')
 expect(parseCommand('/chat /agents test')).toEqual({mode:'Chat',goal:'/agents test'})
})
it('filters command hints and rejects empty or misspelled commands before dispatch',()=>{
 expect(suggestions('/rev')).toEqual(['/review'])
 expect(suggestions('/review this')).toEqual([])
 expect(()=>parseCommand('/plan')).toThrow()
 expect(()=>parseCommand('/plna only')).toThrow()
 expect(parseCommand('/src/app.ts').goal).toBe('/src/app.ts')
})
