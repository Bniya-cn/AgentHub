import {createServer} from 'node:http'
import {readFileSync,statSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {catalog,readRef,folder} from './refs.mjs'
import {inspectWorkspace} from './workspace.mjs'
import {inspectEgo} from './ego.mjs'
import {Hub} from './hub.mjs'
import {availability,connections,readQuota} from './agents.mjs'
import {randomUUID} from 'node:crypto'

const port=Number(process.env.AGENTHUB_PORT||48739)
const root=process.env.AGENTHUB_DATA||(process.platform==='win32'
  ?join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'AgentHub','Data')
  :join(homedir(),'Library','Application Support','AgentHub-M2'))
const host='127.0.0.1:'+port
const origin='http://'+host
const epoch=randomUUID()
const webhook=process.env.AGENTHUB_GROK_URL
const key=process.env.AGENTHUB_GROK_KEY
const grokReady=Boolean(key&&webhook&&URL.canParse(webhook)&&new URL(webhook).protocol==='https:')
let hub
const assets=new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/diff.js',['diff.js','text/javascript']],['/style.css',['style.css','text/css']],['/vct-embed.js',['vct-embed.js','text/javascript']],['/vct-embed.css',['vct-embed.css','text/css']]])
const app=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-src http://127.0.0.1:*; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'")
  res.setHeader('X-Content-Type-Options','nosniff')
  const json=data=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data))}
  try{
    if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin){
      res.writeHead(403);res.end();return
    }
    const url=new URL(req.url,origin)
    const asset=assets.get(url.pathname)
    if(asset&&req.method==='GET'){
      res.setHeader('Content-Type',asset[1]+'; charset=utf-8')
      return res.end(readFileSync(new URL('./public/'+asset[0],import.meta.url)))
    }
    if(url.pathname==='/health')return json({app:'AgentHub-M4',epoch})
    if(req.method==='GET'&&url.pathname==='/api/picture'&&req.headers['sec-fetch-site']==='same-origin'){
      const data=hub.artwork(url.searchParams.get('id'),url.searchParams.get('task'))
      res.writeHead(200,{'Content-Type':'image/png','Cross-Origin-Resource-Policy':'same-origin'})
      res.end(data);return
    }
    if(req.method==='GET'&&url.pathname==='/api/evidence'&&req.headers['sec-fetch-site']==='same-origin'){
      const data=hub.evidence(url.searchParams.get('id'),url.searchParams.get('task'),url.searchParams.get('file'))
      res.writeHead(200,{'Content-Type':'image/png','Cross-Origin-Resource-Policy':'same-origin'})
      res.end(data);return
    }
    if(req.headers['x-agenthub']!=='local'){res.writeHead(403);res.end();return}
    if(req.method==='GET'&&['/api/catalog','/api/reference'].includes(url.pathname)){
      const p=hub.project(url.searchParams.get('id'))
      if(url.pathname==='/api/catalog'){
        const dir=folder(root,p.id)
        return json({...catalog(p,{root}),workspaceInfo:dir?inspectWorkspace(dir):null,ego:inspectEgo()})
      }
      return json(readRef(p,url.searchParams.get('kind'),url.searchParams.get('name'),{root}))
    }
    if(url.pathname==='/api/state'&&req.method==='GET'){
      const board=join(root,'team-run.json')
      const stamp=statSync(board,{throwIfNoEntry:false})?.mtimeMs
      const rev=epoch+':'+hub.revision+':'+(stamp||0)
      if(url.searchParams.get('rev')===rev)return json({same:true})
      const projects=hub.list(),id=url.searchParams.get('id')||projects[0].id
      let team
      if(stamp){
        try{
          const record=JSON.parse(readFileSync(board,'utf8'))
          if(Array.isArray(record.runs)) team=record
        }catch{}
      }
      return json({rev,projects,project:hub.get(id),available:availability(),connections,grokReady,ego:inspectEgo(),team})
    }
    if(req.method!=='POST'||url.pathname!=='/api/action'||!req.headers['content-type']?.startsWith('application/json')){
      res.writeHead(404);res.end();return
    }
    const chunks=[];let length=0
    for await(const chunk of req){length+=chunk.length;if(length>680000)throw Error('内容过长');chunks.push(chunk)}
    const body=JSON.parse(Buffer.concat(chunks).toString())
    const {action,id,task}=body
    if(action==='create')return json({id:hub.create(body.name,body.sample===true,body.code===true)})
    if(action==='send')return json({task:hub.submit(id,body)})
    if(action==='workspace')hub.link(id,body.dir)
    else if(action==='projectSettings')hub.updateSettings(id,{userMode:body.userMode,autoPlugins:body.autoPlugins})
    else if(action==='workspaceCheck')return json({result:await hub.workspaceCheck(id,{kind:body.kind,confirm:body.confirm===true})})
    else if(action==='startPreview')return json({preview:await hub.startPreview(id,{target:body.target,task:body.task||null,confirm:body.confirm===true})})
    else if(action==='stopPreview')return json({preview:hub.stopPreview(id)})
    else if(action==='visualStart')return json({preview:await hub.visualStart(id,{entry:body.entry,task:body.task||null,confirm:body.confirm===true})})
    else if(action==='visualStop')return json({preview:hub.visualStop(id)})
    else if(action==='undoEngineering'||action==='undoAutonomous'||action==='undoVisual')hub.undo(id,task)
    else if(action==='teamSettings')hub.configure(id,body.teamConfig)
    else if(action==='stop')hub.stop(id,task)
    else if(action==='decide')hub.decide(id,task,body.decision)
    else if(action==='restore')hub.restore(id,body.source,body.version)
    else if(action==='dispatch'){
      if(!grokReady)throw Error('本机未配置 Grok Bot Routine')
      await hub.dispatch(id,task,async payload=>{
        const response=await fetch(webhook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(payload)})
        response.body?.cancel().catch(()=>{})
        return response.status
      })
    }
    else if(action==='receive')hub.receive(id,task,body.answer)
    else if(action==='publish')hub.publish(id,body.content,body.version)
    else throw Error('请求无效')
    json({ok:true})
  }catch(e){res.statusCode=400;json({error:e.code?'无法读取或保存，请检查本机目录和可用空间。':e.message})}
})
app.on('error',e=>{console.error(e.code);process.exit(1)})
app.listen(port,'127.0.0.1',()=>{hub=new Hub(root,undefined,{grokReady});readQuota(()=>hub.revision++);console.log(origin)})
function stop(){
  app.close()
  hub?.close()
  process.exit(0)
}
if(process.env.AGENTHUB_DESKTOP==='win32'){
  process.stdin.on('end',stop)
  process.stdin.resume()
}
process.on('SIGTERM',stop)
process.on('SIGINT',stop)
