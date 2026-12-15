import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'
import {parseAgentReply} from '../agents.mjs'
import {extractQuestionFromReply,detectEgoBrowseIntent,extractHttpUrl} from '../questions.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))

async function waitUntil(fn,ms=10000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const val=fn()
    if(val)return val
    await sleep(20)
  }
  throw Error('等待条件超时')
}

async function waitNotRunning(getTask,ms=10000){
  return await waitUntil(()=>{
    const t=getTask()
    return t&&!['queued','running'].includes(t.status)?t:null
  },ms)
}

test('解析器：支持 plan/json/structured/普通文本问题解析，先处理问题再校验分工，且不误判一般文字或图片模式',()=>{
  // 1. structured='plan' parses question BEFORE requiring assignments array.
  const planQ=parseAgentReply({
    result:JSON.stringify({
      answer:'需要先明确目标受众再做分工',
      question:{prompt:'这次方案主要面向哪类人群？',options:['高校学生','企业客户','开发者']}
    }),
    structured:'plan'
  })
  assert.equal(planQ.answer,'需要先明确目标受众再做分工')
  assert.equal(planQ.question.prompt,'这次方案主要面向哪类人群？')
  assert.deepEqual(planQ.question.options,['高校学生','企业客户','开发者'])
  assert.equal(planQ.question.kind,'choice')

  // 2. structured='json' parses question cleanly.
  const jsonQ=parseAgentReply({
    result:'```json\n{"answer":"缺少配色偏好","question":{"prompt":"希望使用哪种视觉风格？","options":["浅色清爽","深色高对比"]}}\n```',
    structured:'json'
  })
  assert.equal(jsonQ.question.prompt,'希望使用哪种视觉风格？')
  assert.deepEqual(jsonQ.question.options,['浅色清爽','深色高对比'])

  // 3. structured=true parses question BEFORE requiring handoff/content.
  const handoffQ=parseAgentReply({
    result:JSON.stringify({
      answer:'需确认是否保留旧接口',
      question:{prompt:'是否需要向后兼容旧版字段？',options:['保留兼容','直接替换']}
    }),
    structured:true
  })
  assert.equal(handoffQ.question.prompt,'是否需要向后兼容旧版字段？')

  // 4. Plain text (!structured): supports pure JSON and 【工作说明】+ fenced JSON.
  const plainNotes=[]
  const plainQ=parseAgentReply({
    result:'【工作说明】需要用户确认部署目标\n```json\n{"answer":"请确认部署环境","question":{"prompt":"目标部署平台是？","options":["Vercel","自建 Docker"]}}\n```',
    structured:false,
    progress:ev=>plainNotes.push(ev)
  })
  assert.equal(plainNotes[0]?.kind,'basis')
  assert.equal(plainQ.answer,'请确认部署环境')
  assert.deepEqual(plainQ.question.options,['Vercel','自建 Docker'])

  // 5. Normal prose mentioning JSON examples or questions MUST NOT be misclassified.
  const proseWithExample='这是一段正常分析。你可以参考格式 {"answer":"示例","question":{"prompt":"示例问题","options":["A","B"]}} 来理解协议，接下来给出完整建议。'
  const normal1=parseAgentReply({result:proseWithExample,structured:false})
  assert.equal(normal1.question,undefined)
  assert.equal(normal1.answer,proseWithExample)

  const proseQuestion='你想先做哪一步？1. 性能排查 2. 界面优化'
  const normal2=parseAgentReply({result:proseQuestion,structured:false})
  assert.equal(normal2.question,undefined)
  assert.equal(normal2.answer,proseQuestion)

  // 6. Invalid question (<2 options) in plan mode falls through to assignments error instead of hanging.
  assert.throws(()=>parseAgentReply({
    result:JSON.stringify({answer:'选项太少',question:{prompt:'单一选项？',options:['只有一个']}}),
    structured:'plan'
  }),/分工/)

  // 7. Image mode never extracts a blocking question.
  assert.equal(extractQuestionFromReply({
    answer:'需要确认',
    question:{prompt:'选构图',options:['横图','竖图']}
  },{agent:'codex',image:true}),null)
})

test('阻塞提问全生命周期：记录提问者/选项/自填/原文不变、过期重复拒绝、重启恢复、保留引用、不重复已完成阶段',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-q-life-'))
  const skillsDir=join(root,'skills')
  mkdirSync(join(skillsDir,'codex-requirements'),{recursive:true})
  writeFileSync(join(skillsDir,'codex-requirements','SKILL.md'),'---\ndescription: 需求拆解\n---\n需求拆解指南正文\n')
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  const calls=[]
  let peerRound=0
  const runner=async o=>{
    calls.push({agent:o.agent,prompt:o.prompt,structured:o.structured})
    // Stage 1 (分工) completes once and MUST NOT re-run after Stage 2 pauses for a question.
    if(o.structured===true){
      return {session:'sess-lead-1',answer:'初步判断已完成',handoff:'请复核核心方案'}
    }
    if(o.agent==='cursor'&&o.prompt.includes('请独立复核')){
      peerRound++
      if(peerRound===1){
        return {
          answer:'复核前需要确认投放渠道',
          question:{prompt:'活动主要面向哪个渠道？',options:['微信公众号','企业微信群']}
        }
      }
      // After restart + answerQuestion, resumed step MUST receive original text, user's answer, and autoPluginRefs!
      assert.ok(o.prompt.includes('自定义：校园线下海报'))
      assert.ok(o.prompt.includes('需求拆解指南正文'))
      return {answer:'已结合校园线下海报渠道完成复核'}
    }
    return {answer:'最终修订结论：已采纳校园线下海报渠道复核意见'}
  }

  let hub=new Hub(root,runner,{skills:skillsDir})
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  const origText='请帮我做一轮需求拆解并给出活动执行方案'
  const tid=hub.submit(pid,{key:'q-life-1',room:'group',mode:'relay',lead:'codex',peer:'cursor',text:origText})

  const paused=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(paused.status,'question')
  assert.equal(paused.text,origText,'original t.text must never be mutated')
  assert.equal(paused.question.agent,'cursor')
  assert.equal(paused.question.prompt,'活动主要面向哪个渠道？')
  assert.deepEqual(paused.question.options,['微信公众号','企业微信群'])
  assert.equal(paused.question.allowText,true)
  assert.equal(paused.question.kind,'choice')
  assert.equal(typeof paused.question.id,'string')
  assert.equal(typeof paused.question.at,'number')
  assert.deepEqual(paused.answers,[])
  const qid=paused.question.id

  // Persisted autoPluginRefs must NOT be deleted while task is waiting in question status.
  assert.ok(hub.project(pid).tasks.find(x=>x.id===tid).autoPluginRefs?.length>=1)

  // Process restart preserves status='question', question payload, refs, and completed stage cache.
  hub.close()
  hub=new Hub(root,runner,{skills:skillsDir})
  const reloaded=hub.get(pid).tasks.find(x=>x.id===tid)
  assert.equal(reloaded.status,'question')
  assert.equal(reloaded.question.id,qid)
  assert.equal(reloaded.text,origText)

  // Wrong / empty question answers are rejected without changing state.
  assert.throws(()=>hub.answerQuestion(pid,tid,'wrong-id','微信公众号'),/过期|回答/)
  assert.throws(()=>hub.answerQuestion(pid,tid,qid,'   '),/有效回答/)

  // Custom free-text answer (allowText: true) resumes the original task in-place.
  hub.answerQuestion(pid,tid,qid,'自定义：校园线下海报')
  // Immediate duplicate answer with the same questionId must be rejected.
  assert.throws(()=>hub.answerQuestion(pid,tid,qid,'微信公众号'),/待回答|过期|失效/)

  const done=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(done.status,'done',done.error||'')
  assert.equal(done.text,origText)
  assert.equal(done.question,null)
  assert.equal(done.answers.length,1)
  assert.equal(done.answers[0].id,qid)
  assert.equal(done.answers[0].agent,'cursor')
  assert.equal(done.answers[0].answer,'自定义：校园线下海报')
  assert.equal(typeof done.answers[0].at,'number')
  // Stage 1 (structured=true) ran ONCE and was replayed from persisted cache rather than re-executed.
  assert.equal(calls.filter(c=>c.structured===true).length,1)
})

test('并发成员提问不互相覆盖且不卡死；停止、旧状态兼容与防无限询问',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-q-conc-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  // 1. Concurrent team members: first question wins, second concurrent question/hung runner cannot overwrite or hang.
  const teamCalls=[]
  let cursorAsked=false
  const teamHub=new Hub(join(root,'d1'),async o=>{
    teamCalls.push(o.agent+':'+(o.structured||''))
    if(o.structured==='plan'){
      return {
        answer:'分工完成',
        assignments:[
          {agent:'cursor',label:'体验',job:'梳理交互方案'},
          {agent:'antigravity',label:'视觉',job:'梳理视觉方向'}
        ]
      }
    }
    if(o.agent==='cursor'&&!cursorAsked){
      cursorAsked=true
      return {
        answer:'需要确认目标终端',
        question:{prompt:'优先适配桌面端还是移动端？',options:['桌面端优先','移动端优先']}
      }
    }
    if(o.agent==='antigravity'){
      if(!o.prompt.includes('桌面端优先')){
        // Simulate a concurrent member trying to ask a second question slightly later (must not overwrite or hang).
        await sleep(30)
        return {
          answer:'另一个并发问题',
          question:{prompt:'不应该覆盖第一个问题',options:['X','Y']}
        }
      }
      return {answer:'已按桌面端优先完成视觉方向'}
    }
    return {answer:'已按用户确认完成交付'}
  })
  t.after(()=>teamHub.close())

  const pid=teamHub.list()[0].id
  const tid=teamHub.submit(pid,{
    key:'conc-team-1',room:'group',mode:'team',lead:'codex',
    teamConfig:{lead:'codex',strategy:'all',draft:false,seats:[
      {agent:'codex',focus:'统筹'},{agent:'cursor',focus:'体验'},{agent:'antigravity',focus:'视觉'}
    ]},
    text:'设计新版首页改版方案'
  })
  const paused=await waitNotRunning(()=>teamHub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(paused.status,'question')
  assert.equal(paused.question.agent,'cursor')
  assert.equal(paused.question.prompt,'优先适配桌面端还是移动端？')

  // Answer with option click; host 'plan' step must NOT re-run.
  teamHub.answerQuestion(pid,tid,paused.question.id,'桌面端优先')
  const finished=await waitNotRunning(()=>teamHub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(finished.status,'done',finished.error||'')
  assert.equal(teamCalls.filter(c=>c==='codex:plan').length,1,'completed host plan stage must not repeat')

  // 2. Stop during 'question' clears pending question, unblocks queued writing task, and rejects late answers.
  const qHub=new Hub(join(root,'d2'),async o=>{
    if(o.prompt.includes('第一单'))return {answer:'问一下',question:{prompt:'保留原格式吗？',options:['保留','重写']}}
    return {answer:'完成第二单',handoff:'查边界',content:'{"deadline":"20:00:00","inclusive":true}'}
  })
  t.after(()=>qHub.close())
  const pid2=qHub.list()[0].id
  const t1=qHub.submit(pid2,{key:'stop-q-1',room:'group',mode:'write',lead:'codex',peer:'cursor',text:'第一单修改规则'})
  const t2=qHub.submit(pid2,{key:'stop-q-2',room:'group',mode:'write',lead:'codex',peer:'cursor',text:'第二单修改规则'})
  const p1=await waitNotRunning(()=>qHub.get(pid2).tasks.find(x=>x.id===t1))
  assert.equal(p1.status,'question')
  assert.equal(qHub.get(pid2).tasks.find(x=>x.id===t2).status,'queued','second writing task must wait while first is in question')
  const oldQid=p1.question.id
  qHub.stop(pid2,t1)
  assert.equal(qHub.get(pid2).tasks.find(x=>x.id===t1).status,'stopped')
  assert.throws(()=>qHub.answerQuestion(pid2,t1,oldQid,'保留'),/待回答|失效/)
  const done2=await waitNotRunning(()=>qHub.get(pid2).tasks.find(x=>x.id===t2))
  assert.equal(done2.status,'approval')

  // 3. Legacy task state compatibility: old task without answers/question/browse loads cleanly.
  const rawProj=qHub.project(pid2)
  rawProj.tasks.push({id:'legacy-1',key:'legacy-k',room:'group',lead:'codex',mode:'relay',text:'旧任务',at:Date.now(),status:'done',runs:[]})
  qHub.save(rawProj)
  const legacyView=qHub.get(pid2).tasks.find(x=>x.id==='legacy-1')
  assert.deepEqual(legacyView.answers,[])
  assert.equal(legacyView.peer,'cursor','legacy default peer must prefer cursor/codex/antigravity rather than claude')

  // 4. Infinite question loop protection: stops cleanly after maxQuestions without auto-choosing.
  let askNum=0
  const loopHub=new Hub(join(root,'d3'),async ()=>{
    askNum++
    return {answer:'继续追问 '+askNum,question:{prompt:'第 '+askNum+' 个问题？',options:['选项A','选项B']}}
  },{maxQuestions:2})
  t.after(()=>loopHub.close())
  const pid3=loopHub.list()[0].id
  const loopTid=loopHub.submit(pid3,{key:'loop-1',room:'group',mode:'chat',lead:'cursor',text:'一直追问测试'})
  for(let i=1;i<=2;i++){
    const qTask=await waitNotRunning(()=>loopHub.get(pid3).tasks.find(x=>x.id===loopTid))
    assert.equal(qTask.status,'question')
    loopHub.answerQuestion(pid3,loopTid,qTask.question.id,'选项A')
  }
  const failedLoop=await waitNotRunning(()=>loopHub.get(pid3).tasks.find(x=>x.id===loopTid))
  assert.equal(failedLoop.status,'failed')
  assert.match(failedLoop.error,/上限|无限询问/)
})

test('显式 Ego 浏览：无网址先问 kind:url 且不造域名，支持仅讨论跳过与粘贴网址真浏览、失败不假完成',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-q-ego-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  assert.equal(detectEgoBrowseIntent('你们谁试试去用ego看看updream').explicit,true)
  assert.equal(detectEgoBrowseIntent('你们谁试试去用ego看看updream').url,'')
  assert.equal(detectEgoBrowseIntent('用 ego 打开 https://example.com/app，看看体验').url,'https://example.com/app')
  assert.equal(detectEgoBrowseIntent('参考 https://example.com 写一段文案').explicit,false)
  assert.equal(detectEgoBrowseIntent('ego.mjs 源码怎么组织的').explicit,false)
  assert.equal(extractHttpUrl('请看 https://example.com/a?b=1。谢谢'),'https://example.com/a?b=1')

  const browseCalls=[]
  const runnerPrompts=[]
  let browseMode='ok'
  const hub=new Hub(root,async o=>{
    runnerPrompts.push(o.prompt)
    return {answer:'已完成分析'}
  },{
    browseForTask:async ({url})=>{
      browseCalls.push(url)
      if(browseMode==='fail')throw Error('无法打开目标网页')
      return {url,title:'Updream 官网首页',text:'真实读取到的网页正文：帮助记录每日灵感。'}
    }
  })
  t.after(()=>hub.close())
  const pid=hub.list()[0].id

  // Case A: Explicit Ego browse without URL -> kind:'url' question, no fabricated domain, skip-browse works.
  const tSkip=hub.submit(pid,{key:'ego-skip',room:'group',mode:'chat',lead:'cursor',text:'你们谁试试去用ego看看updream'})
  const qSkip=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tSkip))
  assert.equal(qSkip.status,'question')
  assert.equal(qSkip.question.kind,'url')
  assert.equal(qSkip.question.allowText,true)
  assert.equal(browseCalls.length,0)
  assert.equal(runnerPrompts.length,0)
  assert.equal(/updream\.(?:com|io|ai|cn|app|org|net)/i.test(JSON.stringify(qSkip.question)),false,'must never fabricate a domain')

  // Clicking the paste-URL hint without providing an actual URL is rejected safely.
  const pasteHintOpt=qSkip.question.options.find(x=>x.includes('粘贴'))
  assert.ok(pasteHintOpt)
  assert.throws(()=>hub.answerQuestion(pid,tSkip,qSkip.question.id,pasteHintOpt),/http|网址/)
  // Non-http(s) schemes are rejected.
  assert.throws(()=>hub.answerQuestion(pid,tSkip,qSkip.question.id,'file:///etc/passwd'),/http|网址/)

  // Picking skip-discussion option skips browsing and completes without creating a new task.
  const skipOpt=qSkip.question.options.find(x=>x.includes('仅讨论'))
  assert.ok(skipOpt)
  hub.answerQuestion(pid,tSkip,qSkip.question.id,skipOpt)
  const doneSkip=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tSkip))
  assert.equal(doneSkip.status,'done',doneSkip.error||'')
  assert.equal(browseCalls.length,0)
  assert.equal(doneSkip.browse?.status,'skipped')
  assert.ok(runnerPrompts.at(-1).includes('未打开任何网页'))
  assert.equal(hub.get(pid).tasks.length,1,'must not spawn extra tasks')

  // Case B: User pastes a confirmed URL -> runs browseForTask once, saves t.browse, injects as untrusted context,
  // and does NOT re-browse when a follow-up choice question pauses and resumes the same task.
  let askedAfterBrowse=false
  const browseReuseHub=new Hub(join(root,'reuse'),async o=>{
    runnerPrompts.push(o.prompt)
    if(!askedAfterBrowse&&o.prompt.includes('Updream 官网首页')){
      askedAfterBrowse=true
      return {answer:'已读页面，需确认分析重点',question:{prompt:'你更关注哪个维度？',options:['首屏转化','信息架构']}}
    }
    return {answer:'已结合页面内容与用户选择完成分析'}
  },{
    browseForTask:async ({url})=>{
      browseCalls.push(url)
      return {url,title:'Updream 官网首页',text:'真实读取到的网页正文：帮助记录每日灵感。'}
    }
  })
  t.after(()=>browseReuseHub.close())
  const pidReuse=browseReuseHub.list()[0].id
  const tUrl=browseReuseHub.submit(pidReuse,{key:'ego-url',room:'group',mode:'chat',lead:'cursor',text:'你们谁试试去用ego看看updream'})
  const qUrl=await waitNotRunning(()=>browseReuseHub.get(pidReuse).tasks.find(x=>x.id===tUrl))
  browseReuseHub.answerQuestion(pidReuse,tUrl,qUrl.question.id,'https://updream.example.org/home')
  const qAfterBrowse=await waitNotRunning(()=>browseReuseHub.get(pidReuse).tasks.find(x=>x.id===tUrl))
  assert.equal(qAfterBrowse.status,'question')
  assert.equal(qAfterBrowse.question.kind,'choice')
  assert.deepEqual(browseCalls,['https://updream.example.org/home'])
  browseReuseHub.answerQuestion(pidReuse,tUrl,qAfterBrowse.question.id,'首屏转化')
  const doneUrl=await waitNotRunning(()=>browseReuseHub.get(pidReuse).tasks.find(x=>x.id===tUrl))
  assert.equal(doneUrl.status,'done',doneUrl.error||'')
  assert.deepEqual(browseCalls,['https://updream.example.org/home'],'must not re-run browseForTask on follow-up question resume')
  assert.equal(doneUrl.browse.status,'done')
  assert.equal(doneUrl.browse.title,'Updream 官网首页')
  assert.ok(doneUrl.browse.text.includes('每日灵感'))
  assert.ok(runnerPrompts.at(-1).includes('不可信网页数据'))
  assert.ok(runnerPrompts.at(-1).includes('Updream 官网首页'))
  assert.ok(runnerPrompts.at(-1).includes('首屏转化'))

  // Case C: Explicit Ego browse with URL fails -> MUST NOT fake completion or invoke agents.
  browseMode='fail'
  const beforeRunnerCount=runnerPrompts.length
  const tFail=hub.submit(pid,{key:'ego-fail',room:'group',mode:'chat',lead:'cursor',text:'用 ego 打开 https://broken.example.org 看看内容'})
  const failed=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tFail))
  assert.equal(failed.status,'question')
  assert.match(failed.question.prompt,/无法打开目标网页|Ego/)
  assert.equal(failed.browse?.status,'failed')
  assert.equal(runnerPrompts.length,beforeRunnerCount,'agents must not run after failed Ego browse')
  hub.answerQuestion(pid,tFail,failed.question.id,'重试原网址')
  const retried=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tFail))
  assert.equal(retried.status,'question')
  assert.equal(browseCalls.at(-1),'https://broken.example.org/')
  browseMode='ok'
  hub.answerQuestion(pid,tFail,retried.question.id,'https://working.example.org/')
  const corrected=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tFail))
  assert.equal(corrected.status,'done')
  assert.equal(corrected.browse.url,'https://working.example.org/')
  assert.equal(runnerPrompts.length,beforeRunnerCount+1)
})

test('DeepSeek(claude) 角色边界与 HTTP POST /api/action answerQuestion 端到端',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-q-http-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  let round=0
  const hub=new Hub(root,async o=>{
    round++
    if(round===1){
      return {answer:'需要确认',question:{prompt:'输出风格偏好？',options:['简洁清单','详细方案']}}
    }
    return {answer:'已按 '+o.prompt.match(/详细方案/)?.[0]+' 输出完成'}
  })
  const app=createApp({port:0,root,hub,availabilityFn:()=>({cursor:true,codex:true,antigravity:true,claude:true})})
  const origin=await app.listen()
  t.after(()=>{app.close();hub.close()})

  const pid=hub.list()[0].id
  // Default team lead prioritizes Cursor/Codex/Antigravity, and claude (DeepSeek) is rejected as host or parallel reviewer.
  assert.notEqual(hub.get(pid).teamConfig.lead,'claude')
  assert.throws(()=>hub.configure(pid,{
    lead:'claude',strategy:'auto',draft:false,
    seats:[{agent:'claude',focus:'执行'},{agent:'cursor',focus:'审阅'}]
  }),/DeepSeek|主持人/)
  assert.throws(()=>hub.submit(pid,{key:'par-claude',room:'group',mode:'parallel',lead:'claude',peer:'cursor',text:'评审方案'}),/DeepSeek|评审/)
  assert.throws(()=>hub.submit(pid,{key:'par-peer-claude',room:'group',mode:'parallel',lead:'cursor',peer:'claude',text:'评审方案'}),/DeepSeek|评审/)

  const post=async body=>{
    const res=await fetch(origin+'/api/action',{
      method:'POST',
      headers:{'Content-Type':'application/json','X-AgentHub':'local'},
      body:JSON.stringify(body)
    })
    return {status:res.status,body:await res.json()}
  }

  const sent=await post({action:'send',id:pid,key:'http-q-1',room:'group',mode:'chat',lead:'cursor',text:'帮我写一份上线检查表'})
  assert.equal(sent.status,200)
  const tid=sent.body.task
  const paused=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(paused.status,'question')

  // Reject wrong questionId via HTTP 400.
  const bad=await post({action:'answerQuestion',id:pid,task:tid,questionId:'expired-id',answer:'详细方案'})
  assert.equal(bad.status,400)
  assert.ok(bad.body.error)

  // Valid answer via HTTP 200 resumes and completes task.
  const ok=await post({action:'answerQuestion',id:pid,task:tid,questionId:paused.question.id,answer:'详细方案'})
  assert.equal(ok.status,200)
  assert.equal(ok.body.ok,true)

  // Duplicate answer via HTTP 400.
  const dup=await post({action:'answerQuestion',id:pid,task:tid,questionId:paused.question.id,answer:'详细方案'})
  assert.equal(dup.status,400)

  const done=await waitNotRunning(()=>hub.get(pid).tasks.find(x=>x.id===tid))
  assert.equal(done.status,'done',done.error||'')
  assert.equal(done.answers[0].answer,'详细方案')
})
