import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,linkSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {catalog,readRef,freezeRefs} from '../refs.mjs'
function sample(t){
 const base=mkdtempSync(join(tmpdir(),'guide-pair-')),root=join(base,'store'),skills=join(base,'home/.codex/skills')
 const repo=join(base,'demo'),other=join(base,'other'),personal=join(base,'home/.claude/skills'),local=join(repo,'.claude/skills')
 for(const path of [root,skills,repo,other,personal,local])mkdirSync(path,{recursive:true})
 const seed=(path,key,body)=>{
  const dir=join(path,key);mkdirSync(dir,{recursive:true})
  const file=join(dir,'SKILL.md');writeFileSync(file,body);return file
 }
 const file=seed(local,'layout-review','project-only example')
 seed(join(other,'.claude/skills'),'layout-review','project-only example')
 seed(personal,'layout-review','personal-only example')
 seed(skills,'codex-layout-review','fallback example')
 const bind=(id,where)=>writeFileSync(join(root,'workspaces.json'),JSON.stringify({[id]:where}))
 t.after(()=>rmSync(base,{recursive:true,force:true}))
 return {root,skills,repo,other,bind,file,personal,local}
}
test('Explicit sources are scoped, regular files only, conflict-aware and pinned to their original binding',t=>{
 const x=sample(t),p={id:'sample',localAccess:'read'}
 x.bind(p.id,x.repo)
 symlinkSync(join(x.local,'layout-review'),join(x.local,'alias'))
 mkdirSync(join(x.personal,'dup'))
 linkSync(join(x.skills,'codex-layout-review','SKILL.md'),join(x.personal,'dup/SKILL.md'))
 assert.equal(catalog(p,x).guideSources,undefined)
 const menu=catalog(p,{...x,guides:true}).guideSources
 assert.deepEqual(menu.map(s=>s.name),['project:layout-review','personal:layout-review'])
 assert.ok(!JSON.stringify(menu).includes('example'))
 const a=readRef(p,'skill',menu[0].name,x),b=readRef(p,'skill',menu[1].name,x)
 assert.match(a.body,/project-only/);assert.match(b.body,/personal-only/)
 assert.throws(()=>freezeRefs(p,[a,b],x.root,x.skills),/同名/)
 for(const n of ['project:alias','project:..','personal:dup','project:../layout-review'])assert.throws(()=>readRef(p,'skill',n,x))
 assert.throws(()=>readRef({...p,localAccess:'isolated'},'skill',a.name,x))
 x.bind(p.id,x.other)
 assert.throws(()=>freezeRefs(p,[a],x.root,x.skills),/变化/)
 assert.equal(freezeRefs(p,[b],x.root,x.skills)[0].body,b.body)
})
test('HTTP discovery, explicit source, preview, stale content, worker and receipt use the same one guide',async t=>{
 const x=sample(t),calls=[],availability=()=>({codex:true})
 const hub=new Hub(x.root,async o=>{calls.push(o.prompt);return {answer:'ok',session:randomUUID()}},{skills:x.skills,useWorker:true,availability,connections:{},confinementCheck:()=>true})
 const token=randomUUID(),app=createApp({root:x.root,hub,port:0,launchToken:token,availabilityFn:availability,diagnosticsFn:()=>({}),webhook:'',key:''})
 const origin=await app.listen()
 try{
  const id=hub.list()[0].id
  hub.link(id,x.repo);hub.updateSettings(id,{localAccess:'read'})
  const query=async(path,body,status=200)=>{
    const r=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{'X-AgentHub-Token':token,'Content-Type':'application/json'},body:body&&JSON.stringify({id,...body})})
    const d=await r.json();assert.equal(r.status,status,d.error);return d
  }
  const menu=await query('catalog?id='+id+'&guides=1')
  assert.equal(menu.guideSources.length,2)
  const key='project:layout-review'
  const ref=await query('reference?id='+id+'&kind=skill&name='+encodeURIComponent(key))
  const fields={mode:'chat',lead:'codex',room:'codex',text:'review',refs:[{kind:'skill',name:key,hash:ref.hash}],pluginSelection:{mode:'manual',skills:[]}}
  const {preview}=await query('action',{...fields,action:'previewTurn'})
  assert.equal(preview.plugins.skills[0].resolvedName,key)
  const send={...fields,action:'send',key:randomUUID(),previewFingerprint:preview.fingerprint}
  writeFileSync(x.file,'edited')
  await query('action',send,400);assert.equal(calls.length,0)
  writeFileSync(x.file,ref.body)
  const {task}=await query('action',send)
  let row
  for(let i=0;i<100;i++){
   row=(await query('state?id='+id)).project.tasks.find(r=>r.id===task)
   if(row?.status==='done')break
   await delay(20)
  }
  assert.equal(row.status,'done',row.error)
  assert.equal(row.runs.at(-1).receipt.skills[0].resolvedName,key)
  assert.match(calls[0],/project-only example/)
  assert.doesNotMatch(calls[0],/personal-only|fallback example/)
 }finally{await hub.flushPersistence();app.close();hub.close()}
})
test('The picker, preview and plugin deduplication respect an explicit source without mutating saved choices',async()=>{
 const ui=await import('../public/hub100.js')
 const refs=[{kind:'skill',name:'project:layout-review'}]
 const saved={mode:'manual',skills:['codex-layout-review','codex-other']}
 assert.equal(ui.guideTitle(refs[0].name),'项目 · layout-review')
 assert.equal(ui.guideTitle('personal:layout-review'),'个人 · layout-review')
 assert.equal(ui.guideTitle('codex-other'),'codex-other')
 assert.ok(ui.guideConflict('personal:layout-review',refs))
 assert.ok(ui.guideConflict('codex-layout-review',refs))
 assert.ok(!ui.guideConflict('codex-other',refs))
 assert.deepEqual(ui.effectivePluginChoice(saved,saved.skills,refs).skills,['codex-other'])
 assert.deepEqual(ui.effectivePluginChoice(saved,saved.skills,[]),saved)
})
test('Find a precise filename or skill before partial matches even outside the first 60',async()=>{
 const {rankedReferences}=await import('../public/hub100.js')
 const list=[...Array.from({length:70},(_,i)=>({name:'partial-layout-'+i})),{name:'layout-card'},{name:'project:layout'},{name:'personal:layout'},{name:'src/case/Layout'}]
 assert.deepEqual(rankedReferences(list,'layout').slice(0,4).map(r=>r.name),['project:layout','personal:layout','src/case/Layout','layout-card'])
 assert.equal(rankedReferences(list,''),list)
})
