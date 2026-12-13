import { test } from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'hub-test-'))
  const calls=[]
  const runner=opts=>new Promise(resolve=>calls.push({...opts,finish:(answer='对应答复',content='{"deadline":"20:00:00","inclusive":true}')=>resolve({answer,content,handoff:'请检查边界',session:opts.session||crypto.randomUUID()})}))
  let hub
  const start=()=>hub=new Hub(root,runner)
  start()
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  return {get hub(){return hub},calls,reopen(){hub.close();start()}}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const task=(mode,text='改报名规则',room='group')=>({mode,text,room,lead:'codex',key:crypto.randomUUID()})

test('同一目录排队、审批恢复、重复确认、接续新基线',async t=>{
 const x=setup(t), p=x.hub.list()[0].id
 const a=task('write')
 const id=x.hub.submit(p,a)
 assert.equal(x.hub.submit(p,a),id)
 x.hub.submit(p,task('write','第二单'))
 assert.equal(x.calls.length,1)
 for(let i=0;i<3;i++){x.calls[i].finish();await tick()}
 assert.equal(x.calls.length,3)
 assert.equal(x.hub.get(p).tasks[0].status,'approval')
 x.reopen()
 assert.equal(x.calls.length,3)
 x.hub.decide(p,id,'approve')
 assert.equal(x.hub.get(p).versions.length,2)
 assert.throws(()=>x.hub.decide(p,id,'approve'))
 assert.match(x.calls[3].prompt,/"inclusive":true/)
})
test('并行盲评、项目隔离、过期标记、取消后迟到',async t=>{
 const x=setup(t),p=x.hub.list()[0].id
 const q=x.hub.create('项目乙')
 const id=x.hub.submit(p,task('parallel','机密边界'))
 assert.equal(x.calls.length,2)
 assert.notEqual(x.calls[0].agent,x.calls[1].agent)
 assert(!JSON.stringify(x.hub.get(q)).includes('机密边界'))
 assert.throws(()=>x.hub.stop(q,id))
 x.hub.publish(p,'新版本',1)
 assert(x.hub.get(p).tasks[0].stale)
 x.hub.stop(p,id)
 x.calls[0].finish();x.calls[1].finish();await tick()
 assert.equal(x.calls.length,2)
 assert.equal(x.hub.get(p).tasks[0].status,'stopped')
})
test('不传播私聊、群任务不使用私聊 session、崩溃不重发',async t=>{
 const x=setup(t),p=x.hub.list()[0].id
 x.hub.submit(p,task('chat','秘密橙色','codex'))
 x.calls[0].finish('绝密内容');await tick()
 x.hub.submit(p,task('relay','群内消息'))
 assert(!x.calls[1].prompt.includes('绝密'))
 assert(!x.calls[1].session)
 x.reopen()
 assert.equal(x.hub.get(p).tasks[1].status,'interrupted')
 assert.equal(x.calls.length,2)
})

test('三个时点都正确也不能顺延业务截止时间',async t=>{
 const x=setup(t),p=x.hub.list()[0].id
 const id=x.hub.submit(p,task('write'))
 for(let i=0;i<3;i++){x.calls[i].finish('审查意见','{"deadline":"20:00:01","inclusive":false}');await tick()}
 assert.throws(()=>x.hub.decide(p,id,'approve'),/截止/)
 assert.equal(x.hub.get(p).versions.length,1)
})
