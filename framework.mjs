import {spawn} from 'node:child_process'
import {request as httpRequest} from 'node:http'
import {createServer as createNetServer} from 'node:net'
import {
  mkdirSync,readdirSync,readFileSync,writeFileSync,lstatSync,statSync,
  realpathSync,symlinkSync,rmSync,copyFileSync
} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join,resolve,relative,dirname,extname,sep,isAbsolute} from 'node:path'
import {windows} from './platform.mjs'
import {stopProcess,scheduleForceSettle} from './process.mjs'
import {safePath,relativeFile,protectedDoc} from './refs.mjs'

const MAX_FW_COPY_FILES=8000
const MAX_FW_COPY_BYTES=64*1024*1024
const MAX_FW_FILE_BYTES=8*1024*1024
const MAX_FW_CHANGE_BYTES=4*1024*1024
const MAX_PKG_BYTES=512*1024
const MAX_DISCOVER_FILES=24

const SKIP_COPY_DIRS=new Set([
  '.git','node_modules','.next','.nuxt','.svelte-kit','.turbo','.cache','.vite',
  'dist','build','out','coverage','__pycache__','vendor','.svn','.hg'
])

const BLOCKED_CHANGE_FILES=new Set([
  'package.json','package-lock.json','pnpm-lock.yaml','pnpm-workspace.yaml','yarn.lock',
  'workspaces.json','projects.sqlite','id_rsa','id_ed25519','id_dsa',
  'kubeconfig','authorized_keys','known_hosts'
])

const SENSITIVE_SEG_RE=/^\.|(?:^|[._-])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?key|passwd|password|shadow|kubeconfig)(?:[._-]|$)|\.(?:pem|key|p12|pfx|jks|keystore|crt|der|sqlite3?|db|env|log|bak|swp|sh|bat|cmd|ps1|exe|dll|so|dylib)$/i

const ALLOWED_CHANGE_EXT=new Set([
  '.html','.htm','.css','.scss','.sass','.less',
  '.js','.mjs','.cjs','.jsx','.ts','.mts','.cts','.tsx',
  '.vue','.svelte','.json','.svg','.md','.mdx','.txt','.xml','.webmanifest'
])

const VITE_CONFIG_FILES=['vite.config.ts','vite.config.mts','vite.config.js','vite.config.mjs','vite.config.cjs']
const NEXT_CONFIG_FILES=['next.config.ts','next.config.mts','next.config.mjs','next.config.js','next.config.cjs']
const TEST_OR_TYPE_RE=/(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/i
const TOOL_CONFIG_RE=/^(?:vite|next|vitest|svelte|postcss|tailwind|eslint|prettier|babel|jest|playwright|tsconfig|jsconfig)(?:\.[^/]+)?\.[cm]?[jt]s$/i

function isPlainObject(v){
  return Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
}

function isSensitiveSegment(seg){
  if(!seg||seg==='.'||seg==='..')return true
  const lower=seg.toLowerCase()
  if(SKIP_COPY_DIRS.has(lower)||BLOCKED_CHANGE_FILES.has(lower))return true
  return SENSITIVE_SEG_RE.test(seg)
}

function isRegularFileIn(fullPath,boundaryDir){
  if(!fullPath.startsWith(boundaryDir+sep))return false
  const st=lstatSync(fullPath,{throwIfNoEntry:false})
  if(!st||st.isSymbolicLink()||!st.isFile())return false
  try{
    const real=realpathSync(fullPath)
    return real===fullPath&&real.startsWith(boundaryDir+sep)
  }catch{
    return false
  }
}

function isRegularDirIn(fullPath,boundaryDir){
  if(!fullPath.startsWith(boundaryDir+sep))return false
  const st=lstatSync(fullPath,{throwIfNoEntry:false})
  if(!st||st.isSymbolicLink()||!st.isDirectory())return false
  try{
    const real=realpathSync(fullPath)
    return real===fullPath&&real.startsWith(boundaryDir+sep)
  }catch{
    return false
  }
}

function readRegularJson(fullPath,boundaryDir){
  if(!isRegularFileIn(fullPath,boundaryDir))return null
  const st=lstatSync(fullPath,{throwIfNoEntry:false})
  if(!st||st.size>MAX_PKG_BYTES)return null
  try{
    const parsed=JSON.parse(readFileSync(fullPath,'utf8'))
    return isPlainObject(parsed)?parsed:null
  }catch{
    return null
  }
}

function hasSymlinkAncestor(rootDir,fullPath){
  const rel=relative(rootDir,dirname(fullPath))
  if(!rel||rel==='.')return false
  let cur=rootDir
  for(const part of rel.split(sep)){
    if(!part)continue
    cur=join(cur,part)
    const st=lstatSync(cur,{throwIfNoEntry:false})
    if(!st)return false
    if(st.isSymbolicLink()||!st.isDirectory())return true
    try{
      if(realpathSync(cur)!==cur)return true
    }catch{
      return true
    }
  }
  return false
}

function rankFrameworkFile(relFromRoot,kind){
  if(TOOL_CONFIG_RE.test(relFromRoot))return 0
  if(kind==='next'){
    if(/^(?:src\/)?app\/page\.[cm]?[jt]sx?$/i.test(relFromRoot))return 100
    if(/^(?:src\/)?pages\/index\.[cm]?[jt]sx?$/i.test(relFromRoot))return 100
    if(/^(?:src\/)?app\/layout\.[cm]?[jt]sx?$/i.test(relFromRoot))return 92
    if(/^(?:src\/)?pages\/_app\.[cm]?[jt]sx?$/i.test(relFromRoot))return 92
    if(/^(?:src\/)?app\/(?!api\/).+\/page\.[cm]?[jt]sx?$/i.test(relFromRoot))return 86
    if(/^(?:src\/)?pages\/(?!api\/).+\.[cm]?[jt]sx?$/i.test(relFromRoot))return 84
    if(/^(?:src\/)?(?:components?|app\/components?)\/.+\.[cm]?[jt]sx?$/i.test(relFromRoot))return 80
    if(/^(?:src\/)?app\/(?!api\/).+\.[cm]?[jt]sx?$/i.test(relFromRoot))return 72
    if(/^(?:src\/)?(?:app\/globals|styles\/.+)\.(?:css|scss|sass|less)$/i.test(relFromRoot))return 65
    if(/^(?:src\/)?.+\.[jt]sx$/i.test(relFromRoot))return 55
    if(/^(?:src\/)?.+\.(?:css|scss|sass|less)$/i.test(relFromRoot))return 40
    if(/^(?:src\/)?.+\.[cm]?[jt]s$/i.test(relFromRoot))return 20
    return 0
  }
  if(kind==='vite-react'){
    if(/^src\/App\.[cm]?[jt]sx?$/i.test(relFromRoot))return 100
    if(/^src\/(?:pages|views|routes|screens)\/.+\.[cm]?[jt]sx?$/i.test(relFromRoot))return 88
    if(/^src\/components?\/.+\.[cm]?[jt]sx?$/i.test(relFromRoot))return 82
    if(/^src\/(?:main|index)\.[cm]?[jt]sx?$/i.test(relFromRoot))return 76
    if(/^src\/.+\.[jt]sx$/i.test(relFromRoot))return 68
    if(/^src\/.+\.(?:css|scss|sass|less)$/i.test(relFromRoot))return 55
    if(/^src\/.+\.[cm]?[jt]s$/i.test(relFromRoot))return 40
    if(/^index\.html$/i.test(relFromRoot))return 25
    return 0
  }
  if(kind==='vite-vue'){
    if(/^src\/App\.vue$/i.test(relFromRoot))return 100
    if(/^src\/(?:pages|views|routes|screens)\/.+\.vue$/i.test(relFromRoot))return 88
    if(/^src\/components?\/.+\.vue$/i.test(relFromRoot))return 82
    if(/^src\/.+\.vue$/i.test(relFromRoot))return 78
    if(/^src\/(?:main|index)\.[cm]?[jt]s$/i.test(relFromRoot))return 70
    if(/^src\/.+\.(?:css|scss|sass|less)$/i.test(relFromRoot))return 55
    if(/^src\/.+\.[cm]?[jt]s$/i.test(relFromRoot))return 40
    if(/^index\.html$/i.test(relFromRoot))return 25
    return 0
  }
  if(kind==='vite-svelte'){
    if(/^src\/App\.svelte$/i.test(relFromRoot))return 100
    if(/^src\/(?:routes|pages|views)\/.+\.svelte$/i.test(relFromRoot))return 88
    if(/^src\/(?:lib|components?)\/.+\.svelte$/i.test(relFromRoot))return 82
    if(/^src\/.+\.svelte$/i.test(relFromRoot))return 78
    if(/^src\/(?:main|index)\.[cm]?[jt]s$/i.test(relFromRoot))return 70
    if(/^src\/.+\.(?:css|scss|sass|less)$/i.test(relFromRoot))return 55
    if(/^src\/.+\.[cm]?[jt]s$/i.test(relFromRoot))return 40
    if(/^index\.html$/i.test(relFromRoot))return 25
    return 0
  }
  return 0
}

function discoverFrameworkFiles(realRepo,root,kind){
  const scored=[]
  let scanned=0
  function walk(cur,depth){
    if(depth>8||scanned>=4000)return
    let entries
    try{entries=readdirSync(cur,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(++scanned>4000)return
      if(entry.isSymbolicLink())continue
      const name=entry.name
      if(!name||name.startsWith('.')||SKIP_COPY_DIRS.has(name.toLowerCase())||SENSITIVE_SEG_RE.test(name))continue
      const full=join(cur,name)
      let st
      try{st=lstatSync(full)}catch{continue}
      if(st.isSymbolicLink())continue
      if(st.isDirectory()){
        let realDir
        try{realDir=realpathSync(full)}catch{continue}
        if(realDir!==full||!realDir.startsWith(root+sep))continue
        walk(full,depth+1)
      }else if(st.isFile()){
        if(st.size>MAX_PKG_BYTES||BLOCKED_CHANGE_FILES.has(name.toLowerCase()))continue
        let realFile
        try{realFile=realpathSync(full)}catch{continue}
        if(realFile!==full||!realFile.startsWith(root+sep))continue
        const relFromRoot=relativeFile(relative(root,full))
        if(TEST_OR_TYPE_RE.test(relFromRoot))continue
        const relFromRepo=relativeFile(relative(realRepo,full))
        if(!safePath(relFromRepo)||protectedDoc.test(relFromRepo))continue
        const score=rankFrameworkFile(relFromRoot,kind)
        if(score>0)scored.push({relFromRoot,relFromRepo,score,depth:relFromRoot.split('/').length})
      }
    }
  }
  walk(root,0)
  scored.sort((a,b)=>b.score-a.score||a.depth-b.depth||(a.relFromRoot<b.relFromRoot?-1:a.relFromRoot>b.relFromRoot?1:0))
  return scored.slice(0,MAX_DISCOVER_FILES).map(item=>item.relFromRepo)
}

// Synchronously detect supported Vite (React/Vue/Svelte) or Next.js projects at repoDir or entry subdir.
export function detectFramework(repoDir,entry='index.html'){
  if(typeof repoDir!=='string'||!repoDir.trim()||!isAbsolute(repoDir))return null
  const repoStat=statSync(repoDir,{throwIfNoEntry:false})
  if(!repoStat?.isDirectory())return null
  let realRepo
  try{realRepo=realpathSync(repoDir)}catch{return null}

  const rawEntry=entry===undefined||entry===null?'index.html':entry
  if(typeof rawEntry!=='string')return null
  let cleaned=rawEntry.trim()
  if(!cleaned||cleaned.length>500||/[\x00-\x1f\\:?#]/.test(cleaned)||cleaned.startsWith('/'))return null
  while(cleaned.startsWith('./'))cleaned=cleaned.slice(2)
  if(!cleaned)return null

  const parts=cleaned.split('/')
  if(parts.some(p=>!p||p==='.'||p==='..'||SKIP_COPY_DIRS.has(p.toLowerCase())||SENSITIVE_SEG_RE.test(p)))return null
  // Convention: framework entries use index.html (virtual index.html for Next.js), optionally under a subdir.
  if(parts.at(-1).toLowerCase()!=='index.html')return null

  let root=realRepo
  for(const seg of parts.slice(0,-1)){
    const nextDir=join(root,seg)
    const st=lstatSync(nextDir,{throwIfNoEntry:false})
    if(!st||st.isSymbolicLink()||!st.isDirectory())return null
    let realNext
    try{realNext=realpathSync(nextDir)}catch{return null}
    if(realNext!==nextDir||!realNext.startsWith(realRepo+sep))return null
    root=realNext
  }

  const pkg=readRegularJson(join(root,'package.json'),root)
  const hasNextConfig=NEXT_CONFIG_FILES.some(f=>isRegularFileIn(join(root,f),root))
  const hasViteConfig=VITE_CONFIG_FILES.some(f=>isRegularFileIn(join(root,f),root))
  if(!pkg&&!hasNextConfig&&!hasViteConfig)return null

  const deps=new Set()
  if(pkg){
    for(const bag of [pkg.dependencies,pkg.devDependencies]){
      if(isPlainObject(bag)){
        for(const k of Object.keys(bag))deps.add(k)
      }
    }
  }
  const scripts=isPlainObject(pkg?.scripts)?pkg.scripts:{}
  const hasDep=name=>deps.has(name)
  const hasNextScript=['dev','build','start'].some(k=>typeof scripts[k]==='string'&&/(?:^|[\s&|;])next(?:\s|$)/i.test(scripts[k]))
  const hasViteScript=['dev','build','preview'].some(k=>typeof scripts[k]==='string'&&/(?:^|[\s&|;])vite(?:\s|$)/i.test(scripts[k]))

  let kind=''
  const hasNextDirs=['app','pages'].some(d=>isRegularDirIn(join(root,d),root)||isRegularDirIn(join(root,'src',d),root))
  if(pkg&&(hasDep('next')||hasNextScript||(hasNextConfig&&(hasDep('react')||hasNextDirs)))){
    kind='next'
  }else if(isRegularFileIn(join(root,'index.html'),root)){
    const hasVite=Boolean(
      hasDep('vite')||hasViteConfig||hasViteScript||
      hasDep('@vitejs/plugin-react')||hasDep('@vitejs/plugin-react-swc')||
      hasDep('@vitejs/plugin-vue')||hasDep('@vitejs/plugin-vue-jsx')||
      hasDep('@sveltejs/vite-plugin-svelte')
    )
    if(hasVite){
      if(hasDep('@sveltejs/vite-plugin-svelte'))kind='vite-svelte'
      else if(hasDep('@vitejs/plugin-vue')||hasDep('@vitejs/plugin-vue-jsx'))kind='vite-vue'
      else if(hasDep('@vitejs/plugin-react')||hasDep('@vitejs/plugin-react-swc'))kind='vite-react'
      else if(hasDep('svelte'))kind='vite-svelte'
      else if(hasDep('vue'))kind='vite-vue'
      else if(hasDep('react')||hasDep('react-dom'))kind='vite-react'
    }
  }
  if(!kind)return null

  const files=discoverFrameworkFiles(realRepo,root,kind)
  return {kind,root,files}
}

const FRAMEWORK_INFO={
  static:{label:'静态 HTML',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:false,toolLabel:'独立静态预览服务'},
  next:{label:'Next.js',defaultEntry:'',autoEntry:true,needsTrustedTools:true,toolLabel:'Next.js 本地开发服务'},
  'vite-svelte':{label:'Vite · Svelte',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Svelte) 本地开发服务'},
  'vite-vue':{label:'Vite · Vue',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (Vue) 本地开发服务'},
  'vite-react':{label:'Vite · React',defaultEntry:'index.html',autoEntry:false,needsTrustedTools:true,toolLabel:'Vite (React) 本地开发服务'}
}

// What the page shows for a folder, from the same detection the preview uses.
export function detectWorkspaceFramework(dir){
  let found=null
  try{found=detectFramework(dir)}catch{}
  const kind=found?.kind||'static'
  return {kind,framework:kind,...FRAMEWORK_INFO[kind],...(found?{root:found.root,files:found.files}:{})}
}

function copyFrameworkProject(srcRoot,dstRoot){
  let copiedFiles=0,copiedBytes=0
  function walk(srcDir,dstDir,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(copiedFiles>=MAX_FW_COPY_FILES||copiedBytes>=MAX_FW_COPY_BYTES){
        throw Error('框架工程体积超出临时预览副本限制（已停止复制以防静默截断）。')
      }
      if(entry.isSymbolicLink())continue
      const name=entry.name
      if(!name||name.startsWith('.')||SKIP_COPY_DIRS.has(name.toLowerCase())||SENSITIVE_SEG_RE.test(name))continue
      const src=join(srcDir,name)
      const dst=join(dstDir,name)
      let st
      try{st=lstatSync(src)}catch{continue}
      if(st.isSymbolicLink())continue
      if(st.isDirectory()){
        let realDir
        try{realDir=realpathSync(src)}catch{continue}
        if(realDir!==src||!realDir.startsWith(srcRoot+sep))continue
        mkdirSync(dst,{recursive:true,mode:0o700})
        walk(src,dst,depth+1)
      }else if(st.isFile()){
        if(st.nlink!==1)continue
        if(st.size>MAX_FW_FILE_BYTES){
          throw Error('框架工程单个文件超出临时预览副本单文件限制，已停止复制以防静默遗漏：'+name)
        }
        if(copiedBytes+st.size>MAX_FW_COPY_BYTES){
          throw Error('框架工程体积超出临时预览副本限制（已停止复制以防静默截断）：'+name)
        }
        let realFile
        try{realFile=realpathSync(src)}catch{continue}
        if(realFile!==src||!realFile.startsWith(srcRoot+sep))continue
        writeFileSync(dst,readFileSync(src),{mode:0o600})
        copiedFiles++
        copiedBytes+=st.size
      }
    }
  }
  walk(srcRoot,dstRoot,0)
}

function linkNodeModulesEntries(srcDir,dstDir,realRepo,workDir){
  mkdirSync(dstDir,{recursive:true,mode:0o700})
  const dirLinkType=windows?'junction':'dir'
  let entries
  try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
  for(const entry of entries){
    const name=entry.name
    const src=join(srcDir,name),dst=join(dstDir,name)
    let st
    try{st=lstatSync(src)}catch{continue}
    if(name==='.pnpm'){
      symlinkSync(src,dst,dirLinkType)
      continue
    }
    if(name==='.modules.yaml'){
      if(st.isFile()&&st.size<=2*1024*1024)copyFileSync(src,dst)
      continue
    }
    // Skip tool caches/state (.vite, .cache, .vitest, .pnpm-task-run-state*) so builds write only inside workDir.
    if(name.startsWith('.')&&name!=='.bin')continue
    if(name==='.bin'&&st.isDirectory()&&!st.isSymbolicLink()){
      mkdirSync(dst,{recursive:true,mode:0o700})
      for(const bin of readdirSync(src,{withFileTypes:true})){
        const bSrc=join(src,bin.name),bDst=join(dst,bin.name)
        let bst
        try{bst=lstatSync(bSrc)}catch{continue}
        if(bst.isSymbolicLink()){
          let targetReal
          try{targetReal=realpathSync(bSrc)}catch{continue}
          const relTarget=relative(realRepo,targetReal)
          const insideRepo=Boolean(relTarget)&&!relTarget.startsWith('..')&&!isAbsolute(relTarget)
          const insideNm=relTarget.split(sep).includes('node_modules')
          if(insideRepo&&!insideNm){
            const candTarget=join(workDir,relTarget)
            if(statSync(candTarget,{throwIfNoEntry:false})){
              symlinkSync(windows?candTarget:relative(dirname(bDst),candTarget),bDst,'file')
              continue
            }
          }
          symlinkSync(targetReal,bDst,'file')
        }else if(bst.isFile()){
          copyFileSync(bSrc,bDst)
        }
      }
      continue
    }
    if(st.isSymbolicLink()){
      let targetReal
      try{targetReal=realpathSync(src)}catch{continue}
      const isDir=statSync(targetReal,{throwIfNoEntry:false})?.isDirectory()
      const relTarget=relative(realRepo,targetReal)
      const insideRepo=Boolean(relTarget)&&!relTarget.startsWith('..')&&!isAbsolute(relTarget)
      const insideNm=relTarget.split(sep).includes('node_modules')
      if(insideRepo&&!insideNm){
        const candTarget=join(workDir,relTarget)
        if(statSync(candTarget,{throwIfNoEntry:false})){
          const linkTarget=windows?candTarget:relative(dirname(dst),candTarget)
          symlinkSync(linkTarget,dst,isDir?dirLinkType:'file')
          continue
        }
      }
      symlinkSync(targetReal,dst,isDir?dirLinkType:'file')
      continue
    }
    if(st.isDirectory()){
      if(name.startsWith('@')){
        linkNodeModulesEntries(src,dst,realRepo,workDir)
      }else{
        symlinkSync(src,dst,dirLinkType)
      }
    }
  }
}

function linkLocalNodeModules(realRepo,workDir,frameworkRoot){
  const linked=new Set()
  const linkOne=srcNm=>{
    if(linked.has(srcNm))return
    const st=lstatSync(srcNm,{throwIfNoEntry:false})
    if(!st||st.isSymbolicLink()||!st.isDirectory())return
    linked.add(srcNm)
    const dstNm=join(workDir,relative(realRepo,srcNm))
    linkNodeModulesEntries(srcNm,dstNm,realRepo,workDir)
  }
  function walk(cur,depth){
    if(depth>4)return
    let entries
    try{entries=readdirSync(cur,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(!entry.isDirectory()||entry.isSymbolicLink())continue
      if(entry.name==='node_modules'){
        linkOne(join(cur,'node_modules'))
      }else if(!SKIP_COPY_DIRS.has(entry.name.toLowerCase())&&!entry.name.startsWith('.')){
        walk(join(cur,entry.name),depth+1)
      }
    }
  }
  walk(realRepo,0)
  // Ensure node_modules along the framework project ancestor chain are linked even if nested deeper than depth 4.
  let cur=frameworkRoot
  while(cur&&(cur===realRepo||cur.startsWith(realRepo+sep))){
    linkOne(join(cur,'node_modules'))
    if(cur===realRepo)break
    const parent=dirname(cur)
    if(parent===cur)break
    cur=parent
  }
}

function normalizeFrameworkChangePath(raw){
  if(typeof raw!=='string')throw Error('候选改动路径无效。')
  let cleaned=raw.trim()
  if(!cleaned||cleaned.length>500)throw Error('候选改动路径无效。')
  if(/[\x00-\x1f\\:?#]/.test(cleaned))throw Error('候选改动路径包含不允许的字符。')
  if(cleaned.startsWith('/'))throw Error('候选改动路径必须为工程内相对路径。')
  while(cleaned.startsWith('./'))cleaned=cleaned.slice(2)
  if(!cleaned)throw Error('候选改动路径无效。')
  const parts=cleaned.split('/')
  for(const part of parts){
    if(!part||isSensitiveSegment(part))throw Error('候选改动路径包含越界或敏感路径：'+raw)
  }
  const norm=parts.join('/')
  if(protectedDoc.test(norm))throw Error('候选改动路径包含受保护文档：'+norm)
  return norm
}

function applyFrameworkChanges(workDir,changes){
  if(changes===undefined||changes===null)return
  if(!Array.isArray(changes))throw Error('候选改动列表格式无效。')
  for(const c of changes){
    if(!isPlainObject(c))throw Error('候选改动项格式无效。')
    const rel=normalizeFrameworkChangePath(c.path)
    const full=resolve(workDir,rel)
    if(!full.startsWith(workDir+sep))throw Error('候选改动路径超出临时副本范围：'+rel)
    if(hasSymlinkAncestor(workDir,full))throw Error('候选改动路径包含符号链接，已拒绝：'+rel)
    const existing=lstatSync(full,{throwIfNoEntry:false})
    if(existing&&existing.isSymbolicLink())throw Error('目标文件为符号链接，已拒绝：'+rel)
    if(c.op==='delete'){
      if(existing&&existing.isFile())rmSync(full,{force:true})
      continue
    }
    const body=typeof c.after==='string'?c.after:typeof c.content==='string'?c.content:null
    if(body===null||body.includes('\0')||Buffer.byteLength(body,'utf8')>MAX_FW_CHANGE_BYTES){
      throw Error('候选改动内容无效或超过大小上限：'+rel)
    }
    if(!ALLOWED_CHANGE_EXT.has(extname(rel).toLowerCase()))continue
    mkdirSync(dirname(full),{recursive:true,mode:0o700})
    writeFileSync(full,body,{encoding:'utf8',mode:0o600})
  }
}

function parseSemverMajor(version){
  if(typeof version!=='string')return null
  const m=version.trim().match(/^v?(\d+)(?:\.|\b)/i)
  if(!m)return null
  const n=Number(m[1])
  return Number.isSafeInteger(n)&&n>=0?n:null
}

function findLocalPackage(workProjectRoot,workDir,pkgName,fallbackRel){
  let cur=workProjectRoot
  while(cur&&(cur===workDir||cur.startsWith(workDir+sep))){
    const pkgDir=join(cur,'node_modules',pkgName)
    if(statSync(pkgDir,{throwIfNoEntry:false})?.isDirectory()){
      let realPkgDir
      try{realPkgDir=realpathSync(pkgDir)}catch{realPkgDir=''}
      if(realPkgDir){
        let relBin='',version=''
        try{
          const pkgJson=JSON.parse(readFileSync(join(realPkgDir,'package.json'),'utf8'))
          if(typeof pkgJson?.version==='string')version=pkgJson.version.trim()
          relBin=typeof pkgJson?.bin==='string'?pkgJson.bin:typeof pkgJson?.bin?.[pkgName]==='string'?pkgJson.bin[pkgName]:''
        }catch{}
        for(const rel of [relBin,fallbackRel]){
          if(typeof rel!=='string'||!rel.trim())continue
          const cand=resolve(realPkgDir,rel.trim())
          if(!cand.startsWith(realPkgDir+sep))continue
          if(!statSync(cand,{throwIfNoEntry:false})?.isFile())continue
          try{
            const realCand=realpathSync(cand)
            if(realCand.startsWith(realPkgDir+sep)){
              return {bin:realCand,version,major:parseSemverMajor(version)}
            }
          }catch{}
        }
      }
    }
    if(cur===workDir)break
    const parent=dirname(cur)
    if(parent===cur)break
    cur=parent
  }
  return null
}

function buildFrameworkEnv({tmpDir,homeDir,workProjectRoot,workDir}){
  const pathParts=[
    join(workProjectRoot,'node_modules','.bin'),
    workProjectRoot!==workDir?join(workDir,'node_modules','.bin'):'',
    dirname(process.execPath),
    windows?'':'/opt/homebrew/bin',
    windows?'':'/usr/local/bin',
    windows?'':'/usr/bin',
    windows?'':'/bin'
  ].filter(Boolean)
  const pathVal=[...new Set(pathParts)].join(windows?';':':')
  return {
    CI:'true',
    NO_COLOR:'1',
    FORCE_COLOR:'0',
    NEXT_TELEMETRY_DISABLED:'1',
    PATH:pathVal,
    ...(windows&&process.env.Path?{Path:pathVal+';'+process.env.Path}:{}),
    ...(windows&&process.env.PATHEXT?{PATHEXT:process.env.PATHEXT}:{}),
    HOME:homeDir,
    USERPROFILE:homeDir,
    TMPDIR:tmpDir,
    TMP:tmpDir,
    TEMP:tmpDir,
    npm_config_offline:'true',
    pnpm_config_offline:'true',
    ...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{})
  }
}

const ANSI_RE=/\x1b\[[0-9;?]*[ -/]*[@-~]/g
const STACK_OR_NOISE_RE=/^(?:at\s+|Node\.js\s+v\d+|[|`^~─│┌┐└┘├┤┬┴┼,\[\]\-\s]+$)/i
const SPECIFIC_ERROR_RE=/(?:^|[\s\])(:])(?:(?:[A-Z][a-zA-Z]*)?Error\s*:|Type error\s*:|Syntax error\s*:|Module not found|Cannot find module|Could not find|Transform failed|ERROR\s*:|ERR_[A-Z0-9_]+|build error\s*:|start error\s*:)/i
const BROAD_ERROR_RE=/\b(?:error|failed|exception|cannot|could not|unable|missing|unexpected|invalid|eaddrinuse|enoent|eacces)\b/i

function escapeRegExp(s){
  return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
}

function appendBounded(buf,chunk,max){
  const next=buf+chunk
  if(next.length<=max)return next
  const headLen=Math.floor(max/2)
  const tailLen=max-headLen-1
  return next.slice(0,headLen)+'\n'+next.slice(-tailLen)
}

function sanitizeHostPaths(text,roots=[]){
  if(typeof text!=='string'||!text)return ''
  let out=text.replace(ANSI_RE,'')
  const replacements=[]
  const seen=new Set()
  const addRoot=(rawDir,label,consumeTail=false)=>{
    if(typeof rawDir!=='string'||!rawDir.trim())return
    const variants=[rawDir]
    try{const real=realpathSync(rawDir);if(real&&real!==rawDir)variants.push(real)}catch{}
    for(const v of variants){
      const trimmed=v.replace(/[\\/]+$/,'')
      if(!trimmed||trimmed.length<2)continue
      for(const form of [trimmed,trimmed.replaceAll('\\','/')]){
        const key=(consumeTail?'T:':'P:')+form
        if(seen.has(key))continue
        seen.add(key)
        replacements.push({form,label,consumeTail})
      }
    }
  }
  for(const r of roots){
    if(r&&r.dir)addRoot(r.dir,r.label||'<path>',Boolean(r.consumeTail))
  }
  addRoot(homedir(),'<path>',true)
  addRoot(tmpdir(),'<path>',true)
  // Replace longest prefixes first so nested workProjectRoot/workDir match before sandboxRoot/tmpdir/homedir.
  replacements.sort((a,b)=>b.form.length-a.form.length)
  for(const {form,label,consumeTail} of replacements){
    const esc=escapeRegExp(form)
    if(consumeTail){
      out=out.replace(new RegExp(esc+'(?:[\\\\/][^\\s\'"`,)\\]}>]*)?','g'),label)
    }else{
      out=out.replace(new RegExp(esc+'(?=$|[\\\\/\\s\'"`,)\\]}:>])','g'),label)
    }
  }
  // Normalize Windows backslashes immediately after safe placeholders.
  out=out.replace(/(<(?:project|work|sandbox|repo)>)((?:\\[^\s'"`,)\]}>]*)+)/g,(_m,tag,tail)=>tag+tail.replaceAll('\\','/'))
  // Redact any remaining file:// URLs, Windows drive paths, and POSIX absolute host paths.
  out=out.replace(/file:\/\/\/[^\s'"`,)\]}>]+/gi,'<path>')
  out=out.replace(/(^|[\s([{"'=,;:])[a-zA-Z]:[\\/][^\s'"`,)\]}>]+/g,'$1<path>')
  out=out.replace(/(^|[\s([{"'=,;:])\/(?:Users|home|private|var|tmp|opt|usr|etc|Library|Applications|Volumes|System|root|mnt|srv|proc|sys|dev|run)(?:\/[^\s'"`,)\]}>]*)+/g,'$1<path>')
  out=out.replace(/(^|[\s([{"'=,;:])\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+){2,}/g,'$1<path>')
  return out
}

// Keep the first real error line (prioritizing specific errors over stack traces and progress noise) and redact host paths.
function formatDiagnosticSummary(streams,{roots=[],maxLen=400}={}){
  const streamList=Array.isArray(streams)?streams:[streams]
  const parsedStreams=streamList.map(raw=>{
    if(typeof raw!=='string'||!raw.trim())return []
    return raw.replace(ANSI_RE,'').split(/\r\n|\r|\n/)
      .map(s=>s.trim())
      .filter(s=>s&&!STACK_OR_NOISE_RE.test(s))
  }).filter(lines=>lines.length>0)
  if(!parsedStreams.length)return ''

  const pickAt=(lines,idx)=>{
    const picked=[sanitizeHostPaths(lines[idx],roots)]
    // If the first real error ends with ':' (e.g. "Transform failed with 1 error:"), include the immediate detail line.
    if(lines[idx].endsWith(':')&&idx+1<lines.length){
      const next=sanitizeHostPaths(lines[idx+1],roots)
      if(next&&next!==picked[0])picked.push(next)
    }
    const joined=picked.join(' | ')
    return joined.length>maxLen?joined.slice(0,maxLen):joined
  }

  for(const lines of parsedStreams){
    const idx=lines.findIndex(l=>SPECIFIC_ERROR_RE.test(l))
    if(idx>=0)return pickAt(lines,idx)
  }
  for(const lines of parsedStreams){
    const idx=lines.findIndex(l=>BROAD_ERROR_RE.test(l))
    if(idx>=0)return pickAt(lines,idx)
  }
  const fallback=parsedStreams[0].slice(-3).map(l=>sanitizeHostPaths(l,roots)).join(' | ')
  return fallback.length>maxLen?fallback.slice(0,maxLen):fallback
}

function runFixedNodeCommand({args,cwd,env,signal,timeoutMs=120000}){
  const start=Date.now()
  return new Promise(resolveRun=>{
    if(signal?.aborted)return resolveRun({code:-1,durationMs:0,cancelled:true,timedOut:false,stdout:'',stderr:'已取消',output:'已取消'})
    let child
    try{
      child=spawn(process.execPath,args,{
        cwd,env,shell:false,detached:!windows,windowsHide:true,stdio:['ignore','pipe','pipe']
      })
    }catch(err){
      const msg='启动本地构建命令失败：'+(err.code?err.code+' ':'')+err.message
      return resolveRun({code:-1,durationMs:Date.now()-start,cancelled:false,timedOut:false,stdout:'',stderr:msg,output:msg})
    }
    let stdout='',stderr='',timedOut=false,cancelled=false,done=false
    let cancelForceSettle=()=>{}
    const MAX_BUF=32768
    const finish=code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      cancelForceSettle()
      signal?.removeEventListener('abort',onAbort)
      const output=(code!==0&&stderr?stderr+(stdout?'\n'+stdout:''):stdout+(stderr?'\n'+stderr:'')).trim()
      resolveRun({code:code??-1,durationMs:Date.now()-start,cancelled,timedOut,stdout:stdout.trim(),stderr:stderr.trim(),output})
    }
    const onAbort=()=>{cancelled=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})}
    const timer=setTimeout(()=>{timedOut=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})},Math.min(300000,Math.max(2000,timeoutMs)))
    signal?.addEventListener('abort',onAbort,{once:true})
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data',b=>{stdout=appendBounded(stdout,b,MAX_BUF)})
    child.stderr.on('data',b=>{stderr=appendBounded(stderr,b,MAX_BUF)})
    child.on('error',err=>{stderr=appendBounded(stderr,'\n'+(err.code?err.code+' ':'')+err.message,MAX_BUF);finish(-1)})
    child.on('close',code=>finish(code??-1))
  })
}

function freeLocalPort(){
  return new Promise((resolvePort,reject)=>{
    const srv=createNetServer()
    srv.unref()
    srv.on('error',reject)
    srv.listen(0,'127.0.0.1',()=>{
      const addr=srv.address()
      const port=addr&&typeof addr==='object'?addr.port:0
      srv.close(err=>err?reject(err):resolvePort(port))
    })
  })
}

function probeLocalHttp(port){
  return new Promise(ok=>{
    let settled=false
    const done=v=>{if(!settled){settled=true;ok(v)}}
    const req=httpRequest({
      host:'127.0.0.1',port,method:'GET',path:'/',
      agent:false,
      headers:{Host:'127.0.0.1:'+port,'Accept-Encoding':'identity',Connection:'close'},
      timeout:800
    },res=>{
      res.resume()
      done(typeof res.statusCode==='number'&&res.statusCode>=100)
    })
    req.on('timeout',()=>{req.destroy();done(false)})
    req.on('error',()=>done(false))
    req.end()
  })
}

// Build and optionally start a detected framework project inside an isolated temporary copy using local dependencies only.
export async function prepareFrameworkPreview({
  realRepo,sandboxRoot,framework,changes=[],signal=null,
  buildTimeoutMs=120000,bootTimeoutMs=30000
}){
  if(signal?.aborted)throw Error('预览启动已取消')
  const workDir=join(sandboxRoot,'work')
  const tmpDir=join(sandboxRoot,'tmp')
  const homeDir=join(sandboxRoot,'home')
  const outDir=join(sandboxRoot,'dist')
  mkdirSync(workDir,{recursive:true,mode:0o700})
  mkdirSync(tmpDir,{recursive:true,mode:0o700})
  mkdirSync(homeDir,{recursive:true,mode:0o700})
  const realWorkDir=realpathSync(workDir)
  const realTmpDir=realpathSync(tmpDir)
  const realHomeDir=realpathSync(homeDir)

  // Snapshot non-sensitive project files into workDir, link local node_modules, then apply candidate changes.
  copyFrameworkProject(realRepo,realWorkDir)
  if(signal?.aborted)throw Error('预览启动已取消')
  linkLocalNodeModules(realRepo,realWorkDir,framework.root)
  applyFrameworkChanges(realWorkDir,changes)
  if(signal?.aborted)throw Error('预览启动已取消')

  const rootRel=relative(realRepo,framework.root)
  const workProjectRoot=rootRel?resolve(realWorkDir,rootRel):realWorkDir
  if(workProjectRoot!==realWorkDir&&!workProjectRoot.startsWith(realWorkDir+sep)){
    throw Error('框架工程目录超出临时副本范围。')
  }

  const env=buildFrameworkEnv({tmpDir:realTmpDir,homeDir:realHomeDir,workProjectRoot,workDir:realWorkDir})
  const diagRoots=[
    {dir:workProjectRoot,label:'<project>'},
    {dir:realWorkDir,label:'<work>'},
    {dir:sandboxRoot,label:'<sandbox>'},
    {dir:realRepo,label:'<repo>'}
  ]

  if(framework.kind.startsWith('vite-')){
    const vitePkg=findLocalPackage(workProjectRoot,realWorkDir,'vite','bin/vite.js')
    if(!vitePkg){
      throw Error('当前 Vite 工程缺少已安装的本地依赖（node_modules/vite），请先在工程目录安装依赖，工作台不会自动联网安装。')
    }
    mkdirSync(outDir,{recursive:true,mode:0o700})
    const realOutDir=realpathSync(outDir)
    const buildRes=await runFixedNodeCommand({
      args:[vitePkg.bin,'build','--outDir',realOutDir,'--base','/','--emptyOutDir'],
      cwd:workProjectRoot,env,signal,timeoutMs:buildTimeoutMs
    })
    if(buildRes.cancelled||signal?.aborted)throw Error('预览启动已取消')
    if(buildRes.timedOut)throw Error('Vite 构建超时（已中止）。')
    if(buildRes.code!==0){
      const detail=formatDiagnosticSummary([buildRes.stderr,buildRes.stdout],{roots:diagRoots})
      throw Error('Vite 构建失败（退出码 '+buildRes.code+'）'+(detail?'：'+detail:''))
    }
    if(!isRegularFileIn(join(realOutDir,'index.html'),realOutDir)){
      throw Error('Vite 构建完成后未生成可用的 index.html，无法启动本地预览。')
    }
    return {mode:'static-dir',serveDir:realOutDir,workDir:realWorkDir,child:null,upstreamPort:0}
  }

  if(framework.kind==='next'){
    const nextPkg=findLocalPackage(workProjectRoot,realWorkDir,'next','dist/bin/next')
    if(!nextPkg){
      throw Error('当前 Next.js 工程缺少已安装的本地依赖（node_modules/next），请先在工程目录安装依赖，工作台不会自动联网安装。')
    }
    // Next.js 16+ defaults to Turbopack, which fails on symlinked node_modules outside workDir; pin --webpack for >=16.
    const nextBuildArgs=nextPkg.major!==null&&nextPkg.major>=16?[nextPkg.bin,'build','--webpack']:[nextPkg.bin,'build']
    const buildRes=await runFixedNodeCommand({
      args:nextBuildArgs,
      cwd:workProjectRoot,env,signal,timeoutMs:buildTimeoutMs
    })
    if(buildRes.cancelled||signal?.aborted)throw Error('预览启动已取消')
    if(buildRes.timedOut)throw Error('Next.js 构建超时（已中止）。')
    if(buildRes.code!==0){
      const detail=formatDiagnosticSummary([buildRes.stderr,buildRes.stdout],{roots:diagRoots})
      throw Error('Next.js 构建失败（退出码 '+buildRes.code+'）'+(detail?'：'+detail:''))
    }

    // Support Next.js static export (output: 'export') directly without spawning next start.
    const exportDir=join(workProjectRoot,'out')
    if(isRegularFileIn(join(exportDir,'index.html'),exportDir)){
      return {mode:'static-dir',serveDir:realpathSync(exportDir),workDir:realWorkDir,child:null,upstreamPort:0}
    }

    const upstreamPort=await freeLocalPort()
    if(signal?.aborted)throw Error('预览启动已取消')
    let child
    try{
      child=spawn(process.execPath,[nextPkg.bin,'start','-H','127.0.0.1','-p',String(upstreamPort)],{
        cwd:workProjectRoot,env,shell:false,detached:!windows,windowsHide:true,stdio:['ignore','pipe','pipe']
      })
    }catch(err){
      const detail=sanitizeHostPaths((err.code?err.code+' ':'')+err.message,diagRoots)
      throw Error('启动 Next.js 本地服务失败：'+detail)
    }

    let startStdout='',startStderr='',exited=false,exitCode=null,spawnErr=''
    child.stdout.on('data',b=>{startStdout=appendBounded(startStdout,b.toString('utf8'),16384)})
    child.stderr.on('data',b=>{startStderr=appendBounded(startStderr,b.toString('utf8'),16384)})
    const onError=err=>{spawnErr=(err.code?err.code+' ':'')+err.message;exited=true;exitCode=-1}
    const onClose=code=>{exited=true;exitCode=code??-1}
    child.once('error',onError)
    child.once('close',onClose)
    const onAbort=()=>{stopProcess(child)}
    signal?.addEventListener('abort',onAbort,{once:true})

    try{
      const deadline=Date.now()+Math.min(120000,Math.max(2000,bootTimeoutMs))
      let ready=false
      while(Date.now()<deadline){
        if(signal?.aborted)throw Error('预览启动已取消')
        if(exited){
          const detail=formatDiagnosticSummary([spawnErr,startStderr,startStdout],{roots:diagRoots})
          throw Error('Next.js 本地服务启动失败（退出码 '+exitCode+'）'+(detail?'：'+detail:''))
        }
        if(await probeLocalHttp(upstreamPort)){
          ready=true
          break
        }
        await new Promise(r=>setTimeout(r,120))
      }
      if(!ready){
        const detail=formatDiagnosticSummary([startStderr,startStdout],{roots:diagRoots})
        throw Error('Next.js 本地服务启动超时，已自动停止'+(detail?'：'+detail:''))
      }
      if(signal?.aborted)throw Error('预览启动已取消')
      signal?.removeEventListener('abort',onAbort)
      return {mode:'proxy',serveDir:'',workDir:realWorkDir,child,upstreamPort}
    }catch(err){
      signal?.removeEventListener('abort',onAbort)
      stopProcess(child)
      if(!exited&&child.exitCode===null&&!child.signalCode){
        await new Promise(done=>{
          const t=setTimeout(done,800)
          t.unref()
          child.once('close',()=>{clearTimeout(t);done()})
        })
      }
      throw err
    }
  }

  throw Error('不支持的前端框架类型：'+framework.kind)
}
