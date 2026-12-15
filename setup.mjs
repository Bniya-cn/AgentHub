import {accessSync,constants,existsSync,readFileSync,statSync,mkdirSync} from 'node:fs'
import {basename,isAbsolute,join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline'
import {windows,executable,windowsCommand,stopProcess} from './platform.mjs'
import {apiEndpoint,listModels,apiReply,validModel} from './provider.mjs'
import {installCodex,installSupported} from './installer.mjs'
import {availability,modelChoices,runAgent} from './agents.mjs'
import {replaceFile} from './refs.mjs'

const binNames={codex:'codex',cursor:'cursor-agent',claude:'claude',antigravity:'agy'}
const agents=Object.keys(binNames)
const exec=promisify(execFile)
async function codexModels(path,signal){
 const spec=windows?windowsCommand(path,['app-server']):{file:path,args:['app-server']}
 const child=spawn(spec.file,spec.args,{windowsVerbatimArguments:spec.windowsVerbatimArguments,windowsHide:true,detached:!windows,stdio:['pipe','pipe','ignore']})
 const lines=createInterface({input:child.stdout})
 const send=obj=>child.stdin.write(JSON.stringify(obj)+'\n')
 child.stdin.on('error',()=>{})
 child.on('error',()=>lines.close())
 const stop=()=>stopProcess(child)
 signal.addEventListener('abort',stop,{once:true})
 const timer=setTimeout(stop,15000)
 try{
  send({id:1,method:'initialize',params:{clientInfo:{name:'agenthub',version:'1.3.0'}}})
  for await(const line of lines){
   if(!line.startsWith('{'))continue
   const msg=JSON.parse(line)
   if(msg.error)return []
   if(msg.id===1){
    send({method:'initialized'})
    send({id:2,method:'model/list',params:{limit:100,includeHidden:false}})
   }
   if(msg.id===2)return (msg.result?.data||[]).filter(m=>!m.hidden).map(m=>m.model||m.id)
  }
  return []
 }finally{
  clearTimeout(timer);signal.removeEventListener('abort',stop);lines.close();child.stdin.end();stop()
 }
}
const validPath=(path,agent)=>{
 if(typeof path!=='string'||!isAbsolute(path)||/[\x00-\x1f]/.test(path))return false
 const name=basename(path)
 if(windows?!['.exe','.cmd','.bat'].some(ext=>name.toLowerCase()===binNames[agent]+ext):name!==binNames[agent])return false
 try{accessSync(path,constants.X_OK);return statSync(path).isFile()}catch{return false}
}
async function run(path,args,signal){
 const cmd=windows?windowsCommand(path,args):{file:path,args}
 return exec(cmd.file,cmd.args,{windowsVerbatimArguments:cmd.windowsVerbatimArguments,windowsHide:true,signal,timeout:20000,maxBuffer:2**20})
}
export class Setup{
 routes=new Map()
 pending=new Map()
 jobs=new Map()
 liveModels={}
 login=new Map()
 control=new AbortController()
 constructor(root,{find=executable}={}){
  this.root=root;this.find=find
  mkdirSync(root,{recursive:true,mode:0o700})
  this.file=join(root,'setup.json')
  this.config=existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):{paths:{},finished:existsSync(join(root,'projects.sqlite'))}
  if(!existsSync(this.file))this.save()
 }
 save(){replaceFile(this.file,JSON.stringify(this.config))}
 close(){
  this.control.abort()
  for(const child of this.login.values())stopProcess(child)
  this.routes.clear();this.pending.clear()
 }
 resolve(agent){
  const path=this.config.paths[agent]
  return path?validPath(path,agent)?path:undefined:this.find(agent)
 }
 available(id){
  const active=this.routes.get(id)||{}
  return availability(a=>active[a]?'api':this.resolve(a),!!active.claude)
 }
 bindings(id){
  return Object.fromEntries(Object.entries(this.routes.get(id)||{}).map(([agent,r])=>[agent,r.ticket]))
 }
 choices(id){
  const active=this.routes.get(id)||{}
  return Object.fromEntries(agents.map(a=>[a,active[a]?.models||this.liveModels[a]||modelChoices[a]]))
 }
 selected(id){
  return Object.fromEntries(Object.entries(this.routes.get(id)||{}).map(([agent,r])=>[agent,{model:r.model}]))
 }
 snapshot(id,withLogin=false){
  const active=this.routes.get(id)||{}
  const configured=this.available(id)
  return {first:!this.config.finished,installSupported,agents:Object.fromEntries(agents.map(a=>{
   const path=this.resolve(a),r=active[a]
   return [a,{configured:configured[a],path:path||'',custom:!!this.config.paths[a],missing:!!this.config.paths[a]&&!path,command:binNames[a],
    live:!!this.liveModels[a],job:this.jobs.get(a)?.status==='login'&&!withLogin?{status:'login',message:'正在登录'}:this.jobs.get(a)||null,api:r?{host:new URL(r.endpoint).host,model:r.model}:null}]
  }))}
 }
 async invoke(options){
  const {agent,projectId,apiBinding}=options
  if(apiBinding){
   const route=this.routes.get(projectId)?.[agent]
   if(!route||apiBinding!==route.ticket)throw Error('外接服务已断开或切换，请重新连接后派发任务。')
   return apiReply(route,options)
  }
  const program=this.resolve(agent)
  if(!program)throw Error('未找到 '+binNames[agent]+'，请打开接入向导。')
  return runAgent({...options,program})
 }
 async refresh(agent){
  const path=this.resolve(agent)
  if(!path)throw Error('尚未找到该工具，请先安装或选择文件。')
  if(agent==='claude')return {models:modelChoices.claude,preset:true}
  let models=[]
  if(agent==='codex'){
   models=await codexModels(path,this.control.signal)
  }else if(agent==='cursor'||agent==='antigravity'){
   const {stdout}=await run(path,['models'],this.control.signal)
   models=stdout.split('\n').map(row=>agent==='cursor'?row.match(/^\s*[-*]\s+(\S+)/)?.[1]:row.includes('\t')?row.split('\t')[0]:null)
  }
  const ids=[...new Set(models.filter(m=>validModel(m)&&m!=='default'&&!/deepseek/i.test(m)))].slice(0,300)
  if(!ids.length)throw Error('未读取到模型列表，可先登录或使用预设型号。')
  this.liveModels[agent]=ids
  return {models:ids}
 }
 startLogin(agent){
  if(!['codex','cursor','antigravity'].includes(agent))throw Error('DeepSeek 请使用 API 密钥连接。')
  if(this.login.has(agent))throw Error('登录已经在进行。')
  const path=this.resolve(agent)
  if(!path)throw Error('请先选择或安装工具。')
  const args=agent==='antigravity'?['login']:['login','--device-auth']
  const spec=windows?windowsCommand(path,args):{file:path,args}
  const child=spawn(spec.file,spec.args,{windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,detached:!windows,stdio:['ignore','pipe','pipe']})
  this.login.set(agent,child)
  const job={status:'login',message:agent==='antigravity'?'请在浏览器中完成登录。':'正在申请设备授权…'}
  this.jobs.set(agent,job)
  let output=''
  const read=data=>{
   output=(output+data).replace(/\x1B\[[0-9;?]*[A-Za-z]/g,'').slice(-5000)
   const raw=output.match(/https:\/\/[a-z0-9.-]+\/[^\s<>"]+/i)?.[0]
   if(!raw)return
   let link
   try{link=new URL(raw)}catch{return}
   if(!['auth.openai.com','chatgpt.com','accounts.x.ai','grok.com','cursor.com','www.cursor.com','auth.cursor.com'].includes(link.hostname)||link.username||link.password)return
   job.url=link.href
   job.code=output.match(/\b[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b/)?.[0]||''
   job.message='请在官方页面完成授权，完成后会自动更新。'
  }
  child.stdout.on('data',read);child.stderr.on('data',read)
  const timer=setTimeout(()=>stopProcess(child),10*60*1000)
  const end=code=>{
   clearTimeout(timer)
   if(this.login.get(agent)!==child)return
   this.login.delete(agent)
   this.jobs.set(agent,code===0?{status:'done',message:'登录完成，请获取模型。'}:{status:'error',message:'未完成授权，请重试或改用 API。'})
  }
  child.on('error',()=>end(-1));child.on('close',end)
  return {started:true}
 }
 async command(id,body){
  const {op,agent}=body
  if(op==='status')return this.snapshot(id,true)
  if(op==='finish'){this.config.finished=true;this.save();return {ok:true}}
  if(body.confirm!==true)throw Error('请确认接入操作。')
  if(op==='connect'){
   this.pending.delete(id)
   const endpoint=apiEndpoint(body.endpoint)
   if(typeof body.token!=='string'||body.token.length>4096||/[\r\n]/.test(body.token))throw Error('请检查密钥。')
   const profile={endpoint,token:body.token.trim(),ticket:randomUUID()}
   profile.models=await listModels(profile,this.control.signal)
   this.pending.set(id,profile)
   return {ticket:profile.ticket,models:profile.models}
  }
  if(op==='bind'){
   const p=this.pending.get(id),selected=body.agents
   if(!p||p.ticket!==body.ticket||!p.models.includes(body.model))throw Error('请重新连接并选择有效的模型。')
   if(!Array.isArray(selected)||!selected.length||selected.some(a=>!agents.includes(a)))throw Error('请选择接入成员。')
   if(/deepseek/i.test(body.model+' '+new URL(p.endpoint).hostname)&&selected.some(a=>a!=='claude'))throw Error('DeepSeek 仅可绑定生产执行席。')
   const active=this.routes.get(id)||{}
   for(const a of selected)active[a]={...p,model:body.model,models:p.models.filter(m=>a==='claude'||!/deepseek/i.test(m))}
   this.routes.set(id,active)
   this.pending.delete(id)
   return {ok:true}
  }
  if(!agents.includes(agent))throw Error('未知成员。')
  if(op==='disconnect'){
   const active=this.routes.get(id)
   if(active)delete active[agent]
   return {ok:true}
  }
  if(op==='models'){
   const r=this.routes.get(id)?.[agent]
   if(!r)return this.refresh(agent)
   const ids=await listModels(r,this.control.signal)
   r.models=ids.filter(m=>agent==='claude'||!/deepseek/i.test(m))
   return {models:r.models}
  }
  if(op==='login')return this.startLogin(agent)
  if(op==='pick'){
   const program=windows?join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'):'/usr/bin/osascript'
   const args=windows?['-NoProfile','-STA','-Command','Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $picker=New-Object Windows.Forms.OpenFileDialog; $picker.Filter="Agent|*.exe;*.cmd;*.bat"; if ($picker.ShowDialog() -eq "OK"){[Console]::WriteLine($picker.FileName)}']:
    ['-e','POSIX path of (choose file with prompt "选择已安装的 Agent 命令行文件")']
   const {stdout}=await exec(program,args,{timeout:120000,windowsHide:true,signal:this.control.signal}).catch(()=>({stdout:''}))
   return {path:stdout.trim()}
  }
  if(op==='cancel'){
   const child=this.login.get(agent)
   if(child){this.login.delete(agent);stopProcess(child);this.jobs.delete(agent)}
   return {ok:true}
  }
  if(op==='install'&&agent==='codex'){
   if(this.jobs.get(agent)?.status==='installing'||this.login.has(agent))throw Error('已有任务在运行。')
   const job={status:'installing',message:'准备下载 Codex…'}
   this.jobs.set(agent,job)
   try{
    const signal=AbortSignal.any([this.control.signal,AbortSignal.timeout(600000)])
    const path=await installCodex(this.root,signal,message=>job.message=message)
    this.config.paths[agent]=path
    this.save()
    this.jobs.set(agent,{status:'done',message:'安装校验通过 · Codex 0.177.3'})
    return {ok:true}
   }catch{
    this.jobs.set(agent,{status:'error',message:'安装未完成。检查网络、剩余空间或退出占用中的 Codex 后重试。'})
    throw Error('未能安装已验证的 Codex，请重试或选择已有文件。')
   }
  }
  if(op==='path'){
   const path=body.path
   if(path===null)delete this.config.paths[agent]
   else{
    if(!validPath(path,agent))throw Error('请选择名称为 '+binNames[agent]+' 的可执行文件。')
    const result=await run(path,['--version'],this.control.signal)
    if(!/\d+\.\d+/.test(result.stdout+result.stderr))throw Error('未识别到版本，请检查所选文件。')
    this.config.paths[agent]=path
   }
   delete this.liveModels[agent]
   this.jobs.delete(agent)
   this.save()
   return {ok:true}
  }
  throw Error('不支持的接入操作。')
 }
}
