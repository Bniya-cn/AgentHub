import {join,resolve,sep} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,lstatSync,statSync,realpathSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {folder} from './refs.mjs'
import {discoverTests} from './autonomous.mjs'
import {inspectWorkspace} from './workspace.mjs'
import {inspectEgo} from './ego.mjs'

const defaultSkillsHome=join(homedir(),'.codex','skills')
// Explicit finite whitelist of read-only private skills; video, marketing, external-outbound, and security-sensitive skills are excluded.
export const ALLOWED_SKILLS=Object.freeze([
  'codex-frontend-ui',
  'codex-frontend-design',
  'codex-design-taste-frontend',
  'codex-ui-ux-pro-max',
  'codex-impeccable',
  'codex-page-testing',
  'codex-test-strategy',
  'codex-debug',
  'codex-code-review',
  'codex-product-discovery',
  'codex-requirements',
  'codex-writing-zh',
  'codex-anti-ai-slop-zh'
])
const MAX_AUTO_SKILLS=2
const MAX_MANUAL_SKILLS=6
const MAX_SKILL_BYTES=8192
const MAX_AUTO_TOTAL_BYTES=12288
const MAX_MANUAL_TOTAL_BYTES=24576

const SKILL_LABELS={
  'codex-frontend-ui':'前端视觉与交互',
  'codex-frontend-design':'前端界面设计',
  'codex-design-taste-frontend':'前端视觉品位',
  'codex-ui-ux-pro-max':'UI/UX 体验规范',
  'codex-impeccable':'界面细节打磨',
  'codex-page-testing':'页面测试与验收',
  'codex-test-strategy':'测试策略与回归',
  'codex-debug':'调试与报错排查',
  'codex-code-review':'代码审查复核',
  'codex-product-discovery':'产品体验探索',
  'codex-requirements':'需求拆解规划',
  'codex-writing-zh':'中文产品表达',
  'codex-anti-ai-slop-zh':'中文去套话表达'
}

const GREETING_RE=/^(?:你好|您好|嗨|哈喽|在吗|早安|晚安|谢谢|感谢|多谢|好的|收到|明白|ok|hi|hello|hey|thanks|thx)[！!。.?？，,\s]*$/i

// Ordered intent buckets with explicit candidate skills; no fuzzy prefix or description-bleed matching.
const INTENT_BUCKETS=[
  {
    id:'debug',
    label:'调试与排错',
    textRe:/调试|排错|排查|定位.{0,4}问题|报错|崩溃|异常|故障|构建失败|编译失败|修复.{0,8}(?:报错|错误|失败|异常|构建|崩溃|bug)|debug|stack\s*trace|enoexec|err_[a-z_]+/i,
    skills:['codex-debug','codex-code-review']
  },
  {
    id:'testing',
    label:'页面测试与回归',
    textRe:/页面测试|回归测试|做一轮.{0,4}测试|测试和回归|测试与回归|测试策略|单测|单元测试|集成测试|验收测试|边界用例|测试用例|回归验证|vitest|node --test|\bqa\b|\be2e\b/i,
    skills:['codex-page-testing','codex-test-strategy']
  },
  {
    id:'frontend',
    label:'前端视觉与交互',
    textRe:/页面标题|视觉样式|视觉设计|页面样式|页面布局|页面交互|调优面板|字号快捷|点选调优|前端|样式|css|按钮|交互反馈|预览反馈|排版|配色|响应式|窄屏|组件|弹窗|卡片|侧栏|\bui\b|\bux\b/i,
    skills:['codex-frontend-ui','codex-frontend-design','codex-design-taste-frontend','codex-ui-ux-pro-max','codex-impeccable']
  },
  {
    id:'product',
    label:'产品体验与需求',
    textRe:/产品体验|产品角度|用户体验|首页能改什么|功能规划|需求分析|需求拆解|用户路径|产品方案|痛点|\bprd\b|能改什么|产品改进/i,
    skills:['codex-product-discovery','codex-requirements']
  },
  {
    id:'review',
    label:'代码审查',
    textRe:/代码审查|代码复核|code\s*review|评审代码|审查改动/i,
    skills:['codex-code-review','codex-debug']
  },
  {
    id:'writing',
    label:'中文文案与说明',
    textRe:/润色|文案|写说明|readme|发布说明|去套话|中文文档|改写文案/i,
    skills:['codex-writing-zh','codex-anti-ai-slop-zh']
  }
]

function readWhitelistedSkill(rootReal,name){
  if(!ALLOWED_SKILLS.includes(name))return null
  const skillDir=resolve(rootReal,name)
  if(!skillDir.startsWith(rootReal+sep))return null
  let dirSt
  try{dirSt=lstatSync(skillDir)}catch{return null}
  if(dirSt.isSymbolicLink()||!dirSt.isDirectory())return null
  const skillFile=resolve(skillDir,'SKILL.md')
  if(!skillFile.startsWith(skillDir+sep))return null
  let st,real
  try{st=lstatSync(skillFile);real=realpathSync(skillFile)}catch{return null}
  if(real!==skillFile||st.isSymbolicLink()||!st.isFile()||st.size===0||st.size>65536)return null
  let raw
  try{raw=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(skillFile))}catch{return null}
  if(!raw.trim()||raw.includes('\0'))return null
  const descMatch=raw.match(/^description:\s*(.+)$/m)
  const desc=(descMatch?descMatch[1].trim().replace(/^["']|["']$/g,''):'').slice(0,90)
  return {name,label:SKILL_LABELS[name]||name,description:desc,raw}
}

function scanWhitelistedSkills(skillsDir){
  if(!skillsDir||!statSync(skillsDir,{throwIfNoEntry:false})?.isDirectory())return []
  let rootReal
  try{rootReal=realpathSync(skillsDir)}catch{return []}
  const out=[]
  for(const name of ALLOWED_SKILLS){
    const item=readWhitelistedSkill(rootReal,name)
    if(item)out.push(item)
  }
  return out
}

function truncateSkill(raw){
  if(Buffer.byteLength(raw,'utf8')<=MAX_SKILL_BYTES)return {body:raw,truncated:false}
  let s=raw.slice(0,MAX_SKILL_BYTES)
  while(Buffer.byteLength(s,'utf8')>MAX_SKILL_BYTES-64)s=s.slice(0,-200)
  return {body:s+'\n…（自动插件已按长度上限截断）',truncated:true}
}

export function resolveWorkbenchTools(project,{root,grokReady=false}={}){
  const dir=root?folder(root,project.id):''
  const info=dir?inspectWorkspace(dir):null
  const nodeTests=dir?discoverTests(dir):[]
  const tools=[
    {id:'syntax-check',label:'语法与 JSON 检查',status:'ready',detail:'Node --check / JSON.parse'},
    {
      id:'node-test',
      label:'Node 隔离单测 (node --test)',
      status:'ready',
      detail:dir?(nodeTests.length?'已发现 '+nodeTests.length+' 个基准测试文件':'已就绪（当前目录未发现 *.test.[cm]js）'):'已就绪（绑定 Git 工程后可用）'
    }
  ]
  if(info&&(info.kind==='pnpm-workspace'||info.kind==='vitest-project')){
    tools.push(
      {
        id:'pnpm-vitest',
        label:'Vitest 工程测试',
        status:info.vitestReady?'ready':'missing',
        detail:info.vitestReady?'已发现 '+info.vitestFiles.length+' 个测试文件（受信任副本执行）':(info.issues[0]||'缺少 vitest 或 node_modules')
      },
      {
        id:'pnpm-typecheck',
        label:'TypeScript 类型检查',
        status:info.typecheckReady?'ready':info.scripts.typecheck?'missing':'unavailable',
        detail:info.typecheckReady?info.scripts.typecheck:info.scripts.typecheck?'缺少 pnpm 或 node_modules':'工程未配置 typecheck 脚本'
      },
      {
        id:'pnpm-build',
        label:'工作区构建检查',
        status:info.buildReady?'ready':info.scripts.build?'missing':'unavailable',
        detail:info.buildReady?info.scripts.build:info.scripts.build?'缺少 pnpm 或 node_modules':'工程未配置 build 脚本'
      },
      {
        id:'dev-preview',
        label:'本地 React / Vue 预览',
        status:info.previewReady?'ready':info.previews.length?'missing':'unavailable',
        detail:info.previewReady?'支持 '+info.previews.join(' / ')+'（先在副本构建，仅监听 127.0.0.1）':info.previews.length?'缺少 pnpm 或 node_modules':'工程未配置 dev:react / dev:vue'
      }
    )
  }
  const ego=inspectEgo()
  tools.push({
    id:'ego-browser',
    label:'Ego 自动页面验收',
    status:ego.ready?'ready':'missing',
    detail:ego.ready?'已发现本机 ego-browser，可运行固定受控页面验收与截图采集':ego.reason
  })
  // External outbound plugins are never auto-enabled; show manual-only restriction clearly.
  tools.push({
    id:'external-grok',
    label:'Grok Bot 外部交接',
    status:'restricted',
    detail:grokReady?'已配置远端 Webhook，仅手动点击确认后发送，绝不自动启用':'未配置远端 Webhook，仅支持手动复制交接单'
  })
  return tools
}

export function listPluginStatus(project,{root,skills=defaultSkillsHome,grokReady=false}={}){
  const installed=scanWhitelistedSkills(skills)
  return {
    enabled:project.autoPlugins!==false,
    availableSkills:installed.map(s=>s.name),
    installedDetails:installed.map(s=>({name:s.name,label:s.label,description:s.description})),
    tools:resolveWorkbenchTools(project,{root,grokReady})
  }
}

export function resolveAutoPlugins({project,text='',mode='chat',userMode='developer',manualRefs=[],pluginSelection=null,root,skills=defaultSkillsHome,grokReady=false}){
  const tools=resolveWorkbenchTools(project,{root,grokReady})
  const manualList=Array.isArray(manualRefs)?manualRefs:[]
  const manualSkills=manualList.filter(r=>r?.kind==='skill')
  const manualNames=new Set(manualSkills.map(r=>r.name))
  const summarySkills=manualSkills.map(r=>({name:r.name,reason:'手动引用（优先）',source:'manual',chars:(r.body||'').length,truncated:false}))
  const enabled=project.autoPlugins!==false
  const selMode=pluginSelection?.mode||'auto'
  if(!['auto','manual','none'].includes(selMode))throw Error('无效的插件选择模式。')
  if(mode==='image'||mode==='external'||selMode==='none'){
    return {injectedRefs:[],summary:{enabled,mode:selMode==='none'?'none':'auto',skills:summarySkills,tools}}
  }
  if(selMode==='manual'){
    const requested=Array.isArray(pluginSelection?.skills)?pluginSelection.skills:[]
    if(requested.length>MAX_MANUAL_SKILLS)throw Error('单条消息最多同时选择 '+MAX_MANUAL_SKILLS+' 个插件。')
    if(!requested.length){
      return {injectedRefs:[],summary:{enabled,mode:'manual',skills:summarySkills,tools}}
    }
    if(!skills||!statSync(skills,{throwIfNoEntry:false})?.isDirectory()){
      throw Error('本机未找到可读的插件目录（~/.codex/skills）。')
    }
    let rootReal
    try{rootReal=realpathSync(skills)}catch{throw Error('无法读取本机插件目录。')}
    const injectedRefs=[]
    const seen=new Set()
    let usedBytes=0
    for(const rawName of requested){
      if(typeof rawName!=='string'||!rawName.trim())throw Error('插件名称无效。')
      const name=rawName.trim()
      if(seen.has(name))continue
      seen.add(name)
      // Strict whitelist validation: never allow arbitrary or non-whitelisted skill paths.
      if(!ALLOWED_SKILLS.includes(name))throw Error('所选插件不在安全白名单中：'+name)
      // Deduplicate against skills already manually attached via / Skill references.
      if(manualNames.has(name))continue
      const item=readWhitelistedSkill(rootReal,name)
      if(!item)throw Error('本机未安装或无法读取所选插件：'+name)
      const {body,truncated}=truncateSkill(item.raw)
      const bytes=Buffer.byteLength(body,'utf8')
      if(usedBytes+bytes>MAX_MANUAL_TOTAL_BYTES)throw Error('所选插件总内容超过 24 KiB 上限，请减少同时选中的插件数。')
      usedBytes+=bytes
      injectedRefs.push({
        kind:'skill',
        name,
        body,
        hash:createHash('sha256').update(body).digest('hex'),
        auto:false,
        source:'selected'
      })
      summarySkills.push({name,label:item.label,reason:'手动多选插件',source:'selected',chars:body.length,truncated})
    }
    return {injectedRefs,summary:{enabled,mode:'manual',skills:summarySkills,tools}}
  }
  const cleanText=typeof text==='string'?text.trim():''
  if(!enabled||!cleanText||GREETING_RE.test(cleanText)){
    return {injectedRefs:[],summary:{enabled,mode:'auto',skills:summarySkills,tools}}
  }
  const matchedBuckets=INTENT_BUCKETS.filter(b=>b.textRe.test(cleanText))
  if(!matchedBuckets.length){
    return {injectedRefs:[],summary:{enabled,mode:'auto',skills:summarySkills,tools}}
  }
  if(!skills||!statSync(skills,{throwIfNoEntry:false})?.isDirectory()){
    return {injectedRefs:[],summary:{enabled,mode:'auto',skills:summarySkills,tools}}
  }
  let rootReal
  try{rootReal=realpathSync(skills)}catch{return {injectedRefs:[],summary:{enabled,mode:'auto',skills:summarySkills,tools}}}

  const slotsLeft=Math.max(0,Math.min(MAX_AUTO_SKILLS,6-manualList.length))
  const injectedRefs=[]
  const pickedNames=new Set(manualNames)
  let usedBytes=0

  // Pick at most one highest-priority installed skill per matched intent bucket (up to MAX_AUTO_SKILLS total).
  for(const bucket of matchedBuckets){
    if(injectedRefs.length>=slotsLeft)break
    // Manual skill choice for this intent takes priority and suppresses automatic duplicates in the same bucket.
    if(bucket.skills.some(name=>manualNames.has(name)))continue
    for(const name of bucket.skills){
      if(pickedNames.has(name))continue
      const item=readWhitelistedSkill(rootReal,name)
      if(!item)continue
      const {body,truncated}=truncateSkill(item.raw)
      const bytes=Buffer.byteLength(body,'utf8')
      if(usedBytes+bytes>MAX_AUTO_TOTAL_BYTES)continue
      usedBytes+=bytes
      pickedNames.add(name)
      injectedRefs.push({
        kind:'skill',
        name,
        body,
        hash:createHash('sha256').update(body).digest('hex'),
        auto:true
      })
      summarySkills.push({name,label:item.label,reason:'自动匹配：'+bucket.label,source:'auto',chars:body.length,truncated})
      break
    }
  }
  return {injectedRefs,summary:{enabled,mode:'auto',skills:summarySkills,tools}}
}
