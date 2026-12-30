// Hive v1 Formal Desktop Shell
// Connects strictly to injected window.hiveService (zero offline simulation).
// Preserves mountDesktop(host, service) -> { ready, refresh, destroy, getState }.

import {
  toTimeline,
  toDraftView,
  checkedOriginals,
  decisionRequest,
  buildProposeRequest,
  reviewCard,
  matchesReview,
  classifyNodeOutcome,
  hasEvidenceGapOrConflict,
  canCorrectDecisionNode,
  buildCorrectDecisionRequest,
} from './projection.js'
import {
  icon,
  esc,
  fmtStamp,
  formatElapsed,
  parseTime,
  resolvePlanStrategies,
  renderStrategyBadge,
  renderPlanGantt,
  bindTimelineGeometry,
} from './timeline/timeline.js'
import { attachCode } from './code-panel.js'
import { syncSurface, attachChat } from './a2ui.js'
import { mountExecution } from './execution.js'
import { applyPreferences, mountPreferences, preferences, setAppearance } from './preferences.js'
import { exampleButtons, parentOf, renderPortfolio, strategyPanel } from './portfolio.js'
import { excerpt, renderMarkdown } from './markdown.js'
import { formatTokens, projectGoal, renderActivity, renderSteps, resultName } from './flow.js'

const UI_STORAGE_KEY = 'hive.desktop.ui.v1'
const CREATE_SLOT = UI_STORAGE_KEY + '.goal.'
const EDIT_RECEIPT = UI_STORAGE_KEY + '.accepted.'
const estimate = (m) =>
  Number.isFinite(m) && m > 0 ? `约 ${m} 分钟` : '估时待补充'

function totalDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes<=0) return ''
  return minutes%1440===0 ? `${minutes/1440} 天（${minutes} 分钟）` : `${minutes} 分钟`
}

// Keep the service in charge of matching free replies and conditions.
// A definitive refusal is editable and does not consume the decision.
function serviceMessage(error, fallback) {
  const code = [error?.code, error?.message].join(' ')
  if (/\bSTAGE_DEPENDENCY\b/.test(code)) return '前置阶段尚未完成或签收，请先处理前置阶段。'
  if (/\bSTAGE_ALREADY_PLANNED\b/.test(code)) return '这个阶段已有计划，请刷新查看已有安排，避免重复创建。'
  if (/\bPLAN_BUSY\b/.test(code)) return '计划正在运行，暂不能删除或归档。请等运行结束后再试。'
  if (/\bSTALE_REVISION\b/.test(code)) return '计划版本已更改，请刷新后重新核对。'
  if (/\bINVALID_STRATEGY\b/.test(code)) return '规划建议无效或已过期，请重新发送目标获取建议。'
  return error?.message || fallback
}

function choiceHelp(error) {
  const code = error?.code || error?.message
  if (code==='CONDITION_UNMET') return '没有选项满足这组条件。已保留你的输入。请修改条件，或直接点选本题选项后再提交。'
  if (code!=='CHOICE_REQUIRED' && code!=='CONDITION_REQUIRED') return ''
  const cause=code==='CONDITION_REQUIRED' ? '这些条件无法确定唯一选项。' : '暂时无法确定你选择了哪一项。'
  return cause+'已保留你的输入。请直接点选本题选项，或把文字改为选项的完整名称后再提交。'
}

const PURPOSE_LABELS = {
  deliverable: '成品',
  material: '素材',
  check: '检查',
  export: '导出',
}

const STATUS_LABELS = {
  planned: '未开始',
  running: '进行中',
  waiting: '等待中',
  paused: '已暂停',
  done: '已完成',
  failed: '执行失败',
}

function defaultUIState() {
  return {
    schema: 1,
    theme: 'auto',
    route: {
      page: 'home',
      planId: null,
      draftId: null,
      contextKey: 'new',
      returnTo: { page: 'home', planId: null },
    },
    homeUI: {
      view: 'gantt',
      filter: 'all',
      zoom: false,
      scrollY: 0,
      scrollX: 0,
      userScrolledX: false,
    },
    viewState: {},
    unsentCreate: {},
  }
}

// Early new-goal slots kept only a file name and local metadata. They
// cannot stand in for an upload. Existing plan copies retain their own
// source/version contract even if the source was originally a local file.
function restoredGoal(slot) {
  if (!slot?.meta && Array.isArray(slot?.materials)) {
    for (const m of slot.materials) {
      if (m?.source==='local' && !m.localAttachment) m.legacyLocal=true
    }
  }
  return slot
}

function loadUIState() {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : defaultUIState()
    if (parsed && parsed.schema === 1) {
      const base = defaultUIState()
      // Migrate old per-page snapshots once. New writes touch only the edited
      // goal, so closing a second page cannot restore an already consumed one.
      const slots = {}
      for (const [key,slot] of Object.entries(parsed.unsentCreate ?? {})) {
        if (!localStorage.getItem(CREATE_SLOT + key) && slot) {
          slot.editId = crypto.randomUUID()
          localStorage.setItem(CREATE_SLOT + key,JSON.stringify(slot))
        }
      }
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(CREATE_SLOT)) continue
        const slot = JSON.parse(localStorage.getItem(name))
        if (slot?.editId) slots[name.slice(CREATE_SLOT.length)] = restoredGoal(slot)
      }
      if (Object.keys(parsed.unsentCreate ?? {}).length)
        localStorage.setItem(UI_STORAGE_KEY,JSON.stringify({...parsed,unsentCreate:{}}))
      return {
        state: {
          ...base,
          ...parsed,
          route: { ...base.route, ...(parsed.route ?? {}) },
          homeUI: { ...base.homeUI, ...(parsed.homeUI ?? {}) },
          viewState: parsed.viewState ?? {},
          unsentCreate: slots,
        },
        memOnly: false,
      }
    }
  } catch {
    return { state: defaultUIState(), memOnly: true }
  }
  return { state: defaultUIState(), memOnly: false }
}

function fmtSize(bytes) {
  if (!Number.isFinite(bytes)) return ''
  return bytes > 1048576
    ? (bytes / 1048576).toFixed(1) + ' MB'
    : Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

const bodyLimit = 2 * 1024 * 1024
const fileLimit = 256 * 1024
const bodyTooLarge = '请求超过 2 MB，请精简文字或减少附件后重试。已保留当前输入。'
const oversized = payload => new TextEncoder().encode(JSON.stringify(payload)).byteLength > bodyLimit
const textTypes = new Map([['txt','text/plain'],['md','text/markdown'],['markdown','text/markdown'],['csv','text/csv'],
  ...'json yaml yml toml xml html css js mjs jsx ts tsx vue py rb go rs java kt swift sh sql log'.split(' ').map(t=>[t,'text/plain'])])
const acceptText = [...textTypes.keys()].map(t=>'.'+t).join(',')
const fileHint = '可以加文字和代码文件，也可以选整个文件夹。密钥、隐藏文件和依赖目录会自动跳过。'

async function readTextFile(file) {
  const kind = textTypes.get(file.name.split('.').at(-1).toLowerCase())
  if (!kind || !file.name.includes('.')) throw Error('暂时只能读文字和代码文件。Word、PDF、图片请先转成文字。')
  if (file.size > fileLimit) throw Error('文件超过 256 KiB，请精简后重新选择。')
  if (!file.size) throw Error('文件为空，请选择有正文的文件。')
  let bytes
  try {
    bytes = await file.arrayBuffer()
    if (bytes.byteLength !== file.size) throw Error()
  } catch {
    throw Error('无法完整读取，请检查文件后重新选择。')
  }
  let content
  try {
    // Keep the original BOM, line endings, whitespace and Unicode code points.
    content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  } catch {
    throw Error('无法按 UTF-8 读取，请另存为 UTF-8 文本。')
  }
  if (!content.trim()) throw Error('文件为空，请选择有正文的文件。')
  if (/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f]/.test(content))
    throw Error('含二进制或控制字符，请选择纯文本文件。')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  const sha256 = Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')
  return {name:file.name, size:file.size, kind, sha256, content}
}

function renderMaterialChips(materials, editable = false, localFiles = null) {
  const counts = new Map()
  for (const m of materials) counts.set(m.name, (counts.get(m.name) || 0) + 1)
  return materials.map((m, index) => {
    const size = typeof m.size === 'number' ? fmtSize(m.size) : m.size
    const proof = m.verified === true ? '已核实' : m.verified === false ? '未核实' : ''
    const details = [m.name, m.id, m.sha256, m.source, proof].filter(Boolean).join(' · ')
    const suffix = counts.get(m.name) > 1
      ? [`第 ${index + 1} 件`, m.kind === '本地文件' ? m.kind : m.id || m.source, m.sha256?.slice(0, 8)].filter(Boolean).join(' · ')
      : ''
    const saved = m.localAttachment && localFiles?.get(m.id)
    const local = saved?.content && saved.sha256!==m.sha256 ? null : saved
    const reselect = m.localAttachment && !local?.content && !local?.reading
    const status = m.legacyLocal ? '旧版只保留了文件名和文件信息，请移除后重新选择。' :
      !m.localAttachment ? '' : local?.reading ? '正在本地读取…' : local?.error ||
      (local?.content ? (m.folder ? `已读取 ${m.files} 个文件${m.skipped ? `，跳过 ${m.skipped} 项` : ''}` : '已读取') :
        m.folder ? '需要重新读取文件夹。' : '需要重新选择原文件，或移除。')
    return `<span class="mat-chip${m.localAttachment || m.legacyLocal?' local-material':''}${m.folder?' folder':''}" title="${esc(details)}">
      ${icon('file', 13)}
      <span class="mat-name">${esc(m.name)}</span>
      ${suffix ? `<small class="cut">${esc(suffix)}</small>` : ''}
      ${size ? `<small>${esc(size)}</small>` : ''}
      ${editable ? `<button type="button" class="mat-rm" data-a="${editable==='revise'?'rmDraftMat':'rmCreateMat'}" data-mat-index="${index}" ${m.id ? `data-mat-id="${esc(m.id)}"` : ''} aria-label="移除第 ${index + 1} 件 ${esc(m.name)}">${icon('close', 12)}</button>` : ''}
      ${status ? `<small class="file-status ${reselect || m.legacyLocal?'warm':''}" role="status">${esc(status)}</small>` : ''}
      ${reselect && m.folder ? `<button type="button" class="tool-btn" data-a="rereadFolder" data-folder="${esc(m.folder)}">重新读取</button>` : reselect ? `<label class="tool-btn">补选原文件<input type="file" accept="${acceptText}" class="sr-only" data-reselect="${index}"></label>` : ''}
    </span>`
  }).join('')
}

function renderHardConstraints(constraints) {
  if (!Array.isArray(constraints) || !constraints.length) return ''
  const operators = new Map([['lte', '≤'], ['gte', '≥'], ['eq', '='], ['in', '属于'], ['not_in', '不属于']])
  const rules = constraints.map(c => {
    if (!c || typeof c.label !== 'string') return ''
    const op = operators.get(c.operator)
    const value = Array.isArray(c.value) ? c.value.join('、') : c.value
    const threshold = op && c.field && value != null ? `（${c.field} ${op} ${value}）` : ''
    return `<p class="small">${esc(c.label + threshold)}</p>`
  }).join('')
  return rules ? `<div class="hint"><b>硬性要求</b>${rules}</div>` : ''
}

function formatBudget(budget) {
  if (!budget || typeof budget !== 'object') return '按服务默认预算'
  const parts = []
  if (Number.isFinite(budget.tokens)) parts.push(`Token ${budget.tokens}`)
  if (Number.isFinite(budget.activeMinutes))
    parts.push(`活跃 ${budget.activeMinutes} 分钟`)
  if (Number.isFinite(budget.usd)) parts.push(`$${budget.usd}`)
  return parts.length ? parts.join(' · ') : '按服务默认预算'
}

function formatUsage(plan) {
  const { tokens, usd, activeMinutes } = plan.usage ?? {}
  const missing = plan.usageUnknown?.tokens
  return [
    tokens > 0 ? 'AI 用量 ' + formatTokens(tokens) + (missing > 0 ? `（另有 ${missing} 次没有记录）` : '') : '',
    usd > 0 ? '费用 $' + usd : '',
    activeMinutes > 0 ? formatElapsed('AI 工作', activeMinutes) : '',
  ].filter(Boolean).join(' · ')
}

function validLimit(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function readLimit(value) {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const n = Number(text)
  return /^\d+$/.test(text) && validLimit(n) ? n : NaN
}

const branchLabels = {
  supplement: '补充信息', revise: '修改要求', retry: '再试一次',
  restart: '从这里重新开始', stop: '停止此分支',
}
const needsInstruction = action => action === 'revise' || action === 'supplement'
const branchBlockers = new Map([
  ['REVIEW_REQUIRED','请先核对运行中或中断的执行'],
  ['STALE_CORRECTION','这个待办已更新，请刷新计划'],
  ['CORRECTION_PENDING','请先处理这条分支的待办'],
  ['FAILURE_REQUIRED','请先处理执行失败的任务'],
  ['SIGNED','影响范围包含已签收的成果'],
  ['EXTERNAL_ACTION','不能重放已生效的外部操作'],
  ['MATERIAL_SCOPE_REQUIRED','原计划未指定步骤可用的原件，请重新建稿并核对每一步的附件'],
  ['MATERIAL_AUTHORIZATION_REQUIRED','缺少原件授权，请重新建稿并核对每一步的附件'],
  ['MATERIAL_SOURCE_MISMATCH','材料与当前来源不一致，请核对原件和步骤后再试'],
  ['AUTHORIZATION_REQUIRED','需要另外确认权限'],
  ['USER_DECISION_REQUIRED','需要本人决定'],
  ['STALE_CHANGE','请先处理已有的变更建议'],
  ['INACTIVE_BRANCH','这一步不在当前路径中'],
  ['NOT_ACTIVE','当前计划无法重做'],
  ['BAD_CORRECTION_SOURCE','不能从这个节点重做'],
])
const limitHint = '首次执行不计次数。设为 0 时，发现问题直接交给你。'

function formatFromSummary(fs) {
  if (!fs) return ''
  if (typeof fs === 'string') return fs
  if (typeof fs !== 'object') return ''
  const parts = []
  if (fs.name) parts.push(`来源计划：${fs.name}`)
  if (fs.goal) parts.push(`原目标：${fs.goal}`)
  if (Array.isArray(fs.materials) && fs.materials.length)
    parts.push(`来源计划留存材料 ${fs.materials.length} 份`)
  const decs = fs.priorDecisions ?? fs.decisions
  if (Array.isArray(decs) && decs.length) {
    parts.push(
      '原决定（待复核）：' +
        decs
          .map((d) => `${d.question || d.nodeId || '判断'}=${d.answer}`)
          .join('；'),
    )
  }
  if (fs.feedback) parts.push(`反馈：${fs.feedback}`)
  return parts.join(' · ')
}

function formatAuthorization(auth) {
  if (!auth) return '仅限已声明的节点能力'
  if (typeof auth === 'string') return auth
  if (Array.isArray(auth)) return auth.join('、') || '仅限已声明的节点能力'
  if (typeof auth === 'object') {
    const parts = []
    if (Array.isArray(auth.capabilities) && auth.capabilities.length)
      parts.push('允许能力：' + auth.capabilities.join('、'))
    if (Array.isArray(auth.denyToolTags) && auth.denyToolTags.length)
      parts.push('禁止标签：' + auth.denyToolTags.join('、'))
    if (auth.scope) parts.push('范围：' + auth.scope)
    return parts.join(' · ') || '仅限已声明的节点能力'
  }
  return '仅限已声明的节点能力'
}

function decisionActor(rec) {
  if (rec.outcome === 'gap_blocked') return '待补证'
  if (rec.actor === 'system') {
    if (rec.outcome === 'withdrawn') return '系统撤回'
    if (rec.outcome === 'auto_resolved') return '系统推荐'
    return '系统记录'
  }
  if (rec.actor === 'user') return rec.outcome === 'corrected' ? '本人纠正决定' : '本人选择'
  return '判断记录'
}

function sameDecision(a, b) {
  if (a.nodeId !== b.nodeId || a.actor !== b.actor || a.outcome !== b.outcome ||
      a.questionVersion !== b.questionVersion || a.evidenceVersion !== b.evidenceVersion) return false
  if (a.eventId && b.eventId) return a.eventId === b.eventId
  if (a.at && b.at && a.at !== b.at) return false
  if (a.cardId && b.cardId && a.cardId !== b.cardId) return false
  if (a.cardVersion && b.cardVersion && a.cardVersion !== b.cardVersion) return false
  return a.outcome === 'withdrawn' || (a.note ?? a.reason) === (b.note ?? b.reason)
}

function renderResearch(node) {
  const research = node?.research
  if (!research) return ''
  if (research.invalid) return '<div class="hint warn">调研来源与前置材料不符，请刷新核对。</div>'
  return `<div class="hint">
    <b>${research.checking ? '调研依据核验中' : '调研来源'}</b>
    <p class="small">依据来自${research.links.map(n => esc(n.title)).join('、')}。${node.requireUserDecision ? '最终由本人决定。' : ''}</p>
    ${research.checking ? '<small>核验完成前无需选择。</small>' : ''}
  </div>`
}

const comparisonErrors = new Map([
  ['REQUEST_COLLISION','请求号与原请求不一致，请刷新核对记录。'],
  ['STALE_REVISION','计划版本已变化，请刷新后重新核对。'],
  ['STALE_COMPARISON','这次比较的材料、决定或中断记录已变化，请刷新查看最新状态。'],
  ['REQUEST_IN_PROGRESS','原比较仍在进行，请等待服务返回结果。'],
  ['BUDGET_REQUIRED','预算不足，请先查看并处理预算卡。'],
  ['MISSING_EVIDENCE','无法核回原件，请先核对材料来源。'],
  ['STOP_CONFIRMATION_REQUIRED','服务未收到旧比较已停止的确认，请先刷新核对。'],
])
async function projectDraft(raw) {
  const draft = toDraftView(raw,await checkedOriginals(raw))
  if (draft.canConfirm && oversized({draft:raw,meta:{requestId:crypto.randomUUID()}})) {
    draft.canConfirm=false
    draft.validation.status='oversized'
    draft.validation.blockReason='确认请求超过 256 KiB。请在下方减少附件或精简文字，填写修改意见并修改方案。'
  }
  return draft
}

function renderStepMaterials(node,plan) {
  const scope=node.materialScope
  if (!scope) return ''
  const hasFiles=plan?.materials?.length>0
  if (!hasFiles && scope.state==='undeclared') return ''
  const title='本步骤直接使用的附件'
  if (scope.state==='empty') return `<div class="step-materials"><b>${title}</b><p>已明确不使用原件</p></div>`
  if (scope.state==='undeclared') return `<div class="step-materials"><b>${title}</b><p>未指定，未授权直接读取原件</p></div>`
  if (scope.state==='invalid') return `<div class="hint warn step-materials"><b>${title}</b>
    <p>无法唯一核实所声明的原件及摘要，请先核对附件范围。</p></div>`
  return `<section class="step-materials"><b>${title} · ${scope.items.length} 件</b>
    ${node.branchStopped || node.status==='paused' ? '<small>非当前执行状态，仅查看原声明。</small>' : ''}
    ${scope.items.map(m=>`<div class="step-original"><strong>${esc(m.name)}</strong>
      <small>材料 ID · ${esc(m.id)}</small><small class="mono">SHA-256 · ${esc(m.sha256)}</small></div>`).join('')}
    <small>仅限当前步骤按计划使用。其他步骤需要单独声明。</small></section>`
}

function renderEvidenceSource(source, node) {
  const ref = source.ref || source.title
  const matches = node?.research?.documents.filter(m => m.id === ref || m.sha256 === ref) ?? []
  const stamp = source.verifiedAt ? ' · ' + esc(source.verifiedAt) : ''
  // A shared id may refer to distinct versions. Do not guess which text was used.
  if (matches.length !== 1) {
    return `<small style="overflow-wrap:anywhere">${esc(source.title)}${ref !== source.title ? ' · ' + esc(ref) : ''}${stamp}</small>`
  }
  const m = matches[0]
  return `<details class="evidence-source">
    <summary>${esc(m.name)}${stamp}</summary>
    ${m.content ? `<p class="small" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(m.content)}</p>` : ''}
    <small class="mono" style="overflow-wrap:anywhere">引用 ${esc(ref)}</small>
  </details>`
}

function renderBasisBlock(basis, node) {
  if (!basis) return ''
  const tableHtml =
    basis.columns?.length && basis.rows?.length
      ? `<table><thead><tr>${basis.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
        <tbody>${basis.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : ''
  const sourcesHtml = basis.sources?.length
    ? `<div class="stack" style="gap:4px"><small><b>依据来源</b></small>${basis.sources
        .map((s) => renderEvidenceSource(s, node))
        .join('')}</div>`
    : ''
  if (!basis.summary && !tableHtml && !sourcesHtml && !basis.gap && !basis.conflict)
    return ''
  return `<div class="card stack" style="gap:10px">
    <b>比较依据</b>
    ${basis.summary ? `<p class="small">${esc(basis.summary)}</p>` : ''}
    ${basis.gap ? `<div class="hint warn">证据缺口：${esc(basis.gap)}</div>` : ''}
    ${basis.conflict ? `<div class="hint warn">证据冲突：${esc(basis.conflict)}</div>` : ''}
    ${tableHtml}
    ${sourcesHtml}
  </div>`
}

function renderWithdrawalBlock(w, node) {
  if (!w) return ''
  const verMeta = [
    w.questionVersion != null ? `问题 v${w.questionVersion}` : '',
    w.cardVersion != null ? `卡 v${w.cardVersion}` : '',
    w.evidenceVersion ? `证据 ${w.evidenceVersion}` : '',
    w.at ? w.at : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return `<div class="hint">
    <div class="between" style="margin-bottom:6px;gap:8px;flex-wrap:wrap">
      <span class="pill">系统撤回</span>
      <small>${esc(verMeta)}</small>
    </div>
    ${w.originalQuestion ? `<p class="small"><b>原问题：</b>${esc(w.originalQuestion)}</p>` : ''}
    <p class="small" style="margin-top:4px"><b>撤回原因：</b>${esc(w.reason)}</p>
    ${w.recommendation ? `<p class="small" style="margin-top:4px"><b>系统推进方案（非本人批准）：</b>${esc(w.recommendation)}</p>` : ''}
    ${w.basis && !w.basisDetail ? `<p class="small" style="margin-top:4px"><b>依据：</b>${esc(w.basis)}</p>` : ''}
    <small style="display:block;margin-top:6px">记录归属：系统撤回（actor=system）· 永不记作本人偏好或批准</small>
  </div>${w.basisDetail ? renderBasisBlock(w.basisDetail, node) : ''}`
}

function newBlankSlotKey() {
  return 'new:' + crypto.randomUUID().slice(0, 8)
}

function listNonEmptyUnsent(unsentMap) {
  return Object.entries(unsentMap ?? {}).filter(
    ([, u]) =>
      u &&
      (Boolean(String(u.text || '').trim()) ||
        (Array.isArray(u.materials) && u.materials.length > 0)),
  )
}

export function mountDesktop(host, service, options = {}) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  const desktopCss = new URL('./desktop.css', import.meta.url).href
  const timelineCss = new URL('./timeline/timeline.css', import.meta.url).href

  root.innerHTML = `<link rel="stylesheet" href="${desktopCss}">
<link rel="stylesheet" href="${timelineCss}">
${['preferences','portfolio','execution','remote-settings'].map(name=>`<link rel="stylesheet" href="${new URL('./'+name+'.css',import.meta.url).href}">`).join('')}
<div class="hive-app" data-theme="light">
  <div data-permission-slot></div>
  <div id="app"></div>
  <dialog id="drawer" class="drawer" aria-labelledby="panelTitle"></dialog>
  <dialog id="previewDlg" class="preview-dlg" aria-labelledby="previewTitle"></dialog>
  <div id="notice" aria-live="polite"></div>
</div>`

  const $ = (q) => root.querySelector(q)
  const $$ = (q) => [...root.querySelectorAll(q)]
  const appShell = $('.hive-app')
  const appEl = $('#app')
  const dlg = $('#drawer')
  const previewDlg = $('#previewDlg')
  const noticeEl = $('#notice')

  const loaded = loadUIState()
  const ui = loaded.state
  let lastSaved = structuredClone(ui)
  let memOnly = loaded.memOnly

  const source = service?.source ?? '数据来源未知'
  const canPlan = Boolean(service?.plan && service?.revise && service?.confirm)
  const canRetryValidation = typeof service?.retryValidation === 'function'
  const canDecide = Boolean(service?.decide)
  const canDone = Boolean(service?.done)
  const canPropose = Boolean(service?.propose)
  const canCorrectDecision = Boolean(service?.correctDecision)
  const canBranch = typeof service?.previewCorrection === 'function' && typeof service?.correctBranch === 'function'
  const canSetLimit = typeof service?.getSettings === 'function' && typeof service?.updateSettings === 'function'
  let settings = null
  let serviceInfo = null
  let demos = []
  let projects = []
  // Planning requests in progress, by error scope, so any page can show them.
  const flights = new Map()
  let live = { key: '', rows: [] }
  let readingFolder = false
  const supportsServerDrafts = Boolean(service?.drafts)

  let plans = []
  const originals = new WeakMap()
  const expanded = new Map()
  const groupViews = new Map()
  function portfolioView(groupId) {
    if (!groupId) return ui.homeUI
    if (!groupViews.has(groupId)) groupViews.set(groupId, defaultUIState().homeUI)
    return groupViews.get(groupId)
  }
  const portfolioRoute=()=>dockTab==='new' ? ui.route.returnTo : ui.route
  let quickPlanId = null
  let dockTab = null
  const dockKey = newBlankSlotKey()
  let talkText = ''
  let chatPanel = null
  let cleanupExecution = null
  let cleanupPreferences = null
  let checkingGoal = false
  let drafts = [] // Array of toDraftView(...)
  let draftParents = {}
  let draftDeletionUndo = null
  let draftUndoTimer = null
  let capabilities = Array.isArray(service?.capabilities)
    ? service.capabilities
    : []
  let initialLoaded = false
  let online = false
  let busy = false
  let pendingRead = null
  let pendingDrawerSync = null
  let disposed = false
  let statusText = '正在读取计划…'
  let offlineError = ''
  const contextErrors = new Map() // Route-scoped errors so failures never leak across plans

  // Ephemeral interaction state
  let switcherOpen = false
  let openStrategyId = null
  let drawerStack = [] // Structured route objects: { kind, nodeId?, cardKind?, cardId? }
  let drawerOrigin = null // Structured focus-return descriptor
  let activeDrawerCtx = null // Holds frozen reviewCard, seen set, recovery checks, chosen option
  let comparisonSession = null
  let changeSession = null
  const staleChanges = new Set()
  const changeScope = p=>JSON.stringify([p.id,p.revision,p.changeReview?.binding])
  let cleanupTimeline = () => {}
  let toastTimer = null
  let scrollSaveTimer = null
  let resizeRaf = 0

  // Request idempotency, in-flight dedup & stale response epoch guards
  const requests = new Map()
  // Keep just the idempotency receipt for an interrupted comparison. The
  // checkbox is never stored or restored. An ambiguous send can only be
  // retried by the user with the original ticket, request id and revision.
  const comparisonAttempts = new Map()
  const comparisonKey=(id,item)=>UI_STORAGE_KEY+'.comparison.'+JSON.stringify([id,item.nodeId,item.ticket])
  function readAttempt(key) {
    if (!memOnly) {
      try { return JSON.parse(localStorage.getItem(key)) } catch { memOnly=true }
    }
    return comparisonAttempts.get(key) ?? null
  }
  function saveAttempt(key,attempt) {
    comparisonAttempts.set(key,attempt)
    if (!memOnly) {
      try { localStorage.setItem(key,JSON.stringify(attempt)) } catch { memOnly=true }
    }
  }

  async function projectPlan(raw) {
    const p=toTimeline(raw,await checkedOriginals(raw))
    originals.set(p,raw)
    p.comparisonLabel=''
    p.primaryComparisonId=null
    if (!Array.isArray(p.pendingComparisons) || p.readOnly || !['active','tripped'].includes(p.stage)) return p
    const pending=p.pendingComparisons.filter(x=>x?.status==='interrupted')
    for (const item of pending) {
      const node=p.nodes.find(n=>n.id===item.nodeId && n.kind==='decision' && !n.branchStopped)
      if (!node || node.interruptedComparison) continue
      const key=comparisonKey(p.id,item)
      const attempt=readAttempt(key)
      const accepted=attempt?.state==='accepted'
      const retry=attempt?.state==='unknown'
      const valid=[item.nodeId,item.ticket,item.source,item.message].every(x=>typeof x==='string' && x.trim()) &&
        Number.isSafeInteger(p.revision) && p.revision>0 &&
        pending.filter(x=>x.ticket===item.ticket || x.nodeId===item.nodeId).length===1
      let reason=''
      if (accepted) reason='本次授权已受理，等待服务更新比较结果。'
      else if (!valid) reason='无法核对中断记录和材料身份，请刷新查看。'
      else if (p.stage==='tripped') reason=comparisonErrors.get('BUDGET_REQUIRED')
      else if (item.canResume!==true || p.needsReview || node.needsReview ||
          ['running','submitted','unresolved'].includes(node.phase)) reason='当前不能重新比较，请按服务提示核对。'
      else if (typeof service?.resumeComparison!=='function') reason='当前服务未接入重新比较，请刷新查看。'
      else if (retry && (attempt.revision!==p.revision || !attempt.requestId))
        reason='上次请求结果未知，当前版本已变化，请刷新核对。'
      // A rejected ticket identifies this interruption. An unrelated plan
      // revision cannot make that same ticket current again.
      else if (attempt?.state==='blocked' && (attempt.revision===p.revision || attempt.code==='STALE_COMPARISON'))
        reason=comparisonErrors.get(attempt.code) || '请刷新后重新核对。'
      node.interruptedComparison={item,key,reason,retry,accepted,attempt}
    }
    updateComparisonSummary(p)
    return p
  }

  function updateComparisonSummary(p) {
    const visible=p.nodes.filter(n=>n.interruptedComparison)
    if (visible.length && (!p.isWaiting || p.primaryComparisonId) && p.stage==='active') {
      const primary=visible.find(n=>!n.interruptedComparison.reason) || visible[0]
      const {accepted,reason}=primary.interruptedComparison
      p.isWaiting=!reason
      p.primaryComparisonId=primary.id
      p.comparisonLabel=p.isWaiting?'待核对比较':accepted?'等待比较结果':'比较已暂停'
      p.summary=(accepted?'比较请求已受理':'补证比较中断')+' · '+primary.title
    }
  }
  // File bodies never enter UI storage, request keys or the debug snapshot.
  // A restored slot only contains identity and must be rebound to the same bytes.
  const localFiles = new Map()
  function hasUnread(rows) {
    return rows.some(m=>m.legacyLocal || m.localAttachment && (!localFiles.get(m.id)?.content ||
      localFiles.get(m.id).sha256 !== m.sha256))
  }

  function releaseFiles(rows) {
    for (const row of rows ?? []) if (row.localAttachment) localFiles.delete(row.id)
  }

  function originalRows(draft) {
    return (draft.raw.materials ?? []).map((m,retainedIndex)=>
      typeof m==='string' ? {name:m,retainedIndex} :
      {id:m.id,name:m.name,size:m.size,kind:m.kind,sha256:m.sha256,source:m.source,verified:m.verified,retainedIndex})
  }

  function draftFiles(draft) {
    const editor=getVS(draft.id)
    return editor.materialEdit ??= {revision:draft.revision,items:originalRows(draft)}
  }

  function draftFilesBlocked(draft) {
    const edit=getVS(draft.id).materialEdit
    return edit && (edit.revision!==draft.revision || hasUnread(edit.items))
  }

  function pickFiles(input) {
    const files = Array.from(input.files ?? [])
    if (!files.length || disposed || busy || !online || pendingRead) return
    const draft = currentDraft()
    const key = ui.route.contextKey
    if (ui.route.page!=='create' || !key) return
    const editor = draft ? getVS(draft.id) : getUnsent(key)
    if (draft && editor.materialEdit && editor.materialEdit.revision!==draft.revision) return
    const rows = draft ? draftFiles(draft).items : editor.materials
    const reselect = input.dataset.reselect
    const prior = reselect == null ? null : rows[Number(reselect)]
    if (reselect!=null && (!prior?.localAttachment || files.length!==1)) return
    // Without a completed digest another window cannot prove it picked the
    // same bytes. Treat that selection as a new file with a fresh identity.
    const rebinding=prior && prior.sha256
    if (!rebinding) {
      if (draft) markEdit(editor,'materialEdit')
      else {
        editGoal(key)
        editor.materialsEdited=true
      }
    }
    for (const file of files) {
      const row=rebinding ? prior : {id:'m_'+crypto.randomUUID(),name:file.name,size:file.size,localAttachment:true}
      if (!prior) rows.push(row)
      else if (!rebinding) releaseFiles(rows.splice(Number(reselect),1,row))
      const pending={reading:true}
      localFiles.set(row.id,pending)
      const active=()=>{
        if (disposed || localFiles.get(row.id)!==pending) return
        // A storage event replaces the slot object even when only its text
        // changed. Bind to this pending read and the surviving file identity.
        const live=draft ? editor.materialEdit?.items : ui.unsentCreate[key]?.materials
        return live?.find(m=>m.localAttachment && m.id===row.id && m.sha256===row.sha256)
      }
      readTextFile(file).then(result=>{
        const current=active()
        if (!current) return
        if (rebinding && (result.name!==current.name || result.sha256!==current.sha256))
          throw Error('不是原文件。请补选原文件，或移除后另加新件。')
        Object.assign(current,{kind:result.kind,size:result.size,sha256:result.sha256})
        localFiles.set(row.id,result)
        saveUI()
      }).catch(e=>{
        if (active()) localFiles.set(row.id,{error:e.message || '读取失败，请重新选择。'})
      }).finally(()=>{
        if (localFiles.get(row.id)===pending) localFiles.delete(row.id)
        if (!disposed && ui.route.page==='create' && ui.route.contextKey===key) render(true)
      })
    }
    saveUI()
    render(true)
  }
  const draftEpochs = new Map()
  const inFlightPlanning = new Map() // reqKey -> Promise (deduplicates double-click / repeat submit)
  const validating = new Set() // Draft and revision currently being checked
  const rejectedValidations = new Set()
  const revokedDrafts = new Set()
  const staleCorrections = new Set()
  let correctionPreview = null
  let branchSession = null
  let confirmInFlight = false
  let planningInFlight = 0

  function currentErrorScope() {
    if (ui.route.page === 'home') return 'home'
    if (ui.route.page === 'plan' && ui.route.planId)
      return 'plan:' + ui.route.planId
    if (ui.route.page === 'create') {
      return ui.route.draftId
        ? 'draft:' + ui.route.draftId
        : 'create:' + (ui.route.contextKey || 'new')
    }
    return 'home'
  }

  function getScopeError(scope = currentErrorScope()) {
    return contextErrors.get(scope) || ''
  }

  function setScopeError(scope, msg) {
    if (!msg) contextErrors.delete(scope)
    else contextErrors.set(scope, msg)
  }

  const draftFields = ['refineDraft','editedLimit','materialEdit']
  const proposalFields = ['instruction','reason']
  const proposalEdit = (key,field) => key + '.' + field

  // Stamp each editor independently. Another window can type exactly the
  // submitted text again or edit a limit while the original text is in flight.
  function markEdit(view,key) {
    view.editIds ??= {}
    view.editIds[key] = crypto.randomUUID()
  }

  function mergeEditors(view, prior, target) {
    function merge(local, previous, saved, key, stamp = key) {
      const edit = view.editIds?.[stamp]
      const priorEdit = prior.editIds?.[stamp]
      if (edit===priorEdit && JSON.stringify(local[key])===JSON.stringify(previous?.[key])) return
      const remoteEdit = target.editIds?.[stamp]
      // A receipt or background file read has no new user edit. Never
      // overwrite a newer saved version, including an explicit removal.
      if (edit===priorEdit && (remoteEdit!==priorEdit ||
          JSON.stringify(saved[key])!==JSON.stringify(previous?.[key]))) {
        if (Object.hasOwn(saved,key)) local[key]=structuredClone(saved[key])
        else delete local[key]
        if (remoteEdit) (view.editIds ??= {})[stamp]=remoteEdit
        else if (view.editIds) delete view.editIds[stamp]
        return
      }
      if (Object.hasOwn(local,key)) saved[key]=local[key]
      else delete saved[key]
      if (edit) (target.editIds ??= {})[stamp]=edit
    }
    for (const key of draftFields) merge(view,prior,target,key)
    for (const key of new Set([...Object.keys(prior.replyDrafts ?? {}), ...Object.keys(view.replyDrafts ?? {})]))
      merge(view.replyDrafts,prior.replyDrafts,target.replyDrafts ??= {},key)
    // The two inputs may have different authors in different windows. An
    // untouched default is never a local replacement for the other field.
    for (const key of new Set([...Object.keys(prior.proposeDrafts ?? {}), ...Object.keys(view.proposeDrafts ?? {})])) {
      const local = view.proposeDrafts[key] ??= {}
      const saved = (target.proposeDrafts ??= {})[key] ??= {}
      for (const field of proposalFields)
        merge(local,prior.proposeDrafts?.[key],saved,field,proposalEdit(key,field))
      if (!Object.keys(local).length) delete view.proposeDrafts[key]
      if (!Object.keys(saved).length) delete target.proposeDrafts[key]
    }
  }

  function saveUI() {
    if (memOnly) return
    try {
      const serialized = JSON.stringify
      const previous = lastSaved.unsentCreate
      const current = ui.unsentCreate
      for (const key of new Set([...Object.keys(previous), ...Object.keys(current)])) {
        if (serialized(previous[key]) === serialized(current[key])) continue
        const slot = current[key]
        const remote = JSON.parse(localStorage.getItem(CREATE_SLOT+key))
        if (previous[key] && remote?.editId !== previous[key].editId &&
            (!slot || slot.editId === previous[key].editId)) {
          // A newer edit in another tab takes precedence over an old
          // acknowledgement, background prefill refresh or unload.
          if (remote) current[key]=restoredGoal(remote)
          else delete current[key]
          continue
        }
        if (slot) {
          slot.editId ??= crypto.randomUUID()
          localStorage.setItem(CREATE_SLOT+key,serialized(slot))
        } else localStorage.removeItem(CREATE_SLOT+key)
      }
      const latest = JSON.parse(localStorage.getItem(UI_STORAGE_KEY)) ?? defaultUIState()
      const next = {...ui,unsentCreate:{}}
      // Merge the tab's own edits only. Navigation and unrelated reply
      // drafts must not roll back as a side effect of saving scroll position.
      for (const k of ['route','theme','homeUI']) {
        if (serialized(ui[k])===serialized(lastSaved[k]) && latest[k]!=null) next[k]=latest[k]
      }
      next.viewState = latest.viewState ?? {}
      for (const [id,view] of Object.entries(ui.viewState)) {
        const prior = lastSaved.viewState[id] ?? {}
        const target = next.viewState[id] ??= {}
        mergeEditors(view,prior,target)
        for (const k of new Set([...Object.keys(prior), ...Object.keys(view)])) {
          if (k==='editIds' || k==='replyDrafts' || k==='proposeDrafts' || draftFields.includes(k)) continue
          if (serialized(prior[k]) === serialized(view[k])) continue
          target[k]=view[k]
        }
      }
      localStorage.setItem(UI_STORAGE_KEY, serialized(next))
      lastSaved = structuredClone(ui)
    } catch {
      memOnly = true
    }
  }

  function applyTheme() {
    applyPreferences(appShell,ui.theme)
  }

  function getVS(id) {
    if (!ui.viewState[id]) {
      ui.viewState[id] = {
        view: 'chart',
        zoom: false,
        scrollY: 0,
        scrollX: 0,
        userScrolledX: false,
        selectedNodeId: null,
        replyDrafts: {},
        refineDraft: '',
        proposeDrafts: {},
      }
    }
    const vs = ui.viewState[id]
    if (!vs.replyDrafts) vs.replyDrafts = {}
    if (!vs.proposeDrafts) vs.proposeDrafts = {}
    if (typeof vs.userScrolledX !== 'boolean') vs.userScrolledX = false
    return vs
  }

  function peekUnsent(key) {
    return ui.unsentCreate[key] ?? { text: '', materials: [], meta: null, materialsEdited: false }
  }

  function getUnsent(key) {
    if (!ui.unsentCreate[key]) {
      ui.unsentCreate[key] = { text: '', materials: [], meta: null, materialsEdited: false }
    }
    return ui.unsentCreate[key]
  }

  function pruneEmptyUnsent(key) {
    const u = ui.unsentCreate[key]
    if (
      u &&
      !String(u.text || '').trim() &&
      !(u.materials?.length > 0) &&
      !u.project &&
      !u.meta
    ) {
      delete ui.unsentCreate[key]
    }
  }

  function requestId(key) {
    if (!requests.has(key)) requests.set(key, crypto.randomUUID())
    return requests.get(key)
  }

  function bumpEpoch(key) {
    const next = (draftEpochs.get(key) ?? 0) + 1
    draftEpochs.set(key, next)
    return next
  }

  function editGoal(key) {
    const slot = getUnsent(key)
    slot.editId = crypto.randomUUID()
    delete slot.pendingPlan
    delete slot.proposal
    delete slot.answers
    delete slot.answer
    appEl.querySelector('.pf-proposal')?.remove()
    bumpEpoch('create:' + key)
    const pending = appEl.querySelector('#pendingPlan')
    if (pending) {
      pending.hidden=true
      const caption = appEl.querySelector('#submitGoalBtn span')
      if (caption) caption.textContent = slot.demoId ? '试拆解' : '发送'
    }
  }

  function syncGoalSlot(key) {
    if (disposed || memOnly) return
    const latest = restoredGoal(JSON.parse(localStorage.getItem(CREATE_SLOT+key)))
    const retained=new Set(latest?.materials?.filter(m=>m.localAttachment).map(m=>m.id))
    releaseFiles(ui.unsentCreate[key]?.materials?.filter(m=>!retained.has(m.id)))
    if (latest) {
      restoreRoundResults(latest)
      ui.unsentCreate[key]=latest
      lastSaved.unsentCreate[key]=structuredClone(latest)
    } else {
      delete ui.unsentCreate[key]
      delete lastSaved.unsentCreate[key]
    }
    if (ui.route.contextKey===key || switcherOpen) render(true)
  }

  function onStorage(event) {
    if (event.key?.startsWith(CREATE_SLOT)) syncGoalSlot(event.key.slice(CREATE_SLOT.length))
    if (comparisonSession && event.key===comparisonSession.key && dlg.open) {
      stalePanel=true
      protectPanel()
    }
    if (disposed || memOnly || event.key!==UI_STORAGE_KEY || !event.newValue) return
    // Only retire an edit the other window actually consumed. Do not put
    // another window's new text into an open preview or an active input.
    let latest
    try { latest=JSON.parse(event.newValue).viewState } catch { return }
    let redraw=false
    for (const [id,view] of Object.entries(ui.viewState)) {
      const saved=latest?.[id]
      if (!saved) continue
      const sameEdit=k=>view.editIds?.[k] && view.editIds[k]===saved.editIds?.[k]
      let retired=false
      for (const [key,proposal] of Object.entries(view.proposeDrafts ?? {})) {
        for (const field of proposalFields) {
          const stamp=proposalEdit(key,field)
          if (!Object.hasOwn(proposal,field) || saved.proposeDrafts?.[key]?.[field]!=null ||
              view.editIds?.[stamp]!==saved.editIds?.[stamp]) continue
          delete proposal[field]
          retired=true
          const input=dlg.querySelector(`[data-propose-field="${field}"]`)
          if (input && ui.route.planId===id && key===JSON.stringify(['propose',input.dataset.proposeNode]))
            input.value=input.defaultValue=field==='reason' ? '' :
              currentPlan()?.nodes.find(n=>n.id===input.dataset.proposeNode)?.instruction || ''
        }
        if (!Object.keys(proposal).length) delete view.proposeDrafts[key]
      }
      for (const key of draftFields) {
        if (view[key]==null || view[key]==='' || !sameEdit(key) ||
            (saved[key]!=null && saved[key]!=='')) continue
        if (key==='materialEdit') releaseFiles(view.materialEdit.items)
        if (key==='refineDraft') view[key]=''
        else delete view[key]
        if (ui.route.draftId===id) redraw=true
      }
      for (const key of Object.keys(view.replyDrafts ?? {})) {
        if (!sameEdit(key) || saved.replyDrafts?.[key]!=null) continue
        delete view.replyDrafts[key]
        retired=true
        if (branchSession?.draftKey===key && branchSession.plan.id===id && dlg.open) {
          const field=dlg.querySelector('#branchInstruction')
          if (field) field.value=''
          stalePanel=true
          protectPanel()
        }
      }
      if (retired && ui.route.planId===id) refreshUnsentPanel()
    }
    if (redraw) render(true)
  }

  function currentPlan() {
    const id = quickPlanId ?? ui.route.planId
    return id
      ? plans.find((p) => p.id === id) ?? null
      : null
  }

  function currentDraft() {
    return ui.route.draftId
      ? drafts.find((d) => d.id === ui.route.draftId) ?? null
      : null
  }

  function nowMs() {
    if (options.now) {
      const parsed = parseTime(options.now)
      if (Number.isFinite(parsed)) return parsed
    }
    return Date.now()
  }

  function toast(msg) {
    const hostEl = previewDlg.open ? previewDlg : dlg.open ? dlg : appShell
    hostEl.append(noticeEl)
    noticeEl.textContent = msg
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      noticeEl.textContent = ''
    }, 3800)
  }

  function setStatus(msg) {
    statusText = msg
    const el = appEl.querySelector('[role="status"]')
    if (el) {
      el.textContent = msg
      el.classList.toggle('offline', !online || !!pendingRead)
    }
  }

  function captureScroll() {
    if (!initialLoaded) return
    // Only onUserScrollX writes the horizontal position. A resize may
    // temporarily clamp the displayed scrollLeft below the user's position.
    if (ui.route.page === 'group') {
      portfolioView(ui.route.groupId).scrollY=window.scrollY || 0
    } else if (ui.route.page === 'home') {
      ui.homeUI.scrollY = window.scrollY || 0
    } else if (ui.route.page === 'plan' && ui.route.planId && currentPlan()) {
      getVS(ui.route.planId).scrollY = window.scrollY || 0
    }
  }

  function closePreview(abort = false) {
    if (previewDlg.open) {
      if (abort) previewDlg.onclose = null
      previewDlg.close()
    }
  }

  function findFocusOrigin(origin) {
    if (origin?.element?.isConnected) return origin.element
    if (!origin?.a) return null
    const parts = [`[data-a="${CSS.escape(origin.a)}"]`]
    if (origin.planId) parts.push(`[data-plan-id="${CSS.escape(origin.planId)}"]`)
    if (origin.cardKind) parts.push(`[data-card-kind="${CSS.escape(origin.cardKind)}"]`)
    if (origin.cardId) parts.push(`[data-card-id="${CSS.escape(origin.cardId)}"]`)
    if (origin.nodeId) parts.push(`[data-node-id="${CSS.escape(origin.nodeId)}"]`)
    return appEl.querySelector(parts.join(''))
  }

  function closeDrawer(restoreFocus = true) {
    closePreview(true)
    stalePanel = false
    quickPlanId = null
    if (typeof cleanupPreferences === 'function') cleanupPreferences()
    cleanupPreferences = null
    if (dlg.open) {
      appShell.append(noticeEl)
      dlg.close()
      drawerStack = []
      activeDrawerCtx = null
      changeSession = null
      comparisonSession = null
      correctionPreview = null
      branchSession = null
      if (restoreFocus && drawerOrigin) {
        const btn = findFocusOrigin(drawerOrigin)
        if (btn) btn.focus({ preventScroll: true })
      }
    }
  }

  function drawerBack() {
    if (drawerStack.length <= 1) closeDrawer()
    else {
      drawerStack.pop()
      openDrawer(drawerStack.at(-1), true)
    }
  }

  // ==================== Service Sync & Read-Back Lock ====================
  function flushDrawerSync() {
    const sync = pendingDrawerSync
    pendingDrawerSync = null
    if (!dlg.open || !drawerStack.length) return
    if (sync?.rebind) {
      closePreview(true)
      const topRoute = drawerStack.at(-1)
      if (sync.clearCorrError && topRoute?.kind === 'node' && currentPlan()) {
        setScopeError(JSON.stringify(['correction', currentPlan().id, topRoute.nodeId]), '')
      }
      openDrawer(topRoute, true)
      if (sync.focus) dlg.querySelector(sync.focus)?.focus()
      if (sync.prevDrawerCardKey) {
        const nextCardKey = activeDrawerCtx?.review?.card
          ? JSON.stringify([
              activeDrawerCtx.plan?.id,
              activeDrawerCtx.plan?.revision,
              activeDrawerCtx.review.card.kind,
              activeDrawerCtx.review.card.id ?? activeDrawerCtx.review.card.nodeId,
              activeDrawerCtx.review.card.version,
              activeDrawerCtx.review.evidenceDigest,
              activeDrawerCtx.review.runIds ?? [],
              (activeDrawerCtx.review.files ?? []).map((f) => [f.path, f.sha256]),
            ])
          : null
        if (!nextCardKey) {
          toast('当前卡片已过期或已处理，旧确认已清空，请查看最新进度')
        } else if (nextCardKey !== sync.prevDrawerCardKey) {
          toast('计划或卡片版本已更新，已重新绑定最新卡片并清空旧确认')
        } else {
          toast('已刷新并重新绑定当前卡片，请核对后重新确认')
        }
      }
      return
    }
    updateCardDrawerControls()
  }

  async function runAction(message, fn, opts = {}) {
    if (busy || disposed) return
    if (stalePanel && !opts.readOnly) return toast('请先刷新计划，重新核对最新内容')
    const preserve = opts.preserveScroll !== false
    const scope = currentErrorScope()
    busy = true
    setStatus(message)
    if (initialLoaded) render(true)
    try {
      await fn()
      setScopeError(scope, '')
      offlineError = ''
    } catch (e) {
      const msg =
        (pendingRead ? '已收到回执，回读未确认。' : '') +
        serviceMessage(e,'服务请求失败')
      if (!online) offlineError = msg
      else setScopeError(scope, msg)
      setStatus(msg)
      toast(msg)
    } finally {
      busy = false
      if (!disposed) {
        render(preserve)
        flushDrawerSync()
      }
    }
  }

  // Non-blocking planning wrapper (allows P03 user改口 while an earlier slow
  // plan/revise response is still in flight; confirm stays locked until settled;
  // errors stay strictly scoped to the originating create/draft context).
  async function runPlanningAction(scope, message, fn) {
    if (busy || disposed) return
    const epoch = draftEpochs.get(scope)
    planningInFlight++
    render(true)
    if (currentErrorScope() === scope) setStatus(message)
    const confirmBtns = appEl.querySelectorAll('#confirm, #confirmTop')
    confirmBtns.forEach((b) => (b.disabled = true))
    try {
      await fn()
      if (draftEpochs.get(scope) === epoch) setScopeError(scope, '')
    } catch (e) {
      if (draftEpochs.get(scope) !== epoch) return
      const msg = serviceMessage(e,'规划请求失败，请重试')
      setScopeError(scope, msg)
      if (currentErrorScope() === scope) {
        setStatus(msg)
        toast(msg)
      }
    } finally {
      planningInFlight = Math.max(0, planningInFlight - 1)
      flights.delete(scope)
      if (!planningInFlight && statusText === message) setStatus(source + ' · 已读取计划')
      // Only the page behind the dialog is replaced. Keep the drawer, its
      // input and focus intact, but never leave a stale page behind it.
      if (!disposed) render(true)
    }
  }

  // The revision orders distinct drafts. Within one revision a completed
  // validation can change the question, without incrementing the revision.
  // Object identity marks which entries changed while a read was in flight.
  function mergeDrafts(incoming, nextPlans, snapshot = null, validation = false) {
    const current = new Map(drafts.map(d => [d.id, d]))
    const active = new Set(nextPlans.map(p => p.id))
    const merged = new Map()
    for (const view of incoming) {
      const live = current.get(view.id)
      if (active.has(view.id) || revokedDrafts.has(view.id)) continue
      if (view.raw.approval || view.raw.approved || view.raw.confirmed === true) {
        active.add(view.id)
        continue
      }
      const sameVersion = live?.revision === view.revision
      const keepLocal = live && (live.revision > view.revision ||
        (sameVersion && !validation && (!snapshot || snapshot.get(view.id) !== live)))
      merged.set(view.id, keepLocal ? live : view)
    }
    for (const [id, live] of current) {
      if (active.has(id) || merged.has(id)) continue
      if (!snapshot || snapshot.get(id) !== live) merged.set(id, live)
      else revokedDrafts.add(id)
    }
    for (const id of active) revokedDrafts.add(id)
    drafts = [...merged.values()]
  }

  // The sending tab can disappear between an accepted write and list().
  // Persist only receipt identity and edit stamps, never the submitted text
  // or a command that could be replayed. A fresh list must attest the event.
  function retainEditReceipt(receipt,nodeId,stamps,branchKey) {
    if (memOnly || !Object.values(stamps).some(Boolean)) return
    const {requestId,planId,eventId,revision}=receipt
    try {
      localStorage.setItem(EDIT_RECEIPT+requestId,JSON.stringify({
        requestId,planId,eventId,revision,nodeId,stamps,branchKey,
      }))
    } catch { /* The normal in-memory read-back still works. */ }
  }

  function recoverAcceptedEdits(list) {
    if (memOnly) return
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(EDIT_RECEIPT)) continue
        let r
        try { r=JSON.parse(localStorage.getItem(key)) } catch { continue }
        if (!r?.requestId || key!==EDIT_RECEIPT+r.requestId || !r.eventId ||
            !Number.isSafeInteger(r.revision) || !r.nodeId || !r.stamps) continue
        const plan=list.find(p=>p.id===r.planId && p.revision>=r.revision)
        if (!plan) continue
        const view=getVS(plan.id)
        if (r.branchKey) {
          if (!plan.corrections.some(c=>c.id===r.eventId && c.nodeId===r.nodeId)) continue
          if (r.stamps.text && view.editIds?.[r.branchKey]===r.stamps.text)
            delete view.replyDrafts[r.branchKey]
        } else {
          if (plan.changeReview?.id!==r.eventId || !plan.changeReview.rows.some(c=>c.nodeId===r.nodeId)) continue
          const propKey=JSON.stringify(['propose',r.nodeId])
          const draft=view.proposeDrafts[propKey]
          for (const f of proposalFields) {
            if (draft && r.stamps[f] && view.editIds?.[proposalEdit(propKey,f)]===r.stamps[f] &&
                draft[f].trim()===(f==='reason'?plan.proposal.reason:plan.proposal.changes.find(c=>c.nodeId===r.nodeId).instruction))
              delete draft[f]
          }
        }
        saveUI()
        if (!memOnly) localStorage.removeItem(key)
      }
    } catch { /* Keep the draft when local storage cannot be verified. */ }
  }

  async function readFromService() {
    if (!service?.list)
      throw Error('未接入计划服务，请由桌面宿主连接后重新打开')
    const rawList = structuredClone(await service.list())
    if (!Array.isArray(rawList)) throw Error('服务 list() 返回格式无效')
    const nextPlans = await Promise.all(rawList.map(projectPlan))
    if (new Set(nextPlans.map((p) => p.id)).size !== nextPlans.length)
      throw Error('服务返回重复计划标识')
    if (disposed) return

    if (
      nextPlans.some((n) =>
        plans.some(
          (p) =>
            n.id === p.id &&
            Number.isInteger(n.revision) &&
            Number.isInteger(p.revision) &&
            n.revision < p.revision,
        ),
      )
    )
      throw Error('回读版本过旧，请重新核对')

    let nextDrafts = null
    // list() and drafts() are separate reads. A validation can settle between them.
    const snapshot = new Map(drafts.map(d => [d.id, d]))
    const rejectedAtStart = new Set(rejectedValidations)
    if (service.drafts) {
      const rawDrafts = structuredClone(await service.drafts())
      if (!Array.isArray(rawDrafts)) throw Error('草稿列表格式无效，请重新读取')
      nextDrafts = await Promise.all(rawDrafts.filter(d => d && !nextPlans.some(p => p.id === d.id)).map(projectDraft))
      if (new Set(nextDrafts.map(d => d.id)).size !== nextDrafts.length)
        throw Error('服务返回重复草稿标识')
      if (nextDrafts.some(d => snapshot.get(d.id)?.revision > d.revision))
        throw Error('回读草稿版本过旧，请重新核对')
    }

    if (service.info && !serviceInfo && (!capabilities.length || canBranch || canSetLimit)) {
      try {
        const info = await service.info()
        if (Array.isArray(info?.capabilities)) capabilities = info.capabilities
        serviceInfo = info
        demos = Array.isArray(info?.demos) ? info.demos.filter(d =>
          typeof d?.id === 'string' && d.id && typeof d.goal === 'string' && d.goal.trim()) : []
      } catch {
        // Optional discovery; never blocks read.
      }
    }

    await readProjects()
    await readDraftParents()
    if (canSetLimit) {
      try {
        const next = await service.getSettings()
        settings = validLimit(next?.autoCorrectionLimit) && validLimit(next.revision) ? next : null
      } catch {
        settings = null
      }
    }
    if (disposed) return
    const op = pendingRead
    if (op) {
      const p = nextPlans.find((x) => x.id === op.id)
      if (!p || !op.matches(p))
        throw Error('版本或产物不一致，请重试回读并重新核对')
      if (op.clearDraftKey && (!Object.hasOwn(op,'submittedEdit') ||
          getVS(op.id).editIds?.[op.clearDraftKey]===op.submittedEdit) && (!Object.hasOwn(op, 'submittedText') ||
          getVS(op.id).replyDrafts[op.clearDraftKey] === op.submittedText)) {
        delete getVS(op.id).replyDrafts[op.clearDraftKey]
        saveUI()
      }
      if (op.submittedProposal) {
        const view=getVS(op.id)
        const {key,values,edits}=op.submittedProposal
        const proposal=view.proposeDrafts[key]
        for (const field of proposalFields) {
          const stamp=proposalEdit(key,field)
          if (proposal?.[field]===values[field] && view.editIds?.[stamp]===edits[stamp])
            delete proposal[field]
        }
        saveUI()
      }
      if (op.create) {
        delete ui.unsentCreate[op.contextKey ?? 'new']
        ui.route = {
          page: 'plan',
          planId: op.id,
          draftId: null,
          contextKey: newBlankSlotKey(),
          returnTo: { page: 'home', planId: null },
        }
        saveUI()
      }
      requests.delete(op.key)
      pendingRead = null
    }

    recoverAcceptedEdits(nextPlans)
    const prevDrawerCardKey = activeDrawerCtx?.review?.card
      ? JSON.stringify([
          activeDrawerCtx.plan?.id,
          activeDrawerCtx.plan?.revision,
          activeDrawerCtx.review.card.kind,
          activeDrawerCtx.review.card.id ?? activeDrawerCtx.review.card.nodeId,
          activeDrawerCtx.review.card.version,
          activeDrawerCtx.review.evidenceDigest,
          activeDrawerCtx.review.runIds ?? [],
          (activeDrawerCtx.review.files ?? []).map((f) => [f.path, f.sha256]),
        ])
      : null

    if (!initialLoaded && !op) {
      const create = !nextPlans.length && !nextDrafts?.length && canPlan
      const previous = ui.route.page==='create' && !ui.route.draftId && ui.route.contextKey
      ui.route = {...defaultUIState().route, ...(create ? {page:'create',contextKey:previous || newBlankSlotKey()} : {})}
      ui.homeUI = defaultUIState().homeUI
    }
    online = true
    initialLoaded = true
    stalePanel = false
    plans = nextPlans
    mergeDrafts(nextDrafts ?? [], nextPlans, nextDrafts ? snapshot : null)
    if (nextDrafts) {
      for (const key of rejectedAtStart) rejectedValidations.delete(key)
    }
    for (const scope of staleCorrections) setScopeError(scope, '')
    staleCorrections.clear()
    reconcileReplanMaterials()

    // Reconcile restored route against live server data
    if (ui.route.page==='group' && !plans.some(p=>parentOf(p,projects)?.id===ui.route.groupId)) ui.route = defaultUIState().route
    if (ui.route.page === 'plan' && ui.route.planId && !currentPlan()) {
      if (drafts.some((d) => d.id === ui.route.planId)) {
        ui.route.page = 'create'
        ui.route.draftId = ui.route.planId
        ui.route.contextKey = 'draft:' + ui.route.planId
        ui.route.planId = null
      } else {
        ui.route = {
          page: 'home',
          planId: null,
          draftId: null,
          contextKey: newBlankSlotKey(),
          returnTo: { page: 'home', planId: null },
        }
      }
      saveUI()
    } else if (ui.route.page === 'create' && ui.route.draftId && !currentDraft()) {
      if (plans.some((p) => p.id === ui.route.draftId)) {
        ui.route.page = 'plan'
        ui.route.planId = ui.route.draftId
        ui.route.draftId = null
        ui.route.contextKey = newBlankSlotKey()
      } else {
        ui.route.draftId = null
        ui.route.contextKey = newBlankSlotKey()
      }
      saveUI()
    }

    const recTask =
      op?.recovery &&
      plans
        .find((p) => p.id === op.id)
        ?.nodes.find((n) => n.id === op.recovery.nodeId)
    statusText =
      source +
      ' · ' +
      (recTask?.phase === 'ready'
        ? '重试已批准，尚未启动'
        : op
          ? '已核对服务结果'
          : '已读取计划')

    // Schedule drawer rebind after runAction clears busy=false so controls are never stuck disabled.
    if (dlg.open && drawerStack.length > 0) {
      pendingDrawerSync = {
        rebind: true,
        clearCorrError: true,
        prevDrawerCardKey,
      }
    }
  }

  // Only the foreground read model is refreshed. This never retries a write or
  // a failed read-back. Keep the open drawer/preview alive until reviewed.
  let polling = false
  let stalePanel = false
  function protectPanel() {
    if (!stalePanel) return
    clearComparisonConsent()
    for (const dialog of [dlg,previewDlg]) {
      if (!dialog.open || dialog.querySelector('.update-notice')) continue
      dialog.querySelector('.dh')?.insertAdjacentHTML('afterend', `<div class="update-notice" role="status">
        <span>计划已更新，当前预览已过期。已保留未提交的输入，请刷新后重新核对。</span>
        <button class="btn" data-a="refresh">刷新计划</button></div>`)
    }
    dlg.querySelectorAll('button:not(.dh button):not([data-a=refresh]):not([data-a=drawerBack])')
      .forEach(button=>{button.disabled=true})
    if (branchSession) {
      branchSession.preview=null
      branchSession.invalid=true
    }
  }

  async function pollProgress() {
    const watching = () => !disposed && online && !busy && !planningInFlight && !pendingRead &&
      !document.hidden && !switcherOpen && !openStrategyId &&
      ['home','group','plan'].includes(ui.route.page)
    if (!watching() || polling || stalePanel ||
        !plans.some(p=>['active','tripped'].includes(p.stage) && !p.readOnly)) return
    const previous = plans
    polling = true
    try {
      const list = await service.list()
      if (!watching() || previous !== plans || !Array.isArray(list)) return
      const next = await Promise.all(structuredClone(list).map(projectPlan))
      if (!watching() || previous !== plans) return
      if (new Set(next.map(p=>p.id)).size !== next.length ||
          previous.some(p=>next.some(n=>n.id===p.id && n.revision<p.revision))) return
      const cp = currentPlan()
      const target = cp && next.find(p=>p.id===cp.id)
      if (cp && !target) {
        if (dlg.open) {
          stalePanel=true
          protectPanel()
        }
        setStatus('当前计划已变化，请刷新核对')
        return
      }
      if (JSON.stringify(cp || previous) === JSON.stringify(target || next)) return
      if (dlg.open && (!cp || drawerStack.at(-1)?.kind === 'settings')) return
      captureScroll()
      plans = next
      mergeDrafts([],plans)
      if (dlg.open) {
        stalePanel=true
        protectPanel()
      }
      statusText = source + ' · 进度已更新'
      render(true)
    } catch {
      if (watching() && previous===plans) setStatus('暂时未能获取新进度，可手动刷新')
    } finally {
      polling=false
    }
  }

  function refresh(opts = {}) {
    const isInitial = opts.initial === true
    return runAction(
      pendingRead ? '正在重试回读…' : '正在读取',
      async () => {
        try {
          await readFromService()
        } catch (e) {
          online = false
          initialLoaded = true
          throw e
        }
      },
      { preserveScroll: !isInitial, readOnly:true },
    )
  }

  // ==================== Navigation ====================
  function navigateTo(page, id = null, opts = {}) {
    captureScroll()
    dockTab = null
    switcherOpen = false
    openStrategyId = null
    closeDrawer(false)
    noticeEl.textContent = ''

    const prev =
      ui.route.page === 'create'
        ? ui.route.returnTo
        : { page: ui.route.page, planId: ui.route.planId, groupId:ui.route.groupId }

    if (page==='home' && !plans.length && !drafts.length && online && canPlan) {
      page='create'
      opts.contextKey=ui.route.contextKey || newBlankSlotKey()
    }
    if (page==='group') {
      ui.route={...defaultUIState().route,page,groupId:id}
    } else if (page === 'create') {
      let ctxKey = opts.contextKey
      if (opts.freshBlank && !id) {
        // Fresh blank entry is always isolated from previous unsent drafts and source plans.
        ctxKey = newBlankSlotKey()
      } else if (!ctxKey) {
        ctxKey = id ? 'draft:' + id : newBlankSlotKey()
      }
      if (opts.prefill) {
        ui.unsentCreate[ctxKey] = {
          text: opts.prefill.text,
          materials: (opts.prefill.materials ?? []).map((m) => ({ ...m })),
          meta: opts.prefill.meta ?? null,
          materialSchema: 2,
          materialsEdited: false,
        }
      }
      ui.route = {
        page: 'create',
        planId: null,
        draftId: id,
        contextKey: ctxKey,
        returnTo: prev || { page: 'home', planId: null },
      }
      if (opts.freshBlank) setScopeError('create:' + ctxKey, '')
    } else if (page === 'plan' && id) {
      if (plans.some((p) => p.id === id)) {
        ui.route = {
          page: 'plan',
          planId: id,
          draftId: null,
          contextKey: newBlankSlotKey(),
          returnTo: { page: 'home', planId: null },
        }
      } else if (drafts.some((d) => d.id === id)) {
        ui.route = {
          page: 'create',
          planId: null,
          draftId: id,
          contextKey: 'draft:' + id,
          returnTo: prev || { page: 'home', planId: null },
        }
      } else {
        ui.route = {
          page: 'home',
          planId: null,
          draftId: null,
          contextKey: newBlankSlotKey(),
          returnTo: { page: 'home', planId: null },
        }
      }
    } else {
      ui.route = {
        page: 'home',
        planId: null,
        draftId: null,
        contextKey: newBlankSlotKey(),
        returnTo: { page: 'home', planId: null },
      }
    }

    // Clear stale error on freshly entered blank create or home when online
    if (online && (ui.route.page === 'home' || (ui.route.page === 'create' && !ui.route.draftId && opts.freshBlank))) {
      setScopeError(currentErrorScope(), '')
    }

    saveUI()
    render(false)
    if (ui.route.page === 'create' && !currentDraft()) {
      const ta = appEl.querySelector('#createInput')
      if (ta) ta.focus({ preventScroll: true })
    }
  }

  function buildReplanPrefill(plan) {
    const isRedraft = plan.stage === 'redraft'
    const userAnswers = (plan.nodes ?? [])
      .filter((n) => n.kind === 'user' && n.answer)
      .map((n) => `${n.title}：${n.answer}`)
    // Only include verified user decisions (never system withdrawals or system recommendations!)
    // and never inherit prior approval.
    const oldDecisions = [
      ...(plan.nodes ?? [])
        .filter((n) => {
          if (!n.answer) return false
          const outcome = classifyNodeOutcome(n)
          return outcome?.isUserDecision === true
        })
        .map((n) => `原选择（待复核，不继承本人批准）${n.title}：${n.answer}`),
      ...(plan.verifiableHistory?.decisions ?? [])
        .filter((d) => d?.answer && d.actor !== 'system')
        .map(
          (d) =>
            `历史选择（待复核，不继承本人批准）${d.question || d.nodeId || '历史判断'}：${d.answer}`,
        ),
    ]
    const prefillLines = [
      plan.goal || plan.name,
      plan.success ? `成功标准：${plan.success}` : '',
      ...userAnswers,
      ...oldDecisions,
      isRedraft && plan.feedback ? `补充要求：${plan.feedback}` : '',
    ].filter(Boolean)

    return {
      text: prefillLines.join('\n'),
      materials: (plan.materials ?? []).map((m) => ({ ...m })),
      meta: isRedraft
        ? { kind: 'redraft', planId: plan.id, revision: plan.revision, name: plan.name }
        : {
            kind: 'copy',
            fromPlanId: plan.id,
            fromRevision: plan.revision,
            name: plan.name,
            isolated: plan.isolated === true,
          },
    }
  }

  // A saved round remembers the signed artifact's identity, never its body or a disk path.
  function restoreRoundResults(slot) {
    if (!slot?.project) return
    for (const row of slot.materials) {
      if (!row.previousPlanId || !row.localAttachment || localFiles.has(row.id)) continue
      const plan = plans.find(p => p.id === row.previousPlanId && ['signed', 'completed'].includes(p.stage))
      const match = plan && deliveries(plan).find(({ art }) => art.sha256 === row.sha256 && art.path === row.previousPath)
      if (!match) continue
      const { name, kind, size, sha256 } = row
      localFiles.set(row.id, { name, kind, size, sha256, content: match.art.text })
    }
  }

  function reconcileReplanMaterials() {
    for (const u of Object.values(ui.unsentCreate)) {
      restoreRoundResults(u)
      const meta = u?.meta
      if (!meta || !['redraft', 'copy'].includes(meta.kind)) continue
      const id = meta.fromPlanId ?? meta.planId
      const revision = meta.fromRevision ?? meta.revision
      const sourcePlan = plans.find(p => p.id === id && p.revision === revision)
      if (!sourcePlan || !Number.isSafeInteger(revision)) {
        u.materialReview = 'source'
        continue
      }
      const prefill = buildReplanPrefill(sourcePlan)
      meta.defaultPrefill = prefill
      // The first version of this cache lost identities on same-name rows.
      // Never infer what the user deleted or replace an edited selection.
      if (u.materialSchema !== 2 && u.materialsEdited && u.materials?.length) {
        u.materialReview = 'legacy'
        continue
      }
      if (!u.materialsEdited) u.materials = structuredClone(prefill.materials)
      u.materialSchema = 2
      delete u.materialReview
    }
    saveUI()
  }

  function startReplanFrom(plan) {
    if (!canPlan || !online || pendingRead) {
      toast('当前服务不可用或未接通规划接口')
      return
    }
    const ctxKey = JSON.stringify(['replan', plan.id, plan.revision])
    const defaultPrefill = buildReplanPrefill(plan)
    const existing = ui.unsentCreate[ctxKey]
    if (
      existing &&
      (String(existing.text || '').trim() || existing.materials?.length > 0 || existing.materialsEdited)
    ) {
      existing.meta = { ...(existing.meta ?? defaultPrefill.meta), defaultPrefill }
      navigateTo('create', null, { contextKey: ctxKey })
      toast('已恢复此前未发送的重拟编辑（未覆盖你的改动）')
      return
    }
    navigateTo('create', null, {
      contextKey: ctxKey,
      prefill: {
        ...defaultPrefill,
        meta: { ...defaultPrefill.meta, defaultPrefill },
      },
    })
  }

  // ==================== Live activity ====================
  function liveTarget() {
    const flight = ui.route.page === 'create' && flights.get(currentErrorScope())
    if (flight) return { key: flight.requestId, query: { requestId: flight.requestId }, since: flight.since }
    const p = ui.route.page === 'plan' && currentPlan()
    if (p && !p.readOnly && !p.isolated) return {
      key: p.id, query: { planId: p.id }, titles: new Map(p.nodes.map(n => [n.id, n.title])),
      settled: p.cards.some(c => c.kind === 'signoff') || ['signed', 'completed', 'stopped'].includes(p.stage),
    }
  }

  function liveHtml(target) {
    const rows = live.key === target.key ? live.rows : []
    // Plan updates and activity are fetched separately. A sign-off supersedes stale running rows.
    return renderActivity(target.settled ? rows.filter(r => r.endedAt) : rows,
      { titles: target.titles, waiting: target.since })
  }

  const renderLive = () => {
    const target = liveTarget()
    return target ? `<section class="live" id="live" aria-label="AI 正在做什么">${liveHtml(target)}</section>` : ''
  }

  function surfaceSlot(attrs) {
    return `<section class="task-surface" aria-label="任务进展"><div data-a2ui ${attrs}></div><div class="row" data-native-stops></div><small class="warm" data-surface-error role="status"></small></section>`
  }

  function updateSurface() {
    const el=appEl.querySelector('[data-a2ui]')
    if (!el) return
    void syncSurface(el, service, result=>{
      if (busy || pendingRead || !online || !el.isConnected) throw Error('请等待当前操作完成')
      const id=el.dataset.plan
      if(result.kind==='draft'){
        const d=currentDraft()
        if(!d || d.id!==result.planId || d.revision!==result.revision) throw Error('草稿版本已变化，请刷新核对')
        if(result.op==='revise'){
          const field=appEl.querySelector('#refineInput')
          if(field && !field.disabled){ field.scrollIntoView({block:'center'}); field.focus() }
          return
        }
        if(result.op==='delete') return openDrawer({kind:'draftDelete',draftId:d.id,revision:d.revision})
        if(result.op==='confirm'){
          const btn=appEl.querySelector('#confirmTop:not(:disabled)') || appEl.querySelector('#confirm:not(:disabled)')
          if(!btn) throw Error('当前草稿暂不能确认，请核对提示')
          return btn.click()
        }
        throw Error('草稿操作不可用')
      }
      if(result.kind==='fill'){
        const field=appEl.querySelector('#refineInput')
        if(currentDraft()?.id!==id || !field || field.disabled)throw Error('草案已变化，请刷新')
        const next=[field.value,result.value].filter(Boolean).join('\n')
        if(next.length>field.maxLength)throw Error('修改意见过长，请先精简')
        field.value=next
        field.dispatchEvent(new Event('input',{bubbles:true}))
        field.focus()
        return
      }
      const plan=currentPlan()
      if(!plan || plan.id!==id)throw Error('计划已切换')
      if(result.kind==='preview'){
        const node=plan.nodes.find(n=>n.id===result.nodeId)
        const index=node?.artifacts.findIndex(a=>a.path===result.path && a.sha256===result.sha256 && a.runId===result.runId && a.version===result.version)
        if(index==null || index<0)throw Error('当前成果已更新，请重新核对')
        return openNodeArtifactPreview(node.id,index)
      }
      if(result.kind==='node' && plan.nodes.some(n=>n.id===result.nodeId))return openDrawer({kind:'node',nodeId:result.nodeId})
      if(result.kind==='card'){
        if(result.cardKind==='material'&&plan.revision===result.version&&plan.todos.some(t=>t.nodeId===result.cardId))return openDrawer({kind:'card',cardKind:'material',cardId:result.cardId})
        const card=plan.cards.find(c=>c.id===result.cardId && c.kind===result.cardKind && c.version===result.version)
        if(!card)throw Error('待办版本已变化，请刷新')
        openDrawer({kind:'card',cardId:card.id,cardKind:card.kind})
        if(card.kind==='signoff' && result.feedback){
          const note=dlg.querySelector('#rejectNoteInput')
          if(!note || note.disabled)throw Error('当前成果无法退回，请核对最新版本。')
          const value=[note.value,result.feedback].filter(Boolean).join('\n')
          if(value.length>note.maxLength)throw Error('意见过长，请先精简。')
          note.value=value;note.dispatchEvent(new Event('input',{bubbles:true}));note.focus()
        }
        if(card.kind==='decision'&&result.choice&&!dlg.querySelector('#decisionReply')?.value){
          const choice=[...dlg.querySelectorAll('[data-a=pickChoice]')].find(el=>el.dataset.choiceValue===result.choice)
          if(choice&&!choice.disabled){handleAction('pickChoice',choice);choice.focus()}
        }
        return
      }
      throw Error('此操作不可用')
    })
  }

  let readingLive = false
  async function tickLive() {
    const target = liveTarget()
    if (!target || !online || document.hidden || typeof service?.activity !== 'function') return
    updateSurface()
    if (readingLive) return
    readingLive = true
    try {
      const rows = await service.activity(target.query)
      if (disposed || liveTarget()?.key !== target.key) return
      // An edited draft brings along the calls of its earlier versions.
      live = { key: target.key, rows: rows.filter(r => !target.since || !r.endedAt || new Date(r.startedAt) >= target.since) }
    } catch {
      // The plan is still usable if optional activity cannot be fetched.
      return
    } finally {
      readingLive = false
    }
    const el = appEl.querySelector('#live')
    if (!el) return
    const open = el.querySelector('details')?.open
    const html = liveHtml(liveTarget())
    if (el.dataset.html === html) return
    el.dataset.html = html
    el.innerHTML = html
    if (open) el.querySelector('details')?.setAttribute('open', '')
  }

  // ==================== Folders ====================
  // Both desktop shells supply native panels; browsers cannot reveal a folder's path.
  const native = window.nidoDesktop ?? window.webkit?.messageHandlers?.hive
  const bridge = native && (message => native.postMessage(message))
  const canReadFolder = typeof service?.readFolder === 'function'

  async function pickFolder() {
    const path = bridge ? await bridge({ type: 'folder' }) : window.prompt('粘贴文件夹的完整路径，例如 /Users/me/project')
    if (path?.trim()) return addFolder(path.trim())
  }

  async function addFolder(path) {
    if (disposed || busy || !online || pendingRead || readingFolder || ui.route.page !== 'create') return
    const key = ui.route.contextKey
    const draft = currentDraft()
    readingFolder = true
    render(true)
    try {
      const { files, skipped, folder, ...file } = await service.readFolder(path)
      if (disposed) return
      const editor = draft ? getVS(draft.id) : getUnsent(key)
      if (draft && editor.materialEdit && editor.materialEdit.revision !== draft.revision) return
      const rows = draft ? draftFiles(draft).items : editor.materials
      if (draft) markEdit(editor, 'materialEdit')
      else {
        editGoal(key)
        editor.materialsEdited = true
      }
      const row = { id: 'm_' + crypto.randomUUID(), name: file.name, size: file.size, kind: file.kind, sha256: file.sha256,
        localAttachment: true, folder, files: files.length, skipped }
      const old = rows.findIndex(m => m.folder === folder)
      if (old >= 0) releaseFiles(rows.splice(old, 1, row))
      else rows.push(row)
      localFiles.set(row.id, file)
      saveUI()
    } catch (e) {
      toast(e?.message || '读取文件夹失败，请重试')
    } finally {
      readingFolder = false
      if (!disposed) render(true)
    }
  }

  // ==================== Long-term projects ====================
  async function readProjects() {
    if (typeof service?.projects !== 'function') return
    try {
      projects = await service.projects()
    } catch {
      // Optional grouping; plans stay usable without it.
    }
  }

  async function readDraftParents() {
    if (typeof service?.draftParents !== 'function') { draftParents = {}; return }
    try {
      const next = await service.draftParents()
      draftParents = next && typeof next === 'object' && !Array.isArray(next) ? next : {}
    } catch {
      draftParents = {}
    }
  }

  const lastRound = project => Math.max(0, ...project.rounds.map(r => r.round))
  const stageOf = id => {
    const p = plans.find(p => p.id === id)
    if (!p) return drafts.some(d => d.id === id) ? '待你核对' : ''
    return ['signed', 'completed'].includes(p.stage) ? '已完成' : ['stopped', 'cancelled'].includes(p.stage) ? '已停止' : p.isWaiting ? '等你处理' : '进行中'
  }
  // A round may have been planned more than once. Its newest existing plan stands for it.
  function roundsOf(project) {
    const rounds = new Map()
    for (const r of project.rounds) if (stageOf(r.planId)) rounds.set(r.round, r)
    return [...rounds.values()]
  }
  const latestRound = project => project && roundsOf(project).at(-1)
  function projectOf(planId) {
    for (const project of projects) {
      const found = project.rounds.find(r => r.planId === planId)
      if (found) return { project, round: found.round }
    }
  }

  function renderRounds(planId) {
    const place = projectOf(planId)
    if (!place) return ''
    return `<nav class="rounds" aria-label="长期项目的轮次"><span>${icon('plans', 14)} 长期项目</span>
      ${roundsOf(place.project).map(r => `<button type="button" class="${r.round === place.round ? 'on' : ''}" data-a="openRound"
        data-project-id="${esc(place.project.id)}" data-plan-id="${esc(r.planId)}">第 ${r.round} 轮 <small>${stageOf(r.planId)}</small></button>`).join('')}
    </nav><p class="small muted">长期目标 · ${esc(place.project.goal)}</p>`
  }

  function startNextRound(plan) {
    if (!plan || !canPlan || !online || busy || pendingRead) return
    const place = projectOf(plan.id)
    const round = (place ? lastRound(place.project) : 1) + 1
    const key = JSON.stringify(['round', place?.project.id ?? plan.id, round])
    const existing = ui.unsentCreate[key]
    if (!existing) {
      const slot = getUnsent(key)
      slot.project = place
        ? { id: place.project.id, name: place.project.name, goal: place.project.goal, round }
        : { id: crypto.randomUUID(), name: plan.name, goal: plan.goal || plan.name, round, firstPlanId: plan.id }
      // The AI has no memory between plans, so the last results go along as files.
      for (const { node, art } of deliveries(plan)) {
        const file = { name: `第 ${round - 1} 轮成果 · ${resultName(node, art).replace(/\.md$/, '')}.md`, kind: 'text/markdown',
          size: new TextEncoder().encode(art.text).byteLength, sha256: art.sha256, content: art.text }
        const { content, ...row } = { id: 'm_' + crypto.randomUUID(), ...file, localAttachment: true,
          previousPlanId: plan.id, previousPath: art.path }
        slot.materials.push(row)
        localFiles.set(row.id, file)
      }
      editGoal(key)
      saveUI()
    }
    navigateTo('create', null, { contextKey: key })
    if (!existing && place?.project.folder) return addFolder(place.project.folder)
  }

  // ==================== Rendering: Top Bar & Plan Switcher ====================
  function renderTopbar() {
    const page = portfolioRoute().page
    const cp = ui.route.page==='plan' ? currentPlan() : null
    const cd = currentDraft()
    const activePlans = plans.filter((p) => !p.isolated && !p.readOnly)
    const archivedPlans = plans.filter((p) => p.readOnly && !p.isolated)
    const isolatedPlans = plans.filter((p) => p.isolated)
    const waitCount = activePlans.filter((p) => p.isWaiting).length
    const unsentEntries = listNonEmptyUnsent(ui.unsentCreate)

    let swLabel = '我的计划'
    let swDot = ''
    if (page === 'plan') {
      if (cp) {
        swLabel = cp.name
        swDot = `<i class="dot ${cp.isolated ? 'red' : cp.readOnly ? 'gray' : cp.isWaiting ? 'gold' : ''}"></i>`
      } else {
        swLabel = '正在读取计划…'
        swDot = `<i class="dot gray"></i>`
      }
    } else if (page === 'create') {
      if (cd) {
        swLabel = `草稿 · ${cd.name}`
        swDot = `<i class="dot gray"></i>`
      } else if (ui.route.draftId && !initialLoaded) {
        swLabel = '正在读取草稿…'
        swDot = `<i class="dot gray"></i>`
      } else {
        const curUnsent = peekUnsent(ui.route.contextKey || 'new')
        swLabel = curUnsent.meta ? '重新规划 · 新草稿' : '新建计划'
        swDot = `<i class="dot"></i>`
      }
    }

    const ret = ui.route.returnTo || { page: 'home', planId: null }
    const retPlan =
      ret.page === 'plan' && ret.planId
        ? plans.find((p) => p.id === ret.planId)
        : null
    const backLabel = retPlan ? '返回原计划' : '返回我的计划'

    const switcherHtml = `<div class="switcher-wrap" id="switcherWrap">
      <button type="button" class="switcher-btn ${switcherOpen ? 'open' : ''}" data-a="toggleSwitcher" aria-haspopup="menu" aria-expanded="${switcherOpen ? 'true' : 'false'}" aria-label="切换计划与视角">
        ${swDot}<span class="sw-label">${esc(swLabel)}</span>${icon('down', 14)}
      </button>
      ${
        switcherOpen
          ? `<div class="switcher-menu" role="menu" aria-label="计划切换菜单">
        <div class="sw-scroll">
          <button type="button" class="sw-item ${page === 'home' ? 'active' : ''}" data-a="goHome" role="menuitem">
            ${icon('plans', 16)}
            <div class="sw-main">
              <span class="sw-title">我的计划（总览）</span>
              <span class="sw-meta">共 ${plans.length + drafts.length} 项${waitCount ? ` · ${waitCount} 项待处理` : ''}</span>
            </div>
            ${waitCount ? `<span class="sw-badge">${waitCount}</span>` : ''}
          </button>

          ${
            activePlans.length
              ? `<div class="sw-sec">进行中与已完成（${activePlans.length}）</div>` +
                activePlans
                  .map((p) => {
                    const isCur = page === 'plan' && cp?.id === p.id
                    const vs = ui.viewState[p.id]
                    const pr = p.progressStats
                    const evIssue = hasEvidenceGapOrConflict(p)
                    return `<button type="button" class="sw-item ${isCur ? 'active' : ''}" data-a="openPlan" data-plan-id="${esc(p.id)}" role="menuitem">
                      <i class="dot ${p.isWaiting ? 'gold' : ''}"></i>
                      <div class="sw-main">
                        <span class="sw-title">${esc(p.name)}</span>
                        <span class="sw-meta">
                          <span>${pr.done}/${pr.total} 步</span>
                          ${p.materials?.length ? `<span>· 材料 ${p.materials.length}</span>` : ''}
                          ${vs?.selectedNodeId ? `<span>· 已选节点</span>` : ''}
                        </span>
                      </div>
                      ${
                        p.isWaiting
                          ? `<span class="sw-badge">${p.cards?.some((c) => c.kind === 'signoff') ? '待签收' : p.cards?.some((c) => c.kind === 'recovery') ? '待核对' : evIssue ? '待核实' : '待处理'}</span>`
                          : p.stage === 'stopped'
                            ? '<span class="sw-badge soft">已停止</span>'
                          : p.stage === 'signed' || p.stage === 'completed'
                            ? `<span class="sw-badge soft">完成</span>`
                            : ''
                      }
                    </button>`
                  })
                  .join('')
              : ''
          }

          ${
            drafts.length || unsentEntries.length
              ? `<div class="sw-sec">草案和没写完的目标（${drafts.length + unsentEntries.length}）</div>` +
                unsentEntries
                  .map(([uKey, uVal]) => {
                    const isCur = page === 'create' && !cd && ui.route.contextKey === uKey
                    const label = uVal.pendingPlan ? '建稿结果待核对' : uVal.meta?.name
                      ? `未发重拟 · ${uVal.meta.name}`
                      : '写了一半的目标'
                    const preview = (uVal.text || '').trim().slice(0, 22) || '仅含材料标识'
                    return `<button type="button" class="sw-item ${isCur ? 'active' : ''}" data-a="resumeUnsent" data-ctx-key="${esc(uKey)}" role="menuitem">
                      <i class="dot gray"></i>
                      <div class="sw-main">
                        <span class="sw-title">${esc(label)}</span>
                        <span class="sw-meta"><span>${esc(preview)}${(uVal.text || '').trim().length > 22 ? '…' : ''}</span>${uVal.materials?.length ? `<span>· 材料 ${uVal.materials.length}</span>` : ''}</span>
                      </div>
                      <span class="sw-badge soft">继续</span>
                    </button>`
                  })
                  .join('') +
                drafts
                  .map((d) => {
                    const isCur = page === 'create' && cd?.id === d.id
                    return `<button type="button" class="sw-item ${isCur ? 'active' : ''}" data-a="openDraft" data-draft-id="${esc(d.id)}" role="menuitem">
                      <i class="dot gray"></i>
                      <div class="sw-main">
                        <span class="sw-title">${esc(d.name)}</span>
                        <span class="sw-meta">
                          <span>草稿 v${d.revision}</span>
                          <span>· ${d.canConfirm ? '待确认' : '待核对'}</span>
                          ${d.materials?.length ? `<span>· 材料 ${d.materials.length}</span>` : ''}
                        </span>
                      </div>
                      <span class="sw-badge soft">草稿</span>
                    </button>`
                  })
                  .join('')
              : ''
          }

          ${
            archivedPlans.length
              ? `<div class="sw-sec">只读归档历史（${archivedPlans.length}）</div>` +
                archivedPlans
                  .map((p) => {
                    const isCur = page === 'plan' && cp?.id === p.id
                    return `<button type="button" class="sw-item ${isCur ? 'active' : ''}" data-a="openPlan" data-plan-id="${esc(p.id)}" role="menuitem">
                      <i class="dot gray"></i>
                      <div class="sw-main">
                        <span class="sw-title">${esc(p.name)}</span>
                        <span class="sw-meta"><span>${esc(p.ruleVersion || '只读归档')}</span></span>
                      </div>
                      <span class="sw-badge soft">归档</span>
                    </button>`
                  })
                  .join('')
              : ''
          }

          ${
            isolatedPlans.length
              ? `<div class="sw-sec">异常隔离只读（${isolatedPlans.length}）</div>` +
                isolatedPlans
                  .map((p) => {
                    const isCur = page === 'plan' && cp?.id === p.id
                    return `<button type="button" class="sw-item ${isCur ? 'active' : ''}" data-a="openPlan" data-plan-id="${esc(p.id)}" role="menuitem">
                      <i class="dot red"></i>
                      <div class="sw-main">
                        <span class="sw-title">${esc(p.name)}</span>
                        <span class="sw-meta"><span>${esc(p.isolationReason || '异常隔离')}</span></span>
                      </div>
                      <span class="sw-badge danger">隔离</span>
                    </button>`
                  })
                  .join('')
              : ''
          }
        </div>
        <div class="sw-foot">
          <button type="button" class="sw-create" data-a="goNew" role="menuitem" ${!online || !canPlan || busy || pendingRead ? 'disabled' : ''}>
            ${icon('plus', 16)} 新建计划
          </button>
        </div>
      </div>`
          : ''
      }
    </div>`

    const statusBadge = `<span class="status-chip ${(!online && initialLoaded) || pendingRead ? 'offline' : ''}" role="status" title="${esc(statusText)}">${esc(statusText)}</span>`
    const refreshBtn = `<button type="button" class="util-btn" id="refresh" data-a="refresh" ${busy ? 'disabled' : ''}>${icon('refresh', 14)}<span>${pendingRead ? '重试回读' : '刷新'}</span></button>`

    const back = page==='create' && !cd && !dockTab && (plans.length || drafts.length || cd || peekUnsent(ui.route.contextKey).meta)
    const parent = cp ? parentOf(cp,projects) : (cd ? parentOf({ ...cd, isDraft:true }, projects, draftParents) : null)
    const settingsButton = `<button class="util-btn" data-a="openDrawer" data-drawer="settings" aria-label="设置">${icon('settings',16)}设置</button>`
    return `<header class="topbar pf-top">
      <div class="topbar-left">
        ${back ? `<button class="btn subtle" data-a="createBack">${icon('arrowLeft',15)}${esc(backLabel)}</button>` : ''}
        ${page==='group' || page==='plan' || (page==='create' && cd) ? `<div class="pf-crumb-row">
          <button class="link pf-crumb pf-back-all brand-btn" data-a="goHome">${icon('arrowLeft',14)}返回全部计划</button>
          ${parent && parent.name!==(cp?.name||cd?.name)?`<span>/</span><button class="link pf-crumb" data-a="openGroup" data-group-id="${esc(parent.id)}">${esc(parent.name)}</button>`:''}
          ${cp || cd ? `<span>/</span><span class="pf-crumb">${esc(cp?.name || cd?.name || '')}</span>` : ''}
          ${cp||page==='group'?`<button class="btn subtle" data-a="backLevel">返回上一级</button>`:''}
        </div>` : ''}
        ${page==='home' && (drafts.length || unsentEntries.length) ? switcherHtml : ''}
      </div>
      <div class="topbar-right">${serviceInfo?.planningStatus && /不可用|未接通|异常|错误/.test(serviceInfo.planningStatus) ? `<small>规划模型 · ${esc(serviceInfo.planningStatus)}</small>` : ''}${statusBadge}${refreshBtn}${settingsButton}</div>
    </header>`
  }

  function renderHome(groupId) {
    const warning = pendingRead ? '已收到回执，等待核对最新版本。' : offlineError || getScopeError('home')
    return `${warning ? `<p class="pf-alert" role="alert">${esc(warning)}</p>` : ''}
      ${!online && !plans.length && initialLoaded ? '<button id="create" class="btn" disabled>离线，暂不能新建计划</button>':''}
      ${initialLoaded ? renderPortfolio({plans,drafts,projects,home:portfolioView(groupId),groupId,expand:preferences().expand,
        overrides:expanded,now:nowMs(),manage:!!service?.lifecycle,canDeleteDraft:!!service?.draftLifecycle,draftParents}) : ''}`
  }

  function renderDock(){
    if (!dockTab) return `<button class="pf-mascot" data-a="dock" title="对话或新计划" aria-label="Nido · 对话或新计划"><span class="np-mascot" aria-hidden="true"></span></button>`
    const fresh=dockTab==='new'
    const pending=plans.filter(p=>p.isWaiting && !p.archived)
    return `<aside class="pf-dock" aria-label="Nido">
      <div class="between"><div class="tabs"><button data-a="dock" class="${fresh?'':'on'}">对话</button><button data-a="dockNew" class="${fresh?'on':''}">${icon('plus',14)} 新计划</button></div>
      <button class="icon" data-a="hideDock" aria-label="收起对话">${icon('close',16)}</button></div>
      ${fresh ? renderCreateSpace() : `<p>${pending.length?`${pending.length} 个计划需要你处理。`:'目前没有待处理事项。'}</p>
        ${pending.slice(0,3).map(p=>`<button class="link" data-a="openPlan" data-plan-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}
        <textarea id="talkInput" class="box-input" rows="3" maxlength="8000" placeholder="想聊什么？">${esc(talkText)}</textarea>
        <div data-chat><button class="btn primary" ${service?.chat && service?.previewRoute?'':'disabled'}>发送</button><div role="status"></div><small data-surface-error></small></div>
        ${!service?.chat ? '<small>当前服务未接入对话。</small>':''}`}
    </aside>`
  }

  function showDock(tab){
    if (busy || pendingRead) return
    if (tab==='new' && dockTab!=='new') {
      captureScroll()
      ui.route={page:'create',draftId:null,planId:null,contextKey:dockKey,returnTo:ui.route}
    } else if (tab!=='new' && dockTab==='new') ui.route=ui.route.returnTo
    dockTab=tab
    render(true)
    if (tab) appEl.querySelector(tab==='new'?'#createInput':'#talkInput')?.focus({preventScroll:true})
  }

  function limitField(id, label, value, placeholder = '') {
    return `<label class="limit-field">${esc(label)}
      <input id="${id}" type="text" inputmode="numeric" autocomplete="off" value="${esc(value ?? '')}"
        placeholder="${esc(placeholder)}" aria-label="${esc(label)}" ${busy || !online || pendingRead ? 'disabled' : ''}> 次
    </label>`
  }

  function goalBlocked(slot, text = slot.text) {
    return Boolean(slot.materialReview || hasUnread(slot.materials) || !String(text || '').trim() ||
      (slot.project && !slot.project.goal.trim()) || busy || readingFolder || !online || !canPlan || pendingRead ||
      checkingGoal || (slot.demoId && !demos.some(d => d.id === slot.demoId && d.goal === text)))
  }

  function draftLimitChanged(draft) {
    const value = getVS(draft.id).editedLimit
    return value !== undefined && readLimit(value) !== draft.raw.autoCorrectionLimit
  }

  function renderDemoOptions(unsent) {
    if (unsent.meta || !demos.length) return ''
    if (unsent.demoId) return `<div class="trial-demos">
      <span>这是示例，不会调用真实 AI</span>
      <button type="button" class="link" data-a="leaveDemo">切回我的目标</button>
    </div>`
    return `<div class="trial-demos">
      <small>想先看看效果？试一份示例</small>
      ${demos.map(d=>`<button class="btn" data-a="pickDemo" data-demo-id="${esc(d.id)}">${esc(d.title || d.goal)}</button>`).join('')}
    </div>`
  }

  // While the first plan is being made, show the work itself instead of a locked form.
  function renderPlanning(flight) {
    return `<div class="create-shell"><main class="create-stage planning">
      ${renderSteps(1)}
      ${surfaceSlot(`data-request="${esc(flight.requestId)}"`)}
      <h1 class="create-heading">AI 正在拆解你的目标</h1>
      <blockquote class="planning-goal">${esc(flight.text)}</blockquote>
      ${flight.materials.length ? `<small class="muted">参考 · ${esc(flight.materials.join('、'))}</small>` : ''}
      ${renderLive()}
      <p class="muted">完成后会给你一份步骤草案，由你核对后才开始执行。</p>
      <div class="actions"><button type="button" class="btn" data-a="goHome">先去看其他计划</button></div>
      <small class="dim">离开这个页面不影响 AI 继续。请不要退出 Nido。</small>
    </main></div>`
  }

  // ==================== Rendering: Standalone Full-Page Create & Draft (U02-U05, P01-P04) ====================
  function renderCreateSpace() {
    const draft = currentDraft()
    const ctxKey = ui.route.contextKey || newBlankSlotKey()

    if (!draft && ui.route.draftId && !initialLoaded) {
      return `<div class="create-shell">
        <main class="create-stage">
          <div class="next" style="width:100%">
            <div class="signet">${icon('live', 19)}</div>
            <div class="grow">
              <b>正在读取草稿详情…</b>
              <small>首读完成后将恢复原草稿视图与未发修改。</small>
            </div>
          </div>
        </main>
      </div>`
    }

    if (!draft) {
      const unsent = peekUnsent(ctxKey)
      const text = unsent.text || ''
      const mats = unsent.materials || []
      const meta = unsent.meta
      const project = unsent.project
      const round = project?.round ?? 1
      const flight = flights.get('create:' + ctxKey)
      if (flight) return renderPlanning(flight)
      const demo = demos.find(d => d.id === unsent.demoId && d.goal === text)
      const isReplan = Boolean(meta)
      const otherUnsent = listNonEmptyUnsent(ui.unsentCreate).filter(
        ([k]) => k !== ctxKey,
      )
      const createErr = getScopeError('create:' + ctxKey)

      return `<div class="create-shell pf-create">
        <main class="create-stage">
          ${dockTab ? '' : `<span class="np-mascot pf-intro" role="img" aria-label="Nido"></span><h1 class="create-heading"><label for="createInput" id="create">${isReplan ? '基于原计划重新规划' : round > 1 ? `第 ${round} 轮，想改进什么？` : '想做成什么？'}</label></h1>`}
          ${project ? `<div class="project-goal">
            <label for="projectGoal"><b>长期目标</b><small>${round > 1 ? '一直不变的方向，需要时可以调整' : '你想长期把什么做好？每一轮都会记得它'}</small></label>
            <textarea id="projectGoal" class="box-input" rows="2" maxlength="4000" placeholder="例如：让 Lane 成为团队每天都愿意用的测试工具" ${busy || pendingRead ? 'disabled' : ''}>${esc(project.goal)}</textarea>
            <label for="createInput"><b>${round > 1 ? `第 ${round} 轮做什么` : '第 1 轮先做什么'}</b><small>${round > 1 ? '写下上一轮哪里不满意，这一轮想要什么' : '先挑一件最想推进的事'}</small></label>
          </div>` : ''}
          ${
            !isReplan && !text.trim() && !mats.length && otherUnsent.length
              ? `<div class="hint" style="width:100%;margin-bottom:14px">
                  <div class="between" style="gap:10px;flex-wrap:wrap">
                    <span class="small">还有 <b>${otherUnsent.length}</b> 份写了一半的目标：</span>
                    <div class="actions">
                      ${otherUnsent
                        .slice(0, 3)
                        .map(
                          ([k, v]) =>
                            `<button type="button" class="btn" data-a="resumeUnsent" data-ctx-key="${esc(k)}">继续：${esc((v.meta?.name || v.text || '材料草稿').trim().slice(0, 14))}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                </div>`
              : ''
          }

          ${
            isReplan
              ? `<div class="hint" style="width:100%;margin-bottom:16px">
                  <div class="between" style="gap:8px;flex-wrap:wrap">
                    <div>
                      <b>参考计划：</b>${esc(meta.name || meta.planId || meta.fromPlanId)}
                      <br><small>已带入原来的目标和材料，原计划不会改变。${unsent.materialsEdited && !mats.length ? '原来的材料已全部移除。' : ''}</small>
                    </div>
                    ${meta.defaultPrefill && !unsent.materialReview ? `<button type="button" class="btn subtle" data-a="resetReplanPrefill">恢复默认预填</button>` : ''}
                  </div>
                  ${unsent.materialReview === 'source'
                    ? '<p role="alert">来源版本已变或暂不可读，编辑已保留。请刷新或从最新计划重新规划。</p>'
                    : unsent.materialReview === 'legacy'
                      ? `<p role="alert">旧版暂存的材料可能不完整。请按原清单重新核对，重新选择要保留的材料。替换附件不会改动目标文字。</p>
                         <button class="btn" data-a="reviewMaterials">用来源清单替换附件并重新核对</button>`
                      : ''}
                </div>`
              : ''
          }

          ${unsent.pendingPlan ? `<p class="hint warn" id="pendingPlan">上次拆解没有收到结果。再点一次会接着查，不会重复花费。改了内容就算新的一次。</p>` : ''}
          <div class="composer">
            <textarea id="createInput" rows="4" maxlength="8000" aria-label="输入本次想完成的目标" placeholder="${round > 1 ? '例如：上一轮的方案太大了，这一轮只做店铺列表缓存，要能直接照着改' : '用一两句话说清想要什么结果。例如：根据项目现状，写一份下个月的改进计划'}" ${unsent.demoId ? 'readonly' : ''} ${busy || !online || pendingRead ? 'disabled' : ''}>${esc(text)}</textarea>

            ${
              mats.length
                ? `<div class="composer-materials" aria-label="已附加材料标识">
                    ${renderMaterialChips(mats, true,localFiles)}
                    ${mats.some(m => !m.id && !m.sha256) ? '<small class="warm">部分旧材料无法确认内容，建议移除后重新添加。</small>' : ''}
                  </div>`
                : isReplan && unsent.materialsEdited
                  ? `<div class="composer-materials" aria-label="已清空全部材料">
                      <small class="warm">原来的材料已全部移除，这次不会使用。</small>
                    </div>`
                  : ''
            }


            <div class="composer-bar">
              <div class="composer-tools">
                <label class="tool-btn" title="${esc(fileHint)}" ${unsent.demoId ? 'hidden' : ''}>
                  ${icon('clip', 15)}添加文件
                  <input id="localFileInput" type="file" accept="${acceptText}" multiple class="sr-only" ${busy || !online ? 'disabled' : ''}>
                </label>
                ${canReadFolder && !unsent.demoId ? `<button type="button" class="tool-btn" data-a="pickFolder" ${busy || readingFolder || !online || pendingRead ? 'disabled' : ''}>${icon('plans', 15)}${readingFolder ? '正在读取…' : '添加文件夹'}</button>` : ''}
                <button type="button" class="btn subtle" data-a="clearUnsent" ${!unsent.demoId && (text || mats.length) ? '' : 'hidden'}>清空内容</button>
              </div>
              <div class="composer-send">
                <span class="composer-hint">⌘ Enter 发送</span>
                <button type="button" id="submitGoalBtn" class="btn primary" data-a="submitGoal" ${goalBlocked(unsent) || (unsent.proposal && !unsent.pendingPlan) ? 'disabled' : ''}>
                  <span>${checkingGoal ? '正在分析…' : unsent.pendingPlan ? '继续上次拆解' : demo ? '试拆解' : '发送'}</span>${icon('arrow', 15)}
                </button>
              </div>
            </div>
          </div>

          ${service?.codeStart&&!unsent.demoId&&!project&&!isReplan ? '<details class="trial-panel" data-code><summary>修改代码</summary><section></section><p role="status"></p></details>' : ''}
          ${strategyPanel(unsent.proposal,plans,unsent.answer)}
          ${!dockTab && !isReplan && !project && !demo && !unsent.proposal ? exampleButtons() : ''}
          ${canSetLimit ? `<details class="more" ${unsent.limitInput ? 'open' : ''}><summary>更多设置</summary>
            ${limitField('createLimit','检查不通过时，AI 自己最多重做',unsent.limitInput,settings ? '默认 '+settings.autoCorrectionLimit : '默认')}
            <small>超过次数会停下来问你。填 0 表示每次都先问你。</small>
          </details>` : ''}
          ${unsent.demoId || !service?.strategy ? renderDemoOptions(unsent) : ''}
          ${
            createErr
              ? `<div class="hint danger" role="alert" style="width:100%;margin-top:14px">${esc(createErr)}</div>`
              : ''
          }

          <div class="page-foot" style="width:100%;padding-top:12px">
            <span>${text.trim() || mats.length ? '写的内容会自动保存，随时可以回来继续。' : ''}</span>
          </div>
        </main>
      </div>`
    }

    // Expanded Progressive Draft View in the SAME Full-Page Space!
    const vs = getVS(draft.id)
    const val = draft.validation
    const editedRows=vs.materialEdit?.items ?? originalRows(draft)
    const outdated=vs.materialEdit && vs.materialEdit.revision!==draft.revision
    const retrying = validating.has(validationKey(draft))
    const retryAllowed = canRetryValidation && retryableDraft(draft) && !rejectedValidations.has(validationKey(draft))
    const groups = resolvePlanStrategies({ ...draft, isDraft: true }, nowMs())
    const delivTitle = draft.zeroDeliverable
      ? '仅做判断 · 无交付文件'
      : draft.deliverables.length
        ? `交付 ${draft.deliverables.length} 件`
        : '还没有确定的成果'
    const delivDesc = draft.zeroDeliverable
      ? '完成后直接结束，不需要签收'
      : draft.deliverables.length
        ? draft.deliverables.map((d, i) => `${i + 1}. ${d.title}`).join(' · ')
        : '请在下方说明最后想拿到什么'

    const dated = draft.startAt && draft.endAt
    const total = totalDuration(draft.minutes)
    const schedTitle =
      dated
        ? `${draft.startAt} – ${draft.endAt}`
        : total || '估时待补充'
    const schedDesc = [
      dated && total ? '计划总时长 '+total : '',
      draft.deadline ? `截止 ${draft.deadline}` : '',
      dated ? '' : '按各步骤的估计时间计算',
    ]
      .filter(Boolean)
      .join(' · ')

    const validationLabel = {
      ok:'已通过', materials:'待核对附件', oversized:'请求过大', ambiguous:'待澄清',
      timeout:'待重新核对', missing_deliverable:'待补齐交付内容',
    }[val.status] || '暂不可确认'
    const scopeHelp = val.needsScope
      ? '请在修改框填写每一步要用的文件名，或说明哪一步不用附件，再点「修改方案」。'
      : ''
    const editLink = scopeHelp || val.status==='oversized'
      ? `<div class="actions" style="margin-top:10px">
          <button class="btn" type="button" data-a="reviewRefine" data-target="refineInput">${scopeHelp?'填写附件用途':'修改草案'}</button>
        </div>` : ''
    const valBannerHtml =
      val.status === 'timeout'
        ? `<div class="hint warn" style="margin-top:14px">
            <b>${esc(val.blockReason || '计划已保留，暂时没能核对交付内容')}</b>
            <p class="small" style="margin-top:4px">${!canRetryValidation
              ? '当前服务未接入重试核对。可继续编辑草稿或刷新查看结果。'
              : !retryAllowed
                ? '当前草稿状态不支持重试核对，请刷新或继续修改。'
                : '仅核对当前版本，未发送的修改会保留。你也可以继续编辑。'}</p>
            <div class="actions" style="margin-top:10px">
              <button type="button" class="btn primary" data-a="retryDraftValidation" ${!retryAllowed || retrying || busy || !online || pendingRead ? 'disabled' : ''}>${retrying ? '正在核对…' : '重试核对'}</button>
            </div>
          </div>`
        : val.status === 'ambiguous'
          ? `<div class="hint warn" style="margin-top:14px">
              <b>${val.needsScope?'待核对附件':'交付范围澄清'} · ${esc(val.question || val.blockReason)}</b>
              ${val.message && val.message !== val.question ? `<p class="small" style="margin-top:4px">${esc(val.message)}</p>` : ''}
              ${scopeHelp ? `<p class="small">${esc(scopeHelp)}</p>` : ''}
              ${editLink}
              ${
              val.choices.length
                ? `<div class="actions" style="margin-top:10px">${val.choices
                    .map(
                      (ch, idx) =>
                        `<button type="button" class="btn" data-a="clarifyDraft" data-idx="${idx}" ${busy || !online || pendingRead ? 'disabled' : ''}>${esc(ch)}</button>`,
                    )
                    .join('')}</div>`
                : ''
              }
            </div>`
          : !draft.canConfirm
            ? `<div class="hint warn" style="margin-top:14px">
                <b>${val.needsScope || val.status==='oversized' ? validationLabel : '确认前校验未通过'}</b>
                <p class="small" style="margin-top:4px">${esc(val.blockReason)}</p>
                ${scopeHelp ? `<p class="small">${esc(scopeHelp)}</p>` : ''}
                ${editLink}
                ${val.missing.length ? `<p class="small" style="margin-top:4px">待补项：${esc(val.missing.join('；'))}</p>` : ''}
                ${val.suggestions?.length ? `<div class="stack" style="gap:4px;margin-top:6px"><small><b>调整建议（由你决定是否重拆）：</b></small>${val.suggestions.map((s) => `<small>· ${esc(s.summary)}${s.reason ? '（' + esc(s.reason) + '）' : ''}</small>`).join('')}</div>` : ''}
              </div>`
            : ''

    return `<div class="create-shell">
      <main class="create-stage expanded">
        ${renderSteps(flights.has('draft:' + draft.id) ? 1 : 2)}
        ${renderLive()}

        <div class="draft-head">
          <div class="page-head-main">
            ${renderRounds(draft.id)}
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <span class="pill neutral">草案${draft.revision > 1 ? ` · 改过 ${draft.revision - 1} 次` : ''}</span>
              <small>确认之前不会执行任何步骤</small>
            </div>
            <div class="title-row">
              <h1>${esc(draft.name)}</h1>
              ${renderStrategyBadge({ ...draft, isDraft: true }, groups, { openStrategyId })}
            </div>
            <p class="goal-text">${esc(draft.goal)}</p>
            ${renderHardConstraints(draft.raw.hardConstraints)}
            ${draft.canConfirm && draft.raw.hardConstraints?.length && val.status === 'ok' && val.message
              ? `<small>${esc(val.message)}</small>` : ''}
            ${draft.success ? `<small>成功标准：${esc(draft.success)}</small>` : ''}
            ${
              draft.materials.length
                ? `<div class="composer-materials" style="padding:6px 0 0">
                    ${renderMaterialChips(draft.materials)}
                  </div>`
                : ''
            }
            ${
              draft.notes.length
                ? `<div class="change-trail">${draft.notes
                    .slice(-4)
                    .map(
                      (n) =>
                        `<span class="pill">已按意见修订：${esc(String(n).slice(0, 28))}${String(n).length > 28 ? '…' : ''}</span>`,
                    )
                    .join('')}</div>`
                : ''
            }
          </div>
          <div class="actions">
            ${service?.draftLifecycle ? `<button type="button" class="btn" data-a="deleteDraftDirect" ${busy || !online || pendingRead ? 'disabled' : ''}>删除草稿</button>` : ''}
            <button type="button" id="confirmTop" class="btn primary" data-a="confirmDraft" ${!draft.canConfirm || busy || planningInFlight > 0 || !online || pendingRead || confirmInFlight ? 'disabled' : ''}>
              <span>开始执行</span>${icon('arrow', 15)}
            </button>
          </div>
        </div>

        ${
          draft.fromSummary || draft.fromPlanId
            ? `<div class="hint" style="margin-top:14px">
                <b>参考原计划生成的新草案</b>
                ${draft.fromSummary ? `<p class="small" style="margin-top:4px">${esc(formatFromSummary(draft.fromSummary))}</p>` : ''}
              </div>`
            : ''
        }

        ${valBannerHtml}
        ${getScopeError('draft:' + draft.id) ? `<div class="hint danger" role="alert" style="margin-top:12px">${esc(getScopeError('draft:' + draft.id))}</div>` : ''}

        <div class="draft-meta-grid draft-meta-simple">
          <div class="meta-box">
            <small>你会拿到</small>
            <b>${esc(delivTitle)}</b>
            <p>${esc(delivDesc)}</p>
          </div>
          <div class="meta-box">
            <small>${dated?'时间安排':'预计用时'}</small>
            <b>${esc(schedTitle)}</b>
            <p>${esc(schedDesc)}</p>
          </div>
        </div>

        <div class="draft-section-head">
          <div class="row" style="gap:8px">
            <h3>AI 打算这样做</h3>
          </div>
          <small>${draft.nodes.length} 个步骤</small>
        </div>

        ${surfaceSlot(`data-plan="${esc(draft.id)}" data-draft="${esc(draft.revision)}"`)}
        <div class="board">
          ${renderPlanGantt(draft, { isDraft: true, now: nowMs() })}
        </div>

        <div class="draft-refine-wrap">
          <div class="stack" style="gap:7px">
            <label for="refineInput" class="small muted" style="font-weight:550">想调整？直接告诉 AI</label>
            <textarea id="refineInput" rows="2" maxlength="8000" placeholder="例如：去掉第二步，最后给我一份能直接用的清单" ${busy || !online || pendingRead ? 'disabled' : ''}>${esc(vs.refineDraft || '')}</textarea>
            <div class="attachment-editor">
              <label class="tool-btn">${icon('clip',15)}添加文件
                <input id="draftFileInput" type="file" accept="${acceptText}" multiple class="sr-only" ${busy || !online || pendingRead || outdated ? 'disabled' : ''}>
              </label>
              ${canReadFolder ? `<button type="button" class="tool-btn" data-a="pickFolder" ${busy || readingFolder || !online || pendingRead || outdated ? 'disabled' : ''}>${icon('plans', 15)}${readingFolder ? '正在读取…' : '添加文件夹'}</button>` : ''}
              ${vs.materialEdit ? '<small class="dim">改了材料，也请写一句怎么用它。</small>' : ''}
              ${renderMaterialChips(editedRows,'revise',localFiles)}
              ${vs.materialEdit && !editedRows.length ? '<small>已清空附件，更新后生效。</small>' : ''}
              ${outdated ? '<small class="warm">草案版本已更新。请核对新版后放弃旧附件修改并重新选择。<button class="btn subtle" data-a="discardDraftFiles">放弃旧附件修改</button></small>' : ''}
            </div>
            <div id="refineNotice" class="hint warn" role="status" hidden>
              这些修改还没有生效。请先点「修改方案」，或放弃修改。
              <button class="btn subtle" type="button" data-a="discardRefine">放弃修改</button>
            </div>
          </div>
          <div class="actions" style="justify-content:flex-end">
            <button type="button" id="reviseBtn" class="btn" data-a="reviseDraft" ${busy || !online || !canPlan || pendingRead ? 'disabled' : ''}>修改方案</button>
          </div>
        </div>

        <details id="validationDetails" style="margin-top:14px;border-top:1px solid var(--fine);padding-top:11px">
          <summary class="small muted" style="cursor:pointer;font-weight:550">更多设置和技术信息</summary>
          ${canSetLimit && validLimit(draft.raw.autoCorrectionLimit) ? `<div class="trial-limit">
            ${limitField('draftLimit','检查不通过时，AI 自己最多重做',vs.editedLimit ?? draft.raw.autoCorrectionLimit)}
            <small>改动后点「修改方案」生效。</small>
          </div>` : ''}
          <p class="small muted" style="margin-top:6px">
            检查结果：${esc(validationLabel)}${val.repairCount ? `，AI 自动补齐 ${val.repairCount} 次` : ''}。${esc(draft.canConfirm ? val.message || '' : val.blockReason || '')}
            <br>预算：${esc(formatBudget(draft.budget))} · ${esc(formatAuthorization(draft.authorization))}${draft.limitation ? ' · ' + esc(draft.limitation) : ''}
            草案编号 ${esc(draft.id)} · 第 ${draft.revision} 版${draft.ruleVersion ? ` · 规则 ${esc(draft.ruleVersion)}` : ''}
          </p>
        </details>

        <div class="draft-confirm-bar ${draft.canConfirm ? '' : 'blocked'}">
          <div>
            <b style="font-size:14.5px">${draft.canConfirm ? '步骤没问题就开始吧' : '还不能开始，请先处理上面的提示'}</b>
            <small style="display:block;margin-top:2px">开始后可以随时看到 AI 在做什么，完成后由你签收。</small>
          </div>
          <div class="actions">
            <button type="button" class="btn" data-a="createBack" ${busy ? 'disabled' : ''}>先放着</button>
            <button type="button" id="confirm" class="btn primary primary-lg" data-a="confirmDraft" ${!draft.canConfirm || busy || planningInFlight > 0 || !online || pendingRead || confirmInFlight ? 'disabled' : ''}>
              <span>开始执行</span>${icon('arrow', 15)}
            </button>
          </div>
        </div>

      </main>
    </div>`
  }

  // ==================== Rendering: Single-Plan Execution Detail (U06, Q01-Q10, D01-D05, R01-R03) ====================
  function renderPlanDetail() {
    const p = currentPlan()
    if (!p) {
      if (!initialLoaded) {
        return `<main class="page">
          <div class="next" style="margin-top:14px">
            <div class="signet">${icon('live', 19)}</div>
            <div class="grow">
              <b>正在读取计划详情…</b>
              <small>首读完成后将恢复原计划页、选中节点与滚动位置。</small>
            </div>
          </div>
        </main>`
      }
      return `<main class="page">
        <div class="next warn" style="margin-top:14px">
          <div class="signet">${icon('ask', 19)}</div>
          <div class="grow">
            <b>当前计划已不存在或服务未连接</b>
            <small>${esc(offlineError || '请刷新或返回我的计划总览。')}</small>
          </div>
          <div class="actions">
            <button type="button" class="btn" data-a="refresh">重新读取</button>
            <button type="button" class="btn primary" data-a="goHome">返回我的计划</button>
          </div>
        </div>
      </main>`
    }
    const vs = getVS(p.id)
    if (!vs.view || vs.view==='chart') vs.view='execution'
    const now = nowMs()
    const groups = resolvePlanStrategies(p, now)

    const recoveryCard = p.stage !== 'tripped' && p.cards.find((c) => c.kind === 'recovery')
    const signoffCard = p.cards.find((c) => c.kind === 'signoff')
    const decisionCard = p.cards.find((c) => c.kind === 'decision')
    const change = p.stage==='active' && !p.readOnly ? p.changeReview : null
    const changeButton = change ? `<button type="button" class="btn primary" data-a="openDrawer" data-drawer="changes">${change.locked?'核对变更提案':'处理变更提案'} ${icon('arrow', 15)}</button>` : ''
    const serviceCard = p.cards.find(c=>c.kind==='budget') || p.cards.find(c=>c.kind==='failure')
    const todo = p.todos?.[0]
    const emptySignoff =
      signoffCard &&
      !signoffCard.targets?.length &&
      !signoffCard.manifest?.length
    const evIssue = hasEvidenceGapOrConflict(p)

    const comparisonNode=p.nodes.find(n=>n.id===p.primaryComparisonId && n.interruptedComparison)
    const comparison=comparisonNode?.interruptedComparison
    const comparisonButton=n=>`<button class="btn" data-a="node" data-node-id="${esc(n.id)}">${n.interruptedComparison.reason?'查看比较':'核对比较'}</button>`
    const statusPill = p.isolated
      ? `<span class="pill danger">已隔离 · 只读</span>`
      : p.readOnly
        ? `<span class="pill neutral">只读归档</span>`
        : p.stage === 'stopped'
          ? '<span class="pill neutral">已停止</span>'
        : p.stage === 'signed'
          ? `<span class="pill">已签收</span>`
          : p.stage === 'completed'
            ? `<span class="pill">已完成 · 无需签收</span>`
            : p.stage === 'redraft'
              ? `<span class="pill amber">需重新规划</span>`
              : p.stage === 'cancelled'
                ? `<span class="pill neutral">已取消</span>`
              : p.handoffs.length
                ? '<span class="pill amber">待你接手</span>'
              : serviceCard
                ? `<span class="pill amber">${serviceCard.kind==='budget'?'预算待确认':'执行失败'}</span>`
              : recoveryCard
                  ? `<span class="pill amber">待核对中断</span>`
                  : signoffCard
                    ? `<span class="pill amber">待签收</span>`
                    : decisionCard
                      ? `<span class="pill amber">${evIssue ? (evIssue === 'conflict' ? '证据冲突' : '待核实证据') : '等你选择'}</span>`
                      : evIssue
                        ? `<span class="pill amber">${evIssue === 'conflict' ? '证据冲突' : '待核实证据'}</span>`
                        : todo
                          ? `<span class="pill amber">待补材料</span>`
                        : change
                          ? `<span class="pill amber">${change.locked?'变更待核对':'变更待确认'}</span>`
                        : comparison
                          ? `<span class="pill ${p.isWaiting?'amber':'neutral'}">${p.comparisonLabel}</span>`
                          : `<span class="pill">${p.correctionWaitLabel || (p.nodes.some(n => n.research?.checking) ? '调研依据核验中' : '进行中')}</span>`

    // Next-step CTA stays inside the plan via right drawer (never leaves the plan!)
    let nextBanner = ''
    if (p.isolated) {
      const vh = p.verifiableHistory
      const canCopy = vh ? vh.canReplanCopy !== false : Boolean(p.goal)
      nextBanner = `<div class="next danger">
        <div class="signet">${icon('isolated', 19)}</div>
        <div class="grow">
          <b>历史记录已隔离只读 · ${esc(p.isolationReason)}</b>
          <small>${
            vh
              ? `可核实事件 ${vh.eventCount ?? '?'} 条${vh.errorCode ? ' · 错误码 ' + esc(vh.errorCode) : ''}${vh.rawEventsSha256 ? ' · 摘要 ' + esc(vh.rawEventsSha256.slice(0, 12)) + '…' : ''}。禁止静默认签、补签或改写原库。`
              : '原记录保留只读，禁止静默认签或重派；其他计划可正常访问。'
          }</small>
          ${!canCopy ? `<p class="small danger-text" style="margin-top:4px"><b>${esc(vh?.insufficientReason || '历史资料不足，无法还原为新草稿。')}</b></p>` : ''}
        </div>
        <div class="actions">
          ${canCopy ? `<button type="button" class="btn primary" data-a="replanCurrent" ${!online || !canPlan || busy || pendingRead ? 'disabled' : ''}>复制目标与材料新建草稿</button>` : ''}
        </div>
      </div>`
    } else if (p.readOnly) {
      nextBanner = `<div class="next">
        <div class="signet">${icon('lock', 19)}</div>
        <div class="grow">
          <b>只读历史计划 · 保留原始事件与回执</b>
          <small>${esc(p.progress || '未绑定规划器，禁止改写原库')}</small>
        </div>
        <div class="actions">
          ${p.goal ? `<button type="button" class="btn" data-a="replanCurrent" ${!online || !canPlan || busy || pendingRead ? 'disabled' : ''}>复制为独立新草稿</button>` : ''}
        </div>
      </div>`
    } else if (p.stage === 'redraft') {
      nextBanner = `<div class="next amber">
        <div class="signet">${icon('edit', 19)}</div>
        <div class="grow">
          <b>缺少交付物 · 需重新规划</b>
          <small>${esc(p.feedback || '请补齐明确交付物后生成独立新草稿，旧计划保留历史。')}</small>
        </div>
        <div class="actions">
          <button type="button" class="btn primary" data-a="replanCurrent" ${!online || !canPlan || busy || pendingRead ? 'disabled' : ''}>重新规划</button>
        </div>
      </div>`
    } else if (p.stage === 'stopped') {
      nextBanner = `<div class="next">
        <div class="grow"><b>已停止，无待执行工作</b>
        <small>旧成果和分支记录仍可查看。没有新的执行或签收等待。</small></div>
      </div>`
    } else if (p.stage === 'completed' || p.stage === 'signed') {
      const place = projectOf(p.id)
      const newer = place && place.round < lastRound(place.project)
      nextBanner = `<div class="next finished">
        <div class="signet">${icon('done', 19)}</div>
        <div class="grow">
          <b>${place ? `第 ${place.round} 轮完成了` : p.stage === 'signed' ? '完成了，你已签收' : '完成了，这次不需要签收'}</b>
          <small>${newer ? '后面的轮次已经开始。' : '还想继续改进？开始下一轮，Nido 会带上这次的成果。'}</small>
        </div>
        <div class="actions">${newer
          ? `<button type="button" class="btn" data-a="openRound" data-project-id="${esc(place.project.id)}">看最新一轮 ${icon('arrow', 15)}</button>`
          : `<button type="button" class="btn primary" data-a="nextRound" data-plan-id="${esc(p.id)}" ${!online || !canPlan || busy || pendingRead ? 'disabled' : ''}>开始第 ${(place?.round ?? 1) + 1} 轮 ${icon('arrow', 15)}</button>`}</div>
      </div>`
    } else if (emptySignoff) {
      nextBanner = `<div class="next amber">
        <div class="signet">${icon('ask', 19)}</div>
        <div class="grow">
          <b>服务仍要求交付，但清单为空，暂不能签收</b>
          <small>拒绝空签，请刷新核对服务交付清单。</small>
        </div>
        <div class="actions">
          <button type="button" class="btn" data-a="refresh" ${busy ? 'disabled' : ''}>重新核对</button>
        </div>
      </div>`
    } else {
      const ctaBtn = recoveryCard
        ? `<button type="button" class="btn primary review" data-a="openCard" data-card-kind="recovery" data-card-id="${esc(recoveryCard.id)}">核对中断执行 ${icon('arrow', 15)}</button>`
        : serviceCard
          ? `<button class="btn primary review" data-a="openCard" data-card-kind="${serviceCard.kind}" data-card-id="${esc(serviceCard.id)}">${serviceCard.kind==='budget'?'查看与扩额':'查看失败并重试'} ${icon('arrow',15)}</button>`
        : signoffCard
          ? `<button type="button" class="btn primary review" data-a="openCard" data-card-kind="signoff" data-card-id="${esc(signoffCard.id)}">查看并签收 ${icon('arrow', 15)}</button>`
          : decisionCard
            ? `<button type="button" class="btn primary review" data-a="openCard" data-card-kind="decision" data-card-id="${esc(decisionCard.id)}">查看取舍并选择 ${icon('arrow', 15)}</button>`
            : todo
              ? `<button type="button" class="btn primary review" data-a="openCard" data-card-kind="material" data-card-id="${esc(todo.nodeId)}">补充本人材料 ${icon('arrow', 15)}</button>`
              : ''
      const sharedInfo = p.sharedMaterialState.count
        ? p.sharedMaterialState.running
          ? '共用材料正在并行整理中'
          : p.sharedMaterialState.ready
            ? `共用材料已备好（${p.sharedMaterialState.done}/${p.sharedMaterialState.count}）`
            : ''
        : ''
      const metaSub = [
        p.budgetWait,
        p.waitingOnSystem && p.waitingOnSystem!==p.summary ? p.waitingOnSystem : '',
        change && !decisionCard && p.eta==='待选择后更新'
          ? '处理变更后更新预计剩余时间'
          : p.hasActiveChecks && !decisionCard && p.eta==='待选择后更新'
          ? '核验后更新预计剩余时间'
          : p.eta && p.stage==='active' && p.ruleVersion==='hive-v1'
          ? (p.eta==='已完成' ? '步骤已全部完成' : '预计还需 '+p.eta)
          : p.eta && p.stage!=='tripped' ? `预计：${p.eta}` : '',
        p.waitMinutes > 0 ? `${formatElapsed('等待',p.waitMinutes)}（不计为 AI 已执行时长）` : '',
        sharedInfo,
        p.stage === 'active' && p.signed?.length
          ? `已签收 ${p.signed.length} 次交付，计划仍在进行`
          : '',
      ]
        .filter(Boolean)
        .join(' · ')

      nextBanner = p.handoffs.length && !ctaBtn && !change ? '' : `<div class="next ${p.isWaiting ? 'amber' : ''}${comparison?' comparison-summary':''}">
        <div class="signet">${icon(p.stage === 'signed' ? 'done' : p.isWaiting ? 'ask' : 'spark', 19)}</div>
        <div class="grow">
          <b>${esc(p.summary)}</b>
          ${comparison?`<p class="small">${esc(comparison.reason || comparison.item.message)}</p>`:''}
          ${p.deadline ? `<p class="small ${p.deadlineAtRisk ? 'warm' : 'muted'}">原截止 ${esc(p.deadline)}${p.deadlineAtRisk ? ' · 可能延期（保留原日期，不自行顺延）' : ''}</p>` : ''}
          ${metaSub ? `<small>${esc(metaSub)}</small>` : ''}
        </div>
        <div class="actions">${ctaBtn}${changeButton}${comparison?comparisonButton(comparisonNode):''}</div>
      </div>`
    }

    const withdrawalBanner = p.withdrawals.length
      ? `<div class="hint" style="margin-bottom:12px">
          <div class="between" style="gap:8px;flex-wrap:wrap">
            <b>系统已撤回旧选择（${p.withdrawals.length} 条）</b>
            ${p.withdrawals.at(-1).nodeId ? `<button type="button" class="link" data-a="node" data-node-id="${esc(p.withdrawals.at(-1).nodeId)}">在原节点查看依据与纠正</button>` : ''}
          </div>
          ${p.withdrawals
            .map(
              (w) =>
                `<p class="small" style="margin-top:4px">${w.questionVersion != null ? `问题 v${w.questionVersion}` : ''}${w.cardVersion != null ? ` · 卡 v${w.cardVersion}` : ''}${w.evidenceVersion ? ` · 证据 ${esc(w.evidenceVersion)}` : ''}：${esc(w.reason)}（系统撤回 · 不计作本人偏好或批准）</p>`,
            )
            .join('')}
        </div>`
      : ''

    // Isolated plan verifiable history card (materials + historical decisions marked needs_review)
    const verifiableHistoryPanel =
      p.isolated && p.verifiableHistory
        ? `<div class="card stack" style="margin-bottom:12px;gap:10px" data-verifiable-history="true">
            <div class="between">
              <b>可核实历史信息（只读 · 不继承本人批准）</b>
              <small>${p.verifiableHistory.eventCount != null ? `事件 ${p.verifiableHistory.eventCount} 条` : ''}${p.verifiableHistory.errorCode ? ` · ${esc(p.verifiableHistory.errorCode)}` : ''}</small>
            </div>
            ${
              p.verifiableHistory.materials?.length
                ? `<div class="stack" style="gap:4px">
                    <small><b>可核实历史材料（${p.verifiableHistory.materials.length} 份）</b></small>
                    <div class="row" style="gap:6px;flex-wrap:wrap">${renderMaterialChips(p.verifiableHistory.materials)}</div>
                  </div>`
                : '<small class="muted">无额外可核实历史材料。</small>'
            }
            ${
              p.verifiableHistory.decisions?.length
                ? `<div class="stack" style="gap:6px">
                    <small><b>可核实历史决定（${p.verifiableHistory.decisions.length} 条 · 仅作重拟参考，待复核）</b></small>
                    ${p.verifiableHistory.decisions
                      .map((d) => {
                        const isSys = d.actor === 'system'
                        return `<div class="hint" style="margin:0">
                          <div class="between" style="gap:8px;flex-wrap:wrap">
                            <span class="small"><b>${esc(d.question || d.nodeId || '历史判断')}：</b>${esc(d.answer || '')}</span>
                            <span class="pill ${isSys ? 'neutral' : 'amber'}">${isSys ? '系统记录 · 非本人批准' : '待复核 · 不继承批准'}</span>
                          </div>
                        </div>`
                      })
                      .join('')}
                  </div>`
                : '<small class="muted">无历史决定记录。</small>'
            }
          </div>`
        : ''

    // Actionable cards strip (when multiple cards/todos exist simultaneously)
    const actionChips = []
    for (const c of p.cards) {
      if (c.kind === 'budget' || c.kind === 'failure') {
        actionChips.push(`<button class="btn review" data-a="openCard" data-card-kind="${c.kind}" data-card-id="${esc(c.id)}">${c.kind==='budget'?'查看与扩额':'查看失败并重试'} · ${esc(nodeLabel(p,c.nodeId) || p.name)}</button>`)
      }
      if (c.kind === 'signoff' && !c.manifest?.length && !c.targets?.length) continue
      if (['decision', 'signoff', 'recovery'].includes(c.kind)) {
        const nodeTitle = p.nodes.find((n) => n.id === c.nodeId)?.title ?? p.name
        const lbl =
          c.kind === 'recovery'
            ? `核对中断 · ${nodeTitle}`
            : c.kind === 'decision'
              ? `待选择 · ${nodeTitle}`
              : c.nodeId
                ? `签收 · ${nodeTitle}`
                : `终态签收 · ${p.name}`
        actionChips.push(
          `<button type="button" class="btn review" data-a="openCard" data-card-kind="${esc(c.kind)}" data-card-id="${esc(c.id)}">${esc(lbl)}</button>`,
        )
      }
    }
    for (const t of p.todos ?? []) {
      const nodeTitle = p.nodes.find((n) => n.id === t.nodeId)?.title ?? t.nodeId
      actionChips.push(
        `<button type="button" class="btn review" data-a="openCard" data-card-kind="material" data-card-id="${esc(t.nodeId)}">补材料 · ${esc(nodeTitle)}</button>`,
      )
    }

    const listHtml = p.nodes.length
      ? p.nodes
          .map((n) => {
            const outcome = classifyNodeOutcome(n)
            const pillCls = n.branchStopped || n.submittedStatus ? 'neutral' :
              n.status === 'waiting' || n.needsReview
                ? 'amber'
                : n.status === 'failed'
                  ? 'danger'
                  : n.status === 'done'
                    ? ''
                    : 'neutral'
            const stateTxt = n.branchStopped ? '已停止' : n.handoff ? '待你接手' : n.suggestion?.status==='pending' && change ? '变更待确认' : n.submittedStatus ? n.submittedStatus : n.needsReview
              ? '待核对'
              : n.status === 'done' && outcome
                ? outcome.label
                : {
                    done: '已完成',
                    running: n.reusable ? '共用材料整理中' : '进行中',
                    waiting: n.research?.checking ? '调研依据核验中' :
                      n.decision?.basis?.conflict
                        ? '证据冲突'
                        : n.decision?.basis?.gap || n.research?.issue || (n.kind === 'decision' && n.phase === 'waiting_external' && !n.withdrawal)
                          ? '缺少证据'
                          : n.phase === 'waiting_user'
                            ? '待补材料'
                            : n.phase === 'waiting_human' ? '等你选择' : n.observing ? '观察中' : '等待中',
                    paused: '已暂停',
                    failed: '执行失败',
                    planned: '未开始',
                  }[n.status] || n.status
            const metaParts = [
              n.purpose ? PURPOSE_LABELS[n.purpose] || n.purpose : '',
              n.reusable ? '共用材料' : '',
              n.gate || n.why || '',
            ].filter(Boolean)
            const stateIcon = n.branchStopped ? 'later' : n.submittedStatus ? 'live' : n.status === 'done' ? 'done' : n.status === 'running' ? 'live' : n.status === 'failed' ? 'failed' : n.status === 'waiting' ? 'ask' : 'later'
            return `<button type="button" class="listItem ${vs.selectedNodeId === n.id ? 'selected' : ''}" data-a="node" data-node-id="${esc(n.id)}">
              <span class="status ${stateIcon}">${icon(stateIcon, 17)}</span>
              <span class="grow">
                <b>${esc(n.title)}</b>
                <span class="muted small">${esc(metaParts.join(' · '))}</span>
              </span>
              <span class="pill ${pillCls}">${esc(stateTxt)}</span>
            </button>`
          })
          .join('')
      : `<div style="padding:28px 18px;text-align:center" class="muted">此计划暂无可展示阶段。</div>`

    return `<main class="page">
      <div class="page-head">
        <div class="page-head-main">
          ${renderRounds(p.id)}
          <div class="title-row">
            <h1>${esc(p.name)}</h1>
            ${renderStrategyBadge(p, groups, { openStrategyId })}
            ${statusPill}
          </div>
          ${p.goal ? `<p class="goal-text">${esc(p.goal)}</p>` : ''}
          ${renderHardConstraints(p.hardConstraints)}
          ${totalDuration(p.minutes) ? `<small>原计划总时长 ${esc(totalDuration(p.minutes))}</small>` : ''}
          ${formatUsage(p) ? `<small class="usage">${esc(formatUsage(p))}</small>` : ''}
          ${p.success ? `<small>成功标准：${esc(p.success)}</small>` : ''}
          ${
            p.materials.length
              ? `<div class="row small muted" style="gap:6px;flex-wrap:wrap;margin-top:2px">${icon('clip', 13)}<span>参考材料：${p.materials.map((m) => esc(m.name)).join('、')}</span></div>`
              : ''
          }
        </div>
        <div class="actions">
          ${service?.lifecycle ? `<button class="btn" data-a="managePlan" data-plan-id="${esc(p.id)}">管理计划</button>`:''}
          ${
            !p.isolated && canPlan
              ? `<button type="button" class="btn" data-a="replanCurrent" ${!online || busy || pendingRead ? 'disabled' : ''}>${icon('edit', 14)}重新规划</button>`
              : ''
          }
        </div>
      </div>


      ${nextBanner}
      ${surfaceSlot(`data-plan="${esc(p.id)}" data-revision="${esc(p.revision)}"`)}
      ${renderResults(p)}
      <details class="pf-live"><summary>执行记录</summary>${renderLive()}</details>
      ${p.nodes.filter(n=>n.interruptedComparison && n!==comparisonNode).map(n=>`<div class="branch-summary comparison-summary ${n.interruptedComparison.reason?'':'attention'}">
        <div class="grow"><b>${n.interruptedComparison.accepted?'等待比较结果':'补证比较中断'} · ${esc(n.title)}</b>
        <p>${esc(n.interruptedComparison.reason || n.interruptedComparison.item.message)}</p></div>
        ${comparisonButton(n)}</div>`).join('')}
      ${p.stage==='stopped' ? stoppedDeliveries(p) : ''}
      ${renderCorrectionSummary(p)}
      ${verifiableHistoryPanel}
      ${withdrawalBanner}
      ${getScopeError('plan:' + p.id) ? `<div class="hint danger" role="alert" style="margin-bottom:10px">${esc(getScopeError('plan:' + p.id))}</div>` : ''}
      ${actionChips.length > 1 ? `<div class="actions" style="margin-bottom:10px">${actionChips.join('')}</div>` : ''}

      <div class="toolbar">
        <div class="toolbar-left">
          <div class="tabs" role="tablist">
            <button type="button" class="${vs.view === 'execution' ? 'on' : ''}" data-a="planView" data-view="execution" role="tab">执行分析</button>
            <button type="button" class="${vs.view === 'timeline' ? 'on' : ''}" data-a="planView" data-view="timeline" role="tab">步骤时间表</button>
            <button type="button" class="${vs.view === 'list' ? 'on' : ''}" data-a="planView" data-view="list" role="tab">${icon('list', 15)}步骤列表</button>
          </div>
          <span id="selectedNode" class="pill neutral" ${vs.selectedNodeId ? '' : 'hidden'}>已选步骤 · <button type="button" class="link" style="padding:0 4px" data-a="node" data-node-id="${esc(vs.selectedNodeId || '')}">${esc(p.nodes.find((n) => n.id === vs.selectedNodeId)?.title || vs.selectedNodeId || '')}</button></span>
        </div>
        <div class="date-ctrl">
          ${icon('date', 15)}
          <span>${p.startAt && p.endAt ? `${esc(p.startAt)} – ${esc(p.endAt)}` : ''}</span>
          ${vs.view === 'timeline' ? `<button type="button" class="icon" data-a="planZoom" title="${vs.zoom ? '适应窗口' : '放大时间轴'}" aria-label="${vs.zoom ? '适应窗口' : '放大时间轴'}">${icon(vs.zoom ? 'minus' : 'zoom', 16)}</button>` : ''}
        </div>
      </div>

      <div class="board">
        ${vs.view === 'execution' ? '<section data-execution></section>' : vs.view === 'timeline' ? renderPlanGantt(p, { isDraft: false, now, zoom: vs.zoom, selectedNodeId: vs.selectedNodeId }) : listHtml}
      </div>
      ${renderBranchHistory(p)}

      <div class="page-foot">
        <details class="tech"><summary>技术信息</summary><small>计划编号 ${esc(p.id)} · 版本 ${p.revision ?? 0}${p.origin ? ` · 来源 ${esc(p.origin)}` : ''}${p.ruleVersion ? ` · 规则 ${esc(p.ruleVersion)}` : ''}${validLimit(p.autoCorrectionLimit) ? ` · AI 自己最多重做 ${p.autoCorrectionLimit} 次` : ''}</small></details>
        <div class="row" style="gap:8px">
          <button type="button" class="link" data-a="openDrawer" data-drawer="log">计划记录</button>
          <button type="button" class="link" data-a="goHome">返回我的计划</button>
        </div>
      </div>
    </main>`
  }

  // The service owns the dependency walk, cumulative attempt count and allowed actions.
  const nodeLabel = (p, id) => p.nodes.find(n => n.id === id)?.title || id
  const nodeNames = (p, ids) => Array.isArray(ids) ? ids.map(id => nodeLabel(p, id)).join('、') : ''
  const countLabel = c => validLimit(c.attempt) && validLimit(c.limit)
    ? `已自动纠错 ${c.attempt} / ${c.limit} 次` : ''
  function branchStatus(c,p) {
    if (c.status === 'needs_user') return p.handoffs.includes(c) ? '待你接手' : '纠错已暂停'
    if (c.status === 'stopped') return '此分支已停止'
    if (c.status === 'resolved') return '问题已处理'
    return c.actor === 'system' ? '已自动纠错' : '已按你的要求调整'
  }

  function renderCorrectionSummary(p) {
    if (!p.corrections.length) return ''
    const last = p.corrections.at(-1)
    if (last.status === 'needs_user' && !p.handoffs.length) return ''
    const notices = p.handoffs.length ? p.handoffs : [last]
    return notices.map(c => {
      const waiting = p.handoffs.includes(c)
      return `<div class="branch-summary ${waiting ? 'attention' : ''}">
        <div class="grow">
          <b>${esc(branchStatus(c,p))} · ${esc(nodeLabel(p,c.nodeId))}</b>
          <p>${esc(c.reason)}</p>
          ${c.help && waiting ? `<p>需要你提供 · ${esc(c.help)}</p>` : ''}
          <small>${esc(countLabel(c))}${c.instruction && c.status !== 'stopped' ? (waiting ? ' · 建议调整 · ' : ' · 已应用 · ') + esc(c.instruction) : ''}</small>
        </div>
        <button class="btn ${waiting ? 'primary' : ''}" data-a="node" data-node-id="${esc(c.nodeId)}">${waiting ? '接手处理' : '查看节点'}</button>
      </div>`
    }).join('')
  }

  function artifactButton(node, art) {
    const index = node.artifacts.indexOf(art)
    return `<button type="button" class="btn artifact-link" data-a="previewNodeArt" data-node-id="${esc(node.id)}" data-idx="${index}">
      ${icon('file',14)}<span>${art.historical ? '旧版 · ' : ''}${esc(resultName(node,art))} · 第 ${esc(art.version)} 版</span></button>`
  }

  /** Results waiting for a signature or already signed, each once and in its current version. */
  function deliveries(plan) {
    const card = plan.cards.find(c => c.kind === 'signoff')
    const items = [...(plan.signed ?? []).flatMap(receipt => receipt.manifest ?? []), ...(card?.manifest ?? [])]
    const found = new Map()
    for (const item of items) for (const node of plan.nodes) {
      const index = node.artifacts.findIndex(a => a.path === item.path && a.sha256 === item.sha256 && !a.historical)
      if (index >= 0) found.set(node.id + item.path, { node, index, art: node.artifacts[index] })
    }
    return [...found.values()]
  }

  function renderResults(plan) {
    const rows = deliveries(plan)
    if (!rows.length || plan.stage === 'stopped') return ''
    const waiting = plan.cards.some(c => c.kind === 'signoff')
    return `<section class="results">
      <header class="between"><h3>${waiting ? '成果，等你签收' : '成果'}</h3><small>${rows.length} 件</small></header>
      ${rows.map(({node,index,art}) => {
        const ref = `data-node-id="${esc(node.id)}" data-idx="${index}"`
        return `<div class="result">
          ${icon('file', 20)}
          <button type="button" class="grow" data-a="previewNodeArt" ${ref}>
            <b>${esc(resultName(node, art))}</b><small>${esc(excerpt(art.text))}</small></button>
          <button type="button" class="btn" data-a="previewNodeArt" ${ref}>打开</button>
          <button type="button" class="btn subtle" data-a="saveArt" ${ref}>存为文件</button>
        </div>`}).join('')}
    </section>`
  }

  function stoppedDeliveries(plan) {
    const buttons = []
    for (const receipt of plan.signed ?? []) {
      for (const item of receipt.manifest ?? []) {
        const node=plan.nodes.find(n=>n.id===item.nodeId && !n.branchStopped && n.current===item.runId)
        const art=node?.artifacts.find(a=>a.path===item.path && a.runId===item.runId &&
          a.sha256===item.sha256 && a.version===item.version)
        if (art) buttons.push(`<div><b>${esc(node.title)}</b>${artifactButton(node,art)}</div>`)
      }
    }
    return buttons.length ? `<section class="trial-panel signed-output">
      <h3>已签收的独立成果</h3>${buttons.join('')}</section>` : ''
  }

  function renderBranchHistory(p, nodeId) {
    const entries = p.corrections.filter(c => !nodeId || c.nodeId === nodeId ||
      c.failedNodeId === nodeId || c.affectedNodeIds?.includes(nodeId))
    if (!entries.length) return ''
    return `<details class="branch-history">
      <summary>${icon('history',15)} 分支历史 · ${entries.length} 条</summary>
      <div class="stack">${entries.slice().reverse().map(c => {
        const previous = Array.isArray(c.previous) ? c.previous : []
        const evidence = Array.isArray(c.evidence) ? c.evidence : []
        return `<article>
          <b>${esc(branchStatus(c,p))} · ${esc(nodeLabel(p,c.nodeId))}</b>
          <p class="small">${esc(c.reason)}</p>
          ${c.instruction && c.status !== 'stopped' ? `<p>${c.status==='applied'?'已应用要求':'当时的建议'} · ${esc(c.instruction)}</p>` : ''}
          <small>${esc(countLabel(c))} · ${esc(c.actor === 'system' ? '系统' : '本人')} ${esc(c.at)}</small>
          ${c.affectedNodeIds?.length ? `<p class="small">影响 · ${esc(nodeNames(p,c.affectedNodeIds))}</p>` : ''}
          ${c.reusedNodeIds?.length ? `<p class="small">沿用 · ${esc(nodeNames(p,c.reusedNodeIds))}</p>` : ''}
          ${evidence.map(e=>`<blockquote>${esc(e.quote)}<br><small>${esc(nodeLabel(p,e.nodeId))} · v${esc(e.version)}</small></blockquote>`).join('')}
          ${previous.map(old => {
            const node = p.nodes.find(n=>n.id===old.nodeId)
            const artifacts = node?.artifacts.filter(a=>old.runId && a.runId === old.runId && a.version === old.version) || []
            return `<div class="prior-output">
              <small>旧版只读 · ${esc(nodeLabel(p,old.nodeId))} · v${esc(old.version)}</small>
              ${old.instruction ? `<p class="small">${esc(old.instruction)}</p>` : ''}
              ${artifacts.map(art=>artifactButton(node,art)).join('')}
            </div>`
          }).join('')}
        </article>`
      }).join('')}</div></details>`
  }

  function nodeIO(p, node) {
    const deps = Array.isArray(node.dependsOn) ? node.dependsOn : []
    const input = typeof node.input === 'string' ? node.input : ''
    const summary = node.outputs?.find(o => o.runId === node.current)?.summary
    const current = node.artifacts.filter(a=>!a.historical)
    const old = node.artifacts.filter(a=>a.historical)
    return `<div class="trial-panel">
      <h3>输入与产出</h3>
      ${input ? `<p class="preline">${esc(input)}</p>` : ''}
      ${deps.length ? `<div class="small">前置输入 · ${esc(nodeNames(p,deps))}</div>` : ''}
      ${deps.map(id=>p.nodes.find(n=>n.id===id)).filter(dep=>dep?.status==='done' && !dep.branchStopped).map(dep=>dep.artifacts
        .filter(a=>!a.historical).map(a=>artifactButton(dep,a)).join('')).join('')}
      ${!input && !deps.length ? '<small>当前节点没有额外输入记录</small>' : ''}
      ${summary ? `<p class="preline">${esc(summary)}</p>` : ''}
      ${current.map(a=>artifactButton(node,a)).join('')}
      ${!current.length && !summary ? '<small>暂无当前版文件</small>' : ''}
      ${old.length ? `<details><summary>历史产出 · ${old.length} 件，只读</summary>${old.map(a=>artifactButton(node,a)).join('')}</details>` : ''}
    </div>${renderStepMaterials(node,p)}`
  }

  function branchActions(p, node) {
    if (!canBranch || p.readOnly || p.stage !== 'active' || p.ruleVersion !== 'hive-v1' || p.needsReview || node.needsReview ||
        node.phase === 'unresolved' || !Number.isSafeInteger(p.revision) || p.revision <= 0) return []
    if (node.branchStopped || p.changeReview?.affected.includes(node.id)) return []
    if (node.handoff) return [...new Set(node.handoff.actions)].filter(a=>Object.hasOwn(branchLabels,a))
    if (p.corrections.some(c=>['needs_user','stopped'].includes(c.status) &&
        (c.nodeId===node.id || c.affectedNodeIds?.includes(node.id)))) return []
    if (p.cards.some(c=>['failure','budget','recovery'].includes(c.kind) && c.nodeId === node.id)) return []
    if (node.kind === 'signoff' || node.status === 'running') return []
    return ['restart','revise']
  }

  function renderHandoffEvidence(p,h) {
    if (Array.isArray(h?.issues) && h.issues.length > 1) {
      return h.issues.map((issue,i)=>`<section class="handoff-issue">
        <b>检查 ${i+1} · ${esc(nodeLabel(p,issue.failedNodeId || issue.nodeId))}</b>
        <p>修正起点 · ${esc(nodeLabel(p,issue.nodeId))}</p>
        <p>${esc(issue.reason)}</p>
        ${issue.instruction?`<p>建议调整 · ${esc(issue.instruction)}</p>`:''}
        ${issue.help?`<p>需要你提供 · ${esc(issue.help)}</p>`:''}
        ${renderHandoffEvidence(p,{evidence:issue.evidence})}</section>`).join('')
    }
    if (!Array.isArray(h?.evidence)) return ''
    return h.evidence.map(e=>`<blockquote class="branch-evidence">${esc(e.quote)}
      <br><small>${esc(nodeLabel(p,e.nodeId))} · v${esc(e.version)}</small>
      <details><summary>查看依据来源</summary><small>运行 ${esc(e.runId)} · SHA-256 ${esc(e.sha256)}</small></details>
    </blockquote>`).join('')
  }

  // Local text belongs to its original plan and node even after the issue
  // is resolved. This view has no command, approval or preview attached.
  function renderUnsentPanel(plan,node) {
    const view=getVS(plan.id)
    const entries=[]
    function field(label,text,source='') {
      if (typeof text!=='string' || !text.trim()) return
      entries.push(`<div class="unsent-field">
        <div class="between"><b>${esc(label)}</b>
          <button type="button" class="btn subtle" data-a="selectUnsent">全选文字</button></div>
        ${source?`<small>${esc(source)}</small>`:''}
        <textarea class="box-input" aria-label="${esc(label)}未发文字" readonly>
${esc(text)}</textarea>
      </div>`)
    }
    for (const [key,text] of Object.entries(view.replyDrafts)) {
      let parts
      try { parts=JSON.parse(key) } catch { continue }
      if (Array.isArray(parts) && parts[0]==='chg' && parts[1]===plan.id &&
          Array.isArray(parts[3]) && parts[3].includes(node.id)) {
        field('变更提案意见',text,'提案 '+parts[2])
        continue
      }
      if (!Array.isArray(parts) || parts.length!==4 || parts[0]!=='branch' ||
          parts[1]!==node.id || !needsInstruction(parts[3])) continue
      const issue=plan.corrections.find(c=>c.id===parts[2])
      const source=issue ? [issue.revision && 'r'+issue.revision,issue.reason].filter(Boolean).join(' · ')
        : parts[2] ? '原待办 '+parts[2] : '节点调整'
      field(branchLabels[parts[3]],text,source)
    }
    const proposal=view.proposeDrafts[JSON.stringify(['propose',node.id])]
    field('微调指令',proposal?.instruction)
    field('微调原因',proposal?.reason)
    return entries.length ? `<section class="trial-panel unsent-node">
      <h3>本机未发文字 · ${esc(node.title)}</h3>
      <small>${esc(plan.name)} · 仅供复制，未获得执行授权。调整分支时请按当前状态重新预览。</small>
      ${entries.join('')}
    </section>` : ''
  }

  function refreshUnsentPanel() {
    const panel=dlg.querySelector('.unsent-node')
    const plan=currentPlan()
    const node=plan?.nodes.find(n=>n.id===drawerStack.at(-1)?.nodeId)
    if (panel && node) panel.outerHTML=renderUnsentPanel(plan,node)
  }

  function priorBranchInputs(p,node,action,currentKey) {
    const reply = getVS(p.id).replyDrafts
    return Object.entries(reply).map(([key,text])=>{
      if (key===currentKey || typeof text !== 'string' || !text.trim()) return ''
      let parts
      try { parts=JSON.parse(key) } catch { return '' }
      if (!Array.isArray(parts) || parts[0]!=='branch' || parts[3]!==action || !parts[2]) return ''
      const previous = p.corrections.find(c=>c.id===parts[2])
      if (parts[1]!==node.id && !(previous?.chainId && previous.chainId===node.handoff?.chainId)) return ''
      return `<details class="prior-branch-input">
        <summary>旧待办的未发输入 · 可复制</summary>
        <textarea class="box-input" readonly aria-label="旧待办未发输入">${esc(text)}</textarea>
        <button type="button" class="btn" data-a="restoreBranchInput">带入本次编辑并重新核对</button>
      </details>`
    }).join('')
  }

  function renderBranchTools(p,node) {
    const actions = branchActions(p,node)
    if (!actions.length) return ''
    const h = node.handoff
    const last = h?.chainId && p.corrections.filter(c=>c.chainId===h.chainId && c.status==='applied' &&
      Number.isSafeInteger(c.revision) && c.revision<h.revision).at(-1)
    return `<section class="trial-panel ${h ? 'attention' : ''}">
      <h3>${h ? '待你接手' : '调整当前路径'}</h3>
      ${h ? `<p>${esc(h.reason)}</p><small>${esc(countLabel(h))}</small>
        ${last ? `<p>上次已应用 · ${esc(nodeLabel(p,last.nodeId))}${last.instruction?' · '+esc(last.instruction):''}</p>` : ''}
        ${h.instruction ? `<p>建议调整 · ${esc(h.instruction)}</p>` : ''}
        ${h.help ? `<p>需要你提供 · ${esc(h.help)}</p>` : ''}
        ${renderHandoffEvidence(p,h)}` : ''}
      <div class="branch-actions">${actions.map(a=>`<button type="button" class="btn ${a==='stop'?'danger':''}"
        data-a="prepareBranch" data-node-id="${esc(node.id)}" data-operation="${a}"
        ${!online || busy || pendingRead ? 'disabled' : ''}>${branchLabels[a]}</button>`).join('')}</div>
      <small>先看影响和预计用时，确认后才生效。已完成的旧版可在分支历史中查看。</small>
    </section>`
  }

  function changeDetails(row) {
    const delta=(label,before,after)=>`<div class="stack" style="gap:4px">
      <small>原${label}</small><p class="preline">${esc(before || '未提供')}</p>
      <small>拟改${label}</small><p class="preline"><b>${esc(after)}</b></p>
    </div>`
    const strategy=row.strategy
    return `<section class="trial-panel">
      <h3>${esc(row.title || row.nodeId || '步骤未核实')}${row.version?` · v${esc(row.version)}`:''}</h3>
      ${row.instruction!=null ? delta('指令',row.original,row.instruction) : ''}
      ${strategy ? delta('策略',row.policy,strategy.policy) : ''}
      ${strategy?.why ? delta('推进依据',row.why,strategy.why) : ''}
      ${strategy?.gate ? delta('推进条件',row.gate,strategy.gate) : ''}
    </section>`
  }

  // ==================== Rendering: Right Drawer Views (In-Plan Only) ====================
  function buildDrawerContent(route) {
    const r = typeof route === 'string' ? { kind: route } : route || {}
    const kind = r.kind
    const p = currentPlan()
    const d = currentDraft()

    if (kind==='draftManage' || kind==='draftDelete') {
      const draft = drafts.find(d => d.id===r.draftId)
      if (!draft || draft.revision!==r.revision) return {title:'草稿已变化',html:'<p>这份草稿已更新或删除，请关闭后重新读取。</p>'}
      if (kind==='draftManage') return {title:'草稿操作',html:`<h2>${esc(draft.name)}</h2>
        <p class="small muted">草稿尚未确认执行。你可以继续核对，或删除这份草稿。</p>
        <div class="actions"><button class="btn" data-a="draftContinue" data-draft-id="${esc(draft.id)}">继续核对</button>
          <button class="btn danger" data-a="draftAskDelete" data-draft-id="${esc(draft.id)}">删除草稿</button></div>`}
      const group = parentOf({ ...draft, isDraft:true }, projects, draftParents)
      return {title:'删除草稿',html:`<h2>删除草稿「${esc(draft.name)}」？</h2>
        <div class="stack" style="gap:8px;margin-top:12px;font-size:14px">
          <div><b>范围：</b>仅这份草稿${group && group.name!==draft.name ? `（属于「${esc(group.name)}」），不影响同组其他计划` : '，不影响其他计划'}。</div>
          <div><b>运行状态：</b>尚未确认执行，没有正在运行的步骤。</div>
          <div><b>历史与文件：</b>从草稿列表移除；底层审计记录与原始附件保留，不会删除电脑上的文件。</div>
        </div>
        <p class="small muted" style="margin-top:12px">删除后的 10 秒内可以撤销。</p>
        <div class="actions"><button class="btn" data-a="closeDrawer">取消</button>
          <button class="btn danger" data-a="confirmDeleteDraft" data-draft-id="${esc(draft.id)}" ${busy || !online || pendingRead ? 'disabled' : ''}>确认删除草稿</button></div>`}
    }
    if (kind==='manage') {
      if (!p || p.id!==r.planId || p.revision!==r.revision) return {title:'计划已变化',html:'请关闭后重新核对。'}
      const pending = p.nodes.some(n=>['running','unresolved'].includes(n.phase) || n.status==='running')
      const blocked = !!(pending || busy || !online || pendingRead || p.readOnly && !p.archived)
      const label = {archive:'归档',restore:'恢复',delete:'删除'}
      const choices = [p.archived ? 'restore':'archive','delete']
      const hint = {archive:'从总览收起，工作不再推进。保留历史与成果，可在“已归档 / 只读”中恢复。',
        restore:'重新加入总览。未结束的工作可能继续执行。',
        delete:'从计划库移除，界面中将无法再查看或恢复。底层审计记录与成果仍保留，不会删除外部文件。'}
      return {title: r.operation ? `确认${label[r.operation]}？` : '管理计划',html:`<h2>${esc(p.name)}</h2>
        <p>仅本计划，不影响同组其他计划。${pending?'正在执行或等待运行结果，暂不能归档或删除。':esc(p.summary || p.progress || '暂无运行中的步骤。')}</p>
        ${r.operation ? `<p>${hint[r.operation]}</p><div class="actions"><button class="btn" data-a="closeDrawer">取消</button>
          <button class="btn ${r.operation==='delete'?'danger':'primary'}" data-a="confirmLifecycle" ${blocked?'disabled':''}>确认${label[r.operation]}</button></div>` :
          choices.map(action=>`<button class="btn" data-a="lifecycle" data-operation="${action}" ${blocked?'disabled':''}>${label[action]}计划</button>`).join('')}`}
    }
    if (kind === 'settings') {
      const capItems = [
        ['计划列表 list()', Boolean(service?.list)],
        ['服务端草稿恢复 drafts()', supportsServerDrafts],
        ['规划与修改 plan()/revise()/confirm()', canPlan],
        ['重试核对 retryValidation()', canRetryValidation],
        ['决策 / 签收 / 恢复 decide()', canDecide],
        ['原节点纠正判断 correctDecision()', canCorrectDecision],
        ['本人补材料 done()', canDone],
        ['计划内未开始节点微调 propose()', canPropose],
      ]
      return {
        title: '设置与服务能力',
        html: `${canSetLimit ? `<div class="trial-panel">
          <h3>自动纠错</h3>
          ${settings ? `<div class="between">
            ${limitField('globalLimit','新计划默认上限',settings.autoCorrectionLimit)}
            <button class="btn primary" data-a="saveLimit" ${busy || !online || pendingRead ? 'disabled' : ''}>保存设置</button>
          </div>
          <small>${limitHint} 只影响之后新建的计划，已有草稿和计划保持原设置。</small>` :
          '<p>暂时无法读取默认次数。</p><button class="btn" data-a="refresh">重试读取</button>'}
          <p id="settingsResult" role="status"></p>
        </div>` : ''}
          <h3>当前宿主接入能力</h3>
          <p class="small muted">数据来源：${esc(source)}。正式入口不内置离线模拟；未接通能力将禁用对应操作并明示原因。</p>
          <div class="board">
            ${capItems
              .map(
                ([name, ok]) =>
                  `<div class="listItem row"><span class="grow"><b>${esc(name)}</b></span><span class="pill ${ok ? '' : 'neutral'}">${ok ? '已接通' : '未提供'}</span></div>`,
              )
              .join('')}
          </div>
          ${
            capabilities.length
              ? `<h3>服务端声明的执行能力</h3><div class="board">${capabilities
                  .map(
                    (c) =>
                      `<div class="listItem row"><span class="grow"><b>${esc(c.id)}</b><span class="small muted">${esc(c.description || '')}</span></span><span class="pill ${c.available ? '' : 'neutral'}">${c.available ? '可用' : '不可用'}</span></div>`,
                  )
                  .join('')}</div>`
              : ''
          }
          <h3>视图状态存储</h3>
          <p class="small muted">${memOnly ? '当前浏览器禁用本地存储，仅本次会话保留视图位置与未发输入。' : `仅保存外观、路由、横移位置、选中节点与未发输入（键 ${UI_STORAGE_KEY}），不保存任何离线假计划。`}</p>`,
      }
    }

    if (kind === 'draftNode' && d) {
      const node = d.nodes.find((n) => n.id === r.nodeId)
      if (!node) return { title: '草案阶段', html: '<p class="muted">未找到该阶段</p>' }
      return {
        title: `草案阶段 · ${node.title}`,
        html: `<div class="between"><span class="pill neutral">确认前暂未执行</span><small>${estimate(node.minutes)}</small></div>
          <h2>${esc(node.title)}</h2>
          <p>${esc(node.instruction || node.why || '')}</p>
          ${renderStepMaterials(node,d)}
          ${renderResearch(node)}
          <div class="card stack" style="gap:6px">
            <small><b>用途：</b>${esc(PURPOSE_LABELS[node.purpose] || (node.kind === 'decision' ? '决策节点' : node.kind === 'signoff' ? '签收节点' : node.kind === 'user' ? '本人输入' : '待服务确认'))}</small>
            <small><b>策略：</b>${esc(node.policy || '未提供')}${node.why ? ' · ' + esc(node.why) : ''}</small>
            <small><b>推进条件：</b>${esc(node.gate || '未提供')}</small>
            ${node.dependsOn?.length ? `<small><b>前置依赖：</b>${esc(node.dependsOn.map((id) => d.nodes.find((x) => x.id === id)?.title ?? id).join('、'))}</small>` : ''}
          </div>
          <p class="small muted">如需调整此步骤，请在草案页下方用一句话修改并点击「修改方案」。</p>`,
      }
    }

    if (!p) return { title: '提示', html: '<p class="muted">当前未打开计划。</p>' }
    if (kind === 'branch') return buildBranchDrawer(p, r)

    if (kind === 'log') {
      const entries = []
      const recorded = []
      for (const l of p.logs ?? []) {
        let actorLabel = 'Nido'
        if (l.kind === 'system_withdrawn') actorLabel = '系统撤回'
        else if (l.kind === 'gap_blocked') actorLabel = '待补证'
        else if (l.actor === 'system')
          actorLabel = ['auto_resolved', 'system_recommended'].includes(l.kind) ? '系统推荐' : '系统记录'
        else if (l.actor === 'user')
          actorLabel = l.kind === 'decision_corrected' ? '本人纠正决定' : '本人操作'
        entries.push({
          at: l.at || '',
          actor: actorLabel,
          message: l.message || JSON.stringify(l),
        })
      }
      for (const w of p.withdrawals ?? []) {
        recorded.push({ ...w, outcome: 'withdrawn' })
        const verTag = [
          w.questionVersion != null ? `问题 v${w.questionVersion}` : '',
          w.cardVersion != null ? `卡 v${w.cardVersion}` : '',
          w.evidenceVersion ? `证据 ${w.evidenceVersion}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
        entries.push({
          at: w.at || '',
          actor: '系统撤回（actor=system）',
          message: `${verTag ? `[${verTag}] ` : ''}原问题「${w.originalQuestion}」已撤回（永不计作本人偏好或批准）：${w.reason}${w.recommendation ? `；系统推进方案：${w.recommendation}` : ''}`,
        })
      }
      for (const s of p.signed ?? []) {
        entries.push({
          at: s.at || '',
          actor: '本人签收',
          message: `签收卡 ${s.cardId} v${s.version} · 共 ${s.manifest?.length ?? s.outputs?.length ?? 0} 件成品`,
        })
      }
      const addDecision = (rec) => {
        if (recorded.some(prior => sameDecision(prior, rec))) return
        recorded.push(rec)
        entries.push({
          at: rec.at || '',
          actor: decisionActor(rec),
          message: `[${rec.outcome}] ${rec.note || rec.reason || ''}${rec.questionVersion != null ? ` · 问题 v${rec.questionVersion}` : ''}${rec.evidenceVersion ? ` · 证据 ${rec.evidenceVersion}` : ''}`,
        })
      }
      for (const rec of p.decisionHistory ?? []) addDecision(rec)
      for (const n of p.nodes ?? []) {
        if (n.decisionRecord) {
          addDecision({ ...n.decisionRecord, nodeId: n.id })
          continue
        }
        if (n.research?.issue) {
          entries.push({ at: '', actor: '待补证', message: n.title + ' · ' + n.research.issue })
          continue
        }
        if (!n.answer || recorded.some(rec => rec.nodeId === n.id && rec.note === n.answer)) continue
        const outcome = classifyNodeOutcome(n)
        if (!outcome) continue
        if (outcome.kind === 'system_withdrawn' && (p.withdrawals ?? []).some((w) => w.nodeId === n.id))
          continue
        entries.push({
          at: n.endedAt || '',
          actor: outcome.isSystem ? `${outcome.label}（actor=system）` : outcome.label,
          message: `${n.title}：${n.answer}${outcome.isSystem ? '（非本人批准）' : ''}`,
        })
      }
      for (const d of p.verifiableHistory?.decisions ?? []) {
        entries.push({
          at: d.at || '',
          actor: d.actor === 'system' ? '历史系统记录（只读）' : '历史决定（待复核 · 不继承批准）',
          message: `${d.question || d.nodeId || '历史判断'}：${d.answer || ''}`,
        })
      }
      return {
        title: '计划记录',
        html: `<div class="between"><b>${esc(p.name)}</b><small>r${p.revision ?? 0}</small></div>
          <small>数据来源：${esc(source)}${p.planningCalls != null ? ` · 规划 ${p.planningCalls} 次` : ''}${p.executionCount != null ? ` · 执行 ${p.executionCount} 次` : ''}</small>
          ${p.isolated ? `<div class="hint danger">历史记录已隔离只读：${esc(p.isolationReason)}</div>` : p.readOnly ? `<div class="hint">只读归档历史：保留原始事件与回执，不可修改</div>` : ''}
          <div class="stack" style="gap:10px">${
            entries.length
              ? entries
                  .map(
                    (e) =>
                      `<div class="log"><small>${esc(e.at ? fmtStamp(parseTime(e.at)) || e.at : '—')}</small><div><b>${esc(e.actor)}</b><p class="small">${esc(e.message)}</p></div></div>`,
                  )
                  .join('')
              : '<p class="muted">服务端暂未返回历史日志条目。</p>'
          }</div>`,
      }
    }

    if (kind === 'changes') {
      const review=p.changeReview
      const replies=getVS(p.id).replyDrafts
      const priorNote=r.noteKey && replies[r.noteKey]
      const prior=priorNote && r.suggestionId!==review?.id ?
        `<label>原提案未发意见 · 仅供复制<textarea class="box-input" readonly>${esc(priorNote)}</textarea></label>` : ''
      if (!review) {
        return { title:'变更提案', html:'<p>原提案已处理或已失效，请返回计划查看最新进度。</p>'+prior }
      }
      const locked=review.locked || staleChanges.has(changeScope(p))
      const disabled=locked || !online || !canDecide || busy || pendingRead
      // The same proposal may receive a replacement card when prerequisites
      // settle. Keep its note with the original nodes, never with a new ID.
      const oldKey=Object.keys(replies).find(key=>{
        let parts
        try { parts=JSON.parse(key) } catch { return false }
        return parts?.[0]==='chg' && parts[1]===p.id && parts[2]===review.id
      })
      const noteKey=oldKey ??
        JSON.stringify(['chg',p.id,review.id,review.rows.map(row=>row.nodeId)])
      r.noteKey=noteKey
      r.suggestionId=review.id
      if (!locked) changeSession={plan:p,review,noteKey}
      const savedNote = replies[noteKey] ?? ''
      return {
        title: '变更提案',
        html: `<div class="card stack" style="gap:10px">
          <b>${locked?'待核对变更':'待你处理'} · ${esc(p.name)}</b>
          <small>计划 r${esc(p.revision)}${review.card?` · 变更卡 v${esc(review.card.version)}`:''}</small>
          <p class="preline">调整原因 · ${esc(review.reason || '未提供')}</p>
          <p class="small">影响步骤 · ${esc(nodeNames(p,review.affected) || '待核实')}</p>
          ${review.rows.map(changeDetails).join('')}
          ${prior}
          ${locked ? `<div class="hint warn">提案、变更卡或影响范围暂时无法核对，请刷新后重新查看。</div>` :
            '<small>确认会应用上面列出的整组修改，拒绝会保留原要求。其他待办仍需单独处理。</small>'}
          ${review.id ? `<textarea class="box-input" data-draft-key="${esc(noteKey)}" placeholder="补充意见（选填）" maxlength="8000">${esc(savedNote)}</textarea>`:''}
          <div class="actions">
            <button type="button" class="btn primary" data-a="decideChange" data-decision="accept" data-suggestion-id="${esc(review.id)}" ${disabled ? 'disabled' : ''}>确认整组变更</button>
            <button type="button" class="btn" data-a="decideChange" data-decision="reject" data-suggestion-id="${esc(review.id)}" ${disabled ? 'disabled' : ''}>拒绝变更</button>
            ${disabled?'<button type="button" class="btn" data-a="refresh">刷新核对</button>':''}
          </div>
        </div>`,
      }
    }

    if (kind === 'card') {
      const cardKind = r.cardKind
      const cardId = r.cardId
      const card =
        cardKind === 'material'
          ? p.todos?.find((t) => t.nodeId === cardId)
          : p.cards.find((c) => c.id === cardId && c.kind === cardKind)
      if (!card) {
        return {
          title: '卡片已更新',
          html: `<div class="hint warn">当前卡片已不存在或状态已更新，旧确认已清空，请关闭或刷新核对最新进度。</div>
            <button type="button" class="btn" data-a="refresh">刷新计划</button>`,
        }
      }
      const review = reviewCard(p, card)
      activeDrawerCtx = {
        plan: p,
        review,
        seen: new Set(),
        checkedRuns: new Set(),
        chosenOption: null,
        selectedRejectTargets: new Set(),
        cancelConfirmStep: false,
      }
      return buildCardDrawer(p, review)
    }

    if (kind === 'node') {
      const node = p.nodes.find((n) => n.id === r.nodeId)
      if (!node) return { title: '节点详情', html: '<p class="muted">未找到该节点。</p>' }
      // If this node has an active recovery/signoff/decision/material card, open it right inside the node panel!
      const directCard =
        p.cards.find(
          (c) =>
            c.nodeId === node.id &&
            ['recovery', 'decision', 'signoff', 'budget', 'failure'].includes(c.kind),
        ) ??
        p.todos?.find((t) => t.nodeId === node.id) ??
        (node.kind === 'signoff'
          ? p.cards.find((c) => c.kind === 'signoff' && !c.nodeId)
          : null)

      if (directCard && !p.isolated && !p.readOnly) {
        const review = reviewCard(p, directCard)
        activeDrawerCtx = {
          plan: p,
          review,
          seen: new Set(),
          checkedRuns: new Set(),
          chosenOption: null,
          selectedRejectTargets: new Set(),
          cancelConfirmStep: false,
        }
        const panel = buildCardDrawer(p, review, node)
        panel.html += nodeIO(p,node) + renderBranchHistory(p,node.id) + renderBranchTools(p,node)
        return panel
      }

      const outcome = classifyNodeOutcome(node)
      const nodeWithdrawals =
        Array.isArray(node.withdrawals) && node.withdrawals.length
          ? node.withdrawals
          : node.withdrawal
            ? [node.withdrawal]
            : []

      // Attribution-safe answer/outcome banner: strictly separates system withdrawal,
      // system recommendation, user choice/correction, user material, and user signoff.
      let outcomeHtml = ''
      if (outcome && node.answer) {
        if (outcome.kind === 'system_withdrawn') {
          outcomeHtml = `<div class="hint"><b>系统撤回后推进方案（actor=system · 非本人偏好或批准）：</b>${esc(node.answer)}</div>`
        } else if (outcome.kind === 'system_recommended') {
          outcomeHtml = `<div class="hint"><b>系统自动推荐（actor=system · 非本人偏好或批准）：</b>${esc(node.answer)}${node.decisionRecord?.evidenceVersion ? ` · 证据 ${esc(node.decisionRecord.evidenceVersion)}` : ''}</div>`
        } else if (outcome.kind === 'user_signoff') {
          outcomeHtml = `<div class="hint"><b>本人签收记录：</b>${esc(node.answer)}</div>`
        } else if (outcome.kind === 'user_material') {
          outcomeHtml = `<div class="hint"><b>已记录本人材料：</b>${esc(node.answer)}</div>`
        } else if (outcome.isUserDecision) {
          outcomeHtml = `<div class="hint"><b>已记录${esc(outcome.label)}（actor=user）：</b>${esc(node.answer)}${node.decisionRecord?.evidenceVersion ? ` · 证据 ${esc(node.decisionRecord.evidenceVersion)}` : node.decision?.answeredEvidenceVersion ? ` · 证据 ${esc(node.decision.answeredEvidenceVersion)}` : ''}${node.decision?.scope ? ` · ${esc(node.decision.scope)}` : ''}</div>`
        }
      }

      // Original-node correction section (correctDecision, PROTOCOL.md Section 4)
      let correctionHtml = ''
      if (node.kind === 'decision' && node.phase === 'done') {
        const corr = canCorrectDecisionNode(p, node)
        const corrKey = JSON.stringify(['corr', p.id, node.id])
        const savedCorr = getVS(p.id).replyDrafts[corrKey] ?? ''
        const scope = JSON.stringify(['correction', p.id, node.id])
        const corrErr = getScopeError(scope)
        if (!corr.allowed) {
          correctionHtml = `<div class="card stack" style="gap:6px">
            <b>原节点纠正判断</b>
            <small class="muted">${esc(corr.reason)}</small>
            ${savedCorr ? `<p class="small">已保留未提交的意见 · ${esc(savedCorr)}</p>` : ''}
            <button type="button" class="btn" data-a="refresh">刷新版本</button>
          </div>`
        } else if (!canCorrectDecision) {
          correctionHtml = `<div class="card stack" style="gap:6px">
            <b>原节点纠正判断</b>
            <small class="muted">当前宿主服务未接通 correctDecision() 接口。</small>
          </div>`
        } else {
          const corrOpts = node.decision?.options ?? []
          correctionPreview = Object.freeze({
            planId: p.id, nodeId: node.id, revision: p.revision, scope,
            questionVersion: corr.questionVersion, evidenceVersion: corr.evidenceVersion,
          })
          correctionHtml = `<div class="card stack" style="gap:9px" id="correctionSection">
            <div class="between" style="gap:8px;flex-wrap:wrap">
              <b>原节点纠正判断</b>
              <small>计划 r${p.revision} · 问题 v${corr.questionVersion} · 证据 ${esc(corr.evidenceVersion)}</small>
            </div>
            <small class="muted">提交后仅重算受此判断影响的下游分支，共用材料与无关分支保持原版本。</small>
            ${
              corrOpts.length
                ? `<div class="actions">${corrOpts
                    .map(
                      (o) =>
                        `<button type="button" class="btn subtle" data-a="pickCorrectionChoice" data-choice-value="${esc(o.value)}" ${!online || busy || pendingRead ? 'disabled' : ''}>选：${esc(o.label)}</button>`,
                    )
                    .join('')}</div>`
                : ''
            }
            ${corrErr ? `<div class="hint danger" role="alert">${esc(corrErr)}</div>` : ''}
            <form data-f="correctDecision" data-node-id="${esc(node.id)}" class="stack" style="gap:8px">
              <textarea id="correctionNoteInput" class="box-input" name="note" data-draft-key="${esc(corrKey)}" maxlength="8000" placeholder="填写本人纠正后的判断或条件偏好（非空）" ${!online || busy || pendingRead ? 'disabled' : ''}>${esc(savedCorr)}</textarea>
              <div class="actions">
                <button type="submit" id="submitCorrectionBtn" class="btn primary" ${!online || busy || pendingRead || staleCorrections.has(scope) || !savedCorr.trim() ? 'disabled' : ''}>提交纠正（仅重算受影响分支）</button>
                <button type="button" class="btn" data-a="refresh" ${busy ? 'disabled' : ''}>刷新版本</button>
              </div>
            </form>
          </div>`
        }
      }

      const canAdjustHere =
        !p.isolated &&
        !p.readOnly &&
        p.stage === 'active' &&
        !p.needsReview &&
        node.kind === 'ai' &&
        ['pending', 'ready'].includes(node.phase) &&
        !(node.runs?.length > 0)

      const propKey = JSON.stringify(['propose', node.id])
      const savedProp = {instruction: node.instruction || '', reason: '', ...getVS(p.id).proposeDrafts[propKey]}

      return {
        title: node.title,
        html: `<div class="between">
            <span class="pill ${node.branchStopped || node.submittedStatus ? 'neutral' : node.handoff || node.status === 'waiting' ? 'amber' : node.status === 'failed' ? 'danger' : node.status === 'done' ? '' : 'neutral'}">${esc(node.branchStopped ? '已停止' : node.handoff ? '待你接手' : node.submittedStatus ? node.submittedStatus : node.status === 'done' && outcome ? outcome.label : STATUS_LABELS[node.status] || node.status)}</span>
            <small>${esc(node.policy || '策略未提供')}${node.purpose ? ' · ' + esc(PURPOSE_LABELS[node.purpose] || node.purpose) : ''}${node.reusable ? ' · 共用材料' : ''}</small>
          </div>
          <h2>${esc(node.title)}</h2>
          ${node.instruction && node.instruction !== node.input ? `<p>${esc(node.instruction)}</p>` : ''}
          ${node.kind === 'decision' ? renderHardConstraints(p.hardConstraints) : ''}
          ${renderBranchTools(p,node)}
          ${nodeIO(p,node)}
          ${renderBranchHistory(p,node.id)}
          ${nodeWithdrawals.map((w) => renderWithdrawalBlock(w, node)).join('')}
          ${renderResearch(node)}
          ${node.decision?.basis ? renderBasisBlock(node.decision.basis, node) : ''}
          ${node.optionExclusive ? `<div class="hint warn">选项专属步骤（未获单独授权前，等待期与选择偏好均不自动启动）</div>` : ''}
          ${node.decisionRecord ? `<div class="hint"><b>${esc(decisionActor(node.decisionRecord))}</b> ${esc(node.decisionRecord.note || node.decisionRecord.reason || '')}${node.decisionRecord.evidenceVersion ? ` · 证据 ${esc(node.decisionRecord.evidenceVersion)}` : ''}${node.decisionRecord.questionVersion != null ? ` · 问题 v${node.decisionRecord.questionVersion}` : ''}</div>` : ''}
          ${outcomeHtml}
          ${correctionHtml}
          ${node.feedback ? `<div class="hint warn"><b>${node.branchStopped?'停止前反馈':'打回 / 反馈记录'}：</b>${esc(node.feedback)}</div>` : ''}
          ${node.blocker ? `<div class="hint warn"><b>当前卡点：</b>${esc(node.blocker)}</div>` : ''}
          <div class="card stack" style="gap:6px">
            <small><b>推进依据：</b>${esc(node.why || '—')}</small>
            <small><b>推进条件：</b>${esc(node.gate || '—')}</small>
            ${node.kind === 'decision' && outcome && node.decisionRecord?.actor
              ? `<small><b>实际判断人</b> ${node.decisionRecord.actor === 'system' ? '系统' : node.decisionRecord.actor === 'user' ? '本人' : '未知'}</small>` : ''}
            <small><b>${node.kind === 'decision' ? '计划执行角色' : '执行者'}</b> ${esc(node.executor === 'user' ? '本人' : node.executor || node.actor || '—')} · 轮次 ${node.round ?? 0}${node.waitMinutes > 0 ? ` · ${formatElapsed('等待',node.waitMinutes)}` : ''}</small>
            ${node.startAt ? `<small><b>开始：</b>${esc(node.startAt)}</small>` : ''}
            ${node.endAt ? `<small><b>结束：</b>${esc(node.endAt)}</small>` : ''}
          </div>
          ${
            !p.isolated && !p.readOnly && p.stage === 'active'
              ? canAdjustHere && canPropose
                ? `<details>
                    <summary>${p.changeReview?'暂存下次微调，当前提案处理后再提交':'调整此未开始节点指令（发起变更提案）'}</summary>
                    <form data-f="proposeNode" data-node-id="${esc(node.id)}">
                      <label class="small muted">新指令</label>
                      <textarea class="box-input" name="instruction" data-propose-node="${esc(node.id)}" data-propose-field="instruction" required maxlength="8000">${esc(savedProp.instruction)}</textarea>
                      <label class="small muted">调整原因</label>
                      <input class="box-input" name="reason" data-propose-node="${esc(node.id)}" data-propose-field="reason" required maxlength="500" placeholder="说明本次调整原因" value="${esc(savedProp.reason)}">
                      <div class="actions"><button type="submit" class="btn primary" ${p.changeReview || staleChanges.has(changeScope(p)) || !online || busy || pendingRead ? 'disabled' : ''}>提交变更提案</button></div>
                    </form>
                  </details>`
                : ''
              : ''
          }`,
      }
    }

    return { title: '详情', html: '' }
  }

  function extensionFields(plan,node) {
    const exhausted = plan.nodes.filter(n=>Number.isFinite(n.maxRounds) && n.rounds >= n.maxRounds)
    const fields = [
      ['tokens','Token',plan.budget?.tokens],
      ['usd','美元',plan.budget?.usd],
      ['activeMinutes','活跃分钟',plan.budget?.activeMinutes],
      ['extraRounds','执行轮数',exhausted.length ? Math.min(...exhausted.map(n=>n.maxRounds)) : undefined],
    ]
    return fields.filter(([, ,value])=>Number.isFinite(value) && value > 0)
  }

  function buildExecutionDrawer(plan, review) {
    const {card,node}=review
    const budget = card.kind === 'budget'
    const run = !budget && node?.runs?.at(-1)
    const feedback = run && run.id === card.runId && node.phase === 'failed' ? node.feedback : ''
    const disabled = !review.available || !online || busy || pendingRead || !canDecide
    const fields = extensionFields(plan,node)
    return {
      title:budget?'确认增加预算':'执行失败',
      html:`<h2>${esc(node?.title || plan.name)}</h2>
      <p>${esc(feedback || card.reason || card.prompt || node?.blocker || node?.error || (budget?'本次执行需要更多预算。':'上次执行未成功。'))}</p>
      <small>计划 r${esc(plan.revision)} · 卡片 v${esc(card.version)}${Array.isArray(node?.runs)?' · 已执行 '+node.runs.length+' 次':''}${Number.isFinite(node?.rounds)?' · 返工 '+node.rounds+' 轮':''}</small>
      ${budget?`<div class="trial-panel"><h3>本次增加额度</h3>
        ${review.exhausted.length ? `<p class="small">已达到轮数上限 · ${esc(review.exhausted.map(n=>n.title).join('、'))}。请填写增加的执行轮数。</p>` : ''}
        ${plan.budgetWait ? `<p class="small">${esc(plan.budgetWait)}</p>` : ''}
        ${formatUsage(plan) ? `<p class="small usage">${esc(formatUsage(plan))}</p>` : ''}
        ${fields.map(([kind,label,current])=>`<label class="limit-field">${label} · 当前 ${current}
          <input inputmode="${kind==='usd'?'decimal':'numeric'}" data-extend="${kind}" aria-label="增加${label}" placeholder="增加量" ${disabled?'disabled':''}></label>`).join('')}
        <small>${fields.length?'只填写需要增加的项目，留空的额度保持不变。':'未提供可以扩展的额度，请刷新核对。'}自动纠错次数保持不变。</small>
        </div>`:'<p class="small">确认后只重试本次失败的执行，已有成果保留。</p>'}
      ${disabled ? '<div class="hint warn">当前不能确认。请刷新计划并先处理运行核对。</div>' : ''}
      <button class="btn primary" data-a="approveExecution" ${disabled || budget?'disabled':''}>${budget?'确认扩额':'确认重试本次执行'}</button>
      <details><summary>取消整个计划</summary>
        <p class="small">拒绝本次${budget?'扩额':'重试'}将取消整个计划，包括其他分支。</p>
        <button class="btn danger" data-a="cancelExecution" ${disabled?'disabled':''}>确认取消整个计划</button>
      </details>`,
    }
  }

  function executionCommand(approve) {
    const ctx = activeDrawerCtx
    if (!ctx || !ctx.review.available || !canDecide) return null
    const {card,node} = ctx.review
    if (!['budget','failure'].includes(card.kind)) return null
    const cmd = {type:'decide',cardId:card.id,version:card.version,approve}
    if (!approve || card.kind === 'failure') return cmd
    for (const [kind] of extensionFields(ctx.plan,node)) {
      const value = dlg.querySelector(`[data-extend="${kind}"]`)?.value.trim()
      if (!value) continue
      const n = kind==='usd' && /^\d*\.?\d+$/.test(value) ? Number(value) : readLimit(value)
      if (!Number.isFinite(n) || n <= 0) return null
      if (kind==='extraRounds') cmd.extraRounds=n
      else (cmd.extend ??= {})[kind]=n
    }
    if (ctx.review.exhausted.length && !cmd.extraRounds) return null
    for (const key of ['tokens','usd','activeMinutes']) {
      const value = ctx.plan.budget?.[key]
      if (Number.isFinite(value) && ctx.plan.usage?.[key] >= value + (cmd.extend?.[key] || 0)) return null
    }
    return cmd.extend || cmd.extraRounds ? cmd : null
  }

  function buildCardDrawer(plan, review, nodeOverride = null) {
    const { card, node: rNode, impact, available } = review
    const node = rNode || nodeOverride
    const writable = Boolean(available && online && !busy && !pendingRead)
    if (['budget','failure'].includes(card.kind)) return buildExecutionDrawer(plan,review)

    // 1. RECOVERY CARD (R01-R03)
    if (card.kind === 'recovery') {
      const execs = node?.executions ?? []
      const hasValidList = review.runIds.length > 0
      const execListHtml = execs.length
        ? `<details open>
            <summary>执行记录与核回证据（${execs.length} 轮）</summary>
            <div class="stack" style="gap:8px">${execs
              .map(
                (ex, idx) => `<div class="card stack" style="gap:4px">
                  <div class="between"><b>第 ${idx + 1} 轮 · v${ex.version}</b><span class="pill ${ex.snapshotAvailable ? 'neutral' : 'amber'}">${ex.snapshotAvailable ? `快照：${esc(ex.state || '未知')}` : '无模型快照（不可推断已停止）'}</span></div>
                  <small class="mono">runId: ${esc(ex.id)}${ex.call?.id ? ` · callId: ${esc(ex.call.id)}` : ''}</small>
                  ${ex.reason ? `<small>结束原因：${esc(ex.reason)}</small>` : ''}
                  ${ex.retirement ? `<small>已退役：stopped=${esc((ex.retirement.stoppedRunIds ?? []).join(','))} → next=${esc(ex.retirement.nextRunId || '')}</small>` : ''}
                  ${ex.reconciliation ? `<small>核回证明：plan=${esc(ex.reconciliation.planId || '缺')} · rev ${ex.reconciliation.dispatchRevision ?? '?'}→${ex.reconciliation.reconcileRevision ?? '?'}→${ex.reconciliation.verifyRevision ?? '?'}→${ex.reconciliation.successorDispatchRevision ?? '?'} · 原因：${esc(ex.reconciliation.reason || '缺')} / 检查：${esc(ex.reconciliation.verifyReason || '缺')}</small>` : ''}
                </div>`,
              )
              .join('')}</div>
          </details>`
        : ''

      return {
        title: '核对中断执行',
        html: `<div class="between"><span class="pill amber">中断恢复</span><small>计划 r${plan.revision} · 卡 v${card.version} · 最近轮 ${esc(card.runId || '未知')}</small></div>
          <h2>${esc(node?.title || '中断任务')}</h2>
          <p class="small muted">影响范围：${esc(impact.join('、') || plan.name)}</p>
          ${
            !hasValidList
              ? `<div class="hint danger">
                  <b>暂时无法确认上次执行状态</b>
                  <p class="small" style="margin-top:4px">${esc(review.recoveryReason || card.recoveryError || '缺少完整可验证的事件顺序、原因、来源或快照凭据，禁止批准重派。')}</p>
                </div>`
              : `<div class="hint warn">
                  <b>系统无法独立证明外部调用已停止，请逐轮核实后手动批准</b>
                  <p class="small" style="margin-top:4px">调用标识：<span class="mono">${esc(card.recovery.callId)}</span>。重复执行可能产生额外费用；版本或清单变化时勾选会自动清空。</p>
                  ${review.evidenceDigest ? `<small class="mono" style="overflow-wrap:anywhere">核对摘要 ${esc(review.evidenceDigest)}</small>` : ''}
                </div>
                <div class="stack" style="gap:8px" id="recoveryChecklist">
                  ${review.runIds
                    .map(
                      (rid) => `<label class="check-row">
                        <input type="checkbox" class="rec-check" data-run-id="${esc(rid)}" ${!writable || !canDecide ? 'disabled' : ''}>
                        <span>本人已核实这轮执行停止 · <span class="mono">${esc(rid)}</span></span>
                      </label>`,
                    )
                    .join('')}
                </div>`
          }
          <div class="actions">
            <button type="button" id="approveRecoveryBtn" class="btn primary retry" data-a="submitRecoveryApprove" disabled>批准重试</button>
            <button type="button" class="btn" data-a="refresh" ${busy ? 'disabled' : ''}>刷新并查看已有结果</button>
            <button type="button" class="btn subtle" data-a="closeDrawer">暂不重试</button>
          </div>
          ${execListHtml}
          <div class="line"></div>
          <div id="cancelPlanZone">
            <button type="button" class="btn danger" data-a="askCancelPlan" ${!review.canCancel || !online || !canDecide || busy || pendingRead ? 'disabled' : ''}>取消整个计划</button>
          </div>`,
      }
    }

    // 2. USER MATERIAL TODO (card.kind === 'material')
    if (card.kind === 'material') {
      const draftKey = JSON.stringify(['mat', plan.id, node.id, node.version])
      const saved = getVS(plan.id).replyDrafts[draftKey] ?? ''
      return {
        title: '本人补材料',
        html: `<div class="between"><span class="pill amber">待本人输入</span><small>计划 r${plan.revision} · 节点 v${node.version}</small></div>
          <h2>${esc(node.title)}</h2>
          <p>${esc(node.instruction || '请提供本人补充材料，此内容不作为 AI 交付物。')}</p>
          <p class="small muted">影响范围：${esc(impact.join('、') || plan.name)}</p>
          <textarea id="materialInput" class="box-input" data-draft-key="${esc(draftKey)}" maxlength="8000" placeholder="填写本人提供的材料（非空）" ${!writable || !canDone ? 'disabled' : ''}>${esc(saved)}</textarea>
          <div class="actions">
            <button type="button" id="submitMaterialBtn" class="btn primary approve" data-a="submitMaterial" ${!writable || !canDone || !saved.trim() ? 'disabled' : ''}>提交材料</button>
          </div>`,
      }
    }

    // 3. DECISION CARD (Q01-Q10 + R4 human.choose)
    if (card.kind === 'decision') {
      const spec = review.decision
      const draftKey = JSON.stringify(['dec', plan.id, card.id, card.version])
      const rejectKey = JSON.stringify(['rej', plan.id, card.id, card.version])
      const savedReply = getVS(plan.id).replyDrafts[draftKey] ?? ''
      const choiceError = getScopeError(draftKey)
      const savedReject = getVS(plan.id).replyDrafts[rejectKey] ?? ''
      const opts = spec?.options?.length
        ? spec.options
        : review.choices.map((c, idx) => ({
            key: String.fromCharCode(65 + idx),
            label: c,
            value: c,
            detail: '',
          }))

      const versionMetaText = review.isVersionedPreference
        ? `问题 v${spec?.questionVersion ?? card.questionVersion ?? '?'} · 证据 ${spec?.evidenceVersion ?? card.evidenceVersion ?? '?'} · ${spec?.scope || '仅本次计划有效'}`
        : `计划 r${plan.revision} · 卡 v${card.version}`
      const prompt = spec?.prompt || node?.instruction || node?.title || '请选择'
      const referenceOnly = node?.research && (
        /^[0-9a-f]{64}$/i.test(prompt) || node.research.documents.some(m => m.id === prompt)
      )

      return {
        title: node?.title || '待决策',
        html: `<div class="between">
            <span class="pill amber">${review.blockedByEvidence ? '待核实证据' : '等你选择'}</span>
            <small>${esc(versionMetaText)}</small>
          </div>
          ${node?.withdrawal ? renderWithdrawalBlock(node.withdrawal, node) : ''}
          ${impact.length ? `<p class="small muted">影响范围 · ${esc(impact.join('、'))}</p>` : ''}
          <h2>${esc(referenceOnly ? node.title : prompt)}</h2>
          ${renderHardConstraints(plan.hardConstraints)}
          ${spec?.recommendation ? `<p class="muted">${esc(spec.recommendation)}</p>` : ''}
          ${spec?.hint ? `<small class="dim">${esc(spec.hint)}</small>` : ''}
          ${spec?.manualRequired ? `<div class="hint">已要求由你本人亲自决定，系统不会自动撤回或代批准。</div>` : ''}
          ${
            review.isVersionedPreference && !review.versionedMetaComplete
              ? `<div class="hint danger">该偏好卡片缺少 questionVersion 或 evidenceVersion，禁止提交，请刷新核对。</div>`
              : ''
          }
          ${review.blockedByEvidence ? `<div class="hint warn">当前证据存在缺口或冲突，暂不要求猜测偏好；请等待补证或查看依据。</div>` : ''}
          ${renderResearch(node)}
          ${spec?.basis ? renderBasisBlock(spec.basis, node) : ''}

          ${
            opts.length
              ? `<div class="stack" style="gap:9px" id="decisionOptions">
                  ${opts
                    .map(
                      (opt, idx) => `<button type="button" class="choice" data-a="pickChoice" data-idx="${idx}" data-choice-value="${esc(opt.value)}" aria-pressed="false" ${!writable || !canDecide ? 'disabled' : ''}>
                        <span class="letter">${esc(opt.key)}</span>
                        <span class="grow">
                          <b>${esc(opt.label)}</b>
                          ${opt.detail ? `<small>${esc(opt.detail)}</small>` : ''}
                        </span>
                      </button>`,
                    )
                    .join('')}
                </div>`
              : ''
          }

          ${choiceError ? `<div class="hint warn" role="alert">${esc(choiceError)}</div>` : ''}
          ${
            spec?.allowFreeReply
              ? `<div class="stack" style="gap:6px">
                  <label for="decisionReply" class="small muted">或直接回复条件偏好（服务已开启自由回复）</label>
                  <textarea id="decisionReply" class="box-input" data-draft-key="${esc(draftKey)}" maxlength="8000" placeholder="例如：只要周五前能到账就选便宜的" ${!writable || !canDecide ? 'disabled' : ''}>${esc(savedReply)}</textarea>
                </div>`
              : `<small class="dim">当前服务仅支持选择上述选项原文（未开启自由文本偏好改写）。</small>`
          }

          <div class="actions">
            <button type="button" id="submitDecisionBtn" class="btn primary approve" data-a="submitDecision" disabled>提交决定</button>
          </div>

          ${
            review.targets.length
              ? `<details>
                  <summary>退回上游返工（可选）</summary>
                  <div class="stack" style="gap:8px">
                    <small class="muted">勾选需要返工的阶段并填写意见；仅重做所选阶段。</small>
                    ${review.targets
                      .map(
                        (tid) => `<label class="check-row">
                          <input type="checkbox" class="reject-target" value="${esc(tid)}" ${!writable || !canDecide ? 'disabled' : ''}>
                          <span>${esc(plan.nodes.find((n) => n.id === tid)?.title ?? tid)}</span>
                        </label>`,
                      )
                      .join('')}
                    <textarea id="rejectNoteInput" class="box-input" data-draft-key="${esc(rejectKey)}" maxlength="8000" placeholder="填写打回意见（必填）" ${!writable || !canDecide ? 'disabled' : ''}>${esc(savedReject)}</textarea>
                    <button type="button" id="submitRejectBtn" class="btn danger reject" data-a="submitReject" disabled>打回所选阶段</button>
                  </div>
                </details>`
              : ''
          }`,
      }
    }

    // 4. SIGNOFF CARD (D01-D03)
    if (card.kind === 'signoff') {
      const rejectKey = JSON.stringify(['rej', plan.id, card.id, card.version])
      const savedReject = getVS(plan.id).replyDrafts[rejectKey] ?? ''
      const filesHtml = review.complete
        ? `<div class="board" id="signoffFiles">${review.files
            .map(
              (f, idx) => `<button type="button" class="listItem openFile" data-a="previewManifest" data-idx="${idx}" data-file-idx="${idx}">
                ${icon('file', 17)}
                <span class="grow">
                  <b>${esc(resultName(plan.nodes.find(n => n.id === f.nodeId), f))}</b>
                  <span class="small muted">${esc(excerpt(f.text, 60))}</span>
                </span>
                <span class="pill neutral" data-seen-pill="${idx}">未看</span>${icon('right', 14)}
              </button>`,
            )
            .join('')}</div>`
        : `<div class="hint danger">成果和清单对不上，暂时不能签收。请点右上角「刷新」再看。</div>`

      const refsCount =
        review.referenceMaterials.length +
        review.checkLogs.length +
        review.exportsList.length +
        review.historicalOutputs.length

      const refsHtml = refsCount
        ? `<details>
            <summary>制作过程中的其他内容（${refsCount} 件）</summary>
            <small class="muted" style="display:block;margin-bottom:8px">这些不用签收，想了解过程时再看。</small>
            <div class="stack" style="gap:8px">
              ${review.referenceMaterials
                .map(
                  (m) => `<div class="card"><small>${esc(m.kind)} · ${esc(m.title)}</small><p class="small">${esc((m.text || m.summary || '').slice(0, 200))}</p></div>`,
                )
                .join('')}
              ${review.checkLogs
                .map(
                  (c) => `<div class="card"><small>检查日志 · ${esc(c.title)} · v${c.version}</small><p class="small">${esc(c.check?.reason || c.summary || c.path)}</p></div>`,
                )
                .join('')}
              ${review.exportsList
                .map(
                  (x) => `<div class="card"><small>导出副本 · ${esc(x.path)} · v${x.version}</small></div>`,
                )
                .join('')}
              ${review.historicalOutputs
                .map(
                  (h) => `<div class="card"><small>历史版本 · ${esc(h.path)} · v${h.version}（run ${esc(h.runId)}）</small></div>`,
                )
                .join('')}
            </div>
          </details>`
        : ''

      return {
        title: '查看并签收',
        html: `<h2>${esc(plan.name)}</h2>
          <p class="muted">打开看一遍成果。满意就签收，这份计划随之完成。不满意就写下意见，AI 会重做。</p>
          <p id="signoffHint" class="small warm"></p>
          ${filesHtml}
          <button type="button" id="submitSignoffBtn" class="btn primary primary-lg approve wide" data-a="submitSignoff" disabled>请先看完成果</button>
          ${
            review.targets.length
              ? `<section class="redo">
                  <label for="rejectNoteInput"><b>不满意？写下要改什么</b></label>
                  ${review.targets.length > 1 ? `<div class="stack" style="gap:6px"><small class="muted">选出要重做的成果，其他保持不变。</small>
                    ${review.targets
                      .map(
                        (tid) => `<label class="check-row">
                          <input type="checkbox" class="reject-target" value="${esc(tid)}" ${!writable || !canDecide ? 'disabled' : ''}>
                          <span>${esc(plan.nodes.find((n) => n.id === tid)?.title ?? tid)}</span>
                        </label>`,
                      )
                      .join('')}</div>` : ''}
                  <textarea id="rejectNoteInput" class="box-input" data-draft-key="${esc(rejectKey)}" maxlength="8000" placeholder="例如：第二部分太笼统，请给出具体步骤" ${!writable || !canDecide ? 'disabled' : ''}>${esc(savedReject)}</textarea>
                  <button type="button" id="submitRejectBtn" class="btn reject" data-a="submitReject" disabled>退回修改</button>
                </section>`
              : ''
          }
          ${refsHtml}`,
      }
    }

    return { title: '详情', html: '<p class="muted">暂不支持此类卡片。</p>' }
  }

  function updateCardDrawerControls() {
    if (stalePanel) return protectPanel()
    if (!dlg.open || !activeDrawerCtx) return
    const { review, seen, checkedRuns, chosenOption, selectedRejectTargets } =
      activeDrawerCtx
    const writable = Boolean(
      review.available && online && !busy && !pendingRead && canDecide,
    )
    if (['budget','failure'].includes(review.card.kind)) {
      const btn = dlg.querySelector('[data-a=approveExecution]')
      if (btn) btn.disabled = !writable || !executionCommand(true)
      return
    }

    if (review.card.kind === 'recovery') {
      const btn = dlg.querySelector('#approveRecoveryBtn')
      if (btn) {
        btn.disabled =
          !writable ||
          !review.runIds.length ||
          checkedRuns.size !== review.runIds.length
      }
      return
    }

    if (review.card.kind === 'material') {
      const ta = dlg.querySelector('#materialInput')
      const btn = dlg.querySelector('#submitMaterialBtn')
      if (btn && ta) {
        btn.disabled =
          !review.available || !online || busy || pendingRead || !canDone || !ta.value.trim()
      }
      return
    }

    const rejectNote = dlg.querySelector('#rejectNoteInput')?.value.trim() || ''
    // With one result there is nothing to choose: the note alone names what to redo.
    if (review.card.kind === 'signoff' && review.targets.length === 1) {
      if (rejectNote) selectedRejectTargets.add(review.targets[0])
      else selectedRejectTargets.clear()
    }
    const anyReject = selectedRejectTargets.size > 0
    const rejectBtn = dlg.querySelector('#submitRejectBtn')
    if (rejectBtn) {
      rejectBtn.disabled = !writable || !anyReject || !rejectNote
    }

    if (review.card.kind === 'decision') {
      const replyVal = dlg.querySelector('#decisionReply')?.value.trim() || ''
      const canSubmit =
        writable &&
        !anyReject &&
        !rejectNote &&
        (Boolean(chosenOption) || (review.decision?.allowFreeReply && Boolean(replyVal)))
      const btn = dlg.querySelector('#submitDecisionBtn')
      if (btn) btn.disabled = !canSubmit
      return
    }

    if (review.card.kind === 'signoff') {
      const allSeen = review.complete && seen.size === review.files.length && review.files.length > 0
      const btn = dlg.querySelector('#submitSignoffBtn')
      if (btn) {
        btn.disabled = !writable || !allSeen || anyReject || Boolean(rejectNote)
        btn.textContent = allSeen
          ? '满意，签收'
          : `请先看完成果（${seen.size}/${review.files.length}）`
      }
    }
  }

  function clearComparisonConsent() {
    comparisonSession=null
    const check=dlg.querySelector('#comparisonStopped')
    if (check) {
      check.checked=false
      check.disabled=true
    }
    const button=dlg.querySelector('[data-a=resumeComparison]')
    if (button) button.disabled=true
  }

  function comparisonPanel(plan,node) {
    const state=node.interruptedComparison
    const {item,key,attempt,reason,retry,accepted}=state
    const current=JSON.stringify(readAttempt(key))===JSON.stringify(attempt)
    const blocked=reason || (!current ? '请求状态已变化，请刷新核对。' : '')
    if (!blocked) comparisonSession={plan,node,state}
    return `<section class="trial-panel comparison-review">
      <h3>${accepted?'比较请求已受理':'补证比较中断'} · ${esc(node.title)}</h3>
      <p>材料来源 · ${esc(item.source || '来源未核实')}</p>
      <p>${esc(item.message)}</p>
      <small>计划 r${esc(plan.revision)}${node.answer?' · 当前决定为 '+esc(node.answer):''}</small>
      ${blocked ? `<div class="hint warn" role="status">${esc(blocked)}</div>` : `
        <p class="hint warn">${retry?'上次授权结果未知。下面只能按原请求号核对，不会另发新授权。':
          '旧比较结果尚未核回。请先核对旧比较是否已停止，无法确认时请勿继续。'}仅使用已批准的同一份材料，重新比较可能再次产生模型费用。</p>
        <label class="check-row"><input type="checkbox" id="comparisonStopped" ${busy||pendingRead||!online?'disabled':''}>
          我已确认旧比较已停止，知道可能再次计费，仅批准重新比较一次。
        </label>
        <button class="btn primary" data-a="resumeComparison" disabled>${retry?'按原请求号核对':'确认重新比较一次'}</button>`}
      <button class="btn subtle" data-a="refresh" ${busy?'disabled':''}>刷新核对</button>
    </section>`
  }

  async function resumeComparison() {
    const session=comparisonSession
    const check=dlg.querySelector('#comparisonStopped')
    if (!session || !check?.checked || check.disabled || !online || busy || pendingRead || stalePanel) return
    const {plan,node,state}=session
    const {item,key,attempt}=state
    if (currentPlan()!==plan || state.reason || !item.canResume ||
        JSON.stringify(readAttempt(key))!==JSON.stringify(attempt)) {
      stalePanel=true
      protectPanel()
      return
    }
    clearComparisonConsent()
    const id=state.retry ? attempt.requestId : crypto.randomUUID()
    const meta={nodeId:node.id,ticket:item.ticket,revision:plan.revision,requestId:id,confirmedStopped:true}
    const record=(status,code)=>{
      const next={state:status,revision:plan.revision,requestId:id,...(code?{code}:{})}
      saveAttempt(key,next)
      state.attempt=next
      state.retry=status==='unknown'
      state.accepted=status==='accepted'
      state.reason=comparisonErrors.get(code) || (state.accepted?'本次授权已受理，等待服务更新比较结果。':'')
      updateComparisonSummary(plan)
    }
    record('unknown')
    await runAction('正在核对本次比较授权…',async()=>{
      let receipt
      try {
        receipt=await service.resumeComparison(plan.id,meta)
        if (receipt?.planId!==plan.id || receipt.nodeId!==node.id || receipt.ticket!==item.ticket ||
            receipt.requestId!==id || !Number.isSafeInteger(receipt.revision) || receipt.revision<plan.revision)
          throw Error('回执不匹配')
      } catch (e) {
        const code=e?.code || e?.message
        if (comparisonErrors.has(code)) record('blocked',code)
        pendingDrawerSync={rebind:true}
        throw Error(comparisonErrors.get(code) || '比较授权结果未知。请刷新核对，仍需重试时只能使用原请求号。')
      }
      record('accepted')
      pendingRead={key,id:plan.id,matches:next=>Number.isSafeInteger(next.revision) && next.revision>=receipt.revision}
      closeDrawer(false)
      await readFromService()
      toast('本次授权已受理，请查看最新比较状态。')
    })
  }

  function quickContext(plan,route){
    const card=plan.cards.find(c=>c.id===route.cardId)
    const waiting=new Set([card?.nodeId,...(card?.targets || [])].filter(Boolean))
    for (const n of plan.nodes) if (n.dependsOn?.some(id=>waiting.has(id))) waiting.add(n.id)
    const paused=plan.nodes.filter(n=>waiting.has(n.id) && n.status!=='done').map(n=>n.title)
    const running=plan.nodes.filter(n=>n.status==='running' && !waiting.has(n.id)).map(n=>n.title)
    return `<div class="pf-context"><b>${esc(plan.name)}</b> · ${route.cardKind==='signoff'?'验收成果，签收不等于外发':'待你处理'}
      ${paused.length?`<p>等待处理：${esc(paused.join('、'))}</p>`:''}
      ${running.length?`<p>仍在进行：${esc(running.join('、'))}</p>`:''}
      <small>${plan.deadline?'原截止 '+esc(plan.deadline)+' · ':''}${esc(plan.eta || '未提供日期影响')} · 暂缓不会更改计划</small></div>`
  }

  function confirmLifecycle(){
    const route=drawerStack.at(-1)
    const plan=currentPlan()
    if (busy || !online || pendingRead || route?.kind!=='manage' || !route.operation || !plan || route.revision!==plan.revision) return
    const {id,revision}=plan
    const action=route.operation
    closeDrawer(false)
    return runAction('正在更新计划…',async()=>{
      const receipt=await service.lifecycle({id,revision,action,confirm:true})
      await readFromService()
      if (receipt && (receipt.id!==id || !Number.isInteger(receipt.revision) || receipt.revision<=revision))
        throw Error('回执与计划不一致，请刷新后核对。')
      const latest=plans.find(p=>p.id===id)
      if (action==='delete' ? latest : !latest || latest.revision<=revision || Boolean(latest.archived)!==(action==='archive') || latest.revision<receipt?.revision)
        throw Error('未能确认计划变更，请刷新后核对。')
      if (!plans.length && !drafts.length && canPlan) navigateTo('create',null,{freshBlank:true})
      else if (action==='archive' && ui.route.page==='plan') navigateTo('home')
      toast('已更新并核对计划')
    })
  }

  async function sha256HexText(text) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
  }

  function scheduleDraftUndoExpiry() {
    clearTimeout(draftUndoTimer)
    if (!draftDeletionUndo) return
    const wait = Math.max(0, draftDeletionUndo.undoUntil - Date.now())
    draftUndoTimer = setTimeout(() => { draftDeletionUndo = null; render(true) }, wait)
  }

  function draftUndoHtml() {
    if (!draftDeletionUndo) return ''
    return `<div class="pf-undo" role="status" aria-live="polite"><span>已删除「${esc(draftDeletionUndo.title)}」</span><button type="button" data-a="undoDeleteDraft">撤销</button></div>`
  }

  function confirmDeleteDraft(draftId) {
    const d = drafts.find(x => x.id === draftId)
    if (!d || busy || !online || pendingRead || !service?.draftLifecycle) return
    closeDrawer(false)
    return runAction('正在删除草稿…', async () => {
      const fingerprint = await sha256HexText(JSON.stringify(d.raw))
      const receipt = await service.draftLifecycle({ id: d.id, revision: d.revision, action: 'delete', confirm: true, fingerprint })
      if (!receipt?.deleted || receipt.id !== d.id || typeof receipt.token !== 'string') throw Error('删除回执无效，请刷新核对')
      revokedDrafts.add(d.id)
      drafts = drafts.filter(x => x.id !== d.id)
      await readFromService()
      if (drafts.some(x => x.id === d.id)) throw Error('草稿删除后回读仍存在，请刷新核对')
      draftDeletionUndo = { id: d.id, title: d.name, revision: d.revision, token: receipt.token, undoUntil: Number(receipt.undoUntil) || Date.now() + 10000 }
      scheduleDraftUndoExpiry()
      ui.route = { ...defaultUIState().route, page: 'home', contextKey: newBlankSlotKey() }
      saveUI()
      toast('已删除草稿')
    })
  }

  function undoDeleteDraft() {
    const u = draftDeletionUndo
    if (!u || busy || !online || pendingRead || !service?.draftLifecycle) return
    if (Date.now() >= u.undoUntil) { draftDeletionUndo = null; render(true); return toast('撤销时间已过，请刷新核对') }
    return runAction('正在恢复草稿…', async () => {
      const receipt = await service.draftLifecycle({ id: u.id, revision: u.revision, action: 'undo', token: u.token })
      if (receipt?.deleted !== false) throw Error('撤销回执无效，请刷新核对')
      revokedDrafts.delete(u.id)
      draftDeletionUndo = null
      clearTimeout(draftUndoTimer)
      await readFromService()
      if (!drafts.some(x => x.id === u.id)) throw Error('草稿恢复后未读到，请刷新核对')
      toast('已恢复草稿')
    })
  }

  function openDrawer(route, replace = false) {
    const r = typeof route === 'string' ? { kind: route } : route
    if (!dlg.open) {
      const ae = root.activeElement
      drawerOrigin = ae?.dataset?.a
        ? {
            element: ae,
            a: ae.dataset.a,
            planId: ae.dataset.planId,
            cardKind: ae.dataset.cardKind,
            cardId: ae.dataset.cardId,
            nodeId: ae.dataset.nodeId,
          }
        : null
      drawerStack = []
    }
    if (replace) drawerStack.pop()
    drawerStack.push(r)
    activeDrawerCtx = null
    changeSession = null
    comparisonSession = null
    correctionPreview = null
    branchSession = null

    const { title, html } = buildDrawerContent(route)
    const plan=currentPlan()
    dlg.classList.toggle('pf-modal',!!quickPlanId || r.kind==='manage' || r.kind==='draftManage' || r.kind==='draftDelete')
    if (r.kind==='settings') {
      appShell.append(noticeEl)
      const initial=dlg.querySelector('[data-section][aria-current=page]')?.dataset.section
      cleanupPreferences=mountPreferences(dlg,service,{
        initial:r.initial || initial || 'home',advanced:html,
        onChange(key){if (key==='expand') expanded.clear();render(true)},
        async onModel(){serviceInfo=await service.info?.();render(true)},
      })
      if (!dlg.open) dlg.showModal()
      return
    }
    const node=r.kind==='node' ? plan?.nodes.find(n=>n.id===r.nodeId)
      : r.kind==='card' && r.cardKind==='decision' ? activeDrawerCtx?.review.node : null
    const comparison=node?.interruptedComparison ? comparisonPanel(plan,node) : ''
    const change=node && plan.changeReview && (plan.changeReview.affected.includes(node.id) || node.suggestion?.status==='pending')
      ? `<section class="trial-panel attention">
          <b>${plan.changeReview.locked?'变更待核对':'变更提案待你处理'} · ${esc(node.title)}</b>
          <p>${esc(plan.changeReview.reason)}</p>
          <button class="btn primary" data-a="openDrawer" data-drawer="changes">查看变更提案</button>
        </section>` : ''
    const unsent=r.kind==='node' && node ? renderUnsentPanel(plan,node) : ''
    appShell.append(noticeEl)
    dlg.innerHTML = `<div class="dh between">
      <div class="row">
        ${drawerStack.length > 1 ? `<button type="button" class="icon" data-a="drawerBack" title="返回上一级" aria-label="返回上一级">${icon('back', 16)}</button>` : ''}
        <b id="panelTitle">${esc(title)}</b>
      </div>
      <button type="button" class="icon" data-a="closeDrawer" title="关闭" aria-label="关闭">${icon('close', 16)}</button>
    </div>
    <div class="scroll"><div class="stack">${quickPlanId && plan && r.kind==='card' ? quickContext(plan,r) : ''}${comparison}${change}${unsent}${html}</div></div>
    ${quickPlanId && plan && r.kind!=='manage' ? `<div class="df between">
      <button class="link" data-a="openPlan" data-plan-id="${esc(plan.id)}">查看详情</button>
      <button class="btn" data-a="closeDrawer">稍后决定</button></div>` : `<div class="df row">${icon('shield', 14)}<span>数据来源：${esc(source)}</span></div>`}`
    if (!dlg.open) dlg.showModal()
    updateCardDrawerControls()
    const firstBtn = dlg.querySelector('.dh button')
    if (firstBtn) firstBtn.focus({ preventScroll: true })
  }

  async function openManifestPreview(fileIdx) {
    if (!activeDrawerCtx) return
    const { plan, review, seen } = activeDrawerCtx
    const file = review.files[fileIdx]
    if (!file || !file.text) return

    const hintEl = dlg.querySelector('#signoffHint')
    try {
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(file.text),
      )
      const hex = Array.from(new Uint8Array(hash), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
      if (hex !== file.sha256) throw Error('SHA256_MISMATCH')
    } catch {
      if (hintEl)
        hintEl.textContent = '正文与清单摘要不符或无法验证，请刷新重新核对。'
      seen.clear()
      dlg.querySelectorAll('[data-seen-pill]').forEach((el) => {
        el.textContent = '未看'
        el.className = 'pill neutral'
      })
      updateCardDrawerControls()
      return
    }

    if (!dlg.open || stalePanel || previewDlg.open || activeDrawerCtx?.review !== review) return
    const name = resultName(plan.nodes.find((n) => n.id === file.nodeId), file)
    showPreview({ name, art: file, note: '看完关闭即可，会标记为已看过', close: '看完了，返回签收', verified: true })
    previewDlg.onclose = () => {
      previewDlg.onclose = null
      if (!dlg.open || activeDrawerCtx?.review !== review) return
      seen.add(file.item)
      const pillEl = dlg.querySelector(`[data-seen-pill="${fileIdx}"]`)
      if (pillEl) {
        pillEl.textContent = '已看过'
        pillEl.className = 'pill'
      }
      updateCardDrawerControls()
    }
  }

  // Results read like a page. The exact text stays one click away, because that is what gets signed.
  let previewed = null
  function showPreview({ name, art, note, close, verified = false, historical = false }) {
    previewed = { name, text: art.text, raw: false }
    previewDlg.innerHTML = `<div class="dh between">
      <div class="grow"><b id="previewTitle">${historical ? '旧版 · ' : ''}${esc(name)}</b>
        <small>第 ${esc(art.version)} 版 · 约 ${art.text.length} 字</small></div>
      <button type="button" class="icon" data-a="closePreview" aria-label="关闭预览">${icon('close', 16)}</button>
    </div>
    <div class="scroll">
      <article class="reading" id="previewBodyText">${renderMarkdown(art.text)}</article>
      <details class="tech"><summary>技术信息</summary>
        <small>${verified ? '内容与 AI 提交时一致，已自动核对。' : ''}文件 ${esc(art.path ?? art.name)}<br>执行编号 ${esc(art.runId ?? '无')}<br>SHA-256 ${esc(art.sha256 ?? '无')}</small>
      </details>
    </div>
    <div class="df between">
      <div class="row">
        <button type="button" class="btn" data-a="copyResult">复制全文</button>
        <button type="button" class="btn" data-a="saveResult">存为文件</button>
        <button type="button" class="btn subtle" data-a="toggleRaw" aria-pressed="false">看原文</button>
      </div>
      <div class="row"><small class="wide-only">${esc(note)}</small>
      <button type="button" class="btn primary" data-a="closePreview">${esc(close)}</button></div>
    </div>`
    previewDlg.showModal()
  }

  async function saveText(name, text) {
    const file = name.replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 80).replace(/(\.\w{1,5})?$/, (end) => end || '.md')
    if (bridge) return bridge({ type: 'save', name: file, text }).then(ok => ok && toast('已保存'), e => toast(e.message))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    link.download = file
    link.click()
    URL.revokeObjectURL(link.href)
  }

  function openNodeArtifactPreview(nodeId, idx) {
    const p = currentPlan()
    const node = p?.nodes.find((n) => n.id === nodeId)
    const art = node?.artifacts?.[idx]
    if (!art) return
    showPreview({ name: resultName(node, art), art, note: '', close: '关闭', historical: art.historical })
  }

  function buildBranchDrawer(plan, route) {
    const node = plan.nodes.find(n => n.id === route.nodeId)
    const {action, correctionId} = route
    const draftKey = JSON.stringify(['branch',route.nodeId,correctionId,action])
    const value = getVS(plan.id).replyDrafts[draftKey] ?? ''
    if (!node || plan.id !== route.planId || node.handoff?.id !== correctionId ||
        !branchActions(plan,node).includes(action)) {
      return {title:'分支已更新', html:`<p>这次操作已失效，请返回节点核对最新待办。</p>
        ${value && plan.id === route.planId ? `<label>旧待办的未发输入 · 可复制
          <textarea class="box-input" readonly aria-label="旧待办未发输入">${esc(value)}</textarea></label>` : ''}
        <button class="btn" data-a="drawerBack">返回节点</button>`}
    }
    branchSession = {plan, node, action, correctionId, draftKey}
    const needsText = needsInstruction(action)
    return {
      title: branchLabels[action],
      html: `<small>计划 r${plan.revision} · ${esc(node.title)}</small>
        ${node.handoff ? `<div class="hint warn">${esc(node.handoff.reason)}<br>${esc(node.handoff.help)}</div>` : ''}
        ${node.handoff?.instruction ? `<p>建议调整 · ${esc(node.handoff.instruction)}</p>` : ''}
        ${renderHandoffEvidence(plan,node.handoff)}
        ${needsText ? priorBranchInputs(plan,node,action,draftKey) : ''}
        ${needsText ? `<label>${action==='supplement'?'补充什么信息？':'这一步需要怎样修改？'}
          <textarea id="branchInstruction" class="box-input" rows="4" maxlength="8000" data-draft-key="${esc(draftKey)}"
            placeholder="写下需要补充的内容或新的要求">${esc(value)}</textarea></label>` : ''}
        <button class="btn" data-a="previewBranch" ${!online || busy || pendingRead ? 'disabled' : ''}>预览影响</button>
        <div id="branchPreview" class="stack" aria-live="polite"></div>
        <button class="btn subtle" data-a="drawerBack">返回节点</button>`,
    }
  }

  function branchMeta(s) {
    const meta = {nodeId:s.node.id,revision:s.plan.revision,action:s.action}
    if (s.correctionId) meta.correctionId = s.correctionId
    if (needsInstruction(s.action)) {
      meta.instruction = dlg.querySelector('#branchInstruction')?.value.trim()
      if (!meta.instruction) return null
    }
    return meta
  }

  function invalidateBranch(s,message) {
    if (s !== branchSession) return
    s.preview = null
    s.invalid = true
    dlg.querySelector('[data-a=previewBranch]').disabled = true
    dlg.querySelector('#branchPreview').innerHTML =
      `<div class="hint warn">${esc(message)}。请刷新并重新预览，未提交的输入已保留。</div><button class="btn" data-a="refresh">刷新计划</button>`
  }

  async function previewBranch() {
    const s = branchSession
    if (!s || s.invalid || busy || pendingRead || !online || s.loading || currentPlan() !== s.plan) return
    const box = dlg.querySelector('#branchPreview')
    const meta = branchMeta(s)
    s.preview = null
    if (!meta) {
      box.textContent = '请先填写内容。'
      dlg.querySelector('#branchInstruction')?.focus()
      return
    }
    const retry = dlg.querySelector('[data-a=previewBranch]')
    retry.disabled = s.loading = true
    box.textContent = '正在核对依赖和当前版本…'
    try {
      const v = await service.previewCorrection(s.plan.id, {...meta})
      if (s !== branchSession || s.invalid || disposed || JSON.stringify(branchMeta(s)) !== JSON.stringify(meta)) return
      const known = ids => Array.isArray(ids) && new Set(ids).size === ids.length &&
        ids.every(id=>s.plan.nodes.some(n=>n.id===id))
      const expected=s.node.handoff?.affectedNodeIds
      if (v?.planId !== s.plan.id || v.nodeId !== meta.nodeId || v.action !== meta.action ||
          v.revision !== meta.revision || !known(v.affectedNodeIds) || !known(v.reusedNodeIds) ||
          (v.allowed && Array.isArray(expected) &&
            (v.affectedNodeIds.length!==expected.length || expected.some(id=>!v.affectedNodeIds.includes(id)))) ||
          v.reusedNodeIds.some(id=>v.affectedNodeIds.includes(id))) {
        invalidateBranch(s,'服务返回的影响范围或版本与当前节点不一致')
        return
      }
      const blockers = Array.isArray(v.blockers) ? v.blockers.filter(Boolean) : []
      const allowed = v.allowed === true && !blockers.length && v.affectedNodeIds.length > 0
      const minutes = Number.isFinite(v.estimatedMinutes) && v.estimatedMinutes >= 0
        ? (v.estimatedMinutes === 0 ? '0 分钟' : estimate(v.estimatedMinutes)) : '暂时无法估算'
      const stop = s.action === 'stop'
      box.innerHTML = `<div class="trial-panel">
        <h3>本次影响</h3>
        ${v.reason ? `<p>${esc(v.reason)}</p>` : ''}
        ${meta.instruction ? `<p class="preline">你的要求 · ${esc(meta.instruction)}</p>` : ''}
        <dl class="branch-impact">
          <dt>${stop?'停止':'重新处理'}</dt><dd>${esc(nodeNames(s.plan,v.affectedNodeIds) || '无')}</dd>
          <dt>可复用</dt><dd>${esc(nodeNames(s.plan,v.reusedNodeIds) || '无')}</dd>
          <dt>预计用时</dt><dd>${esc(minutes)}</dd>
        </dl>
        <small>${esc(countLabel(v))} · 本次操作不重置自动次数</small>
        <p class="small">${stop?'仅停止这条分支，独立任务继续。':'保留旧版供回看，受影响的成品需重新核验、预览和签收。'}</p>
      </div>
      ${allowed ? `<button class="btn ${stop?'danger':'primary'}" data-a="confirmBranch">确认${branchLabels[s.action]}</button>` :
        `<div class="hint warn">暂不可操作 · ${esc(blockers.map(x=>branchBlockers.get(x) || x).join('、') || v.reason || '请刷新核对')}</div>`}`
      if (allowed) s.preview = Object.freeze(meta)
    } catch (error) {
      if (s !== branchSession) return
      if (/EXTERNAL_ACTION/.test(error.code || error.message))
        invalidateBranch(s,branchBlockers.get('EXTERNAL_ACTION'))
      else if (/STALE|REVIEW_REQUIRED|CONFLICT/.test(error.code || error.message))
        invalidateBranch(s,'节点或计划状态已经变化')
      else box.textContent = '无法预览，请重试。' + error.message
    } finally {
      s.loading = false
      if (s === branchSession && !s.invalid) retry.disabled = false
    }
  }

  async function commitBranch() {
    const s = branchSession
    if (!s?.preview || busy || pendingRead || !online || s.writing) return
    const {plan,preview:meta,draftKey} = s
    if (currentPlan() !== plan || JSON.stringify(meta) !== JSON.stringify(branchMeta(s))) {
      invalidateBranch(s,'预览已失效')
      return
    }
    const vs = getVS(plan.id)
    const submittedText = vs.replyDrafts[draftKey]
    const submittedEdit = vs.editIds?.[draftKey]
    const key = JSON.stringify(['branch',plan.id,meta])
    const token = requestId(key)
    s.writing = true
    const button = dlg.querySelector('[data-a=confirmBranch]')
    button.disabled = true
    await runAction('正在提交并核对分支…',async()=>{
      let receipt
      try {
        receipt = await service.correctBranch(plan.id,{...meta,requestId:token})
      } catch (error) {
        if (/EXTERNAL_ACTION/.test(error.code || error.message)) {
          requests.delete(key)
          invalidateBranch(s,branchBlockers.get('EXTERNAL_ACTION'))
          throw Error(branchBlockers.get('EXTERNAL_ACTION'))
        }
        if (/STALE|REVIEW_REQUIRED|CONFLICT|COLLISION|FORBIDDEN|BLOCKED/.test(error.code || error.message)) {
          requests.delete(key)
          invalidateBranch(s,'计划已变化或操作不可用')
        }
        throw error
      }
      if (receipt?.planId !== plan.id || receipt.requestId !== token ||
          !Number.isSafeInteger(receipt.revision) || receipt.revision <= plan.revision ||
          typeof receipt.eventId !== 'string' || !receipt.eventId) {
        invalidateBranch(s,'无法核对这次操作的回执')
        throw Error('分支回执与提交不符')
      }
      pendingRead = {
        key,id:plan.id,clearDraftKey:draftKey,submittedText,submittedEdit,
        matches:next=>next.revision >= receipt.revision && next.corrections.some(c=>
          c.id === receipt.eventId && c.nodeId === meta.nodeId &&
          (meta.action !== 'stop' || c.status === 'stopped')),
      }
      if (submittedEdit) retainEditReceipt(receipt,meta.nodeId,{text:submittedEdit},draftKey)
      closeDrawer(false)
      await readFromService()
      toast(meta.action==='stop'?'已停止此分支':'已确认，正在按当前路径推进')
    })
    s.writing = false
    if (!s.invalid && branchSession===s && !pendingRead) button.disabled = false
  }

  // ==================== Write Handlers (Service Protocol Strict) ====================
  async function saveDefaultLimit() {
    if (!settings || !canSetLimit || !online || busy || pendingRead) return
    const limit = readLimit(dlg.querySelector('#globalLimit')?.value)
    const result = dlg.querySelector('#settingsResult')
    if (!validLimit(limit)) {
      result.textContent = '请输入 0 或正整数。'
      return
    }
    const revision = settings.revision
    const key = JSON.stringify(['settings', revision, limit])
    await runAction('正在保存默认次数…', async () => {
      result.textContent = '正在保存…'
      try {
        const saved = await service.updateSettings({
          autoCorrectionLimit: limit, revision, requestId: requestId(key),
        })
        if (!validLimit(saved?.revision) || saved.revision <= revision || saved.autoCorrectionLimit !== limit)
          throw Error('设置回执不匹配，请刷新核对')
        const observed = await service.getSettings()
        if (observed.revision !== saved.revision || observed.autoCorrectionLimit !== limit)
          throw Error('设置已变化，请刷新核对最新值')
        settings = observed
        requests.delete(key)
        result.textContent = `已保存，新计划默认自动纠错 ${limit} 次。`
        setStatus(source + ' · 已保存设置')
      } catch (error) {
        result.textContent = '未确认保存结果，请刷新核对，或按原值重试。'
        throw error
      }
    })
  }

  async function handleSubmitGoal(action='submitGoal') {
    const key=ui.route.contextKey
    const slot=peekUnsent(key)
    if (goalBlocked(slot) || ui.route.page!=='create' || currentDraft()) return
    const useStrategy = !!(service.strategy && !slot.demoId && !slot.project && !slot.meta)
    const previous=slot.proposal
    if (previous && !slot.pendingPlan && action==='submitGoal') return
    if (useStrategy && (action==='acceptStrategy' || slot.pendingPlan)) {
      if (!previous?.planText || previous.kind==='ask') return
      return submitPlan(previous)
    }
    if (!useStrategy && (!service?.getAISettings || slot.demoId || slot.pendingPlan)) return submitPlan()
    const stamp=slot.editId
    const stillHere=()=>!disposed && ui.route.page==='create' && ui.route.contextKey===key &&
      ui.unsentCreate[key]?.editId===stamp && !dlg.open
    const answers=[...(slot.answers || [])]
    if (action==='answerQuestion') {
      const answer=slot.answer?.trim()
      if (!answer) return toast('请填写回答，或选择先出草案')
      answers.push(answer)
    }
    const scope='create:'+key
    checkingGoal=true
    render(true)
    try {
      if (service.info) serviceInfo=await service.info()
      if (!stillHere()) return
      if (serviceInfo?.hermesAvailable===false) {
        setScopeError(scope,'目标和材料已保留，尚未发送。请配置模型后再发送。')
        return openDrawer({kind:'settings',initial:'ai'})
      }
      if (!useStrategy) return submitPlan()
      const limit=preferences().limit
      const skip=action==='skipQuestion' || answers.length>=limit
      const proposal=await service.strategy({text:slot.text.trim(),answers,limit,skip})
      if (service.info) serviceInfo=await service.info().catch(()=>serviceInfo)
      if (!stillHere()) return
      if (proposal?.kind==='ask' ? skip || !proposal.question : !['short','long','merge'].includes(proposal?.kind) || !proposal.planText)
        throw Error('未收到可核对的规划建议，请重试。')
      Object.assign(slot,{answers,proposal,answer:''})
      setScopeError(scope,'')
      saveUI()
    } catch(error) {
      if (stillHere()) {
        setScopeError(scope,serviceMessage(error,'暂时无法规划，请重试。'))
        if (/配置.*模型|未接通|模型设置|HERMES_MISSING/.test(error.message)) openDrawer({kind:'settings',initial:'ai'})
      }
    } finally {
      checkingGoal=false
      if (!disposed) render(true)
      if (stillHere()) appEl.querySelector('.pf-proposal')?.scrollIntoView({block:'nearest'})
    }
  }

  async function submitPlan(strategy) {
    if (!online || !canPlan || busy || pendingRead) return
    const ctxKey = ui.route.contextKey || newBlankSlotKey()
    const ta = appEl.querySelector('#createInput')
    const unsent = peekUnsent(ctxKey)
    const demo = demos.find(d => d.id === unsent.demoId && d.goal === unsent.text)
    if (unsent.demoId && !demo) return toast('模拟任务已失效，请重新选择')
    if (!demo && serviceInfo?.hermesAvailable === false) return toast('当前未接通真实规划服务')
    const limit = readLimit(unsent.limitInput)
    if (Number.isNaN(limit)) return toast('自动纠错次数请填写 0 或正整数')
    const written = demo?.goal ?? (ta ? ta.value : unsent.text || '').trim()
    const project = demo ? undefined : unsent.project
    if (project && !project.goal.trim()) return toast('请先写下长期目标')
    const rawText = strategy?.planText ?? (project && written ? projectGoal(project, written) : written)
    if (rawText.length > 8000) return toast('文字太长了，请控制在 8000 字以内，长内容可以放进文件')
    if (unsent.materialReview || hasUnread(unsent.materials)) return
    if (!rawText) {
      toast('请先描述这一次想完成的目标')
      return
    }
    const mats = (unsent.materials ?? []).map((m) => ({
      ...(m.id ? { id: m.id } : {}),
      name: m.name,
      ...(m.size != null ? { size: m.size } : {}),
      ...(m.kind ? { kind: m.kind } : {}),
      ...(m.sha256 ? { sha256: m.sha256 } : {}),
      ...(typeof m.source === 'string' ? { source: m.source } : {}),
      ...(typeof m.verified === 'boolean' ? { verified: Boolean(m.id || m.sha256) && m.verified } : {}),
    }))
    const originMeta = unsent.meta
    const isReplanOrigin =
      originMeta?.kind === 'copy' || originMeta?.kind === 'redraft'
    const sendExplicitMaterials = isReplanOrigin
      ? unsent.materialsEdited === true
      : mats.length > 0
    const reqMetaSig = originMeta
      ? {
          kind: originMeta.kind,
          planId: originMeta.planId,
          revision: originMeta.revision,
          fromPlanId: originMeta.fromPlanId,
          fromRevision: originMeta.fromRevision,
        }
      : null
    const reqKey = JSON.stringify([
      'plan',
      ctxKey,
      rawText,
      demo?.id, limit,
      reqMetaSig,
      sendExplicitMaterials ? mats : null,
      ...(project ? [project] : []),
      ...(strategy ? [strategy] : []),
    ])
    // Deduplicate concurrent double-click / repeat submit for the same payload!
    if (inFlightPlanning.has(reqKey)) return inFlightPlanning.get(reqKey)

    if (!memOnly) {
      const stored=JSON.parse(localStorage.getItem(CREATE_SLOT+ctxKey))
      if (stored?.editId !== unsent.editId) {
        syncGoalSlot(ctxKey)
        return toast('这份输入已在其他页面更新，请核对后再提交')
      }
      if (stored?.pendingPlan?.signature===reqKey) requests.set(reqKey,stored.pendingPlan.requestId)
    }
    const id = requestId(reqKey)
    const meta = { requestId: id }
    if (strategy) meta.strategy=strategy
    if (demo) meta.demoId = demo.id
    if (project) {
      const { id, goal, round, firstPlanId } = project
      // Use the current selection, including removals and folders added before choosing long-term mode.
      const folder = unsent.materials.findLast(m => m.folder)?.folder
      meta.project = { id, goal: goal.trim(), round, ...(folder && { folder }), ...(firstPlanId && { firstPlanId }) }
    }
    if (limit !== undefined) meta.autoCorrectionLimit = limit
    if (originMeta?.kind === 'redraft') {
      meta.planId = originMeta.planId
      meta.revision = originMeta.revision
    } else if (originMeta?.kind === 'copy') {
      meta.fromPlanId = originMeta.fromPlanId
      if (Number.isInteger(originMeta.fromRevision)) meta.fromRevision = originMeta.fromRevision
    }
    if (sendExplicitMaterials) meta.materials=mats.map((m,i)=>
      unsent.materials[i].localAttachment ? {...m,content:localFiles.get(m.id).content} : m)
    if (oversized({text:rawText,meta})) {
      setScopeError('create:'+ctxKey,bodyTooLarge)
      render(true)
      return
    }
    const epoch = bumpEpoch('create:' + ctxKey)
    const resuming = unsent.pendingPlan?.requestId === id
    unsent.pendingPlan = {signature:reqKey,requestId:id}
    saveUI()
    const sentEditId = unsent.editId
    const scope = 'create:' + ctxKey

    flights.set(scope, { requestId: id, since: Date.now(), text: written, materials: mats.map(m => m.name) })
    const task = runPlanningAction(scope, 'AI 正在拆解目标', async () => {
      let rawDraft
      try {
        rawDraft = await service.plan(rawText, meta)
      } catch (error) {
        // Keep the id of a previous uncertain submission, even if this retry was cancelled.
        if (error?.notSent && !resuming && ui.unsentCreate[ctxKey] === unsent && unsent.pendingPlan?.requestId === id) {
          delete unsent.pendingPlan
          requests.delete(reqKey)
          saveUI()
        }
        throw error
      }
      const view = await projectDraft(rawDraft)
      if (originMeta?.planId && view.id === originMeta.planId)
        throw Error('重新规划必须返回独立的新草稿标识')
      if (originMeta?.fromPlanId && view.id === originMeta.fromPlanId)
        throw Error('复制重拟必须返回独立的新草稿标识')

      requests.delete(reqKey)
      // A successful plan consumes its specific input even if the saved
      // draft has since advanced, disappeared or become a confirmed plan.
      const userEditedWhileWaiting = draftEpochs.get(scope) !== epoch ||
        ui.unsentCreate[ctxKey]?.editId !== sentEditId
      if (!userEditedWhileWaiting) {
        releaseFiles(unsent.materials)
        delete ui.unsentCreate[ctxKey]
        saveUI()
      }
      // A list, another tab or a revision may already have superseded this reply.
      mergeDrafts([view], plans)
      const saved = drafts.find(d=>d.id===view.id)
      if (project) await readProjects()
      if (!saved) return

      const stillOnOriginBlank =
        ui.route.page === 'create' &&
        !ui.route.draftId &&
        ui.route.contextKey === ctxKey &&
        !dlg.open
      if (stillOnOriginBlank && !userEditedWhileWaiting) {
        dockTab=null
        ui.route = {
          page: 'create',
          planId: null,
          draftId: view.id,
          contextKey: 'draft:' + view.id,
          returnTo: ui.route.returnTo || { page: 'home', planId: null },
        }
        saveUI()
        statusText = source + (saved.canConfirm ? ' · 草稿待确认' : ' · 草稿待核对')
      } else {
        // User switched plan, opened a drawer, or edited goal text while waiting:
        // NEVER hijack route/drawer or overwrite unsent text!
        toast(
          userEditedWhileWaiting
            ? `上一条目标已生成草稿「${view.name}」，已保留当前编辑内容`
            : `「${view.name}」的步骤草案好了，等你核对`,
        )
      }
    }).finally(() => {
      inFlightPlanning.delete(reqKey)
    })

    inFlightPlanning.set(reqKey, task)
    return task
  }

  function retryableDraft(draft) {
    return draft.raw.validation?.status === 'unavailable' &&
      draft.validation.status === 'timeout' && !draft.raw.approval &&
      !draft.canConfirm && draft.executionCount === 0
  }

  function validationKey(draft) {
    return JSON.stringify(['retryValidation', draft.id, draft.revision])
  }

  async function handleRetryValidation() {
    const draft = currentDraft()
    if (!draft || !online || busy || pendingRead || !canRetryValidation || !retryableDraft(draft)) return
    const key = validationKey(draft)
    if (validating.has(key) || rejectedValidations.has(key)) return

    const { id, revision } = draft
    const scope = 'draft:' + id
    bumpEpoch(scope)
    const vs = getVS(id)
    const saved = vs.pendingValidation
    if (saved?.revision === revision && typeof saved.requestId === 'string' && saved.requestId)
      requests.set(key, saved.requestId)
    const token = requestId(key)
    vs.pendingValidation = { requestId: token, revision }
    saveUI()
    const retireRequest = () => {
      requests.delete(key)
      if (vs.pendingValidation?.requestId === token) {
        delete vs.pendingValidation
        saveUI()
      }
    }
    const ownsRequest = () => !disposed && validating.has(key) && requests.get(key) === token
    const stillCurrent = () => {
      const current = drafts.find((d) => d.id === id)
      return ownsRequest() && current?.revision === revision &&
        retryableDraft(current)
    }

    validating.add(key)
    flights.set(scope, { requestId: token, since: Date.now() })
    return runPlanningAction(scope, '正在重新核对交付内容…', async () => {
      try {
        render(true)
        let result
        try {
          result = await service.retryValidation(id, { requestId: token, revision })
        } catch (e) {
          if (!ownsRequest()) return
          const code = e?.code || e?.message
          if (['STALE_DRAFT', 'REQUEST_COLLISION', 'REPAIR_LIMIT_REACHED'].includes(code)) {
            retireRequest()
            rejectedValidations.add(key)
            throw Error(code === 'REPAIR_LIMIT_REACHED'
              ? '当前草稿已不可重试核对，请刷新后查看结果或继续编辑。'
              : '草稿或请求版本已变化，请刷新核对。未发送的修改已保留。')
          }
          // The server may already have committed this request. Replay the
          // exact payload on the next click, never retry in the background.
          throw Error('核对结果未确认，已保留修改。请原样重试或刷新查看结果。')
        }
        if (!ownsRequest()) return
        if (result?.id !== id || result.revision !== revision || !result.validation ||
            result.approval || result.executionCount > 0)
          throw Error('核对回执与当前草稿不符，请刷新核对。未发送的修改已保留。')
        const view = await projectDraft(result)
        const publish = stillCurrent()
        // Even an unavailable reply is a completed attempt. The next
        // explicit retry must get a fresh request ID.
        retireRequest()
        if (!publish) return
        mergeDrafts([view], plans, null, true)
        if (currentErrorScope() === scope) {
          statusText = source + (view.canConfirm ? ' · 核对通过，待确认' : ' · 草稿待核对')
        }
      } finally {
        validating.delete(key)
      }
    })
  }

  async function handleReviseDraft(explicitText = null) {
    const draft = currentDraft()
    if (!draft || !online || !canPlan || busy || pendingRead) return
    const ta = appEl.querySelector('#refineInput')
    const text = (
      explicitText ??
      (ta ? ta.value : getVS(draft.id).refineDraft) ??
      ''
    ).trim()
    const limitChanged = draftLimitChanged(draft)
    const fileEdit=getVS(draft.id).materialEdit
    if (draftFilesBlocked(draft)) return toast('请先核对附件及草案版本')
    if (fileEdit && !text) return toast('调整附件时请填写修改意见')
    const limit = limitChanged ? readLimit(getVS(draft.id).editedLimit) : undefined
    if (limitChanged && !validLimit(limit)) return toast('自动纠错次数请填写 0 或正整数')
    if (!text && !limitChanged) {
      toast('请输入修改要求，例如「改成 5 天，增加预算审批步骤」')
      return
    }
    const baseId = draft.id
    const baseRev = draft.revision
    const submittedEdits = {...getVS(baseId).editIds}
    const reqKey = JSON.stringify(['revise', baseId, baseRev, text, limit, fileEdit?.items])
    // Deduplicate double-click / repeat submit for the exact same revision & text!
    if (inFlightPlanning.has(reqKey)) return inFlightPlanning.get(reqKey)

    const id = requestId(reqKey)
    const scope = 'draft:' + baseId
    const meta = {planId:baseId,revision:baseRev,requestId:id,
      ...(limitChanged ? {autoCorrectionLimit:limit} : {})}
    if (fileEdit) meta.materials=fileEdit.items.map(m=>{
      if (m.localAttachment) return {id:m.id,...localFiles.get(m.id)}
      const original=draft.raw.materials[m.retainedIndex]
      if (typeof original==='string') return original
      const {id,name,kind,size,content,sha256,source}=original
      return {id,name,kind,size,content,sha256,source}
    })
    if (oversized({text,meta})) {
      setScopeError(scope,bodyTooLarge)
      render(true)
      return
    }
    const epoch = bumpEpoch(scope)

    flights.set(scope, { requestId: id, since: Date.now() })
    const task = runPlanningAction(scope, 'AI 正在更新草案', async () => {
      let nextRaw
      try {
        nextRaw = await service.revise(text,meta)
      } catch (e) {
        if (draftEpochs.get('draft:' + baseId) !== epoch) return
        throw e
      }

      const nextView = await projectDraft(nextRaw)
      if (nextView.id !== baseId || nextView.revision <= baseRev)
        throw Error('修订草稿标识不匹配或版本号未递增')
      if (limitChanged && nextRaw.autoCorrectionLimit !== limit)
        throw Error('服务返回的纠错次数不符，已保留修改，请重新核对')

      const latest = drafts.find((d) => d.id === baseId)
      requests.delete(reqKey)
      const editor = getVS(baseId)
      const unchanged=key=>editor.editIds?.[key]===submittedEdits[key]
      if (fileEdit && editor.materialEdit===fileEdit && unchanged('materialEdit')) {
        releaseFiles(fileEdit.items)
        delete editor.materialEdit
      }
      if (limitChanged && unchanged('editedLimit')) delete editor.editedLimit
      const submitted = explicitText === null && unchanged('refineDraft') &&
        editor.refineDraft?.trim() === text
      // The revise response proves this request was applied. An earlier
      // refresh may already have published the same revision.
      if (submitted) editor.refineDraft = ''
      saveUI()
      if (!latest || revokedDrafts.has(baseId)) return
      // Strictly discard genuinely older/stale server revisions without overwriting newer draft.
      if (latest && nextView.revision <= latest.revision) {
        toast(
          `已忽略过期草案响应（v${nextView.revision}），保留当前草稿 v${latest.revision}`,
        )
        return
      }

      // Always connect client state to the newer server-committed revision so user never hits STALE_DRAFT deadlock!
      mergeDrafts([nextView], plans)
      if (!drafts.includes(nextView)) return
      const preservedUnsent = Boolean(editor.refineDraft?.trim())
      saveUI()

      const stillViewingDraft =
        ui.route.page === 'create' && ui.route.draftId === baseId
      if (stillViewingDraft) {
        statusText = `${source} · 草稿已更新至 v${nextView.revision}`
      }
      toast(
        preservedUnsent
          ? `草案已更新，你没提交的修改还在`
          : `草案已按你的意见更新`,
      )
    }).finally(() => {
      inFlightPlanning.delete(reqKey)
    })

    inFlightPlanning.set(reqKey, task)
    return task
  }

  function syncRefineControls() {
    const draft = currentDraft()
    if (!draft || disposed) return
    const refinement = getVS(draft.id).refineDraft || ''
    for (const widget of appEl.querySelectorAll('[data-a2ui] [data-widget]')) {
      if (widget.proposal && !refinement.includes(widget.proposal)) widget.applied(null)
    }
    const dirty = Boolean(refinement.trim() || getVS(draft.id).materialEdit) || draftLimitChanged(draft)
    const locked = !draft.canConfirm || busy || planningInFlight > 0 || !online || pendingRead || confirmInFlight
    const top = appEl.querySelector('#confirmTop')
    if (!top) return
    // The top action takes the user to an offscreen edit. Only the displayed
    // clean draft can be sent to confirm, from either end of the page.
    top.disabled = Boolean(locked)
    top.dataset.a = dirty ? 'reviewRefine' : 'confirmDraft'
    top.querySelector('span').textContent = dirty ? '先处理修改' : '开始执行'
    appEl.querySelector('#confirm').disabled = Boolean(locked || dirty)
    appEl.querySelector('#reviseBtn').disabled = Boolean(draftFilesBlocked(draft) || busy || !online || !canPlan || pendingRead)
    appEl.querySelector('#refineNotice').hidden = !dirty
    appEl.querySelector('[data-a="discardRefine"]').disabled = Boolean(busy || planningInFlight > 0 || pendingRead)
  }

  async function handleConfirmDraft() {
    const draft = currentDraft()
    if (
      !draft ||
      !draft.canConfirm ||
      getVS(draft.id).materialEdit ||
      getVS(draft.id).refineDraft?.trim() ||
      draftLimitChanged(draft) ||
      !online ||
      !canPlan ||
      busy ||
      planningInFlight > 0 ||
      pendingRead ||
      confirmInFlight
    )
      return
    confirmInFlight = true
    const reqKey = JSON.stringify(['confirm', draft.id, draft.revision])
    const id = requestId(reqKey)
    const ctxKey = ui.route.contextKey || 'new'

    try {
      await runAction('正在开始执行', async () => {
        const meta={requestId:id}
        if (oversized({draft:draft.raw,meta})) throw Error(bodyTooLarge)
        const receipt = await service.confirm(structuredClone(draft.raw),meta)
        if (
          !receipt?.approved ||
          receipt.planId !== draft.id ||
          receipt.revision !== draft.revision
        )
          throw Error('确认回执无效，请核对后重试')
        pendingRead = {
          key: reqKey,
          id: draft.id,
          create: true,
          contextKey: ctxKey,
          matches: (p) =>
            ['active', 'signed', 'completed', 'redraft','tripped'].includes(p.stage),
        }
        await readFromService()
        toast(`开始执行「${draft.name}」`)
      })
    } finally {
      confirmInFlight = false
      syncRefineControls()
    }
  }

  async function submitCardAction(
    plan,
    review,
    command,
    extraMeta = {},
    clearDraftKey = null,
  ) {
    if (!online || pendingRead || busy) return
    const submittedText = clearDraftKey ? getVS(plan.id).replyDrafts[clearDraftKey] : undefined
    // Guard against submitting with a stale plan/card reference: never silently no-op
    // and never auto-submit with an expired version!
    const livePlan = plans.find((x) => x.id === plan.id)
    const isMaterial = command.type === 'done'
    const isRecovery = review.card.kind === 'recovery'
    const liveMatches =
      livePlan &&
      livePlan.revision === plan.revision &&
      (!(isRecovery || review.card.kind === 'signoff') || livePlan.cards.includes(review.card)) &&
      (isMaterial
        ? livePlan.todos?.some(
            (t) => t.nodeId === review.node.id && t.version === review.node.version,
          )
        : livePlan.cards.some(
            (c) =>
              c.id === review.card.id &&
              c.kind === review.card.kind &&
              c.version === review.card.version,
          ))
    if (!liveMatches) {
      toast('计划或卡片版本已更新，已阻止过期提交并清空旧确认，请重新核对')
      if (dlg.open && drawerStack.length) openDrawer(drawerStack.at(-1), true)
      return
    }
    if (isRecovery && command.approve && !review.available) return
    if (!isRecovery && !review.available) return

    const meta = {
      revision: plan.revision,
      requestId: '',
      ...extraMeta,
    }
    const key = JSON.stringify([plan.id, plan.revision, command, extraMeta])
    meta.requestId = requestId(key)

    await runAction('正在提交并核对…', async () => {
      let receipt
      try {
        receipt = await service[isMaterial ? 'done' : 'decide'](
          plan.id,
          { actor: 'user', command },
          meta,
        )
      } catch (e) {
        const msgStr = [e?.code, e?.message].filter(Boolean).join(' ')
        const hint = review.card.kind==='decision' && command.approve && choiceHelp(e)
        if (hint) {
          requests.delete(key)
          setScopeError(clearDraftKey,hint)
          if (activeDrawerCtx?.review===review) pendingDrawerSync={rebind:true,focus:'#decisionReply'}
          throw Error(hint)
        }
        if (/QUESTION_WITHDRAWN|已撤回/i.test(msgStr)) {
          const w = e?.withdrawal
          const verStr = w
            ? [
                w.questionVersion != null ? `问题 v${w.questionVersion}` : '',
                w.cardVersion != null ? `卡 v${w.cardVersion}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : ''
          const wReason =
            w?.reason || e?.message || '该问题已被系统撤回'
          closeDrawer(false)
          toast(`系统已撤回该问题${verStr ? `（${verStr}）` : ''}：${wReason}`)
          await readFromService()
          return
        }
        if (
          /STOP_CONFIRMATION|REVIEW_REQUIRED|STALE|MANIFEST|PREVIEW|ARTIFACT|CONFLICT|VERSION|DECISION_VERSION|过期|已处理|版本冲突/i.test(
            msgStr,
          )
        ) {
          closeDrawer(false)
          throw Error(
            isRecovery
              ? '版本冲突或执行状态已变，已保留未提交输入并清空旧确认，请刷新后重新核对每轮执行'
              : '版本冲突或状态已更新，已保留未提交输入并清空旧确认，请刷新后重新核对卡片与产物',
          )
        }
        throw Error('提交未确认，已保留你填写的内容，请原样重试或刷新核对。' + (e?.message ?? ''))
      }

      const normReceipt =
        receipt?.eventId && receipt.view
          ? {
              requestId: meta.requestId,
              planId: receipt.view.id,
              revision: receipt.view.revision,
            }
          : receipt

      if (
        normReceipt?.requestId !== meta.requestId ||
        normReceipt.planId !== plan.id ||
        !Number.isInteger(normReceipt.revision) ||
        normReceipt.revision <= plan.revision
      )
        throw Error('回执无法匹配，已保留你的输入，请刷新重新核对')

      pendingRead = {
        id: plan.id,
        key,
        clearDraftKey,
        submittedText,
        recovery: isRecovery && command.approve ? review.card : null,
        matches: (next) =>
          Number.isInteger(next.revision) &&
          next.revision >= normReceipt.revision &&
          matchesReview(next, review, command),
      }
      closeDrawer(false)
      await readFromService()
      toast('已提交并核对服务结果')
    })
  }

  async function handleCorrectDecision(nodeId, rawNote) {
    const p = currentPlan()
    if (!p || !online || !canCorrectDecision || busy || pendingRead) return
    const preview = correctionPreview
    if (!preview || staleCorrections.has(preview.scope)) return
    const node = p.nodes.find((n) => n.id === nodeId)
    const binding = canCorrectDecisionNode(p, node)
    if (!binding.allowed || preview.planId !== p.id || preview.nodeId !== nodeId ||
        preview.revision !== p.revision || preview.questionVersion !== binding.questionVersion ||
        preview.evidenceVersion !== binding.evidenceVersion) {
      openDrawer(drawerStack.at(-1), true)
      toast('计划或问题版本已变化，已保留输入，请重新核对后再提交')
      return
    }
    const corrKey = JSON.stringify(['corr', p.id, node.id])
    const corrErrScope = preview.scope
    const submittedText = getVS(p.id).replyDrafts[corrKey]
    const note = String(rawNote ?? getVS(p.id).replyDrafts[corrKey] ?? '').trim()
    if (!note) {
      toast('请填写纠正后的判断或条件偏好')
      return
    }
    let request
    try {
      request = buildCorrectDecisionRequest(p, node, note)
    } catch (e) {
      setScopeError(corrErrScope, e.message)
      toast(e.message)
      if (dlg.open && drawerStack.length) openDrawer(drawerStack.at(-1), true)
      return
    }
    const key = JSON.stringify(['correctDecision', p.id, p.revision, request.command])
    const id = requestId(key)

    await runAction('正在提交原节点纠正…', async () => {
      let receipt
      try {
        receipt = await service.correctDecision(preview.planId, request, {
          revision: preview.revision,
          requestId: id,
        })
      } catch (e) {
        const msgStr = [e?.code, e?.message].filter(Boolean).join(' ')
        const hint=choiceHelp(e)
        const isStale = /REVIEW_REQUIRED|STALE_REVISION|STALE_QUESTION_VERSION|STALE_EVIDENCE_VERSION|DECISION_VERSION|FORBIDDEN|ISOLATED|过期|版本/i.test(
          msgStr,
        )
        if (isStale) {
          requests.delete(key)
          staleCorrections.add(corrErrScope)
        }
        if (hint) requests.delete(key)
        const errMsg = hint || (msgStr.includes('REVIEW_REQUIRED')
          ? '运行状态待核对，已保留纠正输入，请刷新核对后再提交（REVIEW_REQUIRED）'
          : isStale
          ? `计划、问题或证据版本已变化（${e?.code || e?.message}），已保留你的纠正输入，请刷新核对最新版本后再决定是否提交`
          : `纠正未确认（${e?.message || '请求失败'}），已保留你的纠正输入，请原样重试或刷新核对`)
        setScopeError(corrErrScope, errMsg)
        pendingDrawerSync = { rebind: true, clearCorrError: false, focus:hint?'#correctionNoteInput':null }
        throw Error(errMsg)
      }

      const normReceipt =
        receipt?.eventId && receipt.view
          ? {
              requestId: id,
              planId: receipt.view.id,
              revision: receipt.view.revision,
            }
          : receipt
      if (
        normReceipt?.requestId !== id ||
        normReceipt.planId !== p.id ||
        !Number.isInteger(normReceipt.revision) ||
        normReceipt.revision <= p.revision
      ) {
        const errMsg = '纠正回执无效，已保留你的纠正输入，请刷新核对'
        setScopeError(corrErrScope, errMsg)
        throw Error(errMsg)
      }

      setScopeError(corrErrScope, '')
      pendingRead = {
        key,
        id: p.id,
        clearDraftKey: corrKey,
        submittedText,
        matches: (next) => {
          if (
            !Number.isInteger(next.revision) ||
            next.revision < normReceipt.revision
          )
            return false
          const nextNode = next.nodes.find((n) => n.id === node.id)
          if (!nextNode) return false
          const matches = (rec) => rec?.actor === 'user' && rec.outcome === 'corrected' &&
            rec.questionVersion === preview.questionVersion &&
            rec.evidenceVersion === preview.evidenceVersion &&
            (!rec.eventId || !receipt.eventId || rec.eventId === receipt.eventId) &&
            (!rec.requestId || rec.requestId === id)
          const rec = nextNode.decisionRecord
          if (matches(rec) && (rec.note ?? nextNode.answer) === note &&
              (next.revision === normReceipt.revision || rec.requestId === id ||
               (receipt.eventId && rec.eventId === receipt.eventId))) return true
          return Array.isArray(next.decisionHistory) && next.decisionHistory.some(h =>
            h.nodeId === node.id && matches(h) && h.note === note &&
            ((receipt.eventId && h.eventId === receipt.eventId) || h.requestId === id))
        },
      }
      await readFromService()
      toast('已提交原节点纠正，仅重算受影响下游分支')
    })
  }

  function expireChange(p,key) {
    requests.delete(key)
    staleChanges.add(changeScope(p))
    stalePanel=true
    protectPanel()
    throw Error('当前计划或变更卡已过期。已保留未提交的输入，请刷新后重新核对。')
  }

  async function handleDecideChange(decision, suggestionId) {
    const p = currentPlan()
    const review=changeSession?.review
    if (!p || !online || !canDecide || busy || pendingRead || stalePanel ||
        !review?.binding || changeSession.plan!==p || review.id!==suggestionId ||
        !['accept','reject'].includes(decision) || staleChanges.has(changeScope(p))) return
    const {noteKey}=changeSession
    const view=getVS(p.id)
    const note = view.replyDrafts[noteKey] ?? ''
    const submittedEdit=view.editIds?.[noteKey]
    const request = decisionRequest(p, {
      planId: p.id,
      binding:review.binding,
      suggestionId,
      decision,
      note,
    })
    const key = JSON.stringify([p.id, p.revision, suggestionId, request.command])
    const id = requestId(key)

    const decide=async()=>{
      // A prerequisite answer can replace the card without replacing the
      // proposal. Never transfer consent to the new card, even in two tabs.
      const fresh=(await service.list()).filter(x=>x.id===p.id)
      if (changeSession?.review!==review || currentPlan()!==p || !dlg.open ||
          view.editIds?.[noteKey]!==submittedEdit || stalePanel) return
      if (fresh.length!==1 || toTimeline(fresh[0]).changeReview?.binding!==review.binding)
        return expireChange(p,key)
      let result
      try {
        result=await service.decide(p.id,request,{requestId:id,revision:p.revision})
      } catch (error) {
        if (/STALE|CONFLICT|VERSION|REVIEW_REQUIRED|NOT_FOUND|FORBIDDEN/.test(error.code || error.message))
          return expireChange(p,key)
        throw error
      }
      const receipt =
        result?.eventId && result.view
          ? {
              requestId: id,
              planId: result.view.id,
              revision: result.view.revision,
            }
          : result
      if (
        receipt?.requestId !== id ||
        receipt.planId !== p.id ||
        !Number.isSafeInteger(receipt.revision) ||
        receipt.revision <= p.revision
      )
        throw Error('变更回执无效，已保留你的意见，请刷新核对')
      pendingRead = {
        key,
        id: p.id,
        clearDraftKey: noteKey,
        submittedText: note,
        submittedEdit,
        matches: (next) =>
          next.revision >= receipt.revision &&
          next.proposal?.id !== suggestionId &&
          review.rows.every(row=>{
            const node=next.nodes.find(n=>n.id===row.nodeId)
            if (!node) return false
            const accept=request.command.approve
            if (row.instruction!=null && row.original!=null &&
                node.instruction!==(accept?row.instruction:row.original)) return false
            return !row.strategy || node.policy===(accept?row.strategy.policy:row.policy)
          }) &&
          !next.cards.some(
            (c) =>
              c.id === request.command.cardId &&
              c.version === request.command.version,
          ),
      }
      closeDrawer(false)
      await readFromService()
      toast(decision==='accept'?'已确认整组变更':'已拒绝变更，保留原要求')
    }
    await runAction('正在核对并提交变更决定…', async () => {
      // Serialize opposite clicks across same-origin tabs. The service
      // still validates the original card and revision on every request.
      if (!navigator.locks) return decide()
      const lockName=UI_STORAGE_KEY+'.change.'+JSON.stringify([p.id,review.card.id,review.card.version])
      await navigator.locks.request(lockName,{ifAvailable:true},lock=>lock?decide():expireChange(p,key))
    })
  }

  async function handleProposeNode(nodeId, instruction, reason) {
    const p = currentPlan()
    if (!p || !online || !canPropose || busy || pendingRead || stalePanel ||
        p.changeReview || staleChanges.has(changeScope(p))) return
    const propKey = JSON.stringify(['propose', nodeId])
    const submittedProposal = {key:propKey,values:{instruction,reason},edits:{...getVS(p.id).editIds}}
    const request = buildProposeRequest(p, nodeId, instruction, reason)
    const key = JSON.stringify(['propose', p.id, p.revision, nodeId, instruction, reason])
    const id = requestId(key)
    await runAction('正在提交节点微调提案…', async () => {
      let receipt
      try {
        receipt=await service.propose(p.id,request,{requestId:id,revision:p.revision})
      } catch (error) {
        if (/STALE|CONFLICT|VERSION|REVIEW_REQUIRED|NOT_FOUND|FORBIDDEN/.test(error.code || error.message))
          return expireChange(p,key)
        throw error
      }
      if (
        receipt?.requestId !== id ||
        receipt.planId !== p.id ||
        !Number.isSafeInteger(receipt.revision) ||
        typeof receipt.eventId!=='string' || !receipt.eventId.trim() ||
        receipt.revision <= p.revision
      )
        throw Error('提案回执无效，已保留你的修改内容，请刷新核对')
      pendingRead = {
        key,
        id: p.id,
        submittedProposal,
        matches: (next) => next.revision >= receipt.revision && next.changeReview?.id===receipt.eventId &&
          next.changeReview.reason===request.command.reason &&
          next.changeReview.rows.some(row=>row.nodeId===nodeId && row.instruction===request.command.changes[0].instruction),
      }
      retainEditReceipt(receipt,nodeId,Object.fromEntries(proposalFields.map(f=>[f,submittedProposal.edits[proposalEdit(propKey,f)]])))
      closeDrawer(false)
      await readFromService()
      toast('提案已提交，需你确认后才会应用')
    })
  }

  // ==================== Main Render & Geometry Binding ====================
  function render(preserveScroll = false) {
    if (disposed) return
    applyTheme()
    cleanupTimeline()
    cleanupTimeline = () => {}

    // Capture focus/selection on inline textareas so background draft updates never wipe typing
    const activeEl = root.activeElement
    const activeId =
      activeEl && (['createInput','refineInput','projectGoal','talkInput','strategyAnswer'].includes(activeEl.id))
        ? activeEl.id
        : null
    const selStart = activeId ? activeEl.selectionStart : null
    const selEnd = activeId ? activeEl.selectionEnd : null

    const prevY = preserveScroll && initialLoaded ? window.scrollY || 0 : null

    let bodyHtml = ''
    const dockRoute=portfolioRoute()
    const portfolio = ['home','group'].includes(dockRoute.page)
    if (portfolio) bodyHtml = renderHome(dockRoute.groupId) + (plans.length || drafts.length ? renderDock() : '')
    else if (ui.route.page === 'create') bodyHtml = renderCreateSpace()
    else bodyHtml = renderPlanDetail()

    const previousSurface=appEl.querySelector('[data-a2ui]')
    const previousChat=appEl.querySelector('[data-chat]')
    const previousExecution=appEl.querySelector('[data-execution]')
    if (previousChat) chatPanel=previousChat
    const focusInSurface=previousSurface?.contains(activeEl)||previousChat?.contains(activeEl)
    appEl.innerHTML = renderTopbar() + bodyHtml
    if (draftDeletionUndo) appEl.insertAdjacentHTML('beforeend', draftUndoHtml())
    const slot=appEl.querySelector('[data-a2ui]')
    if(slot && previousSurface && slot.dataset.plan && slot.dataset.plan===previousSurface.dataset.plan && slot.dataset.draft===previousSurface.dataset.draft && slot.dataset.revision===previousSurface.dataset.revision)slot.replaceWith(previousSurface)
    if(chatPanel) appEl.querySelector('[data-chat]')?.replaceWith(chatPanel)
    const execution=appEl.querySelector('[data-execution]')
    if (execution) {
      const raw=originals.get(currentPlan())
      const target=previousExecution || execution
      if (previousExecution) execution.replaceWith(previousExecution)
      if (target.plan!==raw) {
        target.plan=raw
        cleanupExecution=mountExecution(target,raw)
      }
    } else if (cleanupExecution) {
      cleanupExecution()
      cleanupExecution=null
    }
    if(focusInSurface && activeEl?.isConnected)activeEl.focus({preventScroll:true})
    updateSurface()
    attachCode(appEl.querySelector('[data-code]'),service)
    const chat=appEl.querySelector('[data-chat]')
    if (chat) {
      attachChat(chat,{
        ...service,
        previewRoute:async()=>{
          const preview=await service.previewRoute()
          const route=preview.resolved?.find(r=>r.purpose==='chat')
          if (!route || route.error) {
            if (chat.isConnected && !dlg.open) openDrawer({kind:'settings',initial:'ai'})
            throw Error('对话已保留，尚未发送。请先配置对话模型。')
          }
          return preview
        },
        chat:body=>service.chat(body),
      },appEl.querySelector('#talkInput'))
    }
    syncRefineControls()

    const cp = currentPlan()
    const cd = currentDraft()
    const isHome = ui.route.page === 'home'
    const isPlan = ui.route.page === 'plan' && !!cp
    const isDraftView = ui.route.page === 'create' && !!cd

    const getUserScrolledX = () =>
      isHome
        ? ui.homeUI.userScrolledX
        : isPlan
          ? getVS(cp.id).userScrolledX
          : false

    const getSavedScrollX = () =>
      isHome ? ui.homeUI.scrollX || 0 : isPlan ? getVS(cp.id).scrollX || 0 : 0

    const savedScrollY = ui.route.page==='group' ? portfolioView(ui.route.groupId).scrollY || 0 : isHome
      ? ui.homeUI.scrollY || 0
      : isPlan
        ? getVS(cp.id).scrollY || 0
        : 0

    const scrollTargetY = prevY !== null ? prevY : savedScrollY
    const board=appEl.querySelector('.pf-board')
    if (board) {
      const view=portfolioView(dockRoute.groupId)
      board.scrollLeft=view.scrollX || 0
      board.onscroll=()=>{ view.scrollX=board.scrollLeft }
    }
    window.scrollTo(0, scrollTargetY)

    cleanupTimeline = bindTimelineGeometry(appEl, {
      isDraft: isDraftView,
      nodes: isPlan ? cp.nodes : isDraftView ? cd.nodes : null,
      userScrolledX: getUserScrolledX(),
      scrollX: getSavedScrollX(),
      getUserScrolledX,
      getSavedScrollX,
      onUserScrollX: (x) => {
        if (isHome) {
          ui.homeUI.userScrolledX = true
          ui.homeUI.scrollX = x
        } else if (isPlan) {
          const vs = getVS(cp.id)
          vs.userScrolledX = true
          vs.scrollX = x
        }
      },
      onCommitScrollX: () => saveUI(),
    })

    if (activeId) {
      const nextInput = appEl.querySelector('#' + activeId)
      if (nextInput) {
        nextInput.focus({ preventScroll: true })
        if (selStart != null && selEnd != null) {
          try {
            nextInput.setSelectionRange(selStart, selEnd)
          } catch {}
        }
      }
    }

  }

  // ==================== Event Delegation (Structured data-* Attributes, Colon-Safe) ====================
  function setOpenStrategy(id, restoreFocus = false) {
    const previous = openStrategyId
    openStrategyId = id
    if (switcherOpen) {
      switcherOpen = false
      render(true)
    }
    // The wide and narrow controls share an ID. Restore the visible opener
    // and suppress its focus tooltip until the user leaves it.
    for (const button of $$('[data-a="toggleStrat"]')) {
      const strategy = button.closest('.strategy')
      const open = button.dataset.stratId === id
      strategy.classList.toggle('open', open)
      button.setAttribute('aria-expanded', String(open))
      if (open) strategy.classList.remove('off')
      if (!id && button.dataset.stratId === previous && button.getClientRects().length) {
        strategy.classList.add('off')
        if (restoreFocus) button.focus({ preventScroll: true })
      }
    }
  }

  function handleAction(action, targetEl) {
    const ds = targetEl?.dataset ?? {}
    if (stalePanel && !['refresh','closeDrawer','drawerBack','closePreview'].includes(action))
      return toast('请刷新计划后重新核对')

    switch (action) {
      case 'example': {
        const input=appEl.querySelector('#createInput')
        if (!input || input.disabled) return
        input.value=targetEl.textContent
        input.dispatchEvent(new Event('input',{bubbles:true}))
        return input.focus()
      }
      case 'dock': return showDock('talk')
      case 'dockNew': return showDock('new')
      case 'hideDock': return showDock(null)
      case 'answerQuestion':
      case 'acceptStrategy':
      case 'skipQuestion': return handleSubmitGoal(action)
      case 'adjustStrategy':
        editGoal(ui.route.contextKey)
        saveUI()
        render(true)
        return appEl.querySelector('#createInput')?.focus()
      case 'toggleGroup':
      case 'expandGroup': {
        const size=expanded.get(ds.groupId) ?? preferences().expand
        expanded.set(ds.groupId,action==='expandGroup' || !size ? 'all':0)
        return render(true)
      }
      case 'openGroup': return navigateTo('group',ds.groupId)
      case 'backLevel': {
        const parent=ui.route.page==='plan' && parentOf(currentPlan(),projects)
        return parent ? navigateTo('group',parent.id) : navigateTo('home')
      }
      case 'managePlan':
      case 'quickCard': {
        const plan=plans.find(p=>p.id===ds.planId)
        if (!plan || busy || dlg.open) return
        quickPlanId=plan.id
        if (action==='managePlan') return openDrawer({kind:'manage',planId:plan.id,revision:plan.revision})
        return openDrawer(ds.cardKind==='change' ? {kind:'changes'} : {kind:'card',cardKind:ds.cardKind,cardId:ds.cardId})
      }
      case 'lifecycle': {
        const top=drawerStack.at(-1)
        if (top?.kind==='manage') return openDrawer({...top,operation:ds.operation})
        return
      }
      case 'confirmLifecycle': return confirmLifecycle()
      case 'manageDraft': {
        const d=drafts.find(x=>x.id===ds.draftId)
        if (!d || busy || dlg.open || !service?.draftLifecycle) return
        return openDrawer({kind:'draftManage',draftId:d.id,revision:d.revision})
      }
      case 'deleteDraftDirect': {
        const id=ds.draftId || ui.route.draftId
        const d=drafts.find(x=>x.id===id)
        if (!d || busy || !online || pendingRead || !service?.draftLifecycle) return
        return openDrawer({kind:'draftDelete',draftId:d.id,revision:d.revision})
      }
      case 'draftAskDelete': {
        const top=drawerStack.at(-1)
        const d=drafts.find(x=>x.id===ds.draftId)
        if (!d || !top || top.kind!=='draftManage') return
        return openDrawer({kind:'draftDelete',draftId:d.id,revision:d.revision}, true)
      }
      case 'draftContinue': {
        const id=ds.draftId
        closeDrawer(false)
        return navigateTo('create', id, { contextKey: 'draft:' + id })
      }
      case 'confirmDeleteDraft': return confirmDeleteDraft(ds.draftId)
      case 'undoDeleteDraft': return undoDeleteDraft()
      case 'selectUnsent': {
        const text=targetEl.closest('.unsent-field')?.querySelector('textarea[readonly]')
        text?.focus()
        text?.select()
        return
      }
      case 'prepareBranch': {
        const p = currentPlan()
        const node = p?.nodes.find(n=>n.id===ds.nodeId)
        if (!node || !branchActions(p,node).includes(ds.operation) || busy || pendingRead || !online) return
        openDrawer({kind:'branch',planId:p.id,nodeId:node.id,action:ds.operation,correctionId:node.handoff?.id})
        if (!needsInstruction(ds.operation)) return previewBranch()
        dlg.querySelector('#branchInstruction')?.focus()
        return
      }
      case 'previewBranch':
        return previewBranch()
      case 'resumeComparison':
        return resumeComparison()
      case 'restoreBranchInput': {
        const field=dlg.querySelector('#branchInstruction')
        if (!field || !branchSession || branchSession.invalid || busy || pendingRead) return
        if (field.value) return toast('当前已有输入，请先复制需要保留的内容或手动合并')
        field.value=targetEl.closest('details').querySelector('textarea').value
        field.dispatchEvent(new Event('input',{bubbles:true}))
        field.focus()
        return
      }
      case 'confirmBranch':
        return commitBranch()
      case 'approveExecution':
      case 'cancelExecution': {
        const cmd = executionCommand(action === 'approveExecution')
        if (!cmd) return
        return submitCardAction(activeDrawerCtx.plan,activeDrawerCtx.review,cmd)
      }
      case 'saveLimit':
        return saveDefaultLimit()
      case 'pickDemo': {
        const demo = demos.find(d => d.id === ds.demoId)
        if (!demo || busy || pendingRead || !online) return
        const previous = ui.route.contextKey
        const key = newBlankSlotKey()
        const slot = getUnsent(key)
        slot.text = demo.goal
        slot.demoId = demo.id
        slot.returnSlot = previous
        slot.limitInput = peekUnsent(previous).limitInput
        return navigateTo('create', null, { contextKey: key })
      }
      case 'leaveDemo': {
        const key = ui.route.contextKey
        const demo = peekUnsent(key)
        if (!demo.demoId || busy) return
        delete ui.unsentCreate[key]
        return navigateTo('create', null, { contextKey: demo.returnSlot || newBlankSlotKey() })
      }
      case 'toggleSwitcher':
        switcherOpen = !switcherOpen
        openStrategyId = null
        return render(true)
      case 'toggleStrat': {
        const sid = ds.stratId || ''
        return setOpenStrategy(openStrategyId === sid ? null : sid)
      }
      case 'copyResult':
        return navigator.clipboard.writeText(previewed.text).then(() => toast('已复制全文'), () => toast('复制失败，请用「存为文件」'))
      case 'saveResult':
        return saveText(previewed.name, previewed.text)
      case 'saveArt': {
        const node = currentPlan()?.nodes.find(n => n.id === ds.nodeId)
        const art = node?.artifacts[Number(ds.idx)]
        return art && saveText(resultName(node, art), art.text)
      }
      case 'toggleRaw': {
        previewed.raw = !previewed.raw
        const body = previewDlg.querySelector('#previewBodyText')
        body.classList.toggle('raw', previewed.raw)
        if (previewed.raw) body.textContent = previewed.text
        else body.innerHTML = renderMarkdown(previewed.text)
        targetEl.textContent = previewed.raw ? '看排版' : '看原文'
        targetEl.setAttribute('aria-pressed', String(previewed.raw))
        return
      }
      case 'setMode': {
        const key = ui.route.contextKey
        const slot = getUnsent(key)
        if (Boolean(slot.project) === (ds.mode === 'long')) return
        editGoal(key)
        if (ds.mode === 'long') slot.project = { id: crypto.randomUUID(), goal: '', round: 1 }
        else delete slot.project
        saveUI()
        render(true)
        return appEl.querySelector(slot.project ? '#projectGoal' : '#createInput')?.focus()
      }
      case 'pickFolder':
        return pickFolder()
      case 'rereadFolder':
        return addFolder(ds.folder)
      case 'nextRound':
        return startNextRound(plans.find(p => p.id === ds.planId))
      case 'openRound': {
        const project = projects.find(p => p.id === ds.projectId)
        return navigateTo('plan', ds.planId || latestRound(project)?.planId)
      }
      case 'goHome':
        return navigateTo('home')
      case 'goNew':
        return navigateTo('create', null, { freshBlank: true })
      case 'resumeUnsent':
        return navigateTo('create', null, {
          contextKey: ds.ctxKey || newBlankSlotKey(),
        })
      case 'clearUnsent': {
        const ctxKey = ui.route.contextKey
        if (ctxKey) {
          editGoal(ctxKey)
          const cur = ui.unsentCreate[ctxKey]
          releaseFiles(cur?.materials)
          if (cur?.meta) {
            cur.text = ''
            cur.materials = []
            cur.materialsEdited = true
            if (cur.materialReview === 'legacy') delete cur.materialReview
          } else {
            delete ui.unsentCreate[ctxKey]
          }
          setScopeError('create:' + ctxKey, '')
          saveUI()
          render(true)
          toast('已清空当前编辑内容')
        }
        return
      }
      case 'reviewMaterials':
      case 'resetReplanPrefill': {
        const ctxKey = ui.route.contextKey
        const cur = ctxKey ? ui.unsentCreate[ctxKey] : null
        const def = cur?.meta?.defaultPrefill
        if (cur && def && cur.materialReview !== 'source') {
          editGoal(ctxKey)
          if (action === 'resetReplanPrefill') cur.text = def.text
          delete cur.materialReview
          cur.materialSchema = 2
          cur.materials = (def.materials ?? []).map((m) => ({ ...m }))
          cur.materialsEdited = false
          setScopeError('create:' + ctxKey, '')
          saveUI()
          render(true)
          toast(action === 'reviewMaterials' ? '已恢复来源清单，请重新选择附件' : '已恢复默认重拟预填内容')
        }
        return
      }
      case 'openPlan':
        return navigateTo('plan', ds.planId)
      case 'openDraft':
        return navigateTo('create', ds.draftId, {
          contextKey: 'draft:' + ds.draftId,
        })
      case 'createBack': {
        const ctxKey = ui.route.contextKey
        if (!currentDraft() && ctxKey) pruneEmptyUnsent(ctxKey)
        saveUI()
        const ret = ui.route.returnTo || { page: 'home', planId: null }
        if (ret.page==='group') return navigateTo('group',ret.groupId)
        if (ret.page === 'plan' && ret.planId && plans.some((p) => p.id === ret.planId))
          return navigateTo('plan', ret.planId)
        return navigateTo('home')
      }
      case 'refresh':
        return refresh()
      case 'homeView':
        captureScroll()
        portfolioView(portfolioRoute().groupId).view = ds.view || 'gantt'
        saveUI()
        return render(true)
      case 'homeFilter':
        captureScroll()
        ui.homeUI.filter = ds.filter || 'all'
        saveUI()
        return render(true)
      case 'homeZoom':
        captureScroll()
        const view=portfolioView(portfolioRoute().groupId)
        view.zoom = !view.zoom
        saveUI()
        return render(true)
      case 'planView': {
        const p = currentPlan()
        if (!p) return
        captureScroll()
        getVS(p.id).view = ds.view || 'chart'
        saveUI()
        return render(true)
      }
      case 'planZoom': {
        const p = currentPlan()
        if (!p) return
        captureScroll()
        getVS(p.id).zoom = !getVS(p.id).zoom
        saveUI()
        return render(true)
      }
      case 'setTheme':
        ui.theme = ds.theme || 'auto'
        saveUI()
        render(true)
        if (dlg.open) openDrawer({ kind: 'settings' }, true)
        return
      case 'quickTheme': {
        const isDark = appShell.dataset.theme === 'dark'
        ui.theme = isDark ? 'light' : 'dark'
        setAppearance(appShell,ui.theme)
        saveUI()
        return render(true)
      }
      case 'discardDraftFiles':
      case 'rmDraftMat': {
        const draft=currentDraft()
        if (!draft || busy || pendingRead) return
        const editor=getVS(draft.id)
        if (action==='discardDraftFiles') {
          releaseFiles(editor.materialEdit?.items)
          delete editor.materialEdit
        } else {
          const edit=draftFiles(draft)
          const index=Number(ds.matIndex)
          if (!Number.isInteger(index) || !edit.items[index]) return
          releaseFiles(edit.items.splice(index,1))
        }
        markEdit(editor,'materialEdit')
        saveUI()
        return render(true)
      }
      case 'rmCreateMat': {
        const ctxKey = ui.route.contextKey
        if (!ctxKey) return
        const unsent = getUnsent(ctxKey)
        const index = Number(ds.matIndex)
        if (!Number.isInteger(index) || !unsent.materials[index]) return
        editGoal(ctxKey)
        releaseFiles(unsent.materials.splice(index, 1))
        if (!unsent.materials.length && unsent.materialReview === 'legacy') {
          delete unsent.materialReview
          unsent.materialSchema = 2
        }
        unsent.materialsEdited = true
        pruneEmptyUnsent(ctxKey)
        saveUI()
        return render(true)
      }
      case 'submitGoal':
        return handleSubmitGoal()
      case 'reviseDraft':
        return handleReviseDraft()
      case 'retryDraftValidation':
        return handleRetryValidation()
      case 'clarifyDraft': {
        const d = currentDraft()
        const ch = d?.validation?.choices?.[Number(ds.idx)]
        if (ch) return handleReviseDraft(ch)
        return
      }
      case 'reviewRefine':
        return appEl.querySelector(ds.target!=='refineInput' && draftLimitChanged(currentDraft()) ? '#draftLimit' : '#refineInput')?.focus()
      case 'discardRefine': {
        const draft = currentDraft()
        if (!draft || busy || planningInFlight || pendingRead) return
        getVS(draft.id).refineDraft = ''
        releaseFiles(getVS(draft.id).materialEdit?.items)
        delete getVS(draft.id).materialEdit
        delete getVS(draft.id).editedLimit
        saveUI()
        render(true)
        return
      }
      case 'confirmDraft':
        return handleConfirmDraft()
      case 'replanCurrent': {
        const p = currentPlan()
        if (p) startReplanFrom(p)
        return
      }
      case 'node': {
        const p = currentPlan()
        const nodeId = ds.nodeId
        const node = p?.nodes.find(n => n.id === nodeId)
        if (!node) return
        getVS(p.id).selectedNodeId = nodeId
        saveUI()
        // Selecting an existing row should not recreate the scroll container
        // or focus a new date. Keep the exact opener available for Escape.
        for (const row of appEl.querySelectorAll('.board [data-a="node"]'))
          row.classList.toggle('selected', row.dataset.nodeId === nodeId)
        const marker = appEl.querySelector('#selectedNode')
        if (!marker) return openDrawer({kind:'node',nodeId})
        marker.hidden = false
        const link = marker.querySelector('button')
        link.dataset.nodeId = nodeId
        link.textContent = node.title
        return openDrawer({ kind: 'node', nodeId })
      }
      case 'draftNode':
        return openDrawer({ kind: 'draftNode', nodeId: ds.nodeId })
      case 'openCard':
        return openDrawer({
          kind: 'card',
          cardKind: ds.cardKind,
          cardId: ds.cardId,
        })
      case 'openDrawer':
        return openDrawer({ kind: ds.drawer })
      case 'drawerBack':
        return drawerBack()
      case 'closeDrawer':
        return closeDrawer()
      case 'closePreview':
        return closePreview()
      case 'previewManifest':
        return openManifestPreview(Number(ds.idx ?? ds.fileIdx))
      case 'previewNodeArt':
        return openNodeArtifactPreview(ds.nodeId, Number(ds.idx))
      case 'pickCorrectionChoice': {
        const val = ds.choiceValue
        const ta = dlg.querySelector('#correctionNoteInput')
        const p = currentPlan()
        if (ta && val != null) {
          ta.value = val
          if (p && ta.dataset?.draftKey) {
            getVS(p.id).replyDrafts[ta.dataset.draftKey] = val
            markEdit(getVS(p.id),ta.dataset.draftKey)
            saveUI()
          }
          const btn = dlg.querySelector('#submitCorrectionBtn')
          if (btn) btn.disabled = !online || busy || pendingRead || staleCorrections.has(correctionPreview?.scope) || !val.trim()
        }
        return
      }
      case 'pickChoice': {
        if (!activeDrawerCtx) return
        const val = ds.choiceValue
        if (val == null) return
        activeDrawerCtx.chosenOption = val
        dlg.querySelectorAll('.choice').forEach((btn) => {
          btn.setAttribute('aria-pressed', String(btn === targetEl))
        })
        const replyEl = dlg.querySelector('#decisionReply')
        if (replyEl && replyEl.value) {
          replyEl.value = ''
          const p = currentPlan()
          if (p && replyEl.dataset?.draftKey) {
            delete getVS(p.id).replyDrafts[replyEl.dataset.draftKey]
            saveUI()
          }
        }
        updateCardDrawerControls()
        return
      }
      case 'submitDecision': {
        if (!activeDrawerCtx) return
        const { plan, review, chosenOption } = activeDrawerCtx
        const replyVal = dlg.querySelector('#decisionReply')?.value.trim() || ''
        const note = chosenOption || (review.decision?.allowFreeReply ? replyVal : '')
        if (!note) return
        const command = {
          type: 'decide',
          cardId: review.card.id,
          version: review.card.version,
          approve: true,
          note,
        }
        const extraMeta = review.submitMeta ? { ...review.submitMeta } : {}
        const draftKey = JSON.stringify(['dec', plan.id, review.card.id, review.card.version])
        // Do NOT delete replyDrafts before server confirms read-back!
        return submitCardAction(plan, review, command, extraMeta, draftKey)
      }
      case 'submitMaterial': {
        if (!activeDrawerCtx) return
        const { plan, review } = activeDrawerCtx
        const ta = dlg.querySelector('#materialInput')
        const note = ta?.value.trim() || ''
        if (!note) return
        const draftKey = JSON.stringify(['mat', plan.id, review.node.id, review.node.version])
        // Do NOT delete replyDrafts before server confirms read-back!
        return submitCardAction(
          plan,
          review,
          {
            type: 'done',
            nodeId: review.node.id,
            version: review.node.version,
            note,
          },
          {},
          draftKey,
        )
      }
      case 'submitSignoff': {
        if (!activeDrawerCtx) return
        const { plan, review, seen } = activeDrawerCtx
        if (!review.complete || seen.size !== review.files.length) return
        const previewed = review.card.manifest.filter((item) => seen.has(item))
        return submitCardAction(plan, review, {
          type: 'decide',
          cardId: review.card.id,
          version: review.card.version,
          approve: true,
          previewed,
        })
      }
      case 'submitReject': {
        if (!activeDrawerCtx) return
        const { plan, review, selectedRejectTargets } = activeDrawerCtx
        const note = dlg.querySelector('#rejectNoteInput')?.value.trim() || ''
        const targets = [...selectedRejectTargets]
        if (!note || !targets.length) return
        const extraMeta =
          review.card.kind === 'decision' && review.submitMeta
            ? { ...review.submitMeta }
            : {}
        const rejectKey = JSON.stringify(['rej', plan.id, review.card.id, review.card.version])
        return submitCardAction(
          plan,
          review,
          {
            type: 'decide',
            cardId: review.card.id,
            version: review.card.version,
            approve: false,
            note,
            targets,
          },
          extraMeta,
          rejectKey,
        )
      }
      case 'submitRecoveryApprove': {
        if (!activeDrawerCtx) return
        const { plan, review, checkedRuns } = activeDrawerCtx
        if (
          !review.runIds.length ||
          !review.runIds.every((id) => checkedRuns.has(id))
        )
          return
        const extraMeta = {
          confirmedStopped: true,
          oldRunId: review.card.recovery.oldRunId,
          stoppedRunIds: [...review.runIds],
          ...(review.evidenceDigest
            ? { evidenceDigest: review.evidenceDigest }
            : {}),
        }
        return submitCardAction(
          plan,
          review,
          {
            type: 'decide',
            cardId: review.card.id,
            version: review.card.version,
            approve: true,
          },
          extraMeta,
        )
      }
      case 'askCancelPlan': {
        if (!activeDrawerCtx) return
        const zone = dlg.querySelector('#cancelPlanZone')
        if (!zone) return
        dlg.querySelectorAll('.rec-check').forEach((c) => {
          c.disabled = true
        })
        const approveBtn = dlg.querySelector('#approveRecoveryBtn')
        if (approveBtn) approveBtn.disabled = true
        zone.innerHTML = `<div class="hint danger" style="margin-bottom:8px">
            取消将终止整个计划，不再推进其他阶段，也不会停止外部已发出的调用。
          </div>
          <div class="actions">
            <button type="button" class="btn danger" data-a="confirmCancelPlan">确认取消整个计划</button>
            <button type="button" class="btn" data-a="closeDrawer">放弃</button>
          </div>`
        return
      }
      case 'confirmCancelPlan': {
        if (!activeDrawerCtx) return
        const { plan, review } = activeDrawerCtx
        return submitCardAction(plan, review, {
          type: 'decide',
          cardId: review.card.id,
          version: review.card.version,
          approve: false,
        })
      }
      case 'decideChange':
        return handleDecideChange(ds.decision, ds.suggestionId)
      default:
        return
    }
  }

  root.addEventListener('click', (e) => {
    const stratBtn = e.target.closest('[data-a="toggleStrat"]')
    if (stratBtn) {
      e.stopPropagation()
      handleAction('toggleStrat', stratBtn)
      return
    }
    if (e.target.closest('.strategy .tip')) {
      e.stopPropagation()
      return
    }
    const el = e.target.closest('[data-a]')
    if (el && !el.disabled) {
      if (switcherOpen && !e.target.closest('#switcherWrap')) switcherOpen = false
      handleAction(el.dataset.a, el)
      return
    }
    if (switcherOpen && !e.target.closest('#switcherWrap')) {
      switcherOpen = false
      render(true)
      return
    }
    if (openStrategyId && !e.target.closest('.strategy')) {
      setOpenStrategy(null)
      return
    }
    if (e.target === dlg && e.clientX < dlg.getBoundingClientRect().left) {
      closeDrawer()
    }
  })

  // Dropping a file must never replace the page with it.
  root.addEventListener('dragover', (e) => e.preventDefault())
  root.addEventListener('drop', (e) => {
    e.preventDefault()
    if (ui.route.page !== 'create' || peekUnsent(ui.route.contextKey).demoId) return
    const items = [...(e.dataTransfer?.items ?? [])]
    if (items.some(i => i.webkitGetAsEntry?.()?.isDirectory)) return toast('文件夹请用「添加文件夹」选择')
    pickFiles({ files: e.dataTransfer?.files, dataset: {} })
  })

  root.addEventListener('change', (e) => {
    const el = e.target
    if (el.id==='pfFilter') {ui.homeUI.filter=el.value;saveUI();return render(true)}
    if (el.id==='comparisonStopped') {
      dlg.querySelector('[data-a=resumeComparison]').disabled =
        !comparisonSession || !el.checked || busy || !online || !!pendingRead || stalePanel
      return
    }
    if (el.matches('#localFileInput,#draftFileInput,input[data-reselect]')) return pickFiles(el)
    if (el.classList?.contains('rec-check') && activeDrawerCtx) {
      const rid = el.dataset.runId
      if (el.checked) activeDrawerCtx.checkedRuns.add(rid)
      else activeDrawerCtx.checkedRuns.delete(rid)
      updateCardDrawerControls()
      return
    }
    if (el.classList?.contains('reject-target') && activeDrawerCtx) {
      if (el.checked) activeDrawerCtx.selectedRejectTargets.add(el.value)
      else activeDrawerCtx.selectedRejectTargets.delete(el.value)
      updateCardDrawerControls()
    }
  })

  root.addEventListener('input', (e) => {
    const el = e.target
    if (el.id==='talkInput') {talkText=el.value;return}
    if (el.id==='strategyAnswer') {getUnsent(ui.route.contextKey).answer=el.value;saveUI();return}
    if (el.dataset?.extend) return updateCardDrawerControls()
    if (el.id === 'branchInstruction' && branchSession && !branchSession.invalid) {
      branchSession.preview = null
      dlg.querySelector('#branchPreview').textContent = ''
    }
    if (el.id === 'createLimit') {
      const key = ui.route.contextKey
      getUnsent(key).limitInput = el.value
      editGoal(key)
      saveUI()
      return
    }
    if (el.id === 'draftLimit' && currentDraft()) {
      const vs = getVS(currentDraft().id)
      vs.editedLimit = el.value
      markEdit(vs,'editedLimit')
      syncRefineControls()
      saveUI()
      return
    }
    if (el.id === 'projectGoal') {
      const slot = getUnsent(ui.route.contextKey)
      if (!slot.project) return
      editGoal(ui.route.contextKey)
      slot.project.goal = el.value
      saveUI()
      appEl.querySelector('#submitGoalBtn').disabled = goalBlocked(slot)
      return
    }
    if (el.id === 'createInput') {
      const ctxKey = ui.route.contextKey || newBlankSlotKey()
      ui.route.contextKey = ctxKey
      const unsent = getUnsent(ctxKey)
      editGoal(ctxKey)
      unsent.text = el.value
      const clear = appEl.querySelector('[data-a="clearUnsent"]')
      if (clear) clear.hidden = !el.value && !unsent.materials.length
      if (!el.value.trim() && !unsent.materials.length && !unsent.meta && !unsent.project)
        pruneEmptyUnsent(ctxKey)
      saveUI()
      const btn = appEl.querySelector('#submitGoalBtn')
      if (btn)
        btn.disabled = goalBlocked(unsent, el.value)
      return
    }
    if (el.id === 'refineInput') {
      const cd = currentDraft()
      if (cd) {
        // Persist unsent edits WITHOUT bumping draftEpochs so an in-flight server revision
        // can still advance the client to the latest server version without STALE_DRAFT deadlock!
        getVS(cd.id).refineDraft = el.value
        markEdit(getVS(cd.id),'refineDraft')
        syncRefineControls()
        saveUI()
      }
      return
    }
    if (el.dataset?.proposeNode && proposalFields.includes(el.dataset.proposeField)) {
      const p = currentPlan()
      if (p) {
        const propKey = JSON.stringify(['propose', el.dataset.proposeNode])
        const view=getVS(p.id)
        const field=el.dataset.proposeField
        const proposal=view.proposeDrafts[propKey] ??= {}
        proposal[field]=el.value
        markEdit(view,proposalEdit(propKey,field))
        saveUI()
        refreshUnsentPanel()
      }
      return
    }
    if (el.dataset?.draftKey) {
      const p = currentPlan()
      if (p) {
        getVS(p.id).replyDrafts[el.dataset.draftKey] = el.value
        markEdit(getVS(p.id),el.dataset.draftKey)
        saveUI()
      }
      if (el.id === 'decisionReply' && el.value.trim() && activeDrawerCtx) {
        activeDrawerCtx.chosenOption = null
        dlg.querySelectorAll('.choice').forEach((btn) => {
          btn.setAttribute('aria-pressed', 'false')
        })
      }
      if (el.id === 'correctionNoteInput') {
        const btn = dlg.querySelector('#submitCorrectionBtn')
        if (btn) btn.disabled = !online || busy || pendingRead || staleCorrections.has(correctionPreview?.scope) || !el.value.trim()
      }
      updateCardDrawerControls()
      return
    }
    if (el.id === 'rejectNoteInput') {
      updateCardDrawerControls()
    }
  })

  root.addEventListener('submit', (e) => {
    e.preventDefault()
    const form = e.target
    const act = form.dataset?.f
    if (!act) return
    if (act === 'proposeNode') {
      const nodeId = form.dataset.nodeId
      const instruction = form.elements.instruction?.value || ''
      const reason = form.elements.reason?.value || ''
      if (nodeId) handleProposeNode(nodeId, instruction, reason)
      return
    }
    if (act === 'correctDecision' && form === dlg.querySelector('[data-f=correctDecision]')) {
      const nodeId = form.dataset.nodeId
      const note = form.elements.note?.value || ''
      if (nodeId) handleCorrectDecision(nodeId, note)
    }
  })

  dlg.addEventListener('cancel', (e) => {
    e.preventDefault()
    if (!busy) drawerBack()
  })

  previewDlg.addEventListener('cancel', (e) => {
    e.preventDefault()
    closePreview()
  })

  const onKeydown = (e) => {
    if (appEl.inert) return
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') {
      if (previewDlg.open) {
        e.preventDefault()
        closePreview()
        return
      }
      if (dlg.open) {
        e.preventDefault()
        if (!busy) drawerBack()
        return
      }
      if (dockTab) return showDock(null)
      if (switcherOpen) {
        switcherOpen = false
        render(true)
        return
      }
      if (openStrategyId) {
        setOpenStrategy(null, true)
        return
      }
      $$('.strategy:is(:hover, :focus-within)').forEach((s) => s.classList.add('off'))
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      if (online && canPlan && !busy && !pendingRead) {
        e.preventDefault()
        navigateTo('create', null, { freshBlank: true })
      }
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      const active = root.activeElement
      if (active?.id === 'createInput') {
        e.preventDefault()
        handleSubmitGoal()
        return
      }
      if (active?.id === 'refineInput') {
        e.preventDefault()
        handleReviseDraft()
        return
      }
    }
    const target = e.composedPath?.()[0] ?? e.target
    if (
      (e.key === 'Enter' || e.key === ' ') &&
      target?.matches?.('[role="button"][data-a]')
    ) {
      e.preventDefault()
      handleAction(target.dataset.a, target)
    }
  }

  window.addEventListener('keydown', onKeydown)
  root.addEventListener('focusout', (e) => {
    if (e.target.matches('[data-a="toggleStrat"]')) e.target.closest('.strategy')?.classList.remove('off')
  })

  // Synchronized hover across Gantt left column & timeline tracks
  root.addEventListener('pointerover', (e) => {
    const pRow = e.target.closest('[data-row-plan]')
    if (pRow) {
      $$(`[data-row-plan="${CSS.escape(pRow.dataset.rowPlan)}"]`).forEach((n) =>
        n.classList.add('row-hover'),
      )
    }
    const nRow = e.target.closest('[data-i]')
    if (nRow) {
      $$(`[data-i="${CSS.escape(nRow.dataset.i)}"]`).forEach((n) =>
        n.classList.add('hover'),
      )
    }
  })
  root.addEventListener('pointerout', (e) => {
    if (e.target.closest('[data-row-plan]'))
      $$('.row-hover').forEach((n) => n.classList.remove('row-hover'))
    if (e.target.closest('[data-i]'))
      $$('.hover').forEach((n) => n.classList.remove('hover'))
  })
  root.addEventListener('pointermove', (e) => {
    if (!dlg.open && !e.target.closest('.strategy')) {
      $$('.strategy.off').forEach((s) => s.classList.remove('off'))
    }
  })

  const onWindowScroll = () => {
    clearTimeout(scrollSaveTimer)
    scrollSaveTimer = setTimeout(() => {
      captureScroll()
      saveUI()
    }, 150)
  }
  const onWindowResize = () => {
    cancelAnimationFrame(resizeRaf)
    resizeRaf = requestAnimationFrame(() => {
      // Geometry updates are handled by ResizeObserver; fallback sync if needed.
      if (!disposed) {
        const tw = appEl.querySelector('.timewrap')
        if (tw) tw.dispatchEvent(new Event('resize'))
      }
    })
  }
  const mediaDark =
    typeof matchMedia === 'function'
      ? matchMedia('(prefers-color-scheme: dark)')
      : null
  const onThemeChange = () => {
    if (!disposed) applyTheme()
  }

  const onBeforeUnload = () => {
    captureScroll()
    saveUI()
  }

  window.addEventListener('scroll', onWindowScroll, { passive: true })
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('pagehide', onBeforeUnload)
  window.addEventListener('storage', onStorage)
  window.addEventListener('beforeunload', onBeforeUnload)
  mediaDark?.addEventListener?.('change', onThemeChange)

  // Re-apply persisted scroll & timeline geometry once Shadow DOM stylesheets finish loading on real reload.
  let pendingStyles = 0
  for (const link of root.querySelectorAll('link[rel="stylesheet"]')) {
    pendingStyles++
    const doneStyle = () => {
      pendingStyles = Math.max(0, pendingStyles - 1)
      if (!disposed && initialLoaded && pendingStyles === 0) {
        render(false)
      }
    }
    link.addEventListener('load', doneStyle, { once: true })
    link.addEventListener('error', doneStyle, { once: true })
  }

  render(false)
  const ready = refresh({ initial: true })
  const progressTimer = canBranch ? setInterval(pollProgress, 2500) : null
  const liveTimer = setInterval(tickLive, 1000)

  return {
    ready,
    refresh,
    getState() {
      return {
        initialLoaded,
        online,
        busy,
        pendingRead: Boolean(pendingRead),
        route: structuredClone(ui.route),
        homeUI: structuredClone(ui.homeUI),
        plans: plans.map((p) => ({
          id: p.id,
          revision: p.revision,
          stage: p.stage,
          readOnly: p.readOnly,
          isolated: p.isolated,
          isWaiting: p.isWaiting,
        })),
        drafts: drafts.map((d) => ({
          id: d.id,
          revision: d.revision,
          canConfirm: d.canConfirm,
          status: d.validation.status,
        })),
        viewState: structuredClone(ui.viewState),
        unsentCreate: structuredClone(ui.unsentCreate),
        source,
      }
    },
    destroy() {
      disposed = true
      localFiles.clear()
      clearInterval(progressTimer)
      clearInterval(liveTimer)
      cleanupTimeline()
      cleanupExecution?.()
      if (typeof cleanupPreferences==='function') cleanupPreferences()
      clearTimeout(toastTimer)
      clearTimeout(draftUndoTimer)
      clearTimeout(scrollSaveTimer)
      cancelAnimationFrame(resizeRaf)
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('scroll', onWindowScroll)
      window.removeEventListener('resize', onWindowResize)
      window.removeEventListener('pagehide', onBeforeUnload)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('beforeunload', onBeforeUnload)
      mediaDark?.removeEventListener?.('change', onThemeChange)
      root.replaceChildren()
    },
  }
}

// Strict-CSP auto-mount ONLY for standalone packages/desktop/index.html
// (<div id="hive" data-hive-auto-mount="true">). Formal host web/index.html + client.js
// omits data-hive-auto-mount and mounts explicitly after /api/info bootstrap.
if (typeof document !== 'undefined') {
  const autoHost = document.querySelector('#hive[data-hive-auto-mount="true"]')
  if (autoHost && !window.__hiveDesktop) {
    window.__hiveDesktop = mountDesktop(autoHost, window.hiveService)
  }
}
