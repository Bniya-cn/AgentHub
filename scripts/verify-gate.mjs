#!/usr/bin/env node
/**
 * Honest zero-token behavioral, packaging, security, and workstream regression gate for AgentHub.
 *
 * Usage:
 *   node scripts/verify-gate.mjs                 # Full gate (behavioral checks + full test suite)
 *   node scripts/verify-gate.mjs --quick         # Fast static + packaging + runtime-probe checks
 *   node scripts/verify-gate.mjs --self-test     # Mutation self-test proving comment/rename bypasses fail
 *   node scripts/verify-gate.mjs --staged <dir>  # Also verify a staged app engine directory
 */
import {spawnSync} from 'node:child_process'
import {cpSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const DEFAULT_ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..')

// Add each workstream ID here when that workstream is completed.
// Any remaining { todo: 'WX:...' } test belonging to a completed workstream FAILS the gate.
export const COMPLETED_WORKSTREAMS=new Set(['W0','W1','W2','W3','W4','W5'])

// Canonical mapping of every Phase 1 finding to its owning workstream & test file.
export const FINDING_OWNERS=Object.freeze({
  W1:{file:'test/resilience.test.mjs',extraFiles:['test/stream-fuzz.test.mjs','test/process-tree.test.mjs','test/shell-contract.test.mjs'],findings:['F01','F03','F04','F05','F06','F07','F08','F09','F21','F24','F25','F34','F40']},
  W2:{file:'test/access-matrix.test.mjs',extraFiles:['test/sandbox-edit.test.mjs'],findings:['F02','F12','F13','F18','F20','F27','F31','F32','F33','F39']},
  W3:{file:'test/relay-properties.test.mjs',extraFiles:[],findings:['F14','F15','F16','F22','F23','F26','F28','F29','F35','F36','F37','F38']},
  W4:{file:'test/sync.test.mjs',extraFiles:[],findings:['F10','F11','F30']},
  W5:{file:'test/migration.test.mjs',extraFiles:['test/budget.test.mjs'],findings:['F17']}
})

function readText(root,rel){
  const full=join(root,rel)
  if(!existsSync(full))return ''
  return readFileSync(full,'utf8')
}

function listFiles(root,dirRel,predicate){
  const dir=join(root,dirRel)
  if(!existsSync(dir))return []
  return readdirSync(dir)
    .filter(name=>predicate(name)&&statSync(join(dir,name)).isFile())
    .sort()
    .map(name=>dirRel==='.'?name:`${dirRel}/${name}`)
}

/**
 * Traverse BOTH static import declarations and dynamic import('...') calls starting from entry.
 */
export function collectReachableModules(root,entry='server.mjs'){
  const visited=new Set()
  const queue=[entry]
  const staticRe=/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+\.mjs)['"]/g
  const dynamicRe=/\bimport\s*\(\s*['"](\.[^'"]+\.mjs)['"]\s*\)/g
  while(queue.length){
    const cur=queue.shift()
    if(visited.has(cur))continue
    visited.add(cur)
    const src=readText(root,cur)
    for(const re of [staticRe,dynamicRe]){
      re.lastIndex=0
      for(const m of src.matchAll(re)){
        const dep=m[1].replace(/^\.\//,'')
        if(!visited.has(dep)&&existsSync(join(root,dep)))queue.push(dep)
      }
    }
  }
  return [...visited].sort()
}

export async function runGate({root=DEFAULT_ROOT,quick=false,stagedDir='',completedWorkstreams=COMPLETED_WORKSTREAMS,skipGitDiff=false}={}){
  const results=[]
  const record=(id,status,detail,fix='')=>results.push({id,status,detail,fix})

  // 1. Syntax check across all backend, scripts, public JS, and test files
  {
    const targets=[
      ...listFiles(root,'.',n=>n.endsWith('.mjs')),
      ...listFiles(root,'scripts',n=>n.endsWith('.mjs')),
      ...listFiles(root,'public',n=>n.endsWith('.js')),
      ...listFiles(root,'test',n=>n.endsWith('.mjs'))
    ]
    const failures=[]
    for(const rel of targets){
      const r=spawnSync(process.execPath,['--check',join(root,rel)],{encoding:'utf8'})
      if(r.status!==0)failures.push(`${rel}: ${(r.stderr||r.stdout||'syntax error').trim()}`)
    }
    if(failures.length){
      record('syntax-check','FAIL',`${failures.length} file(s) failed node --check: ${failures.join(' | ')}`,'Fix JS/MJS syntax errors.')
    }else{
      record('syntax-check','PASS',`Checked ${targets.length} JS/MJS files with node --check.`)
    }
  }

  // 2. Git diff hygiene check (skipped for synthetic temp self-test copies)
  if(!skipGitDiff&&existsSync(join(root,'.git'))){
    const r=spawnSync('git',['diff','--check'],{cwd:root,encoding:'utf8'})
    if(r.status!==0){
      record('git-diff-check','FAIL',(r.stdout||r.stderr||'git diff --check failed').trim(),'Fix whitespace or conflict markers.')
    }else{
      record('git-diff-check','PASS','git diff --check clean.')
    }
  }else{
    record('git-diff-check','SKIP','Non-git directory or skipped.')
  }

  // 3. Cross-platform version parity
  {
    const serverSrc=readText(root,'server.mjs')
    const plistSrc=readText(root,'Info.plist')
    const winSrc=readText(root,'windows/AgentHub.cs')
    const vServer=serverSrc.match(/export const APP_VERSION=['"]([^'"]+)['"]/)?.[1]||''
    const vPlist=plistSrc.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1]||''
    const vWin=winSrc.match(/AssemblyInformationalVersion\("([^"]+)"\)/)?.[1]||''
    if(!vServer||vServer!==vPlist||vServer!==vWin){
      record('version-sync','FAIL',`Version mismatch: server.mjs=${vServer||'?'}, Info.plist=${vPlist||'?'}, windows/AgentHub.cs=${vWin||'?'}`,'Align version across server.mjs, Info.plist, and windows/AgentHub.cs.')
    }else{
      record('version-sync','PASS',`All targets match version ${vServer}.`)
    }
  }

  // 4. Packaging parity covering static + dynamic imports, dead-branch/comment/echo/no-op stripping, public assets, and optional staged bundle (P2-16, N3-4, R3-1)
  {
    const stripShellNoise=s=>{
      const withoutDeadIf=s.replace(/\bif\s+false\b[\s\S]*?\bfi\b/g,'')
      return withoutDeadIf.split('\n').map(l=>{
        const noComment=l.replace(/(?:^|\s)#.*$/,'')
        if(/^\s*(?:echo|printf|:)(?:\s|$)/.test(noComment))return ''
        return noComment
      }).join('\n')
    }
    const stripPyNoise=s=>s.split('\n').map(l=>{
      const noComment=l.replace(/(?:^|\s)#.*$/,'')
      if(/^\s*print\s*\(/.test(noComment))return ''
      return noComment
    }).join('\n')
    const buildSh=stripShellNoise(readText(root,'build.sh'))
    const buildPy=stripPyNoise(readText(root,'windows/build.py'))
    const serverSrc=readText(root,'server.mjs')
    const reachable=collectReachableModules(root,'server.mjs')
    const missingMac=[]
    const missingWin=[]
    const missingStaged=[]
    const dynamicVarImports=[]
    for(const mod of reachable){
      const src=readText(root,mod)
      for(const m of src.matchAll(/\bimport\s*\(([^)]+)\)/g)){
        const arg=m[1].trim()
        if(/^['"]\.[^'"]+\.mjs['"]$/.test(arg))continue
        dynamicVarImports.push(`${mod}: import(${arg})`)
      }
      const stem=mod.replace(/\.mjs$/,'')
      const inMac=buildSh.includes(mod)||(/^artifact-/.test(mod)&&buildSh.includes('artifact-*.mjs'))
      const inWin=buildPy.includes(mod)||buildPy.includes(`'${stem}'`)||buildPy.includes(`"${stem}"`)||(/^artifact-/.test(mod)&&buildPy.includes('artifact-*.mjs'))
      if(!inMac)missingMac.push(mod)
      if(!inWin)missingWin.push(mod)
      if(stagedDir&&!existsSync(join(stagedDir,mod)))missingStaged.push(mod)
    }
    const publicAssets=[...serverSrc.matchAll(/\['[^']+',\['([^']+)'/g)].map(m=>m[1])
    for(const asset of publicAssets){
      if(!buildPy.includes(`'${asset}'`)&&!buildPy.includes(`"${asset}"`))missingWin.push(`public/${asset}`)
      if(stagedDir&&!existsSync(join(stagedDir,'public',asset)))missingStaged.push(`public/${asset}`)
    }
    if(missingMac.length||missingWin.length||missingStaged.length||dynamicVarImports.length){
      record('packaging-parity','FAIL',`Reachable=${reachable.length}; missing build.sh=[${missingMac.join(', ')}], windows/build.py=[${missingWin.join(', ')}]${stagedDir?`, staged=[${missingStaged.join(', ')}]`:''}${dynamicVarImports.length?`, dynamicVar=[${dynamicVarImports.join(', ')}]`:''}`,'Copy all statically and dynamically imported modules (no comment/echo-only mentions or unanalyzed variable/template imports) in both build scripts.')
    }else{
      record('packaging-parity','PASS',`Verified ${reachable.length} statically+dynamically reachable modules and ${publicAssets.length} public assets across macOS and Windows builds${stagedDir?' plus staged dir':''}.`)
    }
  }

  // 5. Han-free governance & spec docs (must remain readable by Claude Code without Chinese leak, P3-9)
  {
    const docPaths=['AGENTS.md','docs/architecture-and-requirements.md','docs/claude-lead-plan.md',...listFiles(root,'plan',n=>n.endsWith('.md'))]
    const badDocs=[]
    for(const rel of docPaths){
      const content=readText(root,rel)
      if(!content){badDocs.push(`${rel}: missing`);continue}
      if(/\p{Script=Han}/u.test(content))badDocs.push(`${rel}: contains Han characters`)
    }
    if(badDocs.length){
      record('han-free-docs','FAIL',badDocs.join(' | '),'Keep AGENTS.md, docs/architecture-and-requirements.md, docs/claude-lead-plan.md, and plan/*.md pure English.')
    }else{
      record('han-free-docs','PASS',`Verified ${docPaths.length} governance/spec docs are present and 100% Han-free.`)
    }
  }

  // 6. Behavioral runtime check of Claude fail-closed isolation & macOS confinement wrapper (P0-1 + P2-16)
  {
    const probeCode=`
      import assert from 'node:assert/strict';
      import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,rmSync,existsSync,realpathSync} from 'node:fs';
      import {join} from 'node:path';
      import {tmpdir} from 'node:os';
      const agents = await import(${JSON.stringify(pathToFileURL(join(root,'agents.mjs')).href)});
      const relay = await import(${JSON.stringify(pathToFileURL(join(root,'claude-relay.mjs')).href)});
      const access = await import(${JSON.stringify(pathToFileURL(join(root,'access.mjs')).href)});
      const args = agents.cliArgs({agent:'claude', official:true, localAccess:'codex-write', accessDirs:['/tmp'], cwd:'/tmp'});
      assert.ok(args.includes('--tools') && args[args.indexOf('--tools')+1]==='', 'missing --tools ""');
      assert.ok(args.includes('--safe-mode'), 'missing --safe-mode');
      assert.ok(args.includes('--strict-mcp-config'), 'missing --strict-mcp-config');
      assert.ok(args.includes('--disable-slash-commands'), 'missing --disable-slash-commands');
      let blocked=false;
      try { relay.assertSafeForClaude('这是中文输入测试'); } catch { blocked=true; }
      assert.ok(blocked, 'assertSafeForClaude failed to reject Chinese text');
      let rejectedRun=false;
      try { await agents.runAgent({agent:'claude', prompt:'这是中文输入测试', official:true}); } catch { rejectedRun=true; }
      assert.ok(rejectedRun, 'runAgent failed to reject Chinese prompt before spawn');
      let rejectedImg=false;
      try { await agents.runAgent({agent:'claude', prompt:'Describe image', image:true, imagePaths:['/tmp/a.png'], official:true}); } catch { rejectedImg=true; }
      assert.ok(rejectedImg, 'runAgent failed to reject raw image input for Claude');
      if (process.platform === 'darwin') {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agenthub-gate-confine-')));
        try {
          const dataRoot = join(dir, 'data');
          const realProj = join(dir, 'real-proj');
          const workDir = join(dataRoot, 'p1', 'sandboxes', 't1', 'work');
          mkdirSync(realProj, {recursive:true});
          mkdirSync(workDir, {recursive:true});
          writeFileSync(join(dataRoot, 'projects.sqlite'), 'SECRET_DB');
          const mockCli = join(dir, 'mock-cursor.mjs');
          writeFileSync(mockCli, '#!' + process.execPath + '\\n' +
            'import fs from "node:fs";\\n' +
            'const work = ' + JSON.stringify(workDir) + ';\\n' +
            'const realP = ' + JSON.stringify(realProj) + ';\\n' +
            'const db = ' + JSON.stringify(join(dataRoot, 'projects.sqlite')) + ';\\n' +
            'fs.writeFileSync(work + "/ok.txt", "ok");\\n' +
            'let escW = false, escDb = false;\\n' +
            'try { fs.writeFileSync(realP + "/pwn.txt", "bad"); } catch { escW = true; }\\n' +
            'try { fs.readFileSync(db, "utf8"); } catch { escDb = true; }\\n' +
            'console.log(JSON.stringify({type:"result",subtype:"success",session_id:"s1",result:JSON.stringify({escW,escDb})}));\\n');
          chmodSync(mockCli, 0o755);
          const pol = access.resolveRunAccess({
            agent:'cursor', projectWorkspace:realProj, projectMode:'workspace-write',
            sandboxWorkDir:workDir, dataRoot, projectId:'p1', taskId:'t1', confinementOk:true
          });
          assert.equal(pol.strategy, 'macos-sandbox-exec');
          const res = await agents.runAgent({
            agent:'cursor', program:mockCli, prompt:'hi', cwd:workDir, access:pol, dataRoot, taskId:'t1'
          });
          const parsed = JSON.parse(res.answer);
          assert.equal(parsed.escW, true, 'macOS sandbox-exec must block writes to real project even when program is passed');
          assert.equal(parsed.escDb, true, 'macOS sandbox-exec must block reading AgentHub SQLite DB');
          assert.equal(existsSync(join(realProj, 'pwn.txt')), false);
          assert.equal(existsSync(join(workDir, 'ok.txt')), true);
          // N0-1: Also verify any locally installed real CLIs can start (--version, 0 model calls) under their generated confinement profiles.
          const {executable} = await import(${JSON.stringify(pathToFileURL(join(root,'platform.mjs')).href)});
          const cliPaths = {};
          for (const k of ['codex','cursor','antigravity']) {
            const p = executable(k);
            if (p) cliPaths[k] = p;
          }
          const selfCheck = access.runConfinementSelfCheck({ dataRoot, force: true, cliPaths });
          assert.equal(selfCheck.ok, true, 'real CLI confinement launch check failed: ' + (selfCheck.reason || ''));
          assert.equal(selfCheck.allCliOk, true, 'one or more installed real CLIs failed confinement probe: ' + JSON.stringify(selfCheck.cliChecks));
        } finally {
          rmSync(dir, {recursive:true, force:true});
        }
      }
    `
    const r=spawnSync(process.execPath,['--input-type=module','-e',probeCode],{cwd:root,encoding:'utf8'})
    if(r.status!==0){
      record('claude-isolation-behavior','FAIL',(r.stderr||r.stdout||'Claude isolation & confinement runtime probe failed').trim(),'Restore fail-closed Claude isolation and macOS sandbox-exec wrapping in agents.mjs, access.mjs, and claude-relay.mjs.')
    }else{
      record('claude-isolation-behavior','PASS','Runtime probe verified Claude CLI isolation flags, zero-Chinese gate, and live macOS sandbox-exec escape blocking.')
    }
  }

  // 7. Workstream todo/skip audit: every finding F01-F40 tracked; completed workstreams must have 0 todo/skip/empty tests (P2-16)
  {
    const issues=[]
    for(const [ws,meta] of Object.entries(FINDING_OWNERS)){
      const files=[meta.file,...meta.extraFiles]
      let combined=''
      for(const rel of files){
        const text=readText(root,rel)
        if(!text)issues.push(`${ws}: missing behavioral test file ${rel}`)
        else combined+='\n'+text
      }
      for(const fid of meta.findings){
        if(!combined.includes(fid))issues.push(`${ws}: finding ${fid} not referenced in ${files.join(', ')}`)
      }
      if(completedWorkstreams.has(ws)){
        const todoMatches=combined.match(/\{\s*(?:todo|skip)\s*:|\btest\.(?:todo|skip)\s*\(/g)||[]
        if(todoMatches.length){
          issues.push(`${ws} is marked complete but still has ${todoMatches.length} todo/skip test(s) in ${files.join(', ')}`)
        }
        const emptyTests=combined.match(/test\([^)]+,\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{\s*(?:(?:assert\.(?:ok|equal|strictEqual)\(\s*(true|\d+|'[^']*'|"[^"]*")\s*(?:,\s*\1\s*)?\)\s*;?\s*)|(?:return\s*;?\s*))?\}\s*\)/g)||[]
        if(emptyTests.length){
          issues.push(`${ws} has ${emptyTests.length} empty or trivial test body(ies) in ${files.join(', ')}`)
        }
      }
    }
    if(issues.length){
      record('workstream-todo-audit','FAIL',issues.join(' | '),'Implement real passing behavioral tests and remove todo/skip/empty stubs before marking a workstream complete.')
    }else{
      record('workstream-todo-audit','PASS',`All planned workstream test files present; completed=[${[...completedWorkstreams].join(', ')}] have 0 remaining todo/skip/empty tests.`)
    }
  }

  // 8. Behavioral test suite (runs node --test on all test/*.test.mjs unless --quick)
  if(!quick){
    const testFiles=listFiles(root,'test',n=>n.endsWith('.test.mjs')).map(f=>join(root,f))
    const r=spawnSync(process.execPath,['--test',...testFiles],{cwd:root,encoding:'utf8',maxBuffer:20*1024*1024})
    const combined=(r.stdout||'')+'\n'+(r.stderr||'')
    const summary=combined.trim().split('\n').filter(l=>/^ℹ\s+(tests|pass|fail|cancelled|skipped|todo)/i.test(l))
    const skippedCount=Number(combined.match(/^ℹ\s+skipped\s+(\d+)/m)?.[1]||0)
    if(r.status!==0||skippedCount>0){
      const failTail=combined.trim().split('\n').slice(-12).join(' | ')
      record('unit-test-suite','FAIL',summary.join(', ')||failTail,`Fix failing or skipped behavioral tests in test/*.test.mjs (skipped=${skippedCount}).`)
    }else{
      record('unit-test-suite','PASS',summary.join(', ')||`Passed ${testFiles.length} test files.`)
    }
  }else{
    record('unit-test-suite','SKIP','Skipped in --quick mode.')
  }

  // 9. Problems caused by earlier fixes (docs/regression-ledger.json). A staged bundle is a release, so open P0/P1 items block it.
  if(!quick){
    const r=spawnSync(process.execPath,['--no-warnings',join(root,'scripts/regression-check.mjs'),...(stagedDir?['--release']:[])],{cwd:root,encoding:'utf8',timeout:180000})
    const lines=(r.stdout||'').split('\n')
    const notable=lines.filter(l=>/^\[(?:FAIL|OPEN|WARN|NOTE)/.test(l)).join(' | ')
    const summary=lines.find(l=>l.startsWith('Regression summary'))||(r.stderr||'').trim().split('\n').at(-1)||'no output'
    record('regression-ledger',r.status===0?'PASS':'FAIL',summary+(notable?' | '+notable:''),'See AGENTS.md section 4.')
  }else{
    record('regression-ledger','SKIP','Skipped in --quick mode.')
  }

  return results
}

/**
 * Self-test: creates a scratch copy and deliberately introduces F19-class bypasses/breaks,
 * proving the gate FAILS on every mutation instead of turning green falsely.
 */
async function runSelfTest(){
  const base=mkdtempSync(join(tmpdir(),'agenthub-gate-selftest-'))
  const copyRepo=name=>{
    const dest=join(base,name)
    mkdirSync(dest,{recursive:true})
    for(const entry of readdirSync(DEFAULT_ROOT)){
      if(['.git','dist','.build','node_modules','sessions','generated_images'].includes(entry))continue
      // A leftover link whose target is gone is not part of the product and cannot be copied.
      if(!existsSync(join(DEFAULT_ROOT,entry)))continue
      cpSync(join(DEFAULT_ROOT,entry),join(dest,entry),{recursive:true})
    }
    return dest
  }
  const cases=[]
  try{
    // Mutation 1: Comment-only "fix" in hub.mjs while leaving a { todo } marker in a completed workstream test -> MUST FAIL workstream-todo-audit
    {
      const dir=copyRepo('m1-comment-bypass')
      const hubPath=join(dir,'hub.mjs')
      const testPath=join(dir,'test','resilience.test.mjs')
      writeFileSync(hubPath,readFileSync(hubPath,'utf8')+'\n// PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;\n')
      writeFileSync(testPath,readFileSync(testPath,'utf8')+'\ntest("fake-todo",{todo:"W1:F01"},()=>{})\n')
      const res=await runGate({root:dir,quick:true,completedWorkstreams:new Set(['W0','W1']),skipGitDiff:true})
      const caught=res.some(r=>r.id==='workstream-todo-audit'&&r.status==='FAIL')
      cases.push({name:'comment-only-w1-bypass-rejected',ok:caught,detail:caught?'Correctly rejected W1 with remaining todo tests despite fake SQLite comments.':'FAILED to catch comment-only bypass!'})
    }
    // Mutation 2: Drop dynamically imported visual.mjs from build.sh -> MUST FAIL packaging-parity
    {
      const dir=copyRepo('m2-dynamic-import-packaging')
      const shPath=join(dir,'build.sh')
      writeFileSync(shPath,readFileSync(shPath,'utf8').replace(/\bvisual\.mjs\b/g,''))
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='packaging-parity'&&r.status==='FAIL')
      cases.push({name:'dynamic-import-packaging-drop-rejected',ok:caught,detail:caught?'Correctly detected missing dynamically imported visual.mjs in build.sh.':'FAILED to catch missing dynamic import!'})
    }
    // Mutation 3: Break assertSafeForClaude runtime behavior -> MUST FAIL claude-isolation-behavior
    {
      const dir=copyRepo('m3-claude-gate-bypass')
      const relayPath=join(dir,'claude-relay.mjs')
      writeFileSync(relayPath,readFileSync(relayPath,'utf8').replace(/export function assertSafeForClaude\([^)]*\)\{/,'export function assertSafeForClaude(){return;'))
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='claude-isolation-behavior'&&r.status==='FAIL')
      cases.push({name:'claude-isolation-runtime-bypass-rejected',ok:caught,detail:caught?'Correctly caught broken assertSafeForClaude via runtime execution.':'FAILED to catch broken Claude gate!'})
    }
    // Mutation 4: Inject Han character into AGENTS.md -> MUST FAIL han-free-docs
    {
      const dir=copyRepo('m4-han-in-agents-md')
      const mdPath=join(dir,'AGENTS.md')
      writeFileSync(mdPath,readFileSync(mdPath,'utf8')+'\n\u4e2d\u6587\n')
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='han-free-docs'&&r.status==='FAIL')
      cases.push({name:'han-char-in-agents-md-rejected',ok:caught,detail:caught?'Correctly rejected Han characters in AGENTS.md.':'FAILED to catch Han characters in AGENTS.md!'})
    }
    // Mutation 5 (N3-4): Replace visual.mjs copy with an echo line in build.sh -> MUST FAIL packaging-parity
    {
      const dir=copyRepo('m5-echo-only-packaging')
      const shPath=join(dir,'build.sh')
      writeFileSync(shPath,readFileSync(shPath,'utf8').replace(/\bvisual\.mjs\b/g,'')+'\necho "visual.mjs"\n')
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='packaging-parity'&&r.status==='FAIL')
      cases.push({name:'echo-only-packaging-rejected',ok:caught,detail:caught?'Correctly rejected module mentioned only inside echo in build.sh.':'FAILED to catch echo-only packaging spoof!'})
    }
    // Mutation 6 (N3-4): Add backtick template dynamic import in server.mjs -> MUST FAIL packaging-parity
    {
      const dir=copyRepo('m6-template-dynamic-import')
      const srvPath=join(dir,'server.mjs')
      writeFileSync(srvPath,readFileSync(srvPath,'utf8')+'\nasync function _probe(x){ return import(`./${x}.mjs`) }\n')
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='packaging-parity'&&r.status==='FAIL')
      cases.push({name:'template-dynamic-import-rejected',ok:caught,detail:caught?'Correctly rejected template-literal dynamic import in packaging-parity.':'FAILED to catch template dynamic import!'})
    }
    // Mutation 7 (N3-4 + R3-1): Add trivial assert.equal(1, 1) test in completed workstream -> MUST FAIL workstream-todo-audit
    {
      const dir=copyRepo('m7-trivial-test-rejected')
      const testPath=join(dir,'test','access-matrix.test.mjs')
      writeFileSync(testPath,readFileSync(testPath,'utf8')+'\ntest("trivial", () => { assert.equal(1, 1) })\n')
      const res=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caught=res.some(r=>r.id==='workstream-todo-audit'&&r.status==='FAIL')
      cases.push({name:'trivial-assert-constant-test-rejected',ok:caught,detail:caught?'Correctly rejected trivial assert.equal(1, 1) test in completed workstream.':'FAILED to catch trivial test body!'})
    }
    // Mutation 8 (R3-1): Hide module inside `if false ... fi` or `:` no-op in build.sh AND verify --staged detects missing file
    {
      const dir=copyRepo('m8-dead-branch-and-staged')
      const shPath=join(dir,'build.sh')
      writeFileSync(shPath,readFileSync(shPath,'utf8').replace(/\bvisual\.mjs\b/g,'')+'\nif false; then\n  cp visual.mjs "$OUT"\nfi\n: visual.mjs\n')
      const resDead=await runGate({root:dir,quick:true,skipGitDiff:true})
      const caughtDead=resDead.some(r=>r.id==='packaging-parity'&&r.status==='FAIL')
      const staged=join(base,'m8-staged-missing')
      mkdirSync(join(staged,'public'),{recursive:true})
      const resStaged=await runGate({root:DEFAULT_ROOT,quick:true,stagedDir:staged,skipGitDiff:true})
      const caughtStaged=resStaged.some(r=>r.id==='packaging-parity'&&r.status==='FAIL')
      const ok=caughtDead&&caughtStaged
      cases.push({name:'dead-branch-and-staged-bundle-rejected',ok,detail:ok?'Correctly rejected dead-branch/no-op build.sh entries and incomplete --staged bundle.':'FAILED dead-branch or --staged check!'})
    }
  }finally{
    rmSync(base,{recursive:true,force:true})
  }
  let failed=0
  for(const c of cases){
    if(!c.ok)failed++
    console.log(`[${c.ok?'PASS':'FAIL'}] self-test/${c.name.padEnd(38)} ${c.detail}`)
  }
  console.log(`\nSelf-test summary: ${cases.length-failed} pass, ${failed} fail`)
  process.exit(failed>0?1:0)
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--self-test')){
    await runSelfTest()
  }else{
    const quick=process.argv.includes('--quick')
    const stagedIdx=process.argv.indexOf('--staged')
    const stagedDir=stagedIdx>=0&&process.argv[stagedIdx+1]?resolve(process.argv[stagedIdx+1]):''
    const results=await runGate({quick,stagedDir})
    let failed=0
    for(const item of results){
      if(item.status==='FAIL')failed++
      console.log(`[${item.status.padEnd(4)}] ${item.id.padEnd(28)} ${item.detail}`)
      if(item.status==='FAIL'&&item.fix)console.log(`       Fix: ${item.fix}`)
    }
    const passCount=results.filter(r=>r.status==='PASS').length
    const skipCount=results.filter(r=>r.status==='SKIP').length
    console.log(`\nGate summary: ${passCount} pass, ${failed} fail, ${skipCount} skip`)
    process.exit(failed>0?1:0)
  }
}
