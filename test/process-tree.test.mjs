import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {runAgent} from '../agents.mjs'
import {buildCleanEnv,ProcessRegistry,inspectLiveProcess,stopProcessGroup} from '../process.mjs'

// W1 behavioral tests for child process lifecycle, orphan cleanup, and env sanitization (F04, F05, F21, F34).

test('F04: active child PGIDs are tracked under data-folder lock and verified orphans are reaped on next startup', async t => {
  if(process.platform==='win32')return
  const root=mkdtempSync(join(tmpdir(),'agenthub-f04-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))

  // Spawn an isolated long-lived sleeper in its own process group simulating a leaked CLI.
  const orphan=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore'})
  t.after(()=>{try{stopProcessGroup(orphan.pid,{force:true})}catch{}})
  await wait(80)
  const info=inspectLiveProcess(orphan.pid)
  assert.ok(info,'orphan process should be alive')

  // Simulate previous crashed server leaving registry entry (no active lock).
  writeFileSync(join(root,'active-processes.json'),JSON.stringify([
    {pid:orphan.pid,pgid:orphan.pid,agent:'codex',program:process.execPath,startTime:info.startTime},
    // Mismatched startTime simulates a reused PID that MUST NOT be killed (B7).
    {pid:process.pid,pgid:process.pid,agent:'codex',program:'unrelated-bin',startTime:'Thu Jan  1 00:00:00 1970'}
  ]),'utf8')

  const reg=new ProcessRegistry(root)
  t.after(()=>reg.releaseLock())
  const res=reg.reapOrphans({graceMs:200})
  assert.equal(res.skipped,false)
  assert.equal(res.reaped.length,1)
  assert.equal(res.reaped[0].pid,orphan.pid)
  await wait(300)
  assert.equal(inspectLiveProcess(orphan.pid),null,'verified orphan process should be terminated')
})

test('F05: timed-out run settles promptly even when a grandchild helper holds stdout open after leader exits', async t => {
  if(process.platform==='win32')return
  const dir=mkdtempSync(join(tmpdir(),'agenthub-f05-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const leader=join(dir,'leader-with-helper.mjs')
  // Leader spawns a grandchild inheriting stdout, then exits immediately while grandchild sleeps 30s.
  writeFileSync(leader,`#!${process.execPath}
import {spawn} from 'node:child_process'
const helper=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:['ignore',1,2]})
helper.unref()
process.exit(0)
`,'utf8')
  chmodSync(leader,0o755)
  const t0=Date.now()
  await assert.rejects(
    runAgent({
      agent:'codex',
      program:leader,
      cwd:dir,
      prompt:'hi',
      signal:new AbortController().signal,
      timeoutMs:400
    }),
    /超时/
  )
  const elapsed=Date.now()-t0
  assert.ok(elapsed<5500,`expected F05 run to settle within timeout + grace (<5500ms), took ${elapsed}ms`)
})

test('F21: already-aborted AbortSignal cancels before spawning CLI process', async t => {
  const dir=mkdtempSync(join(tmpdir(),'agenthub-f21-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const marker=join(dir,'spawned.txt')
  const cli=join(dir,'should-not-run.mjs')
  writeFileSync(cli,`#!${process.execPath}
import {writeFileSync} from 'node:fs'
writeFileSync(${JSON.stringify(marker)},'RAN')
`,'utf8')
  chmodSync(cli,0o755)
  const ctrl=new AbortController()
  ctrl.abort()
  await assert.rejects(
    runAgent({agent:'codex',program:cli,cwd:dir,prompt:'hi',signal:ctrl.signal}),
    /已停止/
  )
  await wait(120)
  assert.equal(inspectLiveProcess(0),null)
  let ran=false
  try{const {existsSync}=await import('node:fs');ran=existsSync(marker)}catch{}
  assert.equal(ran,false,'aborted signal must prevent child spawn')
})

test('F34: buildCleanEnv strips AGENTHUB_GROK_* and host agent session secrets', () => {
  const env=buildCleanEnv({CUSTOM_OK:'1'},{
    PATH:'/usr/bin',
    AGENTHUB_GROK_KEY:'secret-grok-key',
    AGENTHUB_GROK_URL:'https://grok.example/hook',
    AGENTHUB_LAUNCH_TOKEN:'secret-launch-token',
    CODEX_THREAD_ID:'t-1',
    CLAUDECODE:'1'
  })
  assert.equal(env.PATH,'/usr/bin')
  assert.equal(env.CUSTOM_OK,'1')
  assert.equal(env.AGENTHUB_GROK_KEY,undefined)
  assert.equal(env.AGENTHUB_GROK_URL,undefined)
  assert.equal(env.AGENTHUB_LAUNCH_TOKEN,undefined)
  assert.equal(env.CODEX_THREAD_ID,undefined)
  assert.equal(env.CLAUDECODE,undefined)
})
