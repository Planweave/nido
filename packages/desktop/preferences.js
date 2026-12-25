import { mountAI } from './ai-settings.js'

// Keep these device preferences separate from the service settings and unsent goals.
const key = 'nido.desktop.preferences.v1'
const options = {
  expand: [[0, '不展开'], [2, '最近 2 条'], ['all', '全部展开']],
  limit: [[0, '直接出草案'], [1, '1 轮'], [2, '2 轮'], [3, '3 轮']],
  amount: [['accent', '只强调关键动作'], ['bars', '也点亮进度条']],
  appearance: [['light', '浅色'], ['dark', '深色']],
  palette: [['malt', '麦芽黄'], ['tea', '新茶绿'], ['rain', '雨青灰'], ['lotus', '藕荷灰粉']],
}
const defaults = { expand: 2, limit: 2, palette: 'malt', amount: 'accent', appearance: 'light' }
let memoryOnly = false
let saved

export function preferences() {
  if (!saved) {
    saved = {}
    try {
      const stored = JSON.parse(localStorage.getItem(key))
      for (const [name, choices] of Object.entries(options)) {
        if (choices.some(([value]) => value === stored?.[name])) saved[name] = stored[name]
      }
    } catch { /* A missing or unreadable preference never blocks opening a plan. */ }
  }
  return { ...defaults, ...saved }
}

export function applyPreferences(shell, legacyTheme) {
  // Keep following the existing desktop setting until the user explicitly chooses a mode.
  if (legacyTheme === 'auto') defaults.appearance = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  else if (legacyTheme === 'light' || legacyTheme === 'dark') defaults.appearance = legacyTheme
  const { palette, appearance, amount } = preferences()
  Object.assign(shell.dataset, { palette, theme: appearance, amount })
}

function change(shell, name, raw) {
  const choice = options[name]?.find(([value]) => String(value) === raw)
  if (!choice || preferences()[name] === choice[0]) return false
  saved[name] = choice[0]
  try {
    localStorage.setItem(key, JSON.stringify(saved))
    memoryOnly = false
  } catch { memoryOnly = true }
  applyPreferences(shell)
  return true
}

export function setAppearance(shell, appearance) {
  change(shell, 'appearance', appearance)
}

const sections = [
  ['home', '首页', 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z'],
  ['ai', 'AI 模型', 'M12 3 3 8v9l9 5 9-5V8ZM3 8l9 5 9-5m-9 5v9'],
  ['planning', '规划', 'M4 4v16h17M8 8h7m-4 4h8m-4 4h5'],
  ['appearance', '外观', 'M12 3a9 9 0 1 0 0 18A9 9 0 0 0 12 3Zm0 0v18'],
  ['remote', '远程连接', 'M12 16H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2m-8 9v4m-4 0h5m3-9h6v10h-6z'],
  ['advanced', '高级', 'M3 7h3m4 0h11M3 17h11m4 0h3M6 5h4v4H6zM14 15h4v4h-4z'],
]
const icon = path => `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`

function select(name, title, description) {
  const value = preferences()[name]
  return `<label class="np-line"><span>${title}<small>${description}</small></span>
    <select data-pref="${name}" aria-label="${title}">${options[name].map(([id, text]) =>
      `<option value="${id}" ${id === value ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`
}

function appearance() {
  const { palette } = preferences()
  return `<fieldset class="np-palettes"><legend>主题色</legend><div>
    ${options.palette.map(([id, label]) => `<label data-palette="${id}">
      <input type="radio" name="nido-palette" data-pref="palette" value="${id}" ${id === palette ? 'checked' : ''}>
      <span class="np-mascot" aria-hidden="true"></span>${label}
      ${icon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6')}</label>`).join('')}
    </div></fieldset>
    ${select('amount', '上色范围', '选择是否为进行中的进度条上色。')}
    ${select('appearance', '界面外观', '切换浅色或深色模式。')}`
}

export function mountPreferences(element, service, { initial = 'home', advanced = '', onModel, onChange } = {}) {
  const shell = element.closest('.hive-app') ?? element
  applyPreferences(shell)
  const pages = sections.filter(([id]) => id !== 'advanced' || advanced)
  element.innerHTML = `<div class="nido-prefs">
    <nav aria-label="设置分类"><h2 id="panelTitle">设置</h2>${pages.map(([id, title, path]) =>
      `<button type="button" data-section="${id}" aria-controls="np-content">${icon(path)}${title}</button>`).join('')}</nav>
    <section aria-labelledby="np-title">
      <header><h2 id="np-title"></h2><button type="button" class="icon" aria-label="关闭设置" data-a="closeDrawer">${icon('M6 6l12 12M6 18 18 6')}</button></header>
      <div id="np-content"></div>
      <footer><small role="status"></small><button type="button" class="btn primary" data-a="closeDrawer">完成</button></footer>
    </section></div>`
  const prefs = element.querySelector('.nido-prefs')
  const content = prefs.querySelector('#np-content')
  const buttons = prefs.querySelectorAll('[data-section]')
  const notice = prefs.querySelector('footer small')
  function showNotice() {
    notice.textContent = memoryOnly ? '无法保存到本机，偏好仅本次有效。' : ''
  }
  function show(id) {
    for (const button of buttons) {
      if (button.dataset.section === id) {
        button.setAttribute('aria-current', 'page')
        prefs.querySelector('#np-title').textContent = button.textContent
      } else button.removeAttribute('aria-current')
    }
    // Retain form state and the original event targets when switching categories.
    let pane = null
    for (const child of content.children) {
      child.hidden = child.dataset.pane !== id
      if (!child.hidden) pane = child
    }
    content.scrollTop = 0
    if (pane) return
    pane = document.createElement('div')
    pane.dataset.pane = id
    content.append(pane)
    switch (id) {
      case 'home':
        pane.innerHTML = select('expand', '每个长计划下的短计划', '优先展示待处理项，再按最近更新排序。收起后，待办仍显示在长计划上。')
        break
      case 'planning':
        pane.innerHTML = select('limit', '最多追问几轮', '只有答案会改变方案时才追问。到达上限后，列明假设并给出草案。')
        break
      case 'appearance':
        pane.innerHTML = appearance()
        break
      case 'ai':
        pane.id = 'aiSettings'
        if (!service?.getAISettings) { pane.textContent = '当前无法读取模型设置。'; break }
        pane.textContent = '正在读取模型设置…'
        void mountAI(pane, service, onModel).catch(() => { pane.textContent = '无法读取模型设置。' })
        break
      case 'remote':
        pane.textContent = '正在读取远程连接设置…'
        void import('./remote-settings.js').then(({ mountRemote }) => {
          if (element.contains(pane)) return mountRemote(pane, service)
        }).catch(() => { pane.textContent = '无法读取远程连接设置。' })
        break
      case 'advanced':
        pane.className = 'stack'
        pane.innerHTML = advanced
        break
    }
  }
  for (const button of buttons) button.onclick = () => show(button.dataset.section)
  content.addEventListener('change', event => {
    const { dataset, value } = event.target
    if (dataset.pref && change(shell, dataset.pref, value)) {
      showNotice()
      onChange?.(dataset.pref)
    }
  })
  showNotice()
  show(pages.some(([id]) => id === initial) ? initial : 'home')
  const selected = prefs.querySelector('[aria-current]')
  selected.autofocus = true
  if (element.closest('dialog')?.open) selected.focus({ preventScroll: true })
  return () => prefs.remove()
}
