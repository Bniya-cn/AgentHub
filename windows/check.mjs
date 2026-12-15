import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'

const data=mkdtempSync(join(tmpdir(),'AgentHub-check-'))
const port=49152+Math.floor(Math.random()*15000)
const url='http://127.0.0.1:'+port
async function run(reopen){
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:join(import.meta.dirname,'engine'),
    env:{...process.env,AGENTHUB_PORT:String(port),AGENTHUB_DATA:data,AGENTHUB_DESKTOP:'win32'},
    stdio:['pipe','pipe','inherit'],windowsHide:true
  })
  const exited=once(child,'exit')
  const timer=setTimeout(()=>child.kill(),20000)
  try{
    const lines=createInterface({input:child.stdout})
    const ready=await Promise.race([once(lines,'line'),exited])
    assert.equal(ready[0],url)
    const headers={'X-AgentHub':'local','Content-Type':'application/json'}
    assert.equal((await fetch(url+'/api/state')).status,403)
    assert.match(await (await fetch(url)).text(),/AgentHub/)
    assert.equal((await fetch(url+'/hub100.js')).status,200)
    const health=await (await fetch(url+'/health')).json()
    assert.equal(health.version,'1.2.0')
    const state=await (await fetch(url+'/api/state',{headers})).json()
    if(reopen)assert.ok(state.projects.some(p=>p.name==='Windows check'))
    else{
      const diag=await (await fetch(url+'/api/diagnostics',{headers})).json()
      assert.equal(diag.version,'1.2.0')
      assert.ok(Array.isArray(diag.items))
      const arts=await (await fetch(url+'/api/artifacts?id='+encodeURIComponent(state.project.id),{headers})).json()
      assert.ok(Array.isArray(arts.artifacts))
      console.log('CLI configuration (not login):',state.available)
      const reply=await fetch(url+'/api/action',{method:'POST',headers,body:JSON.stringify({action:'create',name:'Windows check'})})
      assert.equal(reply.status,200)
    }
  }finally{
    child.stdin.end()
    const [code]=await exited
    clearTimeout(timer)
    assert.equal(code,0)
  }
}
try{
  for(const file of ['AgentHub.exe','WebView2Loader.dll','Microsoft.Web.WebView2.WinForms.dll','Microsoft.Web.WebView2.Core.dll']){
    assert.ok(existsSync(join(import.meta.dirname,file)),file)
  }
  await run(false)
  await run(true)
  console.log('PASS: package, service, access check, project save, restart and exit. Open AgentHub.exe to check the window.')
}finally{rmSync(data,{recursive:true,force:true})}
