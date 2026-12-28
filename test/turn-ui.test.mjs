import test from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../public/hub100.js'

test('Conversation model settings stay inside their owner and fall back without changing defaults',()=>{
 const cfg={project:{claude:{model:'claude-opus'}},global:{claude:{model:'claude-sonnet'},codex:{model:'gpt'}}}
 const overrides={claude:{model:'claude-original'},A:{model:'claude-sonnet',effort:'high'}}
 const baseline=structuredClone(cfg)
 assert.deepEqual(ui.privateModelChoice(cfg,overrides,'claude','A'),{model:'claude-sonnet',effort:'high'})
 assert.equal(ui.privateModelChoice(cfg,overrides,'claude','B').model,'claude-opus')
 assert.equal(ui.privateModelChoice(cfg,overrides,'claude','').model,'claude-original')
 assert.equal(ui.privateModelChoice(cfg,overrides,'codex','C').model,'gpt')
 assert.deepEqual(cfg,baseline)
})
test('Never label a requested model as a reported one without provider evidence',()=>{
 for(const r of [{requestedModel:'requested',model:'other'},{modelReported:true},{modelReported:false,model:'guess'}]){
  assert.equal(ui.confirmedModel(r),'未回报')
 }
 assert.equal(ui.confirmedModel({modelReported:true,model:'actual',requestedModel:'wanted'}),'actual')
})
test('A send preview must still match the conversation, inputs and generation even if the text was restored',()=>{
 const msg={id:'p',text:'t',room:'claude',conversationId:'a',lead:'claude',mode:'chat',pluginSelection:{mode:'manual',skills:[]}}
 const proof=ui.reviewedTurn(msg,3,'test-proof')
 assert.equal(ui.verifyReviewedTurn(proof,msg,3),'test-proof')
 for(const change of [{conversationId:'b'},{text:'edited'},{refs:[{kind:'file',name:'readme.md'}]},{pluginSelection:{mode:'auto',skills:[]}},{lead:'codex'}]){
  assert.throws(()=>ui.verifyReviewedTurn(proof,{...msg,...change},3))
 }
 assert.throws(()=>ui.verifyReviewedTurn(proof,msg,5))
 assert.throws(()=>ui.reviewedTurn(msg,3,''))
 assert.deepEqual(ui.turnSourceLabels({mode:'manual',skills:[{source:'manual'}]}),'手动 0 项 · 另有 1 项明确引用')
 assert.deepEqual(ui.turnSourceLabels({mode:'none',skills:[]}),'本次不用插件')
 assert.deepEqual(ui.turnSourceLabels({mode:'auto',enabled:false,skills:[]}),'项目已关闭自动匹配')
})
