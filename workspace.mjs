import {join,resolve,relative,dirname,sep} from 'node:path'
import {homedir} from 'node:os'
import {createHash,randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createServer,createConnection} from 'node:net'
import {mkdirSync,readdirSync,readFileSync,writeFileSync,lstatSync,statSync,realpathSync,symlinkSync,rmSync,copyFileSync,accessSync,constants as fsConstants} from 'node:fs'
import {executable,windows,windowsCommand} from './platform.mjs'
import {stopProcess,scheduleForceSettle} from './process.mjs'
import {folder,isGitMarker,safePath,relativeFile} from './refs.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const vitestFilePattern=/^(?:packages\/.+\.test\.[cm]?[jt]sx?|tests\/.+\.test\.[cm]?[jt]sx?|[^/]+\.test\.[cm]?[jt]sx?)$/i
const skipCopyDirs=new Set(['.git','node_modules','.turbo','.cache','coverage','.next','.nuxt','__pycache__'])
const filterPkgRe=/^@?[a-z0-9._/-]+$/i

function readJsonSafe(file){
  try{return JSON.parse(readFileSync(file,'utf8'))}catch{return null}
}

export function resolvePnpmExecutable(rawPath,{platform=process.platform,arch=process.arch}={}){
  if(!rawPath)return ''
  if(windows)return rawPath
  let real=rawPath
  try{real=realpathSync(rawPath)}catch{}
  // Prefer pnpm's installed native platform executable over Homebrew's shebang-less JS/shim wrapper to avoid ENOEXEC with shell:false.
  const exeDir='exe.'+platform+'-'+arch
  const roots=[dirname(real),dirname(dirname(real))]
  for(const dir of roots){
    const candidate=join(dir,'node_modules','@pnpm',exeDir,'pnpm')
    try{
      if(statSync(candidate,{throwIfNoEntry:false})?.isFile()){
        accessSync(candidate,fsConstants.X_OK)
        return realpathSync(candidate)
      }
    }catch{}
  }
  return rawPath
}

function findVitestEntry(repoDir){
  const pkgPath=join(repoDir,'node_modules','vitest','package.json')
  const pkg=readJsonSafe(pkgPath)
  if(pkg){
    const rel=typeof pkg.bin==='string'?pkg.bin:pkg.bin?.vitest
    if(typeof rel==='string'){
      const candidate=resolve(dirname(pkgPath),rel)
      if(statSync(candidate,{throwIfNoEntry:false})?.isFile())return realpathSync(candidate)
    }
  }
  const fallback=join(repoDir,'node_modules','vitest','vitest.mjs')
  if(statSync(fallback,{throwIfNoEntry:false})?.isFile())return realpathSync(fallback)
  return ''
}

function parseFilterFromScript(script){
  if(typeof script!=='string')return ''
  const m=script.match(/--filter\s+['"]?(@?[a-z0-9._/-]+)['"]?/i)
  return m&&filterPkgRe.test(m[1])?m[1]:''
}

function discoverVitestFiles(repoDir){
  const dir=realpathSync(repoDir),files=[]
  let scanned=0
  function walk(cur,depth){
    if(depth>10)return
    let entries
    try{entries=readdirSync(cur,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(++scanned>15000)return
      if(entry.isSymbolicLink())continue
      if(entry.isDirectory()){
        if(skipCopyDirs.has(entry.name)||entry.name==='dist'||entry.name==='build'||entry.name.startsWith('.'))continue
        walk(join(cur,entry.name),depth+1)
      }else if(entry.isFile()){
        const rel=relativeFile(relative(dir,join(cur,entry.name)))
        if(safePath(rel)&&vitestFilePattern.test(rel))files.push(rel)
      }
    }
  }
  walk(dir,0)
  return files.sort()
}

export function inspectWorkspace(repoDir){
  const empty={kind:'generic',name:'',pnpmPath:'',pnpmReady:false,depsReady:false,vitestReady:false,vitestBin:'',vitestFiles:[],scripts:{},buildReady:false,typecheckReady:false,previews:[],previewFilters:{},previewReady:false,issues:[]}
  if(!repoDir||!statSync(repoDir,{throwIfNoEntry:false})?.isDirectory())return empty
  const dir=realpathSync(repoDir)
  const pkg=readJsonSafe(join(dir,'package.json'))
  const scripts=pkg?.scripts&&typeof pkg.scripts==='object'?pkg.scripts:{}
  const hasPnpmWorkspace=Boolean(lstatSync(join(dir,'pnpm-workspace.yaml'),{throwIfNoEntry:false}))
  const hasVitestConfig=['vitest.config.ts','vitest.config.mts','vitest.config.js','vitest.config.mjs'].some(f=>Boolean(lstatSync(join(dir,f),{throwIfNoEntry:false})))
  const hasVitestScript=typeof scripts.test==='string'&&/\bvitest\b/i.test(scripts.test)
  const pnpmPath=resolvePnpmExecutable(executable('pnpm')||'')
  const depsReady=Boolean(statSync(join(dir,'node_modules'),{throwIfNoEntry:false})?.isDirectory())
  const vitestBin=depsReady?findVitestEntry(dir):''
  const vitestFiles=(hasVitestScript||hasVitestConfig)?discoverVitestFiles(dir):[]
  const previews=[],previewFilters={}
  if(typeof scripts['dev:react']==='string'){
    const f=parseFilterFromScript(scripts['dev:react'])
    if(f){previews.push('react');previewFilters.react=f}
  }
  if(typeof scripts['dev:vue']==='string'){
    const f=parseFilterFromScript(scripts['dev:vue'])
    if(f){previews.push('vue');previewFilters.vue=f}
  }
  const issues=[]
  if(hasPnpmWorkspace&&!pnpmPath)issues.push('未找到本机 pnpm 命令，构建/类型检查/预览不可用（请先安装 pnpm，工作台不会自动安装）。')
  if((hasPnpmWorkspace||hasVitestScript)&&!depsReady)issues.push('缺少 node_modules，请先在工程根目录运行 pnpm install（工作台不会自动安装依赖）。')
  else if(hasVitestScript&&!vitestBin)issues.push('缺少已安装的 vitest（node_modules/vitest），请先在工程根目录运行 pnpm install。')
  return {
    kind:hasPnpmWorkspace?'pnpm-workspace':hasVitestScript?'vitest-project':'generic',
    name:typeof pkg?.name==='string'?pkg.name:'',
    pnpmPath,
    pnpmReady:Boolean(pnpmPath),
    depsReady,
    vitestReady:Boolean(hasVitestScript&&depsReady&&vitestBin),
    vitestBin,
    vitestFiles,
    scripts:{
      test:typeof scripts.test==='string'?scripts.test:'',
      build:typeof scripts.build==='string'?scripts.build:'',
      typecheck:typeof scripts.typecheck==='string'?scripts.typecheck:'',
      'dev:react':typeof scripts['dev:react']==='string'?scripts['dev:react']:'',
      'dev:vue':typeof scripts['dev:vue']==='string'?scripts['dev:vue']:'',
      'build:fixtures':typeof scripts['build:fixtures']==='string'?scripts['build:fixtures']:''
    },
    buildReady:Boolean(scripts.build&&pnpmPath&&depsReady),
    typecheckReady:Boolean(scripts.typecheck&&pnpmPath&&depsReady),
    previews,
    previewFilters,
    previewReady:Boolean(previews.length&&pnpmPath&&depsReady),
    issues
  }
}

export function collectPnpmBaselines(root,p,dir){
  const info=inspectWorkspace(dir)
  const paths=new Set(info.vitestFiles)
  for(const cfg of ['package.json','pnpm-workspace.yaml','pnpm-lock.yaml','vitest.config.ts','vitest.config.mts','vitest.config.js','tsconfig.json']){
    if(lstatSync(join(dir,cfg),{throwIfNoEntry:false})?.isFile())paths.add(cfg)
  }
  // Hash sub-package manifests as well so scripts and dependency declarations cannot be altered before approval.
  for(const group of ['packages','fixtures']){
    const gdir=join(dir,group)
    if(!statSync(gdir,{throwIfNoEntry:false})?.isDirectory())continue
    for(const entry of readdirSync(gdir,{withFileTypes:true})){
      if(!entry.isDirectory()||entry.isSymbolicLink())continue
      const manifest=join(group,entry.name,'package.json')
      if(lstatSync(join(dir,manifest),{throwIfNoEntry:false})?.isFile())paths.add(relativeFile(manifest))
    }
  }
  const baselines=[]
  for(const rel of [...paths].sort()){
    const full=resolve(dir,rel)
    if(!full.startsWith(dir+sep))continue
    let st
    try{st=lstatSync(full)}catch{continue}
    if(st.isSymbolicLink()||!st.isFile()||st.size>262144)continue
    baselines.push({path:rel,hash:hash(readFileSync(full,'utf8'))})
  }
  return {info,baselines}
}

function copyWorkspaceSources(srcRoot,dstRoot){
  let copiedFiles=0,copiedBytes=0
  function walk(srcDir,dstDir,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(copiedFiles>=8000||copiedBytes>=64*1024*1024){
        throw Error('工作区源码体积超出预览/测试副本限制（上限 8,000 文件或 64 MB），已停止复制以防静默截断。')
      }
      if(entry.isSymbolicLink())continue
      if(entry.isDirectory()){
        if(skipCopyDirs.has(entry.name))continue
        if(entry.name.startsWith('.')&&entry.name!=='.github')continue
        const dst=join(dstDir,entry.name)
        mkdirSync(dst,{recursive:true})
        walk(join(srcDir,entry.name),dst,depth+1)
      }else if(entry.isFile()){
        if(/^\.env/i.test(entry.name))continue
        let stat
        try{stat=lstatSync(join(srcDir,entry.name))}catch{continue}
        if(stat.isSymbolicLink()||!stat.isFile())continue
        if(stat.size>4*1024*1024){
          throw Error('单个源码文件超出预览/测试副本单文件限制（>4 MB），已停止复制以防静默遗漏：'+entry.name)
        }
        if(copiedBytes+stat.size>64*1024*1024){
          throw Error('工作区源码体积超出预览/测试副本限制（>64 MB），已停止复制以防静默截断：'+entry.name)
        }
        writeFileSync(join(dstDir,entry.name),readFileSync(join(srcDir,entry.name)))
        copiedFiles++;copiedBytes+=stat.size
      }
    }
  }
  walk(srcRoot,dstRoot,0)
}

function linkNodeModulesEntries(srcDir,dstDir,realRepo,workDir){
  mkdirSync(dstDir,{recursive:true})
  const dirLinkType=windows?'junction':'dir'
  let entries
  try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
  for(const entry of entries){
    const name=entry.name
    const src=join(srcDir,name),dst=join(dstDir,name)
    let st
    try{st=lstatSync(src)}catch{continue}
    if(name==='.pnpm'){
      symlinkSync(src,dst,dirLinkType)
      continue
    }
    if(name==='.modules.yaml'){
      if(st.isFile()&&st.size<=2*1024*1024)copyFileSync(src,dst)
      continue
    }
    // Skip pnpm 12 task/workspace state and tool caches (.pnpm-task-run-state-v1, .vite, .cache, .vitest, etc.) so pnpm builds safe local state inside workDir.
    if(name.startsWith('.')&&name!=='.bin')continue
    if(name==='.bin'&&st.isDirectory()&&!st.isSymbolicLink()){
      mkdirSync(dst,{recursive:true})
      for(const bin of readdirSync(src,{withFileTypes:true})){
        const bSrc=join(src,bin.name),bDst=join(dst,bin.name)
        let bst
        try{bst=lstatSync(bSrc)}catch{continue}
        if(bst.isSymbolicLink()){
          let targetReal
          try{targetReal=realpathSync(bSrc)}catch{continue}
          const nmRoot=join(realRepo,'node_modules')
          const insideRepo=targetReal===realRepo||targetReal.startsWith(realRepo+sep)
          const insideNm=targetReal===nmRoot||targetReal.startsWith(nmRoot+sep)
          if(insideRepo&&!insideNm){
            const candidateTarget=join(workDir,relative(realRepo,targetReal))
            if(statSync(candidateTarget,{throwIfNoEntry:false})){
              symlinkSync(windows?candidateTarget:relative(dirname(bDst),candidateTarget),bDst,'file')
              continue
            }
          }
          symlinkSync(targetReal,bDst,'file')
        }else if(bst.isFile()){
          copyFileSync(bSrc,bDst)
        }
      }
      continue
    }
    if(st.isSymbolicLink()){
      let targetReal
      try{targetReal=realpathSync(src)}catch{continue}
      const isDir=statSync(targetReal,{throwIfNoEntry:false})?.isDirectory()
      // Rewrite workspace package symlinks so imports resolve to the candidate copy inside workDir.
      const nmRoot=join(realRepo,'node_modules')
      const insideRepo=targetReal===realRepo||targetReal.startsWith(realRepo+sep)
      const insideNm=targetReal===nmRoot||targetReal.startsWith(nmRoot+sep)
      if(insideRepo&&!insideNm){
        const candidateTarget=join(workDir,relative(realRepo,targetReal))
        if(statSync(candidateTarget,{throwIfNoEntry:false})){
          const linkTarget=windows?candidateTarget:relative(dirname(dst),candidateTarget)
          symlinkSync(linkTarget,dst,isDir?dirLinkType:'file')
          continue
        }
      }
      symlinkSync(targetReal,dst,isDir?dirLinkType:'file')
      continue
    }
    if(st.isDirectory()){
      if(name.startsWith('@')){
        // Recreate @scope as a real directory so individual workspace packages under it can be rewritten.
        linkNodeModulesEntries(src,dst,realRepo,workDir)
      }else{
        symlinkSync(src,dst,dirLinkType)
      }
    }
  }
}

function linkAllPnpmNodeModules(realRepo,workDir){
  function findNm(cur,depth){
    if(depth>4)return
    let entries
    try{entries=readdirSync(cur,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(!entry.isDirectory()||entry.isSymbolicLink())continue
      if(entry.name==='node_modules'){
        const srcNm=join(cur,'node_modules')
        const dstNm=join(workDir,relative(realRepo,srcNm))
        linkNodeModulesEntries(srcNm,dstNm,realRepo,workDir)
      }else if(!skipCopyDirs.has(entry.name)&&!entry.name.startsWith('.')){
        findNm(join(cur,entry.name),depth+1)
      }
    }
  }
  findNm(realRepo,0)
}

export function createPnpmSandbox(repoDir,sandboxRoot){
  const realRepo=realpathSync(repoDir)
  rmSync(sandboxRoot,{recursive:true,force:true})
  const baseDir=join(sandboxRoot,'base')
  const workDir=join(sandboxRoot,'work')
  const tmpDir=join(sandboxRoot,'tmp')
  const homeDir=join(sandboxRoot,'home')
  mkdirSync(baseDir,{recursive:true,mode:0o700})
  mkdirSync(workDir,{recursive:true,mode:0o700})
  mkdirSync(tmpDir,{recursive:true,mode:0o700})
  mkdirSync(homeDir,{recursive:true,mode:0o700})
  const realBase=realpathSync(baseDir)
  const realWork=realpathSync(workDir)
  // Freeze source files once into baseDir, mirror to workDir, then wire node_modules with workspace links redirected to workDir.
  copyWorkspaceSources(realRepo,realBase)
  copyWorkspaceSources(realBase,realWork)
  linkAllPnpmNodeModules(realRepo,realWork)
  return {
    kind:'pnpm',
    realRepo,
    sandboxRoot:realpathSync(sandboxRoot),
    baseDir:realBase,
    workDir:realWork,
    tmpDir:realpathSync(tmpDir),
    homeDir:realpathSync(homeDir)
  }
}

export function resetPnpmSandboxWork(sb){
  rmSync(sb.workDir,{recursive:true,force:true})
  rmSync(sb.tmpDir,{recursive:true,force:true})
  mkdirSync(sb.workDir,{recursive:true,mode:0o700})
  mkdirSync(sb.tmpDir,{recursive:true,mode:0o700})
  copyWorkspaceSources(sb.baseDir,sb.workDir)
  linkAllPnpmNodeModules(sb.realRepo,sb.workDir)
}

function trustedToolEnv(tmpDir,homeDir,pnpmPath='',nodeEnv=''){
  const pathParts=[dirname(process.execPath),pnpmPath?dirname(pnpmPath):'',windows?'':'/opt/homebrew/bin',windows?'':'/usr/local/bin',windows?'':'/usr/bin',windows?'':'/bin'].filter(Boolean)
  const pathVal=[...new Set(pathParts)].join(windows?';':':')
  const corepackHome=process.env.COREPACK_HOME||(process.platform==='darwin'?join(homedir(),'Library','Caches','node','corepack'):windows?join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'node','corepack'):join(homedir(),'.cache','node','corepack'))
  return {
    ...(nodeEnv?{NODE_ENV:nodeEnv}:{}),
    CI:'true',
    NO_COLOR:'1',
    FORCE_COLOR:'0',
    PATH:pathVal,
    ...(windows&&process.env.Path?{Path:pathVal+';'+process.env.Path}:{}),
    HOME:homeDir,
    USERPROFILE:homeDir,
    TMPDIR:tmpDir,
    TMP:tmpDir,
    TEMP:tmpDir,
    ...(statSync(corepackHome,{throwIfNoEntry:false})?.isDirectory()?{COREPACK_HOME:corepackHome}:{}),
    COREPACK_ENABLE_DOWNLOAD_PROMPT:'0',
    PNPM_MANAGE_PACKAGE_MANAGER_VERSIONS:'false',
    pnpm_config_verify_deps_before_run:'false',
    pnpm_config_offline:'true',
    npm_config_offline:'true',
    ...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{})
  }
}

function runFixedCommand({file,args,cwd,env,signal,timeoutMs=120000}){
  const start=Date.now()
  return new Promise(resolveRun=>{
    if(signal?.aborted)return resolveRun({code:-1,durationMs:0,cancelled:true,timedOut:false,output:''})
    let child
    try{
      const spec=windows?windowsCommand(file,args):{file,args}
      child=spawn(spec.file,spec.args,{cwd,env,shell:false,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['ignore','pipe','pipe']})
    }catch(err){
      return resolveRun({code:-1,durationMs:Date.now()-start,cancelled:false,timedOut:false,output:'启动命令失败：'+(err.code?err.code+' ':'')+(err.message||String(err))})
    }
    let head='',tail='',totalOut=0,stderr='',timedOut=false,cancelled=false,done=false
    let cancelForceSettle=()=>{}
    const MAX_HEAD=10240,MAX_TAIL=10240,MAX_ERR=10240
    const finish=code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      cancelForceSettle()
      signal?.removeEventListener('abort',onAbort)
      // When a command fails and stdout was truncated, prioritize stderr and tail where failure diagnostics appear.
      const combined=totalOut>MAX_HEAD
        ?(code!==0?tail+'\n…（前部常规输出已折叠）…\n'+head.slice(0,2048):head+'\n…（输出过长已截断）…\n'+tail)
        :head
      const output=(code!==0&&stderr?'[stderr]\n'+stderr+(combined?'\n[stdout]\n'+combined:''):combined+(stderr?'\n[stderr]\n'+stderr:'')).trim()
      resolveRun({code:code??-1,durationMs:Date.now()-start,cancelled,timedOut,output})
    }
    const onAbort=()=>{cancelled=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})}
    const timer=setTimeout(()=>{timedOut=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})},Math.min(240000,Math.max(500,timeoutMs)))
    signal?.addEventListener('abort',onAbort,{once:true})
    child.stdout.on('data',b=>{
      const s=b.toString('utf8')
      totalOut+=Buffer.byteLength(s,'utf8')
      if(head.length<MAX_HEAD)head=(head+s).slice(0,MAX_HEAD)
      tail=(tail+s).slice(-MAX_TAIL)
    })
    child.stderr.on('data',b=>{stderr=(stderr+b.toString('utf8')).slice(-MAX_ERR)})
    child.on('error',err=>{stderr=(stderr+(stderr?'\n':'')+'执行异常：'+(err.code?err.code+' ':'')+err.message).slice(-MAX_ERR);finish(-1)})
    child.on('close',code=>finish(code??-1))
  })
}

export async function runVitestInSandbox({sandboxRoot,workDir,tmpDir,homeDir,repoDir,signal,timeoutMs=120000}){
  const info=inspectWorkspace(repoDir)
  if(!info.vitestReady)throw Error(info.issues[0]||'当前工程缺少已安装的 Vitest 依赖，请先运行 pnpm install。')
  const reportFile=join(sandboxRoot||dirname(workDir),'vitest-'+randomUUID()+'.json')
  const env=trustedToolEnv(tmpDir,homeDir,info.pnpmPath,'test')
  const res=await runFixedCommand({
    file:process.execPath,
    args:[info.vitestBin,'run','--reporter=verbose','--reporter=json','--outputFile='+reportFile],
    cwd:workDir,
    env,
    signal,
    timeoutMs
  })
  let report=null
  try{
    if(lstatSync(reportFile,{throwIfNoEntry:false})?.isFile())report=JSON.parse(readFileSync(reportFile,'utf8'))
  }catch{}
  rmSync(reportFile,{force:true})
  const testResults=Array.isArray(report?.testResults)?report.testResults:[]
  const failedEntries=testResults.filter(r=>r&&r.status==='failed')
  const passedEntries=testResults.filter(r=>r&&r.status==='passed')
  const totalFiles=testResults.length
  const passedFiles=passedEntries.length
  const failedFileCount=failedEntries.length
  const tests=Number(report?.numTotalTests??0)
  const pass=Number(report?.numPassedTests??0)
  const fail=Number(report?.numFailedTests??0)
  const totalSuites=Number(report?.numTotalTestSuites??0)
  const failedSuites=Number(report?.numFailedTestSuites??0)
  const skipped=Number(report?.numPendingTests??0)
  const hasReport=Boolean(report&&typeof report.numTotalTests==='number')
  const ok=!res.cancelled&&!res.timedOut&&res.code===0&&hasReport&&report.success===true&&tests>0&&pass>0&&fail===0&&failedFileCount===0&&failedSuites===0
  const failedFiles=[]
  const failLines=[]
  if(!ok&&failedEntries.length){
    for(const r of failedEntries.slice(0,6)){
      const rawName=typeof r.name==='string'?r.name:''
      const relName=rawName&&rawName.startsWith(workDir)?relativeFile(relative(workDir,rawName)):rawName||'未知测试文件'
      failedFiles.push(relName)
      const fileMsg=typeof r.message==='string'?r.message.trim():''
      const failedAsserts=Array.isArray(r.assertionResults)?r.assertionResults.filter(a=>a?.status==='failed'):[]
      if(failedAsserts.length){
        for(const a of failedAsserts.slice(0,4)){
          const title=a.fullName||a.title||relName
          const msg=(Array.isArray(a.failureMessages)?a.failureMessages.join('\n'):'').trim()
          failLines.push('FAIL '+relName+' > '+title+(msg?'\n'+msg.slice(0,1200):''))
        }
      }else{
        failLines.push('FAIL [测试文件加载/执行失败] '+relName+(fileMsg?'\n'+fileMsg.slice(0,1600):''))
      }
    }
  }
  let summary
  if(res.cancelled)summary='Vitest 测试已取消'
  else if(res.timedOut)summary='Vitest 测试超时（已中止）'
  else if(!hasReport)summary='Vitest 未输出结构化测试报告，已视为失败'
  else if(failedFileCount>0&&fail===0)summary='Vitest 测试未通过：'+failedFileCount+' 个测试文件加载或执行失败（'+(failedFiles[0]?failedFiles[0]+'；':'')+'其余 '+passedFiles+' / '+totalFiles+' 个文件共 '+pass+' 条用例通过）'
  else if(tests===0&&fail===0&&failedFileCount===0&&failedSuites===0)summary='Vitest 未加载或执行到任何测试用例，不能标为通过'
  else if(fail>0||failedFileCount>0||failedSuites>0)summary='Vitest 测试未通过：失败 '+fail+' 条用例'+(failedFileCount?'（涉及 '+failedFileCount+' / '+totalFiles+' 个测试文件）':failedSuites?'（涉及 '+failedSuites+' 个测试套件）':'')+'（其余通过 '+pass+' / '+tests+'）'
  else if(pass===0)summary='Vitest 没有通过的测试用例（可能全部跳过），不能标为通过'
  else if(res.code!==0||report.success!==true)summary='Vitest 测试未通过（退出码 '+res.code+'，已通过 '+pass+' / '+tests+' 条用例）'
  else summary='Vitest 测试通过（'+totalFiles+' 个文件'+(totalSuites&&totalSuites!==totalFiles?' / '+totalSuites+' 个套件':'')+'，通过 '+pass+' / '+tests+(skipped?'，跳过 '+skipped:'')+'，耗时 '+(res.durationMs/1000).toFixed(2)+' 秒）'
  const failDetails=failLines.join('\n\n')
  // Place failure diagnostics at the very top of output so UI and rework feedback never lose errors behind passing stdout.
  const output=!ok
    ?[failDetails?'[失败原因]\n'+failDetails:'',res.output?'[运行日志]\n'+res.output:''].filter(Boolean).join('\n\n').trim()
    :res.output
  return {ok,runner:'pnpm-vitest',files:info.vitestFiles,durationMs:res.durationMs,tests,pass,fail,totalFiles,passedFiles,failedFileCount,failedFiles,totalSuites,failedSuites,skipped,cancelled:res.cancelled,timedOut:res.timedOut,summary,output}
}

export async function runPnpmStep({workDir,tmpDir,homeDir,repoDir,kind,signal,timeoutMs=120000}){
  if(!['typecheck','build'].includes(kind))throw Error('不支持的工程检查类型。')
  const info=inspectWorkspace(repoDir)
  if(!info.pnpmReady)throw Error('未找到本机 pnpm 命令，请先安装 pnpm（工作台不会自动安装）。')
  if(!info.depsReady)throw Error('当前工程缺少 node_modules，请先运行 pnpm install。')
  if(kind==='typecheck'&&!info.scripts.typecheck)throw Error('当前工程 package.json 未定义 typecheck 脚本。')
  if(kind==='build'&&!info.scripts.build)throw Error('当前工程 package.json 未定义 build 脚本。')
  const args=kind==='typecheck'
    ?(info.scripts.typecheck==='pnpm -r typecheck'?['-r','typecheck']:['run','typecheck'])
    :(info.scripts.build==="pnpm -r --filter './packages/*' build"?['-r','--filter','./packages/*','build']:['run','build'])
  const label=kind==='typecheck'?'Typecheck':'工作区 Build'
  const env=trustedToolEnv(tmpDir,homeDir,info.pnpmPath)
  const res=await runFixedCommand({file:info.pnpmPath,args,cwd:workDir,env,signal,timeoutMs})
  const ok=!res.cancelled&&!res.timedOut&&res.code===0
  const summary=res.cancelled?label+' 已取消':res.timedOut?label+' 超时（已中止）':ok?label+' 通过（耗时 '+(res.durationMs/1000).toFixed(2)+' 秒）':label+' 未通过（退出码 '+res.code+'）'
  return {ok,kind,durationMs:res.durationMs,cancelled:res.cancelled,timedOut:res.timedOut,summary,output:res.output}
}

function freeLocalPort(){
  return new Promise((resolvePort,reject)=>{
    const srv=createServer()
    srv.unref()
    srv.on('error',reject)
    srv.listen(0,'127.0.0.1',()=>{
      const {port}=srv.address()
      srv.close(()=>resolvePort(port))
    })
  })
}

function probePort(port){
  return new Promise(ok=>{
    const sock=createConnection({host:'127.0.0.1',port})
    sock.setTimeout(400)
    sock.once('connect',()=>{sock.destroy();ok(true)})
    sock.once('error',()=>{sock.destroy();ok(false)})
    sock.once('timeout',()=>{sock.destroy();ok(false)})
  })
}

export class PreviewManager{
  entries=new Map()
  constructor(root,{spawnSpec=null,buildRunner=null,timeoutMs=900000,onChange=null}={}){
    this.root=root
    this.spawnSpec=spawnSpec
    this.buildRunner=buildRunner
    this.timeoutMs=timeoutMs
    this.onChange=onChange
  }
  status(projectId){
    const e=this.entries.get(projectId)
    if(!e)return null
    const {child,timer,sandboxRoot,workDir,buildController,...pub}=e
    return pub
  }
  workDirOf(projectId){
    return this.entries.get(projectId)?.workDir||''
  }
  async start({projectId,repoDir,target,changes=null,taskId=null,parentOrigin}){
    if(!['react','vue'].includes(target))throw Error('仅支持启动 React 或 Vue 本地预览。')
    const info=inspectWorkspace(repoDir)
    const needsBuild=Boolean(this.buildRunner||(!this.spawnSpec&&info.scripts.build))
    if(!this.spawnSpec){
      if(!info.pnpmReady)throw Error('未找到本机 pnpm 命令，无法启动预览。')
      if(!info.depsReady)throw Error('缺少 node_modules，请先在终端运行 pnpm install。')
      if(!info.previewFilters[target])throw Error('当前工程未配置 dev:'+target+' 预览脚本。')
      if(needsBuild&&!info.buildReady)throw Error('预览前需要先在临时副本执行工作区 build，请检查 pnpm 与 build 脚本。')
    }
    this.stop(projectId)
    const sandboxRoot=join(this.root,projectId,'previews','p-'+randomUUID().slice(0,8))
    const sb=createPnpmSandbox(repoDir,sandboxRoot)
    if(Array.isArray(changes)&&changes.length){
      for(const c of changes){
        const full=resolve(sb.workDir,c.path)
        if(!full.startsWith(sb.workDir+sep))continue
        mkdirSync(dirname(full),{recursive:true})
        writeFileSync(full,c.after,'utf8')
      }
    }
    const buildController=new AbortController()
    const startedAt=Date.now()
    const entry={
      projectId,target,taskId,url:'',port:0,pid:0,status:needsBuild?'building':'starting',
      built:false,buildSummary:'',buildDurationMs:0,
      startedAt,expiresAt:startedAt+this.timeoutMs,log:'',error:'',child:null,timer:null,sandboxRoot,workDir:sb.workDir,buildController
    }
    this.entries.set(projectId,entry)
    this.onChange?.()
    if(needsBuild){
      // Build workspace packages inside the temporary candidate copy so preview loads fresh dist artifacts without touching the source repo.
      let buildRes
      try{
        buildRes=this.buildRunner
          ?await this.buildRunner({workDir:sb.workDir,tmpDir:sb.tmpDir,homeDir:sb.homeDir,repoDir,signal:buildController.signal})
          :await runPnpmStep({workDir:sb.workDir,tmpDir:sb.tmpDir,homeDir:sb.homeDir,repoDir,kind:'build',signal:buildController.signal})
      }catch(err){
        buildRes={ok:false,cancelled:false,durationMs:0,summary:err.message||'构建失败',output:''}
      }
      entry.buildController=null
      if(entry.status==='stopped'||buildRes.cancelled){
        entry.status='stopped'
        rmSync(sandboxRoot,{recursive:true,force:true})
        this.onChange?.()
        return this.status(projectId)
      }
      entry.buildDurationMs=buildRes.durationMs||0
      entry.buildSummary=buildRes.summary||''
      if(!buildRes.ok){
        entry.status='failed'
        entry.error='预览前工作区构建失败：'+(buildRes.summary||'请查看构建日志')
        entry.log=(buildRes.output||'').slice(-6000)
        rmSync(sandboxRoot,{recursive:true,force:true})
        this.onChange?.()
        return this.status(projectId)
      }
      entry.built=true
      entry.status='starting'
      this.onChange?.()
    }
    let port
    try{port=await freeLocalPort()}catch(err){
      entry.status='failed';entry.error='无法分配本地预览端口：'+err.message
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      this.onChange?.()
      return this.status(projectId)
    }
    if(entry.status==='stopped'){
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      return this.status(projectId)
    }
    const url='http://127.0.0.1:'+port+'/'
    entry.port=port;entry.url=url
    const filter=info.previewFilters[target]||''
    const env=trustedToolEnv(sb.tmpDir,sb.homeDir,info.pnpmPath,'development')
    // This is the verified HTTP listener, never an arbitrary Origin or JSON field.
    if(typeof parentOrigin==='string'&&/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(parentOrigin)&&Number(parentOrigin.split(':').at(-1))<=65535){
      env.AGENTHUB_VCT_PARENT_ORIGIN=parentOrigin
    }
    let file,args,extraEnv
    if(this.spawnSpec){
      const custom=this.spawnSpec({port,workDir:sb.workDir,target,filter})
      file=custom.file;args=custom.args;extraEnv=custom.env||{}
    }else{
      file=info.pnpmPath
      args=['--filter',filter,'run','dev','--host','127.0.0.1','--port',String(port),'--strictPort']
      extraEnv={}
    }
    let child
    try{
      const spec=windows?windowsCommand(file,args):{file,args}
      child=spawn(spec.file,spec.args,{cwd:sb.workDir,env:{...env,...extraEnv},shell:false,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['ignore','pipe','pipe']})
    }catch(err){
      entry.status='failed'
      entry.error='启动本地预览进程失败：'+(err.code?err.code+' ':'')+(err.message||String(err))
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      this.onChange?.()
      return this.status(projectId)
    }
    entry.child=child
    entry.pid=child.pid||0
    const appendLog=b=>{entry.log=(entry.log+b.toString('utf8')).slice(-6000)}
    child.stdout.on('data',appendLog)
    child.stderr.on('data',appendLog)
    child.on('error',err=>{
      clearTimeout(entry.timer);entry.timer=null;entry.child=null
      entry.status='failed'
      entry.error='启动预览失败：'+(err.code?err.code+' ':'')+err.message
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      this.onChange?.()
    })
    child.on('close',code=>{
      clearTimeout(entry.timer);entry.timer=null;entry.child=null
      if(entry.status==='starting'||entry.status==='running'){
        entry.status=code===0?'stopped':'failed'
        if(code!==0&&!entry.error)entry.error='预览进程已退出（退出码 '+code+'）'
      }
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      this.onChange?.()
    })
    entry.timer=setTimeout(()=>{
      if(entry.status==='starting'||entry.status==='running'){
        entry.status='stopped';entry.error='已达到预览超时时间并自动停止。'
        stopProcess(child)
        try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
        this.onChange?.()
      }
    },this.timeoutMs)
    entry.timer.unref()
    // Wait up to 20s for local 127.0.0.1 listener readiness.
    const deadline=Date.now()+20000
    while(Date.now()<deadline&&entry.status==='starting'){
      if(entry.log.includes('127.0.0.1:'+port)||await probePort(port)){
        entry.status='running'
        break
      }
      await new Promise(r=>setTimeout(r,150))
    }
    if(entry.status==='starting'){
      entry.status='failed'
      entry.error='本地预览在 20 秒内未就绪，已自动停止。'
      stopProcess(child)
      clearTimeout(entry.timer);entry.timer=null;entry.child=null
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
    }
    this.onChange?.()
    return this.status(projectId)
  }
  stop(projectId){
    const entry=this.entries.get(projectId)
    if(!entry)return {status:'stopped'}
    clearTimeout(entry.timer);entry.timer=null
    entry.status='stopped'
    entry.buildController?.abort()
    entry.buildController=null
    const child=entry.child;entry.child=null
    if(child)stopProcess(child)
    try{rmSync(entry.sandboxRoot,{recursive:true,force:true})}catch{}
    this.onChange?.()
    return this.status(projectId)
  }
  stopAll(){
    for(const id of [...this.entries.keys()])this.stop(id)
  }
}
