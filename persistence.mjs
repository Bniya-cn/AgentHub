/**
 * Single-owner SQLite persistence module for AgentHub.
 * Runs all live writes off the main event loop inside a dedicated Node worker thread
 * with PRAGMA journal_mode = WAL and PRAGMA busy_timeout = 5000.
 * Never throws synchronous exceptions into caller timers or stream handlers.
 */
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {chmodSync,existsSync,mkdirSync,readdirSync,renameSync,rmSync,statSync,statfsSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'

const DEFAULT_BUSY_TIMEOUT_MS=5000
const DEFAULT_COALESCE_MS=500
const MAX_WRITE_RETRIES=3
const SCHEMA_VERSION=2
const KEEP_BACKUPS=3
const MIGRATION_RETRY_MS=30000

const digest=text=>createHash('sha1').update(text).digest('hex')

function isLockError(err){
  const msg=String(err?.message||err||'')
  const code=String(err?.code||err?.errstr||'')
  return /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(msg+' '+code)
}

function sleepSync(ms){
  const sab=new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(sab),0,0,Math.max(1,ms))
}

function openConfiguredDb(dbPath,busyTimeoutMs=DEFAULT_BUSY_TIMEOUT_MS,{initTimeoutMs=null}={}){
  mkdirSync(dirname(dbPath),{recursive:true,mode:0o700})
  const db=new DatabaseSync(dbPath)
  const effectiveBusy=Number.isFinite(initTimeoutMs)?Math.max(100,initTimeoutMs):Math.max(5000,Number(busyTimeoutMs)||DEFAULT_BUSY_TIMEOUT_MS)
  db.exec(`PRAGMA busy_timeout = ${effectiveBusy}`)
  try{db.exec('PRAGMA journal_mode = WAL')}catch{}
  try{db.exec('PRAGMA synchronous = NORMAL')}catch{}
  db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS model_defaults (scope TEXT PRIMARY KEY, data TEXT NOT NULL)')
  db.exec(`CREATE TABLE IF NOT EXISTS quarantine_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_table TEXT NOT NULL,
    raw_key TEXT NOT NULL,
    raw_data TEXT NOT NULL,
    error TEXT NOT NULL,
    quarantined_at INTEGER NOT NULL
  )`)
  // Per-task storage (W5). `projects` above is the 1.3.0 layout: migrated from, never written again.
  db.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS projects_meta (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS project_versions (project_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (project_id, seq))')
  db.exec('CREATE TABLE IF NOT EXISTS tasks (project_id TEXT NOT NULL, task_id TEXT NOT NULL, seq INTEGER NOT NULL, status TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (project_id, task_id))')
  db.exec('CREATE TABLE IF NOT EXISTS legacy_rows (id TEXT PRIMARY KEY, hash TEXT NOT NULL)')
  return db
}

/** Every write goes through one transaction, so a crash never leaves half a save. */
function createWriter(db){
  const meta=db.prepare(`INSERT INTO projects_meta (id,seq,revision,updated_at,data)
    VALUES(?,(SELECT COALESCE(MAX(seq),-1)+1 FROM projects_meta),1,?,?)
    ON CONFLICT(id) DO UPDATE SET revision=revision+1,updated_at=excluded.updated_at,data=excluded.data`)
  const version=db.prepare('INSERT OR REPLACE INTO project_versions VALUES(?,?,?)')
  const task=db.prepare('INSERT OR REPLACE INTO tasks VALUES(?,?,?,?,?,?)')
  const dropVersions=db.prepare('DELETE FROM project_versions WHERE project_id = ?')
  const dropTasks=db.prepare('DELETE FROM tasks WHERE project_id = ?')
  const modelDefault=db.prepare('INSERT OR REPLACE INTO model_defaults VALUES(?,?)')
  const rows=payload=>{
    const at=Date.now()
    for(const p of payload.projects||[]){
      meta.run(p.id,at,p.meta)
      if(p.full){dropVersions.run(p.id);dropTasks.run(p.id)}
      for(const v of p.versions)version.run(p.id,v.seq,v.data)
      for(const t of p.tasks)task.run(p.id,t.id,t.seq,t.status,at,t.data)
    }
    for(const item of payload.defaults||[])modelDefault.run(item.scope,item.data)
  }
  const write=payload=>{
    db.exec('BEGIN IMMEDIATE')
    try{rows(payload);db.exec('COMMIT')}
    catch(err){try{db.exec('ROLLBACK')}catch{};throw err}
  }
  write.rows=rows
  return write
}

/**
 * Turn a project into rows. `known` holds what is already on disk, so unchanged tasks are skipped.
 * `changed` names the tasks a caller touched; null compares every task.
 */
function projectRows(id,project,known=null,changed=null){
  const {tasks:rawTasks,versions:rawVersions,...meta}=project
  const tasks=Array.isArray(rawTasks)?rawTasks:[]
  const versions=Array.isArray(rawVersions)?rawVersions:[]
  const full=!known||tasks.length<known.tasks.size||versions.length<known.versions.length
  // A task nobody announced means the hint is incomplete, so compare everything.
  const announced=changed&&known?[...changed].filter(t=>!known.tasks.has(t)).length:0
  const every=full||!changed||tasks.length!==known.tasks.size+announced
  const next={tasks:new Map(full?[]:known.tasks),versions:full?[]:[...known.versions]}
  const rows={id,full,meta:JSON.stringify(meta),tasks:[],versions:[]}
  tasks.forEach((t,seq)=>{
    if(!every&&!changed.has(t.id))return
    const data=JSON.stringify(t),hash=digest(data),old=next.tasks.get(t.id)
    if(old&&old.hash===hash&&old.seq===seq)return
    next.tasks.set(t.id,{seq,hash})
    rows.tasks.push({id:t.id,seq,status:String(t.status||''),data})
  })
  // Versions are append-only; a full comparison also notices edits.
  for(let seq=every?0:next.versions.length;seq<versions.length;seq++){
    const data=JSON.stringify(versions[seq]),hash=digest(data)
    if(next.versions[seq]===hash)continue
    next.versions[seq]=hash
    rows.versions.push({seq,data})
  }
  if(!full&&next.tasks.size!==tasks.length)return projectRows(id,project)
  return {rows,known:next}
}

/** Read every project back in its original order. `onBad` decides what happens to a damaged row. */
function readProjects(db,onBad){
  const projects=[],known=new Map()
  const taskRows=db.prepare('SELECT task_id,seq,data FROM tasks WHERE project_id = ? ORDER BY seq')
  const versionRows=db.prepare('SELECT seq,data FROM project_versions WHERE project_id = ? ORDER BY seq')
  const parse=(table,key,row,where)=>{
    try{
      const value=JSON.parse(row.data)
      if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid '+table+' record structure')
      return value
    }catch(err){onBad(table,key,String(row.data||''),err,where);return null}
  }
  for(const row of db.prepare('SELECT id,data FROM projects_meta ORDER BY seq').all()){
    const meta=parse('projects_meta',row.id,row,[row.id])
    if(!meta)continue
    const seen={tasks:new Map(),versions:[]},tasks=[],versions=[]
    for(const r of versionRows.all(row.id)){
      const v=parse('project_versions',row.id+'/'+r.seq,r,[row.id,r.seq])
      // Version numbers are positions, so a damaged one keeps its place instead of shifting the rest.
      versions.push(v||{n:r.seq+1,by:'system',content:'（这个版本的数据已损坏，原始内容保留在隔离区。）',hash:'',at:0,checks:null})
      seen.versions.push(v?digest(r.data):'')
    }
    for(const r of taskRows.all(row.id)){
      const t=parse('tasks',row.id+'/'+r.task_id,r,[row.id,r.task_id])
      if(!t)continue
      tasks.push(t)
      seen.tasks.set(r.task_id,{seq:r.seq,hash:digest(r.data)})
    }
    projects.push({...meta,tasks,...(Object.hasOwn(meta,'versions')?{}:{versions})})
    known.set(row.id,seen)
  }
  return {projects,known}
}

/** WAL-safe copy taken before the layout changes. Returns the file, or throws before anything was touched. */
function backupDatabase(db,dbPath){
  const dir=join(dirname(dbPath),'backups')
  const {page_count:pages}=db.prepare('PRAGMA page_count').get()
  const {page_size:pageSize}=db.prepare('PRAGMA page_size').get()
  mkdirSync(dir,{recursive:true,mode:0o700})
  // Room for the backup itself and for the migrated copy inside the database.
  const need=pages*pageSize*2.5,disk=statfsSync(dir)
  if(disk.bavail*disk.bsize<need){
    throw Error('磁盘剩余空间不足，升级数据前无法创建备份（约需 '+Math.ceil(need/1048576)+' MB）。原数据没有改动，腾出空间后会自动重试。')
  }
  const file=join(dir,'projects-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite'),partial=file+'.partial'
  try{
    rmSync(partial,{force:true})
    db.prepare('VACUUM INTO ?').run(partial)
    chmodSync(partial,0o600)
    renameSync(partial,file)
  }catch(err){rmSync(partial,{force:true});throw err}
  return file
}

function pruneBackups(dbPath){
  const dir=join(dirname(dbPath),'backups')
  const files=readdirSync(dir).filter(name=>/^projects-[\dTZ-]+\.sqlite$/.test(name)).sort()
  for(const name of files.slice(0,-KEEP_BACKUPS))rmSync(join(dir,name),{force:true})
}

function parseLegacyProject(row){
  const parsed=JSON.parse(row.data)
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||typeof parsed.id!=='string'||!Array.isArray(parsed.tasks)){
    throw Error('invalid project record structure')
  }
  return parsed
}

/**
 * Move 1.3.0 rows (one JSON per project) to one row per task. All or nothing: any difference between the
 * old and the migrated copy rolls back. The old table stays as it was, so a downgrade still opens.
 */
function migrateLegacyProjects(db,dbPath,quarantine){
  const version=()=>Number(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value||1)
  const legacyRows=()=>db.prepare('SELECT id,data FROM projects ORDER BY rowid').all()
  const first=version()<SCHEMA_VERSION
  const hashes=new Map(db.prepare('SELECT id,hash FROM legacy_rows').all().map(r=>[r.id,r.hash]))
  const key=row=>String(row.id??'')
  if(!first&&!legacyRows().some(row=>hashes.get(key(row))!==digest(String(row.data))))return
  const backup=first&&db.prepare('SELECT 1 FROM projects LIMIT 1').get()?backupDatabase(db,dbPath):''
  try{
    db.exec('BEGIN IMMEDIATE')
    const writer=createWriter(db)
    const remember=db.prepare('INSERT OR REPLACE INTO legacy_rows VALUES(?,?)')
    const current=new Map(readProjects(db,()=>{}).projects.map(p=>[p.id,p]))
    const expected=[]
    for(const row of legacyRows()){
      const hash=digest(String(row.data))
      if(!first&&hashes.get(key(row))===hash)continue
      remember.run(key(row),hash)
      let project
      try{project=parseLegacyProject(row)}
      catch(err){quarantine('projects',key(row),String(row.data??''),err);continue}
      const seen=new Set(),tasks=[]
      for(const t of project.tasks){
        const id=t&&typeof t==='object'&&typeof t.id==='string'?t.id:''
        if(id&&!seen.has(id)){seen.add(id);tasks.push(t);continue}
        quarantine('tasks',project.id+'/'+id,JSON.stringify(t),Error(id?'duplicate task id':'task without an id'))
      }
      project={...project,tasks}
      const mine=current.get(project.id)
      if(mine){
        if(first){quarantine('projects',key(row),String(row.data),Error('duplicate project id'));continue}
        // An older AgentHub wrote here after the migration. Add what is new; never replace what is here.
        const own=new Map(mine.tasks.map(t=>[t.id,t]))
        const theirs=project.versions||[],shared=Math.min(theirs.length,mine.versions.length)
        const sameVersions=isDeepStrictEqual(theirs.slice(0,shared),mine.versions.slice(0,shared))
        if(!sameVersions||tasks.some(t=>own.has(t.id)&&!isDeepStrictEqual(own.get(t.id),t))){
          quarantine('projects',key(row),String(row.data),Error('changed by an older version; the newer copy was kept'))
        }
        project={...mine,tasks:[...mine.tasks,...tasks.filter(t=>!own.has(t.id))],
          versions:sameVersions&&theirs.length>shared?theirs:mine.versions}
      }
      current.set(project.id,project)
      writer.rows({projects:[projectRows(project.id,project).rows]})
      expected.push(project)
    }
    const stored=new Map(readProjects(db,(table,id,raw,err)=>{if(first)throw err}).projects.map(p=>[p.id,p]))
    for(const p of expected){
      const {versions,...rest}=p
      if(!isDeepStrictEqual(stored.get(p.id),{...rest,versions:versions===undefined?[]:versions}))throw Error('升级后的数据与原数据不一致，已撤销升级，原数据没有改动。')
    }
    if(first&&!isDeepStrictEqual([...stored.keys()],expected.map(p=>p.id)))throw Error('升级后的项目顺序与原数据不一致，已撤销升级，原数据没有改动。')
    db.prepare("INSERT OR REPLACE INTO schema_meta VALUES('schema_version',?)").run(String(SCHEMA_VERSION))
    db.exec('COMMIT')
  }catch(err){
    try{db.exec('ROLLBACK')}catch{}
    // Nothing changed, so this copy is redundant and must not push out a useful older one.
    if(backup)rmSync(backup,{force:true})
    throw err
  }
  if(backup)try{pruneBackups(dbPath)}catch{}
}

// --- Worker thread entrypoint ---
if(!isMainThread&&workerData?.role==='agenthub-persistence-load-probe'){
  const {dbPath,initTimeoutMs=200}=workerData
  let db=null
  try{
    db=openConfiguredDb(dbPath,initTimeoutMs,{initTimeoutMs})
    db.prepare('SELECT id FROM projects_meta LIMIT 1').all()
    parentPort.postMessage({ok:true})
  }catch(err){
    parentPort.postMessage({ok:false,error:String(err?.message||err)})
  }finally{
    try{db?.close()}catch{}
  }
}

if(!isMainThread&&workerData?.role==='agenthub-persistence-worker'){
  const {dbPath,busyTimeoutMs=DEFAULT_BUSY_TIMEOUT_MS}=workerData
  let db=null
  let write=null
  let initError=''

  const ensureOpen=()=>{
    if(db)return true
    try{
      db=openConfiguredDb(dbPath,busyTimeoutMs)
      write=createWriter(db)
      initError=''
      return true
    }catch(err){
      initError=String(err?.message||err)
      return false
    }
  }

  // busy_timeout already waits at least 5 s for a lock; the main thread schedules further retries.
  const save=payload=>{
    if(!ensureOpen())return {ok:false,error:initError||'database unavailable'}
    try{write(payload);return {ok:true}}
    catch(err){return {ok:false,error:String(err?.message||err||'write failed')}}
  }

  ensureOpen()
  try{parentPort.postMessage({op:'ready'})}catch{}

  parentPort.on('message',msg=>{
    const {id,op,barrier}=msg||{}
    let result={ok:true}
    if(op==='batch'){
      result=save(msg)
    }else if(op==='close'){
      if(msg.projects?.length||msg.defaults?.length)result=save(msg)
      try{db?.close()}catch{}
      db=null
    }
    if(barrier){
      const view=new Int32Array(barrier)
      Atomics.store(view,0,result.ok?1:2)
      Atomics.notify(view,0,1)
    }
    if(id!==undefined){
      try{parentPort.postMessage({id,op,...result})}catch{}
    }
    if(op==='close')process.exit(0)
  })
}

// --- Main thread store ---
export class PersistenceStore{
  constructor(root,{busyTimeoutMs=DEFAULT_BUSY_TIMEOUT_MS,coalesceMs=DEFAULT_COALESCE_MS,onStatusChange=null,logError=null,memoryOnly=false,useWorker=false}={}){
    this.root=root
    this.dbPath=join(root,'projects.sqlite')
    this.busyTimeoutMs=busyTimeoutMs
    this.coalesceMs=coalesceMs
    this.onStatusChange=typeof onStatusChange==='function'?onStatusChange:null
    this.logError=typeof logError==='function'?logError:null
    this.memoryOnly=memoryOnly===true
    this.useWorker=useWorker===true&&!this.memoryOnly
    this.closed=false
    // Changed projects are only marked here and turned into rows when they are sent, so what is saved is
    // always the newest state. `tasks` names the changed tasks; null means compare all of them.
    this.dirty=new Map()
    this.latest=new Map()
    this.known=new Map()
    this.pendingDefaults=new Map()
    this.writeSeq=0
    this.latestDefaultSeq=new Map()
    this.flushTimer=null
    this.retryTimer=null
    this.nextMsgId=1
    this.inflight=new Map()
    this.quarantined=[]
    this.state={
      ok:true,
      degraded:false,
      loadFailed:false,
      consecutiveErrors:0,
      lastError:'',
      lastSavedAt:0,
      initError:'',
      migrationError:''
    }
    this.migrationRetryAt=0
    this.worker=null
    this.workerReady=false
    this.syncDb=null
    this.syncWrite=null
    if(!this.memoryOnly){
      mkdirSync(root,{recursive:true,mode:0o700})
    }
  }

  /**
   * Perform isolated initial load of projects & model_defaults.
   * Corrupt rows are quarantined instead of crashing startup.
   * Locked/unopenable databases degrade cleanly instead of throwing uncaught.
   */
  loadInitial({initBusyTimeoutMs=1200}={}){
    let projects=[]
    const defaults=new Map()
    if(this.memoryOnly){
      return {projects,defaults,quarantined:[],loadFailed:false}
    }
    // A failed upgrade (for example a full disk) is retried, but not on every probe.
    if(Date.now()<this.migrationRetryAt)return {projects,defaults,quarantined:[...this.quarantined],loadFailed:true}
    let db=null
    let loadFailed=false
    try{
      // P1-2: Bounded initial timeout prevents freezing startup for 15+ seconds when another process locks SQLite.
      db=openConfiguredDb(this.dbPath,this.busyTimeoutMs,{initTimeoutMs:Math.min(initBusyTimeoutMs,this.busyTimeoutMs)})
      // After open succeeds, ensure full busy_timeout >= 5000 for ongoing sync operations.
      if(!this.useWorker)db.exec(`PRAGMA busy_timeout = ${Math.max(5000,Number(this.busyTimeoutMs)||DEFAULT_BUSY_TIMEOUT_MS)}`)
      const qStmt=db.prepare('INSERT INTO quarantine_rows (source_table,raw_key,raw_data,error,quarantined_at) VALUES(?,?,?,?,?)')
      const delDef=db.prepare('DELETE FROM model_defaults WHERE scope = ?')

      this.quarantined=[]
      try{migrateLegacyProjects(db,this.dbPath,(table,key,raw,err)=>qStmt.run(table,key,raw,String(err?.message||err),Date.now()))}
      catch(err){
        if(!isLockError(err)){
          this.migrationRetryAt=Date.now()+MIGRATION_RETRY_MS
          this.state.migrationError=String(err?.message||err)
        }
        throw err
      }
      this.state.migrationError=''
      try{
        const existingQ=db.prepare('SELECT id,source_table,raw_key,error,quarantined_at FROM quarantine_rows ORDER BY id DESC LIMIT 50').all()
        for(const row of existingQ){
          this.quarantined.push({
            id:row.id,
            sourceTable:row.source_table,
            rawKey:row.raw_key,
            error:row.error,
            quarantinedAt:row.quarantined_at
          })
        }
      }catch{}

      for(const row of db.prepare('SELECT scope,data FROM model_defaults').all()){
        try{
          const parsed=JSON.parse(row.data)
          if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('invalid model_defaults object')
          defaults.set(row.scope,parsed)
        }catch(err){
          const msg=String(err?.message||err)
          const ts=Date.now()
          // P1-3: Store the complete raw row without truncation before removing it from the live table.
          try{qStmt.run('model_defaults',String(row.scope||''),String(row.data||''),msg,ts);delDef.run(row.scope)}catch{}
          this.quarantined.unshift({sourceTable:'model_defaults',rawKey:String(row.scope||''),error:msg,quarantinedAt:ts})
        }
      }

      const removeDamaged={
        projects_meta:db.prepare('DELETE FROM projects_meta WHERE id = ?'),
        project_versions:db.prepare('DELETE FROM project_versions WHERE project_id = ? AND seq = ?'),
        tasks:db.prepare('DELETE FROM tasks WHERE project_id = ? AND task_id = ?')
      }
      const loaded=readProjects(db,(table,key,raw,err,where)=>{
        const msg=String(err?.message||err)
        const ts=Date.now()
        // P1-3: Store the entire damaged row in quarantine_rows (never slice/truncate) before removing it.
        try{qStmt.run(table,key,raw,msg,ts);removeDamaged[table].run(...where)}catch{}
        this.quarantined.unshift({sourceTable:table,rawKey:key,error:msg,quarantinedAt:ts})
      })
      projects=loaded.projects
      this.known=loaded.known
      this.state.ok=true
      this.state.degraded=false
      this.state.loadFailed=false
      this.state.initError=''
      this.state.lastError=''
      this.state.consecutiveErrors=0
    }catch(err){
      loadFailed=true
      const msg=String(err?.message||err)
      this.state.ok=false
      this.state.degraded=true
      this.state.loadFailed=true
      this.state.consecutiveErrors++
      this.state.lastError=msg
      this.state.initError=msg
      this.logError?.(`persistence loadInitial failed: ${msg}`)
    }finally{
      if(this.useWorker){
        try{db?.close()}catch{}
      }else if(db){
        this.syncDb=db
        try{this.syncWrite=createWriter(db)}catch{}
      }
    }
    if(this.useWorker&&!loadFailed)this._startWorker()
    return {projects,defaults,quarantined:[...this.quarantined],loadFailed}
  }

  /**
   * Non-blocking off-main-thread lock probe for startup recovery (P1-2).
   * Prevents freezing the HTTP event loop while another process holds a SQLite lock.
   */
  probeReadableAsync({timeoutMs=200}={}){
    if(this.memoryOnly||this.closed)return Promise.resolve({ok:true})
    return new Promise(resolveProbe=>{
      const worker=new Worker(fileURLToPath(import.meta.url),{
        workerData:{role:'agenthub-persistence-load-probe',dbPath:this.dbPath,initTimeoutMs:timeoutMs}
      })
      worker.unref()
      let done=false
      const finish=val=>{if(!done){done=true;resolveProbe(val)}}
      worker.on('message',msg=>finish(msg||{ok:false}))
      worker.on('error',err=>finish({ok:false,error:String(err?.message||err)}))
      worker.on('exit',()=>finish({ok:false,error:'probe exited'}))
    })
  }

  _runSyncSafe(payload){
    if(this.closed)return true
    let lastErr=null
    for(let attempt=0;attempt<=MAX_WRITE_RETRIES;attempt++){
      try{
        if(!this.syncDb)this.syncDb=openConfiguredDb(this.dbPath,this.busyTimeoutMs)
        this.syncWrite??=createWriter(this.syncDb)
        this.syncWrite(payload)
        const wasDegraded=this.state.degraded
        this.state.ok=true
        this.state.degraded=false
        this.state.consecutiveErrors=0
        this.state.lastError=''
        this.state.lastSavedAt=Date.now()
        if(wasDegraded)this.onStatusChange?.(this.status())
        return true
      }catch(err){
        lastErr=err
        if(!isLockError(err)||attempt===MAX_WRITE_RETRIES)break
        sleepSync(40*(attempt+1))
      }
    }
    this._recordWriteError(lastErr?.message||String(lastErr||'sync write failed'))
    return false
  }

  _startWorker(){
    if(this.memoryOnly||this.closed||this.worker)return
    try{
      const worker=new Worker(fileURLToPath(import.meta.url),{
        workerData:{role:'agenthub-persistence-worker',dbPath:this.dbPath,busyTimeoutMs:this.busyTimeoutMs}
      })
      worker.unref()
      worker.on('message',msg=>{
        if(msg?.op==='ready'){
          this.workerReady=true
          this._dispatchPending()
          return
        }
        const entry=this.inflight.get(msg?.id)
        if(entry){
          this.inflight.delete(msg.id)
        }
        if(msg?.ok){
          // N1-1: Only clear degraded once no newer writes remain pending or in-flight.
          if(this._hasPending()){
            // Streaming saves already have a timer; sending them on every reply would defeat the coalescing.
            if(!this.flushTimer)this._dispatchPending()
          }else if(this.inflight.size===0){
            const wasDegraded=this.state.degraded
            this.state.ok=true
            this.state.degraded=false
            this.state.consecutiveErrors=0
            this.state.lastError=''
            this.state.lastSavedAt=Date.now()
            if(this.retryTimer){clearTimeout(this.retryTimer);this.retryTimer=null}
            if(wasDegraded)this.onStatusChange?.(this.status())
          }else{
            this.state.lastSavedAt=Date.now()
          }
          entry?.resolve(msg)
        }else if(msg&&msg.ok===false){
          if(entry)this._requeue(entry)
          this._recordWriteError(msg.error||'worker write failed')
          this._scheduleRetry()
          entry?.resolve(msg)
        }else{
          entry?.resolve(msg)
        }
      })
      worker.on('error',err=>{
        this._recordWriteError(`persistence worker error: ${err?.message||err}`)
        this._scheduleRetry()
      })
      worker.on('exit',code=>{
        if(this.worker===worker){this.worker=null;this.workerReady=false}
        for(const entry of this.inflight.values()){
          this._requeue(entry)
          entry.resolve({ok:false,error:`worker exited (${code})`})
        }
        this.inflight.clear()
        if(!this.closed&&code!==0){
          this._recordWriteError(`persistence worker exited unexpectedly (${code})`)
          this._scheduleRetry()
        }
      })
      this.worker=worker
    }catch(err){
      this._recordWriteError(`failed to start persistence worker: ${err?.message||err}`)
      this._scheduleRetry()
    }
  }

  _hasPending(){return this.dirty.size>0||this.pendingDefaults.size>0}

  _markDirty(id,data,taskId=null){
    this.latest.set(id,data)
    const entry=this.dirty.get(id)
    if(!entry)this.dirty.set(id,{data,tasks:taskId?new Set([taskId]):null})
    else{
      entry.data=data
      if(!taskId)entry.tasks=null
      else entry.tasks?.add(taskId)
    }
  }

  _requeue({projects,defaults}){
    // N1-1: A failed save is never sent again as it was. The project is saved in full from its newest state.
    for(const [id] of projects){
      this.known.delete(id)
      this._markDirty(id,this.latest.get(id))
    }
    for(const item of defaults){
      const latest=this.latestDefaultSeq.get(item.scope)||0
      if(item.seq<latest)continue
      const cur=this.pendingDefaults.get(item.scope)
      if(!cur||item.seq>cur.seq)this.pendingDefaults.set(item.scope,{data:item.data,seq:item.seq})
    }
  }

  _scheduleRetry(){
    if(this.closed||this.memoryOnly||this.retryTimer||!this._hasPending())return
    this.retryTimer=setTimeout(()=>{
      this.retryTimer=null
      if(this.closed)return
      if(this.useWorker)this._dispatchPending()
      else this._saveSync()
    },1000)
    this.retryTimer.unref?.()
  }

  _saveSync(){
    const taken=this._takePending()
    if(!taken.payload)return !taken.failed.size
    const ok=this._runSyncSafe(taken.payload)
    if(!ok){this._requeue(taken);this._scheduleRetry()}
    return ok&&!taken.failed.size
  }

  _recordWriteError(message){
    this.state.ok=false
    this.state.degraded=true
    this.state.consecutiveErrors++
    this.state.lastError=String(message||'write failed')
    this.logError?.(this.state.lastError)
    this.onStatusChange?.(this.status())
  }

  status(){
    return {
      ok:this.state.ok,
      degraded:this.state.degraded,
      loadFailed:this.state.loadFailed,
      consecutiveErrors:this.state.consecutiveErrors,
      lastError:this.state.lastError,
      lastSavedAt:this.state.lastSavedAt,
      initError:this.state.initError,
      migrationError:this.state.migrationError,
      pendingCount:this.dirty.size+this.pendingDefaults.size,
      quarantinedCount:this.quarantined.length,
      quarantined:this.quarantined.slice(0,20)
    }
  }

  /**
   * Mark a project as changed. Never throws. Pass `task` when only that task (or project fields and new
   * versions) changed, so a long history is not compared again for every line an agent prints.
   */
  markChanged(id,data,{immediate=false,task=null}={}){
    if(this.closed)return true
    if(typeof id!=='string'||!data||typeof data!=='object')return false
    if(this.memoryOnly){
      this.state.lastSavedAt=Date.now()
      return true
    }
    this._markDirty(id,data,task)
    if(!this.useWorker)return this._saveSync()
    if(!immediate)this._scheduleFlush()
    else if(this.state.degraded&&this.worker)this._scheduleRetry()
    else this._dispatchPending()
    return !this.state.degraded
  }

  /**
   * Queue a model_defaults write. Never throws.
   */
  saveDefault(scope,data,{immediate=true}={}){
    if(this.closed)return true
    try{
      const json=typeof data==='string'?data:JSON.stringify(data)
      if(this.memoryOnly){
        this.state.lastSavedAt=Date.now()
        return true
      }
      if(!this.useWorker){
        const seq=++this.writeSeq
        this.latestDefaultSeq.set(scope,seq)
        const ok=this._runSyncSafe({defaults:[{scope,data:json}]})
        if(!ok){
          this.pendingDefaults.set(scope,{data:json,seq})
          this._scheduleRetry()
        }
        return ok
      }
      const seq=++this.writeSeq
      this.latestDefaultSeq.set(scope,seq)
      this.pendingDefaults.set(scope,{data:json,seq})
      if(immediate)this._dispatchPending()
      else this._scheduleFlush()
      return !this.state.degraded
    }catch(err){
      this._recordWriteError(`serialize default ${scope} failed: ${err?.message||err}`)
      return false
    }
  }

  /**
   * Synchronous commit for non-worker (unit-test) mode.
   */
  commitProject(id,data,{task=null}={}){
    if(this.closed)return {ok:false,error:'persistence closed'}
    if(this.state.degraded){
      return {ok:false,error:this.state.lastError||'数据库当前处于未保存告警状态，请等待恢复后再试。'}
    }
    const ok=this.markChanged(id,data,{immediate:true,task})
    return ok?{ok:true}:{ok:false,error:this.state.lastError||'保存失败'}
  }

  /**
   * Async durable commit for worker mode (P1-5): waits for worker SQLite commit ack BEFORE launching work!
   */
  async commitProjectAsync(id,data,{task=null}={}){
    if(this.closed)return {ok:false,error:'persistence closed'}
    if(this.state.loadFailed||this.state.degraded){
      return {ok:false,error:this.state.lastError||'数据库当前处于未保存告警状态，请等待恢复后再试。'}
    }
    if(!this.useWorker)return this.commitProject(id,data,{task})
    this._markDirty(id,data,task)
    if(!this.worker)this._startWorker()
    if(this.worker&&!this.workerReady){
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,3000)
        timer.unref?.()
        const onMsg=msg=>{
          if(msg?.op==='ready'){clearTimeout(timer);this.worker?.off('message',onMsg);resolve()}
        }
        this.worker.on('message',onMsg)
      })
    }
    // The project may already be on its way: starting the worker sends whatever is waiting.
    const sent=this.dirty.has(id)?this._dispatchPending():[...this.inflight.values()].findLast(e=>e.projects.has(id))?.done
    if(!sent)return {ok:false,error:this.state.lastError||'持久化工作线程未就绪'}
    const res=await sent
    if(res?.failed?.has(id))return {ok:false,error:res.failed.get(id)}
    return res?.ok?{ok:true}:{ok:false,error:res?.error||this.state.lastError||'保存失败'}
  }

  _scheduleFlush(){
    if(this.flushTimer||this.closed)return
    this.flushTimer=setTimeout(()=>{
      this.flushTimer=null
      this._dispatchPending()
    },this.coalesceMs)
    this.flushTimer.unref()
  }

  /** Turn everything that is waiting into rows. One project that cannot be saved does not hold back the others. */
  _takePending(){
    const projects=new Map(this.dirty),failed=new Map(),rows=[]
    const defaults=[...this.pendingDefaults].map(([scope,{data,seq}])=>({scope,data,seq}))
    this.dirty.clear()
    this.pendingDefaults.clear()
    for(const [id,entry] of projects){
      try{
        const next=projectRows(id,entry.data,this.known.get(id),entry.tasks)
        this.known.set(id,next.known)
        rows.push(next.rows)
      }catch(err){
        projects.delete(id)
        failed.set(id,`serialize project ${id} failed: ${err?.message||err}`)
        this._recordWriteError(failed.get(id))
      }
    }
    return {projects,defaults,failed,payload:rows.length||defaults.length?{projects:rows,defaults}:null}
  }

  _dispatchPending(){
    if(this.memoryOnly||this.closed||!this._hasPending())return null
    if(!this.worker)this._startWorker()
    if(!this.worker||!this.workerReady)return null
    const {payload,...taken}=this._takePending()
    if(!payload)return Promise.resolve({ok:false,error:this.state.lastError,failed:taken.failed})
    const id=this.nextMsgId++
    const entry={...taken}
    entry.done=new Promise(resolve=>{entry.resolve=msg=>resolve({...msg,failed:taken.failed})})
    this.inflight.set(id,entry)
    try{
      this.worker.postMessage({id,op:'batch',...payload})
    }catch(err){
      this.inflight.delete(id)
      this._requeue(entry)
      this._recordWriteError(`postMessage failed: ${err?.message||err}`)
      this._scheduleRetry()
      entry.resolve({ok:false,error:String(err?.message||err)})
    }
    return entry.done
  }

  /**
   * Wait asynchronously for all queued and in-flight worker writes to settle.
   */
  async flush(){
    if(this.flushTimer){clearTimeout(this.flushTimer);this.flushTimer=null}
    if(this.memoryOnly||!this.useWorker)return {ok:!this.state.degraded,error:this.state.lastError}
    if(this.worker&&!this.workerReady){
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,1500)
        timer.unref?.()
        const onMsg=msg=>{
          if(msg?.op==='ready'){clearTimeout(timer);this.worker?.off('message',onMsg);resolve()}
        }
        this.worker.on('message',onMsg)
      })
    }
    this._dispatchPending()
    await Promise.all([...this.inflight.values()].map(entry=>entry.done))
    return {ok:!this.state.degraded,error:this.state.lastError}
  }

  /**
   * Close cleanly. If the worker is already booted and has pending/in-flight writes, flush via barrier (<5ms).
   * If close() is called before worker boot finishes (e.g. short-lived tests), terminate worker immediately
   * and flush any dirty writes directly only if the data directory still exists.
   */
  close({timeoutMs=null}={}){
    if(this.closed)return
    this.closed=true
    if(this.flushTimer){clearTimeout(this.flushTimer);this.flushTimer=null}
    if(this.retryTimer){clearTimeout(this.retryTimer);this.retryTimer=null}
    // P1-4: Merge any unacknowledged in-flight payloads back into pending before final close flush!
    for(const entry of this.inflight.values())this._requeue(entry)
    const {payload}=this._takePending()
    const hasWork=Boolean(payload)
    if(this.syncDb){
      if(hasWork&&existsSync(this.root)){
        try{this.syncWrite?.(payload)}catch{}
      }
      try{this.syncDb.close()}catch{}
      this.syncDb=null;this.syncWrite=null
    }
    if(this.memoryOnly||!this.worker)return
    const waitMs=Number.isFinite(timeoutMs)?Math.max(200,timeoutMs):Math.max(this.busyTimeoutMs+2000,7000)
    if(this.workerReady&&hasWork){
      const barrier=new SharedArrayBuffer(4)
      const view=new Int32Array(barrier)
      try{
        this.worker.postMessage({op:'close',barrier,...payload})
        Atomics.wait(view,0,0,waitMs)
      }catch{}
      try{this.worker.terminate()}catch{}
      this.worker=null;this.workerReady=false
      return
    }
    try{this.worker.terminate()}catch{}
    this.worker=null;this.workerReady=false
    if(hasWork&&existsSync(this.root)){
      let db=null
      try{
        db=openConfiguredDb(this.dbPath,this.busyTimeoutMs)
        createWriter(db)(payload)
      }catch{}finally{try{db?.close()}catch{}}
    }
  }
}

export function persistenceDbExists(root){
  return existsSync(join(root,'projects.sqlite'))&&Boolean(statSync(join(root,'projects.sqlite'),{throwIfNoEntry:false})?.size)
}
