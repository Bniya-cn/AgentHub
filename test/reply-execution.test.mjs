import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'

const excerpt='Adjust this card only.'
const instruction='Leave its neighbor unchanged.'
const content='unselected TOP\n'+excerpt+'\nunselected BOTTOM'
const msg=(room,text,extra={})=>({action:'send',mode:'chat',room,lead:room,text,key:randomUUID(),...extra})
const read=dir=>readFileSync(join(dir,'sample.txt'),'utf8')
function edit(o,value){
  assert.equal(o.access.canWrite,true)
  assert.equal(o.access.writableDir,o.cwd)
  assert.equal(o.cwd.split('/').at(-3),'sandboxes')
  assert.deepEqual(o.accessDirs,[o.cwd])
  writeFileSync(join(o.cwd,'sample.txt'),value)
}

// All workspace and provider traffic belongs to these disposable local fixtures.
async function lab(t,{run,available,allow=true,sourceText,web=false}={}){
  const base=mkdtempSync(join(tmpdir(),'hub-replies-'))
  const root=join(base,'data'),a=join(base,'a'),b=join(base,'b')
  mkdirSync(root)
  for(const dir of [a,b]){
    mkdirSync(dir)
    writeFileSync(join(dir,'sample.txt'),'initial')
    writeFileSync(join(dir,'neighbor.txt'),'preserved')
  }
  const calls=[],browse=[],bindings={}
  const token=randomUUID()
  const headers={'X-AgentHub-Token':token,'Content-Type':'application/json'}
  const availability=()=>available||{claude:true,codex:true,cursor:true}
  const setup={claudeOfficial:()=>true,bindings:()=>({...bindings}),selected:()=>({})}
  const runner=async o=>{
    calls.push(o)
    if(o.agent==='claude')return {answer:sourceText?.(a)||content,session:randomUUID(),claudeCleanSession:true}
    const custom=await run?.(o)
    if(custom)return custom
    edit(o,'candidate')
    return {answer:'edited sample',session:randomUUID()}
  }
  let hub,app,origin,id
  async function start(){
    hub=new Hub(root,runner,{setup,availability,connections:{},useWorker:true,confinementCheck:()=>allow,
      skills:join(base,'skills'),browseForTask:async o=>{browse.push(o);if(web)return {ok:true,url:o.url,title:'Synthetic',text:'web sample'};throw Error('No network requests allowed')}})
    app=createApp({root,hub,port:0,launchToken:token,availabilityFn:availability,diagnosticsFn:()=>({}),webhook:'',key:''})
    origin=await app.listen()
    id=hub.list()[0].id
    assert.ok((await hub.flushPersistence()).ok)
  }
  async function close(){
    if(!hub)return
    await hub.flushPersistence()
    app.close()
    hub.close()
  }
  t.after(async()=>{try{await close()}finally{rmSync(base,{recursive:true,force:true})}})
  await start()
  const post=async(body,expected=200)=>{
    const r=await fetch(origin+'/api/action',{method:'POST',headers,body:JSON.stringify({id,...body})})
    const value=await r.json()
    assert.equal(r.status,expected,body.action+' '+(value.error||r.statusText))
    return value
  }
  const state=async(project=id)=>{
    const r=await fetch(origin+'/api/state?id='+project,{headers})
    assert.equal(r.status,200)
    return (await r.json()).project
  }
  const task=async(taskId,status,project=id)=>{
    const end=Date.now()+6000
    let item
    do{
      item=(await state(project)).tasks.find(v=>v.id===taskId)
      if(!status||item?.status===status)return item
      if(!item||['failed','done','stopped','rejected'].includes(item.status))break
      await delay(12)
    }while(Date.now()<end)
    assert.fail('Expected '+status+', got '+item?.status+' '+(item?.error||''))
  }
  const link=(dir,project=id)=>post({action:'workspace',dir,id:project})
  const access=(localAccess,project=id)=>post({action:'projectSettings',localAccess,id:project})
  const decide=(task,decision='approve',status=200,project=id)=>post({action:'decide',task,decision,id:project},status)
  const undo=(task,status=200)=>post({action:'undoEngineering',task},status)
  const send=async fields=>(await post(fields)).task
  const source=async (fields={})=>{
    const taskId=await send(msg('claude','source-private-only',fields))
    const row=await task(taskId,'done',fields.id)
    return {room:row.room,...(row.conversationId?{conversationId:row.conversationId}:{}),task:row.id,
      run:row.runs.at(-1).id,executor:'codex',excerpt,instruction,...(fields.id?{id:fields.id}:{})}
  }
  const preview=async (request,status=200)=>(await post({action:'previewReplyExecution',...request},status)).preview
  const order=(request,plan,key=randomUUID())=>({action:'executeReply',...request,confirm:true,previewFingerprint:plan.fingerprint,key})
  const execute=async request=>send(order(request,await preview(request)))
  await link(a)
  await access('workspace-write')
  return {base,root,a,b,id,calls,browse,bindings,post,state,task,link,access,decide,undo,send,source,preview,order,execute,
    get hub(){return hub},restart:async()=>{await close();await start()}}
}

test('1D ordinary approval and undo require the current bound workspace and unchanged authorization',async t=>{
  const x=await lab(t)
  const id=await x.send(msg('codex','edit'))
  await x.task(id,'approval')
  await x.link(x.b)
  await x.decide(id,'approve',400)
  assert.equal(read(x.a),'initial')
  assert.equal(read(x.b),'initial')
  await x.link(x.a)
  await x.access('read')
  await x.decide(id,'approve',400)
  await x.access('workspace-write')
  await x.decide(id)
  assert.equal(read(x.a),'candidate')
  await x.link('')
  await x.undo(id,400)
  assert.equal(read(x.a),'candidate')
  await x.link(x.a)
  await x.access('workspace-write')
  await x.undo(id)
  assert.equal(read(x.a),'initial')
})

test('1D an explicit one-turn workspace grant survives normal approval but not revocation',async t=>{
  const x=await lab(t)
  await x.access('read')
  const id=await x.send(msg('codex','single-use',{localAccess:'workspace-write'}))
  await x.task(id,'approval')
  await x.decide(id)
  await x.access('isolated')
  await x.undo(id,400)
  assert.equal(read(x.a),'candidate')
  await x.access('read')
  await x.undo(id)
  assert.equal(read(x.a),'initial')
})

test('1D a missing diff baseline cannot be reported as success',async t=>{
  const x=await lab(t,{run:o=>{
    edit(o,'draft')
    rmSync(join(dirname(o.cwd),'baseline.json'))
    return {answer:'the runner finished'}
  }})
  const id=await x.send(msg('codex','edit'))
  const failed=await x.task(id,'failed')
  assert.match(failed.error,/差异|副本|基线/)
  assert.equal(read(x.a),'initial')
})

test('1D direct send cannot forge a reply origin',async t=>{
  const x=await lab(t)
  await x.post(msg('codex','unconfirmed',{replyOrigin:{taskId:randomUUID()}}),400)
  assert.equal(x.calls.length,0)
})

test('1D source, explicit excerpt, duplicate dispatch, approval, readback and undo',async t=>{
  const x=await lab(t)
  const a=(await x.post({action:'createConversation',room:'claude',title:'A'})).conversation
  const req=await x.source({conversationId:a.id})
  const p=await x.preview(req)
  assert.equal(p.executor,'codex')
  assert.equal(p.workspace,x.a)
  assert.match(p.access,/副本/)
  assert.equal(x.calls.length,1)
  const order=x.order(req,p)
  await x.post({...order,confirm:false},400)
  await x.post({...order,excerpt:'not in the answer'},400)
  await x.post({...order,instruction:'unauthorized edit'},400)
  const [first,duplicate]=await Promise.all([x.send(order),x.send({...order,key:randomUUID()})])
  assert.equal(first,duplicate)
  const child=await x.task(first,'approval')
  assert.equal(child.room,'codex')
  assert.equal(child.lead,'codex')
  assert.deepEqual(child.replyOrigin,{room:'claude',conversationId:a.id,taskId:req.task,runId:req.run})
  assert.ok(!child.parent)
  assert.deepEqual(child.refs,[])
  assert.equal(x.calls.length,2)
  assert.ok(!x.calls[1].session)
  assert.match(x.calls[1].prompt,/Adjust this card only/)
  assert.match(x.calls[1].prompt,/Leave its neighbor/)
  assert.doesNotMatch(x.calls[1].prompt,/source-private-only|unselected TOP|unselected BOTTOM/)
  assert.equal(read(x.a),'initial')
  await x.restart()
  assert.equal(await x.send(order),first)
  assert.equal(x.calls.length,2)
  await x.decide(first)
  assert.equal(read(x.a),'candidate')
  await x.decide(first,'approve',400)
  await x.undo(first)
  assert.equal(read(x.a),'initial')
  assert.equal(readFileSync(join(x.a,'neighbor.txt'),'utf8'),'preserved')
  assert.equal((await x.task(req.task)).status,'done')
})

for(const derived of [false,true]){
  test('1D '+(derived?'reply execution':'ordinary DM')+' preserves the edited copy across a question and worker restart',async t=>{
    let firstDir,round=0
    const x=await lab(t,{run:o=>{
      if(++round===1){
        firstDir=o.cwd
        edit(o,'first partial edit')
        return {answer:'choice',question:{prompt:'Next step?',options:['Keep','Discard']}}
      }
      assert.equal(o.cwd,firstDir)
      assert.equal(read(o.cwd),'first partial edit')
      edit(o,'first partial edit + continuation')
      return {answer:'continued',session:randomUUID()}
    }})
    const id=derived?await x.execute(await x.source()):await x.send(msg('codex','edit and ask'))
    const waiting=await x.task(id,'question')
    const answer={action:'answerQuestion',task:id,questionId:waiting.question.id,answer:'Keep'}
    await x.restart()
    assert.equal(read(firstDir),'first partial edit')
    await x.post(answer)
    await x.post(answer,400)
    await x.task(id,'approval')
    await x.decide(id)
    assert.equal(read(x.a),'first partial edit + continuation')
    await x.undo(id)
    assert.equal(read(x.a),'initial')
    assert.equal(round,2)
  })
}

test('1D missing sandbox on answer preserves the question instead of creating a new work copy',async t=>{
  const x=await lab(t,{run:o=>{
    edit(o,'held')
    return {answer:'choice',question:{prompt:'Still here?',options:['Yes','No']}}
  }})
  const id=await x.send(msg('codex','hold'))
  const q=await x.task(id,'question')
  const path=join(dirname(x.calls[0].cwd),'baseline.json')
  const saved=readFileSync(path)
  rmSync(path)
  const answer={action:'answerQuestion',task:id,questionId:q.question.id,answer:'Yes'}
  await x.post(answer,400)
  assert.equal((await x.task(id)).status,'question')
  assert.equal(x.calls.length,1)
  writeFileSync(path,saved)
  await x.post({action:'stop',task:id})
  assert.equal(read(x.a),'initial')
})

test('1D ordinary follow-up cannot retire a pending approval after rebinding the workspace',async t=>{
  const x=await lab(t)
  const first=await x.task(await x.send(msg('codex','first')),'approval')
  await x.link(x.b)
  await x.post(msg('codex','change',{parent:first.id}),400)
  assert.equal((await x.task(first.id)).status,'approval')
  assert.equal(x.calls.length,1)
  await x.decide(first.id,'reject')
  assert.equal(read(x.a),'initial')
  assert.equal(read(x.b),'initial')
})

test('1D wrong owner, source, executor, permission, stale destination and forged grants never dispatch',async t=>{
  const x=await lab(t)
  const a=(await x.post({action:'createConversation',room:'claude',title:'A'})).conversation
  const b=(await x.post({action:'createConversation',room:'claude',title:'B'})).conversation
  const other=(await x.post({action:'create',name:'other'})).id
  const req=await x.source({conversationId:a.id})
  const order=x.order(req,await x.preview(req))
  for(const change of [{conversationId:b.id},{conversationId:undefined},{room:'group'},{id:other},
    {executor:'claude'},{executor:'antigravity'},{run:randomUUID()},{task:randomUUID()},{excerpt:''},
    {excerpt:'x'.repeat(6001)},{instruction:'x'.repeat(1201)},{parent:req.task},{localAccess:'workspace-write'},
    {refs:[]},{webWriteApproved:true},{pluginSelection:{mode:'auto'}},{mode:'chat'}]){
    await x.preview({...req,...change},400)
    await x.post({...order,...change},400)
  }
  x.bindings.codex=randomUUID()
  await x.preview(req,400)
  await x.post(order,400)
  delete x.bindings.codex
  await x.link(x.b)
  await x.post(order,400)
  await x.link(x.a)
  await x.access('read')
  await x.preview(req,400)
  await x.post(order,400)
  assert.equal(x.calls.length,1)
  assert.equal((await x.state()).tasks.length,1)
})

test('1D source/executor history stays distinct both ways, including exact mentions and explicit parents',async t=>{
  const x=await lab(t,{sourceText:a=>'请用 Ego 打开 https://example.invalid/ 。参考 '+join(a,'neighbor.txt')+' 做前端页面测试。',run:o=>{
    if(o.userText==='before'||o.userText==='after')return {answer:'private executor history',session:o.session||randomUUID()}
    return {answer:'derived answer',session:randomUUID()}
  }})
  const before=await x.task(await x.send(msg('codex','before')),'done')
  const req=await x.source()
  req.excerpt=(await x.task(req.task)).runs[0].answer
  const linked=await x.task(await x.execute(req),'done')
  const delegated=x.calls[2]
  assert.equal(x.browse.length,0)
  assert.equal(delegated.access.readableFiles.length,0)
  assert.ok(!delegated.session)
  assert.doesNotMatch(delegated.prompt,/private executor history|preserved|source-private-only/)
  assert.deepEqual(linked.runs[0].receipt.skills,[])
  assert.ok(!linked.autoPaths)
  await x.post(msg('codex','bad parent',{parent:linked.id}),400)
  await x.preview({...req,room:'codex',task:linked.id,run:linked.runs[0].id,excerpt:'derived answer'},400)
  await x.task(await x.send(msg('codex','after')),'done')
  assert.equal(x.calls.at(-1).session,before.runs[0].session)
  assert.doesNotMatch(x.calls.at(-1).prompt,/derived answer|example.invalid/)
  assert.ok(existsSync(join(x.root,x.id,'sessions','reply--'+linked.id)))
})

test('1D active external routes and web-derived answers cannot create local executions',async t=>{
  const x=await lab(t,{web:true})
  const req=await x.source({text:'请用 Ego 打开 https://example.invalid/ 然后概括页面'})
  assert.equal(x.browse.length,1)
  await x.preview(req,400)
  x.bindings.claude=randomUUID()
  const api=await x.source()
  assert.equal((await x.task(api.task)).runs[0].receipt.route,'api')
  await x.preview(api,400)
  assert.equal(x.calls.length,2)
})

test('1D rejected or undone work needs a fresh confirmation, stale file versions never overwrite later edits',async t=>{
  const x=await lab(t)
  const req=await x.source({room:'group'})
  const p=await x.preview(req)
  const first=await x.task(await x.send(x.order(req,p)),'approval')
  assert.equal(first.replyOrigin.room,'group')
  await x.decide(first.id,'reject')
  assert.equal(read(x.a),'initial')
  await x.post(x.order(req,p),400)
  const next=await x.task(await x.execute(req),'approval')
  assert.notEqual(first.id,next.id)
  const file=join(x.a,'sample.txt')
  writeFileSync(file,'third-party edit')
  await x.decide(next.id,'approve',400)
  assert.equal(read(x.a),'third-party edit')
  writeFileSync(file,'initial')
  await x.decide(next.id)
  writeFileSync(file,'later edit')
  await x.undo(next.id,400)
  assert.equal(read(x.a),'later edit')
  writeFileSync(file,'candidate')
  await x.undo(next.id)
  assert.equal(read(x.a),'initial')
  await x.undo(next.id,400)
})

test('1D overlapping roots serialize across projects, disjoint work and read-only questions are unaffected',async t=>{
  const x=await lab(t,{run:o=>{
    if(!o.access.canWrite)return {answer:'read-only answer'}
    edit(o,'candidate')
    return {answer:'in a copy'}
  }})
  const project=async(name,dir)=>{
    const id=(await x.post({action:'create',name})).id
    await x.link(dir,id)
    await x.access('workspace-write',id)
    return id
  }
  const nested=join(x.a,'nested')
  mkdirSync(nested)
  writeFileSync(join(nested,'sample.txt'),'initial')
  const same=await project('nested',nested),different=await project('separate',x.b)
  const left=await x.source()
  const right=await x.source({id:same}),unrelated=await x.source({id:different})
  const pending=await x.task(await x.execute(left),'approval')
  const waiting=await x.execute(right)
  assert.equal((await x.task(waiting,null,same)).status,'queued')
  const free=await x.execute(unrelated)
  await x.task(free,'approval',different)
  const reader=await x.send(msg('codex','read only',{localAccess:'read'}))
  await x.task(reader,'done')
  await x.decide(pending.id,'reject')
  await x.task(waiting,'approval',same)
  await x.decide(waiting,'reject',200,same)
  await x.decide(free,'reject',200,different)
  assert.deepEqual([read(x.a),read(x.b),read(nested)],['initial','initial','initial'])
})

test('1D changed grant before queue execution or question answer cannot fall back to a different directory',async t=>{
  const x=await lab(t,{run:o=>{
    edit(o,'holding')
    return {answer:'ask',question:{prompt:'Continue now?',options:['Yes','No']}}
  }})
  const req=await x.source()
  x.hub.queueReady=false
  const id=await x.execute(req)
  await x.link(x.b)
  x.hub.startQueue()
  await x.task(id,'failed')
  assert.equal(x.calls.length,1)
  await x.link(x.a)
  const pending=await x.task(await x.execute(req),'question')
  await x.access('read')
  await x.post({action:'answerQuestion',task:pending.id,questionId:pending.question.id,answer:'Yes'},400)
  assert.equal((await x.task(pending.id)).status,'question')
  await x.post({action:'stop',task:pending.id})
  assert.equal(read(x.a),'initial')
  assert.equal(read(x.b),'initial')
})

test('1D invalid copy at approval and corrupt backup at undo are rejected without changing files',async t=>{
  const x=await lab(t)
  const req=await x.source()
  const child=await x.task(await x.execute(req),'approval')
  const baseline=join(child.sandboxEdit.sandboxRoot,'baseline.json')
  const original=readFileSync(baseline)
  writeFileSync(baseline,'{}')
  await x.decide(child.id,'approve',400)
  assert.equal(read(x.a),'initial')
  writeFileSync(baseline,original)
  await x.decide(child.id)
  const backup=join(child.sandboxEdit.sandboxRoot,'undo','orig-0.bin')
  const prior=readFileSync(backup)
  writeFileSync(backup,'corrupt')
  await x.undo(child.id,400)
  assert.equal(read(x.a),'candidate')
  writeFileSync(backup,prior)
  await x.undo(child.id)
  assert.equal(read(x.a),'initial')
})

test('1D changing only file mode invalidates pending approval and undo just like a content change',async t=>{
  const {chmodSync,statSync}=await import('node:fs')
  const x=await lab(t)
  const file=join(x.a,'sample.txt')
  const mode=statSync(file).mode&0o777
  const req=await x.source()
  const id=await x.execute(req)
  await x.task(id,'approval')
  chmodSync(file,mode^0o100)
  await x.decide(id,'approve',400)
  assert.equal(read(x.a),'initial')
  chmodSync(file,mode)
  await x.decide(id)
  chmodSync(file,mode^0o100)
  await x.undo(id,400)
  assert.equal(read(x.a),'candidate')
  chmodSync(file,mode)
  await x.undo(id)
  assert.equal(read(x.a),'initial')
})

test('1D missing copy on revision, a read-only revision or imported reply cannot retire or forge authority',async t=>{
  const x=await lab(t)
  const req=await x.source()
  x.hub.project(x.id).tasks.find(v=>v.id===req.task).imported=true
  await x.preview(req,400)
  const id=await x.send(msg('codex','first'))
  const task=await x.task(id,'approval')
  await x.post(msg('codex','read-only follow-up',{parent:id,localAccess:'read'}),400)
  assert.equal((await x.task(id)).status,'approval')
  rmSync(join(task.sandboxEdit.sandboxRoot,'baseline.json'))
  await x.post(msg('codex','follow-up',{parent:id}),400)
  assert.equal((await x.task(id)).status,'approval')
  await x.decide(id,'reject')
  assert.equal(read(x.a),'initial')
})

test('1D failure to save the undo record rolls back the complete batch and preserves approval for retry',async t=>{
  const x=await lab(t,{run:o=>{
    edit(o,'candidate')
    writeFileSync(join(o.cwd,'second.txt'),'added')
    return {answer:'two edits'}
  }})
  const child=await x.task(await x.execute(await x.source()),'approval')
  const record=join(child.sandboxEdit.sandboxRoot,'undo','record.json')
  mkdirSync(record)
  await x.decide(child.id,'approve',400)
  assert.equal(read(x.a),'initial')
  assert.equal(existsSync(join(x.a,'second.txt')),false)
  assert.equal((await x.task(child.id)).status,'approval')
  rmSync(record,{recursive:true})
  await x.decide(child.id)
  await x.undo(child.id)
  assert.equal(read(x.a),'initial')
  assert.equal(existsSync(join(x.a,'second.txt')),false)
})

test('1D failure saving a receipt during file-to-folder replacement also restores the original file',async t=>{
  const x=await lab(t,{run:o=>{
    assert.equal(o.access.canWrite,true)
    const sample=join(o.cwd,'sample.txt')
    rmSync(sample)
    mkdirSync(sample)
    writeFileSync(join(sample,'nested.txt'),'new child')
    return {answer:'branch changed'}
  }})
  const child=await x.task(await x.execute(await x.source()),'approval')
  const record=join(child.sandboxEdit.sandboxRoot,'undo','record.json')
  mkdirSync(record)
  await x.decide(child.id,'approve',400)
  assert.equal(read(x.a),'initial')
  assert.equal((await x.task(child.id)).status,'approval')
  rmSync(record,{recursive:true})
  await x.decide(child.id)
  await x.undo(child.id)
  assert.equal(read(x.a),'initial')
})

test('1D baseline records the copied bytes when the original changes during copy',async t=>{
  const fs=(await import('node:fs')).default
  const {syncBuiltinESMExports}=await import('node:module')
  const {createWorkspaceSandbox,diffWorkspaceSandbox,applySandboxWriteBack}=await import('../sandbox.mjs')
  const x=await lab(t)
  const file=join(x.a,'sample.txt')
  const sandboxRoot=join(x.root,'copy')
  const copy=fs.copyFileSync
  const mock=t.mock.method(fs,'copyFileSync',function(src,dst,...rest){
    copy.call(this,src,dst,...rest)
    if(src===file)writeFileSync(file,'saved in another window')
  })
  syncBuiltinESMExports()
  try{
    createWorkspaceSandbox({workspaceDir:x.a,sandboxRoot})
    assert.equal(read(x.a),'saved in another window')
    assert.equal(read(join(sandboxRoot,'work')),'initial')
    assert.equal(diffWorkspaceSandbox({sandboxRoot}).changed,false)
    writeFileSync(join(sandboxRoot,'work','sample.txt'),'new draft')
    const diff=diffWorkspaceSandbox({sandboxRoot})
    assert.throws(()=>applySandboxWriteBack({workspaceDir:x.a,sandboxRoot,changes:diff.changes}))
    assert.equal(read(x.a),'saved in another window')
  }finally{
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('1D interrupted execution resumes the same copy only on demand and late replies cannot undo stop',async t=>{
  const entered=Promise.withResolvers()
  let firstDir,turn=0
  const x=await lab(t,{run:async o=>{
    if(++turn===1){
      firstDir=o.cwd
      edit(o,'partial')
      entered.resolve()
      await new Promise(resolve=>o.signal.addEventListener('abort',resolve,{once:true}))
      return {answer:'ignored'}
    }
    assert.equal(o.cwd,firstDir)
    assert.equal(read(o.cwd),'partial')
    edit(o,'after restart')
    return {answer:'resumed'}
  }})
  const id=await x.execute(await x.source())
  await Promise.race([entered.promise,delay(5000,null,{ref:false}).then(()=>assert.fail('Execution did not start'))])
  await x.restart()
  await x.task(id,'interrupted')
  assert.equal(turn,1)
  await x.post({action:'resume',task:id})
  await x.post({action:'resume',task:id},400)
  await x.task(id,'approval')
  await x.decide(id)
  assert.equal(read(x.a),'after restart')
  await x.undo(id)
  assert.equal(read(x.a),'initial')
})

test('1D stopped child remains stopped when a delayed runner responds',async t=>{
  const pending=Promise.withResolvers(),entered=Promise.withResolvers()
  const x=await lab(t,{run:o=>{edit(o,'late');entered.resolve();return pending.promise}})
  const id=await x.execute(await x.source())
  await Promise.race([entered.promise,delay(5000,null,{ref:false}).then(()=>assert.fail('Execution did not start'))])
  await x.post({action:'stop',task:id})
  pending.resolve({answer:'late result'})
  await delay(20)
  assert.equal((await x.task(id)).status,'stopped')
  await x.decide(id,'approve',400)
  assert.equal(read(x.a),'initial')
})
