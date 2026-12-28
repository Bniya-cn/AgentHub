import {join,resolve,sep} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,lstatSync,statSync,realpathSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {folder,resolveSkillForAgent,skillSlug,SKILL_SLUG_ALIASES,defaultClaudeSkillsHome} from './refs.mjs'
import {discoverTests} from './autonomous.mjs'
import {inspectWorkspace} from './workspace.mjs'
import {inspectEgo} from './ego.mjs'

const defaultSkillsHome=join(homedir(),'.codex','skills')

// Categorized read-only local skill whitelist covering frontend, engineering, PPT, product/planning, promo video, and 3D modeling.
// Paid generation, external app automation, and outbound delivery remain strictly prohibited in plugin injection.
export const SKILL_CATEGORIES=Object.freeze([
  Object.freeze({
    id:'frontend',
    label:'前端与界面',
    skills:Object.freeze([
      'codex-frontend-ui',
      'codex-frontend-design',
      'codex-design-taste-frontend',
      'codex-ui-ux-pro-max',
      'codex-impeccable'
    ])
  }),
  Object.freeze({
    id:'engineering',
    label:'测试与工程',
    skills:Object.freeze([
      'codex-page-testing',
      'codex-test-strategy',
      'codex-debug',
      'codex-code-review'
    ])
  }),
  Object.freeze({
    id:'ppt',
    label:'PPT 演示',
    skills:Object.freeze([
      'codex-presentations',
      'codex-frontend-slides'
    ])
  }),
  Object.freeze({
    id:'product',
    label:'产品与策划',
    skills:Object.freeze([
      'codex-product-discovery',
      'codex-product-strategy',
      'codex-requirements',
      'codex-writing-zh',
      'codex-anti-ai-slop-zh'
    ])
  }),
  Object.freeze({
    id:'video',
    label:'宣传视频',
    skills:Object.freeze([
      'codex-brand-launch-video',
      'codex-product-launch-video',
      'codex-video-model-workflow'
    ])
  }),
  Object.freeze({
    id:'modeling',
    label:'3D 建模',
    skills:Object.freeze([
      'codex-blender-art-engineer',
      'codex-blender-geometry-specialist',
      'codex-blender-lookdev-specialist',
      'codex-blender-modeler'
    ])
  })
])

export const ALLOWED_SKILLS=Object.freeze(SKILL_CATEGORIES.flatMap(c=>c.skills))

// User-preferred default project role focus for team collaboration presets.
export const DEFAULT_ROLE_FOCUS=Object.freeze({
  codex:'统筹协调、方案把关与综合决策',
  antigravity:'文案生成、视频与图片分析',
  claude:'简单工作、快速整理与测试',
  cursor:'工程性能、资料检索与复核'
})

// Honest image-generation provider status for prompt/design comparison; unintegrated APIs are never faked as callable.
export const IMAGE_PROVIDER_COMPARISON=Object.freeze([
  Object.freeze({
    id:'nano-banana-3',
    label:'Nano Banana 3 方案',
    connected:false,
    note:'本机工作台未接入 Nano Banana 3 接口，仅可在群内对比提示词、风格与出图思路，不会自动或假装调用。'
  }),
  Object.freeze({
    id:'gpt-2-6',
    label:'GPT 2.6 / Codex 生图方案',
    connected:false,
    codexCli:true,
    note:'未直连独立 GPT 2.6 API；实际生图仅在手动点击「确认生图」后调用本机 Codex CLI 内置生图工具（模型能力以账号为准）。'
  })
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
  'codex-presentations':'PPT 演示与大纲',
  'codex-frontend-slides':'网页演示幻灯片',
  'codex-product-discovery':'产品体验探索',
  'codex-product-strategy':'产品战略与策划',
  'codex-requirements':'需求拆解规划',
  'codex-writing-zh':'中文产品与策划文案',
  'codex-anti-ai-slop-zh':'中文去套话表达',
  'codex-brand-launch-video':'品牌发布片策划',
  'codex-product-launch-video':'产品宣传视频策划',
  'codex-video-model-workflow':'视频生成分镜工作流',
  'codex-blender-art-engineer':'Blender 美术与流程',
  'codex-blender-geometry-specialist':'Blender 几何建模',
  'codex-blender-lookdev-specialist':'Blender 材质与灯光',
  'codex-blender-modeler':'Blender 模型构建'
}

const CATEGORY_GUARD_NOTES={
  ppt:'仅作 PPT 结构、版式与文案参考，不得自动付费生成或外发。',
  product:'仅作产品规划、策划与文案参考，不得自动外发。',
  video:'仅作宣传视频脚本、分镜与流程参考，不得自动触发付费视频/生图生成或外发。',
  modeling:'仅作 Blender 建模、拓扑与材质灯光方案参考，不得自动操控外部软件、付费渲染或外发。'
}

const CATEGORY_GUARD_NOTES_EN={
  ppt:'Reference only for slide structure, layout, and copy. Never trigger paid generation or outbound delivery automatically.',
  product:'Reference only for product planning, specs, and copy. Never trigger outbound delivery automatically.',
  video:'Reference only for promo video scripts, storyboards, and workflow. Never trigger paid video/image generation or outbound delivery automatically.',
  modeling:'Reference only for Blender modeling, topology, and lookdev. Never control external software, paid renders, or outbound delivery automatically.'
}

const SKILL_CATEGORY_MAP=new Map()
for(const cat of SKILL_CATEGORIES){
  for(const skillName of cat.skills){
    SKILL_CATEGORY_MAP.set(skillName,{id:cat.id,label:cat.label})
  }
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
    textRe:/页面标题|视觉样式|视觉设计|页面样式|页面布局|页面交互|调优面板|字号快捷|点选调优|点选预览|前端|样式|css|按钮|交互反馈|预览反馈|排版|配色|响应式|窄屏|组件|弹窗|卡片|侧栏|\bui\b|\bux\b/i,
    skills:['codex-frontend-ui','codex-frontend-design','codex-design-taste-frontend','codex-ui-ux-pro-max','codex-impeccable']
  },
  {
    id:'ppt',
    label:'PPT 演示',
    textRe:/\bppt\b|幻灯片|演示文稿|路演稿|汇报\s*slides?|slides?\s*(?:大纲|制作|设计|页面)|制作.{0,6}(?:演示|幻灯片)/i,
    skills:['codex-presentations','codex-frontend-slides']
  },
  {
    id:'video',
    label:'宣传视频策划',
    textRe:/宣传视频|宣传片|发布视频|发布片|品牌视频|分镜脚本|视频分镜|视频工作流|video\s*workflow|launch\s*video/i,
    skills:['codex-product-launch-video','codex-brand-launch-video','codex-video-model-workflow']
  },
  {
    id:'modeling',
    label:'3D 建模方案',
    textRe:/\bblender\b|3d\s*建模|三维建模|拓扑|材质灯光|\blookdev\b|贴图渲染|角色建模|场景建模|建模方案/i,
    skills:['codex-blender-art-engineer','codex-blender-modeler','codex-blender-geometry-specialist','codex-blender-lookdev-specialist']
  },
  {
    id:'strategy',
    label:'产品战略与策划',
    textRe:/产品战略|战略规划|策划案|活动策划|营销策划|商业规划|商业模式|定位策略|\bgtm\b/i,
    skills:['codex-product-strategy','codex-requirements','codex-product-discovery']
  },
  {
    id:'product',
    label:'产品体验与需求',
    textRe:/产品体验|产品角度|用户体验|首页能改什么|功能规划|需求分析|需求拆解|用户路径|产品方案|痛点|\bprd\b|能改什么|产品改进/i,
    skills:['codex-product-discovery','codex-requirements','codex-product-strategy']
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

function readWhitelistedSkillFrom(rootReal,canonicalName,dirName=canonicalName){
  const skillDir=resolve(rootReal,dirName)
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
  const cat=SKILL_CATEGORY_MAP.get(canonicalName)||{id:'frontend',label:'前端与界面'}
  const guardNote=CATEGORY_GUARD_NOTES[cat.id]||''
  return {
    name:canonicalName,
    resolvedName:dirName,
    label:SKILL_LABELS[canonicalName]||canonicalName,
    description:desc,
    category:cat.id,
    categoryLabel:cat.label,
    readOnly:true,
    guardNote,
    raw
  }
}

function readWhitelistedSkill(rootReal,name,claudeRootReal=null){
  if(!ALLOWED_SKILLS.includes(name))return null
  const primary=readWhitelistedSkillFrom(rootReal,name,name)
  if(primary)return primary
  if(claudeRootReal){
    const slug=skillSlug(name)
    const slugs=SKILL_SLUG_ALIASES[slug]||[slug]
    for(const s of slugs){
      const hit=readWhitelistedSkillFrom(claudeRootReal,name,'claude-'+s)
      if(hit)return hit
    }
  }
  return null
}

function resolveDefaultClaudeRoot(skillsDir){
  if(skillsDir!==defaultSkillsHome)return null
  if(!statSync(defaultClaudeSkillsHome,{throwIfNoEntry:false})?.isDirectory())return null
  try{return realpathSync(defaultClaudeSkillsHome)}catch{return null}
}

function scanWhitelistedSkills(skillsDir){
  if(!skillsDir||!statSync(skillsDir,{throwIfNoEntry:false})?.isDirectory())return []
  let rootReal
  try{rootReal=realpathSync(skillsDir)}catch{return []}
  const claudeRootReal=resolveDefaultClaudeRoot(skillsDir)
  const out=[]
  for(const name of ALLOWED_SKILLS){
    const item=readWhitelistedSkill(rootReal,name,claudeRootReal)
    if(item)out.push(item)
  }
  return out
}

function truncateSkill(raw,guardNote='',english=false,maxBytes=MAX_SKILL_BYTES){
  const suffix=guardNote?(english?'\n[Read-only guideline constraint: '+guardNote+']':'\n[只读指南约束：'+guardNote+']'):''
  const suffixBytes=Buffer.byteLength(suffix,'utf8')
  const limit=Math.max(256,Math.min(maxBytes,MAX_SKILL_BYTES)-suffixBytes)
  if(Buffer.byteLength(raw,'utf8')<=limit)return {body:raw+suffix,truncated:false}
  const notice=english?'\n...(auto plugin truncated to size limit)':'\n…（自动插件已按长度上限截断）'
  const maxBody=Math.max(128,limit-Buffer.byteLength(notice,'utf8'))
  let s=raw.slice(0,maxBody)
  while(Buffer.byteLength(s,'utf8')>maxBody)s=s.slice(0,-120)
  return {body:s+notice+suffix,truncated:true}
}

export function resolveAgentSkillRef(ref,{agent,official=false,skills=defaultSkillsHome,agentSkills=null,maxBytes=MAX_SKILL_BYTES}={}){
  if(!ref||ref.kind!=='skill')return ref
  const resolved=resolveSkillForAgent(ref,{agent,official,skills,agentSkills})
  const isPluginRef=Boolean(ref.auto||ref.source==='selected')
  if(!isPluginRef||(!resolved.reloaded&&Buffer.byteLength(resolved.body)<=maxBytes))return resolved
  const english=agent==='claude'&&official
  const catId=ref.category||SKILL_CATEGORY_MAP.get(ref.name)?.id||''
  const guardNote=(english?CATEGORY_GUARD_NOTES_EN[catId]:CATEGORY_GUARD_NOTES[catId])||''
  // Re-apply plugin size limit and language-matched read-only guard note on freshly loaded skill bodies.
  const {body,truncated}=truncateSkill(resolved.body,guardNote,english,maxBytes)
  return {...resolved,body,truncated}
}

// Use the same per-agent resolution for the user-visible plan and the actual prompt.
// A submitted preview may carry its already resolved guide bodies across the queue.
export function prepareTurnGuides(refs,injected,options,frozen=null){
  const mapped=[],skills=[],guides=[]
  let autoBytes=0,selectedBytes=0
  const resolveItem=item=>{
    if(item.kind!=='skill')return item
    const resolved=frozen?frozen[guides.length]:resolveAgentSkillRef(item,
      item.auto?{...options,maxBytes:MAX_AUTO_TOTAL_BYTES-autoBytes}:options)
    if(!resolved||resolved.kind!=='skill')throw Error('已核对的指南不可用，请重新预览。')
    // The host-specific guide can be much larger than the catalog counterpart.
    if(item.auto)autoBytes+=Buffer.byteLength(resolved.body)
    if(item.source==='selected')selectedBytes+=Buffer.byteLength(resolved.body)
    if(selectedBytes>MAX_MANUAL_TOTAL_BYTES)throw Error('当前成员的手选指南合计超过 24 KiB，请减少选择。')
    const resolvedName=resolved.reloaded?resolved.name:resolved.resolvedName||resolved.name
    if(resolvedName!==item.name)mapped.push(item.name+' -> '+resolvedName)
    skills.push({name:item.name,resolvedName,source:item.auto?'auto':item.source==='selected'?'selected':'manual',
      truncated:resolved.truncated===true,chars:resolved.body.length})
    guides.push(resolved)
    return resolved
  }
  const resolvedRefs=refs.map(resolveItem)
  if(resolvedRefs.some(r=>r.reloaded)&&resolvedRefs.reduce((size,r)=>size+(r.autoPath?0:Buffer.byteLength(r.body)),0)>98304){
    throw Error('当前成员的引用合计超过 96 KiB，请减少引用。')
  }
  const resolvedAuto=injected.map(resolveItem)
  if(frozen&&frozen.length!==guides.length)throw Error('已核对的指南数量发生变化，请重新预览。')
  return {resolvedRefs,resolvedAuto,mapped,skills,guides}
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
  tools.push(
    {
      id:'visual-preview',
      label:'静态页点选预览与验收',
      status:ego.ready?'ready':'missing',
      detail:ego.ready?'支持独立本机 origin 静态 HTML 点选预览，并通过 ego-browser 自动截图验收':'支持独立本机 origin 点选预览；自动页面验收需要本机 ego-browser'
    },
    {
      id:'ego-browser',
      label:'Ego 自动页面验收',
      status:ego.ready?'ready':'missing',
      detail:ego.ready?'已发现本机 ego-browser，可运行受控页面验收与截图采集':ego.reason
    },
    // Creative and domain skills remain read-only reference guides; paid generation and outbound dispatch are never auto-triggered.
    {
      id:'paid-creative-guard',
      label:'创意指南只读保护（PPT / 策划 / 视频 / 建模）',
      status:'restricted',
      detail:'PPT、产品策划、宣传视频与 Blender 建模插件仅提供只读工作指南，绝不自动发起付费视频/生图生成或外发'
    },
    {
      id:'image-codex-gpt26',
      label:'Codex 生图（可对照 GPT 2.6 方案）',
      status:'restricted',
      detail:'仅在手动点击「确认生图」后调用本机 Codex CLI 内置生图工具；未直连独立 GPT 2.6 接口，可先讨论方案'
    },
    {
      id:'image-nano-banana-3',
      label:'Nano Banana 3 生图方案',
      status:'unavailable',
      detail:'本机工作台未接入 Nano Banana 3 API，仅支持在群内对比提示词与方案，不能自动调用生成'
    },
    // External outbound plugins are never auto-enabled; show manual-only restriction clearly.
    {
      id:'external-grok',
      label:'Grok Bot 外部交接',
      status:'restricted',
      detail:grokReady?'已配置远端 Webhook，仅手动点击确认后发送，绝不自动启用':'未配置远端 Webhook，仅支持手动复制交接单'
    }
  )
  return tools
}

export function listPluginStatus(project,{root,skills=defaultSkillsHome,grokReady=false}={}){
  const installed=scanWhitelistedSkills(skills)
  return {
    enabled:project.autoPlugins!==false,
    availableSkills:installed.map(s=>s.name),
    installedDetails:installed.map(s=>({
      name:s.name,
      label:s.label,
      description:s.description,
      category:s.category,
      categoryLabel:s.categoryLabel,
      readOnly:true,
      guardNote:s.guardNote
    })),
    categories:SKILL_CATEGORIES.map(c=>({
      id:c.id,
      label:c.label,
      count:installed.filter(s=>s.category===c.id).length
    })),
    rolePreferences:DEFAULT_ROLE_FOCUS,
    imageComparison:IMAGE_PROVIDER_COMPARISON,
    tools:resolveWorkbenchTools(project,{root,grokReady})
  }
}

export function resolveAutoPlugins({project,text='',mode='chat',userMode='developer',manualRefs=[],pluginSelection=null,root,skills=defaultSkillsHome,grokReady=false,includeTools=true}){
  const tools=includeTools?resolveWorkbenchTools(project,{root,grokReady}):[]
  const manualList=Array.isArray(manualRefs)?manualRefs:[]
  const manualSkills=manualList.filter(r=>r?.kind==='skill')
  const manualNames=new Set(manualSkills.map(r=>r.name))
  for(const item of manualSkills){
    if(!/^(project|personal):/.test(item.name))continue
    const slug=skillSlug(item.name.split(':')[1]).toLowerCase()
    manualNames.add('codex-'+slug)
    manualNames.add('claude-'+slug)
  }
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
    const claudeRootReal=resolveDefaultClaudeRoot(skills)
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
      const item=readWhitelistedSkill(rootReal,name,claudeRootReal)
      if(!item)throw Error('本机未安装或无法读取所选插件：'+name)
      const {body,truncated}=truncateSkill(item.raw,item.guardNote)
      const bytes=Buffer.byteLength(body,'utf8')
      if(usedBytes+bytes>MAX_MANUAL_TOTAL_BYTES)throw Error('所选插件总内容超过 24 KiB 上限，请减少同时选中的插件数。')
      usedBytes+=bytes
      injectedRefs.push({
        kind:'skill',
        name,
        category:item.category,
        resolvedName:item.resolvedName,
        truncated,
        body,
        hash:createHash('sha256').update(body).digest('hex'),
        auto:false,
        source:'selected'
      })
      summarySkills.push({
        name,
        label:item.label,
        category:item.category,
        categoryLabel:item.categoryLabel,
        readOnly:true,
        reason:'手动多选插件（只读指南）',
        source:'selected',
        chars:body.length,
        truncated
      })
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
  const claudeRootReal=resolveDefaultClaudeRoot(skills)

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
      const item=readWhitelistedSkill(rootReal,name,claudeRootReal)
      if(!item)continue
      const {body,truncated}=truncateSkill(item.raw,item.guardNote)
      const bytes=Buffer.byteLength(body,'utf8')
      if(usedBytes+bytes>MAX_AUTO_TOTAL_BYTES)continue
      usedBytes+=bytes
      pickedNames.add(name)
      injectedRefs.push({
        kind:'skill',
        name,
        category:item.category,
        resolvedName:item.resolvedName,
        truncated,
        body,
        hash:createHash('sha256').update(body).digest('hex'),
        auto:true
      })
      summarySkills.push({
        name,
        label:item.label,
        category:item.category,
        categoryLabel:item.categoryLabel,
        readOnly:true,
        reason:'自动匹配：'+bucket.label,
        source:'auto',
        chars:body.length,
        truncated
      })
      break
    }
  }
  return {injectedRefs,summary:{enabled,mode:'auto',skills:summarySkills,tools}}
}
