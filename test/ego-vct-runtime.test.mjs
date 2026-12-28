import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildEgoScript,buildEgoFinishScript,parseEgoOutput,runPageVerification} from '../ego.mjs'

const taskName='agenthub-qa-96'
const url='http://127.0.0.1:41234/'
const script=()=>buildEgoScript({url,preset:'vct-quick-size',expectedStep:2,taskName,shots:{up:'up.png',reset:'reset.png'}})
async function exec(source,env){
  const logs=[]
  const promise=runInNewContext('(async()=>{\n'+source+'\n})()',{
    console:{log:value=>logs.push(String(value))},...env
  })
  await promise
  return logs.join('\n')
}

// Model asynchronous module loading. Heading clicks before the overlay is ready are lost.
function harness({step=2,resetTo=28}={}){
  let mounted=false,opened=false,selected=false,size=28
  const calls=[]
  const h1={}
  const elements={
    '#edit-section':{get hidden(){return !selected},getClientRects:()=>selected?[{}]:[]},
    '#quick-size-up-btn':{click(){size+=step}},
    '#quick-size-down-btn':{click(){size-=step}},
    '#reset-draft-btn':{click(){size=resetTo}}
  }
  const root={shadowRoot:{querySelector:sel=>elements[sel]}}
  const pageEnv={
    document:{title:'Fixture',querySelector:sel=>sel==='h1'?h1:sel==='vct-root'&&mounted?root:null},
    getComputedStyle:node=>node===h1?{fontSize:size+'px'}:{display:selected?'block':'none'},
    requestAnimationFrame:cb=>cb(),setTimeout:cb=>cb()
  }
  const page={
    async goto(href){assert.equal(href,url)},
    async waitForSelector(selector){assert.ok(['#vct-launch','h1','vct-root'].includes(selector))},
    async click(selector){
      calls.push(selector)
      if(selector==='#vct-launch'){opened=true;return}
      assert.equal(selector,'h1')
      if(!mounted)throw Error('Heading clicked before the overlay mounted')
      selected=true
    },
    async waitForFunction(predicate,arg,options){
      assert.ok(opened)
      assert.ok(options?.timeout>0)
      assert.equal(arg,undefined)
      if(!mounted)assert.ok(!await page.evaluate(predicate,arg))
      mounted=true
      assert.ok(await page.evaluate(predicate,arg))
      calls.push('ready')
    },
    async evaluate(fn,arg){return runInNewContext('('+String(fn)+')(arg)',{...pageEnv,arg})},
    async screenshot({path}){calls.push(path+' '+size)}
  }
  const api={
    createTaskSpace:async name=>{
      assert.equal(name,taskName)
      return {name,spaceId:96,ownership:'agent',page:label=>{assert.equal(label,'p1');return page}}
    }
  }
  return {api,calls}
}

test('VCT in Ego 2.3 waits for its asynchronous overlay, reads the size at each step and resets',async()=>{
  const {api,calls}=harness()
  const {taskId,parsed}=parseEgoOutput(await exec(script(),api))
  assert.equal(taskId,96)
  assert.equal(parsed.ok,true,parsed.error)
  assert.deepEqual(parsed.observed,{initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:28,expectedStep:2})
  assert.ok(calls.indexOf('ready')>calls.indexOf('#vct-launch')&&calls.indexOf('ready')<calls.indexOf('h1'))
  assert.deepEqual(calls.filter(s=>s.includes('.png')),['up.png 32','reset.png 28'])
})
test('A heading present before its overlay is not enough on legacy Ego, and wrong steps or a failed reset fail',async()=>{
  for(const options of [{},{step:1},{resetTo:30}]){
    const {api}=harness(options)
    const {parsed}=parseEgoOutput(await exec(script(),{taskSpace:api.createTaskSpace}))
    assert.equal(parsed.ok,!Object.keys(options).length,parsed.error)
    if(!parsed.ok)assert.ok(parsed.checks.some(s=>!s.ok))
  }
})
test('A rejected new space never reopens a pre-existing space of the same name',async()=>{
  let fallback=false
  await assert.rejects(exec(script(),{
    createTaskSpace:async()=>{throw Error('already in use')},
    taskSpace:async()=>{fallback=true;throw Error('wrong compatibility fallback')}
  }),/already in use/)
  assert.equal(fallback,false)
})
test('Cleanup uses the original name, cross-checks identity, and never finishes a user-controlled space',async()=>{
  const finished=[]
  const source=buildEgoFinishScript(96,taskName)
  for(const [name,spaceId,ownership,valid] of [[taskName,96,'agent',true],['other',96,'agent',false],[taskName,97,'agent',false],[taskName,96,'agentDelegatedToUser',false],[taskName,96,'user',false]]){
    const before=finished.length
    const result=exec(source,{useTaskSpace:async key=>{
      assert.equal(key,taskName)
      return {name,spaceId,ownership,finish:async options=>finished.push([spaceId,JSON.stringify(options)])}
    }})
    if(valid)assert.equal(await result,'finished:96')
    else await assert.rejects(result)
    assert.equal(finished.length,before+Number(valid))
  }
  assert.deepEqual(finished,[[96,'{"keep":[]}']])
})
test('The real verifier checks both captures and the measured trajectory even with a positive runner summary',async t=>{
  const root=mkdtempSync(join(tmpdir(),'agh-vct-qa-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'package.json'),'{}')
  const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(32)])
  for(const [id,correct,shots,pass] of [['ok',true,2,true],['wrong',false,2,false],['incomplete',true,1,false]]){
    const stopped=[],finished=[]
    const result=await runPageVerification({root,repoDir:root,targets:['react'],projectId:'p',taskId:id,
      resolveBin:()=>'/mock/ego',preset:'vct-quick-size',expectedStep:2,
      previewManager:{start:async()=>({status:'running',url}),stop:key=>stopped.push(key)},
      egoRunner:async({script:source,cleanup})=>{
        if(cleanup){
          await exec(source,{useTaskSpace:async name=>({name,spaceId:96,ownership:'agent',finish:async()=>finished.push(name)})})
          return {code:0}
        }
        const cfg=JSON.parse(source.match(/^const cfg=(\{.*\});/m)[1])
        for(const path of Object.values(cfg.shots).slice(0,shots))writeFileSync(path,png)
        const observed={initial:28,afterUp1:30,afterUp2:32,afterDown:30,afterReset:correct?28:29,expectedStep:2}
        return {code:0,stdout:'__AGH_EGO_TASK__96\n__AGH_EGO__'+JSON.stringify({ok:true,observed,taskId:96})}
      }})
    assert.equal(result.ok,pass,id+' '+result.summary)
    assert.deepEqual(stopped,['p-verify'])
    assert.equal(finished.length,1)
  }
})

test('A legacy space explicitly handed over to the user is left untouched',async()=>{
  let touched=false
  await assert.rejects(exec(script(),{
    taskSpace:async name=>({name,spaceId:96,ownership:'agentDelegatedToUser',page:()=>{touched=true;throw Error('must not navigate')}})
  }),/接管/)
  assert.equal(touched,false)
})
