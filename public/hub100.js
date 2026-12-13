// Shared AgentHub 1.0.0 frontend helpers: safe artifact rendering, version diffing,
// multi-framework visual preview metadata, task metrics, team events, and Git branch checks.

export const ARTIFACT_KINDS=Object.freeze([
  Object.freeze({
    id:'pptx',
    label:'PPT 演示文稿',
    shortLabel:'PPT',
    hint:'生成演示幻灯片与结构化提纲，保存到本项目成果中心',
    placeholder:'例如：生成一份 10 页 AgentHub 1.0.0 产品发布路演 PPT，突出协作与安全边界…'
  }),
  Object.freeze({
    id:'product',
    label:'产品原型与页面',
    shortLabel:'产品',
    hint:'生成产品信息架构、原型页面或交互说明成果',
    placeholder:'例如：设计一款面向开发团队的任务看板原型页面与核心交互说明…'
  }),
  Object.freeze({
    id:'plan',
    label:'策划与方案文档',
    shortLabel:'策划',
    hint:'生成 PRD、技术方案、增长或运营策划文档',
    placeholder:'例如：输出 1.0.0 上线推广方案，包含目标用户、卖点对比和一周发布节奏…'
  }),
  Object.freeze({
    id:'video',
    label:'宣传视频脚本与素材',
    shortLabel:'视频',
    hint:'生成宣传片分镜、口播脚本或可预览视频产物',
    placeholder:'例如：制作 30 秒产品发布宣传片分镜脚本，覆盖点选预览与多成员协作场景…'
  }),
  Object.freeze({
    id:'model',
    label:'3D 建模产物',
    shortLabel:'3D 模型',
    hint:'生成三维建模脚本、几何结构说明或模型导出文件',
    placeholder:'例如：生成一个极简低多边形桌面机器人 3D 模型方案与导出文件…'
  }),
  Object.freeze({
    id:'image',
    label:'图片生成成果',
    shortLabel:'图片',
    hint:'生成单张视觉配图、封面或界面概念图并归档',
    placeholder:'例如：生成一张清新薄荷绿与深森绿配色的开发者工作台产品封面图…'
  })
])

const KIND_MAP=new Map(ARTIFACT_KINDS.map(k=>[k.id,k]))

export function artifactKindMeta(kind){
  return KIND_MAP.get(kind)||{id:String(kind||'plan'),label:String(kind||'成果'),shortLabel:String(kind||'成果'),hint:'',placeholder:'请输入主题与具体要求…'}
}

export function validateBranchName(raw){
  if(typeof raw!=='string')return false
  if(!raw||raw.length>80||raw!==raw.trim())return false
  if(!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(raw))return false
  if(raw.includes('..')||raw.includes('//')||raw.includes('@{')||raw.includes('\\'))return false
  if(raw.endsWith('.')||raw.endsWith('/')||raw.endsWith('.lock'))return false
  if(raw.toLowerCase()==='head')return false
  const segments=raw.split('/')
  if(segments.some(seg=>!seg||seg.startsWith('.')||seg.startsWith('-')||seg.endsWith('.lock')))return false
  return true
}

export function formatBytes(bytes){
  const n=Number(bytes)
  if(!Number.isFinite(n)||n<0)return '0 B'
  if(n<1024)return Math.round(n)+' B'
  if(n<1024*1024)return (n/1024).toFixed(1)+' KiB'
  return (n/(1024*1024)).toFixed(2)+' MiB'
}

// Strip active scripting constructs before placing untrusted HTML inside a locked-down <iframe sandbox="" srcdoc>.
export function sanitizeHtmlForSandbox(rawHtml){
  if(typeof rawHtml!=='string')return ''
  let html=rawHtml.slice(0,524288)
  html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'')
  html=html.replace(/<script\b[^>]*\/?>/gi,'')
  html=html.replace(/<(iframe|object|embed|applet|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
  html=html.replace(/<(iframe|object|embed|applet|base)\b[^>]*\/?>/gi,'')
  html=html.replace(/<meta\b[^>]*http-equiv\s*=[^>]*>/gi,'')
  html=html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'')
  html=html.replace(/(\b(?:href|src|action|formaction|xlink:href)\s*=\s*["']?\s*)(?:javascript|vbscript|data\s*:\s*text\/html):/gi,'$1#blocked:')
  return html
}

const TEXT_EXT_RE=/\.(?:md|markdown|txt|json|csv|ya?ml|toml|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|obj|mtl|gltf|sql|sh|xml|ini|log)$/i
const IMG_EXT_RE=/\.(?:png|jpe?g|webp|gif|avif|svg)$/i
const VIDEO_EXT_RE=/\.(?:mp4|webm|ogv)$/i
const AUDIO_EXT_RE=/\.(?:mp3|wav|ogg|m4a)$/i

export function classifyArtifactPreview(file){
  const mime=String(file?.mime||'').split(';',1)[0].trim().toLowerCase()
  const name=String(file?.name||'').trim().toLowerCase()
  if(mime==='text/html'||/\.html?$/i.test(name))return 'sandbox-html'
  if(mime==='image/svg+xml'||name.endsWith('.svg'))return 'safe-img'
  if(/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/.test(mime)||IMG_EXT_RE.test(name))return 'safe-img'
  if(/^video\/(?:mp4|webm|ogg)$/.test(mime)||VIDEO_EXT_RE.test(name))return 'video'
  if(/^audio\/(?:mpeg|wav|ogg|mp4)$/.test(mime)||AUDIO_EXT_RE.test(name))return 'audio'
  if(/^text\/(?:plain|markdown|csv|css|javascript|xml)$/.test(mime)||/^application\/(?:json|javascript|xml)$/.test(mime)||TEXT_EXT_RE.test(name)){
    return 'text'
  }
  return 'binary'
}

export function compareArtifactVersions(baseArt,nextArt){
  const baseFiles=Array.isArray(baseArt?.files)?baseArt.files:[]
  const nextFiles=Array.isArray(nextArt?.files)?nextArt.files:[]
  const baseMap=new Map(baseFiles.filter(f=>f?.name).map(f=>[f.name,f]))
  const nextMap=new Map(nextFiles.filter(f=>f?.name).map(f=>[f.name,f]))
  const names=[...new Set([...baseMap.keys(),...nextMap.keys()])].sort((a,b)=>a.localeCompare(b))
  const counts={added:0,removed:0,modified:0,unchanged:0}
  const rows=names.map(name=>{
    const bf=baseMap.get(name)||null
    const nf=nextMap.get(name)||null
    let status='unchanged'
    if(!bf&&nf)status='added'
    else if(bf&&!nf)status='removed'
    else if(bf.size!==nf.size||bf.mime!==nf.mime)status='modified'
    counts[status]++
    const baseKind=bf?classifyArtifactPreview(bf):''
    const nextKind=nf?classifyArtifactPreview(nf):''
    const isTextLike=k=>k==='text'||k==='sandbox-html'
    const diffableText=Boolean(bf&&nf&&isTextLike(baseKind)&&isTextLike(nextKind))
    const comparableImage=Boolean(bf&&nf&&baseKind==='safe-img'&&nextKind==='safe-img')
    const sizeDelta=(nf?.size??0)-(bf?.size??0)
    return {name,status,baseFile:bf,nextFile:nf,sizeDelta,diffableText,comparableImage}
  })
  const baseSummary=String(baseArt?.summary||'')
  const nextSummary=String(nextArt?.summary||'')
  return {
    base:baseArt,
    next:nextArt,
    summaryChanged:baseSummary!==nextSummary,
    counts,
    rows
  }
}

export function summarizeTaskMetrics(t){
  if(!t||typeof t!=='object'){
    return {durationMs:null,running:false,runCount:0,inputTokens:0,outputTokens:0,cacheTokens:0,totalTokens:0,hasTokens:false,estimatedUSD:0,hasCost:false}
  }
  const runs=Array.isArray(t.runs)?t.runs:[]
  const running=['queued','running'].includes(t.status)
  let durationMs=null
  if(Number.isFinite(t.start)&&Number.isFinite(t.end)&&t.end>=t.start){
    durationMs=t.end-t.start
  }else if(running&&Number.isFinite(t.start)){
    durationMs=Math.max(0,Date.now()-t.start)
  }else{
    const sumRuns=runs.reduce((acc,r)=>{
      if(Number.isFinite(r?.start)&&Number.isFinite(r?.end)&&r.end>=r.start)return acc+(r.end-r.start)
      return acc
    },0)
    if(sumRuns>0)durationMs=sumRuns
  }
  let inputTokens=0,outputTokens=0,cacheTokens=0,hasTokens=false
  let estimatedUSD=0,hasCost=false
  for(const r of runs){
    if(Number.isFinite(r?.input)||Number.isFinite(r?.output)){
      hasTokens=true
      inputTokens+=Number.isFinite(r.input)?r.input:0
      outputTokens+=Number.isFinite(r.output)?r.output:0
    }
    if(Number.isFinite(r?.cache))cacheTokens+=r.cache
    if(Number.isFinite(r?.estimatedUSD)){
      hasCost=true
      estimatedUSD+=r.estimatedUSD
    }
  }
  if(!hasCost&&Number.isFinite(t.estimatedUSD)){
    hasCost=true
    estimatedUSD=t.estimatedUSD
  }else if(!hasCost&&Number.isFinite(t.costUSD)){
    hasCost=true
    estimatedUSD=t.costUSD
  }
  return {
    durationMs,
    running,
    runCount:runs.length,
    inputTokens,
    outputTokens,
    cacheTokens,
    totalTokens:inputTokens+outputTokens,
    hasTokens,
    estimatedUSD,
    hasCost
  }
}

export const TEAM_EVENT_LABELS=Object.freeze({
  plan:'规划',
  assign:'分工',
  discuss:'讨论',
  opinion:'意见',
  progress:'进度',
  tool:'工具',
  handoff:'交接',
  test:'测试',
  verify:'验收',
  review:'复核',
  rework:'返工',
  approval:'待审批',
  branch:'分支',
  done:'完成',
  warn:'提醒',
  error:'异常',
  info:'记录'
})

export function normalizeTeamEvents(raw){
  if(!Array.isArray(raw)||!raw.length)return []
  const cleaned=[]
  for(let i=0;i<raw.length;i++){
    const ev=raw[i]
    if(!ev||typeof ev!=='object')continue
    const message=typeof ev.message==='string'?ev.message.trim():''
    if(!message)continue
    const at=Number.isFinite(ev.at)?ev.at:0
    const agent=typeof ev.agent==='string'?ev.agent.trim():''
    const kind=typeof ev.kind==='string'&&ev.kind.trim()?ev.kind.trim().toLowerCase():'info'
    cleaned.push({
      idx:i,
      at,
      agent,
      kind,
      kindLabel:TEAM_EVENT_LABELS[kind]||ev.kind||'记录',
      message
    })
  }
  cleaned.sort((a,b)=>(a.at-b.at)||(a.idx-b.idx))
  return cleaned
}

const FRAMEWORK_PRESETS={
  static:{kind:'static',label:'静态 HTML',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:false,toolLabel:'独立静态预览服务'},
  vite:{kind:'vite',label:'Vite',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite 本地开发服务'},
  'vite-react':{kind:'vite-react',label:'Vite · React',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (React) 本地开发服务'},
  'vite-vue':{kind:'vite-vue',label:'Vite · Vue',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Vue) 本地开发服务'},
  'vite-svelte':{kind:'vite-svelte',label:'Vite · Svelte',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Svelte) 本地开发服务'},
  react:{kind:'vite-react',label:'Vite · React',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (React) 本地开发服务'},
  vue:{kind:'vite-vue',label:'Vite · Vue',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Vue) 本地开发服务'},
  svelte:{kind:'vite-svelte',label:'Vite · Svelte',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Svelte) 本地开发服务'},
  next:{kind:'next',label:'Next.js',defaultEntry:'',autoEntry:true,needsTrustedTools:true,toolLabel:'Next.js 本地开发服务'},
  nextjs:{kind:'next',label:'Next.js',defaultEntry:'',autoEntry:true,needsTrustedTools:true,toolLabel:'Next.js 本地开发服务'}
}

export function resolveProjectFramework(project,library){
  const raw=project?.frameworkInfo||project?.framework||project?.workspaceInfo?.framework||library?.frameworkInfo||library?.workspaceInfo?.framework||null
  let key='static'
  let extra={}
  if(typeof raw==='string'&&raw.trim()){
    key=raw.trim().toLowerCase()
  }else if(raw&&typeof raw==='object'){
    const rawKind=String(raw.kind||raw.framework||raw.id||'static').trim().toLowerCase()
    key=rawKind||'static'
    extra=raw
  }
  const base=FRAMEWORK_PRESETS[key]||FRAMEWORK_PRESETS.static
  const isNext=base.kind==='next'||extra.autoEntry===true
  const defaultEntry=typeof extra.defaultEntry==='string'
    ?extra.defaultEntry
    :typeof extra.entry==='string'&&!isNext
    ?extra.entry
    :base.defaultEntry
  const needsTrustedTools=typeof extra.needsTrustedTools==='boolean'
    ?extra.needsTrustedTools
    :base.needsTrustedTools
  return {
    kind:base.kind,
    label:typeof extra.label==='string'&&extra.label.trim()?extra.label.trim():base.label,
    isNext,
    autoEntry:isNext||Boolean(extra.autoEntry),
    defaultEntry,
    needsTrustedTools,
    toolLabel:typeof extra.toolLabel==='string'&&extra.toolLabel.trim()?extra.toolLabel.trim():base.toolLabel
  }
}

export function extractBranchRecord(task,fallbackMap=null,projectId=''){
  if(!task||typeof task!=='object')return null
  const candidates=[
    task.branchPublish,
    task.autonomous?.branchPublish,
    task.branch,
    task.autonomous?.branch,
    task.gitBranch,
    task.autonomous?.gitBranch
  ]
  for(const raw of candidates){
    if(!raw)continue
    if(typeof raw==='string'&&raw.trim()){
      return {
        branch:raw.trim(),
        commit:String(task.publishedCommit||task.autonomous?.publishedCommit||''),
        at:task.branchPublishedAt||task.autonomous?.branchPublishedAt||null,
        rolledBack:Boolean(task.branchRolledBack||task.autonomous?.branchRolledBack),
        rolledBackAt:task.branchRolledBackAt||task.autonomous?.branchRolledBackAt||null
      }
    }
    if(typeof raw==='object'){
      const branch=String(raw.branch||raw.name||'').trim()
      if(branch){
        return {
          branch,
          commit:String(raw.commit||raw.sha||raw.hash||''),
          at:raw.at||raw.publishedAt||null,
          rolledBack:Boolean(raw.rolledBack||raw.status==='rolled_back'||raw.status==='rolledBack'),
          rolledBackAt:raw.rolledBackAt||null
        }
      }
    }
  }
  if(typeof task.publishedBranch==='string'&&task.publishedBranch.trim()){
    return {
      branch:task.publishedBranch.trim(),
      commit:String(task.publishedCommit||''),
      at:task.branchPublishedAt||null,
      rolledBack:Boolean(task.branchRolledBack),
      rolledBackAt:task.branchRolledBackAt||null
    }
  }
  if(fallbackMap&&projectId&&task.id){
    return fallbackMap.get(projectId+':'+task.id)||null
  }
  return null
}
