import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub.mjs'
import {cliArgs} from '../agents.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const fast={model:'gpt-6-luna',effort:'medium'}
const strong={model:'gpt-6.3-astra',effort:'xhigh'}

test('四个成员的选择进入真实命令参数，保持只读和生产模型边界',()=>{
  for(const [agent,choice] of Object.entries({codex:fast,cursor:{model:'grok-4.6'},antigravity:{model:'gemini-4-carbon-high'},claude:{model:'deepseek-flash'}})){
    const args=cliArgs({agent,choice,team:true,engineering:true,cursorId:'sample'})
    const flag=agent==='codex'?'-m':'--model'
    assert.equal(args.filter(x=>x===flag).length,1,agent)
    assert.equal(args[args.indexOf(flag)+1],choice.model)
    if(agent==='codex'){
      assert.ok(args.includes('model_reasoning_effort="medium"'))
      assert.ok(args.includes('read-only'))
    }
  }
})
test('默认模型跨项目、重启保留；覆盖和恢复不改变老任务，切换模型后私聊仍有上下文',async t=>{
  const root=mkdtempSync(join(tmpdir(),'models-'))
  const calls=[]
  const runner=async o=>{calls.push(o);return {answer:'原文暗号 815',session:'test-'+calls.length}}
  let hub=new Hub(root,runner)
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id,other=hub.create('另一个项目')
  const send=key=>hub.submit(id,{key,room:'codex',lead:'codex',mode:'chat',text:'给我一句话'})
  hub.setModels(id,'global',{codex:fast})
  send('a')
  send('b')
  hub.setModels(id,'project',{codex:strong})
  await tick()
  assert.deepEqual(calls.map(c=>c.choice),[fast,fast])
  assert.equal(calls[1].session,'test-1')
  hub.close()
  hub=new Hub(root,runner)
  assert.deepEqual(hub.effectiveModels(id).codex,strong)
  assert.deepEqual(hub.effectiveModels(other).codex,fast)
  send('c')
  await tick()
  assert.deepEqual(calls[2].choice,strong)
  assert.ok(!calls[2].session)
  assert.match(calls[2].prompt,/原文暗号 815/)
  assert.deepEqual(hub.get(id).tasks[0].models.codex,fast)
  for(const invalid of [{codex:{model:'--help'}},{claude:fast},{cursor:{model:'deepseek-v41-flash-1017'}},{codex:{...fast,effort:'bad'}}]){
    assert.throws(()=>hub.setModels(id,'global',invalid))
  }
  hub.setModels(id,'project',{})
  assert.deepEqual(hub.effectiveModels(id).codex,fast)
  hub.setModels(id,'global',{})
  assert.deepEqual(hub.effectiveModels(id),{})
})
test('协作中每位成员使用各自的模型，汇总和复核不受中途切换影响',async t=>{
  const root=mkdtempSync(join(tmpdir(),'models-'))
  const calls=[]
  const hub=new Hub(root,async o=>{
    calls.push(o)
    return o.structured==='plan'?{answer:'初稿',assignments:[{agent:'cursor',job:'写摘要'}]}:{answer:'完成'}
  },{availability:()=>({cursor:true,codex:true})})
  t.after(()=>{hub.close();rmSync(root,{recursive:true,force:true})})
  const id=hub.list()[0].id
  const models={codex:fast,cursor:{model:'composer-2.5'}}
  hub.setModels(id,'global',models)
  hub.submit(id,{key:'c',mode:'team',room:'group',lead:'codex',text:'给我摘要',teamConfig:{lead:'codex',strategy:'all',seats:['cursor','codex'].map(agent=>({agent,focus:''}))}})
  hub.setModels(id,'global',{codex:strong})
  await tick()
  assert.equal(hub.get(id).tasks[0].status,'done')
  assert.equal(calls.length,5)
  for(const call of calls)assert.deepEqual(call.choice,models[call.agent])
})
