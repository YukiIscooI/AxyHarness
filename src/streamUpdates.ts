import {scheduleSave,type Output} from './store'

// The runtime keeps the complete answer immediately. Only the visible answer
// subscribes to token updates; the rest of the workbench updates at step boundaries.
const subscriptions=new WeakMap<Output,Set<()=>void>>()
export function watchStream(out:Output, paint:()=>void){
 const listeners=subscriptions.get(out)??new Set<()=>void>()
 let frame:number|undefined, last=-Infinity
 function draw(now:number){
   // Paint at display cadence, backing off only for large Markdown documents.
   if(out.text.length>12000 && now-last<30){frame=requestAnimationFrame(draw);return}
   frame=undefined;last=now;paint()
 }
 function schedule(){if(frame===undefined)frame=requestAnimationFrame(draw)}
 listeners.add(schedule);subscriptions.set(out,listeners)
 return ()=>{listeners.delete(schedule);if(frame!==undefined)cancelAnimationFrame(frame)}
}
export function streamChanged(out:Output){scheduleSave();subscriptions.get(out)?.forEach(schedule=>schedule())}
