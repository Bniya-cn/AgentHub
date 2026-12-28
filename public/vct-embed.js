(() => {
  'use strict'

  // Allow only strict IPv4 loopback root URLs matching workspace.mjs PreviewManager output.
  const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/$/
  const IFRAME_SANDBOX = 'allow-scripts allow-forms allow-same-origin'
  const DOCK_ID = 'vctEmbedDock'
  const FRAME_ID = 'vctEmbedFrame'

  const state = {
    projectId: '',
    open: false,
    expanded: false,
    url: '',
    target: '',
    hasTaskChanges: false,
    loadedProjectId: '',
    loadedUrl: '',
    startedAt: 0,
    conversation: null,
    owner: null
  }

  function validLoopbackUrl(raw) {
    if (typeof raw !== 'string') return ''
    const trimmed = raw.trim()
    const match = trimmed.match(LOOPBACK_URL_RE)
    if (!match) return ''
    const port = Number(match[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return ''
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') return ''
      if (String(parsed.port) !== String(port)) return ''
      if (parsed.pathname !== '/' || parsed.search || parsed.hash) return ''
      if (parsed.username || parsed.password) return ''
      // Prevent recursively embedding AgentHub itself.
      if (typeof window !== 'undefined' && window.location && parsed.origin === window.location.origin) {
        return ''
      }
      return parsed.href
    } catch {
      return ''
    }
  }

  function frameworkLabel(target) {
    if (target === 'vue') return 'Vue'
    if (target === 'react') return 'React'
    return 'VCT'
  }

  function createIconSvg(pathData, size) {
    if (typeof document.createElementNS !== 'function') return null
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.8')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', pathData)
    svg.appendChild(path)
    return svg
  }

  function getDock() {
    return document.getElementById(DOCK_ID)
  }

  function ensureDock() {
    let dock = getDock()
    if (dock) return dock

    dock = document.createElement('section')
    dock.id = DOCK_ID
    dock.className = 'vctEmbedDock'
    dock.setAttribute('aria-label', 'VCT 内嵌预览窗口')
    dock.hidden = true

    const shell = document.createElement('div')
    shell.className = 'vctEmbedShell'

    const head = document.createElement('div')
    head.className = 'vctEmbedHead'

    const title = document.createElement('div')
    title.className = 'vctEmbedTitle'
    const dot = document.createElement('span')
    dot.className = 'vctEmbedDot'
    dot.setAttribute('aria-hidden', 'true')
    const titleText = document.createElement('span')
    titleText.className = 'vctEmbedTitleText'
    titleText.textContent = '内嵌 VCT 预览'
    title.appendChild(dot)
    title.appendChild(titleText)

    const badge = document.createElement('span')
    badge.className = 'vctEmbedBadge'
    badge.hidden = true

    const urlTag = document.createElement('code')
    urlTag.className = 'vctEmbedUrl'

    const hint = document.createElement('span')
    hint.className = 'vctEmbedHint'
    hint.textContent = '先点选微调，再核对本次改动'

    const actions = document.createElement('div')
    actions.className = 'vctEmbedActions'

    const transfer = document.createElement('button')
    transfer.type = 'button'
    transfer.className = 'vctEmbedBtn vctTransfer'
    transfer.setAttribute('data-vct-transfer','1')
    transfer.textContent = '交给当前对话'
    transfer.addEventListener('click', async () => {
      if (transfer.disabled || !readSession()) return
      transfer.disabled = true
      transfer.textContent = '正在核对…'
      try {
        if (await state.conversation.transfer() && state.expanded) {
          state.expanded = false
          syncDock()
        }
      }
      finally { transfer.disabled = false; transfer.textContent = '交给当前对话' }
    })

    const expandBtn = document.createElement('button')
    expandBtn.type = 'button'
    expandBtn.className = 'vctEmbedBtn vctEmbedExpand'
    expandBtn.setAttribute('data-vct-embed-expand', '1')
    expandBtn.textContent = '放大窗口'
    expandBtn.addEventListener('click', () => {
      state.expanded = !state.expanded
      syncDock()
    })

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'vctEmbedBtn vctEmbedClose'
    closeBtn.setAttribute('data-vct-embed-close', '1')
    closeBtn.setAttribute('aria-label', '收起内嵌 VCT 预览窗口')
    const closeIcon = createIconSvg('M6 6l12 12M18 6 6 18', 13)
    if (closeIcon) closeBtn.appendChild(closeIcon)
    const closeLabel = document.createElement('span')
    closeLabel.textContent = '关闭'
    closeBtn.appendChild(closeLabel)
    closeBtn.addEventListener('click', () => {
      state.open = false
      syncBannerButton()
      syncDock()
    })

    actions.appendChild(transfer)
    actions.appendChild(expandBtn)
    actions.appendChild(closeBtn)

    head.appendChild(title)
    head.appendChild(badge)
    head.appendChild(urlTag)
    head.appendChild(hint)
    head.appendChild(actions)

    const body = document.createElement('div')
    body.className = 'vctEmbedBody'

    shell.appendChild(head)
    shell.appendChild(body)
    dock.appendChild(shell)

    // Mount outside #actionHint and #visualDock so periodic render updates never recreate the iframe.
    const thread = document.getElementById('thread')
    const visualDock = document.getElementById('visualDock')
    const bottom = document.getElementById('bottom')
    const actionHint = document.getElementById('actionHint')
    if (thread && thread.parentNode) {
      thread.parentNode.insertBefore(dock, thread)
    } else if (visualDock && visualDock.parentNode) {
      visualDock.parentNode.insertBefore(dock, visualDock.nextSibling)
    } else if (bottom && bottom.parentNode) {
      bottom.parentNode.insertBefore(dock, bottom)
    } else if (actionHint && actionHint.parentNode) {
      actionHint.parentNode.insertBefore(dock, actionHint.nextSibling)
    } else if (document.body) {
      document.body.appendChild(dock)
    }

    return dock
  }

  function isOwner() {
    return state.owner && state.conversation?.key === state.owner.key
  }

  function readSession() {
    const dock = getDock()
    const frame = document.getElementById(FRAME_ID)
    if (!state.open || dock?.hidden !== false || !frame?.contentWindow || !isOwner() ||
        frame.src !== state.url || state.loadedProjectId !== state.projectId || !state.startedAt) return null
    return {frame:frame.contentWindow, origin:new URL(state.url).origin, target:state.target,
      epoch:state.startedAt, key:state.conversation.key, generation:state.conversation.generation}
  }

  function setConversation(next) {
    if (state.conversation?.generation !== next.generation || state.conversation?.key !== next.key) {
      state.conversation?.cancel()
    }
    state.conversation = next
    if (isOwner()) state.owner = next
  }

  function clearIframe() {
    state.conversation?.cancel()
    state.owner = null
    const dock = getDock()
    if (dock) {
      const frame = dock.querySelector('#' + FRAME_ID)
      if (frame) {
        try {
          frame.src = 'about:blank'
        } catch {}
        frame.remove()
      }
      dock.hidden = true
      dock.classList.remove('expanded')
    }
    state.loadedProjectId = ''
    state.loadedUrl = ''
  }

  function resetAll(nextProjectId) {
    state.projectId = nextProjectId || ''
    state.open = false
    state.expanded = false
    state.url = ''
    state.target = ''
    state.hasTaskChanges = false
    clearIframe()
  }

  function syncBannerButton() {
    const hint = document.getElementById('actionHint')
    if (!hint) return
    const existing = hint.querySelector('[data-vct-embed-toggle]')
    const banner = hint.querySelector('.previewBanner')
    const activePreview = Boolean(state.url && banner && !banner.classList.contains('building'))

    if (!activePreview) {
      if (existing) existing.remove()
      return
    }

    let btn = existing
    if (!btn) {
      btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'vctEmbedToggle'
      btn.setAttribute('data-vct-embed-toggle', '1')
      btn.addEventListener('click', () => {
        if (!state.url) return
        if (state.owner && !isOwner()) {
          state.owner.navigate()
          return
        }
        state.open = !state.open
        if (state.open) state.owner = state.conversation
        syncBannerButton()
        syncDock()
      })
      const firstBtn = banner.querySelector('button')
      if (firstBtn) {
        banner.insertBefore(btn, firstBtn)
      } else {
        banner.appendChild(btn)
      }
    }

    if (state.owner && !isOwner()) {
      btn.classList.remove('active')
      btn.setAttribute('aria-expanded','false')
      btn.title = '回到 ' + state.owner.label + ' 继续预览'
      btn.textContent = '返回预览所在对话'
      return
    }
    btn.classList.toggle('active', state.open)
    btn.setAttribute('aria-expanded', state.open ? 'true' : 'false')
    btn.setAttribute('aria-controls', DOCK_ID)
    btn.title = state.open ? '收起内嵌 VCT 预览窗口' : '在当前工作台内嵌打开原生 VCT 预览'
    btn.textContent = state.open ? '收起内嵌 VCT' : '内嵌查看 VCT'
  }

  function syncDock() {
    if (!state.url) {
      clearIframe()
      return
    }
    if (!state.open || (state.owner && !isOwner())) {
      state.conversation?.cancel()
      const existingDock = getDock()
      if (existingDock) existingDock.hidden = true
      return
    }

    const dock = ensureDock()
    dock.hidden = false
    dock.classList.toggle('expanded', state.expanded)

    const fw = frameworkLabel(state.target)
    const titleText = dock.querySelector('.vctEmbedTitleText')
    if (titleText) {
      const nextTitle = '内嵌 VCT 预览 · ' + fw
      if (titleText.textContent !== nextTitle) titleText.textContent = nextTitle
    }

    const hint = dock.querySelector('.vctEmbedHint')
    if (hint) {
      hint.textContent = '交给 ' + (state.conversation?.label || '当前对话')
      hint.title = hint.textContent
    }
    const badge = dock.querySelector('.vctEmbedBadge')
    if (badge) {
      badge.hidden = !state.hasTaskChanges
      if (state.hasTaskChanges && badge.textContent !== '含候选改动') {
        badge.textContent = '含候选改动'
      }
    }

    const urlTag = dock.querySelector('.vctEmbedUrl')
    if (urlTag && urlTag.textContent !== state.url) {
      urlTag.textContent = state.url
      urlTag.title = state.url
    }

    const expandBtn = dock.querySelector('[data-vct-embed-expand]')
    if (expandBtn) {
      const nextExpand = state.expanded ? '默认高度' : '放大窗口'
      if (expandBtn.textContent !== nextExpand) expandBtn.textContent = nextExpand
      expandBtn.setAttribute('aria-pressed', state.expanded ? 'true' : 'false')
    }

    const body = dock.querySelector('.vctEmbedBody')
    if (!body) return

    // Only mount or update iframe.src when project or preview URL genuinely changed; never auto-reload on polling ticks.
    let frame = body.querySelector('#' + FRAME_ID)
    if (frame && (state.loadedUrl !== state.url || state.loadedProjectId !== state.projectId)) {
      try {
        frame.src = 'about:blank'
      } catch {}
      frame.remove()
      frame = null
    }
    if (!frame) {
      frame = document.createElement('iframe')
      frame.id = FRAME_ID
      frame.className = 'vctEmbedFrame'
      frame.title = '原生 VCT ' + fw + ' 内嵌预览'
      frame.setAttribute('sandbox', IFRAME_SANDBOX)
      frame.setAttribute('referrerpolicy', 'no-referrer')
      frame.addEventListener('load', () => state.conversation?.cancel())
      frame.src = state.url
      body.appendChild(frame)
      state.loadedProjectId = state.projectId
      state.loadedUrl = state.url
    }
  }

  function renderVctEmbed(project) {
    if (typeof document === 'undefined') return
    const nextProjectId = project && typeof project.id === 'string' ? project.id : ''

    // Switching projects always clears and unloads any previous embedded VCT iframe.
    if (nextProjectId !== state.projectId) {
      resetAll(nextProjectId)
    }

    const preview = project && project.preview && typeof project.preview === 'object' ? project.preview : null
    const isRunning = Boolean(preview && preview.status === 'running')
    const validUrl = isRunning ? validLoopbackUrl(preview.url) : ''

    if (!isRunning || !validUrl) {
      resetAll(nextProjectId)
      syncBannerButton()
      return
    }

    // If preview restarted on a different port while open, drop the stale iframe before mounting the new one.
    if (state.loadedUrl && (state.loadedUrl !== validUrl || state.startedAt !== preview.startedAt)) {
      clearIframe()
      state.open = false
      state.expanded = false
    }
    state.startedAt = preview.startedAt

    state.url = validUrl
    state.target = typeof preview.target === 'string' ? preview.target : ''
    state.hasTaskChanges = Boolean(preview.taskId)

    syncBannerButton()
    syncDock()
  }

  if (typeof window !== 'undefined') {
    window.bindVctConversation = setConversation
    window.readVctSession = readSession
    window.renderVctEmbed = renderVctEmbed
  }
})()
