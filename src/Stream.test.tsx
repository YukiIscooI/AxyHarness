// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,it,vi} from 'vitest'
import Stream from './Stream'
import {fresh} from './store'
import {output} from './runtime'
import {streamChanged} from './streamUpdates'

it('keeps both scroll axes and stops following when reading streamed code, including at completion',async()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 vi.stubGlobal('matchMedia',()=>({matches:false}))
 let resize=()=>{}
 vi.stubGlobal('ResizeObserver',class {constructor(fn:()=>void){resize=fn}observe(){} disconnect(){}})
 const frames=new Map<number,FrameRequestCallback>();let id=0
 vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.set(++id,cb);return id})
 vi.stubGlobal('cancelAnimationFrame',(key:number)=>frames.delete(key))
 const el=document.createElement('div'),root=createRoot(el),s=fresh('local:scroll'),answer=output()
 answer.text='```js\n'+'const x = 1;\n'.repeat(120)
 s.turns.push({id:'turn',mode:'Agent',time:Date.now(),prompt:'test',answer})
 const preview=vi.fn(),render=()=>root.render(<Stream s={s} preview={preview} branch={vi.fn()}/>)
 try{
  await act(render)
  const pre=el.querySelector('pre')!,stream=el.querySelector('.stream')!
  pre.scrollTop=310;pre.scrollLeft=72
  await act(()=>{pre.dispatchEvent(new Event('scroll'))})
  expect(el.querySelector('.bottom')).toBeTruthy();resize();expect(frames.size).toBe(0)
  for(let i=0;i<12;i++){
   answer.text+='const y = 2;\n';streamChanged(answer)
   await act(()=>{const callbacks=[...frames.values()];frames.clear();callbacks.forEach(fn=>fn(i*17))})
   expect(el.querySelector('pre')).toBe(pre)
  }
  answer.text+='```\n\nDone';answer.ended=Date.now();await act(render)
  expect(el.querySelector('pre')).toBe(pre);expect(pre.scrollTop).toBe(310);expect(pre.scrollLeft).toBe(72)
  expect(pre.textContent).toContain('const y = 2;');expect(stream.textContent).toContain('Done')
 } finally {await act(()=>root.unmount());vi.unstubAllGlobals()}
})
