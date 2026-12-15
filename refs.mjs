import {join,resolve,relative,sep,isAbsolute,parse} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,statSync,lstatSync,realpathSync,readdirSync} from 'node:fs'
import {writeFileSync,renameSync,rmSync,chmodSync} from 'node:fs'
import {randomUUID,createHash} from 'node:crypto'
const skillsHome=join(homedir(),'.codex','skills')
export const allowed=/\.(?:[cm]?[jt]sx?|vue|svelte|html?|css|less|s[ac]ss|mdx?|txt|py|json[c5]?|ya?ml|toml|csv|rs|go|java|kt|swift|dart|rb|sh|sql|xml|php|c|cpp|h|lua|graphql)$/i
export const blocked=/^(?:\.|node_modules$|dist$|build$|coverage$|vendor$|target$|out$|__pycache__$)|(?:^|[._-])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?key)(?:[._-]|$)/i
export const isTestFile=path=>/(?:^|\/)(?:test|tests|__tests__)\/.*\.[cm]?js$|\.(?:test|spec)\.[cm]?js$/i.test(path)
export const relativeFile=path=>path.replaceAll('\\','/')
export function safePath(path){
 return typeof path==='string' && path.length<=500 && !path.includes(':') && !/[\x00-\x1f\\]/.test(path)
   && path.split('/').every(x=>x&&!blocked.test(x)) && allowed.test(path)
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
 return typeof name==='string' && /^codex-[a-z0-9-]+$/.test(name)
}
export function catalog(project,{root,skills=skillsHome}){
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
 return {skills:installed.sort(),files:sorted,tests:sorted.filter(isTestFile),limited:scanned>12000}
}
function checked(kind,name,body){
 if(typeof body!=='string'||!body.trim()||body.includes('\0')||Buffer.byteLength(body)>65536)throw Error('仅支持非空 UTF-8 文本，每项最多 64 KiB。')
 return {kind,name,body,hash:createHash('sha256').update(body).digest('hex')}
}
export function readRef(project,kind,name,{root,skills=skillsHome}){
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
 if(!(skill?validSkill(name):kind==='file'&&safePath(name)))throw Error('引用无效或不在允许范围。')
 const dir=skill?realpathSync(skills):folder(root,project.id)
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
export function freezeRefs(p,refs,root){
 if(!Array.isArray(refs)||refs.length>6)throw Error('每次最多引用 6 项。')
 let size=0
 return refs.map(ref=>{
   if(!ref||typeof ref!=='object')throw Error('无效引用')
   const {kind,name,body,hash}=ref
   const item=kind==='upload'&&safePath(name)?checked(kind,name,body):readRef(p,kind,name,{root})
   if(kind!=='upload'&&item.hash!==hash)throw Error('引用内容已变化，请移除后重新选择：'+name)
   size+=Buffer.byteLength(item.body)
   if(size>98304)throw Error('本轮引用合计超过 96 KiB，请减少引用。')
   return item
 })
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
 if(typeof dir!=='string')throw Error('请输入本机 Git 工程的绝对路径。')
 dir=dir.trim()
 const path=join(root,'workspaces.json')
 const links=statSync(path,{throwIfNoEntry:false})?JSON.parse(readFileSync(path,'utf8')):{}
 if(dir==='')delete links[id]
 else{
   if(!isAbsolute(dir))throw Error('请输入本机 Git 工程的绝对路径。')
   const st=statSync(dir,{throwIfNoEntry:false})
   if(!st?.isDirectory())throw Error('找不到该目录，请检查绝对路径。')
   const full=realpathSync(dir)
   if(full===parse(full).root||full===realpathSync(homedir())||full===realpathSync(root)||!isGitMarker(full))throw Error('请选择包含 .git 的工程根目录。')
   links[id]=full
 }
 replaceFile(path,JSON.stringify(links))
}
export function engineeringFile(root,p,dir,ref,expected=ref?.body,replacement){
 if(!dir||dir!==folder(root,p.id)||!isGitMarker(dir))throw Error('关联工程已变化，请重新选择。')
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
