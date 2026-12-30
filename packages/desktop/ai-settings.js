// Settings → AI 模型. Detect what this Mac already runs, then pick a preset, and only then type an address.
// Every step saves at once; saving never reaches the network. Requests to a service are named under the button.
const roles = {default:'默认模型',chat:'对话与澄清',plan:'规划',compose:'内容执行',judge:'判断',review:'复核',code:'代码编辑'}
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const host = endpoint => { try { return new URL(endpoint).host } catch { return endpoint } }
const errorCode = e => e?.code || (/^[A-Z_]+$/.test(e?.message ?? '') ? e.message : '')
const MAGPIE_SITE = 'https://usemagpie.ai'
let presetCache

export async function loadPresets() {
  if (!presetCache) presetCache = fetch(new URL('providers.json', import.meta.url)).then(r => r.ok ? r.json() : {providers:[]}).catch(() => ({providers:[]}))
  return presetCache
}

/** Only a recommendation, written out so the user can change it (§3.4). */
export function recommend(models) {
  const usable = models.filter(m => m.capabilities?.includes('json') !== false)
  const group = usable.find(m => /^auto\//.test(m.remoteId ?? m.id) || /route|路由/i.test(m.meta?.ownedBy ?? ''))
  if (group) return {model:group, reason:'Magpie 里配置的路由组'}
  const strong = usable.filter(m => m.capabilities?.includes('tools') && m.capabilities?.includes('reasoning'))
    .sort((a,b) => (b.meta?.contextWindow ?? 0) - (a.meta?.contextWindow ?? 0))
  if (strong[0]) return {model:strong[0], reason:'支持工具和推理、上下文最长'}
  return usable[0] ? {model:usable[0], reason:'列表中的第一个模型'} : null
}

/** Human words and one fix for every backend code (§3.3). */
export function explain(code, provider) {
  const magpie = provider?.kind === 'magpie', domain = provider ? host(provider.endpoint) : '服务'
  switch (code) {
    case 'CREDENTIAL_REQUIRED': return {text:'密钥缺失或被拒绝（401）。', fixes:[['secret','重新填写密钥']]}
    case 'NO_TOOL_MODELS': return {text:'Magpie 没有支持工具的模型。请检查网关里的模型列表后重试。', fixes:[['retry','重试']]}
    case 'PROVIDER_UNAVAILABLE': return magpie
      ? {text:'Magpie 没在运行。打开 Magpie 后重试。', fixes:[['retry','重试'],['magpie','打开 Magpie']]}
      : {text:`连不上 ${domain}。`, fixes:[['retry','重试'],['address','修改地址']]}
    case 'RATE_LIMITED': return {text:'服务限流（429），请稍后再试。', fixes:[['retry','稍后重试']]}
    case 'INVALID_RESPONSE': return {text:'返回的内容不像所选协议。检查地址是否以 /v1 结尾，或者换个协议。', fixes:[['address','修改地址'],['protocol','换协议'],['manual','手动输入模型 ID']]}
    case 'INVALID_ENDPOINT': return {text:'地址只支持 https；本机网关只支持 127.0.0.1 或 localhost。', fixes:[['address','修改地址']]}
    case 'ROUTE_UNAVAILABLE': case 'MODEL_DISABLED': case 'CAPABILITY_REQUIRED': case 'MODEL_REQUIRED':
      return {text:{ROUTE_UNAVAILABLE:'所选模型不能用于这个用途。',MODEL_DISABLED:'所选模型或它的服务商已停用。',CAPABILITY_REQUIRED:'所选模型缺少这个用途需要的能力。',MODEL_REQUIRED:'还没有指定模型。'}[code], fixes:[['assign','改选模型'],['enable','去开启']]}
    case 'PROVIDER_ERROR': return {text:`${domain} 返回了错误。`, fixes:[['retry','重试']]}
    case 'RESPONSE_TOO_LARGE': return {text:'返回内容过大（超过 4 MB）。', fixes:[['manual','手动输入模型 ID']]}
    case 'STREAM_INTERRUPTED': return {text:`${domain} 的回复中途断开了。`, fixes:[['retry','重试']]}
    case 'CALL_INTERRUPTED': return {text:'这次调用已停止。', fixes:[['retry','重试']]}
    default: return {text:code ? `操作失败（${code}）` : '操作失败', fixes:[['retry','重试']]}
  }
}

const tags = m => {
  const out = []
  if (m.capabilities?.includes('tools') || m.tool_call) out.push('工具')
  if (m.capabilities?.includes('json') !== false && (m.structured_output || m.capabilities?.includes('json'))) out.push('结构化输出')
  if (m.capabilities?.includes('reasoning') || m.reasoning) out.push('推理')
  const ctx = m.meta?.contextWindow ?? m.limit?.context
  if (ctx) out.push(ctx >= 1e6 ? `${Math.round(ctx/1e5)/10}M` : `${Math.round(ctx/1000)}K`)
  return out.map(t => `<span class="ai-tag">${escape(t)}</span>`).join('')
}
const nameOf = m => m?.meta?.displayName || m?.remoteId || ''
const strip = s => ({providers:s.providers.map(({credential, ...p}) => p), models:s.models, routes:{...s.routes}})

export async function mountAI(panel, service, changed = async () => {}) {
  const bridge = window.nidoDesktop ?? window.webkit?.messageHandlers?.hive
  let state, found = [], presets = {providers:[]}
  // What the user is doing right now. Nothing here waits to be saved.
  const ui = {selected:null, adding:null, error:null, rebind:null, note:'', addressFor:null, refresh:null}

  async function reload() { state = await service.getAISettings() }
  try { await reload() } catch { panel.textContent = '无法读取模型设置'; return }
  ;[found, presets] = await Promise.all([service.discoverProviders?.({}).catch(() => []) ?? [], loadPresets()])

  /** Save one step. A stale revision is re-read and the same step applied again (§3.3 STALE_SETTINGS). */
  async function commit(mutate) {
    for (let attempt = 0; ; attempt++) {
      const draft = structuredClone(strip(state))
      mutate(draft)
      try {
        await service.updateAISettings({...draft, expectedRevision:state.revision, requestId:crypto.randomUUID()})
        await reload()
        await changed()
        return
      } catch (e) {
        if (errorCode(e) === 'STALE_SETTINGS' && attempt < 2) { await reload(); continue }
        throw e
      }
    }
  }
  const provider = id => state.providers.find(p => p.id === id)
  const usedBy = ids => Object.entries(state.routes).filter(([, id]) => ids.includes(id)).map(([purpose]) => purpose)

  async function run(fn, providerId) {
    ui.error = null
    try { await fn() } catch (e) { ui.error = {code:errorCode(e), message:e.message, providerId} }
    draw()
  }

  async function fetchModels(p) {
    return service.listProviderModels({providerId:p.id, revision:state.revision})
  }

  function addModels(d, providerId, list, codeIds = new Set()) {
    for (const m of list) {
      if (d.models.some(x => x.providerId === providerId && x.remoteId === m.id)) continue
      const caps = new Set(m.capabilities ?? ['json'])
      caps.add('json')
      if (codeIds.has(m.id)) caps.add('tools'); else if (m.capabilities == null) caps.delete('tools')
      d.models.push({id:crypto.randomUUID(), providerId, remoteId:m.id, enabled:true, capabilities:[...caps].filter(c => ['json','tools','reasoning','vision'].includes(c)), meta:{...(m.meta ?? {}), displayName:m.displayName ?? m.meta?.displayName ?? m.id, source:m.source ?? m.meta?.source ?? 'catalog'}})
    }
  }

  function chooseDefault(d, providerId) {
    if (d.routes.default && d.models.some(m => m.id === d.routes.default && m.enabled)) return null
    const pick = recommend(d.models.filter(m => m.providerId === providerId && m.enabled))
    if (pick) d.routes.default = pick.model.id
    return pick
  }

  async function useLocal(item) {
    await run(async () => {
      const {kind,label,endpoint} = item
      // Recheck a detected gateway before saving. No partial provider on failure.
      const fresh = (await service.discoverProviders({})).find(f=>f.product===item.product && f.endpoint===endpoint)
      if (!fresh?.models.length) throw Error('PROVIDER_UNAVAILABLE')
      const usable = kind === 'magpie' ? fresh.models.filter(m=>m.capabilities?.includes('tools')) : fresh.models
      if (!usable.length) throw Error('NO_TOOL_MODELS')
      let pick, id
      await commit(d => {
        const same = d.providers.find(p => p.kind === kind && p.label === label)
        id = same?.id ?? crypto.randomUUID()
        if (same) { same.endpoint = endpoint; same.enabled = true }
        else d.providers.push({id, label, endpoint, protocol:'openai-chat', enabled:true, kind, presetId:null})
        addModels(d, id, usable)
        pick = chooseDefault(d, id)
      })
      ui.selected = id; ui.adding = null
      ui.note = `已接通 ${label}，登记 ${usable.length} 个模型。` + (pick ? `已按“${pick.reason}”推荐 ${nameOf(pick.model)}，可以更换。` : '保留了现有默认模型。')
    }, null)
    if (ui.error) { ui.error.local = item; draw() }
  }

  function startPreset(preset) {
    ui.adding = preset
      ? {step:'key', preset, label:preset.name, endpoint:preset.api, protocol:preset.protocol, providerId:null}
      : {step:'custom', preset:null, label:'', endpoint:'', protocol:'openai-chat', providerId:null}
    ui.error = null
    draw()
  }

  /** The provider exists as soon as the user commits to it, so its key and model list have something to bind to. */
  async function ensureAdding() {
    const a = ui.adding
    const have = a.providerId && provider(a.providerId)
    if (have && have.endpoint === a.endpoint && have.protocol === a.protocol && have.label === a.label) return have
    if (have) { await commit(d => { Object.assign(d.providers.find(p => p.id === a.providerId), {label:a.label, endpoint:a.endpoint, protocol:a.protocol}) }); return provider(a.providerId) }
    const id = crypto.randomUUID()
    await commit(d => { d.providers.push({id, label:a.label, endpoint:a.endpoint, protocol:a.protocol, enabled:true, kind:a.preset ? 'preset' : 'custom', presetId:a.preset?.id ?? null}) })
    a.providerId = id
    return provider(id)
  }

  async function secret(p) {
    if (!bridge) throw Object.assign(Error('网页版仅供离线演示，不保存密钥。请在桌面版中填写。'), {code:'WEB_DEMO'})
    await bridge.postMessage({type:'credential', id:p.id, endpoint:p.endpoint})
    await reload()
  }

  async function connect() {
    const p = await ensureAdding()
    const listed = await fetchModels(p)
    const known = new Map((ui.adding.preset?.models ?? []).map(m => [m.id, m]))
    ui.adding.listed = listed.map(m => {
      const k = known.get(m.id)
      return {...m, displayName:m.displayName ?? k?.name ?? m.id, tool_call:m.capabilities ? m.capabilities.includes('tools') : !!k?.tool_call, structured_output:k?.structured_output, reasoning:m.capabilities?.includes('reasoning') || !!k?.reasoning, limit:k?.limit, source:k ? 'preset' : 'catalog'}
    })
    ui.adding.checked = new Set(ui.adding.listed.filter(m => known.has(m.id)).slice(0, 8).map(m => m.id))
    ui.adding.code = new Set(ui.adding.listed.filter(m => m.tool_call).map(m => m.id))
    ui.adding.step = 'models'
  }

  async function finish() {
    const a = ui.adding
    const chosen = a.listed.filter(m => a.checked.has(m.id)).map(m => ({...m, capabilities:['json', ...(a.code.has(m.id) ? ['tools'] : []), ...(m.reasoning ? ['reasoning'] : [])], meta:{displayName:m.displayName, ...(m.limit?.context && {contextWindow:m.limit.context}), ...(m.limit?.output && {maxOutput:m.limit.output}), ...(m.meta?.reasoningLevels && {reasoningLevels:m.meta.reasoningLevels}), source:m.source}}))
    if (!chosen.length) throw Error('请至少勾选一个模型')
    let pick
    await commit(d => { addModels(d, a.providerId, chosen, a.code); pick = chooseDefault(d, a.providerId) })
    ui.selected = a.providerId; ui.adding = null
    ui.note = pick ? `已添加。已按“${pick.reason}”推荐 ${nameOf(pick.model)} 为默认模型，可以更换。` : '已添加。'
  }

  /** Removing or disabling something a purpose uses asks first which model takes over, then saves once. */
  function guarded(label, removedIds, apply) {
    const affected = usedBy(removedIds)
    if (!affected.length) return run(() => commit(apply))
    ui.rebind = {label, affected, removedIds, apply}
    draw()
  }

  function statusDot(p) {
    if (!p.enabled) return ['off', '已停用']
    if (p.credential === 'missing') return ['warn', '缺密钥']
    if (p.credential === 'unavailable') return ['warn', '密钥状态未知']
    if (ui.error?.providerId === p.id) return ['warn', '连不上']
    return ['ok', '可用']
  }

  function errorBox() {
    const e = ui.error
    if (!e) return ''
    if (e.code === 'WEB_DEMO' || !e.code) return `<div class="ai-error" role="alert">${escape(e.message)}</div>`
    const p = e.local ?? (e.providerId && provider(e.providerId))
    const {text, fixes} = explain(e.code, p)
    return `<div class="ai-error" role="alert" data-code="${escape(e.code)}"><span>${escape(text)}</span>${fixes.filter(([op]) => op !== 'secret' || bridge).map(([op, label]) => op === 'magpie'
      ? `<a class="btn subtle" href="${MAGPIE_SITE}" target="_blank" rel="noreferrer">${label}</a>`
      : `<button class="btn subtle" data-op="fix" data-fix="${op}">${label}</button>`).join('')}</div>`
  }

  function detected() {
    const items = found.filter(f => !state.providers.some(p => p.kind === f.kind && p.label === f.label && p.endpoint === f.endpoint && p.enabled))
    if (!items.length) return ''
    return `<section class="ai-block"><h4>在本机检测到</h4>${items.map((f, i) => `<div class="ai-found"><div><b>${escape(f.label)}</b> · 本机网关 · ${f.modelCount} 个模型</div>
      <button class="btn primary" data-op="useLocal" data-i="${found.indexOf(f)}">使用 ${escape(f.label)}</button></div>`).join('')}
      <p class="hint">只访问本机地址（127.0.0.1），不发送项目内容。</p></section>`
  }

  function picker() {
    const q = (ui.query ?? '').trim().toLowerCase()
    const list = presets.providers.filter(p => !q || [p.id, p.name, p.api, ...(p.aliases ?? [])].some(s => String(s).toLowerCase().includes(q)))
    return `<section class="ai-block"><h4>选择服务商</h4>
      <input class="ai-search" type="search" placeholder="搜索服务商（中文名、英文名或域名）" aria-label="搜索服务商" data-input="query" value="${escape(ui.query ?? '')}">
      <div class="ai-grid">${list.map(p => `<button class="ai-preset" data-op="preset" data-id="${escape(p.id)}"><b>${escape(p.name)}</b><small>${escape(host(p.api))}</small></button>`).join('')}
      <button class="ai-preset" data-op="custom"><b>自定义 OpenAI 兼容服务</b><small>手动填写地址</small></button></div>
      ${list.length ? '' : '<p class="hint">没有匹配的服务商，可以用“自定义”。</p>'}</section>
      <section class="ai-block"><h4>用订阅账号？</h4><p class="hint">ChatGPT、Claude、Kimi 这类订阅由 Magpie 负责登录，Hive 不处理账号登录。</p>
      <a class="btn subtle" href="${MAGPIE_SITE}" target="_blank" rel="noreferrer">${found.some(f => f.kind === 'magpie') ? '打开 Magpie' : '了解 Magpie'}</a></section>`
  }

  function adding() {
    const a = ui.adding, p = a.providerId && provider(a.providerId)
    const back = `<button class="btn subtle" data-op="cancelAdd">返回</button>`
    if (a.step === 'custom') return `<section class="ai-block"><h4>自定义 OpenAI 兼容服务</h4>
      <label class="ai-field">名称<input data-input="label" value="${escape(a.label)}" placeholder="例如：公司网关"></label>
      <label class="ai-field">服务地址<input data-input="endpoint" value="${escape(a.endpoint)}" placeholder="https://example.com/v1" ${ui.error?.code === 'INVALID_ENDPOINT' ? 'aria-invalid="true"' : ''}></label>
      <label class="ai-field">协议<select data-input="protocol">${[['openai-chat','OpenAI Chat Completions'],['openai-responses','OpenAI Responses'],['anthropic','Anthropic Messages'],['google','Google Gemini']].map(([v, l]) => `<option value="${v}" ${v === a.protocol ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="row">${back}<button class="btn primary" data-op="customNext">下一步</button></div></section>`
    if (a.step === 'key') {
      const saved = p?.credential === 'saved'
      return `<section class="ai-block"><h4>${escape(a.label)}</h4><p class="hint">${escape(a.endpoint)}</p>
        <div class="ai-field">API 密钥 ${saved ? '<span class="ai-tag ok">已保存</span>' : ''}
        ${bridge ? `<button class="btn ${saved ? 'subtle' : 'primary'}" data-op="keychain">${saved ? '更换密钥' : window.nidoDesktop ? '在系统安全存储中填写' : '在钥匙串中填写'}</button>` : '<p class="hint">网页版仅供离线演示，不保存密钥；请在桌面版中填写。</p>'}</div>
        ${saved || !bridge ? `<div class="row">${back}<button class="btn primary" data-op="connect">连接并获取模型</button></div>
        <p class="hint">将请求 ${escape(host(a.endpoint))}/models，不发送项目内容，部分服务可能计费。</p>` : `<div class="row">${back}</div>`}</section>`
    }
    const q = (a.filter ?? '').toLowerCase()
    return `<section class="ai-block"><h4>${escape(a.label)} · 勾选要使用的模型</h4>
      <input class="ai-search" type="search" placeholder="搜索模型" aria-label="搜索模型" data-input="filter" value="${escape(a.filter ?? '')}">
      <div class="ai-pick">${a.listed.filter(m => !q || (m.id + m.displayName).toLowerCase().includes(q)).map(m => `<div class="ai-pickrow">
        <label><input type="checkbox" data-check="${escape(m.id)}" ${a.checked.has(m.id) ? 'checked' : ''}> ${escape(m.displayName)} <small>${escape(m.id)}</small></label>${tags(m)}
        <label class="ai-switch"><input type="checkbox" data-code="${escape(m.id)}" ${a.code.has(m.id) ? 'checked' : ''}>可改代码</label></div>`).join('') || '<p class="hint">列表为空，可以手动添加模型 ID。</p>'}</div>
      <div class="row">${back}<button class="btn primary" data-op="finish">完成</button></div></section>`
  }

  function detail(p) {
    if (!p) return '<p class="hint">选择左侧的服务商查看详情。</p>'
    const models = state.models.filter(m => m.providerId === p.id)
    const key = p.kind === 'magpie' || p.kind === 'local' ? '' : p.credential === 'saved'
      ? `<span>密钥：已保存${bridge ? ' · <button class="link" data-op="keychainFor" data-id="' + escape(p.id) + '">更换</button>' : ''}</span>`
      : `<span class="warn">密钥：${p.credential === 'missing' ? '缺失' : '状态未知'}${bridge ? ' · <button class="link" data-op="keychainFor" data-id="' + escape(p.id) + '">填写</button>' : ''}</span>`
    const addr = ui.addressFor === p.id ? `<div class="row"><input data-input="newEndpoint" value="${escape(p.endpoint)}" aria-label="服务地址" ${ui.error?.code === 'INVALID_ENDPOINT' ? 'aria-invalid="true"' : ''}><button class="btn primary" data-op="saveAddress" data-id="${escape(p.id)}">保存地址</button></div><p class="hint">更换域名后需要重新填写密钥。</p>` : ''
    const refresh = ui.refresh?.providerId === p.id ? `<div class="ai-pick">${ui.refresh.list.map(m => `<div class="ai-pickrow"><label><input type="checkbox" data-refresh="${escape(m.id)}"> ${escape(m.displayName ?? m.id)} <small>${escape(m.id)}</small></label>${tags(m)}</div>`).join('') || '<p class="hint">没有新的模型。</p>'}
      <button class="btn primary" data-op="addRefreshed" data-id="${escape(p.id)}">添加所选</button></div>` : ''
    return `<header class="ai-head"><div><b>${escape(p.label)}</b><small>${p.kind === 'magpie' ? '本机网关' : escape(p.endpoint)}</small>${key}</div>
      <details class="ai-menu"><summary aria-label="更多操作">⋯</summary><button data-op="address" data-id="${escape(p.id)}">修改地址</button><button data-op="removeProvider" data-id="${escape(p.id)}">删除</button></details></header>${addr}
      <div class="row"><button class="btn subtle" data-op="refresh" data-id="${escape(p.id)}">刷新列表</button>
      <input data-input="manual" placeholder="手动添加模型 ID" aria-label="手动添加模型 ID"><button class="btn subtle" data-op="manual" data-id="${escape(p.id)}">添加</button></div>
      ${p.kind === 'magpie' ? '' : `<p class="hint">刷新会请求 ${escape(host(p.endpoint))}/models，不发送项目内容，部分服务可能计费。</p>`}${refresh}
      <table class="ai-models" id="aiModels"><thead><tr><th>启用</th><th>模型</th><th>能力</th><th>可改代码</th><th></th></tr></thead><tbody>
      ${models.map(m => `<tr><td><input type="checkbox" data-enable-model="${escape(m.id)}" ${m.enabled ? 'checked' : ''} aria-label="启用 ${escape(nameOf(m))}"></td>
        <td>${escape(nameOf(m))}<small>${escape(m.remoteId)}</small></td><td>${tags(m)}</td>
        <td><input type="checkbox" data-tools-model="${escape(m.id)}" ${m.capabilities.includes('tools') ? 'checked' : ''} aria-label="${escape(nameOf(m))} 可改代码"></td>
        <td>${state.routes.default === m.id ? '<span class="ai-tag ok">默认</span>' : `<button class="link" data-op="makeDefault" data-id="${escape(m.id)}">设为默认</button>`} <button class="link" data-op="removeModel" data-id="${escape(m.id)}">移除</button></td></tr>`).join('') || '<tr><td colspan="5" class="hint">还没有登记模型。</td></tr>'}
      </tbody></table>`
  }

  function assignment() {
    const usable = (code = false) => state.providers.filter(p => p.enabled).map(p => [p, state.models.filter(m => m.providerId === p.id && m.enabled && m.capabilities.includes('json') && (!code || m.capabilities.includes('tools')))]).filter(([, ms]) => ms.length)
    const groups = (current, code) => usable(code).map(([p, ms]) => `<optgroup label="${escape(p.label)}">${ms.map(m => `<option value="${escape(m.id)}" ${m.id === current ? 'selected' : ''}>${escape(nameOf(m))}${m.capabilities.includes('tools') ? ' · 工具' : ''}${m.capabilities.includes('reasoning') ? ' · 推理' : ''}</option>`).join('')}</optgroup>`).join('')
    const def = state.models.find(m => m.id === state.routes.default)
    const own = Object.keys(roles).filter(k => k !== 'default' && state.routes[k])
    const problem = k => state.resolved?.find(r => r.purpose === k)?.error
    const row = k => {
      const code = k === 'code', none = code && !usable(true).length
      const err = problem(k)
      return `<div class="ai-route"><span>${roles[k]}</span>${none ? '<span class="hint">还没有可改代码的模型 · <button class="link" data-op="fix" data-fix="enable">去开启</button></span>' : `<select data-route="${k}" aria-label="${roles[k]}"><option value="">跟随默认（当前：${escape(nameOf(def) || '未配置')}）</option>${groups(state.routes[k], code)}</select>`}
        ${state.routes[k] ? `<button class="link" data-op="follow" data-purpose="${k}">恢复跟随默认</button>` : ''}${err && !none ? `<small class="warn">${escape(explain(err).text)}</small>` : ''}</div>`
    }
    return `<section class="ai-block" id="aiAssign"><h4>模型分配</h4>
      <label class="ai-route"><span>默认模型</span><select data-route="default" aria-label="默认模型"><option value="">未配置</option>${groups(state.routes.default, false)}</select></label>
      <details class="ai-routes" ${own.length ? '' : ''}><summary>按用途单独指定${own.length ? ` · 已单独指定 ${own.length} 项` : ''}</summary>${Object.keys(roles).filter(k => k !== 'default').map(row).join('')}</details></section>`
  }

  function rebindBox() {
    const r = ui.rebind
    if (!r) return ''
    const remaining = state.models.filter(m => !r.removedIds.includes(m.id) && m.enabled && m.capabilities.includes('json') && provider(m.providerId)?.enabled)
    return `<div class="ai-rebind" role="alertdialog" aria-label="改用其他模型"><p>${escape(r.label)}会影响：${r.affected.map(k => roles[k]).join('、')}。改用：</p>
      <select data-input="rebindTo"><option value="">${r.affected.includes('default') ? '暂不设默认' : '跟随默认'}</option>${remaining.map(m => `<option value="${escape(m.id)}">${escape(provider(m.providerId)?.label)} / ${escape(nameOf(m))}</option>`).join('')}</select>
      <div class="row"><button class="btn subtle" data-op="rebindCancel">取消</button><button class="btn primary" data-op="rebindApply">确认并保存</button></div></div>`
  }

  function draw() {
    const configured = state.providers.length > 0
    const def = state.models.find(m => m.id === state.routes.default), defP = def && provider(def.providerId)
    const status = def && !state.resolved?.find(r => r.purpose === 'default')?.error
      ? `<div class="ai-status ok"><span>已接通 · 默认 ${escape(nameOf(def))}${defP ? ` (${escape(defP.label)})` : ''}</span><button class="link" data-op="fix" data-fix="assign">更换</button></div>`
      : `<div class="ai-status warn"><span>${configured ? '还没有可用的默认模型' : '还没有接入模型'}</span></div>`
    const busy = state.activeCalls > 0 ? `<p class="ai-busy" role="status">有 ${state.activeCalls} 个任务正在使用模型，保存后会暂停，需要重新确认。</p>` : ''
    if (ui.selected && !provider(ui.selected)) ui.selected = null
    if (!ui.selected && configured) ui.selected = state.providers[0].id
    const flow = ui.adding ? adding() : `${detected()}${picker()}`
    panel.innerHTML = `<h3>AI 模型</h3>${status}${busy}${ui.note ? `<p class="ai-note" role="status">${escape(ui.note)}</p>` : ''}${errorBox()}${rebindBox()}
      ${configured && !ui.showAdd && !ui.adding ? `<div class="ai-cols"><nav class="ai-list" aria-label="服务商">${state.providers.map(p => {
        const [dot, word] = statusDot(p)
        return `<div class="ai-item ${p.id === ui.selected ? 'on' : ''}"><button class="ai-pick-provider" data-op="select" data-id="${escape(p.id)}"><i class="ai-dot ${dot}" title="${word}"></i><span class="ai-mark">${escape(p.label.slice(0, 1))}</span>${escape(p.label)}</button>
          <input type="checkbox" data-enable-provider="${escape(p.id)}" ${p.enabled ? 'checked' : ''} aria-label="启用 ${escape(p.label)}"></div>`
      }).join('')}<button class="btn subtle" data-op="showAdd">+ 添加</button>${detected()}</nav>
        <div class="ai-detail">${detail(provider(ui.selected))}</div></div>${assignment()}`
      : `${configured ? '<button class="btn subtle" data-op="hideAdd">返回已配置的服务商</button>' : ''}${flow}${configured ? assignment() : ''}`}`
  }

  panel.oninput = event => {
    const t = event.target, key = t.dataset.input
    if (!key) return
    if (key === 'query') { ui.query = t.value; draw(); const el = panel.querySelector('[data-input=query]'); el.focus(); el.setSelectionRange(el.value.length, el.value.length) }
    else if (key === 'filter') { ui.adding.filter = t.value; draw(); const el = panel.querySelector('[data-input=filter]'); el.focus(); el.setSelectionRange(el.value.length, el.value.length) }
    else if (ui.adding && ['label', 'endpoint', 'protocol'].includes(key)) ui.adding[key] = t.value.trim()
  }

  panel.onchange = event => {
    const t = event.target, d = t.dataset
    if (d.check) { t.checked ? ui.adding.checked.add(d.check) : ui.adding.checked.delete(d.check); return }
    if (d.code) { t.checked ? ui.adding.code.add(d.code) : ui.adding.code.delete(d.code); return }
    if (d.input === 'protocol' && ui.adding) { ui.adding.protocol = t.value; return }
    if (d.route) {
      const purpose = d.route, value = t.value
      return run(() => commit(s => { if (value) s.routes[purpose] = value; else delete s.routes[purpose] }))
    }
    if (d.enableProvider) {
      const id = d.enableProvider, on = t.checked
      if (on) return run(() => commit(s => { s.providers.find(p => p.id === id).enabled = true }))
      return guarded(`停用 ${provider(id)?.label}`, state.models.filter(m => m.providerId === id).map(m => m.id), s => { s.providers.find(p => p.id === id).enabled = false })
    }
    if (d.enableModel) {
      const id = d.enableModel, on = t.checked
      if (on) return run(() => commit(s => { s.models.find(m => m.id === id).enabled = true }))
      return guarded(`停用 ${nameOf(state.models.find(m => m.id === id))}`, [id], s => { s.models.find(m => m.id === id).enabled = false })
    }
    if (d.toolsModel) {
      const id = d.toolsModel, on = t.checked
      if (on) return run(() => commit(s => { const m = s.models.find(x => x.id === id); if (!m.capabilities.includes('tools')) m.capabilities.push('tools') }))
      if (state.routes.code === id) { ui.rebind = {label:'关闭“可改代码”', affected:['code'], removedIds:[id], apply:s => { const m = s.models.find(x => x.id === id); m.capabilities = m.capabilities.filter(c => c !== 'tools') }}; return draw() }
      return run(() => commit(s => { const m = s.models.find(x => x.id === id); m.capabilities = m.capabilities.filter(c => c !== 'tools') }))
    }
  }

  panel.onclick = async event => {
    const el = event.target.closest('[data-op]')
    if (!el || !panel.contains(el)) return
    const op = el.dataset.op, id = el.dataset.id
    event.preventDefault()
    ui.note = ''
    switch (op) {
      case 'useLocal': return useLocal(found[Number(el.dataset.i)])
      case 'preset': return startPreset(presets.providers.find(p => p.id === id))
      case 'custom': return startPreset(null)
      case 'showAdd': ui.showAdd = true; ui.adding = null; return draw()
      case 'hideAdd': ui.showAdd = false; ui.adding = null; return draw()
      case 'cancelAdd': ui.adding = null; ui.error = null; return draw()
      case 'customNext': return run(async () => {
        const a = ui.adding
        a.endpoint = a.endpoint.replace(/\/+$/, '')
        if (!a.label) throw Error('请填写名称')
        await ensureAdding()
        a.step = 'key'
      })
      case 'keychain': return run(async () => secret(await ensureAdding()), ui.adding?.providerId)
      case 'keychainFor': return run(() => secret(provider(id)), id)
      case 'connect': return run(connect, ui.adding?.providerId)
      case 'finish': return run(async () => { await finish(); ui.showAdd = false })
      case 'select': ui.selected = id; ui.refresh = null; ui.addressFor = null; ui.error = null; return draw()
      case 'address': ui.addressFor = id; return draw()
      case 'saveAddress': return run(async () => {
        const endpoint = panel.querySelector('[data-input=newEndpoint]').value.trim().replace(/\/+$/, '')
        await commit(s => { s.providers.find(p => p.id === id).endpoint = endpoint })
        ui.addressFor = null; ui.note = '地址已保存。'
      }, id)
      case 'removeProvider': {
        const ids = state.models.filter(m => m.providerId === id).map(m => m.id)
        return guarded(`删除 ${provider(id)?.label}`, ids, s => { s.providers = s.providers.filter(p => p.id !== id); s.models = s.models.filter(m => m.providerId !== id) })
      }
      case 'removeModel': return guarded(`移除 ${nameOf(state.models.find(m => m.id === id))}`, [id], s => { s.models = s.models.filter(m => m.id !== id) })
      case 'makeDefault': return run(() => commit(s => { s.routes.default = id }))
      case 'follow': return run(() => commit(s => { delete s.routes[el.dataset.purpose] }))
      case 'refresh': return run(async () => {
        const listed = await fetchModels(provider(id))
        ui.refresh = {providerId:id, list:listed.filter(m => !state.models.some(x => x.providerId === id && x.remoteId === m.id))}
      }, id)
      case 'addRefreshed': return run(async () => {
        const picked = [...panel.querySelectorAll('[data-refresh]:checked')].map(i => i.dataset.refresh)
        const list = ui.refresh.list.filter(m => picked.includes(m.id))
        await commit(s => { addModels(s, id, list); chooseDefault(s, id) })
        ui.refresh = null
      }, id)
      case 'manual': return run(async () => {
        const remoteId = panel.querySelector('[data-input=manual]').value.trim()
        if (!remoteId) throw Error('请输入模型 ID')
        await commit(s => { addModels(s, id, [{id:remoteId, displayName:remoteId, capabilities:null, source:'manual'}]); chooseDefault(s, id) })
      }, id)
      case 'rebindCancel': ui.rebind = null; draw(); return
      case 'rebindApply': {
        const r = ui.rebind, to = panel.querySelector('[data-input=rebindTo]').value
        ui.rebind = null
        return run(() => commit(s => { r.apply(s); for (const k of r.affected) { if (to) s.routes[k] = to; else delete s.routes[k] } }))
      }
      case 'fix': return fix(el.dataset.fix)
    }
  }

  function fix(kind) {
    const e = ui.error, p = e?.providerId && provider(e.providerId)
    if (kind === 'assign') { panel.querySelector('#aiAssign details')?.setAttribute('open', ''); panel.querySelector('[data-route=default]')?.focus(); return }
    if (kind === 'enable') { panel.querySelector('#aiModels')?.scrollIntoView({block:'nearest'}); return }
    if (kind === 'secret' && p) return run(() => secret(p), p.id)
    if (kind === 'address' && ui.adding) { ui.adding.step = 'custom'; ui.error = null; return draw() }
    if (kind === 'address' && p) { ui.addressFor = p.id; ui.error = null; return draw() }
    if (kind === 'protocol' && ui.adding) { ui.adding.step = 'custom'; ui.error = null; return draw() }
    if (kind === 'manual') { ui.adding = null; ui.showAdd = false; ui.error = null; if (p) ui.selected = p.id; draw(); panel.querySelector('[data-input=manual]')?.focus(); return }
    if (kind === 'retry') {
      if (e?.local) return useLocal(e.local)
      if (ui.adding?.step === 'key') return run(connect, p?.id)
      if (p) { const t = panel.querySelector(`[data-op=refresh][data-id="${p.id}"]`); if (t) return t.click() }
      ui.error = null; return draw()
    }
    ui.error = null; draw()
  }

  draw()
}

// This slot belongs to the native shell. Surface messages cannot create or accept a grant.
export function permission(message, {title='确认本次操作', allow='确认', routes=[]}={}) {
  const root=globalThis.document?.querySelector('#hive')?.shadowRoot
  const slot=root?.querySelector('[data-permission-slot]')
  const app=root?.querySelector('#app')
  if (!slot?.isConnected || !app || slot.childElementCount || root.querySelector('dialog[open]')) return Promise.resolve(false)
  const prior=root.activeElement, wasInert=app.inert
  const card=document.createElement('section')
  card.className='permission-card';card.setAttribute('role','group');card.setAttribute('aria-label',title)
  const add=(parent,tag,text)=>{
    const child=document.createElement(tag)
    if(text!=null)child.textContent=text
    parent.append(child)
    return child
  }
  add(card,'h2',title)
  for (const r of routes) {
    const row=add(card,'div');row.className='permission-route'
    add(row,'b',roles[r.purpose])
    add(row,'span',r.error ? '此阶段模型不可用' : `${r.provider.label} / ${r.model.remoteId}`)
    if(!r.error) add(row,'small',new URL(r.provider.endpoint).host)
  }
  add(card,'p',message)
  if(routes.length) add(card,'small','按服务商计费，费用未知。模型配置变更后需要重新授权。')
  const actions=add(card,'div');actions.className='actions'
  const cancel=add(actions,'button','取消'),ok=add(actions,'button',allow)
  cancel.className='btn';ok.className='btn primary'
  cancel.type=ok.type='button';cancel.value='cancel';ok.value='ok'
  slot.append(card);app.inert=true
  return new Promise(resolve=>{
    let closed=false
    const finish=accepted=>{
      if(closed)return
      closed=true
      observer.disconnect()
      document.removeEventListener('keydown',keydown,true)
      const valid=accepted && card.isConnected && app.isConnected
      card.remove();app.inert=wasInert
      if(prior?.isConnected)prior.focus({preventScroll:true})
      resolve(valid)
    }
    const keydown=event=>{
      if(event.isComposing)return
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finish(false)}
    }
    const observer=new MutationObserver(()=>{if(!card.isConnected || !app.isConnected)finish(false)})
    observer.observe(root,{childList:true,subtree:true})
    observer.observe(document.body,{childList:true,subtree:true})
    cancel.onclick=()=>finish(false);ok.onclick=()=>finish(true)
    document.addEventListener('keydown',keydown,true)
    card.scrollIntoView({block:'nearest'});cancel.focus({preventScroll:true})
  })
}

export const allowModels=(routes,scope)=>permission(scope,{title:'允许本次发送给模型？',allow:'本次允许',routes})

export async function authorize(post,path,body){
  try {
    await confirmRoutes(post,path,body)
  } catch (error) {
    // The task request has not been issued. A failed POST below can have an unknown outcome.
    throw Object.assign(new Error(error.message,{cause:error}),{notSent:true,code:error.code})
  }
  return post(path,body)
}

async function confirmRoutes(post,path,body){
  if(!body.meta.demoId){
    const preview=await post('previewRoute',{planId:body.planId??body.draft?.id??body.meta.planId})
    if(!preview.demo && preview.routed){
      const phases=path==='confirm'?['compose','review','judge']:['plan']
      const routes=phases.map(purpose=>preview.resolved.find(r=>r.purpose===purpose))
      if(routes.some(r=>!r || r.error))throw Error('无法授权，请检查各阶段的模型设置')
      const materials=body.meta.materials??body.draft?.materials??[]
      const names=materials.map(m=>typeof m==='string'?m:m.name??m.id).filter(Boolean)
      const scope=names.length ? names.join('、') : path==='plan'&&!body.meta.planId?'未选择附件':'当前计划已关联的材料'
      const disclosure = path==='strategy'
        ? '发送目标、补充回答及最近最多 24 个可用计划的目标、进度和约束摘要。必要时再核对一个计划的步骤、成果版本和研究指标。不含附件正文，不联网检索。'
        : `发送范围包括任务描述、相关历史、所选材料和步骤结果。\n材料范围：${scope}`
      if(!await allowModels(routes,disclosure))throw Error('已取消发送')
      body.meta={...body.meta,aiRevision:preview.revision}
    }
  }
}
