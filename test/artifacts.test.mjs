import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync,symlinkSync,linkSync,readdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {executable} from '../platform.mjs'
import {readZip} from '../artifact-zip.mjs'
import {
  ARTIFACT_KINDS,
  inspectArtifactCapabilities,
  listArtifacts,
  executeArtifact,
  readArtifact
} from '../artifacts.mjs'

function makeFixture(t){
  const base=mkdtempSync(join(tmpdir(),'hub-artifacts-'))
  const root=join(base,'data')
  const outsideFile=join(base,'outside-secret.txt')
  mkdirSync(root,{recursive:true})
  writeFileSync(outsideFile,'TOP_SECRET_OUTSIDE_DATA')
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  return {base,root,outsideFile}
}

// Build a deterministic minimal MP4 buffer with valid ISO BMFF ftyp header for mocked ffmpeg tests.
function makeFakeMp4Buffer(){
  const header=Buffer.from([
    0x00,0x00,0x00,0x18,
    0x66,0x74,0x79,0x70, // 'ftyp'
    0x69,0x73,0x6f,0x6d, // 'isom'
    0x00,0x00,0x02,0x00,
    0x69,0x73,0x6f,0x6d,
    0x6d,0x70,0x34,0x31
  ])
  const mdat=Buffer.alloc(2048,0x41)
  mdat.writeUInt32BE(mdat.length,0)
  mdat.write('mdat',4,'ascii')
  return Buffer.concat([header,mdat])
}

// Validate that an SVG document contains no scripts, event handlers, foreignObject, or javascript URLs.
function assertSafeSvg(svgText){
  assert.match(svgText,/<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/i)
  assert.doesNotMatch(svgText,/<script\b/i)
  assert.doesNotMatch(svgText,/<foreignObject\b/i)
  assert.doesNotMatch(svgText,/\bon[a-z]+\s*=/i)
  assert.doesNotMatch(svgText,/javascript:/i)
}

// Validate Wavefront OBJ geometry structure and ensure all face indices stay strictly in range.
function assertValidObj(objText){
  const lines=objText.split(/\r?\n/)
  let vCount=0,vtCount=0,vnCount=0,fCount=0,oCount=0
  const faces=[]
  for(const raw of lines){
    const line=raw.trim()
    if(!line||line.startsWith('#')||line.startsWith('mtllib ')||line.startsWith('usemtl '))continue
    if(line.startsWith('o ')){
      oCount++
      assert.match(line.slice(2),/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
    }else if(line.startsWith('v ')){
      const nums=line.slice(2).trim().split(/\s+/).map(Number)
      assert.equal(nums.length,3,'vertex must have 3 coordinates')
      for(const n of nums)assert.ok(Number.isFinite(n),'vertex coordinate must be finite')
      vCount++
    }else if(line.startsWith('vt ')){
      const nums=line.slice(3).trim().split(/\s+/).map(Number)
      assert.equal(nums.length,2,'uv must have 2 coordinates')
      for(const n of nums)assert.ok(Number.isFinite(n))
      vtCount++
    }else if(line.startsWith('vn ')){
      const nums=line.slice(3).trim().split(/\s+/).map(Number)
      assert.equal(nums.length,3,'normal must have 3 components')
      for(const n of nums)assert.ok(Number.isFinite(n))
      vnCount++
    }else if(line.startsWith('f ')){
      fCount++
      faces.push(line.slice(2).trim().split(/\s+/))
    }
  }
  assert.ok(oCount>=1,'expected at least one named object')
  assert.ok(vCount>=8,'expected at least 8 vertices')
  assert.ok(vtCount>=4,'expected texture coordinates')
  assert.ok(vnCount>=6,'expected vertex normals')
  assert.ok(fCount>=12,'expected at least 12 triangle faces')
  for(const verts of faces){
    assert.ok(verts.length>=3,'face must have at least 3 vertices')
    for(const token of verts){
      const [vi,ti,ni]=token.split('/').map(Number)
      assert.ok(Number.isInteger(vi)&&vi>=1&&vi<=vCount,'vertex index out of range: '+token)
      assert.ok(Number.isInteger(ti)&&ti>=1&&ti<=vtCount,'uv index out of range: '+token)
      assert.ok(Number.isInteger(ni)&&ni>=1&&ni<=vnCount,'normal index out of range: '+token)
    }
  }
  return {oCount,vCount,vtCount,vnCount,fCount}
}

test('契约与空态：listArtifacts 同步返回数组，校验非法 kind/prompt/agent/id 且不泄漏路径',async t=>{
  const {root}=makeFixture(t)
  assert.deepEqual([...ARTIFACT_KINDS],['pptx','product','plan','video','model','image'])

  // Fresh project with no artifacts directory returns an empty array synchronously.
  const initial=listArtifacts(root,'proj-empty')
  assert.ok(Array.isArray(initial))
  assert.equal(initial.length,0)

  // Inspect local capabilities without leaking absolute paths.
  const caps=inspectArtifactCapabilities({resolveBin:()=>''})
  assert.equal(caps.pptx.status,'ready')
  assert.equal(caps.product.status,'ready')
  assert.equal(caps.plan.status,'ready')
  assert.equal(caps.model.status,'ready')
  assert.equal(caps.image.status,'ready')
  assert.equal(caps.video.status,'missing')
  assert.equal(JSON.stringify(caps).includes(root),false)
  assert.equal(/\/Users\/|\/opt\/|C:\\/i.test(JSON.stringify(caps)),false)

  // Invalid inputs are rejected cleanly with Chinese errors and no root path leakage.
  const dummyRunner=async()=>({answer:'ok',data:{answer:'ok'}})
  await assert.rejects(
    ()=>executeArtifact({root,id:'proj-1',kind:'exe',prompt:'hello',agent:'codex',runner:dummyRunner}),
    err=>/不支持|类型/.test(err.message)&&!err.message.includes(root)
  )
  await assert.rejects(
    ()=>executeArtifact({root,id:'proj-1',kind:'pptx',prompt:'   ',agent:'codex',runner:dummyRunner}),
    err=>/主题|要求|字符/.test(err.message)&&!err.message.includes(root)
  )
  await assert.rejects(
    ()=>executeArtifact({root,id:'proj-1',kind:'pptx',prompt:'路演',agent:'unknown-bot',runner:dummyRunner}),
    err=>/成员/.test(err.message)&&!err.message.includes(root)
  )
  await assert.rejects(
    ()=>executeArtifact({root,id:'../escape',kind:'pptx',prompt:'路演',agent:'codex',runner:dummyRunner}),
    err=>/项目/.test(err.message)&&!err.message.includes(root)
  )
  assert.throws(()=>listArtifacts(root,'../escape'),err=>/项目/.test(err.message)&&!err.message.includes(root))
})

test('PPTX 生成器：复用 runAgent 结构化内容真实导出可编辑多页 OOXML PPTX 与预览',async t=>{
  const {root}=makeFixture(t)
  const calls=[]
  const runner=async opts=>{
    calls.push(opts)
    return {
      answer:'已为星云协同桌面版规划 5 页发布路演幻灯片。',
      data:{
        answer:'已为星云协同桌面版规划 5 页发布路演幻灯片。',
        title:'星云协同 2.0 <发布路演> & 架构',
        subtitle:'多端离线优先的研发协作空间',
        theme:'indigo-night',
        slides:[
          {
            layout:'cover',
            eyebrow:'2026 年度发布',
            title:'星云协同 2.0 架构演进',
            subtitle:'本地优先、安全隔离与多 Agent 协同',
            bullets:['零云端锁定的本地知识库','确定性插件产出流水线']
          },
          {
            layout:'content',
            eyebrow:'核心痛点',
            title:'传统研发协作的三大断点',
            bullets:['讨论结论与真实交付物长期割裂','外部工具链分散导致版本难以追溯','生成内容不可二次编辑与审计'],
            metrics:[{label:'交付提速',value:'3.4x'},{label:'版本可追溯',value:'100%'}],
            notes:'强调本地确定性生成器与真实文件导出。'
          },
          {
            layout:'content',
            eyebrow:'产品方案',
            title:'结构化思考 + 本地确定性导出',
            bullets:['模型仅产出安全 JSON 结构','本机原生封装可编辑 PPTX 与 OBJ','每次导出自动保留不可变历史版本'],
            metrics:[{label:'新增依赖',value:'0'},{label:'付费接口',value:'0'}]
          },
          {
            layout:'closing',
            eyebrow:'下一步行动',
            title:'立即开启 1.0 真实交付体验',
            bullets:['在项目群一键生成可编辑幻灯片','审阅预览图并按版本归档回溯']
          }
        ]
      }
    }
  }

  const art=await executeArtifact({
    root,
    id:'proj-pptx',
    kind:'pptx',
    prompt:'为星云协同 2.0 做一份产品发布路演 PPT',
    models:{antigravity:{model:'gemini-4-neon-medium'}},
    agent:'antigravity',
    signal:new AbortController().signal,
    runner,
    availabilityFn:()=>({antigravity:true,codex:true,claude:true,cursor:true})
  })

  // Verify runAgent invocation stays strictly structured JSON, non-engineering, isolated cwd.
  assert.equal(calls.length,1)
  assert.equal(calls[0].agent,'antigravity')
  assert.equal(calls[0].choice.model,'gemini-4-neon-medium')
  assert.equal(calls[0].structured,'json')
  assert.equal(calls[0].engineering,false)
  assert.equal(calls[0].image,false)
  assert.ok(calls[0].prompt.includes('星云协同 2.0'))
  assert.ok(calls[0].cwd.startsWith(realpathSync(root)))

  // Verify returned artifact schema and no leaked paths.
  assert.equal(art.kind,'pptx')
  assert.ok(art.name.includes('星云协同'))
  assert.equal(typeof art.id,'string')
  assert.equal(typeof art.createdAt,'number')
  assert.equal(typeof art.summary,'string')
  assert.equal(art.summary.includes(root),false)
  assert.ok(art.files.some(f=>f.name==='deck.pptx'&&f.mime==='application/vnd.openxmlformats-officedocument.presentationml.presentation'&&f.size>1000))
  assert.ok(art.files.some(f=>f.name==='preview.svg'&&f.mime==='image/svg+xml'&&f.size>200))
  assert.ok(art.files.some(f=>f.name==='slides.md'&&f.mime==='text/markdown; charset=utf-8'&&f.size>100))

  // Decompress and verify genuine multi-slide OOXML PPTX internals.
  const pptxRes=readArtifact(root,'proj-pptx',art.id,'deck.pptx')
  assert.equal(pptxRes.mime,'application/vnd.openxmlformats-officedocument.presentationml.presentation')
  assert.equal(pptxRes.data.subarray(0,4).toString('hex'),'504b0304','PPTX must be a valid ZIP archive')
  const entries=readZip(pptxRes.data)
  assert.ok(entries.has('[Content_Types].xml'))
  assert.ok(entries.has('_rels/.rels'))
  assert.ok(entries.has('ppt/presentation.xml'))
  assert.ok(entries.has('ppt/_rels/presentation.xml.rels'))
  assert.ok(entries.has('ppt/slideMasters/slideMaster1.xml'))
  assert.ok(entries.has('ppt/slideLayouts/slideLayout1.xml'))
  assert.ok(entries.has('ppt/theme/theme1.xml'))

  const slideKeys=[...entries.keys()].filter(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).sort()
  assert.ok(slideKeys.length>=4,'expected multi-slide deck with at least 4 slides')
  const slide1Xml=entries.get('ppt/slides/slide1.xml').toString('utf8')
  const slide2Xml=entries.get('ppt/slides/slide2.xml').toString('utf8')
  assert.ok(slide1Xml.includes('<p:sp>')&&slide1Xml.includes('<a:t>'),'slide 1 must contain editable DrawingML text runs')
  assert.ok(slide1Xml.includes('星云协同 2.0'),'slide 1 must reflect customized topic')
  assert.ok(slide2Xml.includes('传统研发协作的三大断点'))
  assert.ok(slide2Xml.includes('3.4x'))
  // Core XML properly escapes special characters (< & >).
  const coreXml=entries.get('docProps/core.xml').toString('utf8')
  assert.ok(coreXml.includes('&lt;发布路演&gt; &amp; 架构'))
  assert.equal(coreXml.includes('<发布路演>'),false)

  // Preview SVG is safe and reflects slide titles.
  const svgRes=readArtifact(root,'proj-pptx',art.id,'preview.svg')
  const svgText=svgRes.data.toString('utf8')
  assertSafeSvg(svgText)
  assert.ok(svgText.includes('星云协同 2.0'))
})

test('产品文档与策划 Markdown 生成器：真实导出结构化文档、防 XSS 预览并保留主题定制',async t=>{
  const {root}=makeFixture(t)
  const productRunner=async()=>({
    answer:'已完成智能日程助手产品需求文档。',
    data:{
      answer:'已完成智能日程助手产品需求文档。',
      title:'智能日程助手 PRD <script>alert(1)</script>',
      tagline:'用自然语言统一管理跨团队会议与提醒',
      background:'研发与运营团队日历分散，排期冲突频发。',
      targetUsers:[
        {persona:'研发负责人',scenario:'周会与评审排期',painPoint:'频繁手动对齐空闲时间',goal:'30 秒完成多方冲突检测'}
      ],
      goals:[
        {metric:'排期耗时',target:'降低 60%',rationale:'自动推荐无冲突时段'}
      ],
      features:[
        {
          name:'自然语言建日程',
          priority:'P0',
          userStory:'输入一句话即可解析时间、参与人与提醒',
          acceptanceCriteria:['准确识别相对日期与时区','冲突时展示 3 个备选时段']
        }
      ],
      userFlows:[{name:'快速建会流程',steps:['输入主题与参与人','系统检测冲突并推荐时段','确认后同步提醒']}],
      nonFunctional:[{category:'安全',requirement:'仅在本地加密存储敏感日程备注'}],
      risks:[{risk:'跨时区解析歧义',mitigation:'确认前显式展示时区标签'}],
      milestones:[{phase:'M1 核心闭环',deliverable:'自然语言解析与冲突检测',exitCriteria:'P0 验收全部通过'}]
    }
  })

  const prodArt=await executeArtifact({
    root,id:'proj-docs',kind:'product',
    prompt:'输出智能日程助手 1.0 产品需求文档',
    agent:'claude',
    runner:productRunner,
    availabilityFn:()=>({claude:true})
  })
  assert.equal(prodArt.kind,'product')
  const md=readArtifact(root,'proj-docs',prodArt.id,'product-spec.md').data.toString('utf8')
  assert.ok(md.includes('自然语言建日程'))
  assert.ok(md.includes('P0'))
  assert.ok(md.includes('研发负责人'))
  assert.equal(md.includes('<script>alert(1)</script>'),false,'raw script tags must be neutralized')

  const prodHtml=readArtifact(root,'proj-docs',prodArt.id,'preview.html').data.toString('utf8')
  assert.ok(prodHtml.includes('Content-Security-Policy'))
  assert.equal(prodHtml.includes('<script>alert(1)</script>'),false)
  assert.doesNotMatch(prodHtml,/<script\b/i)
  assertSafeSvg(readArtifact(root,'proj-docs',prodArt.id,'preview.svg').data.toString('utf8'))

  const planRunner=async()=>({
    answer:'已完成城市咖啡节线下活动策划案。',
    data:{
      answer:'已完成城市咖啡节线下活动策划案。',
      title:'2026 城市手冲咖啡节策划案',
      objective:'吸引 5000 名精品咖啡爱好者到场并带动品牌复购',
      audience:'一二线城市 22-38 岁咖啡与生活方式人群',
      coreMessage:['一杯好豆连接城市邻里','环保自带杯立减机制'],
      phases:[
        {phase:'预热种草期',timing:'T-21 至 T-7',goal:'锁定首批早鸟票',actions:['联合 20 家独立咖啡馆发联名海报'],owner:'市场组',deliverable:'早鸟转化 1500 张'},
        {phase:'现场引爆期',timing:'活动周末 2 天',goal:'提升打卡传播',actions:['设置杯测挑战与限定徽章'],owner:'运营组',deliverable:'UGC 笔记 800+ 篇'}
      ],
      channels:[{channel:'小红书 | 社区',tactic:'主理人探店打卡',contentFormat:'图文+短视频',kpi:'曝光 80 万'}],
      budgetItems:[{category:'场地与搭建',allocation:'45%',purpose:'主舞台与 30 个摊位'}],
      kpis:[{metric:'核销入场人数',target:'5000+',measurement:'电子票核销系统'}],
      risks:[{risk:'降雨影响客流',contingency:'启用室内中庭雨备动线'}],
      checklist:[{item:'完成消防与食品安全报备',owner:'行政与法务',deadline:'T-10'}]
    }
  })

  const planArt=await executeArtifact({
    root,id:'proj-docs',kind:'plan',
    prompt:'写一份 2026 城市手冲咖啡节活动策划案',
    agent:'claude',
    runner:planRunner,
    availabilityFn:()=>({claude:true})
  })
  assert.equal(planArt.kind,'plan')
  const planMd=readArtifact(root,'proj-docs',planArt.id,'plan.md').data.toString('utf8')
  assert.ok(planMd.includes('2026 城市手冲咖啡节策划案'))
  assert.ok(planMd.includes('预热种草期'))
  assert.ok(planMd.includes('小红书 \\| 社区'),'table pipes should be escaped cleanly')
  assertSafeSvg(readArtifact(root,'proj-docs',planArt.id,'preview.svg').data.toString('utf8'))
  assert.doesNotMatch(readArtifact(root,'proj-docs',planArt.id,'preview.html').data.toString('utf8'),/<script\b/i)
})

test('3D OBJ 生成器：产出合法可导入 OBJ + MTL + 真实网格投影三视图 SVG 预览，拒绝指令注入',async t=>{
  const {root}=makeFixture(t)
  const modelRunner=async()=>({
    answer:'已构建桌面智能音箱参数化 3D 模型。',
    data:{
      answer:'已构建桌面智能音箱参数化 3D 模型。',
      title:'桌面智能音箱 3D 模型',
      command:'rm -rf /', // Forbidden model field must be ignored completely.
      parts:[
        {name:'base_pad\nusemtl evil',label:'底部减震垫',shape:'cylinder',position:[0,0.08,0],size:[1.2,0.16,1.2],rotation:[0,0,0],color:'#1e293b',material:'matte'},
        {name:'speaker_body',label:'声学腔体',shape:'rounded_box',position:[0,0.85,0],size:[1.1,1.4,1.1],rotation:[0,15,0],color:'#334155',material:'metal'},
        {name:'light_ring',label:'顶部柔光环',shape:'torus',position:[0,1.58,0],size:[0.95,0.16,0.95],rotation:[0,0,0],color:'#38bdf8',material:'emissive'},
        {name:'acoustic_dome',label:'高音振膜罩',shape:'dome',position:[0,1.62,0],size:[0.55,0.28,0.55],rotation:[0,0,0],color:'#94a3b8',material:'glossy'}
      ],
      notes:['模型原点位于底面中心，可直接导入 Blender 细化倒角与材质。']
    }
  })

  const art=await executeArtifact({
    root,id:'proj-3d',kind:'model',
    prompt:'建一个极简桌面智能音箱 3D 模型',
    agent:'codex',
    runner:modelRunner,
    availabilityFn:()=>({codex:true})
  })
  assert.equal(art.kind,'model')
  assert.ok(art.files.some(f=>f.name==='model.obj'&&f.mime==='model/obj'))
  assert.ok(art.files.some(f=>f.name==='model.mtl'&&f.mime==='text/plain; charset=utf-8'))
  assert.ok(art.files.some(f=>f.name==='preview.svg'&&f.mime==='image/svg+xml'))

  const objText=readArtifact(root,'proj-3d',art.id,'model.obj').data.toString('utf8')
  const stats=assertValidObj(objText)
  assert.equal(stats.oCount,4)
  assert.equal(objText.includes('usemtl evil'),false,'OBJ directive injection must be stripped')

  const mtlText=readArtifact(root,'proj-3d',art.id,'model.mtl').data.toString('utf8')
  assert.ok(mtlText.includes('newmtl mat_'))
  assert.ok(mtlText.includes('Kd '))

  const svgText=readArtifact(root,'proj-3d',art.id,'preview.svg').data.toString('utf8')
  assertSafeSvg(svgText)
  assert.ok(svgText.includes('<polygon '),'3D preview SVG must contain projected mesh polygons')
  assert.ok(svgText.includes('桌面智能音箱'))
})

test('SVG 海报生成器：生成主题定制高清海报并拦截 XSS / 恶意色值',async t=>{
  const {root}=makeFixture(t)
  const imageRunner=async()=>({
    answer:'已生成秋季开源峰会主视觉海报。',
    data:{
      answer:'已生成秋季开源峰会主视觉海报。',
      title:'2026 开源开发者峰会" onload="alert(1)',
      subtitle:'本地优先 · 多模型协同 · 开放生态',
      eyebrow:'OPEN SOURCE SUMMIT',
      badge:'10.24 上海',
      style:'aurora-tech',
      motif:'orbital',
      aspect:'portrait',
      palette:{bg:'javascript:alert(1)',accent:'#38bdf8'},
      highlights:[
        {title:'30+ 开源项目路演',detail:'现场拆解工程落地与评测基准'},
        {title:'零门槛工作坊',detail:'亲手构建安全可控的本地协作插件'}
      ],
      cta:'免费报名 · 限额 300 席',
      footer:'AgentHub Open Community'
    }
  })

  const art=await executeArtifact({
    root,id:'proj-poster',kind:'image',
    prompt:'为 2026 开源开发者峰会做一张科技感竖版 SVG 海报',
    agent:'antigravity',
    runner:imageRunner,
    availabilityFn:()=>({antigravity:true})
  })
  assert.equal(art.kind,'image')
  assert.ok(art.files.some(f=>f.name==='poster.svg'&&f.mime==='image/svg+xml'))
  assert.ok(art.files.some(f=>f.name==='poster-brief.md'&&f.mime==='text/markdown; charset=utf-8'))

  const svg=readArtifact(root,'proj-poster',art.id,'poster.svg').data.toString('utf8')
  assertSafeSvg(svg)
  assert.ok(svg.includes('2026 开源开发者峰会'))
  assert.ok(svg.includes('30+ 开源项目路演'))
  assert.ok(svg.includes('#38bdf8'))
})

test('视频生成器（模拟 ffmpeg + 缺依赖明确状态）：防命令/滤镜注入、验证 MP4 头与缺失降级',async t=>{
  const {root}=makeFixture(t)
  const videoRunner=async()=>({
    answer:'已规划 3 幕快节奏宣传短片分镜与字幕。',
    data:{
      answer:'已规划 3 幕快节奏宣传短片分镜与字幕。',
      title:'极光笔记 1.0 宣传片',
      ffmpegArgs:['-y','/etc/passwd'], // Forbidden field must be ignored.
      scenes:[
        {eyebrow:'痛点直击',headline:'灵感散落各处？ $(whoami); `id`',subtitle:'把会议纪要、草图与代码放进同一工作台',durationSec:3,bgColor:'#0f172a',accentColor:'#38bdf8'},
        {eyebrow:'核心能力',headline:'一分钟产出完整交付物',subtitle:'支持 PPT、策划案、3D 模型与宣传视频',durationSec:3,bgColor:'#111827',accentColor:'#818cf8'},
        {eyebrow:'立即开始',headline:'极光笔记 1.0 现已开放',subtitle:'完全本地运行 · 安全可控无黑盒',durationSec:3,bgColor:'#0b132b',accentColor:'#34d399'}
      ]
    }
  })

  // 1. Missing ffmpeg: must NOT fake MP4, must report explicit missing dependency status & archive storyboard/SRT/preview.
  const missingArt=await executeArtifact({
    root,id:'proj-video',kind:'video',
    prompt:'为极光笔记 1.0 生成一段宣传片',
    agent:'codex',
    runner:videoRunner,
    availabilityFn:()=>({codex:true}),
    resolveBin:()=>''
  })
  assert.equal(missingArt.kind,'video')
  assert.equal(missingArt.status,'missing_dependency')
  assert.deepEqual(missingArt.missingDependencies,['ffmpeg'])
  assert.match(missingArt.summary,/缺少.*ffmpeg/)
  assert.equal(missingArt.summary.includes(root),false)
  assert.equal(missingArt.files.some(f=>f.name.endsWith('.mp4')),false,'must never emit fake mp4 when ffmpeg is missing')
  assert.ok(missingArt.files.some(f=>f.name==='subtitles.srt'))
  assert.ok(missingArt.files.some(f=>f.name==='storyboard.md'))
  assert.ok(missingArt.files.some(f=>f.name==='preview.svg'))
  const srt=readArtifact(root,'proj-video',missingArt.id,'subtitles.srt').data.toString('utf8')
  assert.ok(srt.includes('00:00:00,000 --> 00:00:03,000'))
  assert.ok(srt.includes('极光笔记 1.0 现已开放'))

  // 2. Mocked ffmpeg available: verify safe argument construction (no raw prompt text in CLI args, textfile+expansion=none) and MP4 output.
  const invoked=[]
  const readyArt=await executeArtifact({
    root,id:'proj-video',kind:'video',
    prompt:'为极光笔记 1.0 生成一段宣传片',
    agent:'codex',
    runner:videoRunner,
    availabilityFn:()=>({codex:true}),
    resolveBin:name=>name==='ffmpeg'?'/opt/homebrew/bin/ffmpeg':'',
    execTool:async({file,args,cwd})=>{
      invoked.push({file,args,cwd})
      if(args.includes('-filters')){
        return {code:0,stdout:' ... drawtext ... \n ... fade ... \n ... sine ... \n ... afade ... \n',stderr:''}
      }
      if(args.includes('-encoders')){
        return {code:0,stdout:' V..... libx264 \n A..... aac \n',stderr:''}
      }
      // Verify shell metacharacters from model headline NEVER leak into ffmpeg args.
      const joinedArgs=args.join(' ')
      assert.equal(joinedArgs.includes('$(whoami)'),false,'untrusted text must never appear in ffmpeg CLI args')
      assert.equal(joinedArgs.includes('/etc/passwd'),false,'forbidden model ffmpegArgs must never be passed')
      assert.ok(joinedArgs.includes('expansion=none')||joinedArgs.includes('subtitles.ass')||joinedArgs.includes('subtitles.srt'))
      writeFileSync(join(cwd,'promo.mp4'),makeFakeMp4Buffer())
      return {code:0,stdout:'',stderr:''}
    }
  })
  assert.equal(readyArt.status,'ready')
  assert.ok(readyArt.files.some(f=>f.name==='promo.mp4'&&f.mime==='video/mp4'&&f.size>=2048))
  assert.equal(readyArt.summary.includes('/opt/homebrew'),false,'binary path must never leak into summary')
  const mp4=readArtifact(root,'proj-video',readyArt.id,'promo.mp4')
  assert.equal(mp4.mime,'video/mp4')
  assert.equal(mp4.data.subarray(4,8).toString('ascii'),'ftyp')
  assert.ok(invoked.length>=1)
})

test('视频生成器（本机真实 ffmpeg 集成验收，若已安装）',async t=>{
  const ffmpegBin=executable('ffmpeg')
  if(!ffmpegBin){
    t.skip('本机未安装 ffmpeg，跳过真实 MP4 编码测试')
    return
  }
  const {root}=makeFixture(t)
  const runner=async()=>({
    answer:'已生成 2 幕短视频分镜。',
    data:{
      answer:'已生成 2 幕短视频分镜。',
      title:'AgentHub 1.0 真实视频测试',
      scenes:[
        {eyebrow:'AGENTHUB 1.0',headline:'本地确定性宣传视频',subtitle:'多 Agent 结构化策划 + 本机 ffmpeg 动效合成',durationSec:2,bgColor:'#0f172a',accentColor:'#38bdf8'},
        {eyebrow:'READY TO SHIP',headline:'可预览可归档',subtitle:'全程零付费接口、零命令注入',durationSec:2,bgColor:'#1e1b4b',accentColor:'#34d399'}
      ]
    }
  })

  const art=await executeArtifact({
    root,id:'proj-real-video',kind:'video',
    prompt:'生成 4 秒 AgentHub 1.0 真实宣传短片',
    agent:'codex',
    runner,
    availabilityFn:()=>({codex:true})
  })
  assert.equal(art.status,'ready',art.summary)
  const mp4File=art.files.find(f=>f.name==='promo.mp4')
  assert.ok(mp4File&&mp4File.size>1024,'expected real encoded MP4 > 1 KiB')
  const {data,mime}=readArtifact(root,'proj-real-video',art.id,'promo.mp4')
  assert.equal(mime,'video/mp4')
  assert.equal(data.subarray(4,8).toString('ascii'),'ftyp')
})

test('版本归档、不可变性、Abort 取消与严格安全隔离（防目录穿越、软硬链接与内部文件读取）',async t=>{
  const {root,outsideFile}=makeFixture(t)
  const makeRunner=label=>async()=>({
    answer:'完成 '+label,
    data:{
      answer:'完成 '+label,
      title:label,
      subtitle:'版本归档验证',
      highlights:[{title:label,detail:'保持旧版不可变'}]
    }
  })

  // Archive v1 and v2 sequentially; both must remain listed and independently readable.
  const v1=await executeArtifact({
    root,id:'proj-ver',kind:'image',prompt:'第一版海报',agent:'codex',
    runner:makeRunner('第一版视觉海报'),availabilityFn:()=>({codex:true})
  })
  const v2=await executeArtifact({
    root,id:'proj-ver',kind:'image',prompt:'第二版海报',agent:'codex',
    runner:makeRunner('第二版视觉海报'),availabilityFn:()=>({codex:true})
  })
  assert.notEqual(v1.id,v2.id)
  assert.equal(v1.version,1)
  assert.equal(v2.version,2)
  assert.equal(v2.kindVersion,2)

  const list=listArtifacts(root,'proj-ver')
  assert.equal(list.length,2)
  assert.equal(list[0].id,v2.id,'listArtifacts should return newest version first')
  assert.equal(list[1].id,v1.id)
  assert.ok(readArtifact(root,'proj-ver',v1.id,'poster.svg').data.toString('utf8').includes('第一版视觉海报'))
  assert.ok(readArtifact(root,'proj-ver',v2.id,'poster.svg').data.toString('utf8').includes('第二版视觉海报'))

  // AbortSignal cancellation (both pre-aborted and mid-flight) must stop cleanly without publishing partial artifacts or leaking staging dirs.
  const ac=new AbortController()
  ac.abort()
  await assert.rejects(
    ()=>executeArtifact({
      root,id:'proj-ver',kind:'plan',prompt:'已取消任务',agent:'codex',
      signal:ac.signal,
      runner:makeRunner('不应写入'),availabilityFn:()=>({codex:true})
    }),
    /已停止/
  )
  const midAc=new AbortController()
  await assert.rejects(
    ()=>executeArtifact({
      root,id:'proj-ver',kind:'plan',prompt:'中途取消任务',agent:'codex',
      signal:midAc.signal,
      runner:async()=>{midAc.abort();return {answer:'完成',data:{answer:'完成',title:'不应落盘'}}},
      availabilityFn:()=>({codex:true})
    }),
    /已停止/
  )
  assert.equal(listArtifacts(root,'proj-ver').length,2)
  const stagingDir=join(root,'proj-ver','artifacts','.staging')
  if(existsSync(stagingDir)){
    assert.equal(readdirSync(stagingDir).length,0,'staging directory must be empty after abort')
  }

  // Traversal, encoded paths, internal manifest access, and planted symlinks/hardlinks must all be blocked.
  for(const badFile of ['../outside-secret.txt','%2e%2e/outside-secret.txt','..\\secret','manifest.json','.hidden','sub/poster.svg','poster.svg\0.png']){
    assert.throws(
      ()=>readArtifact(root,'proj-ver',v1.id,badFile),
      err=>!err.message.includes(root)&&!err.message.includes('TOP_SECRET_OUTSIDE_DATA')
    )
  }
  assert.throws(()=>readArtifact(root,'../escape',v1.id,'poster.svg'),err=>!err.message.includes(root))
  assert.throws(()=>readArtifact(root,'proj-ver','../'+v1.id,'poster.svg'),err=>!err.message.includes(root))

  const artDir=join(root,'proj-ver','artifacts',v1.id)
  symlinkSync(outsideFile,join(artDir,'leak-sym.svg'))
  linkSync(outsideFile,join(artDir,'leak-hard.svg'))
  assert.throws(()=>readArtifact(root,'proj-ver',v1.id,'leak-sym.svg'))
  assert.throws(()=>readArtifact(root,'proj-ver',v1.id,'leak-hard.svg'))

  // Even replacing a declared file with a symlink or hardlink is blocked at read time.
  rmSync(join(artDir,'poster.svg'))
  symlinkSync(outsideFile,join(artDir,'poster.svg'))
  assert.throws(()=>readArtifact(root,'proj-ver',v1.id,'poster.svg'),err=>!err.message.includes('TOP_SECRET_OUTSIDE_DATA'))
  rmSync(join(artDir,'poster.svg'))
  linkSync(outsideFile,join(artDir,'poster.svg'))
  assert.throws(()=>readArtifact(root,'proj-ver',v1.id,'poster.svg'),err=>!err.message.includes('TOP_SECRET_OUTSIDE_DATA'))

  // Symlinked artifact directory itself is ignored by listArtifacts and blocked by readArtifact.
  const rogueDir=join(root,'proj-ver','artifacts','art-symlink-evil')
  symlinkSync(join(root,'proj-ver','artifacts',v2.id),rogueDir)
  assert.equal(listArtifacts(root,'proj-ver').some(x=>x.id==='art-symlink-evil'),false)
  assert.throws(()=>readArtifact(root,'proj-ver','art-symlink-evil','poster.svg'))
})
