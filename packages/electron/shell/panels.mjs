import { BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isBoard,parseAction } from './policy.mjs'

function enterSecret(parent,endpoint) {
  const url=pathToFileURL(join(import.meta.dirname,'credential.html'))
  url.searchParams.set('endpoint',endpoint)
  const modal=new BrowserWindow({parent,modal:true,width:490,height:268,resizable:false,show:false,
    webPreferences:{preload:join(import.meta.dirname,'credential.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false}})
  modal.removeMenu()
  const wc=modal.webContents
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  wc.on('will-navigate',e=>e.preventDefault())
  return new Promise((resolve,reject)=>{
    function submit(event,value) {
      if(event.sender!==wc || event.senderFrame!==wc.mainFrame || wc.getURL()!==url.href) return
      resolve(value);modal.destroy()
    }
    ipcMain.on('nido:credential',submit)
    modal.once('closed',()=>{
      ipcMain.off('nido:credential',submit)
      reject(Error('已取消'))
    })
    modal.loadURL(url.href).then(()=>modal.show(),()=>modal.destroy())
  })
}

export function bindPanels(window,origin,vault) {
  let pending=false
  ipcMain.handle('nido:panel',async(event,message)=>{
    if(window.isDestroyed() || event.sender!==window.webContents || event.senderFrame!==event.sender.mainFrame ||
        !isBoard(event.senderFrame?.url,origin) || pending) throw Error('当前页面无法调用此操作')
    const req=parseAction(message)
    pending=true
    try {
      if(req.type==='folder') {
        const result=await dialog.showOpenDialog(window,{title:'选择给 AI 只读参考的文件夹',properties:['openDirectory']})
        return result.canceled?null:result.filePaths[0]
      }
      if(req.type==='save') {
        const result=await dialog.showSaveDialog(window,{defaultPath:req.name})
        if(result.canceled)return false
        await writeFile(result.filePath,req.text,'utf8')
        return true
      }
      if(!vault)throw Error('隔离模式不保存凭据')
      await vault.save(req,await enterSecret(window,req.endpoint))
      return true
    } finally {pending=false}
  })
  window.once('closed',()=>ipcMain.removeHandler('nido:panel'))
}
