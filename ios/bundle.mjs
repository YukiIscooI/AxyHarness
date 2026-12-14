import {build} from 'vite'
import {readFile,writeFile} from 'node:fs/promises'
// WKWebView loads the app directly from its bundle. Avoid file-origin module imports.
await build({build:{outDir:'dist-ios',modulePreload:false,cssCodeSplit:false,rollupOptions:{output:{inlineDynamicImports:true,format:'iife'}}}})
const path='dist-ios/index.html'
let html=await readFile(path,'utf8')
html=html.replace('<script type="module"','<script defer').replaceAll(' crossorigin','').replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' file:; style-src 'self' file: 'unsafe-inline'; font-src 'self' file: data:; img-src 'self' file: data:; frame-src about:; base-uri 'none'; form-action 'none'">`)
if(!html.includes('<script defer')||html.includes('type="module"'))throw Error('Expected classic bundled script')
await writeFile(path,html)
