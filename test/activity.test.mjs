import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {activityFor} from '../agents.mjs'

test('只显示可公开的事件和进度说明，不记录推理内容、工具参数或结构化半成品',()=>{
 const sensitive='fixture-private'
 assert.deepEqual(activityFor('cursor',{type:'thinking',subtype:'delta',text:sensitive}),{kind:'thinking'})
 assert.deepEqual(activityFor('claude',{type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:sensitive}}}),{kind:'thinking'})
 assert.deepEqual(activityFor('antigravity',{event:'step_update',step_update:{text:sensitive}}),{kind:'update'})
 assert.deepEqual(activityFor('codex',{type:'item.started',item:{type:'command_execution',command:sensitive}}),{kind:'tool'})
 assert.equal(activityFor('codex',{type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:sensitive}}),null)
 assert.deepEqual(activityFor('codex',{type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'我会先核对测试。'}}),{kind:'note',text:'我会先核对测试。'})
 assert.equal(activityFor('claude',{type:'system',subtype:'hook_response',output:sensitive}),null)
})
test('成员各自上报进度；重复事件合并，取消后拒绝迟到更新，重开仍可追溯',async t=>{
 const root=mkdtempSync(join(tmpdir(),'activity-'))
 const jobs=[]
 let hub=new Hub(root,o=>new Promise(resolve=>jobs.push({...o,resolve})))
 t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
 const id=hub.list()[0].id
 const key=hub.submit(id,{mode:'parallel',room:'group',lead:'codex',peer:'claude',text:'检查文档',key:'review'})
 jobs[0].progress({kind:'session'})
 jobs[0].progress({kind:'session'})
 jobs[1].progress({kind:'thinking',text:'fixture-private'})
 let [a,b]=hub.get(id).tasks[0].runs
 assert.equal(a.activity.filter(x=>x.kind==='session').length,1)
 assert.equal(b.activity.at(-1).kind,'thinking')
 assert.ok(!JSON.stringify(b).includes('fixture-private'))
 hub.stop(id,key)
 jobs[1].progress({kind:'note',text:'late'})
 hub.close()
 hub=new Hub(root)
 const stored=hub.get(id).tasks[0]
 assert.equal(stored.status,'stopped')
 assert.deepEqual(stored.runs[1].activity,b.activity)
})
