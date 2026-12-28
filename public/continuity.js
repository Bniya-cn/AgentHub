import {activityDestination,activityGroups,conversationMatches,readingPlace,inConversation} from './hub100.js'

const $ = s=>document.querySelector(s)
const card = id=>document.getElementById('job-' + id)
const currentViewKey = id=>'agenthub.view.' + id
const own = (obj,key)=>Object.hasOwn(obj,key) ? obj[key] : ''

function textRange(container, start, end) {
  const nodes = document.createTreeWalker(container,NodeFilter.SHOW_TEXT)
  let node, pos = 0, range
  while (node = nodes.nextNode()) {
    const next = pos + node.length
    if (!range && pos <= start && start < next) {
      range = document.createRange()
      range.setStart(node,start - pos)
    }
    if (range && end <= next) {
      range.setEnd(node,end - pos)
      return range
    }
    pos = next
  }
  return null
}

// This controller owns only navigation. Task creation, approval and writes
// stay with the workbench. The shell receives counts, never text or routes.
export function mountContinuity({context,act,esc,icon,when,roles,statuses,taskLocation,titleFor,rich,
  modal,toast,go,openAnswer,focusQuestion,refreshTarget,restore,dismiss,freshResults}) {
  const thread = $('#thread'), findBar = $('#findBar'), backBar = $('#returnBar'), dialog = $('#dialog')
  let find = null, prior = null, locating = false, lastMarker = null
  let entries = [], frozen = '', sentCounts = '', scrollTimer, ready = false
  const save = () => {
    clearTimeout(scrollTimer)
    if (!ready || !context().project) return
    const {projectId,...where} = place()
    try { localStorage.setItem(currentViewKey(projectId),JSON.stringify(where)) } catch {}
  }
  function place() {
    const {project,room,conversationId,selected} = context()
    const result = {projectId:project.id,room,conversationId}
    if (selected) result.taskId = selected
    if (thread.scrollTop + thread.clientHeight < thread.scrollHeight - 4) {
      const top = thread.getBoundingClientRect().top
      for (const article of $('#feed').children) {
        if (!article.id.startsWith('job-')) continue
        const rect = article.getBoundingClientRect()
        if (rect.bottom <= top) continue
        result.anchorId = article.id.slice(4)
        result.offset = Math.round(rect.top - top)
        break
      }
    }
    return result
  }
  function applyPosition(saved) {
    if (saved?.anchorId) {
      const node = card(saved.anchorId)
      if (node) {
        const max = Math.max(0,node.offsetHeight - 12)
        const offset = Math.min(thread.clientHeight - 12,Math.max(-max,saved.offset || 0))
        thread.scrollTop += node.getBoundingClientRect().top - thread.getBoundingClientRect().top - offset
      }
    } else thread.scrollTop = thread.scrollHeight
    ready = true
    save()
  }
  function read() {
    const {project} = context()
    let raw
    try { raw = JSON.parse(localStorage.getItem(currentViewKey(project.id))) } catch {}
    const saved = readingPlace(project,raw)
    if (raw && (!saved || (raw.taskId && !saved.taskId) || (raw.anchorId && !saved.anchorId))) toast('上次的位置已变化，已打开可用的对话。')
    return saved || {room:'group',conversationId:''}
  }
  thread.addEventListener('scroll',()=>{
    clearTimeout(scrollTimer)
    scrollTimer = setTimeout(save,180)
  },{passive:true})
  window.addEventListener('pagehide',save)
  function finishLocation() {
    prior = null
    backBar.hidden = true
    backBar.replaceChildren()
    lastMarker?.classList.remove('locatedTask')
    lastMarker = null
  }
  function roomWillChange() {
    clearTimeout(scrollTimer)
    closeFind(false)
    if (!locating) finishLocation()
    ready = false
  }
  function showReturn(where,name) {
    prior = where
    backBar.innerHTML = act('backToPlace','返回先前位置',icon('back',15)+'返回先前位置','textbtn') +
      '<span>' + esc(name) + '</span>' + act('dismissReturn','留在这里',icon('close',16),'icon')
    backBar.hidden = false
  }
  function sendCounts(groups) {
    const handler = window.webkit?.messageHandlers?.agenthubActivity
    if (!handler) return
    const counts = {pending:groups.pending.length,running:groups.running.length}
    const key = counts.pending+','+counts.running
    if (sentCounts === key) return
    sentCounts = key
    try {
      Promise.resolve(handler.postMessage(counts)).catch(()=>{if (sentCounts === key) sentCounts = ''})
    } catch { sentCounts = '' }
  }
  function showActivity(scope='all') {
    const {state,project,room,conversationId,modalKind} = context()
    if (!project || locating || (dialog.open && modalKind !== 'activity')) return
    closeFind(false)
    dismiss()
    const groups = activityGroups(state)
    frozen = JSON.stringify(groups)
    const projectNames = new Map(state.projects.map(p=>[p.id,p.name]))
    const activeTasks = new Map(project.tasks.map(t=>[t.id,t]))
    entries = []
    const row = item=>{
      const owner = item.projectId === project.id ? activeTasks.get(item.taskId) : null
      const local = owner && inConversation(owner,room,conversationId)
      const projectTitle = projectNames.get(item.projectId)
      const origin = owner ? taskLocation(owner) : item.room === 'group' ? '项目协作' :
        (own(roles,item.room) || '成员') + ' · ' + (item.conversationId ? '私聊 ' + item.conversationId.slice(0,6) : '原有对话')
      const subject = local ? titleFor(owner) : projectTitle
      const location = (local ? projectTitle + ' · ' : '') + origin
      const status = (freshResults.has(item)?'新 · ':'') + (item.outcome === 'undone' ? '已撤回' : item.outcome === 'written' ? '已写回' :
        item.status === 'approval' ? '待审阅' : own(statuses,item.status) || '查看')
      const stamp = item.at > 0 ? when(item.at) : '较早'
      const id = entries.push(item) - 1
      return act('locateActivity',[subject,location,status,stamp].join(' · '),
        '<span class="activitySubject"><strong>' + esc(subject) + '</strong><small>' + esc(location) + '</small></span>' +
        '<span class="activityMeta"><strong>' + esc(status) + '</strong><time>' + esc(stamp) + '</time></span>'+icon('right',15),
        'activityRow',id)
    }
    const sections = [['pending','等你处理'],['running','进行中'],['recent','最近结果']].map(([key,label])=>{
      const list = groups[key].filter(x=>projectNames.has(x.projectId) && (scope === 'all' || x.projectId === project.id))
      if (!list.length) return ''
      return '<section class="activitySection '+key+'"><h4>'+label+'<span>'+list.length+'</span></h4>'+list.map(row).join('')+'</section>'
    }).join('')
    const filter = (v,label)=>'<button type="button" data-action="activityScope" data-id="'+v+'" aria-pressed="'+(scope === v)+'">'+label+'</button>'
    const nav = '<div class="activityTools"><div role="group" aria-label="动态范围">'+
      (state.activity ? filter('all','全部项目')+filter('here','本项目') : '<span>仅本项目</span>') +
      '</div><button type="button" id="freshActivity" data-action="activityScope" data-id="'+scope+'" hidden>有新动态，刷新</button></div>'
    modal('任务动态',nav+'<div class="activityListBody">'+(sections || '<div class="none">还没有需要处理或最近完成的任务</div>')+'</div>','',false,'activity')
    dialog.scrollTop = 0
    dialog.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }
  async function locate(index, returning = false) {
    const item = returning ? prior : entries[index]
    const {project,room,conversationId,state} = context()
    if (!item || !project || locating || (!returning && (!dialog.open || context().modalKind !== 'activity'))) return
    if (!state.projects.some(p=>p.id === item.projectId)) {
      if (dialog.open) dialog.close()
      if (returning) finishLocation()
      return toast('原项目已不可用。')
    }
    const from = place()
    const label = project.name+' · '+taskLocation({room,conversationId})
    locating = true
    save()
    closeFind(false)
    if (dialog.open) dialog.close()
    dismiss()
    try {
      await refreshTarget(item.projectId)
      const target = context()
      if (target.project?.id !== item.projectId || target.offline) throw Error('暂时无法核对位置，请恢复连接后重试。')
      if (returning) {
        const safe = readingPlace(target.project,item)
        finishLocation()
        if (!safe) return toast('原对话已不可用，请从侧栏重新选择。')
        restore(safe)
        if (item.taskId && !safe.taskId || item.anchorId && !safe.anchorId) toast('原任务已经变化，已返回原对话。')
        return
      }
      const dest = activityDestination(target.project,item)
      if (!dest) {
        if (target.project.id !== from.projectId) showReturn(from,label)
        return toast('这条动态的位置已失效，请重新查看任务动态。')
      }
      finishLocation()
      showReturn(from,label)
      go(dest.task,false)
      const article = card(dest.task.id)
      lastMarker = article
      article?.classList.add('locatedTask')
      if (dest.stale) toast('任务状态已变化，已定位到记录。')
      else if (dest.question) focusQuestion(dest.task.id)
      else if (dest.task.status === 'approval') {
        const review = article?.querySelector('.jobactions [data-action=review]')
        review?.scrollIntoView({block:'nearest'})
        review?.focus({preventScroll:true})
      }
      if (dest.stale || (!dest.question && dest.task.status !== 'approval')) article?.querySelector('.jobtitle')?.focus({preventScroll:true})
      ready = true
      save()
    } catch (error) {
      if (!returning && context().project.id !== from.projectId) showReturn(from,label)
      toast(error.message)
    } finally { locating = false }
  }

  function plain(text) {
    if (!/[`#*\r]/.test(text)) return text
    const fragment = document.createElement('template')
    fragment.innerHTML = rich(text)
    return fragment.content.textContent
  }
  function findRoot(hit) {
    const node = card(hit.taskId)
    if (!node) return
    if (hit.kind === 'message') return node.querySelector('.messageText')
    if (hit.kind === 'excerpt') return node.querySelector('.executionQuote pre')
    if (hit.kind === 'question') return node.querySelector('.questionPrompt')
    if (hit.kind === 'reply') return node.querySelector('[data-reply="'+CSS.escape(hit.runId)+'"] .answer')
    const history = node.querySelectorAll('.answerHistItem')[hit.index]
    return history?.querySelector(hit.kind === 'pastQuestion' ? '.answerHistPrompt' : '.answerHistA > span:last-of-type')
  }
  function clearMarks() {
    document.querySelectorAll('#feed .findFallback').forEach(el=>el.classList.remove('findFallback'))
    globalThis.CSS?.highlights?.delete('conversation-hit')
    globalThis.CSS?.highlights?.delete('conversation-current')
  }
  function showHit(scroll) {
    if (!find || find.revealing) return
    clearMarks()
    const {hits,index,limited} = find
    const match = hits[index]
    const status = $('#findStatus')
    status.textContent = match ? (index+1)+' / '+hits.length+(limited?'+':'') : find.query ? '无匹配' : '当前对话'
    findBar.querySelectorAll('[data-action=stepFind]').forEach(b=>b.disabled=hits.length<2)
    if (!match) return
    let activeRoot = findRoot(match)
    if (scroll && match.kind === 'reply' && activeRoot?.classList.contains('vibeBrief')) {
      find.revealing = true
      try { openAnswer(match.runId) } finally { if (find) find.revealing = false }
      activeRoot = findRoot(match)
    }
    if (!activeRoot) return
    if (scroll) {
      for (let el = activeRoot.closest('details');el;el = el.parentElement?.closest('details')) el.open = true
    }
    const range = textRange(activeRoot,match.start,match.end)
    if (range && globalThis.CSS?.highlights && typeof Highlight === 'function') {
      const other = new Highlight()
      for (const h of hits) {
        if (match === h) continue
        const field = findRoot(h)
        if (!field || field.classList.contains('vibeBrief')) continue
        const segment = textRange(field,h.start,h.end)
        if (segment) other.add(segment)
      }
      CSS.highlights.set('conversation-hit',other)
      CSS.highlights.set('conversation-current',new Highlight(range))
    } else activeRoot.classList.add('findFallback')
    if (scroll) {
      const rect = ()=>range?.getBoundingClientRect() || activeRoot.getBoundingClientRect()
      const code = range?.startContainer?.parentElement?.closest('pre')
      if (code) code.scrollTop += rect().top - code.getBoundingClientRect().top - code.clientHeight/2
      thread.scrollTop += rect().top - thread.getBoundingClientRect().top - (thread.clientHeight - rect().height)/2
    }
  }
  function queryChanged(scroll = true) {
    if (!find || find.revealing) return
    const {project,room,conversationId,viewGeneration} = context()
    if (viewGeneration !== find.generation) { closeFind(false); return }
    const q = $('#findText').value.trim()
    const old = q === find.query && find.hits[find.index]
    const result = conversationMatches(project.tasks,room,conversationId,q,plain)
    const index = old ? result.hits.findIndex(h=>h.taskId === old.taskId && h.kind === old.kind &&
      h.start === old.start && h.runId === old.runId && h.index === old.index && h.questionId === old.questionId) : -1
    Object.assign(find,result,{query:q,index:index < 0 ? 0 : index})
    showHit(scroll)
  }
  function stepFind(delta) {
    if (!find?.hits.length) return
    find.index = (find.index + delta + find.hits.length)%find.hits.length
    showHit(true)
  }
  function closeFind(focus = true) {
    if (!find) return
    clearMarks()
    find = null
    findBar.hidden = true
    findBar.replaceChildren()
    if (focus) $('#topbar [data-action=findConversation]')?.focus({preventScroll:true})
  }
  function openFind() {
    if (!context().project || locating || dialog.open) return
    dismiss()
    if (!find) {
      find = {generation:context().viewGeneration,hits:[],index:0,query:''}
      findBar.innerHTML = '<div class="findRow">'+icon('search',16)+
        '<input id="findText" type="search" aria-label="在当前对话内查找" placeholder="查找当前对话" maxlength="160" autocomplete="off" spellcheck="false">'+
        '<span id="findStatus" role="status" aria-live="polite"></span>' +
        act('stepFind','上一个匹配项（Shift + Enter）',icon('up',16),'icon','-1') +
        act('stepFind','下一个匹配项（Enter）',icon('down',16),'icon','1') +
        act('closeFind','关闭查找（Esc）',icon('close',16),'icon')+'</div>'
      findBar.hidden = false
      $('#findText').addEventListener('input',e=>{if (!e.isComposing) queryChanged()})
      $('#findText').addEventListener('compositionend',()=>queryChanged())
      queryChanged(false)
    }
    $('#findText').focus({preventScroll:true})
    $('#findText').select()
  }
  document.addEventListener('keydown',e=>{
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || dialog.open || !context().project) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      openFind()
    } else if (find && e.key === 'Escape') {
      e.preventDefault()
      closeFind()
    } else if (find && e.key === 'Enter' && e.target.id === 'findText') {
      e.preventDefault()
      stepFind(e.shiftKey ? -1 : 1)
    }
  })
  window.__agenthubOpenActivity = ()=>showActivity()
  window.__agenthubFind = openFind
  function sync() {
    const groups = activityGroups(context().state)
    sendCounts(groups)
    if (context().modalKind === 'activity' && dialog.open && $('#freshActivity')) {
      $('#freshActivity').hidden = frozen === JSON.stringify(groups)
    }
    if (find) queryChanged(false)
    if (prior && lastMarker && !lastMarker.isConnected) {
      lastMarker = document.getElementById(lastMarker.id)
      lastMarker?.classList.add('locatedTask')
    }
  }
  return {read,save,applyPosition,roomWillChange,showActivity,locate,finishLocation,openFind,closeFind,stepFind,sync,
    get searching(){return !!find}}
}
