import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import vm from 'node:vm'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {runVisualCheck} from '../visual.mjs'
import {resolveProjectFramework,pickPeerAgent,COUNCIL_MEMBERS,isCouncilMember,pluginSendFields,createComposerStore,effectivePluginChoice} from '../public/hub100.js'

const REPO_ROOT=new URL('..',import.meta.url)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

// Minimal valid 1x1 PNG buffer matching visual.mjs PNG validation.
const SAMPLE_PNG=Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d6510b0000000049454e44ae426082',
  'hex'
)

const STRICT_CHECKS={runtimeErrors:true,failedRequests:true,layout:true}

async function waitTask(getTask,ms=15000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const t=getTask()
    if(t&&!['queued','running'].includes(t.status))return t
    await sleep(25)
  }
  throw Error('等待任务超时')
}

function makeStaticWebRepo(root){
  const dir=join(root,'static-site')
  mkdirSync(join(dir,'.git'),{recursive:true})
  writeFileSync(join(dir,'index.html'),`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>示例页</title><link rel="stylesheet" href="./style.css"></head>
<body>
  <h1 id="hero-title">旧标题</h1>
  <button id="cta-btn" type="button">立即开始</button>
  <script src="./app.js"></script>
</body>
</html>
`)
  writeFileSync(join(dir,'style.css'),'#hero-title { font-size: 24px; }\n')
  writeFileSync(join(dir,'app.js'),'window.__APP_READY = true;\n')
  return dir
}

// Deterministic single-worker + independent-reviewer runner for Hub visual tasks.
function makeVisualRunner({onImpl=null}={}){
  let implCount=0
  const implPrompts=[]
  const runner=async o=>{
    if(o.prompt.includes('【阶段：规划分工】')){
      return {
        answer:'单人更新标题文案，由独立复核成员验收。',
        data:{
          answer:'单人更新标题文案，由独立复核成员验收。',
          workers:[{agent:'antigravity',scope:'更新标题文案',files:['index.html']}],
          assertions:[{selector:'#hero-title',op:'text',value:'新标题'}]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】')){
      return {answer:'确认标题清晰易读。'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已查看入口页面。',data:{answer:'已查看入口页面。',read:[],more:false}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      implCount++
      implPrompts.push(o.prompt)
      if(typeof onImpl==='function')return await onImpl({attempt:implCount,prompt:o.prompt,agent:o.agent})
      return {
        answer:'已更新页面标题。',
        data:{
          answer:'已更新页面标题。',
          changes:[{path:'index.html',edits:[{find:'旧标题',replace:'新标题'}]}]
        }
      }
    }
    if(o.prompt.includes('【阶段：复核】')){
      return {answer:'页面验收与代码均符合要求。',data:{answer:'页面验收与代码均符合要求。',verdict:'approve'}}
    }
    throw Error('unexpected runner call: '+o.agent)
  }
  return {runner,implPrompts,get implCount(){return implCount}}
}

function parseEgoScriptConfig(script){
  const m=script.match(/^const cfg=(\{[\s\S]*?\});\r?\n/)
  assert.ok(m,'expected serialized cfg object at top of Ego script')
  return JSON.parse(m[1])
}

// Balanced JS block extractor resilient to strings, comments, and nested template literals.
function extractJsBlock(src,needle,openCh='{',closeCh='}'){
  const startIdx=src.indexOf(needle)
  assert.notEqual(startIdx,-1,'expected to find '+needle+' in public/app.js')
  const openPos=src.indexOf(openCh,startIdx)
  assert.notEqual(openPos,-1,'expected opening '+openCh+' for '+needle)
  const stack=[{type:'code'}]
  let depth=0
  for(let i=openPos;i<src.length;i++){
    const ch=src[i]
    const next=src[i+1]
    const top=stack[stack.length-1]
    if(top.type==='tpl'){
      if(ch==='\\'){i++;continue}
      if(ch==='`'){stack.pop();continue}
      if(ch==='$'&&next==='{'){stack.push({type:'expr',braceDepth:0});i++;continue}
      continue
    }
    if(ch==='/'&&next==='/'){
      const nl=src.indexOf('\n',i+2)
      i=nl===-1?src.length:nl
      continue
    }
    if(ch==='/'&&next==='*'){
      const end=src.indexOf('*/',i+2)
      assert.notEqual(end,-1,'unterminated block comment')
      i=end+1
      continue
    }
    if(ch==="'"||ch==='"'){
      const quote=ch
      i++
      while(i<src.length){
        if(src[i]==='\\'){i+=2;continue}
        if(src[i]===quote)break
        i++
      }
      continue
    }
    if(ch==='`'){
      stack.push({type:'tpl'})
      continue
    }
    if(top.type==='expr'){
      if(ch==='{')top.braceDepth++
      else if(ch==='}'){
        if(top.braceDepth===0)stack.pop()
        else top.braceDepth--
      }
      continue
    }
    if(ch===openCh)depth++
    else if(ch===closeCh){
      depth--
      if(depth===0)return src.slice(startIdx,i+1)
    }
  }
  throw Error('unterminated block for '+needle)
}

// Lightweight DOM harness executing the real visual dock & submit functions from public/app.js.
function createVisualUiHarness(){
  const appSrc=readFileSync(new URL('./public/app.js',REPO_ROOT),'utf8')
  const blocks=[
    ...['keepComposer','captureSend','settleSend','pluginState'].map(k=>extractJsBlock(appSrc,'function '+k+'(','{','}')),
    extractJsBlock(appSrc,'function visualState(','{','}'),
    extractJsBlock(appSrc,'function updateVisualSubmitState(','{','}'),
    extractJsBlock(appSrc,'function renderVisualDock(','{','}'),
    extractJsBlock(appSrc,'async function submitVisual(','{','}'),
    extractJsBlock(appSrc,"document.addEventListener('change',",'(',')')
  ]
  if(appSrc.includes('function visualFrameworkToolDesc(')){
    blocks.unshift(extractJsBlock(appSrc,'function visualFrameworkToolDesc(','{','}'))
  }
  const code=blocks.join('\n\n')

  const makeEl=id=>({
    id,
    hidden:false,
    disabled:false,
    value:'',
    dataset:{},
    _innerHTML:'',
    _hasShell:false,
    focused:false,
    classes:new Set(),
    classList:{
      toggle(cls,flag){
        if(flag)this._set.add(cls)
        else this._set.delete(cls)
      },
      _set:null
    },
    focus(){this.focused=true},
    querySelector(sel){return sel==='.visualShell'&&this._hasShell?{}:null},
    get innerHTML(){return this._innerHTML},
    set innerHTML(v){
      this._innerHTML=String(v??'')
      if(this._innerHTML.includes('class="visualShell"'))this._hasShell=true
    }
  })

  const ids=[
    '#visualDock','#visualFrame','#visualHtmlList','#visualHead','#visualNotice',
    '#visualBody','#visualFrameWrap','#visualEmpty','#visualPickCard',
    '#visualPromptInput','#visualActionBar','#visualSubmitBtn','#visualStrictCheck'
  ]
  const els=new Map(ids.map(k=>{
    const el=makeEl(k.slice(1))
    el.classList._set=el.classes
    return [k,el]
  }))

  const listeners=new Map()
  const sentActions=[]
  const toasts=[]
  const doc={
    activeElement:null,
    addEventListener(type,fn){
      if(!listeners.has(type))listeners.set(type,[])
      listeners.get(type).push(fn)
    }
  }

  const sandbox={
    project:null,
    room:'group',
    lead:'antigravity',
    peer:'cursor',
    busy:false,
    offline:false,
    ref:null,
    selected:'',
    tab:'detail',
    library:null,
    viewGeneration:1, pendingSends:new Map(), replyDrafts:new Map(), pluginSendFields, effectivePluginChoice,
    visualSessions:new Map(),
    pluginDrafts:new Map(),
    drafts:createComposerStore(),
    references:new Map(),
    autoTests:new Map(),
    artifactView:{compareBase:'',compareNext:'',compareFile:''},
    input:{value:''},
    dialog:{open:false},
    members:['codex','claude','cursor','antigravity'],
    names:{codex:'Codex',claude:'Claude Code',cursor:'Cursor',antigravity:'Antigravity'},
    document:doc,
    crypto:{randomUUID},
    resolveProjectFramework,pickPeerAgent,COUNCIL_MEMBERS,isCouncilMember,state:{available:null},
    visualFrameworkToolDesc:fw=>fw?.toolLabel||'独立静态预览服务',
    $:sel=>els.get(sel)||null,
    esc:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),
    icon:(k,size=16)=>`<svg data-icon="${k}" width="${size}"></svg>`,
    act:(a,title,html,cls='',id='')=>`<button type="button" title="${title}" class="${cls}" data-action="${a}" data-id="${id}">${html}</button>`,
    repoName:dir=>dir?String(dir).replace(/[\\/]+$/,'').split(/[\\/]/).pop()||'':'',
    isVibe:()=>sandbox.project?.userMode==='vibe',
    attached:()=>[],
    draftKey:()=>`${sandbox.project?.id||''}:${sandbox.room}`,
    ensureCatalog:()=>{},
    tools:()=>{},
    updateSend:()=>{},
    showWorkspace:()=>{},
    showArtifactsModal:()=>{},
    showPlugins:()=>{},
    selectedAutoTests:()=>({runner:'node-test',files:[],checks:{},parallelDev:{},pageCheck:{}}),
    refresh:async()=>{},
    toast:msg=>{toasts.push(msg)},
    action:async msg=>{
      sentActions.push(structuredClone(msg))
      return {task:'task-'+sentActions.length}
    }
  }

  vm.createContext(sandbox)
  vm.runInContext(code,sandbox)

  return {
    sandbox,
    els,
    sentActions,
    toasts,
    setProject(p){sandbox.project=p},
    render(){sandbox.renderVisualDock()},
    state(pid){return sandbox.visualState(pid)},
    async submit(overrideText){return await sandbox.submitVisual(overrideText)},
    async triggerChange(target){
      const fns=listeners.get('change')||[]
      for(const fn of fns)await fn({target})
    },
    actionBarHtml(){return els.get('#visualActionBar').innerHTML}
  }
}

test('Hub 保存 visual.strict 并在严格验收开启时每轮传给 invokeVisualCheck，同时持久化到数据库',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-strict-hub-'))
  const dataDir=join(root,'data')
  const repo=makeStaticWebRepo(root)
  const checkCalls=[]
  const {runner,implPrompts}=makeVisualRunner()

  const hub=new Hub(dataDir,runner,{
    availability:()=>({antigravity:true,cursor:true,claude:false,codex:false}),
    visualOptions:{
      runVisualCheck:async params=>{
        checkCalls.push(structuredClone({attempt:params.attempt,checks:params.checks,entry:params.entry}))
        const pass=params.attempt>=2
        return {
          ok:pass,
          summary:pass?'可视化页面验收通过（4/4 项断言通过）':'可视化页面验收未通过：捕获到 1 条运行错误',
          results:[{
            target:'web',
            ok:pass,
            checks:[
              {kind:'assert',op:'text',selector:'#hero-title',label:'#hero-title 等于 新标题',ok:true},
              {kind:'assert',op:'runtime-errors',selector:'window',label:pass?'无页面运行错误':'捕获到 1 条运行错误：pageerror: Boom',ok:pass}
            ],
            shots:[],
            observed:pass?{runtimeErrors:[]}:{runtimeErrors:['pageerror: Boom']},
            error:pass?'':'捕获到 1 条运行错误：pageerror: Boom'
          }]
        }
      }
    }
  })
  let activeHub=hub
  t.after(()=>{activeHub?.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  const tid=hub.submit(id,{
    key:'vis-strict-multi-round',
    mode:'visual',
    room:'group',
    lead:'antigravity',
    peer:'cursor',
    visual:{
      entry:'index.html',
      pick:{selector:'#hero-title',tag:'h1',text:'旧标题',placeholder:'',styles:{},entry:'index.html'},
      strict:true
    },
    confirmTest:true,
    text:'把标题改成新标题并保持无运行报错'
  })

  // Saved immediately on submission.
  const initialTask=hub.get(id).tasks.find(x=>x.id===tid)
  assert.equal(initialTask.visual.strict,true)

  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(ready.visual.strict,true)

  // Every verification round (attempt 1 failure + attempt 2 rework) must receive the strict checks object.
  assert.equal(checkCalls.length,2)
  assert.equal(checkCalls[0].attempt,1)
  assert.deepEqual(checkCalls[0].checks,STRICT_CHECKS)
  assert.equal(checkCalls[1].attempt,2)
  assert.deepEqual(checkCalls[1].checks,STRICT_CHECKS)
  assert.ok(implPrompts[1].includes('捕获到 1 条运行错误'),'rework prompt should include strict failure reason')

  // Persistence across Hub reload from SQLite.
  hub.close()
  activeHub=null
  const reopened=new Hub(dataDir,runner,{availability:()=>({antigravity:true,cursor:true,claude:false,codex:false})})
  activeHub=reopened
  const reloadedTask=reopened.get(id).tasks.find(x=>x.id===tid)
  assert.equal(reloadedTask.visual.strict,true)
})

test('Hub 复用 visual.mjs runVisualCheck：strict 开启启用运行报错/失败请求/破图/横向溢出检查并拦截失败轮，默认关闭保持兼容',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-strict-real-visual-'))
  const repo=makeStaticWebRepo(root)
  const observedCfgs=[]
  let failFirstStrictRound=true
  const {runner}=makeVisualRunner()

  const hub=new Hub(join(root,'data'),runner,{
    availability:()=>({antigravity:true,cursor:true,claude:false,codex:false}),
    visualOptions:{
      // Delegate directly to visual.mjs runVisualCheck without altering visual.mjs.
      runVisualCheck:params=>runVisualCheck({
        ...params,
        resolveBin:()=>'/usr/local/bin/ego-browser',
        egoRunner:async({script,cleanup})=>{
          if(cleanup)return {code:0,stdout:'finished:42\n',stderr:'',cancelled:false,timedOut:false}
          const cfg=parseEgoScriptConfig(script)
          observedCfgs.push(cfg)
          writeFileSync(cfg.shots.page,SAMPLE_PNG)
          const strictActive=Boolean(cfg.checks.runtimeErrors.enabled&&cfg.checks.failedRequests.enabled&&cfg.checks.layout.enabled)
          if(strictActive&&failFirstStrictRound){
            failFirstStrictRound=false
            // DOM assertion passes, but strict runtime/network/layout guards fail.
            const failPayload={
              taskId:42,spaceId:42,ok:false,preset:'visual',title:'示例页',textLength:10,
              observed:{
                title:'示例页',
                runtimeErrors:['pageerror: Uncaught ReferenceError: badFn is not defined'],
                failedRequests:[{url:'http://127.0.0.1/missing.png',method:'GET',status:404,reason:'HTTP 404'}],
                layout:{horizontalOverflow:28,brokenImages:['missing.png'],issues:['页面横向溢出 28px（容差 2px）','存在 1 张加载失败图片（missing.png）']}
              },
              checks:[
                {kind:'assert',op:'text',selector:'#hero-title',label:'文本断言通过：#hero-title 等于 "新标题"',ok:true},
                {kind:'assert',op:'runtime-errors',selector:'window',label:'捕获到 1 条运行错误：pageerror: Uncaught ReferenceError: badFn is not defined',ok:false},
                {kind:'assert',op:'failed-requests',selector:'network',label:'捕获到 1 条失败请求：GET http://127.0.0.1/missing.png (HTTP 404)',ok:false},
                {kind:'assert',op:'layout',selector:'document',label:'检测到布局回归：页面横向溢出 28px（容差 2px）；存在 1 张加载失败图片（missing.png）',ok:false}
              ],
              error:'捕获到 1 条运行错误；捕获到 1 条失败请求；检测到布局回归'
            }
            return {code:0,stdout:'',stderr:'__AGH_EGO_TASK__42\n__AGH_EGO__'+JSON.stringify(failPayload)+'\n',cancelled:false,timedOut:false}
          }
          const passChecks=[
            {kind:'assert',op:'text',selector:'#hero-title',label:'文本断言通过：#hero-title 等于 "新标题"',ok:true},
            ...(strictActive?[
              {kind:'assert',op:'runtime-errors',selector:'window',label:'无页面运行错误',ok:true},
              {kind:'assert',op:'failed-requests',selector:'network',label:'无失败网络请求',ok:true},
              {kind:'assert',op:'layout',selector:'document',label:'布局回归检查通过',ok:true}
            ]:[])
          ]
          const passPayload={
            taskId:42,spaceId:42,ok:true,preset:'visual',title:'示例页',textLength:10,
            observed:strictActive
              ?{title:'示例页',runtimeErrors:[],failedRequests:[],layout:{horizontalOverflow:0,brokenImages:[],issues:[]}}
              :{title:'示例页'},
            checks:passChecks,
            error:''
          }
          return {code:0,stdout:'',stderr:'__AGH_EGO_TASK__42\n__AGH_EGO__'+JSON.stringify(passPayload)+'\n',cancelled:false,timedOut:false}
        }
      })
    }
  })
  let activeHub=hub
  t.after(()=>{activeHub?.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  // 1. Strict enabled: visual.mjs enables all three guards on every round; round 1 fails, round 2 passes.
  const strictTid=hub.submit(id,{
    key:'real-strict-on',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:null,strict:true},
    confirmTest:true,text:'把标题改为新标题'
  })
  const strictDone=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===strictTid))
  assert.equal(strictDone.status,'approval',strictDone.error||'')
  assert.equal(observedCfgs.length,2)
  for(const cfg of observedCfgs){
    assert.equal(cfg.checks.runtimeErrors.enabled,true)
    assert.equal(cfg.checks.runtimeErrors.consoleErrors,true)
    assert.equal(cfg.checks.failedRequests.enabled,true)
    assert.equal(cfg.checks.layout.enabled,true)
    assert.equal(cfg.checks.layout.checkBrokenImages,true)
  }
  assert.equal(strictDone.autonomous.sharedLedger[0].outcome,'failed-page')
  assert.equal(strictDone.autonomous.sharedLedger[1].outcome,'approved')

  // Clear approval gate before running legacy task.
  hub.decide(id,strictTid,'reject')

  // 2. Legacy request omitting visual.strict: all three strict guards stay disabled in visual.mjs.
  const legacyTid=hub.submit(id,{
    key:'real-strict-off',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:null},
    confirmTest:true,text:'把标题改为新标题'
  })
  const legacyDone=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===legacyTid))
  assert.equal(legacyDone.status,'approval',legacyDone.error||'')
  assert.equal(legacyDone.visual.strict,false)
  assert.equal(observedCfgs.length,3)
  assert.equal(observedCfgs[2].checks.runtimeErrors.enabled,false)
  assert.equal(observedCfgs[2].checks.failedRequests.enabled,false)
  assert.equal(observedCfgs[2].checks.layout.enabled,false)
})

test('server /api/action 兼容旧请求（无 strict、strict:false、非布尔值）与 strict:true 透传',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-strict-http-'))
  const repo=makeStaticWebRepo(root)
  const receivedChecks=[]
  const {runner}=makeVisualRunner()
  const hub=new Hub(join(root,'data'),runner,{
    availability:()=>({antigravity:true,cursor:true,claude:false,codex:false}),
    visualOptions:{
      runVisualCheck:async params=>{
        receivedChecks.push(params.checks)
        return {
          ok:true,
          summary:'可视化页面验收通过（1/1 项断言通过）',
          results:[{target:'web',ok:true,checks:[{kind:'assert',op:'text',selector:'#hero-title',label:'通过',ok:true}],shots:[],observed:{},error:''}]
        }
      }
    }
  })
  const app=createApp({
    root:join(root,'data'),
    port:0,
    hub,
    artifactsMod:null,
    availabilityFn:()=>({antigravity:true,cursor:true,claude:false,codex:false}),
    grokReady:false
  })
  await app.listen()
  t.after(()=>{app.close();hub.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  const sendVisual=async(key,visual)=>{
    const res=await fetch(app.origin+'/api/action',{
      method:'POST',
      headers:{'X-AgentHub':'local','Content-Type':'application/json'},
      body:JSON.stringify({
        id,action:'send',key,mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
        visual,confirmTest:true,text:'修改标题为新标题'
      })
    })
    assert.equal(res.status,200)
    const {task:tid}=await res.json()
    const done=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
    assert.equal(done.status,'approval',done.error||'')
    hub.decide(id,tid,'reject')
    return done
  }

  // Legacy payload omitting visual.strict.
  const tLegacy=await sendVisual('http-legacy',{entry:'index.html',pick:null})
  assert.equal(tLegacy.visual.strict,false)
  assert.equal(receivedChecks[0],undefined)

  // Explicit false.
  const tFalse=await sendVisual('http-false',{entry:'index.html',pick:null,strict:false})
  assert.equal(tFalse.visual.strict,false)
  assert.equal(receivedChecks[1],undefined)

  // Non-boolean truthy value must not accidentally enable strict mode.
  const tMalformed=await sendVisual('http-str',{entry:'index.html',pick:null,strict:'true'})
  assert.equal(tMalformed.visual.strict,false)
  assert.equal(receivedChecks[2],undefined)

  // Explicit strict: true forwards full checks object.
  const tTrue=await sendVisual('http-true',{entry:'index.html',pick:null,strict:true})
  assert.equal(tTrue.visual.strict,true)
  assert.deepEqual(receivedChecks[3],STRICT_CHECKS)
})

test('前端点选预览「严格验收」复选框：默认关闭、清晰说明、状态展示、按项目隔离并正确提交 visual.strict',async()=>{
  const ui=createVisualUiHarness()
  const projA={id:'proj-a',name:'项目A',workspace:'/tmp/repo-a',userMode:'developer'}
  const projB={id:'proj-b',name:'项目B',workspace:'/tmp/repo-b',userMode:'developer'}

  const extractStrictInput=html=>{
    const m=html.match(/<input\b[^>]*id="visualStrictCheck"[^>]*>/i)
    assert.ok(m,'expected #visualStrictCheck checkbox inside #visualActionBar')
    return m[0]
  }

  // 1. Default off in Project A (developer mode), clear explanation of all 4 extra checks, and status indicator.
  ui.setProject(projA)
  ui.state('proj-a').open=true
  ui.render()
  let html=ui.actionBarHtml()
  let strictInput=extractStrictInput(html)
  assert.equal(/\bchecked\b/i.test(strictInput),false,'strict checkbox must default to unchecked')
  assert.ok(html.includes('严格验收'))
  assert.ok(html.includes('已关闭')||html.includes('未开启'),'UI must show disabled state when off')
  assert.ok(html.includes('运行报错'),'must explain runtime errors check')
  assert.ok(html.includes('失败请求'),'must explain failed requests check')
  assert.ok(html.includes('破图'),'must explain broken images check')
  assert.ok(html.includes('横向溢出'),'must explain horizontal overflow check')

  // Also visible and default off in Vibe mode.
  projA.userMode='vibe'
  ui.render()
  html=ui.actionBarHtml()
  assert.equal(/\bchecked\b/i.test(extractStrictInput(html)),false)
  assert.ok(html.includes('严格验收'))
  assert.ok(html.includes('运行报错')&&html.includes('失败请求')&&html.includes('破图')&&html.includes('横向溢出'))
  projA.userMode='developer'
  ui.render()

  // 2. Submit with strict OFF sends visual.strict === false.
  const pickA={selector:'#hero-title',tag:'h1',text:'旧标题',placeholder:'',styles:{},entry:'index.html'}
  ui.state('proj-a').pick=pickA
  ui.sandbox.pluginDrafts.set('proj-a:group',{mode:'manual',skills:[]})
  ui.state('proj-a').prompt='把标题改成新标题'
  ui.render()
  await ui.submit()
  assert.equal(ui.sentActions.length,1)
  assert.equal(ui.sentActions[0].mode,'visual')
  assert.deepEqual(ui.sentActions[0].pluginSelection,{mode:'manual',skills:[]})
  assert.equal(ui.sandbox.pluginDrafts.has('proj-a:group'),false)
  assert.strictEqual(ui.sentActions[0].visual.strict,false)

  // 3. Toggle ON via real change listener -> Project A updates UI to enabled and submits visual.strict === true.
  await ui.triggerChange({id:'visualStrictCheck',checked:true})
  assert.strictEqual(ui.state('proj-a').strict,true)
  html=ui.actionBarHtml()
  strictInput=extractStrictInput(html)
  assert.equal(/\bchecked\b/i.test(strictInput),true,'strict checkbox must render checked after enabling')
  assert.ok(html.includes('已开启'),'UI must show enabled state when strict verification is on')

  ui.state('proj-a').prompt='改按钮配色并做严格验收'
  ui.render()
  await ui.submit()
  assert.equal(ui.sentActions.length,2)
  assert.strictEqual(ui.sentActions[1].visual.strict,true)
  assert.deepEqual(ui.sentActions[1].pluginSelection,{mode:'auto',skills:[]})

  // 4. Per-project isolation: switching to Project B starts default OFF and submits visual.strict === false.
  ui.setProject(projB)
  ui.state('proj-b').open=true
  ui.render()
  const htmlB=ui.actionBarHtml()
  assert.equal(/\bchecked\b/i.test(extractStrictInput(htmlB)),false,'Project B strict state must stay default off')
  assert.ok(htmlB.includes('已关闭')||htmlB.includes('未开启'))

  ui.state('proj-b').pick={selector:'#cta-btn',tag:'button',text:'立即开始',placeholder:'',styles:{},entry:'index.html'}
  ui.state('proj-b').prompt='微调按钮圆角'
  ui.render()
  await ui.submit()
  assert.equal(ui.sentActions.length,3)
  assert.equal(ui.sentActions[2].id,'proj-b')
  assert.strictEqual(ui.sentActions[2].visual.strict,false)

  // 5. Switching back to Project A preserves enabled state; toggling OFF resets UI and payload back to false.
  ui.setProject(projA)
  ui.render()
  assert.equal(/\bchecked\b/i.test(extractStrictInput(ui.actionBarHtml())),true,'Project A strict state must be preserved')
  assert.ok(ui.actionBarHtml().includes('已开启'))

  await ui.triggerChange({id:'visualStrictCheck',checked:false})
  assert.strictEqual(ui.state('proj-a').strict,false)
  assert.equal(/\bchecked\b/i.test(extractStrictInput(ui.actionBarHtml())),false)
  assert.ok(ui.actionBarHtml().includes('已关闭')||ui.actionBarHtml().includes('未开启'))

  ui.state('proj-a').prompt='关闭严格验收后的普通修改'
  ui.render()
  await ui.submit()
  assert.equal(ui.sentActions.length,4)
  assert.strictEqual(ui.sentActions[3].visual.strict,false)
})
