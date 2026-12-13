import {join,resolve,sep} from 'node:path'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,lstatSync,realpathSync,rmSync} from 'node:fs'
import {executable,windows,windowsCommand,stopProcess} from './platform.mjs'
import {inspectWorkspace,PreviewManager} from './workspace.mjs'

const LOCAL_URL_RE=/^http:\/\/127\.0\.0\.1:\d+\/$/
const SAFE_SHOT_RE=/^[a-z0-9._-]+\.png$/i
const PNG_MAGIC='89504e470d0a1a0a'
const EGO_TASK_MARK='__AGH_EGO_TASK__'
const EGO_RESULT_MARK='__AGH_EGO__'

export function inspectEgo({resolveBin=null}={}){
  const path=typeof resolveBin==='function'?resolveBin():(executable('ego-browser')||'')
  if(!path){
    return {ready:false,path:'',reason:'未找到本机 ego-browser 命令，无法执行自动页面验收。'}
  }
  return {ready:true,path,reason:''}
}

export function buildEgoFinishScript(numericId){
  const id=typeof numericId==='boolean'?NaN:Number(numericId)
  if(!Number.isSafeInteger(id)||id<=0)throw Error('无效的 Ego 任务编号。')
  return 'const task=await taskSpace('+id+');await task.finish({keep:[]});console.log("finished:"+(task.spaceId??task.id??'+id+'));\n'
}

export function buildEgoScript({url,preset='basic',expectedStep=2,taskName,shots={}}){
  if(!LOCAL_URL_RE.test(url))throw Error('自动页面验收仅允许访问本机 127.0.0.1 预览地址。')
  if(!['basic','vct-quick-size'].includes(preset))throw Error('不支持的页面验收预设。')
  const step=Math.min(5,Math.max(1,Math.round(Number(expectedStep)||2)))
  const safeName=String(taskName||'agenthub-verify').replace(/[^a-z0-9._-]/gi,'-').slice(0,48)
  const cfg=JSON.stringify({url,preset,expectedStep:step,shots})
  if(preset==='basic'){
    return `const cfg=${cfg};
const task=await taskSpace(${JSON.stringify(safeName)});
const taskId=[task&&task.spaceId,task&&task.id,task&&task.taskId].map(v=>typeof v==='boolean'?NaN:Number(v)).find(n=>Number.isSafeInteger(n)&&n>0)||0;
if(taskId>0)console.log(${JSON.stringify(EGO_TASK_MARK)}+taskId);
const result={taskId,ok:false,preset:'basic',title:'',textLength:0,observed:{},checks:[],error:''};
try{
  const p=task.page('p1');
  await p.goto(cfg.url);
  await p.waitForSelector('body',{timeout:8000});
  const snap=await p.evaluate(async()=>{
    await new Promise(r=>setTimeout(r,350));
    const text=(document.body?.innerText||'').trim();
    return {title:document.title||'',textLength:text.length,hasHeading:Boolean(document.querySelector('h1,h2,[role=heading]'))};
  },null);
  result.title=snap.title||'';
  result.textLength=Number(snap.textLength||0);
  result.observed=snap;
  const nonEmpty=result.textLength>0;
  result.checks.push({label:'页面加载完成且正文非空（'+result.textLength+' 字符）',ok:nonEmpty});
  if(cfg.shots?.page)await p.screenshot({path:cfg.shots.page});
  result.ok=nonEmpty;
  if(!nonEmpty)result.error='页面渲染为空，未检测到可见正文内容。';
}catch(err){
  result.ok=false;
  result.error=err?.message||String(err);
}finally{
  console.log(${JSON.stringify(EGO_RESULT_MARK)}+JSON.stringify(result));
}
`
  }
  // Controlled VCT interactive quick-size verification adhering strictly to Ego v2.2.1 contract.
  return `const cfg=${cfg};
const task=await taskSpace(${JSON.stringify(safeName)});
const taskId=[task&&task.spaceId,task&&task.id,task&&task.taskId].map(v=>typeof v==='boolean'?NaN:Number(v)).find(n=>Number.isSafeInteger(n)&&n>0)||0;
if(taskId>0)console.log(${JSON.stringify(EGO_TASK_MARK)}+taskId);
const result={taskId,ok:false,preset:'vct-quick-size',title:'',observed:{expectedStep:cfg.expectedStep},checks:[],error:''};
try{
  const p=task.page('p1');
  await p.goto(cfg.url);
  await p.waitForSelector('#vct-launch',{timeout:8000});
  await p.click('#vct-launch');
  await p.waitForSelector('h1',{timeout:8000});
  await p.click('h1');
  const ready=await p.evaluate(async()=>{
    const deadline=Date.now()+6000;
    while(Date.now()<deadline){
      const sr=document.querySelector('vct-root')?.shadowRoot;
      const edit=sr?.querySelector('#edit-section');
      const up=sr?.querySelector('#quick-size-up-btn');
      const down=sr?.querySelector('#quick-size-down-btn');
      const reset=sr?.querySelector('#reset-draft-btn');
      const h1=document.querySelector('h1');
      if(edit&&up&&down&&reset&&h1){
        const fs=parseFloat(getComputedStyle(h1).fontSize);
        return {found:true,initial:Math.round(fs*10)/10,title:document.title||''};
      }
      await new Promise(r=>setTimeout(r,120));
    }
    const sr=document.querySelector('vct-root')?.shadowRoot;
    return {
      found:false,
      hasRoot:Boolean(document.querySelector('vct-root')),
      hasShadow:Boolean(sr),
      hasEdit:Boolean(sr?.querySelector('#edit-section')),
      hasUp:Boolean(sr?.querySelector('#quick-size-up-btn')),
      hasDown:Boolean(sr?.querySelector('#quick-size-down-btn')),
      hasReset:Boolean(sr?.querySelector('#reset-draft-btn'))
    };
  },null);
  if(!ready?.found){
    result.observed={...result.observed,...(ready||{})};
    result.checks.push({label:'打开点选调优面板并找到字号快捷按钮与重置按钮',ok:false});
    if(cfg.shots?.up){try{await p.screenshot({path:cfg.shots.up})}catch{}}
    throw new Error('未能在 vct-root shadowRoot 中找到 #edit-section 或 #quick-size-up-btn / #quick-size-down-btn / #reset-draft-btn');
  }
  result.title=ready.title||'';
  result.checks.push({label:'点选调优面板打开（初始 h1 字号 '+ready.initial+'px）',ok:ready.initial>0});
  const stepUp=await p.evaluate(async()=>{
    const waitFrames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,80))));
    const read=()=>Math.round(parseFloat(getComputedStyle(document.querySelector('h1')).fontSize)*10)/10;
    const sr=document.querySelector('vct-root')?.shadowRoot;
    const up=sr?.querySelector('#quick-size-up-btn');
    up.click();
    await waitFrames();
    const afterUp1=read();
    up.click();
    await waitFrames();
    const afterUp2=read();
    return {afterUp1,afterUp2};
  },null);
  if(cfg.shots?.up)await p.screenshot({path:cfg.shots.up});
  const stepDownReset=await p.evaluate(async()=>{
    const waitFrames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,80))));
    const read=()=>Math.round(parseFloat(getComputedStyle(document.querySelector('h1')).fontSize)*10)/10;
    const sr=document.querySelector('vct-root')?.shadowRoot;
    sr?.querySelector('#quick-size-down-btn').click();
    await waitFrames();
    const afterDown=read();
    sr?.querySelector('#reset-draft-btn').click();
    await waitFrames();
    const afterReset=read();
    return {afterDown,afterReset};
  },null);
  if(cfg.shots?.reset)await p.screenshot({path:cfg.shots.reset});
  const initial=ready.initial;
  const afterUp1=stepUp.afterUp1;
  const afterUp2=stepUp.afterUp2;
  const afterDown=stepDownReset.afterDown;
  const afterReset=stepDownReset.afterReset;
  const step=cfg.expectedStep;
  const near=(a,b)=>typeof a==='number'&&typeof b==='number'&&Math.abs(a-b)<=0.2;
  const okUp1=near(afterUp1,initial+step);
  const okUp2=near(afterUp2,afterUp1+step);
  const okDown=near(afterDown,afterUp2-step);
  const okReset=near(afterReset,initial);
  result.observed={initial,afterUp1,afterUp2,afterDown,afterReset,expectedStep:step};
  const seq=initial+'→'+afterUp1+'→'+afterUp2+'→'+afterDown+'→'+afterReset;
  const expSeq=initial+'→'+(initial+step)+'→'+(initial+step*2)+'→'+(initial+step)+'→'+initial;
  result.checks.push(
    {label:'增加一次字号（期望 '+(initial+step)+'px，实测 '+afterUp1+'px）',ok:okUp1},
    {label:'再次增加字号（期望 '+(initial+step*2)+'px，实测 '+afterUp2+'px）',ok:okUp2},
    {label:'减小一次字号（期望 '+(initial+step)+'px，实测 '+afterDown+'px）',ok:okDown},
    {label:'重置回原值（期望 '+initial+'px，实测 '+afterReset+'px）',ok:okReset}
  );
  result.ok=ready.initial>0&&okUp1&&okUp2&&okDown&&okReset;
  if(!result.ok)result.error='实测字号轨迹 '+seq+'，与期望步长 '+step+'（'+expSeq+'）不一致。';
}catch(err){
  result.ok=false;
  result.error=err?.message||String(err);
}finally{
  console.log(${JSON.stringify(EGO_RESULT_MARK)}+JSON.stringify(result));
}
`
}

function appendBounded(buf,chunk,max){
  const next=buf+chunk
  if(next.length<=max)return next
  const headLen=Math.min(4096,Math.floor(max/4))
  const tailLen=max-headLen-1
  return next.slice(0,headLen)+'\n'+next.slice(-tailLen)
}

function execEgoNodejs({egoPath,script,signal,timeoutMs=60000}){
  const start=Date.now()
  return new Promise(resolveRun=>{
    if(signal?.aborted)return resolveRun({code:-1,durationMs:0,cancelled:true,timedOut:false,stdout:'',stderr:'已取消'})
    let child
    try{
      const spec=windows?windowsCommand(egoPath,['nodejs']):{file:egoPath,args:['nodejs']}
      child=spawn(spec.file,spec.args,{shell:false,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['pipe','pipe','pipe']})
    }catch(err){
      return resolveRun({code:-1,durationMs:Date.now()-start,cancelled:false,timedOut:false,stdout:'',stderr:'启动 ego-browser 失败：'+(err.code?err.code+' ':'')+err.message})
    }
    let stdout='',stderr='',timedOut=false,cancelled=false,done=false
    const MAX_BUF=262144
    const onAbort=()=>{cancelled=true;stopProcess(child)}
    const timer=setTimeout(()=>{timedOut=true;stopProcess(child)},Math.min(120000,Math.max(2000,timeoutMs)))
    signal?.addEventListener('abort',onAbort,{once:true})
    child.stdin.on('error',()=>{})
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data',b=>{stdout=appendBounded(stdout,b,MAX_BUF)})
    child.stderr.on('data',b=>{stderr=appendBounded(stderr,b,MAX_BUF)})
    const finish=code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',onAbort)
      resolveRun({code:code??-1,durationMs:Date.now()-start,cancelled,timedOut,stdout,stderr})
    }
    child.on('error',err=>{stderr=appendBounded(stderr,'\n'+(err.code?err.code+' ':'')+err.message,MAX_BUF);finish(-1)})
    child.on('close',code=>finish(code??-1))
    try{child.stdin.end(script)}catch{}
  })
}

function isPlainObject(v){
  return Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
}

function isValidEgoResult(v){
  if(!isPlainObject(v))return false
  if(typeof v.ok!=='boolean')return false
  if(v.preset!==undefined&&typeof v.preset!=='string')return false
  if(v.error!==undefined&&typeof v.error!=='string')return false
  if(v.title!==undefined&&typeof v.title!=='string')return false
  if(v.textLength!==undefined&&(typeof v.textLength!=='number'||!Number.isFinite(v.textLength)))return false
  if(v.observed!==undefined&&!isPlainObject(v.observed))return false
  if(v.checks!==undefined&&!Array.isArray(v.checks))return false
  if(v.taskId!==undefined&&(!Number.isSafeInteger(v.taskId)||v.taskId<0))return false
  if(v.spaceId!==undefined&&(!Number.isSafeInteger(v.spaceId)||v.spaceId<0))return false
  return true
}

function parseTaskMarkerLine(trimmed){
  if(!trimmed.startsWith(EGO_TASK_MARK))return 0
  const rest=trimmed.slice(EGO_TASK_MARK.length).trim()
  if(!/^[1-9]\d*$/.test(rest))return 0
  const n=Number(rest)
  return Number.isSafeInteger(n)&&n>0?n:0
}

function parseResultMarkerLine(trimmed){
  if(!trimmed.startsWith(EGO_RESULT_MARK))return null
  const rest=trimmed.slice(EGO_RESULT_MARK.length).trim()
  if(!rest.startsWith('{')||!rest.endsWith('}'))return null
  try{
    const candidate=JSON.parse(rest)
    return isValidEgoResult(candidate)?candidate:null
  }catch{
    return null
  }
}

// 兼容 ego-browser 2.2.1 将 console.log 全部写往 stderr 的情况，统一严格解析 stdout 与 stderr
export function parseEgoOutput(stdoutOrRes,stderr=''){
  const streams=isPlainObject(stdoutOrRes)
    ?[stdoutOrRes.stdout,stdoutOrRes.stderr]
    :[stdoutOrRes,stderr]
  let taskId=0,parsed=null
  for(const chunk of streams){
    if(typeof chunk!=='string'||!chunk)continue
    for(const line of chunk.split(/\r\n|\r|\n/)){
      const trimmed=line.trim()
      if(!trimmed)continue
      if(trimmed.startsWith(EGO_TASK_MARK)){
        const n=parseTaskMarkerLine(trimmed)
        if(n>0)taskId=n
      }else if(trimmed.startsWith(EGO_RESULT_MARK)){
        const candidate=parseResultMarkerLine(trimmed)
        if(candidate)parsed=candidate
      }
    }
  }
  if(!taskId){
    const fallbackId=[parsed?.spaceId,parsed?.taskId].find(n=>Number.isSafeInteger(n)&&n>0)
    if(fallbackId)taskId=fallbackId
  }
  return {taskId,parsed}
}

function describeParsedFailure(parsed){
  const explicit=typeof parsed?.error==='string'?parsed.error.trim():''
  if(explicit)return explicit
  if(Array.isArray(parsed?.checks)){
    const failed=parsed.checks
      .filter(c=>c&&c.ok===false&&typeof c.label==='string'&&c.label.trim())
      .map(c=>c.label.trim())
    if(failed.length)return failed.join('；')
  }
  return '页面验收断言未通过'
}

function formatRawOutputReason(execRes,{includeMarkerFallback=false}={}){
  const streams=[execRes?.stderr,execRes?.stdout]
  const rawLines=[]
  const nonMarkerLines=[]
  const primaryLines=[]
  for(const s of streams){
    if(typeof s!=='string'||!s)continue
    for(const line of s.split(/\r\n|\r|\n/)){
      const trimmed=line.trim()
      if(!trimmed)continue
      rawLines.push(trimmed)
      if(parseTaskMarkerLine(trimmed)>0||parseResultMarkerLine(trimmed))continue
      nonMarkerLines.push(trimmed)
      if(!/^at\s+/.test(trimmed))primaryLines.push(trimmed)
    }
  }
  const chosen=primaryLines.length?primaryLines
    :nonMarkerLines.length?nonMarkerLines
    :(includeMarkerFallback?rawLines:[])
  const text=chosen.join(' | ')
  const clipped=text.length>300?text.slice(-300):text
  if(!includeMarkerFallback)return clipped
  const hasBadExit=typeof execRes?.code==='number'&&execRes.code!==0
  if(clipped&&hasBadExit)return 'exitCode='+execRes.code+'；'+clipped
  if(clipped)return clipped
  if(hasBadExit)return '无输出，exitCode='+execRes.code
  return '无输出'
}

function validPngFile(file){
  try{
    const st=lstatSync(file)
    if(st.isSymbolicLink()||!st.isFile()||st.size<32||st.size>16*1024*1024)return false
    return readFileSync(file).subarray(0,8).toString('hex')===PNG_MAGIC
  }catch{return false}
}

export function readEvidencePng(root,projectId,taskId,fileName){
  if(typeof fileName!=='string'||!SAFE_SHOT_RE.test(fileName))throw Error('截图文件名无效')
  const dir=join(root,projectId,'evidence',taskId)
  if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())throw Error('验收截图不存在')
  const realDir=realpathSync(dir)
  const full=resolve(realDir,fileName)
  if(!full.startsWith(realDir+sep))throw Error('截图路径无效')
  let st,real
  try{st=lstatSync(full);real=realpathSync(full)}catch{throw Error('验收截图不存在')}
  if(real!==full||st.isSymbolicLink()||!st.isFile()||st.size<32||st.size>16*1024*1024)throw Error('验收截图无效')
  const buf=readFileSync(full)
  if(buf.subarray(0,8).toString('hex')!==PNG_MAGIC)throw Error('验收截图格式无效')
  return buf
}

export async function runPageVerification({
  root,projectId,taskId,repoDir,changes=[],targets,preset='basic',expectedStep=2,
  previewManager=null,signal=null,resolveBin=null,egoRunner=null,attempt=1
}){
  const start=Date.now()
  const step=Math.min(5,Math.max(1,Math.round(Number(expectedStep)||2)))
  const ego=inspectEgo({resolveBin})
  if(!ego.ready){
    return {
      ok:false,preset,expectedStep:step,durationMs:Date.now()-start,
      summary:ego.reason,results:[]
    }
  }
  const info=inspectWorkspace(repoDir)
  const chosenTargets=Array.isArray(targets)&&targets.length
    ?targets.filter(x=>['react','vue'].includes(x))
    :(info.previews.length?[...info.previews]:['react'])
  if(!chosenTargets.length){
    return {
      ok:false,preset,expectedStep:step,durationMs:Date.now()-start,
      summary:'当前工程未配置 React/Vue 预览脚本，无法执行自动页面验收。',results:[]
    }
  }
  const evidenceDir=join(root,projectId,'evidence',taskId)
  mkdirSync(evidenceDir,{recursive:true,mode:0o700})
  const ownPm=!previewManager
  const pm=previewManager||new PreviewManager(root,{timeoutMs:180000})
  const previewKey=projectId+'-verify'
  // 清理阶段强制不复用可能已取消的 signal，确保 task.finish({keep:[]}) 独立完成
  const runScript=egoRunner||(({script,signal:s,cleanup=false})=>execEgoNodejs({
    egoPath:ego.path,
    script,
    signal:cleanup?null:s,
    timeoutMs:cleanup?20000:60000
  }))
  const results=[]
  try{
    for(const target of chosenTargets){
      if(signal?.aborted)throw Error('任务已停止')
      const tStart=Date.now()
      const stamp='a'+attempt+'-'+target+'-'+randomUUID().slice(0,6)
      const shotDefs=preset==='vct-quick-size'
        ?[
          {key:'up',file:stamp+'-up.png',label:(target==='vue'?'Vue':'React')+' 点选调优字号放大截图'},
          {key:'reset',file:stamp+'-reset.png',label:(target==='vue'?'Vue':'React')+' 重置回原值截图'}
        ]
        :[{key:'page',file:stamp+'-page.png',label:(target==='vue'?'Vue':'React')+' 本地页面截图'}]
      const shots={}
      for(const sd of shotDefs)shots[sd.key]=join(evidenceDir,sd.file)
      let egoTaskId=0
      try{
        const prev=await pm.start({projectId:previewKey,repoDir,target,changes,taskId})
        if(signal?.aborted)throw Error('任务已停止')
        if(prev?.status!=='running'||!LOCAL_URL_RE.test(prev.url||'')){
          results.push({
            target,ok:false,url:prev?.url||'',durationMs:Date.now()-tStart,
            observed:{},checks:[{label:'启动候选副本本地预览',ok:false}],
            error:prev?.error||'未能启动候选副本本地预览',screenshots:[]
          })
          continue
        }
        const script=buildEgoScript({url:prev.url,preset,expectedStep:step,taskName:'agenthub-'+target+'-'+stamp,shots})
        let execRes
        try{
          execRes=await runScript({script,signal,target,url:prev.url,workDir:pm.workDirOf?.(previewKey)||''})
        }catch(err){
          const fromErr=parseEgoOutput(err?.stdout,err?.stderr)
          const rawErrTaskId=typeof err?.taskId==='boolean'?NaN:Number(err?.taskId)
          egoTaskId=fromErr.taskId||(Number.isSafeInteger(rawErrTaskId)&&rawErrTaskId>0?rawErrTaskId:0)
          throw err
        }
        const {taskId:parsedTaskId,parsed}=parseEgoOutput(execRes)
        egoTaskId=parsedTaskId
        const validShots=[]
        for(const sd of shotDefs){
          if(validPngFile(shots[sd.key]))validShots.push({label:sd.label,file:sd.file})
          else rmSync(shots[sd.key],{force:true})
        }
        const cancelled=Boolean(execRes?.cancelled||signal?.aborted)
        const timedOut=Boolean(!cancelled&&execRes?.timedOut)
        const ok=Boolean(!cancelled&&!timedOut&&execRes?.code===0&&parsed?.ok===true&&validShots.length>0)
        let error=''
        if(cancelled){
          error='页面验收已取消'
        }else if(timedOut){
          const detail=(parsed&&!parsed.ok?describeParsedFailure(parsed):'')||formatRawOutputReason(execRes,{includeMarkerFallback:false})
          error=detail?'Ego 页面验收超时（'+detail+'）':'Ego 页面验收超时'
        }else if(!parsed){
          error='Ego 未返回可解析的页面验收结果（'+formatRawOutputReason(execRes,{includeMarkerFallback:true})+'）'
        }else if(parsed.ok!==true){
          error=describeParsedFailure(parsed)
        }else if(execRes?.code!==0){
          const detail=formatRawOutputReason(execRes,{includeMarkerFallback:false})
          error='Ego 进程异常退出（exitCode='+(execRes?.code??-1)+(detail?'：'+detail:'')+'）'
        }else if(!validShots.length){
          error='未生成有效的本地 PNG 验收截图，不能标为通过'
        }
        results.push({
          target,ok,url:prev.url,durationMs:Date.now()-tStart,
          observed:parsed?.observed||{},
          checks:Array.isArray(parsed?.checks)?parsed.checks:[],
          error,
          screenshots:validShots
        })
      }finally{
        if(egoTaskId>0){
          try{await runScript({script:buildEgoFinishScript(egoTaskId),signal:null,target,cleanup:true})}catch{}
        }
        pm.stop(previewKey)
      }
    }
  }finally{
    if(ownPm)pm.stopAll()
  }
  const passed=results.filter(r=>r.ok).length
  const ok=results.length>0&&passed===results.length
  const failedItems=results.filter(r=>!r.ok)
  const summary=ok
    ?'Ego 自动页面验收通过（'+results.map(r=>(r.target==='vue'?'Vue':'React')+(r.observed?.initial?(' '+r.observed.initial+'→'+r.observed.afterUp1+'→'+r.observed.afterUp2+'→'+r.observed.afterDown+'→'+r.observed.afterReset):'')).join('，')+'）'
    :'Ego 自动页面验收未通过（'+passed+' / '+results.length+' 通过）：'+failedItems.map(r=>(r.target==='vue'?'Vue':'React')+'：'+(r.error||'断言失败')).join('；')
  return {ok,preset,expectedStep:step,durationMs:Date.now()-start,summary,results}
}
