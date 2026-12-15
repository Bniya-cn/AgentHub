import {createServer} from 'node:http'
import {readFileSync,statSync,lstatSync,accessSync,realpathSync,mkdtempSync,rmSync,constants as fsConstants} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join,resolve,basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {catalog,readRef,folder} from './refs.mjs'
import {inspectWorkspace} from './workspace.mjs'
import {inspectEgo} from './ego.mjs'
import {Hub} from './hub.mjs'
import {Setup} from './setup.mjs'
import {availability,connections,readQuota,modelChoices,codexEfforts} from './agents.mjs'
import {executable} from './platform.mjs'

export const APP_VERSION='1.3.0'
const RELEASES_URL='https://github.com/Bniya-cn/AgentHub/releases'
const RELEASES_API='https://api.github.com/repos/Bniya-cn/AgentHub/releases/latest'

const ARTIFACT_KINDS=new Set(['pptx','product','plan','video','model','image'])
const ARTIFACT_AGENTS=new Set(['codex','claude','cursor','antigravity'])
const SAFE_ARTIFACT_ID_RE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const SAFE_MIME_RE=/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i
const SAFE_INLINE_MIMES=new Set([
  'image/png','image/jpeg','image/webp','image/gif','image/avif',
  'video/mp4','video/webm','audio/mpeg','audio/wav','audio/ogg',
  'text/plain','text/markdown','application/json','text/csv'
])

const assets=new Map([
  ['/',['index.html','text/html']],
  ['/app.js',['app.js','text/javascript']],
  ['/welcome.js',['welcome.js','text/javascript']],
  ['/diff.js',['diff.js','text/javascript']],
  ['/hub100.js',['hub100.js','text/javascript']],
  ['/style.css',['style.css','text/css']],
  ['/vct-embed.js',['vct-embed.js','text/javascript']],
  ['/vct-embed.css',['vct-embed.css','text/css']]
])

const WORKBENCH_CSP="default-src 'self'; frame-src http://127.0.0.1:* blob:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'"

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

export function validateArtifactId(raw){
  if(typeof raw!=='string'||!SAFE_ARTIFACT_ID_RE.test(raw)||raw.includes('..')){
    throw Error('成果编号无效')
  }
  return raw
}

export function validateArtifactFile(raw){
  if(typeof raw!=='string')throw Error('成果文件名无效')
  const s=raw.trim()
  if(!s||s.length>200||s.startsWith('/')||/[\x00-\x1f\\:?#]/.test(s)){
    throw Error('成果文件名无效')
  }
  const parts=s.split('/')
  if(!parts.length||parts.some(p=>!p||p==='.'||p==='..'||p.startsWith('.'))){
    throw Error('成果文件路径不安全')
  }
  return parts.join('/')
}

export function compareSemver(a,b){
  const parse=v=>{
    const m=String(v||'').trim().replace(/^v/i,'').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
    if(!m)return null
    return {
      nums:[Number(m[1]),Number(m[2]),Number(m[3])],
      pre:m[4]?m[4].split('.'):[]
    }
  }
  const pa=parse(a),pb=parse(b)
  if(!pa||!pb)return 0
  for(let i=0;i<3;i++){
    if(pa.nums[i]!==pb.nums[i])return pa.nums[i]>pb.nums[i]?1:-1
  }
  if(!pa.pre.length&&!pb.pre.length)return 0
  if(!pa.pre.length)return 1
  if(!pb.pre.length)return -1
  const len=Math.max(pa.pre.length,pb.pre.length)
  for(let i=0;i<len;i++){
    if(i>=pa.pre.length)return -1
    if(i>=pb.pre.length)return 1
    const xa=pa.pre[i],xb=pb.pre[i]
    if(xa===xb)continue
    const na=/^\d+$/.test(xa),nb=/^\d+$/.test(xb)
    if(na&&nb)return Number(xa)>Number(xb)?1:-1
    if(na!==nb)return na?-1:1
    return xa>xb?1:-1
  }
  return 0
}

function readJsonLimited(file,maxBytes=131072){
  try{
    const st=lstatSync(file,{throwIfNoEntry:false})
    if(!st||st.isSymbolicLink()||!st.isFile()||st.size>maxBytes)return null
    return JSON.parse(readFileSync(file,'utf8'))
  }catch{return null}
}

function hasAnyFile(dir,names){
  return names.some(name=>Boolean(lstatSync(join(dir,name),{throwIfNoEntry:false})?.isFile()))
}

// Read-only framework inspection for static, Vite (React/Vue/Svelte), and Next.js workspaces.
export function detectWorkspaceFramework(dir){
  const fallback={kind:'static',framework:'static',label:'静态 HTML',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:false,toolLabel:'独立静态预览服务'}
  if(!dir||typeof dir!=='string')return fallback
  if(!statSync(dir,{throwIfNoEntry:false})?.isDirectory())return fallback
  const pkg=readJsonLimited(join(dir,'package.json'))
  const deps={...(pkg?.dependencies||{}),...(pkg?.devDependencies||{})}
  const hasNext=Boolean(deps.next)||hasAnyFile(dir,['next.config.js','next.config.mjs','next.config.cjs','next.config.ts','next.config.mts'])
  if(hasNext){
    return {
      kind:'next',
      framework:'next',
      label:'Next.js',
      defaultEntry:'',
      autoEntry:true,
      needsTrustedTools:true,
      toolLabel:'Next.js 本地开发服务'
    }
  }
  const hasVite=Boolean(deps.vite)||hasAnyFile(dir,['vite.config.js','vite.config.mjs','vite.config.cjs','vite.config.ts','vite.config.mts'])
  if(hasVite){
    const hasSvelte=Boolean(deps.svelte||deps['@sveltejs/vite-plugin-svelte'])||hasAnyFile(dir,['svelte.config.js','svelte.config.mjs','svelte.config.ts'])
    if(hasSvelte){
      return {kind:'vite-svelte',framework:'vite-svelte',label:'Vite · Svelte',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Svelte) 本地开发服务'}
    }
    const hasVue=Boolean(deps.vue||deps['@vitejs/plugin-vue'])
    if(hasVue){
      return {kind:'vite-vue',framework:'vite-vue',label:'Vite · Vue',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Vue) 本地开发服务'}
    }
    const hasReact=Boolean(deps.react||deps['@vitejs/plugin-react']||deps['@vitejs/plugin-react-swc'])
    if(hasReact){
      return {kind:'vite-react',framework:'vite-react',label:'Vite · React',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (React) 本地开发服务'}
    }
    return {kind:'vite',framework:'vite',label:'Vite',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite 本地开发服务'}
  }
  return fallback
}

function sanitizeReleaseUrl(raw){
  if(typeof raw!=='string'||!raw.trim())return RELEASES_URL
  try{
    const parsed=new URL(raw.trim())
    if(parsed.protocol==='https:'&&parsed.hostname==='github.com'&&parsed.pathname.startsWith('/Bniya-cn/AgentHub/')){
      return parsed.href
    }
  }catch{}
  return RELEASES_URL
}

function sanitizeMime(raw){
  if(typeof raw!=='string')return 'application/octet-stream'
  const base=raw.split(';',1)[0].trim().toLowerCase()
  return SAFE_MIME_RE.test(base)?base:'application/octet-stream'
}

function contentDispositionHeader(fileName,inline){
  const base=basename(fileName).replace(/[\r\n"\\]/g,'_')||'artifact'
  const ascii=base.replace(/[^\x20-\x7e]/g,'_').replace(/[";\\]/g,'_')||'artifact'
  const encoded=encodeURIComponent(base)
  return `${inline?'inline':'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

function scrubMessage(err){
  const raw=String(err?.message||err||'执行失败').trim()
  return raw.replace(/(?:Bearer\s+|sk-)[\w.-]{10,}/gi,'[hidden]').slice(0,400)||'执行失败'
}

function collectDiagnostics({root,availabilityFn}){
  const avail=availabilityFn()||{}
  const nodeMajor=Number((process.versions.node||'0').split('.')[0])||0
  const nodeOk=nodeMajor>=22
  const nodeNote=nodeMajor>=26
    ?'Node.js '+process.version+'（完整支持受限权限隔离测试）'
    :nodeOk
    ?'Node.js '+process.version+'（可用；建议升级至 Node.js 26 以启用完整权限模型）'
    :'Node.js '+process.version+' 版本过低，请升级至 Node.js 22+（推荐 26）'

  let dataWritable=false
  try{
    accessSync(root,fsConstants.R_OK|fsConstants.W_OK)
    dataWritable=true
  }catch{}

  const gitBin=executable('git')||''
  const pnpmBin=executable('pnpm')||''
  const ego=inspectEgo()
  const memberDefs=[
    {id:'codex',label:'Codex',cmd:'codex'},
    {id:'claude',label:'Claude Code (DeepSeek)',cmd:'claude'},
    {id:'cursor',label:'Cursor (cursor-agent)',cmd:'cursor-agent'},
    {id:'antigravity',label:'Antigravity (agy)',cmd:'agy'}
  ]
  const memberMap={}
  let readyAgents=0
  for(const m of memberDefs){
    const ok=Boolean(avail[m.id])
    if(ok)readyAgents++
    const hint=ok?'':m.id==='claude'&&executable('claude')?'已找到 claude，请检查 DeepSeek 服务地址。':
      '未找到 '+m.cmd+'，请安装命令行工具或检查 PATH，重启工作台后重新检测。'
    memberMap[m.id]={ready:ok,label:m.label,cmd:m.cmd,connection:connections[m.id]||'',hint}
  }

  const items=[
    {
      id:'node',
      label:'Node.js 运行时',
      required:true,
      status:nodeMajor>=26?'ok':nodeOk?'warn':'missing',
      detail:nodeNote,
      hint:nodeMajor>=26?'':'macOS 可运行 brew install node；Windows 桌面版已内置 Node.js。'
    },
    {
      id:'data',
      label:'本机数据目录',
      required:true,
      status:dataWritable?'ok':'missing',
      detail:dataWritable?'目录可正常读写':'无法读写本机数据目录',
      hint:dataWritable?'':'请检查磁盘可用空间与目录权限。'
    },
    {
      id:'git',
      label:'Git 版本工具',
      required:true,
      status:gitBin?'ok':'missing',
      detail:gitBin?'已检测到本机 Git':'未检测到 git 命令，关联工程与本地分支提交不可用',
      hint:gitBin?'':'请安装 Git（macOS 可运行 xcode-select --install）。'
    },
    {
      id:'agents',
      label:'AI 成员 CLI（至少 1 位）',
      required:true,
      status:readyAgents>0?'ok':'missing',
      detail:readyAgents>0
        ?'发现 '+readyAgents+' / 4 位可测试成员。每次测试仅发送一条固定短消息，不附带项目内容，可能消耗少量额度。'
        :'未检测到已配置的成员 CLI，请至少安装并登录 1 位成员',
      hint:readyAgents>0
        ?''
        :'请先安装并登录任意一位 CLI（如 codex、agy、cursor-agent 或配置 DeepSeek 的 claude）。',
      members:memberMap
    },
    {
      id:'pnpm',
      label:'pnpm 工程工具（可选）',
      required:false,
      status:pnpmBin?'ok':'warn',
      detail:pnpmBin?'已检测到本机 pnpm':'未检测到 pnpm（仅影响 pnpm/Vitest/Vite/Next 工程检查与预览）',
      hint:pnpmBin?'':'开发前端框架或 Monorepo 工程时建议安装 pnpm。'
    },
    {
      id:'ego',
      label:'Ego 页面验收工具（可选）',
      required:false,
      status:ego.ready?'ok':'warn',
      detail:ego.ready?'已检测到本机 ego-browser，支持自动页面截图验收':ego.reason,
      hint:ego.ready?'':'使用点选预览自动截图验收时需安装 ego-browser。'
    }
  ]

  const requiredIssues=items.filter(x=>x.required&&x.status==='missing')
  const status=requiredIssues.length===0?'ready':'needs_attention'
  return {
    version:APP_VERSION,
    platform:process.platform,
    arch:process.arch,
    nodeVersion:process.version,
    checkedAt:Date.now(),
    status,
    missingCount:requiredIssues.length,
    agentCount:readyAgents,
    summary:status==='ready'
      ?'已找到 '+readyAgents+' 位成员的本机工具。是否能收到回复，请按成员测试。'
      :'检测到 '+requiredIssues.length+' 项核心依赖待配置，请按指引处理后再使用对应功能。',
    items
  }
}

async function defaultFetchLatestRelease(){
  const res=await fetch(RELEASES_API,{
    method:'GET',
    redirect:'error',
    signal:AbortSignal.timeout(8000),
    headers:{Accept:'application/vnd.github+json','User-Agent':'AgentHub/'+APP_VERSION}
  })
  if(!res.ok)throw Error('HTTP '+res.status)
  return await res.json()
}

export function createApp(options={}){
  const initialPort=options.port!==undefined?Number(options.port):Number(process.env.AGENTHUB_PORT||48739)
  const root=options.root||process.env.AGENTHUB_DATA||(process.platform==='win32'
    ?join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'AgentHub','Data')
    :join(homedir(),'Library','Application Support','AgentHub-M2'))
  const epoch=randomUUID()
  const webhook=options.webhook!==undefined?options.webhook:process.env.AGENTHUB_GROK_URL
  const key=options.key!==undefined?options.key:process.env.AGENTHUB_GROK_KEY
  const grokReady=options.grokReady!==undefined
    ?Boolean(options.grokReady)
    :Boolean(key&&webhook&&URL.canParse(webhook)&&new URL(webhook).protocol==='https:')
  const setup=options.setup||(options.hub?null:new Setup(root))
  const availabilityFn=options.availabilityFn||(setup?id=>setup.available(id):()=>availability())
  const checkUpdateFn=typeof options.checkUpdateFn==='function'?options.checkUpdateFn:defaultFetchLatestRelease
  const diagnosticsFn=typeof options.diagnosticsFn==='function'?options.diagnosticsFn:null

  let boundPort=initialPort
  let host='127.0.0.1:'+boundPort
  let origin='http://'+host
  let hub=options.hub||null
  let ownHub=!options.hub
  const probes=new Map()
  async function testConnection({id,agent,confirm}){
    if(confirm!==true||!Object.hasOwn(modelChoices,agent))throw Error('请选择要测试的成员。')
    hub.project(id)
    if(!availabilityFn(id)[agent])throw Error('成员未配置，请重新检测本机依赖。')
    if(probes.has(agent))throw Error('这位成员正在测试中。')
    const choice=hub.effectiveModels(id)[agent]
    const cwd=mkdtempSync(join(tmpdir(),'agenthub-connect-'))
    const controller=new AbortController()
    probes.set(agent,controller)
    const timer=setTimeout(()=>controller.abort(),60000)
    try{
      const reply=await hub.runner({agent,projectId:id,apiBinding:setup?.bindings(id)[agent],choice,cwd,signal:controller.signal,prompt:'连接测试。请只回复 AgentHub OK，不执行其他操作。'})
      if(!reply?.answer?.trim())throw Error('empty')
      return {status:'ok',model:reply.modelReported?reply.model:undefined}
    }catch(err){
      const msg=String(err?.message||'')
      const status=controller.signal.aborted?'timeout':
        /quota|usage limit|额度|配额/i.test(msg)?'quota':
        /未登录|not (signed|logged) in|login required|unauthenticated|unauthorized|invalid api key|\b401\b/i.test(msg)?'login':
        /model.*(not found|invalid|unavailable|not supported|access|exist)|unsupported model|invalid model|模型不可用/i.test(msg)?'model':
        /ENOTFOUND|ECONN|ETIMEDOUT|network|connect|fetch failed|timed out|超时|网络/i.test(msg)?'network':
        /429|rate limit/i.test(msg)?'busy':'failed'
      return {status}
    }finally{
      clearTimeout(timer)
      probes.delete(agent)
      hub.revision++
      rmSync(cwd,{recursive:true,force:true})
    }
  }

  // Optional 1.3.0 backend modules are loaded lazily so parallel sessions remain decoupled.
  let artifactsLoaded=options.artifactsMod!==undefined
  let artifactsMod=options.artifactsMod!==undefined?options.artifactsMod:null
  let frameworkLoaded=false
  let frameworkMod=null

  async function ensureArtifactsMod(){
    if(!artifactsLoaded){
      artifactsLoaded=true
      try{artifactsMod=await import('./artifacts.mjs')}
      catch{artifactsMod=null}
    }
    return artifactsMod
  }

  async function ensureFrameworkMod(){
    if(!frameworkLoaded){
      frameworkLoaded=true
      try{frameworkMod=await import('./framework.mjs')}
      catch{frameworkMod=null}
    }
    return frameworkMod
  }

  function resolveFrameworkInfo(dir,existing=null){
    const detected=detectWorkspaceFramework(dir)
    const mergeExt=(base,ext)=>{
      if(!ext||typeof ext!=='object')return base
      const merged={...base,...ext}
      const k=String(merged.kind||merged.framework||'static').toLowerCase()
      if(k==='next'||k==='nextjs'){
        merged.kind='next'
        merged.framework='next'
        if(ext.autoEntry===undefined)merged.autoEntry=true
        if(ext.defaultEntry===undefined)merged.defaultEntry=''
        if(ext.needsTrustedTools===undefined)merged.needsTrustedTools=true
      }else if(k!=='static'){
        if(ext.needsTrustedTools===undefined)merged.needsTrustedTools=true
        if(ext.defaultEntry===undefined)merged.defaultEntry='index.html'
      }
      return merged
    }
    if(frameworkMod){
      const fn=frameworkMod.detectFramework||frameworkMod.inspectFramework||frameworkMod.detectWorkspaceFramework
      if(typeof fn==='function'){
        try{
          const ext=fn(dir)
          if(ext&&typeof ext==='object')return mergeExt(detected,ext)
        }catch{}
      }
    }
    if(existing&&typeof existing==='object')return mergeExt(detected,existing)
    return detected
  }

  // Per-server in-memory artifact execution job tracker with abort and recovery metadata.
  let artifactRev=0
  const artifactJobs=new Map()
  const activeArtifactControllers=new Map()

  function publicJob(j){
    if(!j)return null
    const {controller,...pub}=j
    return pub
  }

  function jobsForProject(projectId){
    return [...artifactJobs.values()]
      .filter(j=>j.projectId===projectId)
      .sort((a,b)=>b.startedAt-a.startedAt)
      .slice(0,12)
      .map(publicJob)
  }

  function safeListArtifacts(projectId){
    if(!artifactsMod||typeof artifactsMod.listArtifacts!=='function')return []
    try{
      const raw=artifactsMod.listArtifacts(root,projectId)
      return Array.isArray(raw)?raw:[]
    }catch{
      return []
    }
  }

  async function startArtifactExecution(body){
    const id=body?.id
    hub.project(id)
    if(body?.confirm!==true)throw Error('请先点击「执行插件」确认后再生成成果。')
    const kind=typeof body.kind==='string'?body.kind.trim():''
    if(!ARTIFACT_KINDS.has(kind))throw Error('不支持的成果插件类型：'+(kind||'空'))
    const agent=typeof body.agent==='string'&&body.agent.trim()?body.agent.trim():'codex'
    if(!ARTIFACT_AGENTS.has(agent))throw Error('请选择有效的执行成员。')
    const prompt=typeof body.prompt==='string'?body.prompt.trim():''
    if(!prompt||prompt.length>4000||prompt.includes('\0'))throw Error('请输入 1 至 4000 字的插件主题或要求。')

    const reqKey=typeof body.key==='string'&&body.key.trim()&&body.key.length<=100?body.key.trim():''
    if(reqKey){
      const existing=[...artifactJobs.values()].find(j=>j.projectId===id&&j.key===reqKey)
      if(existing)return publicJob(existing)
    }

    const running=[...artifactJobs.values()].find(j=>j.projectId===id&&j.status==='running')
    if(running)throw Error('当前项目已有插件正在执行，请等待完成或先取消。')

    const models=hub.effectiveModels?.(id)
    const binding=setup?.bindings(id)[agent]
    const mod=await ensureArtifactsMod()
    if(!mod||typeof mod.executeArtifact!=='function'){
      throw Error('成果执行模块（artifacts.mjs）尚未就绪，暂无法执行插件。')
    }

    const jobId=randomUUID()
    const controller=new AbortController()
    const job={
      jobId,
      key:reqKey,
      projectId:id,
      kind,
      agent,
      prompt,
      status:'running',
      phase:'正在调用成员执行插件…',
      startedAt:Date.now(),
      endAt:null,
      error:'',
      artifact:null,
      controller
    }
    artifactJobs.set(jobId,job)
    activeArtifactControllers.set(jobId,controller)
    artifactRev++

    Promise.resolve()
      .then(()=>mod.executeArtifact({root,id,kind,prompt,agent,models,...(setup?{runner:o=>setup.invoke({...o,projectId:id,apiBinding:binding}),availabilityFn:()=>availabilityFn(id)}:{}),signal:controller.signal}))
      .then(result=>{
        if(job.status!=='running'||controller.signal.aborted)return
        if(!result||typeof result!=='object'||typeof result.id!=='string'){
          throw Error('插件执行完成但未返回有效的成果结构。')
        }
        job.status='done'
        job.phase='成果已生成'
        job.endAt=Date.now()
        job.artifact=result
        job.error=''
      })
      .catch(err=>{
        if(job.status!=='running')return
        if(controller.signal.aborted){
          job.status='cancelled'
          job.phase='已取消'
          job.error='已手动取消执行，可随时恢复参数重试。'
        }else{
          job.status='failed'
          job.phase='执行失败'
          job.error=scrubMessage(err)
        }
        job.endAt=Date.now()
      })
      .finally(()=>{
        activeArtifactControllers.delete(jobId)
        job.controller=null
        artifactRev++
        // Bound history size per server lifetime.
        if(artifactJobs.size>60){
          const finished=[...artifactJobs.values()].filter(j=>j.status!=='running').sort((a,b)=>a.startedAt-b.startedAt)
          for(const old of finished.slice(0,Math.max(0,artifactJobs.size-60)))artifactJobs.delete(old.jobId)
        }
      })

    return publicJob(job)
  }

  function cancelArtifactExecution(body){
    const id=body?.id
    hub.project(id)
    const jobId=typeof body?.jobId==='string'?body.jobId.trim():''
    const job=artifactJobs.get(jobId)
    if(!job||job.projectId!==id)throw Error('找不到要取消的插件任务。')
    if(job.status!=='running')return publicJob(job)
    job.status='cancelled'
    job.phase='已取消'
    job.error='已手动取消执行，可随时恢复参数重试。'
    job.endAt=Date.now()
    const ctrl=activeArtifactControllers.get(jobId)
    activeArtifactControllers.delete(jobId)
    job.controller=null
    ctrl?.abort()
    artifactRev++
    return publicJob(job)
  }

  async function runManualUpdateCheck(body){
    if(body?.confirm!==true)throw Error('升级检查仅支持手动确认触发。')
    const checkedAt=Date.now()
    try{
      const release=await checkUpdateFn()
      const rawTag=typeof release?.tag_name==='string'?release.tag_name.trim():''
      if(!/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rawTag)){
        throw Error('发布版本号格式无效')
      }
      const latestVersion=rawTag.replace(/^v/i,'')
      const hasUpdate=compareSemver(latestVersion,APP_VERSION)>0
      const releaseUrl=sanitizeReleaseUrl(release?.html_url)
      const notes=typeof release?.body==='string'?release.body.trim().slice(0,1200):''
      return {
        ok:true,
        manualOnly:true,
        currentVersion:APP_VERSION,
        latestVersion,
        hasUpdate,
        releaseUrl,
        publishedAt:typeof release?.published_at==='string'?release.published_at:'',
        notes,
        checkedAt
      }
    }catch{
      return {
        ok:false,
        manualOnly:true,
        currentVersion:APP_VERSION,
        latestVersion:'',
        hasUpdate:false,
        releaseUrl:RELEASES_URL,
        error:'无法连接 GitHub Releases（当前可能离线或网络受限），请稍后重试或手动访问发布页。',
        checkedAt
      }
    }
  }

  async function readJsonBody(req){
    const chunks=[];let length=0
    for await(const chunk of req){
      length+=chunk.length
      if(length>680000)throw Error('内容过长')
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  }

  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',WORKBENCH_CSP)
    res.setHeader('X-Content-Type-Options','nosniff')
    const json=data=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data))}
    try{
      if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin){
        res.writeHead(403);res.end();return
      }
      const url=new URL(req.url,origin)
      const asset=assets.get(url.pathname)
      if(asset&&req.method==='GET'){
        res.setHeader('Content-Type',asset[1]+'; charset=utf-8')
        return res.end(readFileSync(new URL('./public/'+asset[0],import.meta.url)))
      }
      if(url.pathname==='/health')return json({app:'AgentHub-M4',version:APP_VERSION,epoch})
      if(req.method==='GET'&&url.pathname==='/api/picture'&&req.headers['sec-fetch-site']==='same-origin'){
        const data=hub.artwork(url.searchParams.get('id'),url.searchParams.get('task'))
        res.writeHead(200,{'Content-Type':'image/png','Cross-Origin-Resource-Policy':'same-origin'})
        res.end(data);return
      }
      if(req.method==='GET'&&url.pathname==='/api/evidence'&&req.headers['sec-fetch-site']==='same-origin'){
        const data=hub.evidence(url.searchParams.get('id'),url.searchParams.get('task'),url.searchParams.get('file'))
        res.writeHead(200,{'Content-Type':'image/png','Cross-Origin-Resource-Policy':'same-origin'})
        res.end(data);return
      }
      if(req.method==='GET'&&url.pathname==='/api/artifacts/file'){
        const allowedRead=req.headers['x-agenthub']==='local'||req.headers['sec-fetch-site']==='same-origin'
        if(!allowedRead){res.writeHead(403);res.end();return}
        const id=url.searchParams.get('id')
        hub.project(id)
        const artifactId=validateArtifactId(url.searchParams.get('artifact'))
        const file=validateArtifactFile(url.searchParams.get('file'))
        const mod=await ensureArtifactsMod()
        if(!mod||typeof mod.readArtifact!=='function')throw Error('成果读取模块（artifacts.mjs）尚未就绪。')
        const out=await mod.readArtifact(root,id,artifactId,file)
        if(!out||!Buffer.isBuffer(out.data))throw Error('成果文件内容无效')
        const mime=sanitizeMime(out.mime)
        const forceDownload=url.searchParams.get('download')==='1'
        const inline=!forceDownload&&SAFE_INLINE_MIMES.has(mime)
        // Sandbox CSP + nosniff + attachment for active formats prevents script execution on the workbench origin.
        res.writeHead(200,{
          'Content-Type':mime,
          'Content-Length':out.data.length,
          'Content-Disposition':contentDispositionHeader(file,inline),
          'Content-Security-Policy':"default-src 'none'; sandbox",
          'Cross-Origin-Resource-Policy':'same-origin',
          'Referrer-Policy':'no-referrer',
          'X-Content-Type-Options':'nosniff',
          'Cache-Control':'no-store'
        })
        res.end(out.data);return
      }

      if(req.headers['x-agenthub']!=='local'){res.writeHead(403);res.end();return}

      if(req.method==='GET'&&url.pathname==='/api/diagnostics'){
        const diag=diagnosticsFn?await diagnosticsFn({root}):collectDiagnostics({root,availabilityFn:()=>availabilityFn(url.searchParams.get('id'))})
        return json(diag)
      }
      if(req.method==='GET'&&url.pathname==='/api/artifacts'){
        const id=url.searchParams.get('id')
        hub.project(id)
        const mod=await ensureArtifactsMod()
        return json({
          available:Boolean(mod&&typeof mod.listArtifacts==='function'),
          artifacts:safeListArtifacts(id),
          jobs:jobsForProject(id)
        })
      }
      if(req.method==='POST'&&url.pathname==='/api/artifacts/execute'&&req.headers['content-type']?.startsWith('application/json')){
        const body=await readJsonBody(req)
        const job=await startArtifactExecution(body)
        return json({ok:true,job})
      }
      if(req.method==='POST'&&url.pathname==='/api/artifacts/cancel'&&req.headers['content-type']?.startsWith('application/json')){
        const body=await readJsonBody(req)
        const job=cancelArtifactExecution(body)
        return json({ok:true,job})
      }
      if(req.method==='POST'&&url.pathname==='/api/update-check'&&req.headers['content-type']?.startsWith('application/json')){
        const body=await readJsonBody(req)
        return json(await runManualUpdateCheck(body))
      }

      if(req.method==='GET'&&['/api/catalog','/api/reference'].includes(url.pathname)){
        const p=hub.project(url.searchParams.get('id'))
        if(url.pathname==='/api/catalog'){
          await ensureFrameworkMod()
          const dir=folder(root,p.id)
          return json({
            ...catalog(p,{root}),
            workspaceInfo:dir?inspectWorkspace(dir):null,
            frameworkInfo:dir?resolveFrameworkInfo(dir):null,
            ego:inspectEgo()
          })
        }
        return json(readRef(p,url.searchParams.get('kind'),url.searchParams.get('name'),{root}))
      }
      if(url.pathname==='/api/state'&&req.method==='GET'){
        await ensureArtifactsMod()
        await ensureFrameworkMod()
        const board=join(root,'team-run.json')
        const stamp=statSync(board,{throwIfNoEntry:false})?.mtimeMs
        const rev=epoch+':'+hub.revision+':'+(stamp||0)+':'+artifactRev
        if(url.searchParams.get('rev')===rev)return json({same:true})
        const projects=hub.list(),id=url.searchParams.get('id')||projects[0].id
        let team
        if(stamp){
          try{
            const record=JSON.parse(readFileSync(board,'utf8'))
            if(Array.isArray(record.runs))team=record
          }catch{}
        }
        const project=hub.get(id)
        if(project.workspace&&!project.frameworkInfo){
          project.frameworkInfo=resolveFrameworkInfo(project.workspace,project.framework)
        }
        const diag=diagnosticsFn?await diagnosticsFn({root}):collectDiagnostics({root,availabilityFn:()=>availabilityFn(id)})
        return json({
          rev,
          version:APP_VERSION,
          projects,
          project,
          setup:setup?.snapshot(id),
          modelSettings:{choices:setup?.choices(id)||modelChoices,globalChoices:setup?.choices()||modelChoices,efforts:codexEfforts,global:hub.defaults?.get('global')||{},project:{...hub.defaults?.get(id),...setup?.selected(id)}},
          available:availabilityFn(id),
          connections,
          grokReady,
          ego:inspectEgo(),
          team,
          artifactsAvailable:Boolean(artifactsMod&&typeof artifactsMod.listArtifacts==='function'),
          artifacts:safeListArtifacts(id),
          artifactJobs:jobsForProject(id),
          diagnosticsSummary:{status:diag.status,missingCount:diag.missingCount,agentCount:diag.agentCount}
        })
      }
      if(req.method!=='POST'||url.pathname!=='/api/action'||!req.headers['content-type']?.startsWith('application/json')){
        res.writeHead(404);res.end();return
      }
      const body=await readJsonBody(req)
      const {action,id,task}=body
      if(action==='create')return json({id:hub.create(body.name,body.sample===true,body.code===true)})
      if(action==='setup'&&setup){
        hub.project(id)
        if(body.op==='choose'&&body.confirm===true){
          if(!Object.hasOwn(modelChoices,body.agent))throw Error('未知成员。')
          hub.setModels(id,'project',{...hub.defaults.get(id),[body.agent]:{model:body.model}})
          return json({ok:true})
        }
        if(body.op==='start'&&body.confirm===true){
          const {agents:selected,text,key}=body
          const avail=setup.available(id)
          if(!Array.isArray(selected)||![1,2].includes(selected.length)||new Set(selected).size!==selected.length||
             selected.some(a=>!Object.hasOwn(modelChoices,a)||!avail[a]||(selected.length===2&&a==='claude'))||
             typeof text!=='string'||!text.trim()||text.length>1000||typeof key!=='string'||!key||key.length>100)throw Error('请选择可用的成员和试用任务。')
          const name='第一次协作 · '+randomUUID().slice(0,6)
          const trial=hub.create(name)
          const routes=setup.routes.get(id)||{}
          const choices=hub.effectiveModels(id)
          setup.routes.set(trial,Object.fromEntries(selected.filter(a=>routes[a]).map(a=>[a,{...routes[a]}])))
          hub.setModels(trial,'project',Object.fromEntries(selected.filter(a=>!routes[a]&&choices[a]).map(a=>[a,choices[a]])))
          if(selected[0]!=='claude')hub.configure(trial,{lead:selected[0],strategy:'all',seats:selected.map(agent=>({agent,focus:''}))})
          hub.updateSettings(trial,{userMode:'vibe',autoPlugins:false})
          const task=hub.submit(trial,{key,mode:selected.length===2?'parallel':'chat',room:'group',text,lead:selected[0],peer:selected[1]},true)
          await setup.command(id,{op:'finish'})
          return json({id:trial,task})
        }
        try{return json(await setup.command(id,body))}finally{if(body.op!=='status')hub.revision++}
      }
      if(action==='send')return json({task:hub.submit(id,body)})
      if(action==='testConnection')return json(await testConnection(body))
      if(action==='workspace')hub.link(id,body.dir)
      else if(action==='projectSettings')hub.updateSettings(id,{userMode:body.userMode,autoPlugins:body.autoPlugins})
      else if(action==='modelSettings')hub.setModels(id,body.scope,body.models)
      else if(action==='workspaceCheck')return json({result:await hub.workspaceCheck(id,{kind:body.kind,confirm:body.confirm===true})})
      else if(action==='startPreview')return json({preview:await hub.startPreview(id,{target:body.target,task:body.task||null,confirm:body.confirm===true})})
      else if(action==='stopPreview')return json({preview:hub.stopPreview(id)})
      else if(action==='visualStart')return json({preview:await hub.visualStart(id,{entry:body.entry,task:body.task||null,confirm:body.confirm===true})})
      else if(action==='visualStop')return json({preview:hub.visualStop(id)})
      else if(action==='undoEngineering'||action==='undoAutonomous'||action==='undoVisual')hub.undo(id,task)
      else if(action==='publishBranch'){
        if(body.confirm!==true)throw Error('请先显式确认新建本地分支并提交已审批成果。')
        if(typeof task!=='string'||!task.trim())throw Error('请选择有效的已审批任务。')
        const branch=typeof body.branch==='string'?body.branch:''
        if(!validateBranchName(branch))throw Error('本地分支名无效，仅允许字母、数字及 . _ / -，且不可包含 .. 或 .lock。')
        if(typeof hub.publishBranch!=='function')throw Error('当前后端版本暂不支持本地分支提交（publishBranch）。')
        const result=await hub.publishBranch(id,task,branch)
        return json({ok:true,result})
      }
      else if(action==='rollbackBranch'){
        if(body.confirm!==true)throw Error('请先显式确认回退该本地分支。')
        if(typeof task!=='string'||!task.trim())throw Error('请选择有效的已提交任务。')
        if(typeof hub.rollbackBranch!=='function')throw Error('当前后端版本暂不支持本地分支回退（rollbackBranch）。')
        const result=await hub.rollbackBranch(id,task)
        return json({ok:true,result})
      }
      else if(action==='executeArtifact')return json({ok:true,job:await startArtifactExecution(body)})
      else if(action==='cancelArtifact')return json({ok:true,job:cancelArtifactExecution(body)})
      else if(action==='checkUpdate')return json(await runManualUpdateCheck(body))
      else if(action==='teamSettings')hub.configure(id,body.teamConfig)
      else if(action==='steer')hub.steer(id,task,body.run,body.text)
      else if(action==='answerQuestion')return json({ok:true,answer:hub.answerQuestion(id,task,body.questionId,body.answer)})
      else if(action==='stop')hub.stop(id,task)
      else if(action==='decide')hub.decide(id,task,body.decision)
      else if(action==='restore')hub.restore(id,body.source,body.version)
      else if(action==='dispatch'){
        if(!grokReady)throw Error('本机未配置 Grok Bot Routine')
        await hub.dispatch(id,task,async payload=>{
          const response=await fetch(webhook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(payload)})
          response.body?.cancel().catch(()=>{})
          return response.status
        })
      }
      else if(action==='receive')hub.receive(id,task,body.answer)
      else if(action==='publish')hub.publish(id,body.content,body.version)
      else throw Error('请求无效')
      json({ok:true})
    }catch(e){res.statusCode=400;json({error:e.code?'无法读取或保存，请检查本机目录和可用空间。':e.message})}
  })

  function listen(){
    return new Promise((resolveListen,rejectListen)=>{
      server.once('error',rejectListen)
      server.listen(initialPort,'127.0.0.1',()=>{
        server.removeListener('error',rejectListen)
        const addr=server.address()
        if(addr&&typeof addr==='object'){
          boundPort=addr.port
          host='127.0.0.1:'+boundPort
          origin='http://'+host
        }
        if(!hub){
          hub=new Hub(root,o=>setup.invoke(o),{grokReady,availability:availabilityFn,setup})
          ownHub=true
          if(!options.setup)readQuota(()=>hub.revision++)
        }
        resolveListen(origin)
      })
    })
  }

  function close(){
    setup?.close()
    for(const controller of probes.values())controller.abort()
    for(const ctrl of activeArtifactControllers.values()){
      try{ctrl.abort()}catch{}
    }
    activeArtifactControllers.clear()
    try{server.closeAllConnections?.()}catch{}
    server.close()
    if(ownHub)hub?.close()
  }

  return {
    server,
    listen,
    close,
    get port(){return boundPort},
    get origin(){return origin},
    get hub(){return hub}
  }
}

function isEntrypoint(){
  if(!process.argv[1])return false
  try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))}
  catch{return resolve(process.argv[1])===fileURLToPath(import.meta.url)}
}

if(isEntrypoint()){
  const instance=createApp()
  instance.server.on('error',e=>{console.error(e.code);process.exit(1)})
  instance.listen().then(url=>console.log(url)).catch(e=>{console.error(e.code||e.message);process.exit(1)})
  function stop(){
    instance.close()
    process.exit(0)
  }
  if(process.env.AGENTHUB_DESKTOP==='win32'){
    process.stdin.on('end',stop)
    process.stdin.resume()
  }
  process.on('SIGTERM',stop)
  process.on('SIGINT',stop)
}
