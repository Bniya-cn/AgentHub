import {resolve,sep,dirname,posix,isAbsolute,join,relative} from 'node:path'
import {lstatSync,realpathSync,readFileSync,readdirSync,statSync} from 'node:fs'
import {safePath,relativeFile,protectedDoc,blocked} from './refs.mjs'
import {listSandboxFiles} from './autonomous.mjs'
import {classifyTaskDomain,scoreAgent,rankAgents,pickDynamicReviewer} from './team.mjs'

let frameworkMod=null
try{
  frameworkMod=await import('./framework.mjs')
}catch(err){
  if(err?.code!=='ERR_MODULE_NOT_FOUND'&&err?.code!=='ERR_UNSUPPORTED_DIR_IMPORT')throw err
}

export const AGENT_ROLES=Object.freeze({
  codex:'Codex',
  claude:'Claude Code',
  cursor:'Cursor',
  antigravity:'Antigravity'
})

// Role affinities used when assigning work across available real CLI agents.
export const AGENT_SPECIALTIES=Object.freeze({
  claude:'简单界面调整、小模块实现与测试检查',
  antigravity:'文案表达、视觉与图片/视频体验分析、界面样式设计',
  cursor:'复杂工程检索、跨文件架构实现与独立工程复核',
  codex:'综合工程实现、代码重构与独立复核'
})

export const ACTION_OPS=new Set(['click','fill','press'])
export const CHECK_OPS=new Set(['text','placeholder','visible','css','contains','count'])
const ALL_OPS=new Set([...ACTION_OPS,...CHECK_OPS])
const CSS_PROP_RE=/^[a-z-]{1,60}$/i
const INT_RE=/^\d{1,6}$/

function cleanStr(v,max=300){
  if(typeof v!=='string')return ''
  return v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').trim().slice(0,max)
}

export function frameworkDisplayName(kind=''){
  const k=String(kind||'').toLowerCase()
  if(/next/.test(k))return 'Next.js'
  if(/svelte/.test(k))return 'Vite + Svelte'
  if(/vue/.test(k))return 'Vite + Vue'
  if(/react/.test(k))return 'Vite + React'
  if(/vite/.test(k))return 'Vite'
  return kind||'前端框架'
}

function readJsonSafe(file){
  try{return JSON.parse(readFileSync(file,'utf8'))}catch{return null}
}

function fileExists(file){
  try{return lstatSync(file).isFile()}catch{return false}
}

function collectFrameworkFiles(realRepo,pkgRoot,subdirs,priorityRe){
  const files=[]
  const seen=new Set()
  const walk=(dir,depth)=>{
    if(depth>6||files.length>=80)return
    let entries
    try{entries=readdirSync(dir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(files.length>=80)return
      if(blocked.test(entry.name)||entry.isSymbolicLink())continue
      const full=join(dir,entry.name)
      if(entry.isDirectory())walk(full,depth+1)
      else if(entry.isFile()&&/\.(?:[jt]sx?|mjs|cjs|vue|svelte|css|s[ac]ss|less)$/i.test(entry.name)){
        const rel=relativeFile(relative(realRepo,full))
        if(safePath(rel)&&!protectedDoc.test(rel)&&!seen.has(rel)){
          seen.add(rel);files.push(rel)
        }
      }
    }
  }
  for(const sub of subdirs){
    const target=join(pkgRoot,sub)
    if(statSync(target,{throwIfNoEntry:false})?.isDirectory())walk(target,0)
  }
  files.sort((a,b)=>{
    const pa=priorityRe.test(a)?0:1
    const pb=priorityRe.test(b)?0:1
    return pa-pb||(a<b?-1:a>b?1:0)
  })
  return files
}

// Lightweight fallback detector used only when sibling framework.mjs is absent during isolated runs.
function fallbackDetectFramework(repoDir,entry='index.html'){
  const realRepo=realpathSync(repoDir)
  const entryDir=dirname(entry)
  const candidates=[]
  if(entryDir&&entryDir!=='.'){
    const sub=resolve(realRepo,entryDir)
    if(sub.startsWith(realRepo+sep)&&statSync(sub,{throwIfNoEntry:false})?.isDirectory())candidates.push(realpathSync(sub))
  }
  if(!candidates.includes(realRepo))candidates.push(realRepo)

  for(const pkgRoot of candidates){
    const pkg=readJsonSafe(join(pkgRoot,'package.json'))
    const deps={...(pkg?.dependencies||{}),...(pkg?.devDependencies||{})}
    const isNext=Boolean(deps.next)||['next.config.js','next.config.mjs','next.config.cjs','next.config.ts'].some(f=>fileExists(join(pkgRoot,f)))
    if(isNext){
      const files=collectFrameworkFiles(realRepo,pkgRoot,['app','src/app','pages','src/pages','components','src/components','styles','src'],/(?:^|\/)(?:page|layout|index|globals)\./i)
      return {kind:'next',root:pkgRoot,files}
    }
    const isVite=Boolean(deps.vite)||['vite.config.ts','vite.config.js','vite.config.mts','vite.config.mjs','vite.config.cjs'].some(f=>fileExists(join(pkgRoot,f)))
    if(isVite){
      const kind=(deps.svelte||deps['@sveltejs/vite-plugin-svelte'])?'vite-svelte'
        :(deps.vue||deps['@vitejs/plugin-vue'])?'vite-vue'
        :(deps.react||deps['@vitejs/plugin-react']||deps['@vitejs/plugin-react-swc'])?'vite-react'
        :'vite'
      const files=collectFrameworkFiles(realRepo,pkgRoot,['src'],/(?:^|\/)(?:App|main|index)\./i)
      return {kind,root:pkgRoot,files}
    }
  }
  return null
}

export function detectVisualFramework(repoDir,entry='index.html',detector=null){
  const realRepo=realpathSync(repoDir)
  const fn=typeof detector==='function'
    ?detector
    :(typeof frameworkMod?.detectFramework==='function'?frameworkMod.detectFramework:fallbackDetectFramework)
  const raw=fn(realRepo,entry)
  if(!raw||typeof raw!=='object')return null
  const kind=typeof raw.kind==='string'?raw.kind.trim():''
  if(!kind)return null
  if(typeof raw.root!=='string'||!isAbsolute(raw.root)){
    throw Error('框架源码根目录必须为绝对路径。')
  }
  let realRoot
  try{realRoot=realpathSync(raw.root)}catch{throw Error('框架源码根目录不存在：'+raw.root)}
  if(realRoot!==realRepo&&!realRoot.startsWith(realRepo+sep)){
    throw Error('框架源码根目录超出关联工程范围。')
  }
  const files=[],seen=new Set()
  if(Array.isArray(raw.files)){
    for(const item of raw.files.slice(0,200)){
      if(typeof item!=='string'||!item.trim())continue
      const rel=relativeFile(item.trim().replace(/^\.\//,''))
      if(!safePath(rel)||protectedDoc.test(rel)||seen.has(rel))continue
      const full=resolve(realRepo,rel)
      if(!full.startsWith(realRepo+sep))continue
      seen.add(rel);files.push(rel)
    }
  }
  return {kind,label:frameworkDisplayName(kind),root:realRoot,files,virtualEntry:false}
}

export function normalizeVisualInput(visual,workspaceDir,opts={}){
  let rawEntry=typeof visual?.entry==='string'&&visual.entry.trim()?visual.entry.trim():'index.html'
  const realWs=realpathSync(workspaceDir)
  // Allow root route '/' to map to virtual 'index.html' only when a frontend framework is detected.
  if(rawEntry==='/'){
    const rootFw=detectVisualFramework(realWs,'index.html',opts.detectFramework)
    if(rootFw)rawEntry='index.html'
  }
  const entry=relativeFile(rawEntry.replace(/^\.\//,''))
  if(!safePath(entry)||!/\.html?$/i.test(entry)){
    throw Error('可视化入口必须为工程内的安全 HTML 文件路径。')
  }
  const full=resolve(realWs,entry)
  if(!full.startsWith(realWs+sep))throw Error('可视化入口超出关联工程范围。')
  let framework=detectVisualFramework(realWs,entry,opts.detectFramework)
  let st=null,realFile=''
  try{st=lstatSync(full);realFile=realpathSync(full)}catch{}
  if(st){
    if(realFile!==full||st.isSymbolicLink()||!st.isFile()||st.size>262144){
      throw Error('可视化入口不是有效的普通 HTML 文件：'+entry)
    }
  }else if(framework&&/(?:^|\/)index\.html$/i.test(entry)){
    // Framework apps such as Next.js may have no index.html on disk while still passing virtual index.html.
    framework={...framework,virtualEntry:true}
  }else{
    throw Error('找不到可视化入口文件：'+entry)
  }
  let pick=null
  if(visual?.pick&&typeof visual.pick==='object'){
    const p=visual.pick
    const styles={}
    if(p.styles&&typeof p.styles==='object'&&!Array.isArray(p.styles)){
      for(const [k,v] of Object.entries(p.styles).slice(0,24)){
        const key=cleanStr(k,60)
        if(key&&typeof v==='string')styles[key]=cleanStr(v,200)
      }
    }
    const selector=cleanStr(p.selector,300)
    if(selector){
      pick={
        selector,
        tag:cleanStr(p.tag,40).toLowerCase(),
        text:cleanStr(p.text,400),
        placeholder:cleanStr(p.placeholder,200),
        styles,
        entry:cleanStr(p.entry,200)||entry
      }
    }
  }
  return {entry,pick,framework}
}

export function scanStaticProject(workDir,entry='index.html',opts={}){
  const allFiles=listSandboxFiles(workDir)
  const allSet=new Set(allFiles)
  const framework=opts.framework!==undefined?opts.framework:detectVisualFramework(workDir,entry,opts.detectFramework)
  const linkedFiles=[]
  const seen=new Set([entry])
  // Prioritize real component source files discovered by framework detection ahead of entry HTML links.
  if(Array.isArray(framework?.files)){
    for(const raw of framework.files){
      if(typeof raw!=='string'||!raw.trim())continue
      const rel=relativeFile(raw.trim().replace(/^\.\//,''))
      if(safePath(rel)&&!seen.has(rel)&&allSet.has(rel)){
        seen.add(rel);linkedFiles.push(rel)
      }
    }
  }
  const fullEntry=resolve(workDir,entry)
  if(fullEntry.startsWith(workDir+sep)){
    try{
      const html=readFileSync(fullEntry,'utf8').slice(0,65536)
      const baseDir=dirname(entry)
      // Extract local relative stylesheet/script links referenced by the HTML entry.
      for(const m of html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)){
        const raw=m[1].trim()
        if(!raw||/^(?:https?:|data:|mailto:|tel:|javascript:|#)/i.test(raw))continue
        const clean=raw.split(/[?#]/)[0]
        const joined=clean.startsWith('/')
          ?relativeFile(clean.replace(/^\/+/,''))
          :relativeFile(posix.normalize(baseDir==='.'?clean:baseDir+'/'+clean))
        if(safePath(joined)&&!seen.has(joined)&&allSet.has(joined)){
          seen.add(joined);linkedFiles.push(joined)
        }
      }
    }catch{}
  }
  return {allFiles,linkedFiles,framework}
}

export function validateAssertions(rawAssertions){
  if(!Array.isArray(rawAssertions)||!rawAssertions.length){
    throw Error('验收计划必须包含至少 1 条可判定的页面检查断言。')
  }
  if(rawAssertions.length>20){
    throw Error('验收计划步骤不能超过 20 条。')
  }
  const out=[]
  let checkCount=0
  for(const item of rawAssertions){
    if(!item||typeof item!=='object')throw Error('验收断言项格式无效。')
    const selector=cleanStr(item.selector,300)
    const op=typeof item.op==='string'?item.op.trim().toLowerCase():''
    if(!selector||/[\r\n]/.test(selector))throw Error('验收断言缺少有效的元素选择器。')
    if(!ALL_OPS.has(op))throw Error('不支持的页面验收操作类型：'+(op||'空'))
    const rawVal=item.value===undefined||item.value===null?'':String(item.value)
    const value=cleanStr(rawVal,500)
    if(op==='css'){
      const prop=typeof item.property==='string'?item.property.trim():''
      if(!CSS_PROP_RE.test(prop))throw Error('css 断言必须提供合法的 CSS property 名称。')
      if(!value)throw Error('css 断言必须提供期望值：'+prop)
      out.push({selector,op,property:prop,value})
      checkCount++
      continue
    }
    if(op==='count'){
      if(!INT_RE.test(value))throw Error('count 断言的 value 必须为非负整数字符串。')
      out.push({selector,op,value})
      checkCount++
      continue
    }
    if(op==='visible'){
      const v=value.toLowerCase()==='false'?'false':'true'
      out.push({selector,op,value:v})
      checkCount++
      continue
    }
    if(['text','placeholder','contains','fill','press'].includes(op)&&!value){
      throw Error('操作 '+op+' 必须提供非空 value。')
    }
    out.push({selector,op,value})
    if(CHECK_OPS.has(op))checkCount++
  }
  // Actions (click/fill/press) prepare page state and never count as passing assertions on their own.
  if(checkCount===0){
    throw Error('验收计划不能只包含操作动作，必须至少包含 1 条实际状态断言（text/placeholder/visible/css/contains/count）。')
  }
  return out
}

export function pickReviewerAgent({available,exclude=new Set(),preferred='cursor',agentStats=null,connections={}}){
  const chosen=pickDynamicReviewer({available,exclude,stats:agentStats,preferred,connections})
  return chosen?chosen.agent:''
}

export function validateOrchestrationPlan(rawPlan,{
  available={},lead='antigravity',peer='cursor',allFiles=[],entry='index.html',
  agentStats=null,connections={},allowSharedFiles=false
}={}){
  if(!rawPlan||typeof rawPlan!=='object')throw Error('主持人未返回有效的 JSON 编排计划。')
  const assertions=validateAssertions(rawPlan.assertions)
  const pool=Object.keys(AGENT_ROLES).filter(a=>available[a]===true)
  if(pool.length<2)throw Error('可视化多 Agent 编排至少需要 2 位本机可用成员（开发与独立复核）。')

  const rawWorkers=Array.isArray(rawPlan.workers)?rawPlan.workers.slice(0,2):[]
  if(!rawWorkers.length)throw Error('编排计划必须包含 1 至 2 位开发分工。')

  const cleanFiles=list=>{
    if(!Array.isArray(list))return []
    const out=[],seen=new Set()
    for(const item of list.slice(0,8)){
      if(typeof item!=='string'||!item.trim())continue
      const rel=relativeFile(item.trim().replace(/^\.\//,''))
      if(!safePath(rel)||protectedDoc.test(rel))continue
      if(!seen.has(rel)){seen.add(rel);out.push(rel)}
    }
    return out
  }

  // Collapse to 1 worker + 1 distinct reviewer when only 2 CLI agents are available on this host.
  let drafts
  if(pool.length<3&&rawWorkers.length>1){
    const mergedFiles=[...new Set(rawWorkers.flatMap(w=>cleanFiles(w?.files)))]
    const mergedScope=rawWorkers.map(w=>cleanStr(w?.scope,240)).filter(Boolean).join('；').slice(0,500)
    drafts=[{agent:rawWorkers[0]?.agent||lead,scope:mergedScope||'完成页面修改与交互',files:mergedFiles.slice(0,8)}]
  }else{
    drafts=rawWorkers.map((w,i)=>({
      agent:typeof w?.agent==='string'?w.agent.trim():'',
      scope:cleanStr(w?.scope,500)||('分工 '+(i+1)),
      files:cleanFiles(w?.files)
    }))
  }

  // Reserve a distinct independent reviewer first when possible, then allocate workers by capability, cost, and historical success rate.
  const workers=[]
  const assignmentsMeta=[]
  const usedAgents=new Set()
  const assignedFiles=new Set()
  const reservedPick=pool.length>=drafts.length+1
    ?pickDynamicReviewer({available,exclude:new Set(),stats:agentStats,preferred:peer,connections})
    :null
  const reservedReviewer=reservedPick?.agent||''

  for(let i=0;i<drafts.length;i++){
    const d=drafts[i]
    const domain=classifyTaskDomain(d.scope,d.files)
    let agent=d.agent
    let reason=''
    const isExplicitValid=Object.hasOwn(AGENT_ROLES,agent)&&available[agent]&&!usedAgents.has(agent)&&agent!==reservedReviewer
    const rankedPreferred=rankAgents({
      available,
      exclude:new Set([...usedAgents,...(reservedReviewer?[reservedReviewer]:[])]),
      domain,role:'worker',stats:agentStats,preferred:isExplicitValid?agent:'',connections
    })
    const rankedAny=rankedPreferred.length
      ?rankedPreferred
      :rankAgents({available,exclude:usedAgents,domain,role:'worker',stats:agentStats,preferred:isExplicitValid?agent:'',connections})

    if(isExplicitValid){
      const curScore=scoreAgent({agent,domain,role:'worker',stats:agentStats})
      const bestAlt=rankedAny[0]
      // Rebalance away from a requested member only when quota is exhausted or real historical failures show a much stronger option.
      const shouldRebalance=Boolean(
        bestAlt&&bestAlt.agent!==agent&&(
          curScore?.quotaExhausted||
          (agentStats&&curScore&&curScore.runs>=2&&curScore.successRate<0.5&&bestAlt.score-curScore.score>=0.12)
        )
      )
      if(shouldRebalance){
        agent=bestAlt.agent
        reason='动态改派（原 '+AGENT_ROLES[d.agent]+' 历史成功率偏低或额度受限；'+bestAlt.reason+'）'
      }else{
        reason=curScore?curScore.reason:'按计划分配'
      }
    }else{
      const chosen=rankedAny[0]
      agent=chosen?.agent||''
      reason=chosen?('动态分配（'+chosen.reason+'）'):''
    }
    if(!agent)throw Error('可用成员不足，无法分配独立开发成员。')
    usedAgents.add(agent)
    const workerFiles=[]
    for(const f of d.files){
      if(allowSharedFiles||!assignedFiles.has(f)){
        assignedFiles.add(f)
        workerFiles.push(f)
      }
    }
    workers.push({agent,scope:d.scope,files:workerFiles,label:'分工'+(i+1)})
    assignmentsMeta.push({agent,label:'分工'+(i+1),domain,reason})
  }

  const reviewerPick=pickDynamicReviewer({available,exclude:usedAgents,stats:agentStats,preferred:peer,connections})
  const reviewer=reviewerPick?.agent||''
  if(!reviewer)throw Error('可用成员不足，无法分配独立复核成员。')

  // Require both parallel workers to hold non-empty file sets; otherwise collapse cleanly to 1 worker.
  let finalWorkers=workers
  if(workers.length===2&&(workers[0].files.length===0||workers[1].files.length===0)){
    finalWorkers=[{
      agent:workers[0].agent,
      scope:workers.map(w=>w.scope).filter(Boolean).join('；').slice(0,500),
      files:[...new Set([...workers[0].files,...workers[1].files])].slice(0,8),
      label:'分工1'
    }]
  }
  const sharedFiles=Boolean(finalWorkers.length===2&&finalWorkers[0].files.some(f=>finalWorkers[1].files.includes(f)))
  return {
    answer:cleanStr(rawPlan.answer,600)||'已完成可视化分工与验收计划。',
    workers:finalWorkers,
    reviewer,
    assertions,
    sharedFiles,
    assignmentsMeta,
    reviewerReason:reviewerPick?.reason||''
  }
}

export function buildPlannerPrompt({entry,pick,allFiles,linkedFiles,available,lead,peer,framework=null,agentStats=null}){
  const availList=Object.keys(AGENT_ROLES)
    .filter(a=>available[a]===true)
    .map(a=>{
      const s=agentStats?.[a]
      const statNote=s&&s.runs>0?('（历史成功率 '+Math.round(s.successRate*100)+'%，成本效率 '+Math.round(s.costScore*100)+'%'+(s.quotaExhausted?'，当前额度受限':'')+'）'):''
      return `- ${a}（${AGENT_ROLES[a]}）：${AGENT_SPECIALTIES[a]}${statNote}`
    })
    .join('\n')
  const pickBlock=pick
    ?'用户选中的页面元素：\n'+JSON.stringify(pick,null,2)
    :'用户未单独点选元素，针对入口页面 '+entry+' 整体需求修改。'
  const fwBlock=framework
    ?[
      '检测到前端框架：'+(framework.label||frameworkDisplayName(framework.kind))+'（'+framework.kind+'）',
      framework.files?.length?'真实组件与页面源码文件（必须直接修改真实组件源码，不得修改构建产物'+(framework.virtualEntry?'，也不要新建虚假 index.html':'')+'）：'+framework.files.slice(0,24).join(', '):''
    ].filter(Boolean).join('\n')
    :''
  return [
    '【阶段：规划分工】你是可视化开发主持人，请结合真实工程文件与用户选中的页面元素，输出一份通用的分工计划与可判定页面验收断言（禁止写死无关示例、禁止空检查或任意脚本）。',
    '入口页面：'+entry+(framework?.virtualEntry?'（虚拟入口，框架无静态 index.html，请直接修改下方真实页面/组件源码）':''),
    fwBlock,
    linkedFiles.length?'入口关联源码与样式：'+linkedFiles.join(', '):'',
    pickBlock,
    '本机当前可用成员与专长（只能从中选择不同成员，复核人由独立成员承担且不参与写入）：\n'+availList,
    '工程可用源文件列表（最多前 200 项）：\n'+allFiles.slice(0,200).join('\n'),
    '若需求涉及不同文件或同一组件文件的不同区域且本机至少有 3 位可用成员，可拆为 2 位不同成员并行修改（同文件互不冲突改动将自动三方合并）；否则安排 1 位成员修改。',
    'assertions 必须是 1 至 20 条有序步骤，每项格式 {"selector":"CSS选择器","op":"操作或断言","value":"期望或输入字符串","property":"仅css需要"}：',
    '- 动作 op：click、fill、press（用于触发交互，不计入成功断言）',
    '- 断言 op：text、placeholder、visible、css（须含 property）、contains、count（非负整数字符串），必须至少包含 1 条断言 op。',
    '仅输出 JSON {"answer":"简短中文计划","workers":[{"agent":"成员英文标识或auto","scope":"具体职责","files":["相对路径"]}],"assertions":[...]}。'
  ].filter(Boolean).join('\n')
}

export function formatVisualEvidence(pv){
  if(!pv)return ''
  const rows=(pv.results||[]).map(r=>{
    const chks=(r.checks||[]).map(c=>(c.ok?'[通过] ':'[失败] ')+c.label).join('；')
    const shots=(r.shots||r.screenshots||[]).map(s=>s.file).filter(Boolean).join(', ')
    const obs=r.observed&&Object.keys(r.observed).length?'观测：'+JSON.stringify(r.observed).slice(0,400):''
    return (r.target||'web')+'（'+(r.ok?'通过':'失败')+'）：'+[obs,chks,r.error?'原因：'+r.error:'',shots?'截图证据：'+shots:''].filter(Boolean).join(' | ')
  })
  return [pv.summary,...rows].filter(Boolean).join('\n')
}
