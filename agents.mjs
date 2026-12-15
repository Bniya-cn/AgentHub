import {spawn,execFile} from 'node:child_process'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {readFileSync,readdirSync,lstatSync,realpathSync} from 'node:fs'
import {createInterface} from 'node:readline'

import {executable,windows,windowsCommand,stopProcess} from './platform.mjs'
import {extractJsonObject,normalizeQuestionPayload,extractQuestionFromText} from './questions.mjs'
export const connections={}
// Presets from the desktop CLIs. Empty selection keeps the existing per-task routing.
export const modelChoices={
  codex:['gpt-6.3-astra','gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna'],
  claude:['deepseek-flash[1m]','deepseek-flash'],
  cursor:['grok-4.7','grok-4.6','composer-2.5','grok-4.5','kimi-k3','kimi-k2.7-code','glm-5.2','glm-5p3','glm-5p3-flash'],
  antigravity:['neon','carbon','hydrogen'].flatMap(family=>
    (family==='carbon'?['low','medium','high']:['low','medium','high','xhigh']).map(level=>'gemini-4-'+family+'-'+level)
  ).concat(['gemini-pro-orchestrator-neon','gemini-pro-orchestrator','gemini-pro-orchestrator-argon'],
    ['opus','sonnet'].flatMap(family=>['low','medium','high'].map(level=>'claude-'+family+'-5-5-'+level)))
}
export const codexEfforts=['low','medium','high','xhigh','max']
export function validateModels(input,choicesByAgent=modelChoices){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('请选择默认模型。')
  const choices={}
  for(const [agent,item] of Object.entries(input)){
    if(!Object.hasOwn(modelChoices,agent)||!choicesByAgent[agent].includes(item?.model))throw Error('请选择该成员支持的模型。')
    if(item.effort!==undefined&&(agent!=='codex'||!codexEfforts.includes(item.effort)))throw Error('请选择有效的思考强度。')
    choices[agent]={model:item.model,...(item.effort?{effort:item.effort}:{})}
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
export function availability(find=executable,externalDS=false){
  let ds=false
  try{
    const endpoint=new URL(process.env.ANTHROPIC_BASE_URL||JSON.parse(readFileSync(join(homedir(),'.claude/settings.json'),'utf8')).env?.ANTHROPIC_BASE_URL)
    ds=endpoint.origin==='https://api.deepseek.com'
  }catch{}
  return {codex:Boolean(find('codex')),claude:(externalDS||ds)&&Boolean(find('claude')),cursor:Boolean(find('cursor')),antigravity:Boolean(find('antigravity'))}
}
const scrub=s=>String(s).replace(/(?:Bearer\s+|sk-)[\w.-]{10,}/gi,'[hidden]').replace(/\/Users\/[^\s]+/g,'[local]').replace(/https?:\/\/\S+/gi,'[service]').slice(-290)
// Only public commentary may carry text. All other events are reduced to a status.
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
// Parse plain-text and structured CLI replies, checking blocking questions before validating assignments or handoff fields.
export function parseAgentReply({result,structured=false,image=false,progress=()=>{}}){
  const raw=typeof result==='string'?result.trim():''
  if(image)return {answer:raw||'图片已生成'}
  if(!structured){
    const summary=raw.match(/^【工作说明】([^\n]{1,180})\n+([\s\S]+)$/)
    const body=summary&&summary[2].trim()?summary[2].trim():raw
    if(summary&&summary[2].trim())progress({kind:'basis',text:summary[1].trim()})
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
  const qNorm=parsed?normalizeQuestionPayload(parsed.question):null
  if(qNorm){
    if(typeof parsed.basis==='string'&&parsed.basis.trim())progress({kind:'basis',text:parsed.basis.trim()})
    const answer=typeof parsed.answer==='string'&&parsed.answer.trim()?parsed.answer.trim():qNorm.prompt
    return structured==='json'
      ?{answer,data:parsed,question:qNorm}
      :{answer,question:qNorm}
  }
  if(structured==='plan'){
    if(typeof parsed?.answer==='string'&&parsed.answer.trim()){
      if(!Array.isArray(parsed.assignments))throw Error('主持人未给出可识别的分工列表，请调整要求后重试。')
      return {answer:parsed.answer.trim(),assignments:parsed.assignments}
    }
    throw Error('主持人未给出可识别的分工列表，请调整要求后重试。')
  }
  if(structured==='json'&&typeof parsed?.answer==='string'&&parsed.answer.trim()){
    if(typeof parsed.basis==='string'&&parsed.basis.trim())progress({kind:'basis',text:parsed.basis.trim()})
    return {answer:parsed.answer.trim(),data:parsed}
  }
  if(typeof parsed?.answer!=='string'||!parsed.answer.trim())throw Error('未返回有效交接内容。可重新派发该任务。')
  if(typeof parsed.basis==='string'&&parsed.basis.trim())progress({kind:'basis',text:parsed.basis.trim()})
  return {answer:parsed.answer.trim(),handoff:typeof parsed.handoff==='string'?parsed.handoff.trim():'',content:typeof parsed.content==='string'?parsed.content:undefined}
}
export function cliArgs({agent,session,team=false,engineering=false,image=false,cursorId,choice}){
  const cx=agent==='codex',agy=agent==='antigravity',cursor=agent==='cursor'
  const agyModel=choice?.model||(engineering?'gemini-4-neon-xhigh':team?'gemini-4-neon-high':'')
  const cxModel=choice?.model||(team?'gpt-6.3-astra':'')
  const effort=choice?.effort||(team?'high':'low')
  return agy?[...(agyModel?['--model',agyModel]:[]),'--input-format','stream-json','--output-format','stream-json','--mode','plan','--sandbox',
    '--settings',JSON.stringify({permissions:{deny:['read_file(*)','command(*)','write_file(*)','read_url(*)','mcp(*)','browser(*)']}}),
    ...(session?['--conversation',session]:[])]:cursor?['-p',...(choice?['--model',choice.model]:[]),'--output-format','stream-json','--no-memory','--no-subagents','--tools','','--permission-mode','plan','--disable-web-search',...(session?['--resume',session]:['--session-id',cursorId])]:cx?['exec',image?'--enable':'--disable','image_generation','--ignore-user-config','--disable','shell_tool','--disable','memories','--disable','shell_snapshot','--disable','plugins','-s','read-only','--json','--skip-git-repo-check',...(cxModel?['-m',cxModel]:[]),'-c','model_reasoning_effort="'+effort+'"',...(session?['resume',session]:[]),'-']:
    ['-p','--output-format','stream-json','--verbose','--include-partial-messages','--no-chrome','--tools','','--strict-mcp-config','--disable-slash-commands','--setting-sources','user','--model',choice?.model||'deepseek-flash[1m]',...(session?['--resume',session]:[])]
}
export function runAgent({agent,prompt,session,signal,cwd,structured,team=false,engineering=false,image=false,imagePaths=[],choice,program,progress=()=>{}}){
  const cx=agent==='codex',agy=agent==='antigravity',cursor=agent==='cursor'
  if(!availability(program?()=>program:executable)[agent]) throw Error(agent==='claude'?'请检查 Claude Code 及 DeepSeek 服务地址':'找不到本机 '+agent+' 命令')
  const cursorId=cursor&&(session||crypto.randomUUID())
  const args=cliArgs({agent,session,team,engineering,image,cursorId,choice})
  if(cx)for(const path of imagePaths)args.splice(-1,0,'--image',path)
  return new Promise((resolve,reject)=>{
    const env={...process.env}
    for(const k of ['CODEX_THREAD_ID','CODEX_INTERNAL_ORIGINATOR_OVERRIDE','CODEX_SHELL','CLAUDECODE','CLAUDE_CODE_SESSION_ID']) delete env[k]
    delete env.AGENTHUB_GROK_KEY
    delete env.AGENTHUB_GROK_URL
    const exe=program||executable(agent)
    const spec=windows?windowsCommand(exe,args):{file:exe,args}
    let child
    try{
      child=spawn(spec.file,spec.args,{cwd,env,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['pipe','pipe','pipe']})
    }catch(err){
      return reject(Error('无法启动本机 '+agent+' 命令：'+(err.code?err.code+' ':'')+err.message))
    }
    let result='',error='',ended=false,id,usage,model,cost,timeout=false
    const stop=()=>stopProcess(child)
    const timer=setTimeout(()=>{timeout=true;stop()},image?600000:team?480000:180000)
    signal.addEventListener('abort',stop,{once:true})
    child.on('spawn',()=>progress({kind:'launched'}))
    child.on('error',err=>{clearTimeout(timer);signal.removeEventListener('abort',stop);reject(Error('运行 '+agent+' 失败：'+(err.code?err.code+' ':'')+err.message))})
    child.stdin.on('error',()=>{})
    child.stderr.on('data',b=>{error=(error+b).slice(-900)})
    const lines=createInterface({input:child.stdout})
    lines.on('line',l=>{
      if(signal.aborted||timeout)return
      let m
      try{m=JSON.parse(l)}catch{return}
      const event=activityFor(agent,m)
      if(event)progress(event)
      if(agy){
        if(m.event==='init')model=m.init?.model
        if(m.event!=='result')return
        const x=m.result
        if(x?.status!=='SUCCESS'){error=x?.error||error;return}
        id=x.conversation_id;result=x.response;usage=x.usage;ended=true
      }else if(cursor){
        if(m.type==='error'||m.is_error){error=m.message||m.error?.message||error;return}
        if(m.type==='system'&&m.subtype==='init')model=m.model
        if(m.type!=='result'||m.subtype!=='success')return
        const answer=m.result
        if(typeof answer!=='string')return
        id=m.session_id||m.sessionId;result=answer;usage=m.usage;model=m.model||Object.keys(m.modelUsage||{})[0]||model;cost=m.total_cost_usd;ended=true
      }else if(cx){
        if(m.type==='thread.started') id=m.thread_id
        if(m.type==='item.completed'&&m.item.type==='agent_message'&&m.item.phase!=='commentary') result=m.item.text
        if(m.type==='turn.completed'){ended=true;usage=m.usage}
        if(m.type==='turn.failed') error=m.error?.message||error
      }else if(m.type==='result'){
        if(m.is_error){error=m.result||error;return}
        id=m.session_id;result=m.result;usage=m.usage;cost=m.total_cost_usd;model=Object.keys(m.modelUsage||{}).find(n=>/deepseek/i.test(n));ended=true
      }
    })
    child.on('close',code=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      if(signal.aborted)return reject(Error('已停止'))
      if(timeout)return reject(Error('等待超时，已停止本次运行。'))
      if(!ended&&/quota reached|quota exceeded|usage limit reached/i.test(error)){
        connections[agent]='额度用尽'
        return reject(Error('当前额度已用尽，请更换成员重新派发，或等额度恢复后再试。'))
      }
      if(!ended&&(cursor||agy)&&/not signed in|not logged in|unauthenticated|login required|please log in|authentication required/i.test(error)){
        connections[agent]='待登录'
        return reject(Error((cursor?'Cursor 统一 CLI 未登录。请在终端运行 cursor-agent login --device-code':'Antigravity 未登录。请在终端运行 agy login')+'，完成后重试。'))
      }
      if(code||!ended||!id||(!image&&!result?.trim())) return reject(Error(scrub(error)||'没有收到完整回复，请检查登录或额度。'))
      if(session&&id!==session)return reject(Error('原生会话发生变化，已暂停以防串话。'))
      if(agent==='claude'&&!model)return reject(Error('Claude 未报告 DeepSeek 用量，未将结果交给下一位成员。'))
      connections[agent]='已回应'
      const provider={codex:'Codex',claude:'api.deepseek.com',cursor:'cursor-agent · Grok Build 统一 CLI',antigravity:'Google Antigravity'}[agent]
      const selected=args.indexOf(cx?'-m':'--model')
      const requested=selected<0?'':args[selected+1]+(cx?' · '+(choice?.effort||(team?'high':'low')):'')
      const info={session:id,model:model||requested||(cx?'Codex CLI':provider),modelReported:Boolean(model),provider,input:usage?.input_tokens,output:usage?.output_tokens,
        cache:usage?.cache_read_tokens??usage?.cached_input_tokens??usage?.cache_read_input_tokens,estimatedUSD:Number.isFinite(cost)?cost:undefined}
      if(image){
        try{
          const png=generatedPng(id)
          return resolve({...info,answer:'图片已生成',png})
        }catch(e){return reject(Error(e.code?'读取本轮图片失败。':e.message))}
      }
      try{
        return resolve({...info,...parseAgentReply({result,structured,image:false,progress})})
      }catch(e){
        return reject(e)
      }
    })
    child.stdin.end((agy?JSON.stringify({event:'user',message:{content:prompt}}):prompt)+'\n')
  })
}
