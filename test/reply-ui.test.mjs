import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../public/hub100.js'

const source={id:'s',room:'claude',conversationId:'a',mode:'chat',status:'done',runs:[{id:'rs',status:'done',answer:'line one\n[qa-edit]\nline three'}]}
const child={id:'c',room:'codex',mode:'chat',lead:'codex',replyOrigin:{room:'claude',conversationId:'a',taskId:'s',runId:'rs'},status:'approval'}
test('Link each execution to its exact reply owner, keep it out of both private histories and unrelated rooms',()=>{
 const other={id:'b',room:'claude',conversationId:'b'},after={id:'other',room:'claude',conversationId:'a'}
 const all=[source,other,after,child]
 assert.deepEqual(ui.conversationFeed(all,'claude','a').map(t=>t.id),['s','c','other'])
 assert.deepEqual(ui.conversationFeed(all,'claude','b'),[other])
 assert.deepEqual(ui.conversationFeed(all,'codex',''),[])
 assert.equal(ui.inConversation(child,'claude','a'),true)
 assert.equal(ui.inConversation(child,'codex',''),false)
 assert.equal(ui.inConversation(child,'group'),false)
 assert.deepEqual(ui.conversationFeed([source,{...child,replyOrigin:{...child.replyOrigin,conversationId:'b'}}],'claude','a'),[source])
})
test('Only the reviewed excerpt, explicit instruction and proven identity reach the request',()=>{
 const fields=ui.replyFields('p',source,'rs','codex','[qa-edit]','  one card  ')
 assert.deepEqual(fields,{id:'p',room:'claude',conversationId:'a',task:'s',run:'rs',executor:'codex',excerpt:'[qa-edit]',instruction:'one card'})
 assert.throws(()=>ui.replyFields('p',source,'rs','codex','other',''))
 assert.throws(()=>ui.replyFields('p',source,'wrong','codex','[qa-edit]',''))
 assert.throws(()=>ui.replyFields('p',source,'rs','claude','[qa-edit]',''))
 assert.throws(()=>ui.replyFields('p',{...source,status:'running'},'rs','codex','[qa-edit]',''))
 assert.throws(()=>ui.replyFields('p',{...source,replyOrigin:child.replyOrigin},'rs','codex','[qa-edit]',''))
 const group=ui.replyFields('p',{...source,room:'group',conversationId:undefined},'rs','cursor','line one','')
 assert.ok(!Object.hasOwn(group,'conversationId'))
})
test('Receipt distinguishes draft, approval, undo, rejection and a discussion with no file change',()=>{
 assert.match(ui.executionStatus({...child,sandboxEdit:{changes:[{}]}}),/待.*确认|待.*审阅/)
 assert.match(ui.executionStatus({...child,status:'done',sandboxEdit:{written:10}}),/已写回/)
 assert.match(ui.executionStatus({...child,status:'done',sandboxEdit:{written:10,undone:20}}),/已撤回/)
 assert.match(ui.executionStatus({...child,status:'rejected',sandboxEdit:{changes:[{}]}}),/拒绝/)
 assert.match(ui.executionStatus({...child,status:'done'}),/未.*文件|没有.*文件/)
})
test('A linked task visibly names the executor role and file state in both the thread and the details pane',()=>{
 const role='私聊'
 assert.deepEqual(ui.executionDisplay(child,role),{role:'关联执行',kind:'关联执行',status:'副本已改 · 待你审阅'})
 assert.equal(ui.executionDisplay({...child,status:'done',sandboxEdit:{written:11,undone:22}},role).status,'已撤回写回')
 assert.deepEqual(ui.executionDisplay(source,role),{role,kind:'',status:''})
 assert.throws(()=>ui.replyFields('p',{...source,imported:true},'rs','codex','[qa-edit]',''))
})
test('Run history uses the observed calls even after a question or retry, independent of workflow stages',()=>{
 const done={status:'done'}
 for(const [runs,expected] of [[[],'暂无记录'],[[done],'1 条'],[[done,done],'2 条'],[[done,{status:'failed'}],'共 2 条 · 完成 1 条']]){
  assert.equal(ui.executionHistoryLabel({...child,runs}),expected)
  assert.equal(ui.executionHistoryLabel({...source,runs}),expected)
 }
})
