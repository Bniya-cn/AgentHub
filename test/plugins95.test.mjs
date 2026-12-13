import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  ALLOWED_SKILLS,
  SKILL_CATEGORIES,
  DEFAULT_ROLE_FOCUS,
  IMAGE_PROVIDER_COMPARISON,
  listPluginStatus,
  resolveAutoPlugins,
  resolveWorkbenchTools
} from '../plugins.mjs'

const NEW_DOMAIN_SKILLS=[
  'codex-presentations',
  'codex-frontend-slides',
  'codex-product-discovery',
  'codex-product-strategy',
  'codex-requirements',
  'codex-brand-launch-video',
  'codex-product-launch-video',
  'codex-video-model-workflow',
  'codex-blender-art-engineer',
  'codex-blender-geometry-specialist',
  'codex-blender-lookdev-specialist',
  'codex-blender-modeler'
]

function makeSkillFixture(t){
  const root=mkdtempSync(join(tmpdir(),'hub-plugins95-'))
  const skills=join(root,'skills')
  const install=(name,body)=>{
    mkdirSync(join(skills,name),{recursive:true})
    writeFileSync(join(skills,name,'SKILL.md'),body)
  }
  install('codex-frontend-ui','---\ndescription: 前端视觉与交互规范\n---\nFRONTEND_UI_GUIDE_BODY\n')
  install('codex-page-testing','---\ndescription: 页面测试与回归\n---\nPAGE_TESTING_GUIDE_BODY\n')
  install('codex-debug','---\ndescription: 调试与报错排查\n---\nDEBUG_GUIDE_BODY\n')
  install('codex-presentations','---\ndescription: PPT 结构与演示文稿设计\n---\nPRESENTATIONS_GUIDE_BODY\n')
  install('codex-frontend-slides','---\ndescription: 网页交互演示幻灯片\n---\nFRONTEND_SLIDES_GUIDE_BODY\n')
  install('codex-product-discovery','---\ndescription: 产品体验探索\n---\nPRODUCT_DISCOVERY_GUIDE_BODY\n')
  install('codex-product-strategy','---\ndescription: 产品战略与策划\n---\nPRODUCT_STRATEGY_GUIDE_BODY\n')
  install('codex-requirements','---\ndescription: 需求拆解与规划\n---\nREQUIREMENTS_GUIDE_BODY\n')
  install('codex-brand-launch-video','---\ndescription: 品牌发布片策划\n---\nBRAND_VIDEO_GUIDE_BODY\n')
  install('codex-product-launch-video','---\ndescription: 产品宣传视频策划\n---\nPRODUCT_VIDEO_GUIDE_BODY\n')
  install('codex-video-model-workflow','---\ndescription: 视频模型分镜与工作流\n---\nVIDEO_WORKFLOW_GUIDE_BODY\n')
  install('codex-blender-art-engineer','---\ndescription: Blender 美术与工程流程\n---\nBLENDER_ART_GUIDE_BODY\n')
  install('codex-blender-geometry-specialist','---\ndescription: Blender 几何建模规范\n---\nBLENDER_GEO_GUIDE_BODY\n')
  install('codex-blender-lookdev-specialist','---\ndescription: Blender 材质灯光渲染\n---\nBLENDER_LOOKDEV_GUIDE_BODY\n')
  install('codex-blender-modeler','---\ndescription: Blender 模型构建\n---\nBLENDER_MODELER_GUIDE_BODY\n')
  // Non-whitelisted and symlinked skills must always be blocked.
  install('codex-unlisted-outbound','FORBIDDEN_UNLISTED_BODY\n')
  const outside=join(root,'outside-skill')
  mkdirSync(outside,{recursive:true})
  writeFileSync(join(outside,'SKILL.md'),'SYMLINK_FORBIDDEN_BODY\n')
  symlinkSync(outside,join(skills,'codex-code-review'),process.platform==='win32'?'junction':'dir')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return {root,skills}
}

test('分类白名单包含 PPT、产品、策划、宣传视频与 Blender 建模只读指南，并阻断未列白名单和符号链接',t=>{
  const {root,skills}=makeSkillFixture(t)
  for(const name of NEW_DOMAIN_SKILLS){
    assert.ok(ALLOWED_SKILLS.includes(name),'expected skill in ALLOWED_SKILLS: '+name)
  }
  assert.deepEqual(
    SKILL_CATEGORIES.map(c=>c.id),
    ['frontend','engineering','ppt','product','video','modeling']
  )

  const project={id:'p95',autoPlugins:true}
  const status=listPluginStatus(project,{root,skills,grokReady:false})
  for(const name of NEW_DOMAIN_SKILLS){
    assert.ok(status.availableSkills.includes(name),'expected installed skill in availableSkills: '+name)
    const detail=status.installedDetails.find(x=>x.name===name)
    assert.ok(detail,'expected detail for '+name)
    assert.equal(detail.readOnly,true)
    assert.ok(detail.category&&detail.categoryLabel)
  }
  assert.equal(status.availableSkills.includes('codex-unlisted-outbound'),false)
  assert.equal(status.availableSkills.includes('codex-code-review'),false)
  assert.equal(status.categories.find(c=>c.id==='ppt')?.count,2)
  assert.equal(status.categories.find(c=>c.id==='video')?.count,3)
  assert.equal(status.categories.find(c=>c.id==='modeling')?.count,4)

  // Verify user-preferred default team focus and honest image provider comparison.
  assert.match(DEFAULT_ROLE_FOCUS.codex,/统筹/)
  assert.match(DEFAULT_ROLE_FOCUS.antigravity,/文案.*视频|视频.*文案/)
  assert.match(DEFAULT_ROLE_FOCUS.claude,/简单.*测试|测试/)
  assert.match(DEFAULT_ROLE_FOCUS.cursor,/工程性能.*检索.*复核/)
  assert.ok(IMAGE_PROVIDER_COMPARISON.some(x=>x.id==='nano-banana-3'&&x.connected===false))
  assert.ok(IMAGE_PROVIDER_COMPARISON.some(x=>x.id==='gpt-2-6'))

  // Multi-select across PPT, Product, Promo Video, and Blender stays read-only with guard notes.
  const selected=['codex-presentations','codex-product-strategy','codex-product-launch-video','codex-blender-modeler']
  const manual=resolveAutoPlugins({
    project,text:'策划发布会物料并输出 3D 渲染方案',mode:'team',userMode:'vibe',
    manualRefs:[],pluginSelection:{mode:'manual',skills:selected},root,skills
  })
  assert.equal(manual.summary.mode,'manual')
  assert.deepEqual(manual.injectedRefs.map(r=>r.name),selected)
  const videoRef=manual.injectedRefs.find(r=>r.name==='codex-product-launch-video')
  assert.match(videoRef.body,/只读指南/)
  assert.match(videoRef.body,/不自动|不得自动/)
  const blenderRef=manual.injectedRefs.find(r=>r.name==='codex-blender-modeler')
  assert.match(blenderRef.body,/只读指南/)

  // Reject non-whitelisted, symlinked, and >6 skills.
  assert.throws(()=>resolveAutoPlugins({
    project,text:'测试',mode:'chat',manualRefs:[],
    pluginSelection:{mode:'manual',skills:['codex-unlisted-outbound']},root,skills
  }),/白名单/)
  assert.throws(()=>resolveAutoPlugins({
    project,text:'测试',mode:'chat',manualRefs:[],
    pluginSelection:{mode:'manual',skills:['codex-code-review']},root,skills
  }),/未安装|无法读取/)
  assert.throws(()=>resolveAutoPlugins({
    project,text:'测试',mode:'chat',manualRefs:[],
    pluginSelection:{mode:'manual',skills:NEW_DOMAIN_SKILLS.slice(0,7)},root,skills
  }),/最多同时选择 6 个/)

  // Workbench tool capabilities must never fake unintegrated image/paid-video generators as ready.
  const tools=resolveWorkbenchTools(project,{root,grokReady:false})
  const nanoTool=tools.find(x=>x.id==='image-nano-banana-3')
  const paidGuard=tools.find(x=>x.id==='paid-creative-guard')
  assert.ok(nanoTool&&nanoTool.status==='unavailable')
  assert.ok(paidGuard&&paidGuard.status==='restricted')
})

test('自动意图匹配覆盖 PPT、策略策划、宣传视频与 Blender 建模，同时保留旧意图与视觉点选兼容',t=>{
  const {root,skills}=makeSkillFixture(t)
  const project={id:'p95-auto',autoPlugins:true}

  const ppt=resolveAutoPlugins({project,text:'帮我梳理一份新品路演 PPT 幻灯片大纲',mode:'team',root,skills})
  assert.deepEqual(ppt.injectedRefs.map(r=>r.name),['codex-presentations'])

  const strategy=resolveAutoPlugins({project,text:'帮我写一份季度产品战略与活动策划案',mode:'team',root,skills})
  assert.deepEqual(strategy.injectedRefs.map(r=>r.name),['codex-product-strategy'])

  const video=resolveAutoPlugins({project,text:'规划一条 30 秒产品宣传视频和分镜脚本',mode:'team',root,skills})
  assert.deepEqual(video.injectedRefs.map(r=>r.name),['codex-product-launch-video'])

  const blender=resolveAutoPlugins({project,text:'给这个角色设计 Blender 3D 建模和 LookDev 材质灯光方案',mode:'team',root,skills})
  assert.deepEqual(blender.injectedRefs.map(r=>r.name),['codex-blender-art-engineer'])

  // Visual mode supports both automatic and manual read-only plugin resolution.
  const visAuto=resolveAutoPlugins({project,text:'把按钮改成深绿色圆角并加强交互反馈',mode:'visual',root,skills})
  assert.deepEqual(visAuto.injectedRefs.map(r=>r.name),['codex-frontend-ui'])
  const visManual=resolveAutoPlugins({
    project,text:'调整页面样式',mode:'visual',
    pluginSelection:{mode:'manual',skills:['codex-frontend-ui','codex-page-testing']},
    root,skills
  })
  assert.deepEqual(visManual.injectedRefs.map(r=>r.name),['codex-frontend-ui','codex-page-testing'])

  // Preserve 0.9.0 behavior: frontend prompt does not pull video, product discovery stays first, greeting injects nothing.
  const fe=resolveAutoPlugins({project,text:'调整页面标题的视觉样式，给按钮加上预览反馈',mode:'team',root,skills})
  assert.deepEqual(fe.injectedRefs.map(r=>r.name),['codex-frontend-ui'])
  const disc=resolveAutoPlugins({project,text:'从产品体验角度说说首页能改什么',mode:'team',root,skills})
  assert.deepEqual(disc.injectedRefs.map(r=>r.name),['codex-product-discovery'])
  const hi=resolveAutoPlugins({project,text:'你好',mode:'chat',root,skills})
  assert.equal(hi.injectedRefs.length,0)
})
