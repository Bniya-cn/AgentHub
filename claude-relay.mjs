import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

export const CLAUDE_RELAY_VERSION=3
export const PINNED_TRANSLATOR_AGENT='antigravity'
export const PINNED_TRANSLATOR_MODEL='gemini-4-hydrogen-medium'
export const PINNED_TRANSLATOR_CHOICE=Object.freeze({model:PINNED_TRANSLATOR_MODEL})
export const ALLOWED_TRANSLATORS=Object.freeze(['antigravity','codex','cursor'])
export const CLAUDE_ISOLATED_SYSTEM_PROMPT='You are a technical collaborator inside AgentHub. Use only the provided content. Do not call tools or access local files.'

const MAX_CACHE=400
const translationCache=new Map()

export function clearTranslationCache(){
  translationCache.clear()
}

function cacheGet(key){
  if(!translationCache.has(key))return undefined
  const val=translationCache.get(key)
  translationCache.delete(key)
  translationCache.set(key,val)
  return val
}

function cacheSet(key,val){
  if(translationCache.has(key))translationCache.delete(key)
  else if(translationCache.size>=MAX_CACHE){
    const oldest=translationCache.keys().next().value
    if(oldest!==undefined)translationCache.delete(oldest)
  }
  translationCache.set(key,val)
}

function shaKey(prefix,text){
  return prefix+':'+createHash('sha256').update(text).digest('hex')
}

// Build exact JIS X 0208 Kanji set once at load time via built-in EUC-JP decoder (zero dependencies).
const JIS_KANJI=(()=>{
  const set=new Set()
  const dec=new TextDecoder('euc-jp',{fatal:true})
  const buf=new Uint8Array(2)
  for(let lead=0xb0;lead<=0xf4;lead++){
    buf[0]=lead
    for(let trail=0xa1;trail<=0xfe;trail++){
      buf[1]=trail
      try{
        const ch=dec.decode(buf)
        if(ch.length===1&&/\p{Script=Han}/u.test(ch))set.add(ch)
      }catch{}
    }
  }
  return set
})()

const HAN_RE=/\p{Script=Han}/u
const HIRAGANA_RE=/\p{Script=Hiragana}/u
const KANA_RE=/[\p{Script=Hiragana}\p{Script=Katakana}]/u
const THIRD_SCRIPT_RE=/[\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Hebrew}]/u
const THIRD_LATIN_RE=/\b(?:bonjour|bonsoir|merci|veuillez|vérifier|verifier|délai|avec|pour|dans|aujourd'hui|très|être|hola|gracias|por\s+favor|revisar|tiempo|bitte|danke|überprüfen|prüfen|können|möchte|ciao|grazie|per\s+favore|obrigado|olá)\b/i
const LATIN_DIACRITIC_WORD_RE=/\b[A-Za-zÀ-ÖØ-öø-ÿ]*[À-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ]*\b/gu

// Strictly Traditional-Chinese / colloquial Chinese characters not used in modern Japanese Jōyō writing.
const TRAD_ONLY_RE=/[這們嗎呢麼裡會說對經產處寫據讓樣應總譯嚴讀關檢驗團專邊變數體實發學國點當畫圖區廣傳轉單獨號歸歷氣條錄與沒來從兩萬碼顯隱營權壓釋聲廢廳賣價錢鐵醫藥藝證譽覺觀覽讚賬齊亂龜齒齡餘驛驅鬥黨黑默幫檔註吧呀哦喔咱誰啥哪]/u

// Unmistakable Chinese multi-character expressions (even when individual characters overlap JIS).
const ZH_PHRASE_RE=/(?:你好|您好|謝謝|谢谢|請幫|请帮|幫我|帮我|沒有|没有|什麼|什么|怎麼|怎么|這個|这个|那個|那个|我們|我们|你們|你们|他們|他们|可以嗎|可以吗|是不是|有沒有|有没有|不會|不会|但是|因為|因为|所以|如果|雖然|虽然|而且|或者|然後|然后|已經|已经|正在|報名|报名|按鈕|按钮|文案|修改|改了|改成|請檢查|请检查|請修改|请修改|順便|顺便|設定問題|把[\p{Script=Han}\w]{1,10}改)/u

// Chinese possessive/attributive 的 (before Han or after ASCII/whitespace) and Chinese aspectual 了 outside JP compounds.
const ZH_DE_RE=/(?:^|[\sA-Za-z0-9])的(?![\p{Script=Hiragana}\p{Script=Katakana}])|(?<!(?:的確|的中|的場|的矢))的(?=[\p{Script=Han}])(?!確|中|場|矢)/u
const JP_RYO_RE=/(?:完了|終了|了解|修了|満了|了知|了承|了見|読了|魅了|未了|校了|結了|脱了|退了|受了|畢了|了簡)/g

const EXPLICIT_FOREIGN_DELIVERY_RE=/(?:用英文写|写成英文|用英语写|用英文输出|用英文回复|输出英文|保留英文原文|保留原文|用日语写|写成日语|用日文写|用日文输出|write\s+in\s+english|reply\s+in\s+english|output\s+in\s+english|keep\s+in\s+english|write\s+in\s+japanese|reply\s+in\s+japanese)/i

export function hasExplicitForeignDelivery(userText=''){
  return typeof userText==='string'&&EXPLICIT_FOREIGN_DELIVERY_RE.test(userText)
}

function inspectClause(clause){
  if(!clause)return {ok:true,lang:'en'}
  if(THIRD_SCRIPT_RE.test(clause)){
    return {ok:false,lang:'third',reason:'third_language',sample:clause.trim().slice(0,48)}
  }
  if(!HAN_RE.test(clause)){
    if(KANA_RE.test(clause))return {ok:true,lang:'ja'}
    return {ok:true,lang:'en'}
  }
  // 1) Any Han character outside JIS X 0208 (covers Simplified Chinese and non-JIS Chinese characters).
  for(const ch of clause){
    if(HAN_RE.test(ch)&&!JIS_KANJI.has(ch)){
      return {ok:false,lang:'zh',reason:'zh_hans',sample:clause.trim().slice(0,48)}
    }
  }
  // 2) Strictly Traditional Chinese / Chinese modal particles.
  if(TRAD_ONLY_RE.test(clause)){
    return {ok:false,lang:'zh',reason:'zh_hant',sample:clause.trim().slice(0,48)}
  }
  // 3) Unmistakable Chinese phrases.
  if(ZH_PHRASE_RE.test(clause)){
    return {ok:false,lang:'zh',reason:'zh_phrase',sample:clause.trim().slice(0,48)}
  }
  // 4) Chinese grammatical markers (的+Han or isolated 了).
  if(ZH_DE_RE.test(clause)){
    return {ok:false,lang:'zh',reason:'zh_grammar',sample:clause.trim().slice(0,48)}
  }
  if(clause.includes('了')){
    const stripped=clause.replace(JP_RYO_RE,'')
    if(stripped.includes('了')){
      return {ok:false,lang:'zh',reason:'zh_grammar',sample:clause.trim().slice(0,48)}
    }
  }
  // 5) Natural Japanese clauses with Kanji must carry Kana; pure-Hanzi spans without Kana are ambiguous and blocked.
  if(!KANA_RE.test(clause)){
    return {ok:false,lang:'ambiguous_han',reason:'ambiguous_han',sample:clause.trim().slice(0,48)}
  }
  // 6) Direct-hiragana rule (F14 + R11): a contiguous run of >= 4 Han characters is treated as Chinese
  // unless a hiragana character directly touches it (katakana or separated kana does not exempt it).
  const longHanRe=/\p{Script=Han}{4,}/gu
  let hm
  while((hm=longHanRe.exec(clause))!==null){
    const start=hm.index
    const end=start+hm[0].length
    const touchBefore=start>0&&HIRAGANA_RE.test(clause[start-1])
    const touchAfter=end<clause.length&&HIRAGANA_RE.test(clause[end])
    if(!touchBefore&&!touchAfter){
      return {ok:false,lang:'zh',reason:'zh_unattached_han_run',sample:hm[0].slice(0,48)}
    }
  }
  return {ok:true,lang:'ja'}
}

// Strict pre-send gate: allows ONLY English and natural Japanese; blocks Simplified/Traditional/mixed/ambiguous Chinese and third-language scripts.
export function inspectClaudeInput(text){
  if(typeof text!=='string'||!text.trim())return {ok:true,lang:'en',reason:'empty',sample:'',offendingSpans:[]}
  // Split on sentence delimiters as well as colons so JIS-overlapping Chinese after `:`/`：` cannot piggyback on earlier Japanese Kana.
  const clauses=text.split(/[。！？!?\n，；：:]+/)
  const offendingSpans=[]
  let hasJa=false
  let firstFail=null
  for(const raw of clauses){
    const clause=raw.trim()
    if(!clause)continue
    const res=inspectClause(clause)
    if(!res.ok){
      if(!firstFail)firstFail=res
      if(offendingSpans.length<6)offendingSpans.push(res.sample)
    }else if(res.lang==='ja'){
      hasJa=true
    }
  }
  if(firstFail){
    return {ok:false,lang:firstFail.lang,reason:firstFail.reason,sample:firstFail.sample,offendingSpans}
  }
  return {ok:true,lang:hasJa?'ja':'en',reason:'ok',sample:'',offendingSpans:[]}
}

function hasThirdLanguageProse(text){
  if(typeof text!=='string'||!text.trim())return false
  const stripped=text
    .replace(/```[\s\S]*?(?:```|$)/g,' ')
    .replace(/`[^`\n]+`/g,' ')
    .replace(/https?:\/\/\S+/g,' ')
  if(THIRD_SCRIPT_RE.test(stripped)||THIRD_LATIN_RE.test(stripped))return true
  // Sentence-level Latin diacritic check (F23): allow occasional accented names/loanwords in English (e.g. Jose, naive, cafe).
  const diacriticWords=stripped.match(LATIN_DIACRITIC_WORD_RE)||[]
  if(diacriticWords.length<3)return false
  const totalWords=(stripped.match(/[A-Za-zÀ-ÖØ-öø-ÿ]{2,}/gu)||[]).length
  return totalWords>0&&(diacriticWords.length/totalWords)>=0.25
}

export function assertSafeForClaude(text){
  const check=inspectClaudeInput(text)
  if(!check.ok){
    const label=check.reason==='third_language'
      ?'检测到非英日文内容（'+check.sample+'），已禁止直接发送给 Claude Code。'
      :'检测到中文或未确认汉字残留（'+check.sample+'），已禁止直接发送给 Claude Code。'
    const err=Error(label)
    err.relayError=true
    err.code='CLAUDE_INPUT_BLOCKED'
    err.inspection=check
    throw err
  }
  return check
}

// Local reversible placeholder vault for Chinese paths, string literals, code comments and literal product copy.
// Supports per-session unique tags, input collision checking, and local persistence across --resume turns (F16 + R12).
export function createPlaceholderVault({sessionKey='',existingEntries=[],avoidText=''}={}){
  const entries=[]
  const byKey=new Map()
  const usedTokens=new Set()
  const counters={path:0,lit:0,cmt:0}
  const tag=sessionKey
    ?createHash('sha256').update(String(sessionKey)).digest('hex').slice(0,6).toUpperCase()
    :''

  if(Array.isArray(existingEntries)){
    for(const raw of existingEntries){
      if(!raw||typeof raw.token!=='string'||typeof raw.original!=='string')continue
      const kind=raw.kind||'lit'
      const key=(kind==='path'?'path:':kind==='cmt'?'cmt:':'lit:')+raw.original
      if(byKey.has(key))continue
      const entry={kind,token:raw.token,original:raw.original,ext:raw.ext||'',glossSource:raw.glossSource||'',gloss:raw.gloss||''}
      entries.push(entry)
      byKey.set(key,entry)
      usedTokens.add(entry.token)
      const seqMatch=entry.token.match(/(\d+)(?:\.[A-Za-z0-9]+)?$/)
      if(seqMatch)counters[kind]=Math.max(counters[kind]||0,Number(seqMatch[1])||0)
    }
  }

  const add=(kind,original,ext='')=>{
    const clean=String(original??'')
    if(!clean)return ''
    // Reuse identical literal tokens across prose quotes and code strings so Claude sees exact equivalence.
    const key=(kind==='path'?'path:':kind==='cmt'?'cmt:':'lit:')+clean
    const existing=byKey.get(key)
    if(existing)return existing.token
    const prefix=kind==='path'?'AGH_PATH_':kind==='cmt'?'AGH_CMT_':'AGH_LIT_'
    let token=''
    do{
      counters[kind]=(counters[kind]||0)+1
      token=prefix+(tag?tag+'_':'')+counters[kind]+(kind==='path'?ext:'')
    }while(usedTokens.has(token)||(avoidText&&avoidText.includes(token)))
    usedTokens.add(token)
    const glossSource=(kind==='path'&&ext?clean.replace(/\/$/,'').slice(0,-ext.length):clean).replace(/\s+/g,' ').trim().slice(0,240)
    const entry={kind,token,original:clean,ext,glossSource,gloss:''}
    entries.push(entry)
    byKey.set(key,entry)
    return token
  }

  const restore=text=>{
    if(typeof text!=='string'||!entries.length||!text.includes('AGH_'))return text
    let out=text
    // Sort longer tokens first so AGH_LIT_10 is replaced before AGH_LIT_1.
    const sorted=[...entries].sort((a,b)=>b.token.length-a.token.length)
    for(const e of sorted){
      if(out.includes(e.token))out=out.split(e.token).join(e.original)
    }
    return out
  }

  const restoreDeep=value=>{
    if(!entries.length||value===null||value===undefined)return value
    if(typeof value==='string')return restore(value)
    if(Array.isArray(value)){
      for(let i=0;i<value.length;i++)value[i]=restoreDeep(value[i])
      return value
    }
    if(typeof value==='object'){
      for(const k of Object.keys(value)){
        value[k]=restoreDeep(value[k])
      }
      return value
    }
    return value
  }

  const mapBlock=()=>{
    if(!entries.length)return ''
    const lines=entries.map(e=>{
      const kindLabel=e.kind==='path'?'filename/path':e.kind==='cmt'?'comment':'literal text'
      const desc=e.gloss?` meaning "${e.gloss.replace(/"/g,'\'')}"`:''
      return `- ${e.token}: ${kindLabel}${desc}`
    })
    return '\n\n[Local Opaque Placeholder Map (keep tokens verbatim in code, JSON, paths, and identifiers)]\n'+lines.join('\n')
  }

  const serialize=()=>entries.map(({kind,token,original,ext,glossSource,gloss})=>({kind,token,original,ext,glossSource,gloss}))

  return {entries,add,restore,restoreDeep,mapBlock,serialize}
}

export function stripPlaceholderMapBlock(text){
  if(typeof text!=='string')return text
  return text.replace(/\n{0,2}\[Local Opaque Placeholder Map[^\]]*\][\s\S]*$/,'').trimEnd()
}

export function loadSessionVaultEntries(root,sessionId){
  if(!root||!sessionId)return []
  try{
    const file=join(root,'relay-vaults',createHash('sha256').update(String(sessionId)).digest('hex')+'.json')
    if(!existsSync(file))return []
    const parsed=JSON.parse(readFileSync(file,'utf8'))
    return Array.isArray(parsed)?parsed:[]
  }catch{return []}
}

export function saveSessionVaultEntries(root,sessionId,vault){
  if(!root||!sessionId||!vault?.serialize)return
  try{
    const list=vault.serialize()
    if(!list.length)return
    const dir=join(root,'relay-vaults')
    mkdirSync(dir,{recursive:true,mode:0o700})
    const file=join(dir,createHash('sha256').update(String(sessionId)).digest('hex')+'.json')
    writeFileSync(file,JSON.stringify(list),{encoding:'utf8',mode:0o600})
  }catch{}
}

// Match file or directory paths containing Han in ANY segment (parent dir or basename), including leading `/` or `~/` and optional trailing `/`.
const PATH_SEG_CHARS='[\\w.\\-\\p{Script=Han}]'
const ABS_ROOT_PREFIX='(?:\\/(?:Users|home|tmp|var|opt|etc|Volumes|Applications|Library|System|private|mnt|srv|root|data|workspace|projects)\\/|~\\/|\\.\\.?\\/)'
const CHINESE_PATH_EXACT_RE=new RegExp('^(?:\\/|~\\/|\\.\\.?\\/)?(?:'+PATH_SEG_CHARS+'+\\/)*'+PATH_SEG_CHARS+'+\\/?$','u')
const CHINESE_ABS_PATH_INLINE_RE=new RegExp('(^|[\\s"\'`「『(\\[{:,，、：]|\\p{Script=Han})('+ABS_ROOT_PREFIX+'(?:'+PATH_SEG_CHARS+'+\\/)*'+PATH_SEG_CHARS+'+\\/?)(?=$|[\\s"\'`」』)\\]}:,，、：。！？!?])','gu')
const CHINESE_REL_PATH_INLINE_RE=new RegExp('(^|[\\s"\'`「『(\\[{:,，、：])((?:\\/|~\\/|\\.\\.?\\/)?(?:'+PATH_SEG_CHARS+'+\\/)*'+PATH_SEG_CHARS+'+\\.[A-Za-z0-9]{1,10}\\/?)(?=$|[\\s"\'`」』)\\]}:,，、：。！？!?])','gu')

function matchChinesePath(str){
  if(typeof str!=='string'||!str||!HAN_RE.test(str)||/[\r\n]/.test(str))return null
  if(!CHINESE_PATH_EXACT_RE.test(str))return null
  const extMatch=str.match(/(\.[A-Za-z0-9]{1,10})\/?$/)
  const hasKnownAbs=/^(?:\/(?:Users|home|tmp|var|opt|etc|Volumes|Applications|Library|System|private|mnt|srv|root|data|workspace|projects)\/|~\/|\.\.?\/)/.test(str)
  // Avoid mistaking Chinese prose slashes like `品牌/token/资产` or `Read/Bash/Skill` for filesystem paths.
  if(!extMatch&&!hasKnownAbs)return null
  return {path:str,ext:extMatch?extMatch[1]:''}
}

function replaceChineseInlinePaths(str,vault){
  let out=str.replace(CHINESE_ABS_PATH_INLINE_RE,(full,lead,pathStr)=>{
    const hit=matchChinesePath(pathStr)
    if(!hit)return full
    const sepSpace=lead&&HAN_RE.test(lead)?' ':''
    return lead+sepSpace+vault.add('path',hit.path,hit.ext)
  })
  out=out.replace(CHINESE_REL_PATH_INLINE_RE,(full,lead,pathStr)=>{
    const hit=matchChinesePath(pathStr)
    if(!hit)return full
    return lead+vault.add('path',hit.path,hit.ext)
  })
  return out
}

function tokenizeCodeBody(code,vault){
  if(typeof code!=='string'||!code||inspectClaudeInput(code).ok)return code
  // Single-pass lexical scan covering comments and string literals without altering code syntax.
  const tokenRe=/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g
  let out=code.replace(tokenRe,match=>{
    if(inspectClaudeInput(match).ok)return match
    if(match.startsWith('//')){
      const body=match.slice(2)
      const lead=body.match(/^\s*/)[0]
      const trimmed=body.trim()
      return trimmed?'//'+lead+vault.add('cmt',trimmed):match
    }
    if(match.startsWith('#')&&!/^#[0-9a-fA-F]{3,8}\b/.test(match)){
      const body=match.slice(1)
      const lead=body.match(/^\s*/)[0]
      const trimmed=body.trim()
      return trimmed?'#'+lead+vault.add('cmt',trimmed):match
    }
    if(match.startsWith('/*')){
      const inner=match.slice(2,-2).trim()
      return inner?'/* '+vault.add('cmt',inner)+' */':match
    }
    if(match.startsWith('<!--')){
      const inner=match.slice(4,-3).trim()
      return inner?'<!-- '+vault.add('cmt',inner)+' -->':match
    }
    const quote=match[0]
    const inner=match.slice(1,-1)
    if(!inner)return match
    // Preserve live ${...} interpolations inside JS template literals while vaulting only static Chinese text segments.
    if(quote==='`'&&inner.includes('${')){
      let rebuilt='',i=0,segStart=0
      const flushStatic=seg=>{
        if(!seg||inspectClaudeInput(seg).ok)return seg
        const lead=seg.match(/^\s*/)[0],trail=seg.match(/\s*$/)[0]
        const core=seg.trim()
        return core?lead+vault.add('lit',core)+trail:seg
      }
      while(i<inner.length){
        if(inner[i]==='$'&&inner[i+1]==='{'){
          rebuilt+=flushStatic(inner.slice(segStart,i))
          let depth=1,j=i+2
          while(j<inner.length&&depth>0){
            if(inner[j]==='\\'){j+=2;continue}
            if(inner[j]==='{')depth++
            else if(inner[j]==='}')depth--
            j++
          }
          const expr=inner.slice(i,j)
          rebuilt+=inspectClaudeInput(expr).ok?expr:tokenizeCodeBody(expr,vault)
          i=j;segStart=j
        }else i++
      }
      rebuilt+=flushStatic(inner.slice(segStart))
      return '`'+rebuilt+'`'
    }
    const pathHit=matchChinesePath(inner)
    if(pathHit){
      return quote+vault.add('path',pathHit.path,pathHit.ext)+quote
    }
    return quote+vault.add('lit',inner)+quote
  })
  // Catch any remaining unsafe Han or third-script spans (e.g. JSX/HTML text nodes) inside the code block.
  if(!inspectClaudeInput(out).ok){
    out=out.replace(/[\p{Script=Han}][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\d\s，。！？：；、（）《》「」『』·\-]*[\p{Script=Han}]|\p{Script=Han}|[\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Hebrew}]+/gu,m=>{
      if(inspectClaudeInput(m).ok)return m
      const trimmed=m.trim()
      if(!trimmed)return m
      const lead=m.match(/^\s*/)[0]
      const trail=m.match(/\s*$/)[0]
      return lead+vault.add('lit',trimmed)+trail
    })
  }
  return out
}

const INPUT_SHIELD_RE=/`[^`\n]+`|AGH_(?:PATH|LIT|CMT|BLOCK)_(?:[A-Z0-9]+_)?\d+(?:\.[A-Za-z0-9]+)?|https?:\/\/[^\s<>"'`“”‘’「」『』,，。！？；：\u3000-\u9fff\uff00-\uffef]+|(?:\.?\.?\/|~\/)?(?:[\w.-]+\/)+[\w.-]+\/?|\b[A-Za-z_][\w.]*\([^()\n]*\)/g

function shieldInline(str){
  const literals=[]
  const shielded=str.replace(INPUT_SHIELD_RE,v=>'⟦'+(literals.push(v)-1)+'⟧')
  return {shielded,literals}
}

function unshieldInline(str,literals){
  if(!literals.length)return str
  const markers=str.match(/⟦\d+⟧/g)||[]
  if(markers.length!==literals.length||literals.some((_,i)=>!markers.includes('⟦'+i+'⟧'))){
    return null
  }
  return str.replace(/⟦(\d+)⟧/g,(_,n)=>literals[Number(n)])
}

function normalizeEnglishPunctuation(str){
  return str
    .replace(/，/g,', ')
    .replace(/。/g,'. ')
    .replace(/：/g,': ')
    .replace(/；/g,'; ')
    .replace(/？/g,'?')
    .replace(/！/g,'!')
    .replace(/（/g,'(')
    .replace(/）/g,')')
    .replace(/、/g,', ')
    .replace(/[“”]/g,'"')
    .replace(/[‘’]/g,"'")
    .replace(/[ \t]{2,}/g,' ')
    .replace(/\s+([,.;:?!])/g,'$1')
    .trim()
}

function splitPreservingSentences(line){
  // Keep delimiters attached to each sentence so clean Japanese sentences stay verbatim while Chinese sentences translate.
  const parts=line.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/g)
  return parts||[line]
}

function extractTranslationRows(result){
  if(Array.isArray(result?.translations))return result.translations
  if(Array.isArray(result?.data?.translations))return result.data.translations
  return null
}

function normalizeTextInput(prompt){
  return typeof prompt==='string'?prompt:''
}

// Prepare any prompt before sending to Claude Code: protect code/paths/copy via reversible placeholders, parallel whole-section translate large Markdown docs, batch-translate prose to English, and enforce strict Fail-Closed validation.
export async function prepareClaudeInput({prompt,translate,translateDoc,signal,relayMode='chat',userText='',sessionKey='',existingVaultEntries=[],onProgress}={}){
  signal?.throwIfAborted()
  const raw=normalizeTextInput(prompt)
  const vault=createPlaceholderVault({sessionKey,existingEntries:existingVaultEntries,avoidText:raw})
  const stats={calls:0,inputTokens:0,outputTokens:0,estimatedUSD:0,cachedHits:0,model:''}

  if(!raw.trim()){
    return {prompt:raw,vault,stats,translated:false}
  }
  // Fast path: already pure English or natural Japanese with no third-language prose.
  if(inspectClaudeInput(raw).ok&&!hasThirdLanguageProse(raw)){
    return {prompt:raw,vault,stats,translated:false}
  }

  // Line-based Markdown fence splitter: only matches genuine line-start ``` fences so mid-line ``` inside JSON strings never splits JSON.
  const splitMarkdownBlocks=text=>{
    const lines=text.split('\n')
    const blocks=[]
    let proseBuf=[]
    let inFence=false
    let fenceHead=''
    let fenceBody=[]
    const flushProse=()=>{
      if(proseBuf.length){
        blocks.push({type:'prose',lines:proseBuf})
        proseBuf=[]
      }
    }
    for(let i=0;i<lines.length;i++){
      const line=lines[i]
      if(!inFence){
        if(/^[ \t]*```/.test(line)){
          flushProse()
          inFence=true
          fenceHead=inspectClaudeInput(line).ok?line:tokenizeCodeBody(line,vault)
          fenceBody=[]
        }else{
          proseBuf.push(line)
        }
      }else{
        if(/^[ \t]*```[ \t]*$/.test(line)){
          const body=fenceBody.join('\n')
          const tokenized=tokenizeCodeBody(body,vault)
          blocks.push({type:'code',text:fenceHead+'\n'+tokenized+(body?'\n':'')+line})
          inFence=false
          fenceHead=''
          fenceBody=[]
        }else{
          fenceBody.push(line)
        }
      }
    }
    if(inFence){
      const body=fenceBody.join('\n')
      blocks.push({type:'code',text:fenceHead+(fenceBody.length?'\n'+tokenizeCodeBody(body,vault):'')})
    }
    flushProse()
    return blocks
  }

  // Step 2: Walk prose segments line-by-line, handling embedded JSON lines, large whole-section Markdown docs, Chinese filenames/paths, quoted Chinese copy, and mixed sentences.
  const queue=[] // { source, literals, rawText, apply, isGloss? }
  const docQueue=[] // { source, expectedTokens, apply }
  const enqueueText=(rawText,apply)=>{
    if(!rawText||(!hasThirdLanguageProse(rawText)&&inspectClaudeInput(rawText).ok)){
      apply(rawText)
      return
    }
    const {shielded,literals}=shieldInline(rawText)
    queue.push({source:shielded,literals,rawText,apply})
  }

  const preprocessProseLine=line=>{
    if(!line)return line
    // Protect Chinese string literals on unfenced multiline JSON property lines (e.g. `"title": "周末读书会",`) as lossless reversible placeholders.
    const jsonProp=line.match(/^(\s*"[\w.-]+"\s*:\s*")((?:\\.|[^"\\\n])+)("\s*,?\s*)$/)
    if(jsonProp&&!jsonProp[2].includes('AGH_')&&!inspectClaudeInput(jsonProp[2]).ok){
      const pathHit=matchChinesePath(jsonProp[2])
      const tok=pathHit?vault.add('path',pathHit.path,pathHit.ext):vault.add('lit',jsonProp[2])
      return jsonProp[1]+tok+jsonProp[3]
    }
    // Tokenize inline code spans with Chinese first so backtick syntax stays intact.
    let s=line.replace(/`([^`\n]+)`/g,(full,inner)=>{
      if(inspectClaudeInput(inner).ok)return full
      const pathHit=matchChinesePath(inner)
      if(pathHit)return '`'+vault.add('path',pathHit.path,pathHit.ext)+'`'
      return '`'+tokenizeCodeBody(inner,vault)+'`'
    })
    // Tokenize Chinese filenames and multi-segment paths (e.g. 报名规则.json or /Users/.../示例动画/.../proment.md/).
    s=replaceChineseInlinePaths(s,vault)
    // Tokenize quoted Chinese product copy 「...」 / 『...』 when not natural Japanese.
    s=s.replace(/[「『]([^」』\n]{1,120})[」』]/g,(full,inner)=>{
      if(inner.includes('AGH_')||inspectClaudeInput(inner).ok)return full
      return '"'+vault.add('lit',inner)+'"'
    })
    return s
  }

  const jsonHolders=new WeakSet()
  const transformDocument=(text,{allowJsonLine=true}={})=>{
    const blocks=splitMarkdownBlocks(text)
    const parts=[]
    for(const blk of blocks){
      if(blk.type==='code'){
        parts.push(()=>blk.text)
        continue
      }
      const lines=blk.lines
      const renderedLines=new Array(lines.length)
      for(let li=0;li<lines.length;li++){
        const line=lines[li]
        const trimmed=line.trim()
        if(!trimmed){
          renderedLines[li]=()=>line
          continue
        }
        // Check standalone JSON line embedded by workbench (refs, readCache, assertions, pick).
        if(allowJsonLine&&((trimmed.startsWith('[{')&&trimmed.endsWith('}]'))||(trimmed.startsWith('{')&&trimmed.endsWith('}')))){
          let parsed=null
          try{parsed=JSON.parse(trimmed)}catch{}
          if(parsed&&typeof parsed==='object'){
            const walked=walkJsonForInput(parsed)
            const leadWs=line.slice(0,line.indexOf(trimmed))
            renderedLines[li]=()=>leadWs+JSON.stringify(resolveJsonHolders(walked))
            continue
          }
        }
        const pre=preprocessProseLine(line)
        if(inspectClaudeInput(pre).ok&&!hasThirdLanguageProse(pre)){
          renderedLines[li]=()=>pre
          continue
        }
        const sentences=splitPreservingSentences(pre)
        const sentenceSlots=new Array(sentences.length)
        for(let si=0;si<sentences.length;si++){
          const sent=sentences[si]
          if(inspectClaudeInput(sent).ok&&!hasThirdLanguageProse(sent)){
            sentenceSlots[si]=sent
            continue
          }
          // If mixed Japanese + Chinese are joined by Chinese comma ，, preserve the clean Japanese half.
          if(sent.includes('，')){
            const sub=sent.split(/(，)/)
            const hasCleanJa=sub.some(part=>part&&part!=='，'&&KANA_RE.test(part)&&inspectClaudeInput(part).ok)
            if(hasCleanJa){
              const subSlots=new Array(sub.length)
              for(let k=0;k<sub.length;k++){
                const piece=sub[k]
                if(piece==='，'){subSlots[k]=', ';continue}
                if(inspectClaudeInput(piece).ok&&!hasThirdLanguageProse(piece)){
                  subSlots[k]=piece
                }else{
                  enqueueText(piece,v=>{subSlots[k]=v})
                }
              }
              sentenceSlots[si]=()=>subSlots.join('')
              continue
            }
          }
          enqueueText(sent,v=>{sentenceSlots[si]=v})
        }
        renderedLines[li]=()=>sentenceSlots.map(x=>typeof x==='function'?x():x).reduce((acc,cur)=>{
          if(!acc)return cur
          if(!cur)return acc
          const needsSpace=/[A-Za-z0-9.?!,;:)\]]$/.test(acc)&&/^[A-Za-z0-9(`"'\[{]/.test(cur)
          return acc+(needsSpace?' ':'')+cur
        },'')
      }
      parts.push(()=>renderedLines.map(fn=>fn()).join('\n'))
    }
    return ()=>parts.map(fn=>fn()).join('\n')
  }

  const MAX_DOC_CHUNK_CHARS=4200
  const TOKEN_CHECK_RE=/\bAGH_(?:BLOCK|PATH|LIT|CMT)_(?:[A-Z0-9]+_)?\d+(?:\.[A-Za-z0-9]+)?\b/g
  const chunkMarkdownText=text=>{
    const paras=text.split(/\n{2,}/)
    const chunks=[]
    let cur=''
    const flush=()=>{if(cur){chunks.push(cur);cur=''}}
    for(const para of paras){
      if(para.length>MAX_DOC_CHUNK_CHARS){
        flush()
        const lines=para.split('\n')
        let sub=''
        for(const ln of lines){
          if(sub&&(sub.length+ln.length+1)>MAX_DOC_CHUNK_CHARS){chunks.push(sub);sub=''}
          sub=sub?sub+'\n'+ln:ln
        }
        if(sub)chunks.push(sub)
        continue
      }
      if(cur&&(cur.length+para.length+2)>MAX_DOC_CHUNK_CHARS)flush()
      cur=cur?cur+'\n\n'+para:para
    }
    flush()
    return chunks
  }

  const transformLargeMarkdownDoc=docText=>{
    const blocks=splitMarkdownBlocks(docText)
    const codeBlocks=new Map()
    const blockTag=createHash('sha256').update(String(sessionKey||'')+':'+docText.slice(0,256)).digest('hex').slice(0,6).toUpperCase()
    let blockSeq=0
    const assembled=[]
    for(const blk of blocks){
      if(blk.type==='code'){
        // P3-4: Session-tagged, collision-checked block tokens so user-typed AGH_BLOCK_1 is never corrupted.
        let token=''
        do{
          blockSeq++
          token='AGH_BLOCK_'+blockTag+'_'+blockSeq
        }while(docText.includes(token)||codeBlocks.has(token))
        codeBlocks.set(token,blk.text)
        assembled.push('\n'+token+'\n')
      }else{
        assembled.push(blk.lines.map(ln=>preprocessProseLine(ln)).join('\n'))
      }
    }
    const preDoc=assembled.join('\n')
    const chunks=chunkMarkdownText(preDoc)
    const slots=chunks.slice()
    for(let i=0;i<chunks.length;i++){
      const ch=chunks[i]
      if(!ch.trim()||(inspectClaudeInput(ch).ok&&!hasThirdLanguageProse(ch)))continue
      const expectedTokens=[...new Set(ch.match(TOKEN_CHECK_RE)||[])]
      docQueue.push({
        source:ch,
        expectedTokens,
        apply:v=>{slots[i]=v}
      })
    }
    return ()=>{
      let out=slots.join('\n\n')
      if(codeBlocks.size){
        const tokens=[...codeBlocks.keys()].sort((a,b)=>b.length-a.length)
        for(const tok of tokens){
          out=out.split(tok).join(codeBlocks.get(tok))
        }
      }
      return out
    }
  }

  const walkJsonForInput=(node,parentKey='',siblingKind='',siblingName='')=>{
    if(typeof node==='string'){
      if(inspectClaudeInput(node).ok&&!hasThirdLanguageProse(node))return node
      if(parentKey==='path'||parentKey==='name'){
        const pathHit=matchChinesePath(node)
        return pathHit?vault.add('path',pathHit.path,pathHit.ext):vault.add('lit',node)
      }
      if(['after','before','find','replace'].includes(parentKey)){
        return tokenizeCodeBody(node,vault)
      }
      const isProseDoc=siblingKind==='skill'||(siblingKind==='file'&&relayMode!=='code'&&/\.(?:mdx?|txt)$/i.test(siblingName))
      if(['body','content'].includes(parentKey)&&!isProseDoc){
        return tokenizeCodeBody(node,vault)
      }
      // Large Markdown/prose documents (e.g. specs, prompts, skills) use fast whole-section parallel translation instead of hundreds of per-sentence JSON items.
      if(isProseDoc&&typeof translateDoc==='function'&&(node.length>=900||node.split('\n').length>=12)){
        const renderDoc=transformLargeMarkdownDoc(node)
        const holder={render:renderDoc}
        jsonHolders.add(holder)
        return holder
      }
      // For shorter natural-language strings inside JSON, transform recursively so fenced code blocks and lines stay intact.
      const renderDoc=transformDocument(node,{allowJsonLine:false})
      const holder={render:renderDoc}
      jsonHolders.add(holder)
      return holder
    }
    if(Array.isArray(node)){
      return node.map(item=>walkJsonForInput(item,parentKey,siblingKind,siblingName))
    }
    if(node&&typeof node==='object'){
      const kind=typeof node.kind==='string'?node.kind:siblingKind
      const name=typeof node.name==='string'?node.name:siblingName
      const out={}
      for(const [k,v] of Object.entries(node)){
        const safeKey=inspectClaudeInput(k).ok?k:vault.add('lit',k)
        out[safeKey]=walkJsonForInput(v,k,kind,name)
      }
      return out
    }
    return node
  }

  const resolveJsonHolders=node=>{
    if(node&&typeof node==='object'&&jsonHolders.has(node)){
      return node.render()
    }
    if(Array.isArray(node))return node.map(resolveJsonHolders)
    if(node&&typeof node==='object'){
      const out={}
      for(const [k,v] of Object.entries(node))out[k]=resolveJsonHolders(v)
      return out
    }
    return node
  }

  const renderFinal=transformDocument(raw,{allowJsonLine:true})

  // Enqueue English glosses for vault entries in the SAME batch so Claude understands every opaque placeholder.
  // P3-5: Skip entries that already carry a valid cached English gloss from an earlier resumed turn!
  for(const entry of vault.entries){
    if(typeof entry.gloss==='string'&&entry.gloss.trim()&&inspectClaudeInput(entry.gloss).ok&&!hasThirdLanguageProse(entry.gloss)){
      continue
    }
    if(inspectClaudeInput(entry.glossSource).ok&&!hasThirdLanguageProse(entry.glossSource)){
      entry.gloss=entry.glossSource
    }else{
      queue.push({
        source:entry.glossSource,
        literals:[],
        rawText:entry.glossSource,
        isGloss:true,
        apply:v=>{entry.gloss=v.replace(/[\r\n]+/g,' ').trim().slice(0,120)}
      })
    }
  }

  const MAX_CONCURRENCY=4
  const runConcurrent=async(tasks,limit=MAX_CONCURRENCY)=>{
    let cursor=0
    const workers=Array.from({length:Math.min(limit,tasks.length)},async()=>{
      while(cursor<tasks.length){
        const idx=cursor++
        signal?.throwIfAborted()
        await tasks[idx]()
      }
    })
    await Promise.all(workers)
  }

  const stripDocWrapper=rawOut=>{
    let s=String(rawOut??'').trim()
    const docWrap=s.match(/^<DOCUMENT>\s*([\s\S]*?)\s*<\/DOCUMENT>$/i)
    if(docWrap)s=docWrap[1].trim()
    const fenceWrap=s.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i)
    if(fenceWrap)s=fenceWrap[1].trim()
    return s
  }

  const runDocQueue=async()=>{
    if(!docQueue.length)return
    const total=docQueue.length
    let completed=0
    onProgress?.({phase:'preparing',done:0,total})

    const runOneDoc=async(item,strict=false,retryMeta={})=>{
      const cacheKey=shaKey('en-doc',item.source)
      if(!strict){
        const hit=cacheGet(cacheKey)
        if(hit!==undefined){
          stats.cachedHits++
          item.apply(hit)
          completed++
          onProgress?.({phase:'preparing',done:completed,total})
          return null
        }
      }
      signal?.throwIfAborted()
      stats.calls++
      let res
      try{
        res=await translateDoc(item.source,{direction:'en',strict,relayMode,userText,...retryMeta})
      }catch(e){
        if(signal?.aborted||e?.name==='AbortError'||/已停止/.test(String(e?.message||''))){
          throw e instanceof Error?e:Error('已停止')
        }
        const err=Error('后台文档翻译失败，已阻止向 Claude Code 发送原始内容：'+(e?.message||'未知错误'))
        err.relayError=true
        err.code='CLAUDE_TRANSLATION_FAILED'
        err.cause=e
        throw err
      }
      signal?.throwIfAborted()
      if(res?.model)stats.model=res.model
      if(Number.isFinite(res?.input))stats.inputTokens+=res.input
      if(Number.isFinite(res?.output))stats.outputTokens+=res.output
      if(Number.isFinite(res?.estimatedUSD))stats.estimatedUSD+=res.estimatedUSD
      const rawOut=typeof res==='string'?res:(typeof res?.text==='string'?res.text:(typeof res?.answer==='string'?res.answer:''))
      const cleaned=stripDocWrapper(rawOut)
      if(!cleaned){
        return {reason:'empty_output',missingTokens:item.expectedTokens,offendingSample:''}
      }
      const missingTokens=item.expectedTokens.filter(tok=>!cleaned.includes(tok))
      if(missingTokens.length){
        return {reason:'missing_placeholder',missingTokens,offendingSample:missingTokens.slice(0,3).join(', ')}
      }
      const chk=inspectClaudeInput(cleaned)
      if(!chk.ok||hasThirdLanguageProse(cleaned)){
        return {reason:chk.reason||'residual',missingTokens:[],offendingSample:chk.sample||cleaned.slice(0,48)}
      }
      cacheSet(cacheKey,cleaned)
      item.apply(cleaned)
      completed++
      onProgress?.({phase:'preparing',done:completed,total})
      return null
    }

    await runConcurrent(docQueue.map(item=>async()=>{
      const fail=await runOneDoc(item,false)
      if(!fail)return
      const retryFail=await runOneDoc(item,true,{missingTokens:fail.missingTokens,offendingSample:fail.offendingSample})
      if(retryFail){
        const sample=retryFail.offendingSample||retryFail.reason
        const err=Error('拦截发送：整篇文档翻译后仍存在中文残留或占位符丢失（'+sample+'），已阻止向 Claude Code 发送。请重试或切换后台翻译模型。')
        err.relayError=true
        err.code='CLAUDE_INPUT_BLOCKED'
        throw err
      }
    }),MAX_CONCURRENCY)
  }

  const runBatch=async(items,strict=false)=>{
    const pending=[]
    const results=new Array(items.length)
    for(let i=0;i<items.length;i++){
      const key=shaKey(strict?'en-strict':'en',items[i].source)
      const hit=cacheGet(key)
      if(hit!==undefined){
        stats.cachedHits++
        results[i]=hit
      }else{
        pending.push({idx:i,key,source:items[i].source})
      }
    }
    if(pending.length){
      if(typeof translate!=='function'){
        const err=Error('后台翻译通道未配置，已阻止向 Claude Code 发送中文内容。')
        err.relayError=true
        err.code='CLAUDE_TRANSLATOR_UNAVAILABLE'
        throw err
      }
      const MAX_BATCH_ITEMS=25
      const MAX_BATCH_CHARS=5500
      const chunks=[]
      let cur=[],curChars=0
      for(const p of pending){
        const len=p.source.length
        if(cur.length&&(cur.length>=MAX_BATCH_ITEMS||curChars+len>MAX_BATCH_CHARS)){
          chunks.push(cur)
          cur=[]
          curChars=0
        }
        cur.push(p)
        curChars+=len
      }
      if(cur.length)chunks.push(cur)
      let doneChunks=0
      if(chunks.length>1&&!docQueue.length)onProgress?.({phase:'preparing',done:0,total:chunks.length})
      await runConcurrent(chunks.map(chunk=>async()=>{
        signal?.throwIfAborted()
        stats.calls++
        let res
        try{
          res=await translate(chunk.map(p=>p.source),{direction:'en',strict,relayMode,userText})
        }catch(e){
          if(signal?.aborted||e?.name==='AbortError'||/已停止/.test(String(e?.message||''))){
            throw e instanceof Error?e:Error('已停止')
          }
          const err=Error('后台翻译失败，已阻止向 Claude Code 发送原始内容：'+(e?.message||'未知错误'))
          err.relayError=true
          err.code='CLAUDE_TRANSLATION_FAILED'
          err.cause=e
          throw err
        }
        signal?.throwIfAborted()
        if(res?.model)stats.model=res.model
        if(Number.isFinite(res?.input))stats.inputTokens+=res.input
        if(Number.isFinite(res?.output))stats.outputTokens+=res.output
        if(Number.isFinite(res?.estimatedUSD))stats.estimatedUSD+=res.estimatedUSD
        const rows=extractTranslationRows(res)
        if(!Array.isArray(rows)||rows.length!==chunk.length){
          const err=Error('后台翻译返回条数不匹配，已阻止向 Claude Code 发送。')
          err.relayError=true
          err.code='CLAUDE_TRANSLATION_INVALID'
          throw err
        }
        for(let j=0;j<chunk.length;j++){
          const translated=rows[j]
          if(typeof translated!=='string'){
            const err=Error('后台翻译返回格式无效，已阻止向 Claude Code 发送。')
            err.relayError=true
            err.code='CLAUDE_TRANSLATION_INVALID'
            throw err
          }
          results[chunk[j].idx]=translated
        }
        doneChunks++
        if(chunks.length>1&&!docQueue.length)onProgress?.({phase:'preparing',done:doneChunks,total:chunks.length})
      }),MAX_CONCURRENCY)
    }

    const failedItems=[]
    for(let i=0;i<items.length;i++){
      const item=items[i]
      const rawTranslated=results[i]
      // Normalize prose punctuation BEFORE restoring shielded inline code, URLs, and identifiers so they are never mutated.
      const normalizedBeforeUnshield=normalizeEnglishPunctuation(rawTranslated)
      const unshielded=unshieldInline(normalizedBeforeUnshield,item.literals)
      if(unshielded===null){
        failedItems.push({item,reason:'placeholder_mismatch'})
        continue
      }
      const check=inspectClaudeInput(unshielded)
      if(!check.ok||hasThirdLanguageProse(unshielded)){
        failedItems.push({item,reason:check.reason||'residual',sample:check.sample||unshielded.slice(0,48)})
        continue
      }
      // Cache only verified clean translations.
      cacheSet(shaKey('en',item.source),rawTranslated)
      item.apply(unshielded)
    }
    return failedItems
  }

  const runQueueWithRetry=async()=>{
    if(!queue.length)return
    let failures=await runBatch(queue,false)
    if(failures.length){
      // One strict retry only for offending items (naming offending spans via strict=true).
      failures=await runBatch(failures.map(f=>f.item),true)
      if(failures.length){
        const sample=failures.map(f=>f.sample||f.reason).filter(Boolean).slice(0,3).join(' / ')
        const err=Error('拦截发送：翻译后仍存在中文残留或占位符异常（'+sample+'），已阻止向 Claude Code 发送。请重试或切换后台翻译模型。')
        err.relayError=true
        err.code='CLAUDE_INPUT_BLOCKED'
        throw err
      }
    }
  }

  await Promise.all([runDocQueue(),runQueueWithRetry()])

  const finalPrompt=renderFinal()+vault.mapBlock()
  // Final mandatory Fail-Closed gate right before handing prompt to Claude Code.
  const finalCheck=inspectClaudeInput(finalPrompt)
  if(!finalCheck.ok){
    const err=Error('拦截发送：最终检查仍发现中文残留（'+finalCheck.sample+'），已阻止向 Claude Code 发送。')
    err.relayError=true
    err.code='CLAUDE_INPUT_BLOCKED'
    err.inspection=finalCheck
    throw err
  }
  return {prompt:finalPrompt,vault,stats,translated:queue.length>0||docQueue.length>0||vault.entries.length>0}
}

// Shield code blocks, inline code, opaque vault tokens (including session-tagged tokens), URLs, paths, calls, and technical identifiers during ZH localization (P2-2).
const ZH_PROTECTED_RE=/```[\s\S]*?(?:```|$)|`[^`\n]+`|AGH_(?:PATH|LIT|CMT|BLOCK)_(?:[A-Z0-9]+_)?\d+(?:\.[A-Za-z0-9]+)?|https?:\/\/[^\s<>"'`“”‘’「」『』,，。！？；：\u3000-\u9fff\uff00-\uffef]+|(?:[\w.-]+\/)+[\w.-]+|\b[\w.]+\([^()\n]*\)|\b(?:Claude Code|Anthropic|DeepSeek|GitHub|Codex|Cursor|Antigravity|AgentHub|[A-Z]{2,}|[a-z]+[A-Z]\w*)\b/g

export function needsChineseLocalization(text,userText=''){
  if(typeof text!=='string'||!text.trim())return false
  const plain=text.replace(ZH_PROTECTED_RE,'')
  if(!plain.trim())return false
  // Natural Japanese (with Kana) also needs Simplified Chinese display localization for the user.
  if(KANA_RE.test(plain))return true
  if(!HAN_RE.test(plain))return /[a-z]{2}/i.test(plain)||THIRD_SCRIPT_RE.test(plain)
  return /(?:\b[a-z]+\s+){3}[a-z]+/i.test(plain)
}

const ARTIFACT_SKIP_KEYS=new Set([
  'id','kind','type','status','priority','theme','palette','layout','color','bg','accent','format','aspect',
  'fps','duration','width','height','geometry','material','file','path','url','verdict','agent','op',
  'selector','property','handoffEn','jobEn','internalEn','session','model','provider'
])

function collectArtifactTextFields(node,out,seen=new Set()){
  if(!node||typeof node!=='object'||seen.has(node))return
  seen.add(node)
  if(Array.isArray(node)){
    for(let i=0;i<node.length;i++){
      if(typeof node[i]==='string'){
        if(needsChineseLocalization(node[i]))out.push({obj:node,key:i})
      }else if(node[i]&&typeof node[i]==='object'){
        collectArtifactTextFields(node[i],out,seen)
      }
    }
    return
  }
  for(const [k,v] of Object.entries(node)){
    if(ARTIFACT_SKIP_KEYS.has(k)||k==='changes'||k==='read'||k==='assertions'||k==='answer')continue
    if(typeof v==='string'){
      if(needsChineseLocalization(v))out.push({obj:node,key:k})
    }else if(v&&typeof v==='object'){
      collectArtifactTextFields(v,out,seen)
    }
  }
}

// Backward-compatible display localization helper (used by setup.mjs and tests).
export async function localizeReply(reply,notes,translate,signal,{userText='',relayMode='chat',allowForeign=false}={}){
  const fields=[]
  const add=(obj,key)=>{
    if(!obj||typeof obj[key]!=='string')return
    if(!needsChineseLocalization(obj[key],userText))return
    const literals=[]
    const source=obj[key].replace(ZH_PROTECTED_RE,v=>'⟦'+(literals.push(v)-1)+'⟧')
    fields.push({obj,key,source,literals})
  }
  if(!allowForeign||!hasExplicitForeignDelivery(userText)){
    add(reply,'answer')
  }
  add(reply,'handoff')
  add(reply.question,'prompt')
  reply.question?.options?.forEach((_,i)=>add(reply.question.options,i))
  add(reply.helpRequest,'question')
  add(reply.helpRequest,'topic')
  for(const assignment of reply.assignments||[]){
    add(assignment,'label')
    add(assignment,'job')
  }
  for(const note of notes||[])add(note,'text')
  if(relayMode==='artifact'&&reply.data&&typeof reply.data==='object'){
    const artTargets=[]
    collectArtifactTextFields(reply.data,artTargets)
    for(const t of artTargets)add(t.obj,t.key)
  }
  if(!fields.length)return {translated:false,calls:0,inputTokens:0,outputTokens:0,estimatedUSD:0,model:''}
  signal?.throwIfAborted()
  reply.translation={status:'failed'}
  const outStats={translated:false,calls:0,inputTokens:0,outputTokens:0,estimatedUSD:0,model:''}
  try{
    const cacheNamespace=allowForeign?'zh-foreign':'zh'
    const pending=[]
    const resolved=new Array(fields.length)
    for(let i=0;i<fields.length;i++){
      const key=shaKey(cacheNamespace,fields[i].source)
      const hit=cacheGet(key)
      if(hit!==undefined)resolved[i]=hit
      else pending.push({idx:i,key,source:fields[i].source})
    }
    if(pending.length){
      outStats.calls++
      const result=await translate(pending.map(p=>p.source),{direction:'zh',userText,relayMode,allowForeign})
      signal?.throwIfAborted()
      if(result?.model)outStats.model=result.model
      for(const k of ['input','output','cache','estimatedUSD']){
        if(Number.isFinite(result?.[k]))reply[k]=(reply[k]||0)+result[k]
      }
      if(Number.isFinite(result?.input))outStats.inputTokens+=result.input
      if(Number.isFinite(result?.output))outStats.outputTokens+=result.output
      if(Number.isFinite(result?.estimatedUSD))outStats.estimatedUSD+=result.estimatedUSD
      const rows=extractTranslationRows(result)
      if(!Array.isArray(rows)||rows.length!==pending.length)return outStats
      for(let j=0;j<pending.length;j++){
        resolved[pending[j].idx]=rows[j]
      }
    }
    const restored=fields.map(({literals,source},i)=>{
      const row=resolved[i]
      if(typeof row!=='string'||(!HAN_RE.test(row)&&!allowForeign))throw Error('未收到中文译文')
      const markers=row.match(/⟦\d+⟧/g)||[]
      if(markers.length!==literals.length||literals.some((_,j)=>!markers.includes('⟦'+j+'⟧')))throw Error('代码占位符已改变')
      cacheSet(shaKey(cacheNamespace,source),row)
      return row.replace(/⟦(\d+)⟧/g,(_,n)=>literals[Number(n)])
    })
    fields.forEach(({obj,key},i)=>{obj[key]=restored[i]})
    if(reply.data&&typeof reply.data==='object'&&typeof reply.data.answer==='string'&&typeof reply.answer==='string'){
      reply.data.answer=reply.answer
    }
    reply.translation={status:'done',model:outStats.model||undefined}
    outStats.translated=true
    return outStats
  }catch{
    signal?.throwIfAborted()
    return outStats
  }
}

// Post-process Claude Code's reply: preserve internal English handoff, translate user-facing fields to Chinese, and restore all reversible local placeholders losslessly.
export async function finalizeClaudeReply({
  reply,
  vault,
  pendingProgress=[],
  translateToZh,
  translateToEn,
  signal,
  relayMode='chat',
  userText='',
  inputStats=null,
  translator=PINNED_TRANSLATOR_AGENT,
  translatorModel=PINNED_TRANSLATOR_MODEL
}={}){
  if(!reply||typeof reply!=='object')return reply
  const rawAnswer=typeof reply.answer==='string'?reply.answer:''
  const rawWasSafe=inspectClaudeInput(rawAnswer).ok

  // Capture internal English representation for teammates and next-turn history before Chinese localization overwrites reply.answer.
  if(typeof reply.handoffEn==='string'&&reply.handoffEn.trim()){
    reply.internalEn=stripPlaceholderMapBlock(vault?vault.restore(reply.handoffEn):reply.handoffEn)
  }else if(rawWasSafe&&rawAnswer.trim()){
    reply.internalEn=stripPlaceholderMapBlock(vault?vault.restore(rawAnswer):rawAnswer)
  }else if(rawAnswer.trim()&&typeof translateToEn==='function'){
    try{
      // Restore with preparedInternal's OWN vault first, strip placeholder map block, then restore outer vault (F15).
      const preparedInternal=await prepareClaudeInput({prompt:rawAnswer,translate:translateToEn,signal,relayMode:'internal',userText,sessionKey:'internal-'+Date.now()})
      const withoutMap=stripPlaceholderMapBlock(preparedInternal.prompt)
      const ownRestored=preparedInternal.vault?preparedInternal.vault.restore(withoutMap):withoutMap
      reply.internalEn=vault?vault.restore(ownRestored):ownRestored
    }catch{}
  }

  let outStats={translated:false,calls:0,inputTokens:0,outputTokens:0,estimatedUSD:0,model:''}
  if(typeof translateToZh==='function'){
    outStats=await localizeReply(reply,pendingProgress,translateToZh,signal,{
      userText,
      relayMode,
      allowForeign:hasExplicitForeignDelivery(userText)
    })
  }

  // Deterministically restore all AGH_* placeholders across answer, code, JSON, paths, assignments, questions, and progress notes.
  if(vault&&vault.entries.length){
    if(typeof reply.answer==='string')reply.answer=vault.restore(reply.answer)
    if(typeof reply.handoff==='string')reply.handoff=vault.restore(reply.handoff)
    if(typeof reply.handoffEn==='string')reply.handoffEn=vault.restore(reply.handoffEn)
    if(typeof reply.internalEn==='string')reply.internalEn=vault.restore(reply.internalEn)
    if(typeof reply.content==='string')reply.content=vault.restore(reply.content)
    if(reply.question)vault.restoreDeep(reply.question)
    if(reply.helpRequest)vault.restoreDeep(reply.helpRequest)
    if(Array.isArray(reply.assignments))vault.restoreDeep(reply.assignments)
    if(reply.data)vault.restoreDeep(reply.data)
    for(const note of pendingProgress||[]){
      if(typeof note?.text==='string')note.text=vault.restore(note.text)
    }
  }

  if(Number.isFinite(inputStats?.inputTokens)&&inputStats.inputTokens>0)reply.input=(reply.input||0)+inputStats.inputTokens
  if(Number.isFinite(inputStats?.outputTokens)&&inputStats.outputTokens>0)reply.output=(reply.output||0)+inputStats.outputTokens
  if(Number.isFinite(inputStats?.estimatedUSD)&&inputStats.estimatedUSD>0)reply.estimatedUSD=(reply.estimatedUSD||0)+inputStats.estimatedUSD

  const inCalls=Number(inputStats?.calls)||0
  const outCalls=Number(outStats?.calls)||0
  const totalCalls=inCalls+outCalls
  const ranOutputTranslation=typeof translateToZh==='function'
  const status=reply.translation?.status==='failed'?'failed':(!ranOutputTranslation&&!inCalls?'skipped':'done')
  reply.translation={
    status,
    translator,
    model:outStats.model||inputStats?.model||translatorModel,
    inputChecked:true,
    inputCalls:inCalls,
    outputCalls:outCalls,
    calls:totalCalls,
    inputTokens:(Number(inputStats?.inputTokens)||0)+(Number(outStats?.inputTokens)||0),
    outputTokens:(Number(inputStats?.outputTokens)||0)+(Number(outStats?.outputTokens)||0),
    estimatedUSD:((Number(inputStats?.estimatedUSD)||0)+(Number(outStats?.estimatedUSD)||0))||undefined,
    cachedHits:Number(inputStats?.cachedHits)||0,
    placeholders:vault?.entries?.length||0
  }
  return reply
}
