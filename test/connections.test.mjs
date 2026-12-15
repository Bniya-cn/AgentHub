import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {executable} from '../platform.mjs'

test('macOS/Unix ignores non-executable shadow files and relative paths',{skip:process.platform==='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'path-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 for(const dir of ['a','b']){
  mkdirSync(join(root,dir))
  writeFileSync(join(root,dir,'hub-probe'),'',{mode:dir==='a'?0o600:0o700})
 }
 const saved=process.env.PATH
 try{
  process.env.PATH=['.',join(root,'a'),join(root,'b')].join(':')
  assert.equal(executable('hub-probe'),join(root,'b','hub-probe'))
 }finally{process.env.PATH=saved}
})

test('诊断只扫描；点选才测试，隔离项目内容，按当前模型重试并识别登录、限额、断网和模型错误',async t=>{
 const root=mkdtempSync(join(tmpdir(),'probe-'))
 const calls=[]
 let failure=''
 const availabilityFn=()=>({codex:true,cursor:false,claude:false,antigravity:false})
 const hub=new Hub(root,async opts=>{
  calls.push(opts)
  if(failure)throw Error(failure+' 绝不能回显')
  return {answer:'AgentHub OK',model:'gpt-6-luna',modelReported:true,session:'secret'}
 },{availability:availabilityFn,connections:{}})
 const app=createApp({hub,root,port:0,availabilityFn})
 t.after(()=>{app.close();hub.close();rmSync(root,{recursive:true,force:true})})
 await app.listen()
 const id=hub.list()[0].id,headers={'X-AgentHub':'local','Content-Type':'application/json'}
 const probe=(agent,confirm=true)=>fetch(app.origin+'/api/action',{method:'POST',headers,body:JSON.stringify({id,action:'testConnection',agent,confirm,text:'私密项目资料'})})
 hub.setModels(id,'global',{codex:{model:'gpt-6-luna'}})
 const diag=await (await fetch(app.origin+'/api/diagnostics',{headers})).json()
 assert.doesNotMatch(diag.summary,/可以开始协作/)
 assert.equal((await probe('codex',false)).status,400)
 assert.equal((await probe('cursor')).status,400)
 assert.equal((await probe('other')).status,400)
 assert.equal(calls.length,0)
 for(const [message,expected] of [['401 unauthorized','login'],['quota exceeded','quota'],['ENOTFOUND','network'],['model not found','model'],['something else','failed']]){
  failure=message
  const result=await (await probe('codex')).json()
  assert.equal(result.status,expected)
  assert.doesNotMatch(JSON.stringify(result),/绝不能回显/)
 }
 failure=''
 const result=await (await probe('codex')).json()
 assert.equal(result.status,'ok')
 assert.equal(result.model,'gpt-6-luna')
 assert.ok(!JSON.stringify(result).includes('secret'))
 assert.equal(calls.at(-1).choice.model,'gpt-6-luna')
 assert.doesNotMatch(calls.at(-1).prompt,/私密项目资料|deadline/)
 assert.equal(existsSync(calls.at(-1).cwd),false)
 assert.equal(hub.get(id).tasks.length,0)
})
