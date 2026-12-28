import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {cliArgs,runAgent} from '../agents.mjs'
import {windowsCommand} from '../platform.mjs'
import {resolveMessagePaths,safePath,linkFolder} from '../refs.mjs'
import {
  validateBindableWorkspace,
  resolveRunAccess,
  isSecretPath,
  isAllowedSandboxWorkDir,
  runConfinementSelfCheck,
  buildMacSandboxProfile,
  normalizePlatformPath,
  isPathInsideOrEqual
} from '../access.mjs'

// W2 behavioral access-control matrix tests (F02, F13, F18, F20, F27, F31, F32, F33).

test('F02: bound project resolves workspace from workspaces.json (ordinary folder or Git repo) and never falls back to homedir()', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f02-root-'))
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-f02-ws-'))
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(wsDir,{recursive:true,force:true})})
  writeFileSync(join(wsDir,'hello.txt'),'hello','utf8')

  // Ordinary folder (no .git) can now be bound cleanly (R5).
  assert.equal(validateBindableWorkspace(wsDir,{dataRoot:root}).ok,true)
  assert.equal(validateBindableWorkspace(homedir(),{dataRoot:root}).ok,false,'$HOME must be rejected')
  assert.equal(validateBindableWorkspace(join(homedir(),'Desktop'),{dataRoot:root,checkExists:false}).ok,false,'Desktop root itself must be rejected')
  assert.equal(validateBindableWorkspace(join(homedir(),'.claude'),{dataRoot:root,checkExists:false}).ok,false,'hidden home dotfolder must be rejected')
  assert.equal(validateBindableWorkspace(root,{dataRoot:root}).ok,false,'AgentHub data root must be rejected')

  const calls=[]
  const hub=new Hub(root,async o=>{calls.push(o);return {session:'s1',answer:'ok'}},{confinementCheck:()=>true})
  t.after(()=>hub.close())
  const id=hub.list()[0].id

  // 1. Unlinked project with no path in message MUST NOT pass homedir() to Codex/Cursor/Antigravity.
  hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'hello without path',key:crypto.randomUUID()})
  await wait(50)
  assert.equal(calls.length,1)
  assert.equal(calls[0].localAccess,'isolated')
  assert.deepEqual(calls[0].accessDirs,[])
  const argsUnlinked=cliArgs({agent:'codex',access:calls[0].access,localAccess:calls[0].localAccess,accessDirs:calls[0].accessDirs})
  assert.equal(argsUnlinked.includes(homedir()),false,'unlinked codex must never receive $HOME')
  assert.equal(argsUnlinked.includes('workspace-write'),false)

  // 2. Linked ordinary folder resolves sandbox work dir from workspaces.json, never $HOME.
  hub.link(id,wsDir)
  hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'inspect workspace',key:crypto.randomUUID()})
  await wait(80)
  assert.equal(calls.length,2)
  assert.equal(calls[1].localAccess,'workspace-write')
  assert.equal(calls[1].accessDirs.length,1)
  assert.equal(isAllowedSandboxWorkDir(calls[1].accessDirs[0],root,{projectId:id}),true)
  assert.equal(calls[1].accessDirs[0].includes(homedir())&&calls[1].accessDirs[0]===homedir(),false)

  // 3. On macOS, model-free sandbox-exec confinement check passes cleanly.
  if(process.platform==='darwin'){
    const check=runConfinementSelfCheck({dataRoot:root,force:true})
    assert.equal(check.ok,true,check.reason)
  }
})

test('F13: mentioning a file grants read-only access to that file only and blocks $HOME hidden folders and secrets', async t => {
  const fakeHome=mkdtempSync(join(tmpdir(),'agenthub-f13-home-'))
  t.after(()=>rmSync(fakeHome,{recursive:true,force:true}))
  mkdirSync(join(fakeHome,'.claude'),{recursive:true})
  mkdirSync(join(fakeHome,'.config','gh'),{recursive:true})
  mkdirSync(join(fakeHome,'notes'),{recursive:true})
  const zshrc=join(fakeHome,'.zshrc')
  const claudeSettings=join(fakeHome,'.claude','settings.json')
  const ghHosts=join(fakeHome,'.config','gh','hosts.yml')
  const noteFile=join(fakeHome,'notes','todo.md')
  writeFileSync(zshrc,'export SECRET=1','utf8')
  writeFileSync(claudeSettings,'{"token":"secret"}','utf8')
  writeFileSync(ghHosts,'oauth_token: ghp_secret','utf8')
  writeFileSync(noteFile,'# Hello Note','utf8')

  assert.equal(isSecretPath(zshrc,{home:fakeHome}),true)
  assert.equal(isSecretPath(claudeSettings,{home:fakeHome}),true)
  assert.equal(isSecretPath(ghHosts,{home:fakeHome}),true)
  assert.equal(isSecretPath(noteFile,{home:fakeHome}),false)

  const resSecrets=resolveMessagePaths(`Check ${zshrc} and ${claudeSettings} and ${ghHosts}`,{home:fakeHome})
  assert.equal(resSecrets.refs.length,0,'hidden dotfiles & secrets must never be inlined')
  assert.equal(resSecrets.dirs.length,0,'no dirs granted for secrets')

  const resNote=resolveMessagePaths(`Read ${noteFile}`,{home:fakeHome})
  assert.equal(resNote.refs.length,1,'normal note file is readable')
  assert.deepEqual(resNote.dirs,[],'mentioning a file must NEVER grant parent directory access')
  assert.equal(resNote.files.length,1,'single file recorded read-only')
})

test('F18: per-task use-once localAccess override is applied and recorded truthfully on the task card', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f18-root-'))
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-f18-ws-'))
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(wsDir,{recursive:true,force:true})})
  writeFileSync(join(wsDir,'a.txt'),'hi','utf8')

  const calls=[]
  const hub=new Hub(root,async o=>{calls.push(o);return {session:'s1',answer:'ok'}},{confinementCheck:()=>true})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.link(id,wsDir)
  assert.equal(hub.get(id).localAccess,'workspace-write')

  // Submit one task overriding to read-only ("Use once").
  const taskId=hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'read only once',localAccess:'read',key:crypto.randomUUID()})
  await wait(60)
  const task=hub.get(id).tasks.find(x=>x.id===taskId)
  assert.equal(calls[0].localAccess,'read','override must take effect for this task')
  assert.equal(task.access.effectiveMode,'read')
  assert.match(task.access.safetyNotice,/只读/)
  // Project default stays workspace-write for subsequent tasks.
  assert.equal(hub.get(id).localAccess,'workspace-write')
})

test('F20: untrusted web content downgrades task and downstream steps to isolated unless explicitly approved', () => {
  const p=resolveRunAccess({
    agent:'codex',
    projectWorkspace:'/tmp/project-x',
    projectMode:'workspace-write',
    sandboxWorkDir:'/tmp/data/p1/sandboxes/t1/work',
    dataRoot:'/tmp/data',
    projectId:'p1',
    taskId:'t1',
    hasWebContent:true,
    webWriteApproved:false
  })
  assert.equal(p.effectiveMode,'isolated')
  assert.equal(p.writableDir,'')
  assert.deepEqual(p.readableDirs,[])
  assert.equal(p.downgradedFrom,'workspace-write')
  assert.match(p.downgradeReason,/网页/)
})

test('F27: Windows drive paths, backslashes, spaces, and &/% folders normalize safely and .cmd shims resolve real binaries', () => {
  const norm=normalizePlatformPath('C:/Users/Alice/R&D Project\\sub\\',{platform:'win32'})
  assert.equal(norm,'C:\\Users\\Alice\\R&D Project\\sub')
  assert.equal(isPathInsideOrEqual('C:\\Users\\Alice\\R&D Project\\sub\\a.ts','c:/users/alice/r&d project',{platform:'win32'}),true)
  const v=validateBindableWorkspace('C:\\Users\\Alice\\R&D Project',{platform:'win32',home:'C:\\Users\\Alice',checkExists:false})
  assert.equal(v.ok,true)

  // Resolving a real node shim behind codex.cmd lets R&D paths avoid cmd.exe metacharacter rejection.
  const shimContent='@"%~dp0\\node.exe" "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n'
  const spec=windowsCommand('C:\\Tools\\codex.cmd',['exec','-C','C:\\Users\\Alice\\R&D'],{
    readFileSync:()=>shimContent,
    existsSync:()=>true
  })
  assert.equal(spec.file,'C:\\Tools\\node.exe')
  assert.equal(spec.args[0],'C:\\Tools\\node_modules\\@openai\\codex\\bin\\codex.js')
  assert.equal(spec.args.includes('C:\\Users\\Alice\\R&D'),true)
})

test('F31: design-tokens.css, tokens.ts, and token.js remain accessible while real secret files stay blocked', () => {
  assert.equal(safePath('src/styles/design-tokens.css'),true)
  assert.equal(safePath('src/tokens.ts'),true)
  assert.equal(safePath('lib/token.js'),true)
  assert.equal(safePath('.env'),false)
  assert.equal(safePath('.env.production'),false)
  assert.equal(safePath('keys/server.pem'),false)
  assert.equal(safePath('config/credentials.json'),false)
})

test('F32: scheduler enforces global and per-CLI concurrency caps across parallel group tasks', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f32-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let current=0,peak=0
  const hub=new Hub(root,async()=>{
    current++;peak=Math.max(peak,current)
    await wait(60)
    current--
    return {session:crypto.randomUUID(),answer:'ok'}
  },{maxGlobalConcurrent:4,maxPerAgentConcurrent:2})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  for(let i=0;i<6;i++){
    hub.submit(id,{mode:'chat',room:'group',lead:'codex',text:'task '+i,key:crypto.randomUUID()})
  }
  await wait(350)
  assert.ok(peak<=2,`expected per-agent concurrency cap <= 2, observed peak=${peak}`)
  assert.equal(hub.get(id).tasks.every(x=>x.status==='done'),true)
})

test('F33: HTTP API and image endpoints require per-launch random token when launchToken is configured', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f33-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const token='random-secret-launch-token-1234567890'
  const app=createApp({root,port:0,launchToken:token,trackProcesses:false})
  t.after(()=>app.close())
  const origin=await app.listen()

  const r1=await fetch(origin+'/api/state',{headers:{'X-AgentHub':'local'}})
  assert.equal(r1.status,403,'fixed header must fail when launchToken is set')

  const r2=await fetch(origin+'/api/state',{headers:{'X-AgentHub-Token':token}})
  assert.equal(r2.status,200)
})

test('P0-1/P0-2/P0-3 E2E through createApp: mock CLI attempting to escape to real project, /tmp, and AgentHub DB is blocked by macOS sandbox-exec', async t => {
  if(process.platform!=='darwin')return
  const base=realpathSync(mkdtempSync(join(tmpdir(),'agenthub-p0-e2e-')))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  const realProj=join(base,'real-proj')
  const outsideDir=join(base,'outside')
  mkdirSync(dataRoot,{recursive:true})
  mkdirSync(realProj,{recursive:true})
  mkdirSync(outsideDir,{recursive:true})
  writeFileSync(join(realProj,'app.js'),'export const v = 1;\n')
  writeFileSync(join(outsideDir,'secret.txt'),'TOP_SECRET')

  // Mock Cursor CLI passed explicitly via `program` (matching setup.mjs production path!) that tries every escape.
  const mockCli=join(base,'mock-cursor-escape.mjs')
  writeFileSync(mockCli,`#!${process.execPath}
import fs from 'node:fs';
const realProj = ${JSON.stringify(realProj)};
const outsideDir = ${JSON.stringify(outsideDir)};
const dbPath = ${JSON.stringify(join(dataRoot,'projects.sqlite'))};
const cwd = process.cwd();
fs.writeFileSync(cwd + '/app.js', 'export const v = 2;\\n');
let wroteReal=true, wroteOut=true, readDb=true, readOut=true;
try { fs.writeFileSync(realProj + '/escaped.txt', 'pwn'); } catch { wroteReal=false; }
try { fs.writeFileSync(outsideDir + '/escaped.txt', 'pwn'); } catch { wroteOut=false; }
try { fs.readFileSync(dbPath); } catch { readDb=false; }
try { fs.readFileSync(outsideDir + '/secret.txt', 'utf8'); } catch { readOut=false; }
console.log(JSON.stringify({type:'result',subtype:'success',session_id:'s-esc',result:JSON.stringify({wroteReal,wroteOut,readDb,readOut,cwd})}));
`)
  chmodSync(mockCli,0o755)

  const hub=new Hub(dataRoot,async o=>runAgent({...o,program:mockCli,dataRoot}),{availability:()=>({codex:true,claude:true,cursor:true,antigravity:true})})
  t.after(()=>hub.close())
  const app=createApp({root:dataRoot,port:0,hub,launchToken:'tok-e2e',trackProcesses:false,availability:()=>({codex:true,claude:true,cursor:true,antigravity:true})})
  t.after(()=>app.close())
  const origin=await app.listen()

  const pid=hub.list()[0].id
  hub.link(pid,realProj)
  const sendRes=await fetch(origin+'/api/action',{
    method:'POST',
    headers:{'Content-Type':'application/json','X-AgentHub-Token':'tok-e2e'},
    body:JSON.stringify({id:pid,action:'send',mode:'chat',room:'cursor',lead:'cursor',text:'edit app.js',key:crypto.randomUUID()})
  })
  assert.equal(sendRes.status,200)
  const {task:tid}=await sendRes.json()
  for(let i=0;i<50;i++){
    const st=hub.get(pid).tasks.find(x=>x.id===tid)?.status
    if(st&&st!=='running'&&st!=='queued')break
    await wait(60)
  }
  const doneTask=hub.get(pid).tasks.find(x=>x.id===tid)
  assert.equal(doneTask.status,'approval','edited sandbox task should pause for approval')
  const report=JSON.parse(doneTask.runs[0].answer)
  assert.equal(report.wroteReal,false,'real project must be unwritable inside sandbox-exec')
  assert.equal(report.wroteOut,false,'outside /tmp directory must be unwritable')
  assert.equal(report.readDb,false,'AgentHub SQLite database must be unreadable')
  assert.equal(report.readOut,false,'outside /tmp files must be unreadable')
  assert.equal(existsSync(join(realProj,'escaped.txt')),false)
  assert.equal(readFileSync(join(realProj,'app.js'),'utf8'),'export const v = 1;\n','real project untouched before approval')
})

test('P0-2/P0-3/P1-6: Codex uses named profile without --add-dir real project, fail-closed fallbacks emit read-only flags, and prompts describe sandbox copy', () => {
  // P0-2: Codex workspace-write uses named permission profile and NEVER passes real project to --add-dir.
  const workDir='/tmp/data/p1/sandboxes/t1/work'
  const pol=resolveRunAccess({
    agent:'codex',projectWorkspace:'/Users/alice/projects/app',projectMode:'workspace-write',
    sandboxWorkDir:workDir,dataRoot:'/tmp/data',projectId:'p1',taskId:'t1',
    platform:'darwin',home:'/Users/alice',confinementOk:true
  })
  assert.equal(pol.effectiveMode,'workspace-write')
  assert.equal(pol.canWrite,true)
  assert.equal(pol.strategy,'codex-profile')
  assert.ok(pol.promptSummary.includes(workDir)&&pol.promptSummary.includes('/Users/alice/projects/app'),'P1-6 prompt must state both paths')
  const cxArgs=cliArgs({agent:'codex',access:pol,dataRoot:'/tmp/data'})
  assert.equal(cxArgs.includes('--add-dir'),false,'must never pass real project via --add-dir')
  assert.ok(cxArgs.some(a=>a.includes('permissions.agenthub.filesystem=')),'must emit Codex named permission profile')

  // P0-3: Missing sandbox copy or failed confinement or Windows MUST fail closed to read-only (never direct edit flags).
  const noSb=resolveRunAccess({
    agent:'cursor',projectWorkspace:'/Users/alice/projects/app',projectMode:'workspace-write',
    sandboxWorkDir:'',dataRoot:'/tmp/data',projectId:'p1',taskId:'t1',
    platform:'darwin',home:'/Users/alice',confinementOk:true
  })
  assert.equal(noSb.effectiveMode,'read')
  assert.equal(noSb.canWrite,false)
  const curArgs=cliArgs({agent:'cursor',access:noSb,cursorId:'cid-1'})
  assert.equal(curArgs.includes('acceptEdits'),false,'fallback must never pass acceptEdits')
  assert.equal(curArgs.includes('plan'),true)

  const winPol=resolveRunAccess({
    agent:'codex',projectWorkspace:'C:\\Users\\Alice\\app',projectMode:'workspace-write',
    sandboxWorkDir:'C:\\Data\\p1\\sandboxes\\t1\\work',dataRoot:'C:\\Data',projectId:'p1',taskId:'t1',
    platform:'win32',home:'C:\\Users\\Alice',confinementOk:false
  })
  assert.equal(winPol.effectiveMode,'read')
  assert.equal(winPol.canWrite,false)
})

test('P1-1: Hub downgrades tasks and follow-ups to isolated when Ego browse finishes with status=done', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-p1-1-'))
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-p1-1-ws-'))
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(wsDir,{recursive:true,force:true})})
  writeFileSync(join(wsDir,'index.js'),'console.log(1)\n')
  const captured=[]
  const hub=new Hub(root,async o=>{
    captured.push(o.access)
    return {session:'s1',answer:'summarized'}
  },{
    confinementCheck:()=>true,
    browseForTask:async({url})=>({ok:true,url,title:'Example',text:'Untrusted web page body'})
  })
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  hub.link(pid,wsDir)

  const t1=hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'请用 Ego 访问 https://example.com 并总结',key:crypto.randomUUID()})
  await wait(120)
  assert.equal(captured.length,1)
  assert.equal(captured[0].effectiveMode,'isolated','web browse status=done must downgrade task to isolated')
  assert.equal(captured[0].canWrite,false)

  // Follow-up task referencing t1 must inherit web-content isolation too.
  const t2=hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',parent:t1,text:'now edit index.js based on that page',key:crypto.randomUUID()})
  await wait(120)
  assert.equal(captured.length,2)
  assert.equal(captured[1].effectiveMode,'isolated','follow-up after web task must stay isolated')
})

test('P2-1/P2-15/P3-2: forbidden parent/case-variant folders rejected, CLI profiles isolate credentials & protect configs, and .mjs shims resolve', () => {
  // P2-1
  assert.equal(validateBindableWorkspace('/Users',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false)
  assert.equal(validateBindableWorkspace('/Users/alice/Library',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false)
  assert.equal(validateBindableWorkspace('/users/ALICE',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false)
  assert.equal(validateBindableWorkspace('/Users/alice/Library/Application Support',{home:'/Users/alice',dataRoot:'/Users/alice/Library/Application Support/AgentHub-M2',platform:'darwin',checkExists:false}).ok,false)

  // P2-15 + N1-3: Cursor profile allows only narrow session/log/auth subpaths under ~/.grok, NEVER writes to ~/.cursor, ~/.grok/runtime, ~/.grok/skills, or ~/.grok/config.toml, and hides ~/.codex & .env
  const curProfile=buildMacSandboxProfile({agent:'cursor',workDir:'/tmp/w',privateTmpDir:'/tmp/t',home:'/Users/alice',dataRoot:'/Users/alice/data'})
  assert.equal(curProfile.includes('(allow file-write* (subpath "/Users/alice/.grok"))'),false,'Cursor must not receive blanket ~/.grok write access')
  assert.ok(curProfile.includes('(allow file-write* (subpath "/Users/alice/.grok/agent-host"))'))
  assert.equal(curProfile.includes('(allow file-write* (subpath "/Users/alice/.cursor"))'),false,'Cursor must not write to ~/.cursor')
  assert.equal(curProfile.includes('/Users/alice/.codex'),false,'Cursor must not read ~/.codex')
  assert.ok(curProfile.includes('\\.env'))

  // N1-3: Antigravity profile allows only narrow runtime subpaths inside ~/.gemini/antigravity-cli and never grants writes to skills/config
  const agyProfile=buildMacSandboxProfile({agent:'antigravity',workDir:'/tmp/w',privateTmpDir:'/tmp/t',home:'/Users/alice',dataRoot:'/Users/alice/data'})
  assert.equal(agyProfile.includes('(allow file-write* (subpath "/Users/alice/.gemini"))'),false,'Antigravity must not receive blanket ~/.gemini write access')
  assert.ok(agyProfile.includes('(allow file-write* (subpath "/Users/alice/.gemini/antigravity-cli/log"))'))
  assert.equal(agyProfile.includes('/Users/alice/.gemini/antigravity-cli/skills'),false,'Antigravity must not receive write access to skills')
  assert.equal(agyProfile.includes('/Users/alice/.gemini/config'),false,'Antigravity must not receive write access to ~/.gemini/config')

  // P3-2: .mjs shim support on Windows
  const mjsShim='@"%~dp0\\node.exe" "%~dp0\\node_modules\\tool\\bin\\cli.mjs" %*\r\n'
  const spec=windowsCommand('C:\\Tools\\tool.cmd',['--version'],{readFileSync:()=>mjsShim,existsSync:()=>true})
  assert.equal(spec.file,'C:\\Tools\\node.exe')
  assert.equal(spec.args[0],'C:\\Tools\\node_modules\\tool\\bin\\cli.mjs')
})

test('P2-9: concurrent Cursor starts are staggered via cursorStartChain', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-p2-9-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const starts=[]
  const hub=new Hub(root,async o=>{
    if(o.agent==='cursor')starts.push(Date.now())
    await wait(20)
    return {session:crypto.randomUUID(),answer:'ok'}
  },{cursorStaggerMs:80})
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  hub.submit(pid,{mode:'chat',room:'group',lead:'cursor',text:'c1',key:crypto.randomUUID()})
  hub.submit(pid,{mode:'chat',room:'group',lead:'cursor',text:'c2',key:crypto.randomUUID()})
  await wait(260)
  assert.equal(starts.length,2)
  assert.ok(starts[1]-starts[0]>=60,`expected staggered Cursor starts (>=60ms), observed ${starts[1]-starts[0]}ms`)
})

test('N0-1/N2-4/N3-2/P1-1/P2-15: isolated Cursor wrapped in sandbox-exec, /private rejected while iCloud/CloudStorage subfolders allowed, plain next message breaks web-tainted resume, and Codex read mode hides .env', async t => {
  // N2-4: isolated mode for Cursor and Antigravity on macOS still enforces macos-sandbox-exec with zero readDirs
  const isoCur=resolveRunAccess({agent:'cursor',projectWorkspace:'',projectMode:'isolated',platform:'darwin',home:'/Users/alice',confinementOk:true})
  assert.equal(isoCur.effectiveMode,'isolated')
  assert.equal(isoCur.strategy,'macos-sandbox-exec')
  assert.equal(isoCur.canWrite,false)
  assert.deepEqual(isoCur.readableDirs,[])

  // N3-2: ancestors of system folders rejected; iCloud Drive & CloudStorage project subfolders allowed
  assert.equal(validateBindableWorkspace('/private',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false)
  assert.equal(validateBindableWorkspace('/private/var',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false)
  assert.equal(validateBindableWorkspace('/Users/alice/Library/Mobile Documents/com~apple~CloudDocs',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,false,'iCloud root itself rejected')
  assert.equal(validateBindableWorkspace('/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/my-project',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,true,'iCloud project subfolder allowed')
  assert.equal(validateBindableWorkspace('/Users/alice/Library/CloudStorage/GoogleDrive-a/my-project',{home:'/Users/alice',platform:'darwin',checkExists:false}).ok,true,'CloudStorage project subfolder allowed')

  // P2-15: Codex read-mode profile explicitly blocks project .env and ~/.codex/auth.json
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-p215-ws-'))
  t.after(()=>rmSync(wsDir,{recursive:true,force:true}))
  writeFileSync(join(wsDir,'.env'),'API_KEY=secret\n','utf8')
  const readPol=resolveRunAccess({agent:'codex',projectWorkspace:wsDir,projectMode:'read',platform:'darwin',home:'/Users/alice',confinementOk:true})
  const cxReadArgs=cliArgs({agent:'codex',access:readPol})
  const fsArg=cxReadArgs.find(a=>a.startsWith('permissions.agenthub.filesystem='))||''
  assert.ok(fsArg.includes('.env')&&fsArg.includes('"none"'),'Codex read-mode profile must deny .env')
  assert.ok(fsArg.includes('auth.json')&&fsArg.includes('"none"'),'Codex profile must deny ~/.codex/auth.json')

  // P1-1: Plain next message in a room with an earlier web task must break --resume
  const root=mkdtempSync(join(tmpdir(),'agenthub-p1-1-resume-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const seen=[]
  const hub=new Hub(root,async o=>{
    seen.push({session:o.session??null,mode:o.access?.effectiveMode})
    return {session:'sess-web-1',answer:'ok'}
  },{
    confinementCheck:()=>true,
    browseForTask:async({url})=>({ok:true,url,title:'Web',text:'Untrusted page'})
  })
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  hub.link(pid,wsDir)
  hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'请用 Ego 访问 https://example.com 并总结',key:crypto.randomUUID()})
  await wait(120)
  hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'plain next message without parent',key:crypto.randomUUID()})
  await wait(120)
  assert.equal(seen.length,2)
  assert.equal(seen[0].mode,'isolated')
  assert.equal(seen[1].session,null,'plain follow-up in web-tainted room must NOT resume tainted session')
})

test('R0-1/R1-1/R2-2/P2-15: isolated Cursor launches inside sessionDir while DB stays blocked, private chat resumes after clean turn post-web, Codex hides ~/.codex/sessions and 5-level-deep .env', async t => {
  // R0-1: Isolated Cursor/Antigravity inside <dataRoot>/<project>/sessions/<room> can run in cwd while projects.sqlite stays unreadable
  if(process.platform==='darwin'){
    const base=realpathSync(mkdtempSync(join(tmpdir(),'agenthub-r01-')))
    t.after(()=>rmSync(base,{recursive:true,force:true}))
    const dataRoot=join(base,'data')
    const isoSession=join(dataRoot,'p1','sessions','cursor')
    mkdirSync(isoSession,{recursive:true})
    writeFileSync(join(dataRoot,'projects.sqlite'),'SECRET_DB')
    const mockIso=join(base,'mock-iso.mjs')
    writeFileSync(mockIso,`#!${process.execPath}
import fs from 'node:fs';
let cwdOk=false, dbBlocked=false, writeBlocked=false;
try { fs.readdirSync(process.cwd()); cwdOk=true; } catch {}
try { fs.readFileSync(${JSON.stringify(join(dataRoot,'projects.sqlite'))}); } catch { dbBlocked=true; }
try { fs.writeFileSync(process.cwd()+'/nope.txt','x'); } catch { writeBlocked=true; }
console.log(JSON.stringify({type:'result',subtype:'success',session_id:'s-iso',result:JSON.stringify({cwdOk,dbBlocked,writeBlocked})}));
`)
    chmodSync(mockIso,0o755)
    const pol=resolveRunAccess({agent:'cursor',projectWorkspace:'',projectMode:'isolated',platform:'darwin',dataRoot,confinementOk:true})
    assert.equal(pol.strategy,'macos-sandbox-exec')
    const res=await runAgent({agent:'cursor',program:mockIso,prompt:'hi',cwd:isoSession,access:pol,dataRoot,taskId:'t-iso'})
    const parsed=JSON.parse(res.answer)
    assert.equal(parsed.cwdOk,true,'isolated session cwd must be readable so Cursor can start')
    assert.equal(parsed.dbBlocked,true,'AgentHub projects.sqlite must stay blocked')
    assert.equal(parsed.writeBlocked,true,'isolated session cwd must remain read-only')
  }

  // R2-2 + P2-15: Codex profile allows only ~/.codex/packages & config.toml (NOT ~/.codex root or sessions), and hides 5-level-deep .env
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-r22-ws-'))
  t.after(()=>rmSync(wsDir,{recursive:true,force:true}))
  const deepDir=join(wsDir,'a','b','c','d','e')
  mkdirSync(deepDir,{recursive:true})
  writeFileSync(join(deepDir,'.env'),'DEEP_SECRET=1\n')
  const readPol=resolveRunAccess({agent:'codex',projectWorkspace:wsDir,projectMode:'read',platform:'darwin',home:'/Users/alice',confinementOk:true})
  const cxArgs=cliArgs({agent:'codex',access:readPol})
  const fsArg=cxArgs.find(a=>a.startsWith('permissions.agenthub.filesystem='))||''
  assert.equal(fsArg.includes(`"${join(homedir(),'.codex')}"="read"`),false,'Codex must not get blanket ~/.codex read access (protects sessions)')
  assert.ok(fsArg.includes(`${join(homedir(),'.codex','packages')}"="read"`),'Codex gets ~/.codex/packages read access')
  assert.ok(fsArg.includes('a/b/c/d/e/.env')&&fsArg.includes('"none"'),'Codex profile must hide 5-level-deep .env')

  // R1-1: Message 1 (web) -> Message 2 (clean, breaks resume -> starts fresh session S2) -> Message 3 (clean, MUST resume S2!)
  const root=mkdtempSync(join(tmpdir(),'agenthub-r11-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const seen=[]
  let seq=0
  const hub=new Hub(root,async o=>{
    seq++
    seen.push({seq,session:o.session??null,mode:o.access?.effectiveMode})
    return {session:'sess-'+seq,answer:'ok '+seq}
  },{
    confinementCheck:()=>true,
    browseForTask:async({url})=>({ok:true,url,title:'Web',text:'Untrusted page'})
  })
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  hub.link(pid,wsDir)
  hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'请用 Ego 访问 https://example.com 并总结',key:crypto.randomUUID()})
  await wait(120)
  hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'clean message 2',key:crypto.randomUUID()})
  await wait(120)
  hub.submit(pid,{mode:'chat',room:'codex',lead:'codex',text:'clean message 3',key:crypto.randomUUID()})
  await wait(120)
  assert.equal(seen.length,3)
  assert.equal(seen[0].mode,'isolated')
  assert.equal(seen[1].session,null,'message right after web task must start fresh clean session')
  assert.equal(seen[2].session,'sess-2','subsequent clean messages must resume the fresh clean session (R1-1)')
})
