import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import '../daemon/build.mjs'

// Builds dist/mac/Hive.app for this Mac. It is signed for local use only, not for distribution.
process.chdir(resolve(import.meta.dirname, '../..'))
const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] })
const work = 'dist/mac/work'
const contents = 'dist/mac/Hive.app/Contents'
rmSync('dist/mac', { recursive: true, force: true })
for (const dir of [work + '/Hive.iconset', contents + '/MacOS', contents + '/Resources']) mkdirSync(dir, { recursive: true })

run('swiftc', '-O', '-swift-version', '5', 'packages/mac/main.swift', '-o', contents + '/MacOS/Hive')
copyFileSync(process.execPath, contents + '/MacOS/node')
cpSync('dist/connect/app', contents + '/Resources/app', { recursive: true })
writeFileSync(contents + '/Resources/app/package.json', '{"type":"module"}\n')

run('swiftc', 'packages/mac/icon.swift', '-o', work + '/icon')
run(work + '/icon', work + '/icon.png')
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`
    run('sips', '-z', `${size * scale}`, `${size * scale}`, work + '/icon.png', '--out', `${work}/Hive.iconset/${name}`)
  }
run('iconutil', '-c', 'icns', work + '/Hive.iconset', '-o', contents + '/Resources/Hive.icns')

const info = {
  CFBundleName: 'Hive',
  CFBundleDisplayName: 'Nido',
  CFBundleIdentifier: 'dev.hive.app',
  CFBundleExecutable: 'Hive',
  CFBundleIconFile: 'Hive',
  CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: '0.2.0',
  CFBundleVersion: '2',
  CFBundleDevelopmentRegion: 'zh_CN',
  LSMinimumSystemVersion: '14.0',
}
writeFileSync(
  contents + '/Info.plist',
  '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n' +
    Object.entries(info).map(([key, value]) => `<key>${key}</key><string>${value}</string>\n`).join('') +
    '<key>NSHighResolutionCapable</key><true/>\n' +
    '<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>\n' +
    '</dict></plist>\n',
)
run('codesign', '--force', '--sign', '-', 'dist/mac/Hive.app')
rmSync(work, { recursive: true })
console.log(resolve('dist/mac/Hive.app'))
