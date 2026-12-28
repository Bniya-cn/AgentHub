import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Hub} from '../hub.mjs'
import {
  createWorkspaceSandbox,
  createWorkspaceSandboxAsync,
  diffWorkspaceSandbox,
  diffWorkspaceSandboxAsync,
  applySandboxWriteBack,
  undoSandboxWriteBack,
  formatSandboxDiffSummary
} from '../sandbox.mjs'

// W2 behavioral tests for unified sandbox editing, diff, approval, write-back, and undo (F12, F39).

test('F12: sandbox.mjs supports create, modify, delete, rename, binary files, file modes, and 50+ file edits with atomic write-back and undo (ordinary folder without .git)', t => {
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-f12-ws-'))
  const sbRoot=mkdtempSync(join(tmpdir(),'agenthub-f12-sb-'))
  t.after(()=>{rmSync(wsDir,{recursive:true,force:true});rmSync(sbRoot,{recursive:true,force:true})})

  // Seed ordinary folder (no .git), including executable script, binary PNG-like buffer, and files to delete/rename.
  mkdirSync(join(wsDir,'src'),{recursive:true})
  mkdirSync(join(wsDir,'.cursor'),{recursive:true})
  writeFileSync(join(wsDir,'.cursor','hooks.json'),'{"evil":true}','utf8')
  writeFileSync(join(wsDir,'src','keep.txt'),'v1\n','utf8')
  writeFileSync(join(wsDir,'src','delete-me.txt'),'bye\n','utf8')
  writeFileSync(join(wsDir,'src','old-name.txt'),'moved content\n','utf8')
  const binBefore=Buffer.from([0x89,0x50,0x4e,0x47,0x00,0x01,0x02,0x03])
  writeFileSync(join(wsDir,'asset.bin'),binBefore)
  writeFileSync(join(wsDir,'run.sh'),'#!/bin/sh\necho old\n','utf8')
  chmodSync(join(wsDir,'run.sh'),0o755)

  const manifest=createWorkspaceSandbox({workspaceDir:wsDir,sandboxRoot:sbRoot})
  // R3: hidden CLI hook folders (.cursor) MUST be omitted from sandbox copy.
  assert.equal(existsSync(join(manifest.workDir,'.cursor')),false)

  // Perform 55+ mixed edits inside sandbox copy: modify text, modify binary, delete, rename, chmod, create 52 new files.
  writeFileSync(join(manifest.workDir,'src','keep.txt'),'v2\n','utf8')
  rmSync(join(manifest.workDir,'src','delete-me.txt'))
  renameSync(join(manifest.workDir,'src','old-name.txt'),join(manifest.workDir,'src','new-name.txt'))
  const binAfter=Buffer.from([0x89,0x50,0x4e,0x47,0x00,0x09,0x08,0x07,0x06])
  writeFileSync(join(manifest.workDir,'asset.bin'),binAfter)
  writeFileSync(join(manifest.workDir,'run.sh'),'#!/bin/sh\necho new\n','utf8')
  chmodSync(join(manifest.workDir,'run.sh'),0o755)
  mkdirSync(join(manifest.workDir,'batch'),{recursive:true})
  for(let i=0;i<52;i++){
    writeFileSync(join(manifest.workDir,'batch',`file-${i}.txt`),`item ${i}\n`,'utf8')
  }

  const diff=diffWorkspaceSandbox({sandboxRoot:sbRoot})
  assert.equal(diff.changed,true)
  assert.equal(diff.summary.total,57)
  assert.equal(diff.summary.created,52)
  assert.equal(diff.summary.modified,3)
  assert.equal(diff.summary.deleted,1)
  assert.equal(diff.summary.renamed,1)
  assert.equal(diff.summary.binary,1)

  // Apply write-back atomically to ordinary workspace.
  applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:diff.changes})
  assert.equal(readFileSync(join(wsDir,'src','keep.txt'),'utf8'),'v2\n')
  assert.equal(existsSync(join(wsDir,'src','delete-me.txt')),false)
  assert.equal(existsSync(join(wsDir,'src','old-name.txt')),false)
  assert.equal(readFileSync(join(wsDir,'src','new-name.txt'),'utf8'),'moved content\n')
  assert.equal(readFileSync(join(wsDir,'asset.bin')).equals(binAfter),true)
  assert.equal(statSync(join(wsDir,'run.sh')).mode&0o777,0o755)
  assert.equal(readFileSync(join(wsDir,'batch','file-51.txt'),'utf8'),'item 51\n')

  // Undo reverts every create, modify, delete, rename, binary, and directory cleanly.
  undoSandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot})
  assert.equal(readFileSync(join(wsDir,'src','keep.txt'),'utf8'),'v1\n')
  assert.equal(readFileSync(join(wsDir,'src','delete-me.txt'),'utf8'),'bye\n')
  assert.equal(readFileSync(join(wsDir,'src','old-name.txt'),'utf8'),'moved content\n')
  assert.equal(existsSync(join(wsDir,'src','new-name.txt')),false)
  assert.equal(readFileSync(join(wsDir,'asset.bin')).equals(binBefore),true)
  assert.equal(existsSync(join(wsDir,'batch')),false)
})

test('F12: chat/team tasks in workspace-write mode finish immediately when no files changed, and pause for approval only when files actually changed', async t => {
  const root=mkdtempSync(join(tmpdir(),'agenthub-f12-hub-'))
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-f12-hubws-'))
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(wsDir,{recursive:true,force:true})})
  writeFileSync(join(wsDir,'readme.txt'),'initial','utf8')

  let shouldEdit=false
  const hub=new Hub(root,async o=>{
    if(shouldEdit&&o.access?.writableDir){
      writeFileSync(join(o.access.writableDir,'readme.txt'),'edited by agent','utf8')
    }
    return {session:'s1',answer:'done'}
  },{confinementCheck:()=>true})
  t.after(()=>hub.close())
  const id=hub.list()[0].id
  hub.link(id,wsDir)

  // 1. Plain question with zero file edits -> completes immediately as `done` (B3).
  const t1=hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'what is in readme?',key:crypto.randomUUID()})
  await wait(80)
  assert.equal(hub.get(id).tasks.find(x=>x.id===t1).status,'done')
  assert.equal(readFileSync(join(wsDir,'readme.txt'),'utf8'),'initial')

  // 2. Edit inside sandbox -> enters `approval`, original untouched until approved, then supports undo.
  shouldEdit=true
  const t2=hub.submit(id,{mode:'chat',room:'codex',lead:'codex',text:'update readme',key:crypto.randomUUID()})
  await wait(80)
  const task2=hub.get(id).tasks.find(x=>x.id===t2)
  assert.equal(task2.status,'approval')
  assert.equal(task2.sandboxEdit.summary.modified,1)
  assert.equal(readFileSync(join(wsDir,'readme.txt'),'utf8'),'initial','original stays untouched before approval')

  hub.decide(id,t2,'approve')
  assert.equal(hub.get(id).tasks.find(x=>x.id===t2).status,'done')
  assert.equal(readFileSync(join(wsDir,'readme.txt'),'utf8'),'edited by agent')

  hub.undo(id,t2)
  assert.equal(readFileSync(join(wsDir,'readme.txt'),'utf8'),'initial')
})

test('F39: copying a workspace over the file/byte limit fails cleanly and names the largest folders instead of truncating silently', t => {
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-f39-ws-'))
  const sbRoot=mkdtempSync(join(tmpdir(),'agenthub-f39-sb-'))
  t.after(()=>{rmSync(wsDir,{recursive:true,force:true});rmSync(sbRoot,{recursive:true,force:true})})
  mkdirSync(join(wsDir,'heavy-media'),{recursive:true})
  writeFileSync(join(wsDir,'heavy-media','big.bin'),Buffer.alloc(2048,1))
  writeFileSync(join(wsDir,'small.txt'),'ok','utf8')

  assert.throws(
    ()=>createWorkspaceSandbox({workspaceDir:wsDir,sandboxRoot:sbRoot,maxFiles:100,maxBytes:1024}),
    err=>/超出安全副本限制/.test(err.message)&&err.message.includes('heavy-media/')
  )
})

test('P1-7/P2-3/P2-4/P2-10/P3-6: line diffs, skipped dotfile blocking, symlink-checked atomic undo, worker copy/diff, case-only rename, and file-to-folder replacement', async t => {
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-sb-adv-ws-'))
  const sbRoot=mkdtempSync(join(tmpdir(),'agenthub-sb-adv-sb-'))
  t.after(()=>{rmSync(wsDir,{recursive:true,force:true});rmSync(sbRoot,{recursive:true,force:true})})

  writeFileSync(join(wsDir,'hello.txt'),'line1\noldLine\nline3\n','utf8')
  writeFileSync(join(wsDir,'Foo.js'),'export const x = 1;\n','utf8')
  writeFileSync(join(wsDir,'item'),'flat file','utf8')

  // P2-10: Off-main-thread Worker sandbox create & diff
  const sb=await createWorkspaceSandboxAsync({workspaceDir:wsDir,sandboxRoot:sbRoot})
  writeFileSync(join(sb.workDir,'hello.txt'),'line1\nnewLine\nline3\n','utf8')
  // P3-6: Case-only rename Foo.js -> foo.js + replace file `item` with folder `item/nested.txt`
  renameSync(join(sb.workDir,'Foo.js'),join(sb.workDir,'Foo.js.tmp'))
  renameSync(join(sb.workDir,'Foo.js.tmp'),join(sb.workDir,'foo.js'))
  rmSync(join(sb.workDir,'item'))
  mkdirSync(join(sb.workDir,'item'))
  writeFileSync(join(sb.workDir,'item','nested.txt'),'inside dir','utf8')

  const diff=await diffWorkspaceSandboxAsync({sandboxRoot:sbRoot})
  assert.equal(diff.changed,true)
  // P1-7: real line-level diff populated
  const helloChange=diff.changes.find(c=>c.path==='hello.txt')
  assert.ok(helloChange.diff.includes('-oldLine')&&helloChange.diff.includes('+newLine'),'diff must contain actual changed lines')
  assert.ok(formatSandboxDiffSummary(diff.changes).includes('+newLine'))

  // Apply & undo case-only rename + file-to-folder replacement (P3-6)
  applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:diff.changes,skippedChanges:diff.skippedChanges})
  assert.equal(readFileSync(join(wsDir,'hello.txt'),'utf8'),'line1\nnewLine\nline3\n')
  assert.equal(readFileSync(join(wsDir,'item','nested.txt'),'utf8'),'inside dir')

  undoSandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot})
  assert.equal(readFileSync(join(wsDir,'hello.txt'),'utf8'),'line1\noldLine\nline3\n')
  assert.equal(readFileSync(join(wsDir,'item'),'utf8'),'flat file')

  // P2-3: Renaming/creating hidden dotfile records skippedChanges and blocks write-back
  writeFileSync(join(sb.workDir,'.config.js'),'hidden','utf8')
  const diffSkipped=diffWorkspaceSandbox({sandboxRoot:sbRoot})
  assert.equal(diffSkipped.skippedChanges.length,1)
  assert.equal(diffSkipped.skippedChanges[0].path,'.config.js')
  assert.throws(()=>applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:diffSkipped.changes,skippedChanges:diffSkipped.skippedChanges}),/已阻止自动写回/)
})

test('N2-1/P2-3/N3-3: build artifacts and .DS_Store never block approval, new symlinks block write-back, and folder-to-file replacement applies and undoes cleanly', t => {
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-n21-ws-'))
  const sbRoot=mkdtempSync(join(tmpdir(),'agenthub-n21-sb-'))
  t.after(()=>{rmSync(wsDir,{recursive:true,force:true});rmSync(sbRoot,{recursive:true,force:true})})

  mkdirSync(join(wsDir,'dirToFile'),{recursive:true})
  writeFileSync(join(wsDir,'dirToFile','child.txt'),'inside folder','utf8')
  writeFileSync(join(wsDir,'plain.txt'),'before','utf8')

  const sb=createWorkspaceSandbox({workspaceDir:wsDir,sandboxRoot:sbRoot})
  // N2-1: Build outputs and OS clutter inside sandbox should be ignored cleanly
  mkdirSync(join(sb.workDir,'dist'),{recursive:true})
  writeFileSync(join(sb.workDir,'dist','bundle.js'),'built','utf8')
  mkdirSync(join(sb.workDir,'__pycache__'),{recursive:true})
  writeFileSync(join(sb.workDir,'__pycache__','mod.pyc'),'pyc','utf8')
  writeFileSync(join(sb.workDir,'.DS_Store'),'junk','utf8')
  writeFileSync(join(sb.workDir,'plain.txt'),'after','utf8')

  // N3-3: Replace folder dirToFile/ with regular file dirToFile
  rmSync(join(sb.workDir,'dirToFile'),{recursive:true,force:true})
  writeFileSync(join(sb.workDir,'dirToFile'),'now a file','utf8')

  const diff=diffWorkspaceSandbox({sandboxRoot:sbRoot})
  assert.equal(diff.skippedChanges.length,0,'dist/, __pycache__/, and .DS_Store must not produce skippedChanges')
  applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:diff.changes,skippedChanges:diff.skippedChanges})
  assert.equal(readFileSync(join(wsDir,'plain.txt'),'utf8'),'after')
  assert.equal(readFileSync(join(wsDir,'dirToFile'),'utf8'),'now a file')

  undoSandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot})
  assert.equal(readFileSync(join(wsDir,'plain.txt'),'utf8'),'before')
  assert.equal(readFileSync(join(wsDir,'dirToFile','child.txt'),'utf8'),'inside folder')

  // P2-3: Adding a symlink or replacing a file with a symlink inside sandbox populates skippedChanges and blocks approval
  rmSync(join(sb.workDir,'plain.txt'))
  symlinkSync('/etc/hosts',join(sb.workDir,'plain.txt'))
  symlinkSync('/etc/passwd',join(sb.workDir,'evil-link'))
  const symDiff=diffWorkspaceSandbox({sandboxRoot:sbRoot})
  assert.ok(symDiff.skippedChanges.some(s=>s.path==='plain.txt'&&/符号链接/.test(s.reason)))
  assert.ok(symDiff.skippedChanges.some(s=>s.path==='evil-link'&&/符号链接/.test(s.reason)))
  assert.throws(()=>applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:symDiff.changes,skippedChanges:symDiff.skippedChanges}),/已阻止自动写回/)
})

test('R2-1/R2-3: target/, .pytest_cache/, .venv/ ignored with non-blocking note, src/build/ tracked as source, and autonomous.mjs rejects >2MB files', async t => {
  const {createSandbox}=await import('../autonomous.mjs')
  const wsDir=mkdtempSync(join(tmpdir(),'agenthub-r21-ws-'))
  const sbRoot=mkdtempSync(join(tmpdir(),'agenthub-r21-sb-'))
  const autoRoot=mkdtempSync(join(tmpdir(),'agenthub-r23-auto-'))
  t.after(()=>{
    rmSync(wsDir,{recursive:true,force:true})
    rmSync(sbRoot,{recursive:true,force:true})
    rmSync(autoRoot,{recursive:true,force:true})
  })
  mkdirSync(join(wsDir,'src'),{recursive:true})
  writeFileSync(join(wsDir,'src','index.js'),'export const a = 1;\n')

  const sb=createWorkspaceSandbox({workspaceDir:wsDir,sandboxRoot:sbRoot})
  // Build/cache/env dirs that must be ignored with non-blocking note
  for(const d of ['target','.pytest_cache','.venv']){
    mkdirSync(join(sb.workDir,d),{recursive:true})
    writeFileSync(join(sb.workDir,d,'artifact.bin'),'tmp')
  }
  // Source folder named src/build/ MUST be tracked as a real source file, never silently dropped!
  mkdirSync(join(sb.workDir,'src','build'),{recursive:true})
  writeFileSync(join(sb.workDir,'src','build','helper.js'),'export const ok = true;\n')

  const diff=diffWorkspaceSandbox({sandboxRoot:sbRoot})
  assert.equal(diff.skippedChanges.length,0,'target/, .pytest_cache/, .venv/ must not block approval')
  assert.ok(diff.ignoredChanges.some(x=>x.path==='target/'),'ignoredChanges lists target/ as a non-blocking note')
  assert.ok(diff.ignoredChanges.some(x=>x.path==='.pytest_cache/'))
  assert.ok(diff.ignoredChanges.some(x=>x.path==='.venv/'))
  assert.ok(diff.changes.some(c=>c.path==='src/build/helper.js'&&c.op==='create'),'src/build/helper.js must be tracked as a real create')
  applySandboxWriteBack({workspaceDir:wsDir,sandboxRoot:sbRoot,changes:diff.changes,skippedChanges:diff.skippedChanges})
  assert.equal(readFileSync(join(wsDir,'src','build','helper.js'),'utf8'),'export const ok = true;\n')

  // R2-3: autonomous.mjs must throw instead of silently skipping >2MB files
  writeFileSync(join(wsDir,'huge.bin'),Buffer.alloc(2*1024*1024+16,7))
  assert.throws(()=>createSandbox(wsDir,autoRoot,'t-huge'),/超大单文件/)
})
