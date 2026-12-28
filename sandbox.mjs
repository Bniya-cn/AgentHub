/**
 * Single-owner workspace sandbox engine for AgentHub (W2: B2, B3, B4, R3, R5, R16, F12, F39).
 * Supports ordinary folders and Git repositories, APFS clonefile copying, binary files,
 * create/modify/delete/rename/mode changes, case-only renames, file-to-folder replacements,
 * unified line diffs, skipped-path blocking, off-main-thread Worker execution,
 * locked atomic write-back, and atomic one-click undo with full rollback.
 */
import {createHash,randomUUID} from 'node:crypto'
import {
  chmodSync,constants as fsConstants,copyFileSync,existsSync,lstatSync,mkdirSync,
  readdirSync,readFileSync,realpathSync,renameSync,rmdirSync,rmSync,statSync,symlinkSync,writeFileSync
} from 'node:fs'
import {dirname,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {diffLines} from './public/diff.js'
import {isBlockedWorkspaceFile} from './access.mjs'

export const DEFAULT_MAX_SANDBOX_FILES=20000
export const DEFAULT_MAX_SANDBOX_BYTES=500*1024*1024
const MAX_DIFF_TEXT_BYTES=256*1024
const MAX_DIFF_LINES_PER_FILE=160

// N2-1 + R2-1: Harmless build/cache/VCS/env folders ignored without blocking approval.
// `ALWAYS_IGNORED_BUILD_DIRS` are ignored at any depth; `OUTPUT_BUILD_DIRS` (`dist`, `build`, `out`) are
// ignored unless nested inside `src/` so source folders like `src/build/` are never dropped silently.
const ALWAYS_IGNORED_BUILD_DIRS=new Set([
  '.git','node_modules','.turbo','.cache','coverage','.next','.nuxt','__pycache__',
  'target','.pytest_cache','.venv'
])
const OUTPUT_BUILD_DIRS=new Set(['dist','build','out'])
const IGNORED_OS_FILES=new Set(['.DS_Store','Thumbs.db'])
const HOOK_AND_IDE_DIRS=new Set(['.cursor','.claude','.grok','.vscode','.idea'])

function isIgnoredBuildDir(name,rel){
  if(ALWAYS_IGNORED_BUILD_DIRS.has(name))return true
  if(OUTPUT_BUILD_DIRS.has(name))return !rel.startsWith('src/')
  return false
}

function isExcludedFromCopy(name,rel){
  return isIgnoredBuildDir(name,rel)||HOOK_AND_IDE_DIRS.has(name)||name.startsWith('.')
}

const workspaceLocks=new Map()

function sha256Buf(buf){
  return createHash('sha256').update(buf).digest('hex')
}

function relPosix(base,full){
  return relative(base,full).replaceAll('\\','/')
}

function isBinaryBuffer(buf){
  if(!buf||!buf.length)return false
  const len=Math.min(buf.length,8192)
  for(let i=0;i<len;i++){
    if(buf[i]===0)return true
  }
  try{
    new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,len))
    return false
  }catch{
    return true
  }
}

function cloneOrCopyFile(src,dst){
  try{
    copyFileSync(src,dst,fsConstants.COPYFILE_FICLONE)
  }catch{
    copyFileSync(src,dst)
  }
}

function formatBytes(n){
  if(n>=1024*1024)return (n/(1024*1024)).toFixed(1)+' MB'
  if(n>=1024)return (n/1024).toFixed(1)+' KB'
  return n+' B'
}

// P1-7: Build a real line-by-line diff snippet using diffLines for user review before approval.
function buildUnifiedTextDiff(beforeText,afterText,filePath){
  const a=typeof beforeText==='string'?beforeText:''
  const b=typeof afterText==='string'?afterText:''
  const rows=diffLines(a,b)
  const out=[`--- a/${filePath}`,`+++ b/${filePath}`]
  let shown=0
  for(let i=0;i<rows.length;i++){
    const r=rows[i]
    const nearChange=r.type!=='same'||
      (i>0&&rows[i-1].type!=='same')||
      (i+1<rows.length&&rows[i+1].type!=='same')
    if(!nearChange)continue
    const prefix=r.type==='add'?'+':r.type==='del'?' -'.trim():' '
    out.push(prefix+r.text)
    shown++
    if(shown>=MAX_DIFF_LINES_PER_FILE){
      out.push(`… (${rows.length-i-1} more lines omitted)`)
      break
    }
  }
  return out.join('\n')
}

function isCaseOnlyRename(fromPath,toPath){
  return typeof fromPath==='string'&&typeof toPath==='string'&&fromPath!==toPath&&fromPath.toLowerCase()===toPath.toLowerCase()
}

function sameInode(a,b){
  try{
    const sa=lstatSync(a)
    const sb=lstatSync(b)
    return sa.dev===sb.dev&&sa.ino===sb.ino
  }catch{
    return false
  }
}

/**
 * Scan a workspace directory enforcing file count and byte size limits cleanly (F39).
 * Never truncates silently; throws an actionable error naming the largest top-level folders.
 */
function scanWorkspaceTree(rootDir,{maxFiles=DEFAULT_MAX_SANDBOX_FILES,maxBytes=DEFAULT_MAX_SANDBOX_BYTES}={}){
  const files=[]
  const folderStats=new Map()
  let totalBytes=0

  function addFolderStat(topFolder,bytes){
    const cur=folderStats.get(topFolder)||{files:0,bytes:0}
    cur.files++
    cur.bytes+=bytes
    folderStats.set(topFolder,cur)
  }

  function formatTopFolders(){
    return [...folderStats.entries()]
      .sort((a,b)=>b[1].bytes-a[1].bytes||b[1].files-a[1].files)
      .slice(0,5)
      .map(([name,st])=>`${name} (${st.files} 个文件, ${formatBytes(st.bytes)})`)
      .join('；')
  }

  function walk(curDir,depth){
    if(depth>30)return
    let entries
    try{entries=readdirSync(curDir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(entry.isSymbolicLink())continue
      if(entry.isDirectory()){
        const relDir=relPosix(rootDir,join(curDir,entry.name))
        if(isExcludedFromCopy(entry.name,relDir))continue
        walk(join(curDir,entry.name),depth+1)
      }else if(entry.isFile()){
        if(entry.name.startsWith('.'))continue
        const full=join(curDir,entry.name)
        const rel=relPosix(rootDir,full)
        if(isBlockedWorkspaceFile(rel))continue
        let st
        try{st=lstatSync(full)}catch{continue}
        if(!st.isFile()||st.isSymbolicLink())continue
        const topFolder=rel.includes('/')?rel.split('/')[0]+'/':'(根目录)'
        addFolderStat(topFolder,st.size)
        totalBytes+=st.size
        files.push({rel,full,size:st.size,mode:st.mode&0o777})
        if(files.length>maxFiles||totalBytes>maxBytes){
          const reason=files.length>maxFiles
            ?`文件数量超过沙盒上限（>${maxFiles} 个）`
            :`总大小超过沙盒上限（>${formatBytes(maxBytes)}）`
          throw Error(`工作区体积超出安全副本限制：${reason}。已停止复制以防静默截断。占用最大的目录：${formatTopFolders()}`)
        }
      }
    }
  }

  walk(rootDir,0)
  return {files,totalBytes}
}

/**
 * Create a clean per-task sandbox copy at <sandboxRoot>/work with baseline file hashes
 * and read-only node_modules symlink if present (B4, R3, R16, F39).
 */
export function createWorkspaceSandbox({workspaceDir,sandboxRoot,maxFiles=DEFAULT_MAX_SANDBOX_FILES,maxBytes=DEFAULT_MAX_SANDBOX_BYTES}){
  const realWs=realpathSync(workspaceDir)
  rmSync(sandboxRoot,{recursive:true,force:true})
  const workDir=join(sandboxRoot,'work')
  const tmpDir=join(sandboxRoot,'tmp')
  const undoDir=join(sandboxRoot,'undo')
  mkdirSync(workDir,{recursive:true,mode:0o700})
  mkdirSync(tmpDir,{recursive:true,mode:0o700})
  mkdirSync(undoDir,{recursive:true,mode:0o700})

  const {files,totalBytes}=scanWorkspaceTree(realWs,{maxFiles,maxBytes})
  const baseline={}
  for(const item of files){
    const dst=join(workDir,item.rel)
    mkdirSync(dirname(dst),{recursive:true})
    cloneOrCopyFile(item.full,dst)
    try{chmodSync(dst,item.mode)}catch{}
    // The baseline describes the copy. An independent edit between clone and hash is a conflict.
    const buf=readFileSync(dst)
    baseline[item.rel]={
      hash:sha256Buf(buf),
      size:buf.length,
      mode:item.mode,
      binary:isBinaryBuffer(buf)
    }
  }

  // Link node_modules read-only when present so local project tools still resolve dependencies.
  const srcNm=join(realWs,'node_modules')
  if(statSync(srcNm,{throwIfNoEntry:false})?.isDirectory()){
    try{symlinkSync(srcNm,join(workDir,'node_modules'),process.platform==='win32'?'junction':'dir')}catch{}
  }

  const manifest={workspaceDir:realWs,workDir,tmpDir,undoDir,createdAt:Date.now(),fileCount:files.length,totalBytes,baseline}
  writeFileSync(join(sandboxRoot,'baseline.json'),JSON.stringify(manifest),'utf8')
  return manifest
}

// A directory recreated at the same path must not inherit the old write permission.
export function workspaceIdentity(dir){
  const real=realpathSync(dir)
  const stat=lstatSync(real,{bigint:true})
  if(!stat.isDirectory())throw Error('已关联的工作区不再是有效目录。')
  return sha256Buf(JSON.stringify([real,String(stat.dev),String(stat.ino),String(stat.birthtimeNs)]))
}

// Validate the directory and immutable manifest before reusing a partial work copy.
export function workspaceSandboxStamp({sandboxRoot,workspaceDir}){
  try{
    const workDir=join(sandboxRoot,'work')
    const path=join(sandboxRoot,'baseline.json')
    if(!lstatSync(sandboxRoot).isDirectory()||!lstatSync(workDir).isDirectory()||!lstatSync(path).isFile())throw Error()
    const raw=readFileSync(path)
    const manifest=JSON.parse(raw)
    if(manifest.workspaceDir!==realpathSync(workspaceDir)||manifest.workDir!==workDir||
      !manifest.baseline||Object.keys(manifest.baseline).length!==manifest.fileCount)throw Error()
    return sha256Buf(sha256Buf(raw)+workspaceIdentity(workDir))
  }catch{
    throw Error('工作副本或基线缺失、损坏或与当前工作区不符，已停止操作。')
  }
}

/**
 * Compare <sandboxRoot>/work against the baseline manifest.
 * Supports create, modify, delete, rename, binary files, file modes, unified text diffs (P1-7),
 * and detects hidden/excluded path changes as skippedChanges to block silent loss (P2-3).
 */
export function diffWorkspaceSandbox({sandboxRoot,baseline:explicitBaseline=null}){
  const manifestPath=join(sandboxRoot,'baseline.json')
  const manifest=explicitBaseline?{baseline:explicitBaseline,workDir:join(sandboxRoot,'work'),workspaceDir:''}:JSON.parse(readFileSync(manifestPath,'utf8'))
  const workDir=join(sandboxRoot,'work')
  if(manifest.workDir!==workDir||!manifest.baseline||!lstatSync(workDir).isDirectory())throw Error('工作副本或基线异常，无法核对差异。')
  const baseline=manifest.baseline
  const origWs=manifest.workspaceDir||''

  const current={}
  const skippedChanges=[]
  const ignoredChanges=[]
  const recordIgnored=(path,reason)=>{
    if(ignoredChanges.length<50)ignoredChanges.push({path,reason})
  }

  function walk(curDir,depth,inSkippedDir=false){
    if(depth>30)return
    const entries=readdirSync(curDir,{withFileTypes:true})
    for(const entry of entries){
      const full=join(curDir,entry.name)
      const rel=relPosix(workDir,full)
      // P2-3: Never silently drop new/replaced symlinks inside workDir (ignore only our own root node_modules link).
      if(entry.isSymbolicLink()){
        if(depth===0&&entry.name==='node_modules')continue
        skippedChanges.push({
          op:'skipped',
          path:rel,
          size:0,
          reason:'沙盒中新增或替换了符号链接（已阻止自动写回）'
        })
        continue
      }
      if(entry.isDirectory()){
        // N2-1 + R2-1: Ignore build/cache/env dirs cleanly (with non-blocking note), while keeping src/build/ tracked as source!
        if(isIgnoredBuildDir(entry.name,rel)){
          if(entry.name!=='node_modules'&&entry.name!=='.git')recordIgnored(rel+'/','构建或缓存目录（已忽略，不阻止审批）')
          continue
        }
        const dirExcluded=inSkippedDir||HOOK_AND_IDE_DIRS.has(entry.name)||entry.name.startsWith('.')
        walk(full,depth+1,dirExcluded)
      }else if(entry.isFile()){
        if(IGNORED_OS_FILES.has(entry.name)){
          recordIgnored(rel,'系统元文件（已忽略，不阻止审批）')
          continue
        }
        const st=lstatSync(full)
        if(!st.isFile()||st.isSymbolicLink())continue
        // P2-3: Never silently drop new/modified dotfiles, CI files, or protected paths.
        if(inSkippedDir||entry.name.startsWith('.')||isBlockedWorkspaceFile(rel)){
          skippedChanges.push({
            op:'skipped',
            path:rel,
            size:st.size,
            reason:entry.name.startsWith('.')||inSkippedDir?'隐藏目录/点文件改动（需人工核对，已阻止自动写回）':'受保护路径改动（已阻止自动写回）'
          })
          continue
        }
        const buf=readFileSync(full)
        current[rel]={
          hash:sha256Buf(buf),
          size:buf.length,
          mode:st.mode&0o777,
          binary:isBinaryBuffer(buf),
          buf
        }
      }
    }
  }
  walk(workDir,0,false)

  const readOriginalText=rel=>{
    if(!origWs)return null
    try{
      const full=resolve(origWs,rel)
      if(!full.startsWith(origWs+sep))return null
      const st=lstatSync(full,{throwIfNoEntry:false})
      if(!st||!st.isFile()||st.isSymbolicLink()||st.size>MAX_DIFF_TEXT_BYTES)return null
      const buf=readFileSync(full)
      if(isBinaryBuffer(buf))return null
      return buf.toString('utf8')
    }catch{
      return null
    }
  }

  const deleted=[]
  const created=[]
  const modified=[]

  for(const [rel,base] of Object.entries(baseline)){
    const cur=current[rel]
    if(!cur){
      deleted.push({rel,base})
    }else if(cur.hash!==base.hash||cur.mode!==base.mode){
      modified.push({rel,base,cur})
    }
  }
  for(const [rel,cur] of Object.entries(current)){
    if(!Object.hasOwn(baseline,rel)){
      created.push({rel,cur})
    }
  }

  // Pair identical-hash delete + create into clean `rename` entries.
  const renames=[]
  const matchedDeleted=new Set()
  const matchedCreated=new Set()
  for(let di=0;di<deleted.length;di++){
    for(let ci=0;ci<created.length;ci++){
      if(matchedCreated.has(ci))continue
      if(deleted[di].base.hash===created[ci].cur.hash&&deleted[di].base.size===created[ci].cur.size){
        matchedDeleted.add(di)
        matchedCreated.add(ci)
        renames.push({
          op:'rename',
          fromPath:deleted[di].rel,
          path:created[ci].rel,
          beforeHash:deleted[di].base.hash,
          afterHash:created[ci].cur.hash,
          beforeMode:deleted[di].base.mode,
          afterMode:created[ci].cur.mode,
          binary:created[ci].cur.binary,
          size:created[ci].cur.size,
          diff:`rename from ${deleted[di].rel}\nrename to ${created[ci].rel}`
        })
        break
      }
    }
  }

  const changes=[]
  for(const r of renames)changes.push(r)
  for(let di=0;di<deleted.length;di++){
    if(matchedDeleted.has(di))continue
    const d=deleted[di]
    const beforeText=!d.base.binary?readOriginalText(d.rel):null
    changes.push({
      op:'delete',
      path:d.rel,
      beforeHash:d.base.hash,
      beforeMode:d.base.mode,
      binary:d.base.binary,
      size:d.base.size,
      diff:d.base.binary?`[删除二进制文件 ${formatBytes(d.base.size)}]`:(beforeText!==null?buildUnifiedTextDiff(beforeText,'',d.rel):`--- a/${d.rel}\n+++ /dev/null`)
    })
  }
  for(let ci=0;ci<created.length;ci++){
    if(matchedCreated.has(ci))continue
    const c=created[ci]
    const afterText=!c.cur.binary&&c.cur.size<=MAX_DIFF_TEXT_BYTES?c.cur.buf.toString('utf8'):null
    changes.push({
      op:'create',
      path:c.rel,
      afterHash:c.cur.hash,
      afterMode:c.cur.mode,
      binary:c.cur.binary,
      size:c.cur.size,
      preview:c.cur.binary?`[二进制文件 ${formatBytes(c.cur.size)}]`:c.cur.buf.toString('utf8').slice(0,2000),
      diff:c.cur.binary?`[新增二进制文件 ${formatBytes(c.cur.size)}]`:(afterText!==null?buildUnifiedTextDiff('',afterText,c.rel):`[新增文本文件 ${formatBytes(c.cur.size)}]`)
    })
  }
  for(const m of modified){
    const binary=m.base.binary||m.cur.binary
    const beforeText=!binary?readOriginalText(m.rel):null
    const afterText=!binary&&m.cur.size<=MAX_DIFF_TEXT_BYTES?m.cur.buf.toString('utf8'):null
    changes.push({
      op:'modify',
      path:m.rel,
      beforeHash:m.base.hash,
      afterHash:m.cur.hash,
      beforeMode:m.base.mode,
      afterMode:m.cur.mode,
      binary,
      size:m.cur.size,
      diff:binary
        ?`[修改二进制文件 ${formatBytes(m.cur.size)}]`
        :(beforeText!==null&&afterText!==null?buildUnifiedTextDiff(beforeText,afterText,m.rel):`[修改文本文件 ${formatBytes(m.cur.size)}]`)
    })
  }

  changes.sort((a,b)=>a.path.localeCompare(b.path))
  skippedChanges.sort((a,b)=>a.path.localeCompare(b.path))
  ignoredChanges.sort((a,b)=>a.path.localeCompare(b.path))
  return {
    changed:changes.length>0,
    changes,
    skippedChanges,
    ignoredChanges,
    summary:{
      total:changes.length,
      created:changes.filter(c=>c.op==='create').length,
      modified:changes.filter(c=>c.op==='modify').length,
      deleted:changes.filter(c=>c.op==='delete').length,
      renamed:changes.filter(c=>c.op==='rename').length,
      binary:changes.filter(c=>c.binary).length,
      skipped:skippedChanges.length,
      ignored:ignoredChanges.length
    }
  }
}

function safeLstat(p){
  try{return lstatSync(p)}catch(e){if(e?.code==='ENOENT'||e?.code==='ENOTDIR')return null;throw e}
}

function checkNoSymlinkEscape(rootDir,targetPath,{pendingDeleteSet=null}={}){
  const resolved=resolve(rootDir,targetPath)
  if(resolved!==rootDir&&!resolved.startsWith(rootDir+sep)){
    throw Error('目标路径超出工作区范围：'+targetPath)
  }
  const rel=relative(rootDir,resolved)
  const parts=rel.split(sep).filter(Boolean)
  let cur=rootDir
  const missingDirs=[]
  for(let i=0;i<parts.length-1;i++){
    cur=join(cur,parts[i])
    const st=safeLstat(cur)
    if(!st){
      missingDirs.push(cur)
    }else if(st.isSymbolicLink()){
      throw Error('路径包含符号链接：'+targetPath)
    }else if(!st.isDirectory()){
      // P3-6: Allow file -> folder replacement if that exact file is scheduled for deletion in this same batch!
      const curRel=relPosix(rootDir,cur)
      if(pendingDeleteSet&&pendingDeleteSet.has(curRel)){
        missingDirs.push(cur)
      }else{
        throw Error('路径包含非目录占位文件：'+targetPath)
      }
    }
  }
  return {resolved,missingDirs}
}

function readApprovedCandidate(workDir,change){
  const {resolved}=checkNoSymlinkEscape(workDir,change.path)
  const st=safeLstat(resolved)
  if(!st?.isFile()||((st.mode&0o777)!==change.afterMode&&change.afterMode!==undefined)){
    throw Error('沙盒文件类型或权限与审批快照不一致：'+change.path)
  }
  const bytes=readFileSync(resolved)
  if(sha256Buf(bytes)!==change.afterHash)throw Error('沙盒文件内容与审批快照不一致：'+change.path)
  return bytes
}

function replaceBufferAtomic(target,buf,mode=0o644){
  const tmp=target+'.agenthub-'+randomUUID()
  try{
    writeFileSync(tmp,buf,{flag:'wx',mode:0o600})
    chmodSync(tmp,mode)
    renameSync(tmp,target)
  }finally{
    rmSync(tmp,{force:true})
  }
}

function renameCaseSafe(src,dst){
  if(src.toLowerCase()===dst.toLowerCase()&&src!==dst){
    const mid=src+'.agenthub-case-'+randomUUID().slice(0,8)
    renameSync(src,mid)
    try{
      renameSync(mid,dst)
    }catch(err){
      try{renameSync(mid,src)}catch{}
      throw err
    }
    return
  }
  renameSync(src,dst)
}

function directoryFullyDeleted(rootDir,dirFull,pendingDeleteSet){
  // N3-3: Verify every file inside dirFull is scheduled for deletion in pendingDeleteSet (no unexpected survivors or symlinks).
  let ok=true
  function walk(cur,depth){
    if(!ok||depth>30)return
    let entries
    try{entries=readdirSync(cur,{withFileTypes:true})}catch{ok=false;return}
    for(const e of entries){
      if(e.isSymbolicLink()){ok=false;return}
      const full=join(cur,e.name)
      if(e.isDirectory()){
        walk(full,depth+1)
      }else if(e.isFile()){
        const rel=relPosix(rootDir,full)
        if(!pendingDeleteSet.has(rel)){ok=false;return}
      }
    }
  }
  walk(dirFull,0)
  return ok
}

function removeEmptyDirTree(dirFull){
  if(!existsSync(dirFull))return
  for(const e of readdirSync(dirFull,{withFileTypes:true})){
    if(e.isDirectory())removeEmptyDirTree(join(dirFull,e.name))
  }
  rmdirSync(dirFull)
}

/**
 * Acquire per-workspace exclusive lock ONLY during write-back (B3), verify every original file
 * matches baseline hash, preserve original backups in <sandboxRoot>/undo, and apply atomically.
 * Supports case-only renames and file <-> folder replacements (P3-6 + N3-3), and rejects skippedChanges (P2-3).
 */
export function applySandboxWriteBack({workspaceDir,sandboxRoot,changes,skippedChanges=[]}){
  const realWs=realpathSync(workspaceDir)
  if(workspaceLocks.get(realWs))throw Error('该工作区正在执行写回操作，请稍候重试。')
  if(Array.isArray(skippedChanges)&&skippedChanges.length){
    throw Error('工作区沙盒包含未展示的隐藏/排除路径改动（'+skippedChanges.slice(0,3).map(s=>s.path).join('、')+'），已阻止自动写回。')
  }
  if(!Array.isArray(changes)||!changes.length)throw Error('没有可写回的变更。')

  workspaceLocks.set(realWs,true)
  const workDir=join(sandboxRoot,'work')
  const undoDir=join(sandboxRoot,'undo')
  try{
    mkdirSync(undoDir,{recursive:true,mode:0o700})
    if(!lstatSync(undoDir).isDirectory())throw Error('撤回目录无效，已停止写回。')
    // P3-6 + N3-3: Process deletes before creates/renames so file <-> directory replacements succeed cleanly.
    const opOrder={delete:0,modify:1,rename:2,create:3}
    const orderedChanges=[...changes].sort((a,b)=>(opOrder[a?.op]??9)-(opOrder[b?.op]??9))
    const pendingDeleteSet=new Set(orderedChanges.filter(c=>c?.op==='delete').map(c=>c.path))

    // Phase 1: Validate every path and verify originals are unchanged since snapshot.
    const plan=[]
    for(const c of orderedChanges){
      if(!c||typeof c.path!=='string'||isBlockedWorkspaceFile(c.path)){
        throw Error('包含受保护或无效文件路径：'+(c?.path||''))
      }
      const dstInfo=checkNoSymlinkEscape(realWs,c.path,{pendingDeleteSet})
      if(c.op==='create'){
        const existingSt=safeLstat(dstInfo.resolved)
        let replaceDir=false
        if(existingSt){
          if(existingSt.isDirectory()&&!existingSt.isSymbolicLink()&&directoryFullyDeleted(realWs,dstInfo.resolved,pendingDeleteSet)){
            replaceDir=true
          }else if(!pendingDeleteSet.has(c.path)){
            throw Error('目标文件已存在，已取消整批写回：'+c.path)
          }
        }
        const srcBuf=readApprovedCandidate(workDir,c)
        plan.push({c,dst:dstInfo.resolved,missingDirs:dstInfo.missingDirs,srcBuf,replaceDir})
      }else if(c.op==='modify'){
        const st=lstatSync(dstInfo.resolved,{throwIfNoEntry:false})
        if(!st||st.isSymbolicLink()||!st.isFile())throw Error('原文件缺失或已变为链接，已取消写回：'+c.path)
        const origBuf=readFileSync(dstInfo.resolved)
        if(sha256Buf(origBuf)!==c.beforeHash||c.beforeMode!==undefined&&(st.mode&0o777)!==c.beforeMode)throw Error('原文件已被外部修改，已取消整批写回：'+c.path)
        const srcBuf=readApprovedCandidate(workDir,c)
        plan.push({c,dst:dstInfo.resolved,origBuf,origMode:st.mode&0o777,srcBuf})
      }else if(c.op==='delete'){
        const st=lstatSync(dstInfo.resolved,{throwIfNoEntry:false})
        if(!st||st.isSymbolicLink()||!st.isFile())throw Error('待删除的原文件已变化，已取消写回：'+c.path)
        const origBuf=readFileSync(dstInfo.resolved)
        if(sha256Buf(origBuf)!==c.beforeHash||c.beforeMode!==undefined&&(st.mode&0o777)!==c.beforeMode)throw Error('待删除的原文件已被外部修改，已取消写回：'+c.path)
        plan.push({c,dst:dstInfo.resolved,origBuf,origMode:st.mode&0o777})
      }else if(c.op==='rename'){
        readApprovedCandidate(workDir,c)
        const srcInfo=checkNoSymlinkEscape(realWs,c.fromPath,{pendingDeleteSet})
        const st=lstatSync(srcInfo.resolved,{throwIfNoEntry:false})
        if(!st||st.isSymbolicLink()||!st.isFile())throw Error('待重命名的原文件缺失，已取消写回：'+c.fromPath)
        const caseOnly=isCaseOnlyRename(c.fromPath,c.path)&&sameInode(srcInfo.resolved,dstInfo.resolved)
        if(!caseOnly&&lstatSync(dstInfo.resolved,{throwIfNoEntry:false})){
          throw Error('重命名目标已存在，已取消写回：'+c.path)
        }
        const origBuf=readFileSync(srcInfo.resolved)
        if(sha256Buf(origBuf)!==c.beforeHash||c.beforeMode!==undefined&&(st.mode&0o777)!==c.beforeMode)throw Error('待重命名的原文件已被外部修改，已取消写回：'+c.fromPath)
        plan.push({c,src:srcInfo.resolved,dst:dstInfo.resolved,missingDirs:dstInfo.missingDirs,origBuf,origMode:st.mode&0o777})
      }else{
        throw Error('不支持的变更操作：'+c.op)
      }
    }

    // Phase 2: Save undo backups and apply atomically with full rollback on error.
    const applied=[]
    const createdDirs=[]
    const createdDirSet=new Set()
    const undoEntries=[]

    try{
      for(let i=0;i<plan.length;i++){
        const item=plan[i]
        const {c}=item
        let backupFile=''
        if(item.origBuf){
          backupFile=join(undoDir,`orig-${i}.bin`)
          replaceBufferAtomic(backupFile,item.origBuf,0o600)
        }
        if(c.op==='create'){
          if(item.replaceDir){
            removeEmptyDirTree(item.dst)
          }
          for(const d of item.missingDirs){
            if(!lstatSync(d,{throwIfNoEntry:false})){
              mkdirSync(d)
              if(!createdDirSet.has(d)){createdDirSet.add(d);createdDirs.push(d)}
            }
          }
          writeFileSync(item.dst,item.srcBuf,{flag:'wx',mode:c.afterMode||0o644})
          try{chmodSync(item.dst,c.afterMode||0o644)}catch{}
        }else if(c.op==='modify'){
          replaceBufferAtomic(item.dst,item.srcBuf,c.afterMode||item.origMode)
        }else if(c.op==='delete'){
          rmSync(item.dst)
        }else if(c.op==='rename'){
          for(const d of item.missingDirs){
            if(!lstatSync(d,{throwIfNoEntry:false})){
              mkdirSync(d)
              if(!createdDirSet.has(d)){createdDirSet.add(d);createdDirs.push(d)}
            }
          }
          renameCaseSafe(item.src,item.dst)
          if(c.afterMode)try{chmodSync(item.dst,c.afterMode)}catch{}
        }
        applied.push(item)
        undoEntries.push({
          op:c.op,
          path:c.path,
          fromPath:c.fromPath||'',
          afterHash:c.afterHash||'',
          beforeHash:c.beforeHash||'',
          origMode:item.origMode||0o644,
          afterMode:c.afterMode||item.origMode||0o644,
          backupFile
        })
      }
      // A failed undo receipt is a failed write, not a successful but irreversible change.
      const undoRecord={workspaceDir:realWs,appliedAt:Date.now(),createdDirs:createdDirs.map(d=>relPosix(realWs,d)),entries:undoEntries}
      replaceBufferAtomic(join(undoDir,'record.json'),JSON.stringify(undoRecord),0o600)
      return undoRecord
    }catch(err){
      // Remove new files and their directories before restoring deleted files of the same name.
      const failures=[]
      const restore=(rel,operation)=>{
        try{operation()}catch{failures.push(rel)}
      }
      for(const item of applied.reverse()){
        if(item.c.op==='delete')continue
        restore(item.c.path,()=>{
          if(item.c.op==='create')rmSync(item.dst,{force:true})
          else if(item.c.op==='modify')replaceBufferAtomic(item.dst,item.origBuf,item.origMode)
          else if(item.c.op==='rename'){
            renameCaseSafe(item.dst,item.src)
            chmodSync(item.src,item.origMode)
          }
        })
      }
      for(const dir of createdDirs.reverse()){
        if(safeLstat(dir))restore(relPosix(realWs,dir),()=>rmdirSync(dir))
      }
      for(const item of applied){
        if(item.c.op==='delete')restore(item.c.path,()=>{
          mkdirSync(dirname(item.dst),{recursive:true})
          replaceBufferAtomic(item.dst,item.origBuf,item.origMode)
        })
      }
      if(failures.length)throw Error('写回失败且部分文件未能还原，请先核对原目录与备份：'+failures.slice(0,5).join('、'))
      throw err
    }

  }finally{
    workspaceLocks.delete(realWs)
  }
}

/**
 * Revert a previously approved write-back atomically while written files remain unmodified.
 * Re-validates parent directories against symlink escapes AND rolls back cleanly on any mid-undo error (P2-4).
 */
export function undoSandboxWriteBack({workspaceDir,sandboxRoot,undoRecord:explicitRecord=null,expectedRecordHash=''}){
  const realWs=realpathSync(workspaceDir)
  if(workspaceLocks.get(realWs))throw Error('该工作区正在执行写回操作，请稍候重试。')
  const undoDir=join(sandboxRoot,'undo')
  const recordPath=join(undoDir,'record.json')
  if(!lstatSync(undoDir).isDirectory()||!explicitRecord&&!lstatSync(recordPath).isFile())throw Error('撤回记录无效，已停止。')
  const record=explicitRecord||JSON.parse(readFileSync(recordPath,'utf8'))
  if(record.workspaceDir!==realWs||expectedRecordHash&&sha256Buf(JSON.stringify(record))!==expectedRecordHash){
    throw Error('撤回记录与批准写回时不一致。')
  }
  const entries=record?.entries||[]
  if(!entries.length)throw Error('没有可撤回的变更记录。')

  workspaceLocks.set(realWs,true)
  try{
    const createdDirRelSet=new Set(record.createdDirs||[])
    const createdFileRelSet=new Set(entries.filter(e=>e.op==='create').map(e=>e.path))
    // Phase 1: Re-check every parent folder for symlink escape AND verify post-write files are unchanged.
    const prepared=[]
    for(let i=entries.length-1;i>=0;i--){
      const e=entries[i]
      // Check path escapes and symlinks before touching disk (P2-4 + N3-3: allow parent path that is a created file being reverted).
      const allowReverting=new Set([...createdDirRelSet,...createdFileRelSet])
      const dstInfo=checkNoSymlinkEscape(realWs,e.path,{pendingDeleteSet:allowReverting})
      const dst=dstInfo.resolved
      let postBuf=null
      let srcInfo=null
      if(e.op==='create'||e.op==='modify'||e.op==='rename'){
        const st=lstatSync(dst,{throwIfNoEntry:false})
        if(!st||st.isSymbolicLink()||!st.isFile())throw Error('已写回文件缺失或变化，已取消撤回：'+e.path)
        postBuf=readFileSync(dst)
        if(sha256Buf(postBuf)!==e.afterHash||e.afterMode!==undefined&&(st.mode&0o777)!==e.afterMode)throw Error('已写回文件被后续修改，已取消撤回：'+e.path)
      }
      if(e.op==='delete'){
        const existing=safeLstat(dst)
        if(existing&&!(existing.isDirectory()&&createdDirRelSet.has(e.path))){
          throw Error('原删除位置已有新文件，已取消撤回：'+e.path)
        }
      }
      if(e.op==='rename'){
        srcInfo=checkNoSymlinkEscape(realWs,e.fromPath,{pendingDeleteSet:createdDirRelSet})
        const caseOnly=isCaseOnlyRename(e.fromPath,e.path)&&sameInode(dst,srcInfo.resolved)
        if(!caseOnly&&lstatSync(srcInfo.resolved,{throwIfNoEntry:false})){
          throw Error('原路径已有新文件，已取消撤回：'+e.fromPath)
        }
      }
      let origBuf=null
      if(e.op==='modify'||e.op==='delete'){
        if(e.backupFile!==join(undoDir,'orig-'+i+'.bin')||!lstatSync(e.backupFile).isFile())throw Error('撤回备份路径异常。')
        origBuf=readFileSync(e.backupFile)
        if(sha256Buf(origBuf)!==e.beforeHash)throw Error('撤回备份内容已变化，已取消整批撤回：'+e.path)
      }
      prepared.push({e,dst,src:srcInfo?.resolved||'',postBuf,origBuf})
    }

    // Phase 2: Restore in reverse order with full rollback if any step fails (P2-4).
    // Remove created files/renames first, remove empty createdDirs, then restore deleted files.
    const reverted=[]
    const removedCreatedDirs=[]
    try{
      // Step 2a: revert creates, modifies, renames
      for(const item of prepared){
        const {e,dst,src,origBuf}=item
        if(e.op==='delete')continue
        if(e.op==='create'){
          rmSync(dst,{force:true})
        }else if(e.op==='modify'){
          checkNoSymlinkEscape(realWs,e.path)
          replaceBufferAtomic(dst,origBuf,e.origMode)
        }else if(e.op==='rename'){
          checkNoSymlinkEscape(realWs,e.fromPath)
          mkdirSync(dirname(src),{recursive:true})
          renameCaseSafe(dst,src)
          try{chmodSync(src,e.origMode)}catch{}
        }
        reverted.push(item)
      }
      // Step 2b: remove empty directories created during apply (needed before restoring a deleted file of the same name)
      for(let j=(record.createdDirs||[]).length-1;j>=0;j--){
        const relDir=record.createdDirs[j]
        const fullDir=resolve(realWs,relDir)
        try{
          rmdirSync(fullDir)
          removedCreatedDirs.push(fullDir)
        }catch{}
      }
      // Step 2c: restore deleted files
      for(const item of prepared){
        const {e,dst,origBuf}=item
        if(e.op!=='delete')continue
        checkNoSymlinkEscape(realWs,e.path)
        mkdirSync(dirname(dst),{recursive:true})
        replaceBufferAtomic(dst,origBuf,e.origMode)
        reverted.push(item)
      }
    }catch(err){
      // Roll back every already-reverted item so undo is strictly all-or-nothing (P2-4).
      for(let k=reverted.length-1;k>=0;k--){
        const item=reverted[k]
        try{
          if(item.e.op==='delete'){
            rmSync(item.dst,{force:true})
          }
        }catch{}
      }
      for(let d=removedCreatedDirs.length-1;d>=0;d--){
        try{mkdirSync(removedCreatedDirs[d],{recursive:true})}catch{}
      }
      for(let k=reverted.length-1;k>=0;k--){
        const item=reverted[k]
        try{
          if(item.e.op==='create'){
            mkdirSync(dirname(item.dst),{recursive:true})
            replaceBufferAtomic(item.dst,item.postBuf,item.e.afterMode||0o644)
          }else if(item.e.op==='modify'){
            replaceBufferAtomic(item.dst,item.postBuf,item.e.afterMode||item.e.origMode||0o644)
          }else if(item.e.op==='rename'){
            mkdirSync(dirname(item.dst),{recursive:true})
            renameCaseSafe(item.src,item.dst)
          }
        }catch{}
      }
      throw err
    }

    return {ok:true,reverted:entries.length}
  }finally{
    workspaceLocks.delete(realWs)
  }
}

export function formatSandboxDiffSummary(changes,skippedChanges=[]){
  const blocks=[]
  if(Array.isArray(skippedChanges)&&skippedChanges.length){
    blocks.push('[已阻止写回的隐藏/排除路径改动]\n'+skippedChanges.map(s=>`! ${s.path} (${s.reason})`).join('\n'))
  }
  if(Array.isArray(changes)&&changes.length){
    for(const c of changes.slice(0,40)){
      const head=c.op==='rename'?`R ${c.fromPath} -> ${c.path}`:`${{create:'A',modify:'M',delete:'D'}[c.op]||'?'} ${c.path}${c.binary?' (binary)':''}`
      blocks.push(c.diff?`${head}\n${c.diff}`:head)
    }
    if(changes.length>40)blocks.push(`… 共 ${changes.length} 个文件变更`)
  }
  return blocks.join('\n\n')
}

// --- Off-main-thread Worker execution for large sandbox copy/diff (P2-10) ---
if(!isMainThread&&workerData?.role==='agenthub-sandbox-worker'){
  try{
    const {op,args}=workerData
    const result=op==='create'
      ?createWorkspaceSandbox(args)
      :op==='diff'
      ?diffWorkspaceSandbox(args)
      :null
    parentPort.postMessage({ok:true,result})
  }catch(err){
    parentPort.postMessage({ok:false,error:String(err?.message||err)})
  }
}

function runInSandboxWorker(op,args){
  return new Promise((resolveRun,rejectRun)=>{
    const worker=new Worker(fileURLToPath(import.meta.url),{
      workerData:{role:'agenthub-sandbox-worker',op,args}
    })
    let done=false
    worker.on('message',msg=>{
      if(done)return
      done=true
      if(msg?.ok)resolveRun(msg.result)
      else rejectRun(Error(msg?.error||'sandbox worker failed'))
    })
    worker.on('error',err=>{
      if(done)return
      done=true
      rejectRun(err)
    })
    worker.on('exit',code=>{
      if(done)return
      done=true
      rejectRun(Error(`sandbox worker exited (${code})`))
    })
  })
}

export function createWorkspaceSandboxAsync(args){
  return runInSandboxWorker('create',args)
}

export function diffWorkspaceSandboxAsync(args){
  return runInSandboxWorker('diff',args)
}
