// Read-only analysis of a service.list() plan. Keep navigation state local to its host.
const mounts = new WeakMap()
const views = { flame: '火焰图', lanes: '时间泳道', tiles: '工作量', graph: '依赖路径', rows: '明细' }
const symbols = { 已完成: '✓', 进行中: '◐', 未开始: '◌', 待决定: '◆', 待签收: '◇', 已暂停: 'Ⅱ', 失败: '!', 已停止: '■' }
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const unique = values => [...new Set(values.filter(Boolean))]
const duration = minutes => minutes == null ? '未估时' : minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)} 时${minutes % 60 ? ` ${minutes % 60} 分` : ''}`
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
const clock = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const mark = status => `<i aria-hidden="true">${symbols[status] || '·'}</i>`
const control = (op, label, attrs = '') => `<button type="button" data-ex="${op}" ${attrs}>${escape(label)}</button>`
const pressed = on => `aria-pressed="${!!on}"`

function statusOf(n) {
  if (n.branchStopped) return '已停止'
  if (n.status === 'paused') return '已暂停'
  if (n.needsReview || n.phase === 'unresolved') return '待核对'
  if (n.phase === 'waiting_external') return '等待外部'
  if (n.phase === 'submitted') return '待核验'
  if (n.phase === 'needs_rework') return '待返工'
  if (n.phase === 'waiting_human' || n.phase === 'waiting_user' || n.status === 'waiting') {
    return n.kind === 'decision' ? '待决定' : n.kind === 'signoff' ? '待签收' : '待处理'
  }
  return ({ running: '进行中', done: '已完成', failed: '失败', planned: '未开始', ready: '待执行', pending: '未开始' })[n.status || n.phase] || '状态未知'
}

function actions(plan) {
  const scopes = new Map((plan.scopes || []).map(s => [s.id, s.title]))
  const items = (plan.nodes || []).map((n, index) => {
    const output = n.current && n.outputs?.find(o => o.runId === n.current && o.version === n.version)
    const executions = (n.executions || []).filter(e => e.version === n.version)
    const models = unique(executions.map(e => e.call?.model))
    const tool = n.toolId || ({ 'ai.compose': 'AI 撰写', 'verify.review': '结果核验', 'human.signoff': '本人签收' })[n.capability] || n.capability
    const start = timestamp(n.startedAt)
    const end = timestamp(n.endedAt)
    const period = start != null && end != null && end >= start ? `${clock.format(start)} – ${clock.format(end)}`
      : start != null ? `开始于 ${clock.format(start)}` : end != null ? `结束于 ${clock.format(end)}` : ''
    const minutes = Number.isSafeInteger(n.minutes) && n.minutes > 0 ? n.minutes : null
    return {
      n, index, id: n.id, title: n.title || n.id, status: statusOf(n), minutes,
      group: scopes.get(n.scopeId) || n.scopeId || '未分组', period, start, end: end != null && end < start ? null : end,
      tools: unique([tool, ...models]).join(' · '),
      result: [output?.summary, ...(output?.artifacts || []).map(a => a.path), n.answer].filter(Boolean).join('\n'),
      prev: [], next: [],
    }
  })
  const byId = new Map(items.map(item => [item.id, item]))
  for (const item of items) {
    item.prev = unique(item.n.dependsOn || []).map(id => byId.get(id)).filter(Boolean)
    for (const parent of item.prev) parent.next.push(item)
    const waiting = (item.n.blockedBy ?? item.prev.filter(p => p.status !== '已完成').map(p => p.id))
      .map(id => `「${byId.get(id)?.title || id}」`)
    const n = item.n
    item.reason = n.blocker || n.waiting?.reason || (n.phase === 'failed' && n.feedback) ||
      (waiting.length && `等待${waiting.join('、')}完成。`) || (item.status === '待决定' && n.decision?.prompt) || n.why
  }
  return items
}

function actionButton(item, selected, body, style = '') {
  const tip = [item.title, item.group, item.status, item.period, item.minutes && `预计 ${duration(item.minutes)}`].filter(Boolean).join(' · ')
  return `<button type="button" data-ex="select" data-i="${item.index}" ${pressed(item === selected)} aria-label="${escape(tip)}" title="${escape(tip)}" style="${style}">${body}</button>`
}
const label = item => `${mark(item.status)}<span>${escape(item.title)}</span>`
const unplotted = (items, selected, note) => items.length ? `<div class="ex-other"><strong>${note} · ${items.length}</strong>${items.map(item => actionButton(item, selected, label(item))).join('')}</div>` : ''

// Both charts use the same measure. Scope height × action width in the mosaic,
// or scope width × action share in the flame graph, equals the action's share.
function effort(items, selected, state, allMinutes) {
  const flame = state.mode === 'flame'
  const groups = new Map()
  let total = 0
  let least = Infinity
  for (const item of items) {
    if (!item.minutes) continue
    const key = item.n.scopeId
    if (!groups.has(key)) groups.set(key, { name: item.group, minutes: 0, items: [] })
    const group = groups.get(key)
    group.items.push(item)
    group.minutes += item.minutes
    total += item.minutes
    least = Math.min(least, item.minutes)
  }
  const extra = unplotted(items.filter(i => !i.minutes), selected, '未估时，未计入图中')
  if (!total) return extra
  const focus = flame && state.scope != null && groups.get(state.scope)
  const dense = flame && items.length > 12
  const heading = focus ? `${control('allScopes', '全部工作')} › ${escape(focus.name)}` : '全部工作'
  const width = flame ? Math.max(420, Math.min(12000, Math.ceil((dense ? 18 : 50) * total / least))) : 560
  let height = flame ? 300 : 340
  const bands = [...groups.values()].map(group => {
    const share = group.minutes / total
    const title = `${group.name} · ${duration(group.minutes)}`
    const scope = flame && groups.size > 1 && !focus
      ? control('scope', title, `data-i="${group.items[0].index}" title="放大 ${escape(title)}"`)
      : `<span title="${escape(title)}">${escape(title)}</span>`
    // Keep a single busy scope readable by splitting its mosaic into proportional rows.
    const count = flame ? group.items.length : 6
    const rows = []
    for (let offset = 0; offset < group.items.length; offset += count) {
      const row = group.items.slice(offset, offset + count)
      const subtotal = row.reduce((sum, item) => sum + item.minutes, 0)
      if (!flame) height = Math.min(4200, Math.max(height, 64 * total / subtotal))
      const leaves = row.map(i => actionButton(i, selected,
        `${label(i)}${dense ? '' : `<small>${duration(i.minutes)}</small>`}`, `width:${100 * i.minutes / subtotal}%`)).join('')
      rows.push(`<div style="height:${100 * subtotal / group.minutes}%">${leaves}</div>`)
    }
    return `<div class="ex-band" style="${flame ? 'width' : 'height'}:${share * 100}%"><div class="ex-leaves">${rows.join('')}</div><div class="ex-group">${scope}</div></div>`
  }).join('')
  return `<div class="ex-summary"><b>${heading}</b><span>已估时合计 ${duration(total)}${focus ? ` · 占 ${Math.round(100 * total / allMinutes)}%` : ''}</span></div>
    <div class="ex-effort ${flame ? 'ex-flame' : 'ex-tiles'} ${dense ? 'ex-dense' : ''}" style="min-width:${width}px;zoom:${state.zoom}">
      <div class="ex-bands" style="height:${height}px">${bands}</div>${flame ? `<div class="ex-base">${focus ? control('allScopes', '返回全部工作') : '全部工作'}　${duration(total)}</div>` : ''}
    </div>${extra}`
}

function lanes(items, selected, state) {
  const timed = items.filter(i => i.period)
  const extra = unplotted(items.filter(i => !i.period), selected, '暂无时间记录')
  if (!timed.length) return extra
  const points = timed.flatMap(i => [i.start, i.end]).filter(t => t != null)
  const min = Math.min(...points)
  const range = Math.max(...points) - min
  const steps = range > 0 ? 4 : 0
  const ticks = Array.from({ length: steps + 1 }, (_, i) => `<small>${clock.format(min + range * i / (steps || 1))}</small>`).join('')
  const rows = timed.map(item => {
    const left = ((item.start ?? item.end) - min) / (range || 1) * 100
    const width = item.start != null && item.end != null && range ? (item.end - item.start) / range * 100 : 0
    const bar = `<span class="ex-bar" style="left:${left}%;width:${width}%"></span>`
    return actionButton(item, selected, `<span class="ex-lane-title">${label(item)}</span><span class="ex-track">${bar}</span>`)
  }).join('')
  return `<div class="ex-lanes" style="min-width:${930 * state.zoom}px"><div class="ex-axis"><b>动作</b><div>${ticks}</div></div>${rows}</div>${extra}`
}

// Dependency levels come from edges, never from array order or timestamps.
function graph(items, selected, state) {
  const visible = new Set(items)
  const pending = new Map(items.map(i => [i, i.prev.filter(p => visible.has(p)).length]))
  const queue = items.filter(i => !pending.get(i))
  const positions = new Map()
  const heights = []
  for (const item of queue) {
    const col = Math.max(0, ...item.prev.map(p => (positions.get(p)?.col ?? -1) + 1))
    const row = heights[col] || 0
    heights[col] = row + 1
    positions.set(item, { col, x: 16 + col * 208, y: 12 + row * 64 })
    for (const child of item.next) {
      if (!visible.has(child)) continue
      pending.set(child, pending.get(child) - 1)
      if (!pending.get(child)) queue.push(child)
    }
  }
  const width = heights.length * 208
  const height = Math.max(0, ...heights) * 64 + 12
  const edges = []
  const buttons = queue.map(item => {
    const { x, y, col } = positions.get(item)
    for (const p of item.prev) {
      const from = positions.get(p)
      if (!from) continue
      const a = from.x + 176, b = from.y + 25, end = y + 25
      const route = col - from.col === 1 ? `C${a + 20} ${b},${x - 20} ${end},${x} ${end}`
        : `h9 V${y - 7} H${x - 10} V${end} H${x}`
      const active = p === selected || item === selected
      edges.push(`<path class="${active ? 'ex-active' : ''}" d="M${a} ${b} ${route} m-5 -4 l5 4 -5 4"/>`)
    }
    return actionButton(item, selected, `${mark(item.status)}<span>${escape(item.title)}<small>${escape(item.group)} · ${item.status}</small></span>`, `left:${x}px;top:${y}px`)
  }).join('')
  return `<div class="ex-graph" style="width:${width}px;height:${height}px;zoom:${state.zoom}"><svg aria-hidden="true" width="${width}" height="${height}">${edges.join('')}</svg>${buttons}</div>` +
    unplotted(items.filter(i => !positions.has(i)), selected, '依赖关系无法排序')
}

function records(items, selected) {
  return `<table><thead><tr>${['工作内容', '动作', '实际时间', '预计投入', '状态', '产出'].map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${items.map(i => `<tr><td>${escape(i.group)}</td><td>${actionButton(i, selected, escape(i.title))}</td><td>${i.period || '—'}</td><td>${duration(i.minutes)}</td><td>${mark(i.status)} ${i.status}</td><td>${escape(i.result || '—')}</td></tr>`).join('')}</tbody></table>`
}

function details(item, state) {
  const linkList = (name, list) => list.length ? `<section><h3>${name} <small>${list.length}</small></h3>${list.map(i =>
    `<button type="button" data-ex="jump" data-i="${i.index}">${label(i)}<small>${i.status}　›</small></button>`).join('')}</section>` : ''
  const fact = (key, value) => `<dt>${key}</dt><dd>${escape(value || '暂无记录')}</dd>`
  const icon = (op, glyph, name) => control(op, glyph, `aria-label="${name}" title="${name}"`)
  return `<div class="ex-panel-top"><strong>动作详情</strong>${icon('wide', state.wide ? '↙' : '↗', state.wide ? '恢复宽度' : '加宽详情')}${icon('close', '×', '关闭详情')}</div>
    <div class="ex-detail"><div class="ex-location">${state.history.length ? icon('back', '‹', '返回上个动作') : ''}<span>${escape(item.group)}</span><span>${mark(item.status)} ${item.status}</span></div>
    <h2>${escape(item.title)}</h2>${item.reason ? `<p>${escape(item.reason)}</p>` : ''}
    <dl>${item.period ? fact('实际时间', item.period) : ''}${fact('预计投入', duration(item.minutes))}${fact(item.start == null ? '计划工具' : '工具与模型', item.tools)}</dl>
    <section><h3>产出</h3><p>${escape(item.result || '暂无产出记录')}</p>${item.n.gate ? `<small>验收标准　${escape(item.n.gate)}</small>` : ''}</section>
    ${linkList('前置动作', item.prev)}${linkList('后续动作', item.next)}</div>`
}

const descriptions = {
  flame: '从下往上看工作范围与动作。宽度按预计投入分配，并行投入相加，不能用来推算交付时长。',
  tiles: '按工作范围分组。面积表示预计投入，并行投入相加，不能用来推算交付时长。',
  lanes: '同一时间轴显示实际起止，含等待时间。短线标记单个时间点或极短区间。',
  graph: '从左到右看前置与后续动作。点选动作，高亮直接依赖。',
  rows: '每行一个动作。点名称查看原因、产出和依赖。',
}

export function mountExecution(element, rawPlan) {
  const previous = mounts.get(element)
  previous?.cleanup?.()
  const state = previous && previous.state.id === rawPlan.id ? previous.state : {
    id: rawPlan.id, mode: 'flame', zoom: 1, query: '', filter: '全部', history: [], positions: {},
  }
  const jobs = actions(rawPlan)
  const byId = new Map(jobs.map(i => [i.id, i]))
  const statuses = unique(jobs.map(i => i.status))
  if (!byId.has(state.selected)) {
    state.open = state.wide = state.only = false
    state.selected = null
  }
  state.history = state.history.filter(id => byId.has(id))
  if (!statuses.includes(state.filter)) state.filter = '全部'
  const doc = element.ownerDocument
  const root = doc.createElement('section')
  root.className = 'nido-execution'
  element.replaceChildren(root)
  const events = new AbortController()
  const options = { signal: events.signal }
  let plot, panel, lastMode
  function remember() {
    if (plot && root.isConnected) state.positions[lastMode] = [plot.scrollLeft, plot.scrollTop]
    if (panel) state.panelTop = panel.scrollTop
  }
  function cleanup() {
    if (events.signal.aborted) return
    remember()
    events.abort()
    root.remove()
    mounts.set(element, { state })
  }
  mounts.set(element, { state, cleanup })
  if (!jobs.length) {
    root.textContent = '暂无可展示的动作。'
    return cleanup
  }
  root.innerHTML = `<div class="ex-main"><div class="ex-line"><strong>执行分析 · ${jobs.length} 个动作</strong><div class="ex-views"></div></div>
    <div class="ex-line"><div class="ex-filters"></div><div class="ex-tools"><input type="search" placeholder="搜索动作或工具" aria-label="搜索动作或工具"><div class="ex-controls"></div></div></div>
    <div class="ex-frame"><div class="ex-plot" role="region" tabindex="0"></div><div class="ex-foot"></div></div></div>`
  plot = root.querySelector('.ex-plot')
  const search = root.querySelector('input')
  search.value = state.query
  function saveCaret() {
    state.caret = [search.selectionStart, search.selectionEnd]
  }
  search.addEventListener('focus', saveCaret, options)
  search.addEventListener('select', saveCaret, options)
  search.addEventListener('blur', () => {
    if (root.isConnected) state.caret = null
  }, options)
  const matching = item => (state.filter === '全部' || item.status === state.filter) &&
    [item.title, item.group, item.tools, item.result].join(' ').toLowerCase().includes(state.query.trim().toLowerCase())

  function render(reveal = false, resetPanel = false) {
    if (lastMode) remember()
    const mode = lastMode = state.mode
    let items = jobs.filter(matching)
    const allMinutes = items.reduce((sum, i) => sum + (i.minutes || 0), 0)
    if (mode === 'flame' && state.scope != null) {
      const scoped = items.filter(i => i.n.scopeId === state.scope)
      if (scoped.some(i => i.minutes)) items = scoped
      else state.scope = null
    }
    let selected = byId.get(state.selected)
    if (!items.includes(selected)) {
      selected = undefined
      state.open = state.only = false
    }
    if (mode === 'graph' && state.only && selected) items = [selected, ...selected.prev, ...selected.next]
    root.querySelector('.ex-views').innerHTML = Object.entries(views).map(([key, title]) => control('view', title, `data-key="${key}" ${pressed(key === mode)}`)).join('')
    root.querySelector('.ex-filters').innerHTML = ['全部', ...statuses].map(s => control('filter', s, pressed(state.filter === s))).join('')
    root.querySelector('.ex-controls').innerHTML = (mode === 'graph' ? control('only', state.only ? '显示全部' : '聚焦路径', selected ? '' : 'disabled title="先选择动作"') : '') +
      (mode === 'rows' ? '' : `<div class="ex-zoom">${control('minus', '−', `aria-label="缩小" ${state.zoom <= 0.6 ? 'disabled' : ''}`)}${control('reset', `${Math.round(state.zoom * 100)}%`, 'title="恢复默认比例"')}${control('plus', '+', `aria-label="放大" ${state.zoom >= 2 ? 'disabled' : ''}`)}</div>`) +
      (selected && !state.open ? control('open', '动作详情') : '')
    plot.setAttribute('aria-label', views[mode])
    plot.innerHTML = items.length ? ({ flame: effort, tiles: effort, graph, lanes, rows: records })[mode](items, selected, state, allMinutes)
      : `<div class="ex-empty">没有符合条件的动作 ${control('clear', '清除筛选')}</div>`
    root.querySelector('.ex-foot').innerHTML = `<b>${items.length} / ${jobs.length} 个动作</b><span>${descriptions[mode]}</span><div>${unique(items.map(i => i.status)).map(s => `<span>${mark(s)} ${s}</span>`).join('')}</div>`
    root.classList.toggle('ex-wide', !!state.wide)
    if (state.open && selected) {
      if (!panel) {
        panel = doc.createElement('aside')
        panel.setAttribute('aria-label', '动作详情')
        root.append(panel)
      }
      panel.innerHTML = details(selected, state)
      panel.scrollTop = resetPanel ? 0 : state.panelTop || 0
    } else {
      panel?.remove()
      panel = null
    }
    plot.scrollTo(...(state.positions[mode] || [0, 0]))
    if (reveal) {
      const btn = plot.querySelector('[aria-pressed="true"]')
      if (!btn) return
      const rect = btn.getBoundingClientRect(), box = plot.getBoundingClientRect()
      if (rect.left < box.left || rect.right > box.right) plot.scrollLeft += rect.left - box.left + (rect.width - box.width) / 2
      if (rect.top < box.top + 40 || rect.bottom > box.bottom) plot.scrollTop += rect.top - box.top + (rect.height - box.height) / 2
    }
  }

  function clearFilters() {
    state.query = search.value = ''
    state.filter = '全部'
    state.scope = null
  }
  function close() {
    state.open = state.wide = false
    state.history = []
    render(true)
    plot.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
  }
  root.addEventListener('click', e => {
    const button = e.target.closest('button[data-ex]')
    if (!button) return
    const op = button.dataset.ex
    const job = jobs[button.dataset.i]
    switch (op) {
      case 'select': case 'jump': case 'back': {
        const next = op === 'back' ? byId.get(state.history.pop()) : job
        if (!next) return
        if (op !== 'back' && state.open && state.selected !== next.id) state.history.push(state.selected)
        if (op !== 'select') clearFilters()
        state.selected = next.id
        state.open = true
        break
      }
      case 'view': state.mode = button.dataset.key; state.zoom = 1; state.only = false; state.scope = null; break
      case 'scope': state.scope = job.n.scopeId; break
      case 'allScopes': state.scope = null; break
      case 'filter': state.filter = button.textContent; state.scope = null; state.only = false; break
      case 'only': state.only = !state.only; break
      case 'minus': case 'plus': state.zoom = (Math.round(state.zoom * 10) + (op === 'plus' ? 2 : -2)) / 10; break
      case 'reset': state.zoom = 1; break
      case 'clear': clearFilters(); break
      case 'open': state.open = true; break
      case 'wide': state.wide = !state.wide; break
      case 'close': return close()
    }
    render(true, ['select', 'jump', 'back', 'open'].includes(op))
    const target = ['jump', 'back', 'open'].includes(op) ? panel?.querySelector('[data-ex="close"]')
      : op === 'select' ? plot.querySelector('[aria-pressed="true"]')
      : [...root.querySelectorAll(`[data-ex="${op}"]`)].find(b => b.textContent === button.textContent) || root.querySelector(`[data-ex="${op}"]`)
    target?.focus({ preventScroll: true })
  }, options)
  search.addEventListener('input', () => {
    saveCaret()
    state.query = search.value
    state.scope = null
    state.only = false
    render()
  }, options)
  doc.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !root.isConnected || doc.querySelector('dialog[open]') || e.isComposing) return
    if (state.open) close()
    else if (state.scope) { state.scope = null; render(true) }
    else return
    e.preventDefault()
  }, options)
  render()
  if (state.caret) {
    const caret = state.caret
    search.focus({ preventScroll: true })
    search.setSelectionRange(...caret)
  }
  return cleanup
}
