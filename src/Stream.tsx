import {useState,useEffect,useLayoutEffect,useReducer,useMemo,createContext,useContext,memo,useRef,type ReactNode} from 'react'
import {watchStream} from './streamUpdates'
import './stream.css'
import type {Root,ElementContent} from 'hast'
import Markdown,{type Components} from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import hljs from 'highlight.js/lib/common'
import {Copy,Check,GitFork,RotateCcw,Pin,EyeOff,Eye,Pencil,ChevronRight,LoaderCircle,Square,Pause,Play,Send,ArrowDown,AlertCircle} from 'lucide-react'
import {touch,toast,type Session,type Output,type Turn,db} from './store'
import {runs,Control} from './runtime'
export type Artifact={name:string,code:string,language:string}
export function Mark({size=26}:{size?:number}){return <svg aria-hidden="true" className="mark" width={size} height={size} viewBox="0 0 64 64" fill="currentColor"><path d="M2 54 26 9h11L13 54zM39.5 14 62 54H50L33.7 24.6z"/><path d="M19 54 32 30l6 11-7 13z" fill="var(--accent)"/></svg>}
function CopyButton({text}:{text:string}){const [ok,set]=useState(false);return <button className="icon" title="Copy" onClick={async()=>{try{await navigator.clipboard.writeText(text);set(true);setTimeout(()=>set(false),1600)}catch{toast('Clipboard unavailable')}}}>{ok?<Check/>:<Copy/>}</button>}
// Keep recent runs in stable spans so a new token never restarts the fade on older text.
function reveal(options:{cuts:number[]}){
 return (root:Root)=>{
  function split(node:ElementContent):ElementContent[]{
   if(node.type==='element'&&!['pre','code','math','svg'].includes(node.tagName))node.children=node.children.flatMap(split)
   const start=node.position?.start.offset,end=node.position?.end.offset
   if(node.type!=='text'||start==null||end==null||end-start!==node.value.length||end<=options.cuts[0])return [node]
   const parts:ElementContent[]=[]
   let from=start
   let lo=0,hi=options.cuts.length
   while(lo<hi){const mid=(lo+hi)>>>1;if(options.cuts[mid]<=start)lo=mid+1;else hi=mid}
   for(let i=lo;i<=options.cuts.length;i++){
    const cut=options.cuts[i]??end
    const to=Math.min(cut,end)
    const child={type:'text' as const,value:node.value.slice(from-start,to-start)}
    parts.push(from<options.cuts[0]?child:{type:'element',tagName:'span',properties:{className:['stream-run']},children:[child]})
    from=to;if(from===end)break
   }
   return parts
  }
  root.children=root.children.flatMap(node=>node.type==='doctype'?[]:split(node))
 }
}
const Rich=memo(function Rich({text,preview,live}:{text:string,preview:(a:Artifact)=>void,live:boolean}){
 const previous=useRef({text:'',cuts:[] as number[]})
 const last=previous.current
 const cuts=live&&text.startsWith(last.text)&&text!==last.text?[...last.cuts,last.text.length]:[]
 useLayoutEffect(()=>{previous.current={text,cuts}})
 const components=useMemo<Components>(()=>({
   img:({alt})=><em>{alt}</em>,
   a:({children,href})=><span className="link" title={href}>{children}{href&&<CopyButton text={href}/>}</span>,
   table:({children})=><div className="table-wrap"><table>{children}</table></div>,
   pre:({node,children})=>{
     const child=node?.children[0]
     if(child?.type!=='element'||child.children[0]?.type!=='text')return <pre>{children}</pre>
     const lang=String(child.properties.className||'text').replace(/^language-/,'')
     return <Snippet value={child.children[0].value} lang={lang} preview={preview}/>
   }
 }),[preview])
 return <Live.Provider value={live}><div className={'rich'+(live?' streaming':'')}><Markdown remarkPlugins={[gfm,math]} rehypePlugins={cuts.length?[[reveal,{cuts}],katex]:[katex]} components={components}>{text}</Markdown></div></Live.Provider>
})
const Live=createContext(false)
const Snippet=memo(function Snippet({value,lang,preview}:{value:string,lang:string,preview:(a:Artifact)=>void}){
 const live=useContext(Live)
 const html=useMemo(()=>!live&&hljs.getLanguage(lang)&&value.length<60000?hljs.highlight(value,{language:lang}).value:null,[live,lang,value])
 return <div className="snippet"><div className="row"><span className="grow">{lang}</span><button className="mini" onClick={()=>preview({name:'artifact.'+lang,code:value,language:lang})}>Open artifact</button><CopyButton text={value}/></div><pre tabIndex={0}>{html?<code dangerouslySetInnerHTML={{__html:html}}/>:<code>{value}</code>}</pre></div>
})
function Details({label,children}:{label:ReactNode,children:ReactNode}){return <details><summary><ChevronRight/>{label}</summary>{children}</details>}
export function Controls({c}:{c:Control}){return <><button className="icon" title={c.paused?'Resume':'Pause after current step'} onClick={()=>{c.paused=!c.paused;touch(false)}}>{c.paused?<Play/>:<Pause/>}</button><button className="icon" title="Steer agent" onClick={()=>{const t=prompt('Instruction for the next step');if(t){c.feedback.push(t);toast('Instruction queued for the next step')}}}><Send/></button><button className="icon" title="Stop" onClick={()=>c.stop()}><Square/></button></>}
function Answer({out,preview,s,worker=false}:{out:Output,preview:(a:Artifact)=>void,s:Session,worker?:boolean}){
 const [,paint]=useReducer(n=>n+1,0)
 useLayoutEffect(()=>{if(!out.ended)return watchStream(out,paint)},[out,out.ended])
 const [now,time]=useState(Date.now());useEffect(()=>{if(out.ended)return;const t=setInterval(()=>time(Date.now()),1000);return ()=>clearInterval(t)},[out.ended]);const seconds=Math.max(0,Math.floor(((out.ended||now)-out.started)/1000));return <div className="answer">
{!out.ended&&!out.text&&<div className="thinking row"><LoaderCircle className="spin"/>{runs.get(s.id)?.paused?'Pause requested':'Running'} · {seconds}s</div>}
{out.summary&&<Details label={'Reasoning summary'+(out.reasoning?' · '+out.reasoning+' tokens':'')}><p>{out.summary}</p></Details>}
{out.tasks&&<div className="tasks"><div className="row"><strong className="grow">Tasks</strong><code>{out.done}/{out.tasks.length}</code></div>{out.tasks.map((t,i)=><div className="row" key={i}>{(out.workers?out.workers[i].ended&&!out.workers[i].error:/^\s*[-*]?\s*\[x\]/i.test(t))?<Check/>:<span className="dot"/>}{t.replace(/^\s*[-*]?\s*\[[ xX]\]\s*/,'')}</div>)}</div>}
{out.workers?.map((w,i)=>{const c=!out.ended&&runs.get(s.id)?.controls[i];return <Details key={i} label={<>{w.label} · {w.error?'Failed':w.ended?'Finished':'Working'}{w.output?' · '+w.output+' tokens':''}</>}>{c&&!w.ended&&<div className="row"><Controls c={c}/></div>}<Answer s={s} worker out={w} preview={preview}/></Details>})}
{out.logs.map((log,i)=><Details key={i} label={<>{log.error?<AlertCircle/>:log.ms!=null?<Check/>:!out.ended?<LoaderCircle className="spin"/>:null}{log.name.replaceAll('_',' ')} <small>{log.ms!=null?log.ms+' ms':''}</small></>}><pre>{log.detail}</pre>{log.result&&<pre>{log.result}</pre>}</Details>)}
{out.text&&<Rich text={out.text} preview={preview} live={!out.ended}/>}{out.error&&<div className="error">{out.error}</div>}
{db.telemetry&&out.ended&&<div className="telemetry">{worker?'':out.model} · {seconds}s{out.input+out.output>0&&` · ${(out.input+out.output).toLocaleString()} tokens`}{out.cost>0&&` · $${out.cost.toFixed(5)}`}</div>}</div>}
export default function Stream({s,preview,branch}:{s:Session,preview:(a:Artifact)=>void,branch:(i:number,op:'retry'|'edit'|'fork')=>void}){const scroller=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null),follow=useRef(true),[up,set]=useState(false)
useLayoutEffect(()=>{
 const el=scroller.current!,body=content.current!
 let frame=0,last=0,touchY=0,previous=0
 const reduced=matchMedia('(prefers-reduced-motion: reduce)')
 function pause(){follow.current=false;cancelAnimationFrame(frame);frame=0;set(true)}
 function tick(now:number){
   frame=0;if(!follow.current)return
   const goal=el.scrollHeight-el.clientHeight, gap=goal-el.scrollTop
   const dt=Math.min(50,now-last||16);last=now
   if(gap<=1||gap>el.clientHeight||reduced.matches){el.scrollTop=goal;previous=el.scrollTop;return}
   el.scrollTop+=Math.max(1,gap*(1-Math.exp(-dt/53)));previous=el.scrollTop
   frame=requestAnimationFrame(tick)
 }
 function bottom(){if(follow.current&&!frame){last=performance.now();frame=requestAnimationFrame(tick)}}
 function scroll(){
   if(el.scrollHeight-el.scrollTop-el.clientHeight<=2){follow.current=true;set(false)}
   else if(el.scrollTop<previous-0.5)pause()
   previous=el.scrollTop
 }
 function wheel(e:WheelEvent){if(e.deltaY<0||(e.target as Element).closest('pre,.table-wrap'))pause()}
 function start(e:TouchEvent){touchY=e.touches[0].clientY}
 function move(e:TouchEvent){const y=e.touches[0].clientY;if(y>touchY||(e.target as Element).closest('pre,.table-wrap'))pause();touchY=y}
 function nested(e:Event){if(e.target!==el&&(e.target as Element).matches('pre,.table-wrap'))pause()}
 el.scrollTop=el.scrollHeight;previous=el.scrollTop
 const ro=new ResizeObserver(bottom);ro.observe(body);ro.observe(el)
 el.addEventListener('scroll',scroll);el.addEventListener('scroll',nested,true)
 el.addEventListener('wheel',wheel,{passive:true});el.addEventListener('touchstart',start,{passive:true});el.addEventListener('touchmove',move,{passive:true})
 return ()=>{ro.disconnect();cancelAnimationFrame(frame);el.removeEventListener('scroll',scroll);el.removeEventListener('scroll',nested,true);el.removeEventListener('wheel',wheel);el.removeEventListener('touchstart',start);el.removeEventListener('touchmove',move)}
},[])
function toggle(t:Turn,key:'omit'|'pinned'){t[key]=!t[key];if(key==='omit'&&t.omit&&s.summary){s.summary=undefined;s.through=0}touch()}
return <div ref={scroller} className="stream"><div className="reading" ref={content}>{s.turns.map((t,i)=><article className={t.omit?'omitted':''} key={t.id}><div className="question">{t.prompt}{t.attachments?.map((f,j)=><div className="attach" key={j}>{f.name}</div>)}</div><div className="row actions user">{db.telemetry&&<small>{new Date(t.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small>}<CopyButton text={t.prompt}/><button className="icon" title="Edit in new branch" onClick={()=>branch(i,'edit')}><Pencil/></button></div><div className="row agent-name"><Mark size={21}/>Axy</div><Answer out={t.answer} s={s} preview={preview}/>{t.answer.ended&&<div className="row actions"><CopyButton text={t.answer.text}/><button title="Regenerate in new branch" className="icon" onClick={()=>branch(i,'retry')}><RotateCcw/></button><button title="Branch from here" className="icon" onClick={()=>branch(i,'fork')}><GitFork/></button><button title={t.pinned?'Unpin from context':'Keep in context'} className={'icon '+(t.pinned?'accent':'')} onClick={()=>toggle(t,'pinned')}><Pin/></button><button title={t.omit?'Restore to context':'Exclude from context'} className="icon" onClick={()=>toggle(t,'omit')}>{t.omit?<Eye/>:<EyeOff/>}</button>{t.answer.error&&<button className="mini" onClick={()=>branch(i,'retry')}>Retry</button>}</div>}</article>)}</div>{up&&<button className="bottom btn" onClick={()=>{follow.current=true;scroller.current!.scrollTop=scroller.current!.scrollHeight}}><ArrowDown/> Latest</button>}</div>}
