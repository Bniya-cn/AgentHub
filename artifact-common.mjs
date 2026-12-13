import {dirname,extname,join,relative,sep} from 'node:path'
import {randomUUID} from 'node:crypto'
import {chmodSync,lstatSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'

export const ARTIFACT_KINDS=Object.freeze(['pptx','product','plan','video','model','image'])
export const VALID_AGENTS=Object.freeze(['codex','claude','cursor','antigravity'])

export const KIND_META=Object.freeze({
  pptx:Object.freeze({label:'PPT 演示文稿',primary:'deck.pptx',preview:'preview.svg'}),
  product:Object.freeze({label:'产品需求文档',primary:'product-spec.md',preview:'preview.svg'}),
  plan:Object.freeze({label:'策划方案文档',primary:'plan.md',preview:'preview.svg'}),
  video:Object.freeze({label:'字幕动效宣传视频',primary:'promo.mp4',preview:'preview.svg'}),
  model:Object.freeze({label:'OBJ 3D 模型',primary:'model.obj',preview:'preview.svg'}),
  image:Object.freeze({label:'SVG 主题海报',primary:'poster.svg',preview:'poster.svg'})
})

export const ALLOWED_MIMES=new Map([
  ['.pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.md','text/markdown; charset=utf-8'],
  ['.html','text/html; charset=utf-8'],
  ['.svg','image/svg+xml'],
  ['.mp4','video/mp4'],
  ['.srt','text/plain; charset=utf-8'],
  ['.obj','model/obj'],
  ['.mtl','text/plain; charset=utf-8'],
  ['.txt','text/plain; charset=utf-8']
])

export const MAX_ARTIFACT_FILE_BYTES=64*1024*1024
export const MAX_PROMPT_CHARS=8000

const SAFE_ID_RE=/^[a-z0-9][a-z0-9._-]{0,79}$/i
const SAFE_FILE_RE=/^[a-z0-9][a-z0-9._-]{0,119}$/i
const HEX_COLOR_RE=/^#[0-9a-f]{6}$/i
const XML_CTRL_RE=/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g
const INTERNAL_MANIFEST_FILES=new Set(['manifest.json','index.json'])

export function isPlainObject(v){
  return Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
}

export function validateSafeId(raw,label='标识'){
  if(typeof raw!=='string'||!SAFE_ID_RE.test(raw)||raw.includes('..')){
    throw Error(label+'无效，仅支持字母、数字及 . _ -。')
  }
  return raw
}

export function validateSafeFileName(file){
  if(typeof file!=='string'||!SAFE_FILE_RE.test(file)||file.includes('..')){
    throw Error('产物文件名无效或包含不允许的路径字符。')
  }
  const lower=file.toLowerCase()
  if(INTERNAL_MANIFEST_FILES.has(lower)){
    throw Error('不允许读取内部元数据文件。')
  }
  const mime=ALLOWED_MIMES.get(extname(lower))
  if(!mime){
    throw Error('不支持的产物文件格式。')
  }
  return {file,mime}
}

export function validateRootPath(root){
  if(typeof root!=='string'||!root.trim()||root.includes('\0')||/[\r\n]/.test(root)){
    throw Error('数据目录参数无效。')
  }
  return root
}

// Strip local filesystem paths and credential-like tokens before exposing messages.
export function scrubPaths(text){
  return String(text??'')
    .replace(/(?:Bearer\s+|sk-)[\w.-]{8,}/gi,'[hidden]')
    .replace(/[A-Za-z]:\\[^\s"'<>|]+/g,'[local]')
    .replace(/\/(?:Users|home|private|var|tmp|opt|usr|etc|Library|Volumes)\/[^\s"'<>|:,;)]+/g,'[local]')
    .replace(/https?:\/\/\S+/gi,'[link]')
    .trim()
}

export function stripUnsafeMarkup(raw){
  return String(raw??'')
    .replace(XML_CTRL_RE,'')
    .replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi,'')
    .replace(/<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta|foreignObject)\b[^>]*>/gi,'')
    .replace(/["']?\s*\bon[a-z]{2,24}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'')
    .replace(/\bon[a-z]{2,24}\s*=/gi,'')
    .replace(/\bjavascript\s*:/gi,'')
}

export function cleanText(value,maxLen=400,{multiline=false,fallback=''}={}){
  if(typeof value!=='string')return fallback
  let s=stripUnsafeMarkup(value)
  if(multiline){
    s=s.replace(/\r\n?/g,'\n')
      .split('\n')
      .map(line=>line.replace(/[ \t]+/g,' ').trim())
      .filter((line,i,arr)=>line||((i>0)&&Boolean(arr[i-1])))
      .join('\n')
      .trim()
  }else{
    s=s.replace(/\s+/g,' ').trim()
  }
  if(!s)return fallback
  return s.length>maxLen?s.slice(0,maxLen).trim():s
}

export function cleanHexColor(value,fallback='#38bdf8'){
  if(typeof value==='string'){
    const trimmed=value.trim()
    if(HEX_COLOR_RE.test(trimmed))return trimmed.toLowerCase()
  }
  return fallback.toLowerCase()
}

export function escapeXml(value){
  return String(value??'')
    .replace(XML_CTRL_RE,'')
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&apos;')
}

export function escapeHtml(value){
  return String(value??'')
    .replace(XML_CTRL_RE,'')
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&#39;')
}

export function escapeMdCell(value,maxLen=240){
  return cleanText(value,maxLen,{multiline:false})
    .replaceAll('|','\\|')
    .replaceAll('`','\\`')
}

// Compute approximate monospace/CJK visual width units (CJK=2, ASCII=1).
export function visualWidth(str){
  let w=0
  for(const ch of String(str||'')){
    const cp=ch.codePointAt(0)||0
    w+=cp>0x2E7F?2:1
  }
  return w
}

// Wrap mixed Chinese/Latin text cleanly into visual lines without mid-surrogate splitting.
export function wrapVisualText(text,maxUnits=26,maxLines=3){
  const clean=cleanText(text,1200,{multiline:false})
  if(!clean)return []
  const chars=[...clean]
  const lines=[]
  let cur='',curW=0
  for(let i=0;i<chars.length;i++){
    const ch=chars[i]
    const w=(ch.codePointAt(0)||0)>0x2E7F?2:1
    if(curW+w>maxUnits&&cur){
      if(lines.length+1>=maxLines){
        // Reserve room for ellipsis on the last line.
        let trimmed=cur
        while(trimmed&&visualWidth(trimmed)+2>maxUnits)trimmed=trimmed.slice(0,-1)
        lines.push((trimmed||cur.slice(0,1)).trimEnd()+'…')
        return lines
      }
      // Prefer breaking on a nearby ASCII space when wrapping Latin words.
      const lastSpace=cur.lastIndexOf(' ')
      if(w===1&&lastSpace>Math.floor(cur.length*0.55)){
        lines.push(cur.slice(0,lastSpace).trimEnd())
        cur=cur.slice(lastSpace+1)+ch
        curW=visualWidth(cur)
      }else{
        lines.push(cur.trimEnd())
        cur=ch===' '?'':ch
        curW=visualWidth(cur)
      }
      continue
    }
    if(!cur&&ch===' ')continue
    cur+=ch
    curW+=w
  }
  if(cur.trim())lines.push(cur.trim())
  return lines.slice(0,maxLines)
}

export function hasSymlinkSegment(baseReal,targetPath){
  const rel=relative(baseReal,dirname(targetPath))
  if(!rel||rel==='.')return false
  if(rel.startsWith('..'))return true
  let cur=baseReal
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

export function atomicWriteFile(filePath,data,mode=0o600){
  const temp=filePath+'.tmp-'+randomUUID().slice(0,8)
  try{
    writeFileSync(temp,data,{flag:'wx',mode:0o600})
    chmodSync(temp,mode)
    renameSync(temp,filePath)
  }finally{
    rmSync(temp,{force:true})
  }
}

// Parse hex color (#rrggbb) into [r,g,b] integers 0..255.
export function hexToRgb(hex){
  const clean=cleanHexColor(hex,'#38bdf8').slice(1)
  return [
    parseInt(clean.slice(0,2),16),
    parseInt(clean.slice(2,4),16),
    parseInt(clean.slice(4,6),16)
  ]
}

export function mixHex(hexA,hexB,t=0.5){
  const a=hexToRgb(hexA),b=hexToRgb(hexB)
  const k=Math.max(0,Math.min(1,t))
  const ch=i=>Math.round(a[i]+(b[i]-a[i])*k).toString(16).padStart(2,'0')
  return '#'+ch(0)+ch(1)+ch(2)
}
