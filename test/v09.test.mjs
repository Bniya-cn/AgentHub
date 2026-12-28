import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {PreviewManager} from '../workspace.mjs'
import {inspectEgo,buildEgoScript,buildEgoFinishScript,runPageVerification} from '../ego.mjs'
import {resolveAutoPlugins} from '../plugins.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const PNG_BYTES=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(64,1)])

async function waitTask(getTask,ms=15000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const t=getTask()
    if(t&&!['queued','running'].includes(t.status))return t
    await sleep(25)
  }
  throw Error('等待任务超时')
}

function makeFakeVctOverlayRepo(root){
  const dir=join(root,'vct-v09')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'packages','overlay','src'),{recursive:true})
  mkdirSync(join(dir,'packages','react-playground','src'),{recursive:true})
  mkdirSync(join(dir,'packages','vue-playground','src'),{recursive:true})
  mkdirSync(join(dir,'tests'),{recursive:true})
  writeFileSync(join(dir,'pnpm-workspace.yaml'),"packages:\n  - 'packages/*'\n")
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'visual-code-tuner',
    private:true,
    scripts:{
      test:'vitest run',
      build:"pnpm -r --filter './packages/*' build",
      typecheck:'pnpm -r typecheck',
      'dev:react':'pnpm --filter @vct/react-playground dev',
      'dev:vue':'pnpm --filter @vct/vue-playground dev'
    }
  },null,2)+'\n')
  writeFileSync(join(dir,'vitest.config.ts'),"export default { test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'] } }\n")
  writeFileSync(join(dir,'tsconfig.json'),'{"compilerOptions":{"strict":true}}\n')
  writeFileSync(join(dir,'packages','overlay','package.json'),JSON.stringify({name:'@vct/overlay',type:'module'},null,2)+'\n')
  // ~43 KiB overlay index.ts fixture plus small quickSize.ts fixture.
  const overlayBody=Array.from({length:950},(_,i)=>`const overlayLine_${i+1} = "overlay_ui_payload_${String(i+1).padStart(4,'0')}_text";`).join('\n')
    +'\nexport const quickSizeButtonLabel = "Old Quick Size"\n'
  writeFileSync(join(dir,'packages','overlay','src','index.ts'),overlayBody)
  writeFileSync(join(dir,'packages','overlay','src','quickSize.ts'),'export const QUICK_SIZE_STEP = 1\n')
  writeFileSync(join(dir,'packages','overlay','src','overlay.test.ts'),'export const suite = true\n')
  writeFileSync(join(dir,'packages','react-playground','package.json'),JSON.stringify({name:'@vct/react-playground',type:'module'},null,2)+'\n')
  writeFileSync(join(dir,'packages','vue-playground','package.json'),JSON.stringify({name:'@vct/vue-playground',type:'module'},null,2)+'\n')

  const pnpmVitest=join(dir,'node_modules','.pnpm','vitest@3.0.0','node_modules','vitest')
  mkdirSync(pnpmVitest,{recursive:true})
  mkdirSync(join(dir,'node_modules','@vct'),{recursive:true})
  writeFileSync(join(pnpmVitest,'package.json'),'{"name":"vitest","type":"module","bin":{"vitest":"./vitest.mjs"}}\n')
  writeFileSync(join(pnpmVitest,'vitest.mjs'),`
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const args=process.argv.slice(2)
const outArg=args.find(a=>a.startsWith('--outputFile='))
const outFile=outArg?outArg.slice('--outputFile='.length):''
const cwd=process.cwd()
const overlay=readFileSync(join(cwd,'packages','overlay','src','index.ts'),'utf8')
const quick=readFileSync(join(cwd,'packages','overlay','src','quickSize.ts'),'utf8')
const ok=overlay.includes('New Quick Size')&&/QUICK_SIZE_STEP\\s*=\\s*[1-5]/.test(quick)
const report={
  numTotalTestSuites:2,numPassedTestSuites:ok?2:1,numFailedTestSuites:ok?0:1,
  numTotalTests:4,numPassedTests:ok?4:3,numFailedTests:ok?0:1,numPendingTests:0,success:ok,
  testResults:[{name:join(cwd,'packages','overlay','src','overlay.test.ts'),status:ok?'passed':'failed',message:ok?'':'Expected New Quick Size and valid step'}]
}
if(outFile)writeFileSync(outFile,JSON.stringify(report))
if(!ok){console.error('FAIL overlay vitest');process.exit(1)}
console.log('PASS 4 tests')
`)
  const dirType=process.platform==='win32'?'junction':'dir'
  symlinkSync(pnpmVitest,join(dir,'node_modules','vitest'),dirType)
  symlinkSync(join(dir,'packages','overlay'),join(dir,'node_modules','@vct','overlay'),dirType)
  writeFileSync(join(dir,'node_modules','.modules.yaml'),'layoutVersion: 5\n')
  return dir
}

test('Ego 合同脚本、缺失明确失败、VCT 交互断言与双框架截图和 task.finish 清理',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-v09-ego-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=makeFakeVctOverlayRepo(root)

  // Missing ego-browser must explicitly fail, never fake pass.
  const missing=inspectEgo({resolveBin:()=>''})
  assert.equal(missing.ready,false)
  assert.match(missing.reason,/ego-browser/)
  const missingRes=await runPageVerification({
    root,projectId:'p1',taskId:'t-missing',repoDir:repo,changes:[],targets:['react'],preset:'vct-quick-size',expectedStep:2,
    resolveBin:()=>''
  })
  assert.equal(missingRes.ok,false)
  assert.match(missingRes.summary,/ego-browser/)

  // Check both generations of the task API and the requested step.
  const script=buildEgoScript({
    url:'http://127.0.0.1:41234/',
    preset:'vct-quick-size',
    expectedStep:3,
    taskName:'agenthub-vct-test',
    shots:{up:join(root,'up.png'),reset:join(root,'reset.png')}
  })
  assert.ok(script.includes('await createTaskSpace('))
  assert.ok(script.includes('await taskSpace('))
  assert.ok(script.includes("task.page('p1')"))
  assert.ok(script.includes('#vct-launch'))
  assert.ok(script.includes("document.querySelector('vct-root')"))
  assert.ok(script.includes('#edit-section'))
  assert.ok(script.includes('#quick-size-up-btn'))
  assert.ok(script.includes('#quick-size-down-btn'))
  assert.ok(script.includes('#reset-draft-btn'))
  assert.ok(script.includes('p.screenshot('))
  assert.ok(script.includes('"expectedStep":3'))
  const finishScript=buildEgoFinishScript(77)
  assert.ok(finishScript.includes('await taskSpace(77)'))
  assert.ok(finishScript.includes('await task.finish({keep:[]})'))

  // Run controlled multi-framework verification with mock local HTTP preview + fake egoRunner.
  const serverScript=join(root,'mock-vct-dev.mjs')
  writeFileSync(serverScript,`
import {createServer} from 'node:http'
const port=Number(process.env.PREVIEW_PORT)
const s=createServer((req,res)=>{res.end('<html><body><h1>Title</h1></body></html>')})
s.listen(port,'127.0.0.1',()=>{console.log('Local:   http://127.0.0.1:'+port+'/')})
process.on('SIGTERM',()=>{s.close();process.exit(0)})
`)
  const pm=new PreviewManager(root,{
    buildRunner:async()=>({ok:true,durationMs:10,summary:'工作区 Build 通过',output:'ok'}),
    spawnSpec:({port})=>({file:process.execPath,args:[serverScript],env:{PREVIEW_PORT:String(port)}}),
    timeoutMs:10000
  })
  t.after(()=>pm.stopAll())

  const finishedIds=[]
  let nextEgoId=100
  const egoRunner=async({script:code,cleanup})=>{
    if(cleanup){
      const finish=Object.getPrototypeOf(async function(){}).constructor
      await new finish('taskSpace','console',code)(
        async id=>({spaceId:id,finish:async opts=>{assert.deepEqual(opts,{keep:[]});finishedIds.push(id)}}),
        {log(){}}
      )
      return {code:0,stdout:'done',stderr:''}
    }
    const id=++nextEgoId
    const upMatch=code.match(/"up":"([^"]+)"/)
    const resetMatch=code.match(/"reset":"([^"]+)"/)
    if(upMatch)writeFileSync(upMatch[1],PNG_BYTES)
    if(resetMatch)writeFileSync(resetMatch[1],PNG_BYTES)
    const out={
      taskId:id,ok:true,title:'VCT',
      observed:{initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:28,expectedStep:2},
      checks:[
        {label:'点选调优面板打开',ok:true},
        {label:'步长 +2/+2/-2 与重置 28→30→32→30→28',ok:true}
      ]
    }
    return {code:0,stdout:'__AGH_EGO_TASK__'+id+'\n__AGH_EGO__'+JSON.stringify(out)+'\n',stderr:''}
  }

  const verified=await runPageVerification({
    root,projectId:'p1',taskId:'t-ok',repoDir:repo,changes:[],targets:['react','vue'],preset:'vct-quick-size',expectedStep:2,
    previewManager:pm,resolveBin:()=>'/usr/local/bin/ego-browser',egoRunner
  })
  assert.equal(verified.ok,true,verified.summary)
  assert.equal(verified.results.length,2)
  assert.deepEqual(verified.results.map(r=>r.target),['react','vue'])
  assert.deepEqual(finishedIds,[101,102])
  // Every screenshot exists as a real PNG in task evidence dir, and preview is stopped after run.
  for(const r of verified.results){
    assert.ok(r.screenshots.length>=2)
    for(const shot of r.screenshots){
      assert.equal(existsSync(join(root,'p1','evidence','t-ok',shot.file)),true)
    }
  }
  assert.equal(pm.status('p1-verify')?.status,'stopped')
})

test('并行双人真实并发开发、越界与冲突拦截、Ego 失败自动带观测返工保留已通过部分、第三人见证据复核及写回撤回',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-v09-parallel-'))
  const repo=makeFakeVctOverlayRepo(root)
  const serverScript=join(root,'mock-dev.mjs')
  writeFileSync(serverScript,`
import {createServer} from 'node:http'
const port=Number(process.env.PREVIEW_PORT)
const s=createServer((req,res)=>{res.end('ok')})
s.listen(port,'127.0.0.1',()=>{console.log('Local:   http://127.0.0.1:'+port+'/')})
process.on('SIGTERM',()=>{s.close();process.exit(0)})
`)

  // Track real concurrency during attempt 1 implement phase.
  let inFlightImpl=0,maxConcurrentImpl=0
  let egoRunCount=0,reviewSawEvidence=false,worker2SawEgoFail=false,reviewerCalls=0
  let worker1Attempt=0,worker2Attempt=0

  const hub=new Hub(join(root,'data'),async o=>{
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已定位目标文件。',data:{answer:'已定位目标文件。',read:[],more:false}}
    }
    if(o.agent==='cursor'){
      reviewerCalls++
      reviewSawEvidence=o.prompt.includes('28→30→32→30→28')&&o.prompt.includes('Antigravity')&&o.prompt.includes('Codex')
      return {answer:'双人改动边界清晰，Vitest 与双框架页面验收均通过。',data:{answer:'双人改动边界清晰，Vitest 与双框架页面验收均通过。',verdict:'approve'}}
    }
    inFlightImpl++
    maxConcurrentImpl=Math.max(maxConcurrentImpl,inFlightImpl)
    await sleep(60)
    inFlightImpl--
    if(o.agent==='antigravity'){
      worker1Attempt++
      if(worker1Attempt===1){
        return {
          answer:'更新了 overlay 按钮文案。',
          data:{
            answer:'更新了 overlay 按钮文案。',
            changes:[{path:'packages/overlay/src/index.ts',edits:[{find:'"Old Quick Size"',replace:'"New Quick Size"'}]}]
          }
        }
      }
      // On attempt 2 rework, worker 1 preserves its already-passing edit without rewriting the 43 KiB file.
      return {answer:'保留上一轮 overlay 按钮改动。',data:{answer:'保留上一轮 overlay 按钮改动。',keepPrevious:true}}
    }
    if(o.agent==='codex'){
      worker2Attempt++
      if(worker2Attempt===1){
        // Attempt 1 intentionally leaves step=1 so Vitest passes but Ego page check fails (expects step=2).
        return {
          answer:'先实现步长常量为 1。',
          data:{
            answer:'先实现步长常量为 1。',
            changes:[{path:'packages/overlay/src/quickSize.ts',content:'export const QUICK_SIZE_STEP = 1 // v1\n'}]
          }
        }
      }
      worker2SawEgoFail=o.prompt.includes('28→29')&&o.prompt.includes('期望步长 2')
      return {
        answer:'已按页面验收观测将步长修正为 2。',
        data:{
          answer:'已按页面验收观测将步长修正为 2。',
          changes:[{path:'packages/overlay/src/quickSize.ts',content:'export const QUICK_SIZE_STEP = 2\n'}]
        }
      }
    }
    throw Error('unexpected agent '+o.agent)
  },{
    previewOptions:{
      buildRunner:async()=>({ok:true,durationMs:10,summary:'工作区 Build 通过',output:'ok'}),
      spawnSpec:({port})=>({file:process.execPath,args:[serverScript],env:{PREVIEW_PORT:String(port)}}),
      timeoutMs:10000
    },
    egoOptions:{
      resolveBin:()=>'/usr/local/bin/ego-browser',
      egoRunner:async({script:code,workDir})=>{
        if(/await task\.finish/.test(code))return {code:0,stdout:'ok',stderr:''}
        egoRunCount++
        const stepMatch=readFileSync(join(workDir,'packages','overlay','src','quickSize.ts'),'utf8').match(/QUICK_SIZE_STEP\s*=\s*(\d+)/)
        const actualStep=stepMatch?Number(stepMatch[1]):1
        const upMatch=code.match(/"up":"([^"]+)"/)
        const resetMatch=code.match(/"reset":"([^"]+)"/)
        if(upMatch)writeFileSync(upMatch[1],PNG_BYTES)
        if(resetMatch)writeFileSync(resetMatch[1],PNG_BYTES)
        const ok=actualStep===2
        const observed={initial:28,afterUp1:28+actualStep,afterUp2:28+actualStep*2,afterDown:28+actualStep,afterReset:28,expectedStep:2}
        const out={
          taskId:200+egoRunCount,ok,title:'VCT',observed,
          error:ok?'':'实测字号变化 28→'+(28+actualStep)+'，未达到期望步长 2',
          checks:[{label:'字号步长 28→'+(28+actualStep)+'→'+(28+actualStep*2)+'→'+(28+actualStep)+'→28',ok}]
        }
        return {code:0,stdout:'__AGH_EGO_TASK__'+(200+egoRunCount)+'\n__AGH_EGO__'+JSON.stringify(out)+'\n',stderr:''}
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.link(id,repo)

  // Validation: 3rd reviewer must differ from both parallel workers; overlapping worker files are rejected.
  assert.throws(()=>hub.submit(id,{
    key:'bad-peer',room:'group',mode:'autonomous',lead:'antigravity',peer:'codex',
    text:'并行测试',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}},
    parallelDev:{enabled:true,workers:[
      {agent:'antigravity',scope:'改 index',files:['packages/overlay/src/index.ts']},
      {agent:'codex',scope:'改 quickSize',files:['packages/overlay/src/quickSize.ts']}
    ]}
  }),/复核成员/)
  assert.throws(()=>hub.submit(id,{
    key:'bad-overlap',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'并行测试',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}},
    parallelDev:{enabled:true,workers:[
      {agent:'antigravity',scope:'改 index',files:['packages/overlay/src/index.ts']},
      {agent:'codex',scope:'也改 index',files:['packages/overlay/src/index.ts']}
    ]}
  }),/重叠|冲突/)

  // Run full end-to-end parallel dev + Vitest + Ego failure rework + Ego pass + 3rd reviewer approval.
  const tid=hub.submit(id,{
    key:'parallel-e2e',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'升级调优面板快捷字号并确保步长为 2',
    confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}},
    parallelDev:{enabled:true,workers:[
      {agent:'antigravity',scope:'更新 packages/overlay/src/index.ts 按钮标签',files:['packages/overlay/src/index.ts']},
      {agent:'codex',scope:'更新 packages/overlay/src/quickSize.ts 步长逻辑',files:['packages/overlay/src/quickSize.ts']}
    ]},
    pageCheck:{enabled:true,preset:'vct-quick-size',expectedStep:2,targets:['react','vue']}
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval')
  assert.equal(maxConcurrentImpl,2,'both parallel workers must run concurrently via Promise.all')
  assert.equal(ready.autonomous.revisions,1)
  assert.equal(reviewerCalls,1,'reviewer must not be called until Ego page check passes')
  assert.equal(worker2SawEgoFail,true,'worker 2 must receive real Ego failure observation on rework')
  assert.equal(reviewSawEvidence,true,'3rd reviewer must see Ego evidence and both workers')
  assert.equal(ready.autonomous.sharedLedger.length,2)
  assert.equal(ready.autonomous.sharedLedger[0].outcome,'failed-page')
  assert.equal(ready.autonomous.sharedLedger[1].outcome,'approved')
  assert.equal(ready.autonomous.pageVerification.ok,true)

  // Evidence screenshot endpoint serves only local PNG for that task and blocks traversal.
  const shotFile=ready.autonomous.pageVerification.results[0].screenshots[0].file
  const png=hub.evidence(id,tid,shotFile)
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  assert.throws(()=>hub.evidence(id,tid,'../escape.png'),/无效|不存在/)

  // Source repo remains untouched before explicit approval; approval writes both files; undo restores both.
  assert.ok(readFileSync(join(repo,'packages','overlay','src','index.ts'),'utf8').includes('Old Quick Size'))
  assert.equal(readFileSync(join(repo,'packages','overlay','src','quickSize.ts'),'utf8'),'export const QUICK_SIZE_STEP = 1\n')
  hub.decide(id,tid,'approve')
  assert.ok(readFileSync(join(repo,'packages','overlay','src','index.ts'),'utf8').includes('New Quick Size'))
  assert.equal(readFileSync(join(repo,'packages','overlay','src','quickSize.ts'),'utf8'),'export const QUICK_SIZE_STEP = 2\n')
  hub.undo(id,tid)
  assert.ok(readFileSync(join(repo,'packages','overlay','src','index.ts'),'utf8').includes('Old Quick Size'))
  assert.equal(readFileSync(join(repo,'packages','overlay','src','quickSize.ts'),'utf8'),'export const QUICK_SIZE_STEP = 1\n')
})

test('并行越界拦截、失败轮保留候选并支持后续返工恢复',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-v09-recover-'))
  const repo=makeFakeVctOverlayRepo(root)
  const calls=[]
  let failPhase=true,codexFailAttempts=0

  const hub=new Hub(join(root,'data'),async o=>{
    calls.push(o)
    if(o.prompt.includes('【阶段：探索】'))return {answer:'定位完成',data:{answer:'定位完成',read:[],more:false}}
    if(o.agent==='cursor'){
      if(failPhase)return {answer:'请把步长再调成 3 后再交回。',data:{answer:'请把步长再调成 3 后再交回。',verdict:'reject'}}
      return {answer:'已确认修正完成。',data:{answer:'已确认修正完成。',verdict:'approve'}}
    }
    if(failPhase){
      // First worker modifies its assigned file cleanly; second worker attempts out-of-scope edit on attempt 1, then fixes on attempt 2.
      if(o.agent==='antigravity'){
        return {answer:'改 index',data:{answer:'改 index',changes:[{path:'packages/overlay/src/index.ts',edits:[{find:'"Old Quick Size"',replace:'"New Quick Size"'}]}]}}
      }
      codexFailAttempts++
      if(codexFailAttempts===1){
        return {answer:'误改他人文件',data:{answer:'误改他人文件',changes:[{path:'packages/overlay/src/index.ts',edits:[{find:'"Old Quick Size"',replace:'"Conflict"'}]}]}}
      }
      assert.ok(o.prompt.includes('越界修改了未分配的文件'),'rework prompt must report out-of-bounds rejection')
      return {answer:'改回自己文件',data:{answer:'改回自己文件',changes:[{path:'packages/overlay/src/quickSize.ts',content:'export const QUICK_SIZE_STEP = 2\n'}]}}
    }
    // Recovery rework task receives failed round's preserved candidate changes.
    return {
      answer:'基于失败轮候选完成修正。',
      data:{
        answer:'基于失败轮候选完成修正。',
        changes:[
          {path:'packages/overlay/src/index.ts',edits:[{find:'"Old Quick Size"',replace:'"New Quick Size"'}]},
          {path:'packages/overlay/src/quickSize.ts',content:'export const QUICK_SIZE_STEP = 3\n'}
        ]
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  hub.link(id,repo)

  const tFail=hub.submit(id,{
    key:'fail-preserve',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'并行改两文件但复核持续打回',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}},
    parallelDev:{enabled:true,workers:[
      {agent:'antigravity',scope:'改 index',files:['packages/overlay/src/index.ts']},
      {agent:'codex',scope:'改 quickSize',files:['packages/overlay/src/quickSize.ts']}
    ]}
  })
  const failed=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tFail))
  assert.equal(failed.status,'failed')
  // Attempt 1 was blocked by out-of-bounds edit; attempts 2 & 3 had valid merged candidates rejected by reviewer and preserved in lastCandidate.
  assert.equal(failed.autonomous.sharedLedger[0].outcome,'failed-boundary')
  assert.ok(failed.autonomous.lastCandidate?.changes?.length===2,'failed task must retain last valid candidate changes for recovery')

  // Subsequent rework task referencing the failed task recovers its preserved candidate changes!
  failPhase=false
  const beforeRecover=calls.length
  const tRec=hub.submit(id,{
    key:'recover-from-fail',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    parent:tFail,text:'请按复核意见把步长改为 3 并保留其他改动',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  })
  const recovered=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tRec))
  assert.equal(recovered.status,'approval')
  const recDev=calls.slice(beforeRecover).find(c=>c.prompt.includes('【阶段：实现】'))
  assert.ok(recDev.prompt.includes('New Quick Size'),'recovery rework must receive preserved candidate diff from failed round')
  assert.ok(recDev.prompt.includes('packages/overlay/src/quickSize.ts'))
})

test('聊天工具栏手动多选插件、本次不用、默认恢复自动、白名单校验与引用去重',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-v09-plugins-'))
  const skills=join(root,'skills')
  const install=(name,body)=>{mkdirSync(join(skills,name),{recursive:true});writeFileSync(join(skills,name,'SKILL.md'),body)}
  install('codex-frontend-ui','---\ndescription: 前端视觉与交互规范\n---\nFRONTEND_UI_GUIDE_BODY\n')
  install('codex-page-testing','---\ndescription: 页面测试与回归\n---\nPAGE_TESTING_GUIDE_BODY\n')
  install('codex-debug','---\ndescription: 调试与报错排查\n---\nDEBUG_GUIDE_BODY\n')
  install('codex-product-launch-video','VIDEO_GUIDE_UNRELATED\n')
  install('codex-unlisted-outbound','UNAUTHORIZED_SKILL_FORBIDDEN\n')

  const calls=[]
  const hub=new Hub(join(root,'data'),async o=>{calls.push(o);return {answer:'已收到',session:crypto.randomUUID()}},{skills})
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  hub.updateSettings(id,{userMode:'vibe',autoPlugins:false})

  // Manual multi-select injects multiple whitelisted local skills into model prompt and task receipt even when project autoPlugins is off.
  const tManual=hub.submit(id,{
    key:'plug-manual',room:'group',mode:'chat',lead:'codex',
    text:'检查按钮样式和页面交互',
    pluginSelection:{mode:'manual',skills:['codex-frontend-ui','codex-page-testing']}
  })
  const doneManual=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tManual))
  assert.equal(doneManual.plugins.mode,'manual')
  assert.deepEqual(doneManual.plugins.skills.map(s=>({name:s.name,source:s.source})),[
    {name:'codex-frontend-ui',source:'selected'},
    {name:'codex-page-testing',source:'selected'}
  ])
  assert.ok(calls[0].prompt.includes('FRONTEND_UI_GUIDE_BODY'))
  assert.ok(calls[0].prompt.includes('PAGE_TESTING_GUIDE_BODY'))

  // Works in private DM too without affecting group chat.
  const beforeDm=calls.length
  const tDm=hub.submit(id,{
    key:'plug-dm',room:'codex',mode:'chat',lead:'codex',
    text:'帮我排查构建报错',
    pluginSelection:{mode:'manual',skills:['codex-debug','codex-frontend-ui']}
  })
  const doneDm=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tDm))
  assert.equal(doneDm.plugins.mode,'manual')
  assert.deepEqual(doneDm.plugins.skills.map(s=>s.name),['codex-debug','codex-frontend-ui'])
  assert.ok(calls[beforeDm].prompt.includes('DEBUG_GUIDE_BODY'))
  assert.ok(calls[beforeDm].prompt.includes('FRONTEND_UI_GUIDE_BODY'))

  // Manual toolbar selection deduplicates against already-referenced / Skill without repeating.
  const dedup=resolveAutoPlugins({
    project:hub.project(id),text:'检查交互与报错',mode:'chat',userMode:'developer',
    manualRefs:[{kind:'skill',name:'codex-frontend-ui',body:'MANUAL_REF_BODY'}],
    pluginSelection:{mode:'manual',skills:['codex-frontend-ui','codex-debug']},
    root,skills
  })
  assert.deepEqual(dedup.injectedRefs.map(r=>r.name),['codex-debug'])
  assert.deepEqual(dedup.summary.skills.map(s=>({name:s.name,source:s.source})),[
    {name:'codex-frontend-ui',source:'manual'},
    {name:'codex-debug',source:'selected'}
  ])

  // Explicit mode:'none' suppresses auto-matching even when project autoPlugins is enabled.
  hub.updateSettings(id,{autoPlugins:true})
  const beforeNone=calls.length
  const tNone=hub.submit(id,{
    key:'plug-none',room:'group',mode:'chat',lead:'codex',
    text:'调整页面标题的视觉样式，给按钮加上预览反馈',
    pluginSelection:{mode:'none',skills:[]}
  })
  const doneNone=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tNone))
  assert.equal(doneNone.plugins.mode,'none')
  assert.equal(doneNone.plugins.skills.length,0)
  assert.ok(!calls[beforeNone].prompt.includes('FRONTEND_UI_GUIDE_BODY'))

  // Next message omitting pluginSelection automatically restores default auto-matching.
  const beforeAuto=calls.length
  const tAuto=hub.submit(id,{
    key:'plug-auto-back',room:'group',mode:'chat',lead:'codex',
    text:'调整页面标题的视觉样式，给按钮加上预览反馈'
  })
  const doneAuto=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tAuto))
  assert.equal(doneAuto.plugins.mode,'auto')
  assert.deepEqual(doneAuto.plugins.skills.map(s=>({name:s.name,source:s.source})),[{name:'codex-frontend-ui',source:'auto'}])
  assert.ok(calls[beforeAuto].prompt.includes('FRONTEND_UI_GUIDE_BODY'))
  assert.ok(!calls[beforeAuto].prompt.includes('VIDEO_GUIDE_UNRELATED'))
  assert.ok(!calls[beforeAuto].prompt.includes('UNAUTHORIZED_SKILL_FORBIDDEN'))

  // Backend whitelist strictly rejects non-whitelisted or uninstalled skills.
  assert.throws(()=>hub.submit(id,{
    key:'plug-bad-wl',room:'group',mode:'chat',lead:'codex',text:'测试',
    pluginSelection:{mode:'manual',skills:['codex-unlisted-outbound']}
  }),/白名单/)
  assert.throws(()=>hub.submit(id,{
    key:'plug-missing',room:'group',mode:'chat',lead:'codex',text:'测试',
    pluginSelection:{mode:'manual',skills:['codex-code-review']}
  }),/未安装|无法读取/)

  // Private DM isolation + installedDetails exposed in pluginStatus.
  const ps=hub.get(id).pluginStatus
  assert.ok(ps.installedDetails.some(x=>x.name==='codex-frontend-ui'&&x.label==='前端视觉与交互'))
})
