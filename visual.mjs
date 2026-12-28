import {createServer,request as httpRequest} from 'node:http'
import {spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,readdirSync,readFileSync,writeFileSync,lstatSync,statSync,realpathSync,rmSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,resolve,relative,dirname,extname,sep,isAbsolute,parse} from 'node:path'
import {windows,windowsCommand} from './platform.mjs'
import {buildCleanEnv,stopProcess,scheduleForceSettle} from './process.mjs'
import {inspectEgo,buildEgoFinishScript,buildEgoSpaceOpenScript,parseEgoOutput} from './ego.mjs'
import {detectFramework,prepareFrameworkPreview} from './framework.mjs'

const SAFE_ID_RE=/^[a-z0-9][a-z0-9._-]{0,79}$/i
const LOCAL_ORIGIN_RE=/^http:\/\/127\.0\.0\.1:\d+$/
const LOCAL_PREVIEW_URL_RE=/^http:\/\/127\.0\.0\.1:\d+\/(?:[^\s"'`\\<>#]*)$/
const PNG_MAGIC='89504e470d0a1a0a'
const EGO_TASK_MARK='__AGH_EGO_TASK__'
const EGO_RESULT_MARK='__AGH_EGO__'

const ACTION_OPS=new Set(['click','fill','press'])
const ASSERT_OPS=new Set(['text','placeholder','visible','css','contains','count'])
const ALL_OPS=new Set([...ACTION_OPS,...ASSERT_OPS])
const CSS_PROP_RE=/^(?:--[a-zA-Z0-9_-]{1,62}|[a-zA-Z][a-zA-Z0-9-]{0,63})$/
const FORBIDDEN_ASSERT_KEYS=['script','code','fn','eval','command','cmd','handler']

const MAX_COPY_FILES=4000
const MAX_COPY_BYTES=64*1024*1024
const MAX_FILE_BYTES=8*1024*1024
const MAX_CHANGE_BYTES=4*1024*1024
const MAX_PROXY_BODY_BYTES=16*1024*1024

const STATIC_MIME=new Map([
  ['.html','text/html; charset=utf-8'],
  ['.htm','text/html; charset=utf-8'],
  ['.css','text/css; charset=utf-8'],
  ['.js','text/javascript; charset=utf-8'],
  ['.mjs','text/javascript; charset=utf-8'],
  ['.cjs','text/javascript; charset=utf-8'],
  ['.json','application/json; charset=utf-8'],
  ['.webmanifest','application/json; charset=utf-8'],
  ['.svg','image/svg+xml'],
  ['.png','image/png'],
  ['.jpg','image/jpeg'],
  ['.jpeg','image/jpeg'],
  ['.gif','image/gif'],
  ['.webp','image/webp'],
  ['.ico','image/x-icon'],
  ['.avif','image/avif'],
  ['.woff','font/woff'],
  ['.woff2','font/woff2'],
  ['.ttf','font/ttf'],
  ['.otf','font/otf'],
  ['.txt','text/plain; charset=utf-8'],
  ['.xml','application/xml; charset=utf-8'],
  ['.mp3','audio/mpeg'],
  ['.wav','audio/wav'],
  ['.ogg','audio/ogg'],
  ['.mp4','video/mp4'],
  ['.webm','video/webm'],
  ['.wasm','application/wasm']
])

const BLOCKED_DIR_NAMES=new Set([
  '.git','node_modules','__pycache__','vendor','coverage',
  '.turbo','.cache','.next','.nuxt','.svn','.hg'
])

const BLOCKED_FILE_NAMES=new Set([
  'package.json','package-lock.json','pnpm-lock.yaml','pnpm-workspace.yaml','yarn.lock',
  'workspaces.json','projects.sqlite','id_rsa','id_ed25519','id_dsa',
  'kubeconfig','authorized_keys','known_hosts'
])

const SENSITIVE_SEGMENT_RE=/^\.|(?:^|[._-])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?key|passwd|password|shadow|kubeconfig)(?:[._-]|$)|\.(?:pem|key|p12|pfx|jks|keystore|crt|der|sqlite3?|db|env|log|bak|swp|sh|bat|cmd|ps1|exe|dll|so|dylib)$/i

function isPlainObject(v){
  return Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
}

function validateSafeId(raw,label){
  if(typeof raw!=='string'||!SAFE_ID_RE.test(raw))throw Error(label+'无效，仅支持字母、数字及 . _ -。')
  return raw
}

function isSensitiveSegment(seg){
  if(!seg||seg==='.'||seg==='..')return true
  const lower=seg.toLowerCase()
  if(BLOCKED_DIR_NAMES.has(lower)||BLOCKED_FILE_NAMES.has(lower))return true
  return SENSITIVE_SEGMENT_RE.test(seg)
}

function normalizeRelativeAssetPath(raw,{requireHtml=false,label='路径'}={}){
  if(typeof raw!=='string')throw Error(label+'无效。')
  let cleaned=raw.trim()
  if(!cleaned||cleaned.length>500)throw Error(label+'无效。')
  if(/[\x00-\x1f\\:?#]/.test(cleaned))throw Error(label+'包含不允许的字符。')
  if(cleaned.startsWith('/'))throw Error(label+'必须为工程内相对路径。')
  while(cleaned.startsWith('./'))cleaned=cleaned.slice(2)
  if(!cleaned)throw Error(label+'无效。')
  const parts=cleaned.split('/')
  for(const part of parts){
    if(!part||isSensitiveSegment(part))throw Error(label+'包含越界或敏感路径：'+raw)
  }
  const norm=parts.join('/')
  if(requireHtml&&!/\.html?$/i.test(norm))throw Error(label+'必须为 HTML 文件（.html / .htm）：'+norm)
  return norm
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

function copyStaticProject(srcRoot,dstRoot){
  let copiedFiles=0,copiedBytes=0
  function walk(srcDir,dstDir,depth){
    if(depth>12)return
    let entries
    try{entries=readdirSync(srcDir,{withFileTypes:true})}catch{return}
    for(const entry of entries){
      if(copiedFiles>=MAX_COPY_FILES||copiedBytes>=MAX_COPY_BYTES){
        throw Error('静态预览工程体积超出临时副本限制（已停止复制以防静默截断）。')
      }
      if(entry.isSymbolicLink()||isSensitiveSegment(entry.name))continue
      const src=join(srcDir,entry.name)
      const dst=join(dstDir,entry.name)
      let st
      try{st=lstatSync(src)}catch{continue}
      if(st.isSymbolicLink())continue
      if(st.isDirectory()){
        let realDir
        try{realDir=realpathSync(src)}catch{continue}
        if(!realDir.startsWith(srcRoot+sep))continue
        mkdirSync(dst,{recursive:true,mode:0o700})
        walk(src,dst,depth+1)
      }else if(st.isFile()){
        // Exclude hardlinks and non-allowlisted file types; reject oversized static files explicitly (P2-18).
        if(st.nlink!==1)continue
        if(!STATIC_MIME.has(extname(entry.name).toLowerCase()))continue
        if(st.size>MAX_FILE_BYTES){
          throw Error('静态预览单个文件超出临时副本单文件限制，已停止复制以防静默遗漏：'+entry.name)
        }
        if(copiedBytes+st.size>MAX_COPY_BYTES){
          throw Error('静态预览工程体积超出临时副本限制（已停止复制以防静默截断）：'+entry.name)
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

function applyPreviewChanges(workDir,changes){
  if(changes===undefined||changes===null)return
  if(!Array.isArray(changes))throw Error('候选改动列表格式无效。')
  for(const c of changes){
    if(!isPlainObject(c))throw Error('候选改动项格式无效。')
    const rel=normalizeRelativeAssetPath(c.path,{label:'候选改动路径'})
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
    if(body===null||body.includes('\0')||Buffer.byteLength(body,'utf8')>MAX_CHANGE_BYTES){
      throw Error('候选改动内容无效或超过大小上限：'+rel)
    }
    // Only materialize static-preview-allowlisted files inside the preview copy.
    if(!STATIC_MIME.has(extname(rel).toLowerCase()))continue
    mkdirSync(dirname(full),{recursive:true,mode:0o700})
    writeFileSync(full,body,{encoding:'utf8',mode:0o600})
  }
}

function buildPickerScript({nonce,entry,parentOrigin}){
  const cfg=JSON.stringify({nonce,entry,parentOrigin:parentOrigin||''}).replace(/</g,'\\u003c')
  // Self-contained VCT-style picker mounted in Shadow DOM on documentElement so page CSS/DOM resets cannot break it.
  return `(()=>{
if(window.__AGH_VISUAL_PICKER__)return;
window.__AGH_VISUAL_PICKER__=true;
const CFG=${cfg};
const LOCAL_RE=/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/;
let enabled=false,hovered=null,prevCursor='',flashTimer=0;
function cssEscape(s){
  if(window.CSS&&typeof window.CSS.escape==='function')return window.CSS.escape(String(s));
  return String(s).replace(/([^\\w-])/g,'\\\\$1');
}
function resolveTargetOrigin(){
  if(window.parent&&window.parent!==window){
    if(CFG.parentOrigin&&LOCAL_RE.test(CFG.parentOrigin))return CFG.parentOrigin;
    try{
      if(document.referrer){
        const refOrigin=new URL(document.referrer).origin;
        if(LOCAL_RE.test(refOrigin))return refOrigin;
      }
    }catch{}
    return '*';
  }
  return window.location.origin;
}
function uniqueMatch(sel,el){
  try{
    const list=document.querySelectorAll(sel);
    return list.length===1&&list[0]===el;
  }catch{return false;}
}
function buildSelector(el){
  if(!el||el.nodeType!==1)return '';
  if(el.id){
    const idSel='#'+cssEscape(el.id);
    if(uniqueMatch(idSel,el))return idSel;
  }
  const tid=el.getAttribute&&el.getAttribute('data-testid');
  if(tid){
    const tidSel='[data-testid="'+String(tid).replace(/\\\\/g,'\\\\\\\\').replace(/"/g,'\\\\"')+'"]';
    if(uniqueMatch(tidSel,el))return tidSel;
  }
  const parts=[];
  let cur=el;
  while(cur&&cur.nodeType===1&&parts.length<10){
    const tag=(cur.tagName||'').toLowerCase();
    if(cur===document.body){parts.unshift('body');break;}
    if(cur===document.documentElement){parts.unshift('html');break;}
    if(cur.id){
      const idSel='#'+cssEscape(cur.id);
      if(uniqueMatch(idSel,cur)){parts.unshift(idSel);break;}
    }
    let seg=tag;
    const classes=cur.classList?Array.from(cur.classList).filter(c=>c&&!/^__agh/.test(c)).slice(0,2):[];
    if(classes.length)seg+='.'+classes.map(cssEscape).join('.');
    const parent=cur.parentElement;
    if(parent){
      const siblings=Array.from(parent.children||[]).filter(n=>n.tagName===cur.tagName);
      if(siblings.length>1){
        const idx=siblings.indexOf(cur)+1;
        if(idx>0)seg+=':nth-of-type('+idx+')';
      }
    }
    parts.unshift(seg);
    const cand=parts.join(' > ');
    if(uniqueMatch(cand,el))return cand;
    cur=parent;
  }
  return parts.join(' > ');
}
function readStyles(el){
  try{
    const cs=window.getComputedStyle(el);
    return {
      color:cs.color||'',
      backgroundColor:cs.backgroundColor||'',
      fontSize:cs.fontSize||'',
      fontWeight:cs.fontWeight||'',
      fontFamily:cs.fontFamily||'',
      lineHeight:cs.lineHeight||'',
      padding:cs.padding||'',
      margin:cs.margin||'',
      borderRadius:cs.borderRadius||'',
      display:cs.display||'',
      width:cs.width||'',
      height:cs.height||''
    };
  }catch{return {};}
}
function readPick(el){
  const tag=(el.tagName||'').toLowerCase();
  let rawText=(el.innerText!=null?el.innerText:el.textContent)||'';
  rawText=String(rawText).replace(/\\s+/g,' ').trim();
  if(!rawText&&tag==='input'&&['button','submit','reset'].includes(String(el.type||'').toLowerCase())){
    rawText=String(el.value||'').trim();
  }
  const placeholder=String(typeof el.placeholder==='string'&&el.placeholder?el.placeholder:(el.getAttribute&&el.getAttribute('placeholder'))||'').slice(0,200);
  return {
    selector:buildSelector(el),
    tag,
    text:rawText.slice(0,200),
    placeholder,
    styles:readStyles(el),
    entry:CFG.entry
  };
}
function mount(){
  if(!document.documentElement)return;
  const host=document.createElement('agenthub-picker-host');
  host.setAttribute('data-agenthub-picker','1');
  host.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const sr=host.attachShadow({mode:'open'});
  sr.innerHTML='<style>'
    +':host{all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;}'
    +'#agenthub-pick-box{position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;}'
    +'#agenthub-pick-label{position:fixed;display:none;pointer-events:none;background:#0f172a;color:#f8fafc;font-size:11px;line-height:1.3;padding:3px 7px;border-radius:4px;white-space:nowrap;box-shadow:0 2px 8px rgba(15,23,42,0.28);}'
    +'.agh-bar{position:fixed;right:14px;bottom:14px;display:flex;align-items:center;gap:8px;pointer-events:none;}'
    +'#agenthub-pick-hint{display:none;pointer-events:none;background:rgba(15,23,42,0.88);color:#e2e8f0;font-size:12px;line-height:1.4;padding:6px 10px;border-radius:999px;box-shadow:0 4px 14px rgba(15,23,42,0.24);}'
    +'#agenthub-pick-toggle{pointer-events:auto;cursor:pointer;border:1px solid rgba(148,163,184,0.35);background:#0f172a;color:#f8fafc;font-size:12px;font-weight:600;line-height:1;padding:8px 13px;border-radius:999px;box-shadow:0 4px 14px rgba(15,23,42,0.28);}'
    +'#agenthub-pick-toggle[data-state="on"]{background:#2563eb;border-color:#1d4ed8;color:#ffffff;}'
    +'</style>'
    +'<div id="agenthub-pick-box"></div>'
    +'<div id="agenthub-pick-label"></div>'
    +'<div class="agh-bar"><span id="agenthub-pick-hint">悬停高亮，点击回传 · Esc 退出</span>'
    +'<button id="agenthub-pick-toggle" type="button" aria-pressed="false" data-state="off">点选元素</button></div>';
  document.documentElement.appendChild(host);
  const box=sr.querySelector('#agenthub-pick-box');
  const label=sr.querySelector('#agenthub-pick-label');
  const hint=sr.querySelector('#agenthub-pick-hint');
  const toggleBtn=sr.querySelector('#agenthub-pick-toggle');
  function isPickerNode(node){
    if(!node)return false;
    if(node===host||node===sr)return true;
    if(node.nodeType===1&&node.hasAttribute&&node.hasAttribute('data-agenthub-picker'))return true;
    if(host.contains&&host.contains(node))return true;
    if(node.getRootNode&&node.getRootNode()===sr)return true;
    return false;
  }
  function isFromHost(e){
    if(e&&typeof e.composedPath==='function'&&e.composedPath().includes(host))return true;
    return isPickerNode(e&&e.target);
  }
  function hideBox(){
    if(box)box.style.display='none';
    if(label)label.style.display='none';
  }
  function renderBox(el){
    if(!el||!el.getBoundingClientRect||!box||!label)return hideBox();
    const r=el.getBoundingClientRect();
    const w=Math.max(0,Math.round(r.width)),h=Math.max(0,Math.round(r.height));
    box.style.display='block';
    box.style.left=Math.round(r.left)+'px';
    box.style.top=Math.round(r.top)+'px';
    box.style.width=w+'px';
    box.style.height=h+'px';
    const tag=(el.tagName||'').toLowerCase();
    label.textContent=tag+(el.id?'#'+el.id:'')+' · '+w+'×'+h;
    label.style.display='block';
    label.style.left=Math.max(4,Math.round(r.left))+'px';
    label.style.top=Math.max(4,Math.round(r.top>=28?r.top-26:r.bottom+6))+'px';
  }
  function targetFromEvent(e){
    let el=null;
    if(e&&typeof e.clientX==='number'&&typeof e.clientY==='number'&&typeof document.elementFromPoint==='function'){
      el=document.elementFromPoint(e.clientX,e.clientY);
    }
    if(!el||isPickerNode(el)||el===document.documentElement){
      let t=e&&e.target;
      if(t&&t.nodeType!==1)t=t.parentElement;
      el=t;
    }
    if(!el||el.nodeType!==1||isPickerNode(el)||el===document.documentElement)return null;
    return el;
  }
  function setEnabled(next){
    const flag=Boolean(next);
    if(flag===enabled)return;
    enabled=flag;
    if(toggleBtn){
      toggleBtn.setAttribute('aria-pressed',enabled?'true':'false');
      toggleBtn.setAttribute('data-state',enabled?'on':'off');
      toggleBtn.textContent=enabled?'退出点选':'点选元素';
    }
    if(hint){
      hint.textContent='悬停高亮，点击回传 · Esc 退出';
      hint.style.display=enabled?'inline-flex':'none';
    }
    if(enabled){
      prevCursor=document.documentElement.style.cursor||'';
      document.documentElement.style.cursor='crosshair';
    }else{
      clearTimeout(flashTimer);
      flashTimer=0;
      hovered=null;
      hideBox();
      document.documentElement.style.cursor=prevCursor;
    }
  }
  if(toggleBtn){
    toggleBtn.addEventListener('click',e=>{
      e.preventDefault();
      e.stopPropagation();
      setEnabled(!enabled);
    });
  }
  function onHover(e){
    if(!enabled)return;
    if(isFromHost(e)){hideBox();return;}
    const el=targetFromEvent(e);
    if(!el){hovered=null;hideBox();return;}
    hovered=el;
    renderBox(el);
  }
  function onBlockPointer(e){
    if(!enabled||isFromHost(e))return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
  }
  function onClick(e){
    if(!enabled||isFromHost(e))return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
    const el=targetFromEvent(e);
    if(!el)return;
    hovered=el;
    renderBox(el);
    const pick=readPick(el);
    const receiver=window.parent&&window.parent!==window?window.parent:window;
    receiver.postMessage({type:'agenthub:pick',nonce:CFG.nonce,pick},resolveTargetOrigin());
    if(hint){
      hint.textContent='已选取 '+pick.tag+(pick.selector?' ('+pick.selector.slice(0,36)+')':'');
      clearTimeout(flashTimer);
      flashTimer=setTimeout(()=>{if(enabled&&hint)hint.textContent='悬停高亮，点击回传 · Esc 退出';},1800);
    }
  }
  function onKeyDown(e){
    if(!enabled)return;
    if(e.key==='Escape'){
      e.preventDefault();
      e.stopImmediatePropagation();
      setEnabled(false);
    }
  }
  function onViewportChange(){
    if(!enabled)return;
    if(hovered&&hovered.isConnected)renderBox(hovered);
    else hideBox();
  }
  document.addEventListener('pointermove',onHover,true);
  document.addEventListener('mouseover',onHover,true);
  document.addEventListener('pointerdown',onBlockPointer,true);
  document.addEventListener('mousedown',onBlockPointer,true);
  document.addEventListener('pointerup',onBlockPointer,true);
  document.addEventListener('mouseup',onBlockPointer,true);
  document.addEventListener('click',onClick,true);
  document.addEventListener('keydown',onKeyDown,true);
  window.addEventListener('scroll',onViewportChange,true);
  window.addEventListener('resize',onViewportChange,true);
  window.addEventListener('message',e=>{
    if(!e||!e.data||typeof e.data!=='object')return;
    if(e.data.nonce!==CFG.nonce)return;
    if(e.origin!==window.location.origin&&!LOCAL_RE.test(String(e.origin||'')))return;
    if(e.data.type==='agenthub:pick-mode'||e.data.type==='agenthub:picker'){
      setEnabled(Boolean(e.data.enabled));
    }
  });
}
if(document.documentElement&&document.readyState!=='loading')mount();
else document.addEventListener('DOMContentLoaded',mount,{once:true});
})();`
}

function injectPickerIntoHtml(html,opts){
  const tag='<script data-agenthub-picker="1">'+buildPickerScript(opts)+'</script>'
  const bodyClose=html.match(/<\/body\s*>/i)
  if(bodyClose){
    const idx=html.toLowerCase().lastIndexOf('</body')
    return html.slice(0,idx)+tag+html.slice(idx)
  }
  const htmlClose=html.match(/<\/html\s*>/i)
  if(htmlClose){
    const idx=html.toLowerCase().lastIndexOf('</html')
    return html.slice(0,idx)+tag+html.slice(idx)
  }
  return html+tag
}

const STRIP_PROXY_RES_HEADERS=new Set([
  'connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade',
  'content-length','content-encoding','content-security-policy','x-frame-options',
  'cache-control','x-content-type-options','referrer-policy','cross-origin-resource-policy'
])

function validatePreviewRequest(req,res,{expectedHost,origin,csp}){
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Content-Security-Policy',csp)

  const deny=(code,msg)=>{
    if(!res.headersSent){
      res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8'})
    }
    res.end(req.method==='HEAD'?'':msg)
    return null
  }
  if(req.headers.host!==expectedHost)return deny(403,'Forbidden Host')
  if(req.headers.origin&&req.headers.origin!==origin)return deny(403,'Forbidden Origin')
  if(req.headers['sec-fetch-site']==='cross-site')return deny(403,'Forbidden Cross-Site Request')
  if(req.method!=='GET'&&req.method!=='HEAD'){
    res.setHeader('Allow','GET, HEAD')
    return deny(405,'Method Not Allowed')
  }
  const rawUrl=req.url||'/'
  if(rawUrl.length>2048)return deny(414,'URI Too Long')
  // Reject absolute-URI and protocol-relative proxy requests so the server can never act as an open proxy.
  if(!rawUrl.startsWith('/')||rawUrl.startsWith('//'))return deny(403,'Forbidden Path')
  const rawPath=rawUrl.split(/[?#]/,1)[0]||'/'
  // Reject raw encoded traversal, null bytes, and backslash tricks before decoding.
  if(/\\|\x00|%00|%2e|%2f|%5c/i.test(rawPath)||rawPath.split('/').some(s=>s==='..'))return deny(403,'Forbidden Path')

  let decodedPath
  try{decodedPath=decodeURIComponent(rawPath)}catch{return deny(400,'Bad Request')}
  if(/[\x00-\x1f\\:]/.test(decodedPath))return deny(403,'Forbidden Path')

  const tail=rawUrl.slice(rawPath.length)
  const rawQuery=tail.startsWith('?')?tail.split('#',1)[0]:''
  return {rawUrl,rawPath,rawQuery,decodedPath,deny}
}

function createStaticPreviewServer({serveDir,normEntry,encodedEntry,frameworkMode=false,injectPicker,nonce,effectiveParent,csp,getOriginInfo}){
  const server=createServer((req,res)=>{
    const {expectedHost,origin}=getOriginInfo()
    const checked=validatePreviewRequest(req,res,{expectedHost,origin,csp})
    if(!checked)return
    const {decodedPath,deny}=checked

    let rel
    if(frameworkMode){
      if(decodedPath==='/'||decodedPath==='/index.html'){
        rel='index.html'
      }else if(normEntry.includes('/')&&decodedPath==='/'+normEntry){
        res.writeHead(302,{Location:'/'})
        res.end()
        return
      }else{
        rel=decodedPath.replace(/^\/+/,'')
        if(rel.endsWith('/'))rel+='index.html'
      }
    }else{
      if(decodedPath==='/'){
        if(!normEntry.includes('/')){
          rel=normEntry
        }else{
          res.writeHead(302,{Location:'/'+encodedEntry})
          res.end()
          return
        }
      }else{
        rel=decodedPath.replace(/^\/+/,'')
        if(rel.endsWith('/'))rel+='index.html'
      }
    }
    const segments=rel.split('/')
    if(!segments.length||segments.some(seg=>!seg||isSensitiveSegment(seg)))return deny(403,'Forbidden Resource')

    const ext=extname(rel).toLowerCase()
    const mime=STATIC_MIME.get(ext)
    if(!mime)return deny(403,'Unsupported File Type')

    const full=resolve(serveDir,rel)
    if(!full.startsWith(serveDir+sep))return deny(403,'Forbidden Path')
    if(hasSymlinkAncestor(serveDir,full))return deny(403,'Forbidden Link')

    const st=lstatSync(full,{throwIfNoEntry:false})
    if(!st)return deny(404,'Not Found')
    if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1)return deny(403,'Forbidden Link')
    let real
    try{real=realpathSync(full)}catch{return deny(403,'Forbidden Link')}
    if(real!==full||!real.startsWith(serveDir+sep))return deny(403,'Forbidden Link')
    if(st.size>MAX_FILE_BYTES)return deny(413,'Payload Too Large')

    let bodyBuf
    try{
      if((ext==='.html'||ext==='.htm')&&injectPicker){
        const rawHtml=readFileSync(full,'utf8')
        bodyBuf=Buffer.from(injectPickerIntoHtml(rawHtml,{nonce,entry:normEntry,parentOrigin:effectiveParent}),'utf8')
      }else{
        bodyBuf=readFileSync(full)
      }
    }catch{
      return deny(500,'Read Error')
    }
    res.writeHead(200,{'Content-Type':mime,'Content-Length':bodyBuf.length})
    res.end(req.method==='HEAD'?undefined:bodyBuf)
  })
  server.on('upgrade',(_req,socket)=>socket.destroy())
  return server
}

function createFrameworkGatewayServer({upstreamPort,normEntry,injectPicker,nonce,effectiveParent,csp,getOriginInfo}){
  const upstreamOrigin='http://127.0.0.1:'+upstreamPort
  const server=createServer((req,res)=>{
    const {expectedHost,origin}=getOriginInfo()
    const checked=validatePreviewRequest(req,res,{expectedHost,origin,csp})
    if(!checked)return
    const {rawPath,rawQuery,decodedPath,deny}=checked

    // Redirect virtual index.html or subdir/index.html entries cleanly to the framework app root '/'.
    if(decodedPath==='/index.html'||(normEntry.includes('/')&&decodedPath==='/'+normEntry)){
      res.writeHead(302,{Location:'/'})
      res.end()
      return
    }
    if(decodedPath!=='/'){
      const trimmed=decodedPath.slice(1).replace(/\/$/,'')
      const segments=trimmed.split('/')
      if(!segments.length||segments.some(seg=>!seg||isSensitiveSegment(seg)))return deny(403,'Forbidden Resource')
    }
    // Block external URL targets on Next.js image optimizer route to prevent local SSRF/open-proxy abuse.
    if(decodedPath==='/_next/image'&&rawQuery){
      const sp=new URLSearchParams(rawQuery.slice(1))
      const imgUrl=sp.get('url')||''
      if(imgUrl&&(!imgUrl.startsWith('/')||imgUrl.startsWith('//')||/\\|\x00/.test(imgUrl))){
        return deny(403,'Forbidden Image Target')
      }
    }

    const upHeaders={
      host:'127.0.0.1:'+upstreamPort,
      accept:typeof req.headers.accept==='string'?req.headers.accept.slice(0,512):'*/*',
      'accept-encoding':'identity',
      connection:'close'
    }
    if(typeof req.headers['accept-language']==='string'){
      upHeaders['accept-language']=req.headers['accept-language'].slice(0,256)
    }
    for(const h of ['rsc','next-router-state-tree','next-router-prefetch','next-url']){
      if(typeof req.headers[h]==='string'&&req.headers[h].length<=2048){
        upHeaders[h]=req.headers[h]
      }
    }

    let settled=false
    const upReq=httpRequest({
      host:'127.0.0.1',
      port:upstreamPort,
      method:req.method,
      path:rawPath+rawQuery,
      agent:false,
      headers:upHeaders,
      timeout:15000
    },upRes=>{
      const chunks=[]
      let total=0
      upRes.on('data',chunk=>{
        if(settled)return
        total+=chunk.length
        if(total>MAX_PROXY_BODY_BYTES){
          settled=true
          upRes.destroy()
          deny(502,'Upstream Payload Too Large')
          return
        }
        chunks.push(chunk)
      })
      upRes.on('end',()=>{
        if(settled)return
        settled=true
        const outHeaders={}
        for(const [k,v] of Object.entries(upRes.headers||{})){
          if(v===undefined)continue
          const lk=k.toLowerCase()
          if(STRIP_PROXY_RES_HEADERS.has(lk))continue
          if(lk==='location'){
            const rawLoc=Array.isArray(v)?String(v[0]||''):String(v)
            if(!rawLoc||/[\x00-\x1f\r\n]/.test(rawLoc)){
              deny(502,'Blocked Invalid Redirect')
              return
            }
            if(rawLoc.startsWith('/')&&!rawLoc.startsWith('//')){
              outHeaders.location=rawLoc
              continue
            }
            let parsedLoc=null
            try{parsedLoc=new URL(rawLoc)}catch{}
            if(parsedLoc&&parsedLoc.origin===upstreamOrigin){
              outHeaders.location=parsedLoc.pathname+parsedLoc.search
              continue
            }
            // Refuse external redirects so the local gateway cannot be abused as an open redirector.
            deny(502,'Blocked External Redirect')
            return
          }
          outHeaders[lk]=v
        }
        let bodyBuf=Buffer.concat(chunks)
        const contentType=String(upRes.headers?.['content-type']||'')
        if(req.method==='GET'&&injectPicker&&/^text\/html(?:;|$)/i.test(contentType.trim())){
          if(bodyBuf.length>MAX_FILE_BYTES){
            deny(502,'Upstream HTML Too Large')
            return
          }
          const injected=injectPickerIntoHtml(bodyBuf.toString('utf8'),{nonce,entry:normEntry,parentOrigin:effectiveParent})
          bodyBuf=Buffer.from(injected,'utf8')
        }
        outHeaders['content-length']=bodyBuf.length
        res.writeHead(upRes.statusCode||200,outHeaders)
        res.end(req.method==='HEAD'?undefined:bodyBuf)
      })
      upRes.on('error',()=>{
        if(!settled){settled=true;deny(502,'Upstream Read Error')}
      })
    })
    upReq.on('timeout',()=>{
      upReq.destroy()
      if(!settled){settled=true;deny(504,'Upstream Timeout')}
    })
    upReq.on('error',()=>{
      if(!settled){settled=true;deny(502,'Upstream Preview Unavailable')}
    })
    req.on('close',()=>{
      if(!res.writableEnded)upReq.destroy()
    })
    upReq.end()
  })
  server.on('upgrade',(_req,socket)=>socket.destroy())
  return server
}

export class VisualPreview{
  entries=new Map()
  pending=new Map()
  constructor(root,{timeoutMs=900000,parentOrigin=null,onChange=null,buildTimeoutMs=120000,bootTimeoutMs=30000}={}){
    if(typeof root!=='string'||!root.trim())throw Error('请提供有效的 AgentHub 数据根目录。')
    this.root=root
    this.timeoutMs=Math.min(3600000,Math.max(5000,Number(timeoutMs)||900000))
    this.buildTimeoutMs=Math.min(300000,Math.max(2000,Number(buildTimeoutMs)||120000))
    this.bootTimeoutMs=Math.min(120000,Math.max(2000,Number(bootTimeoutMs)||30000))
    this.parentOrigin=typeof parentOrigin==='string'&&LOCAL_ORIGIN_RE.test(parentOrigin)?parentOrigin:''
    this.onChange=typeof onChange==='function'?onChange:null
  }
  status(projectId){
    const e=this.entries.get(projectId)
    if(!e)return null
    return {
      projectId:e.projectId,
      status:e.status,
      url:e.url,
      origin:e.origin,
      nonce:e.nonce,
      port:e.port,
      entry:e.entry,
      startedAt:e.startedAt,
      expiresAt:e.expiresAt,
      ...(e.framework?{framework:e.framework}:{})
    }
  }
  workDirOf(projectId){
    return this.entries.get(projectId)?.workDir||''
  }
  async start({projectId,repoDir,entry='index.html',changes=[],injectPicker=true,parentOrigin=null,signal=null}={}){
    const safeProject=validateSafeId(projectId,'项目标识')
    if(typeof repoDir!=='string'||!isAbsolute(repoDir)||!statSync(repoDir,{throwIfNoEntry:false})?.isDirectory()){
      throw Error('工程目录无效或不存在，请提供本机绝对路径。')
    }
    mkdirSync(this.root,{recursive:true,mode:0o700})
    const realRoot=realpathSync(this.root)
    const realRepo=realpathSync(repoDir)
    const realHome=realpathSync(homedir())
    if(realRepo===parse(realRepo).root||realRepo===realHome||realRepo===realRoot||realRoot.startsWith(realRepo+sep)){
      throw Error('工程目录不在允许的静态预览范围内。')
    }
    const rawEntry=entry===undefined||entry===null?'index.html':entry
    const normEntry=normalizeRelativeAssetPath(rawEntry,{requireHtml:true,label:'预览入口文件'})
    const effectiveParent=typeof parentOrigin==='string'&&LOCAL_ORIGIN_RE.test(parentOrigin)?parentOrigin:this.parentOrigin
    if(signal?.aborted)throw Error('预览启动已取消')

    this.stop(safeProject)

    const startAc=new AbortController()
    const onCallerAbort=()=>startAc.abort()
    signal?.addEventListener('abort',onCallerAbort,{once:true})
    this.pending.set(safeProject,startAc)

    const framework=detectFramework(realRepo,normEntry)
    const sandboxRoot=join(realRoot,safeProject,'visual-previews','vp-'+randomUUID().slice(0,8))
    let server=null
    let child=null
    let realWorkDir=''
    try{
      const nonce=randomBytes(16).toString('hex')
      const encodedEntry=normEntry.split('/').map(encodeURIComponent).join('/')
      const frameAncestors=effectiveParent||'http://127.0.0.1:*'
      const csp="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors "+frameAncestors
      const originInfo={expectedHost:'',origin:''}

      if(framework){
        const prepared=await prepareFrameworkPreview({
          realRepo,
          sandboxRoot,
          framework,
          changes,
          signal:startAc.signal,
          buildTimeoutMs:this.buildTimeoutMs,
          bootTimeoutMs:this.bootTimeoutMs
        })
        realWorkDir=prepared.workDir
        child=prepared.child
        if(prepared.mode==='static-dir'){
          server=createStaticPreviewServer({
            serveDir:prepared.serveDir,
            normEntry,
            encodedEntry,
            frameworkMode:true,
            injectPicker,
            nonce,
            effectiveParent,
            csp,
            getOriginInfo:()=>originInfo
          })
        }else{
          server=createFrameworkGatewayServer({
            upstreamPort:prepared.upstreamPort,
            normEntry,
            injectPicker,
            nonce,
            effectiveParent,
            csp,
            getOriginInfo:()=>originInfo
          })
        }
      }else{
        const workDir=join(sandboxRoot,'work')
        mkdirSync(workDir,{recursive:true,mode:0o700})
        realWorkDir=realpathSync(workDir)
        // Snapshot eligible static assets into an isolated copy before applying candidate changes.
        copyStaticProject(realRepo,realWorkDir)
        applyPreviewChanges(realWorkDir,changes)

        const entryFull=resolve(realWorkDir,normEntry)
        if(!entryFull.startsWith(realWorkDir+sep)||hasSymlinkAncestor(realWorkDir,entryFull)){
          throw Error('预览入口路径无效或包含符号链接：'+normEntry)
        }
        const entryStat=lstatSync(entryFull,{throwIfNoEntry:false})
        if(!entryStat||entryStat.isSymbolicLink()||!entryStat.isFile()||entryStat.nlink!==1){
          throw Error('临时副本中找不到可用的 HTML 入口文件：'+normEntry)
        }
        server=createStaticPreviewServer({
          serveDir:realWorkDir,
          normEntry,
          encodedEntry,
          frameworkMode:false,
          injectPicker,
          nonce,
          effectiveParent,
          csp,
          getOriginInfo:()=>originInfo
        })
      }

      if(startAc.signal.aborted)throw Error('预览启动已取消')

      await new Promise((resolveListen,rejectListen)=>{
        server.once('error',rejectListen)
        server.listen(0,'127.0.0.1',()=>{
          server.removeListener('error',rejectListen)
          resolveListen()
        })
      })

      if(startAc.signal.aborted)throw Error('预览启动已取消')

      const addr=server.address()
      const port=addr.port
      originInfo.expectedHost='127.0.0.1:'+port
      originInfo.origin='http://'+originInfo.expectedHost
      const url=framework?(originInfo.origin+'/'):(originInfo.origin+'/'+encodedEntry)
      const startedAt=Date.now()

      const entryObj={
        projectId:safeProject,
        status:'running',
        url,
        origin:originInfo.origin,
        nonce,
        port,
        entry:normEntry,
        startedAt,
        expiresAt:startedAt+this.timeoutMs,
        server,
        child,
        framework,
        sandboxRoot,
        workDir:realWorkDir,
        timer:null
      }
      entryObj.timer=setTimeout(()=>{this.stop(safeProject)},this.timeoutMs)
      entryObj.timer.unref()
      if(child){
        child.once('close',()=>{
          if(this.entries.get(safeProject)===entryObj)this.stop(safeProject)
        })
      }
      this.entries.set(safeProject,entryObj)
      this.onChange?.()
      return {
        url,origin:originInfo.origin,nonce,port,entry:normEntry,status:'running',projectId:safeProject,
        ...(framework?{framework}:{})
      }
    }catch(err){
      if(server){
        try{server.closeAllConnections?.();server.close()}catch{}
      }
      if(child){
        stopProcess(child)
        if(child.exitCode===null&&!child.signalCode){
          await new Promise(done=>{
            const t=setTimeout(done,600)
            t.unref()
            child.once('close',()=>{clearTimeout(t);done()})
          })
        }
      }
      try{rmSync(sandboxRoot,{recursive:true,force:true})}catch{}
      throw err
    }finally{
      signal?.removeEventListener('abort',onCallerAbort)
      if(this.pending.get(safeProject)===startAc)this.pending.delete(safeProject)
    }
  }
  stop(projectId){
    const pendingAc=this.pending.get(projectId)
    if(pendingAc){
      this.pending.delete(projectId)
      pendingAc.abort()
    }
    const entry=this.entries.get(projectId)
    if(!entry)return {status:'stopped'}
    this.entries.delete(projectId)
    clearTimeout(entry.timer)
    entry.timer=null
    entry.status='stopped'
    try{
      entry.server?.closeAllConnections?.()
      entry.server?.close()
    }catch{}
    entry.server=null
    const child=entry.child
    entry.child=null
    if(child){
      stopProcess(child)
      child.once('close',()=>{
        try{rmSync(entry.sandboxRoot,{recursive:true,force:true})}catch{}
      })
    }
    try{rmSync(entry.sandboxRoot,{recursive:true,force:true})}catch{}
    this.onChange?.()
    return {status:'stopped',projectId:entry.projectId}
  }
  stopAll(){
    for(const id of [...this.pending.keys()]){
      const ac=this.pending.get(id)
      this.pending.delete(id)
      ac?.abort()
    }
    for(const id of [...this.entries.keys()])this.stop(id)
  }
}

export function validateAssertions(assertions){
  if(assertions===undefined||assertions===null)return []
  if(!Array.isArray(assertions))throw Error('验收断言列表必须为数组。')
  if(assertions.length>50)throw Error('单次页面验收步骤不能超过 50 条。')
  const normalized=[]
  let assertCount=0
  for(let i=0;i<assertions.length;i++){
    const raw=assertions[i]
    if(!isPlainObject(raw))throw Error('第 '+(i+1)+' 条验收步骤格式无效。')
    for(const badKey of FORBIDDEN_ASSERT_KEYS){
      if(Object.hasOwn(raw,badKey)&&raw[badKey]!==undefined){
        throw Error('禁止传入自定义脚本或命令字段：'+badKey)
      }
    }
    const selector=typeof raw.selector==='string'?raw.selector.trim():''
    if(!selector||selector.length>300||/[\x00-\x1f]/.test(selector)){
      throw Error('第 '+(i+1)+' 条验收步骤缺少有效的 CSS 选择器。')
    }
    const op=typeof raw.op==='string'?raw.op.trim():''
    if(!ALL_OPS.has(op))throw Error('第 '+(i+1)+' 条验收步骤使用了不支持的操作类型：'+(op||'空'))
    const rawVal=raw.value===undefined&&op==='visible'?'true':raw.value===undefined&&op==='click'?'':raw.value
    if(typeof rawVal!=='string'||rawVal.length>2000||rawVal.includes('\0')){
      throw Error('第 '+(i+1)+' 条验收步骤的 value 必须为 2000 字符以内的字符串。')
    }
    let property=''
    if(op==='css'){
      property=typeof raw.property==='string'?raw.property.trim():''
      if(!CSS_PROP_RE.test(property))throw Error('第 '+(i+1)+' 条 CSS 断言缺少有效的 CSS 属性名：'+property)
    }else if(raw.property!==undefined&&raw.property!==''&&typeof raw.property!=='string'){
      throw Error('第 '+(i+1)+' 条验收步骤的 property 字段无效。')
    }
    if((op==='contains'||op==='press')&&!rawVal.trim()){
      throw Error('第 '+(i+1)+' 条 '+op+' 步骤的 value 不能为空。')
    }
    if(op==='count'&&!/^\d+$/.test(rawVal.trim())){
      throw Error('第 '+(i+1)+' 条 count 断言的 value 必须为非负整数：'+rawVal)
    }
    if(op==='visible'&&rawVal.trim()&&!['true','false','1','0','visible','hidden','yes','no'].includes(rawVal.trim().toLowerCase())){
      throw Error('第 '+(i+1)+' 条 visible 断言的 value 无效：'+rawVal)
    }
    if(ASSERT_OPS.has(op))assertCount++
    normalized.push(property?{selector,op,value:rawVal,property}:{selector,op,value:rawVal})
  }
  // Action-only sequences must not pass as assertions.
  if(normalized.length>0&&assertCount===0){
    throw Error('验收步骤仅包含页面交互动作（click/fill/press），缺少至少 1 条结果断言（动作不算成功断言）。')
  }
  return normalized
}

function rejectForbiddenKeys(obj){
  for(const badKey of FORBIDDEN_ASSERT_KEYS){
    if(Object.hasOwn(obj,badKey)&&obj[badKey]!==undefined){
      throw Error('禁止传入自定义脚本或命令字段：'+badKey)
    }
  }
}

export function validateVisualChecks(checks){
  const defaults={
    runtimeErrors:{enabled:false,consoleErrors:false},
    failedRequests:{enabled:false,minStatus:400,ignoreFavicon:true},
    layout:{enabled:false,maxHorizontalOverflow:2,checkBrokenImages:true,selectors:[],checkOverlap:false,viewport:null}
  }
  if(checks===undefined||checks===null)return defaults
  if(!isPlainObject(checks))throw Error('通用页面验收配置 checks 必须为对象。')
  rejectForbiddenKeys(checks)

  // Runtime errors config (pageerror + optional console.error).
  const rtRaw=checks.runtimeErrors
  let runtimeErrors=defaults.runtimeErrors
  if(rtRaw!==undefined&&rtRaw!==null){
    if(typeof rtRaw==='boolean'){
      runtimeErrors={enabled:rtRaw,consoleErrors:rtRaw}
    }else if(isPlainObject(rtRaw)){
      rejectForbiddenKeys(rtRaw)
      if(rtRaw.enabled!==undefined&&typeof rtRaw.enabled!=='boolean')throw Error('运行错误配置 runtimeErrors.enabled 必须为布尔值。')
      if(rtRaw.consoleErrors!==undefined&&typeof rtRaw.consoleErrors!=='boolean')throw Error('运行错误配置 runtimeErrors.consoleErrors 必须为布尔值。')
      const enabled=rtRaw.enabled!==false
      runtimeErrors={enabled,consoleErrors:enabled&&rtRaw.consoleErrors!==false}
    }else{
      throw Error('运行错误配置 runtimeErrors 必须为布尔值或对象。')
    }
  }

  // Failed requests config (requestfailed + HTTP error responses).
  const reqRaw=checks.failedRequests
  let failedRequests=defaults.failedRequests
  if(reqRaw!==undefined&&reqRaw!==null){
    if(typeof reqRaw==='boolean'){
      failedRequests={enabled:reqRaw,minStatus:400,ignoreFavicon:true}
    }else if(isPlainObject(reqRaw)){
      rejectForbiddenKeys(reqRaw)
      if(reqRaw.enabled!==undefined&&typeof reqRaw.enabled!=='boolean')throw Error('失败请求配置 failedRequests.enabled 必须为布尔值。')
      if(reqRaw.ignoreFavicon!==undefined&&typeof reqRaw.ignoreFavicon!=='boolean')throw Error('失败请求配置 failedRequests.ignoreFavicon 必须为布尔值。')
      let minStatus=400
      if(reqRaw.minStatus!==undefined){
        if(!Number.isInteger(reqRaw.minStatus)||reqRaw.minStatus<400||reqRaw.minStatus>599){
          throw Error('失败请求状态码阈值 minStatus 必须为 400 至 599 的整数。')
        }
        minStatus=reqRaw.minStatus
      }
      failedRequests={enabled:reqRaw.enabled!==false,minStatus,ignoreFavicon:reqRaw.ignoreFavicon!==false}
    }else{
      throw Error('失败请求配置 failedRequests 必须为布尔值或对象。')
    }
  }

  // Layout regression config (horizontal overflow, broken images, viewport bounds, overlap).
  const layRaw=checks.layout
  let layout=defaults.layout
  if(layRaw!==undefined&&layRaw!==null){
    if(typeof layRaw==='boolean'){
      layout={enabled:layRaw,maxHorizontalOverflow:2,checkBrokenImages:true,selectors:[],checkOverlap:false,viewport:null}
    }else if(isPlainObject(layRaw)){
      rejectForbiddenKeys(layRaw)
      if(layRaw.enabled!==undefined&&typeof layRaw.enabled!=='boolean')throw Error('布局检查配置 layout.enabled 必须为布尔值。')
      if(layRaw.checkBrokenImages!==undefined&&typeof layRaw.checkBrokenImages!=='boolean')throw Error('布局检查配置 layout.checkBrokenImages 必须为布尔值。')
      if(layRaw.checkOverlap!==undefined&&typeof layRaw.checkOverlap!=='boolean')throw Error('布局检查配置 layout.checkOverlap 必须为布尔值。')
      let maxHorizontalOverflow=2
      if(layRaw.maxHorizontalOverflow!==undefined){
        if(typeof layRaw.maxHorizontalOverflow!=='number'||!Number.isFinite(layRaw.maxHorizontalOverflow)||layRaw.maxHorizontalOverflow<0||layRaw.maxHorizontalOverflow>200){
          throw Error('布局横向溢出容差 maxHorizontalOverflow 必须为 0 至 200 的数字。')
        }
        maxHorizontalOverflow=layRaw.maxHorizontalOverflow
      }
      const selectors=[]
      if(layRaw.selectors!==undefined){
        if(!Array.isArray(layRaw.selectors)||layRaw.selectors.length>10){
          throw Error('布局检查 selectors 须为最多 10 个有效 CSS 选择器。')
        }
        for(const s of layRaw.selectors){
          const clean=typeof s==='string'?s.trim():''
          if(!clean||clean.length>300||/[\x00-\x1f]/.test(clean)){
            throw Error('布局检查 selectors 包含无效 CSS 选择器。')
          }
          selectors.push(clean)
        }
      }
      let viewport=null
      if(layRaw.viewport!==undefined&&layRaw.viewport!==null){
        if(!isPlainObject(layRaw.viewport)){
          throw Error('布局视口 viewport 必须为对象。')
        }
        rejectForbiddenKeys(layRaw.viewport)
        const w=layRaw.viewport.width,h=layRaw.viewport.height
        if(!Number.isInteger(w)||w<320||w>3840||!Number.isInteger(h)||h<240||h>2160){
          throw Error('布局视口 viewport 须包含有效的 width（320-3840）与 height（240-2160）。')
        }
        viewport={width:w,height:h}
      }
      layout={
        enabled:layRaw.enabled!==false,
        maxHorizontalOverflow,
        checkBrokenImages:layRaw.checkBrokenImages!==false,
        selectors,
        checkOverlap:Boolean(layRaw.checkOverlap),
        viewport
      }
    }else{
      throw Error('布局检查配置 layout 必须为布尔值或对象。')
    }
  }

  return {runtimeErrors,failedRequests,layout}
}

export function buildVisualEgoScript({url,assertions=[],checks=null,taskName='agenthub-visual',shots={}}={}){
  if(typeof url!=='string'||!LOCAL_PREVIEW_URL_RE.test(url)){
    throw Error('自动页面验收仅允许访问本机 127.0.0.1 预览地址。')
  }
  const normAssertions=validateAssertions(assertions)
  const normChecks=validateVisualChecks(checks)
  const safeName=String(taskName||'agenthub-visual').replace(/[^a-z0-9._-]/gi,'-').slice(0,48)||'agenthub-visual'
  const cleanShots={}
  if(shots&&typeof shots==='object'){
    if(shots.page!==undefined){
      if(typeof shots.page!=='string'||!/\.png$/i.test(shots.page)||/[\x00-\x1f\r\n]/.test(shots.page)){
        throw Error('验收截图输出路径无效。')
      }
      cleanShots.page=shots.page
    }
  }
  const cfg=JSON.stringify({url,assertions:normAssertions,checks:normChecks,shots:cleanShots})
  // Controlled Ego script: parameters are serialized as JSON data only, never interpolated as code, and task.finish runs in a separate invocation.
  return `const cfg=${cfg};
${buildEgoSpaceOpenScript(safeName)}
const taskId=[task&&task.spaceId,task&&task.id,task&&task.taskId].map(v=>typeof v==='boolean'?NaN:Number(v)).find(n=>Number.isSafeInteger(n)&&n>0)||0;
if(taskId>0)console.log(${JSON.stringify(EGO_TASK_MARK)}+taskId);
const result={taskId,spaceId:taskId,ok:false,preset:'visual',title:'',textLength:0,observed:{steps:[]},checks:[],error:''};
const pageErrors=[];
const consoleErrors=[];
const failedRequests=[];
const isFaviconUrl=u=>{
  try{return new URL(String(u||'')).pathname.toLowerCase()==='/favicon.ico';}
  catch{return /\\/favicon\\.ico(?:[?#]|$)/i.test(String(u||''));}
};
try{
  const p=task.page('p1');
  const runtime=cfg.checks.runtimeErrors.enabled;
  const network=cfg.checks.failedRequests.enabled;
  const monitor=runtime||network;
  const collectCdp=monitor&&typeof p.cdp==='function'&&typeof p.events==='function';
  if(collectCdp){
    // The page belongs to this check. Clear pre-navigation events before measuring it.
    if(runtime){
      if(cfg.checks.runtimeErrors.consoleErrors)await p.cdp('egoAutomated.disable');
      await p.cdp('Runtime.enable');
    }
    if(network)await p.cdp('Network.enable');
    await p.events();
  }else if(monitor&&typeof p.on!=='function'){
    throw Error('当前 Ego 无法核实所选的运行错误或网络请求检查。');
  }
  if(!collectCdp&&typeof p.on==='function'){
    try{
      p.on('pageerror',err=>{
        if(pageErrors.length<20)pageErrors.push(String(err?.message||err).slice(0,300));
      });
    }catch(err){if(runtime)throw err}
    if(cfg.checks?.runtimeErrors?.enabled&&cfg.checks?.runtimeErrors?.consoleErrors){
      p.on('console',msg=>{
        const t=typeof msg?.type==='function'?msg.type():msg?.type;
        if(String(t||'').toLowerCase()==='error'&&consoleErrors.length<20){
          const txt=typeof msg?.text==='function'?msg.text():String(msg?.text??msg??'');
          if(txt)consoleErrors.push(String(txt).slice(0,300));
        }
      });
    }
    if(cfg.checks?.failedRequests?.enabled){
      const minStatus=Number(cfg.checks.failedRequests.minStatus)||400;
      const ignoreFav=cfg.checks.failedRequests.ignoreFavicon!==false;
      p.on('requestfailed',req=>{
        if(failedRequests.length>=20)return;
        const u=typeof req?.url==='function'?req.url():String(req?.url||'');
        if(ignoreFav&&isFaviconUrl(u))return;
        const method=typeof req?.method==='function'?req.method():String(req?.method||'GET');
        const failure=typeof req?.failure==='function'?req.failure():req?.failure;
        const reason=failure?.errorText||String(failure||'requestfailed');
        failedRequests.push({url:String(u).slice(0,300),method:String(method),status:0,reason:String(reason).slice(0,200)});
      });
      p.on('response',res=>{
        if(failedRequests.length>=20)return;
        const status=typeof res?.status==='function'?Number(res.status()):Number(res?.status||0);
        if(!Number.isFinite(status)||status<minStatus)return;
        const u=typeof res?.url==='function'?res.url():String(res?.url||'');
        if(ignoreFav&&isFaviconUrl(u))return;
        const reqObj=typeof res?.request==='function'?res.request():res?.request;
        const method=typeof reqObj?.method==='function'?reqObj.method():String(reqObj?.method||'GET');
        failedRequests.push({url:String(u).slice(0,300),method:String(method),status,reason:'HTTP '+status});
      });
    }
  }
  const viewport=cfg.checks.layout.enabled&&cfg.checks.layout.viewport;
  if(viewport){
    if(typeof p.setViewportSize==='function')await p.setViewportSize(viewport);
    else if(typeof p.cdp==='function')await p.cdp('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
    else throw Error('当前 Ego 不支持指定验收视口。');
  }
  await p.goto(cfg.url);
  await p.waitForSelector('body',{timeout:8000});
  const baseSnap=await p.evaluate(async()=>{
    await new Promise(r=>setTimeout(r,250));
    const text=(document.body?.innerText||'').replace(/\\s+/g,' ').trim();
    return {title:document.title||'',textLength:text.length,hasHeading:Boolean(document.querySelector('h1,h2,[role=heading]'))};
  },null);
  result.title=baseSnap.title||'';
  result.textLength=Number(baseSnap.textLength||0);
  result.observed={title:result.title,textLength:result.textLength,hasHeading:Boolean(baseSnap.hasHeading),steps:[]};

  const waitSettle=()=>p.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,60))));
    return true;
  },null);

  let actionFailed=false;
  if(!cfg.assertions.length){
    const nonEmpty=result.textLength>0;
    result.checks.push({kind:'assert',op:'visible',selector:'body',label:'页面加载完成且正文非空（'+result.textLength+' 字符）',ok:nonEmpty});
    result.observed.steps.push({op:'body',ok:nonEmpty,textLength:result.textLength});
    if(!nonEmpty)result.error='页面渲染为空，未检测到可见正文内容。';
  }else{
    for(let i=0;i<cfg.assertions.length;i++){
      const step=cfg.assertions[i];
      if(step.op==='click'||step.op==='fill'||step.op==='press'){
        try{
          await p.waitForSelector(step.selector,{timeout:5000});
          if(step.op==='click'){
            await p.click(step.selector);
            await waitSettle();
            result.checks.push({kind:'action',op:'click',selector:step.selector,label:'动作：点击 '+step.selector,ok:true});
            result.observed.steps.push({op:'click',selector:step.selector,ok:true});
          }else if(step.op==='fill'){
            const meta=await p.evaluate((arg)=>{
              const el=document.querySelector(arg.selector);
              if(!el)return {found:false};
              return {found:true,tag:(el.tagName||'').toLowerCase(),contentEditable:Boolean(el.isContentEditable)};
            },{selector:step.selector});
            if(!meta?.found)throw new Error('未找到可输入元素：'+step.selector);
            if(typeof p.fill==='function'&&(meta.tag==='input'||meta.tag==='textarea'||meta.contentEditable)){
              await p.fill(step.selector,step.value);
            }else{
              const filled=await p.evaluate((arg)=>{
                const el=document.querySelector(arg.selector);
                if(!el)return {ok:false,reason:'未找到可输入元素：'+arg.selector};
                el.focus?.();
                const tag=(el.tagName||'').toLowerCase();
                if(tag==='input'||tag==='textarea'||tag==='select'){
                  const proto=tag==='input'?HTMLInputElement.prototype:tag==='textarea'?HTMLTextAreaElement.prototype:HTMLSelectElement.prototype;
                  const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
                  if(setter)setter.call(el,arg.value);
                  else el.value=arg.value;
                  el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
                  el.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
                  return {ok:true};
                }
                if(el.isContentEditable){
                  el.textContent=arg.value;
                  el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
                  return {ok:true};
                }
                return {ok:false,reason:'目标元素不支持文本输入（'+tag+'）：'+arg.selector};
              },{selector:step.selector,value:step.value});
              if(!filled?.ok)throw new Error(filled?.reason||('无法向元素输入：'+step.selector));
            }
            await waitSettle();
            result.checks.push({kind:'action',op:'fill',selector:step.selector,label:'动作：在 '+step.selector+' 输入文本',ok:true});
            result.observed.steps.push({op:'fill',selector:step.selector,value:step.value,ok:true});
          }else{
            const focused=await p.evaluate((arg)=>{
              const el=document.querySelector(arg.selector);
              if(!el)return {ok:false};
              el.focus?.();
              return {ok:true};
            },{selector:step.selector});
            if(!focused?.ok)throw new Error('未找到可按键元素：'+step.selector);
            if(typeof p.press==='function'){
              await p.press(step.selector,step.value);
            }else if(p.keyboard&&typeof p.keyboard.press==='function'){
              await p.keyboard.press(step.value);
            }else{
              await p.evaluate((arg)=>{
                const el=document.querySelector(arg.selector);
                if(!el)return;
                el.focus?.();
                const init={key:arg.value,code:arg.value==='Enter'?'Enter':arg.value,bubbles:true,cancelable:true,composed:true};
                const okDown=el.dispatchEvent(new KeyboardEvent('keydown',init));
                if(arg.value==='Enter'||arg.value.length===1)el.dispatchEvent(new KeyboardEvent('keypress',init));
                el.dispatchEvent(new KeyboardEvent('keyup',init));
                if(arg.value==='Enter'&&okDown&&el.form&&typeof el.form.requestSubmit==='function')el.form.requestSubmit();
              },{selector:step.selector,value:step.value});
            }
            await waitSettle();
            result.checks.push({kind:'action',op:'press',selector:step.selector,label:'动作：在 '+step.selector+' 按下 '+step.value,ok:true});
            result.observed.steps.push({op:'press',selector:step.selector,value:step.value,ok:true});
          }
        }catch(actErr){
          const msg='动作 '+step.op+' 执行失败（'+step.selector+'）：'+(actErr?.message||String(actErr));
          result.checks.push({kind:'action',op:step.op,selector:step.selector,label:msg,ok:false});
          result.observed.steps.push({op:step.op,selector:step.selector,ok:false,error:actErr?.message||String(actErr)});
          result.error=msg;
          actionFailed=true;
          break;
        }
        continue;
      }

      const evalRes=await p.evaluate(async(arg)=>{
        const deadline=Date.now()+2000;
        const norm=s=>String(s??'').replace(/\\s+/g,' ').trim();
        const toKebab=name=>name.startsWith('--')?name:name.replace(/[A-Z]/g,m=>'-'+m.toLowerCase());
        const readElText=el=>{
          const tag=(el.tagName||'').toLowerCase();
          if((tag==='input'&&!['checkbox','radio'].includes((el.type||'').toLowerCase()))||tag==='textarea'){
            return String(el.value??'');
          }
          return String(el.innerText!=null?el.innerText:el.textContent||'');
        };
        const matchCss=(prop,actual,expected)=>{
          const a=String(actual||'').trim(),e=String(expected||'').trim();
          if(a===e||a.toLowerCase()===e.toLowerCase())return true;
          const pxRe=/^-?\\d+(?:\\.\\d+)?px$/i;
          if(pxRe.test(a)&&pxRe.test(e))return Math.abs(parseFloat(a)-parseFloat(e))<=0.2;
          if(/(?:^|-)color$|^fill$|^stroke$/i.test(prop)||/^(?:#|rgb|hsl)/i.test(e)){
            const probe=document.createElement('span');
            probe.style.display='none';
            probe.style.color=e;
            if(probe.style.color){
              document.documentElement.appendChild(probe);
              const normColor=(getComputedStyle(probe).color||'').trim();
              probe.remove();
              if(normColor&&(a===normColor||a.toLowerCase()===normColor.toLowerCase()))return true;
            }
          }
          if(prop==='font-weight'){
            const map={normal:'400',bold:'700'};
            if((map[e.toLowerCase()]||e)===a)return true;
          }
          return false;
        };
        let last=null;
        while(true){
          if(arg.op==='count'){
            const expected=Number(arg.value.trim());
            const actual=document.querySelectorAll(arg.selector).length;
            last={ok:actual===expected,found:actual>0,actual,expected};
          }else if(arg.op==='visible'){
            const expectVisible=!['false','0','no','hidden'].includes(String(arg.value??'true').trim().toLowerCase());
            const el=document.querySelector(arg.selector);
            let visible=false,meta={found:false,visible:false};
            if(el&&el.isConnected){
              const cs=getComputedStyle(el);
              const rect=el.getBoundingClientRect();
              const rects=el.getClientRects();
              const op=parseFloat(cs.opacity);
              visible=cs.display!=='none'&&cs.visibility!=='hidden'&&cs.visibility!=='collapse'&&(Number.isNaN(op)||op>0)&&rects.length>0&&rect.width>0&&rect.height>0;
              meta={found:true,visible,display:cs.display,visibility:cs.visibility,opacity:cs.opacity,width:Math.round(rect.width*10)/10,height:Math.round(rect.height*10)/10};
            }
            last={ok:visible===expectVisible,expectedVisible:expectVisible,...meta};
          }else{
            const el=document.querySelector(arg.selector);
            if(!el){
              last={ok:false,found:false,actual:null,expected:arg.value};
            }else if(arg.op==='text'){
              const rawActual=readElText(el);
              const actual=norm(rawActual),expected=norm(arg.value);
              last={ok:actual===expected,found:true,actual,expected};
            }else if(arg.op==='contains'){
              const rawActual=readElText(el);
              const actual=norm(rawActual),expected=norm(arg.value);
              last={ok:rawActual.includes(arg.value)||actual.includes(expected),found:true,actual,expected:arg.value};
            }else if(arg.op==='placeholder'){
              const actual=String(typeof el.placeholder==='string'&&el.placeholder?el.placeholder:(el.getAttribute('placeholder')||''));
              last={ok:actual===arg.value,found:true,actual,expected:arg.value};
            }else if(arg.op==='css'){
              const prop=toKebab(arg.property);
              const actual=(getComputedStyle(el).getPropertyValue(prop)||'').trim();
              last={ok:matchCss(prop,actual,arg.value),found:true,property:prop,actual,expected:arg.value};
            }
          }
          if(last?.ok||Date.now()>=deadline)return last;
          await new Promise(r=>setTimeout(r,60));
        }
      },step);

      let label='';
      if(step.op==='text'){
        label=evalRes.ok
          ?'文本断言通过：'+step.selector+' 等于 "'+evalRes.expected+'"'
          :(evalRes.found?'元素 '+step.selector+' 文本不匹配：期望 "'+evalRes.expected+'"，实测 "'+evalRes.actual+'"':'未找到元素 '+step.selector+'（期望文本 "'+step.value+'"）');
      }else if(step.op==='contains'){
        label=evalRes.ok
          ?'包含断言通过：'+step.selector+' 包含 "'+step.value+'"'
          :(evalRes.found?'元素 '+step.selector+' 未包含期望文本 "'+step.value+'"，实测 "'+evalRes.actual+'"':'未找到元素 '+step.selector+'（期望包含 "'+step.value+'"）');
      }else if(step.op==='placeholder'){
        label=evalRes.ok
          ?'占位符断言通过：'+step.selector+' 为 "'+step.value+'"'
          :(evalRes.found?'元素 '+step.selector+' placeholder 不匹配：期望 "'+step.value+'"，实测 "'+evalRes.actual+'"':'未找到元素 '+step.selector+'（期望 placeholder "'+step.value+'"）');
      }else if(step.op==='visible'){
        const expText=evalRes.expectedVisible?'可见':'隐藏';
        const actText=evalRes.visible?'可见':'不可见';
        label=evalRes.ok
          ?'可见性断言通过：'+step.selector+' 为'+expText
          :'元素 '+step.selector+' 可见性不匹配：期望'+expText+'，实测'+actText+(evalRes.found?'（display='+evalRes.display+', width='+evalRes.width+', height='+evalRes.height+'）':'（未找到元素）');
      }else if(step.op==='css'){
        label=evalRes.ok
          ?'样式断言通过：'+step.selector+' '+step.property+' 匹配 "'+step.value+'"（实测 "'+evalRes.actual+'"）'
          :(evalRes.found?'元素 '+step.selector+' 样式 '+step.property+' 不匹配：期望 "'+step.value+'"，实测 "'+evalRes.actual+'"':'未找到元素 '+step.selector+'（期望样式 '+step.property+'="'+step.value+'"）');
      }else if(step.op==='count'){
        label=evalRes.ok
          ?'数量断言通过：'+step.selector+' 共 '+evalRes.actual+' 个'
          :'元素 '+step.selector+' 数量不匹配：期望 '+evalRes.expected+' 个，实测 '+evalRes.actual+' 个';
      }
      result.checks.push({kind:'assert',op:step.op,selector:step.selector,label,ok:Boolean(evalRes?.ok)});
      result.observed.steps.push({op:step.op,selector:step.selector,...(step.property?{property:step.property}:{}),...evalRes});
    }
  }

  if(collectCdp){
    const events=await p.events();
    if(!Array.isArray(events))throw Error('Ego 事件格式异常，无法核实严格验收。');
    const requests=new Map();
    const safePath=value=>{
      try{return new URL(value).pathname.slice(0,240)}catch{return '(unknown)'}
    };
    let hasContext=false,hasNetwork=false;
    for(const {method,params:v={}} of events){
      if(runtime&&method==='Runtime.executionContextCreated')hasContext=true;
      if(runtime&&method==='Runtime.exceptionThrown'&&pageErrors.length<20){
        const d=v.exceptionDetails||{};
        pageErrors.push(String(d.exception?.description||d.text||'Uncaught').split('\\n')[0].slice(0,300));
      }
      if(runtime&&cfg.checks.runtimeErrors.consoleErrors&&method==='Runtime.consoleAPICalled'&&v.type==='error'&&consoleErrors.length<20){
        const message=(v.args||[]).map(a=>a?.value??a?.description??'').join(' ');
        consoleErrors.push(message.slice(0,300)||'console.error');
      }
      if(!network)continue;
      if(method==='Network.requestWillBeSent'){
        if(v.type==='Document'&&v.request?.url===cfg.url)hasNetwork=true;
        requests.set(v.requestId,{url:safePath(v.request?.url),method:String(v.request?.method||'GET')});
      }
      if(method==='Network.responseReceived'||method==='Network.loadingFailed'){
        const response=v.response;
        if(v.type==='Document'&&response?.url===cfg.url)hasNetwork=true;
        const status=Number(response?.status)||0;
        if(method==='Network.responseReceived'&&status<cfg.checks.failedRequests.minStatus)continue;
        const r=requests.get(v.requestId)||{url:safePath(response?.url),method:'GET'};
        if(cfg.checks.failedRequests.ignoreFavicon&&r.url==='/favicon.ico')continue;
        if(failedRequests.length<20)failedRequests.push({...r,status,reason:status?'HTTP '+status:String(v.errorText||'requestfailed').slice(0,200)});
      }
    }
    if((runtime&&!hasContext)||(network&&!hasNetwork))throw Error('未收到当前页面的完整事件，无法核实严格验收。');
  }
  if(pageErrors.length)result.observed.pageErrors=pageErrors.slice(0,5);

  // Evaluate opt-in generic verification guards (runtime errors, failed requests, layout regressions).
  if(cfg.checks?.runtimeErrors?.enabled){
    const runtimeErrors=[
      ...pageErrors.map(e=>'pageerror: '+e),
      ...(cfg.checks.runtimeErrors.consoleErrors?consoleErrors.map(e=>'console.error: '+e):[])
    ].slice(0,20);
    result.observed.runtimeErrors=runtimeErrors;
    if(consoleErrors.length)result.observed.consoleErrors=consoleErrors.slice(0,10);
    const rtOk=runtimeErrors.length===0;
    result.checks.push({
      kind:'assert',op:'runtime-errors',selector:'window',
      label:rtOk?'无页面运行错误':'捕获到 '+runtimeErrors.length+' 条运行错误：'+runtimeErrors.slice(0,3).join('；'),
      ok:rtOk
    });
  }

  if(cfg.checks?.failedRequests?.enabled){
    const reqList=failedRequests.slice(0,20);
    result.observed.failedRequests=reqList;
    const reqOk=reqList.length===0;
    const reqDesc=reqList.slice(0,3).map(r=>(r.method||'GET')+' '+r.url+' ('+(r.status?'HTTP '+r.status:r.reason)+')').join('；');
    result.checks.push({
      kind:'assert',op:'failed-requests',selector:'network',
      label:reqOk?'无失败网络请求':'捕获到 '+reqList.length+' 条失败请求：'+reqDesc,
      ok:reqOk
    });
  }

  if(cfg.checks?.layout?.enabled){
    const layoutMetrics=await p.evaluate((lcfg)=>{
      const innerWidth=Number(window.innerWidth||document.documentElement?.clientWidth||0);
      const innerHeight=Number(window.innerHeight||document.documentElement?.clientHeight||0);
      const scrollWidth=Math.max(Number(document.documentElement?.scrollWidth||0),Number(document.body?.scrollWidth||0));
      const scrollHeight=Math.max(Number(document.documentElement?.scrollHeight||0),Number(document.body?.scrollHeight||0));
      const horizontalOverflow=innerWidth>0?Math.max(0,Math.round((scrollWidth-innerWidth)*10)/10):0;
      const tol=Number(lcfg.maxHorizontalOverflow||0);
      const issues=[];
      if(lcfg.viewport&&(innerWidth!==lcfg.viewport.width||innerHeight!==lcfg.viewport.height)){
        issues.push('实际视口与指定验收尺寸不一致');
      }
      if(horizontalOverflow>tol){
        issues.push('页面横向溢出 '+horizontalOverflow+'px（容差 '+tol+'px）');
      }
      const brokenImages=[];
      if(lcfg.checkBrokenImages!==false){
        const imgs=Array.from(document.querySelectorAll('img'));
        for(const img of imgs){
          if(brokenImages.length>=5)break;
          const cs=getComputedStyle(img);
          const op=parseFloat(cs.opacity);
          if(cs.display==='none'||cs.visibility==='hidden'||cs.visibility==='collapse'||(!Number.isNaN(op)&&op<=0))continue;
          if(img.complete&&Number(img.naturalWidth)===0){
            brokenImages.push(String(img.getAttribute?.('src')||img.src||'(unnamed)').slice(0,200));
          }
        }
        if(brokenImages.length){
          issues.push('存在 '+brokenImages.length+' 张加载失败图片（'+brokenImages.join(', ')+'）');
        }
      }
      const selectorIssues=[];
      const rects=[];
      for(const sel of (lcfg.selectors||[])){
        const el=document.querySelector(sel);
        if(!el||!el.isConnected){
          selectorIssues.push({selector:sel,reason:'未找到元素'});
          issues.push('元素 '+sel+' 未找到');
          continue;
        }
        const cs=getComputedStyle(el);
        const rect=el.getBoundingClientRect();
        const op=parseFloat(cs.opacity);
        if(cs.display==='none'||cs.visibility==='hidden'||cs.visibility==='collapse'||(!Number.isNaN(op)&&op<=0)||rect.width<=0||rect.height<=0){
          selectorIssues.push({selector:sel,reason:'不可见或尺寸为 0'});
          issues.push('元素 '+sel+' 不可见或尺寸异常');
          continue;
        }
        rects.push({sel,el,rect});
        if(innerWidth>0&&(rect.left<-tol||rect.right>innerWidth+tol)){
          selectorIssues.push({selector:sel,reason:'超出视口水平边界',left:Math.round(rect.left),right:Math.round(rect.right),innerWidth});
          issues.push('元素 '+sel+' 超出视口水平边界');
        }
      }
      const overlaps=[];
      if(lcfg.checkOverlap&&rects.length>=2){
        for(let i=0;i<rects.length;i++){
          for(let j=i+1;j<rects.length;j++){
            if(overlaps.length>=5)break;
            const a=rects[i],b=rects[j];
            if((a.el.contains&&a.el.contains(b.el))||(b.el.contains&&b.el.contains(a.el)))continue;
            const ox=Math.min(a.rect.right,b.rect.right)-Math.max(a.rect.left,b.rect.left);
            const oy=Math.min(a.rect.bottom,b.rect.bottom)-Math.max(a.rect.top,b.rect.top);
            if(ox>2&&oy>2){
              overlaps.push({a:a.sel,b:b.sel,width:Math.round(ox),height:Math.round(oy)});
              issues.push('元素 '+a.sel+' 与 '+b.sel+' 发生重叠');
            }
          }
        }
      }
      return {innerWidth,innerHeight,scrollWidth,scrollHeight,horizontalOverflow,brokenImages,selectorIssues,overlaps,issues};
    },cfg.checks.layout);
    result.observed.layout=layoutMetrics;
    const layoutOk=Array.isArray(layoutMetrics?.issues)&&layoutMetrics.issues.length===0;
    result.checks.push({
      kind:'assert',op:'layout',selector:'document',
      label:layoutOk?'布局回归检查通过':'检测到布局回归：'+(layoutMetrics?.issues||[]).slice(0,4).join('；'),
      ok:layoutOk
    });
  }

  const assertChecks=result.checks.filter(c=>c.kind==='assert');
  const actionChecks=result.checks.filter(c=>c.kind==='action');
  const failedAsserts=assertChecks.filter(c=>!c.ok);
  if(!actionFailed&&assertChecks.length===0){
    result.error='验收未包含有效结果断言（动作不算成功断言）。';
  }else if(!actionFailed&&failedAsserts.length){
    if(!result.error||cfg.assertions.length>0||failedAsserts.some(c=>c.op!=='visible'||c.selector!=='body')){
      result.error=failedAsserts.map(c=>c.label).join('；');
    }
  }
  result.ok=!actionFailed&&assertChecks.length>0&&failedAsserts.length===0&&actionChecks.every(c=>c.ok);
  if(cfg.shots?.page){
    await p.screenshot({path:cfg.shots.page});
  }
}catch(err){
  result.ok=false;
  result.error=err?.message||String(err);
  if(pageErrors.length)result.observed.pageErrors=pageErrors.slice(0,5);
  if(cfg.checks?.runtimeErrors?.enabled){
    result.observed.runtimeErrors=[
      ...pageErrors.map(e=>'pageerror: '+e),
      ...(cfg.checks.runtimeErrors.consoleErrors?consoleErrors.map(e=>'console.error: '+e):[])
    ].slice(0,20);
  }
  if(cfg.checks?.failedRequests?.enabled&&failedRequests.length){
    result.observed.failedRequests=failedRequests.slice(0,20);
  }
  try{
    if(cfg.shots?.page){
      const p=task.page('p1');
      await p.screenshot({path:cfg.shots.page});
    }
  }catch{}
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
      child=spawn(spec.file,spec.args,{env:buildCleanEnv(),shell:false,detached:!windows,windowsHide:true,windowsVerbatimArguments:spec.windowsVerbatimArguments,stdio:['pipe','pipe','pipe']})
    }catch(err){
      return resolveRun({code:-1,durationMs:Date.now()-start,cancelled:false,timedOut:false,stdout:'',stderr:'启动 ego-browser 失败：'+(err.code?err.code+' ':'')+err.message})
    }
    let stdout='',stderr='',timedOut=false,cancelled=false,done=false
    let cancelForceSettle=()=>{}
    const MAX_BUF=262144
    const finish=code=>{
      if(done)return
      done=true
      clearTimeout(timer)
      cancelForceSettle()
      signal?.removeEventListener('abort',onAbort)
      resolveRun({code:code??-1,durationMs:Date.now()-start,cancelled,timedOut,stdout,stderr})
    }
    const onAbort=()=>{cancelled=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})}
    const timer=setTimeout(()=>{timedOut=true;stopProcess(child);cancelForceSettle=scheduleForceSettle(child,()=>finish(-1),{graceMs:4000})},Math.min(120000,Math.max(2000,timeoutMs)))
    signal?.addEventListener('abort',onAbort,{once:true})
    child.stdin.on('error',()=>{})
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data',b=>{stdout=appendBounded(stdout,b,MAX_BUF)})
    child.stderr.on('data',b=>{stderr=appendBounded(stderr,b,MAX_BUF)})
    child.on('error',err=>{stderr=appendBounded(stderr,'\n'+(err.code?err.code+' ':'')+err.message,MAX_BUF);finish(-1)})
    child.on('close',code=>finish(code??-1))
    try{child.stdin.end(script)}catch{}
  })
}

function validPngFile(file){
  try{
    const st=lstatSync(file)
    if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1||st.size<32||st.size>16*1024*1024)return false
    return readFileSync(file).subarray(0,8).toString('hex')===PNG_MAGIC
  }catch{return false}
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
  const rawLines=[],nonMarkerLines=[],primaryLines=[]
  for(const s of streams){
    if(typeof s!=='string'||!s)continue
    for(const line of s.split(/\r\n|\r|\n/)){
      const trimmed=line.trim()
      if(!trimmed)continue
      rawLines.push(trimmed)
      if(trimmed.startsWith(EGO_TASK_MARK)||trimmed.startsWith(EGO_RESULT_MARK))continue
      nonMarkerLines.push(trimmed)
      if(!/^at\s+/.test(trimmed))primaryLines.push(trimmed)
    }
  }
  const chosen=primaryLines.length?primaryLines:nonMarkerLines.length?nonMarkerLines:(includeMarkerFallback?rawLines:[])
  const text=chosen.join(' | ')
  const clipped=text.length>300?text.slice(-300):text
  if(!includeMarkerFallback)return clipped
  const hasBadExit=typeof execRes?.code==='number'&&execRes.code!==0
  if(clipped&&hasBadExit)return 'exitCode='+execRes.code+'；'+clipped
  if(clipped)return clipped
  if(hasBadExit)return '无输出，exitCode='+execRes.code
  return '无输出'
}

function failResult({entry,start,error,summary,url='',checks=[],shots=[],observed={}}){
  const durationMs=Date.now()-start
  return {
    ok:false,
    entry,
    durationMs,
    summary:summary||('Ego 自动页面验收未通过（Web）：'+error),
    results:[{
      target:'web',
      ok:false,
      url,
      durationMs,
      checks,
      shots,
      screenshots:shots,
      observed,
      error
    }]
  }
}

function evaluateHostVisualGuards(parsed,normChecks){
  const issues=[]
  const obs=isPlainObject(parsed?.observed)?parsed.observed:{}
  if(normChecks.runtimeErrors.enabled){
    if(!Array.isArray(obs.runtimeErrors))issues.push('缺少运行错误检查结果')
    const rtList=Array.isArray(obs.runtimeErrors)
      ?obs.runtimeErrors
      :[...(Array.isArray(obs.pageErrors)?obs.pageErrors:[]),...(normChecks.runtimeErrors.consoleErrors&&Array.isArray(obs.consoleErrors)?obs.consoleErrors:[])]
    if(rtList.length>0){
      issues.push('捕获到 '+rtList.length+' 条运行错误：'+rtList.slice(0,3).map(String).join('；'))
    }
  }
  if(normChecks.failedRequests.enabled){
    if(!Array.isArray(obs.failedRequests))issues.push('缺少网络请求检查结果')
    if(Array.isArray(obs.failedRequests)&&obs.failedRequests.length>0){
      const desc=obs.failedRequests.slice(0,3).map(r=>typeof r==='string'?r:(String(r?.method||'GET')+' '+String(r?.url||'')+' ('+(r?.status?'HTTP '+r.status:String(r?.reason||'failed'))+')')).join('；')
      issues.push('捕获到 '+obs.failedRequests.length+' 条失败请求：'+desc)
    }
  }
  if(normChecks.layout.enabled&&!isPlainObject(obs.layout))issues.push('缺少布局检查结果')
  if(normChecks.layout.enabled&&isPlainObject(obs.layout)){
    const lay=obs.layout
    const layIssues=[]
    if(typeof lay.horizontalOverflow==='number'&&lay.horizontalOverflow>normChecks.layout.maxHorizontalOverflow){
      layIssues.push('页面横向溢出 '+lay.horizontalOverflow+'px')
    }
    if(normChecks.layout.checkBrokenImages&&Array.isArray(lay.brokenImages)&&lay.brokenImages.length>0){
      layIssues.push('存在 '+lay.brokenImages.length+' 张加载失败图片')
    }
    if(Array.isArray(lay.selectorIssues)&&lay.selectorIssues.length>0){
      layIssues.push('关键元素尺寸或边界异常')
    }
    if(normChecks.layout.checkOverlap&&Array.isArray(lay.overlaps)&&lay.overlaps.length>0){
      layIssues.push('关键元素发生重叠')
    }
    if(!layIssues.length&&Array.isArray(lay.issues)&&lay.issues.length>0){
      layIssues.push(...lay.issues.slice(0,3).map(String))
    }
    if(layIssues.length){
      issues.push('检测到布局回归：'+layIssues.join('；'))
    }
  }
  return issues
}

export async function runVisualCheck({
  root,projectId,taskId,repoDir,entry='index.html',changes=[],assertions=[],checks=null,attempt=1,signal=null,
  preview=null,resolveBin=null,egoRunner=null,timeoutMs=60000
}={}){
  const start=Date.now()
  const attemptNum=Math.max(1,Math.round(Number(attempt)||1))
  const rawEntry=entry===undefined||entry===null?'index.html':entry

  let safeProject,safeTask,normEntry,normAssertions,normChecks
  try{
    if(typeof root!=='string'||!root.trim())throw Error('数据目录 root 无效。')
    safeProject=validateSafeId(projectId,'项目标识')
    safeTask=validateSafeId(taskId,'任务标识')
    normEntry=normalizeRelativeAssetPath(rawEntry,{requireHtml:true,label:'预览入口文件'})
    normAssertions=validateAssertions(assertions)
    normChecks=validateVisualChecks(checks)
  }catch(err){
    return failResult({entry:typeof rawEntry==='string'?rawEntry:'index.html',start,error:err.message})
  }

  if(signal?.aborted){
    return failResult({entry:normEntry,start,error:'页面验收已取消',summary:'Ego 自动页面验收已取消'})
  }

  const ego=inspectEgo({resolveBin})
  if(!ego.ready){
    return failResult({entry:normEntry,start,error:ego.reason,summary:ego.reason})
  }

  // Reuse ego.mjs evidence directory layout: <root>/<projectId>/evidence/<taskId>/<file>.png.
  const evidenceDir=join(root,safeProject,'evidence',safeTask)
  mkdirSync(evidenceDir,{recursive:true,mode:0o700})
  const stamp='a'+attemptNum+'-web-'+randomUUID().slice(0,6)
  const taskName='agenthub-visual-'+stamp
  const shotFile=stamp+'-page.png'
  const shotPath=join(evidenceDir,shotFile)

  const ownPreview=!preview
  const vp=preview||new VisualPreview(root,{timeoutMs:180000})
  const previewKey=safeProject.slice(0,64)+'-vis-'+randomUUID().slice(0,6)

  // Always detach cleanup finish from the caller AbortSignal so task.finish({keep:[]}) still runs after cancellation.
  const runScript=egoRunner||(({script,signal:s,cleanup=false})=>execEgoNodejs({
    egoPath:ego.path,
    script,
    signal:cleanup?null:s,
    timeoutMs:cleanup?20000:timeoutMs
  }))

  let egoTaskId=0
  let startedUrl=''
  const tStart=Date.now()
  try{
    let started
    try{
      started=await vp.start({
        projectId:previewKey,
        repoDir,
        entry:normEntry,
        changes,
        injectPicker:false,
        signal
      })
    }catch(err){
      if(signal?.aborted){
        return failResult({entry:normEntry,start,error:'页面验收已取消',summary:'Ego 自动页面验收已取消'})
      }
      return failResult({
        entry:normEntry,
        start,
        checks:[{kind:'assert',op:'visible',selector:'body',label:'启动临时副本本地预览',ok:false}],
        error:err.message||'未能启动临时副本本地预览'
      })
    }

    const shotLabel=started?.framework?'本地前端页面验收截图':'本地静态页面验收截图'
    startedUrl=started?.url||''
    if(signal?.aborted){
      return failResult({entry:normEntry,start,url:startedUrl,error:'页面验收已取消',summary:'Ego 自动页面验收已取消'})
    }
    if(!LOCAL_PREVIEW_URL_RE.test(startedUrl)){
      return failResult({
        entry:normEntry,
        start,
        url:startedUrl,
        checks:[{kind:'assert',op:'visible',selector:'body',label:'校验本地 127.0.0.1 预览地址',ok:false}],
        error:'本地预览未返回有效的 127.0.0.1 地址。'
      })
    }

    const script=buildVisualEgoScript({
      url:startedUrl,
      assertions:normAssertions,
      checks:normChecks,
      taskName,
      shots:{page:shotPath}
    })

    let execRes
    try{
      execRes=await runScript({script,signal,target:'web',url:startedUrl,workDir:vp.workDirOf?.(previewKey)||'',cleanup:false})
    }catch(err){
      const fromErr=parseEgoOutput(err?.stdout,err?.stderr)
      const rawErrTaskId=[err?.spaceId,err?.taskId].map(v=>typeof v==='boolean'?NaN:Number(v)).find(n=>Number.isSafeInteger(n)&&n>0)||0
      egoTaskId=fromErr.taskId||rawErrTaskId
      if(signal?.aborted){
        return failResult({entry:normEntry,start,url:startedUrl,error:'页面验收已取消',summary:'Ego 自动页面验收已取消'})
      }
      return failResult({entry:normEntry,start,url:startedUrl,error:'执行 Ego 自动页面验收失败：'+(err?.message||String(err))})
    }

    // Parse both stdout and stderr (ego-browser 2.2.1 writes console.log to stderr).
    const {taskId:parsedTaskId,parsed}=parseEgoOutput(execRes)
    egoTaskId=parsedTaskId

    const validShots=[]
    if(validPngFile(shotPath)){
      validShots.push({label:shotLabel,file:shotFile})
    }else{
      rmSync(shotPath,{force:true})
    }

    const rawChecks=Array.isArray(parsed?.checks)?parsed.checks:[]
    const assertChecks=rawChecks.filter(c=>c&&c.kind!=='action')
    const actionChecks=rawChecks.filter(c=>c&&c.kind==='action')
    // Enforce on the host side as well that at least one real assertion passed (actions never count as passing assertions).
    const checksPassed=assertChecks.length>0&&assertChecks.every(c=>c.ok===true)&&actionChecks.every(c=>c.ok===true)
    const guardIssues=parsed?evaluateHostVisualGuards(parsed,normChecks):[]
    const guardsPassed=guardIssues.length===0

    const cancelled=Boolean(execRes?.cancelled||signal?.aborted)
    const timedOut=Boolean(!cancelled&&execRes?.timedOut)
    const ok=Boolean(!cancelled&&!timedOut&&execRes?.code===0&&parsed?.ok===true&&checksPassed&&guardsPassed&&validShots.length>0)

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
    }else if(!checksPassed){
      if(assertChecks.length===0){
        error='验收未包含有效结果断言（动作不算成功断言）'
      }else{
        error=describeParsedFailure(parsed)
      }
    }else if(!guardsPassed){
      error=guardIssues.join('；')
    }else if(execRes?.code!==0){
      const detail=formatRawOutputReason(execRes,{includeMarkerFallback:false})
      error='Ego 进程异常退出（exitCode='+(execRes?.code??-1)+(detail?'：'+detail:'')+'）'
    }else if(!validShots.length){
      error='未生成有效的本地 PNG 验收截图，不能标为通过'
    }

    const durationMs=Date.now()-start
    const summary=ok
      ?'Ego 自动页面验收通过（Web · '+assertChecks.length+' 项断言全部通过）'
      :cancelled
      ?'Ego 自动页面验收已取消'
      :'Ego 自动页面验收未通过（Web）：'+error

    return {
      ok,
      entry:normEntry,
      durationMs,
      summary,
      results:[{
        target:'web',
        ok,
        url:startedUrl,
        durationMs:Date.now()-tStart,
        checks:rawChecks,
        shots:validShots,
        screenshots:validShots,
        observed:isPlainObject(parsed?.observed)?parsed.observed:{},
        error
      }]
    }
  }finally{
    if(egoTaskId>0){
      try{
        await runScript({script:buildEgoFinishScript(egoTaskId,taskName),signal:null,target:'web',cleanup:true})
      }catch{}
    }
    vp.stop(previewKey)
    if(ownPreview)vp.stopAll()
  }
}
