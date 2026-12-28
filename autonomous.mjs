import {join,resolve,relative,dirname,sep} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {spawn,spawnSync} from 'node:child_process'
import {mkdirSync,readdirSync,readFileSync,writeFileSync,lstatSync,realpathSync,rmSync,rmdirSync} from 'node:fs'
import {windows,stopProcess} from './platform.mjs'
import {folder,readRef,safePath,protectedDoc,isGitMarker,replaceFile,blocked,relativeFile,isTestFile} from './refs.mjs'
import {threeWayMerge,formatMergeConflicts} from './team.mjs'
export {unifiedDiff,formatBatchDiffs,truncateDiffNotice} from './public/diff.js'

const hash=s=>createHash('sha256').update(s).digest('hex')
const textOk=(s,max=65536)=>typeof s==='string'&&s.trim().length>0&&!s.includes('\0')&&Buffer.byteLength(s,'utf8')<=max
const pnpmProtectedRe=/(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|vitest\.config\.[cm]?[jt]s|tsconfig(?:\.[^/]+)?\.json)$|(?:^|\/)(?:tests?\/.+\.test\.[cm]?[jt]sx?|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?)$/i

function makeReporterSource(tag){
  return `const TAG=${JSON.stringify(tag)}
export default async function* reporter(source){
  for await(const event of source){
    if(event.type==='test:pass'||event.type==='test:fail'){
      const d=event.data||{}
      const err=d.details?.error
      yield '\\n'+TAG+JSON.stringify({
        type:event.type,
        name:typeof d.name==='string'?d.name:'',
        file:typeof d.file==='string'?d.file:'',
        nesting:typeof d.nesting==='number'?d.nesting:0,
        skip:Boolean(d.skip),
        todo:Boolean(d.todo),
        kind:d.details?.type||'test',
        cancelled:Boolean(err?.failureType==='cancelledByParent'||err?.failureType==='testCodeFailure'&&err?.cause?.name==='AbortError')
      })+'\\n'
    }
  }
  yield '\\n'+TAG+JSON.stringify({type:'summary',done:true})+'\\n'
}
`
}

export function checkJs(code,type){
  const env=process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}
  return spawnSync(process.execPath,['--check','--input-type='+type,'-'],{input:code,encoding:'utf8',timeout:5000,env,windowsHide:true})
}

function checkJsSyntax(code,name,before){
  const run=checkJs
  let type=/\.cjs$/i.test(name)?'commonjs':'module'
  let res=run(code,type)
  if(res.status!==0&&/\.js$/i.test(name)&&typeof before==='string'){
    if(run(before,'module').status!==0&&run(before,'commonjs').status===0)res=run(code,'commonjs')
  }
  if(res.status!==0)return (res.stderr||res.error?.message||'未能执行检查').slice(0,350)
  return ''
}

function safeDirRel(rel){
  return typeof rel==='string'&&rel.length>0&&rel.length<=500&&!rel.includes(':')&&!/[\x00-\x1f\\]/.test(rel)
    &&rel.split('/').every(x=>x&&!blocked.test(x))
}

function copyTree(srcRoot,dstRoot){
  let copiedFiles=0,copiedBytes=0
  const MAX_FILES=4000,MAX_BYTES=32*1024*1024
  function walk(srcDir,dstDir,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(blocked.test(entry.name)||entry.isSymbolicLink())continue
      const src=join(srcDir,entry.name),dst=join(dstDir,entry.name)
      if(entry.isDirectory()){
        mkdirSync(dst,{recursive:true})
        walk(src,dst,depth+1)
      }else if(entry.isFile()){
        let stat
        try{stat=lstatSync(src)}catch{continue}
        if(stat.isSymbolicLink()||!stat.isFile())continue
        if(stat.size>2*1024*1024){
          throw Error(`工程中存在超大单文件（${relative(srcRoot,src)}，>${Math.round(stat.size/1024/1024*10)/10} MB > 2 MB 上限），已中止复制以避免静默遗漏。`)
        }
        if(copiedFiles+1>MAX_FILES||copiedBytes+stat.size>MAX_BYTES){
          throw Error(`工程沙盒副本超出容量上限（>${MAX_FILES} 文件或 >32 MB），已中止复制以避免静默截断。`)
        }
        writeFileSync(dst,readFileSync(src))
        copiedFiles++;copiedBytes+=stat.size
      }
    }
  }
  walk(srcRoot,dstRoot,0)
}

export function discoverTests(repoDir){
  const dir=realpathSync(repoDir),files=[]
  let scanned=0
  function walk(path,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(path,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(++scanned>12000)return
      if(blocked.test(entry.name)||entry.isSymbolicLink())continue
      const full=join(path,entry.name)
      if(entry.isDirectory())walk(full,depth+1)
      else if(entry.isFile()){
        const name=relativeFile(relative(dir,full))
        if(safePath(name)&&!name.startsWith('-')&&isTestFile(name))files.push(name)
      }
    }
  }
  walk(dir,0)
  return files.sort()
}

export function validateTestSuite(root,p,dir,testSuite){
  if(!dir||dir!==folder(root,p.id))throw Error('关联工作区已变化，请重新选择。')
  if(!testSuite||testSuite.runner!=='node-test')throw Error('仅支持固定测试命令 node --test。')
  if(!Array.isArray(testSuite.files)||testSuite.files.length<1||testSuite.files.length>40)throw Error('请至少选择 1 个已存在的基准测试文件（最多 40 个）。')
  const seen=new Set(),files=[],baselineTests=[]
  for(const raw of testSuite.files){
    if(typeof raw!=='string')throw Error('基准测试文件路径无效。')
    const name=relativeFile(raw.trim())
    if(seen.has(name))continue
    if(!safePath(name)||name.startsWith('-')||!/\.[cm]?js$/i.test(name))throw Error('基准测试文件必须为工程内的 JS/MJS/CJS 文件：'+name)
    const ref=readRef(p,'file',name,{root})
    const stat=lstatSync(join(dir,ref.name))
    if(stat.nlink!==1)throw Error('基准测试文件存在硬链接，拒绝执行：'+name)
    seen.add(name);files.push(ref.name);baselineTests.push({path:ref.name,hash:ref.hash})
  }
  if(!files.length)throw Error('请至少选择 1 个已存在的基准测试文件。')
  return {runner:'node-test',files,baselineTests}
}

export function createSandbox(repoDir,sandboxRoot){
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
  // Freeze initial workspace snapshot once into baseDir, then mirror into workDir.
  copyTree(realRepo,baseDir)
  copyTree(baseDir,workDir)
  return {
    sandboxRoot:realpathSync(sandboxRoot),
    baseDir:realpathSync(baseDir),
    workDir:realpathSync(workDir),
    tmpDir:realpathSync(tmpDir),
    homeDir:realpathSync(homeDir)
  }
}

export function resetSandboxWork(sb){
  // Always rebuild workDir from the frozen baseDir snapshot rather than the live workspace.
  rmSync(sb.workDir,{recursive:true,force:true})
  rmSync(sb.tmpDir,{recursive:true,force:true})
  mkdirSync(sb.workDir,{recursive:true,mode:0o700})
  mkdirSync(sb.tmpDir,{recursive:true,mode:0o700})
  copyTree(sb.baseDir,sb.workDir)
}

export function listSandboxFiles(workDir){
  const files=[]
  let scanned=0
  function walk(path,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(path,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(++scanned>12000)return
      if(blocked.test(entry.name)||entry.isSymbolicLink())continue
      const full=join(path,entry.name)
      if(entry.isDirectory())walk(full,depth+1)
      else if(entry.isFile()){
        const name=relativeFile(relative(workDir,full))
        if(safePath(name)&&!protectedDoc.test(name))files.push(name)
      }
    }
  }
  walk(workDir,0)
  return files.sort()
}

const STOPWORDS=new Set(['the','and','for','with','from','this','that','into','only','make','change','update','fix','add','file','files','code','const','let','var','function','return','export','import','async','await','true','false','null','undefined','class','default','index','test','tests','spec','mjs','cjs','jsx','tsx','json','html','css','src'])

function extractSearchTerms(queryText,refs=[]){
  const source=[typeof queryText==='string'?queryText:'',...(Array.isArray(refs)?refs.map(r=>[r?.name||'',typeof r?.body==='string'?r.body.slice(0,2000):''].join(' ')):[])].join('\n')
  const pathTokens=new Set()
  const identMap=new Map()
  // Extract explicit relative paths or filenames with extensions.
  for(const m of source.matchAll(/[\p{L}\p{N}_./-]+\.[a-z0-9]{1,8}/giu)){
    const t=relativeFile(m[0].replace(/^\.\//,'')).toLowerCase()
    if(t.length>=3&&t.length<=160)pathTokens.add(t)
  }
  if(Array.isArray(refs)){
    for(const r of refs){
      if(typeof r?.name==='string'&&r.name.trim())pathTokens.add(relativeFile(r.name.trim()).toLowerCase())
    }
  }
  // Extract technical identifiers (camelCase, snake_case, kebab-case, and plain words).
  for(const m of source.matchAll(/[A-Za-z_][A-Za-z0-9_-]{2,63}/g)){
    const raw=m[0],lower=raw.toLowerCase()
    if(STOPWORDS.has(lower))continue
    const weight=(/[a-z][A-Z]|_/.test(raw)?3:1)+(raw.length>=8?2:0)
    const prev=identMap.get(lower)
    if(!prev||weight>prev.weight)identMap.set(lower,{raw,lower,weight})
  }
  const idents=[...identMap.values()].sort((a,b)=>b.weight-a.weight||b.raw.length-a.raw.length).slice(0,20)
  return {pathTokens:[...pathTokens].slice(0,20),idents}
}

export function rankSandboxFiles(workDir,allFiles,queryText='',refs=[],testFiles=[],limit=400){
  if(!Array.isArray(allFiles)||!allFiles.length)return {files:[],matched:[]}
  const {pathTokens,idents}=extractSearchTerms(queryText,refs)
  const testSet=new Set(testFiles||[])
  const refNames=new Set((Array.isArray(refs)?refs:[]).map(r=>typeof r?.name==='string'?relativeFile(r.name):''))
  const scores=new Map()
  const pathHit=new Set()
  const addScore=(file,delta)=>{scores.set(file,(scores.get(file)||0)+delta)}
  // Tier 1: score all eligible file paths without disk I/O.
  for(const f of allFiles){
    const fl=f.toLowerCase(),base=fl.split('/').pop()||fl
    if(testSet.has(f)||refNames.has(f)){addScore(f,90);pathHit.add(f)}
    for(const pt of pathTokens){
      if(fl===pt||base===pt){addScore(f,85);pathHit.add(f)}
      else if(fl.endsWith('/'+pt)||fl.includes(pt)){addScore(f,45);pathHit.add(f)}
    }
    for(const id of idents){
      if(fl.includes(id.lower)){addScore(f,14*id.weight);pathHit.add(f)}
    }
  }
  // Tier 2: bounded local content scan for identifier matches across the eligible index.
  const contentTerms=idents.filter(id=>id.raw.length>=4).slice(0,12)
  const contentHit=new Set()
  if(contentTerms.length){
    const MAX_SCAN_FILES=2000,MAX_SCAN_BYTES=8*1024*1024,MAX_FILE_BYTES=262144
    // Prioritize source subdirectories and path-matched files first if the repo exceeds the scan cap.
    const scanOrder=[...allFiles].sort((a,b)=>{
      const pa=(pathHit.has(a)?2:0)+(/^(?:src|lib|app|packages|public|server|components)\//i.test(a)?1:0)
      const pb=(pathHit.has(b)?2:0)+(/^(?:src|lib|app|packages|public|server|components)\//i.test(b)?1:0)
      return pb-pa
    })
    let scannedFiles=0,scannedBytes=0
    for(const f of scanOrder){
      if(scannedFiles>=MAX_SCAN_FILES||scannedBytes>=MAX_SCAN_BYTES)break
      const full=resolve(workDir,f)
      if(!full.startsWith(workDir+sep))continue
      let stat
      try{stat=lstatSync(full)}catch{continue}
      if(stat.isSymbolicLink()||!stat.isFile()||stat.size===0||stat.size>MAX_FILE_BYTES)continue
      if(scannedBytes+stat.size>MAX_SCAN_BYTES)break
      let body
      try{body=readFileSync(full,'utf8')}catch{continue}
      scannedFiles++;scannedBytes+=stat.size
      if(body.includes('\0'))continue
      let bodyLower=null
      for(const id of contentTerms){
        if(body.includes(id.raw)){
          addScore(f,40*id.weight);contentHit.add(f)
        }else{
          bodyLower??=body.toLowerCase()
          if(bodyLower.includes(id.lower)){addScore(f,18*id.weight);contentHit.add(f)}
        }
      }
    }
  }
  const ranked=[...allFiles].sort((a,b)=>(scores.get(b)||0)-(scores.get(a)||0)||(a<b?-1:a>b?1:0))
  const matched=ranked.filter(f=>contentHit.has(f)||((scores.get(f)||0)>0&&!testSet.has(f))).slice(0,24)
  return {files:ranked.slice(0,limit),matched}
}

export function readSandboxFile(workDir,relOrSpec){
  const isSpec=relOrSpec&&typeof relOrSpec==='object'
  const rawPath=isSpec?relOrSpec.path:relOrSpec
  const name=typeof rawPath==='string'?relativeFile(rawPath.trim().replace(/^\.\//,'')):''
  if(!safePath(name)||protectedDoc.test(name))return null
  const full=resolve(workDir,name)
  if(!full.startsWith(workDir+sep))return null
  let real,stat
  try{real=realpathSync(full);stat=lstatSync(full)}catch{return null}
  if(real!==full||stat.isSymbolicLink()||!stat.isFile()||stat.size>262144)return null
  try{
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(full))
    if(!raw.trim()||raw.includes('\0'))return null
    if(isSpec&&(Number.isInteger(relOrSpec.startLine)||Number.isInteger(relOrSpec.endLine))){
      const lines=raw.split('\n')
      const start=Math.max(1,Number.isInteger(relOrSpec.startLine)?relOrSpec.startLine:1)
      const end=Math.min(lines.length,Number.isInteger(relOrSpec.endLine)?Math.min(relOrSpec.endLine,start+399):Math.min(lines.length,start+249))
      const slice=lines.slice(start-1,end).join('\n')
      const body='// '+name+' (lines '+start+'-'+end+' of '+lines.length+')\n'+slice
      if(Buffer.byteLength(body,'utf8')>65536)return null
      return {path:name+':'+start+'-'+end,body,bytes:Buffer.byteLength(body,'utf8')}
    }
    if(stat.size>65536){
      // For large source files (>64 KiB), return a bounded preview and total line count so the model can request targeted slices or use edits.
      const lines=raw.split('\n')
      const head=lines.slice(0,180).join('\n')
      const tail=lines.slice(-40).join('\n')
      const body='// '+name+' ('+lines.length+' lines total; showing 1-180 and tail 40 lines. Use {path,startLine,endLine} to inspect middle sections and edits:[{find,replace}] to patch.)\n'+head+'\n// ... omitted ...\n'+tail
      return {path:name,body:body.slice(0,48000),bytes:Buffer.byteLength(body.slice(0,48000),'utf8')}
    }
    return {path:name,body:raw,bytes:Buffer.byteLength(raw,'utf8')}
  }catch{return null}
}

function checkAncestorsNoSymlink(rootDir,target){
  const rel=relative(rootDir,dirname(target))
  if(!rel||rel==='.')return []
  const missing=[]
  let cur=rootDir
  for(const part of rel.split(sep)){
    if(!part)continue
    cur=join(cur,part)
    const st=lstatSync(cur,{throwIfNoEntry:false})
    if(!st){missing.push(cur);continue}
    if(st.isSymbolicLink()||!st.isDirectory()||realpathSync(cur)!==cur){
      throw Error('路径包含符号链接或非目录节点，已拒绝：'+relativeFile(relative(rootDir,cur)))
    }
  }
  return missing
}

export function validateCandidateChanges(workDir,rawChanges,baselineSet,opts={}){
  if(!Array.isArray(rawChanges)||rawChanges.length<1||rawChanges.length>12)throw Error('请提供 1 至 12 个有效文件改动。')
  const pnpmMode=Boolean(opts?.pnpmMode)
  const seen=new Set(),changes=[]
  let totalBytes=0
  for(const raw of rawChanges){
    if(!raw||typeof raw!=='object')throw Error('文件改动格式无效。')
    const rel=typeof raw.path==='string'?relativeFile(raw.path.trim().replace(/^\.\//,'')):''
    if(baselineSet.has(rel))throw Error('禁止修改或删除基准测试文件：'+rel)
    if(pnpmMode&&pnpmProtectedRe.test(rel))throw Error('受保护的工程配置、依赖脚本或测试文件禁止修改：'+rel)
    if(!safePath(rel)||protectedDoc.test(rel))throw Error('仅允许修改或新建工程内的普通源文件：'+(rel||'未知路径'))
    if(seen.has(rel))throw Error('同一文件出现重复改动：'+rel)
    seen.add(rel)
    const full=resolve(workDir,rel)
    if(!full.startsWith(workDir+sep))throw Error('文件路径超出工程范围：'+rel)
    checkAncestorsNoSymlink(workDir,full)
    const existing=lstatSync(full,{throwIfNoEntry:false})
    let op='create',before=null,beforeHash=null,content=''
    if(existing){
      if(existing.isSymbolicLink()||!existing.isFile())throw Error('目标不是普通文件：'+rel)
      if(existing.size>262144)throw Error('目标文件超过 256 KiB 上限：'+rel)
      before=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(full))
      op='modify';beforeHash=hash(before)
    }
    if(Array.isArray(raw.edits)){
      // Apply exact unique substring edits in order so large TS files can be patched without full rewrites.
      if(op!=='modify')throw Error('精确替换仅支持已有文件：'+rel)
      if(!raw.edits.length||raw.edits.length>20)throw Error('单个文件精确替换项须在 1 至 20 条之间：'+rel)
      let current=before
      for(const ed of raw.edits){
        if(!ed||typeof ed.find!=='string'||!ed.find.length||typeof ed.replace!=='string')throw Error('精确替换项格式无效：'+rel)
        const first=current.indexOf(ed.find)
        if(first===-1)throw Error('精确替换未找到目标片段（'+rel+'），请核对原文后重试。')
        if(current.indexOf(ed.find,first+1)!==-1)throw Error('精确替换片段在文件中匹配多处（'+rel+'），请补充上下文以唯一匹配。')
        current=current.slice(0,first)+ed.replace+current.slice(first+ed.find.length)
      }
      content=current
      if(!textOk(content,262144))throw Error('精确替换后内容无效或超过 256 KiB：'+rel)
    }else{
      content=raw.content
      if(!textOk(content,65536))throw Error('改动内容无效，需为 64 KiB 以内的非空 UTF-8 文本（大文件请使用 edits 精确替换）：'+rel)
    }
    if(op==='modify'&&content===before)throw Error('文件没有实际改动：'+rel)
    totalBytes+=Buffer.byteLength(content,'utf8')
    if(totalBytes>524288)throw Error('单次自主开发改动总大小超过 512 KiB 上限。')
    if(/\.[cm]?js$/i.test(rel)){
      const err=checkJsSyntax(content,rel,before)
      if(err)throw Error('JavaScript 语法检查未通过（'+rel+'）：'+err)
    }else if(/\.json$/i.test(rel)){
      try{JSON.parse(content)}catch(e){throw Error('JSON 格式错误（'+rel+'）：'+(e.message||'无法解析').slice(0,200))}
    }
    changes.push({path:rel,op,before,beforeHash,after:content,afterHash:hash(content)})
  }
  return changes
}

export function mergeWorkerChanges(workDir,workerChangeSets,workerMeta=[],opts={}){
  if(!Array.isArray(workerChangeSets)||!workerChangeSets.length){
    return {ok:false,changes:null,mergedFiles:[],conflicts:[],problem:'没有可合并的并行文件改动。'}
  }
  const byPath=new Map()
  const mergedFiles=[]
  const allConflicts=[]
  const problems=[]

  for(let idx=0;idx<workerChangeSets.length;idx++){
    const list=Array.isArray(workerChangeSets[idx])?workerChangeSets[idx]:[]
    const curAgent=workerMeta[idx]?.agent||('worker'+(idx+1))
    for(const c of list){
      if(!c||typeof c.path!=='string'||typeof c.after!=='string')continue
      const prevEntry=byPath.get(c.path)
      if(!prevEntry){
        byPath.set(c.path,{change:c,agents:[curAgent]})
        continue
      }
      const prev=prevEntry.change
      const prevAgent=prevEntry.agents[0]
      if(prev.op!==c.op||(prev.before??null)!==(c.before??null)){
        const msg='同文件三方合并基线不一致（'+c.path+'），请双方基于同一原始文件返工。'
        allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:[{baseStart:1,baseEnd:1,base:'',left:prev.after.slice(0,400),right:c.after.slice(0,400),reason:'基线或变更类型不一致'}]})
        problems.push(msg)
        continue
      }
      const res=threeWayMerge(prev.before??null,prev.after,c.after)
      if(!res.ok){
        allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:res.conflicts})
        problems.push(formatMergeConflicts(c.path,res.conflicts,prevAgent,curAgent))
        continue
      }
      const merged=res.merged
      if(!textOk(merged,262144)){
        const msg='同文件合并后内容无效或超过 256 KiB 上限：'+c.path
        allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:[{baseStart:1,baseEnd:1,base:'',left:'',right:'',reason:msg}]})
        problems.push(msg)
        continue
      }
      if(prev.op==='modify'&&merged===prev.before){
        const msg='同文件合并后与原文件无差异，请协调返工：'+c.path
        allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:[{baseStart:1,baseEnd:1,base:'',left:'',right:'',reason:msg}]})
        problems.push(msg)
        continue
      }
      // Re-run syntax and JSON validation on the 3-way merged file so semantically clashing edits never slip through.
      if(/\.[cm]?js$/i.test(c.path)){
        const synErr=checkJsSyntax(merged,c.path,prev.before)
        if(synErr){
          const msg='同文件三方合并后 JavaScript 语法检查未通过（'+c.path+'）：'+synErr
          allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:[{baseStart:1,baseEnd:1,base:'',left:prev.after.slice(0,400),right:c.after.slice(0,400),reason:synErr}]})
          problems.push(msg)
          continue
        }
      }else if(/\.json$/i.test(c.path)){
        try{JSON.parse(merged)}catch(e){
          const synErr=(e?.message||'无法解析').slice(0,200)
          const msg='同文件三方合并后 JSON 格式检查未通过（'+c.path+'）：'+synErr
          allConflicts.push({path:c.path,agents:[...prevEntry.agents,curAgent],conflicts:[{baseStart:1,baseEnd:1,base:'',left:prev.after.slice(0,400),right:c.after.slice(0,400),reason:synErr}]})
          problems.push(msg)
          continue
        }
      }
      const combinedAgents=[...new Set([...prevEntry.agents,curAgent])]
      const mergedChange={
        path:c.path,
        op:prev.op,
        before:prev.before??null,
        beforeHash:prev.beforeHash??(typeof prev.before==='string'?hash(prev.before):null),
        after:merged,
        afterHash:hash(merged),
        mergedFrom:combinedAgents
      }
      byPath.set(c.path,{change:mergedChange,agents:combinedAgents})
      mergedFiles.push({path:c.path,agents:combinedAgents,strategy:res.strategy})
    }
  }

  if(allConflicts.length){
    return {ok:false,changes:null,mergedFiles:[],conflicts:allConflicts,problem:problems.join('\n\n')}
  }
  const changes=[...byPath.values()].map(v=>v.change)
  if(changes.length>12){
    return {ok:false,changes:null,mergedFiles:[],conflicts:[],problem:'合并后的并行文件改动超过 12 个上限。'}
  }
  let totalBytes=0
  for(const c of changes)totalBytes+=Buffer.byteLength(c.after,'utf8')
  if(totalBytes>524288){
    return {ok:false,changes:null,mergedFiles:[],conflicts:[],problem:'合并后的并行文件改动总大小超过 512 KiB 上限。'}
  }
  return {ok:true,changes,mergedFiles,conflicts:[],problem:''}
}

export function applySandboxChanges(workDir,changes){
  for(const c of changes){
    const full=resolve(workDir,c.path)
    if(!full.startsWith(workDir+sep))throw Error('文件路径超出沙箱范围：'+c.path)
    mkdirSync(dirname(full),{recursive:true})
    writeFileSync(full,c.after,'utf8')
  }
}

export function verifySandboxBaseline(workDir,baselineTests){
  for(const b of baselineTests){
    const full=resolve(workDir,b.path)
    if(!full.startsWith(workDir+sep))throw Error('基准测试路径无效：'+b.path)
    const st=lstatSync(full,{throwIfNoEntry:false})
    if(!st||st.isSymbolicLink()||!st.isFile())throw Error('基准测试文件缺失或异常：'+b.path)
    const actual=hash(readFileSync(full,'utf8'))
    if(actual!==b.hash)throw Error('禁止修改或删除基准测试文件：'+b.path)
  }
}

function summarizeReporterEvents(events,workDir,files){
  if(!Array.isArray(events))return null
  const selectedRel=new Set(files)
  const selectedAbs=new Set(files.map(f=>resolve(workDir,f)))
  const filesWithReal=new Set()
  const filesFailed=new Set()
  let pass=0,fail=0,skipped=0,cancelledCases=0,fileFailed=0,sawSummary=false
  const relOf=fileField=>{
    if(typeof fileField!=='string'||!fileField)return ''
    let p=fileField
    if(p.startsWith('file://')){try{p=fileURLToPath(p)}catch{return ''}}
    const abs=resolve(workDir,p)
    const r=relativeFile(relative(workDir,abs))
    return selectedRel.has(r)?r:''
  }
  for(const ev of events){
    if(!ev||typeof ev!=='object')return null
    if(ev.type==='summary'&&ev.done===true){sawSummary=true;continue}
    if(ev.type!=='test:pass'&&ev.type!=='test:fail')continue
    const normName=typeof ev.name==='string'?relativeFile(ev.name).replace(/^\.\//,''):''
    const isWrapper=ev.nesting===0&&(selectedRel.has(normName)||selectedAbs.has(ev.name))
    const evRel=relOf(ev.file)||(selectedRel.has(normName)?normName:'')
    if(isWrapper){
      // File-level wrapper events represent an empty file or top-level file failure, never a passing case.
      if(ev.type==='test:fail'){fileFailed++;if(evRel)filesFailed.add(evRel)}
      continue
    }
    if(ev.kind==='suite'){
      if(ev.type==='test:fail'){fail++;if(evRel)filesFailed.add(evRel)}
      continue
    }
    if(evRel)filesWithReal.add(evRel)
    if(ev.type==='test:pass'){
      if(ev.skip||ev.todo)skipped++
      else pass++
    }else{
      fail++
      if(ev.cancelled)cancelledCases++
      if(evRel)filesFailed.add(evRel)
    }
  }
  const emptyFiles=files.filter(f=>!filesWithReal.has(f)&&!filesFailed.has(f))
  return {sawSummary,tests:pass+fail+skipped,pass,fail,skipped,cancelledCases,fileFailed,emptyFiles}
}

export function runIsolatedTests({sandboxRoot,workDir,tmpDir,homeDir,files,signal,timeoutMs=30000}){
  if(!Array.isArray(files)||!files.length)throw Error('请至少选择 1 个测试文件。')
  for(const f of files){
    if(!safePath(f)||f.startsWith('-')||!/\.[cm]?js$/i.test(f))throw Error('测试文件路径无效：'+f)
  }
  const env={
    NODE_ENV:'test',
    NO_COLOR:'1',
    HOME:homeDir,
    USERPROFILE:homeDir,
    TMPDIR:tmpDir,
    TMP:tmpDir,
    TEMP:tmpDir,
    ...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{})
  }
  // Write a per-run custom reporter tagged with a random nonce to stderr so no file WriteStream/fsync is used under --permission.
  const tag='__AGH_EVT_'+randomUUID()+'__'
  const reporterRoot=sandboxRoot||dirname(workDir)
  const reporterPath=join(reporterRoot,'reporter-'+randomUUID()+'.mjs')
  writeFileSync(reporterPath,makeReporterSource(tag),{mode:0o600})
  const realReporterPath=realpathSync(reporterPath)
  // Prefix relative paths with ./ so Node never interprets a filename as a CLI flag.
  const testArgs=files.map(f=>'./'+f)
  // Rely on Node 26 --permission (blocks FS outside allowed roots, child_process, worker, and network by default).
  const args=[
    '--permission',
    '--allow-fs-read='+workDir,
    '--allow-fs-read='+tmpDir,
    '--allow-fs-read='+realReporterPath,
    '--allow-fs-write='+tmpDir,
    '--test',
    '--test-isolation=none',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter='+pathToFileURL(realReporterPath).href,
    '--test-reporter-destination=stderr',
    ...testArgs
  ]
  const pkgPath=join(workDir,'package.json')
  const syntheticPkg=!lstatSync(pkgPath,{throwIfNoEntry:false})
  if(syntheticPkg)writeFileSync(pkgPath,'{}\n')
  const start=Date.now()
  return new Promise(resolveRun=>{
    if(signal?.aborted){
      if(syntheticPkg)rmSync(pkgPath,{force:true})
      rmSync(realReporterPath,{force:true})
      return resolveRun({ok:false,runner:'node-test',files,durationMs:0,tests:0,pass:0,fail:0,skipped:0,cancelled:true,timedOut:false,summary:'测试已取消',output:''})
    }
    let child
    try{
      child=spawn(process.execPath,args,{cwd:workDir,env,shell:false,detached:!windows,windowsHide:true,stdio:['ignore','pipe','pipe']})
    }catch(err){
      if(syntheticPkg)rmSync(pkgPath,{force:true})
      rmSync(realReporterPath,{force:true})
      return resolveRun({ok:false,runner:'node-test',files,durationMs:Date.now()-start,tests:0,pass:0,fail:0,skipped:0,cancelled:false,timedOut:false,summary:'启动测试进程失败：'+(err.code?err.code+' ':'')+err.message,output:err.message||''})
    }
    let head='',tail='',totalOut=0,stderr='',errLineBuf='',errLineDrop=false,timedOut=false,cancelled=false,done=false,corruptEvent=false
    const events=[]
    const MAX_HEAD=10240,MAX_TAIL=6144,MAX_ERR=6144,MAX_LINE=8192,MAX_EVENTS=5000
    const appendOut=chunk=>{
      const s=chunk.toString('utf8')
      totalOut+=Buffer.byteLength(s,'utf8')
      if(head.length<MAX_HEAD)head=(head+s).slice(0,MAX_HEAD)
      tail=(tail+s).slice(-MAX_TAIL)
    }
    const handleErrLine=line=>{
      if(line.startsWith(tag)){
        if(events.length<MAX_EVENTS){
          try{events.push(JSON.parse(line.slice(tag.length)))}catch{corruptEvent=true}
        }
        return
      }
      if(line)stderr=(stderr+(stderr?'\n':'')+line).slice(-MAX_ERR)
    }
    const appendErr=chunk=>{
      const s=chunk.toString('utf8')
      let pos=0
      while(pos<s.length){
        const nl=s.indexOf('\n',pos)
        if(nl===-1){
          if(!errLineDrop){
            errLineBuf+=s.slice(pos)
            if(errLineBuf.length>MAX_LINE){
              // Drop oversized no-newline stderr lines to keep memory strictly bounded.
              stderr=(stderr+(stderr?'\n':'')+errLineBuf.slice(0,512)+'…').slice(-MAX_ERR)
              errLineBuf='';errLineDrop=true
            }
          }
          break
        }
        const piece=s.slice(pos,nl).replace(/\r$/,'')
        pos=nl+1
        if(errLineDrop){errLineDrop=false;continue}
        const full=errLineBuf+piece
        errLineBuf=''
        handleErrLine(full)
      }
    }
    const stop=()=>{stopProcess(child)}
    const onAbort=()=>{cancelled=true;stop()}
    const timer=setTimeout(()=>{timedOut=true;stop()},Math.min(60000,Math.max(200,timeoutMs)))
    signal?.addEventListener('abort',onAbort,{once:true})
    child.stdout.on('data',appendOut)
    child.stderr.on('data',appendErr)
    const finish=code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',onAbort)
      if(syntheticPkg)rmSync(pkgPath,{force:true})
      rmSync(realReporterPath,{force:true})
      if(!errLineDrop&&errLineBuf)handleErrLine(errLineBuf.replace(/\r$/,''))
      const parsed=corruptEvent?null:summarizeReporterEvents(events,workDir,files)
      const durationMs=Date.now()-start
      const combined=totalOut>MAX_HEAD?head+'\n…（输出过长已截断）…\n'+tail:head
      const output=(combined+(stderr?'\n[stderr]\n'+stderr:'')).trim()
      const tests=parsed?.tests??0,pass=parsed?.pass??0,fail=(parsed?.fail??0)+(parsed?.fileFailed??0),skipped=parsed?.skipped??0
      const emptyFiles=parsed?.emptyFiles??[]
      const hasSummary=Boolean(parsed?.sawSummary)
      const ok=!cancelled&&!timedOut&&code===0&&hasSummary&&tests>0&&pass>0&&fail===0&&(parsed?.cancelledCases??0)===0&&emptyFiles.length===0
      let summary
      if(cancelled)summary='测试已取消'
      else if(timedOut)summary='测试超时（已中止）'
      else if(!hasSummary)summary='测试未输出完整结构化结果，已视为失败'
      else if(fail>0||(parsed?.cancelledCases??0)>0||code!==0)summary='测试未通过（通过 '+pass+' / '+Math.max(tests,pass+fail)+'，失败 '+fail+'）'
      else if(tests===0||emptyFiles.length>0)summary='所选测试文件未执行到实际测试用例（空跑：'+emptyFiles.join('、')+'），不能标为通过'
      else if(pass===0)summary='没有通过的测试用例（可能全部跳过），不能标为通过'
      else summary='测试通过（通过 '+pass+' / '+tests+(skipped?'，跳过 '+skipped:'')+'，耗时 '+(durationMs/1000).toFixed(2)+' 秒）'
      resolveRun({ok,runner:'node-test',files,durationMs,tests,pass,fail,skipped,cancelled,timedOut,summary,output})
    }
    child.on('error',err=>{stderr=(stderr+'\n'+err.message).slice(-MAX_ERR);finish(-1)})
    child.on('close',code=>finish(code??-1))
  })
}

export function applyBatch(root,p,dir,changes,baselineTests=[],hooks={}){
  if(!dir||dir!==folder(root,p.id))throw Error('关联工作区已变化，请重新选择。')
  if(!Array.isArray(changes)||!changes.length||changes.length>12)throw Error('没有可写回的有效变更。')
  const pnpmMode=Boolean(hooks?.pnpmMode)
  const baselineSet=new Set()
  // Phase 1: re-verify all selected baseline test hashes and every target path before writing anything.
  for(const b of baselineTests){
    const bPath=typeof b==='string'?b:b?.path
    if(typeof bPath!=='string'||!safePath(bPath))throw Error('基准测试路径无效。')
    baselineSet.add(bPath)
    if(typeof b==='object'&&typeof b.hash==='string'){
      const bTarget=resolve(dir,bPath)
      if(!bTarget.startsWith(dir+sep))throw Error('不支持链接或项目外文件。')
      let real,stat
      try{real=realpathSync(bTarget);stat=lstatSync(bTarget)}catch{throw Error('基准测试文件已变化，请重新运行测试后再审批写回：'+bPath)}
      if(real!==bTarget||stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1||stat.size>262144){
        throw Error('基准测试文件已变化，请重新运行测试后再审批写回：'+bPath)
      }
      if(hash(readFileSync(bTarget,'utf8'))!==b.hash){
        throw Error('基准测试文件已变化，请重新运行测试后再审批写回：'+bPath)
      }
    }
  }
  const seen=new Set(),prepared=[]
  for(const c of changes){
    if(!c||typeof c.path!=='string'||baselineSet.has(c.path)||(pnpmMode&&pnpmProtectedRe.test(c.path))||!safePath(c.path)||protectedDoc.test(c.path))throw Error('仅允许修改或新建工程内的普通源文件：'+(c?.path||''))
    if(seen.has(c.path))throw Error('变更列表包含重复文件：'+c.path)
    seen.add(c.path)
    if(!textOk(c.after,262144))throw Error('写入内容无效：'+c.path)
    const target=resolve(dir,c.path)
    if(!target.startsWith(dir+sep))throw Error('不支持链接或项目外文件。')
    const missingDirs=checkAncestorsNoSymlink(dir,target)
    if(c.op==='create'){
      if(lstatSync(target,{throwIfNoEntry:false}))throw Error('目标文件已存在，为防覆盖已取消整批写回：'+c.path)
      prepared.push({path:c.path,target,op:'create',after:c.after,missingDirs})
    }else if(c.op==='modify'){
      if(missingDirs.length)throw Error('文件内容或链接已变化，已取消整批写回：'+c.path)
      let real,stat
      try{real=realpathSync(target);stat=lstatSync(target)}catch{throw Error('文件内容或链接已变化，已取消整批写回：'+c.path)}
      if(real!==target||stat.isSymbolicLink()||!stat.isFile())throw Error('不支持链接或项目外文件：'+c.path)
      const beforeBuf=typeof c.before==='string'?Buffer.from(c.before,'utf8'):null
      if(stat.nlink!==1||!beforeBuf||stat.size!==beforeBuf.length||!readFileSync(target).equals(beforeBuf)){
        throw Error('文件内容或链接已变化，已取消整批写回：'+c.path)
      }
      prepared.push({path:c.path,target,op:'modify',after:c.after,beforeBuf,mode:stat.mode&0o777})
    }else throw Error('未知的文件变更类型：'+c.path)
  }
  // Phase 2: apply atomically and track every directory newly created by this batch for rollback and undo.
  const applied=[],createdDirs=[],createdDirSet=new Set()
  try{
    for(const item of prepared){
      hooks.beforeApply?.(item)
      if(item.op==='create'){
        for(const d of item.missingDirs){
          if(!lstatSync(d,{throwIfNoEntry:false})){
            mkdirSync(d)
            if(!createdDirSet.has(d)){createdDirSet.add(d);createdDirs.push(d)}
          }
        }
        writeFileSync(item.target,item.after,{flag:'wx',mode:0o644})
        applied.push(item)
      }else{
        replaceFile(item.target,item.after,item.mode)
        applied.push(item)
      }
    }
    return {createdDirs:createdDirs.map(d=>relativeFile(relative(dir,d)))}
  }catch(err){
    for(let i=applied.length-1;i>=0;i--){
      const item=applied[i]
      try{
        if(item.op==='modify')replaceFile(item.target,item.beforeBuf,item.mode)
        else rmSync(item.target,{force:true})
      }catch{}
    }
    for(let j=createdDirs.length-1;j>=0;j--){
      try{rmdirSync(createdDirs[j])}catch{}
    }
    throw err
  }
}

export function undoBatch(root,p,dir,changes,createdDirs=[]){
  if(!dir||dir!==folder(root,p.id))throw Error('关联工作区已变化，请重新选择。')
  if(!Array.isArray(changes)||!changes.length)throw Error('没有可撤回的变更。')
  const prepared=[]
  // Phase 1: verify every target file still matches the written content before reverting anything.
  for(const c of changes){
    if(!c||!safePath(c.path)||protectedDoc.test(c.path))throw Error('文件路径无效：'+(c?.path||''))
    const target=resolve(dir,c.path)
    if(!target.startsWith(dir+sep))throw Error('不支持链接或项目外文件。')
    let real,stat
    try{real=realpathSync(target);stat=lstatSync(target)}catch{throw Error('文件内容或链接已变化，已取消整批撤回：'+c.path)}
    if(real!==target||stat.isSymbolicLink()||!stat.isFile())throw Error('不支持链接或项目外文件：'+c.path)
    const afterBuf=typeof c.after==='string'?Buffer.from(c.after,'utf8'):null
    if(stat.nlink!==1||!afterBuf||stat.size!==afterBuf.length||!readFileSync(target).equals(afterBuf)){
      throw Error('文件内容或链接已变化，已取消整批撤回：'+c.path)
    }
    prepared.push({path:c.path,target,op:c.op,before:c.before,after:c.after,mode:stat.mode&0o777})
  }
  // Phase 2: revert files, then remove only directories recorded as newly created by this batch.
  const reverted=[]
  try{
    for(const item of prepared){
      if(item.op==='modify')replaceFile(item.target,item.before,item.mode)
      else rmSync(item.target)
      reverted.push(item)
    }
  }catch(err){
    for(let i=reverted.length-1;i>=0;i--){
      const item=reverted[i]
      try{
        if(item.op==='modify')replaceFile(item.target,item.after,item.mode)
        else{mkdirSync(dirname(item.target),{recursive:true});writeFileSync(item.target,item.after,{flag:'wx',mode:item.mode})}
      }catch{}
    }
    throw err
  }
  if(Array.isArray(createdDirs)){
    for(let i=createdDirs.length-1;i>=0;i--){
      const rel=createdDirs[i]
      if(!safeDirRel(rel))continue
      const full=resolve(dir,rel)
      if(!full.startsWith(dir+sep))continue
      const st=lstatSync(full,{throwIfNoEntry:false})
      if(!st||st.isSymbolicLink()||!st.isDirectory())continue
      try{if(realpathSync(full)===full)rmdirSync(full)}catch{}
    }
  }
}
