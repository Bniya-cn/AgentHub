// The wizard never copies chat content into connection checks or stores keys in browser storage.
export function openWelcome({project,initial,available,action,esc,avatar,labels,modal,dialog,refresh,openTask}){
 const id=project.id
 const request=(op,extra={})=>action({id,action:'setup',op,confirm:true,...extra})
 const docs={antigravity:'https://antigravity.google/docs/getting-started/?tab=cli',cursor:'https://cursor.com/docs/cli/installation',claude:'https://code.claude.com/docs/en/overview',codex:'https://developers.openai.com/codex/cli/'}
 let setup=initial,step=0,agent='codex',profile,models=[],poll,busy=false
 let selected=[],authURL='',preset=false
 const key=crypto.randomUUID()
 modal('接入向导','<div class="welcome"></div>','',true,'onboarding')
 const root=dialog.querySelector('.welcome')
 const alive=()=>dialog.open&&root.isConnected
 const btn=(op,label,primary=false,attr='')=>'<button type="button" data-setup="'+op+'" class="'+(primary?'primary':'minor')+'" '+attr+'>'+esc(label)+'</button>'
 const back=()=>btn('home','返回')
 const get=sel=>root.querySelector(sel)
 const note=(s,error=false)=>{
  if(!alive())return
  get('.welcomeStatus').textContent=s
  get('.welcomeStatus').classList.toggle('bad',error)
 }
 const stop=()=>{clearTimeout(poll);if(get('#apiToken'))get('#apiToken').value=''}
 dialog.addEventListener('close',stop,{once:true})
 const titles=['选择接入方式','登录与连接','选择模型','第一项任务']
 const heading=(title,subtitle)=>'<h3>'+esc(title)+'</h3><p>'+esc(subtitle)+'</p>'
 const options=ids=>ids.map(m=>'<option value="'+esc(m)+'">'+esc(m)+'</option>').join('')
 const nav=buttons=>'<div class="welcomeNav">'+buttons+'</div>'
 const localName=a=>setup.agents[a].api?({codex:'API 主持',cursor:'API 复核',antigravity:'API 创作',claude:'API 执行'})[a]:labels[a]
 function draw(){
  if(!alive())return
  clearTimeout(poll)
  const item=setup.agents[agent]
  let content=''
  if(step===0){
   content=heading(setup.first?'先接入一位 AI 成员':'管理这台设备的连接','选择已安装的工具，或用自己的模型服务直接开始。')+
    '<div class="welcomeGrid">'+Object.entries(setup.agents).map(([a,s])=>{
     const status=s.api?'已连接 · '+s.api.host:s.missing?'原路径失效':s.path?(s.configured?'已找到 · 可验证':'待配置服务'):a==='codex'&&setup.installSupported?'可一键安装':'未发现命令'
     return '<button type="button" data-setup="member" data-agent="'+a+'">'+avatar(a)+'<span><b>'+esc(labels[a])+'</b><small>'+esc(status)+'</small></span><i>›</i></button>'
    }).join('')+'</div>'+
    '<button type="button" data-setup="api" class="apiEntry"><span class="apiMark">API</span><span><b>连接模型服务</b><small>用服务地址和密钥接入，无需安装成员工具</small></span><i>›</i></button>'+
    nav(btn('rescan','重新检测')+btn('finish','稍后设置'))
  }else if(step===1&&agent==='api'){
   content=heading('连接模型服务','使用兼容 OpenAI 的服务。密钥只用于本次连接，退出工作台后需要重新输入。')+
    '<label>服务地址<input id="baseUrl" type="url" placeholder="https://你的服务地址/v1" value="'+esc(authURL)+'" autocomplete="off"></label>'+
    '<label>API 密钥<input id="apiToken" type="password" autocomplete="off" spellcheck="false" placeholder="仅免密服务可留空"></label>'+
    '<p>先向这个地址请求模型列表，不发送项目内容。远程地址需使用 HTTPS，本机服务可使用 HTTP。</p>'+
    nav(back()+btn('connect','验证并读取模型',true))
  }else if(step===1){
   content=heading(labels[agent],item.api?'此项目正在使用 '+item.api.host+'。断开后可重新选择本机工具。':item.path?'已检测到工具。登录后验证连接，或直接读取模型。':'选择已有工具，或按下面的方式安装。')
   if(item.api)content+=nav(back()+btn('disconnect','断开 API')+btn('verify','测试连接')+btn('models','刷新模型',true))
   else{
    const managed=agent==='codex'&&setup.installSupported
    content+='<div class="setupBox"><b>本机工具</b><small>'+esc(item.path||'未检测到 '+item.command)+'</small>'+
      nav((managed?btn('install',item.path||item.missing?'修复独立副本':'安装 Codex',!item.path):'')+(item.missing?btn('auto','自动修复路径'):'')+'<a target="_blank" rel="noopener noreferrer" href="'+docs[agent]+'">官方安装说明 ↗</a>')+
      (managed?'<small>从官方 npm 包下载并校验，只安装到工作台的工具目录。不会修改系统环境或覆盖原安装。</small>':'')+
      '<details><summary>手动选择安装位置</summary><input id="cliPath" aria-label="命令路径" placeholder="选择 '+item.command+' 文件，或粘贴完整路径">'+nav(btn('pick','选择文件')+btn('path','验证并使用')+(item.custom?btn('auto','恢复自动检测'):''))+'</details></div>'
    if(item.path){
     content+='<div class="setupBox"><b>连接账号</b><small>'+(agent==='claude'?esc(item.official?'已连接 Anthropic 官方账号。可读取模型并担任工作群主持人。':item.provider==='deepseek'?'当前使用 DeepSeek，仅用于生产执行。':item.discoveryError||'沿用本机 Claude Code 官方登录。'):'已登录可直接测试。测试只发送一句固定短消息，可能消耗少量额度。')+'</small>'+
      nav((agent==='claude'&&item.provider==='deepseek'?btn('api','用密钥接入'):btn('login','登录账号'))+btn('verify','测试连接')+btn('models','读取模型',true))+'</div>'
    }
    content+='<div id="loginLink"></div>'+nav(back()+btn('api','改用 API'))
   }
  }
  else if(step===2){
   const external=agent==='api'
   const choices=external?profile.models:models
   content=heading(external?'选择模型和分工':'选择本项目的默认模型',external?'在当前项目中使用所选服务，成员席位上的本机工具暂时停用。退出工作台后需重新验证密钥。':preset?'本机 DeepSeek 使用预设型号。账号是否可用请通过测试连接确认。':'从当前工具读取的型号中选择，保存后用于新任务。')+
    '<label>模型<select id="welcomeModel">'+options(choices)+'</select></label>'+
    (external?'<div id="binding"></div><p>调用时会将任务、必要的项目上下文和所选引用发给该服务。文本接口不支持生图。</p>':'')+
    nav(back()+btn('choose','保存并继续',true))
  }else if(step===3){
   const multi=selected.length>1
   content=heading(multi?'试试第一次协作':'给成员发一条消息',multi?'两位成员各写一版，第一位参考两份草稿合稿。共三次模型调用。':'将由选中的成员直接回答一次。')+
    '<div class="starterPeople">'+selected.map(a=>'<span>'+avatar(a)+esc(localName(a))+'</span>').join('')+'</div>'+
    '<label>试用任务<textarea id="firstMessage" rows="3" maxlength="1000">为周末读书会写一句不超过 20 字的邀请语，包含「星河书屋」。</textarea></label>'+
    '<p>将新建独立体验项目，不引用现有项目的文件或聊天。调用可能消耗额度。</p>'+
    nav(btn('finish','先进入工作台')+btn('start',multi?'开始第一次协作':'发送第一条消息',true))
  }
  root.innerHTML='<ol class="welcomeSteps">'+titles.map((name,i)=>'<li class="'+(i===step?'current':i<step?'past':'')+'"><span>'+(i<step?'✓':i+1)+'</span>'+name+'</li>').join('')+'</ol>'+content+'<div role="status" class="welcomeStatus"></div>'
  if(step===2&&agent==='api'){
   const choose=()=>{
    const ds=/deepseek/i.test(get('#welcomeModel').value+' '+authURL)
    get('#binding').innerHTML=ds?'<p>DeepSeek 只分配到生产执行席，不参与互评。</p>':
     '<label>用途<select id="slot"><option value="pair">两席协作 · 主持与复核（同一模型）</option><option value="codex">主持席 · 替代 Codex</option><option value="cursor">复核席 · 替代 Cursor</option><option value="antigravity">创作席 · 替代 Antigravity</option><option value="claude">执行席 · 替代 Claude Code</option></select></label>'
   }
   get('#welcomeModel').onchange=choose;choose()
  }
  if(step===1&&item?.job)showJob(item.job)
 }
 function showJob(job){
  if(!alive()||step!==1)return
  note(job.message,job.status==='error')
  const slot=get('#loginLink')
  if(slot&&job.status==='login'){
   slot.innerHTML=(job.url?'<a href="'+esc(job.url)+'" target="_blank" rel="noopener noreferrer">打开官方授权页 ↗</a>':'')+(job.code?' <code>'+esc(job.code)+'</code>':'')+btn('cancel','取消登录')
  }
  if(['login','installing'].includes(job.status)){
   clearTimeout(poll)
   const who=agent
   poll=setTimeout(async()=>{
    try{
     const next=await request('status')
     if(!alive()||agent!==who||step!==1)return
     const live=next.agents[who].job
     if(live?.status===job.status)showJob(live)
     else {setup=next;draw();await refresh(true)}
    }catch{note('检测中断，请重新打开向导。',true)}
   },1000)
  }
 }
 root.onclick=async event=>{
  const b=event.target.closest('[data-setup]')
  if(!b||busy)return
  const op=b.dataset.setup
  note('')
  if(op==='home'){step=0;draw();return}
  if(op==='api'||op==='member'){agent=op==='api'?'api':b.dataset.agent;step=1;draw();return}
  busy=true;b.disabled=true
  try{
   if(op==='finish'){await request('finish');dialog.close();await refresh(true);return}
   if(op==='connect'){
    authURL=get('#baseUrl').value.trim()
    const token=get('#apiToken').value
    get('#apiToken').value=''
    note('正在验证并获取模型…')
    profile=await request('connect',{endpoint:authURL,token})
    step=2;draw();return
   }
   if(op==='choose'){
    const model=get('#welcomeModel').value
    if(agent==='api'){
     const slot=get('#slot')?.value||'claude'
     selected=slot==='pair'?['codex','cursor']:[slot]
     await request('bind',{ticket:profile.ticket,model,agents:selected})
    }else{
     await request('choose',{agent,model})
     selected=[agent]
    const peer=Object.keys(setup.agents).find(a=>a!==agent&&(a!=='claude'||setup.agents[a].official)&&setup.agents[a].configured)
     if(peer&&(agent!=='claude'||setup.agents.claude.official))selected.push(peer)
    }
    await refresh(true);setup=await request('status')
    step=3;draw();return
   }
   if(op==='start'){
    const text=get('#firstMessage').value.trim()
    if(!text)throw Error('请填写一条试用任务。')
    const result=await request('start',{agents:selected,text,key})
    dialog.close();await openTask(result);return
   }
   if(op==='pick'){
    const {path}=await request('pick',{agent})
    if(path)get('#cliPath').value=path
    return
   }
   if(op==='verify'){
    note('正在验证，请稍候…')
    const result=await action({id,action:'testConnection',agent,confirm:true})
    if(result.status!=='ok')throw Error(({login:'请先登录。',network:'连接失败，请检查网络。',model:'请选择其他可用型号。',quota:'额度已用完，请更换成员。'})[result.status]||'未收到有效回复，请重新检测。')
    note('已收到真实回复。'+(result.model?'模型：'+result.model:''))
    return
   }
   if(op==='models'){
    note('正在读取可用型号…')
    const list=await request('models',{agent});models=list.models;preset=!!list.preset;setup=await request('status');await refresh(true)
    step=2;draw();return
   }
   if(op==='install')showJob({status:'installing',message:'准备下载并校验…'})
   if(op==='rescan')await request('rescan')
   else await request(op==='auto'?'path':op,{agent,path:op==='auto'?null:get('#cliPath')?.value.trim()})
   setup=await request('status')
   await refresh(true)
   draw()
   if(op==='rescan')note('已重新检测本机工具。')
  }catch(e){note(e.message,true)}
  finally{busy=false;b.disabled=false}
 }
 draw()
}
