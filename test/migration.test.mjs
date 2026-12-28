import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {PersistenceStore} from '../persistence.mjs'
import {Hub} from '../hub.mjs'

// W5 behavioral tests for per-task SQLite migration and rollback safety (F17).

const task=(id,extra={})=>({id,room:'group',mode:'chat',lead:'codex',text:'任务 '+id,status:'done',runs:[{id:'r-'+id,answer:'完成 '+id}],...extra})
const project=(id,tasks,extra={})=>({id,name:'项目 '+id,file:'a.md',created:1,versions:[{n:1,content:'一',hash:'h1',at:1},{n:2,content:'二',hash:'h2',at:2}],tasks,...extra})
const plain=value=>JSON.parse(JSON.stringify(value))

function workspace(t){
  const root=mkdtempSync(join(tmpdir(),'agenthub-migrate-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
function sql(root,fn){
  const db=new DatabaseSync(join(root,'projects.sqlite'))
  try{return fn(db)}finally{db.close()}
}
function seedLegacy(root,projects){
  sql(root,db=>{
    db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    for(const p of projects)db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?)').run(p.id,typeof p.raw==='string'?p.raw:JSON.stringify(p))
  })
}
function load(root,options={}){
  const store=new PersistenceStore(root,options)
  const loaded=store.loadInitial()
  return {store,...loaded}
}
const legacyRows=root=>sql(root,db=>plain(db.prepare('SELECT rowid,id,data FROM projects ORDER BY rowid').all()))
const backups=root=>{try{return readdirSync(join(root,'backups')).sort()}catch{return []}}

test('F17: pre-migration VACUUM INTO backup, transactional per-task migration, project seq preservation, duplicate task quarantine, and exact equivalence check', t => {
  const root=workspace(t)
  // Row order, not id order, is the order the user sees.
  const originals=[project('z-first',[task('t1'),task('t2')],{teamConfig:{lead:'codex'},emptyList:[]}),project('a-second',[]),project('m-third',[task('t1')])]
  const duplicate=task('t1',{text:'重复的编号'})
  const damaged={...originals[2],tasks:[...originals[2].tasks,duplicate,null]}
  seedLegacy(root,[originals[0],originals[1],damaged])
  const before=legacyRows(root)

  const first=load(root)
  assert.equal(first.loadFailed,false)
  assert.deepEqual(plain(first.projects),originals,'every project, field, version and task survives in the same order')
  first.store.close()

  assert.deepEqual(legacyRows(root),before,'the 1.3.0 table is not touched')
  const [backup,...others]=backups(root)
  assert.equal(others.length,0)
  const copy=new DatabaseSync(join(root,'backups',backup),{readOnly:true})
  assert.deepEqual(plain(copy.prepare('SELECT rowid,id,data FROM projects ORDER BY rowid').all()),before,'the backup holds the original rows')
  copy.close()
  const kept=sql(root,db=>plain(db.prepare("SELECT raw_key,raw_data FROM quarantine_rows WHERE source_table='tasks' ORDER BY id").all()))
  assert.deepEqual(kept.map(r=>JSON.parse(r.raw_data)),[duplicate,null],'tasks that cannot be stored are kept in full')
  assert.equal(kept[0].raw_key,'m-third/t1')

  const second=load(root)
  assert.deepEqual(plain(second.projects),originals)
  assert.equal(second.store.status().quarantinedCount,2,'opening again does not quarantine twice')
  second.store.close()
  assert.equal(backups(root).length,1,'opening again does not migrate twice')
})

test('F17: a failed upgrade changes nothing, says why, and works once the cause is gone', t => {
  const root=workspace(t)
  seedLegacy(root,[project('p',[task('t1'),task('t2')])])
  const before=legacyRows(root)
  const count=table=>sql(root,db=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n)

  // The upgrade stops half way, after some rows were already written.
  load(root,{}).store.close()
  sql(root,db=>{
    for(const table of ['projects_meta','project_versions','tasks','legacy_rows','schema_meta'])db.exec('DELETE FROM '+table)
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON tasks WHEN NEW.task_id='t2' BEGIN SELECT RAISE(ABORT,'disk full'); END")
  })
  const kept=backups(root)
  const failed=load(root)
  assert.equal(failed.loadFailed,true)
  assert.match(failed.store.status().migrationError,/disk full/)
  assert.equal(failed.store.loadInitial().loadFailed,true,'a probe right after the failure does not start another full attempt')
  failed.store.close()
  assert.deepEqual([count('projects_meta'),count('tasks'),count('schema_meta')],[0,0,0],'no half-migrated rows')
  assert.deepEqual(legacyRows(root),before)
  assert.deepEqual(backups(root),kept,'a failed attempt leaves no extra backup')

  // Without a place for the backup, the upgrade does not start.
  sql(root,db=>db.exec('DROP TRIGGER broken'))
  rmSync(join(root,'backups'),{recursive:true})
  writeFileSync(join(root,'backups'),'not a folder')
  const noBackup=load(root)
  assert.equal(noBackup.loadFailed,true)
  noBackup.store.close()
  assert.equal(count('tasks'),0)

  rmSync(join(root,'backups'))
  const fixed=load(root)
  assert.equal(fixed.loadFailed,false)
  assert.deepEqual(plain(fixed.projects),[project('p',[task('t1'),task('t2')])])
  fixed.store.close()
})

test('F17: only the three newest backups are kept, and other files in that folder stay', t => {
  const root=workspace(t)
  seedLegacy(root,[project('p',[task('t1')])])
  mkdirSync(join(root,'backups'))
  for(const name of ['projects-2020-01-01T00-00-00-000Z.sqlite','projects-2021-01-01T00-00-00-000Z.sqlite','projects-2022-01-01T00-00-00-000Z.sqlite','mine.sqlite'])writeFileSync(join(root,'backups',name),name)
  load(root).store.close()
  const left=backups(root)
  assert.equal(left.length,4)
  assert.ok(left.includes('mine.sqlite')&&left.includes('projects-2022-01-01T00-00-00-000Z.sqlite')&&!left.includes('projects-2020-01-01T00-00-00-000Z.sqlite'))
})

test('F17: work done in an older version after the upgrade is added, and never replaces newer work', t => {
  const root=workspace(t)
  const shared=project('p',[task('t1'),task('t2')])
  seedLegacy(root,[shared])
  const {store,projects}=load(root)
  projects[0].tasks.push(task('new'))
  store.markChanged('p',projects[0])
  store.close()

  // The user went back to 1.3.0, which knows nothing about `new`.
  const v3={n:3,content:'三',hash:'h3',at:3}
  seedLegacy(root,[{...shared,versions:[...shared.versions,v3],tasks:[...shared.tasks,task('old-app')]},project('q',[task('t9')])])
  const again=load(root)
  assert.deepEqual(again.projects.map(p=>[p.id,p.tasks.map(x=>x.id),p.versions.length]),[['p',['t1','t2','new','old-app'],3],['q',['t9'],2]])
  assert.equal(again.store.status().quarantinedCount,0,'nothing was left out, so there is nothing to report')
  again.store.close()

  // Now both sides changed the same task: the newer app wins, and the other copy is kept in full.
  const clash={...shared,tasks:[task('t1',{text:'旧版改过'})]}
  seedLegacy(root,[clash])
  const last=load(root)
  assert.equal(last.projects[0].tasks[0].text,'任务 t1')
  last.store.close()
  assert.deepEqual(JSON.parse(sql(root,db=>db.prepare("SELECT raw_data FROM quarantine_rows WHERE source_table='projects'").get().raw_data)),clash)
})

test('F17: one damaged row costs only that row', t => {
  const root=workspace(t)
  seedLegacy(root,[project('p',[task('t1'),task('t2'),task('t3')])])
  load(root).store.close()
  sql(root,db=>{
    db.exec("UPDATE tasks SET data='{broken' WHERE task_id='t2'")
    db.exec("UPDATE project_versions SET data='{broken' WHERE seq=0")
  })
  const {store,projects:[p]}=load(root)
  assert.deepEqual(p.tasks.map(x=>x.id),['t1','t3'])
  assert.deepEqual(p.versions.map(v=>v.n),[1,2],'version numbers do not shift')
  assert.equal(p.versions[1].content,'二')
  assert.equal(store.status().quarantinedCount,2)
  store.markChanged('p',p);store.close()
  const again=load(root)
  assert.deepEqual(plain(again.projects[0]),plain(p))
  assert.equal(again.store.status().quarantinedCount,2)
  again.store.close()
})

test('F17: a save writes only what changed, and a wrong hint about new tasks loses nothing', t => {
  const root=workspace(t)
  const {store}=load(root)
  const p=project('p',[task('t1'),task('t2')])
  store.markChanged('p',p)
  sql(root,db=>db.exec("CREATE TABLE writes (id TEXT); CREATE TRIGGER seen AFTER INSERT ON tasks BEGIN INSERT INTO writes VALUES(NEW.task_id); END"))
  const writes=()=>sql(root,db=>{const ids=db.prepare('SELECT id FROM writes').all().map(r=>r.id);db.exec('DELETE FROM writes');return ids})
  p.tasks[1].status='running'
  store.markChanged('p',p,{task:'t2'})
  assert.deepEqual(writes(),['t2'])
  store.markChanged('p',p)
  assert.deepEqual(writes(),[],'nothing changed, nothing rewritten')
  p.tasks.push(task('t3'));p.tasks[0].text='改过'
  store.markChanged('p',p,{task:'t2'})
  assert.deepEqual(writes(),['t1','t3'])
  store.close()
  const again=load(root)
  assert.deepEqual(plain(again.projects),[plain(p)])
  again.store.close()
})

test('F17: after a restart the disk matches memory for a group task, a question and a stopped task', async t => {
  const root=workspace(t)
  let asked=false
  const runner=async o=>{
    o.progress({kind:'thinking_stream',delta:'…'});o.progress({kind:'tool',text:'read'})
    await wait(20)
    if(o.agent==='antigravity'&&!asked){asked=true;return {session:'s',answer:'?',question:{prompt:'选哪一个？',options:['甲','乙'],kind:'choice'}}}
    if(o.agent==='cursor')await new Promise((_,reject)=>o.signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}))
    return {session:'s',answer:'ok'}
  }
  const hub=new Hub(root,runner,{useWorker:true,coalesceMs:20,cursorStaggerMs:0,confinementCheck:()=>true})
  t.after(()=>hub.close())
  const id=hub.list()[0].id,find=x=>hub.project(id).tasks.find(v=>v.id===x)
  const send=agent=>hub.submit(id,{mode:'chat',room:agent,lead:agent,text:'go',key:crypto.randomUUID()})
  const [done,question,stopped]=['codex','antigravity','cursor'].map(send)
  for(let i=0;i<100&&!(find(done).status==='done'&&find(question).status==='question'&&find(stopped).runs.length);i++)await wait(20)
  hub.stop(id,stopped)
  await wait(50)
  await hub.flushPersistence()
  assert.deepEqual([done,question,stopped].map(x=>find(x).status),['done','question','stopped'])
  const memory=plain(hub.project(id))
  // Read while the first hub is still open, so nothing it does on close can hide a missing save.
  const reader=load(root)
  assert.deepEqual(plain(reader.projects.find(p=>p.id===id)),memory)
  reader.store.close()
})
