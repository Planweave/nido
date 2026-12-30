import {decode,renderFrame} from './a2ui.js'
import {permission,allowModels} from './ai-settings.js'
const labels={queued:'排队中',editing:'修改中',verifying:'独立复验中',ready:'检查通过，待签收',accepted:'已签收',returned:'已退回',drift:'副本已变化，证据失效',failed:'测试未通过',unverified:'未验证',cancelled:'已停止',interrupted:'上次任务中断',unchanged:'未产生改动'}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`)
const button=(op,label)=>`<button type="button" class="btn" data-code-op="${op}">${label}</button>`
export function attachCode(panel,service){
  if(!panel||!service.codeStart)return
  const content=panel.querySelector('section'),status=panel.querySelector('[role=status]')
  let run,epoch=0
  const error=e=>{status.textContent=e.message}
  const fields=()=>{
    if(service.codeAvailable===false){
      content.textContent='当前平台未启用隔离代码执行。'
      return
    }
    content.innerHTML=`<div class="stack"><label>本地 Git 仓库<input class="box-input" data-repo placeholder="仓库绝对路径"></label>
    <label>修改目标<textarea class="box-input" data-task maxlength="8000"></textarea></label>
    <label>允许读取和改写的文件<textarea class="box-input" data-paths placeholder="每行一个相对路径，可新增文本文件"></textarea></label>
    <label>本次 Token 上限<input data-limit type="number" value="300000" min="1" max="300000"></label>
    <small>只复制已提交的 HEAD，未提交内容不会带入。仅支持小型纯文本仓库，凭据文件、二进制和链接会阻断。</small>
    ${button('start','核对并授权')}<div data-history></div></div>`
    const history=content.querySelector('[data-history]')
    service.codeEvidence({}).then(rows=>{history.innerHTML=rows.map(r=>`<div>${button('open-'+esc(r.runId),esc(labels[r.state]))} ${esc(r.task.slice(0,48))} · 第 ${r.attempt} 次</div>`).join('')}).catch(error)
  }
  async function show(r){
    run=r;const generation=++epoch
    const active=['queued','editing','verifying'].includes(r.state)
    const review=['ready','unverified','failed'].includes(r.state)
    content.innerHTML=`<div class="stack"><div data-code-state><b>${esc(labels[r.state])} · ${r.changes.length} 个文件</b>
      <small>${esc(r.checks)} · ${r.usage??'未知'} Token · 第 ${r.attempt} 次</small></div>
      <p>${esc(r.task)}</p><small>${esc(r.directory)}</small>
      ${r.diff?`<details><summary>查看变更 · ${esc(r.changes.join('、'))}</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(r.diff)}</pre></details>`:''}
      ${r.testsChanged?'<label><input type="checkbox" data-reviewed disabled>测试文件已修改，请先展开查看</label>':''}
      ${active?button('stop','停止'):''}
      ${review&&r.diff?button('reverify','仅重新验证'):''}
      ${r.state==='ready'?button('accept','签收并保留副本'):''}
      ${!active&&!['returned','accepted','drift'].includes(r.state)?`<textarea class="box-input" data-feedback placeholder="填写退回意见"></textarea>${button('return','退回修改')}`:''}
      ${button('back','返回任务列表')}</div>`
    if(r.surface){
      try{
        const state=decode(r.surface)
        if(state.revision===r.version&&state.surfaceId==='code-'+r.runId){
          const block=document.createElement('div')
          renderFrame(block,state)
          content.querySelector('[data-code-state]').replaceChildren(block)
        }
      }catch{ /* Native escaped evidence remains available. */ }
    }
    const reviewed=content.querySelector('[data-reviewed]')
    if(reviewed)content.querySelector('details')?.addEventListener('toggle',e=>{if(e.target.open)reviewed.disabled=false})
    if(active)setTimeout(async()=>{
      if(generation!==epoch||!panel.isConnected||!panel.open)return
      try{const next=await service.codeEvidence({runId:r.runId});if(generation===epoch)await show(next)}catch(e){error(e)}
    },650)
  }
  async function authorize(task){
    const preview=await service.previewRoute(),r=preview.resolved.find(x=>x.purpose==='code')
    if(r.error)throw Error('请先在设置分配已启用且支持工具的代码模型')
    const ok=await allowModels([r],`修改代码 · ${task.repo}\n基线 ${task.base}\n${task.task}\n发送给 ${r.provider.label} / ${r.model.remoteId}（${r.provider.endpoint}）的文件范围：${task.paths.join('、')}。\n模型可能计费，上限 ${task.budget} Token，仅返回用量后才能判断超额。\n在临时副本离线运行 node --test，配置了 tsc --noEmit 时一并执行，每项超时 30 秒。缺少隔离能力或无法完成必需的类型检查时禁止签收。`)
    if(!ok)throw Error('已取消')
    return preview.revision
  }
  panel.ontoggle=()=>{++epoch;if(panel.open)fields()}
  panel.onclick=async event=>{
    const target=event.target,op=target.dataset.codeOp
    if(!op)return
    target.disabled=true;status.textContent=''
    try{
      if(op==='back'){++epoch;fields();return}
      if(op.startsWith('open-'))return await show(await service.codeEvidence({runId:op.slice(5)}))
      const requestId=crypto.randomUUID(),confirmed=true
      if(op==='start'){
        const repo=content.querySelector('[data-repo]').value.trim(),task=content.querySelector('[data-task]').value.trim(),paths=content.querySelector('[data-paths]').value.split('\n').map(s=>s.trim()).filter(Boolean),budget=Number(content.querySelector('[data-limit]').value)
        if(!repo||!task||!paths.length)throw Error('请填写仓库、目标和文件范围')
        const {base}=await service.codePreview({repo})
        const input={repo,task,paths,budget,base,requestId,confirmed}
        return await show(await service.codeStart({...input,revision:await authorize(input)}))
      }
      const {runId,digest,version}=run
      const meta={requestId,runId,digest,version,confirmed,action:op,reviewedTests:!!content.querySelector('[data-reviewed]')?.checked}
      if(op==='stop')return await show(await service.codeStop(meta))
      if(op==='return'){
        meta.feedback=content.querySelector('[data-feedback]').value.trim()
        if(!meta.feedback)throw Error('请填写退回意见')
        meta.revision=await authorize({...run,task:run.task+'\n'+meta.feedback})
      }else if(!await permission(op==='accept'?'记录签收并保留副本，不提交也不合并。':'仅在同一快照的临时副本中离线复验，不调用模型。'))return
      await show(await service.codeReview(meta))
    }catch(e){error(e)}finally{target.disabled=false}
  }
}
