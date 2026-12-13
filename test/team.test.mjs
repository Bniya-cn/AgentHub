import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {Hub} from '../hub.mjs'
import {normalizeVisualInput,scanStaticProject,detectVisualFramework,validateOrchestrationPlan} from '../orchestration.mjs'
import {threeWayMerge,computeAgentStats,rankAgents,isQuotaError,detectDisagreement,extractHelpRequest} from '../team.mjs'
import {mergeWorkerChanges} from '../autonomous.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const PNG_BYTES=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(64,3)])

async function waitTask(getTask,ms=15000){
  const end=Date.now()+ms
  while(Date.now()<end){
    const t=getTask()
    if(t&&!['queued','running'].includes(t.status))return t
    await sleep(25)
  }
  throw Error('等待任务超时')
}

function git(cwd,args,opts={}){
  return execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,...opts}).trim()
}

function initGitRepo(dir){
  mkdirSync(dir,{recursive:true})
  git(dir,['init'])
  git(dir,['config','user.name','Test User'])
  git(dir,['config','user.email','test@example.com'])
  git(dir,['checkout','-B','main'])
}

function makeViteReactRepo(root){
  const dir=join(root,'vite-react-app')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'src'),{recursive:true})
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'vite-react-demo',
    private:true,
    dependencies:{react:'^19.0.0','react-dom':'^19.0.0'},
    devDependencies:{vite:'^6.0.0','@vitejs/plugin-react':'^4.0.0'}
  },null,2)+'\n')
  writeFileSync(join(dir,'index.html'),'<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n')
  writeFileSync(join(dir,'src','main.tsx'),"import {App} from './App'\nexport default App\n")
  writeFileSync(join(dir,'src','App.tsx'),`export function App() {
  return (
    <main>
      <h1 id="hero-title">旧 React 标题</h1>
      <button id="cta-btn">旧按钮</button>
    </main>
  )
}
`)
  writeFileSync(join(dir,'src','App.css'),`#hero-title { font-size: 20px; color: #222222; }\n`)
  return dir
}

function makeViteVueRepo(root){
  const dir=join(root,'vite-vue-app')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'src'),{recursive:true})
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'vite-vue-demo',
    dependencies:{vue:'^3.5.0'},
    devDependencies:{vite:'^6.0.0','@vitejs/plugin-vue':'^5.0.0'}
  },null,2)+'\n')
  writeFileSync(join(dir,'index.html'),'<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n')
  writeFileSync(join(dir,'src','App.vue'),'<template><h1 id="vue-title">旧 Vue 标题</h1></template>\n<style>#vue-title{font-size:18px;}</style>\n')
  return dir
}

function makeViteSvelteRepo(root){
  const dir=join(root,'vite-svelte-app')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'src'),{recursive:true})
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'vite-svelte-demo',
    devDependencies:{vite:'^6.0.0',svelte:'^5.0.0','@sveltejs/vite-plugin-svelte':'^4.0.0'}
  },null,2)+'\n')
  writeFileSync(join(dir,'index.html'),'<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n')
  writeFileSync(join(dir,'src','App.svelte'),'<script>let label = "旧 Svelte 按钮";</script>\n<button id="sv-btn">{label}</button>\n')
  return dir
}

function makeNextRepo(root){
  const dir=join(root,'next-app')
  mkdirSync(join(dir,'.git'),{recursive:true})
  mkdirSync(join(dir,'app'),{recursive:true})
  writeFileSync(join(dir,'package.json'),JSON.stringify({
    name:'next-demo',
    dependencies:{next:'^15.0.0',react:'^19.0.0','react-dom':'^19.0.0'}
  },null,2)+'\n')
  // Intentionally NO index.html in a Next.js App Router repository.
  writeFileSync(join(dir,'app','layout.tsx'),`import './globals.css'\nexport default function RootLayout({ children }: { children: any }) { return <html><body>{children}</body></html> }\n`)
  writeFileSync(join(dir,'app','page.tsx'),`export default function HomePage() {
  return (
    <main>
      <h1 id="next-title">旧 Next 首页</h1>
      <p id="next-status">待更新</p>
    </main>
  )
}
`)
  writeFileSync(join(dir,'app','globals.css'),`#next-title { font-size: 22px; color: #111111; }\n`)
  return dir
}

test('框架对接：支持 Vite React/Vue/Svelte 与无 index.html 的 Next（虚拟 index.html），读取真组件源码、分工修改与 visual 验收返工',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-fw-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  const reactRepo=makeViteReactRepo(root)
  const vueRepo=makeViteVueRepo(root)
  const svelteRepo=makeViteSvelteRepo(root)
  const nextRepo=makeNextRepo(root)

  // Direct integration against sibling framework.mjs (no custom detector override) across all 4 frameworks.
  const realReactFw=detectVisualFramework(reactRepo,'index.html')
  assert.equal(realReactFw?.kind,'vite-react')
  assert.ok(realReactFw?.files.includes('src/App.tsx'))
  const realVueFw=detectVisualFramework(vueRepo,'index.html')
  assert.equal(realVueFw?.kind,'vite-vue')
  assert.ok(realVueFw?.files.includes('src/App.vue'))
  const realSvelteFw=detectVisualFramework(svelteRepo,'index.html')
  assert.equal(realSvelteFw?.kind,'vite-svelte')
  assert.ok(realSvelteFw?.files.includes('src/App.svelte'))
  const realNextNormEmpty=normalizeVisualInput({entry:''},nextRepo)
  assert.equal(realNextNormEmpty.entry,'index.html')
  assert.equal(realNextNormEmpty.framework?.kind,'next')
  assert.equal(realNextNormEmpty.framework?.virtualEntry,true)
  assert.ok(realNextNormEmpty.framework?.files.includes('app/page.tsx'))
  const realNextNormSlash=normalizeVisualInput({entry:'/'},nextRepo)
  assert.equal(realNextNormSlash.entry,'index.html')
  assert.equal(realNextNormSlash.framework?.kind,'next')
  assert.equal(realNextNormSlash.framework?.virtualEntry,true)
  const realNextScan=scanStaticProject(nextRepo,'index.html')
  assert.ok(realNextScan.linkedFiles.includes('app/page.tsx'))
  assert.ok(realNextScan.linkedFiles.includes('app/globals.css'))

  // Verify Vite Vue and Vite Svelte component scanning via injected detectFramework contract too.
  const vueDetector=(repoDir)=>({kind:'vite-vue',root:repoDir,files:['src/App.vue']})
  const svelteDetector=(repoDir)=>({kind:'vite-svelte',root:repoDir,files:['src/App.svelte']})
  const vueNorm=normalizeVisualInput({entry:'index.html'},vueRepo,{detectFramework:vueDetector})
  assert.equal(vueNorm.framework?.kind,'vite-vue')
  assert.deepEqual(vueNorm.framework?.files,['src/App.vue'])
  const vueScan=scanStaticProject(vueRepo,'index.html',{detectFramework:vueDetector})
  assert.ok(vueScan.linkedFiles.includes('src/App.vue'))

  const svNorm=normalizeVisualInput({entry:'index.html'},svelteRepo,{detectFramework:svelteDetector})
  assert.equal(svNorm.framework?.kind,'vite-svelte')
  const svScan=scanStaticProject(svelteRepo,'index.html',{detectFramework:svelteDetector})
  assert.ok(svScan.linkedFiles.includes('src/App.svelte'))

  // Security guard: root escaping repoDir must be rejected; static repo without framework still rejects missing entry and '/'.
  assert.throws(()=>detectVisualFramework(reactRepo,'index.html',()=>({kind:'vite-react',root:root,files:['src/App.tsx']})),/超出/)
  assert.throws(()=>normalizeVisualInput({entry:'missing.html'},reactRepo,{detectFramework:()=>null}),/找不到/)
  assert.throws(()=>normalizeVisualInput({entry:'/'},reactRepo,{detectFramework:()=>null}),/HTML/)

  // Next.js without index.html on disk must accept virtual index.html and surface real app/page.tsx & app/globals.css.
  assert.equal(existsSync(join(nextRepo,'index.html')),false)
  const nextDetector=(repoDir,entry)=>{
    assert.equal(entry,'index.html')
    return {kind:'next',root:repoDir,files:['app/page.tsx','app/globals.css','app/layout.tsx']}
  }
  const nextNorm=normalizeVisualInput({entry:'index.html',pick:{selector:'#next-title',tag:'h1',text:'旧 Next 首页'}},nextRepo,{detectFramework:nextDetector})
  assert.equal(nextNorm.entry,'index.html')
  assert.equal(nextNorm.framework?.kind,'next')
  assert.equal(nextNorm.framework?.virtualEntry,true)
  const nextScan=scanStaticProject(nextRepo,'index.html',{detectFramework:nextDetector})
  assert.ok(nextScan.linkedFiles.includes('app/page.tsx'))
  assert.ok(nextScan.linkedFiles.includes('app/globals.css'))

  // End-to-end visual flow on Next.js (no index.html): visualStart -> submit -> planner reads app/page.tsx & app/globals.css ->
  // parallel component edits -> visual check fails attempt 1 -> automatic rework passes attempt 2 -> independent review -> approve & undo.
  let previewStartEntry='',previewStartFramework=null
  let plannerSawPageTsx=false,plannerSawGlobalsCss=false
  let claudeAttempts=0,visualChecks=0
  const fakePreview={
    async start({entry,framework}){
      previewStartEntry=entry
      previewStartFramework=framework
      return {url:'http://127.0.0.1:49201/'+entry,origin:'http://127.0.0.1:49201',nonce:'fw-nonce-1'}
    },
    stop(){return {status:'stopped'}},
    stopAll(){}
  }
  const hub=new Hub(join(root,'data-next'),async o=>{
    if(o.prompt.includes('【阶段：规划分工】')){
      plannerSawPageTsx=o.prompt.includes('旧 Next 首页')&&o.prompt.includes('app/page.tsx')
      plannerSawGlobalsCss=o.prompt.includes('#next-title { font-size: 22px;')&&o.prompt.includes('app/globals.css')
      return {
        answer:'由 Antigravity 更新 Next 页面组件，Claude Code 更新全局样式，Cursor 独立复核。',
        data:{
          answer:'由 Antigravity 更新 Next 页面组件，Claude Code 更新全局样式，Cursor 独立复核。',
          workers:[
            {agent:'antigravity',scope:'更新 Next 首页标题与状态文案',files:['app/page.tsx']},
            {agent:'claude',scope:'调整标题字号到 36px',files:['app/globals.css']}
          ],
          assertions:[
            {selector:'#next-title',op:'text',value:'新版 Next 首页'},
            {selector:'#next-title',op:'css',property:'font-size',value:'36px'}
          ]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】')){
      return {answer:'确认按 Next App Router 源码直接更新组件与样式。'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已读取组件源码。',data:{answer:'已读取组件源码。',read:[],more:false}}
    }
    if(o.agent==='cursor'&&o.prompt.includes('【阶段：复核】')){
      return {answer:'Next 真实组件改动与页面验收一致，通过。',data:{answer:'Next 真实组件改动与页面验收一致，通过。',verdict:'approve'}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      if(o.agent==='antigravity'){
        return {
          answer:'更新 app/page.tsx 标题。',
          data:{
            answer:'更新 app/page.tsx 标题。',
            changes:[{path:'app/page.tsx',edits:[{find:'旧 Next 首页',replace:'新版 Next 首页'},{find:'待更新',replace:'已上线'}]}]
          }
        }
      }
      if(o.agent==='claude'){
        claudeAttempts++
        if(claudeAttempts===1){
          // Attempt 1 leaves 28px to trigger real visual check failure and automatic rework.
          return {
            answer:'先调大到 28px。',
            data:{answer:'先调大到 28px。',changes:[{path:'app/globals.css',content:'#next-title { font-size: 28px; color: #111111; }\n'}]}
          }
        }
        assert.ok(o.prompt.includes('36px'),'rework must receive visual failure evidence')
        return {
          answer:'已修正标题字号为 36px。',
          data:{answer:'已修正标题字号为 36px。',changes:[{path:'app/globals.css',content:'#next-title { font-size: 36px; color: #111111; }\n'}]}
        }
      }
    }
    throw Error('unexpected runner call: '+o.agent)
  },{
    availability:()=>({antigravity:true,claude:true,cursor:true,codex:true}),
    detectFramework:nextDetector,
    visualOptions:{
      preview:fakePreview,
      runVisualCheck:async({root:r,projectId,taskId,entry,changes,attempt})=>{
        visualChecks++
        assert.equal(entry,'index.html','Next visual check still passes virtual index.html')
        const page=changes.find(c=>c.path==='app/page.tsx')
        const css=changes.find(c=>c.path==='app/globals.css')
        const ok=Boolean(page?.after.includes('新版 Next 首页')&&css?.after.includes('36px'))
        const evDir=join(r,projectId,'evidence',taskId)
        mkdirSync(evDir,{recursive:true})
        const shot='next-a'+attempt+'.png'
        writeFileSync(join(evDir,shot),PNG_BYTES)
        return {
          ok,
          summary:ok?'Next 页面验收通过（2/2 断言通过）':'Next 页面验收未通过：#next-title font-size 期望 36px，实测 28px',
          results:[{target:'web',ok,checks:[{label:'#next-title 文本',ok:true},{label:'#next-title 字号 36px',ok}],shots:[{label:'截图',file:shot}],observed:{fontSize:ok?'36px':'28px'},error:ok?'':'字号期望 36px 实测 28px'}]
        }
      }
    }
  })
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.link(id,nextRepo)
  const started=await hub.visualStart(id,{entry:'index.html',confirm:true})
  assert.equal(started.nonce,'fw-nonce-1')
  assert.equal(previewStartEntry,'index.html')
  assert.equal(previewStartFramework?.kind,'next')

  const tid=hub.submit(id,{
    key:'next-vis-1',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:{selector:'#next-title',tag:'h1',text:'旧 Next 首页',styles:{fontSize:'22px'}}},
    confirmTest:true,text:'把 Next 首页标题改成新版 Next 首页并把字号调到 36px'
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(plannerSawPageTsx,true,'planner must read real app/page.tsx source')
  assert.equal(plannerSawGlobalsCss,true,'planner must read real app/globals.css source')
  assert.equal(visualChecks,2,'visual check must fail attempt 1 and pass on rework attempt 2')
  assert.equal(ready.visual.framework?.kind,'next')
  assert.equal(existsSync(join(nextRepo,'index.html')),false,'must never create fake index.html in Next repo')

  hub.decide(id,tid,'approve')
  assert.ok(readFileSync(join(nextRepo,'app','page.tsx'),'utf8').includes('新版 Next 首页'))
  assert.ok(readFileSync(join(nextRepo,'app','globals.css'),'utf8').includes('36px'))
  hub.undo(id,tid)
  assert.ok(readFileSync(join(nextRepo,'app','page.tsx'),'utf8').includes('旧 Next 首页'))
  assert.ok(readFileSync(join(nextRepo,'app','globals.css'),'utf8').includes('22px'))

  // Also confirm Vite React repository flow reads real src/App.tsx and modifies component source cleanly.
  let reactSawAppTsx=false
  const reactHub=new Hub(join(root,'data-react'),async o=>{
    if(o.prompt.includes('【阶段：规划分工】')){
      reactSawAppTsx=o.prompt.includes('旧 React 标题')&&o.prompt.includes('src/App.tsx')
      return {
        answer:'更新 React 组件标题。',
        data:{
          answer:'更新 React 组件标题。',
          workers:[{agent:'antigravity',scope:'更新 React 标题组件',files:['src/App.tsx']}],
          assertions:[{selector:'#hero-title',op:'text',value:'新版 React 标题'}]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】'))return {answer:'确认更新 src/App.tsx。'}
    if(o.prompt.includes('【阶段：探索】'))return {answer:'已读源码。',data:{answer:'已读源码。',read:[],more:false}}
    if(o.prompt.includes('【阶段：复核】'))return {answer:'复核通过。',data:{answer:'复核通过。',verdict:'approve'}}
    return {answer:'更新 React 标题。',data:{answer:'更新 React 标题。',changes:[{path:'src/App.tsx',edits:[{find:'旧 React 标题',replace:'新版 React 标题'}]}]}}
  },{
    availability:()=>({antigravity:true,claude:true,cursor:true,codex:true}),
    detectFramework:repoDir=>({kind:'vite-react',root:repoDir,files:['src/App.tsx','src/App.css']}),
    visualOptions:{
      runVisualCheck:async({changes})=>{
        const ok=Boolean(changes.find(c=>c.path==='src/App.tsx')?.after.includes('新版 React 标题'))
        return {ok,summary:ok?'通过':'失败',results:[{target:'web',ok,checks:[{label:'React 标题',ok}],shots:[],observed:{},error:ok?'':'标题不符'}]}
      }
    }
  })
  t.after(()=>reactHub.close())
  const rid=reactHub.list()[0].id
  reactHub.link(rid,reactRepo)
  const rtid=reactHub.submit(rid,{
    key:'react-vis-1',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:{selector:'#hero-title',tag:'h1',text:'旧 React 标题'}},
    confirmTest:true,text:'把 React 标题改为新版 React 标题'
  })
  const reactReady=await waitTask(()=>reactHub.get(rid).tasks.find(x=>x.id===rtid))
  assert.equal(reactReady.status,'approval',reactReady.error||'')
  assert.equal(reactSawAppTsx,true,'Vite React planner must read real src/App.tsx component source')
  reactHub.decide(rid,rtid,'approve')
  assert.ok(readFileSync(join(reactRepo,'src','App.tsx'),'utf8').includes('新版 React 标题'))
})

test('动态分配：按能力、成本与历史成功率动态打分并避开高失败率成员，始终保留独立复核人',()=>{
  const historyTasks=[
    {id:'h1',runs:[
      {agent:'codex',status:'failed',estimatedUSD:0.08,error:'编译未通过'},
      {agent:'claude',status:'done',estimatedUSD:0.002}
    ]},
    {id:'h2',runs:[
      {agent:'codex',status:'failed',estimatedUSD:0.09,error:'测试未通过'},
      {agent:'claude',status:'done',estimatedUSD:0.002}
    ]},
    {id:'h3',runs:[
      {agent:'codex',status:'failed',estimatedUSD:0.08,error:'语法错误'},
      {agent:'claude',status:'done',estimatedUSD:0.003},
      {agent:'cursor',status:'done',estimatedUSD:0.01}
    ]},
    {id:'h4',runs:[
      {agent:'codex',status:'failed',estimatedUSD:0.07,error:'返工失败'},
      {agent:'claude',status:'done',estimatedUSD:0.002},
      {agent:'cursor',status:'done',estimatedUSD:0.01}
    ]}
  ]
  const stats=computeAgentStats(historyTasks,{})
  assert.ok(stats.claude.successRate>stats.codex.successRate)
  assert.ok(stats.claude.costScore>stats.codex.costScore)

  const ranked=rankAgents({
    available:{codex:true,claude:true,cursor:true,antigravity:true},
    domain:'simple',
    role:'worker',
    stats
  })
  assert.equal(ranked[0].agent,'claude','high success rate + low cost + simple affinity should rank Claude first')
  assert.equal(ranked.at(-1).agent,'codex','repeated failures + high cost should rank Codex last')

  // validateOrchestrationPlan rebalances 'auto' or unreliable agent based on historical stats while preserving distinct reviewer.
  const plan=validateOrchestrationPlan({
    answer:'动态分工计划',
    workers:[
      {agent:'auto',scope:'简单调整按钮文案与单测校验',files:['src/Button.tsx']},
      {agent:'codex',scope:'调整页面配色与视觉排版',files:['src/Button.css']}
    ],
    assertions:[{selector:'#btn',op:'text',value:'确认'}]
  },{
    available:{codex:true,claude:true,cursor:true,antigravity:true},
    lead:'antigravity',peer:'cursor',allFiles:['src/Button.tsx','src/Button.css'],entry:'index.html',
    agentStats:stats
  })
  assert.equal(plan.workers[0].agent,'claude')
  // Codex has 0/4 historical success rate, so visual task dynamically shifts to Antigravity rather than unreliable Codex.
  assert.equal(plan.workers[1].agent,'antigravity')
  assert.equal(plan.reviewer,'cursor')
  assert.ok(!plan.workers.some(w=>w.agent===plan.reviewer))
})

test('阶段间真实请求协助与讨论分歧：在团队协作与自主开发中触发真实成员对话并记录 t.teamEvents',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-team-collab-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=makeViteReactRepo(root)

  // Verify protocol helpers first.
  assert.deepEqual(extractHelpRequest({helpRequest:{to:'cursor',question:'状态边界怎么处理？'}}),{to:'cursor',question:'状态边界怎么处理？',topic:''})
  assert.ok(detectDisagreement([
    {agent:'antigravity',answer:'建议直接把样式写在内联 style 上。'},
    {agent:'claude',answer:'我不同意写死内联样式，存在分歧，建议改为独立 CSS 类以便响应式复用。'}
  ]))
  assert.equal(detectDisagreement([
    {agent:'antigravity',answer:'输入框提示要简短清晰。'},
    {agent:'claude',answer:'搜索时去除首尾空格。'}
  ]),null)

  let debateTriggered=false,helpTriggered=false,workerSawConsensusAndHelp=false
  const hub=new Hub(join(root,'data'),async o=>{
    if(o.prompt.includes('【阶段：规划分工】')){
      return {
        answer:'由 Antigravity 修改组件，Claude 改样式，Cursor 独立复核。',
        data:{
          answer:'由 Antigravity 修改组件，Claude 改样式，Cursor 独立复核。',
          workers:[
            {agent:'antigravity',scope:'更新 React 标题组件',files:['src/App.tsx']},
            {agent:'claude',scope:'更新 React 样式',files:['src/App.css']}
          ],
          assertions:[{selector:'#hero-title',op:'text',value:'协作后标题'}]
        }
      }
    }
    if(o.prompt.includes('【阶段：交换意见】')){
      if(o.agent==='antigravity')return {answer:'建议直接用内联 style 覆盖标题颜色。'}
      if(o.agent==='claude')return {answer:'我不同意使用内联 style，存在分歧，建议统一放在 App.css 中管理以便维护。'}
      return {answer:'复核将检查样式是否统一放在 CSS 中。'}
    }
    if(o.prompt.includes('【阶段：讨论分歧】')){
      debateTriggered=true
      assert.ok(o.prompt.includes('不同意')||o.prompt.includes('分歧'))
      return {answer:'CONSENSUS_CSS_CLASS：双方达成一致，标题文案在 App.tsx 更新，样式统一保留在 App.css。'}
    }
    if(o.prompt.includes('【阶段：探索】')){
      if(o.agent==='antigravity'){
        // Real inter-stage help request from Antigravity to Codex during exploration.
        return {
          answer:'需要确认组件导出名约束。',
          data:{answer:'需要确认组件导出名约束。',read:[],more:false,helpRequest:{to:'codex',question:'保持命名导出 App 还是改为默认导出？'}}
        }
      }
      return {answer:'已查看样式文件。',data:{answer:'已查看样式文件。',read:[],more:false}}
    }
    if(o.prompt.includes('【阶段：协作协助】')){
      helpTriggered=true
      assert.equal(o.agent,'codex')
      assert.ok(o.prompt.includes('命名导出 App'))
      return {answer:'HELP_ANSWER_NAMED_EXPORT：必须保留命名导出 export function App，因为 main.tsx 以命名方式导入。'}
    }
    if(o.prompt.includes('【阶段：复核】')){
      return {answer:'讨论共识和协助建议均已落实，通过。',data:{answer:'讨论共识和协助建议均已落实，通过。',verdict:'approve'}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      if(o.agent==='antigravity'){
        workerSawConsensusAndHelp=o.prompt.includes('CONSENSUS_CSS_CLASS')&&o.prompt.includes('HELP_ANSWER_NAMED_EXPORT')
        return {answer:'更新组件文案并保留命名导出。',data:{answer:'更新组件文案并保留命名导出。',changes:[{path:'src/App.tsx',edits:[{find:'旧 React 标题',replace:'协作后标题'}]}]}}
      }
      return {answer:'统一在 App.css 调整样式。',data:{answer:'统一在 App.css 调整样式。',changes:[{path:'src/App.css',content:'#hero-title { font-size: 30px; color: #112233; }\n'}]}}
    }
    throw Error('unexpected runner call: '+o.agent+' / '+o.prompt.slice(0,80))
  },{
    availability:()=>({antigravity:true,claude:true,cursor:true,codex:true}),
    detectFramework:repoDir=>({kind:'vite-react',root:repoDir,files:['src/App.tsx','src/App.css']}),
    visualOptions:{
      runVisualCheck:async()=>({ok:true,summary:'通过',results:[{target:'web',ok:true,checks:[{label:'标题一致',ok:true}],shots:[],observed:{},error:''}]})
    }
  })
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.link(id,repo)
  const tid=hub.submit(id,{
    key:'collab-vis',mode:'visual',room:'group',lead:'antigravity',peer:'cursor',
    visual:{entry:'index.html',pick:{selector:'#hero-title',tag:'h1',text:'旧 React 标题'}},
    confirmTest:true,text:'把标题改为协作后标题并优化样式'
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(debateTriggered,true,'real disagreement discussion round must execute')
  assert.equal(helpTriggered,true,'real inter-stage help response must execute')
  assert.equal(workerSawConsensusAndHelp,true,'implementation must receive both consensus and helper reply')

  // Verify structured t.teamEvents for UI display using canonical UI-supported kinds.
  const UI_KINDS=new Set(['plan','assign','discuss','opinion','progress','tool','handoff','test','verify','review','rework','approval','branch','done','warn','error','info'])
  assert.ok(Array.isArray(ready.teamEvents)&&ready.teamEvents.length>=5)
  for(const ev of ready.teamEvents){
    assert.equal(typeof ev.at,'number')
    assert.equal(typeof ev.agent,'string')
    assert.equal(typeof ev.kind,'string')
    assert.ok(UI_KINDS.has(ev.kind),'event kind must map cleanly to UI Chinese label: '+ev.kind)
    assert.equal(typeof ev.message,'string')
    assert.ok(ev.message.length>0)
  }
  assert.ok(ready.teamEvents.some(e=>e.kind==='assign'))
  assert.ok(ready.teamEvents.some(e=>e.kind==='discuss'&&e.message.includes('分歧')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='discuss'&&e.message.includes('共识')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='handoff'&&e.message.includes('请求协助')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='handoff'&&e.message.includes('回应')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='verify'))
  assert.ok(ready.teamEvents.some(e=>e.kind==='review'))

  // Also verify mode:'team' supports real inter-member disagreement discussion & help request.
  let teamDebateCount=0
  const teamHub=new Hub(join(root,'data-team-mode'),async o=>{
    if(o.structured==='plan'){
      return {
        answer:'先拆分接口方案与交互细节。',
        assignments:[
          {agent:'antigravity',label:'交互',job:'提出交互方案'},
          {agent:'claude',label:'工程',job:'评审工程可行性'}
        ]
      }
    }
    if(o.prompt.includes('【阶段：讨论分歧】')){
      teamDebateCount++
      return {answer:'收敛后一致采用渐进式方案。'}
    }
    if(o.prompt.includes('综合各方实际产出')){
      assert.ok(o.prompt.includes('收敛后一致采用渐进式方案'))
      return {answer:'综合分歧讨论后的最终可执行方案。'}
    }
    if(o.agent==='antigravity')return {answer:'建议一次性重构全部页面。'}
    if(o.agent==='claude')return {answer:'我不同意一次性重构，存在分歧，建议分两期渐进替换以控制风险。'}
    return {answer:'完成'}
  },{availability:()=>({codex:true,antigravity:true,claude:true,cursor:true})})
  t.after(()=>teamHub.close())
  const tmid=teamHub.list()[0].id
  const tTask=teamHub.submit(tmid,{
    key:'team-debate-1',room:'group',mode:'team',lead:'codex',
    teamConfig:{lead:'codex',strategy:'all',draft:false,seats:[
      {agent:'codex',focus:'统筹'},{agent:'antigravity',focus:'交互'},{agent:'claude',focus:'工程'}
    ]},
    text:'讨论新版工作台升级方案'
  })
  const teamDone=await waitTask(()=>teamHub.get(tmid).tasks.find(x=>x.id===tTask))
  assert.equal(teamDone.status,'done',teamDone.error||'')
  assert.ok(teamDebateCount>=1,'team mode must run real disagreement discussion when members conflict')
  assert.ok(teamDone.teamEvents.some(e=>e.kind==='discuss'&&e.message.includes('分歧')))
  assert.ok(teamDone.teamEvents.some(e=>e.kind==='discuss'&&e.message.includes('收敛')))
})

test('额度失败自动换人保留上下文，且独立复核人严禁参与写入；无可替换非复核成员时拒绝让复核人写入',async t=>{
  assert.equal(isQuotaError(Error('当前额度已用尽，请更换成员重新派发')),true)
  assert.equal(isQuotaError(Error('Individual quota reached')),true)
  assert.equal(isQuotaError(Error('普通语法错误')),false)

  const root=mkdtempSync(join(tmpdir(),'hub-failover-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=join(root,'repo')
  mkdirSync(join(repo,'.git'),{recursive:true})
  mkdirSync(join(repo,'src'),{recursive:true})
  mkdirSync(join(repo,'test'),{recursive:true})
  writeFileSync(join(repo,'package.json'),'{"type":"module"}\n')
  writeFileSync(join(repo,'src','calc.mjs'),'export const mul = (a, b) => a + b;\n')
  writeFileSync(join(repo,'test','calc.test.mjs'),`import {test} from 'node:test'\nimport assert from 'node:assert/strict'\nimport {mul} from '../src/calc.mjs'\ntest('乘法正确',()=>{assert.equal(mul(3,4),12)})\n`)

  // Scenario A: Writer (antigravity) hits quota during implementing; reviewer is cursor; codex takes over with preserved context.
  // Then reviewer (cursor) hits quota during reviewing; claude (never wrote!) takes over review.
  let replacementSawContext=false
  const writeActors=[],reviewActors=[]
  const hub=new Hub(join(root,'data-a'),async o=>{
    if(o.prompt.includes('【阶段：探索】')){
      return {answer:'已读取 src/calc.mjs，发现误用加法。',data:{answer:'已读取 src/calc.mjs，发现误用加法。',read:['src/calc.mjs'],more:false}}
    }
    if(o.prompt.includes('【阶段：实现】')){
      writeActors.push(o.agent)
      if(o.agent==='antigravity')throw Error('当前额度已用尽，请更换成员重新派发，或等额度恢复后再试。')
      replacementSawContext=o.prompt.includes('a + b')&&o.prompt.includes('自动接手')&&o.prompt.includes('Antigravity')
      return {
        answer:'接手并修复乘法运算。',
        data:{answer:'接手并修复乘法运算。',changes:[{path:'src/calc.mjs',content:'export const mul = (a, b) => a * b;\n'}]}
      }
    }
    if(o.prompt.includes('【阶段：复核】')){
      reviewActors.push(o.agent)
      if(o.agent==='cursor')throw Error('usage limit reached (429)')
      assert.ok(o.prompt.includes('a * b')&&o.prompt.includes('通过 1 / 1'))
      return {answer:'独立复核接手完成，测试通过。',data:{answer:'独立复核接手完成，测试通过。',verdict:'approve'}}
    }
    throw Error('unexpected call: '+o.agent)
  },{availability:()=>({antigravity:true,codex:true,cursor:true,claude:true})})
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.link(id,repo)
  const tid=hub.submit(id,{
    key:'quota-failover-ok',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'把 src/calc.mjs 中的 mul 修复为乘法',confirmTest:true,
    testSuite:{runner:'node-test',files:['test/calc.test.mjs']}
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(replacementSawContext,true,'replacement writer must inherit explored files and continuity context')
  assert.equal(writeActors.includes('cursor'),false,'independent reviewer cursor MUST NEVER participate in writing')
  const finalWriter=writeActors.at(-1)
  const finalReviewer=reviewActors.at(-1)
  assert.ok(finalWriter&&finalWriter!=='antigravity'&&finalWriter!=='cursor')
  assert.ok(finalReviewer&&!writeActors.includes(finalReviewer),'replacement reviewer must NOT be any writer')
  assert.ok(ready.teamEvents.some(e=>e.kind==='warn'&&e.agent==='antigravity'&&e.message.includes('额度')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='handoff'&&e.agent===finalWriter&&e.message.includes('自动接手')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='warn'&&e.agent==='cursor'&&e.message.includes('额度')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='handoff'&&e.agent===finalReviewer&&e.message.includes('自动接手')))

  // Scenario B: Only 2 agents available (antigravity writer + cursor independent reviewer).
  // When antigravity hits quota, cursor MUST NOT be promoted to writer!
  let cursorWrote=false
  const hub2=new Hub(join(root,'data-b'),async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'读完。',data:{answer:'读完。',read:['src/calc.mjs'],more:false}}
    if(o.prompt.includes('【阶段：实现】')){
      if(o.agent==='cursor')cursorWrote=true
      if(o.agent==='antigravity')throw Error('quota exceeded')
      return {answer:'x',data:{answer:'x',changes:[]}}
    }
    return {answer:'ok',data:{answer:'ok',verdict:'approve'}}
  },{availability:()=>({antigravity:true,cursor:true,codex:false,claude:false})})
  t.after(()=>hub2.close())
  const id2=hub2.list()[0].id
  hub2.link(id2,repo)
  const tid2=hub2.submit(id2,{
    key:'quota-no-reviewer-write',room:'group',mode:'autonomous',lead:'antigravity',peer:'cursor',
    text:'修复 mul',confirmTest:true,testSuite:{runner:'node-test',files:['test/calc.test.mjs']}
  })
  const failed=await waitTask(()=>hub2.get(id2).tasks.find(x=>x.id===tid2))
  assert.equal(failed.status,'failed')
  assert.equal(cursorWrote,false,'independent reviewer must never write even when it is the only remaining agent')
  assert.match(failed.error,/独立复核|替代成员/)
  assert.ok(failed.teamEvents.some(e=>e.kind==='error'&&e.agent==='antigravity'))
})

test('同文件三方安全合并：互不冲突改动自动合并通过，冲突精准检测并自动反馈双方返工解决',async t=>{
  const base=[
    '// module header',
    'export function greet(name) {',
    '  return "old-hello " + name;',
    '}',
    '',
    '// separator line',
    '',
    'export function farewell(name) {',
    '  return "old-bye " + name;',
    '}',
    ''
  ].join('\n')
  const left=base.replace('"old-hello "',' "你好 "')
  const right=base.replace('"old-bye "',' "再见 "')

  // Unit: disjoint edits in same file merge cleanly.
  const okMerge=threeWayMerge(base,left,right)
  assert.equal(okMerge.ok,true)
  assert.ok(okMerge.merged.includes('"你好 "'))
  assert.ok(okMerge.merged.includes('"再见 "'))
  assert.equal(okMerge.conflicts.length,0)

  // Unit: identical edits on same line merge cleanly.
  const sameMerge=threeWayMerge(base,left,left)
  assert.equal(sameMerge.ok,true)
  assert.equal(sameMerge.merged,left)

  // Unit: overlapping edits on same line report conflict with exact snippets.
  const leftConflict=base.replace('"old-hello "',' "方案A "')
  const rightConflict=base.replace('"old-hello "',' "方案B "')
  const badMerge=threeWayMerge(base,leftConflict,rightConflict)
  assert.equal(badMerge.ok,false)
  assert.equal(badMerge.merged,null)
  assert.equal(badMerge.conflicts.length,1)
  assert.ok(badMerge.conflicts[0].left.includes('方案A'))
  assert.ok(badMerge.conflicts[0].right.includes('方案B'))

  // Unit: post-merge syntax validation rejects syntactically broken combined JS.
  const root=mkdtempSync(join(tmpdir(),'hub-merge-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=join(root,'repo')
  mkdirSync(join(repo,'.git'),{recursive:true})
  mkdirSync(join(repo,'src'),{recursive:true})
  mkdirSync(join(repo,'test'),{recursive:true})
  writeFileSync(join(repo,'package.json'),'{"type":"module"}\n')
  writeFileSync(join(repo,'src','messages.mjs'),base)
  writeFileSync(join(repo,'test','messages.test.mjs'),`import {test} from 'node:test'
import assert from 'node:assert/strict'
import {greet,farewell} from '../src/messages.mjs'
test('问候正确',()=>{assert.equal(greet('Alice'),'你好 Alice')})
test('告别正确',()=>{assert.equal(farewell('Alice'),'再见 Alice')})
`)

  const mergedRes=mergeWorkerChanges(repo,[
    [{path:'src/messages.mjs',op:'modify',before:base,beforeHash:'a',after:base.replace('"old-hello "',' "你好 "').replace(' "你好 "','"你好 "'),afterHash:'b'}],
    [{path:'src/messages.mjs',op:'modify',before:base,beforeHash:'a',after:base.replace('"old-bye "',' "再见 "').replace(' "再见 "','"再见 "'),afterHash:'c'}]
  ],[{agent:'antigravity',label:'分工1'},{agent:'codex',label:'分工2'}])
  assert.equal(mergedRes.ok,true,mergedRes.problem)
  assert.equal(mergedRes.changes.length,1)
  assert.equal(mergedRes.mergedFiles.length,1)

  // End-to-end Hub parallel dev on shared file:
  // Attempt 1: both workers modify the SAME line (conflict!) -> Hub detects merge conflict, records merge_conflict event, feeds conflict details back.
  // Attempt 2: workers resolve into disjoint edits on src/messages.mjs -> Hub 3-way merges cleanly, records merge_ok event, tests pass, independent reviewer approves!
  let w1Try=0,w2Try=0,sawConflictFeedback=false
  const hub=new Hub(join(root,'data'),async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'已查看 src/messages.mjs',data:{answer:'已查看 src/messages.mjs',read:['src/messages.mjs'],more:false}}
    if(o.agent==='claude'&&o.prompt.includes('【阶段：复核】')){
      assert.ok(o.prompt.includes('你好 ')&&o.prompt.includes('再见 '))
      return {answer:'同文件三方合并准确，全部测试通过。',data:{answer:'同文件三方合并准确，全部测试通过。',verdict:'approve'}}
    }
    if(o.agent==='antigravity'){
      w1Try++
      if(w1Try===1){
        return {answer:'修改 greet',data:{answer:'修改 greet',changes:[{path:'src/messages.mjs',edits:[{find:'"old-hello "',replace:'"你好-A "'}]}]}}
      }
      return {answer:'修正 greet 文案',data:{answer:'修正 greet 文案',changes:[{path:'src/messages.mjs',edits:[{find:'"old-hello "',replace:'"你好 "'}]}]}}
    }
    if(o.agent==='codex'){
      w2Try++
      if(w2Try===1){
        // Intentionally edit the same greet line to trigger a real 3-way merge conflict!
        return {answer:'也误改了 greet',data:{answer:'也误改了 greet',changes:[{path:'src/messages.mjs',edits:[{find:'"old-hello "',replace:'"你好-B "'}]}]}}
      }
      sawConflictFeedback=o.prompt.includes('冲突')&&o.prompt.includes('你好-A')&&o.prompt.includes('你好-B')
      return {answer:'改为只修改 farewell，避免冲突',data:{answer:'改为只修改 farewell，避免冲突',changes:[{path:'src/messages.mjs',edits:[{find:'"old-bye "',replace:'"再见 "'}]}]}}
    }
    throw Error('unexpected call: '+o.agent)
  },{availability:()=>({antigravity:true,codex:true,claude:true,cursor:true})})
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.link(id,repo)
  const tid=hub.submit(id,{
    key:'merge-3way-e2e',room:'group',mode:'autonomous',lead:'antigravity',peer:'claude',
    text:'同时把 greet 改为中文问候并把 farewell 改为中文告别',confirmTest:true,
    testSuite:{runner:'node-test',files:['test/messages.test.mjs']},
    parallelDev:{
      enabled:true,
      allowSharedFiles:true,
      workers:[
        {agent:'antigravity',scope:'修改 greet 函数',files:['src/messages.mjs']},
        {agent:'codex',scope:'修改 farewell 函数',files:['src/messages.mjs']}
      ]
    }
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')
  assert.equal(ready.autonomous.revisions,1)
  assert.equal(sawConflictFeedback,true,'rework must receive exact 3-way merge conflict details')
  assert.equal(ready.autonomous.sharedLedger[0].outcome,'failed-merge')
  assert.equal(ready.autonomous.sharedLedger[1].outcome,'approved')
  assert.ok(ready.teamEvents.some(e=>e.kind==='rework'&&e.message.includes('三方合并冲突')))
  assert.ok(ready.teamEvents.some(e=>e.kind==='progress'&&e.message.includes('src/messages.mjs')&&e.message.includes('合并成功')))

  hub.decide(id,tid,'approve')
  const finalSrc=readFileSync(join(repo,'src','messages.mjs'),'utf8')
  assert.ok(finalSrc.includes('"你好 "'))
  assert.ok(finalSrc.includes('"再见 "'))
})

test('可选独立 Git 分支提交与安全回滚：审批不自动提交，仅批准后发布到新分支、不改当前分支与无关修改，仅安全回退对应提交',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hub-git-branch-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=join(root,'repo')
  initGitRepo(repo)
  mkdirSync(join(repo,'src'),{recursive:true})
  mkdirSync(join(repo,'test'),{recursive:true})
  writeFileSync(join(repo,'package.json'),'{"type":"module"}\n')
  writeFileSync(join(repo,'src','fee.mjs'),'export const fee = n => n < 2 ? 0 : 10;\n')
  writeFileSync(join(repo,'src','other.mjs'),'export const other = "v0";\n')
  writeFileSync(join(repo,'src','staged.mjs'),'export const staged = "v0";\n')
  writeFileSync(join(repo,'test','fee.test.mjs'),`import {test} from 'node:test'\nimport assert from 'node:assert/strict'\nimport {fee} from '../src/fee.mjs'\ntest('含边界',()=>{assert.equal(fee(2),0)})\n`)
  git(repo,['add','.'])
  git(repo,['commit','-m','initial commit'])
  const baseCommit=git(repo,['rev-parse','HEAD'])

  let hub=new Hub(join(root,'data'),async o=>{
    if(o.prompt.includes('【阶段：探索】'))return {answer:'已读 fee.mjs',data:{answer:'已读 fee.mjs',read:['src/fee.mjs'],more:false}}
    if(o.agent==='claude')return {answer:'测试通过',data:{answer:'测试通过',verdict:'approve'}}
    return {answer:'修复边界',data:{answer:'修复边界',changes:[{path:'src/fee.mjs',content:'export const fee = n => n <= 2 ? 0 : 10;\n'}]}}
  },{availability:()=>({antigravity:true,claude:true,codex:true,cursor:true})})
  t.after(()=>hub.close())

  const id=hub.list()[0].id
  hub.link(id,repo)
  const tid=hub.submit(id,{
    key:'git-pub-1',room:'group',mode:'autonomous',lead:'antigravity',peer:'claude',
    text:'让 fee(2) 也返回 0',confirmTest:true,testSuite:{runner:'node-test',files:['test/fee.test.mjs']}
  })
  const ready=await waitTask(()=>hub.get(id).tasks.find(x=>x.id===tid))
  assert.equal(ready.status,'approval',ready.error||'')

  // Before explicit user approval, publishBranch MUST be rejected.
  assert.throws(()=>hub.publishBranch(id,tid,'agenthub/feat-fee'),/批准/)

  // Approve write-back: MUST NOT auto-commit or create any branch!
  hub.decide(id,tid,'approve')
  assert.equal(git(repo,['rev-parse','HEAD']),baseCommit,'decide(approve) must NEVER auto-commit')
  assert.deepEqual(git(repo,['branch','--format=%(refname:short)']).split('\n'),['main'],'decide(approve) must NEVER auto-create a branch')

  // Create unrelated staged change, unrelated unstaged modification, and untracked file in working tree.
  writeFileSync(join(repo,'src','staged.mjs'),'export const staged = "user-staged";\n')
  git(repo,['add','src/staged.mjs'])
  writeFileSync(join(repo,'src','other.mjs'),'export const other = "user-dirty";\n')
  writeFileSync(join(repo,'untracked.txt'),'keep-me\n')

  // Reject unsafe/option-like/reserved/existing branch names.
  assert.throws(()=>hub.publishBranch(id,tid,'-bad-flag'),/分支/)
  assert.throws(()=>hub.publishBranch(id,tid,'feat..bad'),/分支/)
  assert.throws(()=>hub.publishBranch(id,tid,'HEAD'),/分支/)
  assert.throws(()=>hub.publishBranch(id,tid,'feat/-bad'),/分支/)
  assert.throws(()=>hub.publishBranch(id,tid,'main'),/已存在/)

  // Publish approved changes to a brand-new isolated branch.
  const pub=hub.publishBranch(id,tid,'agenthub/feat-fee')
  assert.equal(pub.status,'published')
  assert.equal(pub.branch,'agenthub/feat-fee')
  assert.equal(pub.baseCommit,baseCommit)
  assert.match(pub.commit,/^[0-9a-f]{40,64}$/)
  assert.deepEqual(pub.files,['src/fee.mjs'])

  // Current branch, HEAD, staged index, unstaged file, and untracked file must all be 100% untouched!
  assert.equal(git(repo,['symbolic-ref','--short','HEAD']),'main')
  assert.equal(git(repo,['rev-parse','HEAD']),baseCommit)
  assert.equal(git(repo,['diff','--cached','--name-only']),'src/staged.mjs')
  assert.equal(readFileSync(join(repo,'src','other.mjs'),'utf8'),'export const other = "user-dirty";\n')
  assert.equal(readFileSync(join(repo,'untracked.txt'),'utf8'),'keep-me\n')

  // New branch commit contains ONLY the approved src/fee.mjs change (not staged/other/untracked!).
  const committedFiles=git(repo,['diff-tree','--no-commit-id','--name-only','-r',pub.commit]).split('\n').filter(Boolean)
  assert.deepEqual(committedFiles,['src/fee.mjs'])
  assert.equal(git(repo,['show',pub.commit+':src/fee.mjs']),'export const fee = n => n <= 2 ? 0 : 10;')
  assert.equal(git(repo,['show',pub.commit+':src/staged.mjs']),'export const staged = "v0";')
  assert.equal(git(repo,['show',pub.commit+':src/other.mjs']),'export const other = "v0";')
  assert.equal(git(repo,['rev-parse',pub.commit+'^1']),baseCommit)

  // Duplicate publish is rejected; state survives restart; teamEvents records branch_publish.
  assert.throws(()=>hub.publishBranch(id,tid,'agenthub/feat-fee-2'),/已提交/)
  hub.close()
  hub=new Hub(join(root,'data'),async()=>({answer:'ok'}))
  const reloaded=hub.get(id).tasks.find(x=>x.id===tid)
  assert.equal(reloaded.gitBranch?.commit,pub.commit)
  assert.ok(Number.isFinite(reloaded.gitBranch?.at))
  assert.ok(reloaded.teamEvents.some(e=>e.kind==='branch'&&e.message.includes('提交至独立新分支')))

  // Safe rollback deletes ONLY that published branch commit without touching main or unrelated changes.
  const rb=hub.rollbackBranch(id,tid)
  assert.equal(rb.status,'rolled_back')
  assert.equal(rb.commit,pub.commit)
  assert.throws(()=>git(repo,['rev-parse','--verify','refs/heads/agenthub/feat-fee']))
  assert.equal(git(repo,['symbolic-ref','--short','HEAD']),'main')
  assert.equal(git(repo,['rev-parse','HEAD']),baseCommit)
  assert.equal(git(repo,['diff','--cached','--name-only']),'src/staged.mjs')
  assert.equal(readFileSync(join(repo,'src','other.mjs'),'utf8'),'export const other = "user-dirty";\n')
  assert.equal(readFileSync(join(repo,'untracked.txt'),'utf8'),'keep-me\n')
  assert.ok(hub.get(id).tasks.find(x=>x.id===tid).teamEvents.some(e=>e.kind==='branch'&&e.message.includes('安全回退独立分支')))
  assert.throws(()=>hub.rollbackBranch(id,tid),/没有可回退/)

  // Safety boundary: if external commits land on the published branch, rollbackBranch MUST refuse!
  const pub2=hub.publishBranch(id,tid,'agenthub/feat-fee-ext')
  const baseTree=git(repo,['rev-parse',pub2.commit+'^{tree}'])
  const extraCommit=git(repo,['commit-tree',baseTree,'-p',pub2.commit],{input:'external follow-up commit\n'})
  git(repo,['update-ref','refs/heads/agenthub/feat-fee-ext',extraCommit,pub2.commit])
  assert.throws(()=>hub.rollbackBranch(id,tid),/外部提交|拒绝回退/)
  assert.equal(git(repo,['rev-parse','refs/heads/agenthub/feat-fee-ext']),extraCommit,'external commit on branch must remain intact')
})
