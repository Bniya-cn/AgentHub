import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {pickDynamicReviewer,selectFailoverAgent} from '../team.mjs'
import {normalizeTeamEvents} from '../public/hub100.js'

function setup(t,runner){
  const root=mkdtempSync(join(tmpdir(),'assist-'))
  const hub=new Hub(root,runner,{availability:()=>({codex:true,cursor:true,claude:true,antigravity:true})})
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  const submit=agents=>hub.submit(id,{mode:'team',lead:'codex',room:'group',key:'book',text:'制作读书会邀请卡',
    teamConfig:{lead:'codex',strategy:'all',seats:agents.map(agent=>({agent,focus:''}))}})
  return {hub,id,submit,current:()=>hub.get(id).tasks.at(-1)}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
test('互评提到部分通过、未通过，不能由界面判定整项通过',()=>{
  const rows=normalizeTeamEvents(['按钮此部分通过，另一处不一致。','复核未通过'].map(message=>({agent:'cursor',kind:'review',message})))
  assert.deepEqual(rows.map(r=>r.relation.label),['Cursor 参与互评','Cursor 参与互评'])
})
test('DeepSeek 写文件只生产初稿和修订，复核成员看到实际初稿',async t=>{
  const calls=[]
  const x=setup(t,async ({agent,prompt})=>{
    calls.push({agent,prompt})
    if(agent==='cursor')return {answer:'应包含截止时刻'}
    return {answer:'生成报名规则',content:JSON.stringify({deadline:'18:02:30',inclusive:calls.length>1})}
  })
  x.hub.submit(x.id,{mode:'write',lead:'claude',peer:'cursor',room:'group',key:'draft',text:'修改报名截止时间'})
  await tick()
  const task=x.current()
  assert.equal(task.status,'approval',task.error)
  assert.deepEqual(task.runs.map(r=>r.role),['初稿','复核','修订'])
  assert.doesNotMatch(calls[0].prompt,/你是负责人|委派给/)
  assert.match(calls[1].prompt,/18:02:30/)
  assert.match(calls[2].prompt,/应包含截止时刻/)
  assert.equal(JSON.parse(task.draft).inclusive,true)
})
test('恢复旧任务也不让 DeepSeek 参与评审',async t=>{
  const x=setup(t,async ()=>{throw Error('不应调用成员')})
  for(const [lead,peer] of [['claude','cursor'],['codex','claude']]){
    const task={lead,peer,mode:'parallel',room:'group',runs:[],text:'评审',version:1}
    await assert.rejects(x.hub.execute(x.hub.project(x.id),task,new AbortController().signal),/DeepSeek/)
    assert.equal(task.runs.length,0)
  }
})

test('失败时只补位单项，交付、交叉复核和汇总使用实际成果，DeepSeek 不参与评议',async t=>{
  const prompts=[]
  const x=setup(t,async ({agent,prompt,structured})=>{
    prompts.push({agent,prompt})
    if(structured==='plan')return {answer:'初稿',assignments:[
      {agent:'cursor',job:'交付主标题',label:'标题'},
      {agent:'claude',job:'请评审文案',label:'复核'},
      {agent:'antigravity',job:'整理活动信息',label:'信息'}]}
    if(agent==='cursor')throw Error('连接中断')
    if(agent==='claude')return {answer:'已完成报名按钮'}
    if(prompt.includes('只补齐失败的这一项'))return {answer:'标题：小城读书夜'}
    if(prompt.includes('只评议'))return {answer:'注明具体时间'}
    return {answer:'周五下午'}
  })
  x.submit(['codex','claude','cursor','antigravity'])
  await tick()
  const task=x.current()
  assert.equal(task.status,'done',task.error)
  assert.equal(task.runs.filter(r=>r.agent==='cursor').length,1)
  assert.deepEqual(task.runs.filter(r=>r.agent==='claude').map(r=>r.role),['执行'])
  assert.ok(!prompts.find(x=>x.agent==='claude').prompt.includes('请评审文案'))
  assert.equal(task.runs.filter(r=>r.role==='交叉复核').length,2)
  const rescue=prompts.find(x=>x.prompt.includes('只补齐失败的这一项'))
  assert.match(rescue.prompt,/交付主标题/)
  assert.match(rescue.prompt,/已完成报名按钮/)
  assert.match(prompts.at(-1).prompt,/小城读书夜/)
  assert.match(prompts.at(-1).prompt,/已接手并完成 Cursor 原分工/)
  assert.match(prompts.at(-1).prompt,/注明具体时间/)
  assert.ok(task.teamEvents.some(e=>e.kind==='handoff'&&e.message.includes('Cursor')))
})

test('无可用替补不引入未选成员，且不伪造成功',async t=>{
  const calls=[]
  const x=setup(t,async ({agent,structured})=>{
    calls.push(agent)
    if(structured==='plan')return {answer:'初稿',assignments:[]}
    throw Error('连接失败')
  })
  x.submit(['codex','claude'])
  await tick()
  assert.equal(x.current().status,'failed')
  assert.deepEqual(calls,['codex','claude','codex'])
  assert.match(x.current().error,/未完成/)
})

test('单人旧项目不擅加成员，所有评审入口和换人都不得使用 DeepSeek',t=>{
  const {hub,id}=setup(t,async()=>{throw Error('不应执行')})
  const legacy={lead:'claude',strategy:'auto',seats:[{agent:'claude',focus:'执行'}]}
  hub.project(id).teamConfig=legacy
  assert.deepEqual(hub.get(id).teamConfig.seats,legacy.seats)
  assert.equal(hub.get(id).teamConfig.lead,'')
  for(const mode of ['relay','write','parallel','engineering','autonomous','visual']){
    assert.throws(()=>hub.submit(id,{mode,lead:'codex',peer:'claude',room:'group',key:mode,text:'核对'}),/DeepSeek/)
  }
  const available={claude:true}
  assert.equal(pickDynamicReviewer({available}),null)
  for(const role of ['helper','reviewer','planner','team']){
    assert.equal(selectFailoverAgent({failedAgent:'codex',role,available}),null)
  }
})
