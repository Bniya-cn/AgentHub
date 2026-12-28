import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {readRef} from '../refs.mjs'

const baseModel={model:'gpt-6-luna',effort:'medium'}
const localModel={model:'gpt-6.3-astra',effort:'high'}
const text='把按钮改成深绿色圆角并加强交互反馈'
const empty={mode:'manual',skills:[]}

// Real HTTP, worker storage and task routing. Both the member and provider catalog are synthetic.
async function kit(t,{reply,available,allowSandbox=false}={}){
  const base=mkdtempSync(join(tmpdir(),'hub-turn-'))
  const root=join(base,'data'),dir=join(base,'example'),skills=join(base,'guides')
  for(const path of [root,dir,skills])mkdirSync(path)
  const guide=(name,body)=>{
    mkdirSync(join(skills,name),{recursive:true})
    writeFileSync(join(skills,name,'SKILL.md'),body)
  }
  guide('codex-frontend-ui','LOCAL_STYLE_SAMPLE')
  guide('claude-frontend-ui','CLAUDE_STYLE_SAMPLE'+'x'.repeat(14000))
  writeFileSync(join(dir,'index.html'),'<button>Start</button>')
  const calls=[]
  const token=randomUUID()
  const headers={'X-AgentHub-Token':token,'Content-Type':'application/json'}
  const availability=()=>available||{codex:true,claude:true,cursor:true,antigravity:true}
  const routes=new Map()
  const setup={
    routes,
    selected:id=>Object.fromEntries(Object.entries(routes.get(id)||{}).map(([agent,r])=>[agent,{model:r.model}])),
    bindings:id=>Object.fromEntries(Object.entries(routes.get(id)||{}).map(([agent,r])=>[agent,r.ticket])),
    claudeOfficial:id=>!routes.get(id)?.claude,
    claudeEffortMap:()=>({'':['low','high'],'claude-sample':['low','high'],'claude-light':[]}),
    choices:id=>({codex:routes.get(id)?.codex?.models||[baseModel.model,localModel.model],
      claude:routes.get(id)?.claude?.models||['claude-sample','claude-light'],cursor:['grok-4.7'],antigravity:['gemini-4-neon-high']}),
    snapshot:()=>({first:false}),close:()=>{}
  }
  let hub,app,origin,id
  const start=async()=>{
    hub=new Hub(root,async o=>{
      calls.push(o)
      return await reply?.(o)??{answer:'synthetic reply',session:o.session||randomUUID(),claudeCleanSession:o.agent==='claude'}
    },{setup,availability,connections:{},skills,useWorker:true,confinementCheck:()=>allowSandbox,
      browseForTask:async()=>{throw Error('No outbound access in this test')}})
    app=createApp({root,port:0,hub,setup,launchToken:token,availabilityFn:availability,diagnosticsFn:()=>({}),webhook:'',key:''})
    origin=await app.listen()
    id=hub.list()[0].id
    assert.ok((await hub.flushPersistence()).ok)
  }
  const close=async()=>{
    if(!hub)return
    await hub.flushPersistence()
    app.close()
    hub.close()
  }
  t.after(async()=>{try{await close()}finally{rmSync(base,{recursive:true,force:true})}})
  await start()
  const post=async(body,status=200)=>{
    const r=await fetch(origin+'/api/action',{method:'POST',headers,body:JSON.stringify({id,...body})})
    const json=await r.json()
    assert.equal(r.status,status,body.action+' '+(json.error||r.statusText))
    return json
  }
  const state=async()=>{
    const response=await fetch(origin+'/api/state?id='+id,{headers})
    assert.equal(response.status,200)
    return (await response.json()).project
  }
  const task=async(taskId,status='done')=>{
    const until=Date.now()+6000
    let item
    do{
      item=(await state()).tasks.find(x=>x.id===taskId)
      if(item?.status===status)return item
      if(item?.status==='failed')break
      await delay(10)
    }while(Date.now()<until)
    assert.fail('Expected '+status+', got '+item?.status+' '+(item?.error||''))
  }
  const create=async(room,title)=>(await post({action:'createConversation',room,title})).conversation
  const model=async(owner,choice,status)=>post({action:'conversationModelSettings',...owner,choice},status)
  const preview=async fields=>(await post({action:'previewTurn',...fields})).preview
  const send=async(fields,p,key=randomUUID())=>(await post({action:'send',key,...fields,...(p?{previewFingerprint:p.fingerprint}:{})})).task
  const bind=(agent,model,models=[model])=>{
    const route={model,models,ticket:randomUUID()}
    routes.set(id,{...routes.get(id),[agent]:route})
    return route
  }
  const noAuth=async body=>(await fetch(origin+'/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,...body})})).status
  return {dir,id,calls,setup,guide,post,state,task,create,model,preview,send,bind,noAuth,
    get hub(){return hub},restart:async()=>{await close();await start()},
    ref:name=>{const {kind,hash}=readRef(hub.project(id),'skill',name,{root,skills});return {kind,name,hash}}}
}
function chat(room='codex',fields={}){return {room,lead:room,mode:'chat',text,...fields}}

test('1C stale plans cannot be submitted, even if the composer has not changed',async t=>{
  const x=await kit(t)
  await x.post({action:'send',key:randomUUID(),...chat(),previewFingerprint:'stale'},400)
  assert.equal(x.calls.length,0)
  assert.equal((await x.state()).tasks.length,0)
})

test('1C API turns never inherit native sessions or disclose their routing ticket',async t=>{
  const x=await kit(t)
  const original=await x.task(await x.send(chat()))
  assert.ok(original.runs[0].session)
  const service=x.bind('codex',baseModel.model)
  const next=await x.task(await x.send(chat()))
  assert.ok(!x.calls[1].session)
  assert.equal(x.calls[1].apiBinding,service.ticket)
  assert.equal(JSON.stringify(next).includes(service.ticket),false)
  assert.equal(next.runs[0].receipt.route,'api')
  assert.equal(next.runs[0].receipt.continuation,'excerpt')
})

test('1C anonymous requests fail, preview is inert and every manual mode stays explicit',async t=>{
  const x=await kit(t)
  const manualRef=x.ref('codex-frontend-ui')
  assert.equal(await x.noAuth({action:'previewTurn',...chat()}),403)
  const rev=x.hub.revision
  const p=await x.preview(chat('codex',{pluginSelection:empty}))
  assert.equal(p.modelSource,'default')
  assert.equal(p.route,'cli')
  assert.equal(p.choice,null)
  assert.equal(p.plugins.mode,'manual')
  assert.deepEqual(p.plugins.skills,[])
  const explicit=await x.preview(chat('codex',{pluginSelection:empty,refs:[manualRef]}))
  assert.deepEqual(explicit.refs,[{kind:'skill',name:manualRef.name}])
  assert.equal(explicit.plugins.skills[0].source,'manual')
  const off=await x.preview(chat('codex',{pluginSelection:{mode:'none',skills:[]}}))
  assert.equal(off.plugins.mode,'none')
  assert.equal(off.plugins.skills.length,0)
  const six=Array.from({length:6},(_,i)=>({kind:'upload',name:i+'.txt',body:'private body'}))
  const full=await x.preview(chat('codex',{refs:six}))
  assert.deepEqual(full.plugins.skills,[])
  assert.equal(full.refs.length,6)
  assert.ok(!JSON.stringify(full).includes('private body'))
  assert.equal(x.hub.revision,rev)
  assert.equal(x.calls.length,0)
  assert.equal((await x.state()).tasks.length,0)
  const task=await x.task(await x.send(chat('codex',{pluginSelection:empty}),p))
  assert.deepEqual(task.runs[0].receipt.skills,[])
  assert.equal(task.runs[0].receipt.continuation,'new')
  assert.doesNotMatch(x.calls[0].prompt,/LOCAL_STYLE_SAMPLE/)
})

test('1C local conversation models survive a restart, preserve old turns and stop wrong native continuation',async t=>{
  const x=await kit(t)
  const a=await x.create('codex','alpha'),b=await x.create('codex','bravo')
  const owner={room:a.room,conversationId:a.id}
  const left=chat('codex',{conversationId:a.id}),right=chat('codex',{conversationId:b.id})
  await x.post({action:'modelSettings',scope:'global',models:{codex:baseModel}})
  assert.equal((await x.preview(left)).modelSource,'global')
  const first=await x.task(await x.send(left))
  await x.model(owner,localModel)
  assert.deepEqual((await x.state()).conversationModels[a.id],localModel)
  await x.restart()
  const p=await x.preview(left)
  assert.equal(p.modelSource,'conversation')
  assert.deepEqual(p.choice,localModel)
  assert.deepEqual((await x.preview(right)).choice,baseModel)
  const second=await x.task(await x.send(left,p))
  assert.equal(second.runs[0].receipt.continuation,'excerpt')
  assert.ok(!x.calls[1].session)
  assert.deepEqual(x.calls[1].choice,localModel)
  assert.deepEqual((await x.task(first.id)).models.codex,baseModel)
  const third=await x.task(await x.send(left))
  assert.equal(third.runs[0].receipt.continuation,'native')
  assert.equal(x.calls[2].session,second.runs[0].session)
  await x.model({room:'claude',conversationId:a.id},null,400)
  await x.model({room:'group'},localModel,400)
  await x.model(owner,{model:'not-installed'},400)
  await x.model(owner,{effort:'high'},400)
  await x.model({room:'claude'},{model:'claude-light',effort:'high'},400)
  await x.model({room:'claude'},{model:'claude-sample',effort:'high'})
  assert.equal((await x.preview(chat('claude'))).modelSource,'conversation')
  await x.model(owner,null)
  await x.post({action:'modelSettings',scope:'project',models:{codex:baseModel}})
  assert.equal((await x.preview(left)).modelSource,'project')
  assert.equal((await x.state()).conversationModels[a.id],undefined)
})

test('1C official Claude remapping, truncation, scope and stale preview use the actual guidance',async t=>{
  const x=await kit(t)
  await x.post({action:'workspace',dir:x.dir})
  await x.post({action:'projectSettings',localAccess:'workspace-write'})
  const fields=chat('claude',{pluginSelection:{mode:'manual',skills:['codex-frontend-ui']}})
  const p=await x.preview(fields)
  assert.equal(p.route,'official')
  assert.match(p.access,/隔离/)
  assert.equal(p.plugins.skills[0].source,'selected')
  assert.equal(p.plugins.skills[0].resolvedName,'claude-frontend-ui')
  assert.equal(p.plugins.skills[0].truncated,true)
  assert.ok(!JSON.stringify(p).includes('STYLE_SAMPLE'))
  x.guide('claude-frontend-ui','NEW_GUIDE')
  await x.post({action:'send',...fields,key:randomUUID(),previewFingerprint:p.fingerprint},400)
  assert.equal(x.calls.length,0)
  const fresh=await x.preview(fields)
  const key=randomUUID()
  const task=await x.task(await x.send(fields,fresh,key))
  assert.equal(task.access.agent,'claude')
  assert.equal(task.access.canWrite,false)
  assert.match(x.calls[0].prompt,/NEW_GUIDE/)
  assert.deepEqual(task.runs[0].receipt.skills,fresh.plugins.skills)
  assert.equal(task.runs[0].receipt.route,'official')
  assert.equal(task.runs[0].receipt.access,x.calls[0].access.safetyNotice)
  assert.notEqual(task.runs[0].modelReported,true)
  x.guide('claude-frontend-ui','CHANGED_AGAIN')
  assert.equal(await x.send(fields,fresh,key),task.id)
  assert.equal(x.calls.length,1)
})

test('1C a route switch with an unchanged model still breaks native resume and keeps API access text only',async t=>{
  const x=await kit(t,{allowSandbox:true})
  await x.post({action:'workspace',dir:x.dir})
  await x.post({action:'projectSettings',localAccess:'workspace-write'})
  await x.post({action:'modelSettings',scope:'project',models:{codex:{model:baseModel.model}}})
  await x.task(await x.send(chat()))
  x.bind('codex',baseModel.model)
  const api=await x.task(await x.send(chat()))
  assert.ok(!x.calls[1].session,'new API request must not inherit a previous CLI session')
  assert.equal(x.calls[1].access.canWrite,false)
  assert.equal(x.calls[1].access.effectiveMode,'isolated')
  assert.equal(api.access.canWrite,false)
  assert.match(api.runs[0].receipt.access,/文本/)
  assert.equal(api.runs[0].receipt.continuation,'excerpt')
  x.setup.routes.clear()
  const back=await x.task(await x.send(chat()))
  assert.equal(back.runs[0].receipt.route,'cli')
  assert.equal(back.runs[0].receipt.continuation,'excerpt')
  assert.ok(!x.calls[2].session)
})

test('1C conversation binding is invalidated on API replacement and never mutates the service defaults',async t=>{
  const x=await kit(t)
  const owner={room:'codex'}
  const service=x.bind('codex','api-normal',['api-normal','api-fast'])
  await x.model(owner,{model:'api-fast',effort:'high'},400)
  await x.model(owner,{model:'api-fast'})
  assert.equal(service.model,'api-normal')
  const planned=await x.preview(chat())
  assert.equal(planned.modelSource,'conversation')
  assert.equal(planned.choice.model,'api-fast')
  assert.equal(JSON.stringify(planned).includes(service.ticket),false)
  x.bind('codex','api-normal',['api-normal','api-fast'])
  await x.post({action:'send',key:randomUUID(),...chat(),previewFingerprint:planned.fingerprint},400)
  await x.post({action:'previewTurn',...chat()},400)
  await x.model(owner,null)
  assert.equal((await x.preview(chat())).modelSource,'route')
  assert.equal(x.calls.length,0)
})

test('1C visual preview, actual planner and stop preserve manual zero while automatic matching stays available',async t=>{
  const first=Promise.withResolvers()
  const release=Promise.withResolvers()
  t.after(()=>release.resolve())
  const x=await kit(t,{reply:async()=>{first.resolve();await release.promise;throw Error('synthetic end of test')}})
  await x.post({action:'workspace',dir:x.dir})
  const fields={mode:'visual',room:'group',lead:'codex',peer:'cursor',text,confirmTest:true,
    visual:{entry:'index.html',pick:{tag:'button',selector:'button',text:'Start'}},pluginSelection:empty}
  const p=await x.preview(fields)
  assert.deepEqual(p.plugins.skills,[])
  assert.equal(p.plugins.mode,'manual')
  const auto=await x.preview({...fields,pluginSelection:{mode:'auto',skills:[]}})
  assert.equal(auto.plugins.skills[0].source,'auto')
  assert.equal(auto.plugins.skills[0].name,'codex-frontend-ui')
  await x.post({action:'send',key:randomUUID(),...fields,previewFingerprint:auto.fingerprint},400)
  assert.equal(x.calls.length,0)
  const id=await x.send(fields,p)
  await Promise.race([first.promise,delay(5000,null,{ref:false}).then(()=>assert.fail('Planner did not start'))])
  const running=await x.task(id,'running')
  assert.equal(running.plugins.mode,'manual')
  assert.deepEqual(running.runs[0].receipt.skills,[])
  assert.equal(running.runs[0].receipt.route,'cli')
  assert.doesNotMatch(x.calls[0].prompt,/LOCAL_STYLE_SAMPLE/)
  await x.post({action:'stop',task:id})
  await x.task(id,'stopped')
  assert.equal(readFileSync(join(x.dir,'index.html'),'utf8'),'<button>Start</button>')
})

test('1C explicit references are rechecked, and a rejected preview cannot retire pending approval',async t=>{
  const x=await kit(t,{allowSandbox:true,reply:o=>{
    if(o.access.canWrite)writeFileSync(join(o.access.writableDir,'index.html'),'<button>New</button>')
    return {answer:'draft',session:randomUUID()}
  }})
  await x.post({action:'workspace',dir:x.dir})
  await x.post({action:'projectSettings',localAccess:'workspace-write'})
  const first=await x.task(await x.send(chat()),process.platform==='darwin'?'approval':'done')
  const fields=chat('codex',{parent:first.id,refs:[x.ref('codex-frontend-ui')]})
  const preview=await x.preview(fields)
  assert.equal((await x.task(first.id,first.status)).status,first.status)
  x.guide('codex-frontend-ui','different content')
  await x.post({action:'send',key:randomUUID(),...fields,previewFingerprint:preview.fingerprint},400)
  assert.equal((await x.task(first.id,first.status)).status,first.status)
  assert.equal(x.calls.length,1)
  assert.equal((await x.state()).tasks.length,1)
  assert.equal(readFileSync(join(x.dir,'index.html'),'utf8'),'<button>Start</button>')
})

test('1C a confirmed queued preview uses the chosen model and guide snapshot, even after settings change',async t=>{
  const x=await kit(t,{reply:o=>({answer:'queued',model:'provider-confirmed',modelReported:true,session:o.session||randomUUID()})})
  x.hub.queueReady=false
  await x.model({room:'claude'},{model:'claude-sample',effort:'high'})
  const fields=chat('claude')
  const p=await x.preview(fields)
  assert.equal(p.plugins.skills[0].source,'auto')
  const id=await x.send(fields,p)
  const queued=await x.task(id,'queued')
  assert.ok(!JSON.stringify(queued).includes('CLAUDE_STYLE_SAMPLE'))
  await x.model({room:'claude'},{model:'claude-light'})
  x.guide('claude-frontend-ui','POST_QUEUE_CHANGES')
  x.hub.startQueue()
  const task=await x.task(id)
  assert.match(x.calls[0].prompt,/CLAUDE_STYLE_SAMPLE/)
  assert.doesNotMatch(x.calls[0].prompt,/POST_QUEUE_CHANGES/)
  assert.equal(x.calls[0].choice.model,'claude-sample')
  const run=task.runs[0]
  assert.equal(run.modelReported,true)
  assert.equal(run.model,'provider-confirmed')
  assert.deepEqual(run.receipt.skills,p.plugins.skills)
  assert.match(run.requestedModel,/claude-sample/)
})

test('1C explicit preview never reads a typed path or sends any API request',async t=>{
  const fs=(await import('node:fs')).default
  const {syncBuiltinESMExports}=await import('node:module')
  const x=await kit(t)
  const path=join(x.dir,'selected.txt')
  writeFileSync(path,'CONTENT_SHOULD_NOT_BE_PREVIEWED')
  const fields=chat('codex',{text:'请参考 '+path+' 检查'})
  let reads=0
  const read=fs.readFileSync
  const mock=t.mock.method(fs,'readFileSync',function(file,...args){
    if(file===path)reads++
    return read.call(this,file,...args)
  })
  syncBuiltinESMExports()
  try{
    const p=await x.preview(fields)
    assert.equal(reads,0)
    assert.equal(p.refs.length,0)
    assert.ok(!JSON.stringify(p).includes(path))
    assert.equal(x.calls.length,0)
    await x.task(await x.send(fields,p))
    assert.ok(reads>0)
    assert.match(x.calls[0].prompt,/CONTENT_SHOULD_NOT_BE_PREVIEWED/)
  }finally{
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('1C a rebound route cannot silently take an already queued request',async t=>{
  const x=await kit(t)
  x.hub.queueReady=false
  x.bind('codex',baseModel.model)
  const fields=chat()
  const id=await x.send(fields,await x.preview(fields))
  x.bind('codex',baseModel.model)
  x.hub.startQueue()
  const task=await x.task(id,'failed')
  assert.equal(x.calls.length,0)
  assert.match(task.error,/切换|变化/)
  assert.equal(task.runs[0].receipt,undefined)
})

test('1C review is scoped to actual callers, member selection, turn content and access',async t=>{
  const x=await kit(t)
  for(const mode of ['image','external','engineering','autonomous'])await x.post({action:'previewTurn',...chat('codex',{room:'group',mode})},400)
  for(const mode of ['relay','parallel','write','team']){
    const fields=chat('codex',{room:'group',mode,peer:'cursor'})
    if(mode==='team')fields.teamConfig={lead:'codex',strategy:'all',seats:[{agent:'codex',focus:''},{agent:'cursor',focus:''}]}
    const p=await x.preview(fields)
    assert.equal(p.lead,'codex')
    assert.equal(p.mode,mode)
    await x.post({action:'send',...fields,text:'changed',key:randomUUID(),previewFingerprint:p.fingerprint},400)
  }
  assert.equal(x.calls.length,0)
  const p=await x.preview(chat())
  await x.post({action:'workspace',dir:x.dir})
  await x.post({action:'send',...chat(),key:randomUUID(),previewFingerprint:p.fingerprint},400)
  assert.equal((await x.state()).tasks.length,0)
})

test('1C legacy chat retry keys cannot hide a different reviewed payload',async t=>{
  const x=await kit(t)
  const fields=chat('codex',{pluginSelection:empty})
  const p=await x.preview(fields),key=randomUUID()
  const id=await x.send(fields,p,key)
  await x.task(id)
  const automatic=await x.preview(chat())
  await x.post({action:'send',...chat(),key,previewFingerprint:automatic.fingerprint},400)
  assert.equal(x.calls.length,1)
  assert.equal(await x.send(fields,p,key),id)
})

test('1C preview rejects stale saved choices against the current member catalog',async t=>{
  const x=await kit(t)
  await x.post({action:'modelSettings',scope:'project',models:{codex:baseModel}})
  const prev=x.setup.choices
  x.setup.choices=id=>({...prev(id),codex:[localModel.model]})
  await x.post({action:'previewTurn',...chat()},400)
  assert.equal(x.calls.length,0)
  await x.post({action:'modelSettings',scope:'project',models:{codex:localModel}})
  const p=await x.preview(chat())
  assert.deepEqual(p.choice,localModel)
})

test('1C remapping cannot exceed the aggregate budget after the preview is resolved',async t=>{
  const x=await kit(t)
  x.guide('codex-page-testing','short')
  x.guide('claude-page-testing','y'.repeat(14000))
  const both=chat('claude',{text:'前端页面测试与回归'})
  const p=await x.preview(both)
  const totalBytes=p.plugins.skills.reduce((sum,guide)=>sum+guide.chars,0)
  assert.ok(totalBytes<=12288,'Mapped automatic guides exceed the 12 KiB limit')
  const task=await x.task(await x.send(both,p))
  assert.deepEqual(task.runs[0].receipt.skills,p.plugins.skills)
})

test('1C an interrupted turn keeps its confirmed guides when explicitly resumed after restart',async t=>{
  let attempts=0
  const entered=Promise.withResolvers()
  const x=await kit(t,{reply:async o=>{
    if(++attempts===1){
      entered.resolve()
      await new Promise(resolve=>o.signal.addEventListener('abort',resolve,{once:true}))
    }
    return {answer:'completed',session:randomUUID()}
  }})
  const fields=chat('claude',{pluginSelection:{mode:'manual',skills:['codex-frontend-ui']}})
  const preview=await x.preview(fields)
  const id=await x.send(fields,preview)
  await Promise.race([entered.promise,delay(5000,null,{ref:false}).then(()=>assert.fail('Runner did not start'))])
  await x.restart()
  const before=await x.task(id,'interrupted')
  assert.equal(attempts,1)
  assert.ok(!JSON.stringify(before).includes('CLAUDE_STYLE_SAMPLE'))
  x.guide('claude-frontend-ui','CHANGED_AFTER_RESTART')
  await x.post({action:'resume',task:id})
  const after=await x.task(id)
  assert.equal(attempts,2)
  assert.deepEqual(after.runs.at(-1).receipt.skills,preview.plugins.skills)
  assert.match(x.calls[1].prompt,/CLAUDE_STYLE_SAMPLE/)
  assert.doesNotMatch(x.calls[1].prompt,/CHANGED_AFTER_RESTART/)
})

test('1C remapped manual guidance respects selected and explicitly referenced byte limits separately',async t=>{
  const x=await kit(t)
  const slugs=['frontend-ui','page-testing','debug','code-review']
  for(const slug of slugs){
    x.guide('codex-'+slug,'small')
    x.guide('claude-'+slug,'x'.repeat(50000))
  }
  const selected=count=>chat('claude',{pluginSelection:{mode:'manual',skills:slugs.slice(0,count).map(slug=>'codex-'+slug)}})
  const explicit=count=>chat('claude',{pluginSelection:empty,refs:slugs.slice(0,count).map(slug=>x.ref('codex-'+slug))})
  await x.post({action:'previewTurn',...selected(4)},400)
  await x.post({action:'previewTurn',...explicit(2)},400)
  assert.equal((await x.preview(selected(3))).plugins.skills.length,3)
  assert.equal((await x.preview(explicit(1))).plugins.skills.length,1)
  assert.equal(x.calls.length,0)
})

test('Tool reports are paired per invocation; command text, output and provider identifiers stay private across restart',async t=>{
 const {runAgent}=await import('../agents.mjs')
 const events=[
  {type:'thread.started',thread_id:'sample-call-session'},
  {type:'item.started',item:{type:'command_execution',id:'private-id',command:'private-command'}},
  {type:'item.started',item:{type:'command_execution',id:'private-id'}},
  {type:'item.started',item:{type:'file_change',id:'unresolved'}},
  {type:'item.completed',item:{type:'command_execution',id:'private-id',exit_code:1,aggregated_output:'private-output'}},
  {type:'item.completed',item:{type:'agent_message',text:'completed sample'}},
  {type:'turn.completed'}
 ]
 const x=await kit(t,{reply:o=>runAgent({...o,program:exe})})
 const exe=join(x.dir,'test-helper.mjs')
 writeFileSync(exe,'#!'+process.execPath+'\nprocess.stdin.resume()\n'+events.map(m=>'console.log('+JSON.stringify(JSON.stringify(m))+')').join('\n')+'\n',{mode:0o755})
 const id=await x.send(chat('codex',{text:'sample'}))
 const row=await x.task(id)
 const expected=[{category:'command',status:'failed'},{category:'file',status:'unknown'}]
 assert.deepEqual(row.runs[0].receipt.tools,expected)
 await x.restart()
 const stored=await x.task(id)
 assert.deepEqual(stored.runs[0].receipt.tools,expected)
 assert.doesNotMatch(JSON.stringify(stored),/private-id|private-command|private-output|unresolved/)
})
