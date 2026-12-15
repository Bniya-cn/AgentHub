import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {parseAgentReply} from '../agents.mjs'
import {computeAgentStats,rankAgents} from '../team.mjs'
import {readRef,freezeRefs} from '../refs.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
function setup(t,runner,connections={}){
  const root=mkdtempSync(join(tmpdir(),'live-team-'))
  const hub=new Hub(root,runner,{connections,availability:()=>({codex:true,cursor:true,claude:true,antigravity:true})})
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  const submit=(strategy='all')=>hub.submit(id,{mode:'team',lead:'codex',room:'group',key:'1',text:'写报名卡',
    teamConfig:{lead:'codex',strategy,seats:['codex','cursor','claude'].map(agent=>({agent,focus:''}))}})
  return {hub,id,submit,current:()=>hub.get(id).tasks.at(-1)}
}
const plan={answer:'先整理',assignments:[{agent:'cursor',label:'时间',job:'给出时间'},{agent:'claude',label:'按钮',job:'给出按钮'}]}
test('插话只重派选中的工作，原回复迟到不被采用，主持人拿到新要求',async t=>{
  let old,other,final,second,firstSignal
  let cursor=0,ds=0
  const x=setup(t,async o=>{
    if(o.structured==='plan')return plan
    if(o.prompt.includes('只评议'))return {answer:'一致'}
    if(o.agent==='claude'){ds++;return new Promise(resolve=>{other=resolve})}
    if(o.agent==='cursor'){
      if(++cursor===1){firstSignal=o.signal;return new Promise(resolve=>{old=resolve})}
      second=o.prompt;return {answer:'最新时间：周日'}
    }
    final=o.prompt;return {answer:'完成'}
  })
  const task=x.submit()
  await tick()
  const run=x.current().runs.find(r=>r.agent==='cursor')
  x.hub.steer(x.id,task,run.id,'改为周日')
  assert.equal(firstSignal.aborted,true)
  assert.throws(()=>x.hub.steer(x.id,task,run.id,'旧的插话'))
  await tick()
  assert.match(second,/改为周日/)
  old({answer:'周六过期版本'})
  other({answer:'报名'})
  await tick()
  assert.equal(x.current().status,'done')
  assert.equal(ds,1)
  assert.equal(cursor,2)
  assert.match(final,/最新时间：周日/)
  assert.match(final,/改为周日/)
  assert.doesNotMatch(final,/周六过期版本/)
  assert.throws(()=>x.hub.steer(x.id,task,run.id,'已结束'))
})
test('真实 CLI 文本求助在其他成员交付前发生，协助答复返回原成员再交付',async t=>{
  let finish,final,helped=false,resumed=false
  const reviews=[]
  const x=setup(t,async o=>{
    if(o.structured==='plan')return plan
    if(o.prompt.includes('只评议')){reviews.push(o.prompt);return {answer:'一致'}}
    if(o.agent==='claude')return new Promise(resolve=>{finish=resolve})
    if(o.prompt.includes('阶段：协作协助')){
      assert.equal(o.agent,'codex');helped=true;return {answer:'用上海时间'}
    }
    if(o.agent==='cursor'){
      if(o.prompt.includes('用上海时间')){resumed=true;return {answer:'上海时间 19:00'}}
      return parseAgentReply({result:'{"answer":"待定","helpRequest":{"to":"claude","question":"按哪个时区？"}}'})
    }
    final=o.prompt;return {answer:'完成'}
  })
  x.submit()
  await tick()
  assert.ok(helped&&resumed)
  finish({answer:'报名'})
  await tick()
  assert.match(final,/上海时间 19:00/)
  assert.equal(reviews.length,2)
  for(const review of reviews)assert.match(review,/Codex 答复：用上海时间/)
  assert.equal(x.current().status,'done')
})
test('共享引用仅来自同项目群的可用成果，重新发送按原文校验',()=>{
  const task={id:'one',room:'group',status:'done',runs:[{id:'two',status:'done',agent:'cursor',answer:'海棠-617'}],browse:{status:'done',url:'https://example.com/',text:'原文'},autonomous:{changes:[{path:'a.js',after:'ok()'}],lastTest:{summary:'十项通过'}}}
  const p={tasks:[task]}
  const item=readRef(p,'result','one/run/two',{})
  assert.match(item.body,/海棠-617/)
  for(const [name,pattern] of [['web',/原文/],['file/0',/ok\(\)/],['tests',/十项通过/]])assert.match(readRef(p,'result','one/'+name,{}).body,pattern)
  assert.throws(()=>freezeRefs({tasks:[]},[item]))
  task.runs[0].answer='修改了'
  assert.throws(()=>freezeRefs(p,[item]),/变化/)
  task.room='cursor'
  assert.throws(()=>readRef(p,'result',item.name,{}))
})
test('自动调度参考真实耗时，避开明确无额度的候选人',()=>{
  const stats=computeAgentStats([{runs:['cursor','codex'].flatMap(agent=>Array.from({length:4},()=>({agent,status:'done',start:10,end:agent==='cursor'?100010:2010}))) }])
  const available={cursor:true,codex:true}
  assert.equal(rankAgents({available,domain:'complex',stats})[0].agent,'codex')
  assert.deepEqual(rankAgents({available,stats,connections:{codex:'额度用尽'}}).map(x=>x.agent),['cursor'])
})
test('按需模式跳过无额度的主持人，不扩充选中成员',async t=>{
  const called=[]
  const x=setup(t,async o=>{
    called.push(o.agent)
    if(o.structured==='plan')return {answer:'已完成',assignments:[]}
    return {answer:'确认'}
  },{codex:'额度用尽'})
  x.submit('auto')
  await tick()
  assert.deepEqual(called,['cursor'])
  assert.equal(x.current().lead,'cursor')
  assert.ok(x.current().teamEvents.some(e=>e.message.includes('额度用尽')))
  assert.equal(x.current().status,'done')
})
test('成员重复求助时限制在一轮，由合格成员接手，不能把求助当作交付',async t=>{
  let assists=0
  const x=setup(t,async o=>{
    if(o.structured==='plan')return plan
    if(o.prompt.includes('阶段：协作协助')){assists++;return {answer:'使用上海时间'}}
    if(o.agent==='cursor')return {answer:'待帮助',helpRequest:{to:'codex',question:'哪个时区？'}}
    if(o.agent==='claude')return {answer:'报名'}
    if(o.prompt.includes('只补齐失败的这一项'))return {answer:'上海时间 20:00'}
    return {answer:'确认'}
  })
  x.submit()
  await tick()
  assert.equal(assists,1)
  assert.equal(x.current().status,'done')
  assert.equal(x.current().assignments.find(w=>w.agent==='cursor').takenOverBy,'codex')
  assert.equal(x.current().runs.filter(r=>r.agent==='claude').length,1)
})
test('插话后遇到用户提问，恢复保留插话与已完成的同伴成果',async t=>{
  let ds=0,calls=0,lastPrompt=''
  const x=setup(t,async o=>{
    if(o.structured==='plan')return plan
    if(o.prompt.includes('只评议'))return {answer:'核对完成'}
    if(o.agent==='claude'){ds++;return {answer:'按钮'}}
    if(o.agent==='cursor'){
      if(++calls===1)return new Promise(()=>{})
      if(calls===2)return {answer:'等你确认',question:{prompt:'几点？',options:['上午','下午']}}
      lastPrompt=o.prompt
      return {answer:'周二上午'}
    }
    return {answer:'完成'}
  })
  const id=x.submit()
  await tick()
  x.hub.steer(x.id,id,x.current().runs.find(r=>r.agent==='cursor').id,'改到周二')
  await tick()
  assert.equal(x.current().status,'question')
  x.hub.answerQuestion(x.id,id,x.current().question.id,'上午')
  await tick()
  assert.equal(x.current().status,'done')
  assert.match(lastPrompt,/改到周二/)
  assert.match(lastPrompt,/上午/)
  assert.equal(ds,1)
})
test('停止时取消插话后的新调用，不会继续接手或产生合稿',async t=>{
  let signals=[]
  const x=setup(t,o=>{
    signals.push(o.signal)
    return new Promise(()=>{})
  })
  const task=x.submit()
  const first=x.current().runs[0].id
  x.hub.steer(x.id,task,first,'换成星期四')
  await tick()
  x.hub.stop(x.id,task)
  await tick()
  assert.equal(x.current().status,'stopped')
  assert.deepEqual(signals.map(s=>s.aborted),[true,true])
  assert.equal(x.hub.activeTurns.size,0)
})
