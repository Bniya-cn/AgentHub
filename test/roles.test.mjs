import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'

const config={lead:'cursor',strategy:'auto',seats:[{agent:'cursor',focus:'产品策划'},{agent:'codex',focus:'视觉设计'},{agent:'claude',focus:'文案'}]}
const tick=()=>new Promise(r=>setImmediate(r))
function setup(t,runner){
 const options={availability:()=>({codex:true,cursor:true,antigravity:true,claude:false})}
 const dir=mkdtempSync(join(tmpdir(),'teams-'))
 let hub=new Hub(dir,runner,options)
 t.after(()=>{hub.close();rmSync(dir,{recursive:true,force:true})})
 return {get hub(){return hub},reopen(){hub.close();hub=new Hub(dir,runner,options)},id:hub.list()[0].id}
}
test('项目分工重启保留，主持人只派给启用的成员，临时覆盖不改变默认值',async t=>{
 const calls=[]
 const x=setup(t,async o=>{
  calls.push(o)
  return {session:o.session||crypto.randomUUID(),answer:'交付',assignments:[{agent:'codex',job:'给出两种配色'},{agent:'antigravity',job:'未选择'},{agent:'codex',job:'重复'}]}
 })
 x.hub.configure(x.id,config)
 x.reopen()
 const msg={key:'r1',text:'优化报名页',mode:'team',room:'group',lead:'cursor'}
 x.hub.submit(x.id,msg)
 await tick()
 assert.deepEqual(calls.map(c=>c.agent),['cursor','codex','cursor','codex','cursor'])
 assert.match(calls[1].prompt,/给出两种配色/)
 assert.match(calls[1].prompt,/视觉设计/)
 assert.equal(calls.at(-1).session,x.hub.get(x.id).tasks[0].runs[0].session)
 const one={lead:'cursor',seats:[{agent:'cursor',focus:'校对'}],strategy:'all'}
 x.hub.submit(x.id,{...msg,key:'r2',lead:'cursor',teamConfig:one})
 await tick()
 assert.equal(calls.length,6)
 assert.equal(calls.at(-1).agent,'cursor')
 assert.equal(x.hub.get(x.id).teamConfig.lead,'cursor')
 assert.throws(()=>x.hub.configure(x.id,{...one,lead:'codex'}))
})
test('未确认不调用生图；只返回文案时不能标记为成功',async t=>{
 const x=setup(t,async o=>({answer:'图已生成',session:crypto.randomUUID()}))
 const msg={key:'draw',text:'山峰',mode:'image',lead:'codex',room:'group'}
 assert.throws(()=>x.hub.submit(x.id,msg),/确认/)
 x.hub.submit(x.id,{...msg,confirmImage:true})
 await tick()
 assert.equal(x.hub.get(x.id).tasks[0].status,'failed')
})

test('开始工作承接群对话和已定方向，不泄露私聊或跨项目记录',async t=>{
 const calls=[]
 const x=setup(t,async o=>{calls.push(o);return {session:crypto.randomUUID(),answer:o.prompt.includes('蓝色小狗')?'暖米白的简洁面板':'已收'}})
 const msg={key:'one',mode:'chat',room:'group',lead:'codex',text:'蓝色小狗换成清爽的样式'}
 x.hub.submit(x.id,msg)
 await tick()
 x.hub.submit(x.id,{...msg,key:'two',room:'codex',text:'私聊草稿绝密'})
 x.hub.submit(x.hub.create('其他项目'),{...msg,key:'three',text:'其他群绝密'})
 await tick()
 x.hub.submit(x.id,{...msg,key:'four',text:'开始工作吧',mode:'team'})
 await tick()
 for(const c of calls.slice(3)){
   assert.match(c.prompt,/暖米白的简洁面板/)
   assert.doesNotMatch(c.prompt,/绝密/)
 }
})
test('团队交付产生待确认文件，单人同样受审批约束，旧版不会被覆盖',async t=>{
 const x=setup(t,async o=>({answer:'交付',session:crypto.randomUUID(),content:'# 新文案',assignments:[]}))
 const id=x.hub.create('文案')
 const msg={mode:'team',lead:'codex',text:'直接改好',room:'group',teamConfig:{...config,draft:true}}
 const first=x.hub.submit(id,{...msg,key:'draft'})
 x.hub.submit(id,{...msg,key:'next',teamConfig:{...config,draft:true,seats:[config.seats[0]]}})
 await tick()
 assert.deepEqual(x.hub.get(id).tasks.map(t=>t.status),['approval','queued'])
 assert.throws(()=>x.hub.publish(id,'other',1))
 assert.equal(x.hub.get(id).versions.length,1)
 x.hub.decide(id,first,'approve')
 await tick()
 assert.equal(x.hub.get(id).versions.at(-1).content,'# 新文案')
 assert.equal(x.hub.get(id).tasks[1].status,'approval')
})
