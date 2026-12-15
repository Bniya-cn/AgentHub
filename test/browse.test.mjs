import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,chmodSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'
import {browseForTask,validateBrowseUrl,buildEgoBrowseScript} from '../ego.mjs'

const REPO_ROOT=join(dirname(fileURLToPath(import.meta.url)),'..')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))

// Execute a generated Ego browse script in a sandboxed VM without real network or browser.
async function runBrowseScriptInVm(script,{taskId=42,pageState,gotoError=null,httpStatus=200}){
  const stderrLines=[]
  const createdSpaces=[]
  const actions=[]
  const state=typeof pageState==='function'?pageState:()=>pageState
  const page={
    async goto(targetUrl){
      actions.push({op:'goto',url:targetUrl})
      if(gotoError)throw gotoError
      return {status:()=>httpStatus}
    },
    async waitForSelector(sel){
      actions.push({op:'waitForSelector',sel})
    },
    async evaluate(fn,arg){
      actions.push({op:'evaluate'})
      const snapshot=()=>state()
      const browserEnv={
        arg,
        setTimeout,
        clearTimeout,
        Date,
        Promise,
        get location(){return {href:snapshot().url}},
        get document(){
          const cur=snapshot()
          return {
            title:cur.title,
            readyState:cur.readyState??'complete',
            body:cur.noBody?null:{innerText:cur.text},
            getElementById:id=>cur.hasErrorDom&&id==='main-frame-error'?{id}:null,
            querySelector:sel=>cur.hasErrorDom&&sel.includes('neterror')?{sel}:null
          }
        }
      }
      return await vm.runInNewContext('('+fn.toString()+')(arg)',browserEnv)
    },
    click(){actions.push({op:'click'});throw Error('read-only browse must never click')},
    fill(){actions.push({op:'fill'});throw Error('read-only browse must never fill')},
    press(){actions.push({op:'press'});throw Error('read-only browse must never press')},
    screenshot(){actions.push({op:'screenshot'});throw Error('read-only browse must never screenshot')}
  }
  const sandbox={
    console:{
      // Mirror ego-browser 2.2.1 routing console.log output to stderr.
      log:(...args)=>stderrLines.push(args.map(String).join(' '))
    },
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    taskSpace:async nameOrId=>{
      createdSpaces.push(nameOrId)
      return {
        spaceId:typeof nameOrId==='number'?nameOrId:taskId,
        page:name=>{
          assert.equal(name,'p1')
          return page
        },
        finish:async()=>{throw Error('finish must run in separate cleanup invocation')}
      }
    }
  }
  const run=vm.runInNewContext('(async()=>{\n'+script+'\n})',sandbox)
  await run()
  return {
    execRes:{
      code:0,
      stdout:'',
      stderr:stderrLines.join('\n')+(stderrLines.length?'\n':''),
      cancelled:false,
      timedOut:false
    },
    createdSpaces,
    actions,
    sandbox
  }
}

// Build a local network-free stub ego-browser binary to exercise the real spawn/timeout/abort path.
function makeStubEgoBin(dir){
  const logFile=join(dir,'ego-calls.jsonl')
  const stateFile=join(dir,'ego-state.json')
  const readyFile=join(dir,'ego-ready')
  const driverPath=join(dir,'fake-ego.mjs')
  writeFileSync(driverPath,`
import {readFileSync,appendFileSync,writeFileSync} from 'node:fs'
const logFile=${JSON.stringify(logFile)}
const stateFile=${JSON.stringify(stateFile)}
const readyFile=${JSON.stringify(readyFile)}
process.stdin.setEncoding('utf8')
let script=''
for await (const chunk of process.stdin) script+=chunk
appendFileSync(logFile,JSON.stringify({argv:process.argv.slice(2),script})+'\\n')
if(script.includes('task.finish({keep:[]})')){
  process.stderr.write('finished\\n',()=>process.exit(0))
}else{
  const state=JSON.parse(readFileSync(stateFile,'utf8'))
  if(state.mode==='ok'){
    const payload={
      taskId:state.taskId,ok:true,preset:'browse',
      url:'https://example.com/guide',
      title:'示例文档页',
      text:'这是通过本机 Ego 只读浏览返回的真实正文内容。',
      httpStatus:200,hasErrorDom:false,error:''
    }
    process.stderr.write('__AGH_EGO_TASK__'+state.taskId+'\\n__AGH_EGO__'+JSON.stringify(payload)+'\\n',()=>process.exit(0))
  }else if(state.mode==='hang-abort'){
    process.stderr.write('__AGH_EGO_TASK__'+state.taskId+'\\n',()=>{writeFileSync(readyFile,'ready')})
    setInterval(()=>{},1000)
  }else{
    process.stderr.write('__AGH_EGO_TASK__'+state.taskId+'\\n')
    setInterval(()=>{},1000)
  }
}
`)
  const isWin=process.platform==='win32'
  const binPath=join(dir,isWin?'ego-browser.cmd':'ego-browser')
  if(isWin){
    writeFileSync(binPath,'@echo off\r\n"'+process.execPath+'" "'+driverPath+'" %*\r\n')
  }else{
    const shQuote=s=>"'"+s.replaceAll("'","'\\''")+"'"
    writeFileSync(binPath,'#!/bin/sh\nexec '+shQuote(process.execPath)+' '+shQuote(driverPath)+' "$@"\n')
    chmodSync(binPath,0o755)
  }
  return {
    binPath,readyFile,
    setState(s){writeFileSync(stateFile,JSON.stringify(s))},
    clearLog(){writeFileSync(logFile,'')},
    readCalls(){
      if(!existsSync(logFile))return []
      return readFileSync(logFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
    }
  }
}

test('URL 严格校验：仅允许显式 http(s)，拒绝 userinfo、危险协议与本地文件，防止 URL 注入为代码',async()=>{
  assert.equal(validateBrowseUrl('https://example.com/docs?q=1#top'),'https://example.com/docs?q=1#top')
  assert.equal(validateBrowseUrl('  HTTP://EXAMPLE.COM/@author/post?email=a@b.com  '),'http://example.com/@author/post?email=a@b.com')

  const rejected=[
    '',
    '   ',
    null,
    'example.com',
    '//example.com/a',
    'file:///etc/passwd',
    '/etc/passwd',
    './index.html',
    'C:\\Windows\\win.ini',
    'javascript:alert(1)',
    'data:text/html,<h1>hi</h1>',
    'chrome://settings',
    'chrome-error://chromewebdata/',
    'about:blank',
    'blob:https://example.com/123',
    'ftp://example.com/a.txt',
    'ws://example.com/socket',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://@example.com/',
    'https://:@example.com/',
    'http:///etc/passwd',
    'http://evil.com\\@example.com/',
    'https://example.com/\nfoo',
    'https://a.com https://b.com'
  ]
  for(const bad of rejected){
    assert.throws(()=>validateBrowseUrl(bad),'expected rejection for '+String(bad))
  }

  // Invalid URLs must fail before resolving ego-browser or invoking any runner.
  let called=false
  await assert.rejects(()=>browseForTask({
    url:'file:///etc/passwd',
    resolveBin:()=>{called=true;return '/usr/local/bin/ego-browser'},
    egoRunner:async()=>{called=true;return {code:0,stdout:'',stderr:''}}
  }),/http/)
  assert.equal(called,false)

  // Injection-like URL characters must stay inert string data and never execute as JS.
  const trickyUrls=[
    "https://example.com/a';__INJECTED__=1;//",
    'https://example.com/?x=");__INJECTED__=1;//${1+1}'
  ]
  const seenNames=new Set()
  for(const rawUrl of trickyUrls){
    const script=buildEgoBrowseScript({url:rawUrl,waitMs:300})
    const expectedUrl=validateBrowseUrl(rawUrl)
    const vmRun=await runBrowseScriptInVm(script,{
      taskId:51,
      pageState:{url:expectedUrl,title:'安全页',text:'正文正常加载'}
    })
    assert.equal(vmRun.sandbox.__INJECTED__,undefined)
    assert.equal(vmRun.createdSpaces.length,1)
    assert.equal(seenNames.has(vmRun.createdSpaces[0]),false,'each browse must create a unique taskSpace name')
    seenNames.add(vmRun.createdSpaces[0])
    assert.deepEqual(vmRun.actions.filter(a=>a.op==='goto'),[{op:'goto',url:expectedUrl}])
    assert.equal(vmRun.actions.some(a=>['click','fill','press','screenshot'].includes(a.op)),false)
  }
})

test('慢资源不阻止读取已提交的新文档；未完成跳转时不得复用旧页面',async()=>{
  const url='https://book.example/'
  const script=buildEgoBrowseScript({url})
  const pageState={url,title:'书店',text:'本周开课',readyState:'interactive'}
  const run=async message=>(await runBrowseScriptInVm(script,{pageState,gotoError:Error(message)})).execRes.stderr
  assert.match(await run('page.goto timed out after 15000ms waiting for load; navigation committed at '+url),/"ok":true/)
  assert.doesNotMatch(await run('page.goto timed out before commit'),/本周开课/)
})

test('browseForTask 只读浏览成功：等待正文非空、截断至 3200 字、无臆造截图、独立 finish 清理，缺失 ego 明确拒绝',async()=>{
  let hydrated=false
  const hydrateTimer=setTimeout(()=>{hydrated=true},120)
  const startedAt=Date.now()
  const longBody='A'.repeat(3500)
  const cleanupCalls=[]
  let res
  try{
    res=await browseForTask({
      url:'https://example.com/article',
      resolveBin:()=>'/usr/local/bin/ego-browser',
      egoRunner:async({script,signal,cleanup})=>{
        if(cleanup){
          cleanupCalls.push({script,signal})
          return {code:0,stdout:'finished:64\n',stderr:'',cancelled:false,timedOut:false}
        }
        const vmRun=await runBrowseScriptInVm(script,{
          taskId:64,
          pageState:()=>(
            // Simulate SPA hydration: empty initially, populated after 120ms.
            !hydrated
              ?{url:'https://example.com/article',title:'加载中',text:'',readyState:'interactive'}
              :{url:'https://example.com/article',title:'  文章标题  ',text:longBody,readyState:'complete'}
          )
        })
        return vmRun.execRes
      }
    })
  }finally{
    clearTimeout(hydrateTimer)
  }

  assert.deepEqual(Object.keys(res).sort(),['text','title','url'])
  assert.equal(res.url,'https://example.com/article')
  assert.equal(res.title,'文章标题')
  assert.equal(res.text.length,3200)
  assert.equal(hydrated,true,'should wait until body innerText becomes non-empty')
  assert.ok(Date.now()-startedAt>=100,'should poll across delayed hydration')
  assert.equal(cleanupCalls.length,1)
  assert.ok(cleanupCalls[0].script.includes('taskSpace(64)'))
  assert.ok(cleanupCalls[0].script.includes('task.finish({keep:[]})'))
  assert.equal(cleanupCalls[0].signal,null)

  // Missing ego-browser must fail honestly without falling back to another browser or fetch.
  await assert.rejects(()=>browseForTask({
    url:'https://example.com/article',
    resolveBin:()=>''
  }),/ego-browser/)
})

test('browseForTask 拦截错误页、空白页、HTTP 错误、危险跳转与导航失败，并清理本次新建空间',async()=>{
  const failureCases=[
    {
      name:'chrome-error page',
      taskId:71,
      opts:{pageState:{url:'chrome-error://chromewebdata/',title:'无法访问此网站',text:'无法访问此网站 ERR_NAME_NOT_RESOLVED',hasErrorDom:true}},
      match:/错误页/
    },
    {
      name:'about:blank page',
      taskId:72,
      opts:{pageState:{url:'about:blank',title:'',text:''}},
      match:/空白|非 http/
    },
    {
      name:'empty body text',
      taskId:73,
      opts:{pageState:{url:'https://example.com/empty',title:'空白页',text:'   \n\t  '}},
      match:/正文为空/
    },
    {
      name:'chromium error phrase on http url',
      taskId:74,
      opts:{pageState:{url:'https://broken.example/',title:'broken.example',text:'This site can’t be reached\nERR_CONNECTION_REFUSED\nReload'}},
      match:/错误页/
    },
    {
      name:'HTTP 502 status',
      taskId:75,
      opts:{httpStatus:502,pageState:{url:'https://example.com/down',title:'502 Bad Gateway',text:'Bad Gateway'}},
      match:/502/
    },
    {
      name:'redirect to file scheme',
      taskId:76,
      opts:{pageState:{url:'file:///etc/passwd',title:'passwd',text:'root:x:0:0'}},
      match:/非 http/
    },
    {
      name:'navigation error',
      taskId:77,
      opts:{gotoError:Error('net::ERR_NAME_NOT_RESOLVED'),pageState:{url:'https://missing.example/',title:'',text:''}},
      match:/ERR_NAME_NOT_RESOLVED/
    }
  ]

  for(const c of failureCases){
    const finished=[]
    await assert.rejects(()=>browseForTask({
      url:'https://example.com/check',
      timeoutMs:1600,
      resolveBin:()=>'/usr/local/bin/ego-browser',
      egoRunner:async({script,cleanup})=>{
        if(cleanup){
          finished.push(script)
          return {code:0,stdout:'finished:'+c.taskId+'\n',stderr:'',cancelled:false,timedOut:false}
        }
        const vmRun=await runBrowseScriptInVm(script,{taskId:c.taskId,...c.opts})
        return vmRun.execRes
      }
    }),c.match,'case '+c.name)
    assert.equal(finished.length,1,'cleanup must run on failure: '+c.name)
    assert.ok(finished[0].includes('taskSpace('+c.taskId+')'))
    assert.ok(finished[0].includes('task.finish({keep:[]})'))
  }

  // Normal documentation discussing ERR_CONNECTION_REFUSED must not be falsely blocked.
  const docsRes=await browseForTask({
    url:'https://docs.example.com/troubleshoot',
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,cleanup})=>{
      if(cleanup)return {code:0,stdout:'finished:78\n',stderr:'',cancelled:false,timedOut:false}
      const vmRun=await runBrowseScriptInVm(script,{
        taskId:78,
        pageState:{
          url:'https://docs.example.com/troubleshoot',
          title:'网络故障排查指南',
          text:'当客户端报 ERR_CONNECTION_REFUSED 时，请确认服务端口已监听且防火墙配置允许本机回环访问。'
        }
      })
      return vmRun.execRes
    }
  })
  assert.equal(docsRes.title,'网络故障排查指南')
  assert.ok(docsRes.text.includes('ERR_CONNECTION_REFUSED'))
})

test('browseForTask 超时、取消与真实 spawn 路径均清理本次新建空间',async t=>{
  // 1. Pre-aborted signal must fail without invoking Ego.
  const pre=new AbortController()
  pre.abort()
  let preCalled=false
  await assert.rejects(()=>browseForTask({
    url:'https://example.com/pre',
    signal:pre.signal,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async()=>{preCalled=true;return {code:0,stdout:'',stderr:''}}
  }),/取消/)
  assert.equal(preCalled,false)

  // 2. Mock runner timeout must abort and run separate cleanup with signal:null.
  let timeoutCleanup=null
  await assert.rejects(()=>browseForTask({
    url:'https://example.com/slow',
    timeoutMs:80,
    resolveBin:()=>'/usr/local/bin/ego-browser',
    egoRunner:async({script,signal,cleanup})=>{
      if(cleanup){
        timeoutCleanup={script,signal}
        return {code:0,stdout:'finished:88\n',stderr:'',cancelled:false,timedOut:false}
      }
      return await new Promise(resolve=>{
        signal.addEventListener('abort',()=>{
          resolve({code:-1,stdout:'',stderr:'__AGH_EGO_TASK__88\n',cancelled:true,timedOut:false})
        },{once:true})
      })
    }
  }),/超时/)
  assert.ok(timeoutCleanup,'timeout must trigger separate cleanup')
  assert.ok(timeoutCleanup.script.includes('taskSpace(88)'))
  assert.ok(timeoutCleanup.script.includes('task.finish({keep:[]})'))
  assert.equal(timeoutCleanup.signal,null)

  // 3. Real spawn path (network-free local stub binary): ok, timeout, and mid-run abort.
  const dir=mkdtempSync(join(tmpdir(),'hub-browse-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const stub=makeStubEgoBin(dir)

  // 3a. Spawn success + separate finish.
  stub.clearLog()
  stub.setState({mode:'ok',taskId:301})
  const okRes=await browseForTask({
    url:'https://example.com/guide',
    resolveBin:()=>stub.binPath
  })
  assert.equal(okRes.url,'https://example.com/guide')
  assert.equal(okRes.title,'示例文档页')
  assert.ok(okRes.text.includes('真实正文内容'))
  const okCalls=stub.readCalls()
  assert.equal(okCalls.length,2)
  assert.deepEqual(okCalls[0].argv,['nodejs'])
  assert.ok(okCalls[0].script.includes('p.goto(cfg.url)'))
  assert.deepEqual(okCalls[1].argv,['nodejs'])
  assert.ok(okCalls[1].script.includes('taskSpace(301)'))
  assert.ok(okCalls[1].script.includes('task.finish({keep:[]})'))

  // 3b. Spawn timeout kills child and finishes only space 302.
  stub.clearLog()
  stub.setState({mode:'hang-timeout',taskId:302})
  await assert.rejects(()=>browseForTask({
    url:'https://example.com/timeout',
    timeoutMs:900,
    resolveBin:()=>stub.binPath
  }),/超时/)
  const toCalls=stub.readCalls()
  assert.equal(toCalls.length,2)
  assert.ok(toCalls[1].script.includes('taskSpace(302)'))
  assert.ok(toCalls[1].script.includes('task.finish({keep:[]})'))

  // 3c. Spawn mid-run abort kills child and finishes only space 303.
  stub.clearLog()
  stub.setState({mode:'hang-abort',taskId:303})
  const ac=new AbortController()
  const abortPromise=browseForTask({
    url:'https://example.com/abort',
    signal:ac.signal,
    timeoutMs:10000,
    resolveBin:()=>stub.binPath
  })
  const waitDeadline=Date.now()+5000
  while(!existsSync(stub.readyFile)&&Date.now()<waitDeadline){
    await sleep(15)
  }
  assert.equal(existsSync(stub.readyFile),true,'stub ego process should emit taskId before abort')
  await sleep(40)
  ac.abort()
  await assert.rejects(()=>abortPromise,/取消/)
  const abCalls=stub.readCalls()
  assert.equal(abCalls.length,2)
  assert.ok(abCalls[1].script.includes('taskSpace(303)'))
  assert.ok(abCalls[1].script.includes('task.finish({keep:[]})'))
})

test('打包脚本 build.sh 与 windows/build.py 均可选打包 questions.mjs',()=>{
  const buildSh=readFileSync(join(REPO_ROOT,'build.sh'),'utf8')
  const winBuildPy=readFileSync(join(REPO_ROOT,'windows','build.py'),'utf8')
  assert.match(buildSh,/for mod in[^\n]*\bquestions\.mjs\b[^\n]*; do\s*\n\s*if \[ -f "\$mod" \]; then/)
  assert.match(winBuildPy,/for opt in \([^)]*'questions\.mjs'[^)]*\):\s*\n\s*if \(ROOT \/ opt\)\.is_file\(\):/)
})
