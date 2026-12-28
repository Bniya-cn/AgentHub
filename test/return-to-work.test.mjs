import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../public/hub100.js'

const room='claude',conversationId='blue'
const source={id:'s',room,conversationId,lead:room,status:'done',text:'边框示例，边框和 (a+b) 🪐',at:12,
  runs:[{id:'r',agent:room,answer:'CSS: 12px → 30px',thinking:'unlisted needle',activity:[{text:'unlisted needle'}]}],
  answers:[{id:'prev',answer:'最小范围',prompt:'允许哪些范围？',at:10}],refs:[{name:'unlisted needle'}]}
const child={id:'x',room:'codex',lead:'codex',at:24,status:'question',text:'执行圆角',
  replyOrigin:{taskId:'s',runId:'r',room,conversationId},question:{id:'q',prompt:'哪种蓝色？',options:['indigo']},runs:[{id:'rc',agent:'codex',answer:'12px'}]}
const other={...source,id:'b',conversationId:'red',text:'unlisted needle',runs:[]}
const legacy={id:'l',room,status:'done',at:2,lead:room,text:'legacy only',runs:[]}
const tasks=[source,other,child,legacy]
const project={id:'p',conversations:[{id:'blue',room,title:'蓝色'},{id:'red',room,title:'红色'}],tasks}
const item={projectId:'p',room,conversationId,taskId:'x',status:'question',questionId:'q',at:24}

test('Find exact literal text and preserve field offsets for repeated, Unicode and linked results',()=>{
 const matches=q=>ui.conversationMatches(tasks,room,conversationId,q).hits
 assert.deepEqual(matches('边框').map(h=>[h.taskId,h.kind,h.start,h.end]),[['s','message',0,2],['s','message',5,7]])
 assert.deepEqual(matches('12PX').map(h=>[h.taskId,h.runId,h.kind]),[['s','r','reply'],['x','rc','reply']])
 assert.equal(matches('(a+b)').length,1)
 assert.equal(matches('🪐')[0].end-matches('🪐')[0].start,2)
 assert.equal(matches('圆角')[0].kind,'excerpt')
 assert.equal(matches('蓝色')[0].kind,'question')
 assert.deepEqual(matches('范围').map(h=>h.kind),['pastQuestion','pastAnswer'])
 assert.equal(matches('unlisted needle').length,0)
 assert.equal(matches('legacy only').length,0)
 assert.equal(matches('     ').length,0)
 assert.equal(ui.conversationMatches(tasks,room,'','legacy only').hits[0].taskId,'l')
 assert.equal(ui.conversationMatches(tasks,'codex','','圆角').hits.length,0)
})
test('Use rendered text for markdown boundaries, cap expensive result lists and return no full answer',()=>{
 const raw={...source,text:'a **b** 中文',runs:[],answers:[]}
 const result=ui.conversationMatches([raw],room,conversationId,'a b',s=>s.replaceAll('**',''))
 assert.equal(result.hits[0].end,3)
 const many=ui.conversationMatches([{...raw,text:'a'.repeat(5200)}],room,conversationId,'a')
 assert.equal(many.hits.length,500)
 assert.equal(many.limited,true)
 assert.ok(!JSON.stringify(many.hits[0]).includes('aaaaaaaaaa'))
})
test('Activity routes to the original private thread with the actual child and exact question, never another owner',()=>{
 const dest=ui.activityDestination(project,item)
 assert.equal(dest.task.id,'x')
 assert.equal(dest.stale,false)
 assert.equal(dest.question,true)
 for(const patch of [{projectId:'p2'},{room:'codex'},{conversationId:'red'},{taskId:'l'}])assert.equal(ui.activityDestination(project,{...item,...patch}),null)
 for(const patch of [{status:'done',question:null},{question:{...child.question,id:'other'}}]){
   const stale=ui.activityDestination({...project,tasks:[source,{...child,...patch}]},item)
   assert.equal(stale.stale,true)
   assert.equal(stale.question,false)
 }
 for(const p of [{...project,tasks:[child]},{...project,conversations:[]},{...project,tasks:[{...source,runs:[]},child]}])assert.equal(ui.activityDestination(p,item),null)
 const ordinary={projectId:'p',taskId:'l',room,status:'done'}
 assert.equal(ui.activityDestination(project,ordinary).task,legacy)
 const write={...legacy,sandboxEdit:{written:2,undone:5}}
 assert.equal(ui.activityDestination({...project,tasks:[write]},{...ordinary,outcome:'written'}).stale,true)
})
test('Refresh local state without collecting foreign titles or requiring a schema upgrade',()=>{
 const groups=ui.activityGroups({project})
 assert.equal(groups.pending.length,1)
 assert.equal(groups.pending[0].taskId,'x')
 assert.equal(groups.pending[0].room,room)
 assert.equal(groups.pending[0].questionId,'q')
 assert.ok(!JSON.stringify(groups).includes('unlisted needle'))
 const old=ui.activityGroups({project:{...project,tasks:[{...legacy,status:'waiting',room:'group'}]}})
 assert.equal(old.pending.length,1)
 const known={pending:[item],running:[],recent:[]}
 assert.deepEqual(ui.activityGroups({project,activity:known}),known)
})
test('Resume restores only matching local task identifiers, not old approvals or a mismatched conversation',()=>{
 const location={room,conversationId,taskId:'x',anchorId:'s',offset:-44,signature:'irrelevant'}
 assert.deepEqual(ui.readingPlace(project,location),{room,conversationId,taskId:'x',anchorId:'s',offset:-44})
 assert.deepEqual(ui.readingPlace(project,{room}),{room,conversationId:''})
 assert.equal(ui.readingPlace(project,{room:'unknown'}),null)
 assert.equal(ui.readingPlace(project,{...location,conversationId:'missing'}),null)
 assert.deepEqual(ui.readingPlace(project,{...location,taskId:'b',anchorId:'l'}),{room,conversationId})
 assert.deepEqual(ui.readingPlace(project,{...location,offset:Infinity}),{room,conversationId,taskId:'x',anchorId:'s',offset:0})
})
test('Limit the walkthrough to the isolated demo and never replace an existing draft or resolve an ambiguous project',()=>{
 const projects=[{id:'v',name:'VCT · 网页示例'},{id:'d',name:'回执与撤回 · 模拟工程'},{id:'b',name:'设计验证 · 本机模拟'}]
 for (const setup of [{},{trial:true},{simulation:true}]) assert.equal(ui.offlineExamples({setup,projects}),null)
 const state={setup:{trial:true,simulation:true},projects}
 assert.deepEqual(ui.offlineExamples(state),{demo:'d',vct:'v',basic:'b'})
 assert.equal(ui.offlineExamples({...state,projects:[...projects,projects[0]]}).vct,null)
 assert.equal(ui.exampleDraft(state,'d','claude',''),'把样例圆角改到 30px')
 for (const args of [['v','claude',''],['d','codex',''],['d','claude','existing'],['d','group','']])assert.equal(ui.exampleDraft(state,...args),null)
})
test('Only new background outcomes are marked and reading the owner leaves other rooms and projects alone',()=>{
 const tracker=ui.createResultTracker()
 const event=(id,projectId='p',cid='blue',at=10)=>({taskId:id,projectId,room:'claude',conversationId:cid,status:'done',at})
 const old=event('old'),a=event('1','p','blue',12),b=event('2','p','red',11),c=event('1','q','blue',13)
 tracker.observe([old])
 assert.equal(tracker.size,0)
 tracker.observe([c,a,b,old])
 assert.equal(tracker.count('p','claude','blue'),1)
 assert.equal(tracker.count('p','claude'),2)
 tracker.read('p','claude','blue')
 assert.equal(tracker.size,2)
 tracker.observe([a,b,c,old])
 assert.equal(tracker.has(a),false)
 assert.equal(tracker.has(b),true)
 assert.equal(tracker.has(c),true)
 tracker.observe([c,{...b,status:'stopped'},event('older','q','blue',2)])
 assert.equal(tracker.size,1)
 tracker.read('q','claude','blue')
 assert.equal(tracker.size,0)
})
test('Keep-list removes only selected composer items and preserves manual zero',()=>{
 const refs=[{kind:'skill',name:'project:test'},{kind:'upload',name:'card.css',body:'a'}]
 const manual={mode:'manual',skills:['codex-frontend-ui']}
 assert.deepEqual(ui.keepMaterials(manual,refs,['r1']),{choice:{mode:'manual',skills:[]},refs:[refs[1]]})
 assert.deepEqual(ui.keepMaterials(manual,refs,['p0','r0']),{choice:manual,refs:[refs[0]]})
 assert.equal(ui.keepMaterials({mode:'auto',skills:[]},refs,[]).choice.mode,'auto')
 assert.equal(refs.length,2)
})
