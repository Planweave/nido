import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import '../daemon/build.mjs'

// Stage only the desktop runtime. The development toolchain and the workspace never ship.
const tools=createRequire(new URL('./tools/package.json',import.meta.url))
const mode=process.argv[2] || 'stage'
const root=resolve('dist/electron'), dir=join(root,'app')
const mac=process.platform==='darwin', win=process.platform==='win32'
if(process.config.variables.node_shared)throw Error('请用官方独立 Node.js 构建桌面版')
rmSync(dir,{recursive:true,force:true})
cpSync('packages/electron/shell',dir,{recursive:true})
cpSync('dist/connect/app',join(dir,'runtime'),{recursive:true})
mkdirSync(join(dir,'bin'))
copyFileSync(process.execPath,join(dir,'bin',win?'node.exe':'node'))
const license=[join(dirname(process.execPath),'LICENSE'),resolve(dirname(process.execPath),'../LICENSE'),join(dirname(process.execPath),'LICENSE.txt')].find(existsSync)
if(!license)throw Error('未找到 Node.js LICENSE，请使用官方 Node.js 发行包')
copyFileSync(license,join(dir,'bin','LICENSE'))
writeFileSync(join(dir,'package.json'),JSON.stringify({name:'nido',productName:'Nido',main:'main.mjs',type:'module',version:'0.3.0'}))
if(mac)execFileSync('swiftc',['-O','packages/electron/keychain.swift','-o',join(dir,'keychain')],{stdio:'inherit'})
if(mode==='start'){
  const child=spawn(tools('electron'),[dir],{stdio:'inherit'})
  child.on('exit',code=>{process.exitCode=code??1})
} else if(mode==='package'){
  const {packager}=tools('@electron/packager')
  const electron=JSON.parse(readFileSync(tools.resolve('electron/package.json'),'utf8'))
  const image=join(dir,'runtime/web/nido.png')
  let icon=image
  if(mac){
    const set=join(root,'Nido.iconset')
    mkdirSync(set,{recursive:true})
    for(const size of [16,32,128,256,512]) for(const scale of [1,2]) {
      const side=String(size*scale)
      execFileSync('sips',['-z',side,side,image,'--out',join(set,`icon_${size}x${size}${scale===2?'@2x':''}.png`)])
    }
    icon=join(root,'Nido.icns')
    execFileSync('iconutil',['-c','icns',set,'-o',icon])
  } else if(win){
    // ICO directory with one PNG-compressed, 32-bit image.
    const png=readFileSync(image)
    const header=Buffer.from([0,0,1,0,1,0,png.readUInt32BE(16),png.readUInt32BE(20),0,0,1,0,32,0,0,0,0,0,22,0,0,0])
    header.writeUInt32LE(png.length,14)
    icon=join(root,'Nido.ico')
    writeFileSync(icon,Buffer.concat([header,png]))
  }
  const [output]=await packager({dir,name:'Nido',icon,platform:process.platform,arch:process.arch,
    electronVersion:electron.version,download:{checksums:tools('electron/checksums.json')},
    appBundleId:'dev.hive.app',asar:false,prune:false,overwrite:true,out:join(root,'release')})
  // The standalone Node worker and compiler need real filesystem paths, not an ASAR archive.
  if(mac) execFileSync('codesign',['--force','--deep','--sign','-',join(output,'Nido.app')],{stdio:'inherit'})
  console.log(output)
}
