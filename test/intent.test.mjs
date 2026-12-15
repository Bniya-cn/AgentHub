import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  SKIP_BROWSE_OPTION,
  PASTE_URL_OPTION,
  buildUrlQuestion,
  extractHttpUrl,
  detectEgoBrowseIntent,
  validateQuestionAnswer,
  resolveTaskBrowsePlan
} from '../questions.mjs'

test('extractHttpUrl：保留完整中文路径并拒绝占位网址与不安全格式',()=>{
  // Preserve full Chinese/Unicode paths, queries, and fragments while stopping at CJK punctuation.
  const zhUrl=new URL('https://example.com/产品/相册').href
  assert.equal(extractHttpUrl('用 Ego 看一下 https://example.com/产品/相册'),zhUrl)
  assert.equal(decodeURIComponent(extractHttpUrl('用 Ego 看一下 https://example.com/产品/相册')),'https://example.com/产品/相册')
  assert.equal(extractHttpUrl('用 Ego 看一下 https://example.com/产品/相册，给我总结'),zhUrl)
  assert.equal(extractHttpUrl('用 Ego 看一下（https://example.com/产品/相册）'),zhUrl)
  assert.equal(extractHttpUrl('用 Ego 看一下“https://example.com/产品/相册”'),zhUrl)
  assert.equal(
    extractHttpUrl('请看 https://example.com/产品/相册?分类=新款#详情。谢谢'),
    new URL('https://example.com/产品/相册?分类=新款#详情').href
  )

  // Stop before directly attached Chinese prose when no path delimiter follows the host.
  assert.equal(extractHttpUrl('用ego打开https://example.com看一下'),'https://example.com/')

  // Preserve existing punctuation handling and balanced parentheses.
  assert.equal(extractHttpUrl('请看 https://example.com/a?b=1。谢谢'),'https://example.com/a?b=1')
  assert.equal(extractHttpUrl('(https://example.com/app)'),'https://example.com/app')
  assert.equal(extractHttpUrl('https://en.wikipedia.org/wiki/Foo_(bar)'),'https://en.wikipedia.org/wiki/Foo_(bar)')

  // Reject input-hint placeholder URLs so they are never auto-visited.
  assert.equal(extractHttpUrl(PASTE_URL_OPTION),'')
  assert.equal(extractHttpUrl('https://...'),'')
  assert.equal(extractHttpUrl('https://.../'),'')
  assert.equal(extractHttpUrl('https://.../path'),'')
  assert.equal(extractHttpUrl('https://…'),'')
  assert.equal(extractHttpUrl('http://...'),'')
  assert.equal(extractHttpUrl('https://example...'),'')
  assert.equal(extractHttpUrl('https://example.com/...'),'')
  assert.equal(extractHttpUrl('https://example.com/…'),'')
  assert.equal(extractHttpUrl('输入 https:// 网页地址，或直接回复…'),'')

  // Skip an earlier placeholder token and extract a subsequent valid URL.
  assert.equal(extractHttpUrl('格式如 https://...，真实网址 https://example.org/产品/相册'),new URL('https://example.org/产品/相册').href)

  // Reject userinfo, backslashes, and non-http(s) schemes.
  assert.equal(extractHttpUrl('https://user:pass@example.com/secret'),'')
  assert.equal(extractHttpUrl('https://@example.com/secret'),'')
  assert.equal(extractHttpUrl('https://example.com\\path'),'')
  assert.equal(extractHttpUrl('file:///etc/passwd'),'')
  assert.equal(extractHttpUrl('javascript:alert(1)'),'')
})

test('detectEgoBrowseIntent：修正否定/故障排查误判，支持中文路径与有无 URL 的显式打开网站',()=>{
  // Negated or discuss-only instructions must not trigger browsing.
  assert.deepEqual(
    detectEgoBrowseIntent('不要使用Ego打开 https://example.com/，只讨论方案'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('不用Ego打开 https://example.com/'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('别用 ego 看看 updream'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('不要打开网站 https://example.org/'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('暂不访问 https://example.org/，先讨论'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent("don't use ego to open https://example.com/"),
    {explicit:false,url:''}
  )

  // Past-failure troubleshooting and meta questions about Ego must not trigger browsing.
  assert.deepEqual(
    detectEgoBrowseIntent('我上次Ego浏览任务没有完成，怎么解决？'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('上次用 Ego 浏览 https://example.com/ 没有完成，怎么解决？'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('刚才 Ego 打开网页超时了怎么办？'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('ego.mjs 源码怎么组织的'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('参考 https://example.com 写一段文案'),
    {explicit:false,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('欢迎访问网站 https://example.org/'),
    {explicit:false,url:''}
  )

  // Explicit Ego browse with Chinese path preserves full path.
  assert.deepEqual(
    detectEgoBrowseIntent('用 Ego 看一下 https://example.com/产品/相册'),
    {explicit:true,url:new URL('https://example.com/产品/相册').href}
  )

  // Explicit site-open requests work both with and without an explicit URL.
  assert.deepEqual(
    detectEgoBrowseIntent('请打开网站 https://example.org/'),
    {explicit:true,url:'https://example.org/'}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('请打开网站'),
    {explicit:true,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('请打开该网站 https://example.org/产品/相册'),
    {explicit:true,url:new URL('https://example.org/产品/相册').href}
  )

  // Explicit Ego browse without URL still asks the user instead of fabricating a domain.
  assert.deepEqual(
    detectEgoBrowseIntent('你们谁试试去用ego看看updream'),
    {explicit:true,url:''}
  )

  // Legacy positive cases and unrelated negations remain supported.
  assert.deepEqual(
    detectEgoBrowseIntent('用 ego 打开 https://example.com/app，看看体验'),
    {explicit:true,url:'https://example.com/app'}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('用 Ego 打开 https://example.com/，不要改动页面'),
    {explicit:true,url:'https://example.com/'}
  )

  // Placeholder https://... must never become an auto-browse target URL.
  assert.deepEqual(
    detectEgoBrowseIntent('用 Ego 打开 https://...'),
    {explicit:true,url:''}
  )
  assert.deepEqual(
    detectEgoBrowseIntent('请打开网站 https://.../'),
    {explicit:true,url:''}
  )
})

test('validateQuestionAnswer 与 browse 计划：明确不访问/仅讨论覆盖 URL，拒绝占位提示',()=>{
  const urlQ=buildUrlQuestion({id:'q-1',agent:'cursor',at:1})

  // Explicit no-browse / discuss-only in answer overrides any embedded URL.
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'不要访问 https://example.com/，仅讨论方案'),
    {answer:'不要访问 https://example.com/，仅讨论方案',url:'',skipBrowse:true}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'不要使用Ego打开 https://example.com/，只讨论方案'),
    {answer:'不要使用Ego打开 https://example.com/，只讨论方案',url:'',skipBrowse:true}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'仅讨论方案，参考 https://example.com/'),
    {answer:'仅讨论方案，参考 https://example.com/',url:'',skipBrowse:true}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'跳过实际访问 https://example.com/'),
    {answer:'跳过实际访问 https://example.com/',url:'',skipBrowse:true}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'仅讨论（不读网页）'),
    {answer:'仅讨论（不读网页）',url:'',skipBrowse:true}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,SKIP_BROWSE_OPTION),
    {answer:SKIP_BROWSE_OPTION,url:'',skipBrowse:true}
  )

  // Valid URL answers (including Chinese paths and non-skip prose) extract the full URL.
  const zhUrl=new URL('https://example.com/产品/相册').href
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'https://example.com/产品/相册'),
    {answer:'https://example.com/产品/相册',url:zhUrl,skipBrowse:false}
  )
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'https://example.com/产品/相册 请直接分析页面'),
    {answer:'https://example.com/产品/相册 请直接分析页面',url:zhUrl,skipBrowse:false}
  )

  // Soft skip replies without a URL remain supported.
  assert.deepEqual(
    validateQuestionAnswer(urlQ,'没有网址'),
    {answer:'没有网址',url:'',skipBrowse:true}
  )

  // Input-hint placeholders and unsafe schemes are rejected.
  for(const bad of [
    PASTE_URL_OPTION,
    'https://...',
    'https://.../',
    'https://…',
    '请在下方输入 https://...',
    'https://example.com/...',
    '输入 https:// 网页地址，或直接回复…',
    'file:///etc/passwd',
    'updream'
  ]){
    assert.throws(()=>validateQuestionAnswer(urlQ,bad),/http|网址/)
  }

  // resolveTaskBrowsePlan stays consistent with intent detection and answer precedence.
  assert.deepEqual(
    resolveTaskBrowsePlan({mode:'chat',text:'不要使用Ego打开 https://example.com/，只讨论方案',answers:[]}),
    {action:'none'}
  )
  assert.deepEqual(
    resolveTaskBrowsePlan({mode:'chat',text:'请打开网站 https://example.org/',answers:[]}),
    {action:'browse',url:'https://example.org/'}
  )
  assert.deepEqual(
    resolveTaskBrowsePlan({mode:'chat',text:'请打开网站',answers:[]}),
    {action:'ask_url'}
  )
  assert.deepEqual(
    resolveTaskBrowsePlan({mode:'chat',text:'你们谁试试去用ego看看updream',answers:[]}),
    {action:'ask_url'}
  )
  assert.deepEqual(
    resolveTaskBrowsePlan({
      mode:'chat',
      text:'你们谁试试去用ego看看updream',
      answers:[{id:'q-1',agent:'cursor',prompt:urlQ.prompt,answer:'不要访问 https://example.com/，仅讨论方案',at:2}]
    }),
    {action:'skipped'}
  )
  assert.deepEqual(
    resolveTaskBrowsePlan({
      mode:'chat',
      text:'你们谁试试去用ego看看updream',
      answers:[{id:'q-1',agent:'cursor',prompt:urlQ.prompt,answer:'https://example.com/产品/相册',at:2}]
    }),
    {action:'browse',url:zhUrl}
  )
})
