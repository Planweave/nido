// Only the local catalog can define a widget or dispatch a select intent.
export function taskCatalog({Catalog, definition, A2uiLitElement, html, nothing}) {
  const catalog = Catalog.fromJson(definition)
  const input = label => html`<textarea class="box-input" rows="2" maxlength="4000" placeholder=${label} aria-label=${label}></textarea>`
  const elapsed = item => {
    const end = item.endedAt ? Date.parse(item.endedAt) : Date.now()
    const seconds = Math.floor((end - Date.parse(item.startedAt)) / 1000)
    if (!Number.isFinite(seconds)) return ''
    const t = Math.max(seconds,0)
    return ` · ${Math.floor(t/60)} 分 ${t%60} 秒`
  }
  const log = item => html`<div class="surface-log" data-running=${item.status==='进行中'}>
    <b>${item.name}</b><span>${item.status}${elapsed(item)}</span>
    ${item.note ? html`<div>${item.note}</div>` : nothing}
    <small>输入 ${item.input ?? '未知'} · 其中缓存 ${item.cached ?? '未知'} · 输出 ${item.output ?? '未知'} Token</small></div>`

  class TaskElement extends A2uiLitElement {
    group = crypto.randomUUID()
    connectedCallback() {
      super.connectedCallback()
      this.requestUpdate()
    }
    disconnectedCallback() {
      clearTimeout(this.clock)
      super.disconnectedCallback()
    }
    applied(value) {
      this.proposal = value
      this.requestUpdate()
    }
    readText(key) {
      const field = this.querySelector('textarea')
      return field.value.trim() ? {[key]:field.value} : field.focus()
    }
    button(label, read = () => ({}), cls = 'btn') {
      const select = async event => {
        const button = event.currentTarget
        if (button.disabled || !this.isConnected) return
        const context = read()
        if (!context) return
        button.disabled = true
        try { await this.context.dispatchAction({event: {name: 'select', context}}) }
        finally { button.disabled = false }
      }
      return html`<button class=${cls} type="button" @click=${select}>${label}</button>`
    }
    clarification(questions) {
      if (this.proposal) return html`<div class="surface-answer" role="status"><b>已填入修改意见</b><p>${this.proposal}</p>
        <small>提交修改方案后，AI 会重新核对草稿。</small></div>`
      const read = () => {
        const answers = []
        for (const group of this.querySelectorAll('fieldset')) {
          const indexes = Array.from(group.querySelectorAll('input:checked:not([data-other])'), box=>Number(box.value))
          const other = group.querySelector('[data-other]')
          const field = group.querySelector('textarea')
          const supplement = other.checked ? field.value.trim() : ''
          if (other.checked && !supplement) return field.focus()
          if (!indexes.length && !supplement) return group.querySelector('input').focus()
          answers.push({indexes,supplement})
        }
        return {answers}
      }
      const change = event => {
        const group = event.target.closest('fieldset')
        const field = group.querySelector('textarea')
        field.hidden = !group.querySelector('[data-other]').checked
        if (event.target.hasAttribute('data-other') && !field.hidden) field.focus()
      }
      const key = event => {
        if (event.isComposing || !event.target.matches('input')) return
        if (event.key === 'Enter') {
          event.preventDefault()
          this.querySelector('button').click()
        } else if (event.target.type === 'checkbox' && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) {
          event.preventDefault()
          const boxes = [...event.target.closest('fieldset').querySelectorAll('input')]
          const delta = ['ArrowUp','ArrowLeft'].includes(event.key) ? -1 : 1
          boxes[(boxes.indexOf(event.target)+delta+boxes.length)%boxes.length].focus()
        }
      }
      return html`<div class="surface-questions" @keydown=${key}>
        ${questions.map((q,i)=>html`<fieldset class="surface-options stack" @change=${change}>
          <legend>${i+1}. ${q.question}</legend><small>${q.multiple?'可多选':'单选'}</small>
          ${q.choices.map((value,index)=>html`<label><input type=${q.multiple?'checkbox':'radio'} name=${this.group+i} value=${index}>
            <span>${value}</span>${index===q.recommended ? html`<span class="pill">推荐</span>` : nothing}</label>`)}
          <label><input data-other type=${q.multiple?'checkbox':'radio'} name=${this.group+i}>其他（自己写）</label>
          <textarea class="box-input" hidden rows="2" maxlength="1500" aria-label=${`第 ${i+1} 题补充`} placeholder="填写你的回答"></textarea>
        </fieldset>`)}
        <div class="actions">${this.button('提交回答',read)}${this.button('跳过，按你的判断',()=>({skip:true}))}</div>
      </div>`
    }
    options(c) {
      if(c.questions) return this.clarification(c.questions)
      const read = () => {
        const indexes = Array.from(this.querySelectorAll('input:checked'), el => Number(el.value))
        const note = this.querySelector('textarea')
        const supplement = note?.value ?? ''
        if (!indexes.length && !supplement.trim()) return (note ?? this.querySelector('input')).focus()
        return {indexes, supplement}
      }
      return html`<fieldset class="stack surface-options">
        <legend>${c.question}</legend>
        <small>${c.review ? '单选，进入详情核对后再提交' : c.multiple ? '可多选，也可以自己补充' : '单选，也可以自己补充'}</small>
        ${c.choices.map((value, index) => html`<label><input type=${c.multiple ? 'checkbox' : 'radio'} name=${this.group} value=${index}><span>${value}</span></label>`)}
        ${c.review ? nothing : input('补充说明（可选）')}
        ${this.button(c.review ? '核对选择' : '填入回复', read)}
      </fieldset>`
    }
    task(c) {
      if (c.mode === 'inspect') return this.button(c.attention ? '定位问题' : '查看详情')
      if (c.mode !== 'edit') return nothing
      return html`<details><summary>调整步骤</summary>${input('希望这一步怎样调整？')}
        <div class="actions">${this.button('加入修改意见',()=>this.readText('text'))}
        ${this.button('删除这一步',()=>({remove:true}))}</div></details>`
    }
    addStep() {
      return html`<details class="surface-add"><summary>＋ 添加一步</summary>${input('新增步骤的内容和位置')}
        ${this.button('加入修改意见',()=>this.readText('text'))}
        ${this.proposal ? html`<small role="status">${this.proposal} · 待修改方案</small>` : nothing}</details>`
    }

    nidoDraft(c) {
      const title = c.title || '草稿计划'
      return html`<section class="nc-box" data-nc="NidoDraft">
        <div class="nc-head"><h3>${title}</h3>${c.subtitle ? html`<small>${c.subtitle}</small>` : nothing}</div>
        <p class="nc-lead">${c.goal}</p>
        ${c.criteria.length ? html`<div class="nc-subhead">完成标准</div><ul class="nc-list">${c.criteria.map(x => html`<li><span class="nc-mark">○</span><span>${x}</span></li>`)}</ul>` : nothing}
        ${c.steps?.length ? html`<details class="nc-details"><summary>拟执行步骤 · ${c.steps.length} 步</summary><ol class="nc-steps">${c.steps.map((s, i) => html`<li><span class="nc-num">${String(i+1).padStart(2,'0')}</span><div><b>${s.title}</b>${s.detail ? html`<small>${s.detail}</small>` : nothing}</div></li>`)}</ol></details>` : nothing}
        ${c.assumptions ? html`<p class="nc-note">${c.assumptions}</p>` : nothing}
        ${this.proposal ? html`<p class="nc-note" role="status">${this.proposal}</p>` : nothing}
        ${!c.readonly ? html`<div class="nc-foot">
          <span>${this.button('删除草稿', () => ({op:'delete'}), 'nc-btn nc-danger')}</span>
          <div class="nc-right">${this.button('修改方案', () => ({op:'revise'}), 'nc-btn')}${c.canConfirm ? this.button('确认规划', () => ({op:'confirm'}), 'nc-btn nc-primary') : nothing}</div>
        </div>` : nothing}
      </section>`
    }
    nidoDecision(c) {
      if (c.questions) return this.clarification(c.questions)
      const name = this.group
      const read = () => {
        const indexes = Array.from(this.querySelectorAll('input.nc-opt-radio:checked'), el => Number(el.value))
        const note = this.querySelector('textarea.nc-note-input')?.value ?? ''
        if (!indexes.length) return (this.querySelector('input.nc-opt-radio') || this).focus()
        if (note.trim().length > 1000) return this.querySelector('textarea.nc-note-input')?.focus()
        return { indexes: indexes.slice(0, 1), supplement: c.allowNote ? note.trim() : '' }
      }
      return html`<fieldset class="nc-fieldset" data-nc="NidoDecision">
        <legend>${c.question}</legend>
        ${(c.paused || c.continuing) ? html`<div class="nc-scope">${c.paused ? html`<div><span>暂停</span><b>${c.paused}</b></div>` : nothing}${c.continuing ? html`<div><span>可继续</span><b>${c.continuing}</b></div>` : nothing}</div>` : nothing}
        <div class="nc-opts">${c.options.map((o, i) => html`<label class="nc-opt">
          <input class="nc-opt-radio" type="radio" name=${name} value=${i}>
          <div><b>${o.label}</b>${o.note ? html`<small>${o.note}</small>` : nothing}</div>
        </label>`)}</div>
        ${c.allowNote ? html`<textarea class="box-input nc-note-input" rows="2" maxlength="1000" placeholder="补充说明（可选）"></textarea>` : nothing}
        <div class="nc-foot nc-end">${this.button(c.submitLabel || '确认选择', read, 'nc-btn nc-primary')}</div>
      </fieldset>`
    }
    nidoTimeline(c) {
      return html`<section class="nc-box" data-nc="NidoTimeline">
        <div class="nc-head"><h3>${c.title}</h3></div>
        ${c.note ? html`<p class="nc-note">${c.note}</p>` : nothing}
        ${c.items.map(item => {
          const start = Math.max(0, Math.min(100, Number(item.start)))
          const end = Math.max(start, Math.min(100, Number(item.end)))
          const width = Math.max(0, end - start)
          return html`<div class="nc-tl-row">
            <div class="nc-tl-label">${item.label}${item.detail ? html`<small>${item.detail}</small>` : nothing}</div>
            <div class="nc-tl-track"><i class=${item.highlight ? 'nc-tl-bar hl' : 'nc-tl-bar'} style=${`left:${start}%;width:${Math.max(width, 2)}%`}></i><b class=${item.highlight ? 'nc-tl-dot hl' : 'nc-tl-dot'} style=${`left:${end}%`}></b></div>
            <div class="nc-tl-val">${item.value || ''}</div>
          </div>`
        })}
      </section>`
    }
    nidoArtifact(c) {
      return html`<section class="nc-box" data-nc="NidoArtifact">
        <div class="nc-doc-head">
          <svg width="26" height="30" viewBox="0 0 28 32" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M3 1h14l8 8v21H3Z"/><path d="M17 1v8h8" fill="none"/></svg>
          <div><h3>${c.title}</h3>${c.detail ? html`<small>${c.detail}</small>` : nothing}</div>
        </div>
        <div class="nc-excerpt">${c.excerpt}</div>
        ${c.interactive ? html`<div class="nc-foot nc-end">${this.button(c.actionLabel || '预览成果', () => ({}), 'nc-btn')}</div>` : nothing}
      </section>`
    }
    nidoCriteria(c) {
      const labelFor = s => s === 'passed' ? '已核对' : s === 'failed' ? '未通过' : '需本人判断'
      const markFor = s => s === 'passed' ? '✓' : s === 'failed' ? '✕' : '!'
      return html`<section class="nc-box" data-nc="NidoCriteria">
        ${c.title ? html`<div class="nc-head"><h3>${c.title}</h3></div>` : nothing}
        <ul class="nc-check-list">${c.items.map(it => html`<li><span class=${`nc-check-mark ${it.state}`}>${markFor(it.state)}</span><span class="nc-check-label">${it.label}</span><small>${labelFor(it.state)}</small></li>`)}</ul>
        ${c.feedback ? html`<textarea class="box-input nc-feedback" rows="2" maxlength="2000" placeholder="退回意见（退回时填写）"></textarea>` : nothing}
        ${c.feedback || c.submitLabel ? html`<div class="nc-foot nc-end">${this.button(c.submitLabel || '打开核对', () => {
          const v = this.querySelector('textarea.nc-feedback')?.value?.trim() || ''
          return v ? { feedback: v } : {}
        }, 'nc-btn nc-primary')}</div>` : nothing}
      </section>`
    }
    nidoCompare(c) {
      return html`<section class="nc-box" data-nc="NidoCompare">
        <div class="nc-head"><h3>${c.title}</h3></div>
        ${c.note ? html`<p class="nc-note">${c.note}</p>` : nothing}
        ${c.rows.map(r => {
          const max = Math.max(Number(r.before) || 0, Number(r.after) || 0, 1)
          const bw = Math.max(0, Math.min(100, (Number(r.before) || 0) / max * 100))
          const aw = Math.max(0, Math.min(100, (Number(r.after) || 0) / max * 100))
          return html`<div class="nc-cmp-row">
            <span class="nc-cmp-label">${r.label}</span>
            <div class="nc-cmp-bars"><i class="nc-cmp-b before" style=${`width:${bw}%`}></i><i class="nc-cmp-b after" style=${`width:${aw}%`}></i></div>
            <span class="nc-cmp-nums">${r.beforeText || r.before} → <b>${r.afterText || r.after}</b></span>
          </div>`
        })}
        ${c.stats?.length ? html`<div class="nc-kv">${c.stats.map(s => html`<div><span>${s.label}</span><b>${s.value}</b></div>`)}</div>` : nothing}
      </section>`
    }
    nidoForm(c) {
      const submit = () => {
        const values = {}
        for (const f of c.fields) {
          const el = this.querySelector(`[data-nf="${f.id}"]`)
          const val = el ? String(el.value || '').trim() : ''
          if (f.required && !val) return el?.focus()
          values[f.id] = val.slice(0, 1000)
        }
        return { values }
      }
      return html`<section class="nc-box" data-nc="NidoForm">
        ${c.title ? html`<div class="nc-head"><h3>${c.title}</h3></div>` : nothing}
        <div class="nc-form-grid">${c.fields.map(f => html`<label class="nc-field"><span>${f.label}${f.required ? ' *' : ''}</span><input class="box-input" data-nf=${f.id} maxlength="1000" placeholder=${f.placeholder || ''}></label>`)}</div>
        <div class="nc-foot nc-end">${this.button(c.submitLabel || '提交补充', submit, 'nc-btn nc-primary')}</div>
      </section>`
    }
    render() {
      const c = this.controller?.props
      if (!c) return nothing
      const type = this.context.componentModel.type
      this.dataset.widget = type
      clearTimeout(this.clock)
      if (this.isConnected && (c.live || type === 'HiveLog' && c.items.some(item=>item.status==='进行中' && item.startedAt)))
        this.clock = setTimeout(()=>this.requestUpdate(), 1000)
      switch (type) {
        case 'NidoDraft': return this.nidoDraft(c)
        case 'NidoDecision': return this.nidoDecision(c)
        case 'NidoTimeline': return this.nidoTimeline(c)
        case 'NidoArtifact': return this.nidoArtifact(c)
        case 'NidoCriteria': return this.nidoCriteria(c)
        case 'NidoCompare': return this.nidoCompare(c)
        case 'NidoForm': return this.nidoForm(c)
        case 'HiveStep': return c.editable ? this.addStep() : html`<div class="small">· ${c.text}</div>`
        case 'HiveDiff': return html`<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${c.text}</pre>`
        case 'HiveTable': return html`<table><tbody>${c.rows.map(row => html`<tr>${row.map(value => html`<td>${value}</td>`)}</tr>`)}</tbody></table>`
        case 'HiveOptions': return this.options(c)
        case 'HiveLog': {
          const finished = c.items.filter(item => item.status !== '进行中')
          return html`<div class="surface-item">${c.items.filter(item => item.status === '进行中').map(log)}
            ${finished.length ? html`<details><summary>工作记录 · ${finished.length} 次</summary>${finished.map(log)}</details>` : nothing}</div>`
        }
        case 'HiveIssue': case 'HiveResult': case 'HiveTask':
          return html`<div class="surface-item">
            ${type === 'HiveTask' ? html`<span class=${c.attention ? 'pill amber' : 'pill neutral'}>${c.status}</span>` : nothing}
            <div class="grow"><b>${c.title}</b>${c.detail ? html`<small>${c.detail}</small>` : nothing}
              ${this.proposal ? html`<small class="surface-pending" role="status">${this.proposal} · 待修改方案</small>` : nothing}</div>
            ${type === 'HiveTask' ? this.task(c) : c.interactive ? this.button(type === 'HiveResult' ? '预览成果' : '打开核对') : nothing}
            ${c.live ? log({...c.live,status:'进行中'}) : nothing}
            ${c.feedback ? html`<details class="surface-feedback"><summary>填写复核意见</summary>${input('说明希望修改的地方')}
              ${this.button('带入退回意见',()=>this.readText('feedback'))}</details>` : nothing}
          </div>`
        default: throw Error('INVALID_COMPONENT')
      }
    }
  }
  const widgets = Array.from(catalog.components.values(), api => ({
    ...api, tagName: `a2ui-${api.name.toLowerCase()}`, element: class extends TaskElement {},
  }))
  return new Catalog(catalog.id, definition.protocolVersion, widgets)
}
