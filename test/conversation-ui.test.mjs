import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../public/hub100.js'

test('Private navigation keeps original history distinct, restores surviving owners only',()=>{
  const p={id:'p',conversations:[{id:'a',room:'claude',title:'A'},{id:'b',room:'claude',title:'B'}]}
  assert.equal(ui.composerKey('p','claude'),'p:claude')
  const a=ui.composerKey('p','claude','a')
  assert.notEqual(a,ui.composerKey('p','claude','b'))
  assert.notEqual(a,ui.composerKey('q','claude','a'))
  const rows=[{room:'claude'},{room:'claude',conversationId:'a'},{room:'claude',conversationId:'b'},{room:'group'}]
  assert.deepEqual(rows.filter(t=>ui.inConversation(t,'claude','a')),[rows[1]])
  assert.deepEqual(rows.filter(t=>ui.inConversation(t,'claude','')),[rows[0]])
  assert.equal(ui.validConversation(p,'claude','b'),true)
  assert.equal(ui.validConversation(p,'codex','b'),false)
  assert.equal(ui.validConversation(p,'group','b'),false)
  assert.equal(ui.validConversation(p,'claude','missing'),false)
  assert.equal(ui.validConversation(p,'unknown',''),false)
  assert.equal(ui.validConversation(p,'group',''),true)
})
test('Manual zero stays explicit after deselection, removal and conversion to an explicit reference',()=>{
  const manual={mode:'manual',skills:['guide']}
  for(const state of [ui.effectivePluginChoice(manual,[],[]),ui.effectivePluginChoice(manual,['guide'],[{kind:'skill',name:'guide'}]),ui.effectivePluginChoice({mode:'manual',skills:[]},[],[])]){
    assert.deepEqual(ui.pluginSendFields(state),{pluginSelection:{mode:'manual',skills:[]}})
  }
  assert.deepEqual(ui.pluginSendFields(ui.effectivePluginChoice(manual,['guide'],[])),{pluginSelection:manual})
  assert.deepEqual(ui.pluginSendFields({mode:'none',skills:[]}),{pluginSelection:{mode:'none',skills:[]}})
  assert.deepEqual(ui.pluginSendFields(ui.effectivePluginChoice(null,[],[])),{})
  assert.deepEqual(ui.pluginSendFields({mode:'auto',skills:[]},true),{pluginSelection:{mode:'auto',skills:[]}})
})
test('Pending replies clear only the matching draft revision, including A to B to A',()=>{
  const s=ui.createComposerStore()
  const k='p:claude:a',b='p:claude:b'
  s.write(k,'same');s.write(b,'same')
  const a=s.capture(k)
  s.write(k,'revised');s.write(k,'same')
  assert.equal(s.settle(a),false)
  assert.equal(s.read(k),'same')
  const next=s.capture(k)
  assert.equal(s.settle(next),true)
  assert.equal(s.read(k),'')
  assert.equal(s.read(b),'same')
  assert.equal(s.settle(next),false)
  const unavailable={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')},removeItem(){throw Error('blocked')}}
  const ram=ui.createComposerStore(unavailable)
  ram.write('x','ok')
  assert.equal(ram.read('x'),'ok')
})

test('A reload never turns an explicit empty or disabled selection into automatic matching',()=>{
  const raw = new Map()
  const storage = {getItem:k=>raw.get(k),setItem:(k,v)=>raw.set(k,v),removeItem:k=>raw.delete(k)}
  const before = ui.createPluginDrafts(storage)
  before.set('p:claude:a',{mode:'manual',skills:[]})
  before.set('p:claude:b',{mode:'none',skills:[]})
  before.set('p:claude:c',{mode:'manual',skills:['guide'],body:'do not persist'})
  const after = ui.createPluginDrafts(storage)
  assert.deepEqual(after.get('p:claude:a'),{mode:'manual',skills:[]})
  assert.deepEqual(after.get('p:claude:b'),{mode:'none',skills:[]})
  assert.deepEqual(after.get('p:claude:c'),{mode:'manual',skills:['guide']})
  assert.equal(JSON.stringify(Array.from(raw.values())).includes('do not persist'),false)
  after.delete('p:claude:a')
  assert.equal(ui.createPluginDrafts(storage).get('p:claude:a'),undefined)
})

test('Two windows editing the same thread cannot delete a newer text or guide, including same-value edits',()=>{
  const map=new Map(), storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
  const a=ui.createComposerStore(storage), b=ui.createComposerStore(storage), key='p:codex:a'
  const pa=ui.createPluginDrafts(storage),pb=ui.createPluginDrafts(storage)
  a.write(key,'same')
  pa.set(key,{mode:'manual',skills:[]})
  const sent=a.capture(key)
  b.write(key,'different',true)
  b.write(key,'same',true)
  pb.set(key,{mode:'none',skills:[]})
  assert.equal(a.settle(sent),false)
  assert.equal(pa.isCurrent(key),false)
  assert.equal(ui.createComposerStore(storage).read(key),'same')
  assert.deepEqual(ui.createPluginDrafts(storage).get(key),{mode:'none',skills:[]})
})
test('A retried task restores only its own plugin and reference intent, never another draft or old permissions',()=>{
  const t={text:'demo',refs:[],localAccessOverride:'workspace-write',plugins:{mode:'manual',skills:[]}}
  assert.deepEqual(ui.replayDraft(t),{text:'demo',refs:[],plugins:{mode:'manual',skills:[]},needsTarget:false})
  const mix={...t,refs:[{kind:'skill',name:'one'}],plugins:{mode:'manual',skills:[{source:'manual',name:'one'},{source:'selected',name:'two'}]}}
  assert.deepEqual(ui.replayDraft(mix).plugins,{mode:'manual',skills:['two']})
  const stale={...t,text:'Move title\n\n[网页微调 · 尚未写入]\nFeatureCard · 圆角 12px → 30px · 仅当前调用处 · fixtures/react-playground/src/pages/HomePage.tsx:41:9\n保持其余实例和共享定义不变。若无法只调整此处，请停止并说明。'}
  assert.equal(ui.replayDraft(stale).needsTarget,true)
  assert.equal(ui.replayDraft(stale).text,'Move title')
})
