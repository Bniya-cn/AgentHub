import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Hub} from '../hub.mjs'

function setup(t){
 const root=mkdtempSync(join(tmpdir(),'agenthub4-'))
 const calls=[]
 const runner=async o=>{
   calls.push(o)
   return {session:o.session||crypto.randomUUID(),answer:'审查完成',handoff:'查边界',content:'经复核的内容',input:10,output:2}
 }
 let hub=new Hub(root,runner)
 t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
 return {get hub(){return hub},calls,reopen(){hub.close();hub=new Hub(root,runner)}}
}
const flush=()=>new Promise(r=>setImmediate(r))
const msg=()=>({mode:'relay',room:'group',text:'检查',lead:'cursor',peer:'antigravity',key:crypto.randomUUID()})

test('指定成员、拒绝同一人复核、不能将私聊带给新成员',async t=>{
 const x=setup(t),id=x.hub.list()[0].id
 assert.throws(()=>x.hub.submit(id,{...msg(),peer:'cursor'}),/复核/)
 x.hub.submit(id,{...msg(),mode:'chat',room:'cursor',text:'秘密'})
 await flush()
 const a=msg()
 x.hub.submit(id,a);await flush()
 assert.deepEqual(x.calls.map(c=>c.agent),['cursor','cursor','antigravity','cursor'])
 assert.equal(x.calls[3].session,x.hub.get(id).tasks[1].runs[0].session)
 assert.ok(x.calls.slice(1).every(c=>!c.prompt.includes('秘密')))
 assert.equal(x.hub.get(id).tasks[1].peer,'antigravity')
})

test('跨日重开、草稿与幂等键保留、恢复为新版本且拒绝过期操作',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-12T23:58:00+08:00')})
 const x=setup(t),id=x.hub.create('资料'),a={...msg(),mode:'write',lead:'codex'}
 const task=x.hub.submit(id,a);await flush()
 t.mock.timers.tick(300000);x.reopen()
 assert.equal(x.hub.submit(id,a),task)
 assert.equal(x.calls.length,3)
 assert.equal(x.hub.get(id).tasks[0].status,'approval')
 x.hub.decide(id,task,'approve')
 x.hub.restore(id,1,2)
 assert.throws(()=>x.hub.restore(id,1,2))
 const {versions:v}=x.hub.get(id)
 assert.equal(v.length,3)
 assert.equal(v[0].hash,v[2].hash)
 assert.equal(v[2].restoredFrom,1)
 assert.notEqual(v[1].hash,v[2].hash)
})

test('Grok Bot 交接不会假定完成，回填去重并可续接',async t=>{
 const x=setup(t),id=x.hub.list()[0].id
 const a={...msg(),lead:'grokbot',mode:'external'}
 const task=x.hub.submit(id,a)
 assert.equal(x.hub.get(id).tasks[0].status,'waiting')
 x.reopen()
 assert.equal(x.hub.submit(id,a),task)
 assert.equal(x.calls.length,0)
 x.hub.receive(id,task,'回传样例')
 assert.throws(()=>x.hub.receive(id,task,'重复'))
 x.hub.submit(id,{...msg(),parent:task,mode:'chat'})
 await flush()
 assert.match(x.calls[0].prompt,/回传样例/)
})

test('Grok Bot webhook 只发明确交接内容；200 不算完成，断线和重启不重发',async t=>{
 const x=setup(t),id=x.hub.list()[0].id
 const a={...msg(),lead:'grokbot',mode:'external'}
 const task=x.hub.submit(id,a)
 const sent=[]
 const post=async payload=>{sent.push(payload);return 200}
 await x.hub.dispatch(id,task,post)
 await assert.rejects(x.hub.dispatch(id,task,post))
 assert.deepEqual(sent,[{taskId:task,instruction:a.text}])
 x.reopen()
 assert.equal(x.hub.get(id).tasks.at(-1).status,'waiting')
 assert.equal(x.hub.get(id).tasks.at(-1).delivery,'accepted')
 const task2=x.hub.submit(id,{...a,key:crypto.randomUUID()})
 await x.hub.dispatch(id,task2,async()=>{throw Error('timeout')})
 assert.equal(x.hub.get(id).tasks.at(-1).delivery,'unknown')
 await assert.rejects(x.hub.dispatch(id,task2,post))
 x.hub.stop(id,task2)
 assert.throws(()=>x.hub.receive(id,task2,'迟到消息'))
})
