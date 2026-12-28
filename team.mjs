import {execFileSync} from 'node:child_process'
import {mkdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {diffLines} from './public/diff.js'
import {safePath,protectedDoc} from './refs.mjs'
import {executable,windows,windowsCommand} from './platform.mjs'
import {buildCleanEnv} from './process.mjs'

export const TEAM_AGENTS=Object.freeze(['codex','claude','cursor','antigravity'])

export const AGENT_NAMES=Object.freeze({
  codex:'Codex',
  claude:'Claude Code',
  cursor:'Cursor',
  antigravity:'Antigravity'
})

// Baseline capability affinities and relative cost-efficiency tiers across local CLI members.
export const AGENT_PROFILES=Object.freeze({
  claude:Object.freeze({
    capabilities:Object.freeze({visual:0.72,simple:0.95,complex:0.72,code:0.80,review:0.86}),
    costEfficiency:0.95,
    defaultCostUSD:0.003
  }),
  antigravity:Object.freeze({
    capabilities:Object.freeze({visual:0.95,simple:0.78,complex:0.82,code:0.85,review:0.80}),
    costEfficiency:0.80,
    defaultCostUSD:0.015
  }),
  cursor:Object.freeze({
    capabilities:Object.freeze({visual:0.78,simple:0.75,complex:0.94,code:0.88,review:0.95}),
    costEfficiency:0.74,
    defaultCostUSD:0.020
  }),
  codex:Object.freeze({
    capabilities:Object.freeze({visual:0.75,simple:0.82,complex:0.92,code:0.92,review:0.90}),
    costEfficiency:0.68,
    defaultCostUSD:0.030
  })
})

const QUOTA_ERROR_RE=/quota\s*(?:reached|exceeded|exhausted|limit)|usage\s*limit\s*reached|insufficient[_\s-]*quota|rate\s*limit|too\s+many\s+requests|\b429\b|额度(?:已)?用尽|额度不足|配额(?:已)?(?:用尽|满|不足)/i
const DISAGREE_NEGATION_RE=/(?:没有异议|无异议|没有分歧|无分歧|并无异议|并无分歧|不反对|完全同意|同意该方案|赞成该方案|\bno\s+(?:objection|objections|disagreement|disagreements|conflict|dissent)\b|\bwithout\s+objection\b|\bi\s+agree\b)/gi
const DISAGREE_TEXT_RE=/(?:不同意|我反对|存在分歧|有分歧|持反对|异议|观点冲突|方案冲突|不建议采用|不赞成|反对该方案|分歧点|disagree|strongly\s+object|conflicting\s+approach)/i
const BRANCH_NAME_RE=/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/
const MAX_TEAM_EVENTS=200

function cleanText(v,max=600){
  if(typeof v!=='string')return ''
  return v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').trim().slice(0,max)
}

export function recordTeamEvent(task,{agent='',kind='info',message='',at=Date.now()}={}){
  if(!task||typeof task!=='object')return null
  const msg=cleanText(message,600)
  if(!msg)return null
  if(!Array.isArray(task.teamEvents))task.teamEvents=[]
  const ev={
    at:Number.isFinite(at)?at:Date.now(),
    agent:cleanText(String(agent??''),40),
    kind:cleanText(String(kind||'info'),40)||'info',
    message:msg
  }
  if(task.teamEvents.length>=MAX_TEAM_EVENTS)task.teamEvents.splice(1,1)
  task.teamEvents.push(ev)
  return ev
}

export function isQuotaError(err){
  if(!err)return false
  if(typeof err==='object'&&(err.quota===true||err.code==='QUOTA_EXCEEDED'))return true
  const msg=typeof err==='string'?err:String(err.message||'')
  return QUOTA_ERROR_RE.test(msg)
}

export function classifyTaskDomain(text='',files=[]){
  const joined=(String(text||'')+' '+(Array.isArray(files)?files.join(' '):'')).toLowerCase()
  const hasExplicitVisualStyle=/配色|视觉|排版|样式|设计|布局|字体|颜色|css|style|font|layout|theme/i.test(joined)
  const hasSimpleSignal=/简单|小改|测试|单测|点击|脚本|test|simple|quick|spec/i.test(joined)
  if(hasSimpleSignal&&!hasExplicitVisualStyle)return 'simple'
  if(hasExplicitVisualStyle||/文案|标题|提示|图|视频|copy|placeholder|ui|ux|vue|svelte|jsx|tsx/i.test(joined)){
    return 'visual'
  }
  if(/复杂|检索|重构|架构|跨文件|路由|状态机|engine|core|并发|合并|分支|next/i.test(joined)){
    return 'complex'
  }
  return 'code'
}

export function computeAgentStats(tasks=[],connections={}){
  const stats={}
  for(const a of TEAM_AGENTS){
    const prof=AGENT_PROFILES[a]
    stats[a]={
      runs:0,
      successes:0,
      failures:0,
      quotaFailures:0,
      usdTotal:0,
      usdCount:0,
      durationCount:0,
      avgDurationMs:0,
      successRate:0.75,
      avgCostUSD:prof.defaultCostUSD,
      costScore:prof.costEfficiency,
      quotaExhausted:connections?.[a]==='额度用尽',
      quotaLow:connections?.[a]==='额度低'
    }
  }
  for(const t of Array.isArray(tasks)?tasks:[]){
    if(!t||typeof t!=='object')continue
    for(const r of Array.isArray(t.runs)?t.runs:[]){
      if(!r||!Object.hasOwn(stats,r.agent))continue
      const s=stats[r.agent]
      if(r.question||r.helpRequest||!['done','failed'].includes(r.status))continue
      if(r.status==='done'){
        s.runs++;s.successes++
        const elapsed=r.end-r.start
        if(Number.isFinite(elapsed)&&elapsed>0){
          s.durationCount++
          s.avgDurationMs+=(elapsed-s.avgDurationMs)/s.durationCount
        }
      }else if(r.status==='failed'){
        s.runs++;s.failures++
        if(isQuotaError(r.error))s.quotaFailures++
      }
      if(typeof r.estimatedUSD==='number'&&Number.isFinite(r.estimatedUSD)&&r.estimatedUSD>=0){
        s.usdTotal+=r.estimatedUSD
        s.usdCount++
      }
    }
    for(const entry of Array.isArray(t.autonomous?.sharedLedger)?t.autonomous.sharedLedger:[]){
      for(const w of Array.isArray(entry?.workers)?entry.workers:[]){
        if(w?.error&&Object.hasOwn(stats,w.agent)){
          stats[w.agent].runs++
          stats[w.agent].failures++
        }
      }
    }
  }
  for(const a of TEAM_AGENTS){
    const s=stats[a],prof=AGENT_PROFILES[a]
    // Laplace-smoothed success rate keeps cold-start neutral (0.75) while penalizing repeated real failures.
    s.successRate=(s.successes+3)/(s.runs+4)
    if(s.usdCount>0){
      s.avgCostUSD=s.usdTotal/s.usdCount
      const observedScore=1/(1+s.avgCostUSD*20)
      s.costScore=observedScore*0.7+prof.costEfficiency*0.3
    }
  }
  return stats
}

export function scoreAgent({agent,domain='code',role='worker',stats=null,costWeight=null}){
  if(!Object.hasOwn(AGENT_PROFILES,agent))return null
  const prof=AGENT_PROFILES[agent]
  const s=stats?.[agent]||null
  const capKey=role==='reviewer'?'review':(Object.hasOwn(prof.capabilities,domain)?domain:'code')
  const capability=prof.capabilities[capKey]
  const successRate=typeof s?.successRate==='number'?s.successRate:0.75
  const costEfficiency=typeof s?.costScore==='number'?s.costScore:prof.costEfficiency
  const wCost=typeof costWeight==='number'?costWeight:(domain==='simple'?0.24:role==='reviewer'?0.14:0.18)
  const wHist=0.37
  const wCap=Math.max(0.1,1-wCost-wHist)
  let rawScore=wCap*capability+wHist*successRate+wCost*costEfficiency
  if(s?.durationCount>=2)rawScore+=0.12*(1/(1+s.avgDurationMs/30000)-0.5)
  if(s?.quotaExhausted)rawScore-=0.6
  if(s?.quotaLow)rawScore-=0.12
  const score=Math.round(rawScore*10000)/10000
  const reason='能力匹配 '+Math.round(capability*100)+'% · '+(s?.runs?'历史成功 '+s.successes+'/'+s.runs:'暂无历史')+
    (s?.durationCount?' · 平均 '+(s.avgDurationMs/1000).toFixed(1)+' 秒':'')+
    (s?.usdCount?' · 已报告均费 $'+s.avgCostUSD.toFixed(4):' · 费用未报告')+(s?.quotaLow?' · 额度低':'')
  return {
    agent,
    score,
    domain:capKey,
    capability,
    successRate,
    costEfficiency,
    runs:s?.runs||0,
    failures:s?.failures||0,
    quotaExhausted:Boolean(s?.quotaExhausted),
    reason
  }
}

export function rankAgents({official=false,available={},exclude=new Set(),domain='code',role='worker',stats=null,preferred='',connections={}}={}){
  const ex=exclude instanceof Set?exclude:new Set(Array.isArray(exclude)?exclude:[])
  const effectiveStats=stats||computeAgentStats([],connections)
  const scored=[]
  for(const a of TEAM_AGENTS){
    if(available[a]!==true||ex.has(a)||(!official&&a==='claude'&&role!=='worker')||connections[a]==='额度用尽'||connections[a]==='待登录'||effectiveStats[a]?.quotaExhausted)continue
    const item=scoreAgent({agent:a,domain,role,stats:effectiveStats})
    if(item)scored.push(item)
  }
  scored.sort((x,y)=>{
    if(Math.abs(y.score-x.score)>0.0005)return y.score-x.score
    if(x.agent===preferred&&y.agent!==preferred)return -1
    if(y.agent===preferred&&x.agent!==preferred)return 1
    if(Math.abs(y.costEfficiency-x.costEfficiency)>0.0005)return y.costEfficiency-x.costEfficiency
    return TEAM_AGENTS.indexOf(x.agent)-TEAM_AGENTS.indexOf(y.agent)
  })
  return scored
}

export function pickDynamicReviewer({official=false,available={},exclude=new Set(),stats=null,preferred='cursor',connections={}}={}){
  const ranked=rankAgents({official,available,exclude,domain:'review',role:'reviewer',stats,preferred,connections})
  if(!ranked.length)return null
  const pref=ranked.find(x=>x.agent===preferred)
  if(pref&&!pref.quotaExhausted&&(pref.runs<2||(pref.successRate>=0.45&&ranked[0].score-pref.score<=0.18))){
    return pref
  }
  return ranked[0]
}

export function selectFailoverAgent({
  official=false,failedAgent='',role='worker',available={},exhausted=new Set(),writers=new Set(),
  reviewer='',domain='code',stats=null,connections={},exclude=new Set()
}={}){
  const blocked=new Set(exclude instanceof Set?exclude:Array.isArray(exclude)?exclude:[])
  if(failedAgent)blocked.add(failedAgent)
  if(!official&&!['worker','lead'].includes(role))blocked.add('claude')
  for(const a of exhausted instanceof Set?exhausted:[])blocked.add(a)
  if(role==='reviewer'){
    // Independent reviewer MUST NEVER share identity with any agent that participated in writing.
    for(const w of writers instanceof Set?writers:[])blocked.add(w)
  }else if(role==='worker'||role==='lead'){
    // Independent reviewer MUST NEVER be promoted into a writer during failover.
    if(reviewer)blocked.add(reviewer)
    for(const w of writers instanceof Set?writers:[])blocked.add(w)
  }
  const ranked=rankAgents({
    official,
    available,
    exclude:blocked,
    domain:role==='reviewer'?'review':domain,
    role:role==='reviewer'?'reviewer':'worker',
    stats,
    connections
  })
  const healthy=ranked.find(x=>!x.quotaExhausted)
  return healthy||ranked[0]||null
}

export function buildFailoverContext({failedAgent,nextAgent,stage,reason='',summary='',extra='',quota=true}={}){
  const fromName=AGENT_NAMES[failedAgent]||failedAgent||'原成员'
  const toName=AGENT_NAMES[nextAgent]||nextAgent||'接手成员'
  return [
    quota?'【上下文接力 · 额度自动切换】':'【上下文接力 · 故障补位】',
    '原成员 '+fromName+' 在「'+(stage||'当前')+'」阶段中断（'+cleanText(reason||'执行异常',180)+'），现由你（'+toName+'）自动接手并完整保留既有上下文。',
    summary?'此前阶段进展摘要：'+cleanText(summary,800):'',
    extra?cleanText(extra,1200):'',
    '请直接承接上方全部已读源码、讨论共识与进度继续完成本阶段，不要重复询问已有背景。'
  ].filter(Boolean).join('\n')
}

export function extractHelpRequest(payload){
  if(!payload||typeof payload!=='object')return null
  const raw=payload.helpRequest??payload.askHelp??payload.needHelp??null
  if(!raw)return null
  if(typeof raw==='string'){
    const question=cleanText(raw,400)
    return question?{to:'',question,topic:''}:null
  }
  if(typeof raw!=='object')return null
  const question=cleanText(raw.question||raw.message||raw.reason||raw.detail||'',400)
  if(!question)return null
  const rawTo=typeof raw.to==='string'?raw.to:typeof raw.agent==='string'?raw.agent:''
  const to=Object.hasOwn(AGENT_NAMES,rawTo.trim())?rawTo.trim():''
  const topic=cleanText(raw.topic||'',120)
  return {to,question,topic}
}

export function detectDisagreement(entries=[]){
  if(!Array.isArray(entries)||entries.length<2)return null
  const valid=entries.filter(e=>e&&typeof e.agent==='string'&&typeof e.answer==='string'&&e.answer.trim())
  const distinctAgents=new Set(valid.map(e=>e.agent))
  if(distinctAgents.size<2)return null
  const flagged=[]
  for(const e of valid){
    const d=e.data&&typeof e.data==='object'?e.data:null
    if(e.disagree===false||d?.disagree===false)continue
    const structuredFlag=Boolean(e.disagree===true||d?.disagree===true||d?.dissent||d?.conflict)
    if(structuredFlag){
      flagged.push(e)
      continue
    }
    const cleaned=e.answer.replace(DISAGREE_NEGATION_RE,'')
    if(DISAGREE_TEXT_RE.test(cleaned)){
      flagged.push(e)
    }
  }
  if(!flagged.length)return null
  const points=valid.map(e=>({agent:e.agent,text:cleanText(e.answer,320)}))
  const agents=[...distinctAgents]
  const summary=flagged.map(e=>(AGENT_NAMES[e.agent]||e.agent)+'提出异议：'+cleanText(e.answer,140)).join('；')
  return {agents,summary,points}
}

function diffToEditChunks(baseText,targetText){
  const ops=diffLines(baseText,targetText)
  const chunks=[]
  let baseIdx=0,k=0
  while(k<ops.length){
    if(ops[k].type==='same'){
      baseIdx++;k++
      continue
    }
    const start=baseIdx
    const lines=[]
    while(k<ops.length&&ops[k].type!=='same'){
      if(ops[k].type==='del')baseIdx++
      else lines.push(ops[k].text)
      k++
    }
    chunks.push({start,end:baseIdx,lines})
  }
  return chunks
}

function applySpanChunks(baseLines,spanStart,spanEnd,chunks){
  const res=[]
  let pos=spanStart
  for(const c of chunks){
    res.push(...baseLines.slice(pos,c.start),...c.lines)
    pos=c.end
  }
  res.push(...baseLines.slice(pos,spanEnd))
  return res
}

function linesEqual(a,b){
  if(a.length!==b.length)return false
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false
  return true
}

export function threeWayMerge(base,left,right){
  if(typeof left!=='string'||typeof right!=='string'){
    throw Error('三方合并内容必须为 UTF-8 字符串。')
  }
  if(base===null||base===undefined){
    if(left===right)return {ok:true,merged:left,conflicts:[],strategy:'identical-create'}
    return {
      ok:false,
      merged:null,
      conflicts:[{baseStart:1,baseEnd:1,base:'',left:left.slice(0,1200),right:right.slice(0,1200),reason:'两位成员同时新建了内容不同的同名文件'}],
      strategy:'conflict-create'
    }
  }
  if(typeof base!=='string')throw Error('三方合并基线必须为 UTF-8 字符串。')
  if(left===right)return {ok:true,merged:left,conflicts:[],strategy:'identical'}
  if(left===base)return {ok:true,merged:right,conflicts:[],strategy:'right-only'}
  if(right===base)return {ok:true,merged:left,conflicts:[],strategy:'left-only'}

  const baseLines=base.split('\n')
  const leftChunks=diffToEditChunks(base,left)
  const rightChunks=diffToEditChunks(base,right)
  const out=[],conflicts=[]
  let i=0,j=0,cursor=0

  while(i<leftChunks.length||j<rightChunks.length){
    const nextL=leftChunks[i],nextR=rightChunks[j]
    // Require at least one untouched anchor line between edits from opposite workers for conservative safety.
    if(nextL&&(!nextR||nextL.end<nextR.start)){
      out.push(...baseLines.slice(cursor,nextL.start),...nextL.lines)
      cursor=nextL.end;i++
      continue
    }
    if(nextR&&(!nextL||nextR.end<nextL.start)){
      out.push(...baseLines.slice(cursor,nextR.start),...nextR.lines)
      cursor=nextR.end;j++
      continue
    }
    // Collect transitively overlapping or boundary-touching chunks from both workers into one span.
    let spanStart=Math.min(nextL.start,nextR.start)
    let spanEnd=Math.max(nextL.end,nextR.end)
    const clusterL=[],clusterR=[]
    let grew=true
    while(grew){
      grew=false
      while(i<leftChunks.length&&leftChunks[i].start<=spanEnd){
        const c=leftChunks[i++]
        clusterL.push(c)
        if(c.end>spanEnd){spanEnd=c.end;grew=true}
      }
      while(j<rightChunks.length&&rightChunks[j].start<=spanEnd){
        const c=rightChunks[j++]
        clusterR.push(c)
        if(c.end>spanEnd){spanEnd=c.end;grew=true}
      }
    }
    const leftSpan=applySpanChunks(baseLines,spanStart,spanEnd,clusterL)
    const rightSpan=applySpanChunks(baseLines,spanStart,spanEnd,clusterR)
    if(linesEqual(leftSpan,rightSpan)){
      out.push(...baseLines.slice(cursor,spanStart),...leftSpan)
    }else{
      conflicts.push({
        baseStart:spanStart+1,
        baseEnd:Math.max(spanStart+1,spanEnd),
        base:baseLines.slice(spanStart,spanEnd).join('\n'),
        left:leftSpan.join('\n'),
        right:rightSpan.join('\n')
      })
    }
    cursor=spanEnd
  }
  out.push(...baseLines.slice(cursor))
  if(conflicts.length){
    return {ok:false,merged:null,conflicts,strategy:'conflict'}
  }
  return {ok:true,merged:out.join('\n'),conflicts:[],strategy:'3way'}
}

export function formatMergeConflicts(filePath,conflicts,leftAgent='worker1',rightAgent='worker2'){
  const leftName=AGENT_NAMES[leftAgent]||leftAgent
  const rightName=AGENT_NAMES[rightAgent]||rightAgent
  const blocks=(conflicts||[]).slice(0,5).map((c,idx)=>{
    const range=c.baseStart===c.baseEnd?('第 '+c.baseStart+' 行'):('第 '+c.baseStart+'-'+c.baseEnd+' 行')
    return [
      '冲突 #'+(idx+1)+'（'+filePath+' '+range+(c.reason?'：'+c.reason:'')+'）：',
      '--- 基线 ---\n'+String(c.base||'').slice(0,400),
      '--- '+leftName+' 的改动 ---\n'+String(c.left||'').slice(0,600),
      '--- '+rightName+' 的改动 ---\n'+String(c.right||'').slice(0,600)
    ].join('\n')
  })
  return '同文件三方合并存在冲突（'+filePath+'），请双方协商拆分修改区域或统一实现后返工：\n'+blocks.join('\n\n')
}

function runGit(repoDir,args,{env=null,input=undefined}={}){
  const gitBin=executable('git')||'git'
  const spec=windows?windowsCommand(gitBin,args):{file:gitBin,args}
  const mergedEnv=buildCleanEnv(env||{})
  try{
    return execFileSync(spec.file,spec.args,{
      cwd:repoDir,
      env:mergedEnv,
      encoding:'utf8',
      input,
      timeout:10000,
      windowsHide:true,
      windowsVerbatimArguments:spec.windowsVerbatimArguments,
      stdio:['pipe','pipe','pipe']
    })
  }catch(err){
    const detail=cleanText(String(err?.stderr||err?.message||''),300)
    const wrapped=Error('Git 操作失败（'+args[0]+'）：'+(detail||'未知错误'))
    wrapped.status=err?.status
    wrapped.stderr=err?.stderr||''
    throw wrapped
  }
}

function tryGit(repoDir,args,opts={}){
  try{return {ok:true,out:runGit(repoDir,args,opts).trim()}}
  catch(err){return {ok:false,out:'',error:err}}
}

export function validateBranchName(raw){
  const branch=typeof raw==='string'?raw.trim():''
  if(!branch||branch.length>120)throw Error('请提供有效的独立分支名称（1 至 120 个字符）。')
  if(branch.toLowerCase()==='head'||branch.startsWith('-')||branch.startsWith('/')||branch.startsWith('.')||branch.endsWith('/')||branch.endsWith('.')||branch.endsWith('.lock')){
    throw Error('独立分支名称格式无效：'+branch)
  }
  if(!BRANCH_NAME_RE.test(branch)||branch.includes('..')||branch.includes('//')||branch.includes('/.')||branch.includes('@{')){
    throw Error('独立分支名称包含不允许的字符：'+branch)
  }
  const segments=branch.split('/')
  if(segments.some(seg=>!seg||seg.startsWith('-')||seg.startsWith('.')||seg.endsWith('.lock'))){
    throw Error('独立分支名称包含无效的分段：'+branch)
  }
  return branch
}

export function publishApprovedBranch({repoDir,scratchRoot,branch:rawBranch,changes,taskId,taskText='',commitMessage=''}={}){
  const branch=validateBranchName(rawBranch)
  if(!Array.isArray(changes)||!changes.length)throw Error('没有已审批的工程变更可提交到独立分支。')
  for(const c of changes){
    if(!c||typeof c.path!=='string'||!safePath(c.path)||protectedDoc.test(c.path)||typeof c.after!=='string'){
      throw Error('变更列表包含不安全或无效的文件路径：'+(c?.path||''))
    }
  }
  const refCheck=tryGit(repoDir,['check-ref-format','--branch',branch])
  if(!refCheck.ok)throw Error('Git 分支名称不合法：'+branch)

  const headRes=tryGit(repoDir,['rev-parse','--verify','HEAD'])
  if(!headRes.ok||!/^[0-9a-f]{40,64}$/i.test(headRes.out)){
    throw Error('当前仓库尚无有效提交（HEAD 未初始化），请先完成初始提交后再创建独立分支。')
  }
  const baseCommit=headRes.out
  const baseRefRes=tryGit(repoDir,['symbolic-ref','-q','HEAD'])
  const baseRef=baseRefRes.ok?baseRefRes.out:''
  const targetRef='refs/heads/'+branch
  if(baseRef===targetRef)throw Error('目标分支已存在且不能与当前分支相同：'+branch)
  if(tryGit(repoDir,['show-ref','--verify','--quiet',targetRef]).ok){
    throw Error('目标分支已存在，请使用新的独立分支名称：'+branch)
  }

  const baseTree=runGit(repoDir,['rev-parse',baseCommit+'^{tree}']).trim()
  const tmpDir=join(scratchRoot,'git-branch-'+randomUUID().slice(0,8))
  mkdirSync(tmpDir,{recursive:true,mode:0o700})
  // Never pre-create an empty file at tempIndex: Git read-tree initializes a fresh isolated index cleanly.
  const tempIndex=join(tmpDir,'index')
  try{
    const idxEnv={GIT_INDEX_FILE:tempIndex}
    runGit(repoDir,['read-tree',baseCommit],{env:idxEnv})
    for(const c of changes){
      const blobSha=runGit(repoDir,['hash-object','-w','--stdin'],{input:c.after}).trim()
      let mode='100644'
      const ls=tryGit(repoDir,['ls-tree',baseCommit,'--',c.path])
      if(ls.ok&&/^100755\s+blob\s+/.test(ls.out))mode='100755'
      runGit(repoDir,['update-index','--add','--cacheinfo',mode,blobSha,c.path],{env:idxEnv})
    }
    const newTree=runGit(repoDir,['write-tree'],{env:idxEnv}).trim()
    if(newTree===baseTree){
      throw Error('已审批变更与当前基线提交内容一致，未创建空提交。')
    }
    const hasName=Boolean(tryGit(repoDir,['config','user.name']).out)
    const hasEmail=Boolean(tryGit(repoDir,['config','user.email']).out)
    const commitEnv={
      ...(hasName?{}:{GIT_AUTHOR_NAME:'AgentHub',GIT_COMMITTER_NAME:'AgentHub'}),
      ...(hasEmail?{}:{GIT_AUTHOR_EMAIL:'agenthub@local',GIT_COMMITTER_EMAIL:'agenthub@local'})
    }
    const title=cleanText(commitMessage||('AgentHub: '+(String(taskText||'').split('\n')[0].trim().slice(0,72)||'应用已审批变更')),200)
    const body=title+(taskId?'\n\nAgentHub-Task: '+taskId:'')+'\n'
    const commit=runGit(repoDir,['commit-tree',newTree,'-p',baseCommit],{env:commitEnv,input:body}).trim()
    if(!/^[0-9a-f]{40,64}$/i.test(commit))throw Error('创建独立分支提交失败。')
    const zeroOid='0'.repeat(baseCommit.length)
    // Atomically create refs/heads/<branch> only if absent; current HEAD, live index, and working tree stay untouched.
    runGit(repoDir,['update-ref',targetRef,commit,zeroOid])
    const publishedAt=Date.now()
    return {
      status:'published',
      branch,
      ref:targetRef,
      baseCommit,
      baseRef,
      commit,
      files:changes.map(c=>c.path),
      at:publishedAt,
      publishedAt,
      rolledBackAt:null
    }
  }finally{
    rmSync(tmpDir,{recursive:true,force:true})
  }
}

export function rollbackPublishedBranch({repoDir,gitBranch}={}){
  if(!gitBranch||gitBranch.status!=='published'||!gitBranch.ref||!gitBranch.commit||!gitBranch.branch){
    throw Error('当前任务没有可回退的已发布独立分支提交。')
  }
  const {branch,ref,commit,baseCommit}=gitBranch
  if(!ref.startsWith('refs/heads/')||!/^[0-9a-f]{40,64}$/i.test(commit)){
    throw Error('已记录的独立分支元数据无效，拒绝回退。')
  }
  const curHead=tryGit(repoDir,['symbolic-ref','-q','HEAD'])
  if(curHead.ok&&curHead.out===ref){
    throw Error('当前正处于分支 '+branch+'，请先切回其他分支后再安全回退。')
  }
  const tipRes=tryGit(repoDir,['rev-parse','--verify','--quiet',ref])
  if(!tipRes.ok||!tipRes.out){
    throw Error('独立分支 '+branch+' 已不存在，无法回退。')
  }
  if(tipRes.out!==commit){
    throw Error('分支 '+branch+' 已产生新的外部提交（当前 '+tipRes.out.slice(0,7)+' ≠ '+commit.slice(0,7)+'），为防丢失记录已拒绝回退。')
  }
  if(baseCommit){
    const parentRes=tryGit(repoDir,['rev-parse','--verify','--quiet',commit+'^1'])
    if(!parentRes.ok||parentRes.out!==baseCommit){
      throw Error('分支 '+branch+' 提交父节点与发布记录不一致，已拒绝回退。')
    }
  }
  // Compare-and-swap delete ensures only the exact recorded commit/ref is removed without altering current branch or worktree.
  runGit(repoDir,['update-ref','-d',ref,commit])
  return {
    status:'rolled_back',
    branch,
    ref,
    baseCommit:baseCommit||'',
    commit,
    rolledBackAt:Date.now(),
    action:'deleted-branch'
  }
}
