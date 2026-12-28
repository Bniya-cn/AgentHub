import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {detectWorkspaceFramework} from '../framework.mjs'
import {createApp,APP_VERSION,compareSemver,validateBranchName,validateArtifactFile} from '../server.mjs'
import {
  ARTIFACT_KINDS,
  validateBranchName as uiValidateBranchName,
  sanitizeHtmlForSandbox,
  classifyArtifactPreview,
  compareArtifactVersions,
  summarizeTaskMetrics,
  normalizeTeamEvents,
  resolveProjectFramework,
  extractBranchRecord
} from '../public/hub100.js'

const REPO_ROOT=new URL('..',import.meta.url)
const SAMPLE_PNG=Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea7d6510b0000000049454e44ae426082',
  'hex'
)

const sleep=ms=>new Promise(r=>setTimeout(r,ms))

// Minimal in-memory Hub double exercising server.mjs HTTP wiring without external CLI calls.
function makeFakeHub(root,workspaceDir=''){
  const project={
    id:'proj-100',
    name:'AgentHub 1.0 测试项目',
    file:'项目文档.md',
    workspace:workspaceDir||undefined,
    workspaceInfo:null,
    userMode:'developer',
    autoPlugins:true,
    versions:[{n:1,by:'user',content:'# demo\n',at:Date.now()}],
    tasks:[
      {
        id:'task-approved-1',
        key:'k-approved-1',
        room:'group',
        mode:'autonomous',
        lead:'codex',
        peer:'claude',
        status:'done',
        workspace:workspaceDir||'/tmp/repo',
        text:'优化工作台顶部与成果中心交互',
        at:Date.now()-15000,
        start:Date.now()-14000,
        end:Date.now()-2000,
        runs:[
          {id:'r1',agent:'codex',role:'实现',status:'done',start:1000,end:5000,input:1200,output:600,estimatedUSD:0.0042,answer:'完成实现'},
          {id:'r2',agent:'claude',role:'复核',status:'done',start:5500,end:8500,input:900,output:300,estimatedUSD:0.0018,answer:'复核通过'}
        ],
        teamEvents:[
          {at:1100,agent:'codex',kind:'plan',message:'拆分为前后端两步交付'},
          {at:5600,agent:'claude',kind:'review',message:'核对边界与安全策略通过'}
        ],
        autonomous:{
          phase:'done',
          written:Date.now()-1000,
          undone:null,
          changes:[{path:'index.html',op:'modify',before:'<h1>old</h1>',after:'<h1>new</h1>'}]
        }
      }
    ]
  }
  const calls={publishBranch:[],rollbackBranch:[],visualStart:[],visualStop:[]}
  const hub={
    root,
    revision:1,
    calls,
    project(id){
      if(id!==project.id)throw Error('项目不存在')
      return project
    },
    list(){return [{id:project.id,name:project.name}]},
    get(id){
      this.project(id)
      return structuredClone(project)
    },
    async visualStart(id,opts){
      this.project(id)
      calls.visualStart.push({id,...opts})
      return {
        url:'http://127.0.0.1:54321/'+(opts.entry||''),
        origin:'http://127.0.0.1:54321',
        nonce:'nonce-test-100',
        entry:opts.entry??'',
        framework:opts.entry===''?'next':'static'
      }
    },
    visualStop(id){
      this.project(id)
      calls.visualStop.push(id)
      return {status:'stopped'}
    },
    async publishBranch(id,taskId,branch){
      this.project(id)
      calls.publishBranch.push({id,taskId,branch})
      const t=project.tasks.find(x=>x.id===taskId)
      if(!t)throw Error('任务不存在')
      t.branchPublish={branch,commit:'a1b2c3d',at:Date.now(),rolledBack:false}
      this.revision++
      return t.branchPublish
    },
    async rollbackBranch(id,taskId){
      this.project(id)
      calls.rollbackBranch.push({id,taskId})
      const t=project.tasks.find(x=>x.id===taskId)
      if(!t)throw Error('任务不存在')
      if(!t.branchPublish||t.branchPublish.rolledBack)throw Error('当前没有可回退的本地分支提交')
      t.branchPublish={...t.branchPublish,rolledBack:true,rolledBackAt:Date.now()}
      this.revision++
      return t.branchPublish
    },
    close(){}
  }
  return {hub,project,calls}
}

async function startTestServer(t,opts={}){
  const root=opts.root||mkdtempSync(join(tmpdir(),'agh-100-'))
  if(!opts.root)t.after(()=>rmSync(root,{recursive:true,force:true}))
  const fake=opts.fake||makeFakeHub(root,opts.workspaceDir)
  const inst=createApp({
    root,
    port:0,
    hub:fake.hub,
    artifactsMod:opts.artifactsMod===undefined?null:opts.artifactsMod,
    checkUpdateFn:opts.checkUpdateFn,
    diagnosticsFn:opts.diagnosticsFn,
    availabilityFn:opts.availabilityFn||(()=>({codex:true,claude:true,cursor:false,antigravity:true})),
    grokReady:false
  })
  await inst.listen()
  t.after(()=>inst.close())
  const base=inst.origin
  const headers={'X-AgentHub':'local','Content-Type':'application/json'}
  const apiGet=(path,extra={})=>fetch(base+path,{headers:{'X-AgentHub':'local',...extra}})
  const apiPost=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)})
  return {root,inst,base,fake,apiGet,apiPost}
}

test('server 1.3.0 健康检查、静态资源、安全边界与缺失 artifacts.mjs 优雅降级',async t=>{
  const {base,apiGet,apiPost}=await startTestServer(t,{artifactsMod:null})

  // Health reports compatible app token plus 1.3.0 version string.
  const hRes=await fetch(base+'/health')
  assert.equal(hRes.status,200)
  const hData=await hRes.json()
  assert.equal(hData.app,'AgentHub-M4')
  assert.equal(hData.version,'1.3.0')
  assert.equal(APP_VERSION,'1.3.0')

  // All workbench static assets including hub100.js are served with strict headers.
  for(const path of ['/','/app.js','/diff.js','/hub100.js','/continuity.js','/style.css','/vct-embed.js','/vct-embed.css']){
    const r=await fetch(base+path)
    assert.equal(r.status,200,'expected 200 for '+path)
    assert.equal(r.headers.get('x-content-type-options'),'nosniff')
    assert.match(r.headers.get('content-security-policy')||'',/frame-ancestors 'none'/)
  }

  // Missing X-AgentHub header is rejected across all new APIs.
  assert.equal((await fetch(base+'/api/artifacts?id=proj-100')).status,403)
  assert.equal((await fetch(base+'/api/diagnostics')).status,403)
  assert.equal((await fetch(base+'/api/artifacts/file?id=proj-100&artifact=a1&file=a.txt')).status,403)
  assert.equal((await fetch(base+'/api/update-check',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'})).status,403)

  // Missing artifacts.mjs degrades cleanly without crashing state or list APIs.
  const listRes=await apiGet('/api/artifacts?id=proj-100')
  assert.equal(listRes.status,200)
  const listData=await listRes.json()
  assert.equal(listData.available,false)
  assert.deepEqual(listData.artifacts,[])

  const execRes=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'plan',agent:'codex',prompt:'梳理架构',confirm:true})
  assert.equal(execRes.status,400)
  const execErr=await execRes.json()
  assert.match(execErr.error,/artifacts\.mjs/)
})

test('server 1.3.0 插件执行生命周期：校验、进度、取消、失败恢复、成果读取与安全响应头',async t=>{
  const stored=[]
  const fileStore=new Map()
  let mode='ok'
  let abortedObserved=false
  let execCount=0

  const fakeArtifacts={
    listArtifacts(root,id){
      return stored.filter(a=>a.projectId===id).map(({projectId,...rest})=>structuredClone(rest))
    },
    async executeArtifact({root,id,kind,prompt,agent,signal}){
      execCount++
      if(mode==='hang'){
        await new Promise((resolve,reject)=>{
          const onAbort=()=>{abortedObserved=true;reject(Error('aborted by signal'))}
          if(signal.aborted)return onAbort()
          signal.addEventListener('abort',onAbort,{once:true})
        })
      }
      if(mode==='fail'){
        throw Error('模拟插件执行失败：缺少外部渲染器')
      }
      const artId='art-'+execCount
      const files=[
        {name:'deck.html',mime:'text/html',size:64},
        {name:'notes.md',mime:'text/markdown',size:32},
        {name:'preview.png',mime:'image/png',size:SAMPLE_PNG.length},
        {name:'diagram.svg',mime:'image/svg+xml',size:58}
      ]
      fileStore.set(artId+':deck.html',{data:Buffer.from('<h1>Hi</h1><script>alert(1)</script>','utf8'),mime:'text/html'})
      fileStore.set(artId+':notes.md',{data:Buffer.from('# 演示提纲\n- 要点 '+execCount+'\n','utf8'),mime:'text/markdown'})
      fileStore.set(artId+':preview.png',{data:SAMPLE_PNG,mime:'image/png'})
      fileStore.set(artId+':diagram.svg',{data:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>','utf8'),mime:'image/svg+xml'})
      const item={
        id:artId,
        kind,
        name:prompt.slice(0,24),
        createdAt:Date.now(),
        files,
        summary:'由 '+agent+' 生成的 '+kind+' 成果'
      }
      stored.push({projectId:id,...item})
      return item
    },
    readArtifact(root,id,artifactId,file){
      const hit=fileStore.get(artifactId+':'+file)
      if(!hit)throw Error('成果文件不存在')
      return hit
    }
  }

  const {apiGet,apiPost}=await startTestServer(t,{artifactsMod:fakeArtifacts})

  // Input validation rejects unconfirmed, unknown kind, unknown agent, and empty prompt.
  assert.equal((await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'pptx',agent:'codex',prompt:'发布汇报',confirm:false})).status,400)
  assert.equal((await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'shell',agent:'codex',prompt:'run',confirm:true})).status,400)
  assert.equal((await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'pptx',agent:'evil',prompt:'run',confirm:true})).status,400)
  assert.equal((await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'pptx',agent:'codex',prompt:'   ',confirm:true})).status,400)

  // 1. Successful execution bumps state rev and exposes artifact + files safely.
  const stateBefore=await (await apiGet('/api/state?id=proj-100')).json()
  const run1=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'pptx',agent:'codex',prompt:'季度产品复盘演示',confirm:true,key:'exec-k1'})
  assert.equal(run1.status,200)
  const run1Body=await run1.json()
  assert.equal(run1Body.ok,true)
  assert.ok(run1Body.job.jobId)

  // Poll briefly for async completion.
  let listData
  for(let i=0;i<30;i++){
    listData=await (await apiGet('/api/artifacts?id=proj-100')).json()
    if(listData.artifacts.length===1&&listData.jobs.find(j=>j.jobId===run1Body.job.jobId)?.status==='done')break
    await sleep(20)
  }
  assert.equal(listData.available,true)
  assert.equal(listData.artifacts.length,1)
  assert.equal(listData.artifacts[0].kind,'pptx')
  const stateAfter=await (await apiGet('/api/state?id=proj-100&rev='+encodeURIComponent(stateBefore.rev))).json()
  assert.notEqual(stateAfter.same,true,'artifact completion must bump /api/state revision')
  assert.equal(stateAfter.artifacts.length,1)

  // Idempotent duplicate key returns existing job without re-running executeArtifact.
  const dupRun=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'pptx',agent:'codex',prompt:'季度产品复盘演示',confirm:true,key:'exec-k1'})
  assert.equal(dupRun.status,200)
  assert.equal((await dupRun.json()).job.jobId,run1Body.job.jobId)
  assert.equal(execCount,1)

  // Safe file serving: sandbox CSP, nosniff, forced attachment for HTML/SVG, inline for PNG, traversal rejected.
  const htmlRes=await apiGet('/api/artifacts/file?id=proj-100&artifact=art-1&file=deck.html')
  assert.equal(htmlRes.status,200)
  assert.match(htmlRes.headers.get('content-security-policy')||'',/default-src 'none'/)
  assert.match(htmlRes.headers.get('content-security-policy')||'',/sandbox/)
  assert.match(htmlRes.headers.get('content-disposition')||'',/^attachment;/i)
  assert.equal(htmlRes.headers.get('x-content-type-options'),'nosniff')

  const svgRes=await apiGet('/api/artifacts/file?id=proj-100&artifact=art-1&file=diagram.svg')
  assert.equal(svgRes.status,200)
  assert.match(svgRes.headers.get('content-disposition')||'',/^attachment;/i)

  const pngRes=await apiGet('/api/artifacts/file?id=proj-100&artifact=art-1&file=preview.png')
  assert.equal(pngRes.status,200)
  assert.equal(pngRes.headers.get('content-type'),'image/png')
  assert.match(pngRes.headers.get('content-disposition')||'',/^inline;/i)

  const pngDlRes=await apiGet('/api/artifacts/file?id=proj-100&artifact=art-1&file=preview.png&download=1')
  assert.equal(pngDlRes.status,200)
  assert.match(pngDlRes.headers.get('content-disposition')||'',/^attachment;/i)

  for(const bad of ['../secret.txt','sub/../notes.md','.env','a\\b.txt','']){
    const r=await apiGet('/api/artifacts/file?id=proj-100&artifact=art-1&file='+encodeURIComponent(bad))
    assert.equal(r.status,400,'must reject unsafe artifact file path: '+bad)
  }
  assert.equal((await apiGet('/api/artifacts/file?id=proj-100&artifact=../bad&file=notes.md')).status,400)

  // 2. Cancellation aborts AbortSignal and frees project slot for subsequent runs.
  mode='hang'
  const hangRes=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'video',agent:'antigravity',prompt:'品牌宣传片分镜',confirm:true})
  assert.equal(hangRes.status,200)
  const hangJob=(await hangRes.json()).job

  // Concurrent second run while first is running is blocked cleanly.
  const clashRes=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'plan',agent:'codex',prompt:'并发请求',confirm:true})
  assert.equal(clashRes.status,400)

  const cancelRes=await apiPost('/api/artifacts/cancel',{id:'proj-100',jobId:hangJob.jobId})
  assert.equal(cancelRes.status,200)
  const cancelledJob=(await cancelRes.json()).job
  assert.equal(cancelledJob.status,'cancelled')
  await sleep(25)
  assert.equal(abortedObserved,true,'cancelArtifact must abort executeArtifact signal')

  // 3. Failure preserves inputs for recovery, then retry succeeds.
  mode='fail'
  const failStart=await apiPost('/api/artifacts/execute',{id:'proj-100',kind:'model',agent:'cursor',prompt:'低多边形咖啡杯',confirm:true})
  assert.equal(failStart.status,200)
  const failJobId=(await failStart.json()).job.jobId
  let failedJob
  for(let i=0;i<30;i++){
    const d=await (await apiGet('/api/artifacts?id=proj-100')).json()
    failedJob=d.jobs.find(j=>j.jobId===failJobId)
    if(failedJob?.status==='failed')break
    await sleep(20)
  }
  assert.equal(failedJob.status,'failed')
  assert.match(failedJob.error,/缺少外部渲染器/)
  assert.equal(failedJob.kind,'model')
  assert.equal(failedJob.agent,'cursor')
  assert.equal(failedJob.prompt,'低多边形咖啡杯')

  mode='ok'
  const retryRes=await apiPost('/api/artifacts/execute',{
    id:'proj-100',kind:failedJob.kind,agent:failedJob.agent,prompt:failedJob.prompt,confirm:true
  })
  assert.equal(retryRes.status,200)
  const retryId=(await retryRes.json()).job.jobId
  let retried
  for(let i=0;i<30;i++){
    const d=await (await apiGet('/api/artifacts?id=proj-100')).json()
    retried=d.jobs.find(j=>j.jobId===retryId)
    if(retried?.status==='done')break
    await sleep(20)
  }
  assert.equal(retried.status,'done')
  assert.equal(retried.artifact.kind,'model')
})

test('server 1.3.0 显式确认调用 publishBranch 与 rollbackBranch、安全分支名校验',async t=>{
  const {apiPost,fake}=await startTestServer(t)

  // Missing confirm must be rejected without calling hub.
  assert.equal((await apiPost('/api/action',{action:'publishBranch',id:'proj-100',task:'task-approved-1',branch:'agenthub/v1'})).status,400)
  assert.equal((await apiPost('/api/action',{action:'rollbackBranch',id:'proj-100',task:'task-approved-1'})).status,400)
  assert.equal(fake.calls.publishBranch.length,0)
  assert.equal(fake.calls.rollbackBranch.length,0)

  // Unsafe branch names must be rejected.
  for(const bad of ['','-flag','feat..bad','a//b','ref.lock','space branch','a@{1}','tail/','head.']){
    const r=await apiPost('/api/action',{action:'publishBranch',id:'proj-100',task:'task-approved-1',branch:bad,confirm:true})
    assert.equal(r.status,400,'expected invalid branch rejection: '+bad)
  }
  assert.equal(fake.calls.publishBranch.length,0)

  // Valid confirmed publishBranch delegates to hub.publishBranch(id, taskId, branch).
  const pubRes=await apiPost('/api/action',{action:'publishBranch',id:'proj-100',task:'task-approved-1',branch:'agenthub/ui-100',confirm:true})
  assert.equal(pubRes.status,200)
  const pubData=await pubRes.json()
  assert.equal(pubData.ok,true)
  assert.equal(pubData.result.branch,'agenthub/ui-100')
  assert.deepEqual(fake.calls.publishBranch,[{id:'proj-100',taskId:'task-approved-1',branch:'agenthub/ui-100'}])

  // Valid confirmed rollbackBranch delegates to hub.rollbackBranch(id, taskId).
  const rbRes=await apiPost('/api/action',{action:'rollbackBranch',id:'proj-100',task:'task-approved-1',confirm:true})
  assert.equal(rbRes.status,200)
  const rbData=await rbRes.json()
  assert.equal(rbData.ok,true)
  assert.equal(rbData.result.rolledBack,true)
  assert.deepEqual(fake.calls.rollbackBranch,[{id:'proj-100',taskId:'task-approved-1'}])
})

test('server 1.3.0 点选预览多框架识别（静态 / Vite React Vue Svelte / Next）并沿用 visualStart 原 API',async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'agh-fw-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))

  const mkProj=(name,pkg,files={})=>{
    const dir=join(tmp,name)
    mkdirSync(join(dir,'.git'),{recursive:true})
    if(pkg)writeFileSync(join(dir,'package.json'),JSON.stringify(pkg))
    for(const [k,v] of Object.entries(files)){
      const full=join(dir,k)
      mkdirSync(join(full,'..'),{recursive:true})
      writeFileSync(full,v)
    }
    return dir
  }

  const staticDir=mkProj('static-site',null,{'index.html':'<h1>Hello</h1>'})
  const reactDir=mkProj('vite-react',{dependencies:{react:'^19.0.0'},devDependencies:{vite:'^6.0.0'}},{'index.html':'<div id="root"></div>'})
  const vueDir=mkProj('vite-vue',{dependencies:{vue:'^3.5.0'},devDependencies:{vite:'^6.0.0'}},{'index.html':'<div id="app"></div>'})
  const svelteDir=mkProj('vite-svelte',{devDependencies:{svelte:'^5.0.0',vite:'^6.0.0'}},{'index.html':'<div id="app"></div>'})
  const nextDir=mkProj('next-app',{dependencies:{next:'^15.0.0',react:'^19.0.0'}},{'app/page.tsx':'export default function Page(){return <main>Hi</main>}'})

  assert.equal(detectWorkspaceFramework(staticDir).kind,'static')
  assert.equal(detectWorkspaceFramework(staticDir).defaultEntry,'index.html')
  assert.equal(detectWorkspaceFramework(staticDir).needsTrustedTools,false)

  assert.equal(detectWorkspaceFramework(reactDir).kind,'vite-react')
  assert.equal(detectWorkspaceFramework(reactDir).defaultEntry,'index.html')
  assert.equal(detectWorkspaceFramework(reactDir).needsTrustedTools,true)

  assert.equal(detectWorkspaceFramework(vueDir).kind,'vite-vue')
  assert.equal(detectWorkspaceFramework(svelteDir).kind,'vite-svelte')

  const nextInfo=detectWorkspaceFramework(nextDir)
  assert.equal(nextInfo.kind,'next')
  assert.equal(nextInfo.autoEntry,true)
  assert.equal(nextInfo.defaultEntry,'')
  assert.equal(nextInfo.needsTrustedTools,true)

  // Existing visualStart API handles both default index.html and Next.js auto-detected empty entry.
  const {apiPost,fake}=await startTestServer(t,{workspaceDir:nextDir})
  const rNext=await apiPost('/api/action',{action:'visualStart',id:'proj-100',entry:'',confirm:true})
  assert.equal(rNext.status,200)
  const rStatic=await apiPost('/api/action',{action:'visualStart',id:'proj-100',entry:'index.html',confirm:true})
  assert.equal(rStatic.status,200)
  assert.equal(fake.calls.visualStart.length,2)
  assert.equal(fake.calls.visualStart[0].entry,'')
  assert.equal(fake.calls.visualStart[1].entry,'index.html')
})

test('server 1.3.0 首次使用依赖诊断与手动检查升级（离线容错与防钓鱼 URL 校验）',async t=>{
  let updateMode='newer'
  let updateCalls=0
  const {apiGet,apiPost}=await startTestServer(t,{
    availabilityFn:()=>({codex:false,claude:false,cursor:false,antigravity:false}),
    checkUpdateFn:async()=>{
      updateCalls++
      if(updateMode==='newer'){
        return {tag_name:'v1.4.0',html_url:'https://github.com/Bniya-cn/AgentHub/releases/tag/v1.4.0',published_at:'2026-12-20T00:00:00Z',body:'修复若干问题并优化体验'}
      }
      if(updateMode==='same'){
        return {tag_name:'v1.3.0',html_url:'https://github.com/Bniya-cn/AgentHub/releases/tag/v1.3.0',published_at:'2026-12-13T00:00:00Z',body:'当前版本'}
      }
      if(updateMode==='phish'){
        return {tag_name:'v9.9.9',html_url:'https://evil.example/download.dmg',published_at:'2026-12-20T00:00:00Z',body:'bad'}
      }
      throw Error('ENOTFOUND')
    }
  })

  // First-run diagnostics flags missing CLI members truthfully.
  const diagRes=await apiGet('/api/diagnostics')
  assert.equal(diagRes.status,200)
  const diag=await diagRes.json()
  assert.equal(diag.version,'1.3.0')
  assert.equal(diag.status,'needs_attention')
  assert.ok(Array.isArray(diag.items)&&diag.items.length>=4)
  assert.ok(diag.items.some(x=>x.id==='agents'&&x.status==='missing'))
  assert.equal(updateCalls,0,'diagnostics or startup must never auto-check remote updates')

  // Manual update check requires explicit confirm:true.
  assert.equal((await apiPost('/api/update-check',{})).status,400)
  assert.equal((await apiPost('/api/action',{action:'checkUpdate'})).status,400)
  assert.equal(updateCalls,0)

  // Newer version detected.
  const up1=await (await apiPost('/api/action',{action:'checkUpdate',confirm:true})).json()
  assert.equal(up1.ok,true)
  assert.equal(up1.hasUpdate,true)
  assert.equal(up1.currentVersion,'1.3.0')
  assert.equal(up1.latestVersion,'1.4.0')
  assert.equal(up1.releaseUrl,'https://github.com/Bniya-cn/AgentHub/releases/tag/v1.4.0')

  // Up-to-date check.
  updateMode='same'
  const up2=await (await apiPost('/api/update-check',{confirm:true})).json()
  assert.equal(up2.ok,true)
  assert.equal(up2.hasUpdate,false)

  // Untrusted release URL is sanitized back to official GitHub releases page.
  updateMode='phish'
  const up3=await (await apiPost('/api/update-check',{confirm:true})).json()
  assert.equal(up3.ok,true)
  assert.equal(up3.releaseUrl,'https://github.com/Bniya-cn/AgentHub/releases')

  // Offline/network failure returns graceful structured error instead of crashing.
  updateMode='offline'
  const up4=await (await apiPost('/api/update-check',{confirm:true})).json()
  assert.equal(up4.ok,false)
  assert.match(up4.error,/无法连接|离线|网络/)
  assert.equal(up4.releaseUrl,'https://github.com/Bniya-cn/AgentHub/releases')
})

test('hub100.js 前端安全渲染、版本比较、成本耗时、teamEvents 与多框架规则行为回归',()=>{
  // All 6 artifact kinds are declared.
  assert.deepEqual(ARTIFACT_KINDS.map(x=>x.id),['pptx','product','plan','video','model','image'])

  // Branch validation consistency between backend and frontend.
  assert.equal(validateBranchName('agenthub/demo-1'),true)
  assert.equal(uiValidateBranchName('agenthub/demo-1'),true)
  assert.equal(uiValidateBranchName('../escape'),false)
  assert.equal(uiValidateBranchName('branch.lock'),false)

  // Semver ordering.
  assert.equal(compareSemver('1.3.1','1.3.0')>0,true)
  assert.equal(compareSemver('1.3.0','1.3.0'),0)
  assert.equal(compareSemver('0.9.5','1.3.0')<0,true)
  assert.equal(compareSemver('1.3.0','1.3.0-beta.1')>0,true)

  // HTML sandbox sanitizer strips scripts, event handlers, and javascript: links.
  const dirty='<html><body><h1 onclick="alert(1)">标题</h1><script>fetch("/api/state")</script><a href="javascript:alert(2)">点我</a><meta http-equiv="refresh" content="0;url=https://evil"></body></html>'
  const clean=sanitizeHtmlForSandbox(dirty)
  assert.equal(/<script/i.test(clean),false)
  assert.equal(/onclick=/i.test(clean),false)
  assert.equal(/javascript:/i.test(clean),false)
  assert.equal(/http-equiv/i.test(clean),false)
  assert.ok(clean.includes('标题'))

  // Safe preview routing never injects raw HTML or SVG into main DOM.
  assert.equal(classifyArtifactPreview({name:'slide.html',mime:'text/html'}),'sandbox-html')
  assert.equal(classifyArtifactPreview({name:'logo.svg',mime:'image/svg+xml'}),'safe-img')
  assert.equal(classifyArtifactPreview({name:'shot.png',mime:'image/png'}),'safe-img')
  assert.equal(classifyArtifactPreview({name:'promo.mp4',mime:'video/mp4'}),'video')
  assert.equal(classifyArtifactPreview({name:'prd.md',mime:'text/markdown'}),'text')
  assert.equal(classifyArtifactPreview({name:'deck.pptx',mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}),'binary')

  // Version comparison detects added, removed, modified, unchanged files.
  const cmp=compareArtifactVersions(
    {id:'v1',name:'方案 v1',kind:'plan',createdAt:1000,summary:'初版',files:[
      {name:'plan.md',mime:'text/markdown',size:120},
      {name:'old.txt',mime:'text/plain',size:50},
      {name:'same.json',mime:'application/json',size:80}
    ]},
    {id:'v2',name:'方案 v2',kind:'plan',createdAt:2000,summary:'修订版',files:[
      {name:'plan.md',mime:'text/markdown',size:210},
      {name:'extra.png',mime:'image/png',size:4096},
      {name:'same.json',mime:'application/json',size:80}
    ]}
  )
  assert.equal(cmp.summaryChanged,true)
  assert.deepEqual(cmp.rows.map(r=>[r.name,r.status]),[
    ['extra.png','added'],
    ['old.txt','removed'],
    ['plan.md','modified'],
    ['same.json','unchanged']
  ])
  assert.equal(cmp.rows.find(r=>r.name==='plan.md').diffableText,true)
  assert.equal(cmp.rows.find(r=>r.name==='extra.png').diffableText,false)

  // Task cost & duration aggregation handles mixed reported/unreported runs honestly.
  const m1=summarizeTaskMetrics({
    start:1000,end:9500,
    runs:[
      {input:1000,output:500,estimatedUSD:0.003,start:1000,end:4000},
      {input:800,output:200,start:4500,end:9500}
    ]
  })
  assert.equal(m1.durationMs,8500)
  assert.equal(m1.totalTokens,2500)
  assert.equal(m1.hasCost,true)
  assert.ok(Math.abs(m1.estimatedUSD-0.003)<1e-9)

  const m2=summarizeTaskMetrics({runs:[{start:100,end:1100}]})
  assert.equal(m2.durationMs,1000)
  assert.equal(m2.hasCost,false)
  assert.equal(m2.hasTokens,false)

  // Team events normalization skips invalid entries and preserves chronological order.
  const evs=normalizeTeamEvents([
    {at:2000,agent:'claude',kind:'review',message:'复核意见'},
    null,
    {at:1000,agent:'codex',kind:'plan',message:'初始分工'},
    {at:3000,agent:'system',kind:'done',message:'   '}
  ])
  assert.equal(evs.length,2)
  assert.equal(evs[0].agent,'codex')
  assert.equal(evs[1].agent,'claude')

  // Framework resolution defaults to index.html for static/Vite and auto-detect for Next.js.
  const fwNext=resolveProjectFramework({frameworkInfo:{kind:'next',label:'Next.js',autoEntry:true,defaultEntry:'',needsTrustedTools:true}})
  assert.equal(fwNext.isNext,true)
  assert.equal(fwNext.defaultEntry,'')
  assert.equal(fwNext.needsTrustedTools,true)
  const fwVite=resolveProjectFramework({frameworkInfo:{kind:'vite-svelte',label:'Vite · Svelte',defaultEntry:'index.html',needsTrustedTools:true}})
  assert.equal(fwVite.isNext,false)
  assert.equal(fwVite.defaultEntry,'index.html')
  assert.equal(fwVite.needsTrustedTools,true)

  // The record hub.mjs saves in `gitBranch`, before and after a rollback.
  assert.deepEqual(extractBranchRecord({gitBranch:{status:'published',branch:'agenthub/t1',commit:'abc1234',at:5}}),{branch:'agenthub/t1',commit:'abc1234',at:5,rolledBack:false,rolledBackAt:null})
  assert.equal(extractBranchRecord({gitBranch:{status:'rolled_back',branch:'agenthub/t2',rolledBackAt:9}}).rolledBack,true)
  assert.equal(extractBranchRecord({id:'t3'},new Map([['p:t3',{branch:'agenthub/t3'}]]),'p').branch,'agenthub/t3')
  assert.equal(extractBranchRecord({}),null)
})

test('1.3.0 前端接线、窄屏样式与双端打包配置回归检查',()=>{
  const appSrc=readFileSync(new URL('./public/app.js',REPO_ROOT),'utf8')
  const htmlSrc=readFileSync(new URL('./public/index.html',REPO_ROOT),'utf8')
  const cssSrc=readFileSync(new URL('./public/style.css',REPO_ROOT),'utf8')
  const serverSrc=readFileSync(new URL('./server.mjs',REPO_ROOT),'utf8')
  const buildSh=readFileSync(new URL('./build.sh',REPO_ROOT),'utf8')
  const plistSrc=readFileSync(new URL('./Info.plist',REPO_ROOT),'utf8')
  const swiftSrc=readFileSync(new URL('./AgentHub.swift',REPO_ROOT),'utf8')
  const winPy=readFileSync(new URL('./windows/build.py',REPO_ROOT),'utf8')
  const winCs=readFileSync(new URL('./windows/AgentHub.cs',REPO_ROOT),'utf8')
  const winCheck=readFileSync(new URL('./windows/check.mjs',REPO_ROOT),'utf8')

  // Version 1.3.0 across UI, Info.plist, and Windows wrapper.
  assert.ok(appSrc.includes('1.3.0'))
  assert.ok(plistSrc.includes('<string>1.3.0</string>'))
  assert.ok(winCs.includes('1.3.0'))

  // Frontend exposes explicit plugin execution, Artifact Center, version comparison, teamEvents, branch commit/rollback, diagnostics, and manual update check.
  assert.ok(appSrc.includes('执行插件'))
  assert.ok(appSrc.includes('成果中心'))
  assert.ok(appSrc.includes('版本比较'))
  assert.ok(appSrc.includes('teamEvents'))
  assert.ok(appSrc.includes('publishBranch'))
  assert.ok(appSrc.includes('rollbackBranch'))
  assert.ok(appSrc.includes('受信任工程工具'))
  assert.ok(appSrc.includes('依赖诊断'))
  assert.ok(appSrc.includes('手动检查升级'))
  assert.ok(appSrc.includes("import {")&&appSrc.includes("./hub100.js"))
  assert.ok(htmlSrc.includes('/vct-embed.js'))

  // Narrow-screen responsiveness rules cover new 1.3.0 panels.
  assert.ok(cssSrc.includes('.artifactGrid'))
  assert.ok(cssSrc.includes('.teamEventsCard'))
  assert.ok(cssSrc.includes('.taskMetrics'))

  // server.mjs exposes hub100.js and keeps vct-embed entries intact.
  assert.ok(serverSrc.includes("'/hub100.js',['hub100.js','text/javascript']"))
  assert.ok(serverSrc.includes("'/vct-embed.js',['vct-embed.js','text/javascript']"))
  assert.ok(serverSrc.includes("'/vct-embed.css',['vct-embed.css','text/css']"))

  // Both macOS build.sh and Windows windows/build.py conditionally copy 1.3.0 optional backend modules and all frontend assets.
  for(const mod of ['framework.mjs','team.mjs','artifacts.mjs','artifact-*.mjs']){
    assert.ok(buildSh.includes(mod),'build.sh must copy optional '+mod)
    assert.ok(winPy.includes(mod),'windows/build.py must copy optional '+mod)
  }
  assert.ok(winPy.includes("'hub100.js'"),'windows/build.py must package public/hub100.js')
  assert.match(winPy,/for name in \([^)]*'vct-embed\.js'[^)]*'vct-embed\.css'[^)]*\):/)

  // Desktop wrappers support 1.3.0 diagnostics/update/download flows safely.
  assert.ok(swiftSrc.includes('检查更新')||swiftSrc.includes('依赖诊断'))
  assert.ok(swiftSrc.includes('Node.js'))
  assert.ok(winCheck.includes('1.3.0'))
  assert.equal(validateArtifactFile('notes.md'),'notes.md')
  assert.throws(()=>validateArtifactFile('../escape.md'))
})
