// Shared AgentHub frontend helpers: safe artifact rendering, version diffing,
// multi-framework visual preview metadata, task metrics, team events, Git branch checks,
// DeepSeek execution-only role guards, blocking question cards, and web browse sources.

export const ALL_MEMBERS=Object.freeze(['codex','claude','cursor','antigravity'])
const standardCouncil=Object.freeze(['cursor','codex','antigravity'])
export let COUNCIL_MEMBERS=standardCouncil
export function setClaudeOfficial(enabled){
  COUNCIL_MEMBERS=enabled?Object.freeze(['claude',...standardCouncil]):standardCouncil
}

const MEMBER_LABELS=Object.freeze({
  codex:'Codex',
  claude:'Claude Code',
  cursor:'Cursor',
  antigravity:'Antigravity'
})

const MEMBER_SET=new Set(ALL_MEMBERS)
const COUNCIL_LEAD_MODES=new Set(['team','relay','parallel','visual'])
const DISCUSS_ONLY_RE=/仅讨论|不读取|不访问|不抓取|不抓网页|不看网页|跳过网页|不用网页|不打开网页/i

export function isCouncilMember(agent){
  return typeof agent==='string'&&COUNCIL_MEMBERS.includes(agent)
}

export function isExecutionMember(agent){
  return typeof agent==='string'&&MEMBER_SET.has(agent)
}

export function modeRequiresCouncilLead(mode){
  return typeof mode==='string'&&COUNCIL_LEAD_MODES.has(mode)
}

// Pick an eligible host/advisor/reviewer prioritizing an explicit choice, then eligible members.
export function pickHostAgent(preferred='',available=null,exclude=[],allowed=null){
  const blocked=new Set(exclude instanceof Set?exclude:(Array.isArray(exclude)?exclude:[]))
  const hasAllowed=Array.isArray(allowed)||allowed instanceof Set
  const allowedSet=hasAllowed
    ?new Set([...allowed].map(item=>typeof item==='string'?item:item?.agent).filter(Boolean))
    :null
  const pool=COUNCIL_MEMBERS.filter(a=>!blocked.has(a)&&(!allowedSet||allowedSet.has(a)))
  if(!pool.length)return ''
  if(typeof preferred==='string'&&pool.includes(preferred))return preferred
  const hasAvailMap=Boolean(available&&typeof available==='object')
  if(hasAvailMap){
    const availPick=pool.find(a=>available[a]===true)
    if(availPick)return availPick
  }
  return pool[0]
}

// Pick an independent reviewer/peer distinct from lead and excluded agents.
export function pickPeerAgent(leadAgent='',preferredPeer='',available=null,exclude=[]){
  const blocked=new Set(Array.isArray(exclude)?exclude:[])
  if(leadAgent)blocked.add(leadAgent)
  return pickHostAgent(preferredPeer,available,[...blocked])
}

// Normalize lead and peer for any collaboration mode while respecting the current provider.
export function resolveModeAgents({mode='relay',lead='',peer='',available=null}={}){
  if(mode==='image')return {lead:'codex',peer:null}
  let nextLead=isExecutionMember(lead)?lead:pickHostAgent('',available)
  if(modeRequiresCouncilLead(mode)&&!isCouncilMember(nextLead)){
    nextLead=pickHostAgent('',available)
  }
  const nextPeer=pickPeerAgent(nextLead,peer,available)
  return {lead:nextLead,peer:nextPeer}
}

// Sanitize project or one-shot team config without silently adding unselected members.
// Pick an eligible council lead only from seated members, or leave lead empty when none are seated.
export function normalizeTeamConfig(raw,available=null){
  const strategy=raw?.strategy==='all'?'all':'auto'
  const draft=raw?.draft===true
  const hasExplicitSeats=Array.isArray(raw?.seats)
  const rawSeats=hasExplicitSeats?raw.seats:[]
  const seen=new Set()
  const seats=[]
  for(const s of rawSeats){
    if(!s||typeof s.agent!=='string'||!isExecutionMember(s.agent)||seen.has(s.agent))continue
    seen.add(s.agent)
    seats.push({agent:s.agent,focus:typeof s.focus==='string'?s.focus.trim().slice(0,100):''})
  }
  if(!hasExplicitSeats){
    for(const a of ALL_MEMBERS)seats.push({agent:a,focus:''})
  }
  const seatAgents=seats.map(s=>s.agent)
  const lead=pickHostAgent(raw?.lead,available,[],seatAgents)
  return {lead,strategy,seats,draft}
}

// Sanitize parallel development config: 2 distinct execution workers + 3rd distinct council reviewer.
export function normalizeParallelConfig(raw,available=null){
  const enabled=raw?.enabled===true
  const rawWorkers=Array.isArray(raw?.workers)?raw.workers:[]
  const cleanWorker=(w,fallbackAgent)=>({
    agent:isExecutionMember(w?.agent)?w.agent:fallbackAgent,
    scope:typeof w?.scope==='string'?w.scope.trim().slice(0,500):'',
    files:Array.isArray(w?.files)?w.files.filter(f=>typeof f==='string'&&f.trim()).map(f=>f.trim()):[]
  })
  const w0=cleanWorker(rawWorkers[0],'antigravity')
  let w1=cleanWorker(rawWorkers[1],w0.agent==='codex'?'antigravity':'codex')
  if(w1.agent===w0.agent){
    w1.agent=ALL_MEMBERS.find(a=>a!==w0.agent)||'codex'
  }
  const peer=pickPeerAgent(w0.agent,raw?.peer,available,[w1.agent])
  return {enabled,peer,workers:[w0,w1]}
}

// Validate external links strictly to http(s) without userinfo before rendering anchor hrefs.
export function safeHttpUrl(raw){
  if(typeof raw!=='string')return ''
  const trimmed=raw.trim()
  if(!trimmed||trimmed.length>2048)return ''
  try{
    const parsed=new URL(trimmed)
    if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')return ''
    if(parsed.username||parsed.password)return ''
    const authority=trimmed.replace(/[\t\r\n]/g,'').match(/^https?:[/\\]*([^/\\?#]*)/i)?.[1]||''
    if(authority.includes('@'))return ''
    return parsed.href
  }catch{
    return ''
  }
}

export function questionDraftKey(projectId,taskId,questionId){
  if(!projectId||!taskId||!questionId)return ''
  return `${projectId}:${taskId}:${questionId}`
}

export function normalizeTaskQuestion(raw){
  if(!raw||typeof raw!=='object')return null
  const id=typeof raw.id==='string'?raw.id.trim():''
  const prompt=typeof raw.prompt==='string'?raw.prompt.trim():''
  if(!id||!prompt)return null
  const agent=typeof raw.agent==='string'?raw.agent.trim():''
  const options=[]
  const seen=new Set()
  if(Array.isArray(raw.options)){
    for(const item of raw.options){
      const label=typeof item==='string'?item.trim():''
      if(!label||seen.has(label))continue
      seen.add(label)
      options.push(label)
    }
  }
  const kind=raw.kind==='url'?'url':'choice'
  const allowText=raw.allowText!==false
  const at=Number.isFinite(raw.at)?raw.at:0
  return {id,agent,prompt,options,allowText,kind,at}
}

export function needsDiscussOnlyFallback(question){
  if(!question||question.kind!=='url')return false
  const opts=Array.isArray(question.options)?question.options:[]
  return !opts.some(opt=>DISCUSS_ONLY_RE.test(String(opt||'')))
}

export function normalizeTaskAnswers(raw){
  if(!Array.isArray(raw)||!raw.length)return []
  const list=[]
  for(let i=0;i<raw.length;i++){
    const a=raw[i]
    if(!a||typeof a!=='object')continue
    const answer=typeof a.answer==='string'?a.answer.trim():''
    if(!answer)continue
    list.push({
      idx:i,
      id:typeof a.id==='string'?a.id.trim():'',
      agent:typeof a.agent==='string'?a.agent.trim():'',
      prompt:typeof a.prompt==='string'?a.prompt.trim():'',
      answer,
      at:Number.isFinite(a.at)?a.at:0
    })
  }
  list.sort((x,y)=>(x.at-y.at)||(x.idx-y.idx))
  return list
}

export function normalizeTaskBrowse(raw){
  if(!raw)return []
  const items=Array.isArray(raw)?raw:[raw]
  const out=[]
  for(const item of items){
    if(!item||typeof item!=='object')continue
    const url=typeof item.url==='string'?item.url.trim():''
    const title=typeof item.title==='string'?item.title.trim():''
    const text=typeof item.text==='string'?item.text.trim():''
    if(!url&&!title&&!text)continue
    out.push({
      url,
      safeUrl:safeHttpUrl(url),
      title,
      text
    })
  }
  return out
}

// Separate blocking questions from file/code approval items so UI never conflates them.
export function countPendingTasks(tasks){
  let questions=0,approvals=0
  for(const t of Array.isArray(tasks)?tasks:[]){
    if(!t||typeof t!=='object')continue
    if(t.status==='question')questions++
    else if(t.status==='approval')approvals++
  }
  return {total:questions+approvals,questions,approvals}
}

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
    runCount:runs.length+runs.reduce((acc,r)=>{
      if(!r?.translation)return acc
      return acc+(Number.isFinite(r.translation.calls)?r.translation.calls:1)
    },0),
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
  help:'协助',
  cover:'补位',
  failover:'补位',
  critique:'互评',
  peer_review:'互评',
  question:'提问',
  answer:'已回答',
  browse:'读网页',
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

const AGENT_TOKEN_PATTERN='(?:Claude\\s*Code|DeepSeek|Antigravity|Cursor|Codex|claude|codex|cursor|antigravity)'
const COVER_MSG_RE=new RegExp(`(${AGENT_TOKEN_PATTERN})\\s*(?:已)?(?:自动)?(?:补位|接手|接替|替补|代为完成|接管)+(?:了)?\\s*(${AGENT_TOKEN_PATTERN})`,'i')
const HELP_MSG_RE=new RegExp(`(${AGENT_TOKEN_PATTERN})\\s*(?:回应|协助|帮助|支援|替|帮)\\s*(${AGENT_TOKEN_PATTERN})`,'i')
const ASK_HELP_MSG_RE=new RegExp(`(${AGENT_TOKEN_PATTERN})\\s*向\\s*(${AGENT_TOKEN_PATTERN})\\s*(?:请求协助|求助|请教)`,'i')
const REVIEW_PAIR_MSG_RE=new RegExp(`(${AGENT_TOKEN_PATTERN})\\s*(?:独立)?(?:互评|评审|复核|审阅|点评|补充|反驳|质疑|纠偏)(?:了)?\\s*(${AGENT_TOKEN_PATTERN})`,'i')
const COVER_HINT_RE=/补位|替补|接手|接替|接管|代为完成/

function canonicalAgentId(raw){
  if(typeof raw!=='string')return ''
  const s=raw.trim().toLowerCase().replace(/\s+/g,' ')
  if(s==='codex')return 'codex'
  if(s==='cursor')return 'cursor'
  if(s==='antigravity')return 'antigravity'
  if(s==='claude'||s==='claude code'||s==='deepseek')return 'claude'
  return ''
}

function memberLabel(id){
  return MEMBER_LABELS[id]||id||''
}

// Parse who helped, covered, or reviewed whom from structured fields or existing teamEvents messages.
export function extractTeamRelation(ev){
  if(!ev||typeof ev!=='object')return null
  const kind=typeof ev.kind==='string'?ev.kind.trim().toLowerCase():''
  const msg=typeof ev.message==='string'?ev.message.trim():''
  const evAgent=canonicalAgentId(ev.agent)
  const rawFrom=canonicalAgentId(ev.from||ev.helper||ev.reviewer||ev.agent)
  const rawTo=canonicalAgentId(ev.to||ev.target||ev.forAgent||ev.failedAgent||ev.peer)
  if(rawFrom&&rawTo&&rawFrom!==rawTo){
    if(kind==='cover'||kind==='failover'){
      return {type:'cover',actor:rawFrom,target:rawTo,badge:'补位',label:`${memberLabel(rawFrom)} 补位 ${memberLabel(rawTo)}`}
    }
    if(kind==='help'){
      return {type:'help',actor:rawFrom,target:rawTo,badge:'协助',label:`${memberLabel(rawFrom)} 帮 ${memberLabel(rawTo)}`}
    }
    if(kind==='review'||kind==='rework'||kind==='critique'||kind==='peer_review'){
      const verb=kind==='rework'?'退回':'评'
      return {type:'review',actor:rawFrom,target:rawTo,badge:kind==='rework'?'退回':'互评',label:`${memberLabel(rawFrom)} ${verb} ${memberLabel(rawTo)}`}
    }
  }
  const coverMatch=msg.match(COVER_MSG_RE)
  if(coverMatch){
    const actor=canonicalAgentId(coverMatch[1])||evAgent
    const target=canonicalAgentId(coverMatch[2])
    if(actor&&target&&actor!==target){
      return {type:'cover',actor,target,badge:'补位',label:`${memberLabel(actor)} 补位 ${memberLabel(target)}`}
    }
  }
  const askMatch=msg.match(ASK_HELP_MSG_RE)
  if(askMatch){
    const actor=canonicalAgentId(askMatch[1])||evAgent
    const target=canonicalAgentId(askMatch[2])
    if(actor&&target&&actor!==target){
      return {type:'askHelp',actor,target,badge:'求助',label:`${memberLabel(actor)} 求助 ${memberLabel(target)}`}
    }
  }
  const helpMatch=msg.match(HELP_MSG_RE)
  if(helpMatch){
    const actor=canonicalAgentId(helpMatch[1])||evAgent
    const target=canonicalAgentId(helpMatch[2])
    if(actor&&target&&actor!==target){
      if(COVER_HINT_RE.test(msg)){
        return {type:'cover',actor,target,badge:'补位',label:`${memberLabel(actor)} 补位 ${memberLabel(target)}`}
      }
      return {type:'help',actor,target,badge:'协助',label:`${memberLabel(actor)} 帮 ${memberLabel(target)}`}
    }
  }
  const revPairMatch=msg.match(REVIEW_PAIR_MSG_RE)
  if(revPairMatch){
    const actor=canonicalAgentId(revPairMatch[1])||evAgent
    const target=canonicalAgentId(revPairMatch[2])
    if(actor&&target&&actor!==target){
      return {type:'review',actor,target,badge:'互评',label:`${memberLabel(actor)} 评 ${memberLabel(target)}`}
    }
  }
  if((kind==='review'||kind==='critique'||kind==='peer_review')&&evAgent){
    return {type:'review',actor:evAgent,target:'',badge:'互评',label:`${memberLabel(evAgent)} 参与互评`}
  }
  if(kind==='rework'&&evAgent&&/复核|评审|退回/.test(msg)){
    return {type:'review',actor:evAgent,target:'',badge:'退回',label:`${memberLabel(evAgent)} 退回返工`}
  }
  return null
}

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
    const relation=extractTeamRelation({...ev,agent,kind,message})
    cleaned.push({
      idx:i,
      at,
      agent,
      kind,
      kindLabel:TEAM_EVENT_LABELS[kind]||ev.kind||'记录',
      message,
      relation
    })
  }
  cleaned.sort((a,b)=>(a.at-b.at)||(a.idx-b.idx))
  return cleaned
}

// Collect unique concise who-helped/covered/reviewed-whom badges from normalized teamEvents.
export function summarizeTeamRelations(events){
  const list=Array.isArray(events)?events:[]
  const out=[]
  const seen=new Set()
  for(const ev of list){
    const rel=ev?.relation||extractTeamRelation(ev)
    if(!rel||!rel.label)continue
    const key=`${rel.type}:${rel.actor}:${rel.target}:${rel.label}`
    if(seen.has(key))continue
    seen.add(key)
    out.push(rel)
  }
  return out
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
  const saved=task.gitBranch
  if(saved?.branch){
    return {
      branch:String(saved.branch),
      commit:String(saved.commit||''),
      at:saved.at||null,
      rolledBack:saved.status==='rolled_back',
      rolledBackAt:saved.rolledBackAt||null
    }
  }
  return fallbackMap?.get(projectId+':'+task.id)||null
}

// Single-flight polling controller (F10 + F11): never aborts slow responses, schedules next poll
// only after completion, tracks live/slow/offline/error, and freezes timers when not live.
export function createSyncController({
  pollFn,
  intervalMs=1250,
  slowThresholdMs=1500,
  onStateChange=null,
  now=()=>Date.now(),
  setTimer=(fn,ms)=>setTimeout(fn,ms),
  clearTimer=id=>clearTimeout(id)
}={}){
  if(typeof pollFn!=='function')throw Error('createSyncController requires pollFn')
  let connState='live'
  let lastConfirmedAt=now()
  let lastError=''
  let inFlight=false
  let running=false
  let pollTimer=null
  let slowTimer=null
  let queuedForce=false
  let queuedArgs=null
  let waiters=[]
  let queuedWaiters=[]

  const snapshot=()=>({connState,lastConfirmedAt,lastError,inFlight})
  const emit=()=>{try{onStateChange?.(snapshot())}catch{}}
  const setConn=(next,errMsg='')=>{
    const changed=connState!==next||lastError!==errMsg
    connState=next
    lastError=errMsg
    if(changed)emit()
  }
  const clearPollTimer=()=>{if(pollTimer!==null){clearTimer(pollTimer);pollTimer=null}}
  const clearSlowTimer=()=>{if(slowTimer!==null){clearTimer(slowTimer);slowTimer=null}}
  const scheduleNext=()=>{
    clearPollTimer()
    if(!running)return
    pollTimer=setTimer(()=>{
      pollTimer=null
      void runOnce({force:false})
    },intervalMs)
  }

  async function runOnce(opts={}){
    if(inFlight){
      // P2-17: Forced triggers (e.g. switching projects) MUST wait for their OWN queued poll to finish, not the stale in-flight poll!
      if(opts.force||opts.id!==undefined){
        queuedForce=true
        queuedArgs=opts
        return new Promise(resolve=>queuedWaiters.push(resolve))
      }
      return new Promise(resolve=>waiters.push(resolve))
    }
    clearPollTimer()
    inFlight=true
    clearSlowTimer()
    slowTimer=setTimer(()=>{
      slowTimer=null
      if(inFlight&&connState==='live')setConn('slow','')
    },slowThresholdMs)
    let result=null
    try{
      result=await pollFn({...opts,wasOffline:connState==='offline'})
      clearSlowTimer()
      // P3-1: Skipped polls (e.g. while user is typing an answer) must NOT mark a dead server as 'live'.
      if(!result?.skipped){
        lastConfirmedAt=now()
        setConn('live','')
      }
    }catch(err){
      clearSlowTimer()
      const status=Number(err?.httpStatus||err?.status||0)
      const msg=String(err?.message||'连接失败')
      if(status>=400){
        setConn('error',msg)
      }else{
        setConn('offline',msg)
      }
    }finally{
      inFlight=false
      const resolvedWaiters=waiters
      waiters=[]
      for(const fn of resolvedWaiters){try{fn(snapshot())}catch{}}
      if(queuedForce){
        const nextArgs=queuedArgs||{force:true}
        const nextWaiters=queuedWaiters
        queuedForce=false
        queuedArgs=null
        queuedWaiters=[]
        waiters.push(...nextWaiters)
        void runOnce(nextArgs)
      }else if(running){
        scheduleNext()
      }
    }
    return result
  }

  return {
    start(){
      if(running)return
      running=true
      scheduleNext()
    },
    stop(){
      running=false
      clearPollTimer()
      clearSlowTimer()
      queuedForce=false
      queuedArgs=null
      for(const fn of [...waiters,...queuedWaiters]){try{fn(snapshot())}catch{}}
      waiters=[]
      queuedWaiters=[]
    },
    trigger(opts={}){
      return runOnce(opts)
    },
    getState:snapshot,
    timerNow(currentNow=now()){
      return connState==='live'?currentNow:lastConfirmedAt
    }
  }
}

// Compute minimal keyed DOM patch operations so unchanged cards keep selection, open details, and images (F30).
export function planKeyedPatch(currentItems=[],nextItems=[]){
  const curMap=new Map()
  for(const item of currentItems){
    if(item?.id)curMap.set(item.id,item.sig)
  }
  const nextIds=new Set()
  const unchangedIds=[]
  const updatedIds=[]
  const insertedIds=[]
  for(const item of nextItems){
    if(!item?.id)continue
    nextIds.add(item.id)
    if(!curMap.has(item.id)){
      insertedIds.push(item.id)
    }else if(curMap.get(item.id)===item.sig){
      unchangedIds.push(item.id)
    }else{
      updatedIds.push(item.id)
    }
  }
  const removedIds=[]
  for(const item of currentItems){
    if(item?.id&&!nextIds.has(item.id))removedIds.push(item.id)
  }
  return {unchangedIds,updatedIds,insertedIds,removedIds}
}

// Room retains its legacy meaning. A named conversation never aliases its member's original thread.
export function composerKey(projectId, room, conversationId = '') {
  return projectId + ':' + room + (conversationId ? ':' + conversationId : '')
}
export function inConversation(task, room, conversationId = '') {
  const owner = task?.replyOrigin || task
  return owner?.room === room && (owner.conversationId ?? '') === conversationId
}
export function validConversation(project, room, conversationId = '') {
  if (room === 'group') return conversationId === ''
  return ALL_MEMBERS.includes(room) && (conversationId === '' ||
    Boolean(project?.conversations?.some(c => c.id === conversationId && c.room === room)))
}
export function guideTitle(name) {
  return String(name).replace(/^project:/,'项目 · ').replace(/^personal:/,'个人 · ')
}
export function guideConflict(name, refs) {
  const base = n=>n.replace(/^(?:personal|project):/,'').replace(/^(?:codex|claude)-/,'').toLowerCase()
  const qualified = n=>/^(?:personal|project):/.test(n)
  return refs.some(r=>r.kind === 'skill' && (qualified(name) || qualified(r.name)) && base(r.name) === base(name))
}
export function effectivePluginChoice(saved, available, references) {
  if (!saved || saved.mode === 'auto') return { mode: 'auto', skills: [] }
  if (saved.mode === 'none') return { mode: 'none', skills: [] }
  const installed = new Set(available)
  const explicit = new Set(references.filter(r => r.kind === 'skill').map(r => r.name))
  return { mode: 'manual', skills: saved.skills.filter(name => installed.has(name) && !explicit.has(name) && !guideConflict(name,references)) }
}
export function pluginSendFields(choice, includeAuto = false) {
  if (!includeAuto && choice.mode === 'auto') return {}
  return { pluginSelection: { mode: choice.mode, skills: [...choice.skills] } }
}

// Keep attachment bodies and capability grants out of browser storage. A delayed acknowledgment
// cannot consume a newer draft, even when the user typed the same text again.
export function createComposerStore(storage) {
  const rows = new Map()
  const keyFor = key => 'agenthub.composer.v1.' + key
  function row(key) {
    if (!rows.has(key)) {
      let text = '', saved = null
      try {
        saved = storage?.getItem(keyFor(key)) ?? null
        // Legacy drafts are plain strings. Only this envelope carries a writer revision.
        text = saved?.startsWith('agenthub-draft-v2:') ? JSON.parse(saved.slice(18)).text : saved
      } catch { text = saved }
      rows.set(key,{text:typeof text === 'string' ? text.slice(0,8000) : '',version:0,saved})
    }
    return rows.get(key)
  }
  function write(key, text, force = false) {
    const r = row(key)
    if (!force && r.text === text) return
    r.text = text
    r.version++
    try {
      const next = text ? 'agenthub-draft-v2:' + JSON.stringify({revision:crypto.randomUUID(),text}) : null
      if (next) storage?.setItem(keyFor(key),next)
      else storage?.removeItem(keyFor(key))
      r.saved = next
    } catch {}
  }
  function isCurrent(key) {
    if (!storage) return true
    try { return (storage.getItem(keyFor(key)) ?? null) === row(key).saved } catch { return true }
  }
  return {
    read: key => row(key).text,
    isCurrent,
    write,
    capture: key => ({key, version:row(key).version}),
    settle(snapshot) {
      if (row(snapshot.key).version !== snapshot.version || !isCurrent(snapshot.key)) return false
      write(snapshot.key, '', true)
      return true
    }
  }
}

// Persist read-only guide names and the opt-out, never executable grants, payloads or credentials.
export function createPluginDrafts(storage) {
  const choices = new Map(), written = new Map()
  const slot = key => 'agenthub.plugin-choice.v1.' + key
  const normalize = raw => ({
    mode: raw?.mode === 'none' ? 'none' : 'manual',
    skills: raw?.mode === 'manual' && Array.isArray(raw.skills)
      ? raw.skills.filter(n => typeof n === 'string' && n.length <= 160).slice(0,6) : []
  })
  return {
    get(key) {
      if (!choices.has(key)) {
        try {
          const saved = storage?.getItem(slot(key))
          written.set(key,saved ?? null)
          if (saved) choices.set(key, normalize(JSON.parse(saved)))
          else choices.set(key,undefined)
        } catch { choices.set(key, {mode:'manual',skills:[]}) }
      }
      return choices.get(key)
    },
    set(key, value) {
      const next = normalize(value)
      choices.set(key, next)
      try {
        const raw = JSON.stringify({...next,revision:crypto.randomUUID()})
        storage?.setItem(slot(key),raw)
        written.set(key,raw)
      } catch {}
    },
    isCurrent(key) {
      if (!storage) return true
      try { return (storage.getItem(slot(key)) ?? null) === (written.get(key) ?? null) } catch { return true }
    },
    delete(key) {
      choices.set(key,undefined)
      try { storage?.removeItem(slot(key)); written.set(key,null) } catch {}
    }
  }
}

const vctProperties = Object.freeze({
  fontSize:'字号', paddingTop:'上内边距', marginTop:'上外边距', borderRadius:'圆角',
  color:'文字颜色', backgroundColor:'背景颜色', translate:'位移'
})
const vctLength = /^-?(?:0|(?:\d{1,5}(?:\.\d{1,5})?|\.\d{1,5})(?:px|%|rem|em))$/
function isVctValue(name, value) {
  if (typeof value !== 'string' || !value || value.length > 96 || value !== value.trim() || /[\r\n\t]/.test(value)) return false
  if (name === 'color' || name === 'backgroundColor') {
    return /^(?:#[\da-f]{3,8}|rgba?\([\d.,% /]+\)|transparent)$/i.test(value)
  }
  if (name === 'translate' && value === 'none') return true
  const parts = value.split(/ +/)
  const limit = name === 'borderRadius' ? 4 : name === 'translate' ? 2 : 1
  return parts.length <= limit && parts.every(part => vctLength.test(part))
}
export function readVctChange(raw, target) {
  if (!['react','vue'].includes(target) || !raw || typeof raw !== 'object' ||
      Object.keys(raw).sort().join('|') !== 'after|before|column|file|line|scope|styleKey|tag') throw Error('微调内容不完整，请重新点选。')
  const {file,line,column,tag,scope,styleKey,before,after} = raw
  if (typeof file !== 'string' || file.length > 240 || !/^src\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(tsx|jsx|vue|html)$/.test(file) ||
      !Number.isSafeInteger(line) || line < 1 || line > 1e6 || !Number.isSafeInteger(column) || column < 1 || column > 1e6 ||
      typeof tag !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,70}$/.test(tag)) throw Error('无法确认目标文件和位置，请重新点选。')
  if (!['single-element','call-site'].includes(scope)) throw Error('这里只接收单个元素或当前调用处的微调。')
  if (typeof styleKey !== 'string' || !Object.hasOwn(vctProperties,styleKey) || before === after ||
      !isVctValue(styleKey,before) || !isVctValue(styleKey,after)) throw Error('请选择一项能够明确比较的样式调整。')
  return {file:'fixtures/' + target + '-playground/' + file,line,column,tag,scope,styleKey,before,after}
}
export function formatVctChange(change) {
  const {file,line,column,tag,scope,styleKey,before,after} = change
  return [tag, vctProperties[styleKey] + ' ' + before + ' → ' + after,
    scope === 'call-site' ? '仅当前调用处' : '仅当前元素', file + ':' + line + ':' + column].join(' · ')
}
export function createVctBridge(timeoutMs = 4500) {
  let pending = null
  function cancel(reason = '预览或对话已切换，本次交接已失效。') {
    if (!pending) return
    const old = pending
    pending = null
    clearTimeout(old.timer)
    old.reject(Error(reason))
  }
  function request(read) {
    cancel()
    return new Promise((resolve,reject) => {
      const current = read()
      if (!current?.frame || !current.key || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(current.origin) ||
          !Number.isSafeInteger(current.epoch) || !['react','vue'].includes(current.target)) {
        return reject(Error('请在原对话展开本机 VCT 预览。'))
      }
      const requestId = crypto.randomUUID()
      const timer = setTimeout(()=>cancel('没有收到微调，请先打开「点选微调」，选中元素并输入一个新值。'),timeoutMs)
      pending = {ticket:{...current},read,resolve,reject,requestId,timer}
      try { current.frame.postMessage({type:'agenthub:vct-request',version:1,requestId}, current.origin) }
      catch { cancel('无法连接预览，请重新打开。') }
    })
  }
  function receive(event) {
    if (!pending) return false
    const {ticket,requestId,read,timer,resolve,reject} = pending
    const msg = event.data
    if (event.source !== ticket.frame || event.origin !== ticket.origin || msg?.type !== 'agenthub:vct-response' ||
        msg.version !== 1 || msg.requestId !== requestId) return false
    const active = read()
    if (!active || ['frame','origin','key','generation','target','epoch'].some(k=>active[k] !== ticket[k])) {
      cancel()
      return false
    }
    clearTimeout(timer)
    pending = null
    try {
      if (msg.error || Object.keys(msg).sort().join('|') !== 'change|requestId|type|version') {
        throw Error('请确认选中了单个目标，只有一项样式改动，且差异预览仍有效。')
      }
      resolve(readVctChange(msg.change,ticket.target))
    } catch (e) { reject(e) }
    return true
  }
  return {request,receive,cancel}
}

export function privateModelChoice(settings, overrides, room, conversationId) {
  const override = overrides?.[conversationId || room]
  if (override?.model) return {model:override.model,...(override.effort ? {effort:override.effort} : {})}
  const project = settings?.project?.[room], global = settings?.global?.[room]
  if (project?.effort && !project.model) return {...global, ...project}
  return project || global || null
}
export function confirmedModel(run) {
  return run?.modelReported === true && typeof run.model === 'string' && run.model.trim() ? run.model : '未回报'
}
export function reviewedTurn(msg, generation, fingerprint) {
  if (typeof fingerprint !== 'string' || !fingerprint) throw Error('本轮预览未能核实，请重试。')
  return {signature:JSON.stringify(msg),generation,fingerprint}
}
export function verifyReviewedTurn(proof, msg, generation) {
  if (!proof || proof.generation !== generation || proof.signature !== JSON.stringify(msg)) {
    throw Error('对话或消息内容已变化，请重新预览。')
  }
  return proof.fingerprint
}
export function turnSourceLabels(plugins) {
  if (!plugins) return '未记录'
  const skills = plugins.skills || []
  const refs = skills.filter(x=>x.source === 'manual').length
  const selected = skills.length - refs
  const mode = plugins.mode === 'manual' ? '手动 ' + selected + ' 项'
    : plugins.mode === 'none' ? '本次不用插件'
    : plugins.enabled === false ? '项目已关闭自动匹配' : '自动匹配 ' + selected + ' 项'
  return mode + (refs ? ' · 另有 ' + refs + ' 项明确引用' : '')
}


// A retry recreates a draft, not an old write permission or a live preview attachment.
export function replayDraft(task) {
  const suffix = /\n\n\[网页微调 · 尚未写入\]\n[^\n]+ · fixtures\/(?:react|vue)-playground\/src\/[^\n]+:\d+:\d+\n保持其余实例和共享定义不变。若无法只调整此处，请停止并说明。$/
  const text = task.text.replace(suffix,'')
  const plugins = task.plugins?.mode === 'manual'
    ? {mode:'manual',skills:(task.plugins.skills || []).filter(x=>x.source === 'selected').map(x=>x.name)}
    : task.plugins?.mode === 'none' ? {mode:'none',skills:[]} : null
  return {text,refs:structuredClone(task.refs || []),plugins,needsTarget:text !== task.text}
}

// The execution actor is not the conversation owner. Keep children beside their source.
export function conversationFeed(all, room, conversationId = '') {
  const visible = all.filter(t=>inConversation(t,room,conversationId))
  const children = new Map()
  for (const child of visible) {
    if (!child.replyOrigin) continue
    const parent = child.replyOrigin.taskId
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(child)
  }
  return visible.filter(t=>!t.replyOrigin).flatMap(t=>[t,...(children.get(t.id)||[])])
}
export function replyFields(projectId, task, runId, executor, excerpt, instruction) {
  const run = task?.runs?.find(r=>r.id === runId)
  if (!task || task.imported || task.replyOrigin || task.status !== 'done' || !['chat','team','relay','parallel'].includes(task.mode) ||
      run?.status !== 'done' || !run.answer?.trim()) throw Error('请选择已完成的讨论回复。')
  if (!['codex','cursor','antigravity'].includes(executor)) throw Error('请选择可执行的本机成员。')
  const quote = excerpt.trim()
  if (!quote || !run.answer.includes(quote) || quote.length > 6000) throw Error('请保留原回复中连续的一段文字，最多 6000 字。修改意见请写在下方。')
  if (instruction.trim().length > 1200) throw Error('补充要求最多 1200 字。')
  return {id:projectId, room:task.room,...(task.conversationId ? {conversationId:task.conversationId} : {}),
    task:task.id, run:runId, executor, excerpt:quote, instruction:instruction.trim()}
}
export function executionStatus(task) {
  if (task.sandboxEdit?.undone) return '已撤回写回'
  if (task.sandboxEdit?.written) return '已写回工作区'
  return ({queued:'已排队',running:'正在副本中执行',question:'等你回答',approval:'副本已改 · 待你审阅',failed:'执行未完成',
    stopped:'已停止',rejected:'已拒绝 · 没有写回',interrupted:'执行中断',done:'已完成 · 没有文件改动'})[task.status] || '待核对'
}

export function executionDisplay(task, role) {
  return task?.replyOrigin ? {role:'关联执行',kind:'关联执行',status:executionStatus(task)} : {role,kind:'',status:''}
}

// Count the records shown below, independently of planned steps and translation calls.
export function executionHistoryLabel(task) {
  const records = task.runs || []
  if (!records.length) return '暂无记录'
  const done = records.filter(run=>run.status === 'done').length
  return done === records.length ? done + ' 条' : '共 ' + records.length + ' 条 · 完成 ' + done + ' 条'
}

// Keep offsets in UTF-16 so that the view can apply them to a DOM Range without
// writing markup into a reply, an editor, a code sample or a copied excerpt.
export function conversationMatches(all, room, conversationId, query, plain = s=>s) {
  const hits = []
  const needle = String(query || '').trim().slice(0,160)
  if (!needle) return {hits,limited:false}
  const exact = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu')
  function scan(t, kind, raw, more = {}, rich = true) {
    if (typeof raw !== 'string' || !raw) return false
    const text = rich ? plain(raw) : raw
    exact.lastIndex = 0
    let match
    while ((match = exact.exec(text)) !== null) {
      if (hits.length === 500) return true
      hits.push({taskId:t.id,kind,...more,start:match.index,end:match.index + match[0].length})
    }
    return false
  }
  for (const t of conversationFeed(all,room,conversationId)) {
    if (scan(t,t.replyOrigin?'excerpt':'message',t.text,{},!t.replyOrigin)) return {hits,limited:true}
    for (const [index,a] of normalizeTaskAnswers(t.answers).entries()) {
      if (scan(t,'pastQuestion',a.prompt,{index},false) || scan(t,'pastAnswer',a.answer,{index},false)) return {hits,limited:true}
    }
    for (const r of t.runs||[]) {
      if (scan(t,'reply',r.answer,{runId:r.id})) return {hits,limited:true}
    }
    const q = t.status === 'question' && normalizeTaskQuestion(t.question)
    if (q && scan(t,'question',q.prompt,{questionId:q.id})) return {hits,limited:true}
  }
  return {hits,limited:false}
}

function workOutcome(t) {
  const record = t.sandboxEdit || t.autonomous || (t.engineering && t)
  return record?.undone ? 'undone' : record?.written ? 'written' : undefined
}

// A status update can only point at an existing conversation. Never dispatch
// anything from this data. A stale question is a pointer to its history.
export function activityDestination(project, item) {
  if (!item || !project || item.projectId !== project.id || !validConversation(project,item.room,item.conversationId)) return null
  const task = project.tasks.find(t=>t.id === item.taskId)
  if (!task || !inConversation(task,item.room,item.conversationId)) return null
  if (task.replyOrigin) {
    const src = project.tasks.find(t=>t.id === task.replyOrigin.taskId)
    if (!src || src.replyOrigin || !inConversation(src,item.room,item.conversationId) ||
        !src.runs?.some(r=>r.id === task.replyOrigin.runId)) return null
  }
  const q = task.status === 'question' ? normalizeTaskQuestion(task.question) : null
  const stale = task.status !== item.status || (q?.id || '') !== (item.questionId || '') ||
    Boolean(task.status === 'question' && !q) || workOutcome(task) !== item.outcome
  return {task,stale,question:!stale && Boolean(q)}
}
export function activityGroups(state) {
  const {project,activity} = state || {}
  if (activity && ['pending','running','recent'].every(key=>Array.isArray(activity[key]))) return activity
  const groups = {pending:[],running:[],recent:[]}
  for (const t of project?.tasks || []) {
    const owner = t.replyOrigin || t
    const q = t.status === 'question' && normalizeTaskQuestion(t.question)
    const outcome = workOutcome(t)
    const item = {projectId:project.id,room:owner.room,taskId:t.id,status:t.status,at:q?.at || t.end || t.at || 0,
      ...(owner.conversationId ? {conversationId:owner.conversationId} : {}),...(q ? {questionId:q.id} : {}),...(outcome?{outcome}:{})}
    if (!activityDestination(project,item) || (t.status === 'question' && !q)) continue
    if (['question','approval','waiting'].includes(t.status)) groups.pending.push(item)
    else if (['running','queued'].includes(t.status)) groups.running.push(item)
    else groups.recent.push(item)
  }
  for (const list of Object.values(groups)) list.sort((a,b)=>b.at - a.at)
  groups.recent = groups.recent.slice(0,30)
  return groups
}
export function readingPlace(project, saved) {
  if (!project || !saved || !validConversation(project,saved.room,saved.conversationId)) return null
  const result = {room:saved.room,conversationId:saved.conversationId || ''}
  if (!saved.taskId && !saved.anchorId) return result
  const ids = new Set(conversationFeed(project.tasks,result.room,result.conversationId).map(t=>t.id))
  if (ids.has(saved.taskId)) result.taskId = saved.taskId
  if (ids.has(saved.anchorId)) {
    result.anchorId = saved.anchorId
    result.offset = Number.isFinite(saved.offset) ? Math.trunc(saved.offset) : 0
  }
  return result
}

// The names belong to the immutable offline seed. Never match real projects.
export function offlineExamples(data) {
  if (data?.setup?.trial !== true || data.setup.simulation !== true) return null
  const unique = name=>{
    const list = data.projects.filter(p=>p.name === name)
    return list.length === 1 ? list[0].id : null
  }
  return {demo:unique('回执与撤回 · 模拟工程'),vct:unique('VCT · 网页示例'),basic:unique('设计验证 · 本机模拟')}
}
export function exampleDraft(data, id, room, current) {
  return id && offlineExamples(data)?.demo === id && room === 'claude' && current === '' ? '把样例圆角改到 30px' : null
}
export function rankedReferences(list, query) {
  if (!query) return list
  const part = query.toLowerCase()
  function rank(item) {
    const leaf = item.name.toLowerCase().split(/[/:]/).at(-1)
    return leaf === part ? 0 : leaf.startsWith(part) ? 1 : leaf.includes(part) ? 2 : 3
  }
  return list.map(item=>({item,score:rank(item)})).sort((a,b)=>a.score-b.score).map(r=>r.item)
}

// Follow the same bounded projection as the activity dialog. The startup
// snapshot is history, and only identifiers live in this window's tracker.
export function createResultTracker() {
  let known = null, fresh = new Map(), last = 0
  const key = item=>JSON.stringify([item.projectId,item.room,item.conversationId||'',item.taskId])
  const belongs = (owner,p,r,c)=>owner.projectId===p && owner.room===r && (c===undefined||owner.conversationId===c)
  return {
    observe(recent) {
      const next = new Map(), seen = new Set()
      let watermark = last
      for (const item of recent) {
        const id = key(item)
        seen.add(id)
        if (Number.isFinite(item.at)) watermark = Math.max(watermark,item.at)
        if (!known || !['done','failed','interrupted'].includes(item.status) || item.outcome==='undone') continue
        if (fresh.has(id) || (!known.has(id) && item.at>0 && item.at>=last)) {
          next.set(id,{projectId:item.projectId,room:item.room,conversationId:item.conversationId||''})
        }
      }
      known = seen
      last = watermark
      fresh = next
    },
    read(p,r,c) {
      for (const [id,owner] of fresh) if (belongs(owner,p,r,c)) fresh.delete(id)
    },
    count(p,r,c) { return [...fresh.values()].filter(owner=>belongs(owner,p,r,c)).length },
    has(item) { return fresh.has(key(item)) },
    get size(){return fresh.size}
  }
}
export function keepMaterials(choice, refs, checked) {
  const keep = new Set(checked)
  return {choice:{mode:choice.mode,skills:choice.skills.filter((_,i)=>keep.has('p'+i))},refs:refs.filter((_,i)=>keep.has('r'+i))}
}
