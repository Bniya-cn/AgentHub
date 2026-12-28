import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {normalizeVisualInput,validateAssertions,validateOrchestrationPlan,scanStaticProject} from '../orchestration.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const PNG_BYTES=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(64,2)])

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
<html><head><link rel="stylesheet" href="./style.css"></head>
<body>
  <h1 id="hero-title">旧标题</h1>
  <input id="search-box" placeholder="旧提示">
  <button id="search-btn">搜索</button>
  <ul id="result-list"></ul>
  <script src="./app.js"></script>
</body></html>
`)
  writeFileSync(join(dir,'style.css'),`#hero-title { color: rgb(30, 30, 30); font-size: 24px; }\n`)
  writeFileSync(join(dir,'app.js'),`document.getElementById('search-btn').onclick = () => { document.getElementById('result-list').textContent = '未实现'; };\n`)
  return dir
}

test('编排校验：静态入口检查、动作不算断言、禁止任意脚本、按可用性自动分配角色与独立复核',t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-orch-unit-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=makeStaticWebRepo(root)

  // Static project scan discovers entry and linked local CSS/JS without any unit tests.
  const scanned=scanStaticProject(repo,'index.html')
  assert.ok(scanned.allFiles.includes('index.html'))
  assert.ok(scanned.allFiles.includes('style.css'))
  assert.ok(scanned.allFiles.includes('app.js'))
  assert.ok(scanned.linkedFiles.includes('style.css'))
  assert.ok(scanned.linkedFiles.includes('app.js'))

  // Visual input validation rejects traversal and non-HTML entries.
  assert.throws(()=>normalizeVisualInput({entry:'../evil.html'},repo),/入口/)
  assert.throws(()=>normalizeVisualInput({entry:'app.js'},repo),/HTML/)
  assert.throws(()=>normalizeVisualInput({entry:'missing.html'},repo),/找不到/)
  const okIn=normalizeVisualInput({
    entry:'index.html',
    pick:{selector:'#search-box',tag:'input',text:'',placeholder:'旧提示',styles:{fontSize:'14px'},entry:'index.html'}
  },repo)
  assert.equal(okIn.entry,'index.html')
  assert.equal(okIn.pick.selector,'#search-box')

  // Assertion validation: actions alone do NOT count as assertions; arbitrary scripts/ops are rejected.
  assert.throws(()=>validateAssertions([]),/至少/)
  assert.throws(()=>validateAssertions([{selector:'#search-btn',op:'click',value:''}]),/断言/)
  assert.throws(()=>validateAssertions([{selector:'#search-btn',op:'eval',value:'alert(1)'}]),/不支持/)
  assert.throws(()=>validateAssertions([{selector:'#hero-title',op:'css',value:'red'}]),/property/)
  assert.throws(()=>validateAssertions([{selector:'#result-list li',op:'count',value:'abc'}]),/整数/)
  const validA=validateAssertions([
    {selector:'#search-box',op:'fill',value:'拿铁'},
    {selector:'#search-box',op:'press',value:'Enter'},
    {selector:'#result-list',op:'contains',value:'拿铁'},
    {selector:'#hero-title',op:'css',property:'font-size',value:'32px'},
    {selector:'#result-list li',op:'count',value:'1'},
    {selector:'#search-box',op:'placeholder',value:'搜饮品'},
    {selector:'#result-list',op:'visible',value:'true'}
  ])
  assert.equal(validA.length,7)

  // Plan validation remaps unavailable agents and enforces distinct independent reviewer.
  const plan1=validateOrchestrationPlan({
    answer:'按文案与交互拆分为两组并行修改',
    workers:[
      {agent:'antigravity',scope:'调整标题文案与视觉样式',files:['index.html','style.css']},
      {agent:'codex',scope:'补齐简单搜索交互逻辑',files:['app.js']}
    ],
    assertions:[
      {selector:'#search-box',op:'fill',value:'咖啡'},
      {selector:'#search-btn',op:'click',value:''},
      {selector:'#result-list',op:'contains',value:'咖啡'}
    ]
  },{
    available:{antigravity:true,claude:true,cursor:true,codex:false},
    lead:'antigravity',peer:'cursor',allFiles:scanned.allFiles,entry:'index.html'
  })
  assert.equal(plan1.workers.length,2)
  assert.equal(plan1.workers[0].agent,'antigravity')
  // Codex was unavailable; simple task remapped to available Claude Code, reviewer stays independent Cursor.
  assert.equal(plan1.workers[1].agent,'claude')
  assert.equal(plan1.reviewer,'cursor')
  assert.notEqual(plan1.workers[0].agent,plan1.workers[1].agent)
  assert.ok(!plan1.workers.some(w=>w.agent===plan1.reviewer))

  // When only 2 agents are available, collapse safely to 1 worker + 1 distinct reviewer.
  const plan2=validateOrchestrationPlan({
    answer:'双成员可用时单人实现、另一人复核',
    workers:[
      {agent:'antigravity',scope:'改页面',files:['index.html']},
      {agent:'claude',scope:'改脚本',files:['app.js']}
    ],
    assertions:[{selector:'#hero-title',op:'text',value:'新标题'}]
  },{
    available:{antigravity:true,claude:false,cursor:true,codex:false},
    lead:'antigravity',peer:'cursor',allFiles:scanned.allFiles,entry:'index.html'
  })
  assert.equal(plan2.workers.length,1)
  assert.equal(plan2.workers[0].agent,'antigravity')
  assert.equal(plan2.reviewer,'cursor')
  assert.deepEqual(plan2.workers[0].files,['index.html','app.js'])
})

test('可视化端到端闭环：无单测静态站点规划、多成员交换意见、并发开发、页面验收失败自动返工且冻结断言不可篡改、独立复核审批写回与撤回',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-orch-e2e-'))
  const repo=makeStaticWebRepo(root)
  const previewStopped=[]
  const fakeVisualPreview={
    active:new Map(),
    async start({projectId,entry}){
      const info={url:'http://127.0.0.1:49101/'+entry,origin:'http://127.0.0.1:49101',nonce:'nonce-123'}
      this.active.set(projectId,info)
      return info
    },
    stop(projectId){this.active.delete(projectId);previewStopped.push(projectId);return {status:'stopped'}},
    stopAll(){for(const id of [...this.active.keys()])this.stop(id)}
  }

  let inFlightImpl=0,maxConcurrentImpl=0
  let claudeImplAttempts=0,agyImplAttempts=0
  let visualCheckCalls=0,reviewerCalls=0
  let workerSawOpinions=false,reviewerSawOpinionsAndEvidence=false
  const observedAssertionsSnapshots=[]

  const hub=new Hub(join(root,'data'),async o=>{
    if(o.prompt.includes('【阶段：规划分工】')){
      assert.ok(o.prompt.includes('#search-box'))
      assert.ok(o.prompt.includes('index.html'))
      return {
        answer:'由 Antigravity 更新页面提示文案与样式，Claude Code 实现搜索交互，Cursor 独立复核。',
        data:{
          answer:'由 Antigravity 更新页面提示文案与样式，Claude Code 实现搜索交互，Cursor 独立复核。',
          workers:[
            {agent:'antigravity',scope:'更新输入框 placeholder 与标题样式',files:['index.html','style.css']},
            {agent:'claude',scope:'实现简单搜索点击过滤逻辑',files:['app.js']}
          ],
          assertions:[
            {selector:'#search-box',op:'placeholder',value:'输入饮品名称'},
            {selector:'#search-box',op:'fill',value:'拿铁'},
            {selector:'#search-btn',op:'click',value:''},
            {selector:'#result-list',op:'contains',value:'热拿铁'}
          ]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】')){
      if(o.agent==='antigravity')return {answer:'OPINION_AGY：输入框提示要简短清晰，标题字号拉到 32px。'}
      if(o.agent==='claude')return {answer:'OPINION_CLAUDE：搜索时应去除首尾空格并处理空输入。'}
      if(o.agent==='cursor')return {answer:'OPINION_CURSOR：复核会重点核对点击搜索后列表 DOM 真实更新。'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已查看静态页面与脚本。',data:{answer:'已查看静态页面与脚本。',read:[],more:false}}
    }
    if(o.agent==='cursor'&&o.prompt.includes('【阶段：复核】')){
      reviewerCalls++
      reviewerSawOpinionsAndEvidence=
        o.prompt.includes('OPINION_AGY')&&
        !o.prompt.includes('OPINION_CLAUDE')&&
        o.prompt.includes('OPINION_CURSOR')&&
        o.prompt.includes('热拿铁')&&
        o.prompt.includes('visual-pass.png')
      return {answer:'多方意见均已落实，页面真实验证通过，准予审批。',data:{answer:'多方意见均已落实，页面真实验证通过，准予审批。',verdict:'approve'}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      inFlightImpl++
      maxConcurrentImpl=Math.max(maxConcurrentImpl,inFlightImpl)
      await sleep(50)
      inFlightImpl--
      if(o.prompt.includes('OPINION_AGY')&&!o.prompt.includes('OPINION_CLAUDE')&&o.prompt.includes('OPINION_CURSOR')){
        workerSawOpinions=true
      }
      if(o.agent==='antigravity'){
        agyImplAttempts++
        if(agyImplAttempts===1){
          return {
            answer:'已更新标题样式和搜索框提示文案。',
            data:{
              answer:'已更新标题样式和搜索框提示文案。',
              changes:[
                {path:'index.html',edits:[{find:'placeholder="旧提示"',replace:'placeholder="输入饮品名称"'}]},
                {path:'style.css',content:'#hero-title { color: rgb(20, 40, 30); font-size: 32px; }\n'}
              ]
            }
          }
        }
        return {answer:'沿用已通过的页面与样式改动。',data:{answer:'沿用已通过的页面与样式改动。',keepPrevious:true}}
      }
      if(o.agent==='claude'){
        claudeImplAttempts++
        if(claudeImplAttempts===1){
          // Attempt 1 intentionally fails visual check and even tries to sneak modified assertions, which MUST be ignored!
          return {
            answer:'先实现基础点击响应。',
            data:{
              answer:'先实现基础点击响应。',
              assertions:[{selector:'#hero-title',op:'visible',value:'true'}],
              changes:[{path:'app.js',content:"document.getElementById('search-btn').onclick = () => { document.getElementById('result-list').textContent = '空结果'; };\n"}]
            }
          }
        }
        assert.ok(o.prompt.includes('未包含期望文本：热拿铁'))
        return {
          answer:'已按页面验收反馈补全拿铁搜索结果并去空格。',
          data:{
            answer:'已按页面验收反馈补全拿铁搜索结果并去空格。',
            changes:[{path:'app.js',content:"document.getElementById('search-btn').onclick = () => { const q = document.getElementById('search-box').value.trim(); document.getElementById('result-list').textContent = q ? '热' + q : ''; };\n"}]
          }
        }
      }
    }
    throw Error('unexpected runner call: '+o.agent)
  },{
    availability:()=>({antigravity:true,claude:true,cursor:true,codex:true}),
    visualOptions:{
      preview:fakeVisualPreview,
      runVisualCheck:async({root:r,projectId,taskId,changes,assertions,attempt})=>{
        visualCheckCalls++
        observedAssertionsSnapshots.push(JSON.stringify(assertions))
        const appChange=changes.find(c=>c.path==='app.js')
        const idxChange=changes.find(c=>c.path==='index.html')
        const ok=Boolean(idxChange?.after.includes('输入饮品名称')&&appChange?.after.includes("'热' + q"))
        const evDir=join(r,projectId,'evidence',taskId)
        mkdirSync(evDir,{recursive:true})
        const shotName=ok?'visual-pass.png':'visual-fail-a'+attempt+'.png'
        writeFileSync(join(evDir,shotName),PNG_BYTES)
        return {
          ok,
          summary:ok?'可视化页面验收通过（4/4 断言通过）':'可视化页面验收未通过：#result-list 未包含期望文本：热拿铁',
          results:[{
            target:'web',ok,
            checks:[
              {label:'placeholder 输入饮品名称',ok:true},
              {label:'#result-list 包含 热拿铁',ok}
            ],
            shots:[{label:ok?'页面验收通过截图':'页面验收失败截图',file:shotName}],
            observed:{resultText:ok?'热拿铁':'空结果'},
            error:ok?'':'#result-list 未包含期望文本：热拿铁'
          }]
        }
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  // Visual preview start/stop API contract.
  const prev=await hub.visualStart(id,{entry:'index.html',confirm:true})
  assert.equal(prev.nonce,'nonce-123')
  assert.match(prev.url,/^http:\/\/127\.0\.0\.1:49101\/index\.html$/)
  hub.visualStop(id)
  assert.ok(previewStopped.includes(id))

  // Submit visual mode task (static repo with ZERO unit tests).
  const tid=hub.submit(id,{
    key:'vis-e2e',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{
      entry:'index.html',
      pick:{selector:'#search-box',tag:'input',text:'',placeholder:'旧提示',styles:{fontSize:'14px'},entry:'index.html'}
    },
    confirmTest:true,
    text:'把输入框提示改成输入饮品名称，点搜索显示对应热饮结果并把标题字号放大到 32px'
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(maxConcurrentImpl,2,'parallel visual workers must run concurrently')
  assert.equal(workerSawOpinions,true,'workers must receive exchanged multi-agent opinions')
  assert.equal(visualCheckCalls,2,'visual check must run on attempt 1 (fail) and attempt 2 (pass)')
  assert.equal(reviewerCalls,1,'independent reviewer must only run after visual check passes')
  assert.equal(reviewerSawOpinionsAndEvidence,true,'reviewer must see exchanged opinions and visual evidence')

  // Frozen assertions must remain strictly identical across attempts (never weakened by model).
  assert.equal(observedAssertionsSnapshots.length,2)
  assert.equal(observedAssertionsSnapshots[0],observedAssertionsSnapshots[1])
  assert.equal(ready.visual.assertions.length,4)
  assert.equal(ready.visual.plan.workers.length,2)
  assert.equal(ready.visual.opinions.length,2)
  assert.equal(ready.autonomous.sharedLedger.length,2)
  assert.equal(ready.autonomous.sharedLedger[0].outcome,'failed-page')
  assert.equal(ready.autonomous.sharedLedger[1].outcome,'approved')

  // Evidence endpoint serves real local PNG for mode:'visual' tasks.
  const png=hub.evidence(id,tid,'visual-pass.png')
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')

  // Source repo untouched before explicit user approval; approval writes all 3 files; undo restores all 3 cleanly.
  assert.ok(readFileSync(join(repo,'index.html'),'utf8').includes('placeholder="旧提示"'))
  hub.decide(id,tid,'approve')
  assert.ok(readFileSync(join(repo,'index.html'),'utf8').includes('placeholder="输入饮品名称"'))
  assert.ok(readFileSync(join(repo,'style.css'),'utf8').includes('32px'))
  assert.ok(readFileSync(join(repo,'app.js'),'utf8').includes("'热' + q"))

  hub.undo(id,tid)
  assert.ok(readFileSync(join(repo,'index.html'),'utf8').includes('placeholder="旧提示"'))
  assert.ok(readFileSync(join(repo,'style.css'),'utf8').includes('24px'))
  assert.ok(readFileSync(join(repo,'app.js'),'utf8').includes('未实现'))
})

test('可视化保护边界：空断言拦截、规划失败自动重试、审批写回冲突防部分覆盖、失败轮保留候选与返工恢复',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-orch-guard-'))
  const repo=makeStaticWebRepo(root)
  let planTries=0,emptyCheckGuardHit=false,failPhase=true
  const calls=[]

  const hub=new Hub(join(root,'data'),async o=>{
    calls.push(o)
    if(o.prompt.includes('【阶段：规划分工】')){
      planTries++
      if(planTries===1){
        // Attempt 1 outputs action-only assertions (invalid); Hub must automatically retry planning.
        return {
          answer:'仅点击',
          data:{
            answer:'仅点击',
            workers:[{agent:'claude',scope:'改标题',files:['index.html']}],
            assertions:[{selector:'#search-btn',op:'click',value:''}]
          }
        }
      }
      return {
        answer:'单人调整标题文案，另一人独立复核。',
        data:{
          answer:'单人调整标题文案，另一人独立复核。',
          workers:[{agent:'claude',scope:'更新标题文案为新版标题',files:['index.html']}],
          assertions:[{selector:'#hero-title',op:'text',value:'新版标题'}]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】')){
      return {answer:'OPINION_'+o.agent+'：确认标题清晰易读。'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已查看入口文件。',data:{answer:'已查看入口文件。',read:[],more:false}}
    }
    if(o.prompt.includes('【阶段：复核】')){
      return {answer:'复核通过。',data:{answer:'复核通过。',verdict:'approve'}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      return {
        answer:'已更新标题文案。',
        data:{
          answer:'已更新标题文案。',
          changes:[{path:'index.html',edits:[{find:'旧标题',replace:'新版标题'}]}]
        }
      }
    }
    throw Error('unexpected runner call: '+o.agent)
  },{
    // Only 2 local agents available (claude + codex); requested defaults antigravity/cursor must remap cleanly.
    availability:()=>({antigravity:false,claude:true,cursor:false,codex:true}),
    visualOptions:{
      runVisualCheck:async()=>{
        if(failPhase){
          // Simulate a buggy check returning ok:true with ZERO executed checks; Hub MUST reject it as false-pass!
          emptyCheckGuardHit=true
          return {ok:true,summary:'假装通过',results:[{target:'web',ok:true,checks:[],shots:[],observed:{},error:''}]}
        }
        return {
          ok:true,
          summary:'可视化页面验收通过（1/1 项断言通过）',
          results:[{target:'web',ok:true,checks:[{label:'#hero-title 文本为 新版标题',ok:true}],shots:[],observed:{title:'新版标题'},error:''}]
        }
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  // Missing confirmation is rejected.
  assert.throws(()=>hub.submit(id,{
    key:'vis-no-confirm',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:null},confirmTest:false,text:'改标题'
  }),/请先确认/)

  // Task 1: planner auto-retries invalid action-only assertions; false-pass empty check fails all 3 attempts & preserves lastCandidate.
  const tFail=hub.submit(id,{
    key:'vis-empty-check',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:{selector:'#hero-title',tag:'h1',text:'旧标题',placeholder:'',styles:{},entry:'index.html'}},
    confirmTest:true,text:'把标题改成新版标题'
  })
  const failed=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tFail))
  assert.equal(planTries,2,'invalid planner output must trigger automatic retry')
  assert.equal(emptyCheckGuardHit,true)
  assert.equal(failed.status,'failed')
  assert.match(failed.error,/有效断言/)
  assert.equal(failed.autonomous.lastCandidate?.changes?.length,1,'failed visual task must keep lastCandidate for recovery')
  assert.equal(failed.visual.plan.workers.length,1)
  assert.equal(failed.visual.plan.workers[0].agent,'claude')
  assert.equal(failed.visual.plan.reviewer,'codex')

  // Task 2: rework from failed task recovers preserved candidate diff and succeeds once real check passes.
  failPhase=false
  const beforeRec=calls.length
  const tOk=hub.submit(id,{
    key:'vis-recover',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    parent:tFail,visual:{entry:'index.html',pick:null},confirmTest:true,text:'继续完成标题修改'
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tOk))
  assert.equal(ready.status,'approval',ready.error||'')
  const recImpl=calls.slice(beforeRec).find(c=>c.prompt.includes('【阶段：实现】'))
  assert.ok(recImpl.prompt.includes('新版标题'),'rework visual task must receive preserved candidate diff')

  // Conflict protection: modifying source index.html before approval blocks write-back cleanly.
  const origHtml=readFileSync(join(repo,'index.html'),'utf8')
  writeFileSync(join(repo,'index.html'),origHtml+'<!-- external edit -->\n')
  assert.throws(()=>hub.decide(id,tOk,'approve'),/变化/)
  assert.ok(readFileSync(join(repo,'index.html'),'utf8').includes('<!-- external edit -->'))

  // Restoring original disk file allows approval cleanly.
  writeFileSync(join(repo,'index.html'),origHtml)
  hub.decide(id,tOk,'approve')
  assert.ok(readFileSync(join(repo,'index.html'),'utf8').includes('新版标题'))
})

test('可用成员不足 2 位时拒绝启动可视化多 Agent 任务',t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-orch-avail-'))
  const repo=makeStaticWebRepo(root)
  const hub=new Hub(join(root,'data'),async()=>({answer:'ok'}),{
    availability:()=>({antigravity:true,claude:false,cursor:false,codex:false})
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  hub.link(id,repo)
  assert.throws(()=>hub.submit(id,{
    key:'vis-only-one',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:null},confirmTest:true,text:'改标题'
  }),/至少需要 2 位/)
})

test('VCT 内嵌预览接线与点选元素指引文案回归检查',()=>{
  const repoRoot=new URL('..',import.meta.url)
  const serverSrc=readFileSync(new URL('./server.mjs',repoRoot),'utf8')
  const winBuildSrc=readFileSync(new URL('./windows/build.py',repoRoot),'utf8')
  const indexHtml=readFileSync(new URL('./public/index.html',repoRoot),'utf8')
  const appSrc=readFileSync(new URL('./public/app.js',repoRoot),'utf8')
  const vctJs=readFileSync(new URL('./public/vct-embed.js',repoRoot),'utf8')
  const vctCss=readFileSync(new URL('./public/vct-embed.css',repoRoot),'utf8')

  assert.ok(vctJs.includes('window.renderVctEmbed'))
  assert.ok(vctCss.includes('#vctEmbedDock'))

  // server.mjs exposes /vct-embed.js and /vct-embed.css in its static asset table.
  assert.ok(serverSrc.includes("'/vct-embed.js',['vct-embed.js','text/javascript']"))
  assert.ok(serverSrc.includes("'/vct-embed.css',['vct-embed.css','text/css']"))

  // windows/build.py packages vct-embed.js and vct-embed.css under engine/public.
  assert.match(winBuildSrc,/for name in \([^)]*'vct-embed\.js'[^)]*'vct-embed\.css'[^)]*\):/)

  // public/index.html loads vct-embed.css and loads vct-embed.js before app.js.
  assert.ok(indexHtml.includes('<link rel="stylesheet" href="/vct-embed.css">'))
  const embedScriptIdx=indexHtml.indexOf('<script src="/vct-embed.js"></script>')
  const appScriptIdx=indexHtml.indexOf('<script type="module" src="/app.js"></script>')
  assert.ok(embedScriptIdx!==-1&&appScriptIdx!==-1&&embedScriptIdx<appScriptIdx,'vct-embed.js must load before app.js')

  // public/app.js invokes window.renderVctEmbed(project) at the end of draw() right after #actionHint updates.
  const drawMatch=appSrc.match(/function draw\s*\(\s*scroll\s*=\s*false\s*\)\s*\{[\s\S]*?\n\}/)
  assert.ok(drawMatch,'draw() must exist in public/app.js')
  const drawBody=drawMatch[0]
  const hintMatch=drawBody.match(/\$\('#actionHint'\)\.innerHTML\s*=/)
  const hintIdx=hintMatch?hintMatch.index:-1
  const embedCallIdx=drawBody.indexOf('window.renderVctEmbed(project)')
  assert.ok(hintIdx!==-1&&embedCallIdx>hintIdx,'window.renderVctEmbed(project) must run after #actionHint update in draw()')

  // Visual picker copy clearly instructs users to press the bottom-right 「点选元素」 toggle before clicking targets.
  assert.ok(appSrc.includes('画布右下角「点选元素」'))
  assert.ok(!appSrc.includes('启动后可直接在页面中点击元素'))
  assert.ok(!appSrc.includes('请在左侧预览中点选一个元素'))
  assert.ok(!appSrc.includes('点击预览画面里的按钮、标题或输入框'))
})
