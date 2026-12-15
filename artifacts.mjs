import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join,resolve,sep} from 'node:path'
import {availability,runAgent} from './agents.mjs'
import {executable} from './platform.mjs'
import {
  ARTIFACT_KINDS,
  KIND_META,
  MAX_ARTIFACT_FILE_BYTES,
  MAX_PROMPT_CHARS,
  VALID_AGENTS,
  atomicWriteFile,
  cleanText,
  hasSymlinkSegment,
  isPlainObject,
  scrubPaths,
  validateRootPath,
  validateSafeFileName,
  validateSafeId
} from './artifact-common.mjs'
import {buildPptxPrompt,generatePptxArtifact,normalizePptxSpec} from './artifact-pptx.mjs'
import {
  buildPlanPrompt,
  buildProductPrompt,
  generatePlanArtifact,
  generateProductArtifact,
  normalizePlanSpec,
  normalizeProductSpec
} from './artifact-docs.mjs'
import {buildVideoPrompt,generateVideoArtifact,inspectVideoDeps,normalizeVideoSpec} from './artifact-video.mjs'
import {buildModelPrompt,generateModelArtifact,normalizeModelSpec} from './artifact-model.mjs'
import {buildImagePrompt,generateImageArtifact,normalizeImageSpec} from './artifact-image.mjs'

export {ARTIFACT_KINDS}

const MAX_MANIFEST_BYTES=256*1024
const DEFAULT_AGENT_ORDER=['antigravity','codex','claude','cursor']

const GENERATORS={
  pptx:{buildPrompt:buildPptxPrompt,normalize:normalizePptxSpec,generate:generatePptxArtifact},
  product:{buildPrompt:buildProductPrompt,normalize:normalizeProductSpec,generate:generateProductArtifact},
  plan:{buildPrompt:buildPlanPrompt,normalize:normalizePlanSpec,generate:generatePlanArtifact},
  video:{buildPrompt:buildVideoPrompt,normalize:normalizeVideoSpec,generate:generateVideoArtifact},
  model:{buildPrompt:buildModelPrompt,normalize:normalizeModelSpec,generate:generateModelArtifact},
  image:{buildPrompt:buildImagePrompt,normalize:normalizeImageSpec,generate:generateImageArtifact}
}

export function inspectArtifactCapabilities({resolveBin=executable}={}){
  const videoDep=inspectVideoDeps({resolveBin})
  return {
    pptx:{
      kind:'pptx',
      label:KIND_META.pptx.label,
      status:'ready',
      missing:[],
      detail:'使用 Node 内置压缩引擎导出标准可编辑多页 PPTX 与视觉预览，无付费接口。'
    },
    product:{
      kind:'product',
      label:KIND_META.product.label,
      status:'ready',
      missing:[],
      detail:'本地确定性导出结构化 PRD Markdown、摘要预览图与静态打印版 HTML。'
    },
    plan:{
      kind:'plan',
      label:KIND_META.plan.label,
      status:'ready',
      missing:[],
      detail:'本地确定性导出完整策划 Markdown、时间线预览图与静态打印版 HTML。'
    },
    video:{
      kind:'video',
      label:KIND_META.video.label,
      status:videoDep.status,
      missing:videoDep.missing,
      detail:videoDep.detail
    },
    model:{
      kind:'model',
      label:KIND_META.model.label,
      status:'ready',
      missing:[],
      detail:'使用 Node 原生几何内核导出 Wavefront OBJ + MTL 及真实网格三视图 SVG 预览。'
    },
    image:{
      kind:'image',
      label:KIND_META.image.label,
      status:'ready',
      missing:[],
      detail:'本地确定性导出主题定制高清矢量 SVG 海报与视觉说明，无付费生图接口。'
    }
  }
}

function toPublicRecord(manifest){
  return {
    id:manifest.id,
    kind:manifest.kind,
    name:manifest.name,
    createdAt:manifest.createdAt,
    version:manifest.version,
    kindVersion:manifest.kindVersion,
    agent:manifest.agent,
    status:manifest.status||'ready',
    missingDependencies:Array.isArray(manifest.missingDependencies)?manifest.missingDependencies:[],
    files:manifest.files.map(({name,mime,size})=>({name,mime,size})),
    previewFile:manifest.previewFile||manifest.files[0]?.name||'',
    summary:manifest.summary,
    dependencies:Array.isArray(manifest.dependencies)?manifest.dependencies:[]
  }
}

function readManifestFromDir(realArtifactsDir,artifactId){
  const dir=resolve(realArtifactsDir,artifactId)
  if(!dir.startsWith(realArtifactsDir+sep))return null
  let dirStat,realDir
  try{
    dirStat=lstatSync(dir)
    if(dirStat.isSymbolicLink()||!dirStat.isDirectory())return null
    realDir=realpathSync(dir)
  }catch{
    return null
  }
  if(realDir!==dir||!realDir.startsWith(realArtifactsDir+sep))return null

  const manifestPath=resolve(realDir,'manifest.json')
  if(!manifestPath.startsWith(realDir+sep))return null
  let st,realManifest
  try{
    st=lstatSync(manifestPath)
    if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1||st.size===0||st.size>MAX_MANIFEST_BYTES)return null
    realManifest=realpathSync(manifestPath)
  }catch{
    return null
  }
  if(realManifest!==manifestPath)return null

  let parsed
  try{
    parsed=JSON.parse(readFileSync(manifestPath,'utf8'))
  }catch{
    return null
  }
  if(!isPlainObject(parsed)||parsed.id!==artifactId||!ARTIFACT_KINDS.includes(parsed.kind)||!Array.isArray(parsed.files)){
    return null
  }
  const files=[]
  for(const item of parsed.files){
    if(!isPlainObject(item)||typeof item.name!=='string')continue
    try{
      const {file,mime}=validateSafeFileName(item.name)
      const size=Number(item.size)
      if(!Number.isSafeInteger(size)||size<0||size>MAX_ARTIFACT_FILE_BYTES)continue
      files.push({
        name:file,
        mime:typeof item.mime==='string'&&item.mime.trim()?item.mime.trim():mime,
        size
      })
    }catch{}
  }
  if(!files.length)return null

  return {
    realDir,
    manifest:{
      id:artifactId,
      kind:parsed.kind,
      name:cleanText(parsed.name,100,{fallback:KIND_META[parsed.kind].label}),
      createdAt:Number.isFinite(Number(parsed.createdAt))?Number(parsed.createdAt):0,
      version:Number.isSafeInteger(parsed.version)&&parsed.version>0?parsed.version:1,
      kindVersion:Number.isSafeInteger(parsed.kindVersion)&&parsed.kindVersion>0?parsed.kindVersion:1,
      agent:typeof parsed.agent==='string'&&VALID_AGENTS.includes(parsed.agent)?parsed.agent:'codex',
      status:parsed.status==='missing_dependency'?'missing_dependency':'ready',
      missingDependencies:Array.isArray(parsed.missingDependencies)
        ?parsed.missingDependencies.filter(x=>typeof x==='string').slice(0,8)
        :[],
      files,
      previewFile:typeof parsed.previewFile==='string'&&files.some(f=>f.name===parsed.previewFile)
        ?parsed.previewFile
        :files[0].name,
      summary:scrubPaths(cleanText(parsed.summary,500,{fallback:'已归档产物。'})),
      dependencies:Array.isArray(parsed.dependencies)
        ?parsed.dependencies
          .filter(isPlainObject)
          .slice(0,8)
          .map(d=>({
            name:cleanText(d.name,40,{fallback:'tool'}),
            status:d.status==='missing'?'missing':'ready',
            detail:scrubPaths(cleanText(d.detail,240))
          }))
        :[]
    }
  }
}

// Synchronously list all archived artifacts for a project, newest version first.
export function listArtifacts(root,id){
  validateRootPath(root)
  const safeId=validateSafeId(id,'项目标识')
  if(!statSync(root,{throwIfNoEntry:false})?.isDirectory())return []
  let realRoot
  try{realRoot=realpathSync(root)}catch{return []}

  const artifactsDir=resolve(realRoot,safeId,'artifacts')
  if(!artifactsDir.startsWith(realRoot+sep)||hasSymlinkSegment(realRoot,artifactsDir))return []
  let dirStat,realArtifactsDir
  try{
    dirStat=lstatSync(artifactsDir)
    if(dirStat.isSymbolicLink()||!dirStat.isDirectory())return []
    realArtifactsDir=realpathSync(artifactsDir)
  }catch{
    return []
  }
  if(realArtifactsDir!==artifactsDir||!realArtifactsDir.startsWith(realRoot+sep))return []

  let entries
  try{entries=readdirSync(realArtifactsDir,{withFileTypes:true})}catch{return []}
  const items=[]
  for(const entry of entries){
    if(entry.name.startsWith('.')||entry.isSymbolicLink()||!entry.isDirectory())continue
    try{validateSafeId(entry.name,'产物标识')}catch{continue}
    const loaded=readManifestFromDir(realArtifactsDir,entry.name)
    if(loaded)items.push(toPublicRecord(loaded.manifest))
  }
  items.sort((a,b)=>(b.version-a.version)||(b.createdAt-a.createdAt)||b.id.localeCompare(a.id))
  return items
}

// Synchronously read a single archived artifact file as { data: Buffer, mime }.
export function readArtifact(root,id,artifactId,file){
  validateRootPath(root)
  const safeId=validateSafeId(id,'项目标识')
  const safeArtId=validateSafeId(artifactId,'产物标识')
  const {file:safeFile,mime:fallbackMime}=validateSafeFileName(file)

  if(!statSync(root,{throwIfNoEntry:false})?.isDirectory())throw Error('找不到目标产物文件。')
  let realRoot
  try{realRoot=realpathSync(root)}catch{throw Error('找不到目标产物文件。')}

  const artifactsDir=resolve(realRoot,safeId,'artifacts')
  if(!artifactsDir.startsWith(realRoot+sep)||hasSymlinkSegment(realRoot,artifactsDir)){
    throw Error('产物目录路径无效。')
  }
  let artRootStat,realArtifactsDir
  try{
    artRootStat=lstatSync(artifactsDir)
    if(artRootStat.isSymbolicLink()||!artRootStat.isDirectory())throw Error('找不到目标产物。')
    realArtifactsDir=realpathSync(artifactsDir)
  }catch{
    throw Error('找不到目标产物。')
  }
  if(realArtifactsDir!==artifactsDir||!realArtifactsDir.startsWith(realRoot+sep)){
    throw Error('产物目录路径无效。')
  }

  const loaded=readManifestFromDir(realArtifactsDir,safeArtId)
  if(!loaded)throw Error('找不到目标产物或版本记录无效。')

  const declared=loaded.manifest.files.find(f=>f.name===safeFile)
  if(!declared)throw Error('请求的文件不在该产物归档清单中。')

  const fullPath=resolve(loaded.realDir,safeFile)
  if(!fullPath.startsWith(loaded.realDir+sep)||hasSymlinkSegment(loaded.realDir,fullPath)){
    throw Error('产物文件路径越界，已拒绝读取。')
  }
  let st,realFile
  try{
    st=lstatSync(fullPath)
    realFile=realpathSync(fullPath)
  }catch{
    throw Error('产物文件不存在或已被移除。')
  }
  if(realFile!==fullPath||st.isSymbolicLink()||!st.isFile()||st.nlink!==1){
    throw Error('拒绝读取链接或非普通产物文件。')
  }
  if(st.size>MAX_ARTIFACT_FILE_BYTES){
    throw Error('产物文件超过大小上限。')
  }
  const data=readFileSync(fullPath)
  return {data,mime:declared.mime||fallbackMime}
}

function selectAgent(agent,availabilityFn){
  if(agent!==undefined&&agent!==null&&agent!==''){
    if(typeof agent!=='string'||!VALID_AGENTS.includes(agent)){
      throw Error('不支持的成员标识，请选择 codex、claude、cursor 或 antigravity。')
    }
    return agent
  }
  const avail=(typeof availabilityFn==='function'?availabilityFn():availability())||{}
  const picked=DEFAULT_AGENT_ORDER.find(a=>avail[a]===true)
  if(!picked)throw Error('当前本机没有可用的 CLI 成员，无法生成定制结构化内容。')
  return picked
}

function extractStructuredPayload(reply){
  if(reply?.data&&isPlainObject(reply.data))return reply.data
  if(isPlainObject(reply)){
    const metaKeys=new Set(['session','model','provider','input','output','cache','estimatedUSD','answer','handoff','content','png','assignments'])
    if(Object.keys(reply).some(k=>!metaKeys.has(k)))return reply
  }
  if(typeof reply?.answer==='string'){
    const start=reply.answer.indexOf('{')
    const end=reply.answer.lastIndexOf('}')
    if(start>=0&&end>start){
      try{
        const parsed=JSON.parse(reply.answer.slice(start,end+1))
        if(isPlainObject(parsed))return parsed
      }catch{}
    }
  }
  throw Error('成员未返回有效的结构化 JSON 内容，请调整主题描述后重试。')
}

function writeIndexSnapshot(realArtifactsDir,records){
  try{
    atomicWriteFile(join(realArtifactsDir,'index.json'),JSON.stringify({updatedAt:Date.now(),items:records},null,2),0o600)
  }catch{}
}

// Execute a plugin artifact workflow: model generates structured JSON, deterministic local generator exports & archives versioned files.
export async function executeArtifact({
  root,
  id,
  kind,
  prompt,
  agent,
  signal,
  runner=runAgent,
  models,
  availabilityFn=availability,
  resolveBin=executable,
  execTool=null,
  progress=()=>{},
  context=''
}={}){
  validateRootPath(root)
  const safeId=validateSafeId(id,'项目标识')
  if(typeof kind!=='string'||!ARTIFACT_KINDS.includes(kind)){
    throw Error('不支持的产出物类型，仅支持 pptx、product、plan、video、model、image。')
  }
  if(typeof prompt!=='string'||!prompt.trim()||prompt.includes('\0')||prompt.length>MAX_PROMPT_CHARS){
    throw Error('请输入 1 至 8000 字的创作主题或要求。')
  }
  const cleanPrompt=prompt.trim()
  const chosenAgent=selectAgent(agent,availabilityFn)
  const effectiveSignal=signal||new AbortController().signal
  if(effectiveSignal.aborted)throw Error('已停止')

  let realRoot,artifactsDir,sessionDir,stagingParent,realArtifactsDir
  try{
    mkdirSync(root,{recursive:true,mode:0o700})
    realRoot=realpathSync(root)
    artifactsDir=resolve(realRoot,safeId,'artifacts')
    if(!artifactsDir.startsWith(realRoot+sep)||hasSymlinkSegment(realRoot,artifactsDir)){
      throw Error('产物目录路径无效。')
    }
    sessionDir=join(artifactsDir,'.sessions')
    stagingParent=join(artifactsDir,'.staging')
    mkdirSync(sessionDir,{recursive:true,mode:0o700})
    mkdirSync(stagingParent,{recursive:true,mode:0o700})
    realArtifactsDir=realpathSync(artifactsDir)
  }catch(err){
    throw Error(scrubPaths(err?.message||'无法初始化本地产物存储目录。'))
  }

  const gen=GENERATORS[kind]
  const safeContext=typeof context==='string'?cleanText(context,3200,{multiline:true}):''
  const modelPrompt=gen.buildPrompt(cleanPrompt,safeContext)

  let reply
  try{
    // Reuse agents.mjs runAgent strictly in structured JSON read-only mode; never grant engineering or arbitrary command execution.
    reply=await runner({
      agent:chosenAgent,
      choice:models?.[chosenAgent],
      prompt:modelPrompt,
      session:null,
      signal:effectiveSignal,
      cwd:sessionDir,
      structured:'json',
      team:false,
      engineering:false,
      image:false,
      progress
    })
  }catch(err){
    if(effectiveSignal.aborted||err?.message==='已停止')throw Error('已停止')
    throw Error(scrubPaths(err?.message||'调用成员生成结构化内容失败。'))
  }
  if(effectiveSignal.aborted)throw Error('已停止')

  const rawPayload=extractStructuredPayload(reply)
  const spec=gen.normalize(rawPayload,cleanPrompt)

  const stageDir=join(stagingParent,'stg-'+randomUUID().slice(0,12))
  const commitDir=join(stageDir,'out')
  mkdirSync(commitDir,{recursive:true,mode:0o700})

  try{
    const built=kind==='video'
      ?await gen.generate(spec,{stageDir,signal:effectiveSignal,resolveBin,execTool})
      :await gen.generate(spec,{stageDir,signal:effectiveSignal})

    if(effectiveSignal.aborted)throw Error('已停止')
    if(!built||!Array.isArray(built.files)||!built.files.length){
      throw Error('本地生成器未产出有效文件。')
    }

    const fileRecords=[]
    const seenNames=new Set()
    for(const item of built.files){
      const {file:safeName,mime}=validateSafeFileName(item?.name)
      if(seenNames.has(safeName))continue
      seenNames.add(safeName)
      const buf=Buffer.isBuffer(item.data)?item.data:Buffer.from(String(item.data??''),'utf8')
      if(!buf.length||buf.length>MAX_ARTIFACT_FILE_BYTES){
        throw Error('产物文件为空或超过大小限制：'+safeName)
      }
      writeFileSync(join(commitDir,safeName),buf,{flag:'wx',mode:0o600})
      fileRecords.push({
        name:safeName,
        mime,
        size:buf.length,
        sha256:createHash('sha256').update(buf).digest('hex')
      })
    }

    // Assign monotonic project version & kind version right before atomic commit.
    const existing=listArtifacts(realRoot,safeId)
    const version=existing.reduce((m,x)=>Math.max(m,Number(x.version)||0),0)+1
    const kindVersion=existing.filter(x=>x.kind===kind).reduce((m,x)=>Math.max(m,Number(x.kindVersion)||0),0)+1
    const artifactId=`art-v${version}-${kind}-${randomUUID().slice(0,8)}`
    const createdAt=Date.now()

    const previewFile=typeof built.previewFile==='string'&&fileRecords.some(f=>f.name===built.previewFile)
      ?built.previewFile
      :fileRecords[0].name

    const manifest={
      id:artifactId,
      kind,
      name:scrubPaths(cleanText(built.title||spec.title,100,{fallback:KIND_META[kind].label})),
      createdAt,
      version,
      kindVersion,
      agent:chosenAgent,
      status:built.status==='missing_dependency'?'missing_dependency':'ready',
      missingDependencies:Array.isArray(built.missingDependencies)?built.missingDependencies:[],
      files:fileRecords,
      previewFile,
      summary:scrubPaths(cleanText(built.summary,500,{fallback:`已生成 v${version} 版本产物。`})),
      dependencies:Array.isArray(built.dependencies)
        ?built.dependencies.map(d=>({
          name:cleanText(d?.name,40,{fallback:'tool'}),
          status:d?.status==='missing'?'missing':'ready',
          detail:scrubPaths(cleanText(d?.detail,240))
        }))
        :[]
    }

    writeFileSync(join(commitDir,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600})
    const finalDir=join(realArtifactsDir,artifactId)
    renameSync(commitDir,finalDir)

    const updatedList=listArtifacts(realRoot,safeId)
    writeIndexSnapshot(realArtifactsDir,updatedList)
    return toPublicRecord(manifest)
  }catch(err){
    if(effectiveSignal.aborted||err?.message==='已停止')throw Error('已停止')
    throw Error(scrubPaths(err?.message||'生成产物失败，请重试。'))
  }finally{
    rmSync(stageDir,{recursive:true,force:true})
  }
}
