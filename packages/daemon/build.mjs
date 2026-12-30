import { cpSync, readdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { copyAssets, stageSources } from './sources.mjs'

process.chdir(resolve(import.meta.dirname, '../..'))
const stage = 'dist/connect/src'
const out = 'dist/connect/app'
rmSync(stage, { recursive: true, force: true })
rmSync(out, { recursive: true, force: true })
stageSources(stage)
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/daemon/tsconfig.json'], { stdio: 'inherit' })
await copyAssets(out)

// Fixed offline verifier. Never resolve a compiler executable from the inspected repo.
const ts = 'node_modules/typescript'
for (const name of readdirSync(ts + '/lib')) {
  if (name === 'tsc.js' || name === '_tsc.js' || /^lib.*\.d\.ts$/.test(name))
    cpSync(ts + '/lib/' + name, out + '/compiler/' + name)
}
cpSync(ts + '/LICENSE.txt', out + '/compiler/LICENSE.txt')
cpSync(ts + '/package.json', out + '/compiler/package.json')
