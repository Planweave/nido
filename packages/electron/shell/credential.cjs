const { ipcRenderer }=require('electron')
// Isolated file-only window; neither IPC nor the value is exposed to the board.
addEventListener('DOMContentLoaded',()=>{
  const input=document.getElementById('key')
  document.getElementById('endpoint').textContent=new URLSearchParams(location.search).get('endpoint')
  const save=()=>{
    if(!input.value.trim())return input.focus()
    ipcRenderer.send('nido:credential',input.value)
    input.value=''
  }
  document.getElementById('save').onclick=save
  document.getElementById('cancel').onclick=()=>window.close()
  addEventListener('keydown',e=>{
    if(e.key==='Escape')window.close()
    if(e.key==='Enter'&&e.target===input&&!e.isComposing)save()
  })
})
