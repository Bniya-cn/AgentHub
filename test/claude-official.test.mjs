import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Setup} from '../setup.mjs'
import {Hub} from '../hub.mjs'
import {cliArgs} from '../agents.mjs'
import * as ui from '../public/hub100.js'

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'agenthub-claude-'))
 const path=join(root,'claude')
 const setup=new Setup(root,{find:()=>path})
 t.after(()=>{setup.close();rmSync(root,{recursive:true,force:true})})
 return {root,path,setup}
}
test('official Claude uses CLI defaults and reports actual model', {skip:process.platform==='win32'},async t=>{
 const {path,setup}=fixture(t)
 writeFileSync(path,`#!/usr/bin/env node
if(process.argv[2]==='auth')console.log(JSON.stringify({loggedIn:true,apiProvider:'firstParty'}))
else if(process.argv.includes('--input-format'))process.stdin.once('data',b=>{
 const req=JSON.parse(b)
 console.log(JSON.stringify({type:'control_response',request_id:req.request_id,response:{subtype:'success',request_id:req.request_id,response:{models:[{value:'default',resolvedModel:'claude-opus-test'},{value:'opus',resolvedModel:'claude-opus-test'},{value:'sonnet',resolvedModel:'claude-sonnet-test'},{value:'deepseek-x'}]}}}))
})
else console.log(JSON.stringify({type:'result',result:'完成',session_id:'one',modelUsage:{'claude-opus-test':{}}}))
`,{mode:0o700})
 const actual=await setup.refresh('claude')
 assert.deepEqual(actual.models,['claude-opus-test','claude-sonnet-test'])
 assert.equal(setup.claudeOfficial('p'),true)
 assert.equal(cliArgs({agent:'claude',official:true}).includes('--model'),false)
 const reply=await setup.invoke({agent:'claude',projectId:'p',signal:new AbortController().signal,cwd:tmpdir(),prompt:'Connection check.',localize:false})
 assert.equal(reply.model,'claude-opus-test')
 assert.equal(reply.provider,'Anthropic')
 setup.routes.set('p',{claude:{ticket:'test',model:'deepseek-x',models:['deepseek-x'],endpoint:'https://api.deepseek.com'}})
 assert.equal(setup.claudeOfficial('p'),false)
 assert.equal(setup.claudeOfficial('q'),true)
})
test('official lead delegates, receives work, reviews and summarizes, DeepSeek remains isolated',async t=>{
 const {root,setup}=fixture(t),calls=[]
 setup.claudeOfficial=id=>!setup.routes.get(id)?.claude
 const hub=new Hub(root,async o=>{
  calls.push(o)
  return {answer:'交付结果',session:o.session||crypto.randomUUID(),assignments:[{agent:'codex',job:'实现功能'}]}
 },{setup,availability:()=>({claude:true,codex:true})})
 t.after(()=>hub.close())
 const id=hub.list()[0].id
 hub.defaults.set('global',{claude:{model:'deepseek-flash'}})
 assert.equal(hub.effectiveModels(id).claude,undefined)
 assert.equal(hub.get(id).teamConfig.lead,'claude')
 hub.submit(id,{key:'test',mode:'team',room:'group',lead:'claude',text:'请 Codex 实现功能'})
 await new Promise(r=>setImmediate(r))
 assert.equal(hub.get(id).tasks[0].status,'done')
 assert.equal(calls[0].agent,'claude')
 assert.equal(calls.at(-1).agent,'claude')
 assert.ok(calls.some(c=>c.agent==='codex'&&c.prompt.includes('实现功能')))
 assert.doesNotMatch(calls[0].prompt,/你是执行成员|claude（DeepSeek）/)
 const config=hub.get(id).teamConfig
 hub.configure(id,config)
 setup.routes.set(id,{claude:{ticket:'ds',model:'deepseek-x'}})
 assert.notEqual(hub.get(id).teamConfig.lead,'claude')
 assert.throws(()=>hub.configure(id,config),/DeepSeek/)
})
test('UI permits only official Claude as chair or reviewer',()=>{
 ui.setClaudeOfficial(true)
 try{
  assert.equal(ui.normalizeTeamConfig({lead:'claude',seats:[{agent:'claude'}]}).lead,'claude')
  assert.equal(ui.pickPeerAgent('cursor','claude'),'claude')
 }finally{ui.setClaudeOfficial(false)}
 assert.notEqual(ui.pickPeerAgent('cursor','claude'),'claude')
})
test('English assignments and review content travel between members, Chinese stays on screen',async t=>{
 const {root,setup}=fixture(t),calls=[]
 setup.claudeOfficial=()=>true
 const hub=new Hub(root,async o=>{
  calls.push(o)
  if(o.structured==='plan')return {answer:'检查 API',handoffEn:'Inspect the API',assignments:[{agent:'codex',label:'实现',job:'检查 getUser()',jobEn:'Check getUser()'}]}
  return {answer:'已核对 getUser()',handoffEn:'Verified getUser()'}
 },{setup,availability:()=>({claude:true,codex:true})})
 t.after(()=>hub.close())
 const id=hub.list()[0].id
 hub.submit(id,{key:'bi',mode:'team',room:'group',lead:'claude',text:'检查 API'})
 await new Promise(r=>setImmediate(r))
 const task=hub.get(id).tasks[0]
 assert.match(calls[1].prompt,/Check getUser\(\)/)
 assert.match(calls.at(-1).prompt,/Verified getUser\(\)/)
 assert.equal(task.assignments[0].job,'检查 getUser()')
 assert.equal(task.runs[1].answer,'已核对 getUser()')
 assert.doesNotMatch(JSON.stringify(task.runs),/Verified getUser/)
})
test('localize English answers, questions and progress without translating code or private workflow fields',async()=>{
 const {localizeReply}=await import('../setup.mjs')
 const reply={answer:'The request failed. Retry `getUser()` in src/user.ts.\n```ts\ngetUser()\n```',question:{prompt:'Which environment should I use?',options:['Use production','Use staging']},handoffEn:'Retry getUser()',content:'doNotTranslate()',session:'original'}
 const progress=[{kind:'basis',text:'Checking the fallback.'}]
 let count=0
 await localizeReply(reply,progress,async rows=>{
  count++
  assert.doesNotMatch(JSON.stringify(rows),/getUser|doNotTranslate|src\/user.ts/)
  return {data:{translations:rows.map(str=>str.replace('The request failed. Retry','请求失败。重试').replace(' in ',' 位于 ').replace('Which environment should I use?','选择哪个环境？').replace('Use production','生产环境').replace('Use staging','预发布环境').replace('Checking the fallback.','正在检查备用方案。'))},input:15,output:7}
 })
 assert.equal(count,1)
 assert.match(reply.answer,/请求失败。重试 `getUser\(\)` 位于 src\/user.ts/)
 assert.ok(reply.answer.endsWith('```ts\ngetUser()\n```'))
 assert.equal(reply.handoffEn,'Retry getUser()')
 assert.deepEqual(reply.question.options,['生产环境','预发布环境'])
 assert.equal(reply.content,'doNotTranslate()')
 assert.equal(reply.session,'original')
 assert.equal(progress[0].text,'正在检查备用方案。')
 assert.equal(reply.translation.status,'done')
 await localizeReply({answer:'请用 Claude Code 运行 `npm test`。'},[],async()=>{count++})
 assert.equal(count,1)
})
test('translation failures retain original text, cancellation propagates',async()=>{
 const {localizeReply}=await import('../setup.mjs')
 const reply={answer:'Please open `src/app.ts` to check the file.'}
 await localizeReply(reply,[],async()=>({data:{translations:['译文丢失了代码']}}))
 assert.equal(reply.answer,'Please open `src/app.ts` to check the file.')
 assert.equal(reply.translation.status,'failed')
 const ctrl=new AbortController()
 await assert.rejects(localizeReply(reply,[],async()=>{ctrl.abort();throw Error('cancel')},ctrl.signal),/abort/i)
})
test('official claude effort inherits global model cleanly and rejects unsupported effort levels',async t=>{
 const root=mkdtempSync(join(tmpdir(),'agenthub-claude-effort-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const effortMap={
  '':['low','medium','high','xhigh','max'],
  'claude-opus-5-6':['low','medium','high','xhigh','max'],
  'claude-opus-4-6':['low','medium','high','max'],
  'claude-haiku-4-5-20251001':[]
 }
 const setup={
  claudeOfficial:()=>true,
  choices:()=>({claude:['claude-opus-5-6','claude-opus-4-6','claude-haiku-4-5-20251001'],codex:['gpt-6.3-astra'],cursor:['grok-4.7'],antigravity:['gemini-4-neon-high']}),
  claudeEffortMap:()=>effortMap,
  selected:()=>({})
 }
 const hub=new Hub(root,async()=>({answer:'ok'}),{setup,availability:()=>({claude:true})})
 t.after(()=>hub.close())
 const id=hub.list()[0].id
 // 1) Global sets model + effort, project overrides only effort -> keeps global model + project effort
 hub.setModels(id,'global',{claude:{model:'claude-opus-5-6',effort:'high'}})
 hub.setModels(id,'project',{claude:{effort:'max'}})
 assert.deepEqual(hub.effectiveModels(id).claude,{model:'claude-opus-5-6',effort:'max'})
 // 2) Global sets xhigh, project overrides only model to opus-4-6 (no xhigh) -> drops unsupported global effort
 hub.setModels(id,'global',{claude:{model:'claude-opus-5-6',effort:'xhigh'}})
 hub.setModels(id,'project',{claude:{model:'claude-opus-4-6'}})
 assert.deepEqual(hub.effectiveModels(id).claude,{model:'claude-opus-4-6'})
 // 3) Global sets haiku-4-5 (no effort), project setting effort without model is rejected
 hub.setModels(id,'global',{claude:{model:'claude-haiku-4-5-20251001'}})
 assert.throws(()=>hub.setModels(id,'project',{claude:{effort:'high'}}),/思考强度/)
})
