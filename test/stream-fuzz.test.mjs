import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {normalizeStreamLine,runAgent} from '../agents.mjs'

// W1 behavioral fuzz tests for CLI stream parsers (F03 + empty Antigravity SUCCESS trap).

test('F03: malformed JSON lines (null, missing item, non-string result, huge line) never crash parser or runAgent across all 4 CLIs', async t => {
  const huge='{"type":"noise","pad":"'+'x'.repeat(200000)+'"}'
  const fuzzLines=[
    'null',
    '123',
    '"just a string"',
    '[]',
    '{}',
    '{"type":"item.completed"}',
    '{"type":"item.completed","item":null}',
    '{"type":"item.completed","item":"not-an-object"}',
    '{"type":"result","subtype":"success","result":12345}',
    '{"event":"result","result":null}',
    '{"event":"result","result":"not-an-object"}',
    '{"type":"result","result":{"nested":true}}',
    huge,
    'not even json {{{'
  ]
  for(const agent of ['codex','claude','cursor','antigravity']){
    for(const line of fuzzLines){
      assert.doesNotThrow(()=>normalizeStreamLine(agent,line),`${agent} threw on ${line.slice(0,40)}`)
    }
  }

  // Also run a real mock child process printing `null`, missing `item`, and non-string `result` via runAgent.
  const dir=mkdtempSync(join(tmpdir(),'agenthub-f03-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const mockCli=join(dir,'mock-codex.mjs')
  writeFileSync(mockCli,`#!${process.execPath}
process.stdin.resume()
console.log('null')
console.log(JSON.stringify({type:'thread.started',thread_id:'t-f03'}))
console.log(JSON.stringify({type:'item.completed'}))
console.log(JSON.stringify({type:'item.completed',item:null}))
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'{"answer":"safe","handoff":""}'}}))
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}))
`,'utf8')
  chmodSync(mockCli,0o755)
  const out=await runAgent({
    agent:'codex',
    program:mockCli,
    cwd:dir,
    prompt:'hi',
    signal:new AbortController().signal,
    structured:true
  })
  assert.equal(out.session,'t-f03')
  assert.equal(out.answer,'safe')
})

test('F03: Antigravity empty SUCCESS reply is treated as a refused/failed action instead of silent success', async t => {
  const norm=normalizeStreamLine('antigravity',JSON.stringify({
    event:'result',
    result:{status:'SUCCESS',conversation_id:'c1',response:'   '}
  }))
  assert.equal(norm.kind,'error')
  assert.equal(norm.refused,true)

  const dir=mkdtempSync(join(tmpdir(),'agenthub-f03-agy-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const mockAgy=join(dir,'mock-agy.mjs')
  writeFileSync(mockAgy,`#!${process.execPath}
process.stdin.resume()
console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'c-empty',response:''}}))
`,'utf8')
  chmodSync(mockAgy,0o755)
  await assert.rejects(
    runAgent({agent:'antigravity',program:mockAgy,cwd:dir,prompt:'edit file',signal:new AbortController().signal,structured:false}),
    /空结果|权限|中止/
  )
})

test('Pair Claude stream starts and assistant repeats with the right tool result in a synthetic executable',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'tool-events-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const program=join(dir,'test-stream.mjs')
 const a={type:'tool_use',id:'private-id',name:'Read',input:{path:'private-value'}}
 const events=[{type:'stream_event',event:{type:'content_block_start',content_block:a}},
   {type:'assistant',message:{content:[a,{type:'tool_use',id:'second',name:'private-name'},{type:'tool_use',id:'third',name:'Skill'}]}},
   {type:'user',message:{content:[{type:'tool_result',tool_use_id:'second',is_error:true,content:'private-output'},
     {type:'tool_result',tool_use_id:'no-match',is_error:false},{type:'tool_result',tool_use_id:a.id,is_error:false}]}},
   {type:'result',session_id:'sample-session',modelUsage:{'claude-test':{}},result:'OK'}]
 writeFileSync(program,'#!'+process.execPath+'\nprocess.stdin.resume()\n'+events.map(m=>'console.log('+JSON.stringify(JSON.stringify(m))+')').join('\n')+'\n',{mode:0o755})
 const progress=[]
 await runAgent({agent:'claude',official:true,program,cwd:dir,prompt:'test',signal:new AbortController().signal,progress:e=>progress.push(e)})
 assert.deepEqual(progress.findLast(e=>e.kind==='toolReport')?.tools,[{category:'read',status:'ok'},{category:'other',status:'failed'},{category:'skill',status:'unknown'}])
 assert.doesNotMatch(JSON.stringify(progress),/private-|no-match/)
})

test('Tool evidence is bounded and conflicts never become success, including duplicate and malformed packets',async()=>{
 const {createToolReporter}=await import('../agents.mjs')
 const received=[]
 const event=createToolReporter('claude',e=>received.push(e))
 const start=id=>event({type:'assistant',message:{content:[{type:'tool_use',name:'private-name',id}]}})
 const end=(id,is_error)=>event({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error}]}})
 for(const id of [null,'',[],false,3,'x'.repeat(512)])start(id)
 end('orphan',false)
 assert.equal(received.length,0)
 start('a');start('a');end('a','false');assert.equal(received.length,1)
 end('a',false);end('a',false);assert.equal(received.length,2)
 end('a',true);end('a',false)
 assert.equal(received.at(-1).tools[0].status,'unknown')
 for(let i=0;i<88;i++)start('key'+i)
 assert.equal(received.at(-1).tools.length,64)
 assert.ok(received.at(-1).limited)
 assert.doesNotMatch(JSON.stringify(received),/private-name|key27|orphan/)
})
