import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {discoverTests,createSandbox,listSandboxFiles,rankSandboxFiles,runIsolatedTests,applyBatch} from '../autonomous.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function waitTask(getTask,ms=15000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const t=getTask()
    if(t&&!['queued','running'].includes(t.status))return t
    await sleep(25)
  }
  throw Error('等待自主开发任务超时')
}

const origMath='export const add = (a, b) => a - b;\n'
const origFormat="import {add} from './math.mjs'\nexport const format = (a, b) => 'sum=' + add(a, b)\n"
const origUntouched='export const keep = 42;\n'
const origTest=`import {test} from 'node:test'
import assert from 'node:assert/strict'
import {add} from '../src/math.mjs'
import {format} from '../src/format.mjs'
test('加法正确',()=>{assert.equal(add(2,3),5)})
test('格式化正确',()=>{assert.equal(format(2,3),'total: 5')})
`
const fixedUtil='export const sum = (a, b) => a + b;\n'
const fixedMath="import {sum} from './util.mjs'\nexport const add = (a, b) => sum(a, b)\n"
const fixedFormat="import {add} from './math.mjs'\nexport const format = (a, b) => 'total: ' + add(a, b)\n"

function makeRepo(t,runner){
  const root=mkdtempSync(join(tmpdir(),'hub-auto-'))
  const dir=join(root,'repo')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'src'),{recursive:true})
  mkdirSync(join(dir,'test'),{recursive:true})
  writeFileSync(join(dir,'package.json'),'{"type":"module"}\n')
  writeFileSync(join(dir,'src','math.mjs'),origMath)
  writeFileSync(join(dir,'src','format.mjs'),origFormat)
  writeFileSync(join(dir,'src','untouched.mjs'),origUntouched)
  writeFileSync(join(dir,'test','math.test.mjs'),origTest)
  let hub=new Hub(root,runner)
  const id=hub.list()[0].id
  hub.link(id,dir)
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const send=(opts={})=>hub.submit(id,{
    key:opts.key||crypto.randomUUID(),
    room:'group',
    mode:'autonomous',
    lead:opts.lead||'antigravity',
    peer:opts.peer||'cursor',
    text:opts.text||'修复 add 为加法并新增 src/util.mjs，让 format 输出 total: N',
    refs:opts.refs||[],
    parent:opts.parent||null,
    confirmTest:opts.confirmTest??true,
    testSuite:opts.testSuite??{runner:'node-test',files:['test/math.test.mjs']}
  })
  return {
    root,dir,id,send,
    get hub(){return hub},
    reopen(){hub.close();hub=new Hub(root,runner)},
    task:tid=>hub.get(id).tasks.find(x=>x.id===tid),
    read:rel=>readFileSync(join(dir,rel),'utf8')
  }
}

test('开发成员连接中断后由其他成员接手本阶段，保留已读文件和独立复核',async t=>{
  const calls=[]
  const x=makeRepo(t,async o=>{
    calls.push(o.agent)
    if(o.prompt.includes('【阶段：探索】'))return {answer:'已定位',data:{read:['src/math.mjs','src/format.mjs']}}
    if(o.agent==='antigravity')throw Error('成员连接中断')
    if(o.agent==='cursor')return {answer:'通过',data:{verdict:'approve'}}
    assert.match(o.prompt,/成员连接中断/)
    assert.match(o.prompt,/a - b/)
    return {answer:'已接手',data:{changes:[
      {path:'src/math.mjs',content:origMath.replace('a - b','a + b')},
      {path:'src/format.mjs',content:fixedFormat}
    ]}}
  })
  x.hub.availabilityFn=()=>({antigravity:true,claude:true,cursor:true,codex:false})
  const tid=x.send()
  const task=await waitTask(()=>x.task(tid))
  assert.equal(task.status,'approval',task.error)
  assert.deepEqual(calls,['antigravity','antigravity','claude','cursor'])
  assert.equal(task.autonomous.lastTest.pass,2)
  assert.equal(x.read('src/math.mjs'),origMath)
})

test('自主开发端到端：探索、多文件修改与新建、真实隔离测试、复核、重启审批写回与整批撤回',async t=>{
  const calls=[]
  const x=makeRepo(t,async o=>{
    calls.push(o)
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'先查看 math 与 format 源码',data:{answer:'先查看 math 与 format 源码',read:['src/math.mjs','src/format.mjs'],more:false}}
    }
    if(o.agent==='cursor'){
      assert.ok(o.prompt.includes('src/util.mjs'))
      assert.ok(o.prompt.includes('total: '))
      assert.ok(o.prompt.includes('通过 2 / 2'))
      return {answer:'差异清晰且全部测试通过',data:{answer:'差异清晰且全部测试通过',verdict:'approve'}}
    }
    assert.ok(o.prompt.includes('a - b'))
    assert.equal(o.engineering,true)
    return {
      answer:'拆分 util.mjs 并修正 add 与 format',
      data:{
        answer:'拆分 util.mjs 并修正 add 与 format',
        changes:[
          {path:'src/util.mjs',content:fixedUtil},
          {path:'src/math.mjs',content:fixedMath},
          {path:'src/format.mjs',content:fixedFormat}
        ]
      }
    }
  })
  assert.deepEqual(discoverTests(x.dir),['test/math.test.mjs'])
  const tid=x.send()
  const ready=await waitTask(()=>x.task(tid))
  assert.equal(ready.status,'approval')
  assert.equal(ready.autonomous.revisions,0)
  assert.equal(ready.autonomous.lastTest.ok,true)
  assert.equal(ready.autonomous.lastTest.pass,2)
  assert.equal(ready.autonomous.lastTest.tests,2)
  assert.equal(ready.autonomous.changes.length,3)
  assert.deepEqual(ready.autonomous.changes.map(c=>[c.path,c.op]),[
    ['src/util.mjs','create'],
    ['src/math.mjs','modify'],
    ['src/format.mjs','modify']
  ])
  assert.equal(x.read('src/math.mjs'),origMath)
  assert.equal(x.read('src/format.mjs'),origFormat)
  assert.equal(existsSync(join(x.dir,'src','util.mjs')),false)
  x.reopen()
  assert.equal(x.task(tid).status,'approval')
  x.hub.decide(x.id,tid,'approve')
  assert.equal(x.read('src/math.mjs'),fixedMath)
  assert.equal(x.read('src/format.mjs'),fixedFormat)
  assert.equal(x.read('src/util.mjs'),fixedUtil)
  assert.equal(x.read('src/untouched.mjs'),origUntouched)
  assert.equal(x.hub.get(x.id).versions.length,1)
  assert.ok(x.task(tid).autonomous.written)
  assert.throws(()=>x.hub.decide(x.id,tid,'approve'))
  x.reopen()
  x.hub.undo(x.id,tid)
  assert.equal(x.read('src/math.mjs'),origMath)
  assert.equal(x.read('src/format.mjs'),origFormat)
  assert.equal(existsSync(join(x.dir,'src','util.mjs')),false)
  assert.equal(x.read('src/untouched.mjs'),origUntouched)
  assert.ok(x.task(tid).autonomous.undone)
  assert.throws(()=>x.hub.undo(x.id,tid))
})

test('真实测试失败回喂日志并自动返工最多2次；超限、篡改基准测试、空跑与混合空跑均禁止复核或通过',async t=>{
  let leadImpl=0,peerCalls=0,sawFailLog=false,sawPrevDiffOnFail=false,sawPeerFeedback=false,sawPrevDiffOnReject=false
  const x=makeRepo(t,async o=>{
    if(o.prompt.includes('根据本轮失败证据')){
      assert.equal(o.agent,'codex')
      assert.match(o.prompt,/a \+ b \+ 1/)
      return {answer:'检查加法多出的常量和 total 格式'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'读取源码',data:{answer:'读取源码',read:['src/math.mjs','src/format.mjs']}}
    }
    if(o.agent==='cursor'){
      peerCalls++
      return peerCalls===1
        ?{answer:'请给 util.mjs 加一句导出注释',data:{answer:'请给 util.mjs 加一句导出注释',verdict:'reject'}}
        :{answer:'修订完整',data:{answer:'修订完整',verdict:'approve'}}
    }
    leadImpl++
    if(leadImpl===1){
      return {answer:'首次尝试',data:{answer:'首次尝试',changes:[{path:'src/math.mjs',content:'export const add = (a, b) => a + b + 1;\n'}]}}
    }
    if(leadImpl===2){
      sawFailLog=/AssertionError|not ok|测试未通过/.test(o.prompt)&&o.prompt.includes('检查加法多出的常量')
      sawPrevDiffOnFail=o.prompt.includes('上一版实际候选差异')&&o.prompt.includes('a + b + 1')
      return {answer:'修复加法和格式',data:{answer:'修复加法和格式',changes:[
        {path:'src/util.mjs',content:fixedUtil},
        {path:'src/math.mjs',content:fixedMath},
        {path:'src/format.mjs',content:fixedFormat}
      ]}}
    }
    sawPeerFeedback=o.prompt.includes('请给 util.mjs 加一句导出注释')
    sawPrevDiffOnReject=o.prompt.includes('上一版实际候选差异')&&o.prompt.includes('export const sum')
    return {answer:'补充注释并定稿',data:{answer:'补充注释并定稿',changes:[
      {path:'src/util.mjs',content:'// sum helper\n'+fixedUtil},
      {path:'src/math.mjs',content:fixedMath},
      {path:'src/format.mjs',content:fixedFormat}
    ]}}
  })
  x.hub.availabilityFn=()=>({antigravity:true,cursor:true,codex:true,claude:true})
  const tPass=x.send({key:'rework-ok'})
  const res=await waitTask(()=>x.task(tPass))
  assert.equal(res.status,'approval')
  assert.equal(res.autonomous.revisions,2)
  assert.equal(sawFailLog,true)
  assert.equal(sawPrevDiffOnFail,true)
  assert.equal(sawPeerFeedback,true)
  assert.equal(sawPrevDiffOnReject,true)
  x.hub.decide(x.id,tPass,'reject')
  assert.equal(x.read('src/math.mjs'),origMath)

  // Reject attempts to alter baseline tests and fail after exceeding 2 reworks.
  let tamperCount=0
  const x2=makeRepo(t,async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'探索',data:{answer:'探索',read:['src/math.mjs']}}
    tamperCount++
    return {answer:'试图改测试',data:{answer:'试图改测试',changes:[{path:'test/math.test.mjs',content:'import {test} from "node:test"\ntest("fake",()=>{})\n'}]}}
  })
  const tTamper=x2.send({key:'tamper'})
  const resTamper=await waitTask(()=>x2.task(tTamper))
  assert.equal(resTamper.status,'failed')
  assert.equal(tamperCount,3)
  assert.equal(resTamper.autonomous.changes,null)
  assert.match(resTamper.error,/基准测试/)
  assert.throws(()=>x2.hub.decide(x2.id,tTamper,'approve'))
  assert.equal(x2.read('test/math.test.mjs'),origTest)

  // Empty test files (alone or mixed with real tests) must fail before peer review.
  let peerCalledOnEmpty=false
  const x3=makeRepo(t,async o=>{
    if(o.agent==='cursor'){peerCalledOnEmpty=true;return {answer:'不应进入复核',data:{answer:'不应进入复核',verdict:'approve'}}}
    if(o.prompt.includes('【阶段：探索】'))return {answer:'探索',data:{answer:'探索',read:['src/math.mjs','src/format.mjs']}}
    return {answer:'改文件',data:{answer:'改文件',changes:[
      {path:'src/util.mjs',content:fixedUtil},
      {path:'src/math.mjs',content:fixedMath},
      {path:'src/format.mjs',content:fixedFormat}
    ]}}
  })
  writeFileSync(join(x3.dir,'test','empty.test.mjs'),'export const noop = 1;\n')
  const tEmpty=x3.send({key:'zero-cases',testSuite:{runner:'node-test',files:['test/empty.test.mjs']}})
  const resEmpty=await waitTask(()=>x3.task(tEmpty))
  assert.equal(resEmpty.status,'failed')
  assert.equal(resEmpty.autonomous.changes,null)
  assert.equal(peerCalledOnEmpty,false)
  assert.match(resEmpty.error,/测试用例/)

  // Mixed real + empty test files must also reject the empty file without invoking peer review.
  const tMixed=x3.send({key:'mixed-empty',testSuite:{runner:'node-test',files:['test/math.test.mjs','test/empty.test.mjs']}})
  const resMixed=await waitTask(()=>x3.task(tMixed))
  assert.equal(resMixed.status,'failed')
  assert.equal(resMixed.autonomous.changes,null)
  assert.equal(peerCalledOnEmpty,false)
  assert.match(resMixed.error,/empty\.test\.mjs/)
})

test('受限权限运行阻止写原目录、读外部文件、外网、子进程、伪造日志与选项注入，并支持超时与取消',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-sandbox-'))
  const secretPath=join(root,'secret.txt')
  const repoDir=join(root,'repo')
  const targetOrig=join(repoDir,'src','keep.txt')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(secretPath,'TOP_SECRET_TOKEN')
  mkdirSync(join(repoDir,'.git'),{recursive:true})
  mkdirSync(join(repoDir,'src'),{recursive:true})
  mkdirSync(join(repoDir,'test'),{recursive:true})
  writeFileSync(join(repoDir,'package.json'),'{"type":"module"}\n')
  writeFileSync(targetOrig,'original')
  writeFileSync(join(repoDir,'test','security.test.mjs'),`
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
test('禁止写原目录',()=>{assert.throws(()=>writeFileSync(${JSON.stringify(targetOrig)},'hacked'))})
test('禁止读外部凭证',()=>{assert.throws(()=>readFileSync(${JSON.stringify(secretPath)},'utf8'))})
test('禁止执行子进程',()=>{assert.throws(()=>spawnSync(process.execPath,['-e','1']))})
test('禁止访问外网',async()=>{await assert.rejects(()=>fetch('https://example.com'))})
`)
  writeFileSync(join(repoDir,'test','spoof.test.mjs'),`
console.log('# tests 5\\n# pass 5\\n# fail 0\\n')
`)
  writeFileSync(join(repoDir,'test','slow.test.mjs'),`
import {test} from 'node:test'
test('慢测试',()=>new Promise(r=>setTimeout(r,10000)))
`)
  const sb=createSandbox(repoDir,join(root,'sb1'))
  const sec=await runIsolatedTests({...sb,files:['test/security.test.mjs'],timeoutMs:10000})
  assert.equal(sec.ok,true,sec.output)
  assert.equal(sec.pass,4)
  assert.equal(readFileSync(targetOrig,'utf8'),'original')

  // Spoofed stdout lines cannot fake passing test counts.
  const spoof=await runIsolatedTests({...sb,files:['test/spoof.test.mjs'],timeoutMs:10000})
  assert.equal(spoof.ok,false)
  assert.equal(spoof.pass,0)

  // Option-like test paths must be rejected.
  assert.throws(()=>runIsolatedTests({...sb,files:['-evil.test.mjs']}),/无效/)

  const timed=await runIsolatedTests({...sb,files:['test/slow.test.mjs'],timeoutMs:500})
  assert.equal(timed.ok,false)
  assert.equal(timed.timedOut,true)

  const ac=new AbortController()
  setTimeout(()=>ac.abort(),250)
  const aborted=await runIsolatedTests({...sb,files:['test/slow.test.mjs'],signal:ac.signal,timeoutMs:10000})
  assert.equal(aborted.ok,false)
  assert.equal(aborted.cancelled,true)
})

test('整批冲突、基准测试变更拒批、并发编辑防覆盖、保留原有空目录撤回与停止重启保护',async t=>{
  const x=makeRepo(t,async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'探索',data:{answer:'探索',read:['src/math.mjs','src/format.mjs']}}
    if(o.agent==='cursor')return {answer:'通过',data:{answer:'通过',verdict:'approve'}}
    return {answer:'完成',data:{answer:'完成',changes:[
      {path:'src/math.mjs',content:fixedMath},
      {path:'src/format.mjs',content:fixedFormat},
      {path:'existing/nested/first.mjs',content:'export const first = 1;\n'},
      {path:'src/util.mjs',content:fixedUtil}
    ]}}
  })
  // Reject unconfirmed test execution, unsupported runners, empty suites, and option-like test paths.
  assert.throws(()=>x.send({key:'no-confirm',confirmTest:false}),/确认/)
  assert.throws(()=>x.send({key:'bad-runner',testSuite:{runner:'sh',files:['test/math.test.mjs']}}),/node --test/)
  assert.throws(()=>x.send({key:'no-files',testSuite:{runner:'node-test',files:[]}}),/测试文件/)
  writeFileSync(join(x.dir,'-opt.test.mjs'),'export const x = 1;\n')
  assert.throws(()=>x.send({key:'opt-file',testSuite:{runner:'node-test',files:['-opt.test.mjs']}}),/基准测试文件/)
  rmSync(join(x.dir,'-opt.test.mjs'))

  // Pre-existing empty directory must be preserved when undoing existing/nested/first.mjs.
  mkdirSync(join(x.dir,'existing'),{recursive:true})

  const tid=x.send({key:'batch-conflict'})
  await waitTask(()=>x.task(tid))
  const ws=x.task(tid).workspace

  // Modifying a baseline test before approval must block the entire batch.
  writeFileSync(join(x.dir,'test','math.test.mjs'),origTest+'\n// changed\n')
  assert.throws(()=>x.hub.decide(x.id,tid,'approve'),/基准测试文件已变化/)
  assert.equal(x.read('src/math.mjs'),origMath)
  writeFileSync(join(x.dir,'test','math.test.mjs'),origTest)

  // Existing destination file conflict aborts the whole batch without partial writes.
  writeFileSync(join(x.dir,'src','util.mjs'),'preexisting')
  assert.throws(()=>x.hub.decide(x.id,tid,'approve'),/已存在/)
  assert.equal(x.read('src/math.mjs'),origMath)
  assert.equal(x.read('src/format.mjs'),origFormat)
  rmSync(join(x.dir,'src','util.mjs'))

  // Mid-batch exception rolls back previously written files and newly created directories.
  const snapshot=x.task(tid).autonomous.changes
  let writes=0
  assert.throws(()=>applyBatch(x.root,x.hub.project(x.id),ws,snapshot,x.task(tid).autonomous.baselineTests,{
    beforeApply(){if(++writes===4)throw Error('模拟磁盘写入失败')}
  }),/模拟磁盘写入失败/)
  assert.equal(x.read('src/math.mjs'),origMath)
  assert.equal(x.read('src/format.mjs'),origFormat)
  assert.equal(existsSync(join(x.dir,'src','util.mjs')),false)
  assert.equal(existsSync(join(x.dir,'existing','nested')),false)
  assert.equal(existsSync(join(x.dir,'existing')),true)

  // Reject protected docs and path traversal.
  assert.throws(()=>applyBatch(x.root,x.hub.project(x.id),ws,[{path:'AGENTS.md',op:'create',before:null,after:'# x\n'}],['test/math.test.mjs']),/普通源文件/)
  assert.throws(()=>applyBatch(x.root,x.hub.project(x.id),ws,[{path:'../escape.mjs',op:'create',before:null,after:'1\n'}],['test/math.test.mjs']),/普通源文件/)

  // Approve, restart, and undo: remove only existing/nested while keeping pre-existing empty existing/.
  x.hub.decide(x.id,tid,'approve')
  assert.deepEqual(x.task(tid).autonomous.createdDirs,['existing/nested'])
  assert.equal(existsSync(join(x.dir,'existing','nested','first.mjs')),true)
  x.reopen()
  x.hub.undo(x.id,tid)
  assert.equal(existsSync(join(x.dir,'existing','nested','first.mjs')),false)
  assert.equal(existsSync(join(x.dir,'existing','nested')),false)
  assert.equal(existsSync(join(x.dir,'existing')),true)
  assert.equal(x.read('src/math.mjs'),origMath)

  // Re-run and verify external edit to one file blocks whole-batch undo without partial revert.
  const tid2=x.send({key:'undo-conflict'})
  await waitTask(()=>x.task(tid2))
  x.hub.decide(x.id,tid2,'approve')
  writeFileSync(join(x.dir,'src','format.mjs'),'externally edited')
  assert.throws(()=>x.hub.undo(x.id,tid2),/变化/)
  assert.equal(x.read('src/math.mjs'),fixedMath)
  assert.equal(x.read('src/util.mjs'),fixedUtil)

  // Rework must stay anchored to the initial snapshot so concurrent workspace edits are never overwritten.
  let reworkTurns=0
  const xConc=makeRepo(t,async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'探索',data:{answer:'探索',read:['src/math.mjs','src/format.mjs']}}
    if(o.agent==='cursor')return {answer:'通过',data:{answer:'通过',verdict:'approve'}}
    reworkTurns++
    if(reworkTurns===1){
      // Simulate user editing src/math.mjs concurrently in the live workspace during attempt 1.
      writeFileSync(join(xConc.dir,'src','math.mjs'),'// concurrent edit\n'+origMath)
      return {answer:'首次出错',data:{answer:'首次出错',changes:[{path:'src/math.mjs',content:'export const add = (a, b) => a + b + 9;\n'}]}}
    }
    return {answer:'修正',data:{answer:'修正',changes:[
      {path:'src/util.mjs',content:fixedUtil},
      {path:'src/math.mjs',content:fixedMath},
      {path:'src/format.mjs',content:fixedFormat}
    ]}}
  })
  const tConc=xConc.send({key:'concurrent-rework'})
  const resConc=await waitTask(()=>xConc.task(tConc))
  assert.equal(resConc.status,'approval')
  assert.throws(()=>xConc.hub.decide(xConc.id,tConc,'approve'),/变化/)
  assert.equal(xConc.read('src/math.mjs'),'// concurrent edit\n'+origMath)

  // Stop and restart never write to the workspace.
  const pending=[]
  const xStop=makeRepo(t,o=>new Promise(resolve=>pending.push({o,resolve})))
  const s1=xStop.send({key:'stop-mid'})
  xStop.hub.stop(xStop.id,s1)
  pending[0].resolve({answer:'迟到',data:{answer:'迟到',read:['src/math.mjs']}})
  await sleep(40)
  assert.equal(xStop.task(s1).status,'stopped')
  assert.equal(xStop.read('src/math.mjs'),origMath)

  const s2=xStop.send({key:'restart-mid'})
  xStop.reopen()
  assert.equal(xStop.task(s2).status,'interrupted')
  assert.equal(xStop.read('src/math.mjs'),origMath)
})

test('受限权限结构化报告器：单用例通过、全跳过失败、空文件失败、1正常+1空混合失败且抗无换行噪声',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-rep-'))
  const repoDir=join(root,'repo')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(repoDir,'.git'),{recursive:true})
  mkdirSync(join(repoDir,'test'),{recursive:true})
  writeFileSync(join(repoDir,'package.json'),'{"type":"module"}\n')
  writeFileSync(join(repoDir,'test','one.test.mjs'),`
import {test} from 'node:test'
import assert from 'node:assert/strict'
test('single passing case',()=>{process.stderr.write('x'.repeat(12000));assert.equal(1+1,2)})
`)
  writeFileSync(join(repoDir,'test','skip.test.mjs'),`
import {test} from 'node:test'
test.skip('all skipped case',()=>{})
`)
  writeFileSync(join(repoDir,'test','empty.test.mjs'),'export const onlyExport = 1;\n')
  const sb=createSandbox(repoDir,join(root,'sb'))

  const one=await runIsolatedTests({...sb,files:['test/one.test.mjs'],timeoutMs:10000})
  assert.equal(one.ok,true,one.summary+'\n'+one.output)
  assert.equal(one.pass,1)
  assert.equal(one.tests,1)

  const skipped=await runIsolatedTests({...sb,files:['test/skip.test.mjs'],timeoutMs:10000})
  assert.equal(skipped.ok,false)
  assert.equal(skipped.pass,0)
  assert.equal(skipped.skipped,1)

  const empty=await runIsolatedTests({...sb,files:['test/empty.test.mjs'],timeoutMs:10000})
  assert.equal(empty.ok,false)
  assert.equal(empty.pass,0)
  assert.equal(empty.tests,0)

  const mixed=await runIsolatedTests({...sb,files:['test/one.test.mjs','test/empty.test.mjs'],timeoutMs:10000})
  assert.equal(mixed.ok,false)
  assert.match(mixed.summary,/empty\.test\.mjs/)
})

test('超过400文件工程通过受限本地相关性检索在前400列表定位目标并完成自主开发',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-rank-'))
  const dir=join(root,'repo')
  let hub
  t.after(()=>{hub?.close();rmSync(root,{recursive:true,force:true})})
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'src'),{recursive:true})
  mkdirSync(join(dir,'test'),{recursive:true})
  writeFileSync(join(dir,'package.json'),'{"type":"module"}\n')
  // Create 450 root files that sort lexicographically ahead of src/lateModule.mjs.
  for(let i=1;i<=450;i++){
    writeFileSync(join(dir,'a'+String(i).padStart(3,'0')+'.mjs'),'export const v = '+i+';\n')
  }
  const beforeLate="export function showBoundaryNote(){ return 'old note' }\n"
  const afterLate="export function showBoundaryNote(){ return 'updated note' }\n"
  writeFileSync(join(dir,'src','lateModule.mjs'),beforeLate)
  writeFileSync(join(dir,'src','otherFeature.mjs'),'export const computeQuotaWindow = () => 10;\n')
  writeFileSync(join(dir,'test','late.test.mjs'),`
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {showBoundaryNote} from '../src/lateModule.mjs'
test('边界说明已更新',()=>{assert.equal(showBoundaryNote(),'updated note')})
`)
  // Verify ranker generalizes across arbitrary identifiers without exposing extra file bodies.
  const all=listSandboxFiles(dir)
  assert.ok(all.length>450)
  const r1=rankSandboxFiles(dir,all,'调整 showBoundaryNote 说明',[],['test/late.test.mjs'],400)
  assert.equal(r1.files.length,400)
  assert.ok(r1.files.includes('src/lateModule.mjs'))
  assert.ok(r1.matched.includes('src/lateModule.mjs'))
  const r2=rankSandboxFiles(dir,all,'检查配额窗口',[{kind:'document',name:'notes.md',body:'refer to computeQuotaWindow'}],[],400)
  assert.ok(r2.files.includes('src/otherFeature.mjs'))

  let sawTargetInList=false,leakedBodyInExplore=false
  hub=new Hub(root,async o=>{
    if(o.prompt.includes('【阶段：探索】')){
      sawTargetInList=o.prompt.includes('src/lateModule.mjs')
      leakedBodyInExplore=o.prompt.includes('old note')
      return {answer:'定位到 src/lateModule.mjs',data:{answer:'定位到 src/lateModule.mjs',read:['src/lateModule.mjs'],more:false}}
    }
    if(o.agent==='cursor')return {answer:'测试通过',data:{answer:'测试通过',verdict:'approve'}}
    return {answer:'更新说明',data:{answer:'更新说明',changes:[{path:'src/lateModule.mjs',content:afterLate}]}}
  })
  const id=hub.list()[0].id
  hub.link(id,dir)
  const tid=hub.submit(id,{
    key:'late-rank',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'调整 showBoundaryNote 说明',confirmTest:true,
    testSuite:{runner:'node-test',files:['test/late.test.mjs']}
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(sawTargetInList,true)
  assert.equal(leakedBodyInExplore,false)
  assert.equal(ready.status,'approval')
  assert.equal(ready.autonomous.lastTest.ok,true)
  hub.decide(id,tid,'approve')
  assert.equal(readFileSync(join(dir,'src','lateModule.mjs'),'utf8'),afterLate)
})
