import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {
  inspectClaudeInput,
  prepareClaudeInput,
  finalizeClaudeReply,
  localizeReply,
  createPlaceholderVault,
  loadSessionVaultEntries,
  saveSessionVaultEntries,
  clearTranslationCache
} from '../claude-relay.mjs'
import {cliArgs,safeClaudeCwd} from '../agents.mjs'
import {Setup} from '../setup.mjs'
import {Hub} from '../hub.mjs'
import {detectDisagreement} from '../team.mjs'
import {validateOrchestrationPlan} from '../orchestration.mjs'

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..')

// W3 behavioral tests for Claude zero-Chinese relay, failover, and team orchestration (F14-F16, F22-F23, F26, F28-F29, F35-F38).

test('F14: 4+ contiguous Han chars without directly adjacent hiragana are caught and translated even when katakana or spaced kana appears nearby', () => {
  // 6-character JIS-overlapping Chinese phrase followed by a katakana word MUST be blocked (F14 + R11).
  const sample1=inspectClaudeInput('仕様変更確認 テスト')
  assert.equal(sample1.ok,false,'4+ Han chars separated from katakana must not pass as Japanese')
  const sample2=inspectClaudeInput('システム仕様変更確認テスト')
  assert.equal(sample2.ok,false,'katakana touching 4+ Han chars does not exempt it')
  const sample3=inspectClaudeInput('仕様変更確認 です')
  assert.equal(sample3.ok,false,'hiragana separated by space does not exempt 4+ Han chars')
  // Genuine Japanese with hiragana directly touching the Kanji compound passes cleanly.
  const naturalJa=inspectClaudeInput('仕様変更を確認して修正してください。')
  assert.equal(naturalJa.ok,true,'natural Japanese with directly touching hiragana passes')
})

test('F15: each translated output restores with its own placeholder vault and strips vault metadata before teammate handoff', async () => {
  clearTranslationCache()
  // Outer prompt vault has AGH_LIT_1 = "提交按钮"
  const outerVault=createPlaceholderVault({sessionKey:'outer-s1'})
  outerVault.add('lit','提交按钮')

  // Claude answers in Chinese naming a DIFFERENT button ("取消按钮") in quotes.
  const reply={answer:'请更新「取消按钮」的样式并检查布局。'}
  await finalizeClaudeReply({
    reply,
    vault:outerVault,
    translateToEn:async rows=>({translations:rows.map(r=>r.replace(/请更新/g,'Please update ').replace(/的样式并检查布局。?/g,' styling and check layout.').replace(/取消按钮/g,'Cancel button').replace(/[「」]/g,'"'))}),
    translateToZh:undefined
  })
  assert.ok(typeof reply.internalEn==='string'&&reply.internalEn.includes('取消按钮'),'must restore inner vault value (取消按钮), not outer vault value (提交按钮)')
  assert.equal(reply.internalEn.includes('提交按钮'),false,'must never corrupt with outer vault value')
  assert.equal(reply.internalEn.includes('[Local Opaque Placeholder Map'),false,'must strip placeholder map before teammate handoff')
})

test('F16: placeholders are unique per session, collision-checked against source input, and persisted locally with the Claude session', t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f16-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  // Turn 1 in session A
  const v1=createPlaceholderVault({sessionKey:'sess-A',avoidText:'User typed AGH_LIT_1 literally'})
  const tok1=v1.add('lit','第一个按钮')
  assert.notEqual(tok1,'AGH_LIT_1','must not collide with literal AGH_LIT_1 in user input')
  saveSessionVaultEntries(root,'sess-A',v1)

  // Turn 2 in session A reloads persisted entries so turn-1 tokens still restore accurately
  const reloaded=loadSessionVaultEntries(root,'sess-A')
  const v2=createPlaceholderVault({sessionKey:'sess-A',existingEntries:reloaded})
  const tok2=v2.add('lit','第二个按钮')
  assert.notEqual(tok1,tok2,'turn 2 must get a distinct token')
  assert.equal(v2.restore(`Compare ${tok1} and ${tok2}`),'Compare 第一个按钮 and 第二个按钮')

  // Distinct session B gets distinct tagged tokens
  const vB=createPlaceholderVault({sessionKey:'sess-B'})
  const tokB=vB.add('lit','第三个按钮')
  assert.notEqual(tokB,tok1)
})

test('F22: translator automatically fails over across Antigravity -> Codex (--ephemeral) -> Cursor and reports status', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f22-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const setup=new Setup(root,{find:a=>a==='antigravity'?'/mock/agy':a==='codex'?'/mock/codex':undefined})
  t.after(()=>setup.close())

  const tried=[]
  const mockInvoke=async opts=>{
    tried.push(opts.agent)
    if(opts.agent==='antigravity')throw Error('quota exceeded')
    return {data:{translations:['Translated via Codex']},model:'codex-mock'}
  }
  const res=await setup.runPinnedTranslator(['需要翻译'],{direction:'en'},undefined,mockInvoke)
  assert.deepEqual(tried,['antigravity','codex'],'must fail over from antigravity to codex')
  assert.equal(res.data.translations[0],'Translated via Codex')
  assert.equal(setup.translatorInfo().lastUsed,'codex')
  assert.equal(setup.translatorInfo().failoverReady,true)
})

test('F23: English sentences containing accented Latin words (Jose, naive) pass without false third-language refusal', async () => {
  clearTranslationCache()
  let calls=0
  const msg='Please ask José to review this naïve retry logic before merging.'
  const prepared=await prepareClaudeInput({
    prompt:msg,
    translate:async()=>{calls++;throw Error('should not translate valid English with accented loanwords')}
  })
  assert.equal(calls,0,'valid English with 1-2 accented words must not trigger paid translation')
  assert.equal(prepared.prompt,msg)
})

test('F26: completed steps in _resume survive server restart when a running task becomes interrupted', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f26-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  let hub=new Hub(root,async()=>({session:'s1',answer:'ok'}))
  const id=hub.list()[0].id
  const p=hub.project(id)
  p.tasks.push({
    id:'t-f26',key:'k-f26',room:'group',lead:'claude',mode:'team',text:'work',at:Date.now(),
    status:'running',runs:[{id:'r1',agent:'codex',role:'开发',status:'done',answer:'finished step'}],
    _resume:{completedSteps:[{sig:'s1',agent:'codex',role:'开发',reply:{answer:'finished step'}}]}
  })
  hub.save(p,{immediate:true})
  hub.close()

  hub=new Hub(root,async()=>({session:'s1',answer:'ok'}))
  t.after(()=>hub.close())
  const rawTask=hub.project(id).tasks.find(x=>x.id==='t-f26')
  assert.equal(rawTask.status,'interrupted')
  assert.equal(rawTask._resume?.completedSteps?.length,1,'completed steps must survive restart for resume')
})

test('F28: safeClaudeCwd guarantees a pure-ASCII directory even when os.tmpdir() contains Han characters', () => {
  const dir=safeClaudeCwd('proj-1',{baseTmp:'/tmp/用户中文目录/Temp',platform:'darwin'})
  assert.equal(/\p{Script=Han}/u.test(dir),false,'Claude cwd must never contain Han characters')
  assert.match(dir,/^[\x20-\x7E]+$/,'Claude cwd must be pure ASCII')
})

test('F29: pure-English group requests to official Claude incur zero translator calls for built-in instructions', async t => {
  clearTranslationCache()
  const root=mkdtempSync(join(tmpdir(),'agenthub-f29-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const setup={claudeOfficial:()=>true,bindings:()=>({}),selected:()=>({})}
  const claudePrompts=[]
  const hub=new Hub(root,async o=>{
    if(o.agent==='claude')claudePrompts.push(o.prompt)
    if(o.structured==='plan')return {answer:'Plan ready',handoffEn:'Plan ready',assignments:[{agent:'codex',label:'impl',job:'Implement cache',jobEn:'Implement cache'}]}
    return {answer:'Implemented cache cleanly',handoffEn:'Implemented cache cleanly'}
  },{setup,availability:()=>({claude:true,codex:true})})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.configure(id,{lead:'claude',strategy:'all',seats:[{agent:'claude',focus:'lead'},{agent:'codex',focus:'code'}]})
  // Use an English project name/file to confirm built-in group prompts contain zero Chinese for official Claude.
  const p=hub.project(id)
  p.name='API Service';p.file='spec.md';p.versions=[{n:1,content:'API spec v1',hash:'h1',at:1}]
  hub.save(p)

  hub.submit(id,{key:'en-only',mode:'team',room:'group',lead:'claude',text:'Design and implement an in-memory cache.'})
  await wait(80)
  assert.ok(claudePrompts.length>=2,'expected Claude chair + review/summary prompts')
  for(const pr of claudePrompts){
    let trCalls=0
    await prepareClaudeInput({prompt:pr,translate:async()=>{trCalls++;return {translations:[]}}})
    assert.equal(trCalls,0,'pure-English group prompt to official Claude should need 0 translator calls: '+pr.slice(0,200))
  }
})

test('F35: negated disagreement phrases ("no objection", "no disagreement", "没有异议") do not trigger extra debate rounds', () => {
  assert.equal(detectDisagreement([
    {agent:'codex',answer:'Implemented feature cleanly.'},
    {agent:'cursor',answer:'No objection from me, looks good.'}
  ]),null)
  assert.equal(detectDisagreement([
    {agent:'codex',answer:'方案已定稿。'},
    {agent:'cursor',answer:'我没有异议，也没有分歧，完全同意。'}
  ]),null)
  assert.equal(detectDisagreement([
    {agent:'codex',answer:'方案 A'},
    {agent:'cursor',answer:'有异议，存在竞态风险',disagree:false}
  ]),null,'explicit structured disagree=false overrides regex')
  assert.ok(detectDisagreement([
    {agent:'codex',answer:'方案 A'},
    {agent:'cursor',answer:'我反对该方案，存在并发覆盖风险'}
  ]),'real disagreement still triggers debate')
})

test('F36: merging visual worker plans preserves and joins each worker spec', () => {
  const plan=validateOrchestrationPlan({
    answer:'visual plan',
    workers:[
      {agent:'codex',scope:'update header',spec:'Use 16px padding and crisp contrast.',files:['index.html']},
      {agent:'cursor',scope:'update footer',spec:'Align links right and keep 1px border.',files:[]}
    ],
    assertions:[{selector:'header',op:'count',value:'1'}]
  },{
    available:{codex:true,cursor:true,antigravity:true},
    lead:'antigravity',
    peer:'cursor',
    allFiles:['index.html','style.css'],
    linkedFiles:['index.html','style.css']
  })
  assert.equal(plan.workers.length,1)
  assert.ok(plan.workers[0].spec.includes('16px padding'))
  assert.ok(plan.workers[0].spec.includes('Align links right'))
})

test('F37: Codex translator/temporary invocations pass --ephemeral', () => {
  const tmpArgs=cliArgs({agent:'codex',temporary:true,localAccess:'isolated'})
  assert.equal(tmpArgs.includes('--ephemeral'),true)
  const normArgs=cliArgs({agent:'codex',temporary:false,localAccess:'isolated'})
  assert.equal(normArgs.includes('--ephemeral'),false)
})

test('F38: README.md and docs/claude-lead-plan.md accurately describe official Claude lead, workspace-write, and current translator model', () => {
  const readme=readFileSync(join(ROOT,'README.md'),'utf8')
  const plan=readFileSync(join(ROOT,'docs','claude-lead-plan.md'),'utf8')
  assert.match(readme,/Anthropic 官方账号/)
  assert.match(readme,/sandbox-exec/)
  assert.match(plan,/gemini-4-hydrogen-medium/)
})

test('P2-2/P3-4/P3-5: tagged AGH placeholders are shielded during ZH localization, literal AGH_BLOCK_1 is safe, and cached glosses are not re-translated', async () => {
  clearTranslationCache()
  // P2-2: Session-tagged token AGH_LIT_ABE633_1 must be shielded as ⟦0⟧ and fail closed if translator drops/corrupts it.
  const badReply={answer:'Update AGH_LIT_ABE633_1 button now.'}
  await localizeReply(badReply,[],async()=>({translations:['立即更新按钮。']}))
  assert.equal(badReply.translation?.status,'failed','corrupted/missing tagged AGH token must fail localization instead of marking done')

  const goodReply={answer:'Update AGH_LIT_ABE633_1 button now.'}
  await localizeReply(goodReply,[],async rows=>({translations:rows.map(r=>r.replace('Update ','立即更新 ').replace(' button now.',' 按钮。'))}))
  assert.equal(goodReply.translation?.status,'done')
  assert.ok(goodReply.answer.includes('AGH_LIT_ABE633_1'))

  // P3-5: Vault entries that already have an English gloss from an earlier turn must NOT be re-translated.
  const sentRows=[]
  const priorEntries=[{kind:'lit',token:'AGH_LIT_AA11BB_1',original:'提交按钮',ext:'',glossSource:'提交按钮',gloss:'Submit button'}]
  const prep=await prepareClaudeInput({
    prompt:'请保持 AGH_LIT_AA11BB_1 对齐。',
    existingVaultEntries:priorEntries,
    sessionKey:'sess-p35',
    translate:async rows=>{
      sentRows.push(...rows)
      return {translations:rows.map(r=>r.replace('请保持 ','Please keep ').replace(' 对齐。',' aligned.'))}
    }
  })
  assert.equal(sentRows.includes('提交按钮'),false,'cached vault gloss must NOT be re-sent to translator')
  assert.ok(prep.prompt.includes('Submit button'))
})
