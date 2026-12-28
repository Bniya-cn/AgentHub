import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,realpathSync,rmSync,existsSync,chmodSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {inspectWorkspace,resolvePnpmExecutable,createPnpmSandbox,resetPnpmSandboxWork,runVitestInSandbox,PreviewManager} from '../workspace.mjs'
import {resolveAutoPlugins,listPluginStatus} from '../plugins.mjs'
import {validateCandidateChanges,unifiedDiff,formatBatchDiffs} from '../autonomous.mjs'
import {diffLines} from '../public/diff.js'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function waitTask(getTask,ms=15000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const t=getTask()
    if(t&&!['queued','running'].includes(t.status))return t
    await sleep(25)
  }
  throw Error('等待任务超时')
}

function makeFakeVctRepo(root,{withDeps=true,withVitestFailure=false}={}){
  const dir=join(root,'vct-repo')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'packages','core','src'),{recursive:true})
  mkdirSync(join(dir,'packages','react-playground','src'),{recursive:true})
  mkdirSync(join(dir,'tests'),{recursive:true})
  writeFileSync(join(dir,'pnpm-workspace.yaml'),"packages:\n  - 'packages/*'\n  - 'fixtures/*'\n")
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'visual-code-tuner',
    private:true,
    scripts:{
      test:'vitest run',
      build:"pnpm -r --filter './packages/*' build",
      typecheck:'pnpm -r typecheck',
      'dev:react':'pnpm --filter @vct/react-playground dev',
      'dev:vue':'pnpm --filter @vct/vue-playground dev',
      'build:fixtures':"pnpm --filter './fixtures/*' build"
    }
  },null,2)+'\n')
  writeFileSync(join(dir,'vitest.config.ts'),"export default { test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'] } }\n")
  writeFileSync(join(dir,'tsconfig.json'),'{"compilerOptions":{"strict":true}}\n')
  writeFileSync(join(dir,'packages','core','package.json'),JSON.stringify({name:'@vct/core',type:'module',main:'./src/index.mjs'},null,2)+'\n')
  writeFileSync(join(dir,'packages','core','src','index.mjs'),"export const label = () => 'old-core'\n")
  writeFileSync(join(dir,'packages','core','src','core.test.ts'),"export const suite = 'core'\n")
  writeFileSync(join(dir,'packages','react-playground','package.json'),JSON.stringify({name:'@vct/react-playground',type:'module',dependencies:{'@vct/core':'workspace:*'}},null,2)+'\n')
  writeFileSync(join(dir,'packages','react-playground','src','app.mjs'),"import {label} from '@vct/core'\nexport const render = () => 'ui:' + label()\n")
  writeFileSync(join(dir,'tests','integration.test.ts'),"export const suite = 'integration'\n")

  if(withDeps){
    // Build a realistic pnpm virtual store layout with both external deps and workspace symlinks.
    const pnpmDep=join(dir,'node_modules','.pnpm','fake-dep@1.0.0','node_modules','fake-dep')
    const pnpmVitest=join(dir,'node_modules','.pnpm','vitest@3.0.0','node_modules','vitest')
    mkdirSync(pnpmDep,{recursive:true})
    mkdirSync(pnpmVitest,{recursive:true})
    mkdirSync(join(dir,'node_modules','@vct'),{recursive:true})
    mkdirSync(join(dir,'packages','react-playground','node_modules','@vct'),{recursive:true})
    writeFileSync(join(pnpmDep,'package.json'),'{"name":"fake-dep","type":"module","main":"index.mjs"}\n')
    writeFileSync(join(pnpmDep,'index.mjs'),"export const depTag = 'external-ok'\n")
    writeFileSync(join(pnpmVitest,'package.json'),'{"name":"vitest","type":"module","bin":{"vitest":"./vitest.mjs"}}\n')
    // Fake local vitest entrypoint that imports @vct/react-playground from cwd (verifying sandbox isolation) and writes Vitest JSON output.
    writeFileSync(join(pnpmVitest,'vitest.mjs'),`
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const args=process.argv.slice(2)
if(process.env.pnpm_config_verify_deps_before_run!=='false'||process.env.pnpm_config_offline!=='true'){
  console.error('missing pnpm12 no-install offline env');process.exit(2)
}
const outArg=args.find(a=>a.startsWith('--outputFile='))
const outFile=outArg?outArg.slice('--outputFile='.length):''
const cwd=process.cwd()
const appUrl=pathToFileURL(join(cwd,'packages','react-playground','src','app.mjs')).href
const mod=await import(appUrl)
const val=mod.render()
const zeroMode=readFileSync(join(cwd,'packages','core','src','index.mjs'),'utf8').includes('ZERO_CASES')
const fileLoadErrMode=readFileSync(join(cwd,'packages','core','src','index.mjs'),'utf8').includes('SUITE_LOAD_ERROR')
const ok=${withVitestFailure?'false':"val==='ui:new-core'"}
let report
if(zeroMode){
  report={numTotalTestSuites:0,numTotalTests:0,numPassedTests:0,numFailedTests:0,numPendingTests:0,success:true,testResults:[]}
}else if(fileLoadErrMode){
  for(let i=0;i<300;i++)console.log('PASS passing test line '+i+' '+('p'.repeat(50)))
  report={
    numTotalTestSuites:15,numPassedTestSuites:14,numFailedTestSuites:1,
    numTotalTests:34,numPassedTests:34,numFailedTests:0,numPendingTests:0,success:false,
    testResults:[
      {name:join(cwd,'packages','core','src','core.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'packages','core','src','a.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'packages','core','src','b.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'packages','core','src','c.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'packages','core','src','d.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'tests','integration.test.ts'),status:'passed',message:'',assertionResults:[]},
      {name:join(cwd,'tests','broken-load.test.ts'),status:'failed',message:'SyntaxError: Unexpected token in broken-load.test.ts',assertionResults:[]}
    ]
  }
}else{
  report={numTotalTestSuites:5,numTotalTests:2,numPassedTests:ok?2:1,numFailedTests:ok?0:1,numPendingTests:0,success:ok,testResults:[{name:join(cwd,'packages','core','src','core.test.ts'),status:ok?'passed':'failed',message:ok?'':'Expected ui:new-core but received '+val},{name:join(cwd,'tests','integration.test.ts'),status:'passed',message:''}]}
}
if(outFile)writeFileSync(outFile,JSON.stringify(report))
if(fileLoadErrMode||!ok){console.error('FAIL Expected ui:new-core, received '+val);process.exit(1)}
console.log('PASS 2 tests ('+val+')')
`)
    const dirType=process.platform==='win32'?'junction':'dir'
    symlinkSync(pnpmVitest,join(dir,'node_modules','vitest'),dirType)
    symlinkSync(pnpmDep,join(dir,'node_modules','fake-dep'),dirType)
    symlinkSync(join(dir,'packages','core'),join(dir,'node_modules','@vct','core'),dirType)
    symlinkSync(join(dir,'packages','core'),join(dir,'packages','react-playground','node_modules','@vct','core'),dirType)
    symlinkSync(pnpmDep,join(dir,'packages','react-playground','node_modules','fake-dep'),dirType)
    writeFileSync(join(dir,'node_modules','.modules.yaml'),'layoutVersion: 5\n')
    // Simulate pnpm 12 task/workspace state paths that must NOT be linked into candidate sandboxes.
    mkdirSync(join(dir,'node_modules','.pnpm-task-run-state-v1'),{recursive:true})
    writeFileSync(join(dir,'node_modules','.pnpm-task-run-state-v1','state.json'),'{"ok":true}\n')
    writeFileSync(join(dir,'node_modules','.pnpm-workspace-state-v1.json'),'{"lastValidated":1}\n')
  }
  return dir
}

test('pnpm 工作区识别、依赖复用且工作区包指向副本、缺失依赖清晰提示',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-vct-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=makeFakeVctRepo(root,{withDeps:true})
  const info=inspectWorkspace(repo)
  assert.equal(info.kind,'pnpm-workspace')
  assert.equal(info.vitestReady,true)
  assert.equal(info.scripts.test,'vitest run')
  assert.equal(info.scripts.build,"pnpm -r --filter './packages/*' build")
  assert.equal(info.scripts.typecheck,'pnpm -r typecheck')
  assert.equal(info.previews.includes('react'),true)
  assert.equal(info.previews.includes('vue'),true)
  assert.ok(info.vitestFiles.includes('packages/core/src/core.test.ts'))
  assert.ok(info.vitestFiles.includes('tests/integration.test.ts'))

  // Missing node_modules must produce an explicit non-installing hint.
  const noDepsRoot=mkdtempSync(join(tmpdir(),'hub-vct-nodeps-'))
  t.after(()=>rmSync(noDepsRoot,{recursive:true,force:true}))
  const noDepsRepo=makeFakeVctRepo(noDepsRoot,{withDeps:false})
  const missingInfo=inspectWorkspace(noDepsRepo)
  assert.equal(missingInfo.vitestReady,false)
  assert.match(missingInfo.issues.join(' '),/node_modules|vitest|pnpm install/)

  // Sandbox must rewrite @vct/core workspace symlink to sandbox workDir, keep external fake-dep reusable, and skip pnpm 12 state dirs.
  const sb=createPnpmSandbox(repo,join(root,'sb'))
  assert.equal(existsSync(join(sb.workDir,'node_modules','.pnpm-task-run-state-v1')),false)
  assert.equal(existsSync(join(sb.workDir,'node_modules','.pnpm-workspace-state-v1.json')),false)
  const linkedCore=realpathSync(join(sb.workDir,'packages','react-playground','node_modules','@vct','core'))
  assert.equal(linkedCore,realpathSync(join(sb.workDir,'packages','core')))
  assert.notEqual(linkedCore,realpathSync(join(repo,'packages','core')))
  const linkedDep=realpathSync(join(sb.workDir,'packages','react-playground','node_modules','fake-dep'))
  assert.equal(linkedDep,realpathSync(join(repo,'node_modules','.pnpm','fake-dep@1.0.0','node_modules','fake-dep')))

  // Non-Windows Homebrew pnpm shim without shebang must resolve to installed native @pnpm/exe.<platform>-<arch>/pnpm binary.
  if(process.platform!=='win32'){
    const brewBin=join(root,'brew','bin')
    const pnpmPkg=join(root,'brew','lib','node_modules','pnpm')
    const nativeDir=join(pnpmPkg,'node_modules','@pnpm','exe.'+process.platform+'-'+process.arch)
    mkdirSync(brewBin,{recursive:true});mkdirSync(nativeDir,{recursive:true})
    writeFileSync(join(pnpmPkg,'pnpm'),'// official shim without shebang\n')
    const nativeBin=join(nativeDir,'pnpm')
    writeFileSync(nativeBin,'#!/bin/sh\necho ok\n')
    chmodSync(nativeBin,0o755)
    const symlinkShim=join(brewBin,'pnpm')
    symlinkSync(join(pnpmPkg,'pnpm'),symlinkShim)
    assert.equal(resolvePnpmExecutable(symlinkShim),realpathSync(nativeBin))
  }

  // Modifying candidate core in sandbox makes Vitest import the modified copy without altering source repo.
  const beforeRun=await runVitestInSandbox({...sb,repoDir:repo,timeoutMs:15000})
  assert.equal(beforeRun.ok,false)
  assert.match(beforeRun.output,/ui:old-core/)
  writeFileSync(join(sb.workDir,'packages','core','src','index.mjs'),"export const label = () => 'new-core'\n")
  const afterRun=await runVitestInSandbox({...sb,repoDir:repo,timeoutMs:15000})
  assert.equal(afterRun.ok,true,afterRun.summary+'\n'+afterRun.output)
  assert.equal(afterRun.pass,2)
  assert.equal(readFileSync(join(repo,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'old-core'\n")

  // Vitest file-level load failure with 7 files (15 describe suites) and 34 passing tests must report file counts from testResults (6 / 7 files, NOT 15 files) and put failure reason first.
  writeFileSync(join(sb.workDir,'packages','core','src','index.mjs'),"export const label = () => 'SUITE_LOAD_ERROR'\n")
  const loadErrRun=await runVitestInSandbox({...sb,repoDir:repo,timeoutMs:15000})
  assert.equal(loadErrRun.ok,false)
  assert.equal(loadErrRun.totalFiles,7)
  assert.equal(loadErrRun.passedFiles,6)
  assert.equal(loadErrRun.failedFileCount,1)
  assert.equal(loadErrRun.totalSuites,15)
  assert.match(loadErrRun.summary,/1 个测试文件加载或执行失败/)
  assert.match(loadErrRun.summary,/6 \/ 7 个文件/)
  assert.ok(!/15 个文件/.test(loadErrRun.summary))
  assert.ok(!/失败 0/.test(loadErrRun.summary))
  assert.ok(loadErrRun.output.startsWith('[失败原因]'))
  assert.ok(loadErrRun.output.slice(0,400).includes('SyntaxError: Unexpected token in broken-load.test.ts'))

  // Zero-case Vitest output (even with non-zero exit code) must report missing test cases clearly.
  writeFileSync(join(sb.workDir,'packages','core','src','index.mjs'),"export const label = () => 'ZERO_CASES'\n")
  const zeroRun=await runVitestInSandbox({...sb,repoDir:repo,timeoutMs:15000})
  assert.equal(zeroRun.ok,false)
  assert.match(zeroRun.summary,/测试用例/)

  // Resetting sandbox workDir restores the frozen initial snapshot cleanly.
  resetPnpmSandboxWork(sb)
  assert.equal(readFileSync(join(sb.workDir,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'old-core'\n")
})

test('大 TS 文件小范围精确文本替换、禁止改写配置依赖脚本测试、Vitest 失败返工与整批写回撤回',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-vct-e2e-'))
  const repo=makeFakeVctRepo(root,{withDeps:true})
  // Create a large (>80 KiB) TypeScript file to test targeted edits without full-file rewrite.
  const largeHeader='// Large TS fixture\n'+('export const pad = "'+('x'.repeat(100))+'";\n').repeat(700)
  const largeBefore=largeHeader+'export function getPanelTitle(): string {\n  return "Old Title"\n}\n'
  const largeAfter=largeHeader+'export function getPanelTitle(): string {\n  return "New Title"\n}\n'
  assert.ok(Buffer.byteLength(largeBefore,'utf8')>80000,'bigPanel.ts fixture must exceed 80 KiB')
  writeFileSync(join(repo,'packages','core','src','bigPanel.ts'),largeBefore)

  // Validate exact edits reject missing or ambiguous snippets, and succeed on unique match.
  const sbCheck=createPnpmSandbox(repo,join(root,'sb-check'))
  assert.throws(()=>validateCandidateChanges(sbCheck.workDir,[{path:'packages/core/src/bigPanel.ts',edits:[{find:'NOT_FOUND',replace:'x'}]}],new Set(),{pnpmMode:true}),/未找到/)
  assert.throws(()=>validateCandidateChanges(sbCheck.workDir,[{path:'packages/core/src/bigPanel.ts',edits:[{find:'export const pad',replace:'x'}]}],new Set(),{pnpmMode:true}),/多处/)
  // Block tampering with package.json, vitest.config.ts, tsconfig.json, and test files in pnpm mode.
  for(const forbidden of ['package.json','packages/core/package.json','vitest.config.ts','tsconfig.json','packages/core/src/core.test.ts']){
    assert.throws(()=>validateCandidateChanges(sbCheck.workDir,[{path:forbidden,content:'{}'}],new Set(),{pnpmMode:true}),/禁止修改|受保护|普通源文件/)
  }

  let attempts=0,sawFailLog=false
  const hub=new Hub(root,async o=>{
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'定位到 core/index.mjs 与 bigPanel.ts',data:{answer:'定位到 core/index.mjs 与 bigPanel.ts',read:['packages/core/src/index.mjs',{path:'packages/core/src/bigPanel.ts',startLine:700,endLine:710}],more:false}}
    }
    if(o.agent==='cursor'){
      assert.ok(o.prompt.includes('New Title'))
      assert.ok(o.prompt.includes('通过 2 / 2'))
      return {answer:'Vitest 通过且改动精准',data:{answer:'Vitest 通过且改动精准',verdict:'approve'}}
    }
    attempts++
    if(attempts===1){
      return {answer:'首次误改',data:{answer:'首次误改',changes:[{path:'packages/core/src/index.mjs',content:"export const label = () => 'wrong-core'\n"}]}}
    }
    sawFailLog=o.prompt.includes('ui:wrong-core')&&o.prompt.includes('上一版实际候选差异')
    return {
      answer:'修正 core 并精确替换 bigPanel.ts',
      data:{
        answer:'修正 core 并精确替换 bigPanel.ts',
        changes:[
          {path:'packages/core/src/index.mjs',content:"export const label = () => 'new-core'\n"},
          {path:'packages/core/src/bigPanel.ts',edits:[{find:'return "Old Title"',replace:'return "New Title"'}]}
        ]
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  hub.link(id,repo)
  const tid=hub.submit(id,{
    key:'vct-run',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'更新 core label 为 new-core 并将 bigPanel.ts 的标题改为 New Title',
    confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval')
  assert.equal(ready.autonomous.revisions,1)
  assert.equal(sawFailLog,true)
  assert.equal(ready.autonomous.lastTest.ok,true)
  assert.equal(ready.autonomous.lastTest.runner,'pnpm-vitest')
  // Source files remain untouched before explicit approval.
  assert.equal(readFileSync(join(repo,'packages','core','src','bigPanel.ts'),'utf8'),largeBefore)
  hub.decide(id,tid,'approve')
  assert.equal(readFileSync(join(repo,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'new-core'\n")
  assert.equal(readFileSync(join(repo,'packages','core','src','bigPanel.ts'),'utf8'),largeAfter)
  hub.undo(id,tid)
  assert.equal(readFileSync(join(repo,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'old-core'\n")
  assert.equal(readFileSync(join(repo,'packages','core','src','bigPanel.ts'),'utf8'),largeBefore)
})

test('本地开发预览先在副本构建再监听 127.0.0.1、构建失败不启动、异常不崩溃且校验项目任务一致',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-preview-'))
  const repo=makeFakeVctRepo(root,{withDeps:true})
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  // Local test script mimicking a Vite dev server that reads rebuilt dist/ inside the candidate sandbox.
  const serverScript=join(root,'mock-dev.mjs')
  writeFileSync(serverScript,`
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const port=Number(process.env.PREVIEW_PORT)
if(process.env.pnpm_config_verify_deps_before_run!=='false'||process.env.pnpm_config_offline!=='true'){
  console.error('missing pnpm12 no-install offline env');process.exit(2)
}
if(process.env.AGENTHUB_VCT_PARENT_ORIGIN!=='http://127.0.0.1:51238')throw Error('Missing trusted parent origin')
const builtVal=readFileSync(join(process.cwd(),'packages','core','dist','built.txt'),'utf8')
const s=createServer((req,res)=>{res.end(builtVal)})
s.listen(port,'127.0.0.1',()=>{console.log('Local:   http://127.0.0.1:'+port+'/')})
process.on('SIGTERM',()=>{s.close();process.exit(0)})
`)
  const events=[]
  const pm=new PreviewManager(root,{
    buildRunner:async({workDir})=>{
      events.push('build')
      const src=readFileSync(join(workDir,'packages','core','src','index.mjs'),'utf8')
      mkdirSync(join(workDir,'packages','core','dist'),{recursive:true})
      writeFileSync(join(workDir,'packages','core','dist','built.txt'),'dist:'+src.trim())
      return {ok:true,durationMs:12,summary:'工作区 Build 通过',output:'built ok'}
    },
    spawnSpec:({port})=>{events.push('spawn');return {file:process.execPath,args:[serverScript],env:{PREVIEW_PORT:String(port)}}},
    timeoutMs:5000
  })
  t.after(()=>pm.stopAll())
  const info=await pm.start({
    projectId:'p1',repoDir:repo,target:'react',parentOrigin:'http://127.0.0.1:51238',
    changes:[{path:'packages/core/src/index.mjs',after:"export const label = () => 'candidate-core'\n"}]
  })
  assert.deepEqual(events,['build','spawn'])
  assert.equal(info.status,'running')
  assert.equal(info.built,true)
  assert.match(info.url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  // Source repository dist/ must remain untouched by candidate preview build.
  assert.equal(existsSync(join(repo,'packages','core','dist','built.txt')),false)
  const stopped=pm.stop('p1')
  assert.equal(stopped.status,'stopped')
  assert.equal(pm.status('p1')?.status,'stopped')

  // Build failure must prevent dev server launch and surface clear failure feedback.
  let spawnedOnFail=false
  const pmFail=new PreviewManager(root,{
    buildRunner:async()=>({ok:false,durationMs:8,summary:'工作区 Build 未通过（退出码 1）',output:'TS2322 type error'}),
    spawnSpec:()=>{spawnedOnFail=true;return {file:process.execPath,args:[serverScript]}},
    timeoutMs:5000
  })
  const failedInfo=await pmFail.start({projectId:'p2',repoDir:repo,target:'react'})
  assert.equal(spawnedOnFail,false)
  assert.equal(failedInfo.status,'failed')
  assert.match(failedInfo.error,/预览前工作区构建失败/)

  // Sync spawn error (e.g. ENOEXEC on non-shebang executable) must return failed status cleanly without crashing.
  const badBin=join(root,'non-exec-shim')
  writeFileSync(badBin,'plain text without shebang\n')
  if(process.platform!=='win32')chmodSync(badBin,0o755)
  const pmBad=new PreviewManager(root,{
    spawnSpec:()=>({file:badBin,args:[]}),
    timeoutMs:3000
  })
  const badInfo=await pmBad.start({projectId:'p3',repoDir:repo,target:'react'})
  assert.equal(badInfo.status,'failed')
  assert.match(badInfo.error,/失败/)

  // Hub.startPreview must reject mismatched or unknown task IDs for the project.
  const hub=new Hub(join(root,'hub-data'),async()=>({answer:'ok'}))
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  hub.link(pid,repo)
  await assert.rejects(()=>hub.startPreview(pid,{target:'react',task:'non-existent-task',confirm:true}),/找不到当前项目下的目标任务/)
})

test('项目级开发者与 Vibe 模式持久化并真实影响模型请求，有限白名单自动插件精准匹配且普通问候不强塞',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-vibe-plugins-'))
  const skills=join(root,'skills')
  const install=(name,body)=>{mkdirSync(join(skills,name),{recursive:true});writeFileSync(join(skills,name,'SKILL.md'),body)}
  install('codex-frontend-ui','---\nname: codex-frontend-ui\n---\n保持清晰视觉层级、按钮预览反馈与窄屏适配。\n')
  install('codex-page-testing','---\nname: codex-page-testing\n---\n执行真实页面测试与回归检查。\n')
  install('codex-debug','---\nname: codex-debug\n---\n先定位首个报错点并最小修复。\n')
  install('codex-product-discovery','---\nname: codex-product-discovery\n---\n从用户目标、首页信息层级和体验痛点分析改进方向。\n')
  install('codex-product-launch-video','SHOULD_NEVER_LOAD_VIDEO_SKILL\n')
  install('codex-unlisted-outbound','SHOULD_NEVER_LOAD_UNAUTHORIZED_SKILL\n')
  install('codex-unlisted-secret','SHOULD_NOT_LOAD_SECRET_GUIDE\n')

  const calls=[]
  let hub=new Hub(root,async o=>{calls.push(o);return {answer:'已收到',session:crypto.randomUUID()}},{skills,grokReady:true})
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id

  // Defaults: developer mode and autoPlugins enabled.
  assert.equal(hub.get(id).userMode,'developer')
  assert.equal(hub.get(id).autoPlugins,true)

  // Switch to Vibe mode and verify persistence across restart.
  hub.updateSettings(id,{userMode:'vibe'})
  hub.close()
  hub=new Hub(root,async o=>{calls.push(o);return {answer:'已收到',session:crypto.randomUUID()}},{skills,grokReady:true})
  assert.equal(hub.get(id).userMode,'vibe')
  assert.equal(hub.get(id).autoPlugins,true)

  // Verify the 4 real acceptance prompts match exact private skills and never pull in video/unlisted/unrelated skills.
  const proj=hub.project(id)
  const mFrontend=resolveAutoPlugins({project:proj,text:'调整页面标题的视觉样式，给按钮加上预览反馈',mode:'team',userMode:'vibe',manualRefs:[],root,skills})
  assert.deepEqual(mFrontend.injectedRefs.map(r=>r.name),['codex-frontend-ui'])

  const mTest=resolveAutoPlugins({project:proj,text:'帮我做一轮页面测试和回归',mode:'team',userMode:'vibe',manualRefs:[],root,skills})
  assert.deepEqual(mTest.injectedRefs.map(r=>r.name),['codex-page-testing'])

  const mDebug=resolveAutoPlugins({project:proj,text:'调试并修复构建报错',mode:'autonomous',userMode:'developer',manualRefs:[],root,skills})
  assert.deepEqual(mDebug.injectedRefs.map(r=>r.name),['codex-debug'])

  const mProduct=resolveAutoPlugins({project:proj,text:'从产品体验角度说说首页能改什么',mode:'team',userMode:'vibe',manualRefs:[],root,skills})
  assert.deepEqual(mProduct.injectedRefs.map(r=>r.name),['codex-product-discovery'])

  // Plain greetings must NOT force-inject any skills even in Vibe mode.
  const mHello=resolveAutoPlugins({project:proj,text:'你好',mode:'chat',userMode:'vibe',manualRefs:[],root,skills})
  assert.equal(mHello.injectedRefs.length,0)

  // Real Hub submit injects Vibe prompt and exact matched frontend skill without video/secret skills.
  const t1=hub.submit(id,{key:'vibe-fe',room:'group',mode:'chat',lead:'codex',text:'调整页面标题的视觉样式，给按钮加上预览反馈'})
  await waitTask(()=>hub.get(id).tasks.find(x=>x.id===t1))
  const task1=hub.get(id).tasks.find(x=>x.id===t1)
  assert.match(calls[0].prompt,/Vibe 爱好者/)
  assert.match(calls[0].prompt,/保持清晰视觉层级/)
  assert.ok(!calls[0].prompt.includes('SHOULD_NEVER_LOAD_VIDEO_SKILL'))
  assert.ok(!calls[0].prompt.includes('SHOULD_NEVER_LOAD_UNAUTHORIZED_SKILL'))
  assert.ok(!calls[0].prompt.includes('SHOULD_NOT_LOAD_SECRET_GUIDE'))
  assert.equal(task1.plugins.enabled,true)
  assert.deepEqual(task1.plugins.skills.map(s=>s.name),['codex-frontend-ui'])

  // Manual ref takes priority and suppresses duplicate auto skill for the same intent.
  const manualSkill=resolveAutoPlugins({
    project:hub.project(id),text:'调整页面标题的视觉样式，给按钮加上预览反馈',mode:'chat',userMode:'vibe',
    manualRefs:[{kind:'skill',name:'codex-frontend-ui',body:'manual-copy'}],root,skills
  })
  assert.equal(manualSkill.injectedRefs.length,0)
  assert.deepEqual(manualSkill.summary.skills.map(s=>({name:s.name,source:s.source})),[{name:'codex-frontend-ui',source:'manual'}])

  // Disable autoPlugins and switch back to developer mode: neither Vibe prompt nor auto skills apply.
  hub.updateSettings(id,{userMode:'developer',autoPlugins:false})
  const t2=hub.submit(id,{key:'dev-off',room:'group',mode:'chat',lead:'codex',text:'调整页面标题的视觉样式，给按钮加上预览反馈'})
  await waitTask(()=>hub.get(id).tasks.find(x=>x.id===t2))
  const task2=hub.get(id).tasks.find(x=>x.id===t2)
  assert.ok(!calls[1].prompt.includes('Vibe 爱好者'))
  assert.ok(!calls[1].prompt.includes('保持清晰视觉层级'))
  assert.equal(task2.plugins.enabled,false)
  assert.equal(task2.plugins.skills.length,0)

  // Plugin status lists only finite whitelisted skills and marks outbound external plugins as manual/restricted.
  const pStatus=listPluginStatus(hub.project(id),{root,skills,grokReady:true})
  assert.ok(pStatus.availableSkills.includes('codex-frontend-ui'))
  assert.equal(pStatus.availableSkills.includes('codex-unlisted-outbound'),false)
  assert.equal(pStatus.availableSkills.includes('codex-unlisted-secret'),false)
  assert.ok(pStatus.tools.some(x=>x.id==='node-test'&&x.status==='ready'))
  assert.ok(pStatus.tools.some(x=>x.id==='external-grok'&&x.status==='restricted'))
})

test('Vibe 简短引导提示、多文件自主开发返工保留上轮未写回候选与目标，并阻断跨项目和跨工程恢复',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-vibe-rework-'))
  const repo1=makeFakeVctRepo(join(root,'r1'),{withDeps:true})
  const repo2=makeFakeVctRepo(join(root,'r2'),{withDeps:true})
  const recorded=[]
  let round=0
  const hub=new Hub(join(root,'data'),async o=>{
    recorded.push(o)
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'正在查看首页核心文案配置。',data:{answer:'正在查看首页核心文案配置。',read:['packages/core/src/index.mjs'],more:false}}
    }
    if(o.agent==='cursor'){
      return {answer:'体验更直观，可以点预览核对后生效。',data:{answer:'体验更直观，可以点预览核对后生效。',verdict:'approve'}}
    }
    round++
    if(round===1){
      return {
        answer:'已更新首页核心文案并补上副标题，点上方构建并预览 React 即可查看效果。',
        data:{
          answer:'已更新首页核心文案并补上副标题，点上方构建并预览 React 即可查看效果。',
          changes:[
            {path:'packages/core/src/index.mjs',content:"export const label = () => 'new-core'\n"},
            {path:'packages/core/src/tagline.mjs',content:"export const tagline = 'v1-tag'\n"}
          ]
        }
      }
    }
    if(round===2){
      return {
        answer:'已在上一版基础上把副标题调整为新版，保留核心更新，点预览即可查看。',
        data:{
          answer:'已在上一版基础上把副标题调整为新版，保留核心更新，点预览即可查看。',
          changes:[
            {path:'packages/core/src/index.mjs',content:"export const label = () => 'new-core'\n"},
            {path:'packages/core/src/tagline.mjs',content:"export const tagline = 'v2-tag'\n"}
          ]
        }
      }
    }
    return {
      answer:'已更新当前工程核心文案。',
      data:{
        answer:'已更新当前工程核心文案。',
        changes:[{path:'packages/core/src/index.mjs',content:"export const label = () => 'new-core'\n"}]
      }
    }
  })
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})

  const id=hub.list()[0].id
  hub.updateSettings(id,{userMode:'vibe'})
  hub.link(id,repo1)

  // Round 1: autonomous task reaches approval with 2 candidate files (not yet written to repo1).
  const t1=hub.submit(id,{
    key:'rework-r1',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'给首页加上新核心标签和副标题',
    confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  })
  const ready1=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===t1))
  assert.equal(ready1.status,'approval')
  assert.equal(existsSync(join(repo1,'packages','core','src','tagline.mjs')),false)

  // Verify strengthened Vibe prompt constraints are present in explore, implement, and review prompts.
  const r1Explore=recorded.find(c=>c.prompt.includes('【阶段：探索】'))
  const r1Impl=recorded.find(c=>c.prompt.includes('【阶段：实现】'))
  const r1Review=recorded.find(c=>c.prompt.includes('【阶段：复核】'))
  assert.match(r1Explore.prompt,/1 句/)
  assert.match(r1Impl.prompt,/最多 3 句/)
  assert.match(r1Impl.prompt,/构建并预览 React/)
  assert.match(r1Impl.prompt,/不要把命令行/)
  assert.match(r1Review.prompt,/用户体验的影响与建议/)

  // Rework must require fresh confirmation (cannot carry over confirmation silently).
  assert.throws(()=>hub.submit(id,{
    key:'rework-unconfirmed',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    parent:t1,text:'请根据上一版修订：把副标题改成 v2-tag',confirmTest:false,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  }),/请先确认/)

  // Round 2 rework: carries original goal and multi-file unwritten candidate diffs/contents to both developer and reviewer.
  const beforeR2=recorded.length
  const t2=hub.submit(id,{
    key:'rework-r2',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    parent:t1,text:'请根据上一版修订：把副标题改成 v2-tag',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  })
  const ready2=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===t2))
  assert.equal(hub.get(id).tasks.find(x=>x.id===t1).status,'returned')
  assert.equal(ready2.status,'approval')
  const r2Calls=recorded.slice(beforeR2)
  const r2Dev=r2Calls.find(c=>c.prompt.includes('【阶段：实现】'))
  const r2Rev=r2Calls.find(c=>c.prompt.includes('【阶段：复核】'))
  assert.ok(r2Dev.prompt.includes('给首页加上新核心标签和副标题'))
  assert.ok(r2Dev.prompt.includes('packages/core/src/tagline.mjs'))
  assert.ok(r2Dev.prompt.includes('v1-tag'))
  assert.ok(r2Dev.prompt.includes('完整 changes'))
  assert.ok(r2Rev.prompt.includes('给首页加上新核心标签和副标题'))
  assert.ok(r2Rev.prompt.includes('v1-tag'))
  assert.ok(r2Rev.prompt.includes('保留了上一轮仍需保留的改动'))

  // Approving round 2 writes the complete revised multi-file set; undo restores repo1 cleanly.
  hub.decide(id,t2,'approve')
  assert.equal(readFileSync(join(repo1,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'new-core'\n")
  assert.equal(readFileSync(join(repo1,'packages','core','src','tagline.mjs'),'utf8'),"export const tagline = 'v2-tag'\n")
  hub.undo(id,t2)
  assert.equal(readFileSync(join(repo1,'packages','core','src','index.mjs'),'utf8'),"export const label = () => 'old-core'\n")
  assert.equal(existsSync(join(repo1,'packages','core','src','tagline.mjs')),false)

  // Cross-project rework parent must be rejected.
  const id2=hub.create('第二个项目')
  hub.link(id2,repo2)
  assert.throws(()=>hub.submit(id2,{
    key:'cross-proj',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    parent:t1,text:'跨项目尝试恢复',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  }),/找不到可交接的任务/)

  // Cross-workspace rework within the same project must NOT restore old repo1 candidate diffs/files into repo2.
  hub.link(id,repo2)
  const beforeR3=recorded.length
  const t3=hub.submit(id,{
    key:'cross-ws',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    parent:t1,text:'在新工程中只更新核心标签',confirmTest:true,
    testSuite:{runner:'pnpm-vitest',files:[],checks:{build:false,typecheck:false}}
  })
  await waitTask(()=>hub.get(id).tasks.find(x=>x.id===t3))
  const r3Calls=recorded.slice(beforeR3)
  assert.ok(r3Calls.every(c=>!c.prompt.includes('v1-tag')&&!c.prompt.includes('tagline.mjs')))
})

test('千行大文件分散小改动精确 diff（不误删未改行）、重复行 Myers 兜底与多文件预算显式省略提示',()=>{
  // Reproduce 1100-line (~43 KiB) packages/overlay/src/index.ts with dispersed insertions at lines 164 and 825.
  const baseLines=Array.from({length:1100},(_,i)=>`const line_${i+1} = "overlay_statement_${String(i+1).padStart(4,'0')}_padding_text";`)
  const nextLines=[...baseLines]
  nextLines.splice(824,0,'// BUTTON_EVENT_HOOK_825: button.addEventListener("click", handlePreview)')
  nextLines.splice(163,0,'// BUTTON_TEMPLATE_164: <button class="vct-preview-btn">Preview</button>')
  const before=baseLines.join('\n')
  const after=nextLines.join('\n')
  assert.ok(Buffer.byteLength(before,'utf8')>40000)

  const ops=diffLines(before,after)
  const adds=ops.filter(o=>o.type==='add')
  const dels=ops.filter(o=>o.type==='del')
  assert.equal(adds.length,2)
  assert.equal(dels.length,0)

  const diff=unifiedDiff(before,after,'packages/overlay/src/index.ts')
  assert.ok(diff.length<2500,'dispersed 2-line diff should stay compact, got '+diff.length)
  assert.ok(diff.includes('BUTTON_TEMPLATE_164'))
  assert.ok(diff.includes('BUTTON_EVENT_HOOK_825'))
  assert.match(diff,/@@ -161,/)
  assert.match(diff,/@@ -822,/)

  // Repetitive 1100-line file (no unique common lines) with 2 dispersed edits must still produce exact minimal diff via Myers fallback.
  const repBase=Array.from({length:1100},()=>'const repeated = "same_line_payload_for_myers_fallback";')
  const repNext=[...repBase]
  repNext.splice(950,0,'// TAIL_EDIT_951')
  repNext.splice(120,0,'// HEAD_EDIT_121')
  const repOps=diffLines(repBase.join('\n'),repNext.join('\n'))
  assert.equal(repOps.filter(o=>o.type==='add').length,2)
  assert.equal(repOps.filter(o=>o.type==='del').length,0)
  const repDiff=unifiedDiff(repBase.join('\n'),repNext.join('\n'),'packages/overlay/src/repeated.ts')
  assert.ok(repDiff.length<2500)
  assert.ok(repDiff.includes('HEAD_EDIT_121'))
  assert.ok(repDiff.includes('TAIL_EDIT_951'))

  // Multi-file formatBatchDiffs allocates fair per-file budgets, keeps small files intact, and marks omitted middles explicitly.
  const hugeNew=Array.from({length:400},(_,i)=>`export const row${i} = "${i===0?'FIRST_MARKER':i===399?'LAST_MARKER':'payload_'+i+'_'+'z'.repeat(40)}";`).join('\n')
  const batch=formatBatchDiffs([
    {path:'packages/overlay/src/hugeNew.ts',before:null,after:hugeNew},
    {path:'packages/core/src/small.ts',before:'export const x = 1\n',after:'export const x = 2\n'}
  ],{maxTotal:5000})
  assert.ok(batch.length<=5500)
  assert.ok(batch.includes('FIRST_MARKER'))
  assert.ok(batch.includes('LAST_MARKER'))
  assert.ok(batch.includes('已省略'))
  assert.ok(batch.includes('packages/core/src/small.ts'))
  assert.ok(batch.includes('+export const x = 2'))
})
