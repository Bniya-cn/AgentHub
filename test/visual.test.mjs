import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,symlinkSync,linkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import vm from 'node:vm'
import {readEvidencePng} from '../ego.mjs'
import {VisualPreview,runVisualCheck,buildVisualEgoScript,validateAssertions} from '../visual.mjs'

// Minimal valid 1x1 PNG buffer matching PNG magic header and size >= 32 bytes.
const SAMPLE_PNG=Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d6510b0000000049454e44ae426082',
  'hex'
)

const ORIG_HTML=`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>静态示例应用</title>
  <link rel="stylesheet" href="./styles.css">
</head>
<body>
  <main id="app">
    <h1 id="page-title">任务清单</h1>
    <div class="toolbar">
      <input id="item-input" type="text" placeholder="输入新条目">
      <button id="add-btn" type="button">添加条目</button>
    </div>
    <ul id="item-list">
      <li class="item">默认事项</li>
    </ul>
    <p id="status-msg" class="muted">就绪</p>
    <div id="hidden-box" style="display:none">隐藏面板</div>
  </main>
  <script src="./app.js" defer></script>
</body>
</html>
`

const ORIG_CSS=`body { margin: 0; font-family: sans-serif; }
#page-title { font-size: 28px; color: rgb(24, 34, 48); }
#add-btn { background-color: #2563eb; color: #ffffff; padding: 8px 14px; }
`

const ORIG_JS=`document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('item-input')
  const btn = document.getElementById('add-btn')
  const list = document.getElementById('item-list')
  const status = document.getElementById('status-msg')
  const addItem = () => {
    const val = (input.value || '').trim()
    if (!val) return
    const li = document.createElement('li')
    li.className = 'item'
    li.textContent = val
    list.appendChild(li)
    status.textContent = '已添加：' + val
    input.value = ''
  }
  btn.addEventListener('click', addItem)
  input.addEventListener('keydown', e => { if (e.key === 'Enter') addItem() })
})
`

const ORIG_SVG='<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>\n'

function makeStaticFixture(t){
  const base=mkdtempSync(join(tmpdir(),'hub-visual-'))
  const root=join(base,'data')
  const repoDir=join(base,'static-app')
  const outsideFile=join(base,'outside-secret.txt')
  mkdirSync(root,{recursive:true})
  mkdirSync(join(repoDir,'assets'),{recursive:true})
  writeFileSync(outsideFile,'OUTSIDE_TOP_SECRET')
  writeFileSync(join(repoDir,'index.html'),ORIG_HTML)
  writeFileSync(join(repoDir,'styles.css'),ORIG_CSS)
  writeFileSync(join(repoDir,'app.js'),ORIG_JS)
  writeFileSync(join(repoDir,'assets','badge.svg'),ORIG_SVG)
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  return {base,root,repoDir,outsideFile}
}

function extractShotPath(script){
  const m=script.match(/"page":"((?:[^"\\]|\\.)+\.png)"/)
  assert.ok(m,'expected screenshot path in Ego script')
  return JSON.parse('"'+m[1]+'"')
}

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

// Lightweight DOM + Shadow DOM harness to exercise the injected picker script in node:vm.
function createDomHarness(nonceExpected){
  const posted=[]
  class FakeEvent{
    constructor(type,opts={}){
      this.type=type
      this.key=opts.key||''
      this.clientX=opts.clientX??0
      this.clientY=opts.clientY??0
      this.bubbles=opts.bubbles!==false
      this.cancelable=opts.cancelable!==false
      this.defaultPrevented=false
      this.propagationStopped=false
      this.immediateStopped=false
      this.target=null
      this._path=[]
    }
    preventDefault(){this.defaultPrevented=true}
    stopPropagation(){this.propagationStopped=true}
    stopImmediatePropagation(){this.immediateStopped=true;this.propagationStopped=true}
    composedPath(){return this._path.slice()}
  }
  class FakeClassList{
    constructor(el){this.el=el}
    _list(){return (this.el.className||'').trim().split(/\s+/).filter(Boolean)}
    add(...names){const s=new Set([...this._list(),...names]);this.el.className=[...s].join(' ')}
    remove(...names){const drop=new Set(names);this.el.className=this._list().filter(x=>!drop.has(x)).join(' ')}
    contains(name){return this._list().includes(name)}
    [Symbol.iterator](){return this._list()[Symbol.iterator]()}
  }
  class FakeElement{
    constructor(tag,root){
      this.nodeType=1
      this.tagName=tag.toUpperCase()
      this.id=''
      this.className=''
      this.classList=new FakeClassList(this)
      this.attrs=new Map()
      this.children=[]
      this.parentNode=null
      this.parentElement=null
      this.shadowRoot=null
      this._root=root||null
      this._text=''
      this._html=''
      this._listeners={capture:new Map(),bubble:new Map()}
      this.style={cssText:'',cursor:'',display:'',left:'',top:'',width:'',height:''}
      this._rect={left:20,top:30,width:140,height:36,right:160,bottom:66}
      this._computed={
        color:'rgb(24, 34, 48)',backgroundColor:'rgb(37, 99, 235)',fontSize:'16px',
        fontWeight:'500',fontFamily:'sans-serif',lineHeight:'24px',padding:'8px 14px',
        margin:'0px',borderRadius:'6px',display:'block',width:'140px',height:'36px'
      }
      this.placeholder=''
      this.value=''
      this.type=''
    }
    get isConnected(){
      let cur=this
      while(cur){
        if(cur===doc.documentElement||cur._isShadowRoot)return true
        cur=cur.parentNode
      }
      return false
    }
    get textContent(){return this._text||this.children.map(c=>c.textContent).join('')}
    set textContent(v){this._text=String(v??'');this.children=[]}
    get innerText(){return this.textContent}
    set innerText(v){this.textContent=v}
    get innerHTML(){return this._html}
    set innerHTML(v){
      this._html=String(v??'')
      this.children=[]
      // Materialize picker shadow controls declared via innerHTML.
      if(this._html.includes('id="agenthub-pick-toggle"')){
        const btn=new FakeElement('button',this._isShadowRoot?this:this._root)
        btn.id='agenthub-pick-toggle'
        const hint=new FakeElement('span',this._isShadowRoot?this:this._root)
        hint.id='agenthub-pick-hint'
        const box=new FakeElement('div',this._isShadowRoot?this:this._root)
        box.id='agenthub-pick-box'
        const label=new FakeElement('div',this._isShadowRoot?this:this._root)
        label.id='agenthub-pick-label'
        this.appendChild(box)
        this.appendChild(label)
        this.appendChild(hint)
        this.appendChild(btn)
      }
    }
    setAttribute(k,v){
      const val=String(v)
      this.attrs.set(k,val)
      if(k==='id')this.id=val
      if(k==='class')this.className=val
      if(k==='placeholder')this.placeholder=val
      if(k==='type')this.type=val
    }
    getAttribute(k){
      if(k==='id')return this.id||null
      if(k==='class')return this.className||null
      if(k==='placeholder')return this.placeholder||this.attrs.get(k)||null
      return this.attrs.has(k)?this.attrs.get(k):null
    }
    hasAttribute(k){return this.getAttribute(k)!==null}
    removeAttribute(k){this.attrs.delete(k)}
    appendChild(child){
      child.parentNode=this
      child.parentElement=this._isShadowRoot?null:this
      child._root=this._isShadowRoot?this:this._root
      this.children.push(child)
      return child
    }
    remove(){
      if(!this.parentNode)return
      this.parentNode.children=this.parentNode.children.filter(c=>c!==this)
      this.parentNode=null;this.parentElement=null
    }
    contains(node){
      let cur=node
      while(cur){
        if(cur===this)return true
        cur=cur.parentNode||cur.host||null
      }
      return false
    }
    getRootNode(){return this._root||doc}
    attachShadow(){
      const sr=new FakeElement('#shadow-root',null)
      sr._isShadowRoot=true
      sr.host=this
      this.shadowRoot=sr
      return sr
    }
    getBoundingClientRect(){return {...this._rect}}
    addEventListener(type,fn,opts){
      const cap=typeof opts==='boolean'?opts:Boolean(opts?.capture)
      const bucket=cap?this._listeners.capture:this._listeners.bubble
      if(!bucket.has(type))bucket.set(type,[])
      bucket.get(type).push(fn)
    }
    querySelector(sel){return this.querySelectorAll(sel)[0]||null}
    querySelectorAll(sel){
      const out=[]
      const visit=node=>{
        for(const child of node.children){
          if(matchesSelector(child,sel))out.push(child)
          visit(child)
        }
      }
      visit(this)
      return out
    }
    click(){dispatchEventOn(this,new FakeEvent('click',{clientX:this._rect.left+4,clientY:this._rect.top+4}))}
  }

  function matchSimple(el,part){
    const m=part.match(/^([a-z0-9*-]*)(?:#([^\s.:[\]]+))?((?:\.[^\s.:[\]]+)*)(?:\[([^\]]+)\])?(?::nth-of-type\((\d+)\))?$/i)
    if(!m)return false
    const [,tag,id,clsStr,attrStr,nth]=m
    if(tag&&tag!=='*'&&el.tagName.toLowerCase()!==tag.toLowerCase())return false
    if(id&&el.id!==id.replace(/\\/g,''))return false
    if(clsStr){
      for(const c of clsStr.split('.').filter(Boolean)){
        if(!el.classList.contains(c.replace(/\\/g,'')))return false
      }
    }
    if(attrStr){
      const am=attrStr.match(/^([a-z0-9_-]+)=["']([^"']*)["']$/i)
      if(!am||el.getAttribute(am[1])!==am[2])return false
    }
    if(nth){
      const parent=el.parentElement
      if(!parent)return false
      const same=parent.children.filter(c=>c.tagName===el.tagName)
      if(same.indexOf(el)+1!==Number(nth))return false
    }
    return true
  }

  function matchesSelector(el,selector){
    const parts=selector.split(/\s*>\s*/).map(s=>s.trim()).filter(Boolean)
    if(!parts.length)return false
    let cur=el
    for(let i=parts.length-1;i>=0;i--){
      if(!cur||!matchSimple(cur,parts[i]))return false
      cur=cur.parentElement
    }
    return true
  }

  const docListeners={capture:new Map(),bubble:new Map()}
  const winListeners={capture:new Map(),bubble:new Map()}
  const doc={
    readyState:'complete',
    referrer:'http://127.0.0.1:48739/',
    documentElement:null,
    body:null,
    _pointTarget:null,
    createElement(tag){return new FakeElement(tag,doc)},
    querySelector(sel){return doc.documentElement.querySelector(sel)},
    querySelectorAll(sel){return doc.documentElement.querySelectorAll(sel)},
    elementFromPoint(){return doc._pointTarget},
    addEventListener(type,fn,opts){
      const cap=typeof opts==='boolean'?opts:Boolean(opts?.capture)
      const bucket=cap?docListeners.capture:docListeners.bubble
      if(!bucket.has(type))bucket.set(type,[])
      bucket.get(type).push(fn)
    }
  }
  doc.documentElement=new FakeElement('html',doc)
  doc.body=new FakeElement('body',doc)
  doc.documentElement.appendChild(doc.body)

  const win={
    document:doc,
    location:{origin:'http://127.0.0.1:51234',href:'http://127.0.0.1:51234/index.html'},
    CSS:{escape:s=>String(s).replace(/([^\w-])/g,'\\$1')},
    URL,
    getComputedStyle(el){return el._computed},
    addEventListener(type,fn,opts){
      const cap=typeof opts==='boolean'?opts:Boolean(opts?.capture)
      const bucket=cap?winListeners.capture:winListeners.bubble
      if(!bucket.has(type))bucket.set(type,[])
      bucket.get(type).push(fn)
    },
    parent:{
      postMessage(data,targetOrigin){posted.push({data,targetOrigin})}
    },
    postMessage(data,targetOrigin){posted.push({data,targetOrigin,self:true})},
    setTimeout,
    clearTimeout
  }
  win.window=win

  function buildPath(target){
    const path=[]
    let cur=target
    while(cur){
      path.push(cur)
      if(cur._isShadowRoot&&cur.host)cur=cur.host
      else cur=cur.parentNode
    }
    path.push(doc,win)
    return path
  }

  function invoke(map,type,ev){
    const list=map.get(type)||[]
    for(const fn of list){
      if(ev.immediateStopped)break
      fn(ev)
    }
  }

  function dispatchEventOn(target,ev){
    ev.target=target
    ev._path=buildPath(target)
    const chain=[...ev._path].reverse()
    // Capture phase from window -> document -> target.
    for(const node of chain){
      if(ev.propagationStopped)break
      if(node===win)invoke(winListeners.capture,ev.type,ev)
      else if(node===doc)invoke(docListeners.capture,ev.type,ev)
      else if(node._listeners)invoke(node._listeners.capture,ev.type,ev)
    }
    // Bubble phase from target -> document -> window.
    for(const node of ev._path){
      if(ev.propagationStopped)break
      if(node===win)invoke(winListeners.bubble,ev.type,ev)
      else if(node===doc)invoke(docListeners.bubble,ev.type,ev)
      else if(node._listeners)invoke(node._listeners.bubble,ev.type,ev)
    }
    return ev
  }

  // Build representative elements from the static app fixture.
  const main=doc.createElement('main');main.id='app'
  const h1=doc.createElement('h1');h1.id='page-title';h1.textContent='任务清单'
  const input=doc.createElement('input');input.id='item-input';input.placeholder='输入新条目'
  const btn=doc.createElement('button');btn.id='add-btn';btn.textContent='添加条目'
  const list=doc.createElement('ul');list.id='item-list'
  const item0=doc.createElement('li');item0.className='item';item0.textContent='默认事项'
  list.appendChild(item0)
  main.appendChild(h1);main.appendChild(input);main.appendChild(btn);main.appendChild(list)
  doc.body.appendChild(main)

  let normalClicks=0
  btn.addEventListener('click',()=>{
    normalClicks++
    const li=doc.createElement('li')
    li.className='item'
    li.textContent='动态新增-'+normalClicks
    li._rect={left:24,top:90+normalClicks*32,width:200,height:28,right:224,bottom:118+normalClicks*32}
    list.appendChild(li)
  })

  return {
    win,doc,FakeEvent,dispatchEventOn,posted,
    els:{main,h1,input,btn,list,item0},
    get normalClicks(){return normalClicks},
    runScript(code){
      const ctx=vm.createContext({window:win,document:doc,URL,CSS:win.CSS,getComputedStyle:win.getComputedStyle,setTimeout,clearTimeout})
      vm.runInContext(code,ctx)
      assert.ok(nonceExpected)
    }
  }
}

test('VisualPreview 启动隔离随机端口静态预览、应用临时副本改动、加载本地 CSS/JS 并在停止后清理副本',async t=>{
  const {root,repoDir}=makeStaticFixture(t)
  const vp=new VisualPreview(root)
  t.after(()=>vp.stopAll())

  const updatedHtml=ORIG_HTML.replace('任务清单','新版任务看板')
  const updatedCss=ORIG_CSS+'\n#page-title { letter-spacing: 1px; }\n'
  const createdJs='window.__EXTRA_READY = true;\n'

  const started=await vp.start({
    projectId:'proj-alpha',
    repoDir,
    entry:'index.html',
    changes:[
      {path:'index.html',op:'modify',before:ORIG_HTML,after:updatedHtml},
      {path:'styles.css',op:'modify',before:ORIG_CSS,after:updatedCss},
      {path:'extra.js',op:'create',before:null,after:createdJs}
    ]
  })
  assert.match(started.origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(started.url.startsWith(started.origin+'/'))
  assert.equal(typeof started.nonce,'string')
  assert.ok(started.nonce.length>=24)

  const workDir=vp.workDirOf('proj-alpha')
  assert.ok(workDir&&workDir!==repoDir&&existsSync(workDir))

  // Source repo must remain completely untouched.
  assert.equal(readFileSync(join(repoDir,'index.html'),'utf8'),ORIG_HTML)
  assert.equal(readFileSync(join(repoDir,'styles.css'),'utf8'),ORIG_CSS)
  assert.equal(existsSync(join(repoDir,'extra.js')),false)

  // Mutating repoDir after start must not leak into the frozen preview copy.
  writeFileSync(join(repoDir,'index.html'),ORIG_HTML.replace('任务清单','源目录外部改动'))

  const htmlRes=await fetch(started.url)
  assert.equal(htmlRes.status,200)
  assert.match(htmlRes.headers.get('content-type')||'',/text\/html/i)
  assert.equal(htmlRes.headers.get('x-content-type-options'),'nosniff')
  assert.equal(htmlRes.headers.get('cache-control'),'no-store')
  assert.match(htmlRes.headers.get('content-security-policy')||'',/frame-ancestors\s+http:\/\/127\.0\.0\.1:\*/)
  const htmlBody=await htmlRes.text()
  assert.ok(htmlBody.includes('新版任务看板'))
  assert.equal(htmlBody.includes('源目录外部改动'),false)
  assert.ok(htmlBody.includes('agenthub:pick'))
  assert.ok(htmlBody.includes(started.nonce))

  // Root path "/" also resolves to index.html.
  const rootRes=await fetch(started.origin+'/')
  assert.equal(rootRes.status,200)
  assert.ok((await rootRes.text()).includes('新版任务看板'))

  // Project local CSS, JS, newly added JS, and nested SVG assets all load cleanly.
  const cssRes=await fetch(started.origin+'/styles.css')
  assert.equal(cssRes.status,200)
  assert.match(cssRes.headers.get('content-type')||'',/text\/css/i)
  assert.ok((await cssRes.text()).includes('letter-spacing: 1px'))

  const jsRes=await fetch(started.origin+'/app.js')
  assert.equal(jsRes.status,200)
  assert.match(jsRes.headers.get('content-type')||'',/javascript/i)
  assert.ok((await jsRes.text()).includes('addItem'))

  const extraRes=await fetch(started.origin+'/extra.js')
  assert.equal(extraRes.status,200)
  assert.equal(await extraRes.text(),createdJs)

  const svgRes=await fetch(started.origin+'/assets/badge.svg')
  assert.equal(svgRes.status,200)
  assert.match(svgRes.headers.get('content-type')||'',/image\/svg\+xml/i)

  // Concurrent second project gets an isolated random port and independent nonce.
  const second=await vp.start({projectId:'proj-beta',repoDir,entry:'index.html',changes:[]})
  assert.notEqual(second.origin,started.origin)
  assert.notEqual(second.nonce,started.nonce)

  // Stopping proj-alpha closes its listener and removes its temporary copy while keeping proj-beta live.
  vp.stop('proj-alpha')
  assert.equal(existsSync(workDir),false)
  await assert.rejects(()=>fetch(started.url))
  assert.equal((await fetch(second.url)).status,200)

  const betaWork=vp.workDirOf('proj-beta')
  vp.stopAll()
  assert.equal(existsSync(betaWork),false)
  await assert.rejects(()=>fetch(second.url))
})

test('VisualPreview 安全边界：拦截非法 Host、Origin、跨站、写方法、路径穿越、软硬链接与敏感文件',async t=>{
  const {root,repoDir,outsideFile}=makeStaticFixture(t)
  // Populate sensitive files, dotdirs, node_modules, symlink, and hardlink inside repoDir.
  mkdirSync(join(repoDir,'.git'),{recursive:true})
  mkdirSync(join(repoDir,'node_modules','pkg'),{recursive:true})
  writeFileSync(join(repoDir,'.git','config'),'[core]\n\trepositoryformatversion = 0\n')
  writeFileSync(join(repoDir,'.env'),'API_SECRET=12345\n')
  writeFileSync(join(repoDir,'.env.local'),'TOKEN=abc\n')
  writeFileSync(join(repoDir,'secrets.json'),'{"secret":"no"}\n')
  writeFileSync(join(repoDir,'credentials.json'),'{"key":"no"}\n')
  writeFileSync(join(repoDir,'api-key.txt'),'sk-secret\n')
  writeFileSync(join(repoDir,'private_key.pem'),'-----BEGIN PRIVATE KEY-----\n')
  writeFileSync(join(repoDir,'package.json'),'{"name":"demo"}\n')
  writeFileSync(join(repoDir,'node_modules','pkg','index.js'),'export const x=1\n')
  symlinkSync(outsideFile,join(repoDir,'escape.html'))
  linkSync(outsideFile,join(repoDir,'hardlink.html'))

  const vp=new VisualPreview(root)
  t.after(()=>vp.stopAll())

  // Reject unsafe projectId, entry, and change paths upfront.
  await assert.rejects(()=>vp.start({projectId:'../escape',repoDir,entry:'index.html'}),/项目/)
  await assert.rejects(()=>vp.start({projectId:'proj-sec',repoDir,entry:'../outside-secret.txt'}),/入口/)
  await assert.rejects(()=>vp.start({projectId:'proj-sec',repoDir,entry:'.env'}),/入口/)
  await assert.rejects(()=>vp.start({projectId:'proj-sec',repoDir,entry:'app.js'}),/入口/)
  await assert.rejects(()=>vp.start({
    projectId:'proj-sec',repoDir,entry:'index.html',
    changes:[{path:'../escape.html',after:'<h1>bad</h1>'}]
  }),/路径/)
  await assert.rejects(()=>vp.start({
    projectId:'proj-sec',repoDir,entry:'index.html',
    changes:[{path:'.env',after:'LEAK=1'}]
  }),/路径|敏感/)

  const started=await vp.start({projectId:'proj-sec',repoDir,entry:'index.html',changes:[]})
  const port=Number(new URL(started.origin).port)
  const host='127.0.0.1:'+port

  // Host, Origin, Sec-Fetch-Site, and HTTP method boundaries.
  assert.equal((await rawHttp({port,path:'/index.html',headers:{Host:'evil.example'}})).status,403)
  assert.equal((await rawHttp({port,path:'/index.html',headers:{Host:'localhost:'+port}})).status,403)
  assert.equal((await rawHttp({port,path:'/index.html',headers:{Host:host,Origin:'https://evil.example'}})).status,403)
  assert.equal((await rawHttp({port,path:'/index.html',headers:{Host:host,'Sec-Fetch-Site':'cross-site'}})).status,403)
  assert.equal((await rawHttp({port,method:'POST',path:'/index.html',headers:{Host:host}})).status,405)
  assert.equal((await rawHttp({port,method:'DELETE',path:'/index.html',headers:{Host:host}})).status,405)

  // Path traversal & encoded traversal attacks.
  for(const badPath of ['/../outside-secret.txt','/%2e%2e/outside-secret.txt','/assets/../../outside-secret.txt','/%5c..%5coutside-secret.txt','/index.html%00.png']){
    const r=await rawHttp({port,path:badPath,headers:{Host:host}})
    assert.equal(r.status,403,'expected 403 for '+badPath)
    assert.equal(r.body.includes('OUTSIDE_TOP_SECRET'),false)
  }

  // Sensitive files & blocked directories.
  for(const sensitive of ['/.env','/.env.local','/.git/config','/secrets.json','/credentials.json','/api-key.txt','/private_key.pem','/package.json','/node_modules/pkg/index.js']){
    const r=await rawHttp({port,path:sensitive,headers:{Host:host}})
    assert.equal(r.status,403,'expected 403 for '+sensitive)
  }

  // Symlink and hardlink from repoDir were never copied into workDir.
  const workDir=vp.workDirOf('proj-sec')
  assert.equal(existsSync(join(workDir,'escape.html')),false)
  assert.equal(existsSync(join(workDir,'hardlink.html')),false)
  assert.equal(existsSync(join(workDir,'.env')),false)
  assert.equal(existsSync(join(workDir,'.git')),false)

  // Defense in depth: even a symlink or hardlink created later inside workDir is rejected at serve time.
  symlinkSync(outsideFile,join(workDir,'late-sym.html'))
  linkSync(outsideFile,join(workDir,'late-hard.html'))
  assert.equal((await rawHttp({port,path:'/late-sym.html',headers:{Host:host}})).status,403)
  assert.equal((await rawHttp({port,path:'/late-hard.html',headers:{Host:host}})).status,403)
})

test('VCT 式页面点选注入：选取开关、悬停高亮、动态元素选取发 postMessage 与退出后恢复普通交互',async t=>{
  const {root,repoDir}=makeStaticFixture(t)
  const vp=new VisualPreview(root)
  t.after(()=>vp.stopAll())

  const started=await vp.start({projectId:'proj-pick',repoDir,entry:'index.html',changes:[]})
  const html=await (await fetch(started.url)).text()
  const scriptMatch=html.match(/<script data-agenthub-picker="1">([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch,'expected injected picker script in preview HTML')
  const pickerCode=scriptMatch[1]
  assert.ok(pickerCode.includes('点选元素'))
  assert.ok(pickerCode.includes('退出点选'))

  const harness=createDomHarness(started.nonce)
  harness.runScript(pickerCode)

  const host=harness.doc.documentElement.children.find(c=>c.getAttribute('data-agenthub-picker')==='1')
  assert.ok(host?.shadowRoot,'expected picker shadow root mounted on documentElement')
  const toggleBtn=host.shadowRoot.querySelector('#agenthub-pick-toggle')
  const box=host.shadowRoot.querySelector('#agenthub-pick-box')
  assert.ok(toggleBtn&&box)

  // 1. Before enabling pick mode, clicking the page button executes normal interaction and adds a dynamic element.
  harness.els.btn.click()
  assert.equal(harness.normalClicks,1)
  assert.equal(harness.posted.length,0)
  const dynamicItem=harness.els.list.children[1]
  assert.equal(dynamicItem.textContent,'动态新增-1')

  // 2. Enable pick mode via the injected toggle button.
  toggleBtn.click()
  assert.equal(toggleBtn.getAttribute('aria-pressed'),'true')

  // 3. Hovering the dynamically created element shows and positions the highlight box.
  harness.doc._pointTarget=dynamicItem
  harness.dispatchEventOn(dynamicItem,new harness.FakeEvent('pointermove',{clientX:40,clientY:130}))
  assert.notEqual(box.style.display,'none')
  assert.equal(box.style.width,'200px')
  assert.equal(box.style.height,'28px')

  // 4. Clicking the dynamic element in pick mode posts the protocol message and suppresses page click handlers.
  harness.doc._pointTarget=dynamicItem
  const pickEv=harness.dispatchEventOn(dynamicItem,new harness.FakeEvent('click',{clientX:40,clientY:130}))
  assert.equal(pickEv.defaultPrevented,true)
  assert.equal(harness.posted.length,1)
  const msg1=harness.posted[0]
  assert.equal(msg1.targetOrigin,'http://127.0.0.1:48739')
  assert.equal(msg1.data.type,'agenthub:pick')
  assert.equal(msg1.data.nonce,started.nonce)
  assert.equal(msg1.data.pick.tag,'li')
  assert.equal(msg1.data.pick.text,'动态新增-1')
  assert.equal(msg1.data.pick.entry,'index.html')
  assert.ok(typeof msg1.data.pick.selector==='string'&&msg1.data.pick.selector.length>0)
  assert.equal(harness.doc.querySelector(msg1.data.pick.selector),dynamicItem)
  assert.equal(msg1.data.pick.styles.fontSize,'16px')

  // 5. Clicking input element reports placeholder and id selector.
  harness.doc._pointTarget=harness.els.input
  harness.dispatchEventOn(harness.els.input,new harness.FakeEvent('click',{clientX:30,clientY:40}))
  assert.equal(harness.posted.length,2)
  assert.equal(harness.posted[1].data.pick.selector,'#item-input')
  assert.equal(harness.posted[1].data.pick.tag,'input')
  assert.equal(harness.posted[1].data.pick.placeholder,'输入新条目')

  // 6. Clicking the page button while pick mode is active does NOT trigger normal page click.
  harness.doc._pointTarget=harness.els.btn
  harness.dispatchEventOn(harness.els.btn,new harness.FakeEvent('click',{clientX:30,clientY:40}))
  assert.equal(harness.normalClicks,1)
  assert.equal(harness.posted.length,3)

  // 7. Disabling pick mode restores normal interaction and hides the highlight box.
  toggleBtn.click()
  assert.equal(toggleBtn.getAttribute('aria-pressed'),'false')
  assert.equal(box.style.display,'none')
  harness.els.btn.click()
  assert.equal(harness.normalClicks,2)
  assert.equal(harness.posted.length,3)

  // 8. Re-enable and verify Escape key exits pick mode cleanly.
  toggleBtn.click()
  assert.equal(toggleBtn.getAttribute('aria-pressed'),'true')
  harness.dispatchEventOn(harness.doc.body,new harness.FakeEvent('keydown',{key:'Escape'}))
  assert.equal(toggleBtn.getAttribute('aria-pressed'),'false')
  assert.equal(box.style.display,'none')
})

test('buildVisualEgoScript 与 validateAssertions 严格校验本地地址、断言参数，拒绝动作空断言与任意脚本',()=>{
  assert.throws(()=>buildVisualEgoScript({url:'https://example.com/',assertions:[]}),/127\.0\.0\.1/)
  assert.throws(()=>buildVisualEgoScript({url:'http://localhost:8080/index.html',assertions:[]}),/127\.0\.0\.1/)
  assert.throws(()=>buildVisualEgoScript({url:'file:///etc/passwd',assertions:[]}),/127\.0\.0\.1/)

  // Action-only assertion sequences must be rejected (actions do not count as passing assertions).
  assert.throws(()=>validateAssertions([{selector:'#add-btn',op:'click',value:''}]),/动作不算成功断言/)
  assert.throws(()=>validateAssertions([
    {selector:'#item-input',op:'fill',value:'买菜'},
    {selector:'#item-input',op:'press',value:'Enter'}
  ]),/动作不算成功断言/)

  // Unknown ops, invalid CSS properties, invalid count values, and arbitrary script fields must fail.
  assert.throws(()=>validateAssertions([{selector:'h1',op:'eval',value:'1+1'}]),/不支持/)
  assert.throws(()=>validateAssertions([{selector:'h1',op:'css',value:'red',property:''}]),/CSS 属性/)
  assert.throws(()=>validateAssertions([{selector:'h1',op:'css',value:'red',property:'color;alert(1)'}]),/CSS 属性/)
  assert.throws(()=>validateAssertions([{selector:'.item',op:'count',value:'two'}]),/非负整数/)
  assert.throws(()=>validateAssertions([{selector:'h1',op:'text',value:'ok',script:'console.log(1)'}]),/禁止传入自定义脚本/)

  const valid=validateAssertions([
    {selector:'#item-input',op:'placeholder',value:'输入新条目'},
    {selector:'#item-input',op:'fill',value:'写测试'},
    {selector:'#add-btn',op:'click',value:''},
    {selector:'#item-input',op:'press',value:'Enter'},
    {selector:'#item-list',op:'contains',value:'写测试'},
    {selector:'.item',op:'count',value:'2'},
    {selector:'#page-title',op:'text',value:'任务清单'},
    {selector:'#page-title',op:'visible',value:'true'},
    {selector:'#add-btn',op:'css',property:'background-color',value:'#2563eb'}
  ])
  assert.equal(valid.length,9)
  const script=buildVisualEgoScript({
    url:'http://127.0.0.1:54321/index.html',
    assertions:valid,
    taskName:'agenthub-visual-test',
    shots:{page:'/tmp/test-shot.png'}
  })
  assert.ok(script.includes('task.spaceId'))
  assert.ok(script.includes('__AGH_EGO_TASK__'))
  assert.ok(script.includes('__AGH_EGO__'))
  assert.equal(script.includes('task.finish'),false,'finish must run in a separate Ego invocation')
})

test('runVisualCheck 顺序验收、解析 stderr、保存并校验真实 PNG、独立 finish、失败观测与动作不算成功断言',async t=>{
  const {root,repoDir}=makeStaticFixture(t)
  const projectId='proj-vcheck'
  const taskId='task-v1'
  const assertions=[
    {selector:'#item-input',op:'fill',value:'新任务'},
    {selector:'#add-btn',op:'click',value:''},
    {selector:'#status-msg',op:'text',value:'已添加：新任务'},
    {selector:'.item',op:'count',value:'2'}
  ]

  // 1. Passing run: Ego emits markers on stderr (ego-browser 2.2.1 behavior), writes real PNG, finishes separately.
  const calls=[]
  let liveUrl=''
  const passRes=await runVisualCheck({
    root,projectId,taskId,repoDir,entry:'index.html',
    changes:[{path:'index.html',op:'modify',before:ORIG_HTML,after:ORIG_HTML.replace('任务清单','验收标题')}],
    assertions,attempt:1,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,url,cleanup})=>{
      calls.push({script,url,cleanup:Boolean(cleanup)})
      if(cleanup){
        assert.ok(script.includes('taskSpace(77)'))
        assert.ok(script.includes('task.finish({keep:[]})'))
        return {code:0,stdout:'finished:77\n',stderr:'',cancelled:false,timedOut:false}
      }
      liveUrl=url
      assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/)
      // Preview must be serving candidate changes without picker overlay injected.
      const body=await (await fetch(url)).text()
      assert.ok(body.includes('验收标题'))
      assert.equal(body.includes('agenthub-picker-host'),false)
      const shotPath=extractShotPath(script)
      writeFileSync(shotPath,SAMPLE_PNG)
      const payload={
        taskId:77,spaceId:77,ok:true,preset:'visual',title:'静态示例应用',textLength:42,
        observed:{title:'静态示例应用',textLength:42,steps:[{op:'fill',ok:true},{op:'click',ok:true},{op:'text',ok:true,actual:'已添加：新任务'},{op:'count',ok:true,actual:2}]},
        checks:[
          {kind:'action',op:'fill',selector:'#item-input',label:'动作：在 #item-input 输入文本',ok:true},
          {kind:'action',op:'click',selector:'#add-btn',label:'动作：点击 #add-btn',ok:true},
          {kind:'assert',op:'text',selector:'#status-msg',label:'文本断言 #status-msg 等于 "已添加：新任务"',ok:true},
          {kind:'assert',op:'count',selector:'.item',label:'数量断言 .item 等于 2（实测 2）',ok:true}
        ],
        error:''
      }
      return {
        code:0,stdout:'',
        stderr:'__AGH_EGO_TASK__77\n__AGH_EGO__'+JSON.stringify(payload)+'\n',
        cancelled:false,timedOut:false
      }
    }
  })

  assert.equal(passRes.ok,true,passRes.summary)
  assert.equal(passRes.results.length,1)
  assert.equal(passRes.results[0].target,'web')
  assert.equal(passRes.results[0].ok,true)
  assert.equal(passRes.results[0].checks.length,4)
  assert.equal(passRes.results[0].shots.length,1)
  assert.deepEqual(passRes.results[0].screenshots,passRes.results[0].shots)
  assert.equal(passRes.results[0].error,'')
  assert.equal(calls.length,2)
  assert.equal(calls[0].cleanup,false)
  assert.equal(calls[1].cleanup,true)

  // Evidence PNG must be readable through ego.mjs readEvidencePng contract.
  const pngBuf=readEvidencePng(root,projectId,taskId,passRes.results[0].shots[0].file)
  assert.equal(pngBuf.equals(SAMPLE_PNG),true)

  // Preview server must be closed after runVisualCheck finishes; source repo untouched.
  await assert.rejects(()=>fetch(liveUrl))
  assert.equal(readFileSync(join(repoDir,'index.html'),'utf8'),ORIG_HTML)

  // 2. Action-only assertions fail without launching Ego.
  let invokedForActionOnly=false
  const actionOnlyRes=await runVisualCheck({
    root,projectId,taskId:'task-action-only',repoDir,entry:'index.html',changes:[],
    assertions:[{selector:'#add-btn',op:'click',value:''}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async()=>{invokedForActionOnly=true;return {code:0,stdout:'',stderr:''}}
  })
  assert.equal(actionOnlyRes.ok,false)
  assert.equal(invokedForActionOnly,false)
  assert.equal(actionOnlyRes.results[0].target,'web')
  assert.match(actionOnlyRes.results[0].error,/动作不算成功断言/)

  // 3. Defense-in-depth: spoofed Ego ok:true containing only action checks must still fail.
  const spoofedActionOnly=await runVisualCheck({
    root,projectId,taskId:'task-spoof-action',repoDir,entry:'index.html',changes:[],
    assertions:[{selector:'#page-title',op:'text',value:'任务清单'}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:91\n',stderr:''}
      writeFileSync(extractShotPath(script),SAMPLE_PNG)
      return {
        code:0,stdout:'__AGH_EGO_TASK__91\n__AGH_EGO__'+JSON.stringify({
          taskId:91,ok:true,checks:[{kind:'action',op:'click',label:'动作：点击 #add-btn',ok:true}],observed:{},error:''
        })+'\n',stderr:''
      }
    }
  })
  assert.equal(spoofedActionOnly.ok,false)
  assert.match(spoofedActionOnly.results[0].error,/动作不算成功断言|有效结果断言/)

  // 4. Failing assertion keeps real PNG evidence, reports concrete observed vs expected, and still calls separate finish.
  let failFinishCalled=false
  const failRes=await runVisualCheck({
    root,projectId,taskId:'task-fail',repoDir,entry:'index.html',changes:[],
    assertions:[{selector:'#page-title',op:'text',value:'期望新标题'}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,cleanup})=>{
      if(cleanup){failFinishCalled=script.includes('taskSpace(82)');return {code:0,stdout:'finished:82\n',stderr:''}}
      writeFileSync(extractShotPath(script),SAMPLE_PNG)
      return {
        code:0,stdout:'',
        stderr:'__AGH_EGO_TASK__82\n__AGH_EGO__'+JSON.stringify({
          taskId:82,ok:false,preset:'visual',
          observed:{title:'静态示例应用',steps:[{op:'text',selector:'#page-title',expected:'期望新标题',actual:'任务清单',ok:false}]},
          checks:[{kind:'assert',op:'text',selector:'#page-title',label:'元素 #page-title 文本不匹配：期望 "期望新标题"，实测 "任务清单"',ok:false}],
          error:'元素 #page-title 文本不匹配：期望 "期望新标题"，实测 "任务清单"'
        })+'\n'
      }
    }
  })
  assert.equal(failRes.ok,false)
  assert.equal(failFinishCalled,true)
  assert.equal(failRes.results[0].shots.length,1)
  assert.match(failRes.results[0].error,/期望 "期望新标题"，实测 "任务清单"/)
  assert.equal(failRes.results[0].observed.steps[0].actual,'任务清单')

  // 5. Invalid (non-PNG) screenshot must be deleted and fail the check.
  const badShotRes=await runVisualCheck({
    root,projectId,taskId:'task-badshot',repoDir,entry:'index.html',changes:[],
    assertions:[{selector:'#page-title',op:'text',value:'任务清单'}],
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:83\n',stderr:''}
      writeFileSync(extractShotPath(script),'not-a-real-png-file-at-all-1234567890')
      return {
        code:0,stdout:'__AGH_EGO_TASK__83\n__AGH_EGO__'+JSON.stringify({
          taskId:83,ok:true,observed:{title:'静态示例应用'},
          checks:[{kind:'assert',op:'text',selector:'#page-title',label:'通过',ok:true}],error:''
        })+'\n',stderr:''
      }
    }
  })
  assert.equal(badShotRes.ok,false)
  assert.equal(badShotRes.results[0].shots.length,0)
  assert.match(badShotRes.results[0].error,/PNG/)

  // 6. Missing ego-browser reports clear Chinese reason.
  const noEgo=await runVisualCheck({
    root,projectId,taskId:'task-noego',repoDir,entry:'index.html',changes:[],assertions:[],
    resolveBin:()=>''
  })
  assert.equal(noEgo.ok,false)
  assert.match(noEgo.summary,/ego-browser/)
})

test('runVisualCheck 取消清理：提前取消与运行中取消均停止预览、删除临时副本并执行独立 finish',async t=>{
  const {root,repoDir}=makeStaticFixture(t)
  const projectId='proj-cancel'

  // Pre-aborted signal returns cancelled immediately without running Ego.
  const pre=new AbortController()
  pre.abort()
  let preCalled=false
  const preRes=await runVisualCheck({
    root,projectId,taskId:'task-pre',repoDir,entry:'index.html',changes:[],assertions:[],
    signal:pre.signal,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async()=>{preCalled=true;return {code:0,stdout:'',stderr:''}}
  })
  assert.equal(preRes.ok,false)
  assert.equal(preCalled,false)
  assert.match(preRes.results[0].error,/取消/)

  // Mid-run abort must still parse spaceId from stderr, call separate finish with signal:null, and close preview.
  const ac=new AbortController()
  let midUrl=''
  let finishInfo=null
  const midRes=await runVisualCheck({
    root,projectId,taskId:'task-mid',repoDir,entry:'index.html',changes:[],
    assertions:[{selector:'#page-title',op:'text',value:'任务清单'}],
    signal:ac.signal,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,url,signal,cleanup})=>{
      if(cleanup){
        finishInfo={script,signal}
        return {code:0,stdout:'finished:99\n',stderr:'',cancelled:false,timedOut:false}
      }
      midUrl=url
      assert.equal((await fetch(url)).status,200)
      return await new Promise(resolve=>{
        signal.addEventListener('abort',()=>{
          resolve({code:-1,stdout:'',stderr:'__AGH_EGO_TASK__99\n已取消\n',cancelled:true,timedOut:false})
        },{once:true})
        setTimeout(()=>ac.abort(),30)
      })
    }
  })

  assert.equal(midRes.ok,false)
  assert.match(midRes.results[0].error,/取消/)
  assert.ok(finishInfo,'expected separate finish cleanup even after abort')
  assert.ok(finishInfo.script.includes('taskSpace(99)'))
  assert.equal(finishInfo.signal,null)
  await assert.rejects(()=>fetch(midUrl))
})

test('Current Ego creates and finishes only the verified space for this visual check',async t=>{
  const {root,repoDir}=makeStaticFixture(t)
  const steps=[]
  const url='http://127.0.0.1:49876/index.html'
  const page={
    async goto(href){assert.equal(href,url)},
    async waitForSelector(sel){assert.equal(sel,'body')},
    async evaluate(fn){return vm.runInNewContext('('+fn.toString()+')()',{
      document:{body:{innerText:'real fixture content'},title:'demo',querySelector:()=>null},setTimeout:cb=>cb()
    })},
    async screenshot({path}){writeFileSync(path,SAMPLE_PNG)}
  }
  const preview={async start(){return {url}},stop(){steps.push('stopped')}}
  let created=''
  const result=await runVisualCheck({root,repoDir,projectId:'p',taskId:'vis-qa',preview,resolveBin:()=>'/mock/ego',
    egoRunner:async ({script,cleanup})=>{
      const lines=[]
      const ctx={console:{log:value=>lines.push(String(value))}}
      if(cleanup){
        ctx.useTaskSpace=async name=>{
          assert.equal(name,created)
          return {name,spaceId:13,ownership:'agent',async finish(opts){
            assert.equal(JSON.stringify(opts),'{"keep":[]}')
            steps.push('finished')
          }}
        }
      }else{
        ctx.createTaskSpace=async name=>{
          created=name
          steps.push('created')
          return {name,spaceId:13,ownership:'agent',page:()=>page}
        }
      }
      await vm.runInNewContext('(async()=>{\n'+script+'\n})()',ctx)
      return {code:0,stdout:lines.join('\n')}
    }
  })
  assert.equal(result.ok,true,result.summary)
  assert.ok(created.startsWith('agenthub-visual-'))
  assert.deepEqual(steps,['created','finished','stopped'])
})

test('Strict checks cannot claim clean runtime or network results without instrumentation',async()=>{
  const logs=[]
  const source=buildVisualEgoScript({url:'http://127.0.0.1:49876/index.html',checks:{runtimeErrors:true,failedRequests:true}})
  const page={
    async goto(){},async waitForSelector(){},
    async evaluate(){return {title:'x',textLength:1,hasHeading:true}}
  }
  const make=async name=>({name,ownership:'agent',spaceId:9,page:()=>page})
  await vm.runInNewContext('(async()=>{\n'+source+'\n})()',{
    createTaskSpace:make,taskSpace:make,console:{log:v=>logs.push(v)}
  })
  const result=JSON.parse(logs.find(v=>v.startsWith('__AGH_EGO__')).slice('__AGH_EGO__'.length))
  assert.equal(result.ok,false)
  assert.match(result.error,/无法核实|不支持|监听/)
})

test('Strict Ego verification observes only the checked page, including HTTP failures and runtime errors',async()=>{
  const url='http://127.0.0.1:49876/index.html'
  const run=async(checks,events)=>{
    const logs=[],calls=[]
    let opened=false
    const source=buildVisualEgoScript({url,checks})
    const page={
      async cdp(method,params){calls.push(method)},
      async events(){return opened?events:[{method:'Runtime.exceptionThrown',params:{exceptionDetails:{text:'before navigation'}}}]},
      async goto(){opened=true},
      async waitForSelector(){},
      async evaluate(){return {title:'x',textLength:1,hasHeading:true}}
    }
    const make=async name=>({name,ownership:'agent',spaceId:9,page:()=>page})
    await vm.runInNewContext('(async()=>{\n'+source+'\n})()',{
      createTaskSpace:make,taskSpace:make,console:{log:v=>logs.push(v)},URL
    })
    const result=JSON.parse(logs.find(v=>v.startsWith('__AGH_EGO__')).slice('__AGH_EGO__'.length))
    return {result,calls}
  }
  const clean=[
    {method:'Runtime.executionContextCreated',params:{context:{id:1}}},
    {method:'Network.requestWillBeSent',params:{type:'Document',requestId:'doc',request:{url,method:'GET'}}},
    {method:'Network.responseReceived',params:{type:'Document',requestId:'doc',response:{url,status:200}}}
  ]
  const checks={runtimeErrors:true,failedRequests:true}
  const basic=await run(null,clean)
  assert.deepEqual(basic.calls,[])
  assert.equal(basic.result.ok,true)
  const good=await run(checks,clean)
  assert.equal(good.result.ok,true,good.result.error)
  assert.deepEqual(good.calls,['egoAutomated.disable','Runtime.enable','Network.enable'])
  const failures=await run(checks,[...clean,
    {method:'Runtime.exceptionThrown',params:{exceptionDetails:{text:'Uncaught',exception:{description:'TypeError: invalid'}}}},
    {method:'Runtime.consoleAPICalled',params:{type:'error',args:[{value:'sample error'}]}},
    {method:'Network.requestWillBeSent',params:{requestId:'img',request:{url:url+'?discard=true',method:'GET'}}},
    {method:'Network.loadingFailed',params:{requestId:'img',errorText:'net::ERR_FAILED'}},
    {method:'Network.responseReceived',params:{requestId:'js',response:{url:url+'?discard=true',status:404}}},
    {method:'Network.responseReceived',params:{requestId:'ico',response:{url:'http://127.0.0.1:49876/favicon.ico',status:404}}}
  ])
  assert.equal(failures.result.ok,false)
  assert.equal(failures.result.observed.runtimeErrors.length,2)
  assert.equal(failures.result.observed.failedRequests.length,2)
  assert.doesNotMatch(JSON.stringify(failures.result),/discard=true|before navigation/)
  const noRuntime=await run({failedRequests:true},clean)
  assert.deepEqual(noRuntime.calls,['Network.enable'])
  const incomplete=await run(checks,[])
  assert.equal(incomplete.result.ok,false)
  assert.match(incomplete.result.error,/无法核实|未收到/)
})
