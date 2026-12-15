// Run only on disposable hosted runners. Never log device codes or sign-in URLs.
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {Setup} from '../setup.mjs'
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted')throw Error('Requires a disposable GitHub-hosted runner.')
const dir=mkdtempSync(join(tmpdir(),'AgentHub QA '))
const setup=new Setup(dir,{find:()=>undefined})
try{
 assert.equal(setup.available('trial').codex,false)
 console.log('No managed CLI; starting official package download.')
 await setup.command('trial',{op:'install',agent:'codex',confirm:true})
 assert.equal(setup.available('trial').codex,true)
 console.log('Verified package integrity, installed CLI and executed version check.')
 const reloaded=new Setup(dir,{find:()=>undefined})
 assert.equal(reloaded.available('trial').codex,true)
 rmSync(reloaded.resolve('codex'))
 assert.equal(reloaded.snapshot('trial').agents.codex.missing,true)
 await reloaded.command('trial',{op:'install',agent:'codex',confirm:true})
 assert.equal(reloaded.available('trial').codex,true)
 console.log('Recovered a missing managed binary from verified installer cache.')
 const catalog=await reloaded.command('trial',{op:'models',agent:'codex',confirm:true})
 assert.ok(catalog.models.length>0)
 console.log('CLI model/list returned',catalog.models.length,'model IDs.')
 reloaded.close()
 await setup.command('trial',{op:'login',agent:'codex',confirm:true})
 for(let attempt=0;attempt<90;attempt++){
  const job=setup.snapshot('trial',true).agents.codex.job
  if(job?.url){console.log('Received device authorization URL from '+new URL(job.url).hostname);break}
  if(job.status!=='login'||attempt===89)throw Error('Provider did not issue a device authorization page on this runner.')
  await wait(500)
 }
 await setup.command('trial',{op:'cancel',agent:'codex',confirm:true})
 await wait(1000)
}finally{setup.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
