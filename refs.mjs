import {join,resolve,relative,sep,isAbsolute,parse,dirname,basename} from 'node:path'
import {homedir,tmpdir} from 'node:os'
import {readFileSync,statSync,lstatSync,realpathSync,readdirSync} from 'node:fs'
import {writeFileSync,renameSync,rmSync,chmodSync} from 'node:fs'
import {randomUUID,createHash} from 'node:crypto'
import {validateBindableWorkspace,isSecretPath,isBlockedWorkspaceFile} from './access.mjs'
const skillsHome=join(homedir(),'.codex','skills')
export const defaultSkillsHome=skillsHome
export const defaultClaudeSkillsHome=join(homedir(),'.claude','skills')
export const defaultAgentsSkillsHome=join(homedir(),'.agents','skills')
export const defaultCursorSkillsHome=join(homedir(),'.cursor','skills')
export const defaultAntigravitySkillsHome=join(homedir(),'.gemini','config','skills')
export const SKILL_SLUG_ALIASES=Object.freeze({
  'brand-launch-video':Object.freeze(['brand-launch-video','brand-launch-video-star'])
})
export function skillSlug(name){
  if(typeof name!=='string')return ''
  return name.trim().replace(/^(?:codex|claude)-/,'')
}
export const allowed=/\.(?:[cm]?[jt]sx?|vue|svelte|html?|css|less|s[ac]ss|mdx?|txt|py|json[c5]?|ya?ml|toml|csv|rs|go|java|kt|swift|dart|rb|sh|sql|xml|php|c|cpp|h|lua|graphql)$/i
export const blocked=/^(?:\.|node_modules$|dist$|build$|coverage$|vendor$|target$|out$|__pycache__$)|^(?:\.env(?:\.[^/]*)?|\.credentials(?:\.json)?|credentials\.json|secrets?\.json|auth\.json|hosts\.yml|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*\.(?:pem|key|p12|pfx|keystore))$/i
export const isTestFile=path=>/(?:^|\/)(?:test|tests|__tests__)\/.*\.[cm]?js$|\.(?:test|spec)\.[cm]?js$/i.test(path)
export const relativeFile=path=>path.replaceAll('\\','/')
export function safePath(path){
 return typeof path==='string' && path.length<=500 && !path.includes(':') && !/[\x00-\x1f\\]/.test(path)
   && !isBlockedWorkspaceFile(path) && allowed.test(path)
}
export const protectedDoc=/(^|\/)(AGENTS|CLAUDE|GEMINI|PROJECT-HANDOFF)\.md$/i
export function isGitMarker(dir){
 const git=lstatSync(join(dir,'.git'),{throwIfNoEntry:false})
 return Boolean(git&&(git.isDirectory()||git.isFile()))
}
export function folder(root,id){
 const path=join(root,'workspaces.json')
 if(!statSync(path,{throwIfNoEntry:false}))return
 let dir
 try{dir=JSON.parse(readFileSync(path,'utf8'))[id]}catch{return}
 if(typeof dir==='string'&&isAbsolute(dir)&&statSync(dir,{throwIfNoEntry:false})?.isDirectory()){
   const resolved=realpathSync(dir)
   if(resolved!==parse(resolved).root&&resolved!==realpathSync(homedir())&&resolved!==realpathSync(root))return resolved
 }
}
function validSkill(name){
 return typeof name==='string' && /^(?:codex|claude)-[a-z0-9-]+$/.test(name)
}
function readSkillFromDir(skillsDir,dirName){
 if(!skillsDir||!dirName||!/^[a-z0-9][a-z0-9-]*$/.test(dirName))return null
 if(!statSync(skillsDir,{throwIfNoEntry:false})?.isDirectory())return null
 let rootReal
 try{rootReal=realpathSync(skillsDir)}catch{return null}
 const skillDir=resolve(rootReal,dirName)
 if(!skillDir.startsWith(rootReal+sep))return null
 let dirSt
 try{dirSt=lstatSync(skillDir)}catch{return null}
 if(dirSt.isSymbolicLink()||!dirSt.isDirectory())return null
 const skillFile=resolve(skillDir,'SKILL.md')
 if(!skillFile.startsWith(skillDir+sep))return null
 let st,real
 try{st=lstatSync(skillFile);real=realpathSync(skillFile)}catch{return null}
 if(real!==skillFile||st.isSymbolicLink()||!st.isFile()||st.size===0||st.size>65536)return null
 let raw
 try{raw=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(skillFile))}catch{return null}
 if(!raw.trim()||raw.includes('\0'))return null
 return {name:dirName,body:raw}
}
// Qualified guides are read-only text attachments. Discovery never loads their bodies.
const guideKey=/^(project|personal):([A-Za-z0-9][A-Za-z0-9_.-]{0,119})$/
const guideLabel=(origin,slug)=>(origin==='project'?'项目':'个人')+' · '+slug
function guideRoot(project,origin,root,skills){
 const ws=origin==='project'?folder(root,project.id):null
 if(origin==='project'&&(!ws||project.localAccess==='isolated'))return null
 if(origin==='personal'&&(!skills||basename(dirname(skills))!=='.codex'))return null
 const dir=join(ws||dirname(dirname(skills)),'.claude','skills')
 try{
  if(realpathSync(dir)!==dir||!lstatSync(dir).isDirectory())return null
  return dir
 }catch{return null}
}
function guideFile(dir,slug){
 if(!dir)return null
 const file=join(dir,slug,'SKILL.md')
 try{
  const st=lstatSync(file)
  if(!st.isFile()||st.nlink!==1||st.size===0||st.size>65536||realpathSync(file)!==file)return null
  return file
 }catch{return null}
}
function listGuides(project,root,skills){
 const items=[]
 for(const origin of ['project','personal']){
  const dir=guideRoot(project,origin,root,skills)
  if(!dir)continue
  let dirs
  try{dirs=readdirSync(dir,{withFileTypes:true})}catch{continue}
  for(const entry of dirs){
   const name=origin+':'+entry.name
   if(entry.isDirectory()&&guideKey.test(name)&&guideFile(dir,entry.name))items.push({name,label:guideLabel(origin,entry.name)})
  }
 }
 return items
}
function pinnedGuide(project,name,root,skills){
 const [,origin,slug]=guideKey.exec(name)
 const file=guideFile(guideRoot(project,origin,root,skills),slug)
 if(!file)throw Error('这份指南已不可用，请检查来源或重新选择。')
 const ref=checked('skill',name,new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file)))
 ref.hash=createHash('sha256').update(JSON.stringify([project.id,file,name,ref.hash])).digest('hex')
 return {...ref,label:guideLabel(origin,slug)}
}
export function resolveSkillForAgent(ref,{agent,official=false,skills=skillsHome,agentSkills=null}={}){
 if(!ref||ref.kind!=='skill'||typeof ref.name!=='string')return ref
 if(guideKey.test(ref.name))return ref
 const slug=skillSlug(ref.name)
 if(!slug)return ref
 const slugs=SKILL_SLUG_ALIASES[slug]||[slug]
 const customSkills=Boolean(skills&&skills!==skillsHome&&!agentSkills)
 const candidates=[]
 if(customSkills){
   if(agent==='claude'&&official){
     for(const s of slugs)candidates.push([skills,'claude-'+s])
   }else if(agent==='codex'){
     for(const s of slugs)candidates.push([skills,'codex-'+s])
   }else if(agent==='antigravity'||agent==='cursor'){
     for(const s of slugs)candidates.push([skills,s])
     for(const s of slugs)candidates.push([skills,'codex-'+s])
   }
 }else{
   const claudeDir=agentSkills?.claude??defaultClaudeSkillsHome
   const codexDir=agentSkills?.codex??(skills||skillsHome)
   const agentsDir=agentSkills?.agents??defaultAgentsSkillsHome
   const cursorDir=agentSkills?.cursor??defaultCursorSkillsHome
   const agyDir=agentSkills?.antigravity??defaultAntigravitySkillsHome
   if(agent==='claude'&&official){
     for(const s of slugs)candidates.push([claudeDir,'claude-'+s])
   }else if(agent==='codex'){
     for(const s of slugs)candidates.push([codexDir,'codex-'+s])
   }else if(agent==='antigravity'){
     for(const s of slugs)candidates.push([agyDir,s])
     for(const s of slugs)candidates.push([agentsDir,s])
     for(const s of slugs)candidates.push([codexDir,'codex-'+s])
   }else if(agent==='cursor'){
     for(const s of slugs)candidates.push([cursorDir,s])
     for(const s of slugs)candidates.push([agentsDir,s])
     for(const s of slugs)candidates.push([codexDir,'codex-'+s])
   }
 }
 const sourceDir=skills||skillsHome
 for(const [dir,candidateName] of candidates){
   if(candidateName===ref.name&&dir===sourceDir)return ref
   const hit=readSkillFromDir(dir,candidateName)
   if(hit){
     return {...ref,name:hit.name,logicalName:ref.name,body:hit.body,mapped:hit.name!==ref.name,reloaded:true}
   }
 }
 return ref
}
export function catalog(project,{root,skills=skillsHome,guides=false}){
 const dir=folder(root,project.id),files=[]
 let scanned=0
 function walk(path,depth){
   if(depth>12)return
   let entries
   try{entries=readdirSync(path,{withFileTypes:true})}catch{return}
   for(const entry of entries){
     if(++scanned>12000)return
     if(blocked.test(entry.name)||entry.isSymbolicLink())continue
     const full=join(path,entry.name)
     if(entry.isDirectory())walk(full,depth+1)
     else if(entry.isFile()){
       const name=relativeFile(relative(dir,full))
       if(safePath(name))files.push(name)
     }
   }
 }
 if(dir)walk(dir,0)
 const installed=statSync(skills,{throwIfNoEntry:false})?readdirSync(skills,{withFileTypes:true}).filter(d=>d.isDirectory()&&validSkill(d.name)&&lstatSync(join(skills,d.name,'SKILL.md'),{throwIfNoEntry:false})?.isFile()).map(d=>d.name):[]
 const sorted=files.sort()
 return {...(guides?{guideSources:listGuides(project,root,skills)}:{}),skills:installed.sort(),files:sorted,tests:sorted.filter(isTestFile),limited:scanned>12000}
}
function checked(kind,name,body){
 if(typeof body!=='string'||!body.trim()||body.includes('\0')||Buffer.byteLength(body)>65536)throw Error('仅支持非空 UTF-8 文本，每项最多 64 KiB。')
 return {kind,name,body,hash:createHash('sha256').update(body).digest('hex')}
}
export function readRef(project,kind,name,{root,skills=skillsHome,claudeSkills=defaultClaudeSkillsHome}){
 if(kind==='result'&&typeof name==='string'){
   const [taskId,type,key,...rest]=name.split('/')
   const t=project.tasks.find(item=>item.id===taskId&&item.room==='group')
   if(!t||rest.length)throw Error('该成果不在当前项目群。')
   const result=(label,body)=>({...checked(kind,name,body),label})
   if(type==='run'){
     const r=t.runs.find(item=>item.id===key&&item.status==='done'&&!item.question&&!item.helpRequest)
     if(r)return result(r.agent+' · '+r.role,r.answer)
   }
   if(type==='web'&&t.browse?.status==='done')return result(t.browse.title||'网页摘录',t.browse.url+'\n'+t.browse.text)
   if(type==='tests'&&t.autonomous?.lastTest){
     const test=t.autonomous.lastTest
     return result('测试报告',[test.summary,test.output].filter(Boolean).join('\n'))
   }
   if(type==='file'&&/^\d+$/.test(key)){
     const change=t.autonomous?.changes?.[Number(key)]
     if(change)return result(change.path,change.after)
   }
   if(type==='draft'&&t.draft)return result(t.engineering?'工程草稿':project.file,t.draft)
   if(type==='picture'&&t.picture&&t.status==='done'&&/^[a-f0-9-]{36}$/.test(t.id)){
     const path=join(root,project.id,'images',t.id+'.png')
     if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())throw Error('找不到本次生成的图片。')
     const digest=createHash('sha256').update(readFileSync(path)).digest('hex')
     return {...result('生成图片',t.runs.at(-1)?.answer||t.text),hash:digest,imageTask:t.id}
   }
   throw Error('该成果暂不可引用。')
 }
 if(kind==='document'&&name===project.file)return checked(kind,name,project.versions.at(-1).content)
 const skill=kind==='skill'
 if(skill&&typeof name==='string'&&guideKey.test(name))return pinnedGuide(project,name,root,skills)
 if(!(skill?validSkill(name):kind==='file'&&safePath(name)))throw Error('引用无效或不在允许范围。')
 const skillBase=skill&&name.startsWith('claude-')&&skills===skillsHome?claudeSkills:skills
 const dir=skill?realpathSync(skillBase):folder(root,project.id)
 if(!dir)throw Error('项目没有关联此目录。')
 const path=resolve(dir,name,...(skill?['SKILL.md']:[]))
 if(!path.startsWith(dir+sep))throw Error('不支持链接或项目外文件。')
 let real,stat
 try{real=realpathSync(path);stat=lstatSync(path)}catch(e){
   if(e?.code==='ENOENT'||e?.code==='ENOTDIR')throw Error('找不到该文件，可能已被移动或删除。')
   throw e
 }
 if(real!==path||stat.isSymbolicLink())throw Error('不支持链接或项目外文件。')
 if(!stat.isFile()||stat.size>65536)throw Error('仅支持 64 KiB 以内的文本。')
 return checked(kind,name,new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)))
}
export function freezeRefs(p,refs,root,skills=skillsHome){
 if(!Array.isArray(refs)||refs.length>6)throw Error('每次最多引用 6 项。')
 const named=new Map()
 for(const ref of refs){
   if(ref?.kind!=='skill'||typeof ref.name!=='string')continue
   const scoped=guideKey.test(ref.name)
   const key=skillSlug(ref.name.replace(/^(project|personal):/,'')).toLowerCase()
   if(named.has(key)&&(scoped||named.get(key)))throw Error('同名指南只能引用一份，请先移除原来的选择。')
   named.set(key,scoped)
 }
 let size=0
 return refs.map(ref=>{
   if(!ref||typeof ref!=='object')throw Error('无效引用')
   const {kind,name,body,hash}=ref
   const item=kind==='upload'&&safePath(name)?checked(kind,name,body):readRef(p,kind,name,{root,skills})
   if(kind!=='upload'&&item.hash!==hash)throw Error('引用内容已变化，请移除后重新选择：'+name)
   size+=Buffer.byteLength(item.body)
   if(size>98304)throw Error('本轮引用合计超过 96 KiB，请减少引用。')
   return item
 })
}

// Safely detect and read local absolute/home paths mentioned in user messages (blocks credentials & $HOME hidden dotfiles; never grants parent directory write access — F13).
const MSG_ABS_PATH_RE=/(?:^|[\s"'`「『(\[{:,，、：]|\p{Script=Han})((?:\/(?:Users|home|tmp|var\/folders|private\/tmp|private\/var\/folders|opt|Volumes)\/|~\/|[A-Za-z]:[\\/])[^\s"'`」』)\]}:,，、：。！？!?<>|]+)/gu
const DIR_AUTO_DOCS=['proment.md','prompt.md','README.md','package.json']

function isSafeGlobalPath(realPath,{home=homedir(),dataRoot=''}={}){
  if(!realPath||isSecretPath(realPath,{home,dataRoot}))return false
  let homeReal='',tmpReal=''
  try{homeReal=realpathSync(home)}catch{homeReal=home}
  try{tmpReal=realpathSync(tmpdir())}catch{tmpReal=tmpdir()}
  const allowedRoots=[homeReal,tmpReal,'/tmp','/private/tmp','/Volumes']
  return allowedRoots.some(r=>r&&(realPath===r||realPath.startsWith(r+sep)))
}

export function resolveMessagePaths(text,{existingRefs=[],maxFiles=4,maxInlineBytes=4096,maxTotalBytes=16384,home=homedir(),dataRoot=''}={}){
  if(typeof text!=='string'||!text.trim())return {refs:[],dirs:[],files:[],summary:[]}
  const refs=[],dirs=[],files=[],summary=[]
  const seenFiles=new Set((existingRefs||[]).map(r=>r?.name).filter(Boolean))
  const seenMentioned=new Set()
  let usedBytes=0

  const addMentionedFile=fileReal=>{
    if(!fileReal||seenMentioned.has(fileReal)||!isSafeGlobalPath(fileReal,{home,dataRoot}))return
    seenMentioned.add(fileReal)
    files.push(fileReal)
  }

  const readTextFile=(filePath,limit=maxInlineBytes)=>{
    let st,real
    try{st=statSync(filePath);real=realpathSync(filePath)}catch{return null}
    if(!st.isFile()||st.size===0||!isSafeGlobalPath(real,{home,dataRoot}))return null
    if(seenFiles.has(real))return null
    seenFiles.add(real)
    // Single-file mention grants read-only access to THAT file only — never adds parent folder or $HOME (F13).
    addMentionedFile(real)
    // Skip auto-inlining large files (>4 KiB) so agents read them directly when permitted.
    if(st.size>limit||refs.length>=maxFiles||usedBytes+st.size>maxTotalBytes){
      summary.push({name:basename(real),path:real,kind:'file',deferred:true,bytes:st.size})
      return null
    }
    let body
    try{body=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(real))}catch{
      summary.push({name:basename(real),path:real,kind:'file',deferred:true,bytes:st.size})
      return null
    }
    if(!body.trim()||body.includes('\0')){
      summary.push({name:basename(real),path:real,kind:'file',deferred:true,bytes:st.size})
      return null
    }
    const bytes=Buffer.byteLength(body,'utf8')
    usedBytes+=bytes
    const item={kind:'file',name:real,label:real,body,hash:createHash('sha256').update(body).digest('hex'),autoPath:true}
    refs.push(item)
    summary.push({name:basename(real),path:real,kind:'file',chars:body.length,bytes})
    return item
  }

  const candidates=[]
  let m
  MSG_ABS_PATH_RE.lastIndex=0
  while((m=MSG_ABS_PATH_RE.exec(text))!==null){
    let raw=m[1].trim()
    if(!raw)continue
    if(raw.startsWith('~/'))raw=join(home,raw.slice(2))
    candidates.push(raw)
  }

  for(const raw of candidates){
    if(summary.length>=maxFiles*2)break
    const trimmed=raw.length>1&&raw.endsWith('/')?raw.slice(0,-1):raw
    let target=raw,st=null
    try{st=statSync(raw)}catch{}
    if(!st&&trimmed!==raw){
      try{st=statSync(trimmed);target=trimmed}catch{}
    }
    if(!st)continue
    let real
    try{real=realpathSync(target)}catch{continue}
    if(!isSafeGlobalPath(real,{home,dataRoot}))continue
    if(st.isFile()){
      readTextFile(real)
    }else if(st.isDirectory()){
      // Directory mentions provide a read-only manifest & docs; never auto-grant write directory access (F13).
      if(seenFiles.has(real))continue
      let entries=[]
      try{
        entries=readdirSync(real,{withFileTypes:true})
          .filter(e=>e.name&&!blocked.test(e.name)&&!isSecretPath(join(real,e.name),{home,dataRoot}))
          .slice(0,60)
          .map(e=>e.name+(e.isDirectory()?'/':''))
      }catch{}
      const manifest='Directory: '+real+'\nEntries:\n'+(entries.length?entries.map(x=>'- '+x).join('\n'):'(empty)')
      const bytes=Buffer.byteLength(manifest,'utf8')
      if(usedBytes+bytes<=maxTotalBytes&&refs.length<maxFiles){
        seenFiles.add(real)
        usedBytes+=bytes
        refs.push({kind:'file',name:real+' (目录索引)',label:real+' (目录索引)',body:manifest,hash:createHash('sha256').update(manifest).digest('hex'),autoPath:true})
        summary.push({name:basename(real)+'/',path:real,kind:'dir',chars:manifest.length})
      }
      let extraDocs=0
      for(const docName of DIR_AUTO_DOCS){
        if(extraDocs>=2||refs.length>=maxFiles)break
        const docPath=join(real,docName)
        if(statSync(docPath,{throwIfNoEntry:false})?.isFile()&&readTextFile(docPath,Math.min(maxInlineBytes,4096)))extraDocs++
      }
    }
  }
  return {refs,dirs,files,summary}
}

export function replaceFile(path,body,mode=0o600){
 const temp=path+'.agenthub-'+randomUUID()
 try{
   writeFileSync(temp,body,{flag:'wx',mode:0o600})
   chmodSync(temp,mode)
   renameSync(temp,path)
 }finally{rmSync(temp,{force:true})}
}
export function linkFolder(root,id,dir){
 if(typeof dir!=='string')throw Error('请输入本机工作区目录的绝对路径。')
 dir=dir.trim()
 const path=join(root,'workspaces.json')
 const links=statSync(path,{throwIfNoEntry:false})?JSON.parse(readFileSync(path,'utf8')):{}
 if(dir==='')delete links[id]
 else{
   const check=validateBindableWorkspace(dir,{dataRoot:root,checkExists:true})
   if(!check.ok)throw Error(check.error)
   links[id]=check.dir
 }
 replaceFile(path,JSON.stringify(links))
}
export function engineeringFile(root,p,dir,ref,expected=ref?.body,replacement){
 if(!dir||dir!==folder(root,p.id))throw Error('关联工程已变化，请重新选择。')
 if(!ref||ref.kind!=='file'||!safePath(ref.name)||protectedDoc.test(ref.name))throw Error('请选择工程中的普通源文件。')
 const path=resolve(dir,ref.name)
 if(!path.startsWith(dir+sep))throw Error('不支持链接或项目外文件。')
 let real,stat
 try{real=realpathSync(path);stat=lstatSync(path)}catch(e){
   if(e?.code==='ENOENT'||e?.code==='ENOTDIR')throw Error('文件内容或链接已变化，请重新选择最新文件。')
   throw e
 }
 if(real!==path||stat.isSymbolicLink()||!stat.isFile())throw Error('不支持链接或项目外文件。')
 const expectedBuf=typeof expected==='string'?Buffer.from(expected,'utf8'):null
 if(stat.nlink!==1||!expectedBuf||stat.size!==expectedBuf.length||!readFileSync(path).equals(expectedBuf))throw Error('文件内容或链接已变化，请重新选择最新文件。')
 if(replacement!==undefined){
   if(typeof replacement!=='string'||!replacement.trim()||replacement.includes('\0')||Buffer.byteLength(replacement)>65536)throw Error('写入内容无效，需为 64 KiB 以内的非空 UTF-8 文本。')
   replaceFile(path,replacement,stat.mode&0o777)
 }
}
