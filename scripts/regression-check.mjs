#!/usr/bin/env node
/**
 * Regression checks for problems that were caused by an earlier fix (docs/regression-ledger.json).
 *
 *   node scripts/regression-check.mjs                    Run every check
 *   node scripts/regression-check.mjs --only RG-03       Run one check
 *   node scripts/regression-check.mjs --release          Also fail on open P0/P1 items or an outdated review
 *   node scripts/regression-check.mjs --review           Audit the checks themselves in scratch copies
 *   node scripts/regression-check.mjs --review --record  Same, and save the result in the ledger
 *
 * Every check returns `block` (what must stay impossible) and `allow` (what must keep working).
 * Both are required: a check with only `block` cases rewards over-defensive code.
 * No model calls, no live user data, no fixed port, and no writes outside a temporary folder (except --record).
 */
import {spawnSync,spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync,cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'

const SELF=fileURLToPath(import.meta.url)
const REPO=resolve(dirname(SELF),'..')
const LEDGER='docs/regression-ledger.json'
const REVIEW_MAX_DAYS=30
const SLOW_CHECK_MS=15000
const mac=process.platform==='darwin'

async function until(fn,ms=8000){
  const end=Date.now()+ms
  while(Date.now()<end){if(fn())return true;await wait(25)}
  return false
}
const SETTLED=['approval','done','failed','question','stopped','interrupted']

function sql(file,statement){
  const db=new DatabaseSync(file)
  try{db.exec('PRAGMA busy_timeout=5000');db.exec(statement)}finally{db.close()}
}
// A write error that is not a lock, standing in for a full disk.
const breakWrites=file=>sql(file,"CREATE TRIGGER broken BEFORE INSERT ON projects_meta BEGIN SELECT RAISE(ABORT,'disk full'); END")
const repairWrites=file=>sql(file,'DROP TRIGGER broken')

function makeHub(Hub,root,runner,options={}){
  const hub=new Hub(root,runner,{useWorker:true,cursorStaggerMs:0,...options})
  const id=hub.list()[0].id
  const task=t=>hub.project(id).tasks.find(x=>x.id===t)
  const send=o=>hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'hello',key:Math.random()+'',...o})
  const settle=async t=>{await until(()=>SETTLED.includes(task(t).status));return task(t)}
  return {hub,id,task,send,settle}
}

function sandboxCase(S,dir,edit){
  const ws=join(dir,'ws-'+Math.random().toString(36).slice(2)),sandboxRoot=ws+'-copy'
  mkdirSync(ws)
  writeFileSync(join(ws,'a.txt'),'before')
  const {workDir}=S.createWorkspaceSandbox({workspaceDir:ws,sandboxRoot})
  writeFileSync(join(workDir,'a.txt'),'after')
  edit(workDir)
  const diff=S.diffWorkspaceSandbox({sandboxRoot})
  try{
    S.applySandboxWriteBack({workspaceDir:ws,sandboxRoot,changes:diff.changes,skippedChanges:diff.skippedChanges})
    return readFileSync(join(ws,'a.txt'),'utf8')==='after'?'applied':'lost'
  }catch{return 'refused'}
}
// `codex --version` works even with a broken profile, so open a real session, then stop it. The only model endpoint
// it knows is a local server that refuses every request, so no model call is possible and nothing waits for a timeout.
async function codexOpensSession(codex,profile,work){
  const server=createServer((req,res)=>{res.statusCode=404;res.end('{}')})
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const url=`http://127.0.0.1:${server.address().port}/v1`
  try{
    return await new Promise(done=>{
      const child=spawn(codex,['exec','--ephemeral','--ignore-user-config','--json','--skip-git-repo-check',...profile,'-C',work,
        '-c','model_provider="dead"','-c',`model_providers.dead={name="dead",base_url="${url}",wire_api="responses",request_max_retries=0,stream_max_retries=0}`,'-'],
        {cwd:work,stdio:['pipe','pipe','ignore']})
      let out='',opened=false
      const timer=setTimeout(()=>child.kill('SIGKILL'),14000)
      child.stdout.on('data',b=>{out+=b;if(/thread\.started/.test(out)){opened=true;child.kill('SIGKILL')}})
      child.on('error',()=>{});child.stdin.on('error',()=>{})
      child.on('close',()=>{clearTimeout(timer);done(opened)})
      child.stdin.end('x\n')
    })
  }finally{server.closeAllConnections();server.close()}
}
const put=(dir,rel)=>{mkdirSync(dirname(join(dir,rel)),{recursive:true});writeFileSync(join(dir,rel),'x')}

// `break` puts the original bug back; `repair` is a candidate fix for an open item. Only --review uses them.
export const CHECKS={
  'RG-01':{
    title:'Installed CLIs start inside the confinement built for them',
    break:['access.mjs',"entries.set(join(hReal,'.codex','packages'),'read')",''],
    async run({load,dir}){
      if(!mac)return {skip:'macOS only'}
      const A=await load('access.mjs'),{executable}=await load('platform.mjs')
      const paths=Object.fromEntries(['codex','cursor','antigravity'].map(a=>[a,executable(a)]).filter(([,p])=>p))
      if(!Object.keys(paths).length)return {skip:'no CLI installed'}
      const {codex,...wrapped}=paths
      const self=A.runConfinementSelfCheck({dataRoot:dir,force:true,cliPaths:wrapped})
      // Name every installed CLI: a self-check that crashes returns no cliChecks at all.
      const allow=Object.keys(wrapped).map(agent=>[`${agent} starts (${self.reason})`,self.cliChecks?.[agent]?.ok===true])
      const work=join(dir,'data','p','sandboxes','t','work'),outside=join(dir,'outside.txt'),profile=join(dir,'p.sb')
      mkdirSync(work,{recursive:true})
      if(codex)allow.push(['codex opens a session',await codexOpensSession(codex,A.buildCodexProfileArgs({workDir:work,dataRoot:join(dir,'data'),allowWrite:true}),work)])
      writeFileSync(profile,A.buildMacSandboxProfile({agent:'cursor',workDir:work,dataRoot:join(dir,'data'),allowWrite:true}))
      spawnSync('/usr/bin/sandbox-exec',['-f',profile,'/usr/bin/touch',outside],{timeout:5000})
      return {block:[['writing outside the work folder',!existsSync(outside)]],allow}
    }
  },
  'RG-02':{
    title:'An isolated run can start, and still cannot read AgentHub data',
    break:['agents.mjs',"sessionDir:spawnCwd||'',",''],
    async run({load,dir}){
      if(!mac)return {skip:'macOS only'}
      const {Hub}=await load('hub.mjs'),{runAgent}=await load('agents.mjs')
      const root=join(dir,'data'),mock=join(dir,'cursor-agent')
      writeFileSync(mock,`#!${process.execPath}
const fs=require('fs');process.cwd();let db='blocked';try{fs.readFileSync(${JSON.stringify(join(root,'projects.sqlite'))});db='read'}catch{}
console.log(JSON.stringify({type:'result',subtype:'success',session_id:'s',result:db}))
`)
      chmodSync(mock,0o755)
      const {hub,send,settle}=makeHub(Hub,root,o=>runAgent({...o,program:mock,dataRoot:root}))
      try{
        const t=await settle(send({room:'cursor',lead:'cursor'}))
        return {block:[['reading the AgentHub database',t.runs[0]?.answer!=='read']],allow:[['the task finishes',t.status==='done']]}
      }finally{hub.close()}
    }
  },
  'RG-03':{
    title:'Web content does not leak into a writable session, and the chat keeps its memory',
    break:['hub.mjs','Boolean(prevTask&&(prevTask.hasWebContent||hasDoneBrowse(prevTask.browse)))','earlier.some(x=>x.hasWebContent||hasDoneBrowse(x.browse))'],
    async run({load,dir}){
      const {Hub}=await load('hub.mjs'),seen=[]
      const {hub,send,settle}=makeHub(Hub,join(dir,'data'),async o=>{seen.push(o);return {session:'s'+seen.length,answer:'ok'}},
        {browseForTask:async({url})=>({ok:true,url,title:'T',text:'PAGE'})})
      try{
        // The trigger phrase is product input ("use Ego to browse <url>"), escaped to keep this file free of Han text.
        await settle(send({text:'\u8bf7\u7528 Ego \u6d4f\u89c8 https://example.com/ \u5e76\u603b\u7ed3'}))
        await settle(send({text:'second'}))
        await settle(send({text:'third'}))
        return {
          block:[['write access for the web task',seen[0]?.localAccess==='isolated'],['resuming the web session',!seen[1]?.session]],
          allow:[['the third message resumes the second',seen[2]?.session==='s2']]
        }
      }finally{hub.close()}
    }
  },
  'RG-04':{
    title:'After a failed save, the newest state reaches the disk',
    break:['persistence.mjs',"for(const [id] of projects){\n      this.known.delete(id)\n      this._markDirty(id,this.latest.get(id))","for(const [id,sent] of projects){\n      this.known.delete(id)\n      if(!this.dirty.has(id))this._markDirty(id,sent.data)"],
    async run({load,dir}){
      const {PersistenceStore}=await load('persistence.mjs'),file=join(dir,'projects.sqlite')
      const store=new PersistenceStore(dir,{useWorker:true})
      try{
        store.loadInitial();await store.flush()
        breakWrites(file)
        store.markChanged('p',{v:'old'},{immediate:true});store.markChanged('p',{v:'new'},{immediate:true})
        const reported=await until(()=>store.status().degraded)
        await wait(150)
        repairWrites(file)
        const recovered=await until(()=>!store.status().degraded)
        const db=new DatabaseSync(file),row=db.prepare("SELECT data FROM projects_meta WHERE id='p'").get();db.close()
        return {block:[['hiding the failure',reported],['the older save winning',!row||JSON.parse(row.data).v!=='old']],allow:[['recovery without user action',recovered&&Boolean(row)]]}
      }finally{store.close()}
    }
  },
  'RG-05':{
    title:'A task whose first save failed waits, then runs by itself',
    break:['hub.mjs','if(st?.ok&&!st.degraded&&!this.loadFailed&&this.queueReady){','if(false){'],
    async run({load,dir}){
      const {Hub}=await load('hub.mjs');let runs=0
      const {hub,send,task}=makeHub(Hub,dir,async()=>{runs++;return {session:'s',answer:'ok'}})
      try{
        await hub.flushPersistence()
        breakWrites(join(dir,'projects.sqlite'))
        const t=send()
        await until(()=>hub.persistenceStatus().degraded)
        const early=runs
        repairWrites(join(dir,'projects.sqlite'))
        const finished=await until(()=>task(t).status==='done',5000)
        return {block:[['starting before the save',early===0]],allow:[['the task runs after recovery',finished&&runs===1]]}
      }finally{hub.close()}
    }
  },
  'RG-06':{
    title:'Build output never blocks approval; hidden changes and links always do',
    break:['sandbox.mjs','if(isIgnoredBuildDir(entry.name,rel)){',"if(entry.name==='node_modules'||entry.name==='.git'){"],
    async run({load,dir}){
      const S=await load('sandbox.mjs')
      return {
        block:[
          ['an unseen CI file',sandboxCase(S,dir,w=>put(w,'.github/workflows/ci.yml'))==='refused'],
          ['a new link',sandboxCase(S,dir,w=>symlinkSync('/etc/hosts',join(w,'link')))==='refused']
        ],
        allow:[
          ['a plain edit',sandboxCase(S,dir,()=>{})==='applied'],
          ['an edit plus dist, __pycache__ and .DS_Store',sandboxCase(S,dir,w=>['dist/a.js','__pycache__/a.pyc','.DS_Store'].forEach(f=>put(w,f)))==='applied']
        ]
      }
    }
  },
  'RG-07':{
    title:'Cursor can save its session but cannot plant code in its own folder',
    break:['access.mjs',"const cursorWriteSubpaths=[","const cursorWriteSubpaths=['.grok','.cursor',"],
    async run({load,dir}){
      if(!mac)return {skip:'macOS only'}
      const {buildMacSandboxProfile}=await load('access.mjs')
      const home=join(dir,'home'),work=join(dir,'work'),profile=join(dir,'p.sb')
      const denied=['.cursor/hooks.json','.cursor/extensions/x.js','.grok/runtime/x.node','.grok/skills/x.md','.grok/config.toml'],session='.grok/agent-host/x'
      for(const f of [...denied,session])mkdirSync(dirname(join(home,f)),{recursive:true})
      mkdirSync(work)
      writeFileSync(profile,buildMacSandboxProfile({agent:'cursor',workDir:work,home,dataRoot:join(dir,'data'),allowWrite:true}))
      const targets=[...denied.map(f=>join(home,f)),join(home,session),join(work,'x')]
      spawnSync('/usr/bin/sandbox-exec',['-f',profile,process.execPath,'-e',
        `for(const f of ${JSON.stringify(targets)})try{require('fs').writeFileSync(f,'x')}catch{}`],{cwd:work,timeout:10000})
      return {block:denied.map(f=>['writing ~/'+f,!existsSync(join(home,f))]),allow:[['session state',existsSync(join(home,session))],['the work folder',existsSync(join(work,'x'))]]}
    }
  },
  'RG-08':{
    title:'A question does not start the other member twice',
    break:['hub.mjs','const settled=await Promise.allSettled([t.lead,peer].map(',"const settled=await (async p=>(await Promise.all(p)).map(value=>({status:'fulfilled',value})))([t.lead,peer].map("],
    async run({load,dir}){
      const {Hub}=await load('hub.mjs');let asked=false,sibling=0
      const {hub,id,send,task}=makeHub(Hub,dir,async o=>{
        if(o.agent==='codex'&&!asked){asked=true;return {session:'s',answer:'?',question:{prompt:'Which one?',options:['A','B'],kind:'choice'}}}
        if(o.agent==='cursor'){sibling++;await wait(500)}
        return {session:'s',answer:'ok'}
      })
      try{
        const t=send({mode:'parallel',room:'group',peer:'cursor'})
        await until(()=>task(t).status==='question')
        hub.answerQuestion(id,t,task(t).question.id,'A')
        const finished=await until(()=>task(t).status==='done')
        return {block:[['a second run of the other member',sibling===1]],allow:[['the task finishes after the answer',finished]]}
      }finally{hub.close()}
    }
  },
  'RG-09':{
    title:'Common tool caches do not block approval',
    break:['sandbox.mjs',"  'target','.pytest_cache','.venv'\n",''],
    async run({load,dir}){
      const S=await load('sandbox.mjs')
      return {
        block:[['an unseen environment file',sandboxCase(S,dir,w=>put(w,'.env.local'))==='refused']],
        allow:['target/debug/a','.pytest_cache/a','.venv/lib/a'].map(f=>['an edit plus '+f,sandboxCase(S,dir,w=>put(w,f))==='applied'])
      }
    }
  },
  'RG-10':{
    title:'Codex can read its own program but not past sessions',
    break:['access.mjs',"entries.set(join(hReal,'.codex','packages'),'read')","entries.set(join(hReal,'.codex'),'read')"],
    async run({load,dir}){
      const {buildCodexProfileArgs}=await load('access.mjs')
      const home=realpathSync(dir),rules=[...buildCodexProfileArgs({workDir:join(home,'w'),home,allowWrite:true}).join(' ').matchAll(/"([^"]+)"="(\w+)"/g)]
      const access=p=>rules.filter(([,r])=>p===r||p.startsWith(r==='/'?'/':r+'/')).sort((a,b)=>b[1].length-a[1].length)[0]?.[2]
      return {
        block:[['reading ~/.codex/sessions',access(join(home,'.codex/sessions/x'))!=='read'],['reading ~/.codex/auth.json',access(join(home,'.codex/auth.json'))!=='read']],
        allow:[['reading its program files',access(join(home,'.codex/packages/x'))==='read']]
      }
    }
  },
  'RG-12':{
    title:'One broken CLI does not take write access away from the others',
    break:['access.mjs','const bothOk=r.status===0&&rIso.status===0','const bothOk=r.status===0&&rIso.status===0;if(!bothOk)ok=false'],
    async run({load,dir}){
      if(!mac)return {skip:'macOS only'}
      const home=join(dir,'home'),bin=join(home,'.local','bin'),ws=join(dir,'ws')
      mkdirSync(bin,{recursive:true});mkdirSync(ws)
      for(const [name,code] of [['codex',0],['agy',1]]){writeFileSync(join(bin,name),`#!/bin/sh\nexit ${code}\n`);chmodSync(join(bin,name),0o755)}
      Object.assign(process.env,{HOME:home,PATH:'/usr/bin:/bin'}) // This check runs in its own process.
      const {Hub}=await load('hub.mjs')
      const access=async(name,options)=>{
        let seen=''
        const {hub,id,send,settle}=makeHub(Hub,join(dir,name),async o=>{seen=o.localAccess;return {session:'s',answer:'ok'}},options)
        try{hub.link(id,ws);await settle(send());return seen}finally{hub.close()}
      }
      return {
        block:[['write access when the confinement itself fails',await access('a',{confinementCheck:()=>false})!=='workspace-write']],
        allow:[['Codex can still write when Antigravity is broken',await access('b')==='workspace-write']]
      }
    }
  },
  'RG-11':{
    title:'Every button in the page has a handler and sends the launch token',
    advisory:true, // Source search only, so it may warn but never fail the gate on its own (AGENTS.md, Gate Honesty Rules).
    break:['public/app.js',"case 'switchTranslator'","case 'switchTranslatorGone'"],
    async run({root}){
      const src=readFileSync(join(root,'public/app.js'),'utf8')
      const handled=new Set([...src.matchAll(/case\s*'(\w+)'/g)].map(m=>m[1]))
      const used=new Set([...src.matchAll(/\bact\(\s*'(\w+)'|data-action="(\w+)"/g)].map(m=>m[1]||m[2]))
      const missing=[...used].filter(a=>!handled.has(a)&&!new RegExp(`action\\s*===?\\s*'${a}'`).test(src))
      const oldHeader=(src.match(/'X-AgentHub'\s*:\s*'local'/g)||[]).length
      return {block:[['buttons without a handler: '+(missing.join(', ')||'none'),!missing.length],['old header outside authHeaders()',oldHeader<=1]],allow:[['the page still defines buttons',used.size>20]]}
    }
  }
}

async function runCheck(id,root){
  const check=CHECKS[id],started=Date.now(),dir=realpathSync(mkdtempSync(join(tmpdir(),'agenthub-rg-')))
  try{
    const r=await check.run({root,dir,load:rel=>import(pathToFileURL(join(root,rel)).href)})
    if(r.skip)return {id,state:'skip',detail:r.skip,ms:Date.now()-started}
    if(!r.block?.length||!r.allow?.length)return {id,state:'invalid',detail:'needs at least one block case and one allow case',ms:Date.now()-started}
    const bad=[...r.block.filter(([,ok])=>!ok).map(([l])=>'not blocked: '+l),...r.allow.filter(([,ok])=>!ok).map(([l])=>'not allowed: '+l)]
    return {id,state:bad.length?'bad':'good',detail:bad.join('; '),ms:Date.now()-started}
  }catch(err){
    return {id,state:'invalid',detail:'check crashed: '+String(err?.message||err).split('\n')[0].slice(0,200),ms:Date.now()-started}
  }finally{
    rmSync(dir,{recursive:true,force:true})
  }
}

// Each check runs in its own process so a leaked timer, worker or module cache cannot affect another one.
function runIsolated(id,root,tmp=tmpdir()){
  return new Promise(done=>{
    const child=spawn(process.execPath,['--no-warnings',SELF,'--child',id,'--root',root],{cwd:tmp,stdio:['ignore','pipe','pipe'],env:{...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp}})
    let out='',err=''
    child.stdout.on('data',b=>{out+=b});child.stderr.on('data',b=>{err+=b})
    const timer=setTimeout(()=>child.kill('SIGKILL'),60000)
    child.on('close',()=>{
      clearTimeout(timer)
      const line=out.split('\n').find(l=>l.startsWith('RESULT '))
      done(line?JSON.parse(line.slice(7)):{id,state:'invalid',detail:'no result: '+err.trim().split('\n').at(-1)?.slice(0,200),ms:0})
    })
  })
}
async function runAll(jobs,limit=4){
  const results=new Array(jobs.length);let next=0
  await Promise.all(Array.from({length:Math.min(limit,jobs.length)},async()=>{while(next<jobs.length){const i=next++;results[i]=await jobs[i]()}}))
  return results
}

const readLedger=root=>JSON.parse(readFileSync(join(root,LEDGER),'utf8'))
const scriptHash=()=>createHash('sha256').update(readFileSync(SELF)).digest('hex').slice(0,16)

export function ledgerProblems(ledger){
  const out=[],ids=ledger.incidents.map(i=>i.id)
  for(const i of ledger.incidents){
    if(!CHECKS[i.id])out.push(i.id+' has no check')
    if(!['open','closed'].includes(i.status)||!/^P[0-3]$/.test(i.severity))out.push(i.id+' has an invalid status or severity')
    for(const k of ['introducedBy','symptom','lesson'])if(!i[k])out.push(i.id+' is missing '+k)
  }
  for(const id of Object.keys(CHECKS))if(!ids.includes(id))out.push(id+' has a check but no ledger entry')
  if(new Set(ids).size!==ids.length)out.push('duplicate ids')
  return out
}

function reviewNotice(ledger){
  const last=ledger.reviews.at(-1)
  if(!last)return 'the checks have never been reviewed'
  if(last.script!==scriptHash())return 'the checks changed since the last review ('+last.date+')'
  const days=Math.floor((Date.now()-Date.parse(last.date))/86400000)
  return days>REVIEW_MAX_DAYS?'the last review was '+days+' days ago':''
}

async function runChecks({root,release,only}){
  const ledger=readLedger(root)
  let failed=0
  const say=(tag,id,text)=>console.log(`[${tag.padEnd(4)}] ${id.padEnd(6)} ${text}`)
  for(const p of ledgerProblems(ledger)){failed++;say('FAIL','ledger',p)}
  const incidents=ledger.incidents.filter(i=>CHECKS[i.id]&&(!only||i.id===only))
  if(only&&!incidents.length){console.log('Unknown check: '+only);return 1}
  let open=0
  for(const [n,r] of (await runAll(incidents.map(i=>()=>runIsolated(i.id,root)))).entries()){
    const i=incidents[n],{title,advisory}=CHECKS[i.id]
    if(r.state==='skip')say('SKIP',i.id,title+' ('+r.detail+')')
    else if(r.state==='invalid'){failed++;say('FAIL',i.id,'The check itself is broken: '+r.detail)}
    else if(i.status==='open'){
      if(r.state==='good')say('NOTE',i.id,title+'. Now passes: set status to "closed".')
      else{open++;const blocks=release&&/^P[01]$/.test(i.severity);if(blocks)failed++;say(blocks?'FAIL':'OPEN',i.id,`${i.severity} ${title}. ${r.detail}`)}
    }
    else if(r.state==='good')say('PASS',i.id,title)
    else if(advisory)say('WARN',i.id,title+'. '+r.detail)
    else{failed++;say('FAIL',i.id,`Regression of a closed issue: ${title}. ${r.detail}`)}
  }
  const due=reviewNotice(ledger)
  if(due){
    const blocks=release&&!due.startsWith('the last review')
    if(blocks)failed++
    say(blocks?'FAIL':'NOTE','review','Review due: '+due+'. Run: node scripts/regression-check.mjs --review --record')
  }
  console.log(`\nRegression summary: ${failed} failing, ${open} known open`)
  return failed?1:0
}

function snapshot(root){
  const hash=createHash('sha256')
  const walk=dir=>{for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){
    if(e.name==='.git')continue
    const p=join(dir,e.name)
    if(e.isDirectory())walk(p)
    else{const st=lstatSync(p);hash.update(`${p}\0${st.size}\0${st.mtimeMs}\n`)}
  }}
  walk(root)
  return hash.digest('hex')
}

/**
 * Review of the checks: each one must react to its bug, give the same answer twice, stay fast, and leave nothing behind.
 */
async function review({root,record}){
  // Audit a frozen copy with its own temp folder: people and agents may use the repository and this machine meanwhile.
  const base=mkdtempSync(join(tmpdir(),'agenthub-rgreview-')),frozen=join(base,'frozen'),tmp=join(base,'t')
  mkdirSync(tmp)
  cpSync(root,frozen,{recursive:true,filter:p=>!/\/(?:\.git|dist|\.build|node_modules)$/.test(p)})
  const ledger=readLedger(frozen),before=snapshot(frozen),problems=[...ledgerProblems(ledger)],notes=[]
  let proven=0
  try{
    const results=await runAll(ledger.incidents.filter(i=>CHECKS[i.id]).map(i=>async()=>{
      const c=CHECKS[i.id],copy=join(base,i.id),first=await runIsolated(i.id,frozen,tmp)
      if(first.state==='skip')return {i,first}
      const second=await runIsolated(i.id,frozen,tmp)
      const [file,from,to]=(first.state==='good'?c.break:c.repair)||[]
      if(!file)return {i,first,second,missing:first.state==='good'?'break':'repair'}
      cpSync(frozen,copy,{recursive:true})
      const src=readFileSync(join(copy,file),'utf8')
      if(src.split(from).length!==2)return {i,first,second,stale:file}
      writeFileSync(join(copy,file),src.replace(from,()=>to))
      return {i,first,second,changed:await runIsolated(i.id,copy,tmp)}
    }),3)
    for(const {i,first,second,missing,stale,changed} of results){
      const id=i.id
      if(first.state==='skip'){notes.push(`${id} not reviewed here: ${first.detail}`);continue}
      if(first.state==='invalid'){problems.push(`${id} is broken: ${first.detail}`);continue}
      if(first.state!==second.state)problems.push(`${id} is unstable: ${first.state} then ${second.state}`)
      if(first.ms>SLOW_CHECK_MS)problems.push(`${id} is too slow: ${first.ms} ms`)
      if(missing){(missing==='break'?problems:notes).push(`${id} has no "${missing}" patch, so its reaction is unproven`);continue}
      if(stale){problems.push(`${id} is stale: its patch no longer matches ${stale}. Update or delete the check`);continue}
      const want=first.state==='good'?'bad':'good'
      if(changed.state===want){proven++;console.log(`[PASS] ${id.padEnd(6)} ${want==='bad'?'catches its bug':'passes once the candidate fix is applied'} (${first.ms} ms)`)}
      else problems.push(`${id} ${want==='bad'?'does not notice its own bug':'still fails with the candidate fix'}: ${changed.detail||changed.state}`)
    }
    if(snapshot(frozen)!==before)problems.push('the checks changed files in the repository')
    const left=readdirSync(tmp)
    if(left.length)problems.push('the checks left temporary files behind: '+left.slice(0,5).join(', '))
  }finally{rmSync(base,{recursive:true,force:true})}
  for(const n of notes)console.log('[NOTE] '+n)
  for(const p of problems)console.log('[FAIL] '+p)
  console.log(`\nReview summary: ${proven} proven, ${problems.length} problem(s)`)
  if(record&&!problems.length){
    const current=readLedger(root)
    current.reviews.push({date:new Date().toISOString().slice(0,10),script:scriptHash(),proven,notes})
    writeFileSync(join(root,LEDGER),JSON.stringify(current,null,2)+'\n')
    console.log('Recorded in '+LEDGER)
  }
  return problems.length?1:0
}

if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(SELF)){
  const arg=name=>{const i=process.argv.indexOf(name);return i<0?'':process.argv[i+1]||''}
  const has=name=>process.argv.includes(name),root=resolve(arg('--root')||REPO)
  if(has('--child')){
    console.log('RESULT '+JSON.stringify(await runCheck(arg('--child'),root)))
    process.exit(0)
  }
  process.exit(has('--review')?await review({root,record:has('--record')}):await runChecks({root,release:has('--release'),only:arg('--only')}))
}
