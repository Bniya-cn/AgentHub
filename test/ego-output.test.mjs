import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  buildEgoFinishScript,
  buildEgoScript,
  parseEgoOutput,
  runPageVerification
} from '../ego.mjs'

const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor
const FAKE_PNG=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(32)])

function createTempEnv(t){
  const base=mkdtempSync(join(tmpdir(),'agh-ego-output-'))
  const root=join(base,'data')
  const repoDir=mkdtempSync(join(base,'repo-'))
  writeFileSync(join(repoDir,'package.json'),JSON.stringify({name:'ego-test',version:'1.0.0',scripts:{}}))
  t.after(()=>{rmSync(base,{recursive:true,force:true})})
  return {root,repoDir}
}

function makePreviewManager(repoDir){
  let stopCount=0
  return {
    get stopCount(){return stopCount},
    async start(){return {status:'running',url:'http://127.0.0.1:4173/'}},
    stop(){stopCount++},
    stopAll(){stopCount++},
    workDirOf(){return repoDir}
  }
}

function writeShotsFromScript(script){
  const m=script.match(/^const cfg=(\{.*\});/m)
  assert.ok(m,'script should declare cfg on first line')
  const cfg=JSON.parse(m[1])
  for(const file of Object.values(cfg.shots||{})){
    writeFileSync(file,FAKE_PNG)
  }
}

test('parseEgoOutput parses stderr markers when stdout is empty and handles extra whitespace',()=>{
  const payload={
    taskId:13,
    ok:true,
    preset:'vct-quick-size',
    title:'VCT Demo',
    observed:{initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:28,expectedStep:2},
    checks:[{label:'字号轨迹校验',ok:true}],
    error:''
  }
  const stderr=[
    '  [ego] connected to browser  ',
    '\t  __AGH_EGO_TASK__   13  \r',
    '',
    '   __AGH_EGO__   '+JSON.stringify(payload)+'   \r'
  ].join('\n')

  const fromObj=parseEgoOutput({stdout:'',stderr})
  assert.equal(fromObj.taskId,13)
  assert.deepEqual(fromObj.parsed,payload)

  const fromArgs=parseEgoOutput('   \r\n  ',stderr)
  assert.equal(fromArgs.taskId,13)
  assert.deepEqual(fromArgs.parsed,payload)

  const splitStreams=parseEgoOutput('  __AGH_EGO_TASK__13','  __AGH_EGO__ '+JSON.stringify(payload))
  assert.equal(splitStreams.taskId,13)
  assert.deepEqual(splitStreams.parsed,payload)
})

test('parseEgoOutput strictly rejects spoofed or malformed markers and preserves valid matches',()=>{
  const badOutput=[
    'console.log("__AGH_EGO_TASK__"+13)',
    'info: __AGH_EGO_TASK__99',
    '__AGH_EGO_TASK__0',
    '__AGH_EGO_TASK__-5',
    '__AGH_EGO_TASK__13.5',
    '__AGH_EGO_TASK__013',
    '__AGH_EGO_TASK__13 extra',
    'Error: __AGH_EGO__{"ok":true}',
    '__AGH_EGO__null',
    '__AGH_EGO__true',
    '__AGH_EGO__123',
    '__AGH_EGO__[]',
    '__AGH_EGO__{}',
    '__AGH_EGO__{"ok":"true"}',
    '__AGH_EGO__{"ok":true,"observed":[]}',
    '__AGH_EGO__{"ok":true,"checks":"bad"}',
    '__AGH_EGO__{"ok":true} trailing',
    '__AGH_EGO__{invalid'
  ].join('\n')

  const rejected=parseEgoOutput({stdout:'',stderr:badOutput})
  assert.equal(rejected.taskId,0)
  assert.equal(rejected.parsed,null)

  const validThenGarbage=[
    '__AGH_EGO_TASK__13',
    '__AGH_EGO__{"taskId":13,"ok":true,"observed":{"initial":28},"checks":[]}',
    '__AGH_EGO__null',
    '__AGH_EGO__{broken',
    '__AGH_EGO_TASK__0'
  ].join('\n')
  const kept=parseEgoOutput({stdout:'',stderr:validThenGarbage})
  assert.equal(kept.taskId,13)
  assert.equal(kept.parsed?.ok,true)

  const fromSpaceId=parseEgoOutput({stdout:'',stderr:'__AGH_EGO__{"spaceId":21,"ok":false,"error":"boom"}'})
  assert.equal(fromSpaceId.taskId,21)
  assert.equal(fromSpaceId.parsed?.error,'boom')
})

test('buildEgoScript and buildEgoFinishScript use task.spaceId and finish in a separate script',async()=>{
  const script=buildEgoScript({
    url:'http://127.0.0.1:4173/',
    preset:'vct-quick-size',
    expectedStep:2,
    taskName:'vct-check',
    shots:{up:'/tmp/up.png',reset:'/tmp/reset.png'}
  })
  assert.ok(script.includes('task.spaceId'))
  assert.ok(!script.includes('task.finish('),'main verification script must not call task.finish')

  const logs=[]
  let finishCalled=false
  let evalIndex=0
  const evalReplies=[
    {found:true,initial:28,title:'VCT'},
    {afterUp1:30,afterUp2:32},
    {afterDown:30,afterReset:28}
  ]
  const fakeTaskSpace=async()=>({
    spaceId:13,
    async finish(){finishCalled=true},
    page(){
      return {
        async goto(){},
        async waitForSelector(){},
        async click(){},
        async evaluate(){return evalReplies[evalIndex++]},
        async screenshot(){}
      }
    }
  })
  await new AsyncFunction('taskSpace','console',script)(
    fakeTaskSpace,
    {log:(...a)=>logs.push(a.join(' '))}
  )
  assert.equal(finishCalled,false)
  const out=parseEgoOutput({stdout:'',stderr:logs.join('\n')})
  assert.equal(out.taskId,13)
  assert.equal(out.parsed?.ok,true)
  assert.deepEqual(out.parsed?.observed,{
    initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:28,expectedStep:2
  })

  const finishScript=buildEgoFinishScript(13)
  assert.ok(finishScript.includes('taskSpace(13)'))
  assert.ok(finishScript.includes('task.finish({keep:[]})'))
  assert.ok(finishScript.includes('task.spaceId'))
  const finishCalls=[]
  const finishLogs=[]
  await new AsyncFunction('taskSpace','console',finishScript)(
    async id=>({spaceId:id,async finish(opts){finishCalls.push({id,opts})}}),
    {log:(...a)=>finishLogs.push(a.join(' '))}
  )
  assert.deepEqual(finishCalls,[{id:13,opts:{keep:[]}}])
  assert.deepEqual(finishLogs,['finished:13'])

  for(const bad of [0,-1,1.5,NaN,'abc',true,null]){
    assert.throws(()=>buildEgoFinishScript(bad))
  }

  const basicScript=buildEgoScript({
    url:'http://127.0.0.1:4173/',
    preset:'basic',
    taskName:'basic-check',
    shots:{page:'/tmp/page.png'}
  })
  assert.ok(basicScript.includes('task.spaceId'))
  assert.ok(!basicScript.includes('task.finish('))
})

test('runPageVerification succeeds from stderr output and runs task.finish({keep:[]}) last',async t=>{
  const {root,repoDir}=createTempEnv(t)
  const pm=makePreviewManager(repoDir)
  const calls=[]
  const payload={
    taskId:13,
    ok:true,
    preset:'vct-quick-size',
    title:'VCT',
    observed:{initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:28,expectedStep:2},
    checks:[{label:'增加一次字号（期望 30px，实测 30px）',ok:true}],
    error:''
  }

  const res=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t1',
    repoDir,
    targets:['react'],
    preset:'vct-quick-size',
    expectedStep:2,
    previewManager:pm,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      calls.push(call)
      if(call.cleanup){
        return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      }
      writeShotsFromScript(call.script)
      return {
        code:0,
        durationMs:40,
        cancelled:false,
        timedOut:false,
        stdout:'',
        stderr:'  __AGH_EGO_TASK__13  \n  __AGH_EGO__ '+JSON.stringify(payload)+' \n'
      }
    }
  })

  assert.equal(res.ok,true)
  assert.ok(res.summary.includes('28→30→32→30→28'))
  assert.equal(res.results.length,1)
  assert.equal(res.results[0].ok,true)
  assert.equal(res.results[0].screenshots.length,2)
  assert.equal(calls.length,2)
  assert.equal(Boolean(calls[0].cleanup),false)
  assert.equal(calls[1].cleanup,true)
  assert.equal(calls[1].signal,null)
  assert.ok(calls[1].script.includes('taskSpace(13)'))
  assert.ok(calls[1].script.includes('task.finish({keep:[]})'))
})

test('runPageVerification preserves real observed failure reason without screenshot overwrite',async t=>{
  const {root,repoDir}=createTempEnv(t)
  const pm=makePreviewManager(repoDir)
  const calls=[]
  const observedError='实测字号轨迹 28→29→30→29→28，与期望步长 2（28→30→32→30→28）不一致。'
  const payload={
    taskId:13,
    ok:false,
    preset:'vct-quick-size',
    observed:{initial:28,afterUp1:29,afterUp2:30,afterDown:29,afterReset:28,expectedStep:2},
    checks:[{label:'增加一次字号（期望 30px，实测 29px）',ok:false}],
    error:observedError
  }

  const res=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t-fail',
    repoDir,
    targets:['react'],
    preset:'vct-quick-size',
    expectedStep:2,
    previewManager:pm,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      calls.push(call)
      if(call.cleanup){
        return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      }
      return {
        code:0,
        durationMs:30,
        cancelled:false,
        timedOut:false,
        stdout:'',
        stderr:'__AGH_EGO_TASK__13\n__AGH_EGO__'+JSON.stringify(payload)+'\n'
      }
    }
  })

  assert.equal(res.ok,false)
  assert.equal(res.results[0].error,observedError)
  assert.deepEqual(res.results[0].observed,payload.observed)
  assert.equal(calls.length,2)
  assert.equal(calls[1].cleanup,true)
  assert.equal(calls[1].signal,null)
})

test('runPageVerification preserves diagnostic stderr reason on unparseable output and cleans up task',async t=>{
  const {root,repoDir}=createTempEnv(t)
  const pm=makePreviewManager(repoDir)
  const calls=[]

  const res=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t-unparseable',
    repoDir,
    targets:['react'],
    preset:'basic',
    previewManager:pm,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      calls.push(call)
      if(call.cleanup){
        return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      }
      return {
        code:1,
        durationMs:20,
        cancelled:false,
        timedOut:false,
        stdout:'',
        stderr:'__AGH_EGO_TASK__13\nError: Target page crashed\n    at Page.goto (ego.js:12:3)\n'
      }
    }
  })

  assert.equal(res.ok,false)
  assert.ok(res.results[0].error.includes('exitCode=1'))
  assert.ok(res.results[0].error.includes('Error: Target page crashed'))
  assert.equal(calls.length,2)
  assert.equal(calls[1].cleanup,true)
  assert.equal(calls[1].signal,null)
})

test('runPageVerification cleans up TaskSpace on cancellation without passing the aborted signal',async t=>{
  const {root,repoDir}=createTempEnv(t)
  const pm=makePreviewManager(repoDir)
  const ac=new AbortController()
  const calls=[]

  const res=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t-cancel',
    repoDir,
    targets:['react'],
    preset:'vct-quick-size',
    previewManager:pm,
    signal:ac.signal,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      calls.push(call)
      if(call.cleanup){
        assert.equal(call.signal,null)
        return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      }
      ac.abort()
      return {
        code:-1,
        durationMs:15,
        cancelled:true,
        timedOut:false,
        stdout:'',
        stderr:'  __AGH_EGO_TASK__13  \n'
      }
    }
  })

  assert.equal(ac.signal.aborted,true)
  assert.equal(res.ok,false)
  assert.equal(res.results[0].error,'页面验收已取消')
  assert.equal(calls.length,2)
  assert.equal(calls[0].signal,ac.signal)
  assert.equal(calls[1].cleanup,true)
  assert.equal(calls[1].signal,null)
  assert.ok(calls[1].script.includes('taskSpace(13)'))
  assert.ok(calls[1].script.includes('task.finish({keep:[]})'))
})

test('runPageVerification reports missing PNG only when parsed.ok is true and reports non-zero exit reason',async t=>{
  const {root,repoDir}=createTempEnv(t)
  const pm=makePreviewManager(repoDir)
  const okPayload={taskId:13,ok:true,preset:'basic',observed:{textLength:42},checks:[],error:''}

  const noShotRes=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t-noshot',
    repoDir,
    targets:['react'],
    preset:'basic',
    previewManager:pm,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      if(call.cleanup)return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      return {
        code:0,
        durationMs:10,
        cancelled:false,
        timedOut:false,
        stdout:'',
        stderr:'__AGH_EGO_TASK__13\n__AGH_EGO__'+JSON.stringify(okPayload)+'\n'
      }
    }
  })
  assert.equal(noShotRes.ok,false)
  assert.equal(noShotRes.results[0].error,'未生成有效的本地 PNG 验收截图，不能标为通过')

  const badExitRes=await runPageVerification({
    root,
    projectId:'p1',
    taskId:'t-badexit',
    repoDir,
    targets:['react'],
    preset:'basic',
    previewManager:pm,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async call=>{
      if(call.cleanup)return {code:0,durationMs:5,cancelled:false,timedOut:false,stdout:'',stderr:'finished:13\n'}
      writeShotsFromScript(call.script)
      return {
        code:2,
        durationMs:10,
        cancelled:false,
        timedOut:false,
        stdout:'',
        stderr:'__AGH_EGO_TASK__13\n__AGH_EGO__'+JSON.stringify(okPayload)+'\nFatal teardown error\n'
      }
    }
  })
  assert.equal(badExitRes.ok,false)
  assert.ok(badExitRes.results[0].error.includes('exitCode=2'))
  assert.ok(badExitRes.results[0].error.includes('Fatal teardown error'))
})
