import { esc, icon, parseTime } from './timeline/timeline.js'

const examples = ['把会议记录整理成行动清单', '为下个月的读书会准备邀请函', '根据项目现状制定改进计划']
export const exampleButtons = () => `<div class="pf-examples">${examples.map(text=>
  `<button data-a="example">${esc(text)}</button>`).join('')}</div>`

const terminal = p => ['completed','signed'].includes(p.stage)
const active = p => !p.readOnly && !terminal(p) && !['stopped','cancelled'].includes(p.stage)
const filters = {
  all:['全部计划', p=>!p.archived], waiting:['待我处理', p=>!p.archived && p.isWaiting],
  active:['进行中',p=>!p.archived && !p.isDraft && active(p)], done:['已完成',p=>!p.archived && terminal(p)],
  draft:['待确认草稿',p=>p.isDraft], archive:['已归档 / 只读',p=>p.archived || p.readOnly && !p.isolated], isolated:['已隔离',p=>p.isolated],
}

// Treat dates as local calendar days (not multiples of 24 elapsed hours across DST).
function day(ms){
  const d = new Date(ms)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000
}
const dateLabel = d => new Date(d*86400000).toISOString().slice(0,10)
const shortDate = d => dateLabel(d).slice(5).replace('-', '/')
function dates(p){
  if (p.children) return p.range
  const starts = [p,...p.nodes].map(n=>parseTime(n.startAt ?? n.startedAt)).filter(Number.isFinite)
  const ends = [p,...p.nodes].map(n=>parseTime(n.endAt ?? n.endedAt)).filter(Number.isFinite)
  const start = day(Math.min(...starts)), end = day(Math.max(...ends))
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) return {start,end}
  if (Number.isFinite(start)) return {start,end:start,open:true}
}

export function parentOf(p, projects){
  const project = projects.find(item=>item.rounds?.some(r=>r.planId===p.id))
  if (!p.parentId && !project) return null
  return {id:p.parentId || project.id, name:p.parentTitle || project?.name || '长计划', goal:project?.goal}
}

function groupRows(items, projects){
  const rows = [], groups = new Map()
  for (const item of items) {
    const parent = parentOf(item,projects)
    if (!parent) { rows.push(item); continue }
    if (!groups.has(parent.id)) {
      const group = {...parent,children:[]}
      rows.push(group)
      groups.set(parent.id,group)
    }
    groups.get(parent.id).children.push(item)
  }
  for (const group of groups.values()) {
    // A long plan has no synthetic revision or equal-weight progress. Report finished steps.
    const ranges = group.children.map(dates).filter(Boolean)
    if (ranges.length) group.range = {start:Math.min(...ranges.map(r=>r.start)),end:Math.max(...ranges.map(r=>r.end)),open:ranges.some(r=>r.open)}
    const total = group.children.length
    const done = group.children.filter(terminal).length
    group.note = `${total} 个短计划 · ${done} 个已完成`
  }
  return rows
}

function note(p){
  if (p.children) return p.note
  if (p.isDraft) return '待确认草稿'
  if (p.isolated) return '已隔离 · '+p.isolationReason
  if (p.archived) return '已归档'
  if (terminal(p)) return p.stage==='signed' ? '已签收' : '已完成'
  const running = p.nodes.filter(n=>n.status==='running')
  if (!p.isWaiting && running.length) return (running.length>1 ? `${running.length} 项并行 · ` : '正在进行 · ')+running.map(n=>n.title).join('、')
  return p.summary || p.progress || p.goal || '尚未安排'
}

const actionLabels = {decision:'拍板',signoff:'验收',material:'补材料',recovery:'核对中断',budget:'核对额度',failure:'查看失败',change:'核对变更'}
function actions(p, folded=false){
  if (!p.isWaiting || p.readOnly || p.archived) return ''
  const cards = [...p.cards,...(p.todos??[]).map(t=>({kind:'material',nodeId:t.nodeId,id:t.nodeId}))]
  if (p.changeReview && !cards.some(c=>c.kind==='change')) cards.push({kind:'change'})
  const buttons = cards.filter(c=>Object.hasOwn(actionLabels,c.kind)).map(card=>{
    const node = p.nodes.find(n=>n.id===card.nodeId)
    const title = (folded ? p.name+' · ' : '') + actionLabels[card.kind]+'：'+(node?.title || p.name)
    return `<button data-a="quickCard" data-plan-id="${esc(p.id)}" data-card-kind="${card.kind}" data-card-id="${esc(card.id??'')}" title="${esc(title)}">${esc(title)}</button>`
  }).join('')
  return buttons || `<button data-a="openPlan" data-plan-id="${esc(p.id)}">${esc(p.name)} · ${p.stage==='redraft'?'重新规划':'查看待办'}</button>`
}

export function renderPortfolio({plans,drafts,projects,home,groupId,expand,overrides,now,manage}){
  const all = [...plans,...drafts.map(p=>({...p,isDraft:true}))]
  const filter = Object.hasOwn(filters,home.filter) ? home.filter : 'all'
  const rows = groupRows(groupId ? all : all.filter(filters[filter][1]),projects)
  const selected = groupId && rows.find(g=>g.children && g.id===groupId)
  const displayed = selected ? selected.children : rows
  const today = day(now)
  const ranges = displayed.map(p=>dates(p)).filter(Boolean)
  const min = Math.min(today-2,...ranges.map(r=>r.start)), max = Math.max(today+2,...ranges.map(r=>r.end))
  const columns = home.zoom ? 16 : 12
  const step = Math.max(1,Math.ceil((max-min+1)/columns))
  const count = columns*step
  const first = Math.floor(min-(count-(max-min+1))/2)
  const percent = d => (d-first)*100/count
  const axis = Array.from({length:columns},(_,i)=>{
    const d=first+i*step
    const current = d<=today && d+step>today
    const weekday = '日一二三四五六'[new Date(d*86400000).getUTCDay()]
    return `<span class="${current?'pf-today':''}" title="${dateLabel(d)} – ${dateLabel(d+step-1)}"><b>${shortDate(d)}</b>${current && step===1?'今天':step===1?'周'+weekday:'至 '+shortDate(d+step-1)}</span>`
  }).join('')
  const list = home.view==='list'
  function row(p,child=false){
    const id = esc(p.id)
    const group = !!p.children
    const range = dates(p)
    const date = range ? `${dateLabel(range.start)}${range.open?' 起 · 结束待定':' – '+dateLabel(range.end)}` : '排期待定'
    const pct = p.progressStats?.total ? p.progressStats.pct : null
    const progress = group || pct===null ? '' : `<span class="pf-pct" title="已完成 ${p.progressStats.done} / ${p.progressStats.total} 个步骤">${pct}%</span>`
    const n = note(p)
    const size = overrides.get(p.id) ?? expand
    const limit = size==='all' ? Infinity : size
    const children = group ? [...p.children].sort((a,b)=>Number(!!b.isWaiting)-Number(!!a.isWaiting) || (parseTime(b.updatedAt)||dates(b)?.start||0)-(parseTime(a.updatedAt)||dates(a)?.start||0)) : []
    const pending = group ? children.slice(limit).map(c=>actions(c,true)).join('') : actions(p)
    const toggle = group ? `<button class="pf-toggle" data-a="toggleGroup" data-group-id="${id}" aria-label="${limit?'收起':'展开'}${esc(p.name)}" aria-expanded="${!!limit}">${icon('down',15)}</button>` : ''
    const more = group && limit && children.length>limit ? `<button data-a="expandGroup" data-group-id="${id}" class="pf-more">另 ${children.length-limit} 项</button>` : ''
    const title = group ? `data-a="openGroup" data-group-id="${id}"` : p.isDraft ? `data-a="openDraft" data-draft-id="${id}"` : `data-a="openPlan" data-plan-id="${id}"`
    const track = !range || list ? `<small>${date}</small>` : `<span class="pf-bar${range.open?' pf-open':''}" style="left:${percent(range.start)}%;width:${(range.end-range.start+1)*100/count}%">${pct===null?'':`<i style="width:${pct}%"></i>`}</span>`
    return `<div class="pf-row${child?' pf-child':''}${group?' pf-parent':''}">
      <div class="pf-label">${toggle}<button class="pf-title" ${title} title="${esc(p.name+' · '+n)}"><span>${esc(p.name)}</span><small>${esc(n)}</small></button>${more}${progress}
      ${manage && !group && !p.isDraft ? `<button class="pf-manage" data-a="managePlan" data-plan-id="${id}" aria-label="管理${esc(p.name)}" title="归档或删除">···</button>`:''}</div>
      <div class="pf-lane" title="${esc(p.name+' · '+date)}"><div class="pf-track">${track}</div>${pending?`<div class="pf-todos">${pending}</div>`:''}</div>
    </div>${children.slice(0,limit).map(c=>row(c,true)).join('')}`
  }
  const filtersHtml = Object.entries(filters).map(([key,[label,test]])=>{
    const matches=all.filter(test).length
    return matches || key==='all' || filter===key ? `<option value="${key}" ${key===filter?'selected':''}>${label} · ${matches}</option>` : ''
  }).join('')
  const pending = plans.filter(p=>!p.archived && p.isWaiting).length
  return `<main class="pf-page">
    <div class="pf-heading"><h1>${esc(selected?.name || '全部计划')}</h1>
      ${selected ? '' : `<small>${pending?`${pending} 个计划待处理`:'暂无待处理事项'}</small>`}
      <div class="pf-tools">${selected?'':`<select id="pfFilter" aria-label="筛选计划">${filtersHtml}</select>`}
        <button data-a="homeView" data-view="${list?'gantt':'list'}">${list?'甘特总览':'计划列表'}</button>
        ${list?'':`<button data-a="homeZoom" title="${home.zoom?'适应窗口':'放大日期轴'}">${icon(home.zoom?'minus':'zoom',16)}</button>`}
      </div>
    </div>
    ${selected ? longSummary(selected) : ''}
    <div class="pf-board" style="--ticks:${columns};--today:${percent(today+.5)}%">
      <div class="pf-matrix${home.zoom&&!list?' pf-zoom':''}${list?' pf-list':''}">
        <div class="pf-row pf-head"><div class="pf-label">${selected?'短计划':'计划'}<small>步骤进度</small></div><div class="pf-axis">${list?'时间与待办':axis}</div></div>
        ${displayed.map(p=>row(p)).join('') || '<p class="pf-blank">当前筛选下没有计划。</p>'}
      </div>
    </div>
    ${!list && ranges.some(r=>r.open)?'<p class="pf-caption">虚线条只标记已知开始日期，结束时间未定。</p>':''}
  </main>`
}

function longSummary(group){
  const stages = group.children.find(p=>p.stages?.length)?.stages
  const goals = [...new Set(group.children.map(c=>c.goal).filter(Boolean))]
  const results = group.children.flatMap(p=>p.nodes.flatMap(n=>n.artifacts?.map(a=>({p,path:a.path}))??[]))
  return `<section class="pf-overview"><p>${esc(group.goal || goals.join('；') || group.name)}</p>
    <p>${esc(group.note)}${group.children.some(c=>c.isWaiting)?' · 部分工作待处理，交付时间需结合决定重新核对。':''}</p>
    ${stages ? stageList(stages) : '<small>未提供短计划之间的依赖关系。</small>'}
    ${results.length ? `<div class="pf-results">成果 ${results.map(({p,path})=>`<button class="link" data-a="openPlan" data-plan-id="${esc(p.id)}">${esc(path || p.name)}</button>`).join('')}</div>`:''}
  </section>`
}

function stageList(stages){
  return `<ol>${stages.map(stage=>`<li>${esc(stage.title)} <small>${stage.depends?.length?'依赖：'+esc(stage.depends.map(i=>stages[i-1]?.title ?? i).join('、')):'无前置阶段'}</small></li>`).join('')}</ol>`
}

export function strategyPanel(strategy,plans,answer){
  if (!strategy) return ''
  const {kind,question,reason,stages,stageNumber,assumptions,targetId,impact,planText,research} = strategy
  const target = plans.find(p=>p.id===targetId || p.parentId===targetId)
  const label = {ask:'还需要确认',short:'短计划',long:'分阶段推进',merge:'并入已有计划'}[kind]
  return `<section class="pf-proposal"><h2>${esc(label)}</h2><p>${esc(reason || '')}</p>
    ${kind==='ask' ? `<label for="strategyAnswer">${esc(question)}</label><textarea class="box-input" rows="2" maxlength="2000" id="strategyAnswer">${esc(answer || '')}</textarea>
      <div class="actions"><button class="btn" data-a="skipQuestion">先出草案</button><button class="btn primary" data-a="answerQuestion">提交回答</button></div>` : `
    ${targetId?`<p>合并到：${esc(strategy.targetTitle || (target?.id===targetId ? target.name : target?.parentTitle || targetId))}</p>`:''}
    ${stageNumber?`<p>本次只规划第 ${esc(stageNumber)} 阶段，其他阶段保留为后续方向。</p>`:''}
    ${stages?.length ? stageList(stages) : ''}
    ${impact?`<p>影响：${esc(impact)}</p>`:''}
    ${assumptions?.length ? `<p>假设与未决事项：${esc(assumptions.join('；'))}</p>`:''}
    ${research?.web===false?'<small>本次未联网检索。</small>':''}
    <details><summary>查看完整规划依据与任务说明</summary><p>${esc(planText)}</p></details>
    <small>确认后仅生成步骤草稿，不批准执行或外发。</small>
    <div class="actions"><button class="btn" data-a="adjustStrategy">调整目标</button><button class="btn primary" data-a="acceptStrategy">确认方案，生成草稿</button></div>`}
  </section>`
}
