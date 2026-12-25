export async function mountRemote(root,service){
  root.innerHTML=`<div class="nr">
    <p class="nr-state" aria-live="polite"></p>
    <div class="nr-modes"><button data-mode="direct">直连</button><button data-mode="ssh">SSH 隧道</button><button data-mode="relay">加密中转</button></div>
    <p id="nr-hint"></p>
    <div id="nr-start"><label>本机绑定地址<input id="nr-address" value="127.0.0.1"></label>
    <label>端口<input id="nr-port" type="number" min="0" max="65535" value="47818"></label>
    <label id="nr-network"><input type="checkbox"> 允许此私网地址接收加密请求</label>
    <button class="btn primary" data-op="start">启用受限入口</button></div>
    <div id="nr-live" hidden>
      <label id="nr-url">客户端访问地址<input placeholder="https://…" autocomplete="off"></label>
      <div id="nr-relay" hidden><label>中转主机凭据<input type="password" autocomplete="off"></label>
        <button class="btn" data-op="relay">连接中转</button><button class="btn" data-op="unrelay">断开中转</button></div>
      <button class="btn primary" data-op="invite">生成一次性邀请</button>
      <button class="btn" data-op="stop">关闭访问</button>
      <div id="nr-token" hidden><p>5 分钟内有效。请在可信的 Nido 手机页粘贴，勿发到群聊或日志。</p><textarea readonly aria-label="一次性邀请"></textarea><button class="btn" data-op="cancel">作废邀请</button></div>
      <div id="nr-pending" hidden><p></p><label><input type="checkbox"> 允许拍板、签收和退回</label>
        <button class="btn primary" data-op="approve">授权设备</button><button class="btn" data-op="cancel">拒绝</button></div>
    </div>
    <p id="nr-error" role="alert"></p><div id="nr-devices"></div>
  </div>`
  const q=s=>root.querySelector(s),address=q('#nr-address'),port=q('#nr-port'),url=q('#nr-url input'),key=q('#nr-relay input')
  const hints={direct:'默认仅本机。局域网或 VPN 可指定私网 IP；手机请使用自己信任的 HTTPS 入口。',ssh:'只用已有 SSH 转发。请先核验 SSH 主机，再填写客户端的回环地址和转发端口。',relay:'电脑主动连接自己的 HTTPS 中转。只转发密文；请从独立可信来源打开手机页。'}
  let mode='direct',state={},busy=false,expires=0,last=''
  function hideInvite(){q('#nr-token').hidden=true;q('textarea').value='';expires=0}
  function paint(next,reset=false){
    const changed=next.pending?.id!==state.pending?.id
    state=next
    q('.nr-state').textContent=!state.enabled?'已关闭 · 不接受连接':`受限入口 ${state.endpoint}${state.relay?' · 中转'+(state.online?'已连接':'等待响应'):''}`
    for(const el of root.querySelectorAll('[data-mode]'))el.setAttribute('aria-pressed',String(el.dataset.mode===mode))
    q('#nr-hint').textContent=hints[mode]
    q('#nr-start').hidden=state.enabled;q('#nr-live').hidden=!state.enabled
    address.disabled=mode!=='direct';q('#nr-network').hidden=mode!=='direct'
    q('#nr-relay').hidden=mode!=='relay';q('[data-op=unrelay]').hidden=!state.relay
    q('[data-op=relay]').hidden=key.parentElement.hidden=!!state.relay
    q('[data-op=invite]').disabled=mode==='relay'&&!state.relay
    if(reset)url.value=(mode==='relay'?state.relay:state.endpoint)||''
    if(changed)q('#nr-pending input').checked=false
    q('#nr-pending').hidden=!state.pending
    if(state.pending)q('#nr-pending p').textContent=`请核对 ${state.pending.name} 的设备指纹：${state.pending.id.slice(0,16)}。默认仅查看计划进度和短成果。`
    if(!state.enabled || state.pending || Date.now()>=expires)hideInvite()
    const devices=JSON.stringify(state.devices)
    if(devices===last)return
    last=devices;q('#nr-devices').replaceChildren()
    for(const d of state.devices??[]){
      const row=document.createElement('div'),btn=document.createElement('button')
      row.textContent=`${d.name} · ${d.id.slice(0,10)} · ${d.writable?'查看和处理':'仅查看'} `
      btn.className='btn';btn.dataset.op='revoke';btn.dataset.id=d.id;btn.textContent='撤销授权'
      row.append(btn);q('#nr-devices').append(row)
    }
  }
  async function run(action,params={}){
    if(busy)return
    busy=true
    if(action!=='status')q('#nr-error').textContent=''
    try{
      const result=await service.remote({action,...params})
      if(action==='invite'){
        expires=result.expires;q('#nr-token').hidden=false;q('textarea').value=result.invite;q('textarea').select()
      }else{
        if(action==='cancel'||action==='stop')hideInvite()
        paint(result,action!=='status'||!state.endpoint)
      }
    }catch{q('#nr-error').textContent='操作未确认，请核对入口地址、设备状态和端口后重试。'}
    finally{busy=false}
  }
  root.onclick=e=>{
    const btn=e.target.closest('button');if(!btn||busy)return
    e.preventDefault()
    const {mode:tab,op,id}=btn.dataset
    if(tab){mode=tab;key.value='';hideInvite();paint(state,true);return}
    if(op==='start')return run(op,{address:mode==='direct'?address.value.trim():'127.0.0.1',port:Number(port.value),network:mode==='direct'&&q('#nr-network input').checked})
    if(op==='relay'){const secret=key.value;key.value='';return run(op,{url:url.value.trim(),key:secret})}
    if(op==='invite')return run(op,{mode,url:url.value.trim()})
    if(op==='approve')return run(op,{id:state.pending.id,write:q('#nr-pending input').checked})
    if(op)return run(op,{id})
  }
  await run('status')
  const timer=setInterval(()=>{
    if(!root.isConnected){clearInterval(timer);return}
    if(!root.hidden && state.enabled)void run('status')
  },1500)
}
