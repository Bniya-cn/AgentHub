import {resolve,sep,dirname,posix} from 'node:path'
import {lstatSync,realpathSync,readFileSync} from 'node:fs'
import {safePath,relativeFile,protectedDoc} from './refs.mjs'
import {listSandboxFiles} from './autonomous.mjs'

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

export function normalizeVisualInput(visual,workspaceDir){
  const rawEntry=typeof visual?.entry==='string'&&visual.entry.trim()?visual.entry.trim():'index.html'
  const entry=relativeFile(rawEntry.replace(/^\.\//,''))
  if(!safePath(entry)||!/\.html?$/i.test(entry)){
    throw Error('可视化入口必须为工程内的安全 HTML 文件路径。')
  }
  const realWs=realpathSync(workspaceDir)
  const full=resolve(realWs,entry)
  if(!full.startsWith(realWs+sep))throw Error('可视化入口超出关联工程范围。')
  let st,realFile
  try{st=lstatSync(full);realFile=realpathSync(full)}catch{throw Error('找不到可视化入口文件：'+entry)}
  if(realFile!==full||st.isSymbolicLink()||!st.isFile()||st.size>262144){
    throw Error('可视化入口不是有效的普通 HTML 文件：'+entry)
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
  return {entry,pick}
}

export function scanStaticProject(workDir,entry='index.html'){
  const allFiles=listSandboxFiles(workDir)
  const linkedFiles=[]
  const seen=new Set([entry])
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
        if(safePath(joined)&&!seen.has(joined)&&allFiles.includes(joined)){
          seen.add(joined);linkedFiles.push(joined)
        }
      }
    }catch{}
  }
  return {allFiles,linkedFiles}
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

function preferredAgentsForScope(scope='',files=[]){
  const text=(scope+' '+files.join(' ')).toLowerCase()
  if(/文案|标题|提示|颜色|配色|样式|排版|视觉|图|视频|css|style|font|layout|copy|placeholder/i.test(text)){
    return ['antigravity','claude','codex','cursor']
  }
  if(/简单|小改|测试|单测|点击|按钮|脚本|test|simple|quick|spec/i.test(text)){
    return ['claude','codex','antigravity','cursor']
  }
  if(/复杂|检索|重构|架构|跨文件|路由|状态机|engine|core/i.test(text)){
    return ['cursor','codex','antigravity','claude']
  }
  return ['codex','antigravity','claude','cursor']
}

export function pickReviewerAgent({available,exclude=new Set(),preferred='cursor'}){
  const order=[preferred,'cursor','claude','codex','antigravity']
  for(const a of order){
    if(Object.hasOwn(AGENT_ROLES,a)&&available[a]&&!exclude.has(a))return a
  }
  return ''
}

export function validateOrchestrationPlan(rawPlan,{available={},lead='antigravity',peer='cursor',allFiles=[],entry='index.html'}={}){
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

  // Reserve a distinct independent reviewer first when possible, then allocate distinct available workers by specialty.
  const workers=[]
  const usedAgents=new Set()
  const assignedFiles=new Set()
  const reservedReviewer=(pool.length>=drafts.length+1&&Object.hasOwn(AGENT_ROLES,peer)&&available[peer])?peer:''

  for(let i=0;i<drafts.length;i++){
    const d=drafts[i]
    let agent=d.agent
    const canKeep=Object.hasOwn(AGENT_ROLES,agent)&&available[agent]&&!usedAgents.has(agent)
    if(!canKeep){
      const prefs=preferredAgentsForScope(d.scope,d.files)
      agent=prefs.find(a=>available[a]&&!usedAgents.has(a)&&a!==reservedReviewer)
        ||prefs.find(a=>available[a]&&!usedAgents.has(a))
        ||''
    }
    if(!agent)throw Error('可用成员不足，无法分配独立开发成员。')
    usedAgents.add(agent)
    // Enforce strictly disjoint file ownership across parallel workers.
    const uniqueFiles=[]
    for(const f of d.files){
      if(!assignedFiles.has(f)){assignedFiles.add(f);uniqueFiles.push(f)}
    }
    workers.push({agent,scope:d.scope,files:uniqueFiles,label:'分工'+(i+1)})
  }

  const reviewer=pickReviewerAgent({available,exclude:usedAgents,preferred:peer})
  if(!reviewer)throw Error('可用成员不足，无法分配独立复核成员。')

  // Require both parallel workers to hold disjoint non-empty file sets; otherwise collapse cleanly to 1 worker.
  let finalWorkers=workers
  if(workers.length===2&&(workers[0].files.length===0||workers[1].files.length===0)){
    finalWorkers=[{
      agent:workers[0].agent,
      scope:workers.map(w=>w.scope).filter(Boolean).join('；').slice(0,500),
      files:[...workers[0].files,...workers[1].files].slice(0,8),
      label:'分工1'
    }]
  }
  return {
    answer:cleanStr(rawPlan.answer,600)||'已完成可视化分工与验收计划。',
    workers:finalWorkers,
    reviewer,
    assertions
  }
}

export function buildPlannerPrompt({entry,pick,allFiles,linkedFiles,available,lead,peer}){
  const availList=Object.keys(AGENT_ROLES)
    .filter(a=>available[a]===true)
    .map(a=>`- ${a}（${AGENT_ROLES[a]}）：${AGENT_SPECIALTIES[a]}`)
    .join('\n')
  const pickBlock=pick
    ?'用户选中的页面元素：\n'+JSON.stringify(pick,null,2)
    :'用户未单独点选元素，针对入口页面 '+entry+' 整体需求修改。'
  return [
    '【阶段：规划分工】你是可视化开发主持人，请结合真实工程文件与用户选中的页面元素，输出一份通用的分工计划与可判定页面验收断言（禁止写死无关示例、禁止空检查或任意脚本）。',
    '入口页面：'+entry,
    linkedFiles.length?'入口引用的本地样式/脚本：'+linkedFiles.join(', '):'',
    pickBlock,
    '本机当前可用成员与专长（只能从中选择不同成员，复核人由独立成员承担）：\n'+availList,
    '工程可用源文件列表（最多前 200 项）：\n'+allFiles.slice(0,200).join('\n'),
    '若需求涉及不同文件且本机至少有 3 位可用成员，可拆为 2 位不同成员并行改不同文件（files 互不重叠）；否则安排 1 位成员修改。',
    'assertions 必须是 1 至 20 条有序步骤，每项格式 {"selector":"CSS选择器","op":"操作或断言","value":"期望或输入字符串","property":"仅css需要"}：',
    '- 动作 op：click、fill、press（用于触发交互，不计入成功断言）',
    '- 断言 op：text、placeholder、visible、css（须含 property）、contains、count（非负整数字符串），必须至少包含 1 条断言 op。',
    '仅输出 JSON {"answer":"简短中文计划","workers":[{"agent":"成员英文标识","scope":"具体职责","files":["相对路径"]}],"assertions":[...]}。'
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
