import {parseAgentReply} from './agents.mjs'
import {assertSafeForClaude,inspectClaudeInput,CLAUDE_RELAY_VERSION} from './claude-relay.mjs'

// Secrets and the temporary model list never enter the project store.
export function apiEndpoint(value){
 let url
 try{url=new URL(value)}catch{throw Error('请填写完整的 API 地址。')}
 if(url.username||url.password||url.search||url.hash||
   (url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))){
   throw Error('请用 HTTPS 地址；本机服务可以用 http://127.0.0.1。密钥请单独填写。')
 }
 return url.href.replace(/\/+$/,'')
}

async function request(profile,path,body,signal){
 const timeout=AbortSignal.timeout(body?180000:20000)
 const headers={'Content-Type':'application/json'}
 if(profile.token)headers.Authorization='Bearer '+profile.token
 let response
 try{
  response=await fetch(profile.endpoint+'/'+path,{headers,redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
   method:body?'POST':'GET',body:body?JSON.stringify(body):undefined})
 }catch{
  if(signal?.aborted)throw signal.reason
  throw Error(timeout.aborted?'模型服务响应超时，请重试。':'无法连接模型服务，请检查地址和网络。')
 }
 if(!response.ok){
  await response.body?.cancel()
  if([401,403].includes(response.status))throw Error('认证失败，请检查 API 密钥和模型权限。')
  if(response.status===429)throw Error('请求过于频繁或额度不足。')
  throw Error('模型服务返回 HTTP '+response.status+'，请确认地址包含对应的版本路径。')
 }
 try{return await response.json()}catch{throw Error('服务没有返回有效的 JSON。')}
}
export const validModel=id=>typeof id==='string'&&/^[\w][\w.:/-]{0,149}$/.test(id)
export async function listModels(profile,signal){
 const result=await request(profile,'models',null,signal)
 const ids=[...new Set((Array.isArray(result?.data)?result.data:[]).map(row=>row?.id).filter(validModel))].slice(0,500)
 if(!ids.length)throw Error('未读到可用模型，请检查密钥权限和 /models 支持情况。')
 return ids
}
export async function apiReply(profile,options){
 const {agent,choice,prompt,signal,structured,progress,image,imagePaths,noChinese}=options
 if(image||imagePaths?.length)throw Error('当前外接服务仅支持文本，请切回本机 Codex 使用图片。')
 const enforceNoChinese=agent==='claude'||noChinese===true
 // Defense-in-depth Fail-Closed gate for Claude seat even when routed to an external API.
 if(enforceNoChinese)assertSafeForClaude(prompt)
 const model=choice?.model||profile.model
 if(!profile.models.includes(model))throw Error('模型不可用，请重新选择。')
 progress?.({kind:'launched'})
 const systemContent=enforceNoChinese
  ?'You are a technical collaborator inside AgentHub. Answer only your assigned role without calling tools. If JSON is required, strictly follow the requested JSON format.'
  :'你是工作台的一名协作者。只回答当前分工，不调用工具。若任务指定 JSON，严格按指定格式回复。'
 const messages=[{role:'system',content:systemContent},{role:'user',content:prompt}]
 const data=await request(profile,'chat/completions',{model,messages,stream:false},signal)
 const result=data?.choices?.[0]?.message?.content
 if(typeof result!=='string'||!result.trim())throw Error('模型服务没有返回有效文本。')
 const reply=parseAgentReply({result,structured,progress})
 return {...reply,...(enforceNoChinese?{claudeCleanSession:inspectClaudeInput(result).ok,relayVersion:CLAUDE_RELAY_VERSION}:{}),provider:'外接 API · '+new URL(profile.endpoint).host,model:validModel(data.model)?data.model:model,
   modelReported:validModel(data.model),input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens}
}
