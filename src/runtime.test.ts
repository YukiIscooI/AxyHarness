import 'fake-indexeddb/auto'
import { beforeEach,expect,it,vi } from 'vitest'
import { complete,type Result } from './api'
import { db, fresh, defaults, flush, blankSession, newSession } from './store'
import {watchStream,streamChanged} from './streamUpdates'
import {output} from './runtime'
import { parseAgents,send,approvals,protectedPath,runs,toolsFor } from './runtime'
import { checkpoints,readFile,commitFile } from './files'
import { parseRPC } from './mcp'
vi.mock('./api',()=>({complete:vi.fn()}))
const model=vi.mocked(complete)
const answer=(text:string):Result=>({text,calls:[],input:2,output:3})
const call=(path:string):Result=>({text:'',calls:[{id:'test',name:'write_file',args:{path,content:'new text'}}]})
beforeEach(()=>{
 vi.stubGlobal('window',globalThis);vi.stubGlobal('CustomEvent',class {constructor(..._args:any[]) {}});vi.stubGlobal('dispatchEvent',()=>true)
 model.mockReset();Object.assign(db,structuredClone(defaults));db.providers.push({id:'p',name:'test',auth:'none',protocol:'chat',url:'http://localhost'});db.models.push({id:'m',model:'test',provider:'p'});
})
it('reuses a blank on repeated requests without merging projects or temporary sessions',()=>{
 const first=db.sessions[0],root=first.root
 for(let i=0;i<50;i++)expect(blankSession(root,false,{})).toBe(first)
 expect(db.sessions).toHaveLength(1)
 const temp=blankSession(root,true,{})
 expect(temp).not.toBe(first);expect(blankSession(root,true,{})).toBe(temp)
 expect(blankSession('local:second',false,{})).not.toBe(first)
 expect(blankSession(root,false,{})).toBe(first)
 expect(newSession(root)).not.toBe(first)
})
it('keeps drafts, notes, pending attachments and queued messages intact',()=>{
 const first=db.sessions[0],root=first.root
 first.draft='draft';const second=blankSession(root,false,{})
 second.note='memory';const third=blankSession(root,false,{})
 third.queue.push('later');const fourth=blankSession(root,false,{})
 const files={[fourth.id]:[{name:'test',data:'text'}]}
 expect(blankSession(root,false,files)).not.toBe(fourth)
 expect(db.sessions).toHaveLength(5);expect(first.draft).toBe('draft')
})
it('coalesces token bursts, displays the latest content and cancels pending paints',()=>{
 const frames=new Map<number,FrameRequestCallback>();let id=0
 vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frames.set(++id,fn);return id})
 vi.stubGlobal('cancelAnimationFrame',(n:number)=>frames.delete(n))
 const out=output(),paint=vi.fn(()=>out.text),stop=watchStream(out,paint)
 for(let n=0;n<100;n++){out.text+='a';streamChanged(out)}
 expect(frames.size).toBe(1);frames.get(1)!(16);frames.delete(1)
 expect(paint).toHaveReturnedWith('a'.repeat(100));streamChanged(out);stop();expect(frames.size).toBe(0)
 vi.unstubAllGlobals()
})
it('does not ship provider or model records',()=>{expect(defaults.providers).toHaveLength(0);expect(defaults.models).toHaveLength(0)})
it('honors /agents total counts, default and limit',()=>{expect(parseAgents('/agents test','Chat')).toEqual({count:3,goal:'test'});expect(parseAgents('/agents 5 write','Agent').count).toBe(5);expect(()=>parseAgents('/agents 7 test','Agent')).toThrow();expect(parseAgents('/other','Agent').count).toBe(1)})
it('prevents mode or path policy violations',()=>{expect(toolsFor('Chat')).toEqual([]);for(const mode of ['Ask','Review','Plan','Research'] as const)expect(toolsFor(mode).map(t=>t.name)).not.toContain('write_file');expect(protectedPath('lib/.env.local')).toBe(true);expect(protectedPath('lib/cert.PEM')).toBe(true)})
it('waits for approval, checkpoints and verifies an actual write before replying',async()=>{
 const s=fresh('local:write','m');model.mockResolvedValueOnce(call('app.txt')).mockResolvedValueOnce(answer('saved'));const result=send(s,'create file');await vi.waitFor(()=>expect(approvals).toHaveLength(1));expect(await checkpoints(s.root)).toEqual([]);approvals[0].answer('once');await result;expect(s.turns[0].answer.error).toBeUndefined();expect(await readFile(s.root,'app.txt')).toBe('new text');expect((await checkpoints(s.root))[0].before).toBeNull();expect(model.mock.calls[1][3].at(-1)?.content).toContain('verified');expect(s.turns[0].answer.text).toBe('saved');await expect(commitFile(s.root,'app.txt','other','manual','old')).rejects.toThrow('changed elsewhere')
})
it('aborts while awaiting approval, leaving no pending work',async()=>{const s=fresh('local:stop','m');model.mockResolvedValueOnce(call('untouched.txt'));const job=send(s,'make');await vi.waitFor(()=>expect(approvals.length).toBe(1));runs.get(s.id)!.stop();await job;expect(approvals).toHaveLength(0);expect(s.turns[0].answer.error).toBe('Stopped');expect(await checkpoints(s.root)).toEqual([])})
it('runs independent concurrent workers then calls coordinator with both results',async()=>{
 const s=fresh('local:swarm','m');let active=0,peak=0
 model.mockResolvedValueOnce(answer('["left","right"]')).mockImplementation(async(_p,_key,_m,msgs)=>{const prompt=msgs.at(-1)!.content;if(prompt.includes('Verify worker'))return answer(prompt);active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,20));active--;return answer('done '+prompt.split(': ').at(-1))});await send(s,'/agents assemble');expect(peak).toBe(2);expect(model).toHaveBeenCalledTimes(4);expect(s.turns[0].answer.text).toContain('done left');expect(s.turns[0].answer.text).toContain('done right');await flush()
})
it('processes JSON and streamed MCP replies by matching ID',()=>{expect(parseRPC('data: {"id":"no"}\n\ndata: {"id":"ok","result":3}\n\n','ok').result).toBe(3);expect(()=>parseRPC('{"id":"no"}','ok')).toThrow()})
