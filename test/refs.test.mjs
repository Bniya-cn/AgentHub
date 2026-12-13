import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {catalog,readRef} from '../refs.mjs'

test('项目范围、私有技能限定、路径越界、过期与正文投递',async t=>{
 const root=mkdtempSync(join(tmpdir(),'refs-')),calls=[]
 const hub=new Hub(root,async o=>{calls.push(o);return {answer:'已收',session:crypto.randomUUID()}})
 t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
 const p=hub.project(hub.list()[0].id),q=hub.project(hub.create('other'))
 const repo=join(root,'code'),skills=join(root,'skills')
 mkdirSync(repo);mkdirSync(join(skills,'codex-demo'),{recursive:true})
 writeFileSync(join(skills,'codex-demo','SKILL.md'),'Only amber')
 writeFileSync(join(repo,'card.ts'),'hello-714')
 writeFileSync(join(repo,'.env'),'not-public')
 const external=join(root,'external')
 mkdirSync(external)
 writeFileSync(join(external,'outside.ts'),'outside')
 symlinkSync(external,join(repo,'linked'),process.platform==='win32'?'junction':'dir')
 writeFileSync(join(root,'workspaces.json'),JSON.stringify({[p.id]:repo}))
 const options={root,skills}
 const menu=catalog(p,options)
 assert.deepEqual(menu.files,['card.ts'])
 assert.deepEqual(menu.skills,['codex-demo'])
 assert.throws(()=>readRef(q,'file','card.ts',options))
 for(const path of ['../code/card.ts','linked/outside.ts','.env','/etc/hosts'])assert.throws(()=>readRef(p,'file',path,options))
 const file=readRef(p,'file','card.ts',options),skill=readRef(p,'skill','codex-demo',options)
 assert.equal(skill.body,'Only amber')
 const msg={key:'1',mode:'chat',room:'group',lead:'codex',text:'复述',refs:[file]}
 hub.submit(p.id,msg)
 await new Promise(r=>setImmediate(r))
 assert.match(calls[0].prompt,/hello-714/)
 writeFileSync(join(repo,'card.ts'),'new')
 assert.throws(()=>hub.submit(p.id,{...msg,key:'2'}),/变化/)
 assert.throws(()=>hub.submit(q.id,{...msg,key:'3'}))
 hub.submit(p.id,{...msg,key:'4',room:'claude',lead:'claude',refs:[]})
 assert.ok(!calls[1].prompt.includes('hello-714'))
 assert.ok(!JSON.stringify(hub.get(q.id)).includes('hello-714'))
})
