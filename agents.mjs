import {spawn,execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {homedir,tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {mkdirSync,readFileSync,readdirSync,lstatSync,realpathSync,writeFileSync,rmSync} from 'node:fs'
import {createInterface} from 'node:readline'

import {executable,windows,windowsCommand} from './platform.mjs'
import {buildCleanEnv,stopProcess,scheduleForceSettle,getProcessRegistry} from './process.mjs'
import {normalizeAccessMode,buildMacSandboxProfile,buildCodexProfileArgs} from './access.mjs'
import {extractJsonObject,normalizeQuestionPayload,extractQuestionFromText} from './questions.mjs'
import {assertSafeForClaude,inspectClaudeInput,CLAUDE_RELAY_VERSION,CLAUDE_ISOLATED_SYSTEM_PROMPT} from './claude-relay.mjs'
export const connections={}
// Presets from the desktop CLIs. Empty selection keeps the existing per-task routing.
export const modelChoices={
  codex:['gpt-6.3-astra','gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna'],
  claude:['deepseek-flash[1m]','deepseek-flash'],
  cursor:['grok-4.7','grok-4.6','composer-2.5','grok-4.5','kimi-k3','kimi-k2.7-code','glm-5.2','glm-5p3','glm-5p3-flash'],
  antigravity:['neon','carbon','hydrogen'].flatMap(family=>
    (family==='carbon'?['low','medium','high']:['low','medium','high','xhigh']).map(level=>'gemini-4-'+family+'-'+level)
  ).concat(
    ['low','medium','high','xhigh'].map(level=>'gemini-helium-'+level),
    ['gemini-pro-orchestrator-neon','gemini-pro-orchestrator','gemini-pro-orchestrator-argon'],
    ['opus','sonnet'].flatMap(family=>['low','medium','high'].map(level=>'claude-'+family+'-5-5-'+level)))
}
export const codexEfforts=['low','medium','high','xhigh','max']
export const claudeEfforts=['low','medium','high','xhigh','max']
export function validateModels(input,choicesByAgent=modelChoices,effortByAgent={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('请选择默认模型。')
  const choices={}
  for(const [agent,item] of Object.entries(input)){
    if(!Object.hasOwn(modelChoices,agent)||!item||typeof item!=='object'||Array.isArray(item))throw Error('请选择该成员支持的模型。')
    const hasModel=typeof item.model==='string'&&item.model.length>0
    const hasEffort=item.effort!==undefined&&item.effort!==''
    if(agent==='claude'&&!hasModel&&hasEffort){
      const allowed=effortByAgent?.claude?.['']
      if(!Array.isArray(allowed)||!allowed.includes(item.effort))throw Error('请选择有效的思考强度。')
      choices[agent]={effort:item.effort}
      continue
    }
    if(!hasModel||!choicesByAgent[agent].includes(item.model))throw Error('请选择该成员支持的模型。')
    if(hasEffort){
      if(agent==='codex'){
        if(!codexEfforts.includes(item.effort))throw Error('请选择有效的思考强度。')
      }else if(agent==='claude'){
        const map=effortByAgent?.claude
        const allowed=map?(Object.hasOwn(map,item.model)?map[item.model]:map['']):null
        if(!Array.isArray(allowed)||!allowed.includes(item.effort))throw Error('请选择有效的思考强度。')
      }else{
        throw Error('请选择有效的思考强度。')
      }
    }
    choices[agent]={model:item.model,...(hasEffort?{effort:item.effort}:{})}
  }
  return choices
}
export function readQuota(onChange){
  const exe=executable('antigravity')
  if(!exe)return
  const {AGENTHUB_GROK_KEY,AGENTHUB_GROK_URL,...env}=process.env
  const spec=windows?windowsCommand(exe,['usage']):{file:exe,args:['usage']}
  execFile(spec.file,spec.args,{timeout:12000,env,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments},(error,out)=>{
    if(error||connections.antigravity)return
    const rows=out.split('\n').map(l=>l.split('\t')).filter(r=>r[1]==='Weekly Limit Remaining')
    if(rows.length&&rows.every(r=>parseFloat(r[2])<=1)){
      connections.antigravity=rows.every(r=>r[2]==='0%')?'额度用尽':'额度低'
      onChange()
    }
  })
}
export function claudeProvider(){
  try{
    const path=join(process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude'),'settings.json')
    let env={}
    try{env=JSON.parse(readFileSync(path,'utf8')).env||{}}catch(e){if(e.code!=='ENOENT')throw e}
    const url=env.ANTHROPIC_BASE_URL||process.env.ANTHROPIC_BASE_URL
    if(!url)return 'official'
    const origin=new URL(url).origin
    return origin==='https://api.deepseek.com'?'deepseek':origin==='https://api.anthropic.com'?'official':'unsupported'
  }catch{return 'unsupported'}
}
export function availability(find=executable,externalDS=false){
  const ds=claudeProvider()==='deepseek'
  return {codex:Boolean(find('codex')),claude:(externalDS||ds)&&Boolean(find('claude')),cursor:Boolean(find('cursor')),antigravity:Boolean(find('antigravity'))}
}
const scrub=s=>String(s).replace(/(?:Bearer\s+|sk-)[\w.-]{10,}/gi,'[hidden]').replace(/\/Users\/[^\s]+/g,'[local]').replace(/https?:\/\/\S+/gi,'[service]').slice(-290)
const scrubThinking=s=>String(s).replace(/(?:Bearer\s+|sk-)[\w.-]{10,}/gi,'[hidden]')
// Extract live raw official thinking/reasoning text (kept untranslated for display only).
export function thinkingFor(agent,m){
  if(!m||typeof m!=='object')return null
  if(agent==='claude'){
    const e=m.type==='stream_event'?m.event:null
    if(e?.type==='content_block_delta'&&e.delta?.type==='thinking_delta'&&typeof e.delta.thinking==='string'&&e.delta.thinking.length){
      return {delta:scrubThinking(e.delta.thinking)}
    }
    if(m.type==='assistant'&&Array.isArray(m.message?.content)){
      const joined=m.message.content.filter(b=>b?.type==='thinking'&&typeof b.thinking==='string'&&b.thinking.trim()).map(b=>b.thinking).join('\n\n')
      if(joined)return {fallbackReplace:scrubThinking(joined)}
    }
  }
  if(agent==='cursor'){
    if(m.type==='thinking'&&m.subtype==='delta'&&typeof m.text==='string'&&m.text.length){
      return {delta:scrubThinking(m.text)}
    }
  }
  if(agent==='codex'){
    const item=m.item
    if((m.type==='item.updated'||m.type==='item.completed')&&item?.type==='reasoning'){
      const parts=[]
      if(typeof item.text==='string'&&item.text.trim())parts.push(item.text.trim())
      else if(Array.isArray(item.summary)){
        for(const s of item.summary){
          const txt=typeof s==='string'?s:(typeof s?.text==='string'?s.text:'')
          if(txt.trim())parts.push(txt.trim())
        }
      }
      if(parts.length)return {line:scrubThinking(parts.join('\n')),key:item.id||''}
    }
  }
  if(agent==='antigravity'){
    const raw=typeof m.step_update?.thought==='string'?m.step_update.thought:(typeof m.step_update?.text==='string'?m.step_update.text:'')
    if(m.event==='step_update'&&raw.trim())return {line:scrubThinking(raw.trim())}
  }
  return null
}
// Only public commentary may carry text. All other events are reduced to a status.
// IDs live for one CLI process. Persist only fixed categories and the outcome
// reported for that particular call, never parameters, output or server names.
const observedTools=new Map([['Read','read'],['Grep','search'],['Glob','search'],['WebSearch','search'],
  ['Bash','command'],['Edit','file'],['Write','file'],['MultiEdit','file'],['Skill','skill']])
const codexTools=new Map([['command_execution','command'],['file_change','file'],['web_search','search'],['mcp_tool_call','mcp']])
export function createToolReporter(agent,progress){
  const calls=new Map()
  let limited=false
  return m=>{
    let changed=false
    function observe(id,category,outcome){
      if(typeof id!=='string'||!id.trim()||id.length>256)return
      let call=calls.get(id)
      if(!call){
        if(!category)return
        if(calls.size>=64){if(!limited){limited=true;changed=true}return}
        call={category,status:'unknown'}
        calls.set(id,call);changed=true
      }
      if(call.conflict)return
      if(category&&category!==call.category||outcome&&call.status!=='unknown'&&outcome!==call.status){
        call.conflict=true;call.status='unknown';changed=true
      }else if(outcome&&call.status!==outcome){call.status=outcome;changed=true}
    }
    if(agent==='codex'){
      const item=m?.item,category=codexTools.get(item?.type)
      if(!category)return
      if(m.type==='item.started')observe(item.id,category)
      if(m.type==='item.completed'){
        const failed=item.status==='failed'||Boolean(item.error)||Number.isInteger(item.exit_code)&&item.exit_code!==0
        const ok=(category==='command'?item.exit_code===0:item.status==='completed')&&(!item.status||item.status==='completed')
        observe(item.id,category,failed?'failed':ok?'ok':null)
      }
    }else if(agent==='claude'||agent==='cursor'){
      const streamed=m?.type==='stream_event'&&m.event?.type==='content_block_start'
      const blocks=streamed?[m.event.content_block]:m?.message?.content
      if(!Array.isArray(blocks))return
      for(const b of blocks){
        if((streamed||m.type==='assistant')&&b?.type==='tool_use'){
          const category=observedTools.get(b.name)||(typeof b.name==='string'&&b.name.startsWith('mcp__')?'mcp':'other')
          observe(b.id,category)
        }else if(m.type==='user'&&b?.type==='tool_result'){
          observe(b.tool_use_id,null,b.is_error===true?'failed':b.is_error===false?'ok':null)
        }
      }
    }
    if(changed)progress({kind:'toolReport',tools:Array.from(calls.values(),({category,status})=>({category,status})),limited})
  }
}
export function activityFor(agent,m){
  if(!m||typeof m!=='object')return null
  if(agent==='codex'){
    if(m.type==='thread.started')return {kind:'session'}
    if(m.type==='turn.started')return {kind:'turn'}
    const item=m.item
    if(m.type==='item.completed'&&item?.type==='agent_message'&&item.phase==='commentary'&&typeof item.text==='string')
      return {kind:'note',text:scrub(item.text)}
    if(m.type==='item.started'&&['command_execution','mcp_tool_call','web_search','file_change'].includes(item?.type))return {kind:'tool'}
    if(m.type==='item.started'&&item?.type==='reasoning')return {kind:'thinking'}
  }
  if(agent==='antigravity'){
    if(m.event==='init')return {kind:'session'}
    if(m.event==='step_update')return {kind:'update'}
  }
  if(agent==='claude'||agent==='cursor'){
    if(m.type==='system'&&m.subtype==='init')return {kind:'session'}
    if(m.type==='thinking'&&m.subtype==='delta')return {kind:'thinking'}
    if(m.type==='thinking'&&m.subtype==='completed')return {kind:'composing'}
    const e=m.type==='stream_event'?m.event:null
    if(e?.type==='message_start')return {kind:'turn'}
    if(e?.type==='content_block_start'&&e.content_block?.type==='tool_use')return {kind:'tool'}
    if(e?.type==='content_block_delta'){
      if(e.delta?.type==='thinking_delta')return {kind:'thinking'}
      if(e.delta?.type==='text_delta')return {kind:'composing'}
    }
  }
  return null
}
export function generatedPng(session,home=process.env.CODEX_HOME||join(homedir(),'.codex')){
  if(!/^[0-9a-f-]{32,40}$/i.test(session))throw Error('没有收到有效的生成会话。')
  const root=join(home,'generated_images')
  const dir=join(root,session)
  const missing='没有找到本轮生成的图片，请检查 Codex 生图能力和额度。'
  if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()||realpathSync(dir)!==join(realpathSync(root),session))throw Error(missing)
  const entry=readdirSync(dir,{withFileTypes:true}).find(e=>e.isFile()&&/\.png$/i.test(e.name))
  if(!entry)throw Error(missing)
  const file=join(dir,entry.name)
  if(lstatSync(file).size>32*1024*1024)throw Error('图片大于 32 MiB，请在 Codex 中查看。')
  return readFileSync(file)
}
function stripWorkNote(text,progress,hasExplicitBasis=false){
  const raw=typeof text==='string'?text.trim():''
  const m=raw.match(/^(?:【工作说明】|\[WORK_NOTE\]\s*)([^\n]{1,180})\n+([\s\S]+)$/)
  if(!m||!m[2].trim())return raw
  if(!hasExplicitBasis)progress({kind:'basis',text:m[1].trim()})
  return m[2].trim()
}
// Parse plain-text and structured CLI replies, checking blocking questions before validating assignments or handoff fields.
export function parseAgentReply({result,structured=false,image=false,progress=()=>{}}){
  const raw=typeof result==='string'?result.trim():''
  if(image)return {answer:raw||'图片已生成'}
  if(!structured){
    const body=stripWorkNote(raw,progress,false)
    const qHit=extractQuestionFromText(body,{strictEnvelope:true})
    if(qHit){
      if(qHit.basis)progress({kind:'basis',text:qHit.basis})
      return {answer:qHit.answer,question:qHit.question}
    }
    const request=extractJsonObject(body,{strictEnvelope:true})
    if(request?.helpRequest&&typeof request.answer==='string')return {answer:request.answer,helpRequest:request.helpRequest}
    return {answer:body}
  }
  const parsed=extractJsonObject(raw,{strictEnvelope:false})
  const explicitBasis=typeof parsed?.basis==='string'&&parsed.basis.trim()?parsed.basis.trim():''
  const qNorm=parsed?normalizeQuestionPayload(parsed.question):null
  if(qNorm){
    if(explicitBasis)progress({kind:'basis',text:explicitBasis})
    const answer=typeof parsed.answer==='string'&&parsed.answer.trim()?stripWorkNote(parsed.answer,progress,Boolean(explicitBasis)):qNorm.prompt
    return structured==='json'
      ?{answer,data:parsed,question:qNorm}
      :{answer,question:qNorm}
  }
  const handoffEn=typeof parsed?.handoffEn==='string'&&parsed.handoffEn.trim()?{handoffEn:parsed.handoffEn.trim()}:{}
  if(structured==='exchange'){
    // Never discard finished teammate work just because it omitted a dual-language JSON wrapper.
    if(typeof parsed?.answer==='string'&&parsed.answer.trim()){
      if(explicitBasis)progress({kind:'basis',text:explicitBasis})
      return {answer:stripWorkNote(parsed.answer,progress,Boolean(explicitBasis)),...handoffEn,...(parsed.helpRequest?{helpRequest:parsed.helpRequest}:{})}
    }
    const body=stripWorkNote(raw,progress,Boolean(explicitBasis))
    const qHit=extractQuestionFromText(body,{strictEnvelope:true})
    if(qHit){
      if(qHit.basis)progress({kind:'basis',text:qHit.basis})
      return {answer:qHit.answer,question:qHit.question}
    }
    return {answer:body}
  }
  if(structured==='plan'){
    if(typeof parsed?.answer==='string'&&parsed.answer.trim()){
      if(!Array.isArray(parsed.assignments))throw Error('主持人未给出可识别的分工列表，请调整要求后重试。')
      if(explicitBasis)progress({kind:'basis',text:explicitBasis})
      return {answer:stripWorkNote(parsed.answer,progress,Boolean(explicitBasis)),...handoffEn,assignments:parsed.assignments}
    }
    throw Error('主持人未给出可识别的分工列表，请调整要求后重试。')
  }
  if(structured==='json'&&typeof parsed?.answer==='string'&&parsed.answer.trim()){
    if(explicitBasis)progress({kind:'basis',text:explicitBasis})
    return {answer:stripWorkNote(parsed.answer,progress,Boolean(explicitBasis)),...handoffEn,data:parsed}
  }
  if(typeof parsed?.answer!=='string'||!parsed.answer.trim())throw Error('未返回有效交接内容。可重新派发该任务。')
  if(explicitBasis)progress({kind:'basis',text:explicitBasis})
  return {answer:stripWorkNote(parsed.answer,progress,Boolean(explicitBasis)),...handoffEn,handoff:typeof parsed.handoff==='string'?parsed.handoff.trim():'',content:typeof parsed.content==='string'?parsed.content:undefined}
}
// Always isolate Claude Code into an empty pure-ASCII non-git temp dir so CLI never sees real workspace CLAUDE.md, .claude/, git status, or Chinese filenames (F28).
export function safeClaudeCwd(cwd,{baseTmp=tmpdir(),platform=process.platform}={}){
  const raw=typeof cwd==='string'&&cwd.trim()?cwd.trim():'default'
  const isPureAscii=s=>typeof s==='string'&&s.length>0&&/^[\x20-\x7E]+$/.test(s)&&!/\p{Script=Han}/u.test(s)
  let rootTmp=isPureAscii(baseTmp)?baseTmp:(platform==='win32'?'C:\\ProgramData\\AgentHubTmp':'/tmp')
  const isolated=join(rootTmp,'agenthub-claude-cwd',createHash('sha256').update(raw).digest('hex').slice(0,12))
  if(!isPureAscii(isolated))throw Error('无法为 Claude Code 分配纯 ASCII 隔离工作目录。')
  try{mkdirSync(isolated,{recursive:true,mode:0o700})}catch{}
  return isolated
}
function normalizeDirPath(p){
  if(typeof p!=='string')return ''
  const trimmed=p.trim()
  if(!trimmed)return ''
  if(trimmed==='/')return '/'
  return trimmed.replace(/\/+$/,'')
}
function isPathInsideOrEqual(child,parent){
  if(!child||!parent)return false
  if(parent==='/')return child.startsWith('/')
  return child===parent||child.startsWith(parent+'/')
}
// Collapse nested/duplicate directories into minimal non-overlapping roots so CLIs like Cursor never reject overlapping --add-dir folders.
export function collapseAccessDirs(accessDirs=[],cwd=''){
  const normCwd=normalizeDirPath(cwd)
  const unique=[...new Set((Array.isArray(accessDirs)?accessDirs:[]).map(normalizeDirPath).filter(Boolean))]
    .sort((a,b)=>a.length-b.length)
  const roots=[]
  for(const dir of unique){
    if(roots.some(existing=>isPathInsideOrEqual(dir,existing)))continue
    roots.push(dir)
  }
  if(!normCwd)return roots.slice(0,6)
  // Exclude cwd itself, any descendant of cwd, and any ancestor that overlaps cwd.
  return roots.filter(dir=>!isPathInsideOrEqual(dir,normCwd)&&!isPathInsideOrEqual(normCwd,dir)).slice(0,6)
}
export function cliArgs({agent,session,team=false,engineering=false,image=false,cursorId,choice,official=false,temporary=false,localAccess='isolated',accessDirs=[],cwd='',access=null,dataRoot=''}){
  const cx=agent==='codex',agy=agent==='antigravity',cursor=agent==='cursor'
  const agyModel=choice?.model||(engineering?'gemini-4-neon-xhigh':team?'gemini-4-neon-high':'')
  const cxModel=choice?.model||(team?'gpt-6.3-astra':'')
  const effort=choice?.effort||(team?'high':'low')
  const mode=access?.effectiveMode||normalizeAccessMode(localAccess,{hasWorkspace:Boolean(accessDirs?.length)})
  const allowRead=mode!=='isolated'
  // P0-3 Fail-Closed: ONLY grant CLI edit flags when access policy explicitly certifies canWrite + writableDir.
  const allowWrite=Boolean(mode==='workspace-write'&&(access?access.canWrite&&access.writableDir:false))
  const effectiveDirs=access
    ?(allowWrite?[access.writableDir]:[...(access.readableDirs||[])])
    :(allowRead?accessDirs:[])
  const dirs=collapseAccessDirs(effectiveDirs,cwd)
  const rawRoots=collapseAccessDirs(effectiveDirs,'')
  const wrappedMac=access?.strategy==='macos-sandbox-exec'
  if(agy){
    const deny=allowWrite
      ?['command(*)','read_url(*)','mcp(*)','browser(*)']
      :allowRead
      ?['command(*)','write_file(*)','read_url(*)','mcp(*)','browser(*)']
      :['read_file(*)','command(*)','write_file(*)','read_url(*)','mcp(*)','browser(*)']
    const dirFlags=allowRead?rawRoots.flatMap(d=>['--add-dir',d]):[]
    return [...(agyModel?['--model',agyModel]:[]),'--input-format','stream-json','--output-format','stream-json','--mode',allowWrite?'accept-edits':'plan',...(wrappedMac?['--no-server']:['--sandbox']),...dirFlags,
      '--settings',JSON.stringify({permissions:{deny}}),
      ...(session?['--conversation',session]:[])]
  }
  if(cursor){
    const dirFlags=allowRead?dirs.flatMap(d=>['--add-dir',d]):[]
    return [
      '-p',
      ...(choice?['--model',choice.model]:[]),
      '--output-format','stream-json',
      '--no-memory','--no-subagents',
      ...(allowRead?['--deny','Bash']:['--tools','']),
      ...(allowWrite?['--permission-mode','acceptEdits','--no-plan']:['--permission-mode','plan']),
      ...(wrappedMac?['--sandbox','disabled']:[]),
      '--disable-web-search',
      ...dirFlags,
      ...(session?['--resume',session]:['--session-id',cursorId])
    ]
  }
  if(cx){
    const allDirs=[...new Set(effectiveDirs.map(normalizeDirPath).filter(Boolean))]
    const primaryDir=allowRead&&allDirs.length?allDirs[0]:''
    // P0-2: Never pass real project in --add-dir; use Codex named permission profile when configured.
    const useCodexProfile=access?.strategy==='codex-profile'&&Boolean(primaryDir)
    const sandboxFlags=useCodexProfile
      ?buildCodexProfileArgs({
        workDir:allowWrite?access.writableDir:primaryDir,
        readDirs:allowWrite?[]:(access.readableDirs||[]),
        readableFiles:access.readableFiles||[],
        dataRoot,
        allowWrite
      })
      :['-s',allowWrite?'workspace-write':'read-only']
    return ['exec',image?'--enable':'--disable','image_generation','--ignore-user-config',...(temporary?['--ephemeral']:[]),...(allowRead?[]:['--disable','shell_tool']),'--disable','memories','--disable','shell_snapshot','--disable','plugins',...sandboxFlags,'--json','--skip-git-repo-check',...(primaryDir?['-C',primaryDir]:[]),...(cxModel?['-m',cxModel]:[]),'-c','model_reasoning_effort="'+effort+'"',...(session?['resume',session]:[]),'-']
  }
  // Official Claude Code stays strictly isolated from local disk (--tools '' --safe-mode) so zero Chinese can leak from disk, while enabling live official thinking summaries.
  return ['-p',...(official?['--safe-mode','--setting-sources','','--settings',JSON.stringify({showThinkingSummaries:true}),'--system-prompt',CLAUDE_ISOLATED_SYSTEM_PROMPT]:['--setting-sources','user']),'--output-format','stream-json','--verbose','--include-partial-messages','--no-chrome','--tools','','--strict-mcp-config','--disable-slash-commands',...(temporary?['--no-session-persistence']:[]),...(official&&!choice?.model?[]:['--model',choice?.model||'deepseek-flash[1m]']),...(official&&choice?.effort?['--effort',choice.effort]:[]),...(session?['--resume',session]:[])]
}
// Unified defensive CLI stream line normalizer (F03): turns any stdout line into a safe normalized event or null.
export function normalizeStreamLine(agent,rawLine){
  if(typeof rawLine!=='string')return null
  const trimmed=rawLine.trim()
  if(!trimmed)return null
  let m
  try{m=JSON.parse(trimmed)}catch{return null}
  if(!m||typeof m!=='object'||Array.isArray(m))return null
  if(agent==='antigravity'){
    if(m.event==='init')return {kind:'init',raw:m,model:typeof m.init?.model==='string'?m.init.model:''}
    if(m.event==='result'){
      const x=m.result&&typeof m.result==='object'&&!Array.isArray(m.result)?m.result:null
      if(!x)return {kind:'error',raw:m,error:'Antigravity 返回结构异常。'}
      if(x.status!=='SUCCESS')return {kind:'error',raw:m,error:typeof x.error==='string'?x.error:''}
      const resp=typeof x.response==='string'?x.response:''
      // Treat an empty Antigravity SUCCESS as a refused/aborted action (e.g. interactive permission prompt).
      if(!resp.trim())return {kind:'error',raw:m,refused:true,error:'Antigravity 返回空结果（可能因权限请求或沙盒策略被中止）。'}
      return {kind:'result',raw:m,id:typeof x.conversation_id==='string'?x.conversation_id:'',result:resp,usage:x.usage&&typeof x.usage==='object'?x.usage:undefined}
    }
    return {kind:'other',raw:m}
  }
  if(agent==='cursor'){
    if(m.type==='error'||m.is_error){
      const msg=typeof m.message==='string'?m.message:(typeof m.error?.message==='string'?m.error.message:'')
      return {kind:'error',raw:m,error:msg}
    }
    if(m.type==='system'&&m.subtype==='init')return {kind:'init',raw:m,model:typeof m.model==='string'?m.model:''}
    if(m.type==='result'&&m.subtype==='success'){
      if(typeof m.result!=='string')return {kind:'error',raw:m,error:'Cursor 返回结果不是有效文本。'}
      const mu=m.modelUsage&&typeof m.modelUsage==='object'&&!Array.isArray(m.modelUsage)?m.modelUsage:{}
      return {
        kind:'result',raw:m,
        id:typeof m.session_id==='string'?m.session_id:(typeof m.sessionId==='string'?m.sessionId:''),
        result:m.result,
        usage:m.usage&&typeof m.usage==='object'?m.usage:undefined,
        model:typeof m.model==='string'?m.model:(Object.keys(mu)[0]||''),
        cost:typeof m.total_cost_usd==='number'?m.total_cost_usd:undefined
      }
    }
    return {kind:'other',raw:m}
  }
  if(agent==='codex'){
    if(m.type==='thread.started')return {kind:'session',raw:m,id:typeof m.thread_id==='string'?m.thread_id:''}
    if(m.type==='item.completed'){
      const item=m.item&&typeof m.item==='object'&&!Array.isArray(m.item)?m.item:null
      if(item?.type==='agent_message'&&item?.phase!=='commentary'&&typeof item?.text==='string'){
        return {kind:'message',raw:m,result:item.text}
      }
      return {kind:'other',raw:m}
    }
    if(m.type==='turn.completed')return {kind:'turn_done',raw:m,usage:m.usage&&typeof m.usage==='object'?m.usage:undefined}
    if(m.type==='turn.failed')return {kind:'error',raw:m,error:typeof m.error?.message==='string'?m.error.message:''}
    return {kind:'other',raw:m}
  }
  // Claude stream-json
  if(m.type==='result'){
    if(m.is_error){
      const errText=typeof m.result==='string'?m.result:(typeof m.error==='string'?m.error:'')
      return {kind:'error',raw:m,error:errText}
    }
    if(typeof m.result!=='string')return {kind:'error',raw:m,error:'Claude 返回结果不是有效文本。'}
    const mu=m.modelUsage&&typeof m.modelUsage==='object'&&!Array.isArray(m.modelUsage)?m.modelUsage:{}
    return {
      kind:'result',raw:m,
      id:typeof m.session_id==='string'?m.session_id:'',
      result:m.result,
      usage:m.usage&&typeof m.usage==='object'?m.usage:undefined,
      cost:typeof m.total_cost_usd==='number'?m.total_cost_usd:undefined,
      modelKeys:Object.keys(mu)
    }
  }
  return {kind:'other',raw:m}
}

export function runAgent({agent,prompt,session,signal,cwd,structured,team=false,engineering=false,image=false,imagePaths=[],choice,program,official=false,temporary=false,internal=false,localAccess='isolated',accessDirs=[],access=null,timeoutMs,dataRoot='',taskId='',progress=()=>{}}){
  const cx=agent==='codex',agy=agent==='antigravity',cursor=agent==='cursor'
  // Check already-cancelled signal before doing any work or spawning a child process (F21).
  if(signal?.aborted)return Promise.reject(Error('已停止'))
  // Defense-in-depth Fail-Closed gate: never allow Chinese text or raw images to reach Claude Code CLI.
  if(agent==='claude'){
    if(image||imagePaths?.length)return Promise.reject(Error('Claude Code 禁止直接接收图片输入，请先经本地识别并转为无中文文本后再协作。'))
    try{assertSafeForClaude(prompt)}catch(err){return Promise.reject(err)}
  }
  if(agent==='claude'&&official&&(claudeProvider()!=='official'||(choice?.model&&!/^claude-/i.test(choice.model))))return Promise.reject(Error('Claude 服务或模型已变更，请刷新模型后重试。'))
  if(!availability(program?()=>program:executable,official)[agent]) throw Error(agent==='claude'?'请检查 Claude Code 登录状态及服务配置':'找不到本机 '+agent+' 命令')
  if(signal?.aborted)return Promise.reject(Error('已停止'))
  const cursorId=cursor&&(session||crypto.randomUUID())
  const effectiveAccess=internal||image?'isolated':(access?.effectiveMode||localAccess)
  const effectivePolicy=internal||image?null:access
  const args=cliArgs({agent,session,team,engineering,image,cursorId,choice,official,temporary,localAccess:effectiveAccess,accessDirs:effectiveAccess==='isolated'?[]:accessDirs,access:effectivePolicy,cwd:agent==='claude'?'':cwd,dataRoot})
  if(cx)for(const path of imagePaths)args.splice(-1,0,'--image',path)
  const spawnCwd=agent==='claude'?safeClaudeCwd(cwd):cwd
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error('已停止'))
    let sandboxProfileFile='',privateTmpDir=''
    const extraEnv=agent==='claude'?{LANG:'C.UTF-8',LC_ALL:'C.UTF-8',LANGUAGE:undefined}:{}
    const exe=program||executable(agent)
    let spec=windows?windowsCommand(exe,args):{file:exe,args}
    // P0-1 + N0-1 + N2-4 Fail-Closed: ALWAYS wrap Cursor/Antigravity inside macOS sandbox-exec when policy requests it
    // (resolving realpathSync(exe) so symlinked binaries like ~/.local/bin/cursor-agent execute cleanly!). Refuse to start if wrapping fails.
    if(!windows&&effectivePolicy?.strategy==='macos-sandbox-exec'&&process.platform==='darwin'){
      try{
        const launchExe=(()=>{try{return realpathSync(exe)}catch{return exe}})()
        privateTmpDir=join(tmpdir(),'agenthub-cli-tmp-'+crypto.randomUUID().slice(0,10))
        mkdirSync(privateTmpDir,{recursive:true,mode:0o700})
        sandboxProfileFile=join(privateTmpDir,'confinement.sb')
        writeFileSync(sandboxProfileFile,buildMacSandboxProfile({
          agent,
          workDir:effectivePolicy.writableDir||'',
          privateTmpDir,
          readDirs:effectivePolicy.readableDirs||[],
          readableFiles:effectivePolicy.readableFiles||[],
          programPath:launchExe,
          sessionDir:spawnCwd||'',
          dataRoot,
          allowWrite:Boolean(effectivePolicy.canWrite&&effectivePolicy.writableDir)
        }),'utf8')
        extraEnv.TMPDIR=privateTmpDir
        spec={file:'/usr/bin/sandbox-exec',args:['-f',sandboxProfileFile,launchExe,...args]}
      }catch(wrapErr){
        if(privateTmpDir)try{rmSync(privateTmpDir,{recursive:true,force:true})}catch{}
        return reject(Error('无法启用 macOS 沙盒隔离，已拒绝启动 '+agent+'：'+(wrapErr?.message||String(wrapErr))))
      }
    }
    const env=buildCleanEnv(extraEnv)
    let child
    try{
      child=spawn(spec.file,spec.args,{cwd:spawnCwd,env,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['pipe','pipe','pipe']})
    }catch(err){
      if(privateTmpDir)try{rmSync(privateTmpDir,{recursive:true,force:true})}catch{}
      return reject(Error('无法启动本机 '+agent+' 命令：'+(err.code?err.code+' ':'')+err.message))
    }
    const registry=dataRoot?getProcessRegistry(dataRoot):null
    const untrack=registry?registry.track(child,{agent,program:exe,taskId}):()=>{}
    let result='',error='',ended=false,id,usage,model,cost,timeout=false,sawThinkingDelta=false,settled=false
    let cancelForceSettle=()=>{}
    let timer=null
    const lines=createInterface({input:child.stdout})
    const cleanup=()=>{
      if(timer){clearTimeout(timer);timer=null}
      cancelForceSettle()
      signal?.removeEventListener('abort',onAbort)
      try{lines.close()}catch{}
      untrack()
      if(privateTmpDir)try{rmSync(privateTmpDir,{recursive:true,force:true})}catch{}
    }
    const doneResolve=val=>{if(settled)return;settled=true;cleanup();resolve(val)}
    const doneReject=err=>{if(settled)return;settled=true;cleanup();reject(err)}
    const triggerStop=reasonErr=>{
      stopProcess(child,{graceMs:2000})
      cancelForceSettle=scheduleForceSettle(child,()=>doneReject(reasonErr),{graceMs:4000})
    }
    const onAbort=()=>{triggerStop(Error('已停止'))}
    const defaultTimeout=image?600000:(team||effectivePolicy?.canWrite||effectiveAccess==='workspace-write')?900000:180000
    timer=setTimeout(()=>{timeout=true;triggerStop(Error('等待超时，已停止本次运行。'))},timeoutMs||defaultTimeout)
    timer.unref?.()
    signal?.addEventListener('abort',onAbort,{once:true})
    if(signal?.aborted){onAbort();return}
    child.on('spawn',()=>{if(!settled)try{progress({kind:'launched'})}catch{}})
    child.on('error',err=>doneReject(Error('运行 '+agent+' 失败：'+(err.code?err.code+' ':'')+err.message)))
    child.stdin.on('error',()=>{})
    child.stderr.on('data',b=>{error=(error+b).slice(-900)})
    const reportTools=internal?null:createToolReporter(agent,progress)
    lines.on('line',l=>{
      if(settled||signal?.aborted||timeout)return
      try{
        const norm=normalizeStreamLine(agent,l)
        if(!norm)return
        const m=norm.raw
        reportTools?.(m)
        const event=activityFor(agent,m)
        if(event)progress(event)
        if(!internal){
          const tk=thinkingFor(agent,m)
          if(tk){
            if(tk.delta){
              sawThinkingDelta=true
              progress({kind:'thinking_stream',delta:tk.delta})
            }else if(tk.fallbackReplace&&!sawThinkingDelta){
              progress({kind:'thinking_stream',replace:tk.fallbackReplace})
            }else if(tk.line){
              progress({kind:'thinking_stream',line:tk.line,key:tk.key||''})
            }
          }
        }
        if(norm.kind==='init'&&norm.model)model=norm.model
        else if(norm.kind==='session'&&norm.id)id=norm.id
        else if(norm.kind==='message')result=norm.result
        else if(norm.kind==='turn_done'){ended=true;usage=norm.usage}
        else if(norm.kind==='error'){if(norm.error)error=norm.error;if(norm.refused)ended=false}
        else if(norm.kind==='result'){
          id=norm.id||id
          result=norm.result
          usage=norm.usage||usage
          if(norm.model)model=norm.model
          if(norm.modelKeys)model=norm.modelKeys.find(n=>official?/^claude-/i.test(n):/deepseek/i.test(n))||model
          if(norm.cost!==undefined)cost=norm.cost
          ended=true
        }
      }catch(parseErr){
        error=String(parseErr?.message||parseErr||error)
        triggerStop(Error('解析 '+agent+' 输出异常：'+error))
      }
    })
    child.on('close',code=>{
      if(settled)return
      if(signal?.aborted)return doneReject(Error('已停止'))
      if(timeout)return doneReject(Error('等待超时，已停止本次运行。'))
      if(!ended&&/quota reached|quota exceeded|usage limit reached/i.test(error)){
        if(!internal)connections[agent]='额度用尽'
        return doneReject(Error('当前额度已用尽，请更换成员重新派发，或等额度恢复后再试。'))
      }
      if(!ended&&(cursor||agy||agent==='claude')&&/not signed in|not logged in|unauthenticated|login required|please log in|authentication required/i.test(error)){
        if(!internal)connections[agent]='待登录'
        return doneReject(Error((agent==='claude'?'Claude Code 未登录，请在接入向导登录':cursor?'Cursor 统一 CLI 未登录。请在终端运行 cursor-agent login --device-code':'Antigravity 未登录。请在终端运行 agy login')+'，完成后重试。'))
      }
      const resStr=typeof result==='string'?result:''
      if(code||!ended||!id||(!image&&!resStr.trim())) return doneReject(Error(scrub(error)||'没有收到完整回复，请检查登录或额度。'))
      if(session&&id!==session)return doneReject(Error('原生会话发生变化，已暂停以防串话。'))
      if(agent==='claude'&&!model)return doneReject(Error('Claude 未报告预期服务的模型用量，未将结果交给下一位成员。'))
      if(!internal)connections[agent]='已回应'
      const provider={codex:'Codex',claude:official?'Anthropic':'api.deepseek.com',cursor:'cursor-agent · Grok Build 统一 CLI',antigravity:'Google Antigravity'}[agent]
      const selected=args.indexOf(cx?'-m':'--model')
      const requestedBase=selected<0?'':args[selected+1]
      const requested=requestedBase
        ?requestedBase+(cx?' · '+(choice?.effort||(team?'high':'low')):(agent==='claude'&&official&&choice?.effort?' · '+choice.effort:''))
        :(agent==='claude'&&official&&choice?.effort?'默认 · '+choice.effort:'')
      const claudeSessionMeta=agent==='claude'?{claudeCleanSession:Boolean(official&&inspectClaudeInput(resStr).ok),relayVersion:CLAUDE_RELAY_VERSION}:{}
      const info={session:id,model:model||requested||(cx?'Codex CLI':provider),modelReported:Boolean(model),provider,input:usage?.input_tokens,output:usage?.output_tokens,
        cache:usage?.cache_read_tokens??usage?.cached_input_tokens??usage?.cache_read_input_tokens,estimatedUSD:Number.isFinite(cost)?cost:undefined,...claudeSessionMeta}
      if(image){
        try{
          const png=generatedPng(id)
          return doneResolve({...info,answer:'图片已生成',png})
        }catch(e){return doneReject(Error(e.code?'读取本轮图片失败。':e.message))}
      }
      try{
        return doneResolve({...info,...parseAgentReply({result:resStr,structured,image:false,progress})})
      }catch(e){
        return doneReject(e)
      }
    })
    child.stdin.end((agy?JSON.stringify({event:'user',message:{content:prompt}}):prompt)+'\n')
  })
}
