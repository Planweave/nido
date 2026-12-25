import {Device} from '../src/remote-wire.ts'

const page=document.querySelector('#page'),status=document.querySelector('#status')
let device,db,busy=false,poll,view
function el(tag,text='',cls='',parent=page){
  const e=document.createElement(tag);e.textContent=text;e.className=cls;parent.append(e);return e
}
function button(text,fn,cls='',parent){
  const b=el('button',text,cls,parent);b.onclick=()=>{if(!busy)fn()};return b
}
function field(tag,label,parent=page){
  const wrap=el('label',label,'',parent),input=el(tag,'','',wrap)
  input.autocomplete='off';input.spellcheck=false;return input
}
function clear(message){clearTimeout(poll);page.replaceChildren();status.textContent=message}
function persist(value){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('device','readwrite'),store=tx.objectStore('device')
    if(value)store.put(value,'current');else store.delete('current')
    tx.oncomplete=resolve;tx.onabort=reject
  })
}
function forget(){
  if(!confirm('移除此浏览器的配对？如需撤销授权，请在电脑设置中操作。'))return
  void persist(null).then(()=>{device=view=null;start()}).catch(()=>{status.textContent='无法清除本机凭据'})
}
function start(){
  clear('需要配对');el('h1','连接你的电脑')
  el('p','在电脑的「设置 → 远程访问」生成邀请。请只在可信页面粘贴。')
  const name=field('input','设备名称');name.value='手机';name.maxLength=32
  const invite=field('textarea','一次性邀请');invite.id='invite'
  button('申请连接',async()=>{
    if(!name.value.trim() || !invite.value.trim()){status.textContent='请填写设备名称和邀请';return}
    busy=true
    try{
      const token=invite.value.trim();invite.value=''
      device=await Device.join(token,name.value.trim())
      await persist(device.saved)
      clear('等待电脑授权');el('h1','核对设备指纹');el('code',device.id.slice(0,16))
      el('p','请确认电脑上显示相同的指纹，再授权连接。')
      button('重新配对',forget,'quiet')
      const until=Date.now()+300000
      const check=async()=>{
        const current=device
        try{const result=await current.read();if(current===device)home(result)}
        catch{if(current!==device)return
          if(Date.now()<until)poll=setTimeout(check,1500);else offline()}
      }
      poll=setTimeout(check,1000)
    }catch{status.textContent='请求未确认，请核对地址或重新邀请'}finally{busy=false}
  },'primary')
}
function routes(){
  const details=el('details');el('summary','连接方式与设备','',details)
  const select=field('select','入口',details)
  for(const [value,label] of [['direct','直连'],['ssh','已有 SSH 隧道'],['relay','加密中转']])el('option',label,'',select).value=value
  select.value=device.saved.mode
  const addr=field('input','客户端访问地址',details);addr.value=device.endpoint
  button('核对身份并切换',()=>load(()=>device.switchTo(select.value,addr.value.trim())),'',details)
  button('恢复配对时的入口',()=>load(()=>device.restore()),'',details)
  button('移除本机配对',forget,'quiet',details)
}
function offline(stale=false){
  clear('未确认');el('h1',stale?'内容已变化，请重新核对':'无法确认电脑上的状态')
  el('p','可能已在其他设备处理、连接已断开，或授权失效。不会自动重复提交。')
  button('刷新进度',()=>load(),'primary');routes()
}
async function load(fn=()=>device.read(),message=''){
  if(busy)return
  busy=true;status.textContent='正在核对…'
  try{const result=await fn();await persist(device.saved);home(result,message)}
  catch(e){offline(e.message==='STALE')}
  finally{busy=false}
}
function home(data,message=''){
  view=data;clear(message||('已回读 · '+(data.write?'可处理':'仅查看')))
  const items=data.plans.flatMap(p=>p.items.map(item=>[p,item]))
  el('h1',items.length?`今天 · ${items.length} 件事等你`:'今天 · 没有待办')
  for(const [p,item] of items){
    const b=button('',()=>detail(p,item),item.kind)
    el('small',p.title+' · '+({decision:'拍板',signoff:'验收',desktop:'回电脑'})[item.kind],'',b)
    el('div',item.title,'',b)
  }
  el('h2','全部计划')
  if(!data.plans.length)el('p','暂无可查看的计划。')
  for(const p of data.plans){const row=el('section',p.title);el('div',p.progress,'',row)}
  button('刷新进度',()=>load(),'quiet');routes()
}
function detail(p,item){
  clear(p.title);button('‹ 今天',()=>home(view),'quiet');el('h1',item.title)
  const submit=(action,values,message)=>load(()=>device.act({...item.ref,action,...values}),message)
  if(item.kind==='decision'){
    el('p',item.basis||'此步骤等待你的选择。')
    for(const line of item.evidence)el('section',line)
    let choice
    const list=item.choices.map((name,i)=>{
      const b=button('',()=>{choice=name;for(const e of list)e.setAttribute('aria-pressed',String(e===b));send.disabled=false})
      el('div',name,'',b);if(item.effects[i])el('small',item.effects[i],'',b);b.disabled=!view.write;return b
    })
    const send=button('确认选择',()=>submit('choose',{choice},'已回读 · 已选择'),'primary');send.disabled=true
  }else if(item.kind==='signoff'){
    el('article',item.preview);el('p','签收仅确认此版本，不会对外发送。')
    if(view.write){
      button('签收此版本',()=>submit('sign',{},'已签收 · 未发送'),'primary')
      const note=field('textarea','退回意见');note.maxLength=300
      button('附意见退回',()=>{
        if(!note.value.trim()){note.focus();status.textContent='请填写退回意见';return}
        submit('return',{note:note.value.trim()},'已回读 · 已退回')
      })
    }
  }else el('p','请在电脑上查看完整材料并处理。')
  if(!view.write)el('p','此设备仅可查看，请在电脑上处理。')
  button('稍后处理',()=>home(view),'quiet')
}
async function init(){
  if(!isSecureContext || !crypto.subtle)throw Error()
  const request=indexedDB.open('nido-device',1)
  request.onupgradeneeded=()=>request.result.createObjectStore('device')
  const read=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=reject})
  db=await read(request)
  const saved=await read(db.transaction('device').objectStore('device').get('current'))
  if(!saved)return start()
  device=new Device(saved);await load()
}
init().catch(()=>clear('请使用可信 HTTPS 或回环地址，并允许本地存储'))
