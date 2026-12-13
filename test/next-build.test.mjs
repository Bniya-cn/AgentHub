import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,readdirSync,realpathSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {join} from 'node:path'
import {detectFramework,prepareFrameworkPreview} from '../framework.mjs'
import {stopProcess} from '../platform.mjs'
import {VisualPreview} from '../visual.mjs'

function listPreviewDirs(dataRoot,projectId){
  const dir=join(dataRoot,projectId,'visual-previews')
  if(!existsSync(dir))return []
  return readdirSync(dir)
}

// Install a local stub Next.js package with configurable version and build/start behavior.
function installNextStub(targetDir,{version='16.5.1',pageSource='pages/index.js',behavior='version-strict',recordFile=''}={}){
  const nextDir=join(targetDir,'node_modules','next')
  mkdirSync(join(nextDir,'dist','bin'),{recursive:true})
  const pkg={name:'next',type:'commonjs',bin:{next:'./dist/bin/next'}}
  if(version!==null)pkg.version=version
  writeFileSync(join(nextDir,'package.json'),JSON.stringify(pkg,null,2))

  const stub=`'use strict'
const {createServer}=require('node:http')
const {readFileSync,writeFileSync,mkdirSync,existsSync}=require('node:fs')
const {join}=require('node:path')

const args=process.argv.slice(2)
const cmd=args[0]
const version=${JSON.stringify(version)}
const behavior=${JSON.stringify(behavior)}
const pageSource=${JSON.stringify(pageSource)}
const recordFile=${JSON.stringify(recordFile)}

if(cmd==='build'){
  if(recordFile){
    writeFileSync(recordFile,JSON.stringify({args,cwd:process.cwd(),version}),'utf8')
  }
  if(behavior==='turbopack-err'){
    process.stdout.write('▲ Next.js 16.5.1 (Turbopack)\\n\\n  Creating an optimized production build ...\\n  Compiling / ...\\n')
    const frames=Array.from({length:12},(_,i)=>'    at step'+i+' ('+join(process.cwd(),'node_modules','next','dist','build','index.js')+':'+(10+i)+':5)').join('\\n')
    process.stderr.write('Error: Could not find the Next.js package (next/package.json)\\n'+frames+'\\nNode.js v26.0.0\\n')
    process.exit(1)
  }
  if(behavior==='path-leak-err'){
    const fakeRepo=${JSON.stringify(targetDir)}
    process.stderr.write(
      '\\x1b[31mError: Failed to compile '+join(process.cwd(),pageSource)+':5:1 referencing '+join(fakeRepo,'node_modules','next','index.js')+
      ' and file:///Users/secretuser/private/a.js and C:\\\\Users\\\\secretuser\\\\app\\\\b.ts\\x1b[0m\\n'+
      '    at loader ('+join(process.cwd(),'node_modules','next','loader.js')+':10:2)\\n'+
      'Error: secondary cascaded noise\\n'
    )
    process.exit(1)
  }
  if(behavior==='stdout-type-err'){
    process.stdout.write(
      '▲ Next.js 16.5.1 (webpack)\\n'+
      'Creating an optimized production build ...\\n'+
      'Failed to compile.\\n\\n'+
      './'+pageSource+':3:10\\n'+
      "Type error: Cannot find name 'BrokenSymbol'.\\n"+
      '  1 | export default function Home(){}\\n'
    )
    process.stderr.write('> Build failed because of webpack errors\\n')
    process.exit(1)
  }
  if(behavior==='version-strict'){
    const major=typeof version==='string'?Number((version.match(/^(\\d+)/)||[])[1]):NaN
    const hasWebpack=args.includes('--webpack')
    if(major>=16&&!hasWebpack){
      process.stderr.write('Error: Could not find the Next.js package (next/package.json)\\n    at turbopack ('+join(process.cwd(),'node_modules','next','dist','build.js')+':1:1)\\n')
      process.exit(1)
    }
    if((!Number.isFinite(major)||major<16)&&hasWebpack){
      process.stderr.write("error: unknown option '--webpack'\\n")
      process.exit(1)
    }
  }
  const srcFile=join(process.cwd(),pageSource)
  const srcText=existsSync(srcFile)?readFileSync(srcFile,'utf8'):'MISSING'
  const m=srcText.match(/TITLE\\s*=\\s*['"]([^'"]+)['"]/)
  const title=m?m[1]:'Hello World'
  mkdirSync(join(process.cwd(),'.next'),{recursive:true})
  writeFileSync(join(process.cwd(),'.next','rendered.html'),'<!doctype html><html><head><title>'+title+'</title></head><body><h1>'+title+'</h1></body></html>\\n')
  process.exit(0)
}

if(cmd==='start'){
  if(behavior==='fail-start-path'){
    process.stderr.write('Error: listen EADDRINUSE in '+process.cwd()+'\\n    at listen ('+join(process.cwd(),'node_modules','next','server.js')+':9:1)\\n')
    process.exit(1)
  }
  const hostIdx=args.indexOf('-H')
  const portIdx=args.indexOf('-p')
  const host=hostIdx>=0?args[hostIdx+1]:'127.0.0.1'
  const port=Number(portIdx>=0?args[portIdx+1]:3000)
  const html=readFileSync(join(process.cwd(),'.next','rendered.html'),'utf8')
  const srv=createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end(html)
  })
  srv.listen(port,host,()=>{console.log('Ready on http://'+host+':'+port)})
  process.on('SIGTERM',()=>{srv.closeAllConnections?.();srv.close(()=>process.exit(0))})
  process.on('SIGINT',()=>{srv.closeAllConnections?.();srv.close(()=>process.exit(0))})
}else{
  process.stderr.write('unexpected next command: '+args.join(' ')+'\\n')
  process.exit(2)
}
`
  writeFileSync(join(nextDir,'dist','bin','next'),stub)
}

test('Next.js >=16（含 16.5.1、canary、子目录 hoisted 17.x）在隔离副本固定执行 next build --webpack 并正常预览',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-next16-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})

  // 1. Official hello-world style Next 16.5.1 repo (Pages Router, no index.html).
  const repo16=join(base,'hello-world-16')
  mkdirSync(join(repo16,'pages'),{recursive:true})
  const rec16=join(base,'rec-16.json')
  installNextStub(repo16,{version:'16.5.1',pageSource:'pages/index.js',behavior:'version-strict',recordFile:rec16})
  writeFileSync(join(repo16,'package.json'),JSON.stringify({
    name:'hello-world',
    scripts:{dev:'next dev',build:'next build',start:'next start'},
    dependencies:{next:'latest',react:'latest','react-dom':'latest'}
  }))
  const origPage='export default function Home(){ const TITLE = "Hello Next 16"; return <h1>{TITLE}</h1> }\n'
  writeFileSync(join(repo16,'pages','index.js'),origPage)

  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  const started=await vp.start({
    projectId:'p-next16',
    repoDir:repo16,
    entry:'index.html',
    changes:[{path:'pages/index.js',op:'modify',before:origPage,after:origPage.replace('Hello Next 16','你好 Next 16.5.1')}],
    injectPicker:true
  })
  assert.equal(started.framework?.kind,'next')
  const recorded16=JSON.parse(readFileSync(rec16,'utf8'))
  assert.deepEqual(recorded16.args,['build','--webpack'])
  const html=await (await fetch(started.url)).text()
  assert.ok(html.includes('你好 Next 16.5.1'))
  assert.ok(html.includes('data-agenthub-picker="1"'))
  assert.equal(readFileSync(join(repo16,'pages','index.js'),'utf8'),origPage)
  vp.stop('p-next16')
  await new Promise(r=>setTimeout(r,80))
  assert.equal(listPreviewDirs(dataRoot,'p-next16').length,0)

  // 2. Next 16 prerelease (16.0.0-canary.1) also passes --webpack.
  const repoCanary=join(base,'next-canary')
  mkdirSync(join(repoCanary,'app'),{recursive:true})
  const recCanary=join(base,'rec-canary.json')
  installNextStub(repoCanary,{version:'16.0.0-canary.1',pageSource:'app/page.tsx',behavior:'version-strict',recordFile:recCanary})
  writeFileSync(join(repoCanary,'package.json'),JSON.stringify({name:'canary',dependencies:{next:'16.0.0-canary.1',react:'19.0.0'}}))
  writeFileSync(join(repoCanary,'app','page.tsx'),'const TITLE = "Canary 16"\n')
  const fwCanary=detectFramework(repoCanary,'index.html')
  assert.equal(fwCanary?.kind,'next')
  const sbCanary=join(base,'sb-canary')
  const prepCanary=await prepareFrameworkPreview({realRepo:realpathSync(repoCanary),sandboxRoot:sbCanary,framework:fwCanary})
  try{
    assert.deepEqual(JSON.parse(readFileSync(recCanary,'utf8')).args,['build','--webpack'])
  }finally{
    if(prepCanary.child){
      stopProcess(prepCanary.child)
      await new Promise(r=>setTimeout(r,60))
    }
    rmSync(sbCanary,{recursive:true,force:true})
  }

  // 3. Monorepo subdir Next app with hoisted Next 17.0.0 also passes --webpack.
  const mono17=join(base,'mono-17')
  const app17=join(mono17,'apps','hello')
  mkdirSync(join(app17,'pages'),{recursive:true})
  const rec17=join(base,'rec-17.json')
  installNextStub(mono17,{version:'17.0.0',pageSource:'pages/index.js',behavior:'version-strict',recordFile:rec17})
  writeFileSync(join(mono17,'package.json'),JSON.stringify({name:'mono',private:true}))
  writeFileSync(join(app17,'package.json'),JSON.stringify({name:'hello',dependencies:{next:'17.0.0',react:'19.0.0'}}))
  writeFileSync(join(app17,'pages','index.js'),'const TITLE = "Hoisted Next 17"\n')
  const s17=await vp.start({projectId:'p-next17',repoDir:mono17,entry:'apps/hello/index.html',changes:[]})
  assert.equal(s17.framework?.kind,'next')
  assert.deepEqual(JSON.parse(readFileSync(rec17,'utf8')).args,['build','--webpack'])
  vp.stop('p-next17')
  await new Promise(r=>setTimeout(r,80))
  assert.equal(listPreviewDirs(dataRoot,'p-next17').length,0)
})

test('Next.js 旧版（<16 如 15.5.0、14.2.15 及无版本字段）保持固定 next build 不追加 --webpack',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-next-old-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})
  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  for(const [idx,ver] of [[1,'15.5.0'],[2,'14.2.15'],[3,null]]){
    const repo=join(base,'next-old-'+idx)
    mkdirSync(join(repo,'pages'),{recursive:true})
    const rec=join(base,'rec-old-'+idx+'.json')
    installNextStub(repo,{version:ver,pageSource:'pages/index.js',behavior:'version-strict',recordFile:rec})
    writeFileSync(join(repo,'package.json'),JSON.stringify({name:'old-'+idx,dependencies:{next:ver||'15.0.0',react:'19.0.0'}}))
    writeFileSync(join(repo,'pages','index.js'),'const TITLE = "Old Next '+idx+'"\n')

    const started=await vp.start({projectId:'p-old-'+idx,repoDir:repo,entry:'index.html',changes:[]})
    assert.equal(started.framework?.kind,'next')
    assert.deepEqual(JSON.parse(readFileSync(rec,'utf8')).args,['build'])
    vp.stop('p-old-'+idx)
    await new Promise(r=>setTimeout(r,60))
    assert.equal(listPreviewDirs(dataRoot,'p-old-'+idx).length,0)
  }
})

test('构建与启动失败摘要保留第一条真实 error（不被堆栈/stdout 淹没）并隐藏所有本机路径',async t=>{
  const base=mkdtempSync(join(tmpdir(),'hub-next-diag-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const dataRoot=join(base,'data')
  mkdirSync(dataRoot,{recursive:true})
  const vp=new VisualPreview(dataRoot)
  t.after(()=>vp.stopAll())

  const realBase=realpathSync(base)
  const realHome=realpathSync(homedir())
  const assertNoLocalPath=msg=>{
    assert.equal(msg.includes(base),false,'must hide temp base path: '+msg)
    assert.equal(msg.includes(realBase),false,'must hide real temp base path: '+msg)
    assert.equal(msg.includes(realHome),false,'must hide homedir path: '+msg)
    assert.equal(msg.includes('/Users/'),false,'must hide /Users/ path: '+msg)
    assert.equal(msg.includes('/var/folders/'),false,'must hide /var/folders/ path: '+msg)
    assert.equal(msg.includes('file:///'),false,'must hide file:// URL: '+msg)
    assert.equal(/[A-Za-z]:\\/.test(msg),false,'must hide Windows drive path: '+msg)
  }

  // 1. Turbopack stderr error buried above 12 stack frames + stdout progress lines.
  const repo1=join(base,'err-turbo')
  mkdirSync(join(repo1,'pages'),{recursive:true})
  installNextStub(repo1,{version:'16.5.1',pageSource:'pages/index.js',behavior:'turbopack-err'})
  writeFileSync(join(repo1,'package.json'),JSON.stringify({name:'e1',dependencies:{next:'16.5.1',react:'19.0.0'}}))
  writeFileSync(join(repo1,'pages','index.js'),'export default function Home(){return null}\n')
  let err1=null
  try{await vp.start({projectId:'p-err1',repoDir:repo1,entry:'index.html'})}catch(e){err1=e}
  assert.ok(err1,'expected build failure')
  assert.ok(err1.message.includes('Could not find the Next.js package (next/package.json)'),err1.message)
  assert.equal(err1.message.includes('Creating an optimized production build'),false,err1.message)
  assert.equal(err1.message.includes('at step0'),false,err1.message)
  assertNoLocalPath(err1.message)
  assert.equal(listPreviewDirs(dataRoot,'p-err1').length,0)

  // 2. First error line itself contains ANSI escapes, work/repo paths, file:// URL, Windows path, followed by secondary noise.
  const repo2=join(base,'err-paths')
  mkdirSync(join(repo2,'pages'),{recursive:true})
  installNextStub(repo2,{version:'16.5.1',pageSource:'pages/index.js',behavior:'path-leak-err'})
  writeFileSync(join(repo2,'package.json'),JSON.stringify({name:'e2',dependencies:{next:'16.5.1',react:'19.0.0'}}))
  writeFileSync(join(repo2,'pages','index.js'),'export default function Home(){return null}\n')
  let err2=null
  try{await vp.start({projectId:'p-err2',repoDir:repo2,entry:'index.html'})}catch(e){err2=e}
  assert.ok(err2,'expected build failure')
  assert.ok(err2.message.includes('Failed to compile'),err2.message)
  assert.ok(err2.message.includes('pages/index.js'),err2.message)
  assert.equal(err2.message.includes('secondary cascaded noise'),false,err2.message)
  assert.equal(/\x1b\[/.test(err2.message),false,'must strip ANSI escape codes')
  assert.equal(err2.message.includes('secretuser'),false,err2.message)
  assertNoLocalPath(err2.message)
  assert.equal(listPreviewDirs(dataRoot,'p-err2').length,0)

  // 3. Compile Type error written on stdout while stderr only has generic webpack wrapper line.
  const repo3=join(base,'err-stdout')
  mkdirSync(join(repo3,'pages'),{recursive:true})
  installNextStub(repo3,{version:'16.5.1',pageSource:'pages/index.js',behavior:'stdout-type-err'})
  writeFileSync(join(repo3,'package.json'),JSON.stringify({name:'e3',dependencies:{next:'16.5.1',react:'19.0.0'}}))
  writeFileSync(join(repo3,'pages','index.js'),'export default function Home(){return null}\n')
  let err3=null
  try{await vp.start({projectId:'p-err3',repoDir:repo3,entry:'index.html'})}catch(e){err3=e}
  assert.ok(err3,'expected build failure')
  assert.ok(err3.message.includes("Type error: Cannot find name 'BrokenSymbol'"),err3.message)
  assertNoLocalPath(err3.message)
  assert.equal(listPreviewDirs(dataRoot,'p-err3').length,0)

  // 4. Next start failure preserves first real error and hides local paths.
  const repo4=join(base,'err-start')
  mkdirSync(join(repo4,'pages'),{recursive:true})
  installNextStub(repo4,{version:'15.5.0',pageSource:'pages/index.js',behavior:'fail-start-path'})
  writeFileSync(join(repo4,'package.json'),JSON.stringify({name:'e4',dependencies:{next:'15.5.0',react:'19.0.0'}}))
  writeFileSync(join(repo4,'pages','index.js'),'export default function Home(){return null}\n')
  let err4=null
  try{await vp.start({projectId:'p-err4',repoDir:repo4,entry:'index.html'})}catch(e){err4=e}
  assert.ok(err4,'expected start failure')
  assert.ok(err4.message.includes('EADDRINUSE'),err4.message)
  assertNoLocalPath(err4.message)
  assert.equal(listPreviewDirs(dataRoot,'p-err4').length,0)
})
