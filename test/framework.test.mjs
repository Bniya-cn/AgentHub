import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,readdirSync,symlinkSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import vm from 'node:vm'
import {detectFramework} from '../framework.mjs'
import {VisualPreview,runVisualCheck,buildVisualEgoScript} from '../visual.mjs'

// Minimal valid 1x1 PNG buffer matching PNG magic header and size >= 32 bytes.
const SAMPLE_PNG=Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d6510b0000000049454e44ae426082',
  'hex'
)

function rawHttp({port,method='GET',path='/',headers={}}){
  return new Promise((resolve,reject)=>{
    const req=httpRequest({host:'127.0.0.1',port,method,path,headers},res=>{
      const chunks=[]
      res.on('data',c=>chunks.push(c))
      res.on('end',()=>{
        resolve({
          status:res.statusCode,
          headers:res.headers,
          body:Buffer.concat(chunks).toString('utf8')
        })
      })
    })
    req.on('error',reject)
    req.end()
  })
}

function extractShotPath(script){
  const m=script.match(/"page":"((?:[^"\\]|\\.)+\.png)"/)
  assert.ok(m,'expected screenshot path in Ego script')
  return JSON.parse('"'+m[1]+'"')
}

function listPreviewDirs(dataRoot,projectId){
  const dir=join(dataRoot,projectId,'visual-previews')
  if(!existsSync(dir))return []
  return readdirSync(dir)
}

// Install a deterministic local stub Vite CLI into node_modules/vite to exercise real process spawning without shell or network.
function installStubVite(targetDir,{entrySource='src/App.tsx',mode='ok',sleepMs=0}={}){
  const viteDir=join(targetDir,'node_modules','vite')
  mkdirSync(join(viteDir,'bin'),{recursive:true})
  writeFileSync(join(viteDir,'package.json'),JSON.stringify({name:'vite',version:'6.0.0',type:'commonjs',bin:{vite:'bin/vite.js'}},null,2))
  const stub=`'use strict'
const {readFileSync,writeFileSync,mkdirSync,existsSync}=require('node:fs')
const {join}=require('node:path')

const args=process.argv.slice(2)
if(args[0]!=='build'){
  console.error('unexpected vite command: '+args.join(' '))
  process.exit(2)
}
const outIdx=args.indexOf('--outDir')
const outDir=outIdx>=0?args[outIdx+1]:join(process.cwd(),'dist')
const baseIdx=args.indexOf('--base')
const base=baseIdx>=0?args[baseIdx+1]:'/'

function run(){
  if(${JSON.stringify(mode)}==='fail'){
    console.error('Stub Vite build error: syntax error in component')
    process.exit(1)
  }
  const srcFile=join(process.cwd(),${JSON.stringify(entrySource)})
  const srcText=existsSync(srcFile)?readFileSync(srcFile,'utf8'):'MISSING_SRC'
  const m=srcText.match(/TITLE\\s*=\\s*['"]([^'"]+)['"]/)
  const title=m?m[1]:srcText.trim().slice(0,80)
  mkdirSync(join(outDir,'assets'),{recursive:true})
  writeFileSync(join(outDir,'assets','app.js'),'window.__APP_TITLE='+JSON.stringify(title)+';window.__APP_BASE='+JSON.stringify(base)+';\\n')
  writeFileSync(join(outDir,'index.html'),'<!doctype html><html><head><meta charset="utf-8"><title>'+title+'</title></head><body><div id="root"><h1 id="fw-title">'+title+'</h1><p id="cwd-meta">'+process.cwd()+'</p></div><script type="module" src="/assets/app.js"></script></body></html>\\n')
}
const sleepMs=${Number(sleepMs)||0}
if(sleepMs>0)setTimeout(run,sleepMs)
else run()
`
  writeFileSync(join(viteDir,'bin','vite.js'),stub)
}

// Install a deterministic local stub Next.js CLI into node_modules/next supporting build, start, and static export modes.
function installStubNext(targetDir,{pageSource='app/page.tsx',mode='ok',sleepMs=0}={}){
  const nextDir=join(targetDir,'node_modules','next')
  mkdirSync(join(nextDir,'dist','bin'),{recursive:true})
  writeFileSync(join(nextDir,'package.json'),JSON.stringify({name:'next',version:'15.0.0',type:'commonjs',bin:{next:'./dist/bin/next'}},null,2))
  const stub=`'use strict'
const {createServer}=require('node:http')
const {readFileSync,writeFileSync,mkdirSync,existsSync}=require('node:fs')
const {join}=require('node:path')

const args=process.argv.slice(2)
const cmd=args[0]
const sleepMs=${Number(sleepMs)||0}
const mode=${JSON.stringify(mode)}
const pageSource=${JSON.stringify(pageSource)}

function runBuild(){
  if(mode==='fail-build'){
    console.error('Stub Next build error: failed to compile '+pageSource)
    process.exit(1)
  }
  const srcFile=join(process.cwd(),pageSource)
  const srcText=existsSync(srcFile)?readFileSync(srcFile,'utf8'):'MISSING_PAGE'
  const m=srcText.match(/TITLE\\s*=\\s*['"]([^'"]+)['"]/)
  const title=m?m[1]:srcText.trim().slice(0,80)
  const html='<!doctype html><html><head><meta charset="utf-8"><title>'+title+'</title></head><body><main><h1 id="next-title">'+title+'</h1><p id="next-telemetry">'+(process.env.NEXT_TELEMETRY_DISABLED||'')+'</p></main><script src="/_next/static/chunks/app.js"></script></body></html>\\n'
  if(mode==='export'){
    mkdirSync(join(process.cwd(),'out','_next','static','chunks'),{recursive:true})
    writeFileSync(join(process.cwd(),'out','index.html'),html)
    writeFileSync(join(process.cwd(),'out','_next','static','chunks','app.js'),'window.__NEXT_EXPORT='+JSON.stringify(title)+';\\n')
    process.exit(0)
  }
  mkdirSync(join(process.cwd(),'.next'),{recursive:true})
  writeFileSync(join(process.cwd(),'.next','rendered.html'),html)
  writeFileSync(join(process.cwd(),'.next','chunk.js'),'window.__NEXT_TITLE='+JSON.stringify(title)+';\\n')
  process.exit(0)
}

if(cmd==='build'){
  if(sleepMs>0)setTimeout(runBuild,sleepMs)
  else runBuild()
}else if(cmd==='start'){
  if(mode==='fail-start'){
    console.error('Stub Next start error: listen failed')
    process.exit(1)
  }
  const hostIdx=args.indexOf('-H')
  const portIdx=args.indexOf('-p')
  const host=hostIdx>=0?args[hostIdx+1]:'127.0.0.1'
  const port=Number(portIdx>=0?args[portIdx+1]:3000)
  const html=readFileSync(join(process.cwd(),'.next','rendered.html'),'utf8')
  const chunk=readFileSync(join(process.cwd(),'.next','chunk.js'),'utf8')
  const srv=createServer((req,res)=>{
    const url=req.url||'/'
    if(url==='/'||url.startsWith('/?')){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','X-Frame-Options':'DENY'})
      res.end(html)
      return
    }
    if(url==='/_next/static/chunks/app.js'){
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'})
      res.end(chunk)
      return
    }
    if(url==='/redirect-ext'){
      res.writeHead(302,{Location:'https://evil.example/phish'})
      res.end()
      return
    }
    if(url==='/redirect-local'){
      res.writeHead(302,{Location:'http://127.0.0.1:'+port+'/'})
      res.end()
      return
    }
    if(url==='/.env'||url==='/package.json'||url==='/.git/config'){
      res.writeHead(200,{'Content-Type':'text/plain'})
      res.end('LEAKED_IF_GATEWAY_FAILED')
      return
    }
    res.writeHead(404,{'Content-Type':'text/plain'})
    res.end('Not Found')
  })
  srv.listen(port,host,()=>{console.log('Ready on http://'+host+':'+port)})
  process.on('SIGTERM',()=>{srv.closeAllConnections?.();srv.close(()=>process.exit(0))})
  process.on('SIGINT',()=>{srv.closeAllConnections?.();srv.close(()=>process.exit(0))})
}else{
  console.error('unexpected next command: '+args.join(' '))
  process.exit(2)
}
`
  writeFileSync(join(nextDir,'dist','bin','next'),stub)
}

// Execute a generated Ego script in an isolated vm context against a simulated Ego page API.
async function runGeneratedEgoScriptInVm(script,{
  title='Demo App',
  bodyText='Hello AgentHub',
  pageErrors=[],
  consoleErrors=[],
  failedRequests=[],
  errorResponses=[],
  layoutState={
    innerWidth:1280,
    innerHeight:800,
    scrollWidth:1280,
    scrollHeight:900,
    brokenImages:[],
    elements:{
      '#hero':{found:true,text:'Hello AgentHub',rect:{left:20,top:20,right:400,bottom:80,width:380,height:60}},
      '#cta':{found:true,text:'开始',rect:{left:20,top:100,right:180,bottom:140,width:160,height:40}}
    }
  }
}={}){
  const logs=[]
  const listeners=new Map()
  let currentViewport={width:layoutState.innerWidth||1280,height:layoutState.innerHeight||800}

  const fakePage={
    on(ev,fn){
      if(!listeners.has(ev))listeners.set(ev,[])
      listeners.get(ev).push(fn)
    },
    async setViewportSize(vp){
      currentViewport={width:vp.width,height:vp.height}
    },
    async goto(){
      for(const err of pageErrors){
        for(const fn of listeners.get('pageerror')||[])fn(new Error(err))
      }
      for(const msg of consoleErrors){
        for(const fn of listeners.get('console')||[])fn({type:()=>'error',text:()=>msg})
      }
      for(const req of failedRequests){
        for(const fn of listeners.get('requestfailed')||[]){
          fn({
            url:()=>req.url,
            method:()=>req.method||'GET',
            failure:()=>({errorText:req.reason||'net::ERR_FAILED'})
          })
        }
      }
      for(const res of errorResponses){
        for(const fn of listeners.get('response')||[]){
          fn({
            url:()=>res.url,
            status:()=>res.status,
            request:()=>({method:()=>res.method||'GET'})
          })
        }
      }
    },
    async waitForSelector(){return true},
    async screenshot(){return true},
    async evaluate(fn,arg){
      const els=layoutState.elements||{}
      const makeEl=(sel,info)=>{
        if(!info||!info.found)return null
        const rect=info.rect||{left:0,top:0,right:100,bottom:30,width:100,height:30}
        return {
          isConnected:true,
          tagName:(info.tag||'div').toUpperCase(),
          innerText:info.text||'',
          textContent:info.text||'',
          placeholder:info.placeholder||'',
          value:info.value||'',
          complete:info.complete!==false,
          naturalWidth:info.naturalWidth??100,
          src:info.src||'',
          contains(other){return other===this},
          getAttribute(k){return k==='placeholder'?info.placeholder||null:null},
          getBoundingClientRect(){return {...rect}},
          getClientRects(){return rect.width>0&&rect.height>0?[rect]:[]},
          _computed:{display:info.display||'block',visibility:info.visibility||'visible',opacity:info.opacity||'1',getPropertyValue:()=>''}
        }
      }
      const imgs=(layoutState.brokenImages||[]).map(src=>({
        isConnected:true,
        tagName:'IMG',
        complete:true,
        naturalWidth:0,
        src,
        getAttribute(k){return k==='src'?src:null},
        getBoundingClientRect(){return {left:10,top:10,right:50,bottom:50,width:40,height:40}},
        getClientRects(){return [{width:40,height:40}]},
        _computed:{display:'block',visibility:'visible',opacity:'1'}
      }))
      const fakeDoc={
        title,
        body:{innerText:bodyText,scrollWidth:layoutState.scrollWidth??currentViewport.width,scrollHeight:layoutState.scrollHeight??currentViewport.height},
        documentElement:{
          scrollWidth:layoutState.scrollWidth??currentViewport.width,
          scrollHeight:layoutState.scrollHeight??currentViewport.height,
          clientWidth:currentViewport.width,
          clientHeight:currentViewport.height,
          appendChild(){}
        },
        querySelector(sel){
          if(sel==='h1,h2,[role=heading]')return makeEl('#hero',els['#hero'])
          return makeEl(sel,els[sel])
        },
        querySelectorAll(sel){
          if(sel==='img')return imgs
          const one=makeEl(sel,els[sel])
          return one?[one]:[]
        },
        createElement(){return {style:{},remove(){}}}
      }
      const fakeWin={
        innerWidth:currentViewport.width,
        innerHeight:currentViewport.height,
        document:fakeDoc
      }
      const src='('+fn.toString()+')(arg)'
      const ctx=vm.createContext({
        arg,
        window:fakeWin,
        document:fakeDoc,
        getComputedStyle:el=>el?._computed||{display:'block',visibility:'visible',opacity:'1',getPropertyValue:()=>''},
        requestAnimationFrame:cb=>cb(),
        setTimeout,
        clearTimeout,
        Date,
        Math,
        Number,
        String,
        Array,
        Object,
        Boolean,
        URL
      })
      return await vm.runInContext(src,ctx)
    }
  }

  const ctx=vm.createContext({
    taskSpace:async()=>({spaceId:55,page:()=>fakePage}),
    console:{log:(...a)=>logs.push(a.join(' '))},
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    JSON,
    URL,
    Error
  })
  await vm.runInContext('(async()=>{\n'+script+'\n})()',ctx)
  const line=logs.find(l=>l.startsWith('__AGH_EGO__'))
  assert.ok(line,'expected __AGH_EGO__ marker output')
  return JSON.parse(line.slice('__AGH_EGO__'.length))
}

test('detectFramework 同步识别 Vite React/Vue/Svelte、Next.js（含无 index.html 与子目录）并保留静态返回 null 与安全边界',t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-detect-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))

  // 1. Plain static repo (even with minimal package.json) returns null.
  const staticRepo=join(base,'static-site')
  mkdirSync(staticRepo,{recursive:true})
  writeFileSync(join(staticRepo,'index.html'),'<!doctype html><html><body>Hi</body></html>')
  writeFileSync(join(staticRepo,'package.json'),'{"name":"plain-static"}\n')
  assert.equal(detectFramework(staticRepo),null)
  assert.equal(detectFramework(staticRepo,'index.html'),null)

  // 2. Vite React at root.
  const viteReact=join(base,'vite-react')
  mkdirSync(join(viteReact,'src','components'),{recursive:true})
  mkdirSync(join(viteReact,'node_modules','react'),{recursive:true})
  writeFileSync(join(viteReact,'package.json'),JSON.stringify({
    name:'vr-app',
    dependencies:{react:'^19.0.0','react-dom':'^19.0.0'},
    devDependencies:{vite:'^6.0.0','@vitejs/plugin-react':'^4.0.0'}
  }))
  writeFileSync(join(viteReact,'index.html'),'<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>')
  writeFileSync(join(viteReact,'src','main.tsx'),'import App from "./App"\n')
  writeFileSync(join(viteReact,'src','App.tsx'),'export default function App(){ return <h1>React</h1> }\n')
  writeFileSync(join(viteReact,'src','components','Hero.tsx'),'export function Hero(){ return <section/> }\n')
  writeFileSync(join(viteReact,'src','App.test.tsx'),'// test file excluded\n')
  writeFileSync(join(viteReact,'.env'),'SECRET=1\n')
  writeFileSync(join(viteReact,'src','secrets.ts'),'export const s=1\n')
  const outside=join(base,'outside.tsx')
  writeFileSync(outside,'export const leaked=1\n')
  symlinkSync(outside,join(viteReact,'src','LinkComp.tsx'))

  const vr=detectFramework(viteReact)
  assert.ok(vr&&typeof vr==='object')
  assert.equal(vr.kind,'vite-react')
  assert.equal(vr.root,realpathSync(viteReact))
  assert.ok(Array.isArray(vr.files)&&vr.files.length>=2)
  assert.equal(vr.files[0],'src/App.tsx')
  assert.ok(vr.files.includes('src/components/Hero.tsx'))
  assert.equal(vr.files.includes('src/App.test.tsx'),false)
  assert.equal(vr.files.includes('.env'),false)
  assert.equal(vr.files.includes('src/secrets.ts'),false)
  assert.equal(vr.files.includes('src/LinkComp.tsx'),false)
  // Static subdir inside a Vite repo must NOT be misclassified as Vite.
  mkdirSync(join(viteReact,'docs'),{recursive:true})
  writeFileSync(join(viteReact,'docs','index.html'),'<!doctype html><html><body>Docs</body></html>')
  assert.equal(detectFramework(viteReact,'docs/index.html'),null)

  // 3. Vite Vue and Vite Svelte in subdirectories inside a monorepo.
  const mono=join(base,'mono')
  const vueDir=join(mono,'apps','vue-web')
  const svelteDir=join(mono,'packages','svelte-ui')
  mkdirSync(join(vueDir,'src','components'),{recursive:true})
  mkdirSync(join(svelteDir,'src','lib'),{recursive:true})
  writeFileSync(join(vueDir,'package.json'),JSON.stringify({
    name:'vue-web',
    dependencies:{vue:'^3.5.0'},
    devDependencies:{vite:'^6.0.0','@vitejs/plugin-vue':'^5.0.0'}
  }))
  writeFileSync(join(vueDir,'index.html'),'<!doctype html><html><body><div id="app"></div></body></html>')
  writeFileSync(join(vueDir,'src','App.vue'),'<template><h1>Vue</h1></template>\n')
  writeFileSync(join(vueDir,'src','components','Counter.vue'),'<template><button/></template>\n')

  writeFileSync(join(svelteDir,'package.json'),JSON.stringify({
    name:'svelte-ui',
    devDependencies:{vite:'^6.0.0',svelte:'^5.0.0','@sveltejs/vite-plugin-svelte':'^4.0.0'}
  }))
  writeFileSync(join(svelteDir,'index.html'),'<!doctype html><html><body><div id="app"></div></body></html>')
  writeFileSync(join(svelteDir,'src','App.svelte'),'<h1>Svelte</h1>\n')
  writeFileSync(join(svelteDir,'src','lib','Badge.svelte'),'<span>OK</span>\n')

  const vv=detectFramework(mono,'apps/vue-web/index.html')
  assert.equal(vv?.kind,'vite-vue')
  assert.equal(vv?.root,realpathSync(vueDir))
  assert.equal(vv?.files[0],'apps/vue-web/src/App.vue')
  assert.ok(vv?.files.includes('apps/vue-web/src/components/Counter.vue'))

  const vs=detectFramework(mono,'./packages/svelte-ui/index.html')
  assert.equal(vs?.kind,'vite-svelte')
  assert.equal(vs?.root,realpathSync(svelteDir))
  assert.equal(vs?.files[0],'packages/svelte-ui/src/App.svelte')
  assert.ok(vs?.files.includes('packages/svelte-ui/src/lib/Badge.svelte'))

  // 4. Next.js App Router at root WITHOUT index.html on disk (even when vitest/vite is in devDependencies).
  const nextRoot=join(base,'next-app')
  mkdirSync(join(nextRoot,'app','components'),{recursive:true})
  writeFileSync(join(nextRoot,'package.json'),JSON.stringify({
    name:'next-demo',
    scripts:{dev:'next dev',build:'next build',start:'next start'},
    dependencies:{next:'15.0.0',react:'19.0.0','react-dom':'19.0.0'},
    devDependencies:{vite:'^6.0.0'}
  }))
  writeFileSync(join(nextRoot,'app','layout.tsx'),'export default function Layout({children}){return <html><body>{children}</body></html>}\n')
  writeFileSync(join(nextRoot,'app','page.tsx'),'export default function Page(){return <h1>Next</h1>}\n')
  writeFileSync(join(nextRoot,'app','components','Panel.tsx'),'export function Panel(){return <div/>}\n')

  const nr=detectFramework(nextRoot)
  assert.equal(nr?.kind,'next')
  assert.equal(nr?.root,realpathSync(nextRoot))
  assert.equal(nr?.files[0],'app/page.tsx')
  assert.ok(nr?.files.includes('app/layout.tsx'))
  assert.ok(nr?.files.includes('app/components/Panel.tsx'))
  // Non-index.html entry does not match virtual index.html convention.
  assert.equal(detectFramework(nextRoot,'other.html'),null)

  // 5. Next.js Pages Router in subdirectory WITHOUT index.html on disk.
  const nextSub=join(mono,'apps','next-portal')
  mkdirSync(join(nextSub,'pages'),{recursive:true})
  mkdirSync(join(nextSub,'components'),{recursive:true})
  writeFileSync(join(nextSub,'package.json'),JSON.stringify({
    name:'next-portal',
    dependencies:{next:'15.0.0',react:'19.0.0','react-dom':'19.0.0'}
  }))
  writeFileSync(join(nextSub,'next.config.mjs'),'export default {}\n')
  writeFileSync(join(nextSub,'pages','index.tsx'),'export default function Home(){return <h1>Portal</h1>}\n')
  writeFileSync(join(nextSub,'components','Header.tsx'),'export function Header(){return <header/>}\n')

  const ns=detectFramework(mono,'apps/next-portal/index.html')
  assert.equal(ns?.kind,'next')
  assert.equal(ns?.root,realpathSync(nextSub))
  assert.equal(ns?.files[0],'apps/next-portal/pages/index.tsx')
  assert.ok(ns?.files.includes('apps/next-portal/components/Header.tsx'))

  // 6. Security: traversal, sensitive segments, symlinked subdirs, and invalid dirs return null.
  symlinkSync(nextRoot,join(mono,'linked-next'))
  assert.equal(detectFramework(mono,'linked-next/index.html'),null)
  assert.equal(detectFramework(mono,'../next-app/index.html'),null)
  assert.equal(detectFramework(mono,'.git/index.html'),null)
  assert.equal(detectFramework(join(base,'does-not-exist'),'index.html'),null)
  assert.equal(detectFramework('','index.html'),null)
})

test('VisualPreview 自动支持 Vite React/Vue/Svelte 临时副本构建、应用候选、注入 picker、隔离依赖与清理',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-vite-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})

  // Monorepo with hoisted node_modules/vite and subdirectory Vite Vue app, plus standalone Vite React & Svelte apps.
  const mono=join(base,'mono-vite')
  const vueDir=join(mono,'apps','vue-web')
  mkdirSync(join(vueDir,'src'),{recursive:true})
  installStubVite(mono,{entrySource:'src/App.vue'})
  writeFileSync(join(mono,'package.json'),JSON.stringify({name:'mono-root',private:true}))
  writeFileSync(join(vueDir,'package.json'),JSON.stringify({
    name:'vue-web',
    dependencies:{vue:'^3.5.0'},
    devDependencies:{vite:'^6.0.0','@vitejs/plugin-vue':'^5.0.0'}
  }))
  writeFileSync(join(vueDir,'index.html'),'<!doctype html><html><body><div id="app"></div></body></html>')
  const origVue='<script setup>\nconst TITLE = "旧版 Vue 标题"\n</script>\n<template><h1>{{ TITLE }}</h1></template>\n'
  writeFileSync(join(vueDir,'src','App.vue'),origVue)
  writeFileSync(join(mono,'.env'),'TOP_SECRET=do-not-copy\n')

  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  const started=await vp.start({
    projectId:'proj-vite-vue',
    repoDir:mono,
    entry:'apps/vue-web/index.html',
    changes:[{
      path:'apps/vue-web/src/App.vue',
      op:'modify',
      before:origVue,
      after:origVue.replace('旧版 Vue 标题','新版 Vue 看板')
    }],
    injectPicker:true
  })
  assert.match(started.origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(started.url,started.origin+'/')
  assert.equal(started.entry,'apps/vue-web/index.html')
  assert.equal(started.framework?.kind,'vite-vue')

  const workDir=vp.workDirOf('proj-vite-vue')
  assert.ok(workDir&&workDir!==mono&&existsSync(workDir))
  assert.equal(existsSync(join(workDir,'.env')),false)
  // Source repo must remain completely untouched.
  assert.equal(readFileSync(join(vueDir,'src','App.vue'),'utf8'),origVue)
  assert.equal(existsSync(join(vueDir,'dist')),false)

  const htmlRes=await fetch(started.url)
  assert.equal(htmlRes.status,200)
  const html=await htmlRes.text()
  assert.ok(html.includes('新版 Vue 看板'))
  assert.ok(html.includes('data-agenthub-picker="1"'))
  assert.ok(html.includes(started.nonce))
  assert.ok(html.includes('apps/vue-web/index.html'))
  // Built JS asset serves cleanly from built outDir without picker script.
  const jsRes=await fetch(started.origin+'/assets/app.js')
  assert.equal(jsRes.status,200)
  const jsBody=await jsRes.text()
  assert.ok(jsBody.includes('新版 Vue 看板'))
  assert.equal(jsBody.includes('data-agenthub-picker'),false)
  // Sensitive files and source files are blocked.
  const port=Number(new URL(started.origin).port)
  const host='127.0.0.1:'+port
  assert.equal((await rawHttp({port,path:'/.env',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'/package.json',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'/apps/vue-web/src/App.vue',headers:{Host:host}})).status,403)

  vp.stop('proj-vite-vue')
  assert.equal(listPreviewDirs(dataRoot,'proj-vite-vue').length,0)
  assert.equal(existsSync(join(mono,'node_modules','vite','bin','vite.js')),true)
  await assert.rejects(()=>fetch(started.url))

  // Also verify Vite Svelte root project.
  const svelteRepo=join(base,'vite-svelte')
  mkdirSync(join(svelteRepo,'src'),{recursive:true})
  installStubVite(svelteRepo,{entrySource:'src/App.svelte'})
  writeFileSync(join(svelteRepo,'package.json'),JSON.stringify({
    name:'sv-app',
    devDependencies:{vite:'^6.0.0',svelte:'^5.0.0','@sveltejs/vite-plugin-svelte':'^4.0.0'}
  }))
  writeFileSync(join(svelteRepo,'index.html'),'<!doctype html><html><body><div id="app"></div></body></html>')
  writeFileSync(join(svelteRepo,'src','App.svelte'),'const TITLE = "Svelte 原版"\n')

  const svStarted=await vp.start({
    projectId:'proj-vite-svelte',
    repoDir:svelteRepo,
    entry:'index.html',
    changes:[{path:'src/App.svelte',op:'modify',after:'const TITLE = "Svelte 新版"\n'}],
    injectPicker:true
  })
  assert.equal(svStarted.framework?.kind,'vite-svelte')
  const svHtml=await (await fetch(svStarted.url)).text()
  assert.ok(svHtml.includes('Svelte 新版'))
  assert.ok(svHtml.includes('data-agenthub-picker="1"'))
  vp.stop('proj-vite-svelte')
  assert.equal(listPreviewDirs(dataRoot,'proj-vite-svelte').length,0)
})

test('VisualPreview 自动支持 Next.js（虚拟 index.html、子目录、网关安全禁开放代理、静态导出与清理）',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-next-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})

  // 1. Live Next.js App Router inside subdirectory with NO index.html file.
  const repo=join(base,'next-monorepo')
  const appDir=join(repo,'apps','portal')
  mkdirSync(join(appDir,'app'),{recursive:true})
  installStubNext(appDir,{pageSource:'app/page.tsx',mode:'ok'})
  writeFileSync(join(appDir,'package.json'),JSON.stringify({
    name:'next-portal',
    dependencies:{next:'15.0.0',react:'19.0.0','react-dom':'19.0.0'}
  }))
  const origPage='export default function Page(){ const TITLE = "旧 Next 首页"; return <h1>{TITLE}</h1> }\n'
  writeFileSync(join(appDir,'app','page.tsx'),origPage)
  writeFileSync(join(repo,'.env'),'NEXT_SECRET=hidden\n')

  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  const started=await vp.start({
    projectId:'proj-next-live',
    repoDir:repo,
    entry:'apps/portal/index.html',
    changes:[{
      path:'apps/portal/app/page.tsx',
      op:'modify',
      before:origPage,
      after:origPage.replace('旧 Next 首页','新版 Next 控制台')
    }],
    injectPicker:true
  })
  assert.match(started.origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(started.url,started.origin+'/')
  assert.equal(started.framework?.kind,'next')
  assert.equal(readFileSync(join(appDir,'app','page.tsx'),'utf8'),origPage)
  assert.equal(existsSync(join(appDir,'.next')),false)

  const port=Number(new URL(started.origin).port)
  const host='127.0.0.1:'+port

  // Root HTML renders candidate changes + picker injected + strips upstream X-Frame-Options.
  const rootRes=await rawHttp({port,path:'/',headers:{Host:host}})
  assert.equal(rootRes.status,200)
  assert.equal(rootRes.headers['x-frame-options'],undefined)
  assert.equal(rootRes.headers['x-content-type-options'],'nosniff')
  assert.match(rootRes.headers['content-security-policy']||'',/frame-ancestors/)
  assert.ok(rootRes.body.includes('新版 Next 控制台'))
  assert.ok(rootRes.body.includes('data-agenthub-picker="1"'))
  assert.ok(rootRes.body.includes(started.nonce))
  assert.ok(rootRes.body.includes('<p id="next-telemetry">1</p>'))

  // Virtual index.html and subdir entry redirect cleanly to '/'.
  const vIdx=await rawHttp({port,path:'/index.html',headers:{Host:host}})
  assert.equal(vIdx.status,302)
  assert.equal(vIdx.headers.location,'/')
  const vSub=await rawHttp({port,path:'/apps/portal/index.html',headers:{Host:host}})
  assert.equal(vSub.status,302)
  assert.equal(vSub.headers.location,'/')

  // Next.js /_next/static asset proxies cleanly without injecting picker.
  const chunkRes=await rawHttp({port,path:'/_next/static/chunks/app.js',headers:{Host:host}})
  assert.equal(chunkRes.status,200)
  assert.ok(chunkRes.body.includes('新版 Next 控制台'))
  assert.equal(chunkRes.body.includes('data-agenthub-picker'),false)

  // Local upstream redirect is rewritten to relative path; external redirect is blocked (no open redirect / proxy).
  const locRedir=await rawHttp({port,path:'/redirect-local',headers:{Host:host}})
  assert.equal(locRedir.status,302)
  assert.equal(locRedir.headers.location,'/')
  const extRedir=await rawHttp({port,path:'/redirect-ext',headers:{Host:host}})
  assert.equal(extRedir.status,502)

  // Strict gateway security: block forged Host/Origin/cross-site, non-GET/HEAD, open proxy targets, traversal, and sensitive files.
  assert.equal((await rawHttp({port,path:'/',headers:{Host:'evil.example'}})).status,403)
  assert.equal((await rawHttp({port,path:'/',headers:{Host:'localhost:'+port}})).status,403)
  assert.equal((await rawHttp({port,path:'/',headers:{Host:host,Origin:'https://evil.example'}})).status,403)
  assert.equal((await rawHttp({port,path:'/',headers:{Host:host,'Sec-Fetch-Site':'cross-site'}})).status,403)
  assert.equal((await rawHttp({port,method:'POST',path:'/',headers:{Host:host}})).status,405)
  assert.equal((await rawHttp({port,method:'DELETE',path:'/',headers:{Host:host}})).status,405)
  assert.equal((await rawHttp({port,path:'http://example.com/',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'//evil.example/a',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'/_next/image?url=https%3A%2F%2Fevil.example%2Fa.png',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'/%2e%2e/secret',headers:{Host:host}})).status,403)
  for(const bad of ['/.env','/.git/config','/package.json','/secrets.json','/private_key.pem','/.next/rendered.html','/node_modules/next/package.json']){
    const r=await rawHttp({port,path:bad,headers:{Host:host}})
    assert.equal(r.status,403,'expected 403 for '+bad)
    assert.equal(r.body.includes('LEAKED_IF_GATEWAY_FAILED'),false)
  }

  vp.stop('proj-next-live')
  await new Promise(r=>setTimeout(r,80))
  assert.equal(listPreviewDirs(dataRoot,'proj-next-live').length,0)
  await assert.rejects(()=>fetch(started.url))

  // 2. Next.js static export (output: 'export' -> out/index.html) works without spawning next start.
  const exportRepo=join(base,'next-export')
  mkdirSync(join(exportRepo,'app'),{recursive:true})
  installStubNext(exportRepo,{pageSource:'app/page.tsx',mode:'export'})
  writeFileSync(join(exportRepo,'package.json'),JSON.stringify({
    name:'next-export',
    dependencies:{next:'15.0.0',react:'19.0.0','react-dom':'19.0.0'}
  }))
  writeFileSync(join(exportRepo,'app','page.tsx'),'const TITLE = "静态导出 Next"\n')

  const expStarted=await vp.start({projectId:'proj-next-export',repoDir:exportRepo,entry:'index.html',changes:[],injectPicker:true})
  assert.equal(expStarted.framework?.kind,'next')
  const expHtml=await (await fetch(expStarted.url)).text()
  assert.ok(expHtml.includes('静态导出 Next'))
  assert.ok(expHtml.includes('data-agenthub-picker="1"'))
  vp.stop('proj-next-export')
  assert.equal(listPreviewDirs(dataRoot,'proj-next-export').length,0)
})

test('框架预览失败与取消清理：缺少依赖、构建失败、启动失败、构建中取消与非法改动均不留残留',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-clean-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})
  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  // 1. Missing local vite dependency fails with clear Chinese error and cleans sandboxRoot.
  const noDepVite=join(base,'vite-nodep')
  mkdirSync(join(noDepVite,'src'),{recursive:true})
  writeFileSync(join(noDepVite,'package.json'),JSON.stringify({name:'x',dependencies:{react:'19.0.0'},devDependencies:{vite:'6.0.0'}}))
  writeFileSync(join(noDepVite,'index.html'),'<!doctype html><html><body></body></html>')
  writeFileSync(join(noDepVite,'src','App.tsx'),'export default function App(){return null}\n')
  await assert.rejects(()=>vp.start({projectId:'p-nodep',repoDir:noDepVite,entry:'index.html'}),/node_modules\/vite|本地依赖/)
  assert.equal(listPreviewDirs(dataRoot,'p-nodep').length,0)

  // 2. Vite build failure rejects and cleans sandboxRoot.
  const failVite=join(base,'vite-fail')
  mkdirSync(join(failVite,'src'),{recursive:true})
  installStubVite(failVite,{entrySource:'src/App.tsx',mode:'fail'})
  writeFileSync(join(failVite,'package.json'),JSON.stringify({name:'x',dependencies:{react:'19.0.0'},devDependencies:{vite:'6.0.0'}}))
  writeFileSync(join(failVite,'index.html'),'<!doctype html><html><body></body></html>')
  writeFileSync(join(failVite,'src','App.tsx'),'export default function App(){return null}\n')
  await assert.rejects(()=>vp.start({projectId:'p-vfail',repoDir:failVite,entry:'index.html'}),/构建失败/)
  assert.equal(listPreviewDirs(dataRoot,'p-vfail').length,0)

  // 3. Reject candidate change attempting to touch package.json or .env in framework project.
  await assert.rejects(()=>vp.start({
    projectId:'p-badchg',repoDir:failVite,entry:'index.html',
    changes:[{path:'package.json',after:'{"name":"pwned"}'}]
  }),/敏感|路径/)
  assert.equal(listPreviewDirs(dataRoot,'p-badchg').length,0)

  // 4. Next.js start failure rejects and cleans sandboxRoot.
  const failNext=join(base,'next-fail-start')
  mkdirSync(join(failNext,'app'),{recursive:true})
  installStubNext(failNext,{pageSource:'app/page.tsx',mode:'fail-start'})
  writeFileSync(join(failNext,'package.json'),JSON.stringify({name:'nx',dependencies:{next:'15.0.0',react:'19.0.0'}}))
  writeFileSync(join(failNext,'app','page.tsx'),'const TITLE = "Next"\n')
  await assert.rejects(()=>vp.start({projectId:'p-nfail',repoDir:failNext,entry:'index.html'}),/启动失败|退出/)
  assert.equal(listPreviewDirs(dataRoot,'p-nfail').length,0)

  // 5. Abort during slow Vite build cancels quickly and cleans sandboxRoot.
  const slowVite=join(base,'vite-slow')
  mkdirSync(join(slowVite,'src'),{recursive:true})
  installStubVite(slowVite,{entrySource:'src/App.tsx',mode:'ok',sleepMs:10000})
  writeFileSync(join(slowVite,'package.json'),JSON.stringify({name:'sl',dependencies:{react:'19.0.0'},devDependencies:{vite:'6.0.0'}}))
  writeFileSync(join(slowVite,'index.html'),'<!doctype html><html><body></body></html>')
  writeFileSync(join(slowVite,'src','App.tsx'),'const TITLE = "Slow"\n')
  const ac=new AbortController()
  const t0=Date.now()
  setTimeout(()=>ac.abort(),120)
  await assert.rejects(()=>vp.start({projectId:'p-abort',repoDir:slowVite,entry:'index.html',signal:ac.signal}),/取消/)
  assert.ok(Date.now()-t0<4000,'abort should terminate build promptly')
  await new Promise(r=>setTimeout(r,80))
  assert.equal(listPreviewDirs(dataRoot,'p-abort').length,0)
})

test('runVisualCheck 自动支持 Vite React 与 Next.js 工程且取消时清理副本与进程',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-vcheck-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})

  // 1. Vite React runVisualCheck.
  const viteRepo=join(base,'vite-react-vc')
  mkdirSync(join(viteRepo,'src'),{recursive:true})
  installStubVite(viteRepo,{entrySource:'src/App.tsx'})
  writeFileSync(join(viteRepo,'package.json'),JSON.stringify({
    name:'vr',dependencies:{react:'19.0.0','react-dom':'19.0.0'},devDependencies:{vite:'6.0.0'}
  }))
  writeFileSync(join(viteRepo,'index.html'),'<!doctype html><html><body><div id="root"></div></body></html>')
  const origApp='const TITLE = "旧 React"\n'
  writeFileSync(join(viteRepo,'src','App.tsx'),origApp)

  let viteUrl=''
  const viteRes=await runVisualCheck({
    root:dataRoot,projectId:'p-vc-vite',taskId:'t-1',repoDir:viteRepo,entry:'index.html',
    changes:[{path:'src/App.tsx',op:'modify',before:origApp,after:'const TITLE = "新 React 验收"\n'}],
    assertions:[{selector:'#fw-title',op:'text',value:'新 React 验收'}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,url,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:61\n',stderr:''}
      viteUrl=url
      const html=await (await fetch(url)).text()
      assert.ok(html.includes('新 React 验收'))
      assert.equal(html.includes('data-agenthub-picker'),false)
      writeFileSync(extractShotPath(script),SAMPLE_PNG)
      return {
        code:0,stdout:'',
        stderr:'__AGH_EGO_TASK__61\n__AGH_EGO__'+JSON.stringify({
          taskId:61,ok:true,preset:'visual',title:'新 React 验收',textLength:10,
          observed:{title:'新 React 验收',steps:[{op:'text',ok:true}]},
          checks:[{kind:'assert',op:'text',selector:'#fw-title',label:'文本断言通过',ok:true}],
          error:''
        })+'\n'
      }
    }
  })
  assert.equal(viteRes.ok,true,viteRes.summary)
  await assert.rejects(()=>fetch(viteUrl))
  assert.equal(readFileSync(join(viteRepo,'src','App.tsx'),'utf8'),origApp)

  // 2. Next.js runVisualCheck (virtual index.html, no index.html on disk).
  const nextRepo=join(base,'next-vc')
  mkdirSync(join(nextRepo,'app'),{recursive:true})
  installStubNext(nextRepo,{pageSource:'app/page.tsx'})
  writeFileSync(join(nextRepo,'package.json'),JSON.stringify({
    name:'nx',dependencies:{next:'15.0.0',react:'19.0.0','react-dom':'19.0.0'}
  }))
  writeFileSync(join(nextRepo,'app','page.tsx'),'const TITLE = "旧 Next"\n')

  let nextUrl=''
  const nextRes=await runVisualCheck({
    root:dataRoot,projectId:'p-vc-next',taskId:'t-2',repoDir:nextRepo,entry:'index.html',
    changes:[{path:'app/page.tsx',op:'modify',after:'const TITLE = "新 Next 验收"\n'}],
    assertions:[{selector:'#next-title',op:'text',value:'新 Next 验收'}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,url,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:62\n',stderr:''}
      nextUrl=url
      const html=await (await fetch(url)).text()
      assert.ok(html.includes('新 Next 验收'))
      assert.equal(html.includes('data-agenthub-picker'),false)
      writeFileSync(extractShotPath(script),SAMPLE_PNG)
      return {
        code:0,stdout:'',
        stderr:'__AGH_EGO_TASK__62\n__AGH_EGO__'+JSON.stringify({
          taskId:62,ok:true,preset:'visual',title:'新 Next 验收',textLength:10,
          observed:{title:'新 Next 验收',steps:[{op:'text',ok:true}]},
          checks:[{kind:'assert',op:'text',selector:'#next-title',label:'文本断言通过',ok:true}],
          error:''
        })+'\n'
      }
    }
  })
  assert.equal(nextRes.ok,true,nextRes.summary)
  await assert.rejects(()=>fetch(nextUrl))

  // 3. Aborting runVisualCheck while framework build is running cancels promptly and cleans temp preview dirs.
  const slowNext=join(base,'next-vc-slow')
  mkdirSync(join(slowNext,'app'),{recursive:true})
  installStubNext(slowNext,{pageSource:'app/page.tsx',sleepMs:10000})
  writeFileSync(join(slowNext,'package.json'),JSON.stringify({name:'nx-slow',dependencies:{next:'15.0.0',react:'19.0.0'}}))
  writeFileSync(join(slowNext,'app','page.tsx'),'const TITLE = "Slow Next"\n')
  const ac=new AbortController()
  setTimeout(()=>ac.abort(),120)
  const abortRes=await runVisualCheck({
    root:dataRoot,projectId:'p-vc-abort',taskId:'t-3',repoDir:slowNext,entry:'index.html',
    assertions:[{selector:'#next-title',op:'text',value:'Slow Next'}],
    signal:ac.signal,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async()=>{throw Error('egoRunner must not run after build abort')}
  })
  assert.equal(abortRes.ok,false)
  assert.match(abortRes.results[0].error,/取消/)
  await new Promise(r=>setTimeout(r,80))
  assert.equal(listPreviewDirs(dataRoot,'p-vc-abort').length,0)
})

test('通用验收可配置捕获运行错误、失败请求与布局回归（脚本内执行 + 宿主侧兜底校验），不破坏默认行为',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-fw-checks-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  const staticRepo=join(base,'static')
  mkdirSync(dataRoot,{recursive:true})
  mkdirSync(staticRepo,{recursive:true})
  writeFileSync(join(staticRepo,'index.html'),'<!doctype html><html><body><h1 id="hero">Hello AgentHub</h1></body></html>')

  // 1. Invalid checks config is rejected with clear Chinese messages.
  assert.throws(()=>buildVisualEgoScript({url:'http://127.0.0.1:50001/',assertions:[],checks:'invalid'}),/配置/)
  assert.throws(()=>buildVisualEgoScript({url:'http://127.0.0.1:50001/',assertions:[],checks:{runtimeErrors:{script:'evil()'}}}),/禁止/)
  assert.throws(()=>buildVisualEgoScript({url:'http://127.0.0.1:50001/',assertions:[],checks:{failedRequests:{minStatus:200}}}),/状态码/)
  assert.throws(()=>buildVisualEgoScript({url:'http://127.0.0.1:50001/',assertions:[],checks:{layout:{maxHorizontalOverflow:-1}}}),/溢出/)

  // 2. Default behavior (checks omitted): pageerror is observed but does NOT fail passing assertions.
  const defaultScript=buildVisualEgoScript({
    url:'http://127.0.0.1:50001/',
    assertions:[{selector:'#hero',op:'text',value:'Hello AgentHub'}]
  })
  const defaultOut=await runGeneratedEgoScriptInVm(defaultScript,{
    pageErrors:['Uncaught TypeError: benign'],
    errorResponses:[{url:'http://127.0.0.1:50001/api/missing',status:404}],
    layoutState:{innerWidth:1280,innerHeight:800,scrollWidth:1600,scrollHeight:900,elements:{'#hero':{found:true,text:'Hello AgentHub'}}}
  })
  assert.equal(defaultOut.ok,true)
  assert.deepEqual(defaultOut.observed.pageErrors,['Uncaught TypeError: benign'])

  // 3. Enabled checks in generated script: clean page passes all checks.
  const strictChecks={
    runtimeErrors:true,
    failedRequests:true,
    layout:{enabled:true,maxHorizontalOverflow:2,checkBrokenImages:true,selectors:['#hero','#cta'],checkOverlap:true,viewport:{width:1280,height:800}}
  }
  const strictScript=buildVisualEgoScript({
    url:'http://127.0.0.1:50001/',
    assertions:[{selector:'#hero',op:'text',value:'Hello AgentHub'}],
    checks:strictChecks
  })
  const cleanOut=await runGeneratedEgoScriptInVm(strictScript,{
    // Favicon 404 is ignored by default when ignoreFavicon is true.
    errorResponses:[{url:'http://127.0.0.1:50001/favicon.ico',status:404}]
  })
  assert.equal(cleanOut.ok,true,cleanOut.error)
  assert.ok(cleanOut.checks.some(c=>c.op==='runtime-errors'&&c.ok))
  assert.ok(cleanOut.checks.some(c=>c.op==='failed-requests'&&c.ok))
  assert.ok(cleanOut.checks.some(c=>c.op==='layout'&&c.ok))

  // 4. Enabled checks fail on runtime errors (pageerror + console.error).
  const rtFail=await runGeneratedEgoScriptInVm(strictScript,{
    pageErrors:['ReferenceError: boom is not defined'],
    consoleErrors:['Hydration mismatch']
  })
  assert.equal(rtFail.ok,false)
  assert.ok(rtFail.observed.runtimeErrors.length>=2)
  assert.ok(rtFail.checks.some(c=>c.op==='runtime-errors'&&!c.ok))
  assert.match(rtFail.error,/运行错误/)

  // 5. Enabled checks fail on failed requests (network error + HTTP 500).
  const reqFail=await runGeneratedEgoScriptInVm(strictScript,{
    failedRequests:[{url:'http://127.0.0.1:50001/assets/chunk.js',reason:'net::ERR_ABORTED'}],
    errorResponses:[{url:'http://127.0.0.1:50001/api/items',status:500}]
  })
  assert.equal(reqFail.ok,false)
  assert.equal(reqFail.observed.failedRequests.length,2)
  assert.ok(reqFail.checks.some(c=>c.op==='failed-requests'&&!c.ok))
  assert.match(reqFail.error,/失败请求/)

  // 6. Enabled checks fail on layout regressions (horizontal overflow, broken image, clipped selector, overlapping elements).
  const mobileLayoutScript=buildVisualEgoScript({
    url:'http://127.0.0.1:50001/',
    assertions:[{selector:'#hero',op:'text',value:'Hello AgentHub'}],
    checks:{
      runtimeErrors:true,
      failedRequests:true,
      layout:{enabled:true,maxHorizontalOverflow:2,checkBrokenImages:true,selectors:['#hero','#cta'],checkOverlap:true,viewport:{width:375,height:812}}
    }
  })
  const layoutFail=await runGeneratedEgoScriptInVm(mobileLayoutScript,{
    layoutState:{
      innerWidth:375,
      innerHeight:812,
      scrollWidth:520,
      scrollHeight:900,
      brokenImages:['/img/missing.png'],
      elements:{
        '#hero':{found:true,text:'Hello AgentHub',rect:{left:10,top:20,right:420,bottom:80,width:410,height:60}},
        '#cta':{found:true,text:'开始',rect:{left:10,top:50,right:180,bottom:100,width:170,height:50}}
      }
    }
  })
  assert.equal(layoutFail.ok,false)
  assert.equal(layoutFail.observed.layout.innerWidth,375)
  assert.ok(layoutFail.observed.layout.horizontalOverflow>0)
  assert.equal(layoutFail.observed.layout.brokenImages.length,1)
  assert.ok(layoutFail.observed.layout.selectorIssues.length>=1)
  assert.ok(layoutFail.observed.layout.overlaps.length>=1)
  assert.ok(layoutFail.checks.some(c=>c.op==='layout'&&!c.ok))
  assert.match(layoutFail.error,/布局回归/)

  // 7. Host-side defense-in-depth in runVisualCheck rejects spoofed ok:true when enabled checks observe regressions.
  const hostGuardRes=await runVisualCheck({
    root:dataRoot,projectId:'p-guard',taskId:'t-guard',repoDir:staticRepo,entry:'index.html',
    assertions:[{selector:'#hero',op:'text',value:'Hello AgentHub'}],
    checks:{runtimeErrors:true,failedRequests:true,layout:true},
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:71\n',stderr:''}
      writeFileSync(extractShotPath(script),SAMPLE_PNG)
      return {
        code:0,stdout:'',
        stderr:'__AGH_EGO_TASK__71\n__AGH_EGO__'+JSON.stringify({
          taskId:71,ok:true,preset:'visual',title:'Hello',textLength:14,
          observed:{
            title:'Hello',
            runtimeErrors:['TypeError: spoofed'],
            failedRequests:[{url:'http://127.0.0.1:50001/api',status:500,reason:'HTTP 500'}],
            layout:{horizontalOverflow:48,brokenImages:[],selectorIssues:[],overlaps:[],issues:['横向溢出 48px']}
          },
          checks:[{kind:'assert',op:'text',selector:'#hero',label:'通过',ok:true}],
          error:''
        })+'\n'
      }
    }
  })
  assert.equal(hostGuardRes.ok,false)
  assert.match(hostGuardRes.results[0].error,/运行错误|失败请求|布局回归/)
})
