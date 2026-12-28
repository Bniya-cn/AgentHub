import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {createSyncController,planKeyedPatch} from '../public/hub100.js'
import {Hub} from '../hub.mjs'
import {createApp} from '../server.mjs'

// W4 behavioral tests for frontend polling, offline detection, and incremental rendering (F10, F11, F30).

test('F10: single-flight polling continues updating cleanly when server responses take 3s (never self-aborts or overlaps)', async () => {
  // Use a deterministic fake clock + timer queue to simulate 3000ms responses with a 1250ms poll interval.
  let fakeNow=10000
  let nextTimerId=1
  const timers=new Map()
  const setTimer=(fn,ms)=>{const id=nextTimerId++;timers.set(id,{fn,at:fakeNow+ms});return id}
  const clearTimer=id=>{timers.delete(id)}
  const advance=ms=>{
    fakeNow+=ms
    for(const [id,t] of [...timers.entries()]){
      if(t.at<=fakeNow){timers.delete(id);t.fn()}
    }
  }

  let inFlight=0,maxConcurrent=0,completed=0
  const states=[]
  let resolvePoll=null
  const ctrl=createSyncController({
    intervalMs:1250,
    slowThresholdMs:1500,
    now:()=>fakeNow,
    setTimer,
    clearTimer,
    onStateChange:st=>states.push(st.connState),
    pollFn:async()=>{
      inFlight++
      maxConcurrent=Math.max(maxConcurrent,inFlight)
      await new Promise(r=>{resolvePoll=r})
      inFlight--
      completed++
      return {rev:completed}
    }
  })

  ctrl.start()
  // Trigger first poll at t=1250
  advance(1250)
  assert.equal(inFlight,1)
  // Even after 3000ms (> 2x poll interval), NO second overlapping poll starts and state transitions to 'slow'.
  advance(1600)
  assert.equal(inFlight,1,'must never overlap or abort slow in-flight poll')
  assert.equal(ctrl.getState().connState,'slow')
  advance(1400)
  assert.equal(maxConcurrent,1)

  // Server responds at 3000ms -> UI updates cleanly and transitions back to 'live'.
  resolvePoll()
  await Promise.resolve();await Promise.resolve()
  assert.equal(completed,1,'slow response must complete and drive a redraw')
  assert.equal(ctrl.getState().connState,'live')
  assert.deepEqual(states,['slow','live'])
  ctrl.stop()
})

test('F11: frontend distinguishes live, slow, offline, and error states and freezes task timers when disconnected', async () => {
  let fakeNow=50000
  let nextId=1
  const timers=new Map()
  const setTimer=(fn,ms)=>{const id=nextId++;timers.set(id,{fn,at:fakeNow+ms});return id}
  const clearTimer=id=>{timers.delete(id)}

  let mode='ok'
  const ctrl=createSyncController({
    intervalMs:1000,
    slowThresholdMs:1500,
    now:()=>fakeNow,
    setTimer,
    clearTimer,
    pollFn:async()=>{
      if(mode==='ok')return {ok:true}
      if(mode==='http400'){
        const err=Error('无效参数')
        err.httpStatus=400
        throw err
      }
      throw TypeError('Failed to fetch')
    }
  })

  // 1. Live confirmation updates lastConfirmedAt and timers tick normally
  await ctrl.trigger({force:true})
  assert.equal(ctrl.getState().connState,'live')
  const confirmedAt=ctrl.getState().lastConfirmedAt
  fakeNow+=5000
  assert.equal(ctrl.timerNow(fakeNow),confirmedAt+5000,'timers advance normally while live')

  // 2. Ordinary HTTP 400 error marks connState='error' (NOT 'offline') and freezes timers
  mode='http400'
  await ctrl.trigger({force:true})
  assert.equal(ctrl.getState().connState,'error')
  assert.equal(ctrl.getState().lastError,'无效参数')
  fakeNow+=7000
  assert.equal(ctrl.timerNow(fakeNow),confirmedAt,'timers freeze at lastConfirmedAt during error')

  // 3. Network failure marks connState='offline' and freezes timers
  mode='offline'
  await ctrl.trigger({force:true})
  assert.equal(ctrl.getState().connState,'offline')
  fakeNow+=10000
  assert.equal(ctrl.timerNow(fakeNow),confirmedAt,'timers stay frozen while server is dead/offline')

  // 4. Recovery returns to 'live' and advances lastConfirmedAt
  mode='ok'
  await ctrl.trigger({force:true})
  assert.equal(ctrl.getState().connState,'live')
  assert.equal(ctrl.getState().lastConfirmedAt,fakeNow)
  ctrl.stop()
})

test('F30: streaming updates patch changed cards incrementally and artifact/picture images carry ETag + 304 caching', async t => {
  // Part A: keyed incremental patching preserves unchanged cards while updating only the streaming card
  const plan=planKeyedPatch(
    [{id:'job-1',sig:'v1'},{id:'job-2',sig:'v1'},{id:'job-3',sig:'v1'}],
    [{id:'job-1',sig:'v1'},{id:'job-2',sig:'v2-streaming'},{id:'job-4',sig:'v1'}]
  )
  assert.deepEqual(plan.unchangedIds,['job-1'],'unchanged cards must remain untouched in DOM')
  assert.deepEqual(plan.updatedIds,['job-2'],'only modified streaming card is patched')
  assert.deepEqual(plan.insertedIds,['job-4'])
  assert.deepEqual(plan.removedIds,['job-3'])

  // Part B: real HTTP /api/picture endpoint returns ETag + Cache-Control and honors 304 Not Modified
  const root=mkdtempSync(join(tmpdir(),'agenthub-f30-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const hub=new Hub(root,async()=>({session:'s1',answer:'ok'}))
  t.after(()=>hub.close())
  const pid=hub.list()[0].id
  const p=hub.project(pid)
  const imgDir=join(root,pid,'images')
  mkdirSync(imgDir,{recursive:true})
  const pngBytes=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
  writeFileSync(join(imgDir,'t-img.png'),pngBytes)
  p.tasks.push({id:'t-img',key:'k-img',room:'group',lead:'codex',mode:'image',text:'draw',at:Date.now(),status:'done',picture:'t-img.png',runs:[]})
  hub.save(p,{immediate:true})

  const app=createApp({
    root,
    port:0,
    hub,
    availability:()=>({codex:true,claude:true,cursor:true,antigravity:true}),
    launchToken:'test-tok-f30'
  })
  await app.listen()
  t.after(()=>app.close())

  const url=`${app.origin}/api/picture?id=${encodeURIComponent(pid)}&task=t-img`
  const r1=await fetch(url,{headers:{'X-AgentHub-Token':'test-tok-f30'}})
  assert.equal(r1.status,200)
  const etag=r1.headers.get('etag')
  assert.ok(etag&&etag.includes('sha256-'),'must include content ETag')
  assert.match(r1.headers.get('cache-control')||'',/max-age=3600/)

  const r2=await fetch(url,{headers:{'X-AgentHub-Token':'test-tok-f30','If-None-Match':etag}})
  assert.equal(r2.status,304,'revalidation with matching ETag must return 304 Not Modified')
})

test('P2-17/P3-1: forced project-switch trigger waits for its own poll and skipped polls never fake live status', async () => {
  let activeId=''
  let releaseFirst=null
  let failMode=false
  const ctrl=createSyncController({
    intervalMs:5000,
    slowThresholdMs:5000,
    pollFn:async opts=>{
      if(opts.skipMe)return {skipped:true}
      if(failMode)throw TypeError('Failed to fetch')
      if(opts.id==='p1'){
        await new Promise(r=>{releaseFirst=r})
        activeId='p1'
        return {id:'p1'}
      }
      activeId=opts.id||'default'
      return {id:activeId}
    }
  })

  // Start slow poll for p1, then immediately trigger forced switch to p2 (P2-17)
  const p1Promise=ctrl.trigger({force:true,id:'p1'})
  const p2Promise=ctrl.trigger({force:true,id:'p2'})
  let p2ResolvedBeforeP1=false
  p2Promise.then(()=>{if(activeId!=='p2')p2ResolvedBeforeP1=true})
  releaseFirst()
  await Promise.all([p1Promise,p2Promise])
  assert.equal(p2ResolvedBeforeP1,false,'forced project switch must wait for p2 poll to complete, not stale p1')
  assert.equal(activeId,'p2')

  // P3-1: Server dies -> offline; a subsequent skipped poll must NOT flip connState back to live!
  failMode=true
  await ctrl.trigger({force:true,id:'p2'})
  assert.equal(ctrl.getState().connState,'offline')
  await ctrl.trigger({skipMe:true})
  assert.equal(ctrl.getState().connState,'offline','skipped poll must never mark a dead server as live')
  ctrl.stop()
})
