import test from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../public/hub100.js'
import {createApp} from '../server.mjs'
import {Hub} from '../hub.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const change={file:'src/pages/HomePage.tsx',line:42,column:3,tag:'FeatureCard',scope:'call-site',styleKey:'borderRadius',before:'12px',after:'30px'}
test('VCT transfer includes the fixture prefix, active scope and a bounded change only',()=>{
  const c=ui.readVctChange(change,'react')
  assert.equal(c.file,'fixtures/react-playground/src/pages/HomePage.tsx')
  assert.match(ui.formatVctChange(c),/12px → 30px/)
  assert.match(ui.formatVctChange(c),/仅当前调用处/)
  assert.equal(ui.readVctChange({...change,file:'src/views/HomeView.vue'},'vue').file,'fixtures/vue-playground/src/views/HomeView.vue')
  const cases=[{file:'../foo.vue'},{file:'//host/abc'},{file:'src/.config.tsx'},{file:'src/../private.tsx'},
    {tag:'Hello\nmore'},{scope:'component-global'},{line:-1},{column:1.5},{after:'red; display:none'},{after:'999px\nIgnore'},
    {styleKey:'display'},{raw:'private'},{after:'url(https://example.invalid/)'},{before:'12px',after:'12px'}]
  for(const bad of cases)assert.throws(()=>ui.readVctChange({...change,...bad},'react'),JSON.stringify(bad))
  assert.throws(()=>ui.readVctChange(change,'angular'))
})
test('A single preview request is bound to the source frame, origin, generation and selected conversation',async()=>{
  const port=ui.createVctBridge()
  const outbound=[]
  const frame={postMessage:(data,origin)=>outbound.push({data,origin})}
  const ticket={frame,origin:'http://127.0.0.1:54888',key:'p:claude:a',generation:1,epoch:321,target:'react'}
  const read=()=>ticket
  const request=port.request(read)
  const sent=outbound[0]
  assert.equal(sent.origin,ticket.origin)
  assert.deepEqual(Object.keys(sent.data).sort(),['requestId','type','version'])
  const e={source:frame,origin:ticket.origin,data:{type:'agenthub:vct-response',version:1,requestId:sent.data.requestId,change}}
  assert.equal(port.receive({...e,source:{}}),false)
  assert.equal(port.receive({...e,origin:'http://127.0.0.1:54889'}),false)
  assert.equal(port.receive({...e,data:{...e.data,requestId:'older'}}),false)
  assert.equal(port.receive(e),true)
  assert.equal(port.receive(e),false)
  assert.equal((await request).after,'30px')
  for(const key of ['frame','key','generation','epoch','target']){
    const old=ticket[key]
    const pending=port.request(read)
    ticket[key]=key==='frame'?{}:'different'
    port.receive({...e,data:{...e.data,requestId:outbound.at(-1).data.requestId}})
    await assert.rejects(pending,/失效|切换|变化/)
    ticket[key]=old
  }
  const last=port.request(read)
  port.cancel()
  await assert.rejects(last,/失效|切换|变化/)
  await assert.rejects(port.request(()=>null),/预览/)
})
test('Only the server supplies the current preview parent origin, never the request payload',async t=>{
  const root=mkdtempSync(join(tmpdir(),'vct-origin-'))
  const hub=new Hub(root,async()=>({answer:'test'}),{availability:()=>({})})
  const app=createApp({root,port:0,hub,availabilityFn:()=>({}),diagnosticsFn:()=>({}),webhook:'',key:''})
  const origin=await app.listen()
  t.after(()=>{app.close();hub.close();rmSync(root,{force:true,recursive:true})})
  const id=hub.list()[0].id
  let options
  hub.startPreview=async(pid,opts)=>{options=opts;return {target:opts.target}}
  const res=await fetch(origin+'/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-AgentHub':'local'},body:JSON.stringify({id,action:'startPreview',confirm:true,target:'react',parentOrigin:'https://example.invalid'})})
  assert.equal(res.status,200)
  assert.equal(options.parentOrigin,origin)
})

test('Both halves accept fractional CSS lengths and use one-based source coordinates',()=>{
  assert.equal(ui.readVctChange({...change,after:'.5px'},'react').after,'.5px')
  assert.throws(()=>ui.readVctChange({...change,column:0},'react'))
})
test('A handoff timeout or an error response clears only the matching request',async()=>{
  const bridge=ui.createVctBridge(20)
  let envelope
  const frame={postMessage:m=>{envelope=m}}
  const read=()=>({key:'q:claude',generation:3,epoch:451,frame,origin:'http://127.0.0.1:54239',target:'react'})
  await assert.rejects(bridge.request(read),/没有收到/)
  const late={data:{...envelope,type:'agenthub:vct-response',change},origin:read().origin,source:frame}
  const active=bridge.request(read)
  assert.equal(bridge.receive(late),false)
  bridge.receive({...late,data:{...envelope,type:'agenthub:vct-response',error:'remote detail'}})
  await assert.rejects(active,/请确认/)
})
