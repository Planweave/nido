// The parts that tell the user where a plan is and what the AI is doing now.
import { esc, icon } from './timeline/timeline.js'
import { renderMarkdown } from './markdown.js'

const steps = ['说目标', 'AI 拆解', '你来核对', 'AI 执行', '你来签收']

/** `current` counts from 0. Pass steps.length when the plan is finished. */
export function renderSteps(current) {
  return `<ol class="flow" aria-label="计划进行到哪一步">${steps
    .map(
      (name, i) =>
        `<li class="${i < current ? 'done' : i === current ? 'now' : ''}" ${i === current ? 'aria-current="step"' : ''}>
          <i>${i < current ? icon('check', 12) : i + 1}</i><span>${name}</span></li>`,
    )
    .join('')}</ol>`
}

export function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
}

export const formatTokens = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : n.toLocaleString('en-US')) + ' token'

function label(row, titles) {
  const step = titles.get(row.nodeId)
  if (row.kind === 'plan') return '理解目标，拆解步骤'
  if (row.kind === 'repair') return '检查拆解结果，补上缺漏'
  if (row.kind === 'compare') return step ? `比较方案「${step}」` : '比较候选方案'
  if (row.kind === 'review') return step ? `检查成果「${step}」` : '检查成果'
  return step ? `执行「${step}」` : '执行步骤'
}

function history(rows, titles) {
  if (!rows.length) return ''
  return `<details><summary>已完成 ${rows.length} 次 AI 工作</summary><ul class="live-log">${rows
    .toReversed()
    .map(
      (row) => `<li>${icon(row.failed ? 'failed' : 'done', 14)}<span>${esc(label(row, titles))}${row.failed ? ' · 没有成功' : ''}</span>
        <small>${duration(new Date(row.endedAt) - new Date(row.startedAt))}${row.tokens ? ' · ' + formatTokens(row.tokens) : ''}</small></li>`,
    )
    .join('')}</ul></details>`
}

/** `waiting` is the start time of a request which has no AI call yet. */
export function renderActivity(rows, { titles = new Map(), waiting = null, now = Date.now() } = {}) {
  const running = rows.filter((r) => !r.endedAt)
  const past = rows.filter((r) => r.endedAt)
  const cards = running.map((row) => {
    const notes = row.notes.slice(-3)
    return `<div class="live-now"><i class="live-dot"></i><div class="grow">
      <b>AI 正在${esc(label(row, titles))}</b>
      ${notes.length ? `<div class="live-notes">${notes.map((n) => `<div>${renderMarkdown(n)}</div>`).join('')}</div>` : '<small>AI 正在思考，有了思路摘要会显示在这里。</small>'}
    </div><time>${duration(now - new Date(row.startedAt))}</time></div>`
  })
  if (!running.length && waiting)
    cards.push(`<div class="live-now"><i class="live-dot"></i><div class="grow"><b>${past.length ? '正在整理结果' : '正在连接 AI'}</b></div>
      <time>${duration(now - waiting)}</time></div>`)
  return cards.join('') + history(past, titles)
}

/** Result files are stored under generated names, so show the step that made them. */
export function resultName(node, art) {
  const name = art.path ?? art.name
  return /^n\d+-v\d+-[0-9a-f]{8,}/.test(name) ? node?.title || '成果' : name
}

export function projectGoal(project, text) {
  return `长期目标：${project.goal.trim()}\n现在是第 ${project.round} 轮，只规划这一轮。\n这一轮要做：${text}`
}
