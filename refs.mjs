import {join,resolve,relative,sep,isAbsolute,parse} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,statSync,lstatSync,realpathSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
const skillsHome=join(homedir(),'.codex','skills')
const allowed=/\.(?:[cm]?[jt]sx?|vue|svelte|html?|css|less|s[ac]ss|mdx?|txt|py|json[c5]?|ya?ml|toml|csv|rs|go|java|kt|swift|dart|rb|sh|sql|xml|php|c|cpp|h|lua|graphql)$/i
const blocked=/^(?:\.|node_modules$|dist$|build$|coverage$|vendor$|target$|out$|__pycache__$)|(?:^|[._-])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?key)(?:[._-]|$)/i
export const relativeFile=path=>path.replaceAll('\\','/')
function safePath(path){
 return typeof path==='string' && path.length<=500 && !path.includes(':') && !/[\x00-\x1f\\]/.test(path)
   && path.split('/').every(x=>x&&!blocked.test(x)) && allowed.test(path)
}
function folder(root,id){
 const path=join(root,'workspaces.json')
 if(!statSync(path,{throwIfNoEntry:false}))return
 const dir=JSON.parse(readFileSync(path,'utf8'))[id]
 if(typeof dir==='string'&&isAbsolute(dir)&&statSync(dir,{throwIfNoEntry:false})?.isDirectory()){
   const resolved=realpathSync(dir)
   if(resolved!==parse(resolved).root&&resolved!==realpathSync(homedir()))return resolved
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
   for(const entry of readdirSync(path,{withFileTypes:true})){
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
 return {skills:installed.sort(),files:files.sort(),limited:scanned>12000}
}
function checked(kind,name,body){
 if(typeof body!=='string'||!body.trim()||body.includes('\0')||Buffer.byteLength(body)>65536)throw Error('仅支持非空 UTF-8 文本，每项最多 64 KiB。')
 return {kind,name,body,hash:createHash('sha256').update(body).digest('hex')}
}
export function readRef(project,kind,name,{root,skills=skillsHome}){
 if(kind==='document'&&name===project.file)return checked(kind,name,project.versions.at(-1).content)
 const skill=kind==='skill'
 if(!(skill?validSkill(name):kind==='file'&&safePath(name)))throw Error('引用无效或不在允许范围。')
 const dir=skill?realpathSync(skills):folder(root,project.id)
 if(!dir)throw Error('项目没有关联此目录。')
 const path=resolve(dir,name,...(skill?['SKILL.md']:[]))
 if(!path.startsWith(dir+sep)||realpathSync(path)!==path)throw Error('不支持链接或项目外文件。')
 const stat=lstatSync(path)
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
