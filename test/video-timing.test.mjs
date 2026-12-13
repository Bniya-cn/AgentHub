import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {executeArtifact,readArtifact} from '../artifacts.mjs'
import {
  VIDEO_TIMING_BOUNDS,
  parseVideoTimingRequest,
  buildVideoPrompt,
  normalizeVideoSpec
} from '../artifact-video.mjs'

function makeFixture(t){
  const base=mkdtempSync(join(tmpdir(),'hub-video-timing-'))
  const root=join(base,'data')
  mkdirSync(root,{recursive:true})
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  return {base,root}
}

function makeFakeMp4Buffer(){
  const header=Buffer.from([
    0x00,0x00,0x00,0x18,
    0x66,0x74,0x79,0x70,
    0x69,0x73,0x6f,0x6d,
    0x00,0x00,0x02,0x00,
    0x69,0x73,0x6f,0x6d,
    0x6d,0x70,0x34,0x31
  ])
  const mdat=Buffer.alloc(2048,0x42)
  mdat.writeUInt32BE(mdat.length,0)
  mdat.write('mdat',4,'ascii')
  return Buffer.concat([header,mdat])
}

test('parseVideoTimingRequest 准确解析中英文幕数与每幕秒数，且不误判普通数字与序数词',()=>{
  // Exact real-world repro: trailing "三幕各2秒"
  const r1=parseVideoTimingRequest('为便携咖啡机做一条新品宣传片，突出轻巧与现磨体验，三幕各2秒')
  assert.equal(r1.sceneCount,3)
  assert.equal(r1.sceneDurationSec,2)
  assert.equal(r1.clamped,false)

  // Compact Arabic & Chinese variants
  const r2=parseVideoTimingRequest('新品上线预告：共4个分镜，每镜2.5秒')
  assert.equal(r2.sceneCount,4)
  assert.equal(r2.sceneDurationSec,2.5)

  const r3=parseVideoTimingRequest('两幕各三秒半展示核心卖点')
  assert.equal(r3.sceneCount,2)
  assert.equal(r3.sceneDurationSec,3.5)

  // English phrasing
  const r4=parseVideoTimingRequest('Launch teaser for Nova Notes, 3 scenes, 2s each')
  assert.equal(r4.sceneCount,3)
  assert.equal(r4.sceneDurationSec,2)

  // Scene count + total duration derives per-scene duration
  const r5=parseVideoTimingRequest('做一个产品快闪宣传片，3幕共6秒')
  assert.equal(r5.sceneCount,3)
  assert.equal(r5.sceneDurationSec,2)
  assert.equal(r5.totalDurationSec,6)

  // Later explicit constraint overrides earlier mention
  const r6=parseVideoTimingRequest('之前打算做5幕各3秒，现在精简为三幕各2秒')
  assert.equal(r6.sceneCount,3)
  assert.equal(r6.sceneDurationSec,2)

  // Later "N幕共M秒" supersedes earlier per-scene duration, and "每幕时长2秒" is not misparsed as totalDurationSec
  const r7=parseVideoTimingRequest('原本计划每幕3秒，后来改成3幕共6秒')
  assert.equal(r7.sceneCount,3)
  assert.equal(r7.sceneDurationSec,2)
  assert.equal(r7.totalDurationSec,6)

  const r8=parseVideoTimingRequest('产品亮点速览，每幕时长2秒')
  assert.equal(r8.sceneCount,null)
  assert.equal(r8.sceneDurationSec,2)
  assert.equal(r8.totalDurationSec,null)

  // Ordinary numbers, "一段宣传片", and ordinal scene references must NOT trigger false sceneCount
  const n1=parseVideoTimingRequest('为极光笔记 1.0 生成一段宣传片')
  assert.equal(n1.sceneCount,null)
  assert.equal(n1.sceneDurationSec,null)
  assert.equal(n1.totalDurationSec,null)

  const n2=parseVideoTimingRequest('支持3大核心能力的产品宣传片，第一幕写背景，第二幕写亮点')
  assert.equal(n2.sceneCount,null)
  assert.equal(n2.sceneDurationSec,null)

  const n3=parseVideoTimingRequest('生成 4 秒 AgentHub 1.0 真实宣传短片')
  assert.equal(n3.sceneCount,null)
  assert.equal(n3.sceneDurationSec,null)
  assert.equal(n3.totalDurationSec,4)
})

test('buildVideoPrompt 不再写死 4 至 5 幕，明确幕数与每幕秒数优先注入提示词',()=>{
  const topic='为极简咖啡机制作宣传短片，三幕各2秒'
  const p=buildVideoPrompt(topic)
  assert.equal(p.includes('请设计 4 至 5 幕'),false,'must not hardcode 4-5 scenes when user requested 3 scenes')
  assert.match(p,/3\s*幕/)
  assert.match(p,/每幕\s*2\s*秒/)
  assert.ok(p.includes('"durationSec":2'),'JSON template should reflect requested 2s duration')

  // Unspecified topic still gives a sensible default guidance while stating user requirements take priority
  const pDefault=buildVideoPrompt('为星云笔记制作一段产品宣传片')
  assert.match(pDefault,/优先/)
})

test('真实故障回归：主题末尾『三幕各2秒』但模型仍返 5 幕 13 秒时，确定性校正为 3 幕各 2 秒共 6 秒',async t=>{
  const {root}=makeFixture(t)
  const topic='为 AgentHub 桌面工作台制作新品宣传视频，强调本地协作，三幕各2秒'

  const fiveScenePayload={
    answer:'已规划 5 幕共 13 秒宣传视频分镜与字幕。',
    title:'AgentHub 1.0 新品发布',
    scenes:[
      {eyebrow:'开篇',headline:'多模型协同进入桌面时代',subtitle:'在同一工作台调度 Codex 与 Antigravity',durationSec:3,bgColor:'#0f172a',accentColor:'#38bdf8'},
      {eyebrow:'核心能力',headline:'一键产出真实文件',subtitle:'支持可编辑 PPTX、OBJ 3D 与宣传 MP4',durationSec:3,bgColor:'#111827',accentColor:'#818cf8'},
      {eyebrow:'安全闭环',headline:'本地运行可追溯',subtitle:'版本归档与严格权限边界保障安全',durationSec:3,bgColor:'#0b1f2a',accentColor:'#34d399'},
      {eyebrow:'冗余第四幕',headline:'更多扩展功能',subtitle:'不应出现在三幕版本中',durationSec:2,bgColor:'#1a1423',accentColor:'#f59e0b'},
      {eyebrow:'冗余第五幕',headline:'额外尾声页',subtitle:'不应出现在三幕版本中',durationSec:2,bgColor:'#0c1a17',accentColor:'#f472b6'}
    ]
  }

  // Unit check on normalizeVideoSpec
  const spec=normalizeVideoSpec(fiveScenePayload,topic)
  assert.equal(spec.scenes.length,3)
  assert.deepEqual(spec.scenes.map(s=>s.durationSec),[2,2,2])
  assert.equal(spec.totalSec,6)
  assert.equal(spec.timingAdjusted,true)
  assert.equal(spec.scenes[0].headline,'多模型协同进入桌面时代')
  assert.equal(spec.scenes[2].headline,'本地运行可追溯')
  assert.equal(spec.scenes.some(s=>s.headline.includes('冗余')),false)
  assert.equal(spec.answer.includes('5 幕'),false,'adjusted answer must not echo stale 5-scene count')
  assert.equal(spec.answer.includes('13 秒'),false,'adjusted answer must not echo stale 13s duration')

  // End-to-end executeArtifact check with mocked ffmpeg verifying exact ffmpeg args, SRT, storyboard, preview, and summary
  let encodeArgs=[]
  const art=await executeArtifact({
    root,
    id:'proj-timing-repro',
    kind:'video',
    prompt:topic,
    agent:'codex',
    runner:async()=>({answer:fiveScenePayload.answer,data:fiveScenePayload}),
    availabilityFn:()=>({codex:true}),
    resolveBin:name=>name==='ffmpeg'?'/opt/homebrew/bin/ffmpeg':'',
    execTool:async({args,cwd})=>{
      if(args.includes('-filters'))return {code:0,stdout:' drawtext \n fade \n sine \n afade \n volume \n',stderr:''}
      if(args.includes('-encoders'))return {code:0,stdout:' libx264 \n aac \n',stderr:''}
      encodeArgs=args
      writeFileSync(join(cwd,'promo.mp4'),makeFakeMp4Buffer())
      return {code:0,stdout:'',stderr:''}
    }
  })

  assert.equal(art.status,'ready')
  assert.match(art.summary,/6\s*秒/)
  assert.match(art.summary,/3\s*幕/)
  assert.equal(art.summary.includes('5 幕'),false)
  assert.equal(art.summary.includes('13 秒'),false)

  // Verify ffmpeg received exactly 3 color scene inputs of 2.00s each (6.00s total)
  const colorInputs=encodeArgs.filter(a=>typeof a==='string'&&a.startsWith('color=c='))
  assert.equal(colorInputs.length,3,'ffmpeg must encode exactly 3 scene streams')
  for(const ci of colorInputs)assert.ok(ci.includes('d=2.00'),'each scene input must be 2.00s: '+ci)
  const filterArg=encodeArgs[encodeArgs.indexOf('-filter_complex')+1]||''
  assert.ok(filterArg.includes('concat=n=3:v=1:a=0'))

  // Verify SRT cues match 3 scenes x 2s = 6s exactly
  const srt=readArtifact(root,'proj-timing-repro',art.id,'subtitles.srt').data.toString('utf8')
  assert.ok(srt.includes('00:00:00,000 --> 00:00:02,000'))
  assert.ok(srt.includes('00:00:02,000 --> 00:00:04,000'))
  assert.ok(srt.includes('00:00:04,000 --> 00:00:06,000'))
  assert.equal(srt.includes('00:00:08,000'),false)
  assert.equal(srt.includes('冗余第四幕'),false)

  const storyboard=readArtifact(root,'proj-timing-repro',art.id,'storyboard.md').data.toString('utf8')
  assert.ok(storyboard.includes('6 秒（共 3 幕）'))

  const svg=readArtifact(root,'proj-timing-repro',art.id,'preview.svg').data.toString('utf8')
  assert.ok(svg.includes('3 幕 · 6 秒'))
})

test('避免编造内容：模型返回幕数不足时不补假分镜，空字幕不编造套话，无有效分镜直接报错',async t=>{
  const {root}=makeFixture(t)

  // 1. User asked for 4 scenes x 2s, model only returned 2 real scenes -> keep 2 real scenes (no fabricated 3rd/4th scenes)
  const partial=normalizeVideoSpec({
    answer:'仅整理出两幕核心分镜。',
    title:'清风日程',
    scenes:[
      {eyebrow:'开场',headline:'告别日历冲突',subtitle:'一句话自动排期',durationSec:4},
      {eyebrow:'收尾',headline:'立即体验清风日程',subtitle:'',durationSec:4}
    ]
  },'清风日程宣传片，四幕各2秒')

  assert.equal(partial.scenes.length,2,'must NOT fabricate extra scenes to pad from 2 to 4')
  assert.deepEqual(partial.scenes.map(s=>s.durationSec),[2,2],'still apply explicit 2s per-scene duration')
  assert.equal(partial.totalSec,4)
  assert.equal(partial.scenes[1].subtitle,'','empty subtitle must remain empty without fabricated marketing filler')
  assert.equal(partial.shortOfRequested,true)
  assert.match(partial.answer,/未编造|仅返回 2 幕|2 幕/)

  // 2. Empty scenes array must reject instead of fabricating 3 boilerplate marketing scenes
  assert.throws(
    ()=>normalizeVideoSpec({answer:'ok',title:'测试视频',scenes:[]},'测试视频，三幕各2秒'),
    /未收到有效|分镜|编造/
  )
  assert.throws(
    ()=>normalizeVideoSpec({answer:'ok',title:'测试视频',scenes:[{},{eyebrow:'空幕'}]},'测试视频'),
    /未收到有效|分镜|编造/
  )

  // 3. End-to-end executeArtifact handles empty-subtitle scene cleanly without inventing filler text
  const art=await executeArtifact({
    root,
    id:'proj-no-fab',
    kind:'video',
    prompt:'清风日程宣传片，两幕各2秒',
    agent:'codex',
    runner:async()=>({
      answer:'已生成两幕分镜。',
      data:{
        answer:'已生成两幕分镜。',
        title:'清风日程',
        scenes:[
          {headline:'一句话排日程',subtitle:'自动检测多方冲突',durationSec:2},
          {headline:'清风日程 1.0',subtitle:'',durationSec:2}
        ]
      }
    }),
    availabilityFn:()=>({codex:true}),
    resolveBin:()=>''
  })
  const srt=readArtifact(root,'proj-no-fab',art.id,'subtitles.srt').data.toString('utf8')
  assert.equal(srt.includes('呈现清晰价值与行动指引'),false,'must never inject boilerplate fallback copy')
  assert.ok(srt.includes('清风日程 1.0'))
})

test('合理范围边界与短时长动效：超限请求安全钳制在合理范围内，1秒短幕动画时间合法，未指定时兼容原行为',()=>{
  // Excessive request clamped safely to VIDEO_TIMING_BOUNDS
  const parsed=parseVideoTimingRequest('超级长片，20幕各15秒')
  assert.equal(parsed.sceneCount,VIDEO_TIMING_BOUNDS.maxScenes)
  assert.equal(parsed.sceneDurationSec<=VIDEO_TIMING_BOUNDS.maxSceneSec,true)
  assert.equal(parsed.clamped,true)

  // Total-duration cap enforced when sceneCount * sceneDurationSec > maxTotalSec (8 * 5 = 40 > 30)
  const eightScenes=Array.from({length:8},(_,i)=>({
    headline:'场景 '+(i+1),
    subtitle:'真实分镜内容 '+(i+1),
    durationSec:5
  }))
  const clampedSpec=normalizeVideoSpec({answer:'8幕',title:'长片测试',scenes:eightScenes},'8幕各5秒')
  assert.equal(clampedSpec.scenes.length,8)
  assert.ok(clampedSpec.totalSec<=VIDEO_TIMING_BOUNDS.maxTotalSec,'total duration must stay within maxTotalSec')

  // Short 1s scenes are supported cleanly
  const shortSpec=normalizeVideoSpec({
    answer:'快切预告',
    title:'闪电发布',
    scenes:[
      {headline:'快切一',subtitle:'一秒开场',durationSec:3},
      {headline:'快切二',subtitle:'一秒亮点',durationSec:3},
      {headline:'快切三',subtitle:'一秒收尾',durationSec:3}
    ]
  },'快切预告，三幕各1秒')
  assert.equal(shortSpec.scenes.length,3)
  assert.deepEqual(shortSpec.scenes.map(s=>s.durationSec),[1,1,1])
  assert.equal(shortSpec.totalSec,3)

  // Unspecified topic preserves model's 3 scenes x 3s = 9s cleanly (backward compatibility)
  const compat=normalizeVideoSpec({
    answer:'已规划 3 幕快节奏宣传短片分镜与字幕。',
    title:'极光笔记 1.0 宣传片',
    scenes:[
      {eyebrow:'痛点',headline:'灵感散落各处',subtitle:'统一归档',durationSec:3},
      {eyebrow:'方案',headline:'本地确定性导出',subtitle:'多格式交付',durationSec:3},
      {eyebrow:'行动',headline:'立即体验',subtitle:'安全可控',durationSec:3}
    ]
  },'为极光笔记 1.0 生成一段宣传片')
  assert.equal(compat.scenes.length,3)
  assert.deepEqual(compat.scenes.map(s=>s.durationSec),[3,3,3])
  assert.equal(compat.totalSec,9)
  assert.equal(compat.timingAdjusted,false)

  // Total-duration-only topic ("生成 4 秒 ...") preserves matching 2 scenes x 2s = 4s
  const compatTotal=normalizeVideoSpec({
    answer:'已生成 2 幕短视频分镜。',
    title:'AgentHub 1.0 真实视频测试',
    scenes:[
      {eyebrow:'A',headline:'第一幕',subtitle:'内容一',durationSec:2},
      {eyebrow:'B',headline:'第二幕',subtitle:'内容二',durationSec:2}
    ]
  },'生成 4 秒 AgentHub 1.0 真实宣传短片')
  assert.equal(compatTotal.scenes.length,2)
  assert.deepEqual(compatTotal.scenes.map(s=>s.durationSec),[2,2])
  assert.equal(compatTotal.totalSec,4)
  assert.equal(compatTotal.timingAdjusted,false)
})
