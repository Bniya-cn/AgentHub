import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
test('群内自动分派三人、等待回复、总指挥接续；不写文件',async t=>{
 const root=mkdtempSync(join(tmpdir(),'group-'))
 const calls=[]
 const hub=new Hub(root,async opts=>{calls.push(opts);return {answer:opts.agent+' 反馈',session:opts.session||crypto.randomUUID()}},{availability:()=>({codex:true,antigravity:true,claude:true,cursor:true})})
 t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
 const id=hub.list()[0].id
 hub.submit(id,{mode:'team',room:'group',lead:'codex',text:'评审接入',key:'group1'})
 await new Promise(r=>setImmediate(r))
 assert.deepEqual(calls.map(c=>c.agent),['codex','antigravity','claude','cursor','codex','antigravity','cursor','codex'])
 assert.ok(calls.every(c=>c.team))
 const group=hub.get(id)
 assert.equal(group.tasks[0].status,'done')
 assert.equal(group.tasks[0].runs[0].session,calls.at(-1).session)
 assert.match(calls.at(-1).prompt,/antigravity 反馈/)
 assert.equal(group.versions.length,1)
})
