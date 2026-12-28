/**
 * Single-owner child process management module for AgentHub.
 * Owns clean environment construction, process-group signaling (even after leader exit),
 * grace-period termination, data-folder locking, PGID registry, and verified startup orphan reaping.
 */
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,openSync,readFileSync,rmSync,statSync,writeFileSync,closeSync,renameSync} from 'node:fs'
import {basename,join} from 'node:path'
import {win32} from 'node:path'

export const windows=process.platform==='win32'
const system32=win32.join(process.env.SystemRoot||'C:\\Windows','System32')

const STRIP_ENV_KEYS=[
  'CODEX_THREAD_ID',
  'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
  'CODEX_SHELL',
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'AGENTHUB_GROK_KEY',
  'AGENTHUB_GROK_URL',
  'AGENTHUB_LAUNCH_TOKEN',
  'AGENTHUB_LAUNCH_TOKEN_STDIN'
]

/**
 * Construct a sanitized environment for every child process spawned by AgentHub.
 */
export function buildCleanEnv(extra={},base=process.env){
  const env={...base}
  for(const key of STRIP_ENV_KEYS)delete env[key]
  for(const [k,v] of Object.entries(extra||{})){
    if(v===undefined||v===null)delete env[k]
    else env[k]=String(v)
  }
  return env
}

/**
 * Inspect a live process's start time and command line for safe PID identity verification (B7).
 */
export function inspectLiveProcess(pid){
  const num=Number(pid)
  if(!Number.isInteger(num)||num<=1)return null
  try{process.kill(num,0)}catch(err){
    if(err?.code==='ESRCH')return null
  }
  if(windows){
    try{
      const out=execFileSync('powershell.exe',[
        '-NoProfile','-NonInteractive','-Command',
        `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${num}" -ErrorAction SilentlyContinue; if($p){Write-Output ($p.CreationDate.ToString('o') + '|' + $p.ExecutablePath + '|' + $p.CommandLine)}`
      ],{windowsHide:true,encoding:'utf8',timeout:3000}).trim()
      if(!out)return null
      const [startTime='',exePath='',commandLine='']=out.split('|')
      return {pid:num,startTime:startTime.trim(),command:(exePath||commandLine).trim()}
    }catch{return null}
  }
  try{
    const out=execFileSync('ps',['-o','lstart=,command=','-p',String(num)],{
      encoding:'utf8',
      timeout:2000,
      env:{...process.env,LC_ALL:'C',LANG:'C'}
    }).trim()
    if(!out)return null
    // With LC_ALL=C, `lstart` is always 5 ASCII fields: "Tue Dec 22 01:50:00 2026 <command>"
    const m=out.match(/^([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/)
    if(!m)return {pid:num,startTime:'',command:out}
    return {pid:num,startTime:m[1].trim(),command:m[2].trim()}
  }catch{return null}
}

/**
 * Signal an entire process group cleanly regardless of whether the leader PID has already exited (F05).
 */
export function stopProcessGroup(pid,{graceMs=2400,force=false}={}){
  const num=Number(pid)
  if(!Number.isInteger(num)||num<=1)return
  if(windows){
    try{
      execFileSync(win32.join(system32,'taskkill.exe'),['/pid',String(num),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:4000})
    }catch{}
    return
  }
  const sig=force?'SIGKILL':'SIGTERM'
  try{process.kill(-num,sig)}catch{
    try{process.kill(num,sig)}catch{}
  }
  if(!force&&graceMs>0){
    setTimeout(()=>{
      try{process.kill(-num,'SIGKILL')}catch{
        try{process.kill(num,'SIGKILL')}catch{}
      }
    },graceMs).unref()
  }
}

export function destroyChildStreams(child){
  if(!child)return
  for(const stream of [child.stdin,child.stdout,child.stderr]){
    try{stream?.destroy?.()}catch{}
  }
}

/**
 * Stop a ChildProcess and its full process group, even if the leader exited while a helper holds stdio open (F05).
 */
export function stopProcess(child,{graceMs=2400}={}){
  if(!child?.pid)return
  stopProcessGroup(child.pid,{graceMs})
  if(!windows){
    // Also send direct kill to leader if still alive and not detached.
    if(child.exitCode===null&&!child.signalCode){
      try{child.kill('SIGTERM')}catch{}
    }
  }
}

/**
 * Attach a hard settle watchdog after abort/timeout so a helper holding stdout/stderr open
 * can never hang a run forever (F05).
 */
export function scheduleForceSettle(child,onForceSettle,{graceMs=3000}={}){
  let fired=false
  const timer=setTimeout(()=>{
    if(fired)return
    fired=true
    if(child?.pid)stopProcessGroup(child.pid,{force:true})
    destroyChildStreams(child)
    try{onForceSettle?.()}catch{}
  },Math.max(200,graceMs))
  timer.unref()
  return ()=>{
    fired=true
    clearTimeout(timer)
  }
}

// --- Active child process registry & data-folder lock (F04 + B7) ---
const activeRegistries=new Map()

function atomicWriteJson(file,value){
  const tmp=file+'.'+process.pid+'.'+Date.now()+'.tmp'
  writeFileSync(tmp,JSON.stringify(value,null,2),'utf8')
  renameSync(tmp,file)
}

export class ProcessRegistry{
  constructor(root){
    this.root=root
    this.lockFile=join(root,'instance.lock')
    this.registryFile=join(root,'active-processes.json')
    this.ownsLock=false
    this.active=new Map()
    mkdirSync(root,{recursive:true,mode:0o700})
  }

  /**
   * Acquire an exclusive owner lock on the data folder so a second window never kills the first window's CLIs.
   */
  acquireLock(){
    const selfInfo=inspectLiveProcess(process.pid)
    const payload={
      pid:process.pid,
      startTime:selfInfo?.startTime||'',
      command:selfInfo?.command||process.execPath,
      acquiredAt:Date.now()
    }
    for(let attempt=0;attempt<2;attempt++){
      try{
        const fd=openSync(this.lockFile,'wx',0o600)
        try{writeFileSync(fd,JSON.stringify(payload),'utf8')}finally{closeSync(fd)}
        this.ownsLock=true
        return true
      }catch(err){
        if(err?.code!=='EEXIST')return false
        let existing=null
        try{existing=JSON.parse(readFileSync(this.lockFile,'utf8'))}catch{}
        if(existing?.pid===process.pid){
          this.ownsLock=true
          return true
        }
        const live=existing?.pid?inspectLiveProcess(existing.pid):null
        const sameOwner=Boolean(live&&(!existing.startTime||live.startTime===existing.startTime))
        if(sameOwner){
          // Another live AgentHub instance owns this data directory.
          return false
        }
        // Stale lock from a crashed process; remove and retry once.
        try{rmSync(this.lockFile,{force:true})}catch{}
      }
    }
    return false
  }

  releaseLock(){
    if(!this.ownsLock)return
    this.ownsLock=false
    try{
      const existing=JSON.parse(readFileSync(this.lockFile,'utf8'))
      if(existing?.pid===process.pid)rmSync(this.lockFile,{force:true})
    }catch{
      try{rmSync(this.lockFile,{force:true})}catch{}
    }
  }

  /**
   * Verify and reap orphan child process groups recorded by a previous crashed AgentHub instance.
   * Only runs if this instance successfully acquires the data-folder lock (B7).
   */
  reapOrphans({graceMs=800}={}){
    if(!this.ownsLock&&!this.acquireLock())return {skipped:true,reaped:[]}
    if(!existsSync(this.registryFile))return {skipped:false,reaped:[]}
    let saved=[]
    try{
      const parsed=JSON.parse(readFileSync(this.registryFile,'utf8'))
      if(Array.isArray(parsed))saved=parsed
    }catch{}
    const reaped=[]
    for(const entry of saved){
      const pid=Number(entry?.pid)
      if(!Number.isInteger(pid)||pid<=1||pid===process.pid)continue
      const live=inspectLiveProcess(pid)
      if(!live)continue
      // Strict identity check: startTime and command/program basename must match so reused PIDs are never killed.
      if(entry.startTime&&live.startTime&&entry.startTime!==live.startTime)continue
      const expectedBase=entry.program?basename(entry.program):''
      if(expectedBase&&live.command&&!live.command.includes(expectedBase))continue
      stopProcessGroup(pid,{graceMs})
      reaped.push({pid,agent:entry.agent||'',program:entry.program||''})
    }
    this._persist()
    return {skipped:false,reaped}
  }

  track(child,{agent='',program='',taskId=''}={}){
    if(!child?.pid)return ()=>{}
    const pid=child.pid
    const info=inspectLiveProcess(pid)
    const entry={
      pid,
      pgid:pid,
      agent,
      program:program||'',
      taskId:taskId||'',
      startTime:info?.startTime||'',
      startedAt:Date.now()
    }
    this.active.set(pid,{child,entry})
    this._persist()
    let removed=false
    const untrack=()=>{
      if(removed)return
      removed=true
      this.active.delete(pid)
      this._persist()
    }
    child.once('close',untrack)
    child.once('error',untrack)
    return untrack
  }

  /**
   * Stop all currently tracked child process groups and wait briefly for exit during clean shutdown (F04).
   */
  stopAllSync({waitMs=1200}={}){
    const pids=[...this.active.keys()]
    for(const pid of pids)stopProcessGroup(pid,{graceMs:0,force:false})
    const deadline=Date.now()+Math.max(100,waitMs)
    while(Date.now()<deadline){
      const alive=pids.filter(pid=>Boolean(inspectLiveProcess(pid)))
      if(!alive.length)break
      const sab=new SharedArrayBuffer(4)
      Atomics.wait(new Int32Array(sab),0,0,50)
    }
    for(const pid of pids){
      if(inspectLiveProcess(pid))stopProcessGroup(pid,{force:true})
    }
    this.active.clear()
    this._persist()
    this.releaseLock()
  }

  _persist(){
    if(!this.ownsLock&&this.active.size===0&&!existsSync(this.registryFile))return
    try{
      const entries=[...this.active.values()].map(v=>v.entry)
      atomicWriteJson(this.registryFile,entries)
    }catch{}
  }
}

export function getProcessRegistry(root){
  if(!root)return null
  let reg=activeRegistries.get(root)
  if(!reg){
    reg=new ProcessRegistry(root)
    activeRegistries.set(root,reg)
  }
  return reg
}

export function closeProcessRegistry(root){
  const reg=activeRegistries.get(root)
  if(!reg)return
  activeRegistries.delete(root)
  reg.stopAllSync()
}
