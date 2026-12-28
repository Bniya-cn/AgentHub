import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,relative,sep} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'

// Exercise the real HTTP dispatch, worker persistence, queue and session planner.
// Only the model boundary is synthetic; none of these tasks can launch a CLI.
async function laboratory(t,respond,{writable=false,setup}={}){
  const root=mkdtempSync(join(tmpdir(),'agenthub-conversations-'))
  const calls=[]
  const availability=()=>({codex:true,claude:true})
  const runner=async o=>{
    calls.push(o)
    return await respond?.(o,calls.length)??{answer:'reply '+o.userText,session:o.session||randomUUID(),claudeCleanSession:o.agent==='claude'}
  }
  let hub,app,origin,id
  const start=async()=>{
    hub=new Hub(root,runner,{skills:join(root,'test-skills'),connections:{},availability,useWorker:true,setup,confinementCheck:()=>writable})
    app=createApp({root,hub,port:0,availabilityFn:availability,diagnosticsFn:()=>({}),webhook:'',key:''})
    origin=await app.listen()
    id=hub.list()[0].id
    assert.equal((await hub.flushPersistence()).ok,true)
  }
  const close=async()=>{
    if(!hub)return
    const result=await hub.flushPersistence()
    app.close()
    hub.close()
    assert.equal(result.ok,true)
  }
  t.after(async()=>{try{await close()}finally{rmSync(root,{recursive:true,force:true})}})
  await start()
  const headers={'X-AgentHub':'local','Content-Type':'application/json'}
  const post=async(body,status=200)=>{
    const r=await fetch(origin+'/api/action',{method:'POST',headers,body:JSON.stringify({id,...body})})
    const json=await r.json()
    assert.equal(r.status,status,body.action+': '+(json.error||'unexpected success'))
    return json
  }
  const state=async()=> {
    const r=await fetch(origin+'/api/state?id='+id,{headers})
    assert.equal(r.status,200)
    return (await r.json()).project
  }
  const create=async(title,room='codex')=>(await post({action:'createConversation',room,title})).conversation
  const send=async(c,text,extra={})=>(await post({...message(c,text),...extra})).task
  const task=async(taskId,expected)=>{
    const until=Date.now()+6000
    let item
    do{
      item=(await state()).tasks.find(v=>v.id===taskId)
      if(!expected||item?.status===expected)return item
      if(item?.status==='failed')break
      await wait(10)
    }while(Date.now()<until)
    assert.fail('Expected '+expected+', observed '+item?.status+' '+(item?.error||''))
  }
  return {root,id,calls,post,state,send,create,task,get hub(){return hub},restart:async()=>{await close();await start()}}
}
function message(c,text){
  return {action:'send',room:c?.room??'codex',lead:c?.room??'codex',mode:'chat',key:randomUUID(),text,...(c?{conversationId:c.id}:{})}
}

test('1A HTTP rejects unowned conversation IDs instead of sending to the legacy chat',async t=>{
  const x=await laboratory(t)
  await x.post({...message(null,'Do not run'),conversationId:randomUUID()},400)
  assert.equal((await x.state()).tasks.length,0)
  assert.equal(x.calls.length,0)
})

test('1A legacy plus two same-member threads persist and resume only their own sessions',async t=>{
  const x=await laboratory(t)
  const original=await x.task(await x.send(null,'legacy kiwi'),'done')
  assert.equal(Object.hasOwn(original,'conversationId'),false)
  const a=await x.create(' alpha '), b=await x.create('bravo')
  assert.equal(a.title,'alpha')
  assert.equal(a.room,'codex')
  assert.equal(typeof a.createdAt,'number')
  assert.notEqual(a.id,b.id)
  const a1=await x.task(await x.send(a,'alpha mango'),'done')
  const b1=await x.task(await x.send(b,'bravo grape'),'done')
  assert.equal(a1.conversationId,a.id)
  assert.equal(b1.conversationId,b.id)
  assert.ok(x.calls.every(c=>!c.session))
  assert.equal(new Set(x.calls.map(c=>c.cwd)).size,3)
  for(const {cwd} of x.calls)assert.equal(relative(join(x.root,x.id,'sessions'),cwd).split(sep).length,1)
  const renamed=await x.post({action:'renameConversation',conversationId:a.id,room:a.room,title:'renamed'})
  assert.deepEqual(renamed.conversation,{...a,title:'renamed'})
  await x.restart()
  assert.deepEqual((await x.state()).conversations,[renamed.conversation,b])
  for(const [owner,first] of [[b,b1],[null,original],[a,a1]]){
    await x.task(await x.send(owner,'same follow-up'),'done')
    assert.equal(x.calls.at(-1).session,first.runs[0].session)
  }
  await x.post({action:'modelSettings',scope:'project',models:{codex:{model:'gpt-6-luna',effort:'medium'}}})
  await x.task(await x.send(a,'recall'),'done')
  assert.ok(!x.calls.at(-1).session)
  assert.match(x.calls.at(-1).prompt,/alpha mango/)
  assert.doesNotMatch(x.calls.at(-1).prompt,/bravo grape|legacy kiwi/)
  await x.task(await x.send(null,'public',{room:'group'}),'done')
  assert.ok(!x.calls.at(-1).session)
  assert.doesNotMatch(x.calls.at(-1).prompt,/bravo grape|legacy kiwi|alpha mango/)
})

test('1A owner, parent and replay validation precede queueing, including after restart',async t=>{
  const x=await laboratory(t)
  const a=await x.create('A'),b=await x.create('B')
  const other=(await x.post({action:'create',name:'second'})).id
  for(const room of ['group','../folder','toString'])await x.post({action:'createConversation',room,title:'bad'},400)
  for(const title of [' ','x'.repeat(81),42])await x.post({action:'createConversation',room:'codex',title},400)
  for(const extra of [{room:'claude'},{id:other},{conversationId:'../bad'},{title:' '}])
    await x.post({action:'renameConversation',conversationId:a.id,room:a.room,title:'bad',...extra},400)
  const original={...message(a,'one'),pluginSelection:{mode:'manual',skills:[]}}
  const first=(await x.post(original)).task
  assert.equal((await x.task(first,'done')).plugins.mode,'manual')
  await x.restart()
  assert.equal((await x.post(original)).task,first)
  for(const extra of [{conversationId:b.id},{conversationId:undefined},{text:'other'},{pluginSelection:{mode:'auto',skills:[]}}])
    await x.post({...original,...extra},400)
  for(const extra of [{room:'group'},{room:'claude',lead:'claude'},{id:other},{conversationId:''},{conversationId:null},{conversationId:'../bad'}])
    await x.post({...message(a,'wrong'),...extra},400)
  for(const owner of [b,null])await x.post({...message(owner,'wrong'),parent:first},400)
  assert.equal(x.calls.length,1)
  assert.equal((await x.state()).tasks.length,1)
  const good=await x.task(await x.send(a,'continue',{parent:first}),'done')
  assert.equal(good.parent,first)
  assert.equal((await x.state()).conversations[0].title,'A')
})

test('1A pending question blocks only its conversation and survives worker restart',async t=>{
  const x=await laboratory(t,o=>o.userText==='ask'&&!o.prompt.includes('first variant')
    ?{answer:'choice',question:{prompt:'Which one?',options:['first variant','second variant']}}
    :undefined)
  const a=await x.create('A'),b=await x.create('B')
  const first=await x.task(await x.send(a,'ask'),'question')
  const second=await x.send(a,'next in A')
  await x.task(await x.send(b,'B while A waits'),'done')
  assert.equal((await x.task(second)).status,'queued')
  assert.doesNotMatch(x.calls.at(-1).prompt,/Which one|next in A/)
  await x.restart()
  const answer={action:'answerQuestion',task:first.id,questionId:first.question.id,answer:'first variant'}
  await x.post({...answer,questionId:'expired'},400)
  await x.post(answer)
  await x.post(answer,400)
  const resumed=await x.task(first.id,'done')
  assert.equal(resumed.conversationId,a.id)
  assert.equal((await x.task(second,'done')).conversationId,a.id)
  assert.equal(x.calls.at(-1).session,resumed.runs.at(-1).session)
})

test('1A stopped turn cannot consume another conversation or re-enter after a late reply',async t=>{
  const held=Promise.withResolvers()
  const started=Promise.withResolvers()
  const x=await laboratory(t,o=>{
    if(o.userText==='held'){
      started.resolve()
      return held.promise
    }
  })
  const a=await x.create('A'),b=await x.create('B')
  const first=await x.send(a,'held')
  await Promise.race([started.promise,wait(5000,null,{ref:false}).then(()=>assert.fail('Runner did not start'))])
  const second=await x.send(a,'next in A')
  const other=await x.task(await x.send(b,'B runs independently'),'done')
  assert.equal((await x.task(second)).status,'queued')
  await x.post({action:'stop',task:first})
  await x.task(second,'done')
  held.resolve({session:'late-session',answer:'late answer'})
  await wait(15)
  assert.equal((await x.task(first)).status,'stopped')
  await x.task(await x.send(b,'still in B'),'done')
  assert.equal(x.calls.at(-1).session,other.runs[0].session)
  assert.doesNotMatch(x.calls.at(-1).prompt,/late answer|next in A/)
})

test('1A stopping during failed durable queue admission cannot revive the task',async t=>{
  const x=await laboratory(t)
  const admission=Promise.withResolvers()
  const persist=x.hub.persistence
  const original=persist.commitProjectAsync.bind(persist)
  persist.commitProjectAsync=()=>admission.promise
  const taskId=await x.send(null,'never launch')
  assert.equal((await x.task(taskId)).status,'running')
  await x.post({action:'stop',task:taskId})
  admission.resolve({ok:false})
  await wait(15)
  assert.equal((await x.task(taskId)).status,'stopped')
  persist.commitProjectAsync=original
  await x.task(await x.send(null,'later'),'done')
  assert.deepEqual(x.calls.map(v=>v.userText),['later'])
})

test('1A the two official Claude chats only reuse matching clean sessions',async t=>{
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const x=await laboratory(t,o=>o.userText==='dirty two'
    ?{answer:'no clean flag',session:randomUUID()}
    :undefined,{setup})
  const a=await x.create('alpha','claude'),b=await x.create('bravo','claude')
  const clean=await x.task(await x.send(a,'clean one'),'done')
  await x.task(await x.send(b,'dirty two'),'done')
  await x.restart()
  await x.task(await x.send(a,'alpha again'),'done')
  assert.equal(x.calls.at(-1).session,clean.runs[0].session)
  await x.task(await x.send(b,'bravo again'),'done')
  assert.ok(!x.calls.at(-1).session)
  assert.match(x.calls.at(-1).prompt,/dirty two/)
  assert.doesNotMatch(x.calls.at(-1).prompt,/clean one|alpha again/)
  for(const call of x.calls){
    assert.equal(call.official,true)
    assert.equal(call.access.effectiveMode,'isolated')
    assert.equal(call.access.canWrite,false)
  }
})

test('1A rejecting a wrong parent leaves the pending sandbox and its approval intact',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'agenthub-conversation-files-'))
  const original=join(dir,'notes.txt')
  writeFileSync(original,'initial')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const x=await laboratory(t,o=>{
    if(o.access.canWrite){
      assert.ok(o.access.writableDir.startsWith(join(x.root,x.id,'sandboxes')+sep))
      writeFileSync(join(o.access.writableDir,'notes.txt'),'candidate')
    }
  },{writable:true})
  await x.post({action:'workspace',dir})
  await x.post({action:'projectSettings',localAccess:'workspace-write'})
  const a=await x.create('A'),b=await x.create('B')
  const task=await x.send(a,'edit isolated notes')
  const writable=process.platform==='darwin'
  await x.task(task,writable?'approval':'done')
  assert.equal(readFileSync(original,'utf8'),'initial')
  await x.post({...message(b,'other chat'),parent:task},400)
  await x.post({...message(a,'bad selection'),parent:task,pluginSelection:{mode:'invalid'}},400)
  assert.equal((await x.task(task)).status,writable?'approval':'done')
  assert.equal(x.calls.length,1)
  if(writable){
    await x.post({action:'decide',task,decision:'approve'})
    assert.equal(readFileSync(original,'utf8'),'candidate')
    await x.post({action:'undoEngineering',task})
    assert.equal(readFileSync(original,'utf8'),'initial')
  }else{
    assert.equal(x.calls[0].access.canWrite,false)
  }
})

test('1A interrupted task stays on its owner and only resumes after an explicit request',async t=>{
  const held=Promise.withResolvers()
  const x=await laboratory(t,(_o,n)=>n===1?held.promise:undefined)
  const a=await x.create('A'),b=await x.create('B')
  const interrupted=await x.send(a,'resume in A')
  await x.task(interrupted,'running')
  await x.restart()
  held.resolve({session:'late',answer:'late response'})
  const task=await x.task(interrupted,'interrupted')
  assert.equal(task.conversationId,a.id)
  assert.equal(x.calls.length,1)
  await x.task(await x.send(b,'private B'),'done')
  assert.equal(x.calls.length,2)
  await x.post({action:'resume',task:interrupted})
  await x.task(interrupted,'done')
  await x.post({action:'resume',task:interrupted},400)
  assert.equal(x.calls.length,3)
  assert.equal(x.calls.at(-1).cwd,x.calls[0].cwd)
  assert.ok(!x.calls.at(-1).session)
  assert.doesNotMatch(x.calls.at(-1).prompt,/private B|late response/)
})

test('Archive API preserves session, tasks and sibling, blocks stale windows and requires explicit restore', async t=>{
 const x=await laboratory(t)
 const a=await x.create('same'),b=await x.create('same')
 const msg=message(a,'initial')
 const {task}=await x.post(msg)
 await x.task(task,'done')
 const firstSession=(await x.state()).tasks.find(v=>v.id===task).runs[0].session
 const command={action:'setConversationArchived',conversationId:a.id,room:a.room,archived:true,expectedRevision:0}
 const saved=(await x.post(command)).conversation
 assert.ok(saved.archived);assert.equal(saved.archiveRevision,1)
 await x.post({...command,room:'claude'},400)
 await x.post({...command,expectedRevision:1,archived:'false'},400)
 await x.post({...command,conversationId:undefined},400)
 await x.post({...command,archived:false},400)
 await x.restart()
 const state=await x.state()
 assert.equal(state.conversations.find(v=>v.id===a.id).archived,true)
 assert.ok(!state.conversations.find(v=>v.id===b.id).archived)
 assert.equal((await x.post(msg)).task,task)
 assert.match((await x.post(message(a,'blocked'),400)).error,/归档/)
 assert.match((await x.post({...message(a,'blocked'),action:'previewTurn'},400)).error,/归档/)
 await x.task(await x.send(b,'independent'),'done')
 const restored=(await x.post({...command,archived:false,expectedRevision:1})).conversation
 assert.equal(restored.archiveRevision,2)
 assert.equal(Object.hasOwn(restored,'archived'),false)
 await x.post(command,400)
 await x.task(await x.send(a,'continue'),'done')
 assert.equal(x.calls.length,3)
 assert.equal(x.calls.at(-1).session,firstSession)
})
test('A pending question or linked approval prevents archiving its owning conversation',async t=>{
 const x=await laboratory(t,async()=>({answer:'pending',question:{prompt:'choose',options:['one','two']}}))
 const c=await x.create('owner')
 const tx=await x.send(c,'ask')
 await x.task(tx,'question')
 const command={action:'setConversationArchived',room:c.room,conversationId:c.id,archived:true,expectedRevision:0}
 assert.match((await x.post(command,400)).error,/处理/)
 await x.post({action:'stop',task:tx})
 const p=x.hub.project(x.id)
 p.tasks.push({id:randomUUID(),room:'claude',replyOrigin:{room:c.room,conversationId:c.id},status:'approval',runs:[]})
 assert.match((await x.post(command,400)).error,/处理/)
 assert.ok(!p.conversations[0].archived)
})

test('Live direction replaces only the current private step, ignores late text and survives restart',async t=>{
 let finish
 const x=await laboratory(t,async(o,i)=>i===1?new Promise(r=>{finish=r}):{answer:'updated'})
 const c=await x.create('live')
 const id=await x.send(c,'original')
 for(let i=0;i<200&&!finish;i++)await wait(10)
 const run=(await x.task(id,'running')).runs[0]
 const note={action:'steer',task:id,run:run.id,text:'keep the title only'}
 await x.post({...note,run:'expired'},400)
 await x.post(note)
 await x.post(note,400)
 const result=await x.task(id,'done')
 assert.equal(x.calls.length,2)
 assert.ok(x.calls[0].signal.aborted)
 assert.match(x.calls[1].prompt,/keep the title only/)
 assert.equal(result.text,'original')
 assert.equal(result.runs.at(-1).answer,'updated')
 finish({answer:'incorrect late text'})
 await x.restart()
 const row=await x.task(id,'done')
 assert.equal(row.steering.length,1)
 assert.doesNotMatch(JSON.stringify(row),/incorrect late text/)
})

test('Explicit project sections include active threads without exposing text and omit archived threads',async t=>{
 const x=await laboratory(t)
 const a=await x.create('Layout'),b=await x.create('Draft')
 await x.task(await x.send(a,'must stay private'),'done')
 await x.post({action:'setConversationArchived',room:b.room,conversationId:b.id,archived:true,expectedRevision:0})
 const index=(await x.post({action:'conversationIndex'})).threads
 assert.ok(index.some(i=>i.conversationId===a.id&&i.title==='Layout'&&i.at>0))
 assert.ok(!index.some(i=>i.conversationId===b.id))
 assert.doesNotMatch(JSON.stringify(index),/must stay private/)
})
