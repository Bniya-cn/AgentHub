import { mountContinuity } from './continuity.js'
import { diffLines } from './diff.js'
import {
  ARTIFACT_KINDS, artifactKindMeta, validateBranchName, formatBytes,
  sanitizeHtmlForSandbox, classifyArtifactPreview, compareArtifactVersions,
  summarizeTaskMetrics, normalizeTeamEvents, summarizeTeamRelations,
  resolveProjectFramework, extractBranchRecord,
  setClaudeOfficial, COUNCIL_MEMBERS, isCouncilMember, modeRequiresCouncilLead,
  pickHostAgent, pickPeerAgent, resolveModeAgents,
  normalizeTeamConfig, normalizeParallelConfig,
  safeHttpUrl, questionDraftKey, normalizeTaskQuestion, needsDiscussOnlyFallback,
  normalizeTaskAnswers, normalizeTaskBrowse, countPendingTasks,
  createSyncController, planKeyedPatch, composerKey, inConversation, validConversation,
  createComposerStore, effectivePluginChoice, pluginSendFields, createPluginDrafts, createVctBridge, formatVctChange,
  privateModelChoice, confirmedModel, reviewedTurn, verifyReviewedTurn, turnSourceLabels, replayDraft, conversationFeed, replyFields, guideTitle, guideConflict, rankedReferences, keepMaterials, createResultTracker, executionStatus, executionDisplay, executionHistoryLabel, activityGroups, offlineExamples, exampleDraft
} from './hub100.js'
import { openWelcome } from './welcome.js'
const APP_VERSION = '1.3.0'
const $ = selector => document.querySelector(selector)
const glyphs = {
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15.2 15.2 21 21', up:'m6 15 6-6 6 6',
  models: 'M3 7h5m4 0h9M3 17h9m4 0h5M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  fold: 'M3 5h18v14H3z M9 5v14', check: 'm4 12 5 5L20 6', close: 'M6 6l12 12M18 6 6 18', plus: 'M12 5v14M5 12h14',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6',
  hash: 'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17', group: 'M14 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4q6 3 0 7M17 14q5 1 5 6',
  send: 'M12 20V4m-7 7 7-7 7 7', stop: 'M6 6h12v12H6z', relay: 'M3 7h17l-4-4m4 4-4 4M21 17H4l4 4m-4-4 4-4',
  edit: 'm15 5 4 4M4 20l5-1L21 7l-4-4L5 15z', file: 'M14 3H5v18h14V8z M14 3v6h5M9 13h6M9 17h5', clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  split: 'M5 20V7l-3 3m3-3 3 3M19 20V7l-3 3m3-3 3 3M12 20V3',
  arrow: 'M4 12h16m-6-6 6 6-6 6', inbox: 'M3 14l3-10h12l3 10v6H3zM3 14h5l2 3h4l2-3h5',
  bubble: 'M21 12c0 5-4 8-9 8-2 0-3-.2-4.5-1L3 21l1-5a8 8 0 1 1 17-4Z', menu: 'M3 6h18M3 12h18M3 18h18',
  copy: 'M8 8h12v13H8zM4 16H3V3h12v2', download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5', warn: 'M12 8v5m0 3v.1M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  laptop: 'M4 4h16v13H4zM2 20h20', back: 'M3 10h12a6 6 0 0 1 0 12M3 10l6-6m-6 6 6 6',
  code: 'm16 18 6-6-6-6M8 6l-6 6 6 6', terminal: 'm4 17 6-6-6-6M12 19h8',
  target: 'M12 2v4m0 12v4M2 12h4m12 0h4M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z',
  play: 'M7 5l12 7-12 7z',
  package: 'M12 3 3 7.5v9L12 21l9-4.5v-9zM3 7.5 12 12l9-4.5M12 12v9',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  shield: 'M12 3 4 6v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V6z',
  refresh: 'M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5',
  compare: 'M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M12 2v20',
  question: 'M9.5 9a2.5 2.5 0 1 1 4.2 1.8c-.9.7-1.7 1.3-1.7 2.7M12 17.5h.01M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0',
  globe: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20'
}
function icon(k, size = 16) { return '<svg aria-hidden="true" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' + glyphs[k] + '"/></svg>' }
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const names = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', antigravity: 'Antigravity', grokbot: 'Grok Bot', dhwork: 'DHwork', user: '你' }
const members = ['codex', 'claude', 'cursor', 'antigravity']
const nativeNames = { ...names }
const apiNames = { codex: 'API 主持', cursor: 'API 复核', antigravity: 'API 创作', claude: 'API 执行' }
const source = { codex: 'Codex CLI', claude: 'Claude Code', cursor: 'Grok Build 统一 CLI', antigravity: 'Google Antigravity' }
const nativeSource = { ...source }
const delivery = { sending: '正在发送', accepted: 'Webhook 已接收，去 Grok Bot 核对结果', declined: 'Webhook 未接受请求', unknown: '投递结果未知，请先检查 Grok Bot，勿重复发送' }
const external = ['外部交接', '复制任务说明并手动回填', 'relay']
function connection(a) {
  if (!state.available[a]) return '未配置'
  if (project.tasks.some(t => t.runs.some(r => r.agent === a && r.status === 'running'))) return '处理中'
  return state.connections[a] || (project.tasks.some(t => t.runs.some(r => r.agent === a && r.status === 'done')) ? '曾回应' : '待验证')
}
const charge = r => r.estimatedUSD != null ? 'CLI 估算 $' + r.estimatedUSD.toFixed(5) + '，非实扣' : '未提供费用'
const when = ms => new Date(ms).toDateString() === new Date().toDateString() ? time(ms) : new Date(ms).toLocaleDateString('zh-CN') + ' ' + time(ms)
const statuses = { waiting: '待回填', queued: '排队中', running: '进行中', question: '等你回答', done: '已完成', failed: '未完成', stopped: '已停止', approval: '待确认', returned: '已退回', rejected: '已拒绝', interrupted: '已中断' }
const modes = { team: ['工作群', '按项目分工协作，可临时换人', 'group'], visual: ['点选预览', '支持静态 / Vite (React/Vue/Svelte) / Next 内嵌预览，点选修改并验收', 'target'], autonomous: ['自主开发', '自主探索改多文件，隔离跑测试与复核，审批后整批写回', 'terminal'], engineering: ['工程改动', '隔离修改已关联工程文件，复核并审批后写回', 'code'], image: ['Codex 生图', '生成一张图片，发送前确认', 'layers'], chat: ['单独对话', '只让点名的成员回答', 'bubble'], relay: ['接力协作', '负责人分工，队友复核，负责人修订', 'relay'], parallel: ['并行评审', '同时独立分析，再由负责人汇总', 'split'], write: ['修改文件', '先复核，再提交文件草稿供你确认', 'edit'] }
const hello = '活动允许在截止的最后一秒报名，20:00:00 当秒有效。请检查当前规则，列出截止前、截止时、截止后一秒三种预期，再给出修正方案。'
const time = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const elapsed = ms => Math.max(0, ms / 1000).toFixed(1) + ' 秒'
const other = (a, pref = '') => pickPeerAgent(a, pref, state?.available)
const act = (a, title, html, cls = '', id = '') => '<button type="button" title="' + esc(title) + '" aria-label="' + esc(title) + '" class="' + cls + '" data-action="' + a + '" data-id="' + esc(id) + '">' + html + '</button>'
function avatar(a) {
  const svg = a === 'cursor' ? '<path fill="white" d="M5 3 20 12 13 13.5 10 21Z"/>' : a === 'antigravity' ? '<path fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" d="M3 17C8 16 8 6 12 6S16 16 21 17"/>' : a === 'claude' ? '<g stroke="white" stroke-width="2.1" stroke-linecap="round">' + Array.from({ length: 12 }, (_, i) => '<path d="M12 3v7" transform="rotate(' + i * 30 + ' 12 12)"/>').join('') + '</g>' : '<path d="M7 7 12 12 7 17M13 17h5" stroke="white" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
  return '<span class="avatar ' + a + '"><svg width="24" height="24" viewBox="0 0 24 24">' + svg + '</svg></span>'
}

const input = $('#message'), dialog = $('#dialog')
let switching = false, pendingProject = '', state, project, rev = '', room = 'group', lead = 'codex', peer = 'cursor', mode = 'relay', selected = '', tab = 'detail', ref = null, menu = '', busy = false, offline = false, transferring = '', refreshID = 0, toastTimer
let conversationId = ''
const tasks = () => conversationFeed(project.tasks, room, conversationId)
const focus = () => tasks().find(t => t.id === selected) || tasks().findLast(t => ['running', 'question', 'approval'].includes(t.status)) || tasks().at(-1)
const repoName = dir => { if (!dir) return ''; const s = dir.replace(/[\\/]+$/, ''); return s.split(/[\\/]/).pop() || s }
const engTarget = t => t?.engineering ? t.refs?.find(r => r.kind === 'file') : null
const engPath = (t, full = false) => { const f = engTarget(t); if (!f) return ''; return full ? t.engineering.replace(/[\\/]+$/, '') + '/' + f.name : f.name }
const autoPhases = { queued: '排队中', planning: '自动分工中', consulting: '收集成员意见中', asserting: '生成验收断言中', visual: '点选预览中', exploring: '探索文件', implementing: '编写改动', testing: '隔离测试中', verifying: '自动页面验收中', reviewing: '队友复核中', revising: '自动修订中', question: '等你回答', approval: '待审批整批写回', done: '已整批写回', failed: '未完成', stopped: '已停止', rejected: '已拒绝', returned: '已退回', interrupted: '已中断', undone: '已整批撤回' }
const isAutoLike = t => Boolean(t && (t.mode === 'autonomous' || t.mode === 'visual'))
const assertionOpLabel = { text: '文本等于', placeholder: '占位符为', visible: '元素可见', click: '点击', fill: '输入', press: '按键', css: '样式为', contains: '包含文本', count: '数量为' }
const defaultRoleFocus = { codex: '统筹协调、方案把关与综合决策', antigravity: '文案生成、视频与图片分析', claude: '生产执行、快速整理与测试（仅执行）', cursor: '工程性能、资料检索与复核' }
const defaultImageComparison = [
  { id: 'nano-banana-3', label: 'Nano Banana 3 方案', connected: false, note: '本机工作台未接入 Nano Banana 3 接口，仅可在群内对比提示词、风格与构图思路，不会假装调用。' },
  { id: 'gpt-2-6', label: 'GPT 2.6 / Codex 生图方案', connected: false, codexCli: true, note: '未直连独立 GPT 2.6 API；实际生图仅在手动点击「确认生图」后通过本机 Codex CLI 执行（模型能力以账号为准）。' }
]
const pluginCategoryOrder = [
  { id: 'frontend', label: '前端与界面', hint: 'codex-frontend-ui、codex-frontend-design 等' },
  { id: 'engineering', label: '测试与工程', hint: 'codex-page-testing、codex-test-strategy、codex-debug、codex-code-review' },
  { id: 'ppt', label: 'PPT 演示', hint: 'codex-presentations、codex-frontend-slides' },
  { id: 'product', label: '产品与策划', hint: 'codex-product-discovery、codex-product-strategy、codex-requirements、codex-writing-zh' },
  { id: 'video', label: '宣传视频', hint: 'codex-brand-launch-video、codex-product-launch-video、codex-video-model-workflow' },
  { id: 'modeling', label: '3D 建模', hint: 'codex-blender-art-engineer、codex-blender-geometry-specialist、codex-blender-lookdev-specialist、codex-blender-modeler' }
]
const visualSessions = new Map()
const pluginExecDrafts = new Map()
const branchRecords = new Map()
const artifactTextCache = new Map()
const artifactTextPending = new Set()
const dismissedArtifactJobs = new Set()
const QUESTION_DRAFTS_KEY = 'agenthub.questionDrafts'
const questionStates = new Map()
let composingQuestionKey = '', deferredRefreshDraw = false
let pluginCategory = 'all', activeModalKind = ''
// Hydrate unfinished blocking-question drafts across page reloads and project switches.
function loadQuestionDrafts() {
  try {
    const raw = localStorage.getItem(QUESTION_DRAFTS_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && v) {
        questionStates.set(k, { draft: v, submitting: false, chosenOption: '', error: '' })
      }
    }
  } catch { }
}
function persistQuestionDrafts() {
  try {
    const obj = {}
    let count = 0
    for (const [k, v] of questionStates.entries()) {
      if (typeof v?.draft === 'string' && v.draft) {
        obj[k] = v.draft
        if (++count >= 30) break
      }
    }
    if (count) localStorage.setItem(QUESTION_DRAFTS_KEY, JSON.stringify(obj))
    else localStorage.removeItem(QUESTION_DRAFTS_KEY)
  } catch { }
}
function getQuestionState(pid, tid, qid) {
  const key = questionDraftKey(pid, tid, qid)
  if (!key) return { draft: '', submitting: false, chosenOption: '', error: '' }
  if (!questionStates.has(key)) {
    questionStates.set(key, { draft: '', submitting: false, chosenOption: '', error: '' })
  }
  return questionStates.get(key)
}
function setQuestionDraft(pid, tid, qid, val) {
  const key = questionDraftKey(pid, tid, qid)
  if (!key) return
  const st = getQuestionState(pid, tid, qid)
  st.draft = String(val ?? '')
  if (st.draft.trim() && st.error === '请先选择一个选项或输入回答内容。') st.error = ''
  persistQuestionDrafts()
}
function clearQuestionState(pid, tid, qid = '') {
  let changed = false
  const exact = qid ? questionDraftKey(pid, tid, qid) : ''
  const prefix = `${pid}:${tid}:`
  for (const k of [...questionStates.keys()]) {
    if (exact ? k === exact : k.startsWith(prefix)) {
      questionStates.delete(k)
      changed = true
    }
  }
  if (changed) persistQuestionDrafts()
}
// Prune stale drafts only for the currently loaded project so other projects' drafts remain intact.
function pruneProjectQuestionStates(proj) {
  if (!proj?.id) return
  const activeKeys = new Set()
  for (const t of proj.tasks || []) {
    if (t.status === 'question' && t.question?.id) {
      const k = questionDraftKey(proj.id, t.id, t.question.id)
      if (k) activeKeys.add(k)
    }
  }
  const prefix = proj.id + ':'
  let changed = false
  for (const [k, st] of [...questionStates.entries()]) {
    if (k.startsWith(prefix) && !activeKeys.has(k) && !st.submitting) {
      questionStates.delete(k)
      changed = true
    }
  }
  if (changed) persistQuestionDrafts()
}
loadQuestionDrafts()
// Keep active lead and peer compliant with the active mode and DeepSeek execution-only policy.
function syncModeAgents(nextMode = mode) {
  if (nextMode === 'team') {
    const cfg = roster()
    lead = cfg.lead
    peer = pickPeerAgent(lead, peer, state?.available)
    return
  }
  const resolved = resolveModeAgents({ mode: nextMode, lead, peer, available: state?.available })
  lead = resolved.lead
  if (resolved.peer) peer = resolved.peer
}
let diagCache = null, diagLoading = false, diagDismissed = false
const probes = new Map()
const probeKey = agent => JSON.stringify([project.id, state.modelSettings.project[agent] || state.modelSettings.global[agent]])
let updateState = { checking: false, result: null }
const artifactView = { projectId: '', mode: 'browse', kind: 'all', selectedId: '', selectedFile: '', fileForId: '', htmlMode: 'sandbox', compareBase: '', compareNext: '', compareFile: '', comparePair: '', loadingFile: false, error: '' }
// Reset Artifact Center selection state on project change (and optionally category filter).
function resetArtifactSelection(resetFilter = false) {
  if (resetFilter) artifactView.kind = 'all'
  artifactView.selectedId = ''
  artifactView.selectedFile = ''
  artifactView.fileForId = ''
  artifactView.htmlMode = 'sandbox'
  artifactView.compareBase = ''
  artifactView.compareNext = ''
  artifactView.compareFile = ''
  artifactView.comparePair = ''
}
// Pick default artifact file: valid backend previewFile first, then preview image, then first file.
function resolveDefaultArtifactFile(art) {
  const files = Array.isArray(art?.files) ? art.files : []
  if (!files.length) return ''
  const hinted = typeof art?.previewFile === 'string' ? art.previewFile.trim() : ''
  if (hinted && files.some(f => f?.name === hinted)) return hinted
  const imgs = files.filter(f => classifyArtifactPreview(f) === 'safe-img')
  if (imgs.length) {
    const preferred = imgs.find(f => /(?:^|[/_-])(preview|cover|poster|thumb|thumbnail|slide|render|view)(?:[._-]|$)/i.test(String(f.name || '')))
    return (preferred || imgs[0]).name
  }
  return files[0]?.name || ''
}
// Describe actual visual preview execution truthfully (Vite runs a temporary build, not a dev server).
function visualFrameworkToolDesc(fw) {
  if (!fw || fw.kind === 'static') return '独立静态预览服务'
  if (fw.isNext || fw.kind === 'next') return 'Next.js 临时构建并本地提供（非开发服务）'
  if (String(fw.kind || '').startsWith('vite')) return fw.label + ' 临时构建并静态提供（非开发服务）'
  return fw.toolLabel || '受信任本地构建与预览'
}
function pageEvidenceTargetLabel(target) {
  if (target === 'web') return '页面预览'
  if (target === 'vue') return 'Vue'
  if (target === 'react') return 'React'
  if (target === 'vite-react') return 'Vite · React'
  if (target === 'vite-vue') return 'Vite · Vue'
  if (target === 'vite-svelte') return 'Vite · Svelte'
  if (target === 'next') return 'Next.js'
  return String(target || '页面')
}
function pluginExecState(pid = project?.id) {
  const key = pid || 'default'
  if (!pluginExecDrafts.has(key)) {
    const firstAvail = COUNCIL_MEMBERS.find(m => state?.available?.[m]) || members.find(m => state?.available?.[m]) || 'cursor'
    pluginExecDrafts.set(key, { kind: 'pptx', agent: firstAvail, prompt: '', submitting: false, error: '' })
  }
  return pluginExecDrafts.get(key)
}
function projectArtifacts() {
  return Array.isArray(state?.artifacts) ? [...state.artifacts].sort((a, b) => ((b.createdAt || 0) - (a.createdAt || 0)) || ((b.version || 0) - (a.version || 0)) || String(b.id || '').localeCompare(String(a.id || ''))) : []
}
function projectArtifactJobs() {
  return Array.isArray(state?.artifactJobs) ? state.artifactJobs : []
}
function artifactFileURL(artifactId, fileName, download = false) {
  const params = new URLSearchParams({ id: project.id, artifact: artifactId, file: fileName })
  if (download) params.set('download', '1')
  return '/api/artifacts/file?' + params.toString()
}
async function fetchArtifactText(artifactId, fileName) {
  const key = project.id + ':' + artifactId + ':' + fileName
  if (artifactTextCache.has(key)) return artifactTextCache.get(key)
  const res = await fetch(artifactFileURL(artifactId, fileName), { headers: await authHeaders() })
  if (!res.ok) {
    let msg = '无法读取成果文件'
    try { msg = (await res.json()).error || msg } catch { }
    throw Error(msg)
  }
  const txt = await res.text()
  if (artifactTextCache.size > 40) artifactTextCache.clear()
  artifactTextCache.set(key, txt)
  return txt
}
function visualState(pid = project?.id) {
  if (!pid) return { open: false, entry: 'index.html', entryTouched: false, trustedConfirm: false, preview: null, pick: null, prompt: '', lead: 'antigravity', peer: 'cursor', collapsed: false, starting: false, submitting: false, error: '' }
  if (!visualSessions.has(pid)) {
    const initPeer = pickPeerAgent('antigravity', 'cursor', state?.available)
    visualSessions.set(pid, { open: false, entry: 'index.html', entryTouched: false, trustedConfirm: false, preview: null, pick: null, prompt: '', lead: isCouncilMember('claude') ? 'claude' : 'antigravity', peer: initPeer, collapsed: false, starting: false, submitting: false, error: '' })
  }
  const st = visualSessions.get(pid)
  st.peer = pickPeerAgent(st.lead, st.peer, state?.available)
  return st
}
function validVisualPreview(raw) {
  const p = raw?.preview || raw
  if (!p || typeof p !== 'object') return null
  if (typeof p.url !== 'string' || typeof p.origin !== 'string' || typeof p.nonce !== 'string' || !p.nonce.trim()) return null
  let parsed
  try { parsed = new URL(p.url) } catch { return null }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port) return null
  if (parsed.origin !== p.origin) return null
  // Embedded visual preview must run on an independent loopback origin distinct from AgentHub.
  if (parsed.origin === window.location.origin) return null
  return {
    url: parsed.href,
    origin: parsed.origin,
    nonce: p.nonce.trim(),
    entry: typeof p.entry === 'string' ? p.entry : '',
    framework: typeof p.framework === 'string' ? p.framework : ''
  }
}
const autoTests = new Map()
let catalogLoading = '', wsCheckBusy = false, lastWsCheck = null
const isVibe = () => project?.userMode === 'vibe'
const pluginStateLabel = { ready: '已就绪', missing: '缺少依赖', restricted: '受限', unavailable: '未配置' }
function areaLabel(paths) {
  const areas = new Set()
  for (const p of paths || []) {
    if (!p) continue
    if (/^packages\/([^/]+)\//.test(p)) {
      const pkg = p.match(/^packages\/([^/]+)\//)[1]
      areas.add(pkg.includes('react') ? 'React 预览页' : pkg.includes('vue') ? 'Vue 预览页' : pkg === 'core' ? '核心功能' : '功能模块 ' + pkg)
    } else if (/^public\//.test(p)) areas.add('工作台页面')
    else if (/^tests?\//.test(p)) areas.add('自动化验证')
    else areas.add('工程功能')
  }
  return [...areas].slice(0, 4)
}
function defaultParallelCfg() {
  return normalizeParallelConfig({ enabled: false, peer: 'cursor', workers: [{ agent: 'antigravity', scope: '', files: [] }, { agent: 'codex', scope: '', files: [] }] }, state?.available)
}
function selectedAutoTests() {
  const wi = project?.workspaceInfo || library?.workspaceInfo
  const ego = state?.ego || library?.ego || { ready: false, reason: '未检测到 ego-browser' }
  const available = library?.id === project?.id && Array.isArray(library.tests) ? library.tests : []
  const hasPnpm = Boolean(wi && (wi.kind === 'pnpm-workspace' || wi.kind === 'vitest-project'))
  const defaultRunner = hasPnpm && wi.vitestReady ? 'pnpm-vitest' : available.length ? 'node-test' : hasPnpm ? 'pnpm-vitest' : 'node-test'
  const saved = autoTests.get(project?.id)
  const runner = saved?.runner || defaultRunner
  const files = saved ? saved.files.filter(f => available.includes(f)) : [...available]
  const checks = {
    typecheck: Boolean(saved?.checks?.typecheck && wi?.typecheckReady),
    build: Boolean(saved?.checks?.build && wi?.buildReady)
  }
  const parallelDev = saved?.parallelDev ? normalizeParallelConfig(saved.parallelDev, state?.available) : defaultParallelCfg()
  const defaultTargets = wi?.previews?.length ? [...wi.previews] : ['react']
  const pageCheck = saved?.pageCheck
    ? {
      enabled: Boolean(saved.pageCheck.enabled && runner === 'pnpm-vitest' && wi?.previewReady),
      preset: ['basic', 'vct-quick-size'].includes(saved.pageCheck.preset) ? saved.pageCheck.preset : 'vct-quick-size',
      expectedStep: Math.min(5, Math.max(1, Number(saved.pageCheck.expectedStep) || 2)),
      targets: (saved.pageCheck.targets || []).filter(t => defaultTargets.includes(t))
    }
    : { enabled: false, preset: wi?.previews?.length ? 'vct-quick-size' : 'basic', expectedStep: 2, targets: defaultTargets }
  if (!pageCheck.targets.length) pageCheck.targets = [...defaultTargets]
  const ready = runner === 'pnpm-vitest' ? Boolean(wi?.vitestReady) : files.length > 0
  return { runner, available, files, checks, parallelDev, pageCheck, wi, ego, hasPnpm, ready, confirmed: Boolean(saved?.confirmed && ready) }
}
async function ensureCatalog() {
  if (!project || !project.workspace) return null
  if (library?.id === project.id) return library
  if (catalogLoading === project.id) return null
  const pid = project.id
  catalogLoading = pid
  try {
    const data = await request('catalog?id=' + encodeURIComponent(pid))
    if (project?.id === pid) {
      library = { id: pid, ...data }
      if (!autoTests.has(pid)) {
        const wi = project.workspaceInfo || data.workspaceInfo
        const hasPnpm = Boolean(wi && (wi.kind === 'pnpm-workspace' || wi.kind === 'vitest-project'))
        const tests = Array.isArray(data.tests) ? data.tests : []
        const runner = hasPnpm && wi.vitestReady ? 'pnpm-vitest' : tests.length ? 'node-test' : hasPnpm ? 'pnpm-vitest' : 'node-test'
        autoTests.set(pid, { runner, files: [...tests], checks: { typecheck: false, build: false }, confirmed: false })
      }
      tools()
    }
    return library
  } catch { return null }
  finally { if (catalogLoading === pid) catalogLoading = '' }
}
const badge = t => {
  const undone = Boolean(t.undone || t.autonomous?.undone)
  const written = Boolean(t.written || t.autonomous?.written)
  const cls = undone ? 'undone' : t.status
  const label = undone ? '已撤回' : (t.engineering || isAutoLike(t)) && written && t.status === 'done' ? '已写回' : t.mode === 'external' && t.status === 'done' ? '已回填' : statuses[t.status]
  return `<span class="tag ${cls}">${label}</span>`
}
const titleFor = t => t.text.split('\n')[0].slice(0, 50)
const draftKey = () => composerKey(project.id, room, conversationId)
const drafts = createComposerStore(localStorage)
const replyDrafts = new Map()
const pendingSends = new Map()
const lastThread = new Map()
let viewGeneration = 0
// A selection belongs to its originating conversation. Only the active preview can renew it.
const vctBridge = createVctBridge()
const vctChanges = new Map()
window.addEventListener('message',event=>vctBridge.receive(event))
function vctBinding() {
  const owner = project.id, member = room, cid = conversationId
  return {
    key:draftKey(), generation:viewGeneration,
    label:room === 'group' ? '项目协作' : names[room] + ' · ' + threadTitle(currentConversation()),
    cancel:()=>vctBridge.cancel(),
    navigate:()=>{ if (project.id === owner) roomChange(member,true,cid) },
    transfer:async()=>{
      if (busy || switching) return toast('请等当前操作结束再交接。')
      const key = draftKey(), generation = viewGeneration
      try {
        const change = await vctBridge.request(window.readVctSession)
        if (generation !== viewGeneration || key !== draftKey() || busy) return
        const old = vctChanges.get(key)
        if (old && formatVctChange(old.change) !== formatVctChange(change)) {
          toast('当前草稿已有另一项微调，移除后才能替换。')
          return
        }
        vctChanges.set(key,{change, epoch:project.preview.startedAt, target:project.preview.target})
        tools()
        input.focus()
        toast('已附到当前草稿，尚未发送或写入。')
        return true
      } catch (err) { if (generation === viewGeneration) toast(err.message) }
    }
  }
}
function vctDraftHtml() {
  const item = vctChanges.get(draftKey())
  if (!item) return ''
  const stale = item.epoch !== project.preview?.startedAt || project.preview?.status !== 'running'
  const summary = formatVctChange(item.change)
  const at = summary.lastIndexOf(' · ')
  return '<div class="vctDraft' + (stale ? ' stale' : '') + '">' + icon('target',16) +
    '<div><strong>' + esc(summary.slice(0,at)) + '</strong><small>' +
    (stale ? '原预览已结束，请移除后重新点选' : esc(summary.slice(at+3)) + ' · 待发送') + '</small></div>' +
    act('dropVct','移除本轮微调',icon('close',15),'icon') + '</div>'
}
function vctMessage(item, contents) {
  return contents + '\n\n[网页微调 · 尚未写入]\n' + formatVctChange(item.change) +
    '\n保持其余实例和共享定义不变。若无法只调整此处，请停止并说明。'
}
async function recheckVct(item, contents) {
  const session = window.readVctSession?.()
  if (!session || item.epoch !== session.epoch || item.target !== session.target) {
    throw Error('请展开原 VCT 预览核对微调，或移除这条微调。')
  }
  const signature = JSON.stringify([mode,lead,peer,pluginState(),ref?.id,attached().map(x=>[x.kind,x.name,x.hash])])
  const current = await vctBridge.request(window.readVctSession)
  if (contents !== input.value.trim() || item !== vctChanges.get(draftKey()) ||
      signature !== JSON.stringify([mode,lead,peer,pluginState(),ref?.id,attached().map(x=>[x.kind,x.name,x.hash])]) ||
      JSON.stringify(current) !== JSON.stringify(item.change)) throw Error('目标或草稿已变化，请重新核对后发送。')
  return vctMessage(item,contents)
}
const effortLabels = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }
// These labels describe what each stage can prove. A guide is input, not a tool call.
function routeName(route) {
  const configured = ({official:'官方 Claude',cli:'本机 CLI',api:'外接 API'})[route] || '来源未记录'
  return state?.setup?.simulation === true ? '模拟 · ' + configured : configured
}
function modelSourceName(source) {
  return ({conversation:'仅此对话',project:'项目默认',global:'全局默认',route:'服务配置',default:'成员默认'})[source] || '未记录'
}
function receiptValue(name, value) {
  return '<div><dt>' + esc(name) + '</dt><dd>' + esc(value) + '</dd></div>'
}
function guidanceList(items) {
  if (!items?.length) return ''
  return '<ul class="guideNames">' + items.map(item => {
    const origin = ({manual:'明确引用',auto:'自动匹配',selected:'手动选择'})[item.source] || '本轮指南'
    const label = guideTitle(item.resolvedName || item.name)
    const original = item.resolvedName && item.resolvedName !== item.name ? ' · 原选 ' + item.name : ''
    const size = Number.isInteger(item.chars) ? ' · ' + item.chars + ' 字符' : ''
    return '<li><strong>' + esc(label) + '</strong><small>' + esc(origin + original + size + (item.truncated ? ' · 已截短' : '')) + '</small></li>'
  }).join('') + '</ul>'
}
function runModelBadge(run) {
  const reported = confirmedModel(run)
  const caption = reported !== '未回报' ? reported : run.requestedModel ? '指定 ' + run.requestedModel : ''
  return caption ? '<small class="modelBadge" title="' + esc(reported !== '未回报' ? '成员回报的模型' : '请求值，成员尚未回报模型') + '">' + esc(caption) + '</small>' : ''
}
function observedTools(record) {
  if (!record.tools?.length) return ''
  const labels={command:'命令',file:'文件改动',read:'读取',search:'搜索',skill:'技能调用',mcp:'MCP 工具',other:'其他工具'}
  const results={ok:'报告成功',failed:'报告失败',unknown:'结果未确认'}
  const rows=record.tools.map((item,i)=>'<li><span>'+(i+1)+' · '+esc(labels[item.category]||'其他工具')+'</span><strong class="'+
    (item.status==='failed'?'toolFailed':item.status==='ok'?'toolOk':'')+'">'+esc(results[item.status]||'结果未确认')+'</strong></li>').join('')
  return '<div class="observedTools"><h4>'+(state.setup?.simulation?'试用记录':'工具回报')+'<span>'+
    (record.toolsLimited?'仅显示前 64 次':record.tools.length+' 次')+'</span></h4><ol>'+rows+'</ol>'+
    '<p class="turnNote">工具结果不代表已写回。写回状态请看任务详情。</p></div>'
}
function turnReceipt(t, r) {
  const record = r.receipt
  if (!record) return ''
  const continuity = ({native:'请求原生续聊',excerpt:'带近期节选新开',new:'新开'})[record.continuation] || '未记录'
  const stateText = r.status === 'done' ? '本轮回执' : r.status === 'running' ? '本次请求' : '本次记录'
  const guides = record.skills || []
  const translation = r.translation?.inputChecked === true ? '输入已校验' + (r.translation.status === 'failed' ? ' · 回复翻译未完成' : '') : ''
  return '<details class="turnReceipt"><summary>' + stateText + ' · ' + esc(routeName(record.route)) +
    ' · ' + esc(continuity) + (guides.length ? ' · ' + guides.length + ' 项指南' : '') +
    (record.tools?.length ? ' · 工具 '+record.tools.length+(record.toolsLimited?'+':'')+' 次'+
      (record.tools.some(x=>x.status==='failed')?' · 有失败':record.tools.some(x=>x.status==='unknown')?' · 有未确认结果':'') : '') +
    '</summary><dl class="turnFacts">' + receiptValue('请求模型', t.models?.[r.agent] ? modelLabel(t.models[r.agent]) : r.requestedModel || '成员默认') +
    receiptValue('回报模型', confirmedModel(r)) + receiptValue('本机权限',record.access || '未记录') +
    (translation ? receiptValue('语言处理',translation) : '') +
    receiptValue('插件选择',turnSourceLabels(t.plugins)) +
    '</dl>' + guidanceList(guides) + observedTools(record) + (guides.length ? '<p class="turnNote">这里只记录提供给成员的指南。工具调用和文件写回另行确认。</p>' : '') + '</details>'
}
let nextPreview = 0
function previewContents(msg, plan) {
  const who = [nativeNames[plan.lead] || plan.lead, plan.peer ? '复核 ' + (nativeNames[plan.peer] || plan.peer) : ''].filter(Boolean)
  const summary = msg.room === 'group' ? '项目协作' : taskLocation(msg)
  const refs = (plan.refs || []).filter(x=>x.kind !== 'skill')
  const subject = msg.visual?.pick ? '<p class="turnTarget">选中元素 · ' + esc(msg.visual.pick.selector) + '</p>' : ''
  return '<div class="turnPlan"><h3>' + esc(summary) + '</h3>' + subject +
    '<div class="turnPrompt">' + esc(msg.text) + '</div><dl class="turnFacts">' +
    receiptValue('计划成员',who.join(' · ')) + receiptValue('服务来源',routeName(plan.route)) +
    receiptValue('模型', modelLabel(plan.choice) + ' · ' + modelSourceName(plan.modelSource)) +
    receiptValue('文件权限',plan.access || '等待核实') +
    (plan.lead === 'claude' ? receiptValue('语言处理',state?.setup?.simulation ? '模拟成员只在本机回复，未调用真实翻译或模型' : '发送前检查输入语言，保留本机原稿') : '') +
    receiptValue('引用材料',refs.length ? refs.map(x=>x.name).join('、') : '没有额外附件') +
    receiptValue('只读指南',turnSourceLabels(plan.plugins)) + '</dl>' +
    guidanceList(plan.plugins?.skills) +
    '<p class="turnNote">预览不会调用模型。正文里提到的路径只在提交时按权限检查。实际参与成员、权限和模型以回执为准。</p>' +
    '<p id="turnError" role="alert"></p></div>'
}
async function showTurnPreview(msg, kind, fromComposer) {
  const generation = viewGeneration, sequence = ++nextPreview
  const key = draftKey(), stateText = input.value
  const identity = {plugins:pluginDrafts.get(key),refs:references.get(key),reply:ref,vct:vctChanges.get(key),mode}
  const stateVersion = drafts.capture(key).version
  const visualInput = kind === 'visual' ? visualState().prompt : ''
  const valid = () => sequence === nextPreview && generation === viewGeneration && key === draftKey() &&
    stateVersion === drafts.capture(key).version && stateText === input.value && identity.mode === mode &&
    (kind !== 'visual' || visualInput === visualState().prompt) && identity.plugins === pluginDrafts.get(key) &&
    identity.refs === references.get(key) && identity.reply === ref && identity.vct === vctChanges.get(key)
  modal('本轮预览','<p class="quiet">正在核对本轮模型、权限和指南…</p>',act('close','返回编辑','返回编辑','minor'),false,'turnPlan')
  const open = () => dialog.open && activeModalKind === 'turnPlan' && sequence === nextPreview
  try {
    const {preview} = await action({...msg,action:'previewTurn'})
    if (!open()) return
    if (!valid()) throw Error('草稿已变化，请重新预览。')
    const proof = reviewedTurn(msg,generation,preview.fingerprint)
    const confirm = kind === 'visual' ? '确认开始' : '确认发送'
    modal('本轮预览',previewContents(msg,preview),act('close','返回编辑','返回编辑','minor') +
      '<button type="button" class="primary" id="sendReviewed">' + confirm + '</button>',false,'turnPlan')
    $('#sendReviewed').onclick = async event => {
      if (!open() || !valid() || busy || switching) { $('#turnError').textContent = '内容已变化或正在切换，请返回编辑后重新预览。'; return }
      event.currentTarget.disabled = true
      dialog.close()
      if (kind === 'visual' && !fromComposer) await submitVisual(undefined,false,proof)
      else await submit(event,false,false,false,proof)
    }
  } catch (e) {
    if (open()) modal('暂时无法预览','<p class="problem">' + esc(e.message) + '</p>',act('close','返回编辑','返回编辑','minor'),false,'turnPlan')
  }
}
// A selected response can propose a new task. The server checks the original text and the
// current workspace twice. No selection is a permission to execute or write.
let activeExecution = null
const replyJobs = new Map()
function displayOwner(t) { return t?.replyOrigin || t }
function sourceButton(t,r) {
  if (currentConversation()?.archived || examples && project.id !== examples.demo) return ''
  if (t.replyOrigin || t.imported || t.status !== 'done' || r.status !== 'done' ||
      !['team','chat','relay','parallel'].includes(t.mode) || !r.answer?.trim()) return ''
  return act('executeReply','按这段执行',icon('play',13)+'按这段执行','textbtn runFromReply',r.id)
}
function originLink(t) {
  if (!t.replyOrigin) return ''
  const origin = taskBy(t.replyOrigin.taskId)
  const who = origin?.runs.find(r=>r.id===t.replyOrigin.runId)?.agent
  const stateText = executionStatus(t)
  return '<div class="executionLine">' + icon('relay',16) + '<strong>' + esc(nativeNames[t.lead]) +
    ' 执行</strong><span>' + esc(stateText) + '</span>' +
    act('sourceReply','返回原回复',icon('back',13)+'查看 '+esc(nativeNames[who] || '成员')+' 的原回复','textbtn',t.id) + '</div>'
}
function revealOrigin(t) {
  const source = taskBy(t?.replyOrigin?.taskId)
  if (!source || !source.runs.some(r=>r.id === t.replyOrigin.runId)) return toast('原始回复不可用')
  go(source)
  const section = document.querySelector('#job-' + CSS.escape(source.id) + ' [data-reply="' + CSS.escape(t.replyOrigin.runId) + '"]')
  if (section) {
    section.scrollIntoView({block:'center'})
    section.querySelector('[data-action=executeReply]')?.focus({preventScroll:true})
  }
}
function localExecutors() {
  return ['codex','cursor','antigravity'].filter(a=>state.available[a] && !state.setup?.agents?.[a]?.api)
}
function executionDraft(t,r,selectedText) {
  const who = localExecutors()
  const where = {key:draftKey(),generation:viewGeneration,projectId:project.id,taskId:t.id,runId:r.id}
  const selected = selectedText && r.answer.includes(selectedText)
  const text = selected ? selectedText : r.answer.length<=6000 && !selectedText ? r.answer : ''
  activeExecution = {...where, excerpt:text, instruction:'',executor:who[0],author:r.agent,answer:r.answer}
  drawExecutionForm()
}
function isCurrentExecution(draft) {
  return draft && draft === activeExecution && draft.key === draftKey() &&
    draft.projectId === project.id && draft.generation === viewGeneration && !switching
}
function drawExecutionForm() {
  const d = activeExecution
  if (!isCurrentExecution(d)) return
  const who = localExecutors()
  const blocked = !project.workspace ? '需要先关联一个工作区，当前没有可操作的文件。'
    : project.localAccess !== 'workspace-write' ? '当前项目没有授予副本写入权限。请在项目权限中核对。'
    : !who.length ? '当前没有可用的本机执行成员。外接服务和官方 Claude 不能承担本地写入。' : ''
  const options = who.map(a=>'<option value="' + a + '"' + (a === d.executor ? ' selected' : '') + '>' + esc(nativeNames[a]) + '</option>').join('')
  const original = '<details class="sourceExcerpt"><summary>查看原回复，选中后可摘录</summary><textarea aria-label="原回复" id="originalReply" rows="6" readonly>' +
    esc(d.answer) + '</textarea>' + act('takeSelection','使用选中的原文','使用选中的原文','minor') + '</details>'
  const form = '<p class="quiet">' + esc((room === 'group' ? nativeNames[d.author] + ' · ' : '') + taskLocation(taskBy(d.taskId))) +
    '</p><label for="replyExcerpt">交给执行者的原文</label><textarea id="replyExcerpt" rows="5" maxlength="6000" placeholder="请从原回复中选取连续的一段文字">' +
    esc(d.excerpt) + '</textarea>' + original + '<label for="replyInstruction">补充要求或验收条件（可选）</label>' +
    '<textarea id="replyInstruction" rows="2" maxlength="1200" placeholder="例如，只改这一张卡片，并核对相邻卡片">' + esc(d.instruction) + '</textarea>' +
    '<label class="executionMember">本机执行者<select id="replyExecutor">' + options + '</select></label>' +
    '<p class="turnNote">执行者会在关联工作区的隔离副本里工作。其他对话、原附件和插件授权不会转交。</p>'
  modal('按这段执行','<div class="executionForm">' + (blocked ? '<p class="problem">' + esc(blocked) + '</p>' : form) +
    '<p id="executionError" role="alert"></p></div>',act('close','取消','取消','minor') +
    (blocked ? '' : act('reviewExecution','核对执行范围','核对执行范围','primary')),false,'execution')
  if (!blocked) $('#replyExcerpt').focus()
}
async function reviewExecution(button) {
  const d = activeExecution
  if (!isCurrentExecution(d)) return
  d.executor = $('#replyExecutor').value
  d.excerpt = $('#replyExcerpt').value
  d.instruction = $('#replyInstruction').value
  const error = $('#executionError')
  button.disabled = true
  try {
    const fields = replyFields(d.projectId,taskBy(d.taskId),d.runId,d.executor,d.excerpt,d.instruction)
    const {preview} = await action({...fields,action:'previewReplyExecution'})
    if (!isCurrentExecution(d) || !dialog.open || !button.isConnected) return
    if (preview?.executor !== fields.executor || !preview.fingerprint || preview.workspace !== project.workspace) {
      throw Error('执行对象或工作区已变化，请重新核对。')
    }
    const signature = preview.fingerprint
    if (!replyJobs.has(signature)) {
      if (replyJobs.size >= 100) replyJobs.delete(replyJobs.keys().next().value)
      replyJobs.set(signature,crypto.randomUUID())
    }
    d.request = {...fields,action:'executeReply',key:replyJobs.get(signature),previewFingerprint:preview.fingerprint,confirm:true}
    d.signature = signature
    const executionCost = state.setup?.simulation ? '本次使用离线模拟成员，不调用真实模型。' :
      '确认后会新增一次执行任务，可能消耗所选成员的模型额度。'
    modal('核对执行范围','<div class="turnPlan"><h3>'+esc(nativeNames[d.author])+' 的回复 → '+esc(nativeNames[d.executor])+
      '</h3><div class="turnPrompt">'+esc(fields.excerpt)+'</div><dl class="turnFacts">'+
      (fields.instruction ? receiptValue('补充要求',fields.instruction) : '') +
      receiptValue('执行模型',modelLabel(preview.choice)) + receiptValue('工作区',preview.workspace) +
      receiptValue('执行权限',preview.access) + receiptValue('写回方式','先看差异，再单独批准写回。') +
      '</dl><p class="turnNote">' + esc(executionCost) + '不转交其他聊天记录。这里不会对每次工具调用逐一审批。</p>' +
      '<p id="executionError" role="alert"></p></div>',act('editExecution','返回修改','返回修改','minor') +
      act('confirmExecution','确认在副本执行','确认在副本执行','primary'),false,'execution')
  } catch (e) { error.textContent = e.message }
  finally { button.disabled = false }
}
async function confirmExecution(button) {
  const d = activeExecution
  if (!isCurrentExecution(d) || !d.request || d.submitting) return
  const error = $('#executionError')
  d.submitting = true
  button.disabled = true
  const back = dialog.querySelector('[data-action=editExecution]')
  if (back) back.disabled = true
  try {
    const {task} = await action(d.request)
    if (project.id === d.projectId) await refresh(true)
    if (!isCurrentExecution(d) || !button.isConnected || !dialog.open) return
    const child = taskBy(task)
    if (child?.replyOrigin?.taskId !== d.taskId || child.replyOrigin.runId !== d.runId || child.lead !== d.executor) {
      throw Error('还未读回匹配的任务。请核对任务列表，重试会沿用这次的请求编号。')
    }
    replyJobs.delete(d.signature)
    activeExecution = null
    dialog.close()
    go(child)
    toast('已交给 ' + nativeNames[child.lead] + '，结果会留在原回复下。')
  } catch (e) { error.textContent = e.message }
  finally { d.submitting = false; button.disabled = false; if (back) back.disabled = false }
}
let selectedReply = null
document.addEventListener('pointerdown', e => {
  const b = e.target.closest?.('[data-action=executeReply]')
  selectedReply = null
  if (!b) return
  const answer = b.closest('.reply')?.querySelector('.answer')
  const range = window.getSelection()
  if (answer && range?.rangeCount && !range.isCollapsed && answer.contains(range.anchorNode) && answer.contains(range.focusNode)) {
    selectedReply = {run:b.dataset.id,text:range.toString().trim()}
  }
})
function currentConversation() {
  return project?.conversations?.find(c => c.id === conversationId && c.room === room)
}
function threadTitle(c) {
  if (!c) return '原有对话'
  const same = project.conversations.filter(x => x.room === c.room && x.title === c.title)
  return same.length > 1 || c.title === '原有对话' ? c.title + ' · ' + c.id.slice(0, 6) : c.title
}
function taskLocation(t) {
  if (t.replyOrigin) return taskLocation(t.replyOrigin) + ' · ' + nativeNames[t.lead] + ' 执行'
  if (t.room === 'group') return '项目协作'
  const c = project.conversations?.find(x => x.room === t.room && x.id === t.conversationId)
  return names[t.room] + ' · ' + threadTitle(c)
}
function keepComposer() {
  const key = draftKey()
  drafts.write(key, input.value)
  if (ref) replyDrafts.set(key, ref)
  else replyDrafts.delete(key)
}
function captureSend(msg, kind) {
  keepComposer()
  const key = draftKey()
  const signature = JSON.stringify(msg)
  const slot = key + ':' + kind
  if (pendingSends.get(slot)?.signature !== signature) pendingSends.set(slot, {signature, key:crypto.randomUUID()})
  msg.key = pendingSends.get(slot).key
  return {key, slot, generation:viewGeneration, text:drafts.capture(key), plugins:pluginDrafts.get(key),
    citations:references.get(key), reply:ref}
}
function settleSend(ticket, task, clearText = true) {
  const {key, slot} = ticket
  pendingSends.delete(slot)
  const here = key === draftKey()
  if (here) keepComposer()
  const unchanged = pluginDrafts.get(key) === ticket.plugins && references.get(key) === ticket.citations &&
    (replyDrafts.get(key) || null) === ticket.reply && drafts.capture(key).version === ticket.text.version
  if (!unchanged) return
  if (!drafts.isCurrent(key) || pluginDrafts.isCurrent?.(key) === false) {
    if (here) toast('另一窗口保存了更新的草稿，已保留。刷新后可查看。')
    return
  }
  pluginDrafts.delete(key)
  references.delete(key)
  replyDrafts.delete(key)
  if (clearText && drafts.settle(ticket.text) && here) input.value = ''
  if (here) {
    ref = null
    if (ticket.generation === viewGeneration) { selected = task; tab = 'detail' }
  }
}
function restoreRoom() {
  const saved = continuity.read()
  roomChange(saved.room,false,saved.conversationId,saved)
}
const freshResults = createResultTracker()
function resultCount(count) {
  return count ? '<small class="freshResult" aria-label="'+count+' 项新结果">'+count+' 新</small>' : ''
}
function conversationRows(member) {
  const all = (project.conversations || []).filter(c => c.room === member)
  const archived = all.filter(c=>c.archived)
  const owned = all.filter(c=>!c.archived)
  const current = room === member
  const questions = project.tasks.filter(t => displayOwner(t).room === member && t.status === 'question').length
  const unseen = freshResults.count(project.id,member)
  const status = questions ? '<span class="count gold" title="等你回答">' + questions + '</span>'
    : unseen ? resultCount(unseen) : '<small>' + (all.length ? (owned.length + 1) + ' 条' : esc(connection(member))) + '</small>'
  const button = act('room', '私聊 ' + names[member], avatar(member) + '<span>' + names[member] + '</span>' + status,
    'nav member' + (current ? (all.length ? ' expanded' : ' chosen') : ''), member)
  if (!current || !all.length) return button
  const rows = [null, ...owned].map(c => {
    const cid = c?.id || ''
    const label = threadTitle(c)
    const active = conversationId === cid
    const items = project.tasks.filter(t => inConversation(t, member, cid))
    const pending = countPendingTasks(items).total
    const fresh = freshResults.count(project.id,member,cid)
    const suffix = pending ? '<small class="count gold">' + pending + '</small>' :
      items.some(t => ['running','queued'].includes(t.status)) ? '<small>进行中</small>' :
      fresh ? resultCount(fresh) : !active && drafts.read(composerKey(project.id, member, cid)) ? '<small>草稿</small>' : ''
    return '<button class="threadRow' + (active ? ' current' : '') + '" type="button" data-action="conversation" data-id="' + esc(cid) +
      '" aria-current="' + (active ? 'true' : 'false') + '" title="' + esc(label) + '">' +
      (active ? icon('check',13) : icon('bubble',13)) + '<span>' + esc(label) + '</span>' + suffix + '</button>'
  }).join('')
  const archive = archived.length ? act('archivedThreads','查看已归档私聊',icon('inbox',13)+'<span>已归档</span><small>'+archived.length+'</small>','threadRow'+(currentConversation()?.archived?' current':''),member) : ''
  return button + '<div class="threadList" role="group" aria-label="' + esc(names[member]) + ' 的对话">' + rows + archive + '</div>'
}
function privateHeading() {
  const c = currentConversation()
  const name = c ? threadTitle(c) : '原有对话'
  const title = '<span>' + esc(name) + '</span>' + (c ? icon('edit',13) : '')
  const line = c ? act('renameConversation', '重命名对话 ' + name, title, 'threadName', c.id) : '<div class="threadName">' + title + '</div>'
  return avatar(room) + '<div class="privateHeading"><small>' + esc(names[room]) + '</small>' + line + '</div>'
}
function archiveControl(c) {
  const restore = Boolean(c.archived)
  const text = restore ? '恢复对话' : '归档对话'
  return act(restore?'restoreConversation':'archiveConversation',text,text,'minor archiveControl',c.id+'@'+(c.archiveRevision||0))
}
function showArchivedThreads() {
  const items = (project.conversations||[]).filter(c=>c.room===room && c.archived)
  const list = items.map(c=>'<div class="archivedRow">'+
    act('readArchived','查看 '+threadTitle(c),icon('bubble',16)+'<span>'+esc(threadTitle(c))+'</span>','menuitem',c.id)+archiveControl(c)+'</div>').join('')
  modal('已归档 · '+names[room],'<p class="quiet">点名称查看历史。恢复后可在原对话继续。</p>'+
    (list || '<p>暂无已归档对话</p>')+'<p id="conversationError" role="alert"></p>','',false,'archive')
}
async function changeArchive(button,archived) {
  const [cid,revision]=button.dataset.id.split('@')
  const target=project.conversations?.find(c=>c.id===cid && c.room===room)
  const pid=project.id, gen=viewGeneration
  const error=dialog.open?$('#conversationError'):null
  const warn=msg=>{ if(error?.isConnected && dialog.open)error.textContent=msg;else toast(msg) }
  if (!target || archived && cid!==conversationId || switching || busy || loadingRefs) return warn('对话正在变化，请稍后重新选择。')
  if ($('#conversationTitle') && dialog.open && $('#conversationTitle').value.trim() !== target.title) return warn('请先保存或取消名称修改。')
  button.disabled=true
  try {
    const {conversation}=await action({action:'setConversationArchived',room,conversationId:cid,archived,expectedRevision:Number(revision)})
    if (pid!==project.id) return
    await refresh(true)
    if (pid!==project.id || gen!==viewGeneration || switching || (error && (!button.isConnected || !dialog.open))) return
    const saved=project.conversations?.find(c=>c.id===cid && c.room===room)
    if (!saved || saved.archiveRevision!==conversation.archiveRevision || Boolean(saved.archived)!==archived) throw Error('未能核对最新归档状态，请刷新后查看。')
    if (dialog.open) dialog.close()
    roomChange(room,true,archived?'':cid)
    toast(archived?'已归档，可在成员下方的「已归档」恢复。':'对话已恢复，可以继续。')
  } catch(e) {
    if (pid===project.id && gen===viewGeneration) warn(e.message)
  } finally { button.disabled=false }
}
function openConversationDialog(c = null) {
  const target = c?.room || (room === 'group' ? (examples ? 'claude' : lead) : room)
  const options = visibleMembers().map(m => '<option value="' + m + '"' + (m === target ? ' selected' : '') + '>' + esc(names[m]) + '</option>').join('')
  const who = c ? '' : '<label>成员<select id="conversationMember">' + options + '</select></label>'
  const save = c ? '保存名称' : '创建对话'
  modal(c ? '管理私聊' : '新建私聊', who + '<label>对话名称<input type="text" id="conversationTitle" maxlength="80" autocomplete="off" value="' +
    esc(c?.title || '') + '" placeholder="例如，首页布局讨论"></label><p class="quiet">' +
    (c ? '归档只收起这条对话，历史和草稿保留。有待处理任务时请先处理。' : '新对话使用独立上下文，不会带入其他私聊的消息、文件和草稿。') +
    '</p><p id="conversationError" role="alert"></p>', (c?archiveControl(c):'') + act('close','取消','取消','minor') +
    act('saveConversation',save,save,'primary',c?.id || ''),false,'conversation')
  $('#conversationTitle').focus()
  $('#conversationTitle').select()
}
async function saveConversation(button) {
  const cid = button.dataset.id
  const pid = project.id, generation = viewGeneration
  const member = cid ? room : $('#conversationMember').value
  const title = $('#conversationTitle').value.trim()
  const error = $('#conversationError')
  if (!title) { error.textContent = '请填写对话名称'; $('#conversationTitle').focus(); return }
  button.disabled = true
  try {
    const {conversation} = await action({action:cid ? 'renameConversation' : 'createConversation', room:member, title, ...(cid ? {conversationId:cid} : {})})
    if (project.id !== pid) return
    await refresh(true)
    if (generation !== viewGeneration || project.id !== pid || !button.isConnected || !dialog.open) return
    if (!validConversation(project,member,conversation.id)) throw Error('尚未读回这条对话，请刷新列表后重试。')
    dialog.close()
    if (!cid) roomChange(member,true,conversation.id)
    else navigation()
    input.focus()
  } catch (e) { error.textContent = e.message }
  finally { button.disabled = false }
}
const onceTeams = new Map()
const onceLocalAccess = new Map()
const roster = () => normalizeTeamConfig(onceTeams.get(project.id) || project.teamConfig, state?.available)
const activeAgents = () => roster().seats.map(s => s.agent)
const pictureURL = t => '/api/picture?' + new URLSearchParams({ id: project.id, task: t.id })
const evidenceURL = (t, file) => '/api/evidence?' + new URLSearchParams({ id: project.id, task: t.id, file })
const references = new Map(), localFiles = new Map(), pluginDrafts = createPluginDrafts(localStorage)
const attached = () => references.get(draftKey()) || []
function pluginState() {
  return effectivePluginChoice(pluginDrafts.get(draftKey()), project?.pluginStatus?.availableSkills || [], attached())
}
function installedPlugins() {
  const ps = project?.pluginStatus
  if (Array.isArray(ps?.installedDetails)) return ps.installedDetails
  return (ps?.availableSkills || []).map(name => ({ name, label: name, description: '', category: 'frontend', categoryLabel: '前端与界面', readOnly: true }))
}
function pluginLabelOf(name) {
  return installedPlugins().find(x => x.name === name)?.label || name
}
function pluginRowHtml(item, ps, refSkills) {
  const checked = ps.mode === 'manual' && ps.skills.includes(item.name)
  const inRef = refSkills.has(item.name) || guideConflict(item.name,attached())
  const readBadge = ['ppt', 'product', 'video', 'modeling'].includes(item.category) ? '<span class="pluginReadTag">只读指南</span>' : ''
  return `<button type="button" role="menuitemcheckbox" aria-checked="${checked ? 'true' : 'false'}" class="pluginItem${checked ? ' checked' : ''}${inRef ? ' linkedRef' : ''}" data-action="togglePluginItem" data-id="${esc(item.name)}"${inRef ? ' disabled' : ''}>
  <span class="plugCheck">${checked ? icon('check', 13) : ''}</span>
  <span class="plugMeta"><strong>${esc(item.label)} ${readBadge}</strong><small><code>${esc(item.name)}</code>${inRef ? ' · 已通过 / 引用（不重复）' : item.description ? ' · ' + esc(item.description) : ''}</small></span>
 </button>`
}
function renderPluginPopover(focusName = '') {
  const box = $('#popover')
  if (!box) return
  const ps = pluginState(), list = installedPlugins()
  const refSkills = new Set(attached().filter(v => v.kind === 'skill').map(v => v.name))
  const categories = Array.isArray(project?.pluginStatus?.categories) && project.pluginStatus.categories.length
    ? project.pluginStatus.categories
    : pluginCategoryOrder.map(c => ({ id: c.id, label: c.label, count: list.filter(x => x.category === c.id).length }))
  if (pluginCategory !== 'all' && !categories.some(c => c.id === pluginCategory)) pluginCategory = 'all'
  const runningJob = projectArtifactJobs().find(j => j.status === 'running')
  const failedJob = !runningJob ? projectArtifactJobs().find(j => j.status === 'failed' || j.status === 'cancelled') : null
  const header = `<div class="pluginPopHead">
  <div class="pluginModeTabs" role="group" aria-label="本条消息插件模式">
   ${act('setPluginMode', '按意图自动匹配插件', '自动', ps.mode === 'auto' ? 'picked' : '', 'auto')}
   ${act('setPluginMode', '手动多选本条消息使用的插件', '手动' + (ps.skills.length ? ' (' + ps.skills.length + ')' : ''), ps.mode === 'manual' ? 'picked' : '', 'manual')}
   ${act('setPluginMode', '本条消息不使用插件', '本次不用', ps.mode === 'none' ? 'picked' : '', 'none')}
  </div>
  <div class="pluginPopActions">
   ${examples ? '' : act('openPluginExec', '执行可产出成果的插件（PPT / 产品 / 策划 / 视频 / 3D 模型 / 图片）', icon('play', 12) + '执行插件', 'pluginExecBtn')}
   ${act('closePopover', '完成并关闭插件面板', '完成', 'textbtn')}
  </div>
 </div>`
  const jobStrip = runningJob
    ? `<div class="pluginJobStrip running"><span>正在执行「${esc(artifactKindMeta(runningJob.kind).shortLabel)}」· ${esc(names[runningJob.agent] || runningJob.agent)} · <span data-start="${runningJob.startedAt}">${Math.max(0, Math.floor((Date.now() - runningJob.startedAt) / 1000))} 秒</span></span>${act('openPluginExec', '查看插件执行进度', '进度', 'textbtn')}${act('cancelArtifactJob', '取消本次插件执行', '取消', 'textbtn danger', runningJob.jobId)}</div>`
    : failedJob
      ? `<div class="pluginJobStrip failed"><span>上次「${esc(artifactKindMeta(failedJob.kind).shortLabel)}」${failedJob.status === 'cancelled' ? '已取消' : '执行失败'}</span>${act('recoverArtifactJob', '恢复参数并重试', '恢复重试', 'textbtn', failedJob.jobId)}</div>`
      : ''
  const catTabs = `<div class="pluginCatTabs" role="tablist" aria-label="插件分类">
  <button type="button" role="tab" aria-selected="${pluginCategory === 'all'}" class="${pluginCategory === 'all' ? 'picked' : ''}" data-action="setPluginCat" data-id="all">全部 (${list.length})</button>
  ${categories.map(c => {
    const hasPicked = ps.mode === 'manual' && list.some(x => x.category === c.id && ps.skills.includes(x.name))
    return `<button type="button" role="tab" aria-selected="${pluginCategory === c.id}" class="${pluginCategory === c.id ? 'picked' : ''}" data-action="setPluginCat" data-id="${esc(c.id)}">${hasPicked ? '<i class="catDot"></i>' : ''}${esc(c.label)}${c.count ? ' (' + c.count + ')' : ''}</button>`
  }).join('')}
 </div>`
  let rows = ''
  if (!list.length) {
    rows = '<div class="libHint">当前本机 ~/.codex/skills 中未发现可读的白名单技能。支持前端、测试、PPT、产品策划、宣传视频与 3D 建模只读指南。</div>'
  } else if (pluginCategory === 'all') {
    rows = categories.map(c => {
      const group = list.filter(x => (x.category || 'frontend') === c.id)
      if (!group.length) return ''
      const guardTag = ['ppt', 'product', 'video', 'modeling'].includes(c.id) ? '<span class="pluginReadTag">只读指南 · 不自动付费或外发</span>' : ''
      return `<div class="pluginGroupHead"><span>${esc(c.label)}</span>${guardTag}</div>` + group.map(item => pluginRowHtml(item, ps, refSkills)).join('')
    }).join('')
  } else {
    const filtered = list.filter(x => (x.category || 'frontend') === pluginCategory)
    const meta = pluginCategoryOrder.find(c => c.id === pluginCategory)
    rows = filtered.length
      ? filtered.map(item => pluginRowHtml(item, ps, refSkills)).join('')
      : `<div class="libHint">当前本机 ~/.codex/skills 中暂未安装「${esc(meta?.label || pluginCategory)}」分类的白名单技能${meta?.hint ? '（优先识别：' + esc(meta.hint) + '）' : ''}。</div>`
  }
  const foot = `<div class="pluginPopFoot"><span>${ps.mode === 'none' ? '本条消息将不注入任何自动或手选插件' : ps.mode === 'manual' ? (ps.skills.length ? '已多选 ' + ps.skills.length + ' / 6 项（只读指南）' : '手动 0 项，不自动补选。单独引用的指南保留。') : '按意图自动匹配只读指南；如需直接生成成果请点上方「执行插件」'}</span><span class="pluginFootLinks">${act('openArtifacts', '打开成果中心', '成果中心', 'textbtn')}${act('showPlugins', '查看项目默认插件与能力', '能力状态', 'textbtn')}</span></div>`
  box.innerHTML = `<div class="pluginPop">${header}${jobStrip}${catTabs}<div class="pluginPopList">${rows}</div>${foot}</div>`
  if (focusName) {
    box.querySelector('[data-action=togglePluginItem][data-id="' + CSS.escape(focusName) + '"]')?.focus()
  }
}
let candidates = [], token, option = 0, lookup = 0, library, uploadTarget, loadingRefs = 0
const refKind = { skill: 'Skill', document: '项目文件', file: '工程文件', upload: '文本快照', result: '共享成果' }
const traceOpen = new Map()
const answerOpen = new Map()
const errorOpen = new Map()
function vibeGoalText(t) {
  const raw = String(t?.text || '').split('\n').map(l => l.trim()).find(Boolean) || ''
  if (!raw) return ''
  // Prefer the first natural sentence when concise so Vibe goal cards never slice mid-filename.
  const sent = raw.match(/^[^。！？；!?;\n]{8,64}[。！？；!?;]/)
  if (sent) return sent[0]
  if (raw.length <= 56) return raw
  let cut = raw.slice(0, 56)
  if (/[A-Za-z0-9._/\\-]/.test(raw[56] || '')) cut = cut.replace(/[A-Za-z0-9._/\\-]+$/, '')
  cut = cut.replace(/[，、,:：\s]+$/, '').trim() || raw.slice(0, 52).trim()
  return cut + '…'
}
function vibeErrorSummary(t, rawErr) {
  const s = String(rawErr || '').trim()
  const isRepo = Boolean(isAutoLike(t) || t?.engineering)
  const untouched = isRepo ? '原工程未被修改，' : '原文件未被修改，'
  if (/^复核未通过/.test(s)) return '复核未通过：队友发现本轮改动存在风险或未完全满足要求。' + untouched + '可调整目标后点击「重新派发」。'
  if (/Vitest|测试未通过|测试超时|测试用例|测试已取消/.test(s)) return '自动验证未通过：临时副本中的测试未全部通过。' + untouched + '可查看原因并点击「重新派发」。'
  if (/构建未通过|Build 未通过|Typecheck 未通过|语法检查未通过|JSON 格式错误/.test(s)) return '工程检查未通过：代码构建或格式校验发现问题。' + untouched + '可点击「重新派发」或展开查看详情。'
  if (/额度已用尽|未登录|等待超时|任务已停止/.test(s)) {
    const first = s.split('\n')[0].slice(0, 80)
    return first + (first.endsWith('。') ? '' : '。') + untouched + '可处理后点击「重新派发」。'
  }
  const head = vibePreviewText(s.replace(/^复核未通过[：:]\s*/, '')).slice(0, 80)
  return '本轮未能完成：' + head + (head.endsWith('。') || head.endsWith('…') ? '' : '。') + untouched + '可点击「重新派发」。'
}
function renderError(t, vibe) {
  if (!t.error) return ''
  const who = names[t.runs.find(r => r.status === 'failed')?.agent] || '任务'
  const raw = /Individual quota reached/.test(t.error) ? '额度已用尽，请更换成员后重新派发。' : String(t.error)
  if (!vibe || (raw.length <= 140 && !raw.includes('\n'))) {
    return `<div class="problem">${esc(who)}：${esc(raw)}</div>`
  }
  const open = errorOpen.get(t.id) === true
  const summary = vibeErrorSummary(t, raw)
  return `<div class="problem vibeProblem"><div class="vibeProblemHead"><span class="tag failed">未通过</span><span>${esc(summary)}</span></div><div class="vibeProblemToggle">${act('toggleError', open ? '收起完整原因' : '查看完整原因', open ? '收起完整原因' : '查看完整原因', 'textbtn', t.id)}</div>${open ? `<div class="vibeProblemFull">${esc(who)}：${esc(raw)}</div>` : ''}</div>`
}
function vibePreviewText(s) {
  const clean = String(s || '').replace(/```[\s\S]*?```/g, '').trim()
  const lines = clean.split('\n').map(l => l.trim()).filter(l => l && !/^#{1,4}\s/.test(l))
  const base = (lines.slice(0, 2).join(' ') || clean).replace(/\s+/g, ' ').trim()
  if (base.length <= 130) return base
  const cut = base.slice(0, 130)
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'))
  return stop >= 36 ? cut.slice(0, stop + 1) : cut + '…'
}
function shouldFoldAnswer(s) {
  const text = String(s || '')
  if (text.length > 170 || text.includes('```')) return true
  return text.length > 95 && /(?:pnpm\s|vitest\b|packages\/|src\/|\.tsx?\b|font-size|border-radius|--[\w-]+)/i.test(text)
}
function renderAnswer(r, vibe) {
  if (r.translation?.status === 'failed') return '<small>自动翻译未完成，以下保留原文。</small><div class="answer">' + rich(r.answer) + '</div>'
  if (!vibe || !shouldFoldAnswer(r.answer)) return `<div class="answer">${rich(r.answer)}</div>`
  if (answerOpen.get(r.id) === true) return `<div class="answer">${rich(r.answer)}</div><div class="answerFoldRow">${act('toggleAnswer', '收起完整回复', '收起回复', 'textbtn', r.id)}</div>`
  return `<div class="answer vibeBrief">${inline(vibePreviewText(r.answer))}</div><div class="answerFoldRow">${act('toggleAnswer', '查看完整回复', '查看完整回复', 'textbtn', r.id)}</div>`
}
const eventName = { preparing: '正在准备上下文', launched: '本机进程已启动', session: '会话已建立', turn: '已开始本轮请求', thinking: '正在思考', composing: '正在生成回复', tool: '已请求使用工具', update: '收到执行进度', note: '进度说明', basis: '工作说明' }
function currentPhase(r) {
  const last = r.activity?.at(-1)
  if (!last) return '等待启动'
  if (last.kind === 'preparing' || last.kind === 'update') return last.text || eventName[last.kind]
  if (last.kind === 'turn' || last.kind === 'session') return '等待模型回复'
  if (last.kind === 'launched') return '正在连接'
  return eventName[last.kind] || '处理中'
}
function timerNowMs() {
  return syncCtrl ? syncCtrl.timerNow(Date.now()) : Date.now()
}
function duration(r) {
  return r.end ? elapsed(r.end - r.start) : '<span data-start="' + r.start + '">' + Math.max(0, Math.floor((timerNowMs() - r.start) / 1000)) + ' 秒</span>'
}
const redirected = (task, r) => task?.steering?.some(n => n.runId === r?.id)
function trace(r, full = false, task) {
  if (!r.start) return ''
  const events = r.activity || [], running = r.status === 'running'
  const basis = events.findLast(e => e.kind === 'basis')
  const parent = full ? project.tasks.find(t => t.runs.includes(r)) : task
  const context = r.activity && parent?.version ? ' · 文件 v' + parent.version : ''
  const rows = [{ at: r.start, label: '收到任务 · ' + r.role + context }, ...events.map(e => ({ at: e.at, label: eventName[e.kind], text: e.text }))]
  if (r.end) rows.push({ at: r.end, label: redirected(task, r) ? '已按插话重新开始' : statuses[r.status] })
  const list = '<ol class="activityList">' + rows.map(x => '<li><time>' + new Date(x.at).toLocaleTimeString('zh-CN', { hour12: false }) + '</time><span>' + esc(x.label) + (x.text ? ' · ' + esc(x.text) : '') + '</span></li>').join('') + '</ol>'
  const thinkingBlock = r.thinking ? '<div class="thinkingBox"><div class="thinkingHead"><span>官方思考过程（英文原流）</span>' + (running ? '<em class="thinkingLive">实时</em>' : '') + '</div><pre class="thinkingBody">' + esc(r.thinking) + '</pre></div>' : ''
  if (full) return list + thinkingBlock + (!r.activity ? '<p class="quiet">这条历史记录只有起止时间。</p>' : '')
  const open = traceOpen.get(r.id) ?? running
  const label = running ? currentPhase(r) : r.activity ? '工作过程' : '执行时间'
  return '<div class="trace ' + (running ? 'live' : '') + '"><button type="button" data-action="trace" data-id="' + r.id + '" aria-controls="trace-' + r.id + '" aria-expanded="' + open + '">' + icon('right', 13) + label + ' · ' + duration(r) + '</button><div class="traceBody" id="trace-' + r.id + '"' + (open ? '' : ' hidden') + '>' + list + thinkingBlock + '</div></div>' + (basis ? '<div class="basis"' + (open ? ' hidden' : '') + '><b>工作说明</b>' + rich(basis.text) + '</div>' : '')
}
setInterval(() => {
  const nowVal = timerNowMs()
  for (const el of document.querySelectorAll('[data-start]')) el.textContent = Math.max(0, Math.floor((nowVal - Number(el.dataset.start)) / 1000)) + ' 秒'
}, 1000)
const imageBlobCache = new Map()
const imageBlobPending = new Map()
async function loadAuthImageBlob(url) {
  if (!url) return ''
  if (imageBlobCache.has(url)) return imageBlobCache.get(url)
  if (imageBlobPending.has(url)) return imageBlobPending.get(url)
  const p = (async () => {
    try {
      const headers = await authHeaders()
      const res = await fetch(url, { headers, cache: 'default' })
      if (!res.ok) return ''
      const blobUrl = URL.createObjectURL(await res.blob())
      if (imageBlobCache.size >= 100) {
        const oldest = imageBlobCache.keys().next().value
        if (oldest) { try { URL.revokeObjectURL(imageBlobCache.get(oldest)) } catch { }; imageBlobCache.delete(oldest) }
      }
      imageBlobCache.set(url, blobUrl)
      return blobUrl
    } catch { return '' }
    finally { imageBlobPending.delete(url) }
  })()
  imageBlobPending.set(url, p)
  return p
}
function hydrateAuthImages(rootEl) {
  if (!rootEl) return
  for (const img of rootEl.querySelectorAll('img[data-auth-src]')) {
    const raw = img.dataset.authSrc
    if (!raw) continue
    if (imageBlobCache.has(raw)) {
      if (img.src !== imageBlobCache.get(raw)) img.src = imageBlobCache.get(raw)
      continue
    }
    void loadAuthImageBlob(raw).then(blobUrl => {
      if (blobUrl && img.isConnected && img.dataset.authSrc === raw) img.src = blobUrl
    })
  }
}
let connState = 'live', connError = ''
function renderConnectionFooter() {
  const foot = $('#sidefoot')
  if (!foot) return
  if (connState === 'offline') {
    foot.innerHTML = '<span class="lost">工作台离线 · 正在重连（计时已暂停）</span>'
  } else if (connState === 'slow') {
    foot.innerHTML = '<span class="slow">工作台响应较慢 · 等待返回…</span>'
  } else if (connState === 'error') {
    foot.innerHTML = '<span class="lost" title="' + esc(connError) + '">请求异常 · ' + esc(connError.slice(0, 26)) + '</span>'
  } else if (state?.persistence?.degraded) {
    foot.innerHTML = '<span class="lost">数据保存异常 · 已暂停新建任务</span>'
  } else if (project && examples) {
    foot.innerHTML = '<div class="local">'+icon('laptop',18)+'<span>AgentHub Lab<small>独立试用库 · 离线模拟</small></span></div>'
  } else if (project) {
    foot.innerHTML = act('info', '成员与连接 · 检查升级', icon('laptop', 19) + '<span>本机工作台<small>AgentHub · ' + APP_VERSION + '</small></span>' + icon('right'), 'local')
  }
}
function toast(s) {
  $('#notice').textContent = s; $('#notice').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#notice').hidden = true, 3800)
}
let _launchTokenPromise = null
async function getLaunchToken() {
  if (_launchTokenPromise) return _launchTokenPromise
  _launchTokenPromise = (async () => {
    try {
      if (window.webkit?.messageHandlers?.agenthubToken) {
        const tok = await window.webkit.messageHandlers.agenthubToken.postMessage('get')
        if (typeof tok === 'string' && tok) return tok
      }
    } catch { }
    try {
      if (window.chrome?.webview?.postMessage) {
        return await new Promise(resolve => {
          const timer = setTimeout(() => resolve(''), 1500)
          const onMsg = ev => {
            if (typeof ev.data === 'string' && ev.data.startsWith('agenthubToken:')) {
              clearTimeout(timer)
              window.chrome.webview.removeEventListener('message', onMsg)
              resolve(ev.data.slice('agenthubToken:'.length))
            }
          }
          window.chrome.webview.addEventListener('message', onMsg)
          window.chrome.webview.postMessage('agenthubToken')
        })
      }
    } catch { }
    return ''
  })()
  return _launchTokenPromise
}
async function authHeaders(extra = {}) {
  const tok = await getLaunchToken()
  return tok ? { 'X-AgentHub-Token': tok, ...extra } : { 'X-AgentHub': 'local', ...extra }
}
async function request(path, body) {
  const headers = await authHeaders({ 'Content-Type': 'application/json' })
  const res = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined })
  let data = {}
  try { data = await res.json() } catch { }
  if (!res.ok) {
    const err = Error(data.error || ('请求失败（HTTP ' + res.status + '）'))
    err.httpStatus = res.status
    throw err
  }
  return data
}
let syncCtrl = null
async function pollStateOnce({ force = false, id, wasOffline = false } = {}) {
  const targetId = id !== undefined ? id : (project?.id || '')
  const data = await request('state?id=' + encodeURIComponent(targetId) + '&rev=' + encodeURIComponent(force || wasOffline || offline ? '' : rev))
  offline = false
  if (data.same) return
  if (data.loadFailed || !data.project) {
    state = data
    renderConnectionFooter()
    const errMsg = data.persistence?.lastError || '数据库当前被其他程序锁定，正在自动重试加载项目列表…'
    $('#actionHint').innerHTML = `<div class="noticeBanner warn persistWarn">${icon('warn', 15)}<span>${esc(errMsg)}</span></div>`
    return
  }
  if (!project && data.team?.projectId && data.projects.some(x => x.id === data.team.projectId) && localStorage.getItem('agenthub.teamOpened') !== data.team.projectId) {
    localStorage.setItem('agenthub.teamOpened', data.team.projectId)
    if (data.project.id !== data.team.projectId) {
      await pollStateOnce({ force: true, id: data.team.projectId })
      return
    }
  }
  if (pendingProject && data.project.id !== pendingProject) return {skipped:true}
  const prevProjectId = project?.id || ''
  if (prevProjectId && prevProjectId !== data.project.id) { continuity.save(); keepComposer() }
  state = data; project = data.project; rev = data.rev
  examples = offlineExamples(data)
  const cc = state.setup?.agents?.claude
  setClaudeOfficial(cc?.official === true)
  nativeSource.claude = cc?.official ? 'Anthropic 官方' : cc?.provider === 'deepseek' ? 'DeepSeek' : 'Claude Code'
  defaultRoleFocus.claude = cc?.official ? '总指挥、拆分任务、协调成员、复核与汇总' : '生产执行、快速整理与测试'
  if (mode === 'team' && room === 'group') syncModeAgents()
  for (const a of members) {
    const api = state.setup?.agents[a]?.api
    names[a] = api ? apiNames[a] : nativeNames[a]
    source[a] = api ? '外接 API · ' + api.host : nativeSource[a]
  }
  pruneProjectQuestionStates(project)
  if (prevProjectId && prevProjectId !== project.id) {
    artifactTextCache.clear()
    resetArtifactSelection(true)
  }
  artifactView.projectId = project.id
  localStorage.setItem('agenthub.activeProject', project.id)
  if (prevProjectId && prevProjectId !== project.id) {
    restoreRoom()
  } else if (composingQuestionKey) {
    deferredRefreshDraw = true
  } else {
    draw(force)
  }
  if (dialog.open && $('#teamRuns') && state.team) showTeam()
  if (dialog.open && activeModalKind === 'artifacts' && !document.activeElement?.closest?.('#dialog select, #dialog input, #dialog textarea')) showArtifactsModal()
  if (dialog.open && activeModalKind === 'pluginExec' && !document.activeElement?.closest?.('#dialog input, #dialog textarea, #dialog select')) showPluginExecuteModal()
  const log = dialog.open && dialog.querySelector('[data-run-log]')
  if (log && runBy(log.dataset.runLog)) showLog(runBy(log.dataset.runLog))
}
syncCtrl = createSyncController({
  intervalMs: 1250,
  slowThresholdMs: 1500,
  pollFn: async opts => {
    // P3-1: Return {skipped:true} so skipped polls never fake 'live' connectivity when server is dead.
    if (!opts.force && (switching || busy || composingQuestionKey)) return { skipped: true }
    try {
      return await pollStateOnce(opts)
    } catch (e) {
      if (!project && opts.id) {
        localStorage.removeItem('agenthub.activeProject')
        return await pollStateOnce({ force: true, id: '' })
      }
      throw e
    }
  },
  onStateChange: st => {
    const prevState = connState
    connState = st.connState
    connError = st.lastError || ''
    offline = connState === 'offline'
    if (connState === 'offline' && prevState !== 'offline') toast('连接已中断，正在重连…')
    renderConnectionFooter()
  }
})
async function refresh(force = false, id) {
  return syncCtrl.trigger({force,id:id ?? (pendingProject || project?.id || '')})
}
async function switchProject(id) {
  if (!id || id === project.id || switching) return
  keepComposer()
  library = null
  lastWsCheck = null
  switching = true
  pendingProject = id
  input.readOnly = true
  updateSend()
  try {
    await refresh(true,id)
    if (project.id !== id) throw Error('未能切换项目，仍留在原对话。')
  } finally {
    switching = false
    pendingProject = ''
    navigation()
    input.readOnly = false
    updateSend()
  }
}
let examples = null
const visibleMembers = ()=>examples ? members.filter(m=>state.available[m]) : members
function exampleChoices(cls) {
  const sources = [
    ['demo','relay','从回复执行','让 Codex 在副本改一行 CSS，再审阅和撤回。'],
    ['vct','target','点选网页微调','在 React 或 Vue 页面上选择一张卡片。'],
    ['basic','bubble','独立私聊','为同一成员开两条对话，各自保留草稿。']
  ]
  return sources.filter(([key])=>examples[key]).map(([key,glyph,title,hint])=>
    act('trialExample',title,icon(glyph,18)+'<span>'+title+(cls==='example'?'<small>'+hint+'</small>':'')+'</span>'+
      (cls==='example'?icon('right',15):project.id===examples[key]?icon('check',14):''),cls,key)).join('')
}
const accessNames={'workspace-write':'副本可写',read:'只读',isolated:'隔离'}
let threadIndex=[]
function projectAccessButton(){
 return act('projectAccess','项目权限',icon('shield',16)+'项目权限 <small>'+esc(accessNames[project.localAccess])+'</small>','nav member')
}
async function showSections(order){
 const pid=project.id
 const {threads}=await action({action:'conversationIndex'})
 if(project.id!==pid||switching)return
 localStorage.setItem('agenthub.projectOrder',order)
 threadIndex=threads.sort((a,b)=>b.at-a.at)
 const row=(v,i)=>act('openThread',v.title,'<span class="taskdesc">'+esc(v.title)+'<small>'+esc(v.projectName)+' · '+esc(nativeNames[v.room]||'工作群')+'</small></span><time>'+esc(when(v.at))+'</time>','menuitem',i)
 const sections=state.projects.map(pr=>'<section class="activitySection">'+act('project',pr.name,icon('folder',16)+'<strong>'+esc(pr.name)+'</strong>'+icon('right',14),'menuitem',pr.id)+threadIndex.map((v,i)=>v.projectId===pr.id?row(v,i):'').join('')+'</section>').join('')
 const sort=(k,l)=>'<button data-action="orderThreads" data-id="'+k+'" aria-pressed="'+(order===k)+'">'+l+'</button>'
 modal('项目与对话','<div class="activityTools"><div>'+sort('project','按项目')+sort('time','按时间')+'</div></div><div class="activityListBody">'+(order==='time'?threadIndex.map(row).join('')||'还没有对话，请切到按项目。':sections)+'</div>',examples?'':act('new','新建项目','新建项目','primary'))
}

function sampleNavigation(pending, pendingTitle) {
  const current = room === 'group'
  return '<div class="workspace">'+act('projects','切换示例项目',icon('folder',18)+'<strong>'+esc(project.name)+'</strong>'+icon('down',14),'workspaceBtn')+'</div>'+
    act('inbox',pendingTitle,icon('inbox',18)+'任务动态'+resultCount(freshResults.size)+(pending?'<span class="count gold">'+pending+'</span>':''),'nav')+
    projectAccessButton()+act('all','本项目全部任务',icon('layers',18)+'全部任务<span class="count">'+project.tasks.length+'</span>','nav')+
    '<div class="navlabel">本项目</div>'+act('room','项目协作',icon('hash',18)+'项目协作','nav '+(current?'chosen':''),'group')+
    '<div class="navlabel threadsLabel">私聊'+act('newConversation','新建私聊',icon('plus',16)+'新对话','addThread')+'</div>'+
    visibleMembers().map(conversationRows).join('')+'<div class="navlabel">试用场景</div>'+exampleChoices('nav')
}
function exampleEmpty() {
  const id = project.id
  const heading = (title,help,controls)=>'<div class="empty labEmpty"><h1>'+title+'</h1><p>'+help+'</p>'+controls+'</div>'
  if (id === examples.demo && room === 'claude') return heading('把卡片圆角从 12px 改到 30px',
    '发送示例，点回复下的「按这段执行」。改动先留在副本，由你决定是否写回。',
    act('trialDraft','填入示例要求',icon('edit',15)+'填入示例要求','primary'))
  if (id === examples.vct) return heading('只改网页里的第一张卡片',
    '打开预览后，点网页里的「点选微调」，选好一项样式，再交给当前对话。',
    act('showWorkspaceTools','查看网页预览选项',icon('target',15)+'选择 React 或 Vue','primary'))
  if (id === examples.basic) return heading('为两件事分别开一条私聊',
    '可以先聊页面布局，再新建一条对话聊文案。切换回来，第一条的草稿和插件选择还在。',
    act('newConversation','新建私聊',icon('plus',15)+'新建私聊','primary'))
  if (room !== 'group') return heading('和 '+esc(names[room])+' 私聊','本机模拟成员只回应这条对话的消息。','')
  return heading('想先试哪一步？','成员回复由本机模拟，网页和文件改动在独立样例中实际运行。','<div class="suggest">'+exampleChoices('example')+'</div>')
}
function sampleHelp() {
  const guide = project.id===examples.vct ? ['点选一处','点击「网页预览」并启动示例。展开内嵌预览，调圆角后交给对话。写入和撤回只影响临时网页副本。']
    : project.id===examples.demo ? ['先看差异，再写回','在 Claude Code 私聊发送示例。执行者只改试用目录下的 card.css。批准后，可从这条记录撤回。']
    : ['切换与找回','两条私聊各自保存草稿。从「任务动态」找到待处理的提问，用顶部的放大镜查找当前对话。']
  return '<div class="block labTips"><h4>'+guide[0]+'</h4><p>'+guide[1]+'</p></div>'+
    '<div class="block labTips"><h4>离线试用</h4><p>不连接真实账号，不读取你的历史记录。请只用示例内容。发出前可点「本轮预览」核对成员和插件。</p></div>'
}
async function openSample(key) {
  const id = examples?.[key]
  if (!id || busy || switching) return toast('示例暂时不可用。')
  await switchProject(id)
  if (project.id !== id || examples?.[key] !== id || !state.available.claude) return toast('示例已变化，请重新选择。')
  const cid = room === 'claude' ? conversationId : lastThread.get(composerKey(id,'claude')) || ''
  roomChange('claude',true,cid)
  if (key === 'vct' && !project.preview?.url) showWorkspaceTools()
  else if (key === 'basic') openConversationDialog()
}
function samplePreview() {
  const prev = project.preview
  const running = ['running','building'].includes(prev?.status)
  const choices = running ? act('stopPreview','停止预览','停止预览','minor danger') :
    ['react','vue'].map(key=>act('startPreview','启动 '+(key==='vue'?'Vue':'React')+' 预览','构建并预览 '+(key==='vue'?'Vue':'React'),key==='react'?'primary':'minor',key)).join('')
  const label = prev?.status==='running' ? '示例已启动。关闭此面板，点击输入框上方的「内嵌查看 VCT」。'
    : running ? '正在构建独立网页副本。' : '选择后会在本机构建并启动一份独立副本。停止预览后，网页副本会清理，已发出的聊天记录会保留。'
  modal('网页预览','<p class="labPreviewHelp">'+label+'</p>'+(!running&&prev?.error?'<p class="problem">'+esc(prev.error)+'</p>':''),choices+act('close','关闭','关闭','minor'),false,'samplePreview')
}

function navigation() {
  const teamGroup = state.team?.projectId === project.id
  const groups = activityGroups(state)
  if (state.activity) freshResults.observe(groups.recent)
  if (!document.hidden && !dialog.open && !switching) freshResults.read(project.id,room,conversationId)
  const pending = groups.pending.length
  const pendingTitle = '任务动态' + (pending ? '，' + pending + ' 项待处理' : '') + (freshResults.size ? '，'+freshResults.size+' 项新结果' : '')
  const groupQuestions = project.tasks.filter(t => displayOwner(t).room === 'group' && t.status === 'question').length
  const active = tasks().filter(t => ['queued', 'running'].includes(t.status)).length
  const activeArtJob = projectArtifactJobs().find(j => j.status === 'running')
  const artCount = projectArtifacts().length
  const diagWarn = state.diagnosticsSummary?.status === 'needs_attention'
  $('#navigation').innerHTML = examples ? sampleNavigation(pending,pendingTitle) : `
 <div class="workspace">${act('projects', '切换项目', icon('folder', 18) + '<strong>' + esc(project.name) + '</strong>' + icon('down', 14), 'workspaceBtn')}${act('new', '创建新项目', icon('plus', 17), 'addProject')}</div>
 ${projectAccessButton()}
 ${act('all', '全部任务', icon('layers', 18) + '全部任务<span class="count">' + project.tasks.length + '</span>', 'nav')}
 ${act('inbox', pendingTitle, icon('inbox', 18) + '任务动态' + resultCount(freshResults.size) + (pending ? '<span class="count gold">' + pending + '</span>' : groups.running.length ? '<i class="pulse" title="有任务进行中"></i>' : ''), 'nav')}
 <div class="navlabel">项目群</div>
 ${state.setup ? act('welcome', '接入向导', icon('play', 17) + '接入向导' + icon('right', 13), 'nav roleNav') : ''}
 ${act('roster', '项目分工', icon('group', 17) + '项目分工' + icon('right', 13), 'nav roleNav')}
 ${act('modelDefaults', '默认模型', icon('models', 17) + '默认模型' + icon('right', 13), 'nav roleNav')}
 ${state.team?.projectId && !teamGroup ? act('project', '切换到工程群', icon('group', 18) + esc(state.projects.find(x => x.id === state.team.projectId)?.name || '工程群'), 'nav', state.team.projectId) : ''}
 ${act('room', teamGroup ? project.name : '项目协作', icon('hash', 18) + (teamGroup ? esc(project.name) : '项目协作') + (groupQuestions ? '<span class="count gold" title="等你回答">' + groupQuestions + '</span>' : active && room === 'group' ? '<i class="pulse"></i>' : ''), 'nav ' + (room === 'group' ? 'chosen' : ''), 'group')}
 <div class="navlabel threadsLabel">私聊${act('newConversation', '新建私聊', icon('plus', 16) + '新对话', 'addThread')}</div>
 ${members.map(conversationRows).join('')}
 ${state.team ? act('team', '工程协作记录', icon('layers', 16) + '工程协作<span class="count">' + state.team.runs.filter(r => r.status === 'done').length + ' / ' + state.team.runs.length + '</span>', 'nav') : ''}
 <div class="navlabel">项目工具</div>
 ${act('sharedResults', '引用共享成果', icon('relay', 17) + '<span>共享成果</span><small>引用</small>', 'nav doc wsNav')}
 ${act('workspace', project.workspace ? '关联工程：' + project.workspace : '关联工程', icon('folder', 17) + '<span>关联工程</span><small>' + esc(project.workspace ? repoName(project.workspace) : '未关联') + '</small>', 'nav doc wsNav' + (project.workspace ? ' linked' : ''))}
 ${act('toggleVisual', '打开或收起点选预览（支持静态 / Vite / Next）', icon('target', 17) + '<span>点选预览</span>' + (visualState().preview ? '<i class="pulse" title="内嵌预览运行中"></i>' : '<small>' + (project.workspace ? '可用' : '先关联') + '</small>'), 'nav doc wsNav' + (visualState().preview ? ' linked' : ''))}
 ${project.workspaceInfo && (project.workspaceInfo.kind === 'pnpm-workspace' || project.workspaceInfo.kind === 'vitest-project') ? act('showWorkspaceTools', '工程检查与本地预览', icon('terminal', 17) + '<span>检查与预览</span>' + (project.preview?.status === 'running' ? '<i class="pulse" title="本地预览运行中"></i>' : '<small>' + (project.workspaceInfo.vitestReady ? '就绪' : '缺依赖') + '</small>'), 'nav doc wsNav' + (project.preview?.status === 'running' ? ' linked' : '')) : ''}
 ${act('openArtifacts', '打开成果中心浏览、预览下载与版本比较', icon('package', 17) + '<span>成果中心</span>' + (activeArtJob ? '<i class="pulse" title="插件正在执行"></i>' : artCount ? '<span class="count">' + artCount + '</span>' : '<small>空</small>'), 'nav doc wsNav' + (activeArtJob || artCount ? ' linked' : ''))}
 ${act('showPlugins', '内置自动插件、执行插件与工作台能力', icon('layers', 17) + '<span>插件与能力</span><small>' + (project.autoPlugins !== false ? '已开启' : '已关闭') + '</small>', 'nav doc wsNav' + (project.autoPlugins !== false ? ' linked' : ''))}
 ${act('showDiagnostics', '首次使用依赖诊断与手动检查升级', icon('shield', 17) + '<span>依赖诊断与升级</span>' + (diagWarn ? '<span class="count gold">待查</span>' : '<small>检测</small>'), 'nav doc wsNav' + (diagWarn ? '' : ' linked'))}
 ${act('external', '外部交接', icon('relay', 17) + '外部交接', 'nav')}
 ${act('openFile', '查看项目文件', icon('file', 17) + '<span>' + esc(project.file) + '</span>', 'nav doc')}
 `
  renderConnectionFooter()
  const vst = visualState()
  const visualTopBtn = examples ? (project.id === examples.vct ? act('showWorkspaceTools','网页预览',icon('target',15)+'<span>网页预览</span>','visualTopBtn') : '') : `<button type="button" class="visualTopBtn${vst.preview ? ' live' : ''}" data-action="toggleVisual" title="打开点选预览（支持静态 / Vite / Next）" aria-pressed="${vst.open && room === 'group'}">${icon('target', 15)}<span>点选预览</span>${vst.preview ? '<i class="pulse"></i>' : ''}</button>`
  const modeSwitch = examples ? '' : `<div class="modeSwitch" role="group" aria-label="项目使用模式">${act('setUserMode', '开发者模式', '开发者', isVibe() ? '' : 'picked', 'developer')}${act('setUserMode', 'Vibe 爱好者模式', 'Vibe', isVibe() ? 'picked' : '', 'vibe')}</div>`
  $('#topbar').innerHTML = act('nav', '打开侧栏', icon('menu', 21), 'icon navtoggle') +
    (room === 'group' ? `<div class="roomTitle"><b>#</b> ${esc(project.name)}</div><span class="roommeta" title="${esc(project.workspace || '')}">${activeAgents().length} 位参与${project.workspace ? ' · 工程 ' + esc(repoName(project.workspace)) : ''}</span>` : privateHeading() + act('threadModel', '设置当前对话模型', '<span>' + esc(modelLabel(privateModelChoice(state.modelSettings, project.conversationModels, room, conversationId))) + '</span>' + icon('down', 12), 'roomModel')) +
    (state.setup?.simulation === true ? '<span class="simulationHint" title="离线模拟成员，不连接真实模型或账号" aria-label="离线模拟"></span>' : '') +
    '<div class="spacer"></div>' + act('findConversation','查找当前对话（⌘ F）',icon('search',18),'icon findTrigger') + visualTopBtn + modeSwitch + (!examples && room === 'group' ? act('info', '群成员', members.map(avatar).join(''), 'faces') : '') +
    act('showPanel', '任务详情', icon('fold', 19), 'icon')
}
function tools() {
  const isDM = room !== 'group', vibe = isVibe(), vst = visualState()
  const a = isDM ? room : lead
  const engFiles = attached().filter(v => v.kind === 'file')
  const modeLabel = vibe && mode === 'autonomous' ? '直接做并验证' : vibe && mode === 'team' ? '先聊方案' : vibe && mode === 'engineering' ? '微调单文件' : modes[mode][0]
  const plug = pluginState()
  const plugActive = plug.mode === 'manual'
  const previewButton = isDM || ['team','chat','write','parallel','relay','visual'].includes(mode)
    ? act('previewTurn','预览本轮模型、权限和指南',icon('layers',14) + '<span>本轮预览</span>','attachTool turnPreviewBtn') : ''
  const plugBtn = `<button type="button" title="${plug.mode === 'none' ? '本条消息不用插件' : plugActive ? '手动 ' + plug.skills.length + ' 项，不自动补选' : '插件：默认自动匹配，点击可分类多选或关闭'}" aria-label="选择本条消息插件" aria-haspopup="true" aria-expanded="${menu === 'plugins'}" class="attachTool pluginTool${plugActive ? ' picked' : plug.mode === 'none' ? ' muted' : ''}" data-action="pluginMenu">${icon('layers', 14)}<span>插件</span>${plugActive ? '<b class="plugBadge">' + plug.skills.length + '</b>' : plug.mode === 'none' ? '<small>关</small>' : ''}</button>`
  $('#tools').innerHTML = `${isDM ? '<span class="dmhint">仅当前成员可见</span>' : examples ? '<span class="dmhint">项目协作</span>' :
    vibe
      ? `<div class="vibeEntries" role="group" aria-label="Vibe 工作方式">${act('vibeMode', '先聊产品方案与体验，不改原文件', '先聊方案', mode === 'team' ? 'picked' : '', 'team')}${act('vibeMode', '直接修改并在副本跑验证，确认后再写回', '直接做并验证', mode === 'autonomous' ? 'picked' : '', 'autonomous')}${act('vibeMode', '打开点选预览（支持静态 / Vite / Next），选中元素后一句话修改并截图验收', '点选预览', mode === 'visual' || vst.open ? 'picked' : '', 'visual')}</div>` +
      (mode === 'autonomous'
        ? act('mention', '选择开发成员', '<b>@</b>' + names[lead] + icon('down', 12), 'tool') + act('peer', '选择复核成员', icon('arrow', 14) + names[peer] + icon('down', 12), 'tool')
        : mode === 'visual'
          ? ''
          : act('roster', '调整参与成员', '<span class="teamNames">' + activeAgents().map(avatar).join('') + '</span>成员' + icon('down', 12), 'tool teamPick'))
      : act('modes', '工作方式', icon(modes[mode][2]) + modeLabel + icon('down', 12), 'tool') +
      act('toggleVisual', '打开或收起点选预览（支持静态 / Vite / Next）', icon('target', 14) + '点选预览', 'tool visualEntryBtn' + (vst.open ? ' picked' : '')) +
      (mode === 'team' ? act('roster', '本次分工', '<span class="teamNames">' + activeAgents().map(avatar).join('') + '</span>' + (onceTeams.has(project.id) ? '临时分工' : '分工') + icon('down', 12), 'tool teamPick') : mode === 'image' ? '' : act('mention', mode === 'engineering' || mode === 'autonomous' || mode === 'visual' ? '开发成员' : mode === 'parallel' ? '评审与汇总' : mode === 'relay' ? '负责人' : '点名成员', '<b>@</b>' + names[lead] + icon('down', 12), 'tool')) +
      (['chat', 'team', 'image'].includes(mode) ? '' : act('peer', mode === 'parallel' ? '选择评审人' : '选择复核人', icon(mode === 'parallel' ? 'split' : 'arrow', 14) + names[peer] + icon('down', 12), 'tool'))}
 <div class="spacer"></div>${previewButton}${plugBtn}${vibe ? '' : act('skillMenu', '引用 Skill', '/ Skill', 'attachTool')}${examples ? '' : act('fileMenu', mode === 'engineering' && !isDM ? '选择工程文件' : '引用文件', '@ 文件', 'attachTool')}<button class="send" aria-label="发送" type="submit">${icon('send', 20)}</button>`
  let ctx = ''
  if (!isDM && mode === 'visual') {
    if (!project.workspace) ctx += `<div class="engBar warn">${icon('folder', 14)}<span>请先绑定本机 Git 根目录后再启动点选预览</span>${act('workspace', '去关联工程', '关联工程', 'textbtn')}</div>`
    else if (vst.pick) ctx += `<div class="engBar ready">${icon('target', 14)}<span>已选元素：<code>&lt;${esc(vst.pick.tag || 'el')}&gt;</code> <code>${esc(vst.pick.selector)}</code>${vst.pick.text ? ' · ' + esc(vst.pick.text.slice(0, 40)) : ''}<small> · ${esc(vst.pick.entry || vst.entry)}</small></span>${act('toggleVisual', '打开点选预览', '预览面板', 'textbtn')}${act('clearVisualPick', '清除已选元素', '重选', 'textbtn')}</div>`
    else ctx += `<div class="engBar">${icon('target', 14)}<span>${vst.preview ? '内嵌预览运行中：请先点击画布右下角「点选元素」，再点击目标元素' : '点击「点选预览」启动静态 / Vite / Next 预览，先按画布右下角「点选元素」再点目标'}</span>${act('toggleVisual', '打开点选预览', vst.open ? '定位画布' : '打开预览', 'textbtn')}</div>`
  }
  if (!isDM && mode === 'autonomous') {
    if (!project.workspace) ctx += `<div class="engBar warn">${icon('folder', 14)}<span>请先绑定本机 Git 根目录后再启动${vibe ? '直接做并验证' : '自主开发'}</span>${act('workspace', '去关联工程', '关联工程', 'textbtn')}</div>`
    else if (library?.id !== project.id) {
      ctx += `<div class="engBar">${icon('terminal', 14)}<span>正在识别工程测试与依赖环境…</span></div>`
      ensureCatalog()
    } else {
      const sel = selectedAutoTests()
      if (sel.runner === 'pnpm-vitest') {
        if (!sel.wi?.vitestReady) ctx += `<div class="engBar warn">${icon('warn', 14)}<span>${esc(sel.wi?.issues?.[0] || '缺少 Vitest 或 node_modules，请先在终端运行 pnpm install。')}</span>${sel.available.length ? act('pickAutoTests', '切换测试方式', '切换测试', 'textbtn') : act('refreshCatalog', '重新扫描', '刷新', 'textbtn')}</div>`
        else {
          const extras = [sel.checks.build ? '构建' : '', sel.checks.typecheck ? '类型检查' : '', sel.pageCheck?.enabled ? 'Ego 页面验收' + (sel.pageCheck.preset === 'vct-quick-size' ? '(步长' + sel.pageCheck.expectedStep + ')' : '') : ''].filter(Boolean)
          const parTag = sel.parallelDev?.enabled ? '并行双人（' + names[sel.parallelDev.workers[0].agent] + ' + ' + names[sel.parallelDev.workers[1].agent] + ' → ' + names[sel.parallelDev.peer] + ' 复核）· ' : ''
          const desc = vibe
            ? `${parTag}将在临时副本运行验证（${extras.length ? extras.join(' + ') + ' + ' : ''}Vitest 全套），确认后才写回`
            : `${parTag}受信任工程 <code>Vitest 全套</code>（${sel.wi.vitestFiles.length} 个测试文件${extras.length ? ' · 含 ' + extras.join(' + ') : ''}）`
          ctx += `<div class="engBar ${sel.confirmed ? 'ready' : ''}">${icon('terminal', 14)}<span>${desc}</span>${act('pickAutoTests', '配置并行与验证选项', vibe ? '并行与验证' : '并行与验证', 'textbtn')}<label class="autoCheck"><input type="checkbox" id="confirmAutoBox" ${sel.confirmed ? 'checked' : ''}>确认本地执行</label></div>`
        }
      } else if (!sel.available.length) {
        ctx += `<div class="engBar warn">${icon('warn', 14)}<span>未发现基准测试文件（test/*.[cm]js 或 *.test.[cm]js），需至少 1 个测试文件才能验证</span>${act('refreshCatalog', '重新扫描', '刷新', 'textbtn')}</div>`
      } else {
        const desc = vibe
          ? `将在隔离副本运行 ${sel.files.length} 项测试，通过并经你确认后才写回`
          : `基准测试 <code>node --test</code> · 已选 ${sel.files.length}/${sel.available.length} 个${sel.files.length ? '（' + esc(sel.files.slice(0, 2).join('、') + (sel.files.length > 2 ? ' 等' : '')) + '）' : ''}`
        ctx += `<div class="engBar ${sel.files.length && sel.confirmed ? 'ready' : ''}">${icon('terminal', 14)}<span>${desc}</span>${act('pickAutoTests', '选择基准测试', '选择测试', 'textbtn')}<label class="autoCheck"><input type="checkbox" id="confirmAutoBox" ${sel.confirmed ? 'checked' : ''}>确认隔离执行</label></div>`
      }
    }
  }
  if (!isDM && mode === 'engineering') {
    if (!project.workspace) ctx += `<div class="engBar warn">${icon('folder', 14)}<span>请先绑定本机 Git 根目录后再发起工程改动</span>${act('workspace', '去关联工程', '关联工程', 'textbtn')}</div>`
    else if (engFiles.length === 1) ctx += `<div class="engBar ready" title="${esc(project.workspace + '/' + engFiles[0].name)}">${icon('code', 14)}<span>目标文件：<code>${esc(engFiles[0].name)}</code><small> · ${esc(repoName(project.workspace))} · 审批前不写原文件</small></span></div>`
    else if (engFiles.length > 1) ctx += `<div class="engBar warn">${icon('warn', 14)}<span>已选 ${engFiles.length} 个工程文件，工程改动每次仅允许修改 1 个，请移除多余文件</span></div>`
    else ctx += `<div class="engBar">${icon('file', 14)}<span>请用 @ 选择恰好 1 个已关联工程文件（不支持上传文件）</span>${act('fileMenu', '选择工程文件', '@ 选文件', 'textbtn')}</div>`
  }
  if (ref) ctx += `<div class="reference">${icon('back')}<span>${ref.label} · ${esc(ref.text.slice(0, 70))}</span>${act('cancelRef', '取消引用', icon('close'), 'icon')}</div>`
  const stored=currentConversation()
  if (stored?.archived) ctx='<div class="archivedHint">这条私聊已归档，恢复后可继续。'+archiveControl(stored)+'</div>'+ctx
  $('#context').innerHTML = ctx + vctDraftHtml()
  const autoRunnerDesc = selectedAutoTests().runner === 'pnpm-vitest' ? '临时副本运行 Vitest' + (selectedAutoTests().checks.typecheck ? '/Typecheck' : '') + (selectedAutoTests().checks.build ? '/Build' : '') : '隔离执行 node --test'
  $('#caption').textContent = isDM ? '私聊使用独立会话 · Shift + Enter 换行' : vibe ? (mode === 'visual' ? '点选预览（支持静态 / Vite / Next）：在独立本机预览中点选元素，输入一句话自动分工修改并截图验收，确认后再写回' : mode === 'autonomous' ? '直接做并验证：在临时副本修改并跑完验证，你确认后再写回原工程' : '先聊方案：先对齐产品目标、页面板块和体验方案，不修改原文件') : mode === 'visual' ? '点选预览（静态 / Vite / Next）：独立 origin 本机预览点选元素 → 自动分工与意见 → 副本修改与 Ego 截图验收 → 审批写回' : mode === 'team' ? names[roster().lead] + ' 主持 · ' + (roster().strategy === 'auto' ? '按需邀请成员' : '全员参与') + (roster().draft ? ' · 提交文件草稿' : ' · 直接在群里回复') : mode === 'autonomous' ? names[a] + ' 自主探索改多文件 → ' + autoRunnerDesc + ' → ' + names[peer] + ' 复核（最多返工 2 次）→ 审批后整批写回' : mode === 'engineering' ? names[a] + ' 隔离修改 → 自动检查与 ' + names[peer] + ' 复核 → 你审批后写回原文件' : mode === 'image' ? '使用 Codex 的生图额度 · 发送前确认' : mode === 'write' ? '修改只生成草稿，经你确认后写入 · Shift + Enter 换行' : mode === 'parallel' ? '两位成员独立评审同一版本 · ' + names[a] + ' 汇总' : mode === 'relay' ? names[a] + ' 分工 → ' + names[peer] + ' 复核 → ' + names[a] + ' 修订' : '仅点名成员回复 · Shift + Enter 换行'
  const plugChips = plug.mode === 'manual' && !plug.skills.length
    ? '<span class="chip pluginChip"><span class="chipName">手动 0 项 · 不自动补选</span>' + act('resetPluginMode','恢复自动匹配插件',icon('close',13),'drop') + '</span>'
    : plug.mode === 'none'
    ? '<span class="chip pluginChip mutedChip"><span class="chipName">本次不用插件</span>' + act('resetPluginMode', '恢复自动匹配插件', icon('close', 13), 'drop', '') + '</span>'
    : plug.mode === 'manual' ? plug.skills.map(name => '<span class="chip pluginChip"><span class="chipName" title="' + esc(name) + '">插件 · ' + esc(pluginLabelOf(name)) + '</span>' + act('dropPlugin', '取消插件 ' + name, icon('close', 13), 'drop', name) + '</span>').join('') : ''
  $('#citations').innerHTML = plugChips + attached().map((v, i) => '<span class="chip' + (mode === 'engineering' && !isDM && v.kind === 'file' ? ' targetChip' : '') + '">' + act('seeRef', '预览 ' + v.name, (v.kind === 'skill' ? '/ ' : '@ ') + esc(v.label || v.name), 'chipName', i) + act('dropRef', '移除 ' + v.name, icon('close', 13), 'drop', i) + '</span>').join('') + (plug.skills.length || attached().length ? act('reviewMaterials','整理本轮材料','整理本轮','textbtn') : '')
  input.placeholder = isDM ? '给 ' + names[room] + ' 发私信，- 选 Skill，@ 引用文件…' : mode === 'visual' ? (vst.pick ? '输入一句自然语言描述怎么改 <' + (vst.pick.tag || '元素') + '>…' : '先在上方「点选预览」按画布右下角「点选元素」再点目标，然后输入修改要求…') : vibe ? '描述你想实现或优化的产品功能、页面板块和体验目标…' : mode === 'autonomous' ? '描述需要自主探索、修改或新增的功能需求（可选 @ 引用资料）…' : mode === 'engineering' ? (engFiles.length === 1 ? '描述对 ' + engFiles[0].name + ' 的改动要求…' : '先用 @ 选 1 个已关联工程文件，再描述改动要求…') : '输入任务，- 选 Skill，@ 引用文件或点名成员…'
  if (examples) {
    input.placeholder = '输入示例消息，或用 / 选择一份指南…'
    $('#caption').textContent = '离线模拟 · 只使用样例内容 · Shift + Enter 换行'
  }
  updateSend()
}
function updateSend() {
  const btn = $('.send')
  const archived = currentConversation()?.archived === true
  if (btn) btn.disabled = archived || busy || switching || loadingRefs > 0 || offline || !input.value.trim()
  const preview = $('#tools [data-action=previewTurn]')
  if (preview) preview.disabled = archived || busy || switching || loadingRefs > 0 || offline || !input.value.trim()
  input.style.height = 'auto'
  input.style.height = Math.min(145, Math.max(54, input.scrollHeight)) + 'px'
}
function pop(which = '') {
  const box = $('#popover')
  ++lookup; menu = which; box.hidden = !which; input.removeAttribute('aria-activedescendant')
  if (!which) return
  if (which === 'plugins') { renderPluginPopover(); return }
  if (which === 'modes') {
    box.innerHTML = Object.entries(modes).map(([k, m]) => act('mode', m[0], icon(m[2], 18) + '<span>' + m[0] + '<small>' + m[1] + '</small></span>' + (mode === k ? icon('check') : ''), 'menuitem', k)).join('')
    return
  }
  // Execution-only providers cannot chair or review.
  const pool = which === 'peer'
    ? COUNCIL_MEMBERS.filter(a => a !== lead)
    : modeRequiresCouncilLead(mode)
      ? COUNCIL_MEMBERS
      : members
  box.innerHTML = pool.map(a => act(which === 'peer' ? 'choosePeer' : 'lead', names[a], avatar(a) + '<span>' + names[a] + '<small>' + source[a] + (a === 'claude' && !isCouncilMember(a) ? ' · 仅执行' : '') + ' · ' + connection(a) + '</small></span>' + ((which === 'peer' ? peer : lead) === a ? icon('check') : ''), 'menuitem', a)).join('')
}
function rich(s) {
  return s.split(/(```[\s\S]*?```)/g).map(part => {
    if (part.startsWith('```')) return '<pre>' + esc(part.slice(3, -3).replace(/^\w*\n/, '')) + '</pre>'
    return inline(part).replace(/^#{1,4} (.+)$/gm, '<h4>$1</h4>')
  }).join('')
}
function inline(s) {
  return esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
}
function branchActions(t) {
  const eligible = (isAutoLike(t) || Boolean(t.engineering)) && t.status === 'done' && Boolean(t.written || t.autonomous?.written) && !Boolean(t.undone || t.autonomous?.undone)
  if (!eligible) return ''
  const br = extractBranchRecord(t, branchRecords, project?.id)
  if (br && !br.rolledBack) {
    return act('openRollbackBranch', '显式确认回退已提交的本地分支', icon('back', 14) + '回退本地分支', 'minor danger', t.id)
  }
  return act('openPublishBranch', '显式确认对已审批成果新建本地分支提交', icon('branch', 14) + '新建本地分支提交', 'minor', t.id)
}
function renderBranchBar(t) {
  const br = extractBranchRecord(t, branchRecords, project?.id)
  if (!br) return ''
  if (br.rolledBack) {
    return `<div class="branchStatusBar rolledBack">${icon('branch', 13)}<span>已回退本地分支：<code>${esc(br.branch)}</code>${br.rolledBackAt ? ' · ' + when(br.rolledBackAt) : ''}</span></div>`
  }
  return `<div class="branchStatusBar active">${icon('branch', 13)}<span>已提交本地分支：<code>${esc(br.branch)}</code>${br.commit ? ' · <code>' + esc(br.commit.slice(0, 10)) + '</code>' : ''}${br.at ? ' · ' + when(br.at) : ''}（仅本地，未推送远端）</span></div>`
}
function renderTeamEvents(t, vibe, compact = false) {
  const events = normalizeTeamEvents(t?.teamEvents)
  if (!events.length) return ''
  const live = ['queued', 'running', 'question'].includes(t.status)
  const relations = summarizeTeamRelations(events)
  const relStrip = relations.length
    ? `<div class="teamRelStrip">${relations.map(rel => `<span class="evRelTag ${esc(rel.type)}">${esc(rel.label)}</span>`).join('')}</div>`
    : ''
  const relInline = relations.length ? ' · ' + relations.slice(0, 2).map(rel => rel.label).join(' / ') + (relations.length > 2 ? ' 等' : '') : ''
  const rows = events.map(ev => {
    const who = names[ev.agent] ? `<span class="evAgent">${avatar(ev.agent)}<b>${esc(names[ev.agent])}</b></span>` : ev.agent ? `<span class="evAgent"><b>${esc(ev.agent)}</b></span>` : '<span class="evAgent"><b>工作台</b></span>'
    const ts = ev.at ? new Date(ev.at).toLocaleTimeString('zh-CN', { hour12: false }) : '--:--:--'
    return `<li class="teamEvRow"><time>${esc(ts)}</time>${who}<span class="evKindTag ${esc(ev.kind)}">${esc(ev.kindLabel)}</span><span class="evMsg">${esc(ev.message)}</span></li>`
  }).join('')
  const list = `<ol class="teamEvList">${rows}</ol>`
  if (compact) return `<details class="assigned teamEventsFold"${live || events.length <= 4 ? ' open' : ''}><summary>团队事件（${events.length} 条）<span class="relInline">${esc(relInline)}</span></summary>${relStrip}${list}</details>`
  if (vibe || (!live && events.length > 4)) {
    return `<details class="techFold teamEventsCard"${live ? ' open' : ''}><summary>团队协作事件（${events.length} 条）<span class="relInline">${esc(relInline)}</span></summary>${relStrip}${list}</details>`
  }
  return `<div class="teamEventsCard"><div class="teamEventsHead">${icon('group', 13)}<strong>团队协作事件</strong><span>${events.length} 条</span></div>${relStrip}${list}</div>`
}
function renderBrowseSource(t, compact = false) {
  if (t?.browse?.status === 'failed' || t?.browse?.status === 'skipped') return ''
  const items = normalizeTaskBrowse(t?.browse)
  if (!items.length) return ''
  if (compact) {
    return `<details class="assigned browseFold" open><summary>页面来源（${items.length}）</summary>${items.map(b => {
      const title = b.title || b.url || '真实网页'
      const link = b.safeUrl ? `<a class="browseSourceLink" href="${esc(b.safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(b.url)}</a>` : b.url ? `<code>${esc(b.url)}</code>` : ''
      return `<p><b>${esc(title)}</b>${link ? '<br>' + link : ''}${b.text ? '<br><small>' + esc(b.text.slice(0, 120)) + (b.text.length > 120 ? '…' : '') + '</small>' : ''}</p>`
    }).join('')}</details>`
  }
  return items.map(b => {
    const title = b.title || b.url || '已读取网页'
    const linkHtml = b.safeUrl
      ? `<a class="browseSourceLink" href="${esc(b.safeUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(b.url)}">${esc(b.url)}</a>`
      : b.url ? `<code class="browseSourceUrl">${esc(b.url)}</code>` : ''
    const bodyLen = b.text.length
    const preview = bodyLen > 220 ? b.text.slice(0, 220) + '…' : b.text
    const fullClip = bodyLen > 12000 ? b.text.slice(0, 12000) + '\n…（已按 12,000 字截断展示）' : b.text
    const textHtml = bodyLen > 220
      ? `<div class="browseSourceText">${esc(preview)}</div><details class="browseTextFold"><summary>展开页面正文（${bodyLen.toLocaleString()} 字）</summary><pre>${esc(fullClip)}</pre></details>`
      : bodyLen ? `<div class="browseSourceText">${esc(b.text)}</div>` : ''
    return `<div class="browseSourceCard"><div class="browseSourceHead">${icon('globe', 14)}<span class="browseBadge">真实页面来源</span><strong>${esc(title)}</strong>${linkHtml}</div>${textHtml}</div>`
  }).join('')
}
function renderAnswerHistory(t, compact = false) {
  const items = normalizeTaskAnswers(t?.answers)
  if (!items.length) return ''
  const formatAnswer = ans => {
    const href = safeHttpUrl(ans)
    return href ? `<a class="browseSourceLink" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(ans)}</a>` : esc(ans)
  }
  const rows = items.map(a => {
    const who = names[a.agent] || a.agent || '成员'
    const ts = a.at ? `<time>${time(a.at)}</time>` : ''
    return `<div class="answerHistItem">${a.prompt ? `<div class="answerHistQ"><span>${esc(who)} 问：</span><span class="answerHistPrompt">${esc(a.prompt)}</span>${ts}</div>` : ''}<div class="answerHistA"><span class="tag done">你的回答</span><span>${formatAnswer(a.answer)}</span>${!a.prompt ? ts : ''}</div></div>`
  }).join('')
  if (compact) return `<details class="assigned answerHistoryFold" open><summary>已回答记录（${items.length}）</summary>${rows}</details>`
  if (items.length > 3) {
    return `<details class="techFold answerHistory" open><summary>已回答（${items.length} 条）</summary>${rows}</details>`
  }
  return `<div class="answerHistory"><div class="answerHistoryHead">${icon('check', 13)}<strong>已回答</strong><span>${items.length} 条</span></div>${rows}</div>`
}
function renderQuestionCard(t) {
  if (t.status !== 'question') return ''
  const q = normalizeTaskQuestion(t.question)
  if (!q) return ''
  const qKey = questionDraftKey(project.id, t.id, q.id)
  const qSt = getQuestionState(project.id, t.id, q.id)
  const submitting = qSt.submitting === true
  const whoName = names[q.agent] || q.agent || '工作台'
  const whoAv = q.agent && names[q.agent] ? avatar(q.agent) : `<span class="avatar dhwork">${icon('question', 16)}</span>`
  const showDiscussFallback = needsDiscussOnlyFallback(q)
  const optButtons = q.options.map((opt, idx) => {
    if (q.kind === 'url' && opt.startsWith('粘贴')) return ''
    const picking = submitting && qSt.chosenOption === opt
    return `<button type="button" class="questionOptBtn${picking ? ' picking' : ''}" data-action="answerOption" data-task="${esc(t.id)}" data-qid="${esc(q.id)}" data-idx="${idx}"${submitting ? ' disabled' : ''}>${picking ? '提交中…' : esc(opt)}</button>`
  }).join('')
  const discussBtn = showDiscussFallback
    ? `<button type="button" class="questionOptBtn subtle${submitting && qSt.chosenOption === '仅讨论' ? ' picking' : ''}" data-action="answerDiscussOnly" data-task="${esc(t.id)}" data-qid="${esc(q.id)}"${submitting ? ' disabled' : ''}>${submitting && qSt.chosenOption === '仅讨论' ? '提交中…' : '仅讨论（不读网页）'}</button>`
    : ''
  const showInput = q.allowText || q.kind === 'url' || !q.options.length
  const placeholder = q.kind === 'url' ? '粘贴完整网址，如 https://…' : '输入你的回答，按回车发送…'
  const draftVal = qSt.draft || ''
  const inputRow = showInput
    ? `<div class="questionInputRow">
   <input type="text"${q.kind === 'url' ? ' inputmode="url"' : ''} class="questionInput" data-q-input="${esc(qKey)}" data-task="${esc(t.id)}" data-qid="${esc(q.id)}" value="${esc(draftVal)}" maxlength="2000" placeholder="${esc(placeholder)}" aria-label="输入你的回答" autocomplete="off"${q.kind === 'url' ? ' spellcheck="false"' : ''}${submitting ? ' disabled' : ''}>
   <button type="button" class="primary questionSendBtn" data-action="answerText" data-task="${esc(t.id)}" data-qid="${esc(q.id)}"${submitting || !draftVal.trim() ? ' disabled' : ''}>${submitting && !qSt.chosenOption ? '提交中…' : '发送回答'}</button>
  </div>`
    : ''
  const hasOpts = Boolean(optButtons || discussBtn)
  const footHint = submitting ? '正在提交回答，请勿重复操作…' : q.kind === 'url' ? '输入网址后按回车继续浏览' : hasOpts && showInput ? '点击选项即可继续，也可以自己填写' : hasOpts ? '点选一个选项立即提交' : '输入回答后按回车发送'
  return `<section class="questionCard" data-q-key="${esc(qKey)}" aria-label="等你回答">
  <div class="questionHead">${whoAv}<strong>${esc(whoName)}</strong><span class="tag question">等你回答</span>${q.kind === 'url' ? '<span class="questionKindTag">网页或仅讨论</span>' : ''}${q.at ? `<time>${time(q.at)}</time>` : ''}</div>
  <div class="questionPrompt">${rich(q.prompt)}</div>
  ${hasOpts ? `<div class="questionOptions" role="group" aria-label="快捷选项">${optButtons}${discussBtn}</div>` : ''}
  ${inputRow}
  ${qSt.error ? `<div class="problem questionError">${esc(qSt.error)}</div>` : ''}
  <div class="questionFoot"><span>${footHint}</span></div>
 </section>`
}
function focusQuestionCard(taskId) {
  const card = document.querySelector('#job-' + CSS.escape(taskId) + ' .questionCard')
  if (!card) return
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  const target = card.querySelector('.questionInput:not(:disabled)') || card.querySelector('.questionOptBtn:not(:disabled)')
  target?.focus({ preventScroll: true })
}
async function submitQuestionAnswer(taskId, questionId, rawAnswer, sourceKind = 'text', chosenLabel = '') {
  if (!project) return
  if (offline) { toast('工作台离线，暂无法发送回答'); return }
  const pid = project.id
  const t = taskBy(taskId)
  const q = t?.status === 'question' ? normalizeTaskQuestion(t.question) : null
  if (!t || !q || q.id !== questionId) {
    clearQuestionState(pid, taskId, questionId)
    toast('该问题已过期或已处理，无需重复提交。')
    await refresh(true)
    return
  }
  const qSt = getQuestionState(pid, taskId, questionId)
  if (qSt.submitting) return
  const answer = String(rawAnswer ?? '').trim()
  if (!answer) {
    qSt.error = '请先选择一个选项或输入回答内容。'
    draw(false)
    focusQuestionCard(taskId)
    return
  }
  if (answer.length > 2000) {
    qSt.error = '回答内容请控制在 2000 字以内。'
    draw(false)
    return
  }
  qSt.submitting = true
  qSt.error = ''
  qSt.chosenOption = sourceKind === 'option' ? (chosenLabel || answer) : ''
  // Immediately lock controls in the DOM to prevent rapid duplicate clicks before re-render.
  const qKey = questionDraftKey(pid, taskId, questionId)
  const liveCard = document.querySelector('.questionCard[data-q-key="' + CSS.escape(qKey) + '"]')
  if (liveCard) {
    for (const ctrl of liveCard.querySelectorAll('button, input')) ctrl.disabled = true
  }
  draw(false)
  try {
    await action({ action: 'answerQuestion', task: taskId, questionId, answer })
    clearQuestionState(pid, taskId, questionId)
    if (project.id !== pid || !inConversation(taskBy(taskId), room, conversationId)) return
    selected = taskId; tab = 'detail'
    await refresh(true)
    toast('已发送回答，任务继续推进')
  } catch (err) {
    // Preserve user draft on failure so text/URL input is never lost.
    qSt.submitting = false
    qSt.chosenOption = ''
    qSt.error = err?.message || '提交回答失败，请重试'
    if (sourceKind === 'text') setQuestionDraft(pid, taskId, questionId, rawAnswer)
    toast(qSt.error)
    draw(false)
    if (/过期|重复|已回答|失效|已处理|不存在/.test(qSt.error)) await refresh(true)
  }
}
function renderTaskMetrics(t) {
  if (!t || t.mode === 'external') return ''
  const m = summarizeTaskMetrics(t)
  if (!m.runCount && m.durationMs == null) return ''
  const durHtml = m.running && Number.isFinite(t.start)
    ? `<span data-start="${t.start}">${Math.max(0, Math.floor((Date.now() - t.start) / 1000))} 秒</span>`
    : m.durationMs != null ? esc(elapsed(m.durationMs)) : '--'
  const parts = [
    `<span>${icon('clock', 12)}耗时 ${durHtml}</span>`,
    m.runCount ? `<span>${m.runCount} 次调用</span>` : '',
    m.hasTokens ? `<span title="输入 ${m.inputTokens.toLocaleString()} / 输出 ${m.outputTokens.toLocaleString()}${m.cacheTokens ? ' / 缓存 ' + m.cacheTokens.toLocaleString() : ''}">${m.totalTokens.toLocaleString()} tokens</span>` : '',
    `<span>${m.hasCost ? '估算 $' + m.estimatedUSD.toFixed(5) + '（非实扣）' : '未报告费用'}</span>`
  ].filter(Boolean)
  return `<div class="taskMetrics">${parts.join('<i class="metricSep" aria-hidden="true">·</i>')}</div>`
}
function actions(t) {
  const a = (name, label, glyph = '', cls = 'minor') => act(name, label, (glyph ? icon(glyph, 14) : '') + label, cls, t.id)
  if (!t.starter && ['chat','team'].includes(t.mode) && t.status==='running' && t.runs.some(run=>run.status==='running')) {
    return a('steer','调整方向','edit','primary') + a('stop','停止','stop','minor danger')
  }
  if (t.replyOrigin) {
    if (['running','queued','question'].includes(t.status)) return a('stop','停止执行','stop','minor danger')
    if (t.status === 'approval') return a('review','审阅并决定是否写回','file','primary')
    if (t.status === 'interrupted') return a('resumeTask','从断点继续','play','minor')
    return (t.sandboxEdit ? a('review','查看差异','file') : '') +
      (t.status === 'done' && t.sandboxEdit?.written && !t.sandboxEdit.undone ? a('confirmUndo','撤回写回','back','minor danger') : '')
  }
  if (t.imported) return a('continueGroup', '接着讨论', 'relay')
  if (t.mode === 'external') return t.status === 'waiting' ? (state.grokReady && t.lead === 'grokbot' && !t.delivery ? a('postBrief', '发送至 Routine', 'send') : '') + (!t.delivery || t.delivery === 'declined' ? a('brief', '复制交接单', 'copy') : '') + a('receive', '回填结果', 'edit', 'primary') + a('stop', '停止跟进') : (t.status === 'done' ? a('handoff', '交给队友', 'relay') : '')
  if (t.status === 'question') return a('stop', '停止', 'stop', 'minor danger')
  if (['running', 'queued'].includes(t.status)) return a('stop', '停止', 'stop', 'minor danger')
  if (t.status === 'approval') return a('review', t.sandboxEdit ? '审阅工作区改动并写回' : isAutoLike(t) ? '审阅并整批写回' : t.engineering ? '审阅并写回' : '审阅草稿', 'edit', 'primary') + a('revise', '返工', 'back')
  if (t.room !== 'group') {
    const sbBtns = t.sandboxEdit ? (a('review', '查看工作区差异', 'file') + (t.status === 'done' && t.sandboxEdit.written && !t.sandboxEdit.undone ? a('confirmUndo', '撤回写回', 'back', 'minor danger') : '')) : ''
    const resumeBtn = t.status === 'interrupted' && t.runs.some(r => r.status === 'done') ? a('resumeTask', '从断点继续', 'play', 'primary') : ''
    return sbBtns + resumeBtn + (['failed', 'stopped', 'interrupted'].includes(t.status) ? a('retry', '重新发送', 'back') : '')
  }
  if (isAutoLike(t)) {
    const hasSaved = Boolean(t.autonomous?.changes?.length || t.autonomous?.lastCandidate?.changes?.length)
    const view = hasSaved ? a('review', t.autonomous?.changes?.length ? '查看整批差异' : '查看保留候选', 'file') : ''
    const branchBtn = branchActions(t)
    const undo = t.status === 'done' && t.autonomous?.written && !t.autonomous.undone ? a('confirmUndo', '撤回整批写回', 'back', 'minor danger') : ''
    const again = ['failed', 'stopped', 'interrupted'].includes(t.status)
      ? (t.autonomous?.lastCandidate?.changes?.length ? a('revise', '基于保留候选返工', 'back', 'primary') + a('retry', '重新派发', 'back') : a('retry', '重新派发', 'back'))
      : a('revise', '返工', 'back')
    return view + branchBtn + undo + again + (t.runs.some(r => r.answer) ? a('continueGroup', '接着做', 'group') : '')
  }
  if (t.engineering) {
    const view = t.draft ? a('review', '查看变更', 'file') : ''
    const branchBtn = branchActions(t)
    const undo = t.status === 'done' && t.written && !t.undone ? a('confirmUndo', '撤回写回', 'back', 'minor danger') : ''
    const again = ['failed', 'stopped', 'interrupted'].includes(t.status) ? a('retry', '重新派发', 'back') : a('revise', '返工', 'back')
    return view + branchBtn + undo + again + (t.runs.some(r => r.answer) ? a('continueGroup', '接着做', 'group') : '')
  }
  return (t.status === 'interrupted' && t.runs.some(r => r.status === 'done') ? a('resumeTask', '从断点继续', 'play', 'primary') : '') + (t.runs.some(r => r.answer) ? a('continueGroup', '接着做', 'group') : '') + (['failed', 'stopped', 'interrupted'].includes(t.status) ? a('retry', '重新派发', 'back') : a('revise', '返工', 'back')) + (t.runs.some(r => r.answer) ? a('handoff', '交给队友', 'relay') : '')
}


function renderPageEvidence(t, pv) {
  if (!pv) return ''
  const rows = (pv.results || []).map(r => {
    const fw = pageEvidenceTargetLabel(r.target)
    let obs = ''
    if (r.observed?.initial != null) {
      obs = `字号轨迹 ${r.observed.initial}→${r.observed.afterUp1}→${r.observed.afterUp2}→${r.observed.afterDown}→${r.observed.afterReset}（期望步长 ${r.observed.expectedStep}）`
    } else if (r.observed && typeof r.observed === 'object') {
      const parts = Object.entries(r.observed).filter(([, v]) => v != null && v !== '').slice(0, 4).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 48))
      if (parts.length) obs = parts.join(' · ')
    }
    const shotsRaw = r.screenshots || r.shots || []
    const shots = shotsRaw.map(raw => {
      const file = typeof raw === 'string' ? raw : raw?.file
      const label = typeof raw === 'string' ? raw : (raw?.label || raw?.file || '页面截图')
      if (!file) return ''
      return `<button type="button" class="shotThumb" data-action="seeEvidence" data-id="${esc(t.id + ':' + file)}" title="${esc(label)}"><img data-auth-src="${evidenceURL(t, file)}" src="${evidenceURL(t, file)}" alt="${esc(label)}" loading="lazy"><span>${esc(label)}</span></button>`
    }).join('')
    const checksHtml = (r.checks || []).map(c => `<div class="evCheck ${c.ok ? 'ok' : 'fail'}">${icon(c.ok ? 'check' : 'close', 12)}<span>${esc(c.label || c.message || '检查项')}</span></div>`).join('')
    return `<div class="evTarget">
   <div class="evTargetHead"><span class="tag ${r.ok ? 'done' : 'failed'}">${esc(fw)} ${r.ok ? '通过' : '未通过'}</span>${obs ? `<strong>${esc(obs)}</strong>` : ''}${r.durationMs != null ? `<small>${elapsed(r.durationMs)}</small>` : ''}</div>
   ${r.error ? `<div class="evErr">${esc(r.error)}</div>` : ''}
   ${checksHtml ? `<div class="evChecks">${checksHtml}</div>` : ''}
   ${shots ? `<div class="shotRow">${shots}</div>` : ''}
  </div>`
  }).join('')
  return `<div class="autoTest ${pv.ok ? 'ok' : 'fail'}"><div class="autoTestHead">${icon(pv.ok ? 'check' : 'close', 14)}<strong>${esc(pv.summary)}</strong><span>Ego${pv.durationMs != null ? ' · ' + elapsed(pv.durationMs) : ''}</span></div>${rows ? `<div class="evList">${rows}</div>` : ''}</div>`
}
function formatPickSnippet(pick) {
  if (!pick) return ''
  const parts = []
  if (pick.tag) parts.push('<' + pick.tag + '>')
  if (pick.text) parts.push('“' + pick.text.slice(0, 48) + (pick.text.length > 48 ? '…' : '') + '”')
  else if (pick.placeholder) parts.push('占位符“' + pick.placeholder.slice(0, 36) + '”')
  return parts.join(' ')
}
function renderVisualSummary(t, vibe) {
  const v = t.visual
  if (!v) return ''
  const p = v.pick || {}
  const workers = Array.isArray(v.plan?.workers) ? v.plan.workers : []
  const opinions = Array.isArray(v.opinions) ? v.opinions : []
  const assertions = Array.isArray(v.assertions) ? v.assertions : []
  const planHtml = workers.length ? `<div class="visualPlanBox"><div class="visualSubTitle">自动分工方案（${workers.length} 位成员）</div>${workers.map(w => `<div class="visualWorkerRow">${avatar(w.agent)}<div class="visualWorkerBody"><strong>${esc(names[w.agent] || w.agent)}</strong>${w.scope ? ' · ' + esc(w.scope) : ''}${!vibe && w.files?.length ? '<div class="visualFileChips">' + w.files.map(f => '<code>' + esc(f) + '</code>').join('') + '</div>' : ''}</div></div>`).join('')}</div>` : ''
  const opinionsHtml = opinions.length ? `<div class="visualOpinionsBox"><div class="visualSubTitle">成员意见（${opinions.length} 条）</div>${opinions.map(o => `<div class="visualOpinionRow">${avatar(o.agent)}<div class="visualOpinionBody"><strong>${esc(names[o.agent] || o.agent)}</strong>：${inline(String(o.answer || ''))}</div></div>`).join('')}</div>` : ''
  const assertHtml = assertions.length ? `<details class="techFold"${vibe ? '' : ' open'}><summary>页面验收步骤与断言（${assertions.length} 项）</summary><ul class="visualAssertList">${assertions.map((a, idx) => `<li><span>${idx + 1}.</span><code>${esc(a.selector || '')}</code><span>${esc(assertionOpLabel[a.op] || a.op || '断言')}</span>${a.property ? `<code>${esc(a.property)}</code>` : ''}${a.value !== undefined && a.value !== '' ? `<strong>${esc(String(a.value))}</strong>` : ''}</li>`).join('')}</ul></details>` : ''
  return `<div class="visualTaskCard">
  <div class="visualTaskHead">${icon('target', 14)}<strong>点选元素</strong>${p.tag ? `<span class="visualTagBadge">&lt;${esc(p.tag)}&gt;</span>` : ''}${v.entry ? `<code>${esc(v.entry)}</code>` : ''}${p.selector && !vibe ? `<code>${esc(p.selector)}</code>` : ''}</div>
  ${p.text || p.placeholder ? `<div class="visualPickText">${esc(p.text ? '内容：' + p.text : '占位符：' + p.placeholder)}</div>` : ''}
  ${planHtml}${opinionsHtml}${assertHtml}
 </div>`
}
function updateVisualSubmitState() {
  const st = visualState()
  const btn = $('#visualSubmitBtn')
  if (btn) btn.disabled = Boolean(busy || offline || st.submitting || !project?.workspace || !st.pick || !(st.prompt || '').trim())
}
function renderVisualDock() {
  const dock = $('#visualDock')
  if (!dock) return
  if (!project || room !== 'group') { dock.hidden = true; return }
  const st = visualState(), vibe = isVibe()
  if (!st.open) {
    dock.hidden = true
    const frame = $('#visualFrame')
    if (frame && !st.preview && frame.dataset.loadedUrl) { delete frame.dataset.loadedUrl; frame.src = 'about:blank' }
    return
  }
  dock.hidden = false
  // Build static skeleton once so the embedded iframe never reloads during periodic state refreshes.
  if (!dock.querySelector('.visualShell')) {
    dock.innerHTML = `<div class="visualShell">
   <div class="visualHead" id="visualHead"></div>
   <div id="visualNotice"></div>
   <div class="visualBody" id="visualBody">
    <div class="visualCanvasWrap">
     <div class="visualFrameWrap" id="visualFrameWrap" hidden>
      <iframe id="visualFrame" class="visualFrame" title="页面点选预览" sandbox="allow-scripts allow-forms allow-same-origin" referrerpolicy="no-referrer"></iframe>
     </div>
     <div class="visualEmpty" id="visualEmpty"></div>
    </div>
    <div class="visualSide">
     <div class="visualPickCard" id="visualPickCard"></div>
     <div class="visualComposer" id="visualComposer">
      <textarea id="visualPromptInput" rows="2" maxlength="8000" placeholder="输入一句自然语言描述怎么改，例如：把这个按钮改成深绿色圆角，点击后显示已提交…" aria-label="点选修改要求"></textarea>
      <div id="visualActionBar"></div>
     </div>
    </div>
   </div>
   <datalist id="visualHtmlList"></datalist>
  </div>`
  }
  if (project.workspace && library?.id !== project.id) ensureCatalog()
  const fw = resolveProjectFramework(project, library)
  if (!st.entryTouched) {
    st.entry = fw.isNext ? '' : (fw.defaultEntry || 'index.html')
  }
  const htmlFiles = (library?.id === project.id ? library.files || [] : []).filter(f => /\.html?$/i.test(f)).slice(0, 40)
  const dl = $('#visualHtmlList')
  if (dl) {
    const listHtml = (htmlFiles.length ? htmlFiles : ['index.html']).map(f => `<option value="${esc(f)}"></option>`).join('')
    if (dl.dataset.sig !== listHtml) { dl.innerHTML = listHtml; dl.dataset.sig = listHtml }
  }
  const head = $('#visualHead')
  const activeEl = document.activeElement
  const entryFocused = activeEl?.id === 'visualEntryInput'
  if (!entryFocused) {
    const urlLink = st.preview?.url ? `<a class="visualLink" href="${esc(st.preview.url)}" target="_blank" rel="noopener noreferrer" title="在独立本机预览地址打开">${icon('laptop', 12)}${esc(st.preview.url)}</a>` : ''
    const fwTag = project.workspace ? `<span class="fwBadge${fw.needsTrustedTools ? ' framework' : ''}">${esc(fw.label)}${fw.autoEntry ? ' · 自动识别' : ''}</span>` : ''
    head.innerHTML = `<span class="visualTitle">${icon('target', 15)}点选预览${project.workspace ? ' · ' + esc(repoName(project.workspace)) : ''}</span>${fwTag}
   ${project.workspace
        ? `<div class="visualEntryWrap"><input id="visualEntryInput" type="text" list="visualHtmlList" value="${esc(st.entry)}" placeholder="${esc(fw.isNext ? 'Next.js 自动识别（可留空或填路由如 /）' : 'index.html')}" autocomplete="off" spellcheck="false" aria-label="${esc(fw.isNext ? 'Next.js 路由或自动识别入口' : '页面入口相对路径')}"><button type="button" class="primary" data-action="startVisual"${st.starting ? ' disabled' : ''}>${st.starting ? (fw.needsTrustedTools ? '构建并启动中…' : '启动中…') : st.preview ? '重启预览' : '启动内嵌预览'}</button></div>` +
        urlLink +
        (st.preview ? act('stopVisual', '停止内嵌预览', '停止预览', 'minor danger') : '') +
        act('toggleVisualCanvas', st.collapsed ? '展开预览画布' : '收起预览画布', st.collapsed ? '展开画布' : '收起画布', 'minor')
        : `<span class="quiet" style="margin:0">请先绑定本机 Git 根目录后再启动点选预览</span>` + act('workspace', '去关联工程', '关联工程', 'primary')}
   <div class="spacer"></div>${act('closeVisual', '关闭点选预览面板', icon('close', 16), 'icon')}`
  }
  const noticeBox = $('#visualNotice')
  if (noticeBox) {
    const toolDesc = visualFrameworkToolDesc(fw)
    noticeBox.innerHTML = project.workspace
      ? (fw.needsTrustedTools
        ? `<div class="engBar warn visualTrustBar">${icon('shield', 14)}<span>检测到 <strong>${esc(fw.label)}</strong> 工程：启动点选预览将在临时副本中执行受信任工程工具（${esc(toolDesc)}，复用已安装依赖，仅监听 <code>127.0.0.1</code>，不改原工程）。</span><label class="autoCheck"><input type="checkbox" id="visualTrustedConfirm" ${st.trustedConfirm ? 'checked' : ''}>确认执行受信任工程工具</label></div>`
        : `<div class="engBar visualTrustBar">${icon('target', 14)}<span>支持静态 HTML（默认 <code>index.html</code>）、Vite（React / Vue / Svelte，临时构建非开发服务）与 Next.js（自动识别）。框架工程启动时会在临时副本执行受信任工程工具，仅监听 <code>127.0.0.1</code>。</span></div>`)
      : ''
  }
  const body = $('#visualBody')
  body.classList.toggle('collapsed', Boolean(st.collapsed))
  const frameWrap = $('#visualFrameWrap'), frame = $('#visualFrame'), emptyBox = $('#visualEmpty')
  if (st.preview?.url) {
    frameWrap.hidden = false; emptyBox.hidden = true
    if (frame.dataset.loadedUrl !== st.preview.url) {
      frame.dataset.loadedUrl = st.preview.url
      frame.src = st.preview.url
    }
  } else {
    frameWrap.hidden = true; emptyBox.hidden = false
    if (frame.dataset.loadedUrl) { delete frame.dataset.loadedUrl; frame.src = 'about:blank' }
    const emptyHint = fw.isNext
      ? '已自动识别 Next.js 工程（可留空自动识别入口或填写路由），勾选上方确认后点击「启动内嵌预览」；将在临时副本执行 Next.js 临时构建并本地提供（非开发服务，仅监听 <code>127.0.0.1</code>）。'
      : String(fw.kind || '').startsWith('vite')
        ? `已识别 ${esc(fw.label)} 工程（默认入口 <code>index.html</code>），勾选上方确认后点击「启动内嵌预览」；将在临时副本执行 Vite 临时构建并静态提供（非开发服务，仅监听 <code>127.0.0.1</code>）。`
        : '填写入口路径（默认 <code>index.html</code>；支持静态 / Vite / Next，Vite 执行临时构建非开发服务），点击「启动内嵌预览」。'
    emptyBox.innerHTML = project.workspace
      ? `${icon('target', 24)}<strong>准备启动独立本机点选预览（${esc(fw.label)}）</strong><span>${emptyHint}启动后先按画布右下角「点选元素」开启选区，再点击目标元素，所有消息均校验 <code>origin</code> 与 <code>nonce</code>。</span>`
      : `${icon('folder', 24)}<strong>尚未关联本机 Git 工程</strong><span>请先点击上方「关联工程」选择包含 <code>.git</code> 的本地目录。</span>`
  }
  const pickCard = $('#visualPickCard')
  if (st.pick) {
    const styleEntries = st.pick.styles && typeof st.pick.styles === 'object' ? Object.entries(st.pick.styles).filter(([, v]) => v != null && String(v).trim()).slice(0, 6) : []
    pickCard.innerHTML = `<div class="visualPickHead"><strong>已选中元素</strong><span class="visualTagBadge">&lt;${esc(st.pick.tag || 'element')}&gt;</span><code>${esc(st.pick.entry || st.entry)}</code><div class="spacer"></div>${act('clearVisualPick', '重新点选元素', '重选', 'textbtn')}</div>
   <div class="visualPickSelector">${esc(st.pick.selector)}</div>
   ${st.pick.text ? `<div class="visualPickText">文本：${esc(st.pick.text)}</div>` : ''}
   ${st.pick.placeholder ? `<div class="visualPickText">占位符：${esc(st.pick.placeholder)}</div>` : ''}
   ${styleEntries.length && !vibe ? `<div class="visualStyleChips">${styleEntries.map(([k, v]) => `<span>${esc(k)}: ${esc(String(v).slice(0, 28))}</span>`).join('')}</div>` : ''}`
  } else {
    pickCard.innerHTML = `<div class="visualPickHead"><strong>${st.preview ? '请先按画布右下角「点选元素」，再点目标元素' : '尚未选中页面元素'}</strong></div>
   <p class="quiet" style="margin:0">${vibe ? '先按预览画布右下角「点选元素」开启选区，再点击按钮、标题或输入框，这里会自动显示选中内容；再写一句想怎么改，团队自动分工修改并用截图验收。' : '先按左侧画布右下角「点选元素」开启选区，再点击任意 DOM 元素（Esc 可退出点选），这里将显示标签、CSS 选择器、文本/占位符与关键样式摘要。'}</p>`
  }
  const promptEl = $('#visualPromptInput')
  if (promptEl && document.activeElement !== promptEl && promptEl.value !== st.prompt) promptEl.value = st.prompt
  const plug = pluginState()
  const plugNote = plug.mode === 'manual' ? ' · 手动 ' + plug.skills.length + ' 项，不自动补选' : plug.mode === 'none' ? ' · 本次不用插件' : ''
  const leadOpts = cur => COUNCIL_MEMBERS.map(m => `<option value="${m}"${m === cur ? ' selected' : ''}>${names[m]}${m === 'claude' && !isCouncilMember(m) ? '（仅执行）' : ''}</option>`).join('')
  const peerOpts = cur => COUNCIL_MEMBERS.map(m => `<option value="${m}"${m === cur ? ' selected' : ''}>${names[m]}</option>`).join('')
  const strict = st.strict === true
  const actionBar = $('#visualActionBar')
  // Per-project opt-in strict check toggle (defaults off) showing current status and covered checks.
  actionBar.innerHTML = `${st.error ? `<div class="problem" style="margin:0">${esc(st.error)}</div>` : ''}
  <div class="visualMetaRow">
   ${vibe
      ? `<span>默认由 ${names[st.lead]} 主开发、${names[st.peer]} 复核，副本改完自动截图验收，你确认后才写回${esc(plugNote)}</span>`
      : `<label>主开发 <select id="visualLeadSelect">${leadOpts(st.lead)}</select></label><label>复核 <select id="visualPeerSelect">${peerOpts(st.peer)}</select></label><span>隔离副本修改 + Ego 验收${esc(plugNote)}</span>`}
  </div>
  <div class="visualMetaRow visualStrictRow" style="margin:6px 0">
   <label class="autoCheck"><input type="checkbox" id="visualStrictCheck" ${strict ? 'checked' : ''}>严格验收</label>
   <span id="visualStrictState" class="tag ${strict ? 'done' : ''}">${strict ? '已开启' : '已关闭'}</span>
   <span>${strict ? '每轮验收还会检查运行报错、失败请求、破图和横向溢出' : '默认关闭；开启后还会检查运行报错、失败请求、破图和横向溢出'}</span>
  </div>
  <div class="visualActionRow">
   <button type="button" class="minor" data-action="previewVisualTurn">本轮预览</button>
   <button type="button" id="visualSubmitBtn" class="primary" data-action="submitVisual">${icon('send', 14)}${st.submitting ? '正在派发…' : '确认开始'}</button>
   <small>点击「确认开始」即授权隔离副本执行与页面验收</small>
  </div>`
  updateVisualSubmitState()
}
async function startVisualPreview(entryOverride) {
  if (!project) return
  if (!project.workspace) { toast('请先在左侧「关联工程」绑定本机 Git 根目录。'); showWorkspace(); return }
  const st = visualState()
  const fw = resolveProjectFramework(project, library)
  if (fw.needsTrustedTools && !st.trustedConfirm) {
    st.error = '启动 ' + fw.label + ' 点选预览会执行受信任工程工具（' + visualFrameworkToolDesc(fw) + '），请先勾选上方「确认执行受信任工程工具」。'
    toast(st.error)
    renderVisualDock()
    return
  }
  const rawEntry = (entryOverride ?? $('#visualEntryInput')?.value ?? st.entry ?? '').trim()
  const entry = fw.isNext ? rawEntry : (rawEntry || 'index.html')
  if (document.activeElement?.id === 'visualEntryInput') document.activeElement.blur()
  st.entry = entry; st.open = true; st.collapsed = false; st.starting = true; st.error = ''
  renderVisualDock(); navigation()
  try {
    const res = await action({ action: 'visualStart', entry, confirm: true })
    const verified = validVisualPreview(res)
    if (!verified) throw Error('预览服务未返回有效的独立本机地址或安全校验令牌（nonce）。')
    st.preview = verified
    st.pick = null
    toast('点选预览已启动（' + verified.url + '）：请先按画布右下角「点选元素」再点目标')
  } catch (err) {
    st.error = err.message
    toast(err.message)
  } finally {
    st.starting = false
    renderVisualDock(); navigation(); tools()
  }
}
async function stopVisualPreview(silent = false) {
  if (!project) return
  const st = visualState()
  try {
    if (st.preview) await action({ action: 'visualStop' })
  } catch (err) {
    if (!silent) toast(err.message)
  }
  st.preview = null; st.pick = null; st.error = ''
  renderVisualDock(); navigation(); tools()
  if (!silent) toast('已停止点选预览')
}
async function submitVisual(overrideText, previewOnly = false, proof = null) {
  if (!project || busy || offline) return
  const st = visualState()
  if (!project.workspace) { toast('请先在左侧「关联工程」绑定本机 Git 根目录。'); showWorkspace(); return }
  if (!st.pick) { toast('请先按画布右下角「点选元素」开启选区，再点击一个目标元素。'); return }
  const promptText = (overrideText ?? $('#visualPromptInput')?.value ?? st.prompt ?? '').trim()
  if (!promptText) { toast('请先输入一句自然语言修改要求。'); $('#visualPromptInput')?.focus(); return }
  const fw = resolveProjectFramework(project, library)
  const rawEntry = (st.entry || '').trim()
  const entry = fw.isNext ? rawEntry : (rawEntry || 'index.html')
  const vLead = st.lead || 'antigravity'
  const vPeer = pickPeerAgent(vLead, st.peer, state?.available)
  const {pluginSelection} = pluginSendFields(pluginState(), true)
  const msg = {
    id: project.id,
    action: 'send',
    mode: 'visual',
    room: 'group',
    lead: vLead,
    peer: vPeer,
    visual: { entry, pick: { ...st.pick, entry: st.pick.entry || entry }, strict: st.strict === true },
    confirmTest: true,
    text: promptText,
    pluginSelection,
    ...(ref?.id ? { parent: ref.id } : {}),
    ...(attached().length ? { refs: attached().map(v => v.kind === 'upload' ? v : { kind: v.kind, name: v.name, hash: v.hash }) } : {})
  }
  if (previewOnly) return showTurnPreview(msg,'visual',overrideText !== undefined)
  if (proof) {
    try { msg.previewFingerprint = verifyReviewedTurn(proof,msg,viewGeneration) }
    catch (err) { toast(err.message); return }
  }
  const ticket = captureSend(msg, 'visual')
  const submittedPrompt = st.prompt
  st.submitting = true; st.error = ''; busy = true; updateVisualSubmitState(); updateSend()
  try {
    const { task } = await action(msg)
    if (st.prompt === submittedPrompt) { st.prompt = ''; st.collapsed = true }
    settleSend(ticket, task, overrideText !== undefined)
    await refresh(true)
    toast('已发起点选预览任务，正在自动分工修改与验收')
  } catch (err) {
    st.error = err.message
    toast(err.message)
  } finally {
    st.submitting = false; busy = false
    renderVisualDock(); tools(); updateSend()
  }
}
window.addEventListener('message', event => {
  const frame = $('#visualFrame')
  const sess = visualState()?.preview
  if (!frame || !frame.contentWindow || !sess || !sess.origin || !sess.nonce) return
  // Strictly verify event.source, independent event.origin, message type, and session nonce.
  if (event.source !== frame.contentWindow) return
  if (event.origin !== sess.origin || event.origin === window.location.origin) return
  const d = event.data
  if (!d || typeof d !== 'object' || d.type !== 'agenthub:pick') return
  if (typeof d.nonce !== 'string' || d.nonce !== sess.nonce) return
  const p = d.pick
  if (!p || typeof p !== 'object' || typeof p.selector !== 'string' || !p.selector.trim()) return
  const st = visualState()
  st.pick = {
    selector: p.selector.trim().slice(0, 500),
    tag: typeof p.tag === 'string' ? p.tag.trim().toLowerCase().slice(0, 64) : '',
    text: typeof p.text === 'string' ? p.text.trim().slice(0, 400) : '',
    placeholder: typeof p.placeholder === 'string' ? p.placeholder.trim().slice(0, 240) : '',
    styles: p.styles && typeof p.styles === 'object' ? p.styles : null,
    entry: typeof p.entry === 'string' && p.entry.trim() ? p.entry.trim() : st.entry
  }
  st.error = ''
  renderVisualDock(); tools()
  const promptEl = $('#visualPromptInput')
  if (promptEl && !promptEl.value.trim()) promptEl.focus()
})
function renderSharedLedger(t) {
  const ledger = t.autonomous?.sharedLedger
  if (!Array.isArray(ledger) || !ledger.length) return ''
  const outcomeLabel = { approved: '通过并待审批', 'failed-boundary': '越界拦截', 'failed-merge': '合并冲突', 'failed-validation': '校验未通过', 'failed-test': '测试未通过', 'failed-page': '页面验收未通过', rejected: '复核退回' }
  const items = ledger.map(e => {
    const wHtml = (e.workers || []).map(w => `<span class="ledgerWorker"><b>${esc(names[w.agent] || w.agent)}</b>${w.keptPrevious ? '（沿用上轮）' : ''}：${w.changedPaths?.length ? w.changedPaths.map(p => '<code>' + esc(p) + '</code>').join('、') : esc(w.error || '无变更')}</span>`).join('')
    return `<div class="ledgerRow"><div class="ledgerHead"><strong>第 ${e.attempt} 轮</strong><span class="tag ${e.outcome === 'approved' ? 'done' : 'failed'}">${esc(outcomeLabel[e.outcome] || e.outcome)}</span></div>${wHtml ? `<div class="ledgerWorkers">${wHtml}</div>` : ''}${e.test?.summary ? `<p class="quiet">测试：${esc(e.test.summary)}</p>` : ''}${e.pageCheck?.summary ? `<p class="quiet">页面验收：${esc(e.pageCheck.summary)}</p>` : ''}${e.review?.answer ? `<p class="quiet">复核（${esc(names[e.review.agent] || e.review.agent)}）：${esc(e.review.answer.slice(0, 180))}</p>` : ''}${e.failureReason && !e.review?.answer ? `<p class="quiet errText">${esc(e.failureReason.slice(0, 180))}</p>` : ''}</div>`
  }).join('')
  return `<details class="techFold ledgerFold"><summary>共享成果记录（${ledger.length} 轮：成员分工、测试、页面证据与返工记录）</summary>${items}</details>`
}
function vibeCard(t) {
  if (!isVibe()) return ''
  const auto = t.autonomous, target = engTarget(t)
  if (!auto && !target) return ''
  const delivered = auto ? Boolean(auto.changes?.length) : Boolean(t.draft)
  const pv = auto?.pageVerification
  const verifyParts = []
  if (auto?.lastTest) verifyParts.push((auto.lastTest.ok ? '测试通过：' : '测试未通过：') + auto.lastTest.summary)
  if (pv) verifyParts.push(pv.summary)
  const verifyText = auto
    ? (verifyParts.length ? verifyParts.join('；') : t.status === 'failed' ? vibeErrorSummary(t, t.error || '未完成自动验证') : t.status === 'running' ? '等待完成改动后在临时副本自动验证…' : '尚未运行自动验证')
    : (t.validation || (t.status === 'failed' ? vibeErrorSummary(t, t.error || '未通过检查') : '等待复核'))
  const nextStep = t.status === 'question' ? '成员正在等你回答下方问题，点选一个选项或输入回答后继续；也可点击「停止」取消。'
    : t.status === 'approval' ? (project.workspaceInfo?.previewReady ? '可先在临时副本构建并启动本地预览核对效果，再点「审阅并整批写回」正式生效。' : '请核对变更说明与验证结果，确认后才会写入原工程。')
      : t.status === 'failed' ? '原工程未被修改。请查看下方真实失败原因，调整目标后点击「重新派发」。'
        : auto?.written && !auto.undone ? '已应用到工程，如有异常可随时点击「撤回整批写回」。'
          : auto?.undone ? '已整批撤回，原工程已恢复。'
            : t.status === 'running' || t.status === 'queued' ? '等待成员完成当前步骤，可随时点击「停止」。' : '可继续围绕该结果提出下一步改进。'
  if (!delivered) {
    // Before candidate delivery, describe the user's goal and current stage rather than exposing pre-read directories as product changes.
    const stageDesc = {
      queued: '排队等待开始，尚未修改任何文件',
      planning: '正在根据所选元素自动分工与规划',
      consulting: '正在收集各成员建议与方案意见',
      asserting: '正在生成页面验收步骤与断言',
      exploring: '正在理解目标并查找相关代码，尚未产生改动',
      implementing: '正在临时副本编写改动，原工程未受影响',
      testing: '正在临时副本运行自动验证',
      verifying: '正在临时副本运行页面截图与交互验收',
      reviewing: '正在由队友复核候选改动与验证结果',
      revising: '根据验证或复核反馈自动修正中',
      question: '暂停等待你回答问题后继续（原工程未变）'
    }
    const progressText = auto
      ? (stageDesc[auto.phase] || (statuses[t.status] + '（未产生可写回改动，原工程未变）'))
      : (t.status === 'running' ? '正在隔离副本修改并等待检查（原工程未变）' : statuses[t.status] + '（原工程未变）')
    const visualTargetRow = t.visual?.pick ? `<div><b>点选元素</b><span>${esc(formatPickSnippet(t.visual.pick) || t.visual.pick.selector)}（${esc(t.visual.entry || 'index.html')}）</span></div>` : ''
    return `<div class="vibeCard">
   ${visualTargetRow}
   <div><b>本次目标</b><span>${esc(vibeGoalText(t))}</span></div>
   <div><b>当前进展</b><span>${esc(progressText)}</span></div>
   <div><b>验证结果</b><span class="${auto?.pageVerification?.ok || auto?.lastTest?.ok ? 'okText' : t.status === 'failed' || auto?.pageVerification?.ok === false || auto?.lastTest?.ok === false ? 'errText' : ''}">${esc(verifyText)}</span></div>
   <div><b>下一步</b><span>${esc(nextStep)}</span></div>
  </div>`
  }
  const changedPaths = auto ? auto.changes.map(c => c.path) : [target.name]
  const areas = areaLabel(changedPaths)
  const implRun = t.runs.findLast(r => r.status === 'done' && r.answer && (r.role === '实现' || r.role.startsWith('修订')))
  const changeSummary = (implRun?.answer ? implRun.answer.split('\n')[0].slice(0, 110) : '已准备好 ' + changedPaths.length + ' 处改动') + (areas.length ? '（涉及 ' + areas.join('、') + '）' : '')
  const pathFold = `<details class="techFold"><summary>展开具体改动路径（${changedPaths.length} 个文件）</summary><p class="quiet">${changedPaths.map(p => '<code>' + esc(p) + '</code>').join('、')}</p></details>`
  const quickPreview = t.status === 'approval' && auto && project.workspaceInfo?.previewReady
    ? `<div class="vibePreviewRow">${project.workspaceInfo.previews.includes('react') ? act('startPreview', '先构建副本并启动 React 本地预览', icon('laptop', 13) + '构建并预览 React', 'minor', 'react:' + t.id) : ''}${project.workspaceInfo.previews.includes('vue') ? act('startPreview', '先构建副本并启动 Vue 本地预览', icon('laptop', 13) + '构建并预览 Vue', 'minor', 'vue:' + t.id) : ''}</div>` : ''
  const visualTargetRow = t.visual?.pick ? `<div><b>点选元素</b><span>${esc(formatPickSnippet(t.visual.pick) || t.visual.pick.selector)}（${esc(t.visual.entry || 'index.html')}）</span></div>` : ''
  return `<div class="vibeCard">
  ${visualTargetRow}
  <div><b>体验变化</b><span>${esc(changeSummary)}</span></div>
  <div><b>验证结果</b><span class="${auto?.pageVerification?.ok || auto?.lastTest?.ok ? 'okText' : t.status === 'failed' || auto?.pageVerification?.ok === false || auto?.lastTest?.ok === false ? 'errText' : ''}">${esc(verifyText)}</span></div>
  <div><b>下一步</b><span>${esc(nextStep)}</span></div>
  ${quickPreview}
  ${pathFold}
 </div>`
}
function taskRenderSig(t, vibe) {
  const q = t.status === 'question' ? normalizeTaskQuestion(t.question) : null
  const qSt = q ? getQuestionState(project.id, t.id, q.id) : null
  const br = extractBranchRecord(t, branchRecords, project?.id)
  const browseItems = normalizeTaskBrowse(t.browse)
  return JSON.stringify([
    vibe ? 1 : 0, currentConversation()?.archived, t.replyOrigin, t.status, t.end || 0, t.error || '', t.stale ? 1 : 0, t.draft ? t.draft.length : 0, t.written || 0, t.undone || 0, t.applied || 0, t.picture ? 1 : 0, t.delivery || '', t.validation || '',
    (t.runs || []).map(r => [r.id, r.status, r.end || 0, r.answer ? r.answer.length + ':' + r.answer.slice(-24) : 0, r.activity?.length || 0, r.thinking ? r.thinking.length + ':' + r.thinking.slice(-32) : 0, r.handoff ? '1' : '0', answerOpen.get(r.id) ? 1 : 0, traceOpen.get(r.id) ?? '']),
    (t.autoPaths || []).length,t.plugins?.mode,t.plugins?.skills,t.apiAgents,
    t.runs.map(r=>[r.receipt,r.modelReported,r.model,r.requestedModel,r.translation?.status]),
    q ? [q.id, q.agent, q.prompt, q.kind, q.allowText, q.options.length, qSt?.submitting ? 1 : 0, qSt?.chosenOption || '', qSt?.error || ''] : null,
    (t.answers || []).length,
    browseItems.map(b => [b.url, b.title, b.text.length]),
    (t.teamEvents || []).length,
    t.autonomous ? [t.autonomous.phase || '', t.autonomous.revisions || 0, t.autonomous.changes?.length || 0, t.autonomous.lastTest?.summary || '', t.autonomous.pageVerification?.summary || '', t.autonomous.sharedLedger?.length || 0, t.autonomous.written || 0, t.autonomous.undone || 0] : null,
    t.sandboxEdit ? [t.sandboxEdit.summary?.total || 0, t.sandboxEdit.written ? 1 : 0, t.sandboxEdit.undone ? 1 : 0] : null,
    t.access ? [t.access.effectiveMode || '', t.access.downgradeReason || ''] : null,
    br ? [br.branch, br.rolledBack ? 1 : 0] : null,
    errorOpen.get(t.id) ? 1 : 0
  ])
}
function timeline(t, i) {
  const dm = displayOwner(t).room !== 'group', vibe = isVibe()
  const target = engTarget(t), fullTarget = engPath(t, true)
  const auto = t.autonomous
  const engState = t.undone ? '已撤回至原文 · ' + when(t.undone) : t.written ? '已写回工程 · ' + when(t.written) : t.status === 'approval' ? '复核通过 · 待你批准写回原文件' : '隔离副本运行 · 审批前不改原文件'
  const autoChanges = auto?.changes || []
  const autoMod = autoChanges.filter(c => c.op === 'modify').length, autoNew = autoChanges.filter(c => c.op === 'create').length
  const autoState = auto ? (auto.undone ? '已整批撤回 · ' + when(auto.undone) : auto.written ? '已整批写回 · ' + when(auto.written) : autoPhases[auto.phase] || statuses[t.status]) : ''
  const runnerTag = auto?.testSuite?.runner === 'pnpm-vitest' ? 'Vitest / pnpm' : 'node --test'
  const autoSkills = t.plugins?.skills || []
  const hasActiveRun = t.runs.some(r => r.status === 'running')
  const resumedWaiting = t.status === 'running' && !hasActiveRun && Array.isArray(t.answers) && t.answers.length > 0
  const sig = taskRenderSig(t, vibe)
  return `<article id="job-${t.id}" data-sig="${esc(sig)}"${t.replyOrigin ? ' class="linkedExecution"' : ''}>
 ${originLink(t)}
 <div class="jobline">${act('select', '查看此任务', icon((modes[t.mode] || external)[2], 14) + ' ' + (t.replyOrigin ? '关联执行' : t.starter ? '首次协作' : (modes[t.mode] || external)[0]) + (auto ? ' · ' + esc(repoName(t.workspace)) : target ? ' · ' + esc(target.name) : t.version ? ' · v' + t.version : '') + (t.parent ? ' · 接续' : '') + ' ' + icon('right', 13), 'jobtitle', t.id)}${badge(t)}<time>${when(t.at)}</time></div>
 ${t.refs?.length ? '<div class="sentRefs">' + t.refs.map((v, i) => act('refHistory', '查看引用 ' + v.name, (v.kind === 'skill' ? '/ ' : '@ ') + esc(v.label || v.name), 'chipName', t.id + ':' + i)).join('') + '</div>' : ''}
 ${autoSkills.length ? `<div class="pluginStrip">${icon('layers', 12)}<span>本轮选用指南：${autoSkills.map(s => esc(s.label || guideTitle(s.name)) + '（' + (s.source === 'selected' ? '手动插件' : s.source === 'manual' ? '手动引用' : '自动') + '）').join('、')}</span></div>` : t.plugins?.mode === 'manual' ? '<div class="pluginStrip mutedStrip">' + icon('layers', 12) + '<span>手动 0 项 · 未自动补选</span></div>' : t.plugins?.mode === 'none' ? '<div class="pluginStrip mutedStrip">' + icon('layers', 12) + '<span>本轮已关闭插件注入</span></div>' : ''}
 ${t.autoPaths?.length ? `<div class="pluginStrip">${icon('code', 12)}<span>本机路径：${t.autoPaths.map(x => esc(x.name) + (x.deferred ? '（交由成员直读）' : '（已自动读取）')).join('、')}</span></div>` : ''}
 ${t.access?.safetyNotice ? `<div class="accessStrip${t.access.downgradeReason ? ' downgraded' : ''}">${icon('shield', 12)}<span>${esc(t.access.safetyNotice)}</span></div>` : ''}
 ${vibeCard(t)}
 ${t.visual ? renderVisualSummary(t, vibe) : ''}
 ${auto && !vibe ? `<div class="engTarget autoTarget" title="${esc(t.workspace || '')}">${icon(t.mode === 'visual' ? 'target' : 'terminal', 14)}<span class="engTargetPath"><strong>${esc(repoName(t.workspace))}${t.visual?.entry ? ' · ' + esc(t.visual.entry) : ''}</strong><small>${esc(autoState)} · 探索 ${auto.explored?.length || 0} 文件 · 修订 ${auto.revisions || 0}/${auto.maxRevisions ?? 2}${t.mode === 'visual' ? ' · 页面验收' : ' · ' + esc(runnerTag)}</small></span></div>` : ''}
 ${target && !vibe ? `<div class="engTarget" title="${esc(fullTarget)}">${icon('code', 14)}<span class="engTargetPath"><strong>${esc(target.name)}</strong><small>${esc(repoName(t.engineering))} · ${esc(engState)}</small></span></div>` : ''}
 ${t.replyOrigin ? '<details class="executionQuote"><summary>查看这次交给执行者的内容</summary><pre>' + esc(t.text) + '</pre></details>' : '<div class="mine"><div>' + (t.imported ? '<strong>工程回执 · 已同步</strong><br>' : '') + '<div class="messageText">' + rich(t.text) + '</div></div></div>'}
 ${renderBrowseSource(t)}
 ${renderAnswerHistory(t)}
 ${t.runs.map((r, j) => `<section class="reply" data-reply="${esc(r.id)}">
 ${avatar(r.agent)}<div><div class="who"><strong>${r.receipt?.route === 'api' || t.apiAgents?.includes(r.agent) ? apiNames[r.agent] : nativeNames[r.agent]}</strong> <small>${esc(executionDisplay(t,r.role).role)}</small>${runModelBadge(r)}<time>${time(r.start)}</time></div>
 ${t.mode === 'external' ? '' : vibe ? '<details class="techFold"><summary>展开执行过程 · ' + duration(r) + '</summary>' + trace(r, false, t) + '</details>' : trace(r, false, t)}
 ${r.answer ? `${renderAnswer(r, vibe)}<div class="replytools">${act('copy', '复制', icon('copy', 13) + '复制', 'textbtn', r.id)}${sourceButton(t,r)}${dm && !t.replyOrigin ? act('share', '转入项目群', icon('relay', 14) + '转入项目群', 'textbtn', r.id) : ''}</div>` : r.status === 'running' ? '' : '<small>' + (redirected(t, r) ? '已按插话重新开始' : statuses[r.status]) + '</small>'}
 ${turnReceipt(t,r)}
 ${r.handoff ? `<div class="transfer">${icon('arrow', 15)}<div><b>交给 ${names[t.peer]}</b>${esc(r.handoff)}</div></div>` : ''}
 </div></section>${(t.steering || []).filter(n => n.runId === r.id).map(n => `<div class="mine"><div><small>补充给 ${esc(names[n.agent])} · ${time(n.at)}</small><br>${rich(n.text)}</div></div>`).join('')}`).join('')}
 ${renderQuestionCard(t)}
 ${resumedWaiting ? '<div class="typing"><i></i><i></i><i></i>已收到回答，正在继续推进…</div>' : ''}
 ${t.picture && t.status === 'done' ? `<div class="art"><img data-auth-src="${pictureURL(t)}" src="${pictureURL(t)}" alt="Codex 生成的图片" loading="lazy">${act('savePicture', '下载图片', icon('download', 15) + '下载 PNG', 'minor', t.id)}</div>` : ''}
 ${t.status === 'queued' ? '<p class="quiet">正在排队，上一项处理完后自动开始。</p>' : ''}
 ${t.mode === 'external' ? '<p class="quiet">' + names[t.lead] + ' · ' + (delivery[t.delivery] || '手动交接，未自动发送或核验远端任务。') + (t.delivery ? '。停止跟进只影响本机。' : '') + '</p>' : ''}
 ${auto?.lastTest ? `<div class="autoTest ${auto.lastTest.ok ? 'ok' : 'fail'}"><div class="autoTestHead">${icon(auto.lastTest.ok ? 'check' : 'close', 14)}<strong>${esc(auto.lastTest.summary)}</strong><span>${esc(runnerTag)} · ${elapsed(auto.lastTest.durationMs || 0)}</span></div>${auto.lastTest.output ? `<details class="autoLog"${!auto.lastTest.ok && t.status === 'failed' && !vibe ? ' open' : ''}><summary>${vibe ? '展开终端验证日志' : '查看测试输出'}</summary><pre>${esc(auto.lastTest.output)}</pre></details>` : ''}</div>` : ''}
 ${auto?.pageVerification ? renderPageEvidence(t, auto.pageVerification) : ''}
 ${auto?.sharedLedger?.length ? renderSharedLedger(t) : ''}
 ${renderTeamEvents(t, vibe)}
 ${t.engineering && t.validation && !t.error ? `<div class="engCheck ${t.draft ? 'ok' : ''}">${icon(t.draft ? 'check' : 'clock', 14)}<span>${esc(t.validation)}</span></div>` : ''}
 ${renderError(t, vibe)}
 ${t.stale ? '<div class="aged">文件已更新，此结果基于旧版本。</div>' : ''}
 ${renderBranchBar(t)}
 ${t.sandboxEdit ? act('review', '查看工作区沙盒改动差异', icon('folder', 18) + '<span class="filecardName">工作区副本改动 · 共 ' + (t.sandboxEdit.summary?.total || t.sandboxEdit.changes?.length || 0) + ' 项</span><span class="spacer"></span>' + (t.sandboxEdit.undone ? '已撤回 · 查看' : t.sandboxEdit.written ? '已写回 · 查看' : t.status === 'rejected' ? '已拒绝 · 查看' : '审阅并写回') + icon('right'), 'filecard', t.id) : ''}
 ${autoChanges.length ? act('review', '查看整批工程差异', icon('terminal', 18) + '<span class="filecardName">' + (vibe ? '本次改动涉及 ' + autoChanges.length + ' 个文件（可展开代码差异）' : '共 ' + autoChanges.length + ' 个文件（修改 ' + autoMod + ' · 新增 ' + autoNew + '）') + '</span><span class="spacer"></span>' + (auto.undone ? '已整批撤回 · 查看' : auto.written ? '已整批写回 · 查看' : '审阅并确认写回') + icon('right'), 'filecard', t.id) : ''}
 ${t.draft ? act('review', t.engineering ? '查看工程改动差异' : '查看文件变更', icon(t.engineering ? 'code' : 'file', 18) + '<span class="filecardName">' + esc(target ? target.name : project.file) + '</span><span class="spacer"></span>' + (t.engineering ? (t.undone ? '已撤回 · 查看差异' : t.written ? '已写回 · 查看差异' : '查看差异并审批') : (t.applied ? '已写入 v' + t.applied : '查看草稿')) + icon('right'), 'filecard', t.id) : ''}
 ${renderTaskMetrics(t)}
 <div class="jobactions">${actions(t)}</div></article>`
}
function empty() {
  const dm = room !== 'group', vibe = isVibe()
  if (examples) return exampleEmpty()
  if (!dm && vibe) return `<div class="empty"><div class="emptyAv">${members.map(avatar).join('')}</div>
  <h1>想先推进哪个产品目标？</h1>
  <p>直接输入想法即可，切换工作方式会保留你已输入的内容。需要写回代码前，始终由你亲自确认。</p>
  <div class="suggest">${act('vibeMode', '先聊产品方案与体验', icon('group', 19) + '<span>先聊方案<small>对齐目标、页面板块与体验重点，不改原文件</small></span>' + icon('right'), 'example', 'team')}
  ${act('toggleVisual', '打开点选预览（支持静态 / Vite / Next），选中元素后一句话修改', icon('target', 19) + '<span>点选预览<small>支持静态 / Vite / Next 内嵌预览，点选元素后自动分工修改并截图验收</small></span>' + icon('right'), 'example')}
  ${project.workspace ? act('vibeMode', '直接修改并运行验证', icon('terminal', 19) + '<span>直接做并验证<small>在临时副本修改并跑完验证，确认后再写回</small></span>' + icon('right'), 'example', 'autonomous') : act('workspace', '先关联工程', icon('folder', 19) + '<span>关联本机工程目录<small>绑定后即可直接修改、跑验证并本地预览</small></span>' + icon('right'), 'example')}</div></div>`
  return `<div class="empty"><div class="emptyAv">${dm ? avatar(room) : members.map(avatar).join('')}</div>
 <h1>${dm ? '和 ' + names[room] + ' 私聊' : '这次让谁来接手？'}</h1>
 <p>${dm ? '这里的消息不会自动进入项目群。' : '在输入框下方选择负责人和复核人，或直接打开「点选预览」修改静态 / Vite / Next 页面。'}</p>
 ${dm ? '' : `<div class="suggest">${act('toggleVisual', '打开点选预览（支持静态 / Vite / Next）', icon('target', 19) + '<span>点选预览<small>绑定 Git 根目录（静态 / Vite / Next），点选元素后自动分工修改与验收</small></span>' + icon('right'), 'example')}
 ${act('example', '试试接力协作', icon('relay', 19) + '<span>接力协作<small>' + (project.sample ? '核对报名截止时间的三个边界' : project.file === 'index.js' ? '检查 canJoin 的时间边界' : '梳理当前文档的关键问题') + '</small></span>' + icon('right'), 'example', 'relay')}
 ${act('example', '试试并行评审', icon('split', 19) + '<span>并行评审<small>两位成员分别找出潜在问题</small></span>' + icon('right'), 'example', 'parallel')}</div>`}</div>`
}
function checks(list) {
  return list ? `<div class="checks">${list.map(c => `<div><span class="${c.pass ? 'pass' : 'fail'}">${icon(c.pass ? 'check' : 'close', 14)}</span>${c.time}<span class="spacer"></span>${c.actual ? '允许' : '拒绝'}${c.pass ? '' : ' · 预期' + (c.expected ? '允许' : '拒绝')}</div>`).join('')}</div>` : ''
}
function filePanel() {
  const v = project.versions.at(-1)
  return `<div class="block"><h4>当前版本</h4>
 <div class="filename">${icon('file', 18)}${esc(project.file)} <code>v${v.n}</code></div>
 <pre>${esc(v.content)}</pre>
 <div class="row">${act('edit', '编辑文件', icon('edit', 14) + '编辑', 'minor')}${act('download', '下载文件', icon('download', 14) + '下载', 'minor', v.n)}</div></div>
 ${v.checks ? '<div class="block"><h4>报名边界检查</h4>' + checks(v.checks) + '</div>' : ''}
 <div class="block"><h4>版本记录</h4>${[...project.versions].reverse().map(x => act('version', '查看 v' + x.n, `<span>v${x.n} · ${x.restoredFrom ? '恢复 v' + x.restoredFrom : names[x.by]}</span><time>${when(x.at)}</time>${icon('right', 13)}`, 'version', x.n)).join('')}</div>`
}

function details() {
  const t = focus()
  if (examples && !t) return sampleHelp()
  if (!t) return `<div class="block"><h4>项目成员</h4>${members.map(a => '<div class="person">' + avatar(a) + names[a] + '</div>').join('')}</div><div class="block"><h4>关联工程</h4>${project.workspace ? act('workspace', project.workspace, icon('folder', 17) + '<span class="filecardName">' + esc(repoName(project.workspace)) + '</span>' + icon('right'), 'filecard') + '<p class="quiet engFullPath">' + esc(project.workspace) + '</p>' : act('workspace', '绑定本机 Git 目录', icon('folder', 17) + '<span>绑定本机 Git 根目录</span>' + icon('right'), 'filecard')}</div><div class="block"><h4>当前文件</h4>${act('openFile', '查看文件', icon('file') + esc(project.file) + icon('right'), 'filecard')}</div>`
  const auto = t.autonomous
  const display = executionDisplay(t)
  const target = engTarget(t), fullTarget = engPath(t, true)
  const metrics = summarizeTaskMetrics(t)
  const brRec = extractBranchRecord(t, branchRecords, project?.id)
  return `<div class="block"><div class="row">${badge(t)}<small>${display.kind || (t.starter ? '首次协作' : t.mode === 'write' ? '文件修改' : (modes[t.mode] || external)[0])}</small></div>
 <h3>${esc(titleFor(t))}</h3>
 ${t.replyOrigin ? '<div class="property">执行状态<span>'+esc(display.status)+'</span></div><div class="property">来源对话<span class="propPath">'+esc(taskLocation(t.replyOrigin))+'</span></div>' : ''}
 ${t.sandboxEdit?.changes?.length ? '<div class="property">涉及文件<span>'+t.sandboxEdit.changes.length+' 项</span></div>' : ''}
 <div class="property">${t.mode === 'external' ? '交接给' : t.engineering || auto ? '开发成员' : '负责人'}<span>${avatar(t.lead)}${names[t.lead]}</span></div>
 ${t.teamConfig ? '<div class="property">分工<span>' + (t.teamConfig.strategy === 'auto' ? '按需分工' : '全员参与') + (t.teamConfig.draft ? ' · 交付草稿' : '') + '</span></div>' : ''}
 ${t.peer ? '<div class="property">复核人<span>' + avatar(t.peer) + names[t.peer] + '</span></div>' : ''}
 ${t.engineering || auto ? '<div class="property">目标工程<span title="' + esc(t.engineering || t.workspace) + '">' + esc(repoName(t.engineering || t.workspace)) + '</span></div>' : ''}
 ${t.visual?.entry ? '<div class="property">预览入口<span class="propPath" title="' + esc(t.visual.entry) + '">' + esc(t.visual.entry) + '</span></div>' : ''}
 ${t.visual?.pick ? '<div class="property">点选元素<span class="propPath" title="' + esc(t.visual.pick.selector || '') + '">' + esc((t.visual.pick.tag ? '<' + t.visual.pick.tag + '> ' : '') + (t.visual.pick.selector || '')) + '</span></div>' : ''}
 ${auto ? '<div class="property">当前阶段<span>' + esc(autoPhases[auto.phase] || statuses[t.status]) + '</span></div>' : ''}
 ${auto ? '<div class="property">自动修订<span>' + (auto.revisions || 0) + ' / ' + (auto.maxRevisions ?? 2) + ' 次</span></div>' : ''}
 ${auto?.lastTest ? '<div class="property">隔离测试<span class="propPath" title="' + esc(auto.lastTest.summary) + '">' + (auto.lastTest.ok ? '通过 ' + auto.lastTest.pass + '/' + auto.lastTest.tests : '未通过') + ' · ' + elapsed(auto.lastTest.durationMs || 0) + '</span></div>' : ''}
 ${auto ? '<div class="property">写回状态<span>' + (auto.undone ? '已整批撤回 · ' + when(auto.undone) : auto.written ? '已整批写回 · ' + when(auto.written) : t.status === 'approval' ? '待批准整批写回' : '未写回') + '</span></div>' : ''}
 ${target ? '<div class="property">目标文件<span class="propPath" title="' + esc(fullTarget) + '">' + esc(target.name) + '</span></div>' : ''}
 ${t.engineering && t.validation ? '<div class="property">检查结果<span class="propPath" title="' + esc(t.validation) + '">' + esc(t.validation) + '</span></div>' : ''}
 ${t.engineering ? '<div class="property">写回状态<span>' + (t.undone ? '已撤回 · ' + when(t.undone) : t.written ? '已写回 · ' + when(t.written) : t.status === 'approval' ? '待批准写回' : '未写回') + '</span></div>' : ''}
 ${brRec ? '<div class="property">本地分支<span class="propPath" title="' + esc(brRec.branch) + '">' + esc(brRec.branch) + (brRec.rolledBack ? '（已回退）' : '（已提交）') + '</span></div>' : ''}
 ${t.version ? '<div class="property">文件基线<span>v' + t.version + (t.stale ? ' · 已过期' : '') + '</span></div>' : ''}
 <div class="property">任务编号<span>${t.id.slice(0, 8)}</span></div>
 ${metrics.durationMs != null ? '<div class="property">总耗时<span>' + (metrics.running && t.start ? '<span data-start="' + t.start + '">' + Math.max(0, Math.floor((Date.now() - t.start) / 1000)) + ' 秒</span>' : elapsed(metrics.durationMs)) + '</span></div>' : ''}
 ${t.parent ? act('select', '查看来源任务', icon('back', 14) + '返回上次任务', 'textbtn', t.parent) : ''}
 </div>
 ${t.status === 'question' && normalizeTaskQuestion(t.question) ? `<div class="block"><h4>等你回答</h4><p class="quiet" style="margin:0 0 8px">${esc(names[t.question.agent] || t.question.agent || '成员')}：${esc(normalizeTaskQuestion(t.question).prompt.slice(0, 120))}</p>${act('focusQuestion', '定位到回答卡片', icon('question', 14) + '去回答', 'primary', t.id)}</div>` : ''}
 <div class="block"><h4>执行记录 <span>${executionHistoryLabel(t)}</span></h4>
 <div class="steps">${t.runs.map((r, i) => `<button class="step ${r.status}" data-action="log" data-id="${r.id}">
 <span class="stepicon">${icon(redirected(t, r) ? 'edit' : r.status === 'done' ? 'check' : r.status === 'running' ? 'clock' : 'close', 13)}</span>
 <span><strong>${names[r.agent]}</strong><small>${esc(redirected(t, r) ? '已收到插话' : executionDisplay(t,r.role).role)} · ${r.end ? duration(r) : currentPhase(r) + ' · ' + duration(r)}</small></span>${icon('right', 14)}</button>`).join('')}
 ${t.status === 'queued' ? '<p class="quiet">等待上一项完成</p>' : ''}
 ${t.status === 'question' ? '<p class="quiet">暂停等待你的回答，回答后继续执行</p>' : ''}
 </div>
 ${renderBrowseSource(t, true)}
 ${renderAnswerHistory(t, true)}
 ${renderTeamEvents(t, false, true)}
 ${auto?.explored?.length ? '<details class="assigned"><summary>已探索文件（' + auto.explored.length + '）</summary>' + auto.explored.map(f => '<p><code>' + esc(f) + '</code></p>').join('') + '</details>' : ''}
 ${auto?.testSuite?.files?.length ? '<details class="assigned"><summary>基准测试（' + auto.testSuite.files.length + '）</summary>' + auto.testSuite.files.map(f => '<p><code>' + esc(f) + '</code></p>').join('') + '</details>' : ''}
 ${t.plugins ? `<details class="assigned"><summary>本轮插件与能力（${t.plugins.skills?.length || 0} 项指南）</summary>${t.plugins.skills?.length ? t.plugins.skills.map(s => '<p><b>' + esc(guideTitle(s.name)) + '</b> · ' + esc(s.reason) + '</p>').join('') : '<p class="quiet">' + (t.plugins.enabled ? '本轮未命中额外指南插件' : '项目已关闭自动插件') + '</p>'}</details>` : ''}
 ${t.assignments?.length ? '<details class="assigned"><summary>查看本轮分工</summary>' + t.assignments.map(s => '<p><b>' + names[s.agent] + '</b> · ' + esc(s.job) + '</p>').join('') + '</details>' : ''}
 ${t.visual?.plan?.workers?.length ? '<details class="assigned"><summary>自动分工（' + t.visual.plan.workers.length + ' 位成员）</summary>' + t.visual.plan.workers.map(w => '<p><b>' + esc(names[w.agent] || w.agent) + '</b> · ' + esc(w.scope || '') + (w.files?.length ? ' (' + w.files.map(esc).join(', ') + ')' : '') + '</p>').join('') + '</details>' : ''}
 ${t.visual?.opinions?.length ? '<details class="assigned"><summary>成员意见（' + t.visual.opinions.length + ' 条）</summary>' + t.visual.opinions.map(o => '<p><b>' + esc(names[o.agent] || o.agent) + '</b> · ' + esc(o.answer || '') + '</p>').join('') + '</details>' : ''}
 ${t.mode === 'parallel' && !t.starter && t.runs.length > 1 ? '<p class="quiet">独立评审 · 共享同一基线</p>' : ''}
 </div>
 ${t.version ? `<div class="block"><h4>相关文件</h4>${act(t.draft ? 'review' : 'version', '查看文件', icon('file') + esc(project.file) + '<span class="spacer"></span>v' + (t.applied || t.version) + icon('right'), 'filecard', t.draft ? t.id : t.version)}
 ${t.checks ? checks(t.checks) : ''}</div>` : auto ? `<div class="block"><h4>变更文件${auto.changes?.length ? ' <span>' + auto.changes.length + ' 个</span>' : ''}</h4>${auto.changes?.length ? auto.changes.map(c => '<div class="autoFileRow"><span class="opTag ' + c.op + '">' + (c.op === 'create' ? '新增' : '修改') + '</span><code title="' + esc(c.path) + '">' + esc(c.path) + '</code></div>').join('') + act('review', '查看整批差异', icon('terminal') + '<span>' + (auto.undone ? '已整批撤回 · 查看差异' : auto.written ? '已整批写回 · 查看差异' : '查看全部差异') + '</span>' + icon('right'), 'filecard', t.id) : '<p class="quiet">测试与复核全部通过后才会生成可审批变更。</p>'}<p class="quiet engFullPath">${esc(t.workspace || '')}</p></div>` : target ? `<div class="block"><h4>目标工程文件</h4>${act(t.draft ? 'review' : 'refHistory', fullTarget, icon('code') + '<span class="filecardName">' + esc(target.name) + '</span><span class="spacer"></span>' + (t.draft ? (t.undone ? '已撤回' : t.written ? '已写回' : '查看差异') : '原文') + icon('right'), 'filecard', t.draft ? t.id : t.id + ':' + t.refs.indexOf(target))}<p class="quiet engFullPath">${esc(fullTarget)}</p></div>` : ''}
 ${t.runs.length && t.mode !== 'external' ? '<div class="block"><h4>成本与耗时</h4>' + (metrics.durationMs != null ? '<div class="property">总耗时<span>' + (metrics.running && t.start ? '<span data-start="' + t.start + '">' + Math.max(0, Math.floor((Date.now() - t.start) / 1000)) + ' 秒</span>' : elapsed(metrics.durationMs)) + '</span></div>' : '') + (metrics.hasTokens ? '<div class="property">总 Token<span>' + metrics.totalTokens.toLocaleString() + ' tokens</span></div>' : '') + t.runs.map(r => '<div class="property">' + names[r.agent] + ' · ' + esc(executionDisplay(t,r.role).role) + '<span>' + (r.input != null && r.output != null ? (r.input + r.output).toLocaleString() + ' tokens' : '未报告') + (r.end && r.start ? ' · ' + elapsed(r.end - r.start) : '') + '</span></div>').join('') + '<p class="quiet">' + (metrics.hasCost ? '可查部分估算 $' + metrics.estimatedUSD.toFixed(5) + ' · 非实扣' : 'CLI 未提供金额') + '。点执行记录查看来源。</p></div>' : ''}
 <div class="row actions">${actions(t)}</div>`
}
function panel() {
  const el = $('#panel')
  const pos = el.querySelector('.content')?.scrollTop || 0
  el.innerHTML = `<div class="tabs">${act('detail', '任务详情', '任务详情', tab === 'detail' ? 'picked' : '')}${examples ? '' : act('openFile', '文件版本', '项目文件', tab === 'file' ? 'picked' : '')}<div class="spacer"></div>${act('hidePanel', '关闭详情', icon('close', 17), 'icon')}</div>
 <div class="content">${tab === 'file' ? filePanel() : details()}</div>`
  el.querySelector('.content').scrollTop = pos
}
// Keyed incremental DOM patching for #feed (F30): leaves unchanged article cards untouched
// so text selection, open <details>, scroll positions, and cached images survive streaming updates.
function patchFeed(html) {
  const feedEl = $('#feed')
  if (!feedEl) return
  const activeEl = document.activeElement
  const insideFeed = Boolean(activeEl && feedEl.contains(activeEl))
  const focusQ = insideFeed && activeEl.classList?.contains('questionInput')
    ? { key: activeEl.dataset.qInput || '', val: activeEl.value, start: activeEl.selectionStart, end: activeEl.selectionEnd, dir: activeEl.selectionDirection || 'none' }
    : null
  if (!tasks().length) {
    feedEl.innerHTML = html
    return
  }
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const nextNodes = Array.from(tpl.content.children)
  const allArticles = nextNodes.length > 0 && nextNodes.every(el => el.tagName === 'ARTICLE' && el.id)
  const curChildren = Array.from(feedEl.children)
  const curAllArticles = curChildren.length > 0 && curChildren.every(el => el.tagName === 'ARTICLE' && el.id)
  if (!allArticles || !curAllArticles) {
    feedEl.innerHTML = html
    hydrateAuthImages(feedEl)
    return
  }
  const curMap = new Map(curChildren.map(el => [el.id, el]))
  const plan = planKeyedPatch(
    curChildren.map(el => ({ id: el.id, sig: el.dataset.sig || '' })),
    nextNodes.map(el => ({ id: el.id, sig: el.dataset.sig || '' }))
  )
  for (const rmId of plan.removedIds) {
    curMap.get(rmId)?.remove()
    curMap.delete(rmId)
  }
  let cursor = feedEl.firstElementChild
  for (const nextEl of nextNodes) {
    const existing = curMap.get(nextEl.id)
    if (existing && existing.dataset.sig === nextEl.dataset.sig) {
      if (existing !== cursor) feedEl.insertBefore(existing, cursor)
      else cursor = existing.nextElementSibling
      continue
    }
    if (existing) {
      // P3-8: When only streaming thinking/activity/metrics changed inside a live card with the same reply sections,
      // patch ONLY those inner text/list nodes in-place so text selection and scroll inside the streaming card survive!
      const curReplies = existing.querySelectorAll('section.reply')
      const nextReplies = nextEl.querySelectorAll('section.reply')
      const canPatchInPlace = curReplies.length > 0 && curReplies.length === nextReplies.length &&
        existing.querySelectorAll('.questionCard').length === nextEl.querySelectorAll('.questionCard').length &&
        !existing.querySelector('.questionCard') &&
        existing.querySelector('.jobactions')?.innerHTML === nextEl.querySelector('.jobactions')?.innerHTML &&
        existing.querySelector('.executionLine')?.innerHTML === nextEl.querySelector('.executionLine')?.innerHTML &&
        existing.querySelector('.jobline')?.innerHTML === nextEl.querySelector('.jobline')?.innerHTML &&
        existing.querySelector('.pluginStrip')?.outerHTML === nextEl.querySelector('.pluginStrip')?.outerHTML &&
        existing.querySelector('.accessStrip')?.outerHTML === nextEl.querySelector('.accessStrip')?.outerHTML &&
        existing.querySelector('.teamEventsFold,.teamEventsCard')?.outerHTML === nextEl.querySelector('.teamEventsFold,.teamEventsCard')?.outerHTML &&
        Array.from(curReplies).every((sec, idx) => {
          const nSec = nextReplies[idx]
          return sec.querySelector('.who')?.innerHTML === nSec.querySelector('.who')?.innerHTML &&
            sec.querySelector('.replytools')?.innerHTML === nSec.querySelector('.replytools')?.innerHTML &&
            sec.querySelector('.turnReceipt')?.innerHTML === nSec.querySelector('.turnReceipt')?.innerHTML &&
            sec.querySelector('.answer')?.innerHTML === nSec.querySelector('.answer')?.innerHTML
        })
      if (canPatchInPlace) {
        existing.dataset.sig = nextEl.dataset.sig
        curReplies.forEach((sec, idx) => {
          const nSec = nextReplies[idx]
          const cBtn = sec.querySelector('.trace > button'), nBtn = nSec.querySelector('.trace > button')
          if (cBtn && nBtn && cBtn.innerHTML !== nBtn.innerHTML) cBtn.innerHTML = nBtn.innerHTML
          const cList = sec.querySelector('.activityList'), nList = nSec.querySelector('.activityList')
          if (cList && nList && cList.innerHTML !== nList.innerHTML) cList.innerHTML = nList.innerHTML
          const cThink = sec.querySelector('.thinkingBody'), nThink = nSec.querySelector('.thinkingBody')
          if (cThink && nThink) {
            const prevText = cThink.textContent || ''
            const nextText = nThink.textContent || ''
            if (prevText !== nextText) {
              // Append delta onto the existing Text node when streaming grows monotonically so active user selections inside .thinkingBody survive.
              if (cThink.childNodes.length === 1 && cThink.firstChild?.nodeType === 3 && nextText.startsWith(prevText)) {
                cThink.firstChild.appendData(nextText.slice(prevText.length))
              } else {
                cThink.textContent = nextText
              }
            }
          } else if (!cThink && nThink) {
            const cTraceBody = sec.querySelector('.traceBody'), nBox = nSec.querySelector('.thinkingBox')
            if (cTraceBody && nBox) cTraceBody.appendChild(nBox.cloneNode(true))
          }
        })
        const cMetrics = existing.querySelector('.taskMetrics'), nMetrics = nextEl.querySelector('.taskMetrics')
        if (cMetrics && nMetrics && cMetrics.innerHTML !== nMetrics.innerHTML) cMetrics.innerHTML = nMetrics.innerHTML
        cursor = existing.nextElementSibling
        continue
      }
      const openDetails = Array.from(existing.querySelectorAll('details')).map(d => d.open)
      const newDetails = Array.from(nextEl.querySelectorAll('details'))
      for (let i = 0; i < Math.min(openDetails.length, newDetails.length); i++) {
        if (openDetails[i]) newDetails[i].open = true
      }
      existing.replaceWith(nextEl)
      curMap.set(nextEl.id, nextEl)
      cursor = nextEl.nextElementSibling
      if (focusQ?.key) {
        const restored = nextEl.querySelector('.questionInput[data-q-input="' + CSS.escape(focusQ.key) + '"]')
        if (restored && !restored.disabled) {
          if (restored.value !== focusQ.val) restored.value = focusQ.val
          restored.focus({ preventScroll: true })
          try { restored.setSelectionRange(focusQ.start, focusQ.end, focusQ.dir) } catch { }
        }
      }
    } else {
      feedEl.insertBefore(nextEl, cursor)
      curMap.set(nextEl.id, nextEl)
    }
  }
  hydrateAuthImages(feedEl)
}
function draw(scroll = false) {
  document.body.classList.toggle('vibeMode', isVibe())
  const box = $('#thread'), pos = box.scrollTop
  const end = pos + box.clientHeight > box.scrollHeight - 100
  const typingQuestion = Boolean(document.activeElement?.classList?.contains('questionInput'))
  navigation(); panel(); tools(); route(); renderVisualDock()
  patchFeed(tasks().length ? tasks().map(timeline).join('') : empty())
  const waitingQuestion = tasks().find(t => t.status === 'question' && normalizeTaskQuestion(t.question))
  const waiting = tasks().find(t => t.status === 'approval')
  const diagSummary = state.diagnosticsSummary
  const diagBanner = diagSummary?.status === 'needs_attention' && !diagDismissed && localStorage.getItem('agenthub.diagSeen.' + APP_VERSION) !== '1'
    ? `<div class="noticeBanner warn diagBanner">${icon('shield', 15)}<span>首次使用依赖诊断：检测到 ${diagSummary.missingCount} 项核心依赖待配置（当前已识别 ${diagSummary.agentCount} 位 AI 成员）。</span>${act('showDiagnostics', '打开依赖诊断', '查看诊断', 'textbtn')}${act('dismissDiagBanner', '稍后提醒', '稍后', 'textbtn')}</div>` : ''
  const runArt = projectArtifactJobs().find(j => j.status === 'running')
  const failArt = !runArt ? projectArtifactJobs().find(j => (j.status === 'failed' || j.status === 'cancelled') && !dismissedArtifactJobs.has(j.jobId)) : null
  const artBanner = runArt
    ? `<div class="noticeBanner artifactBanner">${icon('play', 14)}<span>正在执行插件「${esc(artifactKindMeta(runArt.kind).label)}」· ${esc(names[runArt.agent] || runArt.agent)} · <span data-start="${runArt.startedAt}">${Math.max(0, Math.floor((Date.now() - runArt.startedAt) / 1000))} 秒</span></span>${act('openPluginExec', '查看执行进度', '查看进度', 'textbtn')}${act('cancelArtifactJob', '取消本次插件执行', '取消', 'textbtn danger', runArt.jobId)}</div>`
    : failArt
      ? `<div class="noticeBanner warn artifactBanner">${icon('warn', 14)}<span>插件「${esc(artifactKindMeta(failArt.kind).shortLabel)}」${failArt.status === 'cancelled' ? '已取消' : '执行未完成'}：${esc(failArt.error || '可恢复参数后重试')}</span>${act('recoverArtifactJob', '恢复参数并重试', '恢复重试', 'textbtn', failArt.jobId)}${act('dismissArtJob', '忽略提示', '关闭', 'textbtn', failArt.jobId)}</div>` : ''
  const prev = project.preview?.status === 'building'
    ? `<div class="previewBanner building">${icon('clock', 15)}<span>正在临时副本构建工作区，构建完成后将启动本地 ${project.preview.target === 'vue' ? 'Vue' : 'React'} 预览（不改动原工程）…</span>${act('stopPreview', '取消构建并停止预览', '停止预览', 'textbtn danger')}</div>`
    : project.preview?.status === 'running'
      ? `<div class="previewBanner">${icon('laptop', 15)}<span>本地 ${project.preview.target === 'vue' ? 'Vue' : 'React'} 预览运行中：<code>${esc(project.preview.url)}</code>${project.preview.taskId ? '（含候选改动）' : ''}${project.preview.built ? ' · 已完成副本构建' : ''}</span>${act('showWorkspaceTools', '查看预览回执', '查看详情', 'textbtn')}${act('stopPreview', '停止本地预览', '停止预览', 'textbtn danger')}</div>` : ''
  const qHint = waitingQuestion ? (() => {
    const q = normalizeTaskQuestion(waitingQuestion.question)
    const who = names[q.agent] || q.agent || '成员'
    const shortQ = q.prompt.length > 38 ? q.prompt.slice(0, 38) + '…' : q.prompt
    return act('focusQuestion', '去回答 ' + who + ' 的提问', icon('question') + '<span>' + esc(who) + ' 等你回答：' + esc(shortQ) + '</span> <strong>去回答 →</strong>', 'hint questionHint', waitingQuestion.id)
  })() : ''
  const approvalHint = waiting?.sandboxEdit
    ? act('review','审阅工作区副本改动',icon('inbox') + esc(nativeNames[waiting.lead]) + ' 的副本有 ' + (waiting.sandboxEdit.changes?.length || 0) + ' 项改动，等待确认 <strong>查看差异 →</strong>','hint',waiting.id)
    : waiting ? act('review', waiting.mode === 'visual' ? '有一项点选预览改动待你批准整批写回' : waiting.mode === 'autonomous' ? '有一项自主开发改动待你批准整批写回' : waiting.engineering ? '有一项工程改动待你批准写回' : '有一项草稿待你确认', icon('inbox') + (waiting.mode === 'visual' ? '有一项点选预览改动（' + (waiting.autonomous?.changes?.length || 0) + ' 个文件）待批准整批写回' : waiting.mode === 'autonomous' ? '有一项自主开发改动（' + (waiting.autonomous?.changes?.length || 0) + ' 个文件）待批准整批写回' : waiting.engineering ? '有一项工程改动（' + esc(engTarget(waiting)?.name || '文件') + '）待批准写回' : '有一份文件草稿待确认') + ' <strong>立即审阅 →</strong>', 'hint', waiting.id) : ''
  const persistBanner = state.persistence?.degraded
    ? `<div class="noticeBanner warn persistWarn">${icon('warn', 15)}<span>数据保存异常：${esc(state.persistence.lastError || '数据库写入暂时受阻')}，已暂停新建任务，请检查磁盘或关闭外部数据库占用。</span></div>` : ''
  $('#actionHint').innerHTML = persistBanner + diagBanner + artBanner + prev + qHint + approvalHint
  window.bindVctConversation?.(vctBinding())
  if (typeof window.renderVctEmbed === 'function') window.renderVctEmbed(project)
  box.scrollTop = (!typingQuestion && !continuity.searching && (end || scroll)) ? box.scrollHeight : pos
  continuity.sync()
}
function showLog(r) {
  const owner = project.tasks.find(t=>t.runs?.some(run=>run.id===r.id))
  const pos = dialog.open ? dialog.scrollTop : 0
  const trNote = r.translation ? [
    r.translation.inputChecked ? '输入零中文校验通过' : '输出本地化',
    r.translation.translator ? (names[r.translation.translator] || r.translation.translator) + (r.translation.model ? ' (' + r.translation.model + ')' : '') : (r.translation.model || ''),
    Number.isFinite(r.translation.calls) ? '调用 ' + r.translation.calls + ' 次' : '',
    r.translation.placeholders ? '占位符保护 ' + r.translation.placeholders + ' 项' : '',
    r.translation.status === 'failed' ? '（输出翻译未完成）' : ''
  ].filter(Boolean).join(' · ') : null
  modal('执行记录', `<div data-run-log="${r.id}" class="person">${avatar(r.agent)}${names[r.agent]} · ${esc(executionDisplay(owner,r.role).role)} ${badge(r)}</div>
  ${trace(r, true)}
  <dl>${Object.entries({ '原生会话': r.session, '运行编号': r.id, '执行来源': r.provider, '指定模型': r.requestedModel, '成员回报模型': r.modelReported ? r.model : null, '模型 / 入口': r.modelReported ? null : r.model, '后台静默翻译': trNote, '开始时间': new Date(r.start).toLocaleString(), '结束时间': r.end && new Date(r.end).toLocaleString(), '输入 / 输出': r.input != null ? r.input + ' / ' + r.output + ' tokens' : null, '缓存读取': r.cache != null ? r.cache + ' tokens' : null, '费用来源': charge(r), '输入摘要 SHA-256': r.promptHash }).map(([k, v]) => v ? '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>' : '').join('')}</dl><pre>${esc(r.answer || r.error || r.late || statuses[r.status])}</pre>`)
  dialog.scrollTop = pos
}
function showTeam() {
  const pos = dialog.scrollTop
  modal('工程协作 · ' + state.team.title, '<div id="teamRuns"><p class="quiet">本机工程任务 · 以下记录来自各成员的实际运行，脚本交付与页面验收分开记录。</p>' + state.team.runs.filter(r => members.includes(r.agent)).map(r =>
    '<section class="block"><div class="row">' + avatar(r.agent) + '<strong>' + names[r.agent] + '</strong>' + esc(r.role) + badge({ status: Object.hasOwn(statuses, r.status) ? r.status : 'failed' }) + '</div><p class="quiet">' + esc(r.model || '等待运行回执') + (r.end && r.start ? ' · ' + elapsed(r.end - r.start) : '') + '</p><div class="answer">' + rich(r.summary || '') + '</div></section>').join('') + '</div>')
  dialog.scrollTop = pos
}
function modal(title, body, buttons = '', wide = false, kind = '') {
  activeModalKind = kind
  dialog.classList.toggle('wide', wide)
  dialog.innerHTML = `<div class="dialogTitle"><h2>${esc(title)}</h2>${act('close', '关闭', icon('close', 20), 'icon')}</div>
 <div class="dialogBody">${body}</div>${buttons ? '<footer>' + buttons + '</footer>' : ''}`
  hydrateAuthImages(dialog)
  if (!dialog.open) dialog.showModal()
}
function renderDiff(before, after) {
  if (before === null) {
    const lines = after.split('\n')
    const rows = lines.map((l, i) => `<div class="dline add"><span class="dno"></span><span class="dno">${i + 1}</span><span class="dsig">+</span><code>${esc(l)}</code></div>`).join('')
    return `<div class="diffHead"><span>新建文件内容</span><span class="diffStat"><b class="add">+${lines.length}</b></span></div><div class="diffView">${rows}</div>`
  }
  if (before === after) return '<p class="quiet">没有文本变化。</p>'
  const ops = diffLines(before, after)
  let added = 0, removed = 0
  const ctx = 3, keep = new Uint8Array(ops.length)
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].type === 'add') added++
    else if (ops[k].type === 'del') removed++
    if (ops[k].type !== 'same') {
      for (let u = Math.max(0, k - ctx); u <= Math.min(ops.length - 1, k + ctx); u++)keep[u] = 1
    }
  }
  const row = o => `<div class="dline ${o.type}"><span class="dno">${o.oldNo ?? ''}</span><span class="dno">${o.newNo ?? ''}</span><span class="dsig">${o.type === 'add' ? '+' : o.type === 'del' ? '-' : ' '}</span><code>${esc(o.text)}</code></div>`
  const parts = []
  for (let k = 0; k < ops.length;) {
    if (keep[k]) { parts.push(row(ops[k++])); continue }
    let end = k
    while (end < ops.length && !keep[end]) end++
    if (end - k <= 2) { for (let u = k; u < end; u++)parts.push(row(ops[u])) }
    else parts.push(`<details class="diffFold"><summary>展开未改动的 ${end - k} 行</summary>${ops.slice(k, end).map(row).join('')}</details>`)
    k = end
  }
  return `<div class="diffHead"><span>行级差异</span><span class="diffStat"><b class="add">+${added}</b><b class="del">-${removed}</b></span></div><div class="diffView">${parts.join('')}</div>`
}
function showWorkspace() {
  const linked = Boolean(project.workspace)
  const kindTag = linked ? (project.workspaceIsGit ? 'Git 仓库' : '普通文件夹') : ''
  modal('绑定本机工作区',
    `<p class="quiet">像 Codex 一样为当前项目绑定一个本机文件夹（支持<strong>普通文件夹</strong>或 <strong>Git 仓库</strong>）。除 Claude Code 保持零中文无盘隔离外，Codex / Cursor / Antigravity 均可在沙盒副本内读写该工作区，经 Diff 审批后才会写回原目录并支持一键撤销。</p>
  ${linked ? '<div class="engPath currentWs">当前工作区（' + esc(kindTag) + '）：' + esc(project.workspace) + '</div>' : ''}
  <div class="row" style="gap:8px;align-items:flex-end"><label style="flex:1">本机工作区目录（绝对路径）<input id="workspaceDir" type="text" value="${esc(project.workspace || '')}" placeholder="/Users/你的名字/项目目录" autocomplete="off" spellcheck="false"></label>${act('pickWorkspaceFolder', '打开系统目录选择器', '选择文件夹…', 'minor')}</div>
  <p class="quiet">禁止绑定主目录、桌面/文稿/下载根目录本身、隐藏配置目录或 AgentHub 数据目录；可绑定其下的具体项目子文件夹。留空并保存可解除绑定。</p>
  <p class="problem" id="workspaceErr" hidden></p>`,
    (linked ? act('unlinkWorkspace', '解除关联', '解除绑定', 'minor danger') : act('close', '取消', '取消', 'minor')) +
    act('saveWorkspaceGo', linked ? '工程改动' : '保存并改单文件', linked ? '工程改动' : '保存并改单文件', 'minor') +
    act('saveWorkspaceAuto', linked ? '自主开发' : '保存并自主开发', linked ? '自主开发' : '保存并自主开发', 'minor') +
    act('saveWorkspace', linked ? '保存目录' : '保存绑定', linked ? '保存目录' : '保存绑定', 'primary'))
  const field = $('#workspaceDir')
  if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length) }
}
function showAutoTests(forSubmit = false) {
  const sel = selectedAutoTests(), wi = sel.wi, isPnpm = sel.runner === 'pnpm-vitest'
  const pd = sel.parallelDev, pc = sel.pageCheck, ego = sel.ego
  const switcher = sel.hasPnpm && sel.available.length
    ? `<div class="runnerTabs">${act('pickAutoRunner', 'Vitest / pnpm 受信任工程', 'Vitest / pnpm（受信任工程）', isPnpm ? 'picked' : '', 'pnpm-vitest')}${act('pickAutoRunner', 'Node 隔离单测', 'node --test（受限权限）', !isPnpm ? 'picked' : '', 'node-test')}</div>` : ''
  let body = ''
  if (isPnpm) {
    body = `<p class="quiet"><strong>受信任本机工程模式</strong>：将在临时工程副本中执行已安装的本机 Vitest / pnpm 工具（复用已有 <code>node_modules</code> 并把工作区包链接指向副本，不会自动安装依赖，也不会直接写入原工程）。此模式权限高于 Node <code>--permission</code> 受限模式，请仅在受信任工程中确认。</p>
   <div class="engPath currentWs">${esc(project.workspace || '')}</div>
   ${wi?.vitestReady ? `<div class="autoTestList">
    <p class="quiet">执行顺序：工作区 Build（如勾选）→ Typecheck（如勾选）→ <code>vitest run</code>（${wi.vitestFiles.length} 个测试文件）→ Ego 自动页面验收（如勾选）→ 复核。</p>
    <label class="checkbox"><input type="checkbox" id="optBuild" ${sel.checks.build ? 'checked' : ''} ${wi.buildReady ? '' : 'disabled'}>先运行工作区构建 <code>${esc(wi.scripts.build || '未配置')}</code>${wi.buildReady ? '' : ' <small>（缺少 pnpm 或依赖）</small>'}</label>
    <label class="checkbox"><input type="checkbox" id="optTypecheck" ${sel.checks.typecheck ? 'checked' : ''} ${wi.typecheckReady ? '' : 'disabled'}>运行类型检查 <code>${esc(wi.scripts.typecheck || '未配置')}</code>${wi.typecheckReady ? '' : ' <small>（缺少 pnpm 或依赖）</small>'}</label>
   </div>`: `<p class="problem">${esc(wi?.issues?.[0] || '缺少已安装的 Vitest 或 node_modules，请先在终端运行 pnpm install。')}</p>`}`
  } else {
    body = `<p class="quiet">将在隔离副本中以 Node 受限权限模式执行固定命令 <code>node --test --permission --test-isolation=none</code>（不经 shell，仅授予副本读取与独立临时目录写入，未授予子进程和网络权限）。基准测试文件受校验保护，不会作为改动目标写回。</p>
   <div class="engPath currentWs">${esc(project.workspace || '')}</div>
   ${sel.available.length ? `<div class="autoTestList">${sel.available.map(f => `<label class="checkbox"><input type="checkbox" name="autoTestFile" value="${esc(f)}" ${sel.files.includes(f) ? 'checked' : ''}><code>${esc(f)}</code></label>`).join('')}</div>` : '<p class="problem">未在已关联工程中发现可用测试文件（test/*.[cm]js 或 *.test.[cm]js）。</p>'}`
  }
  const workerOpts = cur => members.map(m => `<option value="${m}"${m === cur ? ' selected' : ''}>${names[m]}${m === 'claude' && !isCouncilMember(m) ? '（仅执行）' : ''}</option>`).join('')
  const reviewerOpts = cur => COUNCIL_MEMBERS.map(m => `<option value="${m}"${m === cur ? ' selected' : ''}>${names[m]}</option>`).join('')
  const safeReviewPeer = pickPeerAgent(pd.workers[0].agent, pd.peer || peer, state?.available, [pd.workers[1].agent])
  const parallelSection = `<div class="autoOptCard">
  <label class="checkbox"><input type="checkbox" id="optParallelDev" ${pd.enabled ? 'checked' : ''}><strong>并行双人开发（2 位独立 CLI 同时改不同文件 + 第 3 人独立复核）</strong></label>
  <div id="parallelDevBox"${pd.enabled ? '' : ' hidden'}>
   <p class="quiet">合并前自动检查文件越界与冲突，返工自动共享上轮真实成果并允许未出错的一方沿用已通过改动，无需人工接力。</p>
   <div class="parallelGrid">
    <div class="parallelWorker">
     <label>开发成员 1 <select id="pw0Agent">${workerOpts(pd.workers[0].agent)}</select></label>
     <label>任务分工 1 <input id="pw0Scope" type="text" maxlength="500" value="${esc(pd.workers[0].scope || '')}" placeholder="例如：更新调优面板按钮与交互"></label>
     <label>归属文件（逗号分隔，可选）<input id="pw0Files" type="text" value="${esc((pd.workers[0].files || []).join(', '))}" placeholder="packages/overlay/src/index.ts"></label>
    </div>
    <div class="parallelWorker">
     <label>开发成员 2 <select id="pw1Agent">${workerOpts(pd.workers[1].agent)}</select></label>
     <label>任务分工 2 <input id="pw1Scope" type="text" maxlength="500" value="${esc(pd.workers[1].scope || '')}" placeholder="例如：实现字号步长工具模块"></label>
     <label>归属文件（逗号分隔，可选）<input id="pw1Files" type="text" value="${esc((pd.workers[1].files || []).join(', '))}" placeholder="packages/overlay/src/quickSize.ts"></label>
    </div>
   </div>
   <label>独立第 3 人复核 <select id="pwPeer">${reviewerOpts(safeReviewPeer)}</select></label>
  </div>
 </div>`
  const pageSection = isPnpm && wi?.vitestReady ? `<div class="autoOptCard">
  <label class="checkbox"><input type="checkbox" id="optPageCheck" ${pc.enabled ? 'checked' : ''} ${ego.ready && wi.previewReady ? '' : 'disabled'}><strong>Ego 自动页面验收（构建候选预览、仅访问 127.0.0.1、真截图并自动清理）</strong></label>
  ${!ego.ready ? `<p class="quiet errText">${esc(ego.reason)}</p>` : !wi.previewReady ? '<p class="quiet">当前工程缺少可用的 React/Vue 预览脚本或 pnpm。</p>' : ''}
  <div id="pageCheckBox"${pc.enabled && ego.ready && wi.previewReady ? '' : ' hidden'}>
   <div class="pageCheckRow">
    <label>验收预设 <select id="optPagePreset">
     <option value="vct-quick-size"${pc.preset === 'vct-quick-size' ? ' selected' : ''}>VCT 点选调优与字号步长交互验收</option>
     <option value="basic"${pc.preset === 'basic' ? ' selected' : ''}>标准本地页面加载与非空验收</option>
    </select></label>
    <label>预期单步步长 (px) <select id="optPageStep">${[1, 2, 3, 4, 5].map(n => `<option value="${n}"${pc.expectedStep === n ? ' selected' : ''}>${n} px${n === 2 ? '（默认）' : ''}</option>`).join('')}</select></label>
   </div>
   <div class="row">${(wi.previews || []).map(t => `<label class="checkbox"><input type="checkbox" name="optPageTarget" value="${t}" ${pc.targets.includes(t) ? 'checked' : ''}>验收 ${t === 'vue' ? 'Vue' : 'React'} 预览</label>`).join('')}</div>
  </div>
 </div>`: ''
  const canConfirm = isPnpm ? Boolean(wi?.vitestReady) : sel.available.length > 0
  modal(forSubmit ? '确认启动自主开发与本地验证' : '配置自主开发并行与验证方式',
    switcher + body + parallelSection + pageSection + '<p class="problem" id="autoTestErr" hidden></p>',
    act('close', '取消', '取消', 'minor') + (canConfirm ? (forSubmit ? act('confirmAutoSend', '确认并开始自主开发', '确认并开始自主开发', 'primary', forSubmit ? '1' : '') : act('saveAutoTests', '保存配置', '保存配置', 'primary')) : ''), true)
}
function showPlugins() {
  const ps = project.pluginStatus || { enabled: true, availableSkills: [], installedDetails: [], tools: [] }
  const details = Array.isArray(ps.installedDetails) && ps.installedDetails.length
    ? ps.installedDetails
    : (ps.availableSkills || []).map(name => ({ name, label: name, category: 'frontend', categoryLabel: '前端与界面' }))
  const cats = Array.isArray(ps.categories) && ps.categories.length
    ? ps.categories
    : pluginCategoryOrder.map(c => ({ id: c.id, label: c.label, count: details.filter(x => x.category === c.id).length }))
  const grouped = cats.map(c => {
    const items = details.filter(x => (x.category || 'frontend') === c.id)
    if (!items.length) return ''
    return `<div class="pluginGroupHead"><span>${esc(c.label)}（${items.length}）</span>${['ppt', 'product', 'video', 'modeling'].includes(c.id) ? '<span class="pluginReadTag">只读指南</span>' : ''}</div><div class="pluginChips">${items.map(s => '<span class="chip" title="' + esc(s.label) + '"><span class="chipName">/ ' + esc(s.name) + '</span></span>').join('')}</div>`
  }).join('')
  const prefs = ps.rolePreferences || defaultRoleFocus
  const compare = Array.isArray(ps.imageComparison) && ps.imageComparison.length ? ps.imageComparison : defaultImageComparison
  modal('插件执行与工作台能力',
    `<div class="pluginExecBanner">
   <div><strong>执行插件生成成果</strong><small>选择成果类型（PPT / 产品 / 策划 / 视频 / 3D 模型 / 图片）、成员与主题，支持进度追踪、随时取消与失败恢复，产物自动归档至「成果中心」。</small></div>
   <div class="row">${act('openPluginExec', '打开执行插件面板', icon('play', 14) + '执行插件', 'primary')}${act('openArtifacts', '打开成果中心', icon('package', 14) + '成果中心', 'minor')}</div>
  </div>
  <div class="pluginQuickKinds">${ARTIFACT_KINDS.map(k => act('openPluginExecKind', '执行 ' + k.label + ' 插件', esc(k.shortLabel), 'minor', k.id)).join('')}</div>
  <p class="quiet">下方为对话只读指南插件（<code>~/.codex/skills/codex-*/SKILL.md</code>），仅作方法论与工作标准参考，绝不自动发起付费生成或外发。</p>
  <label class="checkbox"><input type="checkbox" id="autoPluginsToggle" ${ps.enabled ? 'checked' : ''}><strong>当前项目默认启用自动指南插件</strong></label>
  <h4>已识别的本机分类白名单技能（${ps.availableSkills.length}）</h4>
  ${grouped || '<p class="quiet">当前本机未发现白名单内的私有技能目录。</p>'}
  <h4>推荐项目分工方向 ${act('roster', '打开项目分工设置', '去分工设置', 'textbtn')}</h4>
  <div class="compareBox">
   ${members.map(a => `<div class="compareItem"><div class="compareItemHead">${avatar(a)}<strong>${esc(names[a])}</strong><small>${esc(source[a])}</small>${a === 'claude' && !isCouncilMember(a) ? '<span class="roleHintTag">仅执行</span>' : ''}</div><div>${esc(a === 'claude' ? defaultRoleFocus.claude : (prefs[a] || ''))}</div></div>`).join('')}
  </div>
  <h4>生图方案对照（Nano Banana 3 与 GPT 2.6）</h4>
  <div class="compareBox">
   ${compare.map(c => `<div class="compareItem"><div class="compareItemHead"><strong>${esc(c.label)}</strong><span class="tag ${c.codexCli ? 'queued' : 'failed'}">${c.codexCli ? '仅手动 Codex CLI' : '未接入 · 仅可对比方案'}</span></div><small>${esc(c.note)}</small></div>`).join('')}
  </div>
  <h4>工作台内置检查与外部能力状态</h4>
  <div class="toolStatusList">${ps.tools.map(x => `<div class="toolStatusRow"><span class="tag ${x.status === 'ready' ? 'done' : x.status === 'missing' ? 'failed' : 'queued'}">${esc(pluginStateLabel[x.status] || x.status)}</span><div><strong>${esc(x.label)}</strong><small>${esc(x.detail)}</small></div></div>`).join('')}</div>`,
    act('openPluginExec', '执行插件', icon('play', 14) + '执行插件', 'primary') + act('close', '关闭', '完成', 'minor'), true)
}
function showWorkspaceTools() {
  if (examples) return project.id === examples.vct ? samplePreview() : toast('请先打开网页微调示例。')
  const wi = project.workspaceInfo
  if (!project.workspace || !wi) return showWorkspace()
  const prev = project.preview
  modal('工程检查与本地预览',
    `<p class="quiet">所有检查与预览均在临时工程副本中运行（复用已安装依赖，不自动安装，不直接改动原工程）。本地预览仅监听 <code>127.0.0.1</code>，支持随时停止，并在超时或退出工作台时自动清理。</p>
  <div class="engPath currentWs">${esc(project.workspace)}</div>
  ${wi.issues?.length ? '<div class="problem">' + esc(wi.issues.join('\n')) + '</div>' : ''}
  <h4>受信任工程检查（点击即确认在临时副本运行）</h4>
  <div class="row"><button type="button" class="minor" data-action="runWsCheck" data-id="typecheck"${wsCheckBusy || !wi.typecheckReady ? ' disabled' : ''}>${icon('terminal', 14)}运行 Typecheck</button><button type="button" class="minor" data-action="runWsCheck" data-id="build"${wsCheckBusy || !wi.buildReady ? ' disabled' : ''}>${icon('layers', 14)}运行工作区 Build</button></div>
  ${wsCheckBusy ? '<p class="quiet">正在临时副本中执行检查，请稍候…</p>' : ''}
  ${lastWsCheck ? `<div class="autoTest ${lastWsCheck.ok ? 'ok' : 'fail'}" style="margin-left:0"><div class="autoTestHead">${icon(lastWsCheck.ok ? 'check' : 'close', 14)}<strong>${esc(lastWsCheck.summary)}</strong><span>${elapsed(lastWsCheck.durationMs || 0)}</span></div>${lastWsCheck.output ? '<details class="autoLog" open><summary>查看检查输出</summary><pre>' + esc(lastWsCheck.output) + '</pre></details>' : ''}</div>` : ''}
  <h4>本地开发预览（仅监听 127.0.0.1）</h4>
  <p class="quiet">点击启动预览即确认：工作台会先在临时副本执行工作区构建（<code>pnpm build</code>），构建成功后才启动仅监听 <code>127.0.0.1</code> 的开发服务，不会覆盖原工程，可随时停止。</p>
  ${prev?.status === 'building' ? `<div class="engBar">${icon('clock', 14)}<span>正在临时副本执行工作区构建，随后启动 ${prev.target === 'vue' ? 'Vue' : 'React'} 本地预览…</span>${act('stopPreview', '停止构建与预览', '停止预览', 'minor danger')}</div>`
      : prev?.status === 'running' ? `<div class="engBar ready">${icon('laptop', 14)}<span>${prev.target === 'vue' ? 'Vue' : 'React'} 预览运行中：<code>${esc(prev.url)}</code>${prev.taskId ? '（含候选改动）' : ''}${prev.built ? ' · 副本已构建' : ''}</span>${act('stopPreview', '停止预览', '停止预览', 'minor danger')}</div>${prev.log ? '<details class="autoLog"><summary>查看预览日志</summary><pre>' + esc(prev.log) + '</pre></details>' : ''}`
        : prev?.error ? `<div class="problem">${esc(prev.error)}</div>${prev.log ? '<details class="autoLog" open><summary>查看失败日志</summary><pre>' + esc(prev.log) + '</pre></details>' : ''}` : '<p class="quiet">当前没有运行中的本地预览。</p>'}
  <div class="row">${wi.previews.includes('react') ? '<button type="button" class="minor" data-action="startPreview" data-id="react"' + (wi.previewReady && prev?.status !== 'building' ? '' : ' disabled') + '>' + icon('laptop', 14) + '构建并启动 React 预览</button>' : ''}${wi.previews.includes('vue') ? '<button type="button" class="minor" data-action="startPreview" data-id="vue"' + (wi.previewReady && prev?.status !== 'building' ? '' : ' disabled') + '>' + icon('laptop', 14) + '构建并启动 Vue 预览</button>' : ''}</div>`,
    act('close', '关闭', '关闭', 'minor'), true)
}
function clearProjectFileRefs() {
  for (const [key, items] of references.entries()) {
    if (key.startsWith(project.id + ':')) references.set(key, items.filter(v => v.kind !== 'file'))
  }
}
function review(t) {
  // Never mistake a blocking user question for file/code approval.
  if (t?.status === 'question') { go(t); focusQuestionCard(t.id); return }
  if (isAutoLike(t)) {
    const a = t.autonomous
    const hasFinal = Boolean(a?.changes?.length)
    const changes = hasFinal ? a.changes : (a?.lastCandidate?.changes || [])
    if (!changes.length) return toast('该任务暂无可审阅的变更')
    const peerReview = t.runs.findLast(r => r.role === '复核' && r.status === 'done')
    const modCount = changes.filter(c => c.op === 'modify').length, newCount = changes.filter(c => c.op === 'create').length
    const footerNote = !hasFinal ? '这是失败轮保留的候选改动，仅用于核对或点击「基于保留候选返工」继续修复，不可直接写回原工程。' :
      a.undone ? '已于 ' + new Date(a.undone).toLocaleString() + ' 整批撤回，修改文件已恢复且新建文件已移除。' :
        a.written ? '已于 ' + new Date(a.written).toLocaleString() + ' 整批写回工程。若所有文件均未被外部修改，可整批撤回。' :
          t.status === 'approval' ? '点击「确认整批写回工程」前会先核对工程绑定、基准测试与所有目标文件未发生变化；如写回途中发生异常会尝试逆序回滚已改动文件。请确认以上差异后再执行。' :
            t.status === 'rejected' ? '已拒绝此批变更，原工程文件未被修改。' : '此批变更未写回原工程文件。'
    const buttons = hasFinal && t.status === 'approval'
      ? act('reject', '拒绝', '拒绝', 'minor danger', t.id) + act('revise', '返工', '返工', 'minor', t.id) + act('approve', '确认整批写回工程', '确认整批写回工程', 'primary', t.id)
      : hasFinal && t.status === 'done' && a.written && !a.undone
        ? branchActions(t) + act('confirmUndo', '撤回整批写回', '撤回整批写回', 'minor danger', t.id) + act('close', '关闭窗口', '关闭', 'minor')
        : !hasFinal ? act('revise', '基于保留候选返工', '基于保留候选返工', 'primary', t.id) + act('close', '关闭窗口', '关闭', 'minor')
          : act('close', '关闭窗口', '完成', 'minor')
    const previewBtns = hasFinal && project.workspaceInfo?.previewReady && t.status === 'approval'
      ? `<div class="row" style="margin-top:8px">${project.workspaceInfo.previews.includes('react') ? act('startPreview', '先在副本构建工作区并本地预览 React 改动', icon('laptop', 14) + '构建并预览 React 改动', 'minor', 'react:' + t.id) : ''}${project.workspaceInfo.previews.includes('vue') ? act('startPreview', '先在副本构建工作区并本地预览 Vue 改动', icon('laptop', 14) + '构建并预览 Vue 改动', 'minor', 'vue:' + t.id) : ''}</div><p class="quiet">预览会先在候选临时副本执行工作区 build，再启动仅监听 <code>127.0.0.1</code> 的服务，不会改动原工程。</p>` : ''
    const parFact = a.parallelDev?.enabled ? `<div class="engFact"><span>并行分工</span><div>${a.parallelDev.workers.map(w => '<strong>' + names[w.agent] + '</strong>' + (w.files?.length ? ' (' + esc(w.files.join(', ')) + ')' : '')).join(' + ')} → ${names[t.peer]} 复核</div></div>` : ''
    const diffHtml = changes.map(c => `<section class="fileDiffBlock"><div class="fileDiffHead"><span class="opTag ${c.op}">${c.op === 'create' ? '新增文件' : '修改文件'}</span><code>${esc(c.path)}</code></div>${renderDiff(c.before, c.after)}</section>`).join('')
    modal(!hasFinal ? '查看失败轮保留候选' : t.status === 'approval' ? (t.mode === 'visual' ? '审阅并确认写回点选改动' : '审阅并确认整批写回工程') : (t.mode === 'visual' ? '查看点选预览变更' : '查看自主开发变更'),
      `<div class="engMeta"><div class="filename">${icon(t.mode === 'visual' ? 'target' : 'terminal', 16)}<strong>${esc(repoName(t.workspace))} · 共 ${changes.length} 个文件（修改 ${modCount} · 新增 ${newCount}）</strong>${badge(t)}</div><div class="engPath">${esc(t.workspace || '')}</div></div>
   ${t.visual ? renderVisualSummary(t, isVibe()) : ''}
   <div class="engSummary">
    ${parFact}
    <div class="engFact"><span>验证结果</span><div><strong>${esc(a.pageVerification?.summary || a.lastTest?.summary || '未记录')}</strong>${a.lastTest?.output ? `<details class="autoLog"><summary>查看验证输出</summary><pre>${esc(a.lastTest.output)}</pre></details>` : ''}</div></div>
    <div class="engFact"><span>自动修订</span><strong>${a.revisions || 0} / ${a.maxRevisions ?? 2} 次 · 探索 ${a.explored?.length || 0} 个文件</strong></div>
    ${peerReview ? `<div class="engFact"><span>复核结果</span><div class="engReview">${avatar(peerReview.agent)}<div><strong>${names[peerReview.agent]} ${hasFinal ? '复核通过' : '复核意见'}</strong><p>${esc(peerReview.answer)}</p></div></div></div>` : ''}
   </div>
   ${a.pageVerification ? renderPageEvidence(t, a.pageVerification) : ''}
   ${renderSharedLedger(t)}
   ${previewBtns}
   ${isVibe() ? `<details class="techFold"><summary>展开全部 ${changes.length} 个文件的代码差异</summary>${diffHtml}</details>` : diffHtml}
   <p class="quiet">${esc(footerNote)}</p>`,
      buttons, true)
    return
  }
  if (t.engineering) {
    const file = engTarget(t)
    if (!file) return toast('找不到该工程任务的目标文件快照')
    const fullPath = engPath(t, true)
    const peerReview = t.runs.findLast(r => r.role === '复核' && r.status === 'done')
    const footerNote = t.undone ? '已于 ' + new Date(t.undone).toLocaleString() + ' 撤回写回，原文件已恢复为修改前内容。' :
      t.written ? '已于 ' + new Date(t.written).toLocaleString() + ' 写回上述工程文件。若该文件之后未被外部修改，可撤回至修改前内容。' :
        t.status === 'approval' ? '点击「确认写回工程」才会直接写入上述本机文件；若原文件已变化，服务端将拒绝覆盖。此操作不会修改工作台项目文档。' :
          t.status === 'rejected' ? '已拒绝此变更，原工程文件未被修改。' : '此变更未写回原工程文件。'
    const buttons = t.status === 'approval'
      ? act('reject', '拒绝', '拒绝', 'minor danger', t.id) + act('revise', '返工', '返工', 'minor', t.id) + act('approve', '确认写回工程', '确认写回工程', 'primary', t.id)
      : t.status === 'done' && t.written && !t.undone
        ? branchActions(t) + act('confirmUndo', '撤回写回', '撤回写回', 'minor danger', t.id) + act('close', '关闭窗口', '关闭', 'minor')
        : act('close', '关闭窗口', '完成', 'minor')
    modal(t.status === 'approval' ? '审阅并确认写回工程' : '查看工程改动',
      `<div class="engMeta"><div class="filename">${icon('code', 16)}<strong>${esc(file.name)}</strong>${badge(t)}</div><div class="engPath">${esc(fullPath)}</div></div>
   <div class="engSummary">
    <div class="engFact"><span>自动检查</span><strong>${esc(t.validation || '未记录')}</strong></div>
    ${peerReview ? `<div class="engFact"><span>复核结果</span><div class="engReview">${avatar(peerReview.agent)}<div><strong>${names[peerReview.agent]} 复核通过</strong><p>${esc(peerReview.answer)}</p></div></div></div>` : ''}
   </div>
   ${renderDiff(file.body, t.draft ?? file.body)}
   <p class="quiet">${esc(footerNote)}</p>`,
      buttons, true)
    return
  }
  if (t.sandboxEdit) {
    const sb = t.sandboxEdit
    const list = sb.changes || []
    const skipped = sb.skippedChanges || []
    const blockedBySkipped = skipped.length > 0
    const buttons = t.status === 'approval'
      ? act('reject', '拒绝', '拒绝', 'minor danger', t.id) + (blockedBySkipped ? '' : act('approve', '确认写回工作区', '确认写回工作区', 'primary', t.id))
      : t.status === 'done' && sb.written && !sb.undone
        ? act('confirmUndo', '撤回写回', '撤回写回', 'minor danger', t.id) + act('close', '关闭窗口', '关闭', 'minor')
        : act('close', '关闭窗口', '完成', 'minor')
    const skippedBanner = blockedBySkipped
      ? `<div class="problem">检测到 ${skipped.length} 项隐藏目录/点文件或受排除路径改动（${skipped.map(s => esc(s.path)).join('、')}），为防止静默丢弃或意外删除已阻止自动写回。</div>`
      : ''
    // P1-7: Render actual line-by-line diffs for every changed file so users always inspect content before approving.
    const fileBlocks = list.map(c => `<section class="fileDiffBlock"><div class="fileDiffHead"><span class="opTag ${c.op === 'create' ? 'create' : c.op === 'delete' ? 'failed' : 'modify'}">${esc(c.op)}</span><code>${esc(c.op === 'rename' ? (c.fromPath + ' → ' + c.path) : c.path)}</code>${c.binary ? '<small>二进制文件</small>' : ''}</div><pre class="updateNotes">${esc(c.diff || c.preview || '(无行级文本差异)')}</pre></section>`).join('')
    modal(t.status === 'approval' ? '审阅工作区沙盒改动并写回' : '查看工作区沙盒改动',
      `<div class="engMeta"><div class="filename">${icon('folder', 16)}<strong>${esc(repoName(sb.workspaceDir))} · 共 ${list.length} 项改动</strong>${badge(t)}</div><div class="engPath">${esc(sb.workspaceDir || '')}</div></div>
   ${skippedBanner}
   ${fileBlocks || `<pre class="updateNotes">${esc(sb.diffText || '暂无文本差异预览')}</pre>`}
   <p class="quiet">${sb.undone ? '已撤回至修改前内容。' : sb.written ? '已原子写回绑定工作区，如原文件未被外部修改可随时撤回。' : t.status === 'rejected' ? '已拒绝这份改动，未写入工作区。' : '点击「确认写回工作区」前会锁定工作区并核对原文件未被外部改动，原目录在审批前始终保持未修改。'}</p>`,
      buttons, true)
    return
  }
  const original = project.versions[t.version - 1].content
  const changed = t.draft !== original
  const can = !t.issue
  modal('审阅文件变更', `<div class="filename">${icon('file')}${esc(project.file)} ${badge(t)}</div>
 <div class="diff"><section><h4>原版本 v${t.version}</h4><pre>${esc(original)}</pre></section>
 <section><h4>${changed ? '提交的草稿' : '没有文本变化'}</h4><pre>${esc(t.draft)}</pre></section></div>
 ${checks(t.checks)}${can ? '' : '<p class="problem">' + esc(t.issue) + '</p>'}
 <p class="quiet">${t.applied ? '已保存为 v' + t.applied : '仅在此项目内保存新版本，不会修改外部仓库。'}</p>`,
    t.status === 'approval' ? act('reject', '拒绝', '拒绝', 'minor danger', t.id) + act('revise', '退回修改', '退回修改', 'minor', t.id) + (can ? act('approve', '确认写入', '确认写入', 'primary', t.id) : '') : act('close', '关闭窗口', '完成', 'minor'))
}
function roomChange(next, clear = true, cid = '', saved) {
  if (!validConversation(project, next, cid)) { toast('这条对话已不可用，请重新选择'); return }
  if (clear) { continuity.save(); keepComposer() }
  continuity.roomWillChange()
  room = next; conversationId = cid; selected = saved?.taskId || ''; tab = 'detail'; viewGeneration++
  ref = replyDrafts.get(draftKey()) || null
  input.value = drafts.read(draftKey())
  lastThread.set(composerKey(project.id, room), conversationId)
  if (room === 'group') {
    const last = tasks().findLast(t => t.peer || t.mode === 'team')
    const fallback = (last?.mode === 'engineering' || last?.mode === 'autonomous' || last?.mode === 'visual') && !project.workspace ? 'relay' : last?.mode
    mode = isVibe() ? ((fallback === 'autonomous' || fallback === 'visual') && project.workspace ? fallback : 'team') : (project.teamConfigured || onceTeams.has(project.id) ? 'team' : fallback || (state.team?.projectId === project.id ? 'team' : 'relay'))
    const resolved = mode === 'team'
      ? { lead: roster().lead, peer: pickPeerAgent(roster().lead, last?.peer, state?.available) }
      : resolveModeAgents({ mode, lead: last?.lead, peer: last?.peer, available: state?.available })
    lead = resolved.lead; peer = resolved.peer
  }
  dismiss(); draw(true)
  continuity.applyPosition(saved)
}
function dismiss() { pop(); document.body.classList.remove('showpanel', 'shownav') }
function openPanel() { document.body.classList.remove('hiddenpanel', 'shownav'); document.body.classList.add('showpanel'); panel() }
function taskBy(id) { return project.tasks.find(t => t.id === id) }
function runBy(id) { return project.tasks.flatMap(t => t.runs).find(r => r.id === id) }
function go(t, smooth = true) {
  const owner = displayOwner(t)
  if (!t || !validConversation(project,owner.room,owner.conversationId)) return toast('找不到目标对话')
  if (!inConversation(t,room,conversationId)) roomChange(owner.room,true,owner.conversationId)
  selected = t.id; tab = 'detail'; panel(); route()
  document.getElementById('job-' + t.id)?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'instant' })
  continuity.save()
}
async function action(data) {
  return request('action', { id: project.id, ...data })
}
async function submit(event, drawImage = false, confirmAutoOnce = false, previewOnly = false, proof = null) {
  event.preventDefault()
  if (currentConversation()?.archived) return toast('请先恢复这条私聊。')
  if (busy || switching || loadingRefs || offline || !input.value.trim()) return
  if (menu === 'references') { toast('请先选中引用，或按 Esc 关闭候选框再发送。'); return }
  const isDM = room !== 'group'
  const contents = input.value.trim(), originGeneration = viewGeneration
  const handoff = vctChanges.get(draftKey())
  if (handoff && (drawImage || (!isDM && !['chat','team','relay','parallel'].includes(mode)))) {
    toast('网页微调只随对话发送。请切回对话模式或移除微调。')
    return
  }
  if (!isDM && mode === 'team' && !roster().lead) { showRoster(); toast('请先选择主持人，或私聊执行成员。'); return }
  if (!drawImage && !isDM && (mode === 'image' || (!['engineering', 'autonomous', 'visual'].includes(mode) && /生图|生成一张.{0,8}图|画一张|出一张图/i.test(contents) && !/(不要|禁止|无需|不必|暂不).{0,6}(生图|画|生成)/.test(contents)))) {
    modal('让 Codex 生成图片？', '<p>点击「确认生图」会调用本机 Codex CLI 内置生图工具（消耗账号额度）。</p><p class="quiet">生图方案对照：Nano Banana 3 与独立 GPT 2.6 接口未在本机工作台接入，绝不会假装调用；若想先对比 Nano Banana 3 与 GPT 2.6 提示词与构图方案，请点击「只发消息对比方案」。</p><textarea id="imageBrief" rows="4" maxlength="8000">' + esc(contents) + '</textarea>', act('close', '返回编辑', '返回编辑', 'minor') + (mode === 'image' ? '' : act('plainSend', '只发消息对比方案', '只发消息对比方案', 'minor')) + act('drawImage', '确认生图', '确认生图', 'primary'))
    return
  }
  if (!drawImage && !isDM && mode === 'visual') {
    await submitVisual(contents,previewOnly,proof)
    return
  }
  let autoPayload = null
  if (!drawImage && !isDM && mode === 'autonomous') {
    if (!project.workspace) { toast('请先在左侧「关联工程」绑定本机 Git 根目录。'); showWorkspace(); return }
    if (library?.id !== project.id) { await ensureCatalog() }
    if (originGeneration !== viewGeneration || contents !== input.value.trim()) return
    const sel = selectedAutoTests()
    const extraAuto = {}
    if (sel.parallelDev?.enabled) {
      extraAuto.parallelDev = { enabled: true, workers: sel.parallelDev.workers }
    }
    if (sel.runner === 'pnpm-vitest') {
      if (!sel.wi?.vitestReady) { toast(sel.wi?.issues?.[0] || '缺少 Vitest 或 node_modules，请先运行 pnpm install。'); return }
      if (!sel.confirmed && !confirmAutoOnce) { showAutoTests(true); return }
      if (sel.pageCheck?.enabled) extraAuto.pageCheck = sel.pageCheck
      autoPayload = { testSuite: { runner: 'pnpm-vitest', files: [], checks: sel.checks }, confirmTest: true, ...extraAuto }
    } else {
      if (!sel.available.length) { toast('未在已关联工程中发现可用测试文件，请先添加测试文件后再启动自主开发。'); return }
      if (!sel.files.length || (!sel.confirmed && !confirmAutoOnce)) { showAutoTests(true); return }
      autoPayload = { testSuite: { runner: 'node-test', files: sel.files }, confirmTest: true, ...extraAuto }
    }
    if (sel.parallelDev?.enabled) {
      lead = sel.parallelDev.workers[0].agent
      peer = sel.parallelDev.peer
    }
  }
  if (!drawImage && !isDM && mode === 'engineering') {
    if (!project.workspace) { toast('请先在左侧「关联工程」绑定本机 Git 根目录。'); showWorkspace(); return }
    const engFiles = attached().filter(v => v.kind === 'file')
    if (engFiles.length !== 1) {
      const hasUpload = attached().some(v => v.kind === 'upload')
      toast(engFiles.length > 1 ? '工程改动每次只能修改 1 个工程文件，请先移除多余文件引用。' : hasUpload ? '工程改动只能修改已关联工程中的文件，不能使用本机上传文件，请用 @ 选择工程文件。' : '请先用 @ 选择恰好 1 个已关联工程中的文件。')
      return
    }
  }
  let outgoing = contents
  if (handoff) {
    busy = true; updateSend()
    try { outgoing = await recheckVct(handoff, contents) }
    catch (e) { toast(e.message); return }
    finally { busy = false; updateSend() }
    if (viewGeneration !== originGeneration) return
    if (outgoing.length > 8000) { toast('连同微调说明超过 8000 字，请缩短消息。'); return }
  }
  const plugPayload = pluginSendFields(pluginState())
  if (!isDM && drawImage !== true) {
    if (mode === 'team') { lead = roster().lead }
    else if (!(mode === 'autonomous' && autoPayload?.parallelDev?.enabled)) { syncModeAgents(mode) }
  }
  pop()
  const msg = { id: project.id, action: 'send', text: outgoing, mode: isDM ? 'chat' : mode, room, ...(conversationId ? {conversationId} : {}), lead: isDM ? room : lead, peer, parent: ref?.id, refs: attached().map(v => v.kind === 'upload' ? v : { kind: v.kind, name: v.name, hash: v.hash }), ...(autoPayload || {}), ...plugPayload }
  if (drawImage === true) { msg.mode = 'image'; msg.lead = 'codex'; msg.confirmImage = true; delete msg.pluginSelection }
  if (msg.mode === 'team') { msg.teamConfig = roster(); msg.lead = msg.teamConfig.lead }
  const onceAccess = !isDM && onceLocalAccess.get(project.id)
  if (onceAccess) msg.localAccess = onceAccess
  if (previewOnly) return showTurnPreview(msg,'message',true)
  if (proof) {
    try { msg.previewFingerprint = verifyReviewedTurn(proof,msg,viewGeneration) }
    catch (err) { toast(err.message); return }
  }
  busy = true; updateSend()
  const ticket = captureSend(msg, 'message')
  try {
    const { task } = await action(msg)
    if (msg.mode === 'team') onceTeams.delete(msg.id)
    if (!isDM && onceLocalAccess.get(msg.id) === onceAccess) onceLocalAccess.delete(msg.id)
    if (msg.mode === 'autonomous') {
      const s = autoTests.get(msg.id)
      if (s) autoTests.set(msg.id, { ...s, confirmed: false })
    }
    if (handoff && vctChanges.get(ticket.key) === handoff) vctChanges.delete(ticket.key)
    settleSend(ticket, task)
    tools()
    await refresh(true)
  } catch (e) { toast(e.message) }
  finally { busy = false; updateSend() }
}
$('#editor').addEventListener('submit', submit)
input.onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') { pop(); return }
  if (menu === 'references' && ['ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(e.key) && !e.shiftKey) {
    e.preventDefault()
    if (!candidates.length) return
    if (e.key === 'Enter' || e.key === 'Tab') return $('#popover [aria-selected=true]')?.click()
    option = (option + (e.key === 'ArrowUp' ? -1 : 1) + candidates.length) % candidates.length
    highlightOption()
    return
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault(); if (!menu) $('#editor').requestSubmit()
  }
}
input.oninput = e => {
  if (project) drafts.write(draftKey(), input.value, true)
  const prefix = room === 'group' && input.value.match(/^@(codex|claude(?: code)?|cursor|antigravity)\s+/i)
  if (prefix) {
    pop(); if (mode === 'team') mode = 'chat'; insert(prefix[1].toLowerCase().split(' ')[0], input.value.slice(prefix[0].length))
  }
  else if (!e?.isComposing) searchRefs()
  updateSend()
}
function insert(a, s) {
  if (room === 'group' && modeRequiresCouncilLead(mode) && !isCouncilMember(a)) mode = 'chat'
  const prevLead = lead
  lead = a
  peer = pickPeerAgent(lead, peer === lead ? prevLead : peer, state?.available)
  input.value = s; keepComposer(); tools(); input.focus(); input.setSelectionRange(s.length, s.length)
}


document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-action]')
 const choosing=menu
 if(!e.target.closest('#popover'))pop()
 if(!b||!project)return
 let a=b.dataset.action
 const id=b.dataset.id,t=taskBy(id),r=runBy(id)
 if(dialog.open&&['select','focusQuestion','revise','handoff','room','openFile','project'].includes(a))dialog.close()
 try{
 switch(a){
 case 'answerOption':{
  const tid=b.dataset.task,qid=b.dataset.qid,idx=Number(b.dataset.idx)
  const q=normalizeTaskQuestion(taskBy(tid)?.question)
  const opt=Number.isInteger(idx)&&q?q.options[idx]:''
  if(tid&&qid&&opt)await submitQuestionAnswer(tid,qid,opt,'option',opt)
  break
 }
 case 'answerDiscussOnly':{
  const tid=b.dataset.task,qid=b.dataset.qid
  if(tid&&qid)await submitQuestionAnswer(tid,qid,'仅讨论','option','仅讨论')
  break
 }
 case 'answerText':{
  const tid=b.dataset.task,qid=b.dataset.qid
  const card=b.closest('.questionCard')
  const field=card?.querySelector('.questionInput')
  const val=field?field.value:getQuestionState(project.id,tid,qid).draft
  if(tid&&qid)await submitQuestionAnswer(tid,qid,val,'text')
  break
 }
 case 'focusQuestion':
  if(t){go(t);focusQuestionCard(t.id)}
  break
 case 'drawImage':case 'plainSend':
  if(!$('#imageBrief').value.trim())return $('#imageBrief').focus()
  input.value=$('#imageBrief').value;dialog.close();await submit(e,a==='drawImage'?true:'message');break
 case 'savePicture':{
  const headers=await authHeaders()
  const res=await fetch(pictureURL(t),{headers})
  if(!res.ok)throw Error('无法读取图片')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(await res.blob());link.download='AgentHub-'+t.id.slice(0,8)+'.png';link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);break
 }
 case 'setUserMode':
  await action({action:'projectSettings',userMode:id})
  await refresh(true)
  if(id==='vibe'&&room==='group'&&mode!=='team'&&mode!=='autonomous'&&mode!=='visual'){
   mode='team';syncModeAgents(mode);tools()
  }
  toast(id==='vibe'?'已切换为 Vibe 爱好者模式（已保留当前输入）':'已切换为开发者模式');break
 case 'vibeMode':
  mode=id==='autonomous'?'autonomous':id==='visual'?'visual':'team'
  if(mode==='visual'){
   const st=visualState()
   st.open=true;st.collapsed=false
   lead=st.lead||'antigravity';peer=pickPeerAgent(lead,st.peer,state?.available)
   if(project.workspace)ensureCatalog()
   renderVisualDock();navigation()
  }else{
   syncModeAgents(mode)
   if(mode==='autonomous')ensureCatalog()
  }
  pop();tools();(mode==='visual'?$('#visualEntryInput')||$('#visualPromptInput')||input:input).focus();break
 case 'toggleVisual':{
  if(room!=='group')roomChange('group')
  const st=visualState()
  st.open=!st.open
  if(st.open){
   st.collapsed=false
   mode='visual';lead=st.lead||'antigravity';peer=pickPeerAgent(lead,st.peer,state?.available)
   if(project.workspace)ensureCatalog()
  }else if(mode==='visual'){
   mode=isVibe()?'team':'relay'
   syncModeAgents(mode)
  }
  dismiss();navigation();tools();renderVisualDock()
  if(st.open)($('#visualEntryInput')||$('#visualPromptInput'))?.focus()
  break
 }
 case 'closeVisual':{
  const st=visualState()
  st.open=false
  if(mode==='visual'){mode=isVibe()?'team':'relay';syncModeAgents(mode)}
  navigation();tools();renderVisualDock();break
 }
 case 'toggleVisualCanvas':{
  const st=visualState()
  st.collapsed=!st.collapsed
  renderVisualDock();break
 }
 case 'startVisual':await startVisualPreview();break
 case 'stopVisual':await stopVisualPreview();break
 case 'clearVisualPick':{
  const st=visualState()
  st.pick=null;st.error=''
  renderVisualDock();tools();break
 }
 case 'previewTurn':await submit(e,false,false,true);break
 case 'previewVisualTurn':await submitVisual(undefined,true);break
 case 'submitVisual':await submitVisual();break
 case 'setPluginCat':
  pluginCategory=id||'all'
  if(menu==='plugins')renderPluginPopover()
  break
 case 'applyRolePreset':{
  const prefs=project?.pluginStatus?.rolePreferences||defaultRoleFocus
  const leadSel=$('#leadChoice')
  const prefHost=pickHostAgent('',state?.available)
  if(leadSel){leadSel.value=prefHost;leadSel.dispatchEvent(new Event('change'))}
  for(const m of members){
   const chk=dialog.querySelector('[data-agent="'+m+'"]')
   if(chk)chk.checked=true
   const inp=dialog.querySelector('[data-focus="'+m+'"]')
   if(inp)inp.value=m==='claude'?defaultRoleFocus.claude:(prefs[m]||defaultRoleFocus[m]||'')
  }
  toast('已套用推荐分工方向，可调整后保存')
  break
 }
 case 'pluginMenu':
  if(choosing==='plugins')pop()
  else{
   pop('plugins')
   $('#popover [data-action=togglePluginItem]:not(:disabled), #popover [data-action=setPluginMode]')?.focus()
  }
  tools();break
 case 'closePopover':pop();tools();input.focus();break
 case 'setPluginMode':{
  const cur=pluginState()
  if(id==='auto')pluginDrafts.delete(draftKey())
  else if(id==='none')pluginDrafts.set(draftKey(),{mode:'none',skills:[]})
  else pluginDrafts.set(draftKey(),{mode:'manual',skills:[...cur.skills]})
  tools();if(visualState().open)renderVisualDock();if(menu==='plugins')renderPluginPopover()
  break
 }
 case 'togglePluginItem':{
  const cur=pluginState()
  const exists=cur.skills.includes(id)
  let nextSkills
  if(exists){
   nextSkills=cur.skills.filter(x=>x!==id)
  }else{
   if(cur.skills.length>=6){toast('单条消息最多同时选择 6 个插件');break}
   nextSkills=[...cur.skills,id]
  }
  pluginDrafts.set(draftKey(),{mode:'manual',skills:nextSkills})
  tools();if(visualState().open)renderVisualDock()
  // Keep plugin popover open for continuous multi-select and preserve keyboard focus on the toggled row.
  if(menu==='plugins')renderPluginPopover(id)
  break
 }
 case 'dropPlugin':{
  const cur=pluginState()
  const nextSkills=cur.skills.filter(x=>x!==id)
  pluginDrafts.set(draftKey(),{mode:'manual',skills:nextSkills})
  tools();if(visualState().open)renderVisualDock();if(menu==='plugins')renderPluginPopover();input.focus();break
 }
 case 'resetPluginMode':
  pluginDrafts.delete(draftKey());tools();if(visualState().open)renderVisualDock();if(menu==='plugins')renderPluginPopover();input.focus();break
 case 'showPlugins':pop();showPlugins();break
 case 'showWorkspaceTools':showWorkspaceTools();break
 case 'runWsCheck':{
  if(wsCheckBusy)break
  wsCheckBusy=true;showWorkspaceTools()
  try{
   const {result}=await action({action:'workspaceCheck',kind:id,confirm:true})
   lastWsCheck=result;toast(result.summary)
  }catch(err){lastWsCheck={ok:false,kind:id,durationMs:0,summary:err.message,output:''};toast(err.message)}
  finally{wsCheckBusy=false;if(dialog.open)showWorkspaceTools()}
  break
 }
 case 'startPreview':{
  const [target,taskId]=id.split(':')
  const launchedIn=draftKey(), ownerGeneration=viewGeneration, opening=dialog.querySelector('[data-action=startPreview]')
  b.disabled=true
  toast('正在临时副本构建工作区并启动本地预览，请稍候…')
  try{
   const {preview}=await action({action:'startPreview',target,task:taskId||null,confirm:true})
   await refresh(true)
   if(launchedIn!==draftKey()||ownerGeneration!==viewGeneration)break
   if(examples&&preview?.status==='running'&&opening?.isConnected&&dialog.open){
    dialog.close()
    const show=$('[data-vct-embed-toggle]')
    if(show?.getAttribute('aria-expanded')==='false')show.click()
    break
   }
   toast(preview?.status==='running'?'本地预览已就绪：'+preview.url:(preview?.error||'未能启动本地预览'))
   if(opening?.isConnected && dialog.open || !dialog.open && preview?.status==='failed')showWorkspaceTools()
  }finally{b.disabled=false}
  break
 }
 case 'stopPreview':
  await action({action:'stopPreview'})
  await refresh(true);toast('已停止本地预览')
  if(dialog.open)showWorkspaceTools();break
 case 'seeEvidence':{
  const colon=id.indexOf(':')
  const tid=id.slice(0,colon),file=id.slice(colon+1)
  const taskObj=taskBy(tid)
  if(!taskObj)break
  const pv=taskObj.autonomous?.pageVerification
  const matchRes=(pv?.results||[]).find(r=>(r.screenshots||r.shots||[]).some(s=>(typeof s==='string'?s:s?.file)===file))
  const shotRaw=(matchRes?.screenshots||matchRes?.shots||[]).find(s=>(typeof s==='string'?s:s?.file)===file)
  const shotLabel=typeof shotRaw==='string'?shotRaw:(shotRaw?.label||file)
  const fwLabel=pageEvidenceTargetLabel(matchRes?.target||'web')
  const obs=matchRes?.observed?.initial!=null?`观测字号：${matchRes.observed.initial}→${matchRes.observed.afterUp1}→${matchRes.observed.afterUp2}→${matchRes.observed.afterDown}→${matchRes.observed.afterReset}（期望步长 ${matchRes.observed.expectedStep}px）`:''
  modal(shotLabel||'Ego 自动页面验收截图',
   `<p class="quiet">任务 #${esc(tid.slice(0,8))} · ${esc(fwLabel)}${pv?.preset?' · 预设 '+esc(pv.preset):''} · 文件 <code>${esc(file)}</code></p>
   ${obs?`<p><strong>${esc(obs)}</strong></p>`:''}
   <div class="evidenceZoom"><img data-auth-src="${evidenceURL(taskObj,file)}" src="${evidenceURL(taskObj,file)}" alt="${esc(shotLabel)}"></div>`,
   act('close','关闭','关闭','minor'),true)
  break
 }
 case 'pickAutoRunner':{
  const prev=selectedAutoTests()
  autoTests.set(project.id,{runner:id,files:prev.files,checks:prev.checks,parallelDev:prev.parallelDev,pageCheck:prev.pageCheck,confirmed:false})
  tools();showAutoTests(Boolean(dialog.querySelector('[data-action=confirmAutoSend]')));break
 }
 case 'workspace':showWorkspace();break
 case 'refreshCatalog':library=null;await ensureCatalog();tools();break
 case 'pickAutoTests':await ensureCatalog();showAutoTests(false);break
 case 'saveAutoTests':case 'confirmAutoSend':{
  const sel=selectedAutoTests(),isPnpm=sel.runner==='pnpm-vitest'
  const errBox=$('#autoTestErr')
  const showErr=msg=>{if(errBox){errBox.textContent=msg;errBox.hidden=false}}
  if(errBox){errBox.hidden=true;errBox.textContent=''}
  const parseList=v=>String(v||'').split(/[,，\n]+/).map(s=>s.trim()).filter(Boolean)
  const parEnabled=Boolean($('#optParallelDev')?.checked)
  let parallelDev=defaultParallelCfg()
  if(parEnabled){
   const w0a=$('#pw0Agent')?.value||'antigravity'
   const w1a=$('#pw1Agent')?.value||'codex'
   const rv=$('#pwPeer')?.value||pickPeerAgent(w0a,'',state?.available,[w1a])
   if(w0a===w1a){showErr('两位并行开发成员不能相同。');break}
   if(!isCouncilMember(rv)){showErr('请选择有复核权限的成员，DeepSeek 只负责执行。');break}
   if(rv===w0a||rv===w1a){showErr('独立复核成员不能与两位开发成员重复。');break}
   const f0=parseList($('#pw0Files')?.value),f1=parseList($('#pw1Files')?.value)
   const dup=f0.find(x=>f1.includes(x))
   if(dup){showErr('两位并行开发成员的文件归属重叠：'+dup);break}
   parallelDev={
    enabled:true,peer:rv,
    workers:[
     {agent:w0a,scope:($('#pw0Scope')?.value||'').trim(),files:f0},
     {agent:w1a,scope:($('#pw1Scope')?.value||'').trim(),files:f1}
    ]
   }
  }
  let pageCheck=sel.pageCheck
  if(isPnpm){
   const pcEnabled=Boolean($('#optPageCheck')?.checked)
   const targets=Array.from(dialog.querySelectorAll('input[name=optPageTarget]:checked'),c=>c.value)
   if(pcEnabled&&!sel.ego.ready){showErr(sel.ego.reason);break}
   if(pcEnabled&&!targets.length){showErr('启用 Ego 页面验收时请至少勾选 1 个预览框架。');break}
   pageCheck={
    enabled:pcEnabled,
    preset:$('#optPagePreset')?.value||'vct-quick-size',
    expectedStep:Math.min(5,Math.max(1,Number($('#optPageStep')?.value)||2)),
    targets:targets.length?targets:sel.pageCheck.targets
   }
   const checks={typecheck:Boolean($('#optTypecheck')?.checked),build:Boolean($('#optBuild')?.checked)}
   const prev=autoTests.get(project.id)
   const unchanged=Boolean(prev&&prev.runner==='pnpm-vitest'&&JSON.stringify(prev.checks)===JSON.stringify(checks)&&JSON.stringify(prev.parallelDev||null)===JSON.stringify(parallelDev)&&JSON.stringify(prev.pageCheck||null)===JSON.stringify(pageCheck))
   autoTests.set(project.id,{runner:'pnpm-vitest',files:sel.files,checks,parallelDev,pageCheck,confirmed:a==='saveAutoTests'&&unchanged?Boolean(prev.confirmed):false})
   if(parallelDev.enabled){lead=parallelDev.workers[0].agent;peer=parallelDev.peer}
   dialog.close();tools()
   if(a==='confirmAutoSend')await submit(e,false,true)
   break
  }
  const chosen=Array.from(dialog.querySelectorAll('input[name=autoTestFile]:checked'),c=>c.value)
  if(!chosen.length){showErr('请至少勾选 1 个基准测试文件。');break}
  // Changing selected tests must clear prior confirmation; one-shot modal confirm does not stay checked after submit.
  const prev=autoTests.get(project.id)
  const unchanged=Boolean(prev&&prev.runner==='node-test'&&prev.files.length===chosen.length&&prev.files.every((f,i)=>f===chosen[i])&&JSON.stringify(prev.parallelDev||null)===JSON.stringify(parallelDev))
  autoTests.set(project.id,{runner:'node-test',files:chosen,checks:sel.checks,parallelDev,pageCheck:{...pageCheck,enabled:false},confirmed:a==='saveAutoTests'&&unchanged?Boolean(prev.confirmed):false})
  if(parallelDev.enabled){lead=parallelDev.workers[0].agent;peer=parallelDev.peer}
  dialog.close();tools()
  if(a==='confirmAutoSend')await submit(e,false,true)
  break
 }
 case 'pickWorkspaceFolder':{
  const res=await action({action:'pickFolder'})
  const field=$('#workspaceDir')
  if(res?.path&&field){field.value=res.path;field.focus()}
  break
 }
 case 'unlinkWorkspace':case 'saveWorkspace':case 'saveWorkspaceGo':case 'saveWorkspaceAuto':{
  const errBox=$('#workspaceErr')
  if(errBox){errBox.hidden=true;errBox.textContent=''}
  const dir=a==='unlinkWorkspace'?'':($('#workspaceDir')?.value||'').trim()
  if((a==='saveWorkspaceGo'||a==='saveWorkspaceAuto')&&!dir){
   if(errBox){errBox.textContent='请先输入本机 Git 工程根目录（绝对路径）。';errBox.hidden=false}
   $('#workspaceDir')?.focus();break
  }
  b.disabled=true
  try{
   const changed=a==='unlinkWorkspace'||dir!==(project.workspace||'')
   if(changed){
    await action({action:'workspace',dir})
    library=null;lastWsCheck=null;autoTests.delete(project.id);visualSessions.delete(project.id);clearProjectFileRefs()
    await refresh(true)
   }
   dialog.close()
   if(a==='saveWorkspaceGo'||a==='saveWorkspaceAuto'){
    if(room!=='group')roomChange('group')
    mode=a==='saveWorkspaceAuto'?'autonomous':'engineering';syncModeAgents(mode)
    dismiss();draw();input.focus()
    if(a==='saveWorkspaceGo'&&!attached().some(v=>v.kind==='file'))searchRefs('@')
    if(a==='saveWorkspaceAuto')ensureCatalog()
    toast(a==='saveWorkspaceAuto'?'已切换到自主开发，请确认基准测试后发送需求':'已切换到工程改动，请用 @ 选择 1 个目标文件')
   }else toast(dir?'已关联工程：'+repoName(dir):'已解除工程关联')
  }catch(err){
   if(errBox){errBox.textContent=err.message;errBox.hidden=false}
   else toast(err.message)
  }finally{b.disabled=false}
  break
 }
 case 'roster':showRoster();break
 case 'useTeam':case 'saveTeam':await applyRoster(a);break
 case 'close':dialog.close();break
 case 'nav':document.body.classList.add('shownav');break
 case 'welcome':dismiss();startWelcome();break
 case 'modelDefaults':dismiss();showModels();break
 case 'threadModel':dismiss();showModels(true);break
 case 'dismiss':dismiss();break
 case 'dropVct':vctBridge.cancel();vctChanges.delete(draftKey());tools();input.focus();break
 case 'trialExample':await openSample(id);break
 case 'trialDraft':{
  const sample=exampleDraft(state,project.id,room,input.value)
  if(!sample || busy || switching || ref || attached().length) {toast('已保留当前草稿。请先处理草稿或新建私聊。');break}
  input.value=sample;keepComposer();tools();input.focus();break
 }
 case 'archivedThreads':if(id===room)showArchivedThreads();break
 case 'readArchived':
  if(project.conversations?.some(c=>c.id===id&&c.room===room&&c.archived)){
    dialog.close();roomChange(room,true,id)
  }else toast('这条私聊的状态已变化。')
  break
 case 'archiveConversation':case 'restoreConversation':await changeArchive(b,a==='archiveConversation');break
 case 'newConversation':openConversationDialog();break
 case 'renameConversation':if(id===conversationId)openConversationDialog(currentConversation());break
 case 'saveConversation':await saveConversation(b);break
 case 'conversation':roomChange(room,true,id);break
 case 'room':roomChange(id,true,lastThread.get(composerKey(project.id,id)) || '');break
 case 'select':go(t);break
 case 'detail':tab='detail';panel();break
 case 'showPanel':
  if(getComputedStyle($('#panel')).display==='none')openPanel()
  else{dismiss();document.body.classList.add('hiddenpanel')}
  break
 case 'hidePanel':dismiss();document.body.classList.add('hiddenpanel');break
 case 'openFile':tab='file';openPanel();break
 case 'choosePeer':if(isCouncilMember(id)&&id!==lead)peer=id;pop();tools();input.focus();break
 case 'peer':case 'mention':case 'modes':pop(choosing===a?'':a);break
 case 'lead':pop();insert(id,choosing==='typing'?input.value.slice(0,-1):input.value);break
 case 'mode':
  mode=id
  if(mode==='visual'){
   const st=visualState()
   st.open=true;st.collapsed=false
   lead=st.lead||'antigravity';peer=pickPeerAgent(lead,st.peer,state?.available)
   if(project.workspace)ensureCatalog()
   renderVisualDock();navigation()
  }else{
   syncModeAgents(mode)
   if(mode==='autonomous')ensureCatalog()
  }
  pop();tools();input.focus();break
 case 'example':
  mode=id
  syncModeAgents(mode)
  if(mode==='autonomous')ensureCatalog()
  if(input.value.trim()){
   tools();input.focus()
  }else{
   insert(lead,id==='autonomous'?'请检查关联工程里的主要功能，说明受影响板块并完成修改与验证。':id==='team'?'请先梳理本次产品目标、涉及的页面板块和用户体验重点，再给下一步建议。':project.file==='index.js'?'同一天的时间都按 HH:MM:SS 补零。请复核 canJoin，截止时刻也要允许报名。仅修改必要的比较符。':project.sample?hello:(mode==='relay'?'请梳理文档的三个关键问题，交给队友复核后给出建议。':'请独立检查文档，汇总两种观点。'))
  }
  break
 case 'cancelRef':ref=null;tools();break
 case 'skillMenu':case 'fileMenu':input.focus();searchRefs(a==='skillMenu'?'-':'@');break
 case 'chooseRef':await chooseReference(Number(id));break
 case 'sharedResults':showSharedResults();break
 case 'reviewMaterials':reviewMaterials();break
 case 'dropRef':references.set(draftKey(),attached().filter((_,i)=>i!==Number(id)));tools();input.focus();break
 case 'seeRef':case 'refHistory':{
  const [key,index]=id.split(':')
  const v=a==='seeRef'?attached()[Number(id)]:taskBy(key)?.refs[Number(index)]
  if(v)modal(v.label||v.name,'<p class="quiet">'+refKind[v.kind]+' · '+v.body.length.toLocaleString()+' 字符 · '+(a==='seeRef'?'将随本轮任务发送':'发送时的快照')+'</p><pre>'+esc(v.body)+'</pre>')
  break
 }
 case 'projects':await showSections(localStorage.getItem('agenthub.projectOrder')==='time'?'time':'project');break
 case 'orderThreads':await showSections(id);break
 case 'openThread':{
  const dest=threadIndex[Number(id)]
  if(!dest||switching)break
  dialog.close()
  if(dest.projectId===project.id)await refresh(true);else await switchProject(dest.projectId)
  if(project.id===dest.projectId&&validConversation(project,dest.room,dest.conversationId))roomChange(dest.room,true,dest.conversationId||'')
  else toast('对话已变化，请重新选择。')
  break
 }
 case 'projectAccess':{
  const fixed=!project.workspace||examples&&project.id!==examples.demo
  const options=Object.entries(accessNames).map(([k,v])=>'<option value="'+k+'" '+(k===project.localAccess?'selected':'')+'>'+v+'</option>').join('')
  modal('项目权限 · '+esc(project.name),'<p class="quiet">后续群聊和私聊共用。副本改动须经审批，官方 Claude 和外接服务仍不能直接读写。</p><label>文件权限<select id="projectAccessMode" '+(fixed?'disabled':'')+'>'+options+'</select></label><p id="accessError" role="alert"></p>',
    act('close','关闭','关闭','minor')+(fixed?'':act('saveAccess','保存到当前项目','保存到当前项目','primary',project.id)))
  if(!fixed)dialog.querySelector('[data-action=saveAccess]').accessSnapshot={workspace:project.workspace,previous:project.localAccess}
  break
 }
 case 'saveAccess':{
  if(id!==project.id)break
  const error=$('#accessError'),localAccess=$('#projectAccessMode').value
  b.disabled=true
  try{
   await action({action:'setProjectAccess',localAccess,...b.accessSnapshot})
   onceLocalAccess.delete(id)
   await refresh(true)
   if(project.id===id&&project.localAccess===localAccess&&b.isConnected){dialog.close();toast('已保存当前项目的共享权限。')}
   else error.textContent='请重新核对项目权限。'
  }catch(e){error.textContent=e.message}finally{b.disabled=false}
  break
 }
 case 'new':
  modal('新建项目','<label>项目名称<input maxlength="36" id="projectName" placeholder="例如：产品方案"></label><label class="checkbox"><input type="radio" name="kind" checked>空白文档 · Markdown</label><label class="checkbox"><input type="radio" name="kind" id="sample">报名规则 · JSON 和边界测试</label><label class="checkbox"><input type="radio" name="kind" id="code">报名函数 · JavaScript 示例</label><p class="quiet">每个项目分别保存私聊、群聊和共享文件。</p>',act('create','创建项目','创建项目','primary'))
  $('#projectName').focus();break
 case 'create':case 'project':{
  const p=a==='project'?id:(await action({action:'create',name:$('#projectName').value,sample:$('#sample').checked,code:$('#code').checked})).id
  keepComposer();dialog.close()
  await switchProject(p)
  break
 }
 case 'inbox':continuity.showActivity();break
 case 'activityScope':continuity.showActivity(id);break
 case 'locateActivity':await continuity.locate(Number(id));break
 case 'backToPlace':await continuity.locate(0,true);break
 case 'dismissReturn':continuity.finishLocation();break
 case 'findConversation':continuity.openFind();break
 case 'stepFind':continuity.stepFind(Number(id));break
 case 'closeFind':continuity.closeFind();break
 case 'all':{
  const items=project.tasks.slice().reverse()
  modal('全部任务',items.map(x=>act('select',titleFor(x),`<span class="taskdesc">${esc(titleFor(x))}<small>${x.mode==='visual'?'点选预览 · '+(x.visual?.entry||repoName(x.workspace)):x.mode==='autonomous'?'自主开发 · '+(x.autonomous?.changes?.length?x.autonomous.changes.length+' 个文件':repoName(x.workspace)):x.engineering&&engTarget(x)?'工程改动 · '+esc(engTarget(x).name):esc(taskLocation(x))} · ${when(x.at)}</small></span>${badge(x)}`,'menuitem',x.id)).join('')||'<div class="none">这里暂时没有任务</div>')
  break
 }
 case 'team':showTeam();break
 case 'info':showInfoModal();break
 case 'showDiagnostics':
  localStorage.setItem('agenthub.diagSeen.'+APP_VERSION,'1')
  diagDismissed=true
  showDiagnostics(true)
  break
 case 'dismissDiagBanner':
  localStorage.setItem('agenthub.diagSeen.'+APP_VERSION,'1')
  diagDismissed=true
  draw()
  break
 case 'refreshDiagnostics':
  showDiagnostics(true)
  break
 case 'testConnection':{
  if(probes.get(id)?.status==='running')break
  const key=probeKey(id)
  probes.set(id,{key,status:'running'})
  showDiagnostics(false)
  try{
   const result=await action({action:'testConnection',agent:id,confirm:true})
   probes.set(id,{key,...result})
  }catch(err){
   probes.delete(id);toast(err.message)
  }finally{
   if(dialog.open&&activeModalKind==='diagnostics')showDiagnostics(true)
  }
  break
 }
 case 'switchTranslator':{
  if(!id)break
  try{
   await action({action:'setup',op:'translator',translator:id,confirm:true})
   toast('已切换后台翻译通道为 '+(names[id]||id))
   await refresh(true)
   if(dialog.open&&activeModalKind==='diagnostics')showDiagnostics(true)
  }catch(err){
   toast(err.message)
  }
  break
 }
 case 'checkUpdate':{
  if(updateState.checking)break
  updateState={checking:true,result:updateState.result}
  if(activeModalKind==='diagnostics')showDiagnostics(false)
  else if(activeModalKind==='info')showInfoModal()
  try{
   const res=await request('update-check',{confirm:true})
   updateState={checking:false,result:res}
   toast(res.ok?(res.hasUpdate?'发现新版本 v'+res.latestVersion:'当前已是最新版本 v'+res.currentVersion):(res.error||'检查升级失败'))
  }catch(err){
   updateState={checking:false,result:{ok:false,currentVersion:APP_VERSION,error:err.message,releaseUrl:'https://github.com/Bniya-cn/AgentHub/releases',checkedAt:Date.now()}}
   toast(err.message)
  }
  if(dialog.open){
   if(activeModalKind==='diagnostics')showDiagnostics(false)
   else if(activeModalKind==='info')showInfoModal()
  }
  break
 }
 case 'openPluginExec':
  pop()
  if(!pluginExecState().prompt&&input.value.trim())pluginExecState().prompt=input.value.trim()
  showPluginExecuteModal()
  break
 case 'openPluginExecKind':
  pop()
  showPluginExecuteModal({kind:id})
  break
 case 'pickExecKind':{
  const st=pluginExecState()
  st.kind=id;st.error=''
  showPluginExecuteModal()
  break
 }
 case 'pickExecAgent':{
  const st=pluginExecState()
  st.agent=id;st.error=''
  showPluginExecuteModal()
  break
 }
 case 'runArtifactPlugin':{
  const st=pluginExecState()
  const promptVal=($('#plugExecPrompt')?.value??st.prompt??'').trim()
  st.prompt=promptVal
  if(!promptVal){
   st.error='请先输入要生成的主题或具体要求。'
   showPluginExecuteModal()
   $('#plugExecPrompt')?.focus()
   break
  }
  st.submitting=true;st.error=''
  showPluginExecuteModal()
  try{
   await request('artifacts/execute',{id:project.id,kind:st.kind,agent:st.agent,prompt:promptVal,confirm:true})
   st.error=''
   await refresh(true)
   toast('已开始执行「'+artifactKindMeta(st.kind).label+'」插件')
   if(dialog.open&&activeModalKind==='pluginExec')showPluginExecuteModal()
  }catch(err){
   st.error=err.message
   toast(err.message)
   if(dialog.open&&activeModalKind==='pluginExec')showPluginExecuteModal()
  }finally{
   st.submitting=false
  }
  break
 }
 case 'cancelArtifactJob':{
  b.disabled=true
  try{
   await request('artifacts/cancel',{id:project.id,jobId:id})
   await refresh(true)
   toast('已取消插件执行，可随时恢复参数重试')
   if(menu==='plugins')renderPluginPopover()
   if(dialog.open&&activeModalKind==='pluginExec')showPluginExecuteModal()
   else if(dialog.open&&activeModalKind==='artifacts')showArtifactsModal()
  }finally{b.disabled=false}
  break
 }
 case 'recoverArtifactJob':case 'retryArtifactJob':{
  const job=projectArtifactJobs().find(j=>j.jobId===id)
  if(!job){toast('找不到该插件记录');break}
  dismissedArtifactJobs.add(job.jobId)
  const st=pluginExecState()
  st.kind=job.kind;st.agent=job.agent;st.prompt=job.prompt;st.error=''
  if(a==='retryArtifactJob'){
   st.submitting=true
   showPluginExecuteModal()
   try{
    await request('artifacts/execute',{id:project.id,kind:st.kind,agent:st.agent,prompt:st.prompt,confirm:true})
    await refresh(true)
    toast('已重新发起「'+artifactKindMeta(st.kind).label+'」插件执行')
   }catch(err){
    st.error=err.message;toast(err.message)
   }finally{
    st.submitting=false
    if(dialog.open&&activeModalKind==='pluginExec')showPluginExecuteModal()
   }
  }else{
   showPluginExecuteModal()
   toast('已恢复上次执行参数，可修改后重新执行')
  }
  break
 }
 case 'dismissArtJob':
  dismissedArtifactJobs.add(id)
  draw()
  break
 case 'openArtifacts':
  pop()
  artifactView.mode='browse'
  await refresh(true)
  showArtifactsModal()
  break
 case 'openArtifactDetail':
  artifactView.mode='browse'
  artifactView.kind='all'
  artifactView.selectedId=id
  artifactView.selectedFile=''
  artifactView.fileForId=''
  artifactView.htmlMode='sandbox'
  await refresh(true)
  showArtifactsModal()
  break
 case 'refreshArtifacts':
  artifactTextCache.clear()
  await refresh(true)
  showArtifactsModal()
  toast('已刷新成果列表')
  break
 case 'artifactMode':
  artifactView.mode=id==='compare'?'compare':'browse'
  artifactView.compareFile=''
  artifactView.comparePair=''
  showArtifactsModal()
  break
 case 'artifactFilter':
  artifactView.kind=id||'all'
  artifactView.selectedFile=''
  artifactView.fileForId=''
  artifactView.htmlMode='sandbox'
  showArtifactsModal()
  break
 case 'selectArtifact':
  artifactView.selectedId=id
  artifactView.selectedFile=''
  artifactView.fileForId=''
  artifactView.htmlMode='sandbox'
  showArtifactsModal()
  break
 case 'selectArtifactFile':
  artifactView.selectedFile=id
  artifactView.fileForId=artifactView.selectedId
  artifactView.htmlMode='sandbox'
  showArtifactsModal()
  break
 case 'artifactHtmlMode':
  artifactView.htmlMode=id==='source'?'source':'sandbox'
  showArtifactsModal()
  break
 case 'compareThisArtifact':{
  const list=projectArtifacts()
  const target=list.find(x=>x.id===id)
  const otherArt=list.find(x=>x.id!==id&&x.kind===target?.kind)||list.find(x=>x.id!==id)
  if(target&&otherArt){
   const ordered=[target,otherArt].sort((x,y)=>(x.createdAt||0)-(y.createdAt||0))
   artifactView.compareBase=ordered[0].id
   artifactView.compareNext=ordered[1].id
  }
  artifactView.mode='compare'
  artifactView.compareFile=''
  artifactView.comparePair=''
  showArtifactsModal()
  break
 }
 case 'compareArtifactFile':
  artifactView.compareFile=id
  showArtifactsModal()
  break
 case 'downloadArtifactFile':{
  const colon=id.indexOf(':')
  const artId=id.slice(0,colon),fileName=id.slice(colon+1)
  if(!artId||!fileName)break
  const res=await fetch(artifactFileURL(artId,fileName,true),{headers:await authHeaders()})
  if(!res.ok)throw Error('无法下载该成果文件')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(await res.blob())
  link.download=fileName.split('/').pop()||'artifact'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
  break
 }
 case 'openPublishBranch':
  if(t)showPublishBranch(t)
  break
 case 'confirmPublishBranch':{
  if(!t)break
  const branchVal=($('#branchNameInput')?.value||'').trim()
  const confirmed=Boolean($('#branchConfirmCheck')?.checked)
  const errEl=$('#branchErr')
  const showBranchErr=msg=>{if(errEl){errEl.textContent=msg;errEl.hidden=false}}
  if(errEl){errEl.hidden=true;errEl.textContent=''}
  if(!validateBranchName(branchVal)){
   showBranchErr('本地分支名无效：仅支持字母、数字及 . _ / -，不可包含空格、.. 或 .lock。')
   $('#branchNameInput')?.focus()
   break
  }
  if(!confirmed){
   showBranchErr('请先勾选确认框，明确授权仅在本地新建分支提交（不推送远端）。')
   break
  }
  b.disabled=true
  try{
   const res=await action({action:'publishBranch',task:t.id,branch:branchVal,confirm:true})
   const rec=res?.result&&typeof res.result==='object'
    ?{branch:res.result.branch||branchVal,commit:res.result.commit||res.result.sha||'',at:res.result.at||Date.now(),rolledBack:false}
    :{branch:branchVal,commit:'',at:Date.now(),rolledBack:false}
   branchRecords.set(project.id+':'+t.id,rec)
   dialog.close()
   await refresh(true)
   toast('已新建本地分支并提交：'+rec.branch)
  }catch(err){
   showBranchErr(err.message)
  }finally{b.disabled=false}
  break
 }
 case 'openRollbackBranch':
  if(t)showRollbackBranch(t)
  break
 case 'confirmRollbackBranch':{
  if(!t)break
  const confirmed=Boolean($('#rollbackConfirmCheck')?.checked)
  const errEl=$('#branchErr')
  const showBranchErr=msg=>{if(errEl){errEl.textContent=msg;errEl.hidden=false}}
  if(errEl){errEl.hidden=true;errEl.textContent=''}
  if(!confirmed){
   showBranchErr('请先勾选确认框后再回退本地分支。')
   break
  }
  b.disabled=true
  try{
   const prevRec=extractBranchRecord(t,branchRecords,project.id)
   const res=await action({action:'rollbackBranch',task:t.id,confirm:true})
   const nextRec={
    branch:res?.result?.branch||prevRec?.branch||'',
    commit:res?.result?.commit||prevRec?.commit||'',
    at:prevRec?.at||null,
    rolledBack:true,
    rolledBackAt:res?.result?.rolledBackAt||Date.now()
   }
   branchRecords.set(project.id+':'+t.id,nextRec)
   dialog.close()
   await refresh(true)
   toast('已回退本地分支提交')
  }catch(err){
   showBranchErr(err.message)
  }finally{b.disabled=false}
  break
 }
 case 'toggleAnswer':
  answerOpen.set(id,answerOpen.get(id)!==true)
  draw();break
 case 'toggleError':
  errorOpen.set(id,errorOpen.get(id)!==true)
  draw();break
 case 'trace':{
  const open=b.getAttribute('aria-expanded')!=='true'
  traceOpen.set(id,open)
  b.setAttribute('aria-expanded',String(open))
  b.nextElementSibling.hidden=!open
  const basis=b.parentElement.nextElementSibling
  if(basis?.classList.contains('basis'))basis.hidden=open
  break
 }
 case 'log':showLog(r);break
 case 'executeReply':{
  const source = project.tasks.find(x=>x.runs.some(run=>run.id===id))
  if(!source || !r || !inConversation(source,room,conversationId)) { toast('请重新定位原回复'); break }
  executionDraft(source,r,selectedReply?.run===id ? selectedReply.text : '')
  selectedReply=null
  break
 }
 case 'takeSelection':{
  const field=$('#originalReply')
  const text=field.value.slice(field.selectionStart,field.selectionEnd).trim()
  if(!text || text.length>6000){$('#executionError').textContent='请先在原文中选中 1 至 6000 个字。';break}
  $('#replyExcerpt').value=text
  $('#executionError').textContent=''
  dialog.querySelector('.sourceExcerpt').open=false
  $('#replyExcerpt').focus()
  break
 }
 case 'reviewExecution':await reviewExecution(b);break
 case 'editExecution':drawExecutionForm();break
 case 'confirmExecution':await confirmExecution(b);break
 case 'sourceReply':revealOrigin(t);break
 case 'copy':await navigator.clipboard.writeText(r.answer);toast('已复制');break
 case 'share':
  transferring=r.id
  modal('转入项目群','<p>只分享下面这段内容，可删减后再发送。</p><textarea id="quote" rows="7">'+esc(r.answer)+'</textarea>',act('transfer','带入群聊','带入群聊','primary'));break
 case 'transfer':{
  const quote=$('#quote').value.trim()
  if(!quote)return toast('请保留要分享的内容')
  const author=runBy(transferring).agent
  dialog.close();roomChange('group');mode='chat'
  insert(other(author),(input.value ? input.value + '\n\n' : '') + '来自 '+names[author]+' 的摘录：\n'+quote+'\n\n');break
 }


      case 'continueGroup':
        go(t); ref = { id: t.id, label: '接着做', text: t.text }; mode = 'team'; lead = roster().lead
        tools(); input.focus(); break
      case 'replaceRetry': case 'retry': case 'handoff': case 'revise': {
        if (!t) { toast('原任务已失效，请重新选择'); break }
        const replacing = a === 'replaceRetry'
        if (replacing) { dialog.close(); a = 'retry' }
        go(t)
        if (!inConversation(t,room,conversationId)) break
        let replay
        if (a === 'retry') {
          const key = draftKey()
          const occupied = input.value || attached().length || ref || pluginDrafts.get(key) || vctChanges.has(key) ||
            (room === 'group' && (onceLocalAccess.has(project.id) || onceTeams.has(project.id) || visualState().prompt))
          if (occupied && !replacing) {
            modal('保留现在的草稿吗？','<p>恢复原任务会替换当前输入、附件、微调和本轮选择。不会自动发送，也不会恢复旧的写入授权。</p><p class="turnPrompt">' +
              esc(t.text.slice(0,280)) + '</p>',act('close','保留当前草稿','保留当前草稿','minor') +
              act('replaceRetry','替换为原任务','替换为原任务','primary',t.id))
            break
          }
          replay = replayDraft(t)
          vctChanges.delete(key)
          references.set(key,replay.refs)
          if (replay.plugins) pluginDrafts.set(key,replay.plugins)
          else pluginDrafts.delete(key)
          if (room === 'group') {
            onceLocalAccess.delete(project.id)
            onceTeams.delete(project.id)
            if (t.mode === 'visual') visualState().prompt = ''
          }
        }
        const savedCount = t.autonomous?.changes?.length || t.autonomous?.lastCandidate?.changes?.length || 0
        const savedLabel = t.autonomous?.changes?.length ? '基于上一版改动返工（' + savedCount + ' 个文件）' : savedCount ? '基于失败轮保留候选返工（' + savedCount + ' 个文件）' : '返工'
        ref = a === 'retry' ? (t.parent ? { id: t.parent, label: '接续', text: taskBy(t.parent)?.text || '' } : null) : { id: t.id, label: a === 'revise' ? (isAutoLike(t) ? savedLabel : '返工') : '交接', text: t.text }
        if (a === 'revise' && t.refs?.length) references.set(draftKey(), [...t.refs])
        if ((a === 'retry' || a === 'revise') && t.mode === 'visual' && t.visual) {
          const st = visualState()
          st.open = true; st.collapsed = false
          if (t.visual.entry) st.entry = t.visual.entry
          if (t.visual.pick) st.pick = structuredClone(t.visual.pick)
          st.lead = t.lead || 'antigravity'; st.peer = pickPeerAgent(st.lead, t.peer, state?.available)
          st.prompt = a === 'retry' ? t.text : (st.prompt || '请根据上一版修订：')
          renderVisualDock()
        }
        if ((a === 'retry' || a === 'revise') && t.mode === 'autonomous' && t.autonomous?.testSuite) {
          autoTests.set(project.id, {
            runner: t.autonomous.testSuite.runner || 'node-test',
            files: [...(t.autonomous.testSuite.files || [])],
            checks: { ...(t.autonomous.testSuite.checks || { typecheck: false, build: false }) },
            parallelDev: t.autonomous.parallelDev?.enabled ? normalizeParallelConfig({ enabled: true, peer: t.peer, workers: t.autonomous.parallelDev.workers.map(w => ({ agent: w.agent, scope: w.scope || '', files: [...(w.files || [])] })) }, state?.available) : defaultParallelCfg(),
            pageCheck: t.autonomous.pageCheck?.enabled ? { ...t.autonomous.pageCheck, targets: [...(t.autonomous.pageCheck.targets || [])] } : selectedAutoTests().pageCheck,
            confirmed: false
          })
        }
        if (t.teamConfig && a !== 'handoff') onceTeams.set(project.id, normalizeTeamConfig(t.teamConfig, state?.available))
        mode = a === 'handoff' ? 'chat' : t.mode
        const nextAgents = mode === 'team'
          ? { lead: roster().lead, peer: pickPeerAgent(roster().lead, t.peer, state?.available) }
          : resolveModeAgents({ mode, lead: t.lead, peer: t.peer, available: state?.available })
        peer = nextAgents.peer
        insert(a === 'handoff' ? peer : nextAgents.lead, a === 'retry' ? replay.text : a === 'revise' ? (input.value.trim() || '请根据上一版修订：') : '请接手上一个任务，')
        if (a === 'retry') toast(replay.needsTarget ? '已恢复文字，原微调已过期，请重新点选目标。' : '已恢复原任务，确认后发送')
        break
      }
      case 'steer': {
        const active = t?.runs.filter(r => r.status === 'running') || []
        if (!active.length) { toast('这一步已完成'); break }
        modal('调整当前任务方向', '<div class="steerForm"><label>发给<select id="steerTarget">' + active.map(r => '<option value="' + esc(r.id) + '">' + esc(names[r.agent]) + ' · ' + esc(r.role) + '</option>').join('') + '</select></label>' +
          '<label>补充要求<textarea id="steerMessage" maxlength="1000" rows="4" placeholder="例如：时间改到周日，其他信息保持原样。"></textarea></label>' +
          '<p class="quiet">将停止并重新发起当前步骤，可能新增一次调用。'+(t.mode==='team'?'其他成员继续工作，主持人会收到补充。':'保留原任务和输入框草稿，不增加文件权限。')+'</p><p role="alert" id="steerError"></p></div>',
          act('close', '取消', '取消', 'minor') + act('sendSteer', '发送补充', '发送补充', 'primary', t.id))
        $('#steerMessage').focus()
        break
      }
      case 'sendSteer': {
        const field = $('#steerMessage'), error = $('#steerError')
        if (!field.value.trim()) { error.textContent = '请先填写补充要求。'; field.focus(); break }
        b.disabled = true
        try {
          const pid=project.id, run=$('#steerTarget').value
          field.readOnly=true
          await action({ action: 'steer', task: id, run, text: field.value.trim() })
          if(pid!==project.id || !field.isConnected || !dialog.open)return
          if (field.isConnected) dialog.close()
          await refresh(true)
          if(pid===project.id) toast(taskBy(id)?.steering?.some(n=>n.runId===run)?'已记录新方向，进度见原任务。':'尚未读回补充，请检查原任务。')
        } catch (e) { error.textContent = e.message } finally { b.disabled = false; field.readOnly=false }
        break
      }
      case 'stop': clearQuestionState(project.id, id); await action({ action: 'stop', task: id }); await refresh(true); break
      case 'resumeTask': await action({ action: 'resume', task: id }); await refresh(true); toast('已从断点继续推进任务'); break
      case 'review':
        if (t && !inConversation(t,room,conversationId)) go(t)
        review(t); break
      case 'approve': case 'reject':
        b.disabled = true
        await action({ action: 'decide', task: t.id, decision: a })
        dialog.close(); await refresh(true); toast(a === 'approve' ? (isAutoLike(t) ? '已整批写回工程文件' : t.sandboxEdit ? '已写回工作区' : t.engineering ? '已写回工程文件' : '已写入新版本') : '已拒绝，文件未变'); break
      case 'confirmUndo': {
        if (t.sandboxEdit) {
          const list = t.sandboxEdit.changes || []
          modal('确认撤回工作区写回',
            `<p>确定要将绑定工作区的 ${list.length} 项文件改动恢复到写回前状态吗？</p>
    <div class="engPath">${esc(t.sandboxEdit.workspaceDir || '')}</div>
    <ul class="undoList">${list.map(c => '<li><span class="opTag ' + (c.op === 'create' ? 'create' : 'modify') + '">' + esc(c.op) + '</span><code>' + esc(c.path) + '</code></li>').join('')}</ul>`,
            act('review', '返回查看差异', '返回查看', 'minor', t.id) + act('undoEngineering', '确认撤回写回', '确认撤回写回', 'primary dangerBtn', t.id))
          break
        }
        if (isAutoLike(t)) {
          const list = t.autonomous?.changes || []
          modal('确认撤回整批工程写回',
            `<p>确定要整批撤回以下 ${list.length} 个文件的改动吗？修改文件将恢复原文，新建文件将被移除。</p>
    <div class="engPath">${esc(t.workspace || '')}</div>
    <ul class="undoList">${list.map(c => '<li><span class="opTag ' + c.op + '">' + (c.op === 'create' ? '移除新建' : '恢复原文') + '</span><code>' + esc(c.path) + '</code></li>').join('')}</ul>
    <p class="quiet">若写回后任意文件被外部修改过，服务端会拒绝整批撤回并保留当前内容。</p>`,
            act('review', '返回查看差异', '返回查看', 'minor', t.id) + act('undoEngineering', '确认整批撤回', '确认整批撤回', 'primary dangerBtn', t.id))
          break
        }
        const fullPath = engPath(t, true)
        modal('确认撤回工程写回',
          `<p>确定要将下方工程文件恢复为本次修改前的内容吗？</p>
   <div class="engPath">${esc(fullPath)}</div>
   <p class="quiet">若写回后该文件被外部或其他任务修改过，服务端会拒绝覆盖并保留当前内容。</p>`,
          act('review', '返回查看差异', '返回查看', 'minor', t.id) + act('undoEngineering', '确认撤回写回', '确认撤回写回', 'primary dangerBtn', t.id))
        break
      }
      case 'undoEngineering':
        b.disabled = true
        await action({ action: 'undoEngineering', task: t.id })
        dialog.close(); await refresh(true); toast(isAutoLike(t) ? '已整批撤回，工程已恢复' : '已撤回，工程文件已恢复'); break
      case 'edit': {
        const v = project.versions.at(-1)
        modal('编辑共享文件', '<h4>' + esc(project.file) + ' · v' + v.n + '</h4><textarea id="doc" rows="12" maxlength="32000">' + esc(v.content) + '</textarea><p class="quiet">可从文本文件导入内容。保存会生成新版本，进行中的旧版评审会被标记为过期。</p><input id="import" type="file" aria-label="导入文本" accept=".md,.txt,.json,.csv,.js,.ts,.vue,.css,.html,.py,.yaml,.yml">', act('save', '保存新版本', '保存新版本', 'primary', v.n))
        $('#import').onchange = async e => {
          const file = e.target.files[0], doc = $('#doc')
          if (!file) return
          if (file.size > 128000) { e.target.setCustomValidity('文件过大'); e.target.reportValidity(); return }
          const s = await file.text()
          if (s.length > 32000 || s.includes('\0')) { e.target.setCustomValidity('仅支持 32000 字以内的文本'); e.target.reportValidity(); return }
          e.target.setCustomValidity(''); doc.value = s
        }
        break
      }
      case 'save':
        await action({ action: 'publish', version: Number(id), content: $('#doc').value })
        dialog.close(); await refresh(true); toast('已保存新版本'); break
      case 'version': {
        const v = project.versions[Number(id) - 1]
        modal(project.file + ' · v' + v.n, `<pre>${esc(v.content)}</pre>${checks(v.checks)}<p class="quiet">${new Date(v.at).toLocaleString()} · ${names[v.by]}</p>`, act('download', '下载文件', icon('download') + '下载', 'minor', id) + (v.n < project.versions.length ? act('restore', '恢复为新版本', '恢复为 v' + (project.versions.length + 1), 'primary', id + ':' + project.versions.length) : '')); break
      }
      case 'restore': {
        const [source, version] = id.split(':').map(Number)
        await action({ action: 'restore', source, version })
        dialog.close(); await refresh(true); toast('已从 v' + source + ' 恢复，原版本均保留'); break
      }
      case 'external':
        modal('外部交接', '<p class="quiet">只保存交接单。复制到外部应用，完成后回这里粘贴结果。不会自动发送文件或启动视频生成。</p><textarea id="brief" maxlength="8000" rows="6" placeholder="输入任务要求、交付物和验收标准"></textarea>', act('template', '视频需求模板', '视频需求模板', 'minor') + act('out', '交给 Grok Bot', 'Grok Bot', 'primary', 'grokbot') + act('out', '交给 DHwork', 'DHwork', 'primary', 'dhwork'))
        break
      case 'template':
        $('#brief').value += '视频主题：\n受众与用途：\n时长与画幅：\n分镜和素材：\n文案、字幕、配乐：\n请先返回分镜和预估费用，确认后再生成。'; break
      case 'out': {
        const content = $('#brief').value.trim()
        if (!b.dataset.key) b.dataset.key = crypto.randomUUID()
        if (!content) { $('#brief').focus(); return }
        const result = await action({ action: 'send', mode: 'external', room: 'group', lead: id, text: content, key: b.dataset.key })
        dialog.close(); await refresh(true); go(taskBy(result.task)); break
      }
      case 'postBrief':
        modal('发送至已配置的 Grok Bot Routine', '<p class="quiet">仅发送以下内容和任务编号。触发后请在 Grok Bot 查看执行进度，再手动回填。</p><pre>' + esc(t.text) + '</pre>', act('dispatch', '确认发送', '确认发送', 'primary', id)); break
      case 'dispatch': dialog.close(); await action({ action: 'dispatch', task: id }); await refresh(true); break
      case 'brief': await navigator.clipboard.writeText('AgentHub #' + t.id.slice(0, 8) + '\n' + t.text); toast('交接单已复制，请到 ' + names[t.lead] + ' 发送'); break
      case 'receive':
        modal('回填 ' + names[t.lead] + ' 结果', '<p class="quiet">' + esc(titleFor(t)) + ' · #' + id.slice(0, 8) + '</p><textarea id="result" rows="8" maxlength="8000" placeholder="粘贴回复或交付说明"></textarea>', act('saveResult', '确认回填', '确认回填', 'primary', id)); break
      case 'saveResult':
        if (!$('#result').value.trim()) return $('#result').focus()
        await action({ action: 'receive', task: id, answer: $('#result').value.trim() })
        dialog.close(); await refresh(true); break
      case 'download': {
        const v = project.versions[Number(id) - 1], link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([v.content], { type: 'text/plain;charset=utf-8' }))
        link.download = 'v' + id + '-' + project.file; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 10000); break
      }
    }
  } catch (err) {
    if (dialog.open && ['approve','reject','undoEngineering'].includes(a)) {
      b.disabled = false
      let notice = dialog.querySelector('.decisionError')
      if (!notice) {
        notice = document.createElement('p')
        notice.className = 'problem decisionError'
        notice.setAttribute('role','alert')
        dialog.querySelector('footer').before(notice)
      }
      notice.textContent = err.message
      notice.scrollIntoView({block:'nearest'})
    } else {
      if (dialog.open) dialog.close()
      toast(err.message)
    }
    await refresh(true)
  }
})
document.addEventListener('input', e => {
  if (!project) return
  if (e.target.classList?.contains('questionInput')) {
    const { task: tid, qid } = e.target.dataset
    if (tid && qid) {
      setQuestionDraft(project.id, tid, qid, e.target.value)
      const card = e.target.closest('.questionCard')
      const sendBtn = card?.querySelector('.questionSendBtn')
      const qSt = getQuestionState(project.id, tid, qid)
      if (sendBtn) sendBtn.disabled = Boolean(qSt.submitting || offline || !e.target.value.trim())
      if (!qSt.error) card?.querySelector('.questionError')?.remove()
    }
    return
  }
  if (e.target.id === 'visualEntryInput') {
    const st = visualState()
    st.entry = e.target.value
    st.entryTouched = true
  } else if (e.target.id === 'visualPromptInput') {
    visualState().prompt = e.target.value
    updateVisualSubmitState()
  } else if (e.target.id === 'plugExecPrompt') {
    pluginExecState().prompt = e.target.value
  }
})
document.addEventListener('compositionstart', e => {
  if (e.target?.classList?.contains('questionInput')) {
    composingQuestionKey = e.target.dataset.qInput || '1'
  }
})
document.addEventListener('compositionend', e => {
  if (e.target?.classList?.contains('questionInput')) {
    composingQuestionKey = ''
    const { task: tid, qid } = e.target.dataset
    if (project && tid && qid) {
      setQuestionDraft(project.id, tid, qid, e.target.value)
      const sendBtn = e.target.closest('.questionCard')?.querySelector('.questionSendBtn')
      const qSt = getQuestionState(project.id, tid, qid)
      if (sendBtn) sendBtn.disabled = Boolean(qSt.submitting || offline || !e.target.value.trim())
    }
    if (deferredRefreshDraw) {
      deferredRefreshDraw = false
      draw(false)
    }
  }
})
document.addEventListener('change', async e => {
  if (e.target.id === 'visualTrustedConfirm' && project) {
    const st = visualState()
    st.trustedConfirm = Boolean(e.target.checked)
    st.error = ''
    renderVisualDock()
  } else if (e.target.id === 'visualStrictCheck' && project) {
    // Toggle per-project strict verification state and refresh dock status badge.
    const st = visualState()
    st.strict = Boolean(e.target.checked)
    renderVisualDock()
    $('#visualStrictCheck')?.focus?.()
  } else if (e.target.id === 'cmpBaseSelect') {
    artifactView.compareBase = e.target.value
    artifactView.compareFile = ''
    artifactView.comparePair = ''
    showArtifactsModal()
  } else if (e.target.id === 'cmpNextSelect') {
    artifactView.compareNext = e.target.value
    artifactView.compareFile = ''
    artifactView.comparePair = ''
    showArtifactsModal()
  } else if (e.target.id === 'visualLeadSelect' && project) {
    const st = visualState()
    st.lead = e.target.value
    st.peer = pickPeerAgent(st.lead, st.peer, state?.available)
    lead = st.lead; peer = st.peer
    renderVisualDock(); tools()
  } else if (e.target.id === 'visualPeerSelect' && project) {
    const st = visualState()
    if (isCouncilMember(e.target.value)) st.peer = e.target.value
    if (st.peer === st.lead) st.lead = pickPeerAgent(st.peer, '', state?.available)
    lead = st.lead; peer = st.peer
    renderVisualDock(); tools()
  } else if ((e.target.id === 'pw0Agent' || e.target.id === 'pw1Agent') && project) {
    // Keep independent 3rd reviewer distinct from both parallel workers and strictly inside council members.
    const w0 = $('#pw0Agent')?.value, w1 = $('#pw1Agent')?.value, rvEl = $('#pwPeer')
    if (rvEl && (!isCouncilMember(rvEl.value) || rvEl.value === w0 || rvEl.value === w1)) {
      rvEl.value = pickPeerAgent(w0, '', state?.available, [w1])
    }
  } else if (e.target.id === 'confirmAutoBox' && project) {
    const sel = selectedAutoTests()
    autoTests.set(project.id, { runner: sel.runner, files: sel.files, checks: sel.checks, parallelDev: sel.parallelDev, pageCheck: sel.pageCheck, confirmed: e.target.checked })
    tools()
  } else if (e.target.id === 'optParallelDev') {
    const box = $('#parallelDevBox')
    if (box) box.hidden = !e.target.checked
  } else if (e.target.id === 'optPageCheck') {
    const box = $('#pageCheckBox')
    if (box) box.hidden = !e.target.checked
  } else if (e.target.id === 'autoPluginsToggle' && project) {
    const next = Boolean(e.target.checked)
    try {
      await action({ action: 'projectSettings', autoPlugins: next })
      await refresh(true)
      if (dialog.open) showPlugins()
      toast(next ? '已启用当前项目的自动插件' : '已关闭当前项目的自动插件')
    } catch (err) { toast(err.message); await refresh(true); if (dialog.open) showPlugins() }
  }
})
document.addEventListener('keydown', e => {
  if (menu === 'plugins' && e.target.closest?.('#popover')) {
    if (e.key === 'Escape') { e.preventDefault(); pop(); tools(); input.focus(); return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = Array.from($('#popover').querySelectorAll('[data-action=togglePluginItem]:not(:disabled)'))
      if (items.length) {
        e.preventDefault()
        const cur = items.indexOf(document.activeElement)
        const next = cur === -1 ? 0 : (cur + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next].focus()
      }
      return
    }
  }
  if (e.target?.classList?.contains('questionInput')) {
    if (e.isComposing || e.keyCode === 229 || composingQuestionKey) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const { task: tid, qid } = e.target.dataset
      if (tid && qid) submitQuestionAnswer(tid, qid, e.target.value, 'text')
    }
    return
  }
  if (e.key === 'Escape') dismiss()
  if (e.key === 'Enter' && e.target.id === 'visualEntryInput' && !e.isComposing) { e.preventDefault(); startVisualPreview(); return }
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'visualPromptInput' && !e.isComposing) { e.preventDefault(); submitVisual(); return }
  if (e.key === 'Enter' && e.target.id === 'conversationTitle' && !e.isComposing) { e.preventDefault(); dialog.querySelector('[data-action=saveConversation]')?.click(); return }
  if (e.key === 'Enter' && e.target.id === 'projectName' && !e.isComposing) dialog.querySelector('[data-action=create]').click()
  if (e.key === 'Enter' && e.target.id === 'workspaceDir' && !e.isComposing) dialog.querySelector('[data-action=saveWorkspace]')?.click()
})
dialog.addEventListener('click', e => { if (e.target === dialog && e.offsetX < 0) dialog.close() })
dialog.addEventListener('close', () => {
  if (dialog.open) return
  if (activeModalKind === 'execution') activeExecution = null
  activeModalKind = ''
  if (project && freshResults.count(project.id,room,conversationId)) navigation()
})
document.addEventListener('visibilitychange',()=>{
  if (!document.hidden && project && freshResults.count(project.id,room,conversationId)) navigation()
})
window.__agenthubOpenDiagnostics = () => { if (project) showDiagnostics(true) }
window.__agenthubOpenUpdate = () => { if (project) showDiagnostics(true) }
window.__agenthubShellNotice = msg => { if (typeof msg === 'string' && msg) toast(msg) }
const continuity = mountContinuity({
  context:()=>({state,project,room,conversationId,viewGeneration,selected,modalKind:activeModalKind,offline}),
  act,esc,icon,when,roles:nativeNames,statuses,taskLocation,titleFor,rich,modal,toast,go,dismiss,freshResults,
  openAnswer:id=>{answerOpen.set(id,true);draw(false)},
  focusQuestion:focusQuestionCard,
  async refreshTarget(id) {
    if (busy || switching || composingQuestionKey) throw Error('请先完成正在进行的操作。')
    const prev = viewGeneration
    const same = project.id === id
    if (same) await refresh(true,id)
    else await switchProject(id)
    if (project.id !== id || viewGeneration !== prev + (same ? 0 : 1) || dialog.open ||
        syncCtrl.getState().connState !== 'live') throw Error('当前页面或连接已变化，请重新选择任务。')
  },
  restore:saved=>roomChange(saved.room,true,saved.conversationId,saved)
})
await refresh(true, localStorage.getItem('agenthub.activeProject') || '')
if (project) restoreRoom()
function startWelcome() {
  openWelcome({
    project, initial: state.setup, available: state.available, action, esc, avatar, labels: nativeNames, modal, dialog, refresh,
    openTask: async result => {
      if (result.id === project.id) await refresh(true)
      else await switchProject(result.id)
      const task = taskBy(result.task)
      if (task) go(task)
    }
  })
}
if (state?.setup?.first) startWelcome()
syncCtrl.start()

function renderUpdateSection() {
  const res = updateState.result
  let statusHtml = '<p class="quiet">仅在你手动点击下方按钮时查询 GitHub Releases 最新版本；不会自动联网、自动下载或静默覆盖程序。</p>'
  if (updateState.checking) {
    statusHtml = '<p class="quiet">正在检查 GitHub Releases 最新版本…</p>'
  } else if (res) {
    if (res.ok && res.hasUpdate) {
      statusHtml = `<div class="updateCard hasUpdate">
    <div class="row"><span class="tag approval">发现新版本 v${esc(res.latestVersion)}</span><small>当前 v${esc(res.currentVersion)}${res.publishedAt ? ' · ' + esc(res.publishedAt.slice(0, 10)) : ''}</small></div>
    ${res.notes ? `<pre class="updateNotes">${esc(res.notes)}</pre>` : ''}
    <div class="row"><a class="primary linkBtn" href="${esc(res.releaseUrl)}" target="_blank" rel="noopener noreferrer">${icon('download', 14)}前往发布页手动下载</a></div>
   </div>`
    } else if (res.ok) {
      statusHtml = `<div class="updateCard latest"><span class="tag done">已是最新版本</span><span>当前版本 v${esc(res.currentVersion)}（最新 v${esc(res.latestVersion)}） · 检查于 ${time(res.checkedAt || Date.now())}</span></div>`
    } else {
      statusHtml = `<div class="problem" style="margin:8px 0">${esc(res.error || '检查升级失败')}</div><p class="quiet"><a href="${esc(res.releaseUrl || 'https://github.com/Bniya-cn/AgentHub/releases')}" target="_blank" rel="noopener noreferrer">手动打开 GitHub Releases 发布页</a></p>`
    }
  }
  return `<div class="updateBox">
  <div class="rosterHeadRow"><h4>版本与手动升级检查（v${APP_VERSION}）</h4><button type="button" class="minor" data-action="checkUpdate"${updateState.checking ? ' disabled' : ''}>${icon('refresh', 14)}${updateState.checking ? '检查中…' : '手动检查升级'}</button></div>
  ${statusHtml}
 </div>`
}
function showInfoModal() {
  modal('成员与连接 · AgentHub ' + APP_VERSION,
    members.map(x => `<div class="person">${avatar(x)}<span>${names[x]}<small>${source[x]}${x === 'claude' && !isCouncilMember(x) ? ' · 仅生产执行' : ''}</small></span><span class="spacer"></span>${connection(x)}</div>`).join('') +
    '<p class="quiet">连接按本次启动后的实际回复显示。Cursor 使用本机 cursor-agent（Grok Build），不代表独立的 Grok Bot。若提示未登录，在终端运行 <code>cursor-agent login --device-code</code> 或 <code>agy login</code> 后重新发送。</p>' +
    '<p class="quiet">私聊独立保存。群内发送会向选中的服务提供任务和当前文件。点执行记录查看用量；实际扣费以各服务账单为准。</p>' +
    renderUpdateSection(),
    act('showDiagnostics', '打开依赖诊断', icon('shield', 14) + '依赖诊断', 'minor') + act('close', '关闭', '关闭', 'minor'),
    false, 'info')
}
async function showDiagnostics(autoFetch = true) {
  const renderBody = () => {
    const d = diagCache
    if (!d) {
      return '<p class="quiet">正在检测本机 Node.js、Git、数据目录与 AI 成员 CLI 状态…</p>' + renderUpdateSection()
    }
    const statusMap = { ok: ['已就绪', 'done'], warn: ['建议优化', 'queued'], missing: ['待配置', 'failed'] }
    const rows = (d.items || []).map(item => {
      const [lbl, cls] = item.members && item.status === 'ok' ? ['已发现', 'done'] : statusMap[item.status] || ['未知', 'queued']
      const membersHtml = item.members ? '<div class="diagMembers">' + Object.entries(item.members).map(([k, v]) => {
        const choice = state.modelSettings.project[k] || state.modelSettings.global[k]
        const probe = probes.get(k)
        const result = probe?.key === probeKey(k) ? probe : null
        const pending = probe?.status === 'running'
        const login = { codex: 'codex login', antigravity: 'agy login', cursor: 'cursor-agent login --device-code' }
        const hints = {
          running: '正在等待回复，最多 60 秒…', ok: '上次测试收到回复' + (result?.model ? ' · ' + result.model : ''),
          login: k === 'claude' ? '认证失败，请在接入向导检查 Claude Code 登录或服务配置。' : '请在终端运行 ' + login[k] + ' 后重试。',
          model: '当前模型不可用，请在「默认模型」换一个再试。', quota: '额度不足，请换成员或等额度恢复后重试。',
          timeout: '等待回复超时，请检查网络和登录状态后重试。', network: '网络或服务连接失败，请检查网络后重试。',
          busy: '请求过于频繁，请稍后重试。', failed: '未收到有效回复，请在终端检查 ' + v.cmd + ' 是否能独立运行。'
        }
        const status = v.ready ? result?.status : 'missing'
        const detail = v.ready ? (hints[status] || '已找到工具，尚未测试') : (v.hint || '未配置')
        return '<div class="diagMember ' + (status === 'ok' ? 'ready' : status && !pending ? 'missing' : '') + '">' + avatar(k) + '<div><b>' + esc(names[k] || v.label) + '</b> <small>' + esc(choice ? modelLabel(choice) : source[k]) + '</small><small class="probeHint" role="status">' + esc(detail) + '</small></div>' +
          (v.ready ? '<button type="button" class="minor" data-action="testConnection" data-id="' + k + '" aria-label="测试连接 ' + names[k] + '"' + (pending ? ' disabled' : '') + '>' + (pending ? '测试中…' : status ? '重新测试' : '测试连接') + '</button>' : '') + '</div>'
      }).join('') + '</div>' : ''
      const translatorHtml = item.translator ? '<div class="diagMembers">' + ((item.translator.allowed || []).map(opt => {
        const active = opt.agent === item.translator.agent
        const title = (names[opt.agent] || opt.agent) + (opt.pinnedModel ? ' · ' + opt.pinnedModel : '')
        const sub = active ? '当前后台翻译通道' + (opt.pinnedModel ? '（固定模型，不受模型设置影响）' : '') : (opt.ready ? '已授权本机 CLI，额度不足时可切换' : '未检测到本机工具')
        return '<div class="diagMember ' + (active && opt.ready ? 'ready' : opt.ready ? '' : 'missing') + '">' + avatar(opt.agent) + '<div><b>' + esc(title) + '</b><small class="probeHint">' + esc(sub) + '</small></div>' +
          (active ? '<span class="tag done">使用中</span>' : opt.ready ? '<button type="button" class="minor" data-action="switchTranslator" data-id="' + opt.agent + '">切换</button>' : '') + '</div>'
      }).join('')) + '</div>' : ''
      return `<div class="toolStatusRow"><span class="tag ${cls}">${lbl}</span><div class="diagItemBody"><strong>${esc(item.label)}</strong><small>${esc(item.detail)}</small>${item.hint ? `<small class="diagHint">指引：${esc(item.hint)}</small>` : ''}${membersHtml}${translatorHtml}</div></div>`
    }).join('')
    return `<div class="diagSummary ${d.status === 'ready' ? 'ok' : 'warn'}">
   <span class="tag ${d.status === 'ready' ? 'done' : 'approval'}">${d.status === 'ready' ? '本机检查通过' : '存在待配置项'}</span>
   <div><strong>${esc(d.summary)}</strong><small>AgentHub v${esc(d.version || APP_VERSION)} · ${esc(d.platform || '')}/${esc(d.arch || '')} · ${esc(d.nodeVersion || '')}</small></div>
  </div>
  <div class="toolStatusList">${rows}</div>
  ${renderUpdateSection()}`
  }
  modal('首次使用依赖诊断与升级', renderBody(),
    act('refreshDiagnostics', '重新检测本机依赖', icon('refresh', 14) + '重新检测', 'minor') + act('close', '关闭', '完成', 'minor'),
    true, 'diagnostics')
  if (autoFetch && !diagLoading) {
    diagLoading = true
    try {
      diagCache = await request('diagnostics?id=' + encodeURIComponent(project.id))
    } catch (err) {
      toast('依赖诊断读取失败：' + err.message)
    } finally {
      diagLoading = false
      if (dialog.open && activeModalKind === 'diagnostics') showDiagnostics(false)
    }
  }
}
function showPluginExecuteModal(prefill = null) {
  const st = pluginExecState()
  if (prefill && typeof prefill === 'object') {
    if (prefill.kind) st.kind = prefill.kind
    if (prefill.agent) st.agent = prefill.agent
    if (prefill.prompt !== undefined) st.prompt = prefill.prompt
  }
  const jobs = projectArtifactJobs()
  const running = jobs.find(j => j.status === 'running')
  const lastEnded = !running ? jobs[0] : null
  const kindMeta = artifactKindMeta(st.kind)
  const avail = state?.available || {}
  const modReady = state?.artifactsAvailable !== false
  const statusCard = running
    ? `<div class="pluginExecStatus running">
   <div class="row"><span class="tag running">执行中</span><strong>${esc(artifactKindMeta(running.kind).label)} · ${esc(names[running.agent] || running.agent)}</strong><span class="spacer"></span><small><span data-start="${running.startedAt}">${Math.max(0, Math.floor((Date.now() - running.startedAt) / 1000))} 秒</span></small></div>
   <p class="quiet">${esc(running.phase || '正在生成成果…')} · 主题：${esc(running.prompt.slice(0, 80))}</p>
   <div class="row">${act('cancelArtifactJob', '取消本次插件执行', icon('stop', 13) + '取消执行', 'minor danger', running.jobId)}</div>
  </div>`
    : lastEnded?.status === 'done' && lastEnded.artifact
      ? `<div class="pluginExecStatus done">
   <div class="row"><span class="tag done">已完成</span><strong>${esc(lastEnded.artifact.name || artifactKindMeta(lastEnded.kind).label)}</strong><span class="spacer"></span>${act('openArtifactDetail', '在成果中心查看该产物', '去成果中心查看', 'primary', lastEnded.artifact.id)}</div>
   <p class="quiet">${esc(lastEnded.artifact.summary || '成果已保存到当前项目的成果中心。')}</p>
  </div>`
      : lastEnded && (lastEnded.status === 'failed' || lastEnded.status === 'cancelled')
        ? `<div class="pluginExecStatus failed">
   <div class="row"><span class="tag failed">${lastEnded.status === 'cancelled' ? '已取消' : '执行失败'}</span><strong>${esc(artifactKindMeta(lastEnded.kind).label)} · ${esc(names[lastEnded.agent] || lastEnded.agent)}</strong></div>
   <p class="quiet errText">${esc(lastEnded.error || '本次执行未完成')}</p>
   <div class="row">${act('recoverArtifactJob', '恢复上次参数到输入框', '恢复参数', 'minor', lastEnded.jobId)}${act('retryArtifactJob', '按原参数立即重试', icon('refresh', 13) + '立即重试', 'primary', lastEnded.jobId)}</div>
  </div>`
        : ''
  const kindGrid = `<div class="execKindGrid" role="radiogroup" aria-label="插件类型">${ARTIFACT_KINDS.map(k => `<button type="button" role="radio" aria-checked="${st.kind === k.id}" class="execKindCard${st.kind === k.id ? ' picked' : ''}" data-action="pickExecKind" data-id="${esc(k.id)}"><strong>${esc(k.shortLabel)}</strong><small>${esc(k.label)}</small></button>`).join('')}</div>`
  const memberGrid = `<div class="execAgentRow" role="radiogroup" aria-label="执行成员">${members.map(m => `<button type="button" role="radio" aria-checked="${st.agent === m}" class="execAgentBtn${st.agent === m ? ' picked' : ''}" data-action="pickExecAgent" data-id="${esc(m)}">${avatar(m)}<span><strong>${esc(names[m])}</strong><small>${avail[m] ? '已配置' : '未配置'}</small></span></button>`).join('')}</div>`
  const body = `
  ${!modReady ? '<div class="problem">成果执行模块（artifacts.mjs）尚未加载，暂无法执行插件；模块就绪后刷新即可使用。</div>' : ''}
  ${statusCard}
  <h4>1. 选择成果类型</h4>
  ${kindGrid}
  <p class="quiet" style="margin-top:6px">${esc(kindMeta.hint)}</p>
  <h4>2. 选择执行成员</h4>
  ${memberGrid}
  <h4>3. 输入主题与具体要求</h4>
  <textarea id="plugExecPrompt" rows="4" maxlength="4000" placeholder="${esc(kindMeta.placeholder)}" aria-label="插件主题与要求">${esc(st.prompt)}</textarea>
  ${st.error ? `<div class="problem">${esc(st.error)}</div>` : ''}
  <p class="quiet">点击下方「执行插件」后才会在本机调用所选成员生成成果，执行期间可随时取消，失败时保留参数支持恢复重试。</p>
 `
  const canRun = modReady && !running && !st.submitting
  modal('执行插件 · 生成项目成果', body,
    act('openArtifacts', '打开成果中心', icon('package', 14) + '成果中心', 'minor') +
    act('close', '关闭', '关闭', 'minor') +
    `<button type="button" class="primary" data-action="runArtifactPlugin"${canRun ? '' : ' disabled'}>${icon('play', 14)}${st.submitting ? '提交中…' : running ? '执行中…' : '执行插件'}</button>`,
    true, 'pluginExec')
}
function showArtifactsModal() {
  if (artifactView.projectId && artifactView.projectId !== project.id) {
    artifactTextCache.clear()
    resetArtifactSelection(true)
  }
  artifactView.projectId = project.id
  const list = projectArtifacts()
  const jobs = projectArtifactJobs()
  const running = jobs.find(j => j.status === 'running')
  const failed = !running ? jobs.find(j => j.status === 'failed' || j.status === 'cancelled') : null
  const topBar = `<div class="artifactTopBar">
  <div class="pluginModeTabs" role="tablist" aria-label="成果中心视图">
   <button type="button" role="tab" aria-selected="${artifactView.mode === 'browse'}" class="${artifactView.mode === 'browse' ? 'picked' : ''}" data-action="artifactMode" data-id="browse">成果浏览 (${list.length})</button>
   <button type="button" role="tab" aria-selected="${artifactView.mode === 'compare'}" class="${artifactView.mode === 'compare' ? 'picked' : ''}" data-action="artifactMode" data-id="compare">${icon('compare', 12)}版本比较</button>
  </div>
  <div class="row">
   ${act('openPluginExec', '执行插件生成新成果', icon('play', 13) + '执行插件', 'primary')}
   ${act('refreshArtifacts', '刷新成果列表', icon('refresh', 13) + '刷新', 'minor')}
  </div>
 </div>`
  const jobBar = running
    ? `<div class="engBar ready">${icon('clock', 14)}<span>正在执行「${esc(artifactKindMeta(running.kind).label)}」· ${esc(names[running.agent] || running.agent)} · <span data-start="${running.startedAt}">${Math.max(0, Math.floor((Date.now() - running.startedAt) / 1000))} 秒</span></span>${act('cancelArtifactJob', '取消执行', '取消执行', 'textbtn danger', running.jobId)}</div>`
    : failed
      ? `<div class="engBar warn">${icon('warn', 14)}<span>上次「${esc(artifactKindMeta(failed.kind).shortLabel)}」${failed.status === 'cancelled' ? '已取消' : '失败'}：${esc(failed.error || '可恢复重试')}</span>${act('recoverArtifactJob', '恢复重试', '恢复重试', 'textbtn', failed.jobId)}</div>`
      : ''

  let mainHtml = ''
  const pendingFetches = []
  if (artifactView.mode === 'compare') {
    if (list.length < 2) {
      mainHtml = `<div class="artifactEmpty">${icon('compare', 24)}<strong>至少需要 2 份成果才能进行版本比较</strong><p class="quiet">执行插件生成新版本后，即可在此对比文件清单变化、文本行级差异与图片对照。</p>${act('openPluginExec', '去执行插件', icon('play', 14) + '执行插件', 'primary')}</div>`
    } else {
      if (!list.some(a => a.id === artifactView.compareNext)) artifactView.compareNext = list[0].id
      if (!list.some(a => a.id === artifactView.compareBase) || artifactView.compareBase === artifactView.compareNext) {
        const nextObj = list.find(a => a.id === artifactView.compareNext)
        const sameKind = list.find(a => a.id !== artifactView.compareNext && a.kind === nextObj?.kind)
        artifactView.compareBase = (sameKind || list.find(a => a.id !== artifactView.compareNext) || list[1]).id
      }
      const baseArt = list.find(a => a.id === artifactView.compareBase) || list[1]
      const nextArt = list.find(a => a.id === artifactView.compareNext) || list[0]
      const pairKey = baseArt.id + ':' + nextArt.id
      if (artifactView.comparePair !== pairKey) {
        artifactView.comparePair = pairKey
        artifactView.compareFile = ''
      }
      const cmp = compareArtifactVersions(baseArt, nextArt)
      const optHtml = cur => list.map(a => `<option value="${esc(a.id)}"${a.id === cur ? ' selected' : ''}>[${esc(artifactKindMeta(a.kind).shortLabel)}] ${esc(a.name || a.id)}${Number.isSafeInteger(a.version) ? ' · v' + a.version : ''} · ${esc(when(a.createdAt || Date.now()))}</option>`).join('')
      const statusLabel = { added: '新增', removed: '移除', modified: '变化', unchanged: '未变' }
      const statusCls = { added: 'create', removed: 'removed', modified: 'modify', unchanged: 'unchanged' }
      if (artifactView.compareFile && !cmp.rows.some(r => r.name === artifactView.compareFile && (r.diffableText || r.comparableImage))) {
        artifactView.compareFile = ''
      }
      if (!artifactView.compareFile) {
        const prefNames = [nextArt.previewFile, baseArt.previewFile].filter(n => typeof n === 'string' && n)
        const prefMod = prefNames.map(n => cmp.rows.find(r => r.name === n && r.status === 'modified' && (r.diffableText || r.comparableImage))).find(Boolean)
        const prefAny = prefNames.map(n => cmp.rows.find(r => r.name === n && (r.diffableText || r.comparableImage))).find(Boolean)
        const autoRow = prefMod || cmp.rows.find(r => r.status === 'modified' && (r.diffableText || r.comparableImage)) || prefAny || cmp.rows.find(r => r.diffableText || r.comparableImage)
        if (autoRow) artifactView.compareFile = autoRow.name
      }
      let fileDiffHtml = ''
      const selRow = cmp.rows.find(r => r.name === artifactView.compareFile)
      if (selRow?.diffableText) {
        const kA = project.id + ':' + baseArt.id + ':' + selRow.name
        const kB = project.id + ':' + nextArt.id + ':' + selRow.name
        if (artifactTextCache.has(kA) && artifactTextCache.has(kB)) {
          fileDiffHtml = `<div class="artifactDiffDetail"><div class="fileDiffHead"><strong>内容差异：</strong><code>${esc(selRow.name)}</code></div>${renderDiff(artifactTextCache.get(kA), artifactTextCache.get(kB))}</div>`
        } else {
          fileDiffHtml = '<p class="quiet">正在读取两个版本的文件内容进行行级比对…</p>'
          if (!artifactTextCache.has(kA)) pendingFetches.push([baseArt.id, selRow.name])
          if (!artifactTextCache.has(kB)) pendingFetches.push([nextArt.id, selRow.name])
        }
      } else if (selRow?.comparableImage) {
        fileDiffHtml = `<div class="artifactDiffDetail"><div class="fileDiffHead"><strong>图片并排对比：</strong><code>${esc(selRow.name)}</code></div>
     <div class="artifactImgCompare">
      <figure><figcaption>基线：${esc(baseArt.name || baseArt.id)}</figcaption><img data-auth-src="${artifactFileURL(baseArt.id, selRow.name)}" src="${artifactFileURL(baseArt.id, selRow.name)}" alt="基线版本"></figure>
      <figure><figcaption>对比：${esc(nextArt.name || nextArt.id)}</figcaption><img data-auth-src="${artifactFileURL(nextArt.id, selRow.name)}" src="${artifactFileURL(nextArt.id, selRow.name)}" alt="对比版本"></figure>
     </div></div>`
      }
      mainHtml = `<div class="artifactComparePickers">
    <label>基线版本<select id="cmpBaseSelect">${optHtml(baseArt.id)}</select></label>
    <label>对比版本<select id="cmpNextSelect">${optHtml(nextArt.id)}</select></label>
   </div>
   <div class="engSummary">
    <div class="engFact"><span>变更统计</span><strong>新增 ${cmp.counts.added} · 移除 ${cmp.counts.removed} · 变化 ${cmp.counts.modified} · 未变 ${cmp.counts.unchanged}</strong></div>
    <div class="engFact"><span>摘要对比</span><div>${cmp.summaryChanged ? `<div><small>基线：</small>${esc(baseArt.summary || '无')}</div><div><small>对比：</small>${esc(nextArt.summary || '无')}</div>` : `<span>${esc(nextArt.summary || '摘要一致')}</span>`}</div></div>
   </div>
   <div class="artifactDiffList">${cmp.rows.map(r => `<div class="artifactDiffRow${r.name === artifactView.compareFile ? ' picked' : ''}">
    <span class="opTag ${statusCls[r.status]}">${statusLabel[r.status]}</span>
    <code>${esc(r.name)}</code>
    <small>${r.baseFile ? formatBytes(r.baseFile.size) : '无'} → ${r.nextFile ? formatBytes(r.nextFile.size) : '无'}</small>
    ${r.diffableText || r.comparableImage ? act('compareArtifactFile', '对比该文件内容', r.comparableImage ? '对比图片' : '行级差异', 'textbtn', r.name) : ''}
   </div>`).join('')}</div>
   ${fileDiffHtml}`
    }
  } else {
    const filtered = artifactView.kind === 'all' ? list : list.filter(a => a.kind === artifactView.kind)
    const filterTabs = `<div class="pluginCatTabs artifactFilters" role="tablist" aria-label="按成果类型筛选">
   <button type="button" role="tab" aria-selected="${artifactView.kind === 'all'}" class="${artifactView.kind === 'all' ? 'picked' : ''}" data-action="artifactFilter" data-id="all">全部 (${list.length})</button>
   ${ARTIFACT_KINDS.map(k => {
      const cnt = list.filter(a => a.kind === k.id).length
      return `<button type="button" role="tab" aria-selected="${artifactView.kind === k.id}" class="${artifactView.kind === k.id ? 'picked' : ''}" data-action="artifactFilter" data-id="${esc(k.id)}">${esc(k.shortLabel)}${cnt ? ' (' + cnt + ')' : ''}</button>`
    }).join('')}
  </div>`
    if (!filtered.length) {
      artifactView.selectedId = ''
      artifactView.selectedFile = ''
      artifactView.fileForId = ''
      artifactView.htmlMode = 'sandbox'
      mainHtml = filterTabs + `<div class="artifactEmpty">${icon('package', 24)}<strong>${list.length ? '当前分类下暂无成果' : '当前项目尚未生成插件成果'}</strong><p class="quiet">${state?.artifactsAvailable === false ? '成果模块（artifacts.mjs）尚未加载，就绪后可在此浏览、预览下载与比较成果版本。' : '点击上方「执行插件」，选择成员、类型与主题即可产出成果并在此安全预览和下载。'}</p>${act('openPluginExec', '执行插件', icon('play', 14) + '执行插件', 'primary')}</div>`
    } else {
      const prevId = artifactView.selectedId
      if (!filtered.some(a => a.id === artifactView.selectedId)) artifactView.selectedId = filtered[0].id
      const cur = filtered.find(a => a.id === artifactView.selectedId) || filtered[0]
      const files = Array.isArray(cur.files) ? cur.files : []
      const defaultFile = resolveDefaultArtifactFile(cur)
      // Keep user's explicit file pick on refresh while staying on the same artifact; reset on artifact/filter/project change.
      const sameArtifact = cur.id === prevId && cur.id === artifactView.fileForId
      if (!sameArtifact || !artifactView.selectedFile || !files.some(f => f.name === artifactView.selectedFile)) {
        artifactView.selectedFile = defaultFile
        artifactView.fileForId = cur.id
        artifactView.htmlMode = 'sandbox'
      }
      const curFile = files.find(f => f.name === artifactView.selectedFile) || null
      let previewHtml = '<p class="quiet">该成果暂无可预览文件。</p>'
      if (curFile) {
        const modeKind = classifyArtifactPreview(curFile)
        const fUrl = artifactFileURL(cur.id, curFile.name)
        if (modeKind === 'safe-img') {
          previewHtml = `<div class="artifactMedia"><img data-auth-src="${fUrl}" src="${fUrl}" alt="${esc(curFile.name)}"></div>`
        } else if (modeKind === 'video') {
          previewHtml = `<div class="artifactMedia"><video controls preload="metadata" src="${fUrl}"></video></div>`
        } else if (modeKind === 'audio') {
          previewHtml = `<div class="artifactMedia"><audio controls src="${fUrl}"></audio></div>`
        } else if (modeKind === 'text' || modeKind === 'sandbox-html') {
          const cKey = project.id + ':' + cur.id + ':' + curFile.name
          if (artifactTextCache.has(cKey)) {
            const rawTxt = artifactTextCache.get(cKey)
            const clipped = rawTxt.length > 65536 ? rawTxt.slice(0, 65536) + '\n…（预览已按 64 KiB 上限截断，可点击下载查看完整文件）' : rawTxt
            if (modeKind === 'sandbox-html') {
              const safeDoc = sanitizeHtmlForSandbox(rawTxt)
              previewHtml = `<div class="artifactSandboxBar">
        <div class="pluginModeTabs">${act('artifactHtmlMode', '空权限沙箱静态预览', '沙箱预览', artifactView.htmlMode === 'sandbox' ? 'picked' : '', 'sandbox')}${act('artifactHtmlMode', '查看转义 HTML 源码', '查看源码', artifactView.htmlMode === 'source' ? 'picked' : '', 'source')}</div>
        <small>安全隔离：已禁止脚本执行与同源访问</small>
       </div>
       ${artifactView.htmlMode === 'source' ? `<pre class="artifactCode">${esc(clipped)}</pre>` : `<iframe class="artifactSandboxFrame" sandbox="" referrerpolicy="no-referrer" title="${esc(curFile.name)}" srcdoc="${esc(safeDoc)}"></iframe>`}`
            } else {
              previewHtml = `<pre class="artifactCode">${esc(clipped)}</pre>`
            }
          } else {
            previewHtml = '<p class="quiet">正在安全读取文件内容…</p>'
            pendingFetches.push([cur.id, curFile.name])
          }
        } else {
          previewHtml = `<div class="artifactBinaryCard">${icon('file', 22)}<div><strong>${esc(curFile.name)}</strong><small>${esc(curFile.mime || 'application/octet-stream')} · ${formatBytes(curFile.size)}</small><p class="quiet" style="margin:4px 0 0">该二进制文件不支持直接内联渲染，请点击下载在对应本地软件中查看。</p></div>${act('downloadArtifactFile', '下载 ' + curFile.name, icon('download', 14) + '下载文件', 'primary', cur.id + ':' + curFile.name)}</div>`
        }
      }
      mainHtml = filterTabs + `<div class="artifactGrid">
    <div class="artifactList">${filtered.map(a => `<button type="button" class="artifactItem${a.id === cur.id ? ' picked' : ''}" data-action="selectArtifact" data-id="${esc(a.id)}">
     <div class="artifactItemHead"><span class="tag done">${esc(artifactKindMeta(a.kind).shortLabel)}</span><strong>${esc(a.name || a.id)}</strong></div>
     <small>${esc((a.summary || '').slice(0, 72))}</small>
     <div class="artifactItemMeta"><span>${Number.isSafeInteger(a.version) ? 'v' + a.version + ' · ' : ''}${(a.files || []).length} 个文件</span><time>${esc(when(a.createdAt || Date.now()))}</time></div>
    </button>`).join('')}</div>
    <div class="artifactDetail">
     <div class="artifactDetailHead">
      <div><span class="tag done">${esc(artifactKindMeta(cur.kind).label)}</span><h3>${esc(cur.name || cur.id)}</h3><small>${Number.isSafeInteger(cur.version) ? 'v' + cur.version + ' · ' : ''}${esc(when(cur.createdAt || Date.now()))}</small></div>
      ${list.length >= 2 ? act('compareThisArtifact', '与其他成果版本比较', icon('compare', 13) + '版本比较', 'minor', cur.id) : ''}
     </div>
     ${cur.summary ? `<p class="quiet" style="margin:6px 0 10px">${esc(cur.summary)}</p>` : ''}
     <div class="artifactFiles">${files.map(f => `<div class="artifactFileRow${f.name === curFile?.name ? ' picked' : ''}">
      <button type="button" class="artifactFilePick" data-action="selectArtifactFile" data-id="${esc(f.name)}">${icon('file', 14)}<span>${esc(f.name)}</span>${f.name === defaultFile && files.length > 1 ? '<em class="artifactPreviewTag">预览</em>' : ''}<small>${formatBytes(f.size)}</small></button>
      ${act('downloadArtifactFile', '下载 ' + f.name, icon('download', 13) + '下载', 'textbtn', cur.id + ':' + f.name)}
     </div>`).join('')}</div>
     <div class="artifactPreview">${previewHtml}</div>
    </div>
   </div>`
    }
  }
  modal('成果中心 · ' + project.name, topBar + jobBar + mainHtml, act('close', '关闭', '关闭', 'minor'), true, 'artifacts')
  if (pendingFetches.length) {
    const pid = project.id
    const fresh = pendingFetches.filter(([aid, fn]) => {
      const k = pid + ':' + aid + ':' + fn
      if (artifactTextPending.has(k)) return false
      artifactTextPending.add(k)
      return true
    })
    if (fresh.length) {
      Promise.all(fresh.map(([aid, fn]) => fetchArtifactText(aid, fn).catch(err => {
        artifactTextCache.set(pid + ':' + aid + ':' + fn, '读取失败：' + err.message)
      }).finally(() => {
        artifactTextPending.delete(pid + ':' + aid + ':' + fn)
      }))).then(() => {
        if (project?.id === pid && dialog.open && activeModalKind === 'artifacts') showArtifactsModal()
      })
    }
  }
}
function showPublishBranch(t) {
  const defaultBranch = 'agenthub/' + t.id.slice(0, 8)
  modal('确认新建本地分支并提交',
    `<p class="quiet">该操作仅会在已关联的本机 Git 仓库中新建本地分支并提交本次已审批写回的改动，<strong>不会</strong>自动执行 <code>git push</code> 或修改远端仓库。</p>
  <div class="engPath currentWs">${esc(t.workspace || t.engineering || project.workspace || '')}</div>
  <label>新建本地分支名称<input id="branchNameInput" type="text" maxlength="80" value="${esc(defaultBranch)}" placeholder="agenthub/feature-name" autocomplete="off" spellcheck="false"></label>
  <label class="checkbox"><input type="checkbox" id="branchConfirmCheck"><strong>我已显式确认：仅在本地新建分支提交本次已审批成果（不推送远端）</strong></label>
  <p class="problem" id="branchErr" hidden></p>`,
    act('close', '取消', '取消', 'minor') + act('confirmPublishBranch', '确认新建本地分支并提交', icon('branch', 14) + '确认新建分支并提交', 'primary', t.id),
    false, 'branch')
  $('#branchNameInput')?.focus()
}
function showRollbackBranch(t) {
  const br = extractBranchRecord(t, branchRecords, project?.id)
  modal('确认回退本地分支提交',
    `<p class="quiet">确定要回退本次已提交的本地分支并恢复到发布前状态吗？此操作仅作用于本机 Git 仓库，不会影响远端分支。</p>
  <div class="engSummary">
   <div class="engFact"><span>目标分支</span><strong><code>${esc(br?.branch || '未知分支')}</code></strong></div>
   ${br?.commit ? `<div class="engFact"><span>提交哈希</span><strong><code>${esc(br.commit)}</code></strong></div>` : ''}
   <div class="engFact"><span>本地工程</span><strong>${esc(t.workspace || t.engineering || project.workspace || '')}</strong></div>
  </div>
  <label class="checkbox"><input type="checkbox" id="rollbackConfirmCheck"><strong>我已显式确认：回退该本地分支提交</strong></label>
  <p class="problem" id="branchErr" hidden></p>`,
    act('close', '取消', '取消', 'minor') + act('confirmRollbackBranch', '确认回退本地分支', icon('back', 14) + '确认回退本地分支', 'primary dangerBtn', t.id),
    false, 'branch')
}


function autonomousSteps(t) {
  const peerAgent = t.peer || other(t.lead)
  const steps = t.runs.map(r => [r.agent, r.role])
  const hasVerify = t.mode === 'visual' || Boolean(t.autonomous?.pageCheck?.enabled)
  if (!steps.length) return t.mode === 'visual' ? [[t.lead, '分工与实现'], [t.lead, '页面验收'], [peerAgent, '复核']] : [[t.lead, '探索'], [t.lead, '实现'], [peerAgent, '复核']]
  if (['queued', 'running'].includes(t.status)) {
    const phase = t.autonomous?.phase
    const last = t.runs.at(-1)
    if (phase === 'exploring' || phase === 'planning' || phase === 'consulting' || last.role.startsWith('探索') || last.role.startsWith('深入探索')) steps.push([t.lead, '实现'], ...(hasVerify ? [[t.lead, '页面验收']] : []), [peerAgent, '复核'])
    else if (phase === 'testing') steps.push([t.lead, '隔离测试'], ...(hasVerify ? [[t.lead, '页面验收']] : []), [peerAgent, '复核'])
    else if (phase === 'verifying') steps.push([t.lead, '页面验收'], [peerAgent, '复核'])
    else if (last.role.includes('实现') || last.role.includes('修订')) steps.push(...(hasVerify ? [[t.lead, '页面验收']] : []), [peerAgent, '复核'])
  }
  return steps
}
function engineeringSteps(t) {
  const peerAgent = t.peer || other(t.lead)
  const steps = t.runs.map(r => [r.agent, r.role])
  if (!steps.length) return [[t.lead, '实现'], [peerAgent, '复核']]
  if (['queued', 'running'].includes(t.status)) {
    const last = t.runs.at(-1)
    if (last.role === '实现' || last.role === '修订') steps.push([peerAgent, '复核'])
  }
  return steps
}
function route() {
  const el = $('#route'), t = focus()
  if (!t || room !== 'group') { el.replaceChildren(); delete el.dataset.route; return }
  const others = tasks().filter(x => x.id !== t.id && ['running', 'question', 'approval'].includes(x.status))
  const parallel = t.mode === 'parallel'
  const steps = t.starter && parallel ? [[t.lead, '方案一'], [t.peer, '方案二'], [t.lead, '合稿']] : isAutoLike(t) ? autonomousSteps(t) : t.engineering ? engineeringSteps(t) : t.mode === 'team' ? teamSteps(t) : t.peer ? [[t.lead, parallel ? '独立评审' : t.mode === 'write' && t.lead === 'claude' && !t.claudeOfficial ? '初稿' : '分工'], [t.peer, parallel ? '独立评审' : '复核'], [t.lead, parallel ? '汇总' : '修订']] : [[t.lead, t.mode === 'external' ? '手动交接' : t.mode === 'image' ? '生图' : '答复']]
  const activeQ = t.status === 'question' ? normalizeTaskQuestion(t.question) : null
  const html = `<div class="routeLine ${t.mode === 'team' || isAutoLike(t) || steps.length > 3 ? 'groupRun' : ''}">
 ${act(activeQ ? 'focusQuestion' : 'select', activeQ ? '定位待回答卡片' : '定位当前任务', badge(t) + icon('right', 12), 'jump', t.id)}
 ${isAutoLike(t) ? `<span class="routeFile" title="${esc(t.visual?.entry || t.workspace || '')}">${icon(t.mode === 'visual' ? 'target' : 'terminal', 12)}${t.visual?.entry ? esc(t.visual.entry) + ' · ' : ''}${esc(autoPhases[t.autonomous?.phase] || statuses[t.status])}${t.autonomous?.revisions ? ' · 修订' + t.autonomous.revisions : ''}</span>` : ''}
 ${t.engineering && engTarget(t) ? `<span class="routeFile" title="${esc(engPath(t, true))}">${icon('code', 12)}${esc(engTarget(t).name)}</span>` : ''}
 ${others.length ? act(others[0].status === 'question' ? 'focusQuestion' : 'select', '切换到另一项任务', '另 ' + others.length + ' 项', 'textbtn', others[0].id) : ''}
 ${steps.map(([a, label], i) => {
    const s = (t.imported ? t.runs.find(r => r.agent === a) : t.runs[i])?.status || (t.autonomous?.phase === 'testing' && label === '隔离测试' ? 'running' : t.autonomous?.phase === 'verifying' && label === '页面验收' ? 'running' : 'next')
    const sep = i === 0 ? '' : parallel && i === 1 ? icon('plus', 14) : '<i class="link"></i>'
    const desc = redirected(t, t.runs[i]) ? '按插话重做' : s === 'running' ? label + '中' : s === 'done' ? label : s === 'next' ? (['queued', 'running', 'question'].includes(t.status) ? '待' + label : label) : statuses[s]
    return sep + `<span class="station ${s}">${avatar(a)}<span>${names[a]}<small>${esc(desc)}${s === 'done' ? icon('check', 12) : ''}</small></span></span>`
  }).join('')}
 </div>`
  if (el.dataset.route !== html) {
    el.innerHTML = html; el.dataset.route = html
    const line = el.querySelector('.routeLine')
    if (t.mode === 'team' && line?.scrollWidth > line?.clientWidth) {
      const active = line.querySelector('.station.running') || line.querySelector('.station:last-child')
      if (active) line.scrollLeft = Math.max(0, active.getBoundingClientRect().right - line.getBoundingClientRect().right + 16)
    }
  }
}

function highlightOption() {
  const rows = $('#popover').querySelectorAll('[data-action=chooseRef]')
  rows.forEach((b, i) => b.setAttribute('aria-selected', String(i === option)))
  if (rows[option]) {
    input.setAttribute('aria-activedescendant', rows[option].id)
    rows[option].scrollIntoView({ block: 'nearest' })
  }
}
async function searchRefs(forced) {
  const end = input.selectionStart
  const match = input.value.slice(0, end).match(/(?:^|[\s，。；：、(（]|\p{Script=Han})(——|--|[@＠/$—–-])([^\s@＠]*)$/u)
  if (!forced && !match) { pop(); return }
  const trigger = forced || match[1], q = forced ? '' : match[2].toLowerCase()
  const skills = !['@', '＠'].includes(trigger)
  if (!skills && examples) { pop(); return }
  const posKey = draftKey()
  token = { start: forced ? end : end - match[2].length - trigger.length, end, key: draftKey() }
  const seq = ++lookup, box = $('#popover')
  candidates = []; option = 0; menu = 'references'; box.hidden = false
  box.innerHTML = '<div class="libHint">读取候选项…</div>'
  try {
    if (!library || library.id !== project.id || !q || (skills && !library.guideSources)) {
      const id = project.id
      const data = await request('catalog?id=' + encodeURIComponent(id) + (skills ? '&guides=1' : ''))
      if (seq !== lookup || posKey !== draftKey()) return
      library = { id, ...data }
    }
    const engMode = !skills && room === 'group' && mode === 'engineering'
    const add = (kind, name, label = name) => candidates.push({ kind, name, label })
    if (skills) {
      for (const s of library.guideSources || []) {
        if ((s.name+' '+s.label).toLowerCase().includes(q)) add('skill',s.name,s.label)
      }
      for (const s of library.skills) if (s.includes(q)) add('skill', s)
    } else if (engMode) {
      for (const path of library.files) if (path.toLowerCase().includes(q)) add('file', path)
      for (const a of members) if (names[a].toLowerCase().includes(q)) add('member', a, names[a])
      if (project.file.toLowerCase().includes(q)) add('document', project.file)
      for (const path of localFiles.get(draftKey())?.keys() || []) if (path.toLowerCase().includes(q)) add('upload', path)
    } else {
      if (room === 'group') for (const a of members) if (names[a].toLowerCase().includes(q)) add('member', a, names[a])
      if (project.file.toLowerCase().includes(q)) add('document', project.file)
      for (const path of library.files) if (path.toLowerCase().includes(q)) add('file', path)
      for (const path of localFiles.get(draftKey())?.keys() || []) if (path.toLowerCase().includes(q)) add('upload', path)
    }
    const ranking = x => x.label.toLowerCase().replace(/^codex-/, '').startsWith(q) ? 0 : 1
    if (q) candidates.sort((a, b) => ranking(a) - ranking(b))
    const count = candidates.length
    candidates = rankedReferences(candidates,q).slice(0, 60)
    if (!skills) { add('pickFiles', '', '选择本机文件…'); add('pickFolder', '', '选择项目文件夹…') }
    const header = skills ? '只读指南 · 可按名称或来源筛选' : engMode ? '工程文件 · 选 1 个修改目标' : room === 'group' ? '成员与文件' : '文件'
    const emptyHint = engMode && !project.workspace ? '当前项目未关联 Git 工程，请先在左侧点击「关联工程」。' : '没有匹配项'
    box.innerHTML = '<div class="libHint">' + header + ' · ' + count + (count > 60 ? '（显示前 60 项）' : '') + '</div>' +
      (count ? '' : '<div class="libHint">' + emptyHint + '</div>') +
      candidates.map((c, i) => '<button type="button" role="option" id="option-' + i + '" data-action="chooseRef" data-id="' + i + '" class="libOption" aria-label="' + esc(c.label) + '">' +
        (c.kind === 'member' ? avatar(c.name) : icon(c.kind === 'skill' ? 'layers' : c.kind === 'pickFolder' ? 'folder' : 'file', 16)) +
        '<span>' + esc(c.label) + '</span><small>' + (c.kind === 'member' ? '点名' : refKind[c.kind] || '') + '</small></button>').join('') +
      (library.limited && !skills ? '<div class="libHint">已到索引上限，可直接选择文件。</div>' : '')
    box.scrollTop = 0
    highlightOption()
  } catch { if (seq === lookup) { pop(); toast('无法读取引用列表，请重新打开。') } }
}
function showSharedResults() {
  const rows = [], key = draftKey()
  const add = (title, source, excerpt, ref) => rows.push({ title, source, excerpt, ref })
  for (const task of project.tasks.slice().reverse()) {
    if (task.room !== 'group') continue
    const item = (type, title, excerpt, agent) => add(title, when(task.at) + ' · ' + task.text.slice(0, 38), excerpt, { kind: 'result', name: task.id + '/' + type, agent })
    if (task.picture && task.status === 'done') item('picture', '生成图片 · Codex 可读原图', task.text)
    if (task.browse?.status === 'done') item('web', '网页 · ' + task.browse.title, task.browse.text)
    if (task.draft) item('draft', '草稿 · ' + project.file, task.draft)
    if (task.autonomous?.lastTest) item('tests', '测试报告', task.autonomous.lastTest.summary)
    task.autonomous?.changes?.forEach((c, i) => item('file/' + i, '代码 · ' + c.path, c.after))
    for (const r of task.runs.slice().reverse()) {
      if (r.status === 'done' && r.answer && !r.question && !r.helpRequest) item('run/' + r.id, (names[r.agent] || r.agent) + ' · ' + r.role, r.answer, r.agent)
    }
  }
  for (const art of projectArtifacts()) for (const f of art.files || []) {
    if (['text', 'sandbox-html'].includes(classifyArtifactPreview(f)) && f.size <= 65536)
      add(f.name, '成果中心 · ' + art.name, art.summary || art.name, { kind: 'upload', name: art.id + '/' + f.name, artifact: art.id, file: f.name })
  }
  modal('共享成果', '<p class="quiet">从当前项目群引用到下一条消息。每次最多 6 项，发送前可预览或移除。图片原图仅发给 Codex，其他成员收到文字说明。</p>' +
    (rows.length ? '<input id="shelfFilter" type="search" placeholder="搜索成员、标题或内容" aria-label="搜索共享成果"><div id="shelfRows"></div>' : '<p>还没有可引用的成果。项目群成员交付后会出现在这里。</p>') +
    '<p id="shelfNotice" role="status"></p>', act('close', '完成选择', '完成', 'primary'))
  if (!rows.length) return
  const box = $('#shelfRows'), filter = $('#shelfFilter'), notice = $('#shelfNotice')
  const drawRows = () => {
    const query = filter.value.trim().toLowerCase()
    box.innerHTML = rows.map(({ title, source, excerpt, ref }, index) => {
      if (query && ![title, source, excerpt].some(s => s?.toLowerCase().includes(query))) return ''
      const added = attached().some(v => v.name === ref.name && v.kind === ref.kind)
      return '<button type="button" class="shelfRow" title="' + esc(source) + '" value="' + index + '" ' + (added ? 'disabled' : '') + '>' + (ref.agent ? avatar(ref.agent) : icon('file', 20)) + '<span class="shelfText"><strong>' + esc(title) + '</strong><span>' + esc(excerpt?.slice(0, 110).replace(/[*#|]/g, '')) + '</span><small>' + esc(source) + '</small></span><b>' + (added ? '已引用' : '＋ 引用') + '</b></button>'
    }).join('') || '<p class="quiet">没有符合条件的成果。</p>'
  }
  filter.oninput = drawRows
  box.onclick = async e => {
    const btn = e.target.closest('.shelfRow')
    if (!btn || key !== draftKey()) return
    const { ref, title } = rows[Number(btn.value)]
    btn.disabled = true
    try {
      const row = ref.artifact ? { kind: 'upload', label: title, name: ref.name, body: await fetchArtifactText(ref.artifact, ref.file) } :
        await request('reference?' + new URLSearchParams({ id: project.id, kind: ref.kind, name: ref.name }))
      if (key !== draftKey() || !box.isConnected) return
      attachRef({ ...row, label: title })
      notice.textContent = '已引用 ' + attached().length + ' / 6 项'
      drawRows()
    } catch (err) { notice.textContent = err.message; btn.disabled = false }
  }
  drawRows()
  filter.focus()
}
function reviewMaterials(){
  const key=draftKey(), generation=viewGeneration, refs=attached(), choice=pluginState()
  const row=(id,label,detail)=>'<label class="materialRow"><input type="checkbox" value="'+id+'" checked><span>'+esc(label)+'<small>'+esc(detail)+'</small></span></label>'
  const list=choice.skills.map((s,i)=>row('p'+i,pluginLabelOf(s),'手动插件 · '+s)).join('')+
    refs.map((v,i)=>row('r'+i,v.label||v.name,(refKind[v.kind]||'附件')+' · '+new Blob([v.body||'']).size+' 字节')).join('')
  modal('整理本轮材料','<p class="quiet">勾选要保留的项目。取消勾选只从这条草稿移除，不影响原文件和已安装插件。</p><div id="materialList">'+list+'</div><p id="materialError" role="alert"></p>',
    act('close','取消','取消','minor')+'<button type="button" class="primary" id="keepSelection">应用选择</button>',false,'materials')
  const current=references.get(key)
  $('#keepSelection').onclick=()=>{
    if(busy||switching||loadingRefs||generation!==viewGeneration||draftKey()!==key||current!==references.get(key)||JSON.stringify(choice)!==JSON.stringify(pluginState())||pluginDrafts.isCurrent?.(key)===false){
      $('#materialError').textContent='草稿或选择已变化，请关闭后重新核对。'
      return
    }
    const kept=keepMaterials(choice,refs,Array.from(dialog.querySelectorAll('#materialList input:checked'),el=>el.value))
    if(choice.mode==='manual')pluginDrafts.set(key,kept.choice)
    references.set(key,kept.refs)
    dialog.close()
    tools()
    if(visualState().open)renderVisualDock()
    input.focus()
  }
}

function attachRef(v) {
  const items = attached()
  if (items.some(x => x.name === v.name && x.kind === v.kind)) return
  if (v.kind === 'skill' && guideConflict(v.name,items)) throw Error('已引用同名指南。请先移除原来的选择，再切换来源。')
  if (items.length >= 6) throw Error('每次最多引用 6 项')
  if (new Blob([...items, v].map(x => x.body)).size > 98304) throw Error('引用合计限 96 KiB')
  references.set(draftKey(), [...items, v])
  // Avoid duplicating a skill already selected via the toolbar plugin picker.
  if (v.kind === 'skill') {
    const cur = pluginDrafts.get(draftKey())
    if (cur?.skills?.includes(v.name)) {
      const left = cur.skills.filter(x => x !== v.name)
      pluginDrafts.set(draftKey(), { ...cur, skills: left })
    }
  }
  tools()
}
async function localRef(file, name) {
  if (file.size > 65536) throw Error('文件超过 64 KiB')
  const body = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  if (!body.trim() || body.includes('\0')) throw Error('请选择非空文本文件')
  return { kind: 'upload', name, body }
}
async function chooseReference(index) {
  const item = candidates[index], pos = token, generation = viewGeneration
  if (!item || pos.key !== draftKey()) return
  const { kind, name } = item
  if (kind === 'skill' && guideConflict(name,attached())) { toast('已引用同名指南。请先移除原来的选择，再切换来源。'); return }
  pop()
  input.setRangeText('', pos.start, pos.end, 'end')
  input.focus()
  updateSend()
  if (kind === 'member') {
    if (mode === 'team') mode = 'chat'
    insert(name, input.value)
    return
  }
  if (kind === 'pickFiles' || kind === 'pickFolder') {
    uploadTarget = pos.key
    const picker = $('#' + kind)
    picker.value = ''; picker.click(); return
  }
  loadingRefs++; updateSend()
  try {
    const row = kind === 'upload' ? await localRef(localFiles.get(draftKey()).get(name), name) :
      await request('reference?' + new URLSearchParams({ id: project.id, kind, name }))
    if (pos.key === draftKey() && generation === viewGeneration) attachRef(row)
  } finally { loadingRefs--; updateSend() }
}
input.addEventListener('compositionend', () => searchRefs())
for (const el of [$('#pickFiles'), $('#pickFolder')]) el.onchange = async () => {
  const key = uploadTarget
  if (key !== draftKey()) return
  const files = new Map()
  for (const file of el.files) {
    const path = file.webkitRelativePath || file.name
    if (path.split('/').some(x => x.startsWith('.') || /^(node_modules|dist|build|target|out|coverage|vendor|__pycache__)$/i.test(x)) ||
      /(?:^|[\/._-])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?key)(?:[._-]|$)/i.test(path) ||
      !/\.(?:[cm]?[jt]sx?|vue|svelte|html?|css|less|s[ac]ss|mdx?|txt|py|json[c5]?|ya?ml|toml|csv|rs|go|java|kt|swift|dart|rb|sh|sql|xml|php|c|cpp|h|lua|graphql)$/i.test(path)) continue
    files.set(path, file)
  }
  if (!files.size) return toast('没有可引用的文本或代码文件')
  if (el.id === 'pickFolder') {
    localFiles.set(key, files)
    input.focus(); searchRefs('@')
    return
  }
  loadingRefs++; updateSend()
  try {
    for (const [name, file] of files) {
      const row = await localRef(file, name)
      if (draftKey() !== key) return
      attachRef(row)
    }
  } catch (e) { toast(e.message) } finally { loadingRefs--; updateSend() }
}


function teamSteps(t) {
  if (t.imported) return t.runs.map(r => [r.agent, r.role.split(' · ')[0]])
  const steps = t.runs.map(r => [r.agent, r.role])
  const single = t.teamConfig?.seats.length === 1
  if (!steps.length) return [[t.lead, t.status === 'question' ? '等你回答' : single ? '独立完成' : '主持']]
  if (!single && t.status === 'running' && !['汇总', '提交草稿'].includes(steps.at(-1)[1])) {
    steps.push([t.lead, t.teamConfig?.draft ? '提交草稿' : '汇总'])
  }
  return steps
}
function modelLabel(choice) {
  if (!choice || (!choice.model && !choice.effort)) return '按任务自动选择'
  return [choice.model || '跟随默认', choice.effort ? effortLabels[choice.effort] : ''].filter(Boolean).join(' · ')
}
function showModels(forThread = false) {
  const cfg = state.modelSettings, pid = project.id
  const member = room, cid = conversationId, generation = viewGeneration
  const own = project.conversationModels?.[cid || member]
  const threadAvailable = member !== 'group'
  const draft = { global: structuredClone(cfg.global), project: structuredClone(cfg.project),
    conversation: own ? {[member]:{model:own.model,...(own.effort ? {effort:own.effort} : {})}} : {} }
  let scope = forThread && threadAvailable ? 'conversation' : Object.keys(cfg.project).length ? 'project' : 'global'
  const original = { codex: '按任务选择 · 工作群用 GPT-6.3 Astra', claude: state.setup?.agents?.claude?.provider === 'deepseek' ? 'DeepSeek Flash · 1M' : '跟随 Claude Code 默认', cursor: '跟随 Cursor 默认', antigravity: '按任务选择 · 工程用 Neon XHigh' }
  modal(threadAvailable ? '模型与生效范围' : '默认模型', '<div class="modelTabs"><button type="button" value="global">全局默认</button><button type="button" value="project">仅此项目</button>' +
    (threadAvailable ? '<button type="button" value="conversation">仅此对话</button>' : '') + '</div>' +
    '<p id="modelScope" class="quiet"></p><div id="modelRows"></div><p class="modelNote">保存后用于新任务。进行中和等你回答的任务沿用原模型。可用性以成员账号为准。</p><div id="modelError" role="alert"></div>',
    '<button type="button" id="resetModels" class="textbtn">恢复默认</button>' + act('close', '取消', '取消', 'minor') + '<button type="button" id="saveModels" class="primary">保存设置</button>', false, 'models')
  const tabs = dialog.querySelectorAll('.modelTabs button'), box = $('#modelRows'), save = $('#saveModels'), reset = $('#resetModels'), error = $('#modelError')
  const option = (value, label, selected) => '<option value="' + esc(value) + '"' + (value === selected ? ' selected' : '') + '>' + esc(label) + '</option>'
  const render = () => {
    const local = scope !== 'global', personal = scope === 'conversation'
    for (const b of tabs) b.setAttribute('aria-pressed', String(b.value === scope))
    $('#modelScope').textContent = personal ? names[member] + ' · ' + threadTitle(currentConversation()) + '。这次只保存当前对话的选择。' : local ? '仅用于「' + project.name + '」，未指定的成员跟随全局。' : '适用于所有项目，项目单独指定的模型优先。'
    const cc = state.setup?.agents?.claude
    error.textContent = (!local || !cc?.api) && cc?.discoveryError || ''
    reset.textContent = personal ? '跟随项目' : local ? '全部跟随全局' : '恢复原设置'
    box.innerHTML = (personal ? [member] : members).map(agent => {
      const chosen = draft[scope][agent], base = personal ? privateModelChoice(cfg,{},member,cid) : draft.global[agent]
      const fallback = personal ? '跟随项目 · ' + modelLabel(base) : local ? '跟随全局 · ' + (base ? modelLabel(base) : original[agent]) : original[agent]
      const label = local && state.setup?.agents[agent]?.api ? apiNames[agent] : nativeNames[agent] + (agent === 'claude' ? ' · ' + (state.setup?.agents?.claude?.provider === 'deepseek' ? 'DeepSeek' : 'Anthropic') : '')
      const provider = local && state.setup?.agents[agent]?.api
      const available = (local ? cfg.choices : cfg.globalChoices || cfg.choices)[agent] || []
      const stale = personal && chosen?.model && !available.includes(chosen.model)
      const options = (provider && !personal ? '' : option('',fallback,chosen?.model || '')) +
        (stale ? option(chosen.model,'已不可用 · ' + chosen.model,chosen.model) : '') + available.map(m => option(m,m,chosen?.model)).join('')
      if (stale) error.textContent = '原模型已不可用，请重新选择或跟随项目。'
      const claudeMap = local ? (cfg.claudeEfforts || {}) : (cfg.globalClaudeEfforts || {})
      const claudeEffectiveModel = chosen?.model || (local ? base?.model : '') || ''
      const claudeLevels = agent === 'claude' && !provider ? (Object.hasOwn(claudeMap, claudeEffectiveModel) ? claudeMap[claudeEffectiveModel] : claudeMap[''] || []) : []
      const claudeEffortFallback = personal ? '跟随成员默认' : local && base?.effort && claudeLevels.includes(base.effort) ? '跟随全局 · ' + effortLabels[base.effort] : '跟随 Claude Code 默认'
      const effort = agent === 'codex' && chosen?.model && !provider
        ? '<label class="thinkLevel">思考强度<select id="modelEffort" data-effort="codex">' + option('', '跟随任务', chosen.effort || '') + cfg.efforts.map(v => option(v, effortLabels[v], chosen.effort)).join('') + '</select></label>'
        : agent === 'claude' && !provider && claudeLevels.length && (!personal || chosen?.model)
          ? '<label class="thinkLevel">思考强度<select id="claudeEffort" data-effort="claude">' + option('', claudeEffortFallback, chosen?.effort || '') + claudeLevels.map(v => option(v, effortLabels[v], chosen?.effort || '')).join('') + '</select></label>'
          : ''
      return '<div class="modelLine"><label for="choose-' + agent + '">' + avatar(agent) + esc(label) + '</label><select id="choose-' + agent + '" data-model="' + agent + '">' + options + '</select>' + effort + '</div>'
    }).join('')
  }
  for (const b of tabs) b.onclick = () => { scope = b.value; render() }
  reset.onclick = () => { draft[scope] = {}; render() }
  box.onchange = e => {
    const agent = e.target.dataset.model, effortAgent = e.target.dataset.effort, value = e.target.value
    if (agent) {
      if (value) {
        const next = { ...draft[scope][agent], model: value }
        if (agent === 'claude') {
          const cmap = scope !== 'global' ? (cfg.claudeEfforts || {}) : (cfg.globalClaudeEfforts || {})
          const allowed = Object.hasOwn(cmap, value) ? cmap[value] : (cmap[''] || [])
          if (next.effort && !allowed.includes(next.effort)) delete next.effort
        }
        draft[scope][agent] = next
      } else {
        if (agent === 'claude' && scope !== 'conversation' && draft[scope][agent]?.effort) {
          const next = { ...draft[scope][agent] }
          delete next.model
          const cmap = scope !== 'global' ? (cfg.claudeEfforts || {}) : (cfg.globalClaudeEfforts || {})
          const effectiveModel = scope === 'project' ? (draft.global.claude?.model || '') : ''
          const allowed = Object.hasOwn(cmap, effectiveModel) ? cmap[effectiveModel] : (cmap[''] || [])
          if (allowed.includes(next.effort)) draft[scope][agent] = next
          else delete draft[scope][agent]
        } else delete draft[scope][agent]
      }
      if (agent === 'claude' && scope === 'global' && draft.project.claude && !draft.project.claude.model && draft.project.claude.effort) {
        const pmap = cfg.claudeEfforts || {}
        const effModel = draft.global.claude?.model || ''
        const allowed = Object.hasOwn(pmap, effModel) ? pmap[effModel] : (pmap[''] || [])
        if (!allowed.includes(draft.project.claude.effort)) delete draft.project.claude
      }
      if (agent === 'codex' || agent === 'claude') { render(); $('#choose-' + agent).focus() }
    } else if (effortAgent) {
      const cur = { ...draft[scope][effortAgent] }
      if (value) cur.effort = value
      else delete cur.effort
      if (cur.model || cur.effort) draft[scope][effortAgent] = cur
      else delete draft[scope][effortAgent]
    }
  }
  save.onclick = async () => {
    save.disabled = true
    try {
      if (generation !== viewGeneration || pid !== project.id) throw Error('项目或对话已切换，请重新选择。')
      if (scope === 'conversation') {
        if (draft.conversation[member]?.model && !cfg.choices[member]?.includes(draft.conversation[member].model)) {
          throw Error('原模型已不可用，请重新选择或跟随项目。')
        }
        await action({id:pid, action:'conversationModelSettings',room:member,...(cid ? {conversationId:cid} : {}),choice:draft.conversation[member] || null})
        const current = draft.conversation[member]
        await refresh(true)
        const saved = project.conversationModels?.[cid || member]
        if (saved?.model !== current?.model || saved?.effort !== current?.effort) throw Error('没有读回这次模型选择，请刷新后检查。')
        dialog.close()
        toast(current ? '只对当前对话的新消息生效' : '当前对话已恢复跟随项目')
        return
      }
      for (const key of ['global', 'project']) {
        if (JSON.stringify(draft[key]) !== JSON.stringify(cfg[key])) await action({ id: pid, action: 'modelSettings', scope: key, models: draft[key] })
      }
      dialog.close(); await refresh(true); toast('默认模型已保存，下次发送时生效')
    } catch (e) { error.textContent = e.message } finally { save.disabled = false }
  }
  render()
}
function showRoster() {
  const cfg = roster()
  const prefs = project?.pluginStatus?.rolePreferences || defaultRoleFocus
  modal('项目分工', '<div class="roster"><p class="quiet">' + esc(project.name) + ' · 工作群</p>' +
    '<label class="chooseLead">主持人<select id="leadChoice" aria-label="主持人">' + (!cfg.lead ? '<option value="" selected disabled>请选择主持人</option>' : '') + COUNCIL_MEMBERS.map(a => '<option value="' + a + '" ' + (cfg.lead === a ? 'selected' : '') + '>' + names[a] + '</option>').join('') + '</select></label>' +
    '<div class="strategies"><label><input name="strategy" type="radio" value="auto" ' + (cfg.strategy === 'auto' ? 'checked' : '') + '>按需分工<small>只找需要的人，也可独立交付</small></label>' +
    '<label><input name="strategy" type="radio" value="all" ' + (cfg.strategy === 'all' ? 'checked' : '') + '>全员参与<small>选中的成员都要有产出</small></label></div>' +
    '<div class="rosterHeadRow"><h4>参与成员和擅长方向</h4>' + act('applyRolePreset', '按已连接的服务推荐分工', '套用推荐分工', 'textbtn') + '</div><p class="quiet">方向仅供参考，你在消息里的具体要求优先。' + (isCouncilMember('claude') ? 'Claude Code 可主持、分工和复核。成员用英文交接，进度、提问和总结用中文。' : 'DeepSeek 仅参与生产执行，不担任主持或评审。') + '</p>' +
    members.map(a => {
      const seat = cfg.seats.find(x => x.agent === a)
      const ph = a === 'claude' ? defaultRoleFocus.claude : (prefs[a] || '自由发挥')
      const curAcc = onceLocalAccess.get(project.id) || project.localAccess || (project.workspace ? 'workspace-write' : 'isolated')
      const normAcc = curAcc === 'codex-write' ? 'workspace-write' : curAcc
      return '<div class="seat"><label><input type="checkbox" data-agent="' + a + '" ' + (seat ? 'checked' : '') + '>' + avatar(a) + '<span>' + names[a] + (a === 'claude' && !isCouncilMember(a) ? ' <em class="roleHintTag">仅执行</em>' : '') + '</span></label><input type="text" aria-label="' + names[a] + ' 擅长方向" data-focus="' + a + '" value="' + esc(seat?.focus) + '" maxlength="100" placeholder="' + esc(ph) + '"></div>'
    }).join('') + '<label class="chooseLead rosterLocalAccess">本机文件权限<select id="localAccessChoice" aria-label="本机文件权限"><option value="workspace-write" ' + (((onceLocalAccess.get(project.id) || project.localAccess) === 'workspace-write' || (onceLocalAccess.get(project.id) || project.localAccess) === 'codex-write') ? 'selected' : '') + '>工作区沙盒可写（除 Claude 外全员可写，经审批回写）</option><option value="read" ' + ((onceLocalAccess.get(project.id) || project.localAccess) === 'read' ? 'selected' : '') + '>工作区只读（不改硬盘）</option><option value="isolated" ' + ((onceLocalAccess.get(project.id) || project.localAccess) === 'isolated' ? 'selected' : '') + '>严格无盘隔离</option></select></label><p class="quiet">已绑定工作区的项目默认在沙盒副本内协作，未改文件直接完成，有改动则呈现 Diff 经你批准写回并支持撤回；未绑定工作区时自动降级无盘隔离，绝不越权访问主目录。</p><label class="deliver"><input type="checkbox" id="draftChoice" ' + (cfg.draft ? 'checked' : '') + '>提交文件草稿<small>交付完整的 ' + esc(project.file) + '，经你确认后保存新版本。</small></label><p class="quiet">需要图片时，在群里说“让 Codex 生图”并确认才会调用 Codex 生图；也可只发消息对比 Nano Banana 3 与 GPT 2.6 方案（未接入接口不会假装调用）。</p></div>',
    act('useTeam', '仅本次使用', '仅本次使用', 'minor') + act('saveTeam', '保存为项目默认', '保存为项目默认', 'primary'))
  const mark = () => {
    for (const c of dialog.querySelectorAll('[data-agent]')) {
      c.disabled = c.dataset.agent === $('#leadChoice').value
      if (c.disabled) c.checked = true
    }
  }
  $('#leadChoice').onchange = mark; mark()
}
async function applyRoster(actionName) {
  if (!isCouncilMember($('#leadChoice').value)) { toast('请先选择一位主持人'); return }
  const seats = Array.from(dialog.querySelectorAll('[data-agent]:checked'), c => ({
    agent: c.dataset.agent, focus: dialog.querySelector('[data-focus="' + c.dataset.agent + '"]').value.trim()
  }))
  const cfg = normalizeTeamConfig({ lead: $('#leadChoice').value, seats, draft: $('#draftChoice').checked, strategy: dialog.querySelector('input[name=strategy]:checked').value }, state?.available)
  const nextLocalAccess = $('#localAccessChoice')?.value
  if (actionName !== 'saveTeam' && nextLocalAccess && nextLocalAccess !== project.localAccess) return toast('权限由整个项目共享，请保存为项目默认。')
  if (actionName === 'saveTeam') {
    await action({ action: 'teamSettings', teamConfig: cfg })
    if (nextLocalAccess && nextLocalAccess !== project.localAccess) {
      await action({ action: 'projectSettings', localAccess: nextLocalAccess })
    }
    onceTeams.delete(project.id); onceLocalAccess.delete(project.id); await refresh(true)
  } else {
    onceTeams.set(project.id, cfg)
    onceLocalAccess.delete(project.id)
  }
  dialog.close()
  if (room !== 'group') roomChange('group')
  mode = 'team'; lead = cfg.lead; peer = pickPeerAgent(lead, peer, state?.available); dismiss(); draw(); input.focus()
  toast(actionName === 'saveTeam' ? '已保存到当前项目' : '仅下一次工作群任务使用这套分工')
}
