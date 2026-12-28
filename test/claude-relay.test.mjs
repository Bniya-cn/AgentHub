import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {Setup} from '../setup.mjs'
import {Hub} from '../hub.mjs'
import {cliArgs,runAgent,parseAgentReply,validateModels,connections} from '../agents.mjs'
import {apiReply} from '../provider.mjs'
import {executeArtifact} from '../artifacts.mjs'
import {selectFailoverAgent} from '../team.mjs'
import {
  PINNED_TRANSLATOR_AGENT,
  PINNED_TRANSLATOR_MODEL,
  inspectClaudeInput,
  assertSafeForClaude,
  prepareClaudeInput,
  finalizeClaudeReply,
  localizeReply,
  clearTranslationCache
} from '../claude-relay.mjs'

function makeFakeCli(dir,name,script){
  const file=join(dir,name)
  writeFileSync(file,'#!/usr/bin/env node\n'+script,{mode:0o700})
  return file
}

test('语言识别：允许纯英文与含汉字的自然日文，拦截简繁中文、纯汉字歧义与混合中文',()=>{
  assert.equal(inspectClaudeInput('Check the signup deadline in signup.json and run `npm test`.').ok,true)
  assert.equal(inspectClaudeInput('ユーザー登録の締切時刻を確認してください。目的と仕様を整理する。').ok,true)
  assert.equal(inspectClaudeInput('APIのレスポンス形式を確認して、エラー時はリトライしてください。設定は不要です。').ok,true)

  assert.equal(inspectClaudeInput('请检查报名截止时间，20:00:00 当秒是否允许报名？').ok,false)
  assert.equal(inspectClaudeInput('請檢查這個系統的設定，我們需要確認按鈕文案。').ok,false)
  assert.equal(inspectClaudeInput('問題確認').ok,false)
  assert.equal(inspectClaudeInput('hello 你好').ok,false)
  assert.equal(inspectClaudeInput('APIのタイムアウトを確認してください。顺便帮我把重试次数改成3次。').ok,false)
  assert.equal(inspectClaudeInput('Bonjour, 请帮我检查这个 API 的超时设置').ok,false)
  assert.equal(inspectClaudeInput('我的目的很明確').ok,false)

  assert.throws(()=>assertSafeForClaude('把按钮改成「立即报名」'),/中文|禁止/)
  assert.doesNotThrow(()=>assertSafeForClaude('ユーザー登録の締切時刻を確認してください。'))
})

test('可逆占位符保护：中文路径、代码字符串、注释和产品文案零中文传入 Claude，输出无损还原',async()=>{
  clearTranslationCache()
  const rawPrompt=[
    '请修改 报名规则.json 与 src/components/Button.tsx，把按钮文案从「提交」改成「立即报名」。',
    '```tsx',
    '// 校验报名截止时间',
    'export function SubmitButton() {',
    '  const label = "提交";',
    '  return <button data-id="signup">{label}</button>;',
    '}',
    '```'
  ].join('\n')

  const translatedBatches=[]
  const mockTranslate=async(rows)=>{
    translatedBatches.push(rows)
    return {
      model:PINNED_TRANSLATOR_MODEL,
      input:40,
      output:25,
      translations:rows.map(r=>r
        .replace(/请修改/g,'Please update')
        .replace(/与/g,'and')
        .replace(/，把按钮文案从/g,', changing the button label from ')
        .replace(/改成/g,' to ')
        .replace(/。/g,'.')
        .replace(/报名规则/g,'signup-rules')
        .replace(/校验报名截止时间/g,'validate signup deadline')
        .replace(/立即报名/g,'Sign Up Now')
        .replace(/提交/g,'Submit')
      )
    }
  }

  const prepared=await prepareClaudeInput({prompt:rawPrompt,translate:mockTranslate})
  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  assert.doesNotMatch(prepared.prompt,/报名规则|提交|立即报名|校验报名截止时间/)
  assert.match(prepared.prompt,/AGH_PATH_\d+\.json/)
  assert.match(prepared.prompt,/AGH_LIT_\d+/)
  assert.match(prepared.prompt,/src\/components\/Button\.tsx/)
  assert.match(prepared.prompt,/export function SubmitButton\(\)/)
  assert.equal(translatedBatches.length,1)

  const pathToken=prepared.prompt.match(/AGH_PATH_\d+\.json/)[0]
  const submitToken=prepared.vault.entries.find(e=>e.original==='提交')?.token
  const registerToken=prepared.vault.entries.find(e=>e.original==='立即报名')?.token
  const commentToken=prepared.vault.entries.find(e=>e.original.includes('校验报名截止时间'))?.token
  assert.ok(submitToken&&registerToken&&commentToken)

  const fakeClaudeReply={
    answer:`Updated ${pathToken} and changed button text from ${submitToken} to ${registerToken} in \`src/components/Button.tsx\`.`,
    data:{
      answer:`Updated ${pathToken} and changed button text from ${submitToken} to ${registerToken}.`,
      changes:[{
        path:pathToken,
        content:`// ${commentToken}\n{"label":"${registerToken}","old":"${submitToken}"}`
      }]
    },
    session:'sess-1',
    model:'claude-opus-5-5',
    provider:'Anthropic'
  }
  const pendingProgress=[{kind:'basis',text:`Checked ${pathToken} and updated ${submitToken}.`}]

  await finalizeClaudeReply({
    reply:fakeClaudeReply,
    vault:prepared.vault,
    pendingProgress,
    userText:rawPrompt,
    translateToZh:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      input:30,
      output:20,
      translations:rows.map(r=>r
        .replace('Updated','已更新')
        .replace('and changed button text from','并将按钮文案从')
        .replace('to','修改为')
        .replace('in','位于')
        .replace('Checked','已核对')
        .replace('and updated','并更新了')
      )
    })
  })

  assert.match(fakeClaudeReply.answer,/已更新 报名规则\.json/)
  assert.match(fakeClaudeReply.answer,/提交/)
  assert.match(fakeClaudeReply.answer,/立即报名/)
  assert.match(fakeClaudeReply.answer,/`src\/components\/Button\.tsx`/)
  assert.equal(fakeClaudeReply.data.changes[0].path,'报名规则.json')
  assert.equal(fakeClaudeReply.data.changes[0].content,'// 校验报名截止时间\n{"label":"立即报名","old":"提交"}')
  assert.match(pendingProgress[0].text,/已核对 报名规则\.json/)
  assert.equal(fakeClaudeReply.model,'claude-opus-5-5')
  assert.equal(fakeClaudeReply.provider,'Anthropic')
})

test('Fail-Closed：翻译失败、超时、取消或残留中文时，向 Claude 发送次数必须严格为零',async t=>{
  clearTranslationCache()
  const root=mkdtempSync(join(tmpdir(),'agenthub-failclosed-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const claudeCalls=[]

  // 1) Translator throws error -> Claude never invoked
  await assert.rejects(
    prepareClaudeInput({
      prompt:'请帮我检查登录接口',
      translate:async()=>{throw Error('网络超时')}
    }),
    /翻译|阻止|拦截|网络超时/
  )

  // 2) Translator leaves Chinese even after retry -> blocked
  let attempts=0
  await assert.rejects(
    prepareClaudeInput({
      prompt:'请帮我检查登录接口',
      translate:async rows=>{
        attempts++
        return {model:PINNED_TRANSLATOR_MODEL,translations:rows.map(()=>'Please check 登录接口')}
      }
    }),
    /中文残留|阻止|拦截/
  )
  assert.equal(attempts,2)

  // 3) Cancellation during input translation propagates cleanly
  const ctrl=new AbortController()
  await assert.rejects(
    prepareClaudeInput({
      prompt:'请帮我检查登录接口',
      signal:ctrl.signal,
      translate:async()=>{ctrl.abort();throw Error('已停止')}
    }),
    /已停止|abort/i
  )

  // 4) Direct runAgent / apiReply defense-in-depth gate blocks Chinese without invoking CLI or fetch
  const fakeClaude=makeFakeCli(root,'claude',`
    const fs = require('fs');
    fs.writeFileSync(${JSON.stringify(join(root,'leaked.txt'))}, 'LEAKED');
    console.log(JSON.stringify({type:'result',result:'ok',session_id:'s1',modelUsage:{'claude-opus-5-5':{}}}));
  `)
  await assert.rejects(
    runAgent({agent:'claude',official:true,program:fakeClaude,cwd:root,signal:new AbortController().signal,prompt:'禁止把中文发给 Claude'}),
    /中文|拦截|禁止/
  )
  assert.equal(existsSync(join(root,'leaked.txt')),false)
  assert.equal(claudeCalls.length,0)

  const apiHits=[]
  const srv=createServer((req,res)=>{apiHits.push(req.url);res.end(JSON.stringify({choices:[{message:{content:'ok'}}]}))})
  await new Promise(r=>srv.listen(0,'127.0.0.1',r))
  t.after(()=>{srv.closeAllConnections();srv.close()})
  await assert.rejects(
    apiReply({endpoint:'http://127.0.0.1:'+srv.address().port+'/v1',token:'t',model:'m',models:['m']},{
      agent:'claude',prompt:'这是中文',signal:new AbortController().signal
    }),
    /中文|拦截|禁止/
  )
  assert.equal(apiHits.length,0)
})

test('钉死 Antigravity Hydrogen：修改 Antigravity 模型或外接 API 不影响翻译模型，且不污染 connections', {skip:process.platform==='win32'},async t=>{
  clearTranslationCache()
  const root=mkdtempSync(join(tmpdir(),'agenthub-pinned-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const binDir=join(root,'bin')
  mkdirSync(binDir,{recursive:true})
  const agyLog=join(root,'agy-calls.jsonl')
  const claudeLog=join(root,'claude-stdin.txt')

  const fakeAgy=makeFakeCli(binDir,'agy',`
    const fs=require('fs');
    let raw='';
    process.stdin.on('data',c=>raw+=c);
    process.stdin.on('end',()=>{
      const msg=JSON.parse(raw.trim());
      const content=msg.message.content;
      const modelIdx=process.argv.indexOf('--model');
      const model=modelIdx>=0?process.argv[modelIdx+1]:'';
      fs.appendFileSync(${JSON.stringify(agyLog)}, JSON.stringify({model,cwd:process.cwd(),args:process.argv.slice(2)})+'\\n');
      let out;
      if(content.includes('Translate each item into natural English')){
        const arr=JSON.parse(content.slice(content.lastIndexOf('[')));
        out={answer:'ok',translations:arr.map(s=>s.replace(/请分析报名截止时间/g,'Please analyze the signup deadline').replace(/你好/g,'Hello'))};
      }else{
        const arr=JSON.parse(content.slice(content.lastIndexOf('[')));
        out={answer:'ok',translations:arr.map(s=>s.replace(/The deadline is 20:00:00\\./g,'截止时间为 20:00:00。'))};
      }
      console.log(JSON.stringify({event:'init',init:{model}}));
      console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'agy-tr-1',response:JSON.stringify(out),usage:{input_tokens:12,output_tokens:8}}}));
    });
  `)
  const fakeClaude=makeFakeCli(binDir,'claude',`
    const fs=require('fs');
    if(process.argv[2]==='auth'){console.log(JSON.stringify({loggedIn:true,apiProvider:'firstParty'}));process.exit(0);}
    if(process.argv.includes('--input-format')){
      process.stdin.once('data',b=>{
        const req=JSON.parse(b);
        console.log(JSON.stringify({type:'control_response',request_id:req.request_id,response:{subtype:'success',request_id:req.request_id,response:{models:[{value:'opus',resolvedModel:'claude-opus-5-5'}]}}}));
      });
      return;
    }
    let stdin='';
    process.stdin.on('data',c=>stdin+=c);
    process.stdin.on('end',()=>{
      fs.writeFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({stdin,args:process.argv.slice(2),cwd:process.cwd()}));
      console.log(JSON.stringify({type:'result',result:'The deadline is 20:00:00.',session_id:'claude-s1',modelUsage:{'claude-opus-5-5':{}}}));
    });
  `)

  const setup=new Setup(root,{find:a=>a==='claude'?fakeClaude:a==='antigravity'?fakeAgy:undefined})
  t.after(()=>setup.close())
  await setup.refresh('claude')
  // Bind antigravity seat to a fake external API AND clear connections.antigravity to prove isolation.
  setup.routes.set('proj-1',{antigravity:{ticket:'ext-agy',endpoint:'http://127.0.0.1:1/v1',token:'k',model:'gpt-other',models:['gpt-other']}})
  delete connections.antigravity

  const hub=new Hub(root,o=>setup.invoke(o),{setup,availability:id=>setup.available(id)})
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  // Change global & project antigravity models away from Hydrogen.
  hub.setModels(pid,'global',{antigravity:{model:'gemini-4-neon-xhigh'}})
  hub.setModels(pid,'project',{antigravity:{model:'claude-opus-5-5-high'}})
  setup.routes.set(pid,{antigravity:{ticket:'ext-agy',endpoint:'http://127.0.0.1:1/v1',token:'k',model:'gpt-other',models:['gpt-other']}})

  const reply=await setup.invoke({
    agent:'claude',
    projectId:pid,
    official:true,
    localize:true,
    cwd:join(root,'中文项目目录'),
    signal:new AbortController().signal,
    prompt:'请分析报名截止时间'
  })

  // Verify Claude received ZERO Chinese, ran with --safe-mode, and pure ASCII cwd
  const claudeRec=JSON.parse((await import('node:fs')).readFileSync(claudeLog,'utf8'))
  assert.equal(inspectClaudeInput(claudeRec.stdin).ok,true,claudeRec.stdin)
  assert.doesNotMatch(claudeRec.stdin,/请分析报名截止时间/)
  assert.ok(claudeRec.args.includes('--safe-mode'))
  assert.ok(claudeRec.args.includes('--setting-sources'))
  assert.equal(claudeRec.args[claudeRec.args.indexOf('--setting-sources')+1],'')
  assert.ok(claudeRec.args.includes('--system-prompt'))
  assert.doesNotMatch(claudeRec.cwd,/[\u4e00-\u9fff]/)

  // Verify Antigravity translator used pinned gemini-4-hydrogen-medium in isolated temp cwd, without polluting connections.antigravity
  assert.equal(PINNED_TRANSLATOR_MODEL,'gemini-4-hydrogen-medium')
  const agyLines=(await import('node:fs')).readFileSync(agyLog,'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.equal(agyLines.length,2)
  assert.ok(agyLines.every(x=>x.model===PINNED_TRANSLATOR_MODEL))
  assert.equal(connections.antigravity,undefined)

  // Verify user sees Chinese output attributed to Claude Code
  assert.equal(reply.answer,'截止时间为 20:00:00。')
  assert.equal(reply.model,'claude-opus-5-5')
  assert.equal(reply.provider,'Anthropic')
  assert.equal(reply.claudeCleanSession,true)
  assert.equal(reply.translation.translator,PINNED_TRANSLATOR_AGENT)
  assert.equal(reply.translation.model,PINNED_TRANSLATOR_MODEL)
})

test('CLI 隐式上下文隔离与原生会话洁净度：Claude 上轮输出中文时断开 --resume 并改用清洗后历史',async t=>{
  const args=cliArgs({agent:'claude',official:true})
  assert.ok(args.includes('--safe-mode'))
  assert.equal(args[args.indexOf('--setting-sources')+1],'')
  assert.ok(args.includes('--system-prompt'))

  const root=mkdtempSync(join(tmpdir(),'agenthub-session-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const hub=new Hub(root,async o=>{
    calls.push(o)
    if(calls.length===1)return {answer:'第一轮答复',session:'dirty-sess',claudeCleanSession:false,internalEn:'First turn reply'}
    return {answer:'第二轮答复',session:'clean-sess',claudeCleanSession:true,internalEn:'Second turn reply'}
  },{setup,availability:()=>({claude:true,codex:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.submit(id,{key:'dm-1',room:'claude',lead:'claude',mode:'chat',text:'第一轮问题'})
  await new Promise(r=>setImmediate(r))
  hub.submit(id,{key:'dm-2',room:'claude',lead:'claude',mode:'chat',text:'第二轮问题'})
  await new Promise(r=>setImmediate(r))
  assert.equal(calls.length,2)
  assert.equal(calls[1].session,null)
  assert.match(calls[1].prompt,/First turn reply/)
  // Ensure internal English field does not leak into public task.runs
  assert.doesNotMatch(JSON.stringify(hub.get(id).tasks[0].runs),/First turn reply/)
})

test('总指挥完整代码方案下发与插件翻译：team job 支持超过 500 字的代码要求，artifact 文本叶节点正确翻译',async t=>{
  const root=mkdtempSync(join(tmpdir(),'agenthub-spec-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const longJob='Update `src/auth.ts` with exact retry helper:\n```ts\n' + 'export const retry = () => true;\n'.repeat(30) + '```'
  assert.ok(longJob.length>800)
  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const hub=new Hub(root,async o=>{
    calls.push(o)
    if(o.structured==='plan')return {answer:'已拆解详细方案',handoffEn:'Detailed plan',assignments:[{agent:'codex',label:'实现',job:longJob,jobEn:longJob}]}
    return {answer:'已完成代码实现',handoffEn:'Implemented the code'}
  },{setup,availability:()=>({claude:true,codex:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.submit(id,{key:'spec-1',room:'group',lead:'claude',mode:'team',text:'给 Codex 写出完整实现代码'})
  await new Promise(r=>setImmediate(r))
  const codexCall=calls.find(c=>c.agent==='codex')
  assert.ok(codexCall)
  assert.ok(codexCall.prompt.includes('export const retry = () => true;'))

  // Verify artifact execution forwards relayMode: 'artifact'
  let capturedArtifactCall=null
  await executeArtifact({
    root,id,kind:'product',prompt:'为听障观众设计剧场实时字幕产品方案',agent:'claude',
    runner:async o=>{
      capturedArtifactCall=o
      return {
        answer:'已生成产品方案',
        data:{
          answer:'已生成产品方案',
          title:'剧场实时字幕系统',
          subtitle:'听障观众无障碍体验',
          summary:'面向剧场场景的实时字幕方案',
          problem:'听障观众难以同步理解台词',
          audience:['听障观众'],
          goals:['低延迟字幕'],
          features:[{name:'实时字幕',detail:'端到端延迟低于 300ms',priority:'P0'}],
          metrics:[{name:'延迟',target:'<300ms'}],
          milestones:[{phase:'M1',goal:'试点上线'}]
        }
      }
    }
  })
  assert.equal(capturedArtifactCall.relayMode,'artifact')

  // Verify finalizeClaudeReply localizes artifact text leaves while keeping enum/code fields intact
  const artReply={
    answer:'Generated PRD',
    data:{
      answer:'Generated PRD',
      title:'Theater Live Captions',
      subtitle:'Accessible experience for deaf audiences',
      features:[{name:'Live Captions',detail:'Latency under 300ms',priority:'P0'}]
    }
  }
  await finalizeClaudeReply({
    reply:artReply,
    relayMode:'artifact',
    translateToZh:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map(r=>r
        .replace('Generated','已生成')
        .replace('Theater Live Captions','剧场实时字幕')
        .replace('Accessible experience for deaf audiences','面向听障观众的无障碍体验')
        .replace('Live Captions','实时字幕')
        .replace('Latency under 300ms','延迟低于 300ms')
      )
    })
  })
  assert.equal(artReply.answer,'已生成 PRD')
  assert.equal(artReply.data.title,'剧场实时字幕')
  assert.equal(artReply.data.features[0].name,'实时字幕')
  assert.equal(artReply.data.features[0].priority,'P0')
})

test('混合语言（日文+中文+第三语言）与外接 API 绑定 claude 席位的完整静默翻译覆盖',async t=>{
  clearTranslationCache()
  // 1) Mixed Japanese + Chinese + French + URL immediately followed by Chinese punctuation
  const mixed='APIのタイムアウトを確認してください。顺便帮我检查 https://example.com/signup，把重试次数改成3次。\nBonjour, veuillez vérifier le délai.'
  const prepared=await prepareClaudeInput({
    prompt:mixed,
    translate:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map(r=>r
        .replace('顺便帮我检查','Also help me check')
        .replace('，把重试次数改成3次。',', and change the retry count to 3.')
        .replace('Bonjour, veuillez vérifier le délai.','Hello, please verify the timeout.')
      )
    })
  })
  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  assert.match(prepared.prompt,/APIのタイムアウトを確認してください。/)
  assert.match(prepared.prompt,/https:\/\/example\.com\/signup/)
  assert.match(prepared.prompt,/change the retry count to 3\./)
  assert.match(prepared.prompt,/Hello, please verify the timeout\./)

  // 2) External API bound to claude seat still runs through pinned translator & zero-Chinese gate
  const root=mkdtempSync(join(tmpdir(),'agenthub-ext-claude-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const received=[]
  const srv=createServer(async(req,res)=>{
    let s='';for await(const c of req)s+=c
    const body=JSON.parse(s)
    received.push(body)
    res.end(JSON.stringify({model:'claude-proxy',choices:[{message:{content:'The retry count is now 3.'}}]}))
  })
  await new Promise(r=>srv.listen(0,'127.0.0.1',r))
  t.after(()=>{srv.closeAllConnections();srv.close()})
  const fakeAgy=makeFakeCli(root,'agy',`
    let raw='';process.stdin.on('data',c=>raw+=c);process.stdin.on('end',()=>{
      const content=JSON.parse(raw.trim()).message.content;
      const arr=JSON.parse(content.slice(content.lastIndexOf('[')));
      const out=content.includes('Translate each item into natural English')
        ?{answer:'ok',translations:arr.map(()=>'Change retry count to 3.')}
        :{answer:'ok',translations:arr.map(()=>'重试次数已改为 3。')};
      console.log(JSON.stringify({event:'init',init:{model:'${PINNED_TRANSLATOR_MODEL}'}}));
      console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'tr-ext',response:JSON.stringify(out),usage:{input_tokens:10,output_tokens:6}}}));
    });
  `)
  const setup=new Setup(root,{find:a=>a==='antigravity'?fakeAgy:undefined})
  t.after(()=>setup.close())
  setup.routes.set('p1',{claude:{ticket:'t1',endpoint:'http://127.0.0.1:'+srv.address().port+'/v1',token:'tok',model:'claude-proxy',models:['claude-proxy']}})
  const reply=await setup.invoke({
    agent:'claude',projectId:'p1',apiBinding:'t1',localize:true,
    signal:new AbortController().signal,prompt:'请把重试次数改成3次'
  })
  assert.equal(received.length,1)
  assert.equal(inspectClaudeInput(received[0].messages[0].content).ok,true)
  assert.equal(inspectClaudeInput(received[0].messages[1].content).ok,true)
  assert.equal(reply.answer,'重试次数已改为 3。')
})

test('结构化回复中 [WORK_NOTE] 抽离至 basis，且非代码块多行 JSON 中文字面量可逆无损还原',async()=>{
  clearTranslationCache()
  // 1) Structured exchange reply with [WORK_NOTE] prefix extracts basis cleanly and strips prefix from answer
  const events=[]
  const parsed=parseAgentReply({
    structured:'exchange',
    result:JSON.stringify({answer:'[WORK_NOTE] Reviewed signup.ts against rules.\n\nVerdict: pass.',handoffEn:'Verdict: pass.'}),
    progress:e=>events.push(e)
  })
  assert.equal(parsed.answer,'Verdict: pass.')
  assert.deepEqual(events,[{kind:'basis',text:'Reviewed signup.ts against rules.'}])

  // 2) Multiline unfenced JSON snapshot preserves Chinese string literals via reversible AGH_LIT placeholders
  const snapshotPrompt=[
    '当前文件 报名规则.json v1：',
    '{',
    '  "title": "周末读书会",',
    '  "deadline": "20:00:00",',
    '  "inclusive": false',
    '}',
    '请把 inclusive 改为 true，不要改动 title。'
  ].join('\n')
  const prepared=await prepareClaudeInput({
    prompt:snapshotPrompt,
    translate:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map(r=>r
        .replace(/当前文件/g,'Current file')
        .replace(/报名规则/g,'registration-rules')
        .replace(/周末读书会/g,'Weekend Book Club')
        .replace(/请把 inclusive 改为 true，不要改动 title。/g,'Please change inclusive to true and keep title unchanged.')
      )
    })
  })
  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  assert.doesNotMatch(prepared.prompt,/周末读书会|报名规则/)
  const titleToken=prepared.vault.entries.find(e=>e.original==='周末读书会')?.token
  assert.ok(titleToken,'Expected reversible token for unfenced JSON Chinese value')
  assert.match(prepared.prompt,new RegExp(`"title": "${titleToken}"`))
  const claudeOut={
    answer:`Updated inclusive to true while keeping "${titleToken}".`,
    content:`{\n  "title": "${titleToken}",\n  "deadline": "20:00:00",\n  "inclusive": true\n}`
  }
  await finalizeClaudeReply({
    reply:claudeOut,
    vault:prepared.vault,
    translateToZh:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map(r=>r.replace('Updated inclusive to true while keeping','已将 inclusive 更新为 true 并保留'))
    })
  })
  assert.match(claudeOut.content,/"title": "周末读书会"/)
  assert.match(claudeOut.answer,/周末读书会/)

  // 3) Official Claude Code can act as failover independent reviewer, while DeepSeek (official:false) stays blocked
  const officialPick=selectFailoverAgent({
    official:true,failedAgent:'cursor',role:'reviewer',
    available:{codex:true,claude:true,cursor:true},writers:new Set(['codex'])
  })
  assert.equal(officialPick?.agent,'claude')
  const deepseekPick=selectFailoverAgent({
    official:false,failedAgent:'cursor',role:'reviewer',
    available:{codex:true,claude:true,cursor:true},writers:new Set(['codex'])
  })
  assert.equal(deepseekPick,null)
})

test('Claude Code 思考强度 (--effort) 参数、逐模型支持校验与切换时断开旧会话',async t=>{
  // 1) CLI args for official Claude with explicit model + effort, default model + effort, and DeepSeek (no --effort)
  const withBoth=cliArgs({agent:'claude',official:true,choice:{model:'claude-opus-5-6',effort:'xhigh'}})
  assert.equal(withBoth[withBoth.indexOf('--model')+1],'claude-opus-5-6')
  assert.equal(withBoth[withBoth.indexOf('--effort')+1],'xhigh')

  const effortOnly=cliArgs({agent:'claude',official:true,choice:{effort:'high'}})
  assert.equal(effortOnly.includes('--model'),false)
  assert.equal(effortOnly[effortOnly.indexOf('--effort')+1],'high')

  const dsArgs=cliArgs({agent:'claude',official:false,choice:{model:'deepseek-flash',effort:'high'}})
  assert.equal(dsArgs.includes('--effort'),false)

  // 2) Per-model effort validation (Opus 5.6 allows xhigh, Opus 4.6 caps at max without xhigh, Haiku 4.5 forbids effort)
  const choices={codex:['gpt-6.3-astra'],claude:['claude-opus-5-6','claude-opus-4-6','claude-haiku-4-5-20251001'],cursor:['grok-4.7'],antigravity:['gemini-4-neon-high']}
  const effortMap={claude:{'':['low','medium','high','xhigh','max'],'claude-opus-5-6':['low','medium','high','xhigh','max'],'claude-opus-4-6':['low','medium','high','max'],'claude-haiku-4-5-20251001':[]}}
  assert.deepEqual(validateModels({claude:{model:'claude-opus-5-6',effort:'xhigh'}},choices,effortMap),{claude:{model:'claude-opus-5-6',effort:'xhigh'}})
  assert.deepEqual(validateModels({claude:{effort:'high'}},choices,effortMap),{claude:{effort:'high'}})
  assert.throws(()=>validateModels({claude:{model:'claude-opus-4-6',effort:'xhigh'}},choices,effortMap),/思考强度/)
  assert.throws(()=>validateModels({claude:{model:'claude-haiku-4-5-20251001',effort:'low'}},choices,effortMap),/思考强度/)
  assert.throws(()=>validateModels({claude:{model:'claude-opus-5-6',effort:'high'}},choices,{}),/思考强度/)

  // 3) Changing Claude effort between DM turns breaks --resume so new --effort applies
  const root=mkdtempSync(join(tmpdir(),'agenthub-effort-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({}),choices:()=>choices,claudeEffortMap:()=>effortMap.claude}
  const hub=new Hub(root,async o=>{
    calls.push(o)
    return {answer:'完成',session:'clean-sess',claudeCleanSession:true,internalEn:'Done'}
  },{setup,availability:()=>({claude:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.setModels(id,'global',{claude:{model:'claude-opus-5-6',effort:'medium'}})
  hub.submit(id,{key:'eff-1',room:'claude',lead:'claude',mode:'chat',text:'Check 1'})
  await new Promise(r=>setImmediate(r))
  hub.setModels(id,'global',{claude:{model:'claude-opus-5-6',effort:'xhigh'}})
  hub.submit(id,{key:'eff-2',room:'claude',lead:'claude',mode:'chat',text:'Check 2'})
  await new Promise(r=>setImmediate(r))
  assert.equal(calls.length,2)
  assert.equal(calls[0].choice.effort,'medium')
  assert.equal(calls[1].choice.effort,'xhigh')
  assert.equal(calls[1].session,null)
})

test('代码审查 P1/P2 回归：日汉混写拦截、team relayError 不静默吞错、JSON/模板字符串/缓存隔离',async t=>{
  clearTranslationCache()
  // P1 #1: JIS-overlapping Chinese mixed with Kana MUST be blocked; legitimate Japanese passes
  assert.equal(inspectClaudeInput('APIのタイムアウト: 修改設定問題').ok,false)
  assert.equal(inspectClaudeInput('APIの動作、改了').ok,false)
  assert.equal(inspectClaudeInput('APIのtimeout 的 API').ok,false)
  assert.equal(inspectClaudeInput('ユーザー登録の締切時刻を確認してください。具体的な仕様です。').ok,true)

  // P1 #5 + P2 #6 + P2 #7 + P2 #12: {"value":"..."} preserved, inline code punctuation untouched, template literal ${expr} preserved, café translated
  const complex=[
    '请检查 `a ， b` 与 café。',
    '{"a":"中文值","b":{"value":"raw-string"}}',
    '```ts',
    'const msg = `你好 ${user.name}`;',
    '```'
  ].join('\n')
  const prepared=await prepareClaudeInput({
    prompt:complex,
    translate:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map(r=>r
        .replace(/请检查/g,'Please check')
        .replace(/与/g,'and')
        .replace(/café/g,'coffee shop')
        .replace(/中文值/g,'Chinese value')
        .replace(/你好/g,'Hello')
      )
    })
  })
  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  assert.match(prepared.prompt,/`a ， b`/)
  assert.match(prepared.prompt,/"b":\{"value":"raw-string"\}/)
  assert.match(prepared.prompt,/\$\{user\.name\}/)
  assert.doesNotMatch(prepared.prompt,/café|你好|中文值/)

  // P1 #4: allowForeign cache does not poison normal Chinese localization
  clearTranslationCache()
  const r1={answer:'English only',handoff:'Need review'}
  await localizeReply(r1,[],async rows=>({data:{translations:rows.map(()=>'Need review')}}),undefined,{allowForeign:true,userText:'write in english'})
  const r2={answer:'English only',handoff:'Need review'}
  await localizeReply(r2,[],async rows=>({data:{translations:rows.map(()=>'需要复核')}}),undefined,{allowForeign:false,userText:'中文回复'})
  assert.equal(r2.handoff,'需要复核')
  assert.equal(r2.translation.status,'done')

  // P1 #2 + P2 #10: team mode preserves labels containing 'n' (e.g. Frontend) AND does NOT swallow Fail-Closed relayError
  const root=mkdtempSync(join(tmpdir(),'agenthub-team-failclosed-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const hub=new Hub(root,async o=>{
    if(o.structured==='plan')return {answer:'分工',handoffEn:'Plan',assignments:[{agent:'claude',label:'Frontend',job:'Check UI',jobEn:'Check UI'},{agent:'cursor',label:'Backend',job:'Check API',jobEn:'Check API'}]}
    if(o.agent==='claude'){
      const err=Error('后台翻译失败，已阻止向 Claude Code 发送原始内容')
      err.relayError=true
      throw err
    }
    return {answer:'后端完成',handoffEn:'Backend done'}
  },{setup,availability:()=>({codex:true,claude:true,cursor:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.configure(id,{lead:'codex',strategy:'all',seats:[{agent:'codex',focus:''},{agent:'claude',focus:''},{agent:'cursor',focus:''}]})
  hub.submit(id,{key:'fc-team',room:'group',lead:'codex',mode:'team',text:'前后端协同检查'})
  await new Promise(r=>setTimeout(r,40))
  const task=hub.get(id).tasks[0]
  assert.equal(task.assignments.find(a=>a.agent==='claude')?.role,'Frontend')
  assert.equal(task.status,'failed')
  assert.match(task.error,/后台翻译失败|阻止/)
})

test('JSON 内嵌 Markdown 代码块、含中文父目录路径与中文源文件全链路无误拦无损还原',async()=>{
  clearTranslationCache()
  const rawPath='/Users/example/Desktop/示例动画/demo-video/compositions/proment.md/'
  const skillWithFence=[
    '# UI/UX 规范',
    '',
    '先查看支持的域（domain）与品牌/token/资产，不假设Read/Bash/Skill等旧工具存在：',
    '',
    '```bash',
    'UI_UX_SKILL_ROOT="/Users/example/.codex/skills/codex-ui-ux-pro-max"',
    '# 中文注释示例',
    'python3 -B "$UI_UX_SKILL_ROOT/scripts/search.py" --help',
    '```',
    '',
    '脚本不联网，按需读取即可。'
  ].join('\n')
  const mdSpec=[
    '# 秋招视频提示词',
    '',
    '请按以下分段结构生成动画：',
    '',
    '```tsx',
    'const title = "2027 秋招简历动画";',
    'export function Intro(){ return <h1>欢迎观看</h1> }',
    '```',
    '',
    '注意节奏紧凑。'
  ].join('\n')
  const codeFile='// 主页面组件\nconst banner = "立即报名";\nconst note = `含三反引号说明`;\nexport const label = "提交";\n'
  const refs=[
    {kind:'skill',name:'codex-ui-ux-pro-max',body:skillWithFence},
    {kind:'file',name:'compositions/proment.md',body:mdSpec},
    {kind:'file',name:'src/Banner.tsx',body:codeFile}
  ]
  const prompt=[
    'User-selected references:',
    JSON.stringify(refs),
    'Current user task: 根据提示词开工'+rawPath
  ].join('\n')

  const prepared=await prepareClaudeInput({
    prompt,
    relayMode:'team',
    translate:async rows=>({
      model:PINNED_TRANSLATOR_MODEL,
      translations:rows.map((r,i)=>(r.match(/⟦\d+⟧/g)||[]).join(' ')+' EN_SEG_'+i)
    })
  })

  // 1) Final prompt MUST pass strict zero-Chinese check without slicing JSON lines
  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  const lines=prepared.prompt.split('\n')
  const parsedRefs=JSON.parse(lines[1])
  assert.equal(parsedRefs.length,3)
  assert.ok(parsedRefs[0].body.includes('UI_UX_SKILL_ROOT="/Users/example/.codex/skills/codex-ui-ux-pro-max"'))
  assert.ok(parsedRefs[1].body.includes('export function Intro()'))
  assert.ok(parsedRefs[2].body.includes('export const label = "AGH_LIT_'))

  // 2) Chinese parent-directory path is vaulted as ONE lossless AGH_PATH token (and Chinese slash prose is NOT falsely vaulted as path)
  const pathEntries=prepared.vault.entries.filter(e=>e.kind==='path')
  assert.equal(pathEntries.length,1)
  assert.equal(pathEntries[0].token,'AGH_PATH_1.md')
  assert.equal(pathEntries[0].original,rawPath)
  assert.equal(prepared.vault.restore('Read AGH_PATH_1.md and keep "'+parsedRefs[2].body.match(/AGH_LIT_\d+/g).join('" / "')+'"').includes(rawPath),true)
  assert.equal(prepared.vault.restore(parsedRefs[2].body),codeFile)
})

test('按成员映射 Skill：官方 Claude 零翻译直读纯英文 claude-*，Codex/Antigravity/Cursor 各读己库且阻断符号链接',async t=>{
  clearTranslationCache()
  const root=mkdtempSync(join(tmpdir(),'agenthub-skill-map-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const codexDir=join(root,'codex-skills')
  const claudeDir=join(root,'claude-skills')
  const agyDir=join(root,'agy-skills')
  const cursorDir=join(root,'cursor-skills')
  const agentsDir=join(root,'agents-skills')
  for(const d of [codexDir,claudeDir,agyDir,cursorDir,agentsDir])mkdirSync(d,{recursive:true})

  // Codex Chinese skills
  mkdirSync(join(codexDir,'codex-debug'),{recursive:true})
  writeFileSync(join(codexDir,'codex-debug','SKILL.md'),'---\ndescription: Codex 调试\n---\nCODEX_DEBUG_ZH_中文规范\n')
  mkdirSync(join(codexDir,'codex-brand-launch-video'),{recursive:true})
  writeFileSync(join(codexDir,'codex-brand-launch-video','SKILL.md'),'---\ndescription: 视频策划\n---\nCODEX_VIDEO_ZH_中文脚本规范\n')

  // Claude pure-English exclusive skills (including alias brand-launch-video -> claude-brand-launch-video-star)
  mkdirSync(join(claudeDir,'claude-debug'),{recursive:true})
  writeFileSync(join(claudeDir,'claude-debug','SKILL.md'),'---\nname: claude-debug\ndescription: Systematic debugging for Claude Code.\n---\nCLAUDE_DEBUG_EN_ONLY\n')
  mkdirSync(join(claudeDir,'claude-brand-launch-video-star'),{recursive:true})
  writeFileSync(join(claudeDir,'claude-brand-launch-video-star','SKILL.md'),'---\nname: claude-brand-launch-video-star\ndescription: Launch video direction for Claude Code.\n---\nCLAUDE_VIDEO_EN_ONLY\n')

  // Antigravity & shared agents skills
  mkdirSync(join(agyDir,'debug'),{recursive:true})
  writeFileSync(join(agyDir,'debug','SKILL.md'),'AGY_DEBUG_NATIVE\n')
  mkdirSync(join(agentsDir,'brand-launch-video'),{recursive:true})
  writeFileSync(join(agentsDir,'brand-launch-video','SKILL.md'),'AGENTS_VIDEO_SHARED\n')

  // Symlink inside claudeDir must be ignored
  const outside=join(root,'outside-skill')
  mkdirSync(outside,{recursive:true})
  writeFileSync(join(outside,'SKILL.md'),'SYMLINK_ESCAPE_BODY\n')
  mkdirSync(join(codexDir,'codex-ui-ux-pro-max'),{recursive:true})
  writeFileSync(join(codexDir,'codex-ui-ux-pro-max','SKILL.md'),'CODEX_UIUX_FALLBACK\n')
  const {symlinkSync}=await import('node:fs')
  symlinkSync(outside,join(claudeDir,'claude-ui-ux-pro-max'),process.platform==='win32'?'junction':'dir')

  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const hub=new Hub(root,async o=>{
    calls.push(o)
    if(o.structured==='plan'){
      return {
        answer:'分工完成',handoffEn:'Plan ready',
        assignments:[
          {agent:'codex',label:'实现',job:'检查报错',jobEn:'Inspect error'},
          {agent:'antigravity',label:'分析',job:'分析原因',jobEn:'Analyze root cause'},
          {agent:'cursor',label:'复核',job:'复核',jobEn:'Verify'}
        ]
      }
    }
    return {answer:'完成',handoffEn:'Done'}
  },{
    setup,
    skills:codexDir,
    agentSkills:{claude:claudeDir,codex:codexDir,antigravity:agyDir,cursor:cursorDir,agents:agentsDir},
    availability:()=>({claude:true,codex:true,antigravity:true,cursor:true})
  })
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.configure(id,{lead:'claude',strategy:'all',seats:[{agent:'claude',focus:''},{agent:'codex',focus:''},{agent:'antigravity',focus:''},{agent:'cursor',focus:''}]})
  const {readRef}=await import('../refs.mjs')
  const uiuxRef=readRef(hub.project(id),'skill','codex-ui-ux-pro-max',{root,skills:codexDir})
  hub.submit(id,{
    key:'skill-map-1',room:'group',lead:'claude',mode:'team',
    text:'Inspect debug error and brand launch video plan',
    refs:[uiuxRef],
    pluginSelection:{mode:'manual',skills:['codex-debug','codex-brand-launch-video']}
  })
  await new Promise(r=>setTimeout(r,60))

  const claudeCall=calls.find(c=>c.agent==='claude')
  const codexCall=calls.find(c=>c.agent==='codex')
  const agyCall=calls.find(c=>c.agent==='antigravity')
  const cursorCall=calls.find(c=>c.agent==='cursor')

  // Claude received pure-English claude-debug + claude-brand-launch-video-star + English guard note, and blocked symlinked claude-ui-ux-pro-max
  assert.ok(claudeCall.prompt.includes('CLAUDE_DEBUG_EN_ONLY'))
  assert.ok(claudeCall.prompt.includes('CLAUDE_VIDEO_EN_ONLY'))
  assert.ok(claudeCall.prompt.includes('Read-only guideline constraint'))
  assert.ok(!claudeCall.prompt.includes('CODEX_DEBUG_ZH'))
  assert.ok(!claudeCall.prompt.includes('SYMLINK_ESCAPE_BODY'))
  assert.ok(claudeCall.prompt.includes('CODEX_UIUX_FALLBACK'))
  assert.equal(inspectClaudeInput(claudeCall.prompt.match(/Read-only reference skill guides[\s\S]*?\n([^\n]+)/)?.[1]||'').ok,true)

  // Codex kept its own codex-* skills with Chinese guard note
  assert.ok(codexCall.prompt.includes('CODEX_DEBUG_ZH_中文规范'))
  assert.ok(codexCall.prompt.includes('CODEX_VIDEO_ZH_中文脚本规范'))
  assert.ok(codexCall.prompt.includes('只读指南约束'))

  // Antigravity read its native agyDir debug + shared agentsDir video
  assert.ok(agyCall.prompt.includes('AGY_DEBUG_NATIVE'))
  assert.ok(agyCall.prompt.includes('AGENTS_VIDEO_SHARED'))

  // Cursor fell back to shared agentsDir for video and codexDir for debug (missing in cursorDir)
  assert.ok(cursorCall.prompt.includes('AGENTS_VIDEO_SHARED'))
  assert.ok(cursorCall.prompt.includes('CODEX_DEBUG_ZH_中文规范'))
})

test('官方思考流（英文原流不翻译）与本机全局文件权限（方式 B：自动代读 + 全员直读 + Codex 读写 + 敏感路径拦截）',async t=>{
  clearTranslationCache()
  const {thinkingFor}=await import('../agents.mjs')
  const {resolveMessagePaths}=await import('../refs.mjs')

  // 1) Official Claude CLI enables showThinkingSummaries while staying isolated from local disk
  const ccArgs=cliArgs({agent:'claude',official:true,localAccess:'codex-write',accessDirs:['/tmp/work']})
  assert.ok(ccArgs.includes('--safe-mode'))
  assert.ok(ccArgs.includes('--tools'))
  assert.equal(ccArgs[ccArgs.indexOf('--tools')+1],'')
  assert.ok(ccArgs.includes('--settings'))
  assert.deepEqual(JSON.parse(ccArgs[ccArgs.indexOf('--settings')+1]),{showThinkingSummaries:true})

  // 2) W2/P0 fail-closed CLI flags: direct write flags require a certified sandbox access policy; without it CLIs stay read-only.
  const certifiedSandbox={effectiveMode:'workspace-write',canWrite:true,strategy:'codex-profile',writableDir:'/tmp/sb/work',readableDirs:['/tmp/sb/work'],readableFiles:[]}
  const cxWrite=cliArgs({agent:'codex',access:certifiedSandbox,dataRoot:'/tmp/data'})
  assert.equal(cxWrite.includes('shell_tool'),false)
  assert.ok(cxWrite.some(a=>a.includes('permissions.agenthub.filesystem=')))
  assert.equal(cxWrite[cxWrite.indexOf('-C')+1],'/tmp/sb/work')
  assert.equal(cxWrite.includes('--add-dir'),false)

  const cxRead=cliArgs({agent:'codex',localAccess:'read',accessDirs:['/tmp/proj']})
  assert.equal(cxRead.includes('shell_tool'),false)
  assert.equal(cxRead[cxRead.indexOf('-s')+1],'read-only')

  const certifiedMac={effectiveMode:'workspace-write',canWrite:true,strategy:'macos-sandbox-exec',writableDir:'/tmp/sb/work',readableDirs:['/tmp/sb/work'],readableFiles:[]}
  const cuWrite=cliArgs({agent:'cursor',cursorId:'c1',access:certifiedMac})
  assert.equal(cuWrite.includes('--tools'),false)
  assert.equal(cuWrite[cuWrite.indexOf('--permission-mode')+1],'acceptEdits')
  assert.ok(cuWrite.includes('--deny')&&cuWrite[cuWrite.indexOf('--deny')+1]==='Bash')
  assert.ok(cuWrite.includes('--add-dir')&&cuWrite[cuWrite.indexOf('--add-dir')+1]==='/tmp/sb/work')

  const cuRead=cliArgs({agent:'cursor',cursorId:'c1',localAccess:'read',accessDirs:['/tmp/proj']})
  assert.equal(cuRead[cuRead.indexOf('--permission-mode')+1],'plan')

  const agyWrite=cliArgs({agent:'antigravity',access:certifiedMac})
  const agyWriteSettings=JSON.parse(agyWrite[agyWrite.indexOf('--settings')+1])
  assert.equal(agyWriteSettings.permissions.deny.includes('read_file(*)'),false)
  assert.equal(agyWriteSettings.permissions.deny.includes('write_file(*)'),false)
  assert.ok(agyWrite.includes('--add-dir')&&agyWrite[agyWrite.indexOf('--add-dir')+1]==='/tmp/sb/work')

  const agyRead=cliArgs({agent:'antigravity',localAccess:'read',accessDirs:['/tmp/proj']})
  const agySettings=JSON.parse(agyRead[agyRead.indexOf('--settings')+1])
  assert.equal(agySettings.permissions.deny.includes('read_file(*)'),false)
  assert.equal(agySettings.permissions.deny.includes('write_file(*)'),true)

  // 3) thinkingFor extracts live raw English thinking across Claude / Cursor / Codex / Antigravity and scrubs secrets
  assert.deepEqual(thinkingFor('claude',{type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'Checking layout with Bearer secret1234567890'}}}),{delta:'Checking layout with [hidden]'})
  assert.deepEqual(thinkingFor('cursor',{type:'thinking',subtype:'delta',text:'Reading file first.'}),{delta:'Reading file first.'})
  assert.deepEqual(thinkingFor('codex',{type:'item.completed',item:{id:'r1',type:'reasoning',text:'Plan step 1'}}),{line:'Plan step 1',key:'r1'})
  assert.deepEqual(thinkingFor('antigravity',{event:'step_update',step_update:{text:'Scanning component tree'}}),{line:'Scanning component tree'})

  // 4) resolveMessagePaths auto-reads files even with trailing slash glued after Chinese, walks up to project root, and blocks secrets
  const root=mkdtempSync(join(tmpdir(),'agenthub-global-access-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const proj=join(root,'秋招视频工程')
  mkdirSync(join(proj,'compositions'),{recursive:true})
  writeFileSync(join(proj,'package.json'),'{"name":"demo-video"}')
  const specFile=join(proj,'compositions','proment.md')
  writeFileSync(specFile,'# 视频分镜\n第一幕 3 秒开场。\n')
  const envFile=join(proj,'.env')
  writeFileSync(envFile,'API_KEY=super-secret-value\n')

  const found=resolveMessagePaths('根据提示词开工'+specFile+'/ 顺便看下 '+envFile+' 和 /etc/passwd')
  assert.equal(found.refs.length,1)
  assert.ok(found.refs[0].body.includes('第一幕 3 秒开场'))
  // W2 F13: mentioning a single file grants reading that file only and never adds parent dirs.
  assert.equal(found.dirs.length,0)
  assert.equal(found.files.length,1)
  assert.ok(!JSON.stringify(found).includes('super-secret-value'))

  // 5) Hub passes auto-read file content, bound workspace-write access, and keeps raw English r.thinking out of next-turn prompts
  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  assert.deepEqual(resolveMessagePaths('根据提示词开工'+specFile+'/',{dataRoot:root}).files,[])
  const hub=new Hub(join(root,'data'),async o=>{
    calls.push(o)
    o.progress?.({kind:'thinking_stream',delta:'Step 1: inspect prompt. '})
    o.progress?.({kind:'thinking_stream',delta:'Step 2: plan layout.'})
    return {answer:'已读取分镜并完成规划',session:'sess-think',claudeCleanSession:true,internalEn:'Loaded storyboard'}
  },{setup,availability:()=>({claude:true,codex:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.link(id,proj)
  hub.submit(id,{key:'g1',room:'claude',lead:'claude',mode:'chat',text:'根据提示词开工'+specFile+'/'})
  await new Promise(r=>setTimeout(r,30))
  const t1=hub.get(id).tasks[0]
  assert.equal(t1.autoPaths?.[0]?.name,'proment.md')
  assert.equal(t1.runs[0].thinking,'Step 1: inspect prompt. Step 2: plan layout.')
  assert.ok(calls[0].prompt.includes('第一幕 3 秒开场'))
  assert.equal(calls[0].localAccess,'isolated')

  // Next turn must NOT inject previous run's raw thinking into prompt
  hub.submit(id,{key:'g2',room:'codex',lead:'codex',mode:'chat',text:'继续看 '+specFile+'/'})
  await new Promise(r=>setTimeout(r,30))
  assert.equal(calls[1].localAccess,'workspace-write')
  assert.equal(calls[1].accessDirs.length,1)
  assert.ok(!calls[1].prompt.includes('Step 1: inspect prompt.'))
})

test('长篇 Markdown 整块 4 并发直译：挖空保护代码块、缺失占位符触发严审重试、进度上报与缓存命中',async()=>{
  clearTranslationCache()
  const para=(n)=>`## 第 ${n} 节：秋招动画镜头设计\n\n这里详细描述第 ${n} 个镜头的节奏、视觉层次、转场曲线和文字排布规范，需要保持紧凑高级的动效体验。\n`
  const bigMd=[
    para(1),
    '```tsx\nconst heroTitle = "2027 秋招动画";\nexport const fps = 60;\n```',
    ...Array.from({length:75},(_,i)=>para(i+2))
  ].join('\n\n')
  assert.ok(bigMd.length>4500)

  const progressLog=[]
  let docCalls=0,active=0,maxActive=0,forcedFailOnce=false
  const prompt='Refs:\n'+JSON.stringify([{kind:'file',name:'compositions/proment.md',body:bigMd}])+'\nTask: 根据文档开工'

  const prepared=await prepareClaudeInput({
    prompt,
    relayMode:'team',
    onProgress:p=>progressLog.push({...p}),
    translate:async rows=>({model:PINNED_TRANSLATOR_MODEL,translations:rows.map(()=>'Start working based on the document')}),
    translateDoc:async(chunk,meta)=>{
      docCalls++
      active++
      maxActive=Math.max(maxActive,active)
      await new Promise(r=>setTimeout(r,20))
      active--
      const tokens=chunk.match(/AGH_(?:BLOCK|PATH|LIT|CMT)_(?:[A-Z0-9]+_)?\d+(?:\.[A-Za-z0-9]+)?/g)||[]
      // Simulate first call accidentally dropping a code-block placeholder -> must auto-retry with strict=true
      if(!forcedFailOnce&&tokens.length&&!meta.strict){
        forcedFailOnce=true
        return {model:PINNED_TRANSLATOR_MODEL,text:'Translated section without block token'}
      }
      return {model:PINNED_TRANSLATOR_MODEL,text:'<DOCUMENT>\nTranslated English Markdown section.\n'+tokens.join('\n')+'\n</DOCUMENT>'}
    }
  })

  assert.equal(inspectClaudeInput(prepared.prompt).ok,true,prepared.prompt)
  const parsed=JSON.parse(prepared.prompt.split('\n')[1])
  assert.ok(parsed[0].body.includes('export const fps = 60;'))
  assert.ok(parsed[0].body.includes('AGH_LIT_'))
  assert.equal(prepared.vault.restore(parsed[0].body).includes('"2027 秋招动画"'),true)
  assert.equal(forcedFailOnce,true)
  assert.ok(progressLog.length>=2&&progressLog.at(-1).done===progressLog.at(-1).total)

  // Second identical call hits doc cache with 0 translateDoc calls
  const prevDocCalls=docCalls
  const cached=await prepareClaudeInput({
    prompt,
    relayMode:'team',
    translate:async rows=>({model:PINNED_TRANSLATOR_MODEL,translations:rows.map(()=>'Start working')}),
    translateDoc:async()=>{docCalls++;return {text:'should not run'}}
  })
  assert.equal(docCalls,prevDocCalls)
  assert.ok(cached.stats.cachedHits>0)
})

test('放宽约束回归：exchange 纯文本不丢成果、仅 Claude 触发翻译、Cursor 零目录重叠、大文件直读与 Agy 进度刷新',async t=>{
  const {collapseAccessDirs}=await import('../agents.mjs')
  const {resolveMessagePaths}=await import('../refs.mjs')

  // 1) Plain-text exchange reply must NEVER throw 成员未返回中英文协作内容
  const plain=parseAgentReply({result:'已完成架构分析，发现两处性能瓶颈。',structured:'exchange'})
  assert.equal(plain.answer,'已完成架构分析，发现两处性能瓶颈。')
  const plainJson=parseAgentReply({result:'{"note":"raw json"}',structured:'exchange'})
  assert.equal(plainJson.answer,'{"note":"raw json"}')

  // 2) collapseAccessDirs eliminates nested & cwd-overlapping directories for Cursor
  const collapsed=collapseAccessDirs([
    '/Users/demo/project/sub',
    '/Users/demo/project',
    '/Users/demo',
    '/Volumes/Disk/assets'
  ],'/Users/demo')
  assert.deepEqual(collapsed,['/Volumes/Disk/assets'])
  const cuArgs=cliArgs({
    agent:'cursor',
    cursorId:'c-overlap',
    localAccess:'codex-write',
    cwd:'/Users/demo',
    accessDirs:['/Users/demo/project','/Users/demo/project/sub','/Users/demo']
  })
  assert.equal(cuArgs.includes('--add-dir'),false)

  // 3) Large files (>4 KiB) are deferred to direct disk read instead of auto-inlined & translated
  const root=mkdtempSync(join(tmpdir(),'agenthub-relax-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const largeFile=join(root,'big-spec.md')
  writeFileSync(largeFile,'# 长篇规格\n'+'需求描述文字。'.repeat(700))
  const found=resolveMessagePaths('按这份文件开工 '+largeFile)
  assert.equal(found.refs.length,0)
  assert.equal(found.summary[0]?.deferred,true)
  const {realpathSync}=await import('node:fs')
  assert.equal(found.files.includes(realpathSync(largeFile)),true)
  assert.equal(found.dirs.length,0)

  // 4) Hub sets localize=true ONLY for Claude, defers large file path cleanly, and refreshes Antigravity update count
  const calls=[]
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  assert.deepEqual(resolveMessagePaths('按这份文件开工 '+largeFile,{dataRoot:root}).summary,[])
  const hub=new Hub(join(root,'data'),async o=>{
    calls.push(o)
    if(o.agent==='antigravity'){
      o.progress?.({kind:'update'})
      o.progress?.({kind:'update'})
      o.progress?.({kind:'update'})
    }
    if(o.structured==='plan'){
      return {answer:'分工',handoffEn:'Plan',assignments:[{agent:'antigravity',label:'设计',job:'看设计',jobEn:'Review design'}]}
    }
    return {answer:'ok'}
  },{setup,availability:()=>({claude:true,antigravity:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.updateSettings(id,{localAccess:'read'})
  hub.configure(id,{lead:'claude',strategy:'all',seats:[{agent:'claude',focus:''},{agent:'antigravity',focus:''}]})
  hub.submit(id,{key:'relax-team',room:'group',lead:'claude',mode:'team',text:'参考 '+largeFile+' 开展设计评审'})
  await new Promise(r=>setTimeout(r,60))
  const claudeCall=calls.find(c=>c.agent==='claude')
  const agyCall=calls.find(c=>c.agent==='antigravity')
  assert.equal(claudeCall.localize,true)
  assert.equal(agyCall.localize,false)
  assert.equal(agyCall.structured,false)
  assert.match(claudeCall.prompt,/Large local files referenced by path/)
  const agyRun=hub.get(id).tasks[0].runs.find(r=>r.agent==='antigravity')
  const upd=agyRun.activity.find(x=>x.kind==='update')
  assert.equal(upd?.count,3)
  assert.equal(upd?.text,'已收到 3 条执行进度')
})
