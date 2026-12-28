import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {chmodSync,mkdtempSync,rmSync,writeFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {Setup} from '../setup.mjs'
import {createApp} from '../server.mjs'

// W1 behavioral regression tests for persistence & lifecycle resilience (F01, F06, F07, F24, F25).

test('F01: SQLite lock during streaming, completion, or read-only SELECT never crashes server', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f01-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let externalDb=null
  let hub=null
  t.after(()=>{
    try{externalDb?.exec('ROLLBACK')}catch{}
    try{externalDb?.close()}catch{}
    try{hub?.close()}catch{}
  })
  const runner=async ({progress})=>{
    progress({kind:'thinking_stream',delta:'step 1 '})
    await wait(30)
    progress({kind:'update'})
    await wait(30)
    return {session:crypto.randomUUID(),answer:'完成',handoff:'',input:10,output:5}
  }
  hub=new Hub(root,runner,{coalesceMs:50,busyTimeoutMs:5000,useWorker:true})
  const id=hub.list()[0].id
  await hub.flushPersistence()

  // Open an external connection holding an active read transaction while tasks stream and complete.
  externalDb=new DatabaseSync(join(root,'projects.sqlite'))
  externalDb.exec('BEGIN DEFERRED')
  const countRow=externalDb.prepare('SELECT COUNT(*) AS c FROM projects_meta').get()
  assert.ok(countRow.c>=1)

  const taskId=hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'test lock safety',key:crypto.randomUUID()})
  for(let i=0;i<40;i++){
    if(hub.get(id).tasks.find(x=>x.id===taskId)?.status==='done')break
    await wait(50)
  }
  externalDb.exec('COMMIT')
  await hub.flushPersistence()

  const p=hub.get(id)
  const task=p.tasks.find(x=>x.id===taskId)
  assert.equal(task.status,'done')
  assert.equal(hub.persistenceStatus().ok,true)
})

test('F06: failed persistence commit in pump() rolls back running state and unblocks queue', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f06-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let calls=0
  const failingStore={
    loadInitial:()=>({projects:[],defaults:new Map(),quarantined:[]}),
    status:()=>({ok:true,degraded:false,consecutiveErrors:0,lastError:'',lastSavedAt:0,quarantinedCount:0,quarantined:[]}),
    markChanged:()=>true,
    saveDefault:()=>true,
    commitProject:()=>({ok:false,error:'simulated lock failure'}),
    flush:async()=>({ok:true}),
    close:()=>{}
  }
  const hub=new Hub(root,async()=>{calls++;return {session:'s1',answer:'ok'}},{persistence:failingStore})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  const taskId=hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'hello',key:crypto.randomUUID()})
  await wait(30)
  const task=hub.get(id).tasks.find(x=>x.id===taskId)
  assert.equal(task.status,'queued','task must roll back to queued rather than sticking in running')
  assert.equal(calls,0,'runner must not launch when commit fails')
  assert.equal(hub.live.has(taskId),false,'live map must release claim on commit failure')
})

test('F07: damaged project row and corrupt setup.json quarantine bad records instead of crashing startup', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f07-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  // Seed one valid project row and one truncated corrupt project row.
  const db=new DatabaseSync(join(root,'projects.sqlite'))
  db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  db.exec('CREATE TABLE model_defaults (scope TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const validProject={id:'p-ok',name:'Valid Project',versions:[{n:1,content:'',hash:'h1',at:1}],tasks:[]}
  db.prepare('INSERT INTO projects VALUES(?,?)').run('p-ok',JSON.stringify(validProject))
  db.prepare('INSERT INTO projects VALUES(?,?)').run('p-bad','{"id":"p-bad","name":"Broken",')
  db.close()

  // Seed corrupt setup.json.
  writeFileSync(join(root,'setup.json'),'{corrupt json', 'utf8')

  const setup=new Setup(root,{find:()=>undefined})
  t.after(()=>setup.close())
  assert.ok(setup.configWarning.includes('setup.json'),'setup should record configWarning')
  assert.ok(readdirSync(root).some(f=>f.startsWith('setup.json.corrupt-')),'corrupt setup.json should be backed up')

  const hub=new Hub(root,async()=>({session:'s1',answer:'ok'}))
  t.after(()=>hub.close())
  assert.deepEqual(hub.list().map(p=>p.id),['p-ok'],'valid project still loads cleanly')
  const st=hub.persistenceStatus()
  assert.ok(st.quarantinedCount>=1,'corrupt project row should be quarantined')
  assert.equal(st.quarantined[0].rawKey,'p-bad')
})

test('F24: queued official Claude tasks wait for provider discovery after restart instead of failing falsely', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f24-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let invoked=0
  const hub=new Hub(root,async()=>{invoked++;return {session:'s1',answer:'ok'}},{deferPump:true})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'queued before ready',key:crypto.randomUUID()})
  await wait(30)
  assert.equal(invoked,0,'queue must wait while deferPump holds startup until discovery finishes')
  hub.startQueue()
  await wait(50)
  assert.equal(invoked,1,'queue starts cleanly once startQueue() is called after discovery')
})

test('F25: initial /api/state responds immediately while Claude discovery runs asynchronously', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f25-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const slowSetup=new Setup(root,{find:()=>undefined})
  slowSetup.discoverClaude=async()=>{
    slowSetup.discoveryPending=true
    await wait(800)
    slowSetup.discoveryPending=false
    slowSetup.discoveryDone=true
  }
  const app=createApp({root,port:0,setup:slowSetup,trackProcesses:false})
  t.after(()=>app.close())
  const origin=await app.listen()
  const t0=Date.now()
  const res=await fetch(origin+'/api/state',{headers:{'X-AgentHub':'local'}})
  const elapsed=Date.now()-t0
  assert.equal(res.status,200)
  const body=await res.json()
  assert.ok(elapsed<400,`expected fast non-blocking /api/state (<400ms), got ${elapsed}ms`)
  assert.equal(body.discoveryPending,true)
})

test('P1-2/P1-3: locked DB at launch creates no duplicate sample and recovers when lock clears; large corrupt rows quarantine without truncation', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-p1-23-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  // Seed a real project + a >300KB corrupt project row
  const seedDb=new DatabaseSync(join(root,'projects.sqlite'))
  seedDb.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const realProj={id:'real-p1',name:'My Real Project',file:'a.md',tasks:[],versions:[{n:1,content:'hello',hash:'h',at:1}],created:1}
  const bigCorrupt='{"id":"bad","broken":"'+'X'.repeat(320000)
  seedDb.prepare('INSERT INTO projects VALUES(?,?)').run('real-p1',JSON.stringify(realProj))
  seedDb.prepare('INSERT INTO projects VALUES(?,?)').run('bad-big',bigCorrupt)
  seedDb.close()

  // Lock DB exclusively before launching Hub (P1-2)
  const locker=new DatabaseSync(join(root,'projects.sqlite'))
  locker.exec('BEGIN EXCLUSIVE')
  let hub=null
  t.after(()=>{
    try{locker.exec('ROLLBACK')}catch{}
    try{locker.close()}catch{}
    try{hub?.close()}catch{}
  })
  hub=new Hub(root,async()=>({session:'s1',answer:'ok'}),{busyTimeoutMs:300,useWorker:true})
  assert.equal(hub.loadFailed,true,'Hub must stay in loadFailed state while DB is locked')
  assert.equal(hub.list().length,0,'must NOT fabricate a duplicate sample project while locked')
  assert.throws(()=>hub.create('Should Fail'),/数据库当前被外部占用/)

  // Release lock and wait for automatic load retry
  locker.exec('ROLLBACK')
  locker.close()
  for(let i=0;i<30;i++){
    if(!hub.loadFailed)break
    await wait(100)
  }
  assert.equal(hub.loadFailed,false,'Hub must recover automatically once lock clears')
  assert.deepEqual(hub.list().map(p=>p.name),['My Real Project'])

  // Verify >300KB corrupt row was quarantined in full with zero truncation (P1-3)
  await hub.flushPersistence()
  hub.close()
  const inspectDb=new DatabaseSync(join(root,'projects.sqlite'))
  inspectDb.exec('PRAGMA busy_timeout = 5000')
  const qRow=inspectDb.prepare("SELECT raw_data FROM quarantine_rows WHERE raw_key = 'bad-big'").get()
  inspectDb.close()
  assert.equal(qRow?.raw_data.length,bigCorrupt.length,'quarantine must preserve complete row without 262144-byte truncation')
})

test('P1-4/P1-5: worker mode waits for durable SQLite commit before launching agent and automatically retries failed saves', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-p1-45-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let spawned=0
  const hub=new Hub(root,async()=>{spawned++;return {session:'s1',answer:'ok'}},{useWorker:true})
  t.after(()=>{try{hub.close()}catch{}})
  const pid=hub.list()[0].id
  await hub.flushPersistence()

  // Hold real SQLite EXCLUSIVE lock past worker busy_timeout (5000ms) -> pump() MUST NOT spawn agent & sets degraded=true (P1-5)
  const locker=new DatabaseSync(join(root,'projects.sqlite'))
  locker.exec('BEGIN EXCLUSIVE')
  t.after(()=>{try{locker.exec('ROLLBACK')}catch{};try{locker.close()}catch{}})

  const tid=hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'test commit gate',key:crypto.randomUUID()})
  // Wait for worker busy_timeout (5000ms) to expire cleanly
  for(let i=0;i<70;i++){
    if(hub.persistenceStatus().degraded)break
    await wait(100)
  }
  assert.equal(spawned,0,'agent must NOT launch before worker confirms SQLite commit')
  assert.equal(hub.persistenceStatus().degraded,true,'failed write must surface degraded state')

  // Release lock -> automatic retry timer must flush pending write and clear degraded without any unrelated edit (P1-4)
  locker.exec('ROLLBACK')
  locker.close()
  for(let i=0;i<30;i++){
    if(!hub.persistenceStatus().degraded)break
    await wait(120)
  }
  assert.equal(hub.persistenceStatus().degraded,false,'failed save must recover automatically via retry timer')
  assert.ok(tid)
})

test('N1-1/N2-2: older failed save never overwrites newer snapshot and queued tasks restart automatically on persistence recovery', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-n11-n22-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let ran=0
  const hub=new Hub(root,async o=>{ran++;return {session:'s1',answer:'done:'+o.prompt.slice(0,20)}},{useWorker:true,coalesceMs:20})
  t.after(()=>{try{hub.close()}catch{}})
  const pid=hub.list()[0].id
  await hub.flushPersistence()

  // Lock DB exclusively -> submit task (enters queued, commit fails after 5s busy_timeout -> degraded=true & ran=0)
  // then write Older Name V1 and Newer Name V2 while locked -> on unlock, ONLY V2 persists & queued task auto-starts (N1-1 + N2-2)!
  const locker=new DatabaseSync(join(root,'projects.sqlite'))
  locker.exec('BEGIN EXCLUSIVE')
  t.after(()=>{try{locker.exec('ROLLBACK')}catch{};try{locker.close()}catch{}})

  hub.project(pid).name='Older Name V1'
  const qTaskId=hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'run after recovery',key:crypto.randomUUID()})
  for(let i=0;i<70;i++){
    if(hub.persistenceStatus().degraded)break
    await wait(100)
  }
  assert.equal(hub.persistenceStatus().degraded,true)
  assert.equal(ran,0,'queued task must wait while persistence is degraded')

  // Now update project name to Newer Name V2 while still degraded (supersedes failed V1)
  hub.project(pid).name='Newer Name V2'
  hub.save(hub.project(pid))

  // Release lock -> worker retries latest V2 (dropping stale V1), clears degraded, and automatically pumps queued task (N2-2)
  locker.exec('ROLLBACK')
  locker.close()
  for(let i=0;i<40;i++){
    const st=hub.get(pid).tasks.find(x=>x.id===qTaskId)?.status
    if(!hub.persistenceStatus().degraded&&st==='done')break
    await wait(120)
  }
  await hub.flushPersistence()
  assert.equal(hub.persistenceStatus().degraded,false)
  assert.equal(ran,1,'queued task must restart automatically once persistence recovers')
  assert.equal(hub.get(pid).tasks.find(x=>x.id===qTaskId)?.status,'done')

  // Verify SQLite holds Newer Name V2, never overwritten by Older Name V1
  hub.close()
  const inspectDb=new DatabaseSync(join(root,'projects.sqlite'))
  inspectDb.exec('PRAGMA busy_timeout = 5000')
  const row=inspectDb.prepare('SELECT data FROM projects_meta WHERE id = ?').get(pid)
  inspectDb.close()
  assert.equal(JSON.parse(row.data).name,'Newer Name V2','older failed save must never overwrite newer snapshot')
})
