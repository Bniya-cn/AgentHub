import {test} from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {browseForTask,buildEgoBrowseScript} from '../ego.mjs'

// Execute a generated Ego browse script in a sandboxed VM without real network or browser.
async function runBrowseScriptInVm(script,{taskId=91,pageState,gotoResult=undefined,navStatus,performance}={}){
  const stderrLines=[]
  const actions=[]
  const navQueries=[]
  const state=typeof pageState==='function'?pageState:()=>pageState
  const page={
    async goto(targetUrl){
      actions.push({op:'goto',url:targetUrl})
      return gotoResult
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
        fetch(){throw Error('browse evaluate must not issue extra fetch requests')},
        XMLHttpRequest:function(){throw Error('browse evaluate must not issue extra XHR requests')},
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
      if(performance!==undefined){
        browserEnv.performance=performance
      }else if(navStatus!==undefined){
        browserEnv.performance={
          getEntriesByType(type){
            navQueries.push(type)
            return type==='navigation'?[{responseStatus:navStatus}]:[]
          }
        }
      }
      return await vm.runInNewContext('('+fn.toString()+')(arg)',browserEnv)
    },
    click(){throw Error('read-only browse must never click')},
    fill(){throw Error('read-only browse must never fill')},
    press(){throw Error('read-only browse must never press')},
    screenshot(){throw Error('read-only browse must never screenshot')}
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
    taskSpace:async nameOrId=>({
      spaceId:typeof nameOrId==='number'?nameOrId:taskId,
      page:name=>{
        assert.equal(name,'p1')
        return page
      },
      finish:async()=>{throw Error('finish must run in separate cleanup invocation')}
    })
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
    actions,
    navQueries
  }
}

test('Ego Lite 2.2.1 场景：p.goto 无 status 时按 Navigation Timing responseStatus 拦截 4xx/5xx，不依赖英文文案且无额外请求',async()=>{
  const cases=[
    {
      name:'Ego Lite 2.2.1 404 Error response',
      taskId:91,
      gotoResult:undefined,
      navStatus:404,
      pageState:{url:'http://127.0.0.1:8080/missing',title:'Error response',text:'Error code: 404'},
      match:/HTTP\s*404/
    },
    {
      name:'localized 404 without English strings',
      taskId:92,
      gotoResult:{},
      navStatus:404,
      pageState:{url:'https://example.com/nope',title:'页面不见了',text:'未找到对应内容'},
      match:/HTTP\s*404/
    },
    {
      name:'boundary 400 status',
      taskId:93,
      gotoResult:null,
      navStatus:400,
      pageState:{url:'https://example.com/bad',title:'请求异常',text:'参数无效'},
      match:/HTTP\s*400/
    },
    {
      name:'empty body 503 status fails immediately with HTTP code',
      taskId:94,
      gotoResult:undefined,
      navStatus:503,
      pageState:{url:'https://example.com/down',title:'',text:''},
      match:/HTTP\s*503/
    }
  ]

  for(const c of cases){
    const cleanups=[]
    let runInfo=null
    await assert.rejects(()=>browseForTask({
      url:c.pageState.url,
      timeoutMs:1600,
      resolveBin:()=>'/usr/local/bin/ego-browser',
      egoRunner:async({script,signal,cleanup})=>{
        if(cleanup){
          cleanups.push({script,signal})
          return {code:0,stdout:'finished:'+c.taskId+'\n',stderr:'',cancelled:false,timedOut:false}
        }
        runInfo=await runBrowseScriptInVm(script,{
          taskId:c.taskId,
          gotoResult:c.gotoResult,
          navStatus:c.navStatus,
          pageState:c.pageState
        })
        return runInfo.execRes
      }
    }),c.match,'case '+c.name)

    assert.ok(runInfo,'script should have run for '+c.name)
    assert.deepEqual(runInfo.actions.filter(a=>a.op==='goto'),[{op:'goto',url:c.pageState.url}])
    assert.equal(runInfo.actions.filter(a=>a.op==='evaluate').length,1)
    assert.deepEqual(runInfo.navQueries,['navigation'])
    assert.equal(cleanups.length,1)
    assert.ok(cleanups[0].script.includes('taskSpace('+c.taskId+')'))
    assert.ok(cleanups[0].script.includes('task.finish({keep:[]})'))
    assert.equal(cleanups[0].signal,null)
  }
})

test('buildEgoBrowseScript 在 p.evaluate 读取回调内先检查导航状态并直接抛出含 HTTP 状态码的错误',async()=>{
  const script=buildEgoBrowseScript({url:'http://127.0.0.1:8080/missing',waitMs:300})
  let evalError=null
  const stderrLines=[]
  const page={
    async goto(){return undefined},
    async waitForSelector(){},
    async evaluate(fn,arg){
      const browserEnv={
        arg,setTimeout,clearTimeout,Date,Promise,
        location:{href:'http://127.0.0.1:8080/missing'},
        document:{title:'Error response',readyState:'complete',body:{innerText:'Error code: 404'}},
        performance:{getEntriesByType:type=>type==='navigation'?[{responseStatus:404}]:[]}
      }
      try{
        return await vm.runInNewContext('('+fn.toString()+')(arg)',browserEnv)
      }catch(err){
        evalError=err
        throw err
      }
    }
  }
  const sandbox={
    console:{log:(...args)=>stderrLines.push(args.map(String).join(' '))},
    setTimeout,clearTimeout,Date,Promise,
    taskSpace:async()=>({spaceId:99,page:()=>page})
  }
  await vm.runInNewContext('(async()=>{\n'+script+'\n})',sandbox)()
  assert.ok(evalError,'p.evaluate callback must throw when responseStatus >= 400')
  assert.match(evalError.message,/HTTP\s*404/)
  const line=stderrLines.find(l=>l.startsWith('__AGH_EGO__'))
  assert.ok(line)
  const parsed=JSON.parse(line.slice('__AGH_EGO__'.length))
  assert.equal(parsed.ok,false)
  assert.match(parsed.error,/HTTP\s*404/)
})

test('2xx/3xx 正常放行（含文档提及 404），且兼容缺失或异常的 performance 与现有 VM',async()=>{
  const okCases=[
    {
      name:'HTTP 200 page mentioning Error code 404',
      taskId:101,
      opts:{navStatus:200},
      pageState:{url:'https://example.com/docs',title:'Error response',text:'Error code: 404 说明文档'}
    },
    {
      name:'HTTP 304 cached response',
      taskId:102,
      opts:{navStatus:304},
      pageState:{url:'https://example.com/cached',title:'缓存页',text:'正常缓存正文'}
    },
    {
      name:'missing performance in VM',
      taskId:103,
      opts:{},
      pageState:{url:'https://example.com/no-perf',title:'无 performance 环境',text:'兼容旧 VM 沙箱'}
    },
    {
      name:'null performance',
      taskId:104,
      opts:{performance:null},
      pageState:{url:'https://example.com/null-perf',title:'空 performance',text:'正常正文'}
    },
    {
      name:'performance without getEntriesByType',
      taskId:105,
      opts:{performance:{}},
      pageState:{url:'https://example.com/plain-perf',title:'简化 performance',text:'正常正文'}
    },
    {
      name:'empty navigation entries',
      taskId:106,
      opts:{performance:{getEntriesByType:()=>[]}},
      pageState:{url:'https://example.com/empty-nav',title:'空导航数组',text:'正常正文'}
    },
    {
      name:'throwing getEntriesByType',
      taskId:107,
      opts:{performance:{getEntriesByType:()=>{throw Error('blocked')}}},
      pageState:{url:'https://example.com/throw-nav',title:'受限 performance',text:'正常正文'}
    },
    {
      name:'zero responseStatus',
      taskId:108,
      opts:{navStatus:0},
      pageState:{url:'https://example.com/zero-status',title:'零状态码',text:'正常正文'}
    }
  ]

  for(const c of okCases){
    const res=await browseForTask({
      url:c.pageState.url,
      resolveBin:()=>'/usr/local/bin/ego-browser',
      egoRunner:async({script,cleanup})=>{
        if(cleanup)return {code:0,stdout:'finished:'+c.taskId+'\n',stderr:'',cancelled:false,timedOut:false}
        const vmRun=await runBrowseScriptInVm(script,{
          taskId:c.taskId,
          gotoResult:undefined,
          pageState:c.pageState,
          ...c.opts
        })
        return vmRun.execRes
      }
    })
    assert.equal(res.url,c.pageState.url,'case '+c.name)
    assert.equal(res.title,c.pageState.title,'case '+c.name)
    assert.equal(res.text,c.pageState.text,'case '+c.name)
  }
})
