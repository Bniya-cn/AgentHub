import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {Worker} from 'node:worker_threads'
import {createApp} from '../server.mjs'
import {Hub} from '../hub.mjs'

// W5 performance budget test (F17).

const WINDOW_MS=2600
const WINDOWS=3
const BUDGET=0.10

function historyTask(i){
  const run=(agent,role)=>({
    id:`run-${i}-${agent}`,agent,role,status:'done',start:1000+i,end:2000+i,
    thinking:'Reviewing the current implementation before answering. '.repeat(200),
    answer:('第 '+i+' 个任务的交付内容，包含说明与结论。').repeat(120),
    activity:Array.from({length:20},(_,k)=>({kind:'tool',at:1000+i+k,text:'step '+k})),
    promptHash:'h'+i
  })
  return {id:'task-'+i,key:'key-'+i,mode:'relay',room:'group',lead:'codex',peer:'cursor',text:'历史任务 '+i,status:'done',
    created:1000+i,start:1000+i,end:2000+i,version:1,runs:[run('codex','lead'),run('cursor','peer')],refs:[],answers:[],teamEvents:[]}
}

test('F17: 200-task history with 4 concurrent streaming agents keeps server main-thread blocked time under 10%', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-budget-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const project={id:'big',name:'Large history',sample:false,file:'a.md',created:1,
    versions:[{n:1,by:'user',content:'# start',hash:'h',at:1,checks:null}],tasks:Array.from({length:200},(_,i)=>historyTask(i))}
  const seed=new DatabaseSync(join(root,'projects.sqlite'))
  seed.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  seed.prepare('INSERT INTO projects VALUES(?,?)').run(project.id,JSON.stringify(project))
  seed.close()

  let streaming=0,finish=false
  const runner=async ({progress,signal})=>{
    streaming++
    for(let n=0;!finish&&!signal.aborted;n++){
      progress({kind:'thinking_stream',delta:'token '+n+' '})
      if(n%10===0)progress({kind:'tool',text:'tool '+n})
      await wait(25)
    }
    return {session:'s',answer:'ok'}
  }
  const available={codex:true,cursor:true,antigravity:true,claude:true}
  const hub=new Hub(root,runner,{useWorker:true,cursorStaggerMs:0,confinementCheck:()=>true,availability:()=>available})
  const app=createApp({root,port:0,hub,availabilityFn:()=>available,trackProcesses:false})
  t.after(async()=>{finish=true;await app.close();try{hub.close()}catch{}})
  const origin=await app.listen()
  await hub.flushPersistence()
  const ids=['codex','cursor','antigravity','claude'].map(agent=>hub.submit('big',{mode:'chat',room:agent,lead:agent,text:'go',key:crypto.randomUUID()}))
  for(let i=0;i<100&&streaming<4;i++)await wait(30)
  assert.equal(streaming,4,'four members must be streaming at the same time')

  // The page polls from its own thread, at the same pace as public/app.js, so only server work is measured here.
  const page=new Worker(`
    const {workerData,parentPort}=require('node:worker_threads')
    let rev='',polls=0
    const poll=async()=>{
      const res=await fetch(workerData+'/api/state?id=big&rev='+encodeURIComponent(rev),{headers:{'X-AgentHub':'local'}})
      const body=await res.json()
      if(body.rev)rev=body.rev
      if(body.project)parentPort.postMessage(++polls)
      setTimeout(poll,1250)
    }
    poll()`,{eval:true,workerData:origin})
  t.after(()=>page.terminate())
  let polls=0
  page.on('message',n=>{polls=n})
  for(let i=0;i<100&&!polls;i++)await wait(20)

  // Other test files run at the same time and can only make a window look slower, so the best window counts.
  // Work the server really does on every save or poll shows up in all of them.
  let utilization=1
  for(let i=0;i<WINDOWS&&utilization>=BUDGET;i++){
    const before=performance.eventLoopUtilization(),polledBefore=polls
    await wait(WINDOW_MS)
    const now=performance.eventLoopUtilization(before).utilization
    t.diagnostic(`main thread busy ${(now*100).toFixed(1)}% with ${polls-polledBefore} full page polls`)
    if(polls>polledBefore)utilization=Math.min(utilization,now)
  }
  assert.ok(polls>=2,'the page must keep receiving fresh state during the measurement')
  assert.ok(utilization<BUDGET,`main thread was busy ${(utilization*100).toFixed(1)}% of the time (budget ${BUDGET*100}%)`)

  // Speed must not come from skipping data: what is on disk is what the user saw.
  finish=true
  for(let i=0;i<100&&ids.some(id=>hub.project('big').tasks.find(x=>x.id===id).status!=='done');i++)await wait(30)
  await hub.flushPersistence()
  const expected=JSON.parse(JSON.stringify(hub.project('big')))
  hub.close()
  const reopened=new Hub(root,runner,{deferPump:true})
  t.after(()=>reopened.close())
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.project('big'))),expected)
})
