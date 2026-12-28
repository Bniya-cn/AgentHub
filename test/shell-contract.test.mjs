import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {APP_VERSION,computeTokenProof,appendEngineLog} from '../server.mjs'

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..')

// W1 behavioral contract tests for desktop shell <-> server handshake, logging, and restart (F08, F09, F40).

test('F08: appendEngineLog writes timestamped diagnostics to logs/engine.log and desktop shells capture stderr/exit', () => {
  const dir=mkdtempSync(join(tmpdir(),'agenthub-f08-'))
  try{
    appendEngineLog(dir,'simulated crash diagnostic')
    const logFile=join(dir,'logs','engine.log')
    assert.equal(existsSync(logFile),true)
    const content=readFileSync(logFile,'utf8')
    assert.match(content,/simulated crash diagnostic/)
  }finally{
    rmSync(dir,{recursive:true,force:true})
  }
  // Verify desktop shell source integrates stderr persistence and termination handlers (complementing runtime check).
  const swiftSrc=readFileSync(join(ROOT,'AgentHub.swift'),'utf8')
  const winSrc=readFileSync(join(ROOT,'windows','AgentHub.cs'),'utf8')
  assert.equal(swiftSrc.includes('standardError = FileHandle.nullDevice'),false,'macOS shell must not discard stderr to nullDevice')
  assert.ok(swiftSrc.includes('terminationHandler'),'macOS shell must observe process termination')
  assert.ok(winSrc.includes('ErrorDataReceived'),'Windows shell must capture child stderr')
  assert.ok(winSrc.includes('.Exited'),'Windows shell must observe child exit')
})

test('F09: server reads per-launch token from stdin, proves token on /health without echoing it, enforces auth, and exits when stdin closes', async t => {
  const dir=mkdtempSync(join(tmpdir(),'agenthub-f09-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const token='a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const child=spawn(process.execPath,[join(ROOT,'server.mjs')],{
    cwd:ROOT,
    env:{
      ...process.env,
      AGENTHUB_PORT:'0',
      AGENTHUB_DATA:dir,
      AGENTHUB_DESKTOP:'darwin',
      AGENTHUB_LAUNCH_TOKEN_STDIN:'1'
    },
    stdio:['pipe','pipe','pipe']
  })
  t.after(()=>{try{child.kill('SIGKILL')}catch{}})

  child.stdin.write(token+'\n')
  const origin=await new Promise((resolveUrl,rejectUrl)=>{
    const timer=setTimeout(()=>rejectUrl(Error('server startup timed out')),10000)
    const rl=createInterface({input:child.stdout})
    rl.once('line',line=>{clearTimeout(timer);rl.close();resolveUrl(line.trim())})
    child.once('exit',code=>{clearTimeout(timer);rejectUrl(Error('server exited early: '+code))})
  })
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)

  // 1. /health returns version + SHA256 proof without leaking the raw token.
  const healthRes=await fetch(origin+'/health')
  assert.equal(healthRes.status,200)
  const health=await healthRes.json()
  assert.equal(health.version,APP_VERSION)
  assert.equal(health.tokenProof,computeTokenProof(token))
  assert.equal(JSON.stringify(health).includes(token),false,'health response must never echo raw token')

  // 2. Old fixed header X-AgentHub: local is rejected when launchToken is active; exact token succeeds.
  const denied=await fetch(origin+'/api/state',{headers:{'X-AgentHub':'local'}})
  assert.equal(denied.status,403,'fixed header must be rejected when launch token is active')
  const allowed=await fetch(origin+'/api/state',{headers:{'X-AgentHub-Token':token}})
  assert.equal(allowed.status,200)

  // 3. Closing stdin immediately triggers clean server exit (fixes F09 orphan server after force quit).
  const exitCode=await new Promise((resolveExit,rejectExit)=>{
    const timer=setTimeout(()=>rejectExit(Error('server did not exit after stdin closed')),5000)
    child.once('exit',code=>{clearTimeout(timer);resolveExit(code)})
    child.stdin.end()
  })
  assert.equal(exitCode,0)
  assert.equal(existsSync(join(dir,'logs','engine.log')),true,'server wrote lifecycle log')
})

test('F40: macOS shell defines webViewWebContentProcessDidTerminate recovery handler', () => {
  const swiftSrc=readFileSync(join(ROOT,'AgentHub.swift'),'utf8')
  assert.ok(swiftSrc.includes('webViewWebContentProcessDidTerminate'),'macOS shell must handle WebKit content process crash')
})
