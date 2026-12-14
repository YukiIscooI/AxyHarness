type Reply={id:string,result?:any,error?:string,chunk?:string}
const win=globalThis as any
const bridge=win.chrome?.webview,android=win.axy,ios=win.webkit?.messageHandlers?.axy
export const platform:'windows'|'android'|'ios'|'web'=bridge?'windows':android?'android':ios?'ios':'web'
const pending=new Map<string,(msg:Reply)=>void>(), secrets=new Map<string,string>()
win.__axy=(msg:Reply)=>pending.get(msg.id)?.(msg)
bridge?.addEventListener('message',(e:MessageEvent)=>win.__axy(e.data))
export const uid=()=>crypto.randomUUID()
export async function invoke<T=any>(op:string,args:any={},signal?:AbortSignal,onChunk?:(s:string)=>void):Promise<T>{
 signal?.throwIfAborted()
 if(platform==='web'){
 if(op==='secretGet')return (secrets.get(args.key)??null) as T
 if(op==='secretSet'){if(args.value)secrets.set(args.key,args.value);else secrets.delete(args.key);return true as T}
 if(op==='saveAs'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([args.content],{type:'text/plain'}));a.download=args.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);return true as T}
 throw Error('Open the installed app to use this device feature.')
 }
 const id=uid()
 return new Promise<T>((resolve,reject)=>{
 const abort=()=>{pending.delete(id);reject(signal?.reason);if(op==='request')void invoke('cancel',{id}).catch(()=>{})}
 signal?.addEventListener('abort',abort,{once:true})
 pending.set(id,msg=>{if(msg.chunk!==undefined){onChunk?.(msg.chunk);return}pending.delete(id);signal?.removeEventListener('abort',abort);if(msg.error)reject(Error(msg.error));else resolve(msg.result)})
 try{const data={op,id,args};if(bridge)bridge.postMessage(data);else if(ios)ios.postMessage(JSON.parse(JSON.stringify(data)));else android.postMessage(JSON.stringify(data))}catch(e){pending.delete(id);reject(e)}
 })
}
export function checkURL(value:string){const u=new URL(value);if((u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]','10.0.2.2'].includes(u.hostname)))||u.username||u.password||u.hash)throw Error('Use HTTPS or a local HTTP endpoint, without embedded credentials.');return u}
export async function http(url:string,init:{method:string,headers:Record<string,string>,body?:string,signal?:AbortSignal,onChunk?:(s:string)=>void}):Promise<{status:number,body:string,headers:Record<string,string>}>{
 checkURL(url)
 const {onChunk,signal,...options}=init
 if(platform!=='web')return invoke('request',{url,...options,stream:!!onChunk},signal,onChunk)
 const response=await fetch(url,{...options,signal,redirect:'error',credentials:'omit'})
 let body='';if(response.ok&&onChunk&&response.body){const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();while(true){const {done,value}=await reader.read();if(done)break;onChunk(value)}}else body=await response.text()
 return {status:response.status,body,headers:Object.fromEntries(response.headers)}
}
export const secret=(key:string)=>invoke<string|null>('secretGet',{key}).then(v=>v||'')
export const saveSecret=(key:string,value:string|null)=>invoke('secretSet',{key,value})
