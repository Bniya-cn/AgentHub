import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync,linkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {readRef} from '../refs.mjs'
import {cliArgs} from '../agents.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const before='export const free = n => n < 2;\n',after=before.replace('<','<=')
function fixture(t,runner){
 const options={availability:()=>({codex:true,cursor:true,antigravity:true,claude:false})}
 const root=mkdtempSync(join(tmpdir(),'hub-review-')),dir=join(root,'repo'),file=join(dir,'fee.mjs')
 mkdirSync(join(dir,'.git'),{recursive:true})
 writeFileSync(file,before)
 let hub=new Hub(root,runner,options)
 const id=hub.list()[0].id
 t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
 hub.link(id,dir)
 const ref=readRef(hub.project(id),'file','fee.mjs',{root})
 const send=(key='job',refs=[ref])=>hub.submit(id,{key,refs,room:'group',mode:'engineering',lead:'antigravity',peer:'cursor',text:'2 也免费'})
 return {get hub(){return hub},id,dir,file,send,ref,reopen(){hub.close();hub=new Hub(root,runner,options)},task:()=>hub.get(id).tasks.at(-1),read:()=>readFileSync(file,'utf8')}
}
const ok=async o=>o.agent==='cursor'?{answer:'边界符合',content:'approve'}:{answer:'包含边界',content:after}
test('真实文件：看到修改后再复核，重启待审批，写回和撤回不污染工作台文档',async t=>{
 const calls=[]
 const x=fixture(t,async o=>{calls.push(o);return ok(o)})
 const task=x.send()
 await tick()
 assert.deepEqual(calls.map(o=>o.agent),['antigravity','cursor'])
 assert.ok(calls[1].prompt.includes('n <= 2'))
 assert.equal(x.read(),before)
 x.reopen()
 assert.equal(x.task().status,'approval')
 x.hub.decide(x.id,task,'approve')
 assert.equal(x.read(),after)
 assert.equal(x.hub.get(x.id).versions.length,1)
 assert.throws(()=>x.hub.decide(x.id,task,'approve'))
 x.hub.undo(x.id,task)
 assert.equal(x.read(),before)
 assert.throws(()=>x.hub.undo(x.id,task))
})
test('引用范围、审批前冲突和撤回冲突均阻止覆盖',async t=>{
 const x=fixture(t,ok)
 assert.throws(()=>x.send('bad',[]))
 assert.throws(()=>x.send('upload',[{...x.ref,kind:'upload'}]))
 const task=x.send()
 await tick()
 writeFileSync(x.file,'new work')
 assert.throws(()=>x.hub.decide(x.id,task,'approve'),/变化/)
 assert.equal(x.read(),'new work')
 x.hub.decide(x.id,task,'reject')
 writeFileSync(x.file,before)
 const next=x.send('next')
 await tick()
 x.hub.decide(x.id,next,'approve')
 writeFileSync(x.file,'other work')
 assert.throws(()=>x.hub.undo(x.id,next),/变化/)
 assert.equal(x.read(),'other work')
})
test('语法错误自动返工一次，复核不通过不允许审批',async t=>{
 let calls=0
 const x=fixture(t,async o=>{calls++;return o.agent==='cursor'?{answer:'不符合需求',content:'reject'}:{answer:'修订',content:calls===1?'const =':after}})
 const task=x.send()
 await tick()
 assert.equal(calls,3)
 assert.equal(x.task().status,'failed')
 assert.throws(()=>x.hub.decide(x.id,task,'approve'))
 assert.equal(x.read(),before)
})
test('仅工程模式为 Antigravity 启用 gemini-4-neon-xhigh，其他模式与成员不变',async t=>{
 const engArgs=cliArgs({agent:'antigravity',team:true,engineering:true})
 assert.equal(engArgs[engArgs.indexOf('--model')+1],'gemini-4-neon-xhigh')
 const teamArgs=cliArgs({agent:'antigravity',team:true,engineering:false})
 assert.equal(teamArgs[teamArgs.indexOf('--model')+1],'gemini-4-neon-high')
 const chatArgs=cliArgs({agent:'antigravity',team:false,engineering:false})
 assert.equal(chatArgs.includes('--model'),false)
 const cxArgs=cliArgs({agent:'codex',team:true,engineering:true})
 assert.equal(cxArgs[cxArgs.indexOf('-m')+1],'gpt-6.3-astra')
 assert.equal(cxArgs.includes('gemini-4-neon-xhigh'),false)
 const claudeArgs=cliArgs({agent:'claude',team:true,engineering:true})
 assert.equal(claudeArgs[claudeArgs.indexOf('--model')+1],'deepseek-flash[1m]')
 const calls=[]
 const x=fixture(t,async o=>{calls.push(o);return o.agent==='cursor'?{answer:'同意',content:'approve'}:{answer:'完成',content:after,assignments:[],handoff:'查一下'}})
 x.send('eng')
 await tick()
 assert.equal(calls[0].engineering,true)
 assert.equal(calls[0].team,true)
 x.hub.submit(x.id,{key:'team1',room:'group',mode:'team',lead:'antigravity',text:'讨论方案'})
 await tick()
 assert.equal(calls[2].engineering,false)
 assert.equal(calls[2].team,true)
 x.hub.submit(x.id,{key:'chat1',room:'group',mode:'chat',lead:'antigravity',text:'简答'})
 await tick()
 assert.equal(calls.at(-1).engineering,false)
 assert.equal(calls.at(-1).team,false)
})
test('工程绑定校验、高危文件、链接防护与切换工程后禁止撤回',async t=>{
 const x=fixture(t,ok)
 const base=join(x.dir,'..')
 const plainDir=join(base,'no-git'),otherRepo=join(base,'other-repo'),symGitRepo=join(base,'sym-git')
 mkdirSync(plainDir,{recursive:true})
 mkdirSync(join(otherRepo,'.git'),{recursive:true})
 mkdirSync(symGitRepo,{recursive:true})
 symlinkSync(join(otherRepo,'.git'),join(symGitRepo,'.git'),process.platform==='win32'?'junction':'dir')
 assert.throws(()=>x.hub.link(x.id,'relative/path'),/绝对路径/)
 assert.throws(()=>x.hub.link(x.id,join(base,'missing-dir')),/找不到该目录/)
 // W2: Ordinary non-Git folders are now bindable as workspaces (with workspaceIsGit=false), while $HOME/forbidden dirs are rejected.
 x.hub.link(x.id,plainDir)
 assert.equal(x.hub.get(x.id).workspaceIsGit,false)
 x.hub.link(x.id,x.dir)
 assert.equal(x.hub.get(x.id).workspaceIsGit,true)
 for(const name of ['AGENTS.md','CLAUDE.md','GEMINI.md','PROJECT-HANDOFF.md']){
  writeFileSync(join(x.dir,name),'# rule\n')
  const r=readRef(x.hub.project(x.id),'file',name,{root:base})
  assert.throws(()=>x.send('block-'+name,[r]),/普通源文件/)
 }
 const task=x.send('ok1')
 await tick()
 assert.throws(()=>x.hub.link(x.id,''),/先处理/)
 assert.throws(()=>x.hub.link(x.id,otherRepo),/先处理/)
 const hard=join(x.dir,'hardcopy.mjs')
 linkSync(x.file,hard)
 assert.throws(()=>x.hub.decide(x.id,task,'approve'),/变化/)
 rmSync(hard)
 writeFileSync(x.file,'')
 assert.throws(()=>x.hub.decide(x.id,task,'approve'),/变化/)
 writeFileSync(x.file,before)
 x.hub.decide(x.id,task,'approve')
 assert.equal(x.read(),after)
 x.hub.link(x.id,otherRepo)
 assert.throws(()=>x.hub.undo(x.id,task),/关联工程已变化/)
 x.hub.link(x.id,'')
 assert.equal(x.hub.get(x.id).workspace,undefined)
 assert.throws(()=>x.send('unlinked-empty',[]),/关联工程/)
 assert.throws(()=>x.send('unlinked-ref'),/没有关联/)
})
test('复核打回自动返工成功、未改动自动返工、审批退回与停止重启幂等均不误写',async t=>{
 const after2=before.replace('< 2','<= 2 /* ok */')
 let leadTurns=0,peerTurns=0
 const x=fixture(t,async o=>{
  if(o.agent==='cursor'){
   peerTurns++
   return peerTurns===1?{answer:'请补充注释',content:'reject'}:{answer:'修订合理',content:' APPROVE '}
  }
  leadTurns++
  if(leadTurns===3)return {answer:'忘记改了',content:before}
  return {answer:'第 '+leadTurns+' 版',content:leadTurns===1?after:after2}
 })
 const t1=x.send('rework-pass')
 assert.equal(x.send('rework-pass'),t1)
 await tick()
 assert.deepEqual(x.task().runs.map(r=>r.role),['实现','复核','修订','复核'])
 assert.equal(x.task().status,'approval')
 assert.equal(x.read(),before)
 assert.throws(()=>x.hub.submit(x.id,{key:'wrong-return',room:'group',mode:'write',lead:'codex',peer:'cursor',parent:t1,text:'改文档'}),/先确认/)
 const t2=x.hub.submit(x.id,{key:'eng-return',refs:[x.ref],room:'group',mode:'engineering',lead:'antigravity',peer:'cursor',parent:t1,text:'再调一下'})
 await tick()
 assert.equal(x.hub.get(x.id).tasks[0].status,'returned')
 assert.equal(x.hub.get(x.id).tasks[1].id,t2)
 assert.deepEqual(x.hub.get(x.id).tasks[1].runs.map(r=>r.role),['实现','修订','复核'])
 assert.equal(x.hub.get(x.id).tasks[1].status,'approval')
 assert.equal(x.read(),before)
 x.hub.decide(x.id,t2,'reject')
 const root2=mkdtempSync(join(tmpdir(),'hub-eng-stop-')),dir2=join(root2,'repo'),file2=join(dir2,'a.mjs')
 mkdirSync(join(dir2,'.git'),{recursive:true})
 writeFileSync(file2,before)
 const pending=[]
 let h2=new Hub(root2,o=>new Promise(resolve=>pending.push({o,resolve})))
 t.after(()=>{h2.close();rmSync(root2,{recursive:true,force:true})})
 const p2=h2.list()[0].id
 h2.link(p2,dir2)
 const ref2=readRef(h2.project(p2),'file','a.mjs',{root:root2})
 const stoppedId=h2.submit(p2,{key:'s1',refs:[ref2],room:'group',mode:'engineering',lead:'antigravity',peer:'cursor',text:'改边界'})
 h2.stop(p2,stoppedId)
 pending[0].resolve({answer:'迟到',content:after})
 await tick()
 assert.equal(h2.get(p2).tasks[0].status,'stopped')
 assert.equal(h2.get(p2).tasks[0].draft,undefined)
 assert.equal(readFileSync(file2,'utf8'),before)
 const restartId=h2.submit(p2,{key:'s2',refs:[ref2],room:'group',mode:'engineering',lead:'antigravity',peer:'cursor',text:'再改'})
 h2.close()
 h2=new Hub(root2,async o=>({answer:'不应执行',content:after}))
 assert.equal(h2.get(p2).tasks.find(v=>v.id===restartId).status,'interrupted')
 assert.equal(readFileSync(file2,'utf8'),before)
})
test('样例项目下支持 JSON 与 CommonJS 工程改动且不触发报名规则校验或阻塞项目文档',async t=>{
 let jsonAttempt=0
 const cjsBefore='if (false) return;\nmodule.exports = 1;\n',cjsAfter='if (false) return;\nmodule.exports = 2;\n'
 const jsonBefore='{"enabled":false}\n',jsonAfter='{"enabled":true}\n'
 const x=fixture(t,async o=>{
  if(o.agent==='cursor')return {answer:'复核通过',content:'approve'}
  if(o.prompt.includes('只修改 config.json')){
   jsonAttempt++
   return {answer:'改配置',content:jsonAttempt===1?'{"enabled":':jsonAfter}
  }
  return {answer:'改模块',content:cjsAfter}
 })
 assert.equal(x.hub.get(x.id).sample,true)
 const jsonPath=join(x.dir,'config.json'),cjsPath=join(x.dir,'legacy.js')
 writeFileSync(jsonPath,jsonBefore)
 writeFileSync(cjsPath,cjsBefore)
 const base=join(x.dir,'..')
 const jRef=readRef(x.hub.project(x.id),'file','config.json',{root:base})
 const tJson=x.send('json-job',[jRef])
 await tick()
 const jsonTask=x.task()
 assert.equal(jsonTask.status,'approval')
 assert.equal(jsonTask.validation,'JSON 格式检查通过')
 assert.equal(jsonTask.issue,undefined)
 x.hub.publish(x.id,'{"deadline":"20:00:00","inclusive":true}',1)
 assert.equal(x.hub.get(x.id).versions.length,2)
 x.hub.decide(x.id,tJson,'approve')
 assert.equal(readFileSync(jsonPath,'utf8'),jsonAfter)
 assert.equal(x.hub.get(x.id).versions.length,2)
 const cRef=readRef(x.hub.project(x.id),'file','legacy.js',{root:base})
 const tCjs=x.send('cjs-job',[cRef])
 await tick()
 assert.equal(x.task().status,'approval')
 assert.equal(x.task().validation,'JavaScript 语法检查通过')
 x.hub.decide(x.id,tCjs,'approve')
 assert.equal(readFileSync(cjsPath,'utf8'),cjsAfter)
})
