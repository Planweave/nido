import { app, BrowserWindow, dialog, Menu, nativeImage, safeStorage, screen, session, shell, Tray } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startHost } from './host.mjs'
import { fitBounds, isBoard, lifecycle } from './policy.mjs'
import { bindPanels } from './panels.mjs'
import { createVault } from './vault.mjs'

const mac = process.platform === 'darwin'
const isolated = !!process.env.HIVE_HOME
const home = isolated ? resolve(process.env.HIVE_HOME) : join(app.getPath('appData'),mac?'Hive':'Nido')
const profile = join(home,'electron')
const boundsFile = join(profile,'window.json')
const icon = join(import.meta.dirname,'runtime/web/nido.png')
mkdirSync(profile,{recursive:true,mode:0o700})
app.setName('Nido')
app.setPath('userData',profile)
app.setPath('sessionData',profile)
let win, tray, host, controller, loading, quitting=false, warned=false

function displays() {
  const first=screen.getPrimaryDisplay()
  return [first,...screen.getAllDisplays().filter(d=>d.id!==first.id)].map(d=>d.workArea)
}
function savedBounds() {
  try { return JSON.parse(readFileSync(boundsFile,'utf8')) } catch { return null }
}
function remember() {
  if(!win || win.isDestroyed() || win.isMinimized())return
  try { writeFileSync(boundsFile,JSON.stringify(win.getNormalBounds()),{mode:0o600}) } catch { /* optional */ }
}
function show() {
  if(!win || win.isDestroyed() || quitting)return
  if(win.isMinimized())win.restore()
  if(!win.isVisible())win.show()
  win.focus()
}
function minimizeOrHide(hide) {
  remember()
  if(hide)win.hide()
  else {
    win.minimize()
    if(!warned){
      warned=true
      void dialog.showMessageBox({message:'窗口已最小化，可从任务栏恢复。',detail:'当前桌面无法保证托盘可用。任务仍在后台运行，选择「退出 Nido」可停止服务。'})
    }
  }
}
async function prompt(kind) {
  const close=kind==='close'
  const {response}=await dialog.showMessageBox({
    type:'question',defaultId:0,cancelId:0,noLink:true,
    message:close?'关闭窗口后继续运行？':'退出 Nido？',
    detail:close?'已授权任务仍可能消耗模型额度，已开启的远程连接不会断开。点击应用图标可恢复窗口。':
      '有任务在执行、远程访问已开启或状态暂时无法确认。退出会停止执行并断开连接。',
    buttons:['取消',close?'继续后台运行':'关闭窗口',close?'转到退出':'确认退出'],
  })
  return ['cancel','background','quit'][response]
}
async function stop() {
  if(quitting)return
  quitting=true
  remember()
  tray?.destroy()
  await host?.stop()
  app.quit()
}
function menus() {
  const open={label:'打开 Nido',click:controller.open}
  const quit={label:'退出 Nido',accelerator:'CmdOrCtrl+Q',click:controller.quit}
  const actions=[open,{label:'关闭窗口',accelerator:'CmdOrCtrl+W',click:()=>BrowserWindow.getFocusedWindow()?.close()},
    {type:'separator'},quit]
  const menu=Menu.buildFromTemplate([
    {label:'Nido',submenu:mac?[{role:'about'},{type:'separator'},{role:'hide'},{role:'hideOthers'},{role:'unhide'},...actions]:actions},
    {role:'editMenu'},
    {label:'窗口',submenu:[{role:'minimize'},{label:'最大化 / 还原',click:()=>win.isMaximized()?win.unmaximize():win.maximize()},
      {role:'togglefullscreen'}]},
  ])
  Menu.setApplicationMenu(menu)
  if(mac)return
  try {
    tray=new Tray(nativeImage.createFromPath(icon).resize({width:24,height:24}))
    tray.setToolTip('Nido')
    tray.setContextMenu(Menu.buildFromTemplate([open,quit]))
    tray.on('click',controller.open)
  }catch{tray?.destroy();tray=undefined}
}

async function start() {
  const vault=isolated?null:createVault({home,platform:process.platform,safeStorage})
  host=startHost({home,isolated,vault,node:join(import.meta.dirname,'bin',process.platform==='win32'?'node.exe':'node'),
    entry:join(import.meta.dirname,'runtime/daemon/main.js')})
  const link=await host.ready
  const origin=new URL(link).origin
  controller=lifecycle({
    show,stop,prompt,needsWarning:host.needsWarning,background:minimizeOrHide,
    // A Linux StatusNotifierItem may be accepted even when no panel renders it.
    canHide:()=>mac || (process.platform==='win32' && !!tray && !tray.isDestroyed()),
  })
  menus()
  const profileSession=session.defaultSession
  // The result viewer copies plain text. Clipboard reads and other permissions stay denied.
  const mayCopy=(contents,permission,details)=>permission==='clipboard-sanitized-write' &&
    win && !win.isDestroyed() && contents===win.webContents && details.isMainFrame &&
    isBoard(details.requestingUrl,origin)
  profileSession.setPermissionRequestHandler((contents,permission,callback,details)=>callback(!!mayCopy(contents,permission,details)))
  profileSession.setPermissionCheckHandler((contents,permission,_origin,details)=>!!mayCopy(contents,permission,details))
  profileSession.on('will-download',event=>event.preventDefault())
  const area=displays()
  const bounds=fitBounds(savedBounds(),area)
  win=new BrowserWindow({...bounds,minWidth:Math.min(900,bounds.width),minHeight:Math.min(600,bounds.height),
    title:'Nido',icon,show:false,autoHideMenuBar:true,
    webPreferences:{nodeIntegration:false,sandbox:true,contextIsolation:true,webviewTag:false,
      preload:join(import.meta.dirname,'preload.cjs')},
  })
  bindPanels(win,origin,vault)
  const wc=win.webContents
  const external=raw=>{
    const u=URL.parse(raw)
    if(u && ['https:','http:'].includes(u.protocol) && u.origin!==origin && !u.username && !u.password)
      void shell.openExternal(u.href).catch(()=>{})
  }
  wc.setWindowOpenHandler(({url})=>{external(url);return {action:'deny'}})
  wc.on('will-navigate',(e,url)=>{ if(!isBoard(url,origin)){e.preventDefault();external(url)} })
  wc.on('will-redirect',e=>e.preventDefault())
  win.on('close',e=>{if(!quitting){e.preventDefault();void controller.close()}})
  // Windows can cancel a logout after query-session-end. Only the final event is binding.
  win.on('session-end',()=>{quitting=true;void host.stop()})
  win.on('closed',()=>{if(!quitting)void stop()})
  screen.on('display-removed',()=>{
    if(!win.isDestroyed() && !win.isFullScreen() && !win.isMaximized())win.setBounds(fitBounds(win.getBounds(),displays()))
  })
  host.exited.then(()=>{
    if(quitting)return
    quitting=true
    win.destroy()
    dialog.showErrorBox('Nido 本机服务已停止','无法继续读取或执行计划，请重新打开 Nido。')
    app.quit()
  })
  wc.on('render-process-gone',()=>{
    if(!quitting && !loading)void load(false)
  })
  async function load(initial=true) {
    loading=true
    try { await win.loadURL(link);if(initial)show() }
    catch { if(!quitting){dialog.showErrorBox('无法加载 Nido','请重新打开应用。');await stop()} }
    finally { loading=false }
  }
  if(!isolated && mac && !existsSync(boundsFile))await dialog.showMessageBox({message:'首次使用 Electron 桌面版',
    detail:'已保存的计划仍在本机。旧版窗口中未发送的草稿不会自动迁移。切换版本前请完全退出另一个版本。'})
  await load()
}

if(!app.requestSingleInstanceLock())app.quit()
else {
  app.on('second-instance',()=>controller?.open())
  app.on('activate',()=>controller?.open())
  app.on('before-quit',e=>{
    if(!quitting){e.preventDefault();if(controller)void controller.quit();else void stop()}
  })
  app.whenReady().then(start).catch(async err=>{
    if(quitting)return
    dialog.showErrorBox('无法启动 Nido',err.message)
    await stop()
  })
}
