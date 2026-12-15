import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  pickHostAgent,
  pickPeerAgent,
  normalizeTeamConfig,
  safeHttpUrl,
  normalizeTaskBrowse
} from '../public/hub100.js'

test('normalizeTeamConfig keeps claude-only seats untouched with empty lead',()=>{
  const res=normalizeTeamConfig({lead:'claude',seats:[{agent:'claude',focus:''}]})
  assert.deepEqual(res,{
    lead:'',
    strategy:'auto',
    seats:[{agent:'claude',focus:''}],
    draft:false
  })

  // Even when council members are available, unselected members must never be added silently.
  const withAvail=normalizeTeamConfig(
    {lead:'claude',seats:[{agent:'claude',focus:'  unit tests  '}],strategy:'all',draft:true},
    {cursor:true,codex:true,antigravity:true,claude:true}
  )
  assert.deepEqual(withAvail,{
    lead:'',
    strategy:'all',
    seats:[{agent:'claude',focus:'unit tests'}],
    draft:true
  })
})

test('normalizeTeamConfig replaces ineligible lead only from seated council members',()=>{
  const onlyAntigravity=normalizeTeamConfig(
    {lead:'claude',seats:[{agent:'claude',focus:''},{agent:'antigravity',focus:'ui'}]},
    {cursor:true,codex:true,antigravity:false}
  )
  assert.equal(onlyAntigravity.lead,'antigravity')
  assert.deepEqual(onlyAntigravity.seats.map(s=>s.agent),['claude','antigravity'])

  // Respect Cursor > Codex > Antigravity priority among seated council members.
  const byPriority=normalizeTeamConfig({
    lead:'claude',
    seats:[{agent:'antigravity',focus:''},{agent:'codex',focus:''},{agent:'claude',focus:''}]
  })
  assert.equal(byPriority.lead,'codex')
  assert.deepEqual(byPriority.seats.map(s=>s.agent),['antigravity','codex','claude'])

  // Respect availability within seated council members without pulling in unseated Cursor.
  const byAvail=normalizeTeamConfig(
    {lead:'claude',seats:[{agent:'codex',focus:''},{agent:'antigravity',focus:''},{agent:'claude',focus:''}]},
    {cursor:true,codex:false,antigravity:true}
  )
  assert.equal(byAvail.lead,'antigravity')
  assert.deepEqual(byAvail.seats.map(s=>s.agent),['codex','antigravity','claude'])
})

test('normalizeTeamConfig never silently adds an unseated lead into seats',()=>{
  const unseatedWithFallback=normalizeTeamConfig(
    {lead:'cursor',seats:[{agent:'codex',focus:'code'},{agent:'claude',focus:'tests'}]},
    {cursor:true,codex:true}
  )
  assert.equal(unseatedWithFallback.lead,'codex')
  assert.deepEqual(unseatedWithFallback.seats.map(s=>s.agent),['codex','claude'])

  const unseatedWithoutFallback=normalizeTeamConfig(
    {lead:'cursor',seats:[{agent:'claude',focus:''}]},
    {cursor:true}
  )
  assert.equal(unseatedWithoutFallback.lead,'')
  assert.deepEqual(unseatedWithoutFallback.seats.map(s=>s.agent),['claude'])

  const validSeated=normalizeTeamConfig(
    {lead:'antigravity',seats:[{agent:'cursor',focus:''},{agent:'antigravity',focus:''}]},
    {cursor:true,antigravity:false}
  )
  assert.equal(validSeated.lead,'antigravity')
  assert.deepEqual(validSeated.seats.map(s=>s.agent),['cursor','antigravity'])
})

test('normalizeTeamConfig keeps explicit empty seats empty and initializes missing config',()=>{
  const explicitEmpty=normalizeTeamConfig({lead:'claude',seats:[]},{cursor:true,codex:true})
  assert.deepEqual(explicitEmpty,{lead:'',strategy:'auto',seats:[],draft:false})

  const missing=normalizeTeamConfig(null,{cursor:false,codex:true,antigravity:true})
  assert.equal(missing.lead,'codex')
  assert.deepEqual(missing.seats.map(s=>s.agent),['codex','claude','cursor','antigravity'])
})

test('pickHostAgent respects exclusion, allowed scope, and never picks claude',()=>{
  assert.equal(pickHostAgent('claude'),'cursor')
  assert.equal(pickHostAgent('claude',{cursor:false,codex:true,antigravity:true}),'codex')
  assert.equal(pickHostAgent('claude',{cursor:false,codex:false,antigravity:true}),'antigravity')

  // Return empty string when every council member is excluded rather than violating exclude.
  assert.equal(pickHostAgent('cursor',{cursor:true,codex:true,antigravity:true},['cursor','codex','antigravity']),'')
  assert.equal(pickPeerAgent('cursor','',{cursor:true},['codex','antigravity']),'')

  // Restrict selection to explicit allowed roster when provided.
  assert.equal(pickHostAgent('claude',{cursor:true,codex:true,antigravity:true},[],['claude']),'')
  assert.equal(pickHostAgent('cursor',{cursor:true,codex:true},[],['claude']),'')
  assert.equal(pickHostAgent('cursor',{cursor:true,codex:true},[],['codex','claude']),'codex')
  assert.equal(pickHostAgent('claude',{cursor:true,codex:false,antigravity:true},[],['codex','antigravity','claude']),'antigravity')
  assert.equal(pickHostAgent('antigravity',{cursor:true,codex:true},[],['codex','antigravity']),'antigravity')
  assert.equal(pickHostAgent('claude',{cursor:true},[],[]),'')
})

test('safeHttpUrl rejects userinfo and preserves clean http(s) links',()=>{
  const rejected=[
    'https://user:pass@example.com/path',
    'http://user@example.com/path',
    'https://:pass@example.com/',
    'https://user:@example.com/',
    'https://@example.com/path',
    'https://:@example.com/path',
    'https://trusted.com@evil.com/login',
    'https://user%40a:p%40ss@example.com/',
    'https://\t@example.com/',
    'https://user\n@example.com/',
    'https://u:p@[::1]:8080/',
    'https:@example.com/path',
    'javascript:alert(1)',
    'ftp://example.com/file'
  ]
  for(const raw of rejected){
    assert.equal(safeHttpUrl(raw),'',`expected rejection for ${JSON.stringify(raw)}`)
  }

  assert.equal(safeHttpUrl('https://example.com/docs'),'https://example.com/docs')
  assert.equal(safeHttpUrl('http://localhost:3000/a?email=a@b.com#sec@1'),'http://localhost:3000/a?email=a@b.com#sec@1')
  assert.equal(safeHttpUrl('https://example.com/@alice/post'),'https://example.com/@alice/post')
  assert.equal(safeHttpUrl('https://[::1]:8080/@profile'),'https://[::1]:8080/@profile')

  // Verify browse source normalization strips unsafe userinfo hrefs.
  const browse=normalizeTaskBrowse([
    {url:'https://secret:token@example.com/private',title:'blocked'},
    {url:'https://example.com/@public',title:'allowed'}
  ])
  assert.equal(browse[0].safeUrl,'')
  assert.equal(browse[1].safeUrl,'https://example.com/@public')
})
