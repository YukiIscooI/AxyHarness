import { get,set } from 'idb-keyval'
import {uid} from './native'
import type {Provider,Model,Tool} from './api'
import type {Project} from './files'
export const modes={Agent:'Work on a project with approval controls',Chat:'Talk directly, without project tools',Ask:'Inspect files without making changes',Plan:'Design an implementation plan',Auto:'Use authorized tools continuously',Swarm:'Coordinate independent workers',Research:'Synthesize findings from enabled sources',Review:'Inspect project quality and changes',Custom:'Use your own instructions and tool list'}
export type Mode=keyof typeof modes
export type Policy='Ask first'|'Always allow'|'Deny'
export type Server={id:string,name:string,url:string,command?:string,args?:string[],enabled:boolean,tools:Tool[],disabled:string[],project:string}
export type Entry={id:string,name:string,text:string,enabled:boolean,root:string}
export type Log={name:string,detail:string,result?:string,error?:boolean,ms?:number}
export type Output={text:string,summary?:string,logs:Log[],input:number,output:number,cost:number,reasoning?:number,model?:string,started:number,ended?:number,error?:string,tasks?:string[],done?:number,workers?:Output[],label?:string}
export type Attachment={name:string,data:string,image?:boolean}
export type Turn={id:string,prompt:string,mode:Mode,time:number,answer:Output,attachments?:Attachment[],pinned?:boolean,omit?:boolean}
export type Session={id:string,root:string,title:string,turns:Turn[],draft:string,mode:Mode,model:string,pinned?:boolean,temp?:boolean,effort?:string,budget?:number,note:string,profile?:string,summary?:string,through?:number,folder?:string,queue:string[]}
export const fresh=(root:string,model='',mode:Mode='Agent'):Session=>({id:uid(),root,title:'New session',model,turns:[],draft:'',mode,note:'',queue:[]})
const project={root:'local:default',name:'Local workspace'},first=fresh(project.root)
export const defaults={providers:[] as Provider[],models:[] as Model[],projects:[project] as Project[],sessions:[first],active:first.id,theme:'Obsidian',accent:'#a78bfa',density:'Default',telemetry:true,notify:false,sidebar:true,system:'',memory:'',projectNotes:{} as Record<string,string>,scopes:[true,true,true],skills:[] as Entry[],profiles:[] as (Entry&{tools:string[]})[],servers:[] as Server[],policy:{read:'Always allow',write:'Ask first',delete:'Ask first'} as Record<string,Policy>,protected:'.git, .env, .ssh, .aws, *.pem, *.key',maxSteps:30,maxAgents:6,maxTokens:0,maxCost:0,compact:80,pane:42,audit:[] as {at:number,tool:string,detail:string,session:string}[]}
export const db=structuredClone(defaults)
export const active=()=>db.sessions.find(s=>s.id===db.active)??db.sessions[0]
export const currentProject=()=>db.projects.find(p=>p.root===active().root)!
export const modelFor=(s:Session)=>db.models.find(m=>m.id===s.model)
export function newSession(root=active().root,temp=false){const prev=active(),s=fresh(root,prev.model,prev.mode);s.temp=temp;s.profile=prev.profile;db.sessions.unshift(s);db.active=s.id;touch();return s}
// Only explicit New Session actions reuse a blank. Branches and imports need fresh identities.
export function blankSession(root:string,temp:boolean,files:Record<string,Attachment[]>) {
 const reusable=(s:Session)=>s.root===root && !!s.temp===temp && s.title==='New session' &&
   !s.turns.length && !s.draft && !s.queue.length && !s.note && !s.summary &&
   !s.pinned && !s.folder && !files[s.id]?.length
 const current=active()
 if(reusable(current))return current
 return db.sessions.find(reusable)??newSession(root,temp)
}
let revision=0,timer:number|undefined
const observers=new Set<()=>void>()
export const subscribe=(fn:()=>void)=>{observers.add(fn);return ()=>{observers.delete(fn)}}
export const snapshot=()=>revision
export let notice='';let noticeTimer:number
export function toast(text:string){notice=text;touch(false);clearTimeout(noticeTimer);noticeTimer=window.setTimeout(()=>{notice='';touch(false)},4200)}
export function scheduleSave(){if(!timer)timer=window.setTimeout(flush,240)}
export function touch(save=true){revision++;observers.forEach(fn=>fn());if(save)scheduleSave()}
export function flush(){clearTimeout(timer);timer=undefined;const sessions=db.sessions.filter(s=>!s.temp);if(!sessions.length)sessions.push(fresh(db.projects[0].root));return set('axy-state-v1',{...db,sessions,active:sessions.some(s=>s.id===db.active)?db.active:sessions[0].id}).catch(()=>toast('Could not save local data. Check device storage.'))}
export async function load(){Object.assign(db,await get('axy-state-v1'));for(const s of db.sessions){for(const t of s.turns)if(!t.answer.ended){t.answer.error='Interrupted. Retry this message to resume.';t.answer.ended=Date.now()}}
 window.addEventListener('pagehide',flush);document.addEventListener('visibilitychange',()=>{if(document.hidden)void flush()})}
export const errorText=(e:unknown)=>e instanceof Error?e.message:String(e)
export const tokens=(s:string)=>Math.ceil(s.length/3.6)
export function memory(s:Session){return [db.system,...[db.memory,db.projectNotes[s.root],s.note].filter((_,i)=>db.scopes[i]),...db.skills.filter(k=>k.enabled&&(!k.root||k.root===s.root)).map(k=>k.text)].filter(Boolean).join('\n\n')}
export function history(s:Session,end=s.turns.length){return s.turns.slice(0,end).filter((t,i)=>!t.omit&&(t.pinned||i>=(s.through||0))).map(t=>`User: ${t.prompt}\nAxy: ${t.answer.text}`).join('\n')}
export function breakdown(s:Session){return {'Instructions & memory':tokens(memory(s)),Conversation:tokens(history(s)+(s.summary||'')+s.draft),'Attached files':s.turns.filter((t,i)=>!t.omit&&(t.pinned||i>=(s.through||0))).reduce((n,t)=>n+(t.attachments||[]).reduce((a,f)=>a+(f.image?0:tokens(f.data)),0),0)}}
