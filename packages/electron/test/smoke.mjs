// Real Electron and real daemon, with an empty temporary profile and no external calls.
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,existsSync,readFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const requireTool=createRequire(new URL('../tools/package.json',import.meta.url))
const { _electron }=requireTool('playwright')
const home=mkdtempSync(join(tmpdir(),'nido-smoke-'))
const executablePath=process.argv[2] || requireTool('electron')
const args=process.argv[2]?[]:[resolve('dist/electron/app')]
const env={...process.env,HIVE_HOME:home}
delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app=await _electron.launch({executablePath,args,env,timeout:20000})
  const page=await app.firstWindow({timeout:15000});page.setDefaultTimeout(9000)
  // Older boards open a separate create page; the current empty state has the field inline.
  const draft=page.locator('#createInput')
  const create=page.locator('button#create[data-a="goNew"]')
  await draft.or(create).first().waitFor({state:'visible'})
  if(!await draft.isVisible())await create.click()
  await draft.fill('核对关窗后原文保留')
  assert.deepEqual(await page.evaluate(()=>[typeof window.require,typeof window.nidoDesktop?.postMessage]),['undefined','function'])
  assert.ok(await page.evaluate(()=>window.nidoDesktop.postMessage({type:'credential',id:'demo',endpoint:'https://example.invalid'}).then(()=>false,()=>true)))
  assert.equal(await page.evaluate(()=>window.hiveService.info().then(r=>r.source)),'Nido · 本机')
  const win=await app.browserWindow(page)
  const savePath=join(home,'sample.md')
  await app.evaluate(({dialog},{home,savePath})=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[home]})
    dialog.showSaveDialog=async()=>({canceled:false,filePath:savePath})
  },{home,savePath})
  assert.equal(await page.evaluate(()=>window.nidoDesktop.postMessage({type:'folder'})),home)
  await page.evaluate(()=>window.nidoDesktop.postMessage({type:'save',name:'sample.md',text:'隔离成果'}))
  assert.equal(readFileSync(savePath,'utf8'),'隔离成果')
  console.log('PASS: sandboxed renderer, denied credential access, folder and save via simulated dialog selections')
  const closeAndWait=async()=>{
    await win.evaluate(w=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('关窗未收到隐藏或最小化事件')),5000)
      const done=()=>{clearTimeout(timer);w.off('hide',done);w.off('minimize',done);resolve()}
      w.once('hide',done);w.once('minimize',done);w.close()
    }))
    // A hidden renderer suspends animation frames, so do not poll the DOM here.
    assert.ok(await win.evaluate(w=>!w.isVisible() || w.isMinimized()))
  }
  const transition=(event,method,...args)=>win.evaluate((w,{event,method,args})=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('未收到窗口事件 '+event)),8000)
    w.once(event,()=>{clearTimeout(timer);resolve()})
    w[method](...args)
  }),{event,method,args})
  // Test minimize before changing macOS Spaces: AppKit can ignore minimize while leaving fullscreen.
  await transition('minimize','minimize')
  await app.evaluate(({app,BrowserWindow})=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('未收到恢复事件')),8000)
    BrowserWindow.getAllWindows()[0].once('restore',()=>{clearTimeout(timer);resolve()})
    app.emit('activate')
  }))
  await page.waitForFunction(()=>!document.hidden)
  console.log('PASS: minimize, activate')
  await app.evaluate(({dialog})=>{ dialog.showMessageBox=async()=>({response:1}) })
  await closeAndWait()
  const second=spawn(executablePath,args,{env,stdio:'ignore'})
  const timer=setTimeout(()=>second.kill(),12000)
  const [code]=await once(second,'exit');clearTimeout(timer);assert.equal(code,0)
  await page.waitForFunction(()=>!document.hidden)
  assert.equal(await draft.inputValue(),'核对关窗后原文保留')
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1)
  assert.equal(await page.evaluate(()=>window.hiveService.info().then(r=>r.source)),'Nido · 本机')
  await page.screenshot({path:'dist/electron/window.png',scale:'css'})
  if(!await win.evaluate(w=>w.isMaximized()))await transition('maximize','maximize')
  await transition('unmaximize','unmaximize')
  console.log('PASS: maximize, restore')
  await closeAndWait()
  const hostState=()=>readFileSync(join(home,'data/daemon.json'),'utf8')
  const before=hostState()
  await win.evaluate(w=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('渲染进程未恢复')),10000)
    w.webContents.once('did-finish-load',()=>{clearTimeout(timer);resolve()})
    w.webContents.forcefullyCrashRenderer()
  }))
  assert.ok(before===hostState(),'renderer recovery must not start a second service')
  assert.ok(await win.evaluate(w=>w.webContents.executeJavaScript('!!window.nidoDesktop')))
  assert.ok(await win.evaluate(w=>!w.isVisible()||w.isMinimized()),'background recovery must not reopen the window')
  await app.evaluate(({app})=>app.emit('activate'))
  console.log('PASS: background renderer recovered with the same daemon and stayed hidden')
  const permissions=await win.evaluate(w=>w.webContents.executeJavaScript(`Promise.all(['clipboard-write','clipboard-read'].map(async name=>(await navigator.permissions.query({name})).state))`))
  console.log('Clipboard permissions:',permissions)
  await win.evaluate(w=>w.emit('query-session-end',{},{}))
  await win.evaluate(w=>w.webContents.executeJavaScript('window.hiveService.info().then(()=>true)'))
  assert.ok(existsSync(join(home,'data/daemon.json')),'a session-end query may be cancelled')
  assert.deepEqual(permissions,['granted','denied'])
  await transition('enter-full-screen','setFullScreen',true)
  await transition('leave-full-screen','setFullScreen',false)
  console.log('PASS: enter/leave full screen, session-end query does not stop the service')
  await app.close();app=null
  assert.equal(existsSync(join(home,'data/daemon.json')),false)
  console.log('PASS: isolated Electron, native window restore, second instance, draft, bridge isolation, daemon shutdown')
}finally{
  if(app)await app.close().catch(()=>{})
  rmSync(home,{recursive:true,force:true})
}
