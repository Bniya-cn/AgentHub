/**
 * Single-owner filesystem access policy & confinement engine for AgentHub (W2).
 * Owns canonical access modes (workspace-write, read, isolated), bindable folder validation,
 * targeted secret-file filtering, single-file mention scoping, web-content isolation downgrade,
 * cross-platform path normalization, and macOS sandbox-exec / Codex profile generation.
 */
import {spawnSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,parse,posix,relative,resolve,sep,win32} from 'node:path'

export const ACCESS_MODES=Object.freeze(['workspace-write','read','isolated'])

const MAC_SYSTEM_PREFIXES=['/System','/Library','/Applications','/usr','/bin','/sbin','/etc','/private/etc','/private/var/db','/var/db','/dev']
const WIN_SYSTEM_PREFIXES=['c:/windows','c:/program files','c:/program files (x86)','c:/programdata']

function isAllowedCloudWorkspace(resolved,{homeResolved='',platform=process.platform}={}){
  if(platform!=='darwin'||!homeResolved)return false
  // N3-2: Allow concrete project subfolders inside iCloud Drive and CloudStorage (Dropbox/Google Drive/OneDrive),
  // while keeping ~/Library and cloud provider roots themselves blocked.
  const cloudRoots=[
    join(homeResolved,'Library','Mobile Documents','com~apple~CloudDocs'),
    join(homeResolved,'Library','CloudStorage')
  ]
  const comp=toComparablePath(resolved,{platform})
  for(const root of cloudRoots){
    const rComp=toComparablePath(root,{platform})
    if(comp.startsWith(rComp+'/')){
      const rest=comp.slice(rComp.length+1).split('/').filter(Boolean)
      const minDepth=root.endsWith('CloudStorage')?2:1
      if(rest.length>=minDepth)return true
    }
  }
  return false
}

// Targeted secret file/path patterns (F13 + F31): blocks real secrets and $HOME dotfiles
// without falsely hiding normal code files like design-tokens.css, tokens.ts, or token.js.
const SECRET_SEGMENT_RE=/^(?:\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.npmrc|\.pypirc|\.docker|\.config|Keychains|AgentHub-M2|AgentHub-Backups)$/i
const SECRET_FILENAME_RE=/^(?:\.env(?:\.[^/]*)?|\.credentials(?:\.json)?|credentials\.json|secrets?\.json|auth\.json|hosts\.yml|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|id_ecdsa(?:\.pub)?|projects\.sqlite(?:-wal|-shm)?|.*\.(?:pem|key|p12|pfx|keystore|jks|kdbx))$/i

export function normalizeAccessMode(raw,{hasWorkspace=false}={}){
  if(raw==='codex-write'||raw==='workspace-write')return 'workspace-write'
  if(raw==='read')return 'read'
  if(raw==='isolated')return 'isolated'
  return hasWorkspace?'workspace-write':'isolated'
}

export function isWindowsStylePath(p){
  return typeof p==='string'&&(/^[a-zA-Z]:[\\/]/.test(p)||p.startsWith('\\\\'))
}

export function normalizePlatformPath(p,{platform=process.platform}={}){
  if(typeof p!=='string')return ''
  const trimmed=p.trim()
  if(!trimmed)return ''
  if(platform==='win32'||isWindowsStylePath(trimmed)){
    const cleaned=trimmed.replaceAll('/','\\')
    const norm=win32.normalize(cleaned)
    return norm.length>3?norm.replace(/\\+$/,''):norm
  }
  const norm=posix.normalize(trimmed)
  return norm.length>1?norm.replace(/\/+$/,''):norm
}

export function toComparablePath(p,{platform=process.platform}={}){
  const norm=normalizePlatformPath(p,{platform})
  if(!norm)return ''
  if(platform==='win32'||isWindowsStylePath(norm)){
    return norm.replaceAll('\\','/').toLowerCase()
  }
  return platform==='darwin'?norm.toLowerCase():norm
}

export function isPathInsideOrEqual(child,parent,{platform=process.platform}={}){
  const c=toComparablePath(child,{platform})
  const p=toComparablePath(parent,{platform})
  if(!c||!p)return false
  if(p==='/'||/^[a-z]:\/$/i.test(p))return c.startsWith(p)
  return c===p||c.startsWith(p+'/')
}

/**
 * Determine whether a file path or relative name points to a real secret/credential file
 * or a hidden directory under $HOME (F13 + F31).
 */
export function isSecretPath(filePath,{home=homedir(),dataRoot='',platform=process.platform}={}){
  if(typeof filePath!=='string'||!filePath.trim())return true
  const comp=toComparablePath(filePath,{platform})
  const segments=comp.split('/').filter(Boolean)
  for(const seg of segments){
    if(SECRET_SEGMENT_RE.test(seg))return true
  }
  const base=segments.at(-1)||''
  if(SECRET_FILENAME_RE.test(base))return true
  if(dataRoot&&isPathInsideOrEqual(filePath,dataRoot,{platform}))return true
  // Deny hidden dotfolders directly under $HOME (e.g. ~/.claude, ~/.grok, ~/.codex, ~/.ssh, ~/.config).
  if(home){
    const homeVariants=new Set([toComparablePath(home,{platform})])
    try{homeVariants.add(toComparablePath(realpathSync(home),{platform}))}catch{}
    for(const homeComp of homeVariants){
      if(homeComp&&comp.startsWith(homeComp+'/')){
        const rel=comp.slice(homeComp.length+1)
        const firstSeg=rel.split('/')[0]||''
        if(firstSeg.startsWith('.'))return true
      }
    }
  }
  return false
}

/**
 * Check whether a relative path inside a workspace is blocked as a secret file (F31).
 * Intentionally allows design-tokens.css, tokens.ts, token.js, etc.
 */
export function isBlockedWorkspaceFile(relPath){
  if(typeof relPath!=='string'||!relPath.trim())return true
  const segs=relPath.replaceAll('\\','/').split('/').filter(Boolean)
  for(let i=0;i<segs.length;i++){
    const seg=segs[i]
    if(seg.startsWith('.'))return true
    if(/^(?:node_modules|coverage|vendor|target|__pycache__)$/i.test(seg))return true
    if(/^(?:dist|build|out)$/i.test(seg)&&!(i>0&&segs[0].toLowerCase()==='src'))return true
    if(SECRET_SEGMENT_RE.test(seg))return true
  }
  const base=segs.at(-1)||''
  return SECRET_FILENAME_RE.test(base)
}

/**
 * Validate whether a directory can be bound as an AgentHub project workspace (ordinary folder or Git repo).
 * Blocks disk roots, $HOME, hidden $HOME/.* folders, Desktop/Documents/Downloads roots themselves
 * (subfolders inside them are allowed), OS system directories, AgentHub data dir, and symlinks into them.
 */
export function validateBindableWorkspace(rawDir,{dataRoot='',home=homedir(),platform=process.platform,checkExists=true}={}){
  if(typeof rawDir!=='string'||!rawDir.trim()){
    return {ok:false,error:'请输入本机工作区目录的绝对路径。'}
  }
  const trimmed=rawDir.trim()
  const isWin=platform==='win32'||isWindowsStylePath(trimmed)
  if(isWin?!isWindowsStylePath(trimmed):!isAbsolute(trimmed)){
    return {ok:false,error:'请输入本机工作区目录的绝对路径。'}
  }
  let resolved=normalizePlatformPath(trimmed,{platform})
  let isGit=false
  if(checkExists){
    const st=statSync(trimmed,{throwIfNoEntry:false})
    if(!st?.isDirectory())return {ok:false,error:'找不到该目录，请检查绝对路径。'}
    try{resolved=realpathSync(trimmed)}catch{return {ok:false,error:'无法解析该目录路径。'}}
    const gitStat=lstatSync(join(resolved,'.git'),{throwIfNoEntry:false})
    isGit=Boolean(gitStat&&(gitStat.isDirectory()||gitStat.isFile()))
  }

  const comp=toComparablePath(resolved,{platform})
  let homeResolved=home
  if(checkExists&&home){try{homeResolved=realpathSync(home)}catch{}}
  const homeComp=toComparablePath(homeResolved,{platform})

  // 1. Disk root check
  if(comp==='/'||/^[a-z]:\/?$/i.test(comp)){
    return {ok:false,error:'禁止将磁盘根目录绑定为工作区。'}
  }
  // 2. $HOME, its parent (e.g. /Users), ~/Library, or Desktop/Documents/Downloads roots themselves (P2-1)
  if(homeComp){
    const homeParent=homeComp.replace(/\/[^/]+$/,'')||'/'
    const forbiddenExact=new Set([
      homeParent,
      homeComp,
      homeComp+'/library',
      homeComp+'/desktop',
      homeComp+'/documents',
      homeComp+'/downloads'
    ].map(x=>x.toLowerCase()))
    const checkComp=comp.toLowerCase()
    if(forbiddenExact.has(checkComp)||isPathInsideOrEqual(homeResolved,resolved,{platform})){
      return {ok:false,error:'禁止直接绑定主目录、其父目录、Library、桌面、文稿或下载根目录，请选择具体的项目子文件夹。'}
    }
    if(isPathInsideOrEqual(resolved,join(homeResolved,'Library'),{platform})&&!isAllowedCloudWorkspace(resolved,{homeResolved,platform})){
      return {ok:false,error:'禁止将主目录下的 Library 目录绑定为工作区（仅允许 iCloud Drive / CloudStorage 下的具体项目子文件夹）。'}
    }
    // Hidden folder inside $HOME (e.g. ~/.claude, ~/.ssh, ~/.config)
    const hPrefix=homeComp.toLowerCase()+'/'
    if(checkComp.startsWith(hPrefix)){
      const firstSeg=checkComp.slice(hPrefix.length).split('/')[0]||''
      if(firstSeg.startsWith('.')){
        return {ok:false,error:'禁止将主目录下的隐藏配置目录绑定为工作区。'}
      }
    }
  }
  // 3. System directories AND their ancestors (e.g. /private, /private/var) (N3-2)
  const sysPrefixes=isWin?WIN_SYSTEM_PREFIXES:MAC_SYSTEM_PREFIXES
  for(const sp of sysPrefixes){
    if(isPathInsideOrEqual(resolved,sp,{platform})||isPathInsideOrEqual(sp,resolved,{platform})){
      return {ok:false,error:'禁止将系统目录或其父目录绑定为工作区。'}
    }
  }
  // 4. AgentHub data directory, its ancestor directories, or backups (P2-1)
  let dataResolved=dataRoot
  if(checkExists&&dataRoot){try{dataResolved=realpathSync(dataRoot)}catch{}}
  if(dataResolved){
    const dComp=toComparablePath(dataResolved,{platform})
    const cComp=toComparablePath(resolved,{platform})
    const isExactDataRoot=cComp===dComp
    const isParentOfDataRoot=dComp.startsWith(cComp+'/')&&!isPathInsideOrEqual(resolved,tmpdir(),{platform})
    const isInternalSubdir=cComp.startsWith(dComp+'/')&&/^\/(?:sandboxes|logs|backups|checks|images)(?:\/|$)/i.test(cComp.slice(dComp.length))
    const isRealAppData=/\/(?:AgentHub-M2|AgentHub-Backups|AppData\/Local\/AgentHub)(?:\/|$)/i.test(cComp)
    if(isExactDataRoot||isParentOfDataRoot||isInternalSubdir||isRealAppData){
      return {ok:false,error:'禁止将 AgentHub 数据目录或其父目录绑定为工作区。'}
    }
  }
  if(/\/(?:AgentHub-M2|AgentHub-Backups)(?:\/|$)/i.test(comp)){
    return {ok:false,error:'禁止将 AgentHub 运行数据或备份目录绑定为工作区。'}
  }

  return {ok:true,dir:resolved,isGit}
}

/**
 * Verify that a sandbox work directory is strictly the sole allowed writable path inside dataRoot (B4).
 */
export function isAllowedSandboxWorkDir(workDir,dataRoot,{projectId='',taskId='',platform=process.platform}={}){
  if(!workDir||!dataRoot)return false
  let wReal=workDir,dReal=dataRoot
  try{if(existsSync(dataRoot))dReal=realpathSync(dataRoot)}catch{}
  try{
    if(existsSync(workDir))wReal=realpathSync(workDir)
    else if(workDir.startsWith(dataRoot+sep))wReal=dReal+workDir.slice(dataRoot.length)
  }catch{}
  const expected=projectId&&taskId
    ?join(dReal,projectId,'sandboxes',taskId,'work')
    :''
  if(expected){
    return toComparablePath(wReal,{platform})===toComparablePath(expected,{platform})
  }
  // Generic structural match: <dataRoot>/<project>/sandboxes/<task>/work
  const compD=toComparablePath(dReal,{platform})
  const compW=toComparablePath(wReal,{platform})
  if(!compW.startsWith(compD+'/'))return false
  const rel=compW.slice(compD.length+1).split('/')
  return rel.length===4&&rel[1]==='sandboxes'&&rel[3]==='work'&&Boolean(rel[0])&&Boolean(rel[2])
}

/**
 * Single policy decision function computing effective access for every agent run (F02, F12, F13, F18, F20, R1, R4).
 */
export function resolveRunAccess({
  agent,
  projectWorkspace='',
  projectMode='',
  taskModeOverride='',
  sandboxWorkDir='',
  sandboxOwnerTaskId='',
  dataRoot='',
  projectId='',
  taskId='',
  mentionedFiles=[],
  hasWebContent=false,
  webWriteApproved=false,
  platform=process.platform,
  home=homedir(),
  confinementOk=true
}={}){
  const hasWorkspace=Boolean(projectWorkspace&&validateBindableWorkspace(projectWorkspace,{dataRoot,home,platform,checkExists:false}).ok)
  const requestedMode=normalizeAccessMode(taskModeOverride||projectMode,{hasWorkspace})

  // Official Claude Code is always strictly isolated regardless of project mode.
  if(agent==='claude'){
    return {
      agent,
      requestedMode,
      effectiveMode:'isolated',
      canWrite:false,
      strategy:'isolated',
      boundWorkspace:hasWorkspace?projectWorkspace:'',
      writableDir:'',
      readableDirs:[],
      readableFiles:[],
      downgradedFrom:'',
      downgradeReason:'',
      safetyNotice:'Claude Code 保持严格无盘零中文隔离，不直接读写本机文件。',
      promptSummary:'Strict isolated mode: no disk access.'
    }
  }

  // N2-4: Even isolated Cursor/Antigravity runs on macOS get OS sandbox-exec confinement (readDirs=[], allowWrite=false).
  const isolatedStrategy=(platform==='darwin'&&confinementOk&&(agent==='cursor'||agent==='antigravity'))
    ?'macos-sandbox-exec'
    :'isolated'

  // R1 / F20: Untrusted web content downgrades the task (and downstream steps) to isolated unless explicitly approved.
  if(hasWebContent&&!webWriteApproved){
    return {
      agent,
      requestedMode,
      effectiveMode:'isolated',
      canWrite:false,
      strategy:isolatedStrategy,
      boundWorkspace:hasWorkspace?projectWorkspace:'',
      writableDir:'',
      readableDirs:[],
      readableFiles:[],
      downgradedFrom:requestedMode!=='isolated'?requestedMode:'',
      downgradeReason:'任务包含外部网页内容，为防提示注入已自动降级为无盘隔离模式。',
      safetyNotice:'含外部网页内容 · 已自动隔离（不可读写本机文件）',
      promptSummary:'你在 AgentHub 中工作。因本任务包含外部网页内容，已自动降级为无盘隔离模式：仅用当前提供的内容，不调用本地文件工具，不读取或修改本机文件。'
    }
  }

  // Filter single-file mentions through secret guard (F13 + F31).
  const safeFiles=[...new Set((Array.isArray(mentionedFiles)?mentionedFiles:[])
    .filter(f=>typeof f==='string'&&f.trim()&&!isSecretPath(f,{home,dataRoot,platform})))]

  if(requestedMode==='isolated'){
    return {
      agent,
      requestedMode,
      effectiveMode:'isolated',
      canWrite:false,
      strategy:isolatedStrategy,
      boundWorkspace:hasWorkspace?projectWorkspace:'',
      writableDir:'',
      readableDirs:[],
      readableFiles:safeFiles,
      downgradedFrom:'',
      downgradeReason:'',
      safetyNotice:'严格无盘隔离（不读写本机目录）',
      promptSummary:'你在 AgentHub 中工作。仅用当前提供的内容，不调用工具，不访问本机文件或其他会话。简洁明确，不要假称已写入或已运行测试。'
    }
  }

  // R4 / F02: Without a bound workspace, never fall back to $HOME. Downgrade to isolated (+ text of mentioned files).
  if(!hasWorkspace){
    return {
      agent,
      requestedMode,
      effectiveMode:'isolated',
      canWrite:false,
      strategy:isolatedStrategy,
      boundWorkspace:'',
      writableDir:'',
      readableDirs:[],
      readableFiles:safeFiles,
      downgradedFrom:requestedMode,
      downgradeReason:'当前项目未绑定本机工作区，已自动降级为无盘隔离（绝不访问主目录）。',
      safetyNotice:'未绑定工作区 · 仅无盘对话（不改本机文件）',
      promptSummary:'你在 AgentHub 中工作。当前项目未绑定工作区，仅可使用已提供的对话与引用文本，不得访问本机磁盘。'
    }
  }

  const readStrategy=platform==='darwin'&&confinementOk
    ?(agent==='codex'?'codex-profile':'macos-sandbox-exec')
    :'read-only'

  if(requestedMode==='read'){
    return {
      agent,
      requestedMode,
      effectiveMode:'read',
      canWrite:false,
      strategy:readStrategy,
      boundWorkspace:projectWorkspace,
      writableDir:'',
      readableDirs:[projectWorkspace],
      readableFiles:safeFiles,
      downgradedFrom:'',
      downgradeReason:'',
      safetyNotice:'工作区只读（不修改原文件）',
      promptSummary:`你在 AgentHub 中工作。当前为只读模式，只可读取绑定工作区（${projectWorkspace}）与显式提及的文件，禁止直接修改本机文件。`
    }
  }

  // requestedMode === 'workspace-write' with a validated bound workspace.
  // P0-3 Fail-Closed: ONLY allow direct CLI writing when BOTH a valid sandbox copy exists AND OS confinement is verified!
  const effectiveOwnerTaskId=sandboxOwnerTaskId||taskId
  const validSandbox=Boolean(sandboxWorkDir&&(!dataRoot||isAllowedSandboxWorkDir(sandboxWorkDir,dataRoot,{projectId,taskId:effectiveOwnerTaskId,platform})))
  const osConfined=(platform==='darwin'&&confinementOk)
  if(!validSandbox||!osConfined){
    const reason=!validSandbox
      ?'未能创建隔离工作区沙盒副本（如目录超限或跳过副本），为保障原目录安全已降级为只读模式。'
      :platform==='win32'
      ?'当前 Windows 环境未启用 OS 沙盒隔离，已自动降级为只读模式（不直接修改原目录）。'
      :'macOS 沙盒自检未通过，已自动降级为只读模式（不直接修改原目录）。'
    return {
      agent,
      requestedMode,
      effectiveMode:'read',
      canWrite:false,
      strategy:readStrategy,
      boundWorkspace:projectWorkspace,
      writableDir:'',
      readableDirs:[projectWorkspace],
      readableFiles:safeFiles,
      downgradedFrom:'workspace-write',
      downgradeReason:reason,
      safetyNotice:'已降级为工作区只读（未启用沙盒写回，原目录安全保护中）',
      promptSummary:`你在 AgentHub 中工作。因${reason}当前仅可只读查看工作区（${projectWorkspace}），禁止直接修改原目录文件。`
    }
  }

  // P0-2: Real project directory is NEVER passed as writable; edits happen strictly inside sandboxWorkDir.
  const strategy=agent==='codex'?'codex-profile':'macos-sandbox-exec'
  return {
    agent,
    requestedMode,
    effectiveMode:'workspace-write',
    canWrite:true,
    strategy,
    boundWorkspace:projectWorkspace,
    writableDir:sandboxWorkDir,
    readableDirs:[sandboxWorkDir],
    readableFiles:safeFiles,
    downgradedFrom:'',
    downgradeReason:'',
    safetyNotice:'工作区沙盒可写 · 改动经 Diff 审批后才会写回原目录',
    promptSummary:`你在 AgentHub 中工作。当前已为你准备隔离工作区副本：${sandboxWorkDir}（对应原项目：${projectWorkspace}）。请在工作区副本内读取并直接修改文件；原目录受隔离保护，所有改动会在任务完成后自动生成 Diff 供用户审批写回并支持撤销。简洁明确，优先核对真实文件内容。`
  }
}

function escapeSbString(p){
  return String(p||'').replaceAll('\\','\\\\').replaceAll('"','\\"')
}

function escapeTomlString(p){
  return String(p||'').replaceAll('\\','\\\\').replaceAll('"','\\"')
}

function findShallowSecretFiles(rootDir,maxDepth=12,maxHits=200){
  const hits=[]
  if(!rootDir||!existsSync(rootDir))return hits
  const skip=new Set(['.git','node_modules','dist','build','out','.next','.nuxt','.cache','target','.venv','.pytest_cache','__pycache__'])
  function walk(dir,depth){
    if(depth>maxDepth||hits.length>=maxHits)return
    let entries
    try{entries=readdirSync(dir,{withFileTypes:true})}catch{return}
    for(const e of entries){
      if(hits.length>=maxHits)return
      const full=join(dir,e.name)
      if(e.isDirectory()){
        if(skip.has(e.name))continue
        if(SECRET_SEGMENT_RE.test(e.name)){hits.push(full);continue}
        walk(full,depth+1)
      }else if(e.isFile()||e.isSymbolicLink()){
        if(SECRET_FILENAME_RE.test(e.name))hits.push(full)
      }
    }
  }
  walk(rootDir,0)
  return hits
}

/**
 * Build Codex CLI named permission profile flags (P0-2 + N0-1 + P2-15):
 * hides $HOME, /tmp, /var/folders, dataRoot, ~/.codex/auth.json, and workspace .env/key files,
 * while allowing Codex's own binary/runtime (~/.local/bin, ~/.codex) and granting write ONLY to workDir.
 */
export function buildCodexProfileArgs({workDir='',readDirs=[],readableFiles=[],dataRoot='',home=homedir(),allowWrite=false}={}){
  const realOrSelf=p=>{try{return p?realpathSync(p):''}catch{return p||''}}
  const hReal=realOrSelf(home)
  const dReal=realOrSelf(dataRoot)
  const wReal=realOrSelf(workDir)
  const entries=new Map()
  entries.set('/','read')
  if(hReal){
    entries.set(hReal,'none')
    // N0-1 + R2-2: Allow ONLY Codex's installed binary/package tree (never ~/.codex root, sessions, history, or auth.json).
    entries.set(join(hReal,'.local','bin'),'read')
    entries.set(join(hReal,'.codex','packages'),'read')
    entries.set(join(hReal,'.codex','config.toml'),'read')
    entries.set(join(hReal,'.codex','auth.json'),'none')
  }
  entries.set('/tmp','none')
  entries.set('/private/tmp','none')
  entries.set('/var/folders','none')
  entries.set('/private/var/folders','none')
  if(dReal)entries.set(dReal,'none')
  for(const rd of (readDirs||[])){
    const r=realOrSelf(rd)
    if(r){
      entries.set(r,'read')
      // P2-15: Hide .env and secret files inside read-only workspaces too.
      for(const sec of findShallowSecretFiles(r))entries.set(sec,'none')
    }
  }
  for(const rf of (readableFiles||[])){
    const r=realOrSelf(rf)
    if(r)entries.set(r,'read')
  }
  if(wReal){
    entries.set(wReal,allowWrite?'write':'read')
    for(const sec of findShallowSecretFiles(wReal))entries.set(sec,'none')
  }
  const pairs=[...entries.entries()].map(([k,v])=>`"${escapeTomlString(k)}"="${v}"`).join(',')
  return [
    '-c','default_permissions="agenthub"',
    '-c',`permissions.agenthub.filesystem={${pairs}}`
  ]
}

/**
 * Generate a macOS sandbox-exec Seatbelt profile confining Cursor/Antigravity to workDir & privateTmpDir
 * while denying writes everywhere else, hiding $HOME, /tmp, /var/folders, AgentHub's data directory,
 * other CLIs' credentials, and project secret files, and restricting CLI state writes strictly to
 * session/log/auth paths (never hooks, extensions, runtime, skills, or configs) (N0-1 + N1-3 + P2-15).
 */
export function buildMacSandboxProfile({agent='',workDir='',privateTmpDir='',readDirs=[],readableFiles=[],programPath='',sessionDir='',dataRoot='',home=homedir(),allowWrite=true}={}){
  const realOrSelf=p=>{try{return p?realpathSync(p):''}catch{return p||''}}
  const wReal=realOrSelf(workDir)
  const tmpReal=realOrSelf(privateTmpDir)
  const progReal=realOrSelf(programPath)
  const sReal=realOrSelf(sessionDir)
  const hReal=realOrSelf(home)
  const dReal=realOrSelf(dataRoot)
  const rReals=[...new Set((readDirs||[]).map(realOrSelf).filter(Boolean))]
  const fReals=[...new Set((readableFiles||[]).map(realOrSelf).filter(Boolean))]
  // R0-1: Only allow reading a specific leaf session directory (<dataRoot>/<project>/sessions/<room>), never dataRoot/DB/sibling folders.
  const isSafeSessionDir=Boolean(sReal&&dReal&&isPathInsideOrEqual(sReal,dReal,{platform:'darwin'})&&(() => {
    const parts=relative(dReal,sReal).split(sep).filter(Boolean)
    return parts.length===3&&parts[1]==='sessions'&&!parts.some(x=>x==='.'||x==='..')
  })())
  const lines=[
    '(version 1)',
    '(allow default)',
    // Deny all file writes by default, then re-allow ONLY workDir, privateTmpDir, and narrow CLI session/log/auth paths.
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))',
    // Hide shared temp dirs (including macOS /var/folders) except privateTmpDir and allowed workDir/readDirs.
    '(deny file-read* (subpath "/tmp") (subpath "/private/tmp") (subpath "/var/folders") (subpath "/private/var/folders"))',
    '(allow file-read-metadata (subpath "/tmp") (subpath "/private/tmp") (subpath "/var/folders") (subpath "/private/var/folders"))'
  ]
  if(progReal){
    lines.push(`(allow file-read* (literal "${escapeSbString(progReal)}"))`)
  }
  if(allowWrite&&wReal){
    lines.push(`(allow file-write* (subpath "${escapeSbString(wReal)}"))`)
  }
  if(tmpReal){
    lines.push(`(allow file-read* (subpath "${escapeSbString(tmpReal)}"))`)
    lines.push(`(allow file-write* (subpath "${escapeSbString(tmpReal)}"))`)
  }
  // Hide AgentHub data directory except the sole allowed sandbox workDir (B4) and the single read-only sessionDir (R0-1).
  if(dReal){
    lines.push(`(deny file-read* (subpath "${escapeSbString(dReal)}"))`)
    if(wReal&&isPathInsideOrEqual(wReal,dReal,{platform:'darwin'})){
      lines.push(`(allow file-read* (subpath "${escapeSbString(wReal)}"))`)
    }
    if(isSafeSessionDir){
      lines.push(`(allow file-read* (subpath "${escapeSbString(sReal)}"))`)
    }
  }
  // Hide $HOME completely, then allow ONLY the running CLI's own read dirs + narrow session/log/auth write paths (N0-1 + N1-3).
  if(hReal){
    lines.push(`(deny file-read* (subpath "${escapeSbString(hReal)}"))`)
    lines.push(`(allow file-read-metadata (subpath "${escapeSbString(hReal)}"))`)
    if(agent==='cursor'){
      // Read-only access to Cursor/Grok installation & config; NEVER other CLIs (~/.codex, ~/.claude, ~/.gemini, ~/.local).
      for(const rel of ['.grok','.cursor']){
        lines.push(`(allow file-read* (subpath "${escapeSbString(join(hReal,rel))}"))`)
      }
      // N1-3: Narrow write allowlist ONLY for Cursor session/log/auth state — blocks hooks.json, extensions, runtime, skills, configs!
      const cursorWriteSubpaths=['.grok/agent-host','.grok/logs','.grok/ai-tracking','.grok/daemon']
      for(const rel of cursorWriteSubpaths){
        lines.push(`(allow file-write* (subpath "${escapeSbString(join(hReal,rel))}"))`)
      }
      const cursorWriteLiterals=[
        '.grok/active_sessions.json','.grok/active_sessions.lock',
        '.grok/auth.json','.grok/auth.json.lock','.grok/auth.json.commit.lock',
        '.grok/.config-init.lock','.grok/managed_config.lock'
      ]
      for(const rel of cursorWriteLiterals){
        lines.push(`(allow file-write* (literal "${escapeSbString(join(hReal,rel))}"))`)
      }
    }else if(agent==='antigravity'){
      // N0-1: Antigravity needs ~/.gemini read, ~/Library/Keychains read, and narrow runtime writes inside ~/.gemini/antigravity-cli.
      for(const rel of ['.gemini','Library/Keychains','.config/agy']){
        lines.push(`(allow file-read* (subpath "${escapeSbString(join(hReal,rel))}"))`)
      }
      const agyWriteSubpaths=[
        '.gemini/antigravity-cli/conversations','.gemini/antigravity-cli/brain',
        '.gemini/antigravity-cli/log','.gemini/antigravity-cli/cache',
        '.gemini/antigravity-cli/crashes','.gemini/antigravity-cli/presence',
        '.gemini/antigravity-cli/implicit','.gemini/antigravity-cli/daemon',
        '.gemini/antigravity-cli/media_cas'
      ]
      for(const rel of agyWriteSubpaths){
        lines.push(`(allow file-write* (subpath "${escapeSbString(join(hReal,rel))}"))`)
      }
      const agyWriteLiterals=[
        '.gemini/antigravity-cli/installation_id','.gemini/antigravity-cli/last_check.timestamp',
        '.gemini/antigravity-cli/cli.log','.gemini/antigravity-cli/conversation_summaries.db',
        '.gemini/antigravity-cli/conversation_summaries.db-wal','.gemini/antigravity-cli/conversation_summaries.db-shm',
        '.gemini/antigravity-cli/jetbox_summaries_proto.pb','.gemini/antigravity-cli/jetski_state.pbtxt'
      ]
      for(const rel of agyWriteLiterals){
        lines.push(`(allow file-write* (literal "${escapeSbString(join(hReal,rel))}"))`)
      }
    }else if(agent==='codex'){
      lines.push(`(allow file-read* (subpath "${escapeSbString(join(hReal,'.codex'))}"))`)
      lines.push(`(deny file-read* (literal "${escapeSbString(join(hReal,'.codex','auth.json'))}"))`)
    }
  }
  for(const r of rReals){
    lines.push(`(allow file-read* (subpath "${escapeSbString(r)}"))`)
  }
  for(const f of fReals){
    lines.push(`(allow file-read* (literal "${escapeSbString(f)}"))`)
  }
  if(wReal)lines.push(`(allow file-read* (subpath "${escapeSbString(wReal)}"))`)
  if(progReal){
    lines.push(`(allow file-read* (literal "${escapeSbString(progReal)}"))`)
  }
  // Explicitly block reading project secret files (.env, private keys) even inside readable workspace dirs (P2-15).
  lines.push('(deny file-read* (regex #"/\\.env($|\\.)"))')
  lines.push('(deny file-read* (regex #"/id_(rsa|ed25519|ecdsa|dsa)$"))')
  lines.push('(deny file-read* (regex #"\\.(pem|p12|pfx|key)$"))')
  return lines.join('\n')+'\n'
}

let cachedConfinementResult=null

/**
 * Model-free macOS sandbox-exec confinement self-check (runs at startup or on demand in <150ms).
 * Verifies inside-workDir write succeeds AND outside-workDir write/data-dir read are blocked by macOS.
 */
export function runConfinementSelfCheck({dataRoot='',force=false,cliPaths=null}={}){
  if(cachedConfinementResult&&!force)return cachedConfinementResult
  if(process.platform!=='darwin'){
    cachedConfinementResult={ok:false,platform:process.platform,reason:'sandbox-exec is macOS-only; using structured-data fallback'}
    return cachedConfinementResult
  }
  if(!existsSync('/usr/bin/sandbox-exec')){
    cachedConfinementResult={ok:false,platform:'darwin',reason:'/usr/bin/sandbox-exec not found'}
    return cachedConfinementResult
  }
  const probeRoot=mkdtempSync(join(tmpdir(),'agenthub-sbcheck-'))
  try{
    const realProbe=realpathSync(probeRoot)
    const workDir=join(realProbe,'work')
    const outsideDir=join(realProbe,'outside')
    const fakeData=join(realProbe,'fakedata')
    const privTmp=join(realProbe,'tmp')
    mkdirSync(workDir,{recursive:true})
    mkdirSync(outsideDir,{recursive:true})
    mkdirSync(fakeData,{recursive:true})
    mkdirSync(privTmp,{recursive:true})
    const secretFile=join(fakeData,'secret.txt')
    writeFileSync(secretFile,'TOP_SECRET','utf8')
    const profileFile=join(realProbe,'probe.sb')
    writeFileSync(profileFile,buildMacSandboxProfile({
      workDir,
      privateTmpDir:privTmp,
      readDirs:[workDir],
      dataRoot:fakeData,
      home:'',
      allowWrite:true
    }),'utf8')
    const script=`
      const fs=require('fs');
      fs.writeFileSync(${JSON.stringify(join(workDir,'ok.txt'))},'ok');
      let outBlocked=false;
      try{fs.writeFileSync(${JSON.stringify(join(outsideDir,'escape.txt'))},'bad')}catch{outBlocked=true}
      let dataBlocked=false;
      try{fs.readFileSync(${JSON.stringify(secretFile)},'utf8')}catch{dataBlocked=true}
      console.log(JSON.stringify({outBlocked,dataBlocked}));
    `
    const res=spawnSync('/usr/bin/sandbox-exec',['-f',profileFile,process.execPath,'-e',script],{
      encoding:'utf8',
      timeout:5000
    })
    if(res.status!==0){
      cachedConfinementResult={ok:false,platform:'darwin',reason:'sandbox-exec failed: '+(res.stderr||res.stdout||'exit '+res.status).trim()}
      return cachedConfinementResult
    }
    const parsed=JSON.parse((res.stdout||'').trim()||'{}')
    let ok=Boolean(parsed.outBlocked&&parsed.dataBlocked&&existsSync(join(workDir,'ok.txt'))&&!existsSync(join(outsideDir,'escape.txt')))
    const cliChecks={}
    // N0-1 + RG-12: When real CLI paths are supplied, verify each installed CLI independently (0 model calls);
    // a single broken CLI marks ONLY its own cliChecks[agent].ok=false and never disables confinement for healthy members.
    if(ok&&cliPaths&&typeof cliPaths==='object'){
      for(const [agent,rawBin] of Object.entries(cliPaths)){
        if(!rawBin||!existsSync(rawBin))continue
        const realBin=(()=>{try{return realpathSync(rawBin)}catch{return rawBin}})()
        if(agent==='codex'){
          const cxArgs=buildCodexProfileArgs({workDir,readDirs:[workDir],dataRoot:fakeData,allowWrite:false})
          const r=spawnSync(rawBin,['sandbox','-C',workDir,...cxArgs,'-P','agenthub','--',rawBin,'--version'],{encoding:'utf8',timeout:6000})
          cliChecks.codex={ok:r.status===0,output:(r.stdout||r.stderr||'').trim().slice(0,120)}
        }else if(agent==='cursor'||agent==='antigravity'){
          const sbFile=join(realProbe,`${agent}-check.sb`)
          writeFileSync(sbFile,buildMacSandboxProfile({
            agent,workDir,privateTmpDir:privTmp,readDirs:[workDir],programPath:realBin,dataRoot:fakeData,allowWrite:true
          }),'utf8')
          const r=spawnSync('/usr/bin/sandbox-exec',['-f',sbFile,realBin,'--version'],{encoding:'utf8',cwd:workDir,env:{...process.env,TMPDIR:privTmp},timeout:6000})
          // R0-1 + R3-2: Also verify isolated start inside <dataRoot>/<project>/sessions/<room> with zero workspace dirs.
          const isoSession=join(fakeData,'p1','sessions',agent)
          mkdirSync(isoSession,{recursive:true})
          const isoSbFile=join(realProbe,`${agent}-iso-check.sb`)
          writeFileSync(isoSbFile,buildMacSandboxProfile({
            agent,workDir:'',privateTmpDir:privTmp,readDirs:[],programPath:realBin,sessionDir:isoSession,dataRoot:fakeData,allowWrite:false
          }),'utf8')
          const rIso=spawnSync('/usr/bin/sandbox-exec',['-f',isoSbFile,realBin,'--version'],{encoding:'utf8',cwd:isoSession,env:{...process.env,TMPDIR:privTmp},timeout:6000})
          const bothOk=r.status===0&&rIso.status===0
          cliChecks[agent]={ok:bothOk,output:(r.status===0?(rIso.stdout||rIso.stderr||''):(r.stdout||r.stderr||'')).trim().slice(0,120),isolatedOk:rIso.status===0}
        }
      }
    }
    const allCliOk=Object.values(cliChecks).every(c=>c.ok)
    cachedConfinementResult={ok,allCliOk,platform:'darwin',cliChecks,reason:ok?'sandbox-exec confinement verified':'confinement probe failed'}
    return cachedConfinementResult
  }catch(err){
    cachedConfinementResult={ok:false,platform:'darwin',reason:String(err?.message||err)}
    return cachedConfinementResult
  }finally{
    try{rmSync(probeRoot,{recursive:true,force:true})}catch{}
  }
}

/**
 * On Windows, inspect a .cmd wrapper script to resolve the underlying native .exe / node.exe + entry script
 * so directory paths containing & or % avoid cmd.exe shell metacharacter rejection (F27).
 */
export function resolveWindowsCmdTarget(cmdFile,readFn=readFileSync,existsFn=existsSync){
  if(typeof cmdFile!=='string'||!/\.cmd$/i.test(cmdFile))return null
  try{
    const content=readFn(cmdFile,'utf8')
    const dir=win32.dirname(cmdFile)
    // Match standard npm/pnpm shim pattern: "%dp0%\node.exe" "%dp0%\node_modules\...\cli.(js|mjs|cjs)" %* (P3-2)
    const nodeMatch=content.match(/"(?:%~dp0|%dp0%)\\([^"]+\.(?:js|mjs|cjs))"/i)
    if(nodeMatch){
      const scriptPath=win32.join(dir,nodeMatch[1])
      const bundledNode=win32.join(dir,'node.exe')
      const runner=existsFn(bundledNode)?bundledNode:process.execPath
      if(existsFn(scriptPath))return {file:runner,prefixArgs:[scriptPath]}
    }
    // Direct exe shim: "%~dp0\tool.exe" %*
    const exeMatch=content.match(/"(?:%~dp0|%dp0%)\\([^"]+\.exe)"/i)
    if(exeMatch){
      const exePath=win32.join(dir,exeMatch[1])
      if(existsFn(exePath))return {file:exePath,prefixArgs:[]}
    }
  }catch{}
  return null
}
