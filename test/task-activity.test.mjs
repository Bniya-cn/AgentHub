import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'

const marker='NOT-FOR-CROSS-PROJECT-STATE'
const message=(lead,text,extra={})=>({action:'send',mode:'chat',key:randomUUID(),text,room:lead,lead,...extra})

// The server, persistence worker and queue are real. No discovery, accounts or model calls.
async function fixture(t){
  const base=mkdtempSync(join(tmpdir(),'hub-activity-'))
  const root=join(base,'store'),dir=join(base,marker)
  mkdirSync(root)
  mkdirSync(dir)
  writeFileSync(join(dir,'sample.txt'),'original')
  const calls=[]
  const availability=()=>({codex:true,claude:true,cursor:true})
  const runner=async o=>{
    calls.push(o.userText)
    if(o.userText==='in progress')await new Promise(resolve=>o.signal.addEventListener('abort',resolve,{once:true}))
    if(o.userText==='ask'&&!o.prompt.includes('answerA')){
      return {answer:'choice',question:{prompt:marker+'?',options:['answerA','answerB']}}
    }
    if(o.userText==='Apply sample'){
      assert.equal(o.access.canWrite,true)
      writeFileSync(join(o.cwd,'sample.txt'),'edited')
      if(!o.prompt.includes('answerA'))return {answer:'choice',question:{prompt:marker+'?',options:['answerA','answerB']}}
    }
    return {session:randomUUID(),answer:'Apply sample\n'+marker,provider:marker,model:marker,claudeCleanSession:true}
  }
  let app,hub,origin,id
  const headers={'X-AgentHub-Token':randomUUID(),'Content-Type':'application/json'}
  async function open(){
    hub=new Hub(root,runner,{useWorker:true,skills:join(base,'skills'),connections:{},availability,confinementCheck:()=>true})
    app=createApp({root,hub,port:0,launchToken:headers['X-AgentHub-Token'],availabilityFn:availability,
      diagnosticsFn:()=>({}),webhook:'',key:''})
    origin=await app.listen()
    id=hub.list()[0].id
    assert.ok((await hub.flushPersistence()).ok)
  }
  async function close(){
    await hub.flushPersistence()
    app.close()
    hub.close()
  }
  t.after(async()=>{try{await close()}finally{rmSync(base,{recursive:true,force:true})}})
  await open()
  const post=async body=>{
    const r=await fetch(origin+'/api/action',{method:'POST',headers,body:JSON.stringify({id,...body})})
    const v=await r.json()
    assert.equal(r.status,200,body.action+' '+(v.error||''))
    return v
  }
  const state=async({project=id,rev=''}={})=>{
    const r=await fetch(origin+'/api/state?'+new URLSearchParams({id:project,rev}),{headers})
    assert.equal(r.status,200)
    return r.json()
  }
  const task=async(taskId,status,project=id)=>{
    let row
    const end=Date.now()+6000
    do{
      row=(await state({project})).project.tasks.find(item=>item.id===taskId)
      if(row?.status===status)return row
      if(row?.status==='failed')break
      await delay(10)
    }while(Date.now()<end)
    assert.fail('Expected '+status+', got '+row?.status+' '+(row?.error||''))
  }
  const send=async msg=>(await post(msg)).task
  const unauth=async()=>(await fetch(origin+'/api/state')).status
  return {get hub(){return hub},calls,id,dir,state,post,send,task,unauth,restart:async()=>{await close();await open()}}
}

function exactProjection(activity){
  assert.deepEqual(Object.keys(activity).sort(),['pending','recent','running'])
  for(const row of Object.values(activity).flat()){
    const keys=['projectId','room','taskId','status','at']
    if(row.status==='question')keys.push('questionId')
    if(row.conversationId)keys.push('conversationId')
    if(row.outcome)keys.push('outcome')
    assert.deepEqual(Object.keys(row).sort(),keys.sort())
    assert.ok(Number.isSafeInteger(row.at)&&row.at>=0)
  }
  assert.ok(!JSON.stringify(activity).includes(marker))
}

test('1E authenticated state exposes only routing coordinates, and the unchanged rev fast path does no activity work',async t=>{
  const x=await fixture(t)
  assert.equal(await x.unauth(),403)
  const initial=await x.state()
  assert.deepEqual(initial.activity,{pending:[],running:[],recent:[]})
  let scans=0
  const activity=x.hub.activity.bind(x.hub)
  x.hub.activity=()=>{scans++;return activity()}
  assert.deepEqual(await x.state({rev:initial.rev}),{same:true})
  assert.equal(scans,0)
  const other=(await x.post({action:'create',name:'other'})).id
  const a=(await x.post({action:'createConversation',id:other,room:'claude',title:marker})).conversation
  const first=await x.send(message('claude','ask',{id:other,conversationId:a.id}))
  const q=await x.task(first,'question',other)
  const queued=await x.send(message('claude','later',{id:other,conversationId:a.id}))
  const pending=await x.send({action:'send',mode:'external',lead:'dhwork',room:'group',key:randomUUID(),text:marker})
  const pub=await x.send(message('codex','public',{room:'group'}))
  await x.task(pub,'done')
  const get=x.hub.get.bind(x.hub)
  x.hub.get=id=>{assert.equal(id,x.id,'do not inspect other workspaces or clone their histories');return get(id)}
  const snapshot=await x.state({rev:initial.rev})
  exactProjection(snapshot.activity)
  const wait=snapshot.activity.pending.find(e=>e.taskId===first)
  assert.deepEqual(wait,{projectId:other,room:'claude',conversationId:a.id,taskId:first,questionId:q.question.id,status:'question',at:q.question.at})
  assert.ok(snapshot.activity.pending.some(e=>e.taskId===pending&&e.status==='waiting'&&e.room==='group'))
  assert.ok(snapshot.activity.running.some(e=>e.taskId===queued&&e.status==='queued'))
  assert.ok(snapshot.activity.recent.some(e=>e.taskId===pub&&e.room==='group'))
  x.hub.get=get
  await x.restart()
  const again=await x.state()
  assert.deepEqual(again.activity,snapshot.activity)
  await x.post({action:'answerQuestion',id:other,task:first,questionId:q.question.id,answer:'answerA'})
  await x.task(queued,'done',other)
  await x.post({action:'receive',task:pending,answer:'manual answer'})
  const after=await x.state()
  assert.equal(after.activity.pending.length,0)
  assert.equal(after.activity.running.length,0)
  assert.equal(after.activity.recent.length,4)
  assert.ok(after.activity.recent.every(e=>!Object.hasOwn(e,'questionId')))
})

test('1E linked questions, decisions, writeback and undo keep the source conversation and the child task ID',async t=>{
  const x=await fixture(t)
  const other=(await x.post({action:'create',name:'project two'})).id
  await x.post({action:'workspace',id:other,dir:x.dir})
  await x.post({action:'projectSettings',id:other,localAccess:'workspace-write'})
  const a=(await x.post({action:'createConversation',id:other,room:'claude',title:marker})).conversation
  const original=await x.task(await x.send(message('claude','original',{id:other,conversationId:a.id})),'done',other)
  const fields={id:other,room:'claude',conversationId:a.id,task:original.id,run:original.runs[0].id,executor:'codex',excerpt:'Apply sample'}
  const {preview}=await x.post({action:'previewReplyExecution',...fields})
  const child=await x.send({action:'executeReply',...fields,key:randomUUID(),confirm:true,previewFingerprint:preview.fingerprint})
  const q=await x.task(child,'question',other)
  const item=async group=>{
    const {activity}=await x.state()
    exactProjection(activity)
    const result=activity[group].find(v=>v.taskId===child)
    assert.ok(result)
    assert.equal(result.projectId,other)
    assert.equal(result.room,'claude')
    assert.equal(result.conversationId,a.id)
    return result
  }
  assert.equal((await item('pending')).questionId,q.question.id)
  await x.restart()
  await x.post({action:'answerQuestion',id:other,task:child,questionId:q.question.id,answer:'answerA'})
  await x.task(child,'approval',other)
  const approval=await item('pending')
  assert.equal(approval.status,'approval')
  assert.equal(Object.hasOwn(approval,'questionId'),false)
  await x.post({action:'decide',id:other,task:child,decision:'approve'})
  assert.equal(readFileSync(join(x.dir,'sample.txt'),'utf8'),'edited')
  assert.equal((await item('recent')).outcome,'written')
  await x.post({action:'undoEngineering',id:other,task:child})
  assert.equal(readFileSync(join(x.dir,'sample.txt'),'utf8'),'original')
  const undone=await item('recent')
  assert.equal(undone.outcome,'undone')
  await x.restart()
  assert.deepEqual(await item('recent'),undone)
  const source=x.hub.project(other).tasks.find(t=>t.id===original.id)
  source.runs[0].id=randomUUID()
  x.hub.save(x.hub.project(other))
  assert.ok(!(await x.state()).activity.recent.some(e=>e.taskId===child))
})

test('1E interrupted runs are recent and never automatically dispatched by a state read or a restart',async t=>{
  const x=await fixture(t)
  const id=await x.send(message('codex','in progress'))
  await x.task(id,'running')
  const active=(await x.state()).activity
  assert.ok(active.running.some(e=>e.taskId===id&&e.status==='running'))
  await x.restart()
  const results=(await x.state()).activity
  assert.equal(results.pending.length,0)
  assert.equal(results.running.length,0)
  assert.ok(results.recent.some(e=>e.taskId===id&&e.status==='interrupted'))
  assert.equal(x.calls.length,1)
})

test('1E invalid owners, malformed questions, stale approvals and metadata are omitted, legacy results are bounded',async t=>{
  const x=await fixture(t)
  const other=(await x.post({action:'create',name:'second'})).id
  const named=(await x.post({action:'createConversation',id:other,room:'claude',title:marker})).conversation
  const p=x.hub.project(other)
  const legacy={room:'codex',mode:'chat',lead:'codex',status:'done',text:marker,runs:[],at:1}
  p.tasks.push({...legacy,id:'old'})
  x.hub.save(p)
  assert.deepEqual((await x.state()).activity.recent,[{projectId:other,taskId:'old',room:'codex',status:'done',at:1}])
  const normal={...legacy,at:800}
  p.tasks.push(...[
    {...normal,id:'foreign',conversationId:named.id},
    {...normal,id:'bad-room',room:'other'},
    {...normal,id:'bad-identity/'+marker},
    {...normal,id:'orphan',replyOrigin:{taskId:'missing',runId:'a',room:'claude'}},
    {...normal,id:'ghost',status:'approval'},
    {...normal,id:'bad-question',status:'question',question:{id:'q',prompt:marker,options:['one','one']}},
    {...normal,id:'missing-owner',conversationId:randomUUID()},
    {...normal,id:'stale',status:'question',question:{id:'q2',prompt:'old',options:['x','y']},answers:[{id:'q2',answer:marker}]},
    {...normal,id:'unknown-status',status:'arbitrary'},
    {...normal,id:'group-owner',room:'group',conversationId:named.id}
  ])
  for(let i=0;i<50;i++){
    const dest=i%2?p:x.hub.project(x.id)
    dest.tasks.push({...legacy,id:'old-'+i,created:5,end:30+i})
  }
  for(const owner of [p,x.hub.project(x.id)])x.hub.save(owner)
  const {activity}=await x.state()
  exactProjection(activity)
  assert.deepEqual(activity.pending,[])
  assert.equal(activity.recent.length,30)
  assert.deepEqual(activity.recent.map(v=>v.taskId),Array.from({length:30},(_,i)=>'old-'+(49-i)))
  await x.restart()
  const after=await x.state()
  assert.deepEqual(after.activity,activity)
})

test('1E invalid source ownership and non-list approval fields never become navigable work',async t=>{
  const x=await fixture(t)
  const other=(await x.post({action:'create',name:'owner'})).id
  const p=x.hub.project(other)
  const base={mode:'chat',lead:'codex',room:'codex',text:marker,status:'done',at:123,runs:[]}
  p.tasks.push({...base,id:'bad-owner',room:'claude',runs:[{id:'stale-run',status:'done',answer:marker}]})
  p.tasks.push({...base,id:'wrong-child',replyOrigin:{room:'claude',taskId:'bad-owner',runId:'stale-run'}})
  p.tasks.push({...base,id:'bad-approval',status:'approval',sandboxEdit:{changes:marker}})
  p.tasks.push({...base,id:'bad-draft',status:'approval',draft:'   '})
  p.tasks.push({...base,id:'bad-wait',status:'waiting'})
  p.tasks.push({...base,id:'duplicate'},{...base,id:'duplicate'})
  const activity=x.hub.activity()
  assert.deepEqual(activity,{pending:[],running:[],recent:[]})
})

test('1E only recent results are bounded, and valid legacy documents do not claim on-disk changes',async t=>{
  const x=await fixture(t)
  const p=x.hub.project(x.id)
  for(let i=0;i<41;i++){
    p.tasks.push({id:'draft-'+i,room:'group',lead:'codex',mode:'write',status:'approval',draft:marker,runs:[],at:i+1})
    p.tasks.push({id:'queue-'+i,room:'codex',lead:'codex',mode:'chat',status:'queued',runs:[],at:i+1})
  }
  p.tasks.push({id:'applied-doc',room:'group',lead:'codex',mode:'write',applied:2,status:'done',runs:[]})
  p.tasks.push({id:'engineering',room:'group',lead:'codex',mode:'engineering',written:100,undone:110,status:'done',runs:[]})
  p.tasks.push({id:'autonomous',room:'group',lead:'codex',mode:'visual',autonomous:{written:90},status:'done',runs:[]})
  const activity=x.hub.activity()
  exactProjection(activity)
  assert.equal(activity.pending.length,41)
  assert.equal(activity.pending[0].taskId,'draft-40')
  assert.equal(activity.running.length,41)
  assert.equal(activity.running[0].taskId,'queue-40')
  assert.deepEqual(activity.recent.map(e=>[e.taskId,e.at,e.outcome]),
    [['engineering',110,'undone'],['autonomous',90,'written'],['applied-doc',0,undefined]])
})
