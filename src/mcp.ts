import {http,invoke,secret,uid} from './native'
import type {Server} from './store'
import type {Tool} from './api'
const sessions=new Map<string,string>()
const connected=new Set<string>()
export function parseRPC(body:string,id:string){
 const data=body.trim().startsWith('{')?[body]:body.split(/\r?\n\r?\n/).map(event=>event.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n')).filter(Boolean)
 for(const raw of data){const msg=JSON.parse(raw);if(msg.id===id)return msg}
 throw Error('No matching MCP response')
}
async function rpc(s:Server,method:string,params:object,signal:AbortSignal){
 const id=uid(),notify=method.startsWith('notifications/'),message={jsonrpc:'2.0',method,params,...(!notify?{id}:{})}
 let reply
 if(s.command){reply=await invoke('stdio',{server:s.id,command:s.command,args:s.args||[],message},signal)}else{
 const headers:Record<string,string>={...JSON.parse(await secret('mcp:'+s.id)||'{}'),'Content-Type':'application/json',Accept:'application/json, text/event-stream'}
 if(sessions.has(s.id))headers['Mcp-Session-Id']=sessions.get(s.id)!
 if(method!=='initialize')headers['MCP-Protocol-Version']='2025-03-26'
 const res=await http(s.url,{method:'POST',headers,body:JSON.stringify(message),signal});if(res.status<200||res.status>=300){if(res.status===404)connected.delete(s.id);throw Error('MCP HTTP '+res.status)}
 if(res.headers['mcp-session-id'])sessions.set(s.id,res.headers['mcp-session-id'])
 if(!notify)reply=parseRPC(res.body,id)
 }
 if(notify)return
 if(reply?.error)throw Error(reply.error.message);return reply.result
}
async function connect(s:Server,signal:AbortSignal){sessions.delete(s.id);await rpc(s,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'AxyHarness',version:'0.1.0'}},signal);await rpc(s,'notifications/initialized',{},signal);connected.add(s.id)}
export async function discoverTools(s:Server){const signal=AbortSignal.timeout(30000);await connect(s,signal);const tools:Tool[]=[];let cursor;do{const res=await rpc(s,'tools/list',cursor?{cursor}:{},signal);for(const t of res.tools)tools.push({name:t.name,description:t.description||t.name,parameters:t.inputSchema||{type:'object',properties:{}}});cursor=res.nextCursor}while(cursor&&tools.length<2000);return tools}
export async function callMcp(s:Server,name:string,args:object,stop:AbortSignal){const signal=AbortSignal.any([stop,AbortSignal.timeout(90000)]);if(!connected.has(s.id))await connect(s,signal);const res=await rpc(s,'tools/call',{name,arguments:args},signal);if(res.isError)throw Error(JSON.stringify(res.content));return JSON.stringify(res.content??res)}
