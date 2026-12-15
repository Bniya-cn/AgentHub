import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {createApp} from '../server.mjs'
import {Setup} from '../setup.mjs'

function data(t){
 const dir=mkdtempSync(join(tmpdir(),'agenthub-onboarding-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return dir
}
test('手动路径校验、重新启动、断开与重新检测',async t=>{
 const root=data(t),setup=new Setup(root,{find:()=>undefined})
 assert.equal(setup.snapshot('p').first,true)
 assert.ok(!setup.available('p').codex)
 await assert.rejects(setup.command('p',{op:'path',agent:'codex',path:process.execPath,confirm:true}))
 if(process.platform!=='win32'){
  const path=join(root,'codex')
  writeFileSync(path,'#!/bin/sh\necho codex-cli 1.0\n')
  await assert.rejects(setup.command('p',{op:'path',agent:'codex',path,confirm:true}))
  chmodSync(path,0o700)
  await setup.command('p',{op:'path',agent:'codex',path,confirm:true})
  const fresh=new Setup(root,{find:()=>undefined})
  assert.equal(fresh.resolve('codex'),path)
  rmSync(path)
  assert.equal(fresh.available('p').codex,false)
 }
 await setup.command('p',{op:'finish'})
 assert.equal(new Setup(root).snapshot('p').first,false)
})
test('API 认证、模型绑定、项目隔离、撤销和真实工作群入口',async t=>{
 const root=mkdtempSync(join(tmpdir(),'agenthub-api-')),received=[]
 const backend=createServer(async(req,res)=>{
   if(req.headers.authorization!=='Bearer local-test-only'){res.writeHead(401);res.end('local-test-only');return}
   if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'unit-llm'},{id:'second'}]}));return}
   assert.equal(req.url,'/v1/chat/completions')
   let s='';for await(const c of req)s+=c
   const b=JSON.parse(s);received.push(b)
   res.end(JSON.stringify({model:b.model,choices:[{message:{content:'完成了。'}}]}))
 })
 await new Promise(done=>backend.listen(0,'127.0.0.1',done))
 const app=createApp({root,port:0,setup:new Setup(root,{find:()=>undefined})})
 t.after(()=>{
  app.close()
  backend.closeAllConnections()
  backend.close()
  rmSync(root,{recursive:true,force:true,maxRetries:4})
 })
 await app.listen()
 const id=app.hub.list()[0].id,other=app.hub.create('空项目')
 const post=async body=>{
  const r=await fetch(app.origin+'/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-AgentHub':'local'},body:JSON.stringify({id,action:'setup',confirm:true,...body})})
  return {code:r.status,body:await r.json()}
 }
 const endpoint='http://127.0.0.1:'+backend.address().port+'/v1'
 assert.equal((await post({op:'connect',endpoint,token:'wrong'})).code,400)
 assert.equal((await post({op:'connect',endpoint:'http://example.org/v1',token:'a'})).code,400)
 const auth=await post({op:'connect',endpoint,token:'local-test-only'})
 assert.deepEqual(auth.body.models,['unit-llm','second'])
 assert.ok(!JSON.stringify(auth).includes('local-test-only'))
 const attach={op:'bind',ticket:auth.body.ticket,agents:['codex','cursor'],model:'unit-llm'}
 assert.equal((await post({...attach,id:other})).code,400)
 assert.equal((await post({...attach,model:'unknown'})).code,400)
 assert.equal((await post(attach)).code,200)
 assert.equal((await post({action:'send',key:'one',room:'group',lead:'codex',peer:'cursor',text:'校对活动',mode:'parallel'})).code,200)
 for(let n=0;n<100&&app.hub.get(id).tasks[0].status==='running';n++)await new Promise(r=>setTimeout(r,10))
 const job=app.hub.get(id).tasks[0]
 assert.equal(job.status,'done',job.error)
 assert.equal(received.length,3)
 assert.ok(received.every(x=>x.model==='unit-llm'))
 const state=async pid=>(await fetch(app.origin+'/api/state?id='+pid,{headers:{'X-AgentHub':'local'}})).json()
 assert.equal((await state(other)).available.cursor,false)
 assert.equal((await state(id)).available.cursor,true)
 const trial=await post({op:'start',agents:['codex','cursor'],key:'trial',text:'只输出一句邀请语'})
 assert.equal(trial.code,200)
 const fresh=app.hub.get(trial.body.id)
 assert.equal(fresh.teamConfig.seats.length,2)
 assert.equal(fresh.userMode,'vibe')
 for(let n=0;n<100&&app.hub.get(trial.body.id).tasks[0].status==='running';n++)await new Promise(r=>setTimeout(r,10))
 const started=app.hub.get(trial.body.id).tasks[0]
 assert.equal(started.status,'done',started.error)
 assert.deepEqual(started.runs.map(r=>r.role),['方案一','方案二','合稿'])
 assert.equal(received.length,6)
 assert.ok(received.slice(3).every(b=>!b.messages[1].content.includes('校对活动')))
 assert.match(received.at(-1).messages[1].content,/完成了。/)
 assert.ok(!JSON.stringify(await state(id)).includes('local-test-only'))
 assert.ok(!readFileSync(join(root,'projects.sqlite')).includes('local-test-only'))
 await post({op:'disconnect',agent:'cursor'})
 assert.equal((await state(id)).available.cursor,false)
 assert.equal((await state(trial.body.id)).available.cursor,true)
 assert.equal(new Setup(root,{find:()=>undefined}).available(id).cursor,false)
})
