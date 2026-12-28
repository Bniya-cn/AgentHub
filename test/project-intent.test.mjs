import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createSyncController} from '../public/hub100.js'

test('A delayed refresh requested by a previous conversation cannot undo a project switch',async()=>{
  const src=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  const start=src.indexOf('async function refresh(')
  const fragment=src.slice(start,src.indexOf('\n}',start)+2)
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const ctx={project:{id:'a'},switching:true,pendingProject:'b'}
  const visited=[]
  ctx.syncCtrl=createSyncController({pollFn:async opts=>{
    if(!visited.length)await gate
    const id=opts.id ?? ctx.project.id
    visited.push(id);ctx.project={id}
  }})
  runInNewContext(fragment,ctx)
  const switchToB=ctx.refresh(true,'b')
  const lateA=ctx.refresh(true)
  release()
  await Promise.all([switchToB,lateA])
  assert.equal(ctx.project.id,'b',JSON.stringify(visited))
  assert.ok(!visited.includes('a'))
})
