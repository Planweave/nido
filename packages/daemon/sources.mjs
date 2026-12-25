import { cpSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Runtime inputs from the other packages. Their tests, reports and tools stay out of the app.
const planner = ['planner.ts', 'types.ts', 'judgment.ts', 'packet.ts', 'ledger.ts', 'model.ts', 'hermes.py', 'SKILL.md']
const desktop = ['execution.js','execution.css','portfolio.js','portfolio.css','preferences.js','preferences.css','desktop.css', 'desktop.js', 'projection.js', 'markdown.js', 'flow.js', 'ai-settings.js', 'a2ui.js', 'task-components.js', 'code-panel.js', 'hive-catalog.json', 'vendor/a2ui.js', 'providers.json', 'timeline/timeline.css', 'timeline/timeline.js', 'index.html']

export const sources = {
  core: ['types.ts', ...readdirSync(join(import.meta.dirname, '../core/src/progress')).map((f) => 'progress/' + f)]
    .map((f) => 'packages/core/src/' + f),
  planner: planner.map((f) => 'packages/adapters/planner/' + f),
  desktop: desktop.map((f) => 'packages/desktop/' + f),
}

/** The host imports its siblings as ../core and ../adapters, so compile from that layout. */
export function stageSources(stage) {
  for (const file of [...sources.core, ...sources.planner]) cpSync(file, join(stage, file.slice('packages/'.length)))
  cpSync('packages/daemon/src', join(stage, 'daemon'), { recursive: true })
  cpSync('packages/daemon/vendor', join(stage, 'daemon/vendor'), { recursive: true })
}

// Preserve upstream license texts alongside the offline bundles, including transitive packages.
function copyLicenses(metafile, out) {
  const directories = new Set()
  for (const file of Object.keys(metafile.inputs)) {
    const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
    if (dir) directories.add(dir)
  }
  for (const dir of directories) {
    const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const dest = join(out, 'licenses', name + '@' + version)
    const files = readdirSync(dir).filter(f => /^(license|notice)(\.|$)/i.test(f))
    for (const file of files) cpSync(join(dir, file), join(dest, file))
    // These releases declare their project license but omit its text from the tarball.
    if (name === '@ai-sdk/provider-utils' && !files.length) cpSync('node_modules/ai/LICENSE', join(dest, 'LICENSE'))
    if (name === '@lit-labs/ssr-dom-shim' && !files.length) cpSync('node_modules/lit/LICENSE', join(dest, 'LICENSE'))
  }
}

export async function copyAssets(out) {
  for (const name of ['SKILL.md', 'hermes.py'])
    cpSync('packages/adapters/planner/' + name, join(out, 'adapters/planner', name))
  for (const file of sources.desktop) cpSync(file, join(out, 'web', file.slice('packages/desktop/'.length)))
  // The host's own entry page replaces the standalone desktop one.
  cpSync('packages/daemon/web', join(out, 'web'), { recursive: true })
  // tsc leaves bare package imports in vendor/ai.js. Replace it with one self-contained ESM bundle (§4.4).
  const { build } = await import('esbuild')
  for (const file of ['index.html','mobile.css']) cpSync('packages/daemon/remote/'+file, join(out,'mobile',file))
  cpSync('packages/daemon/remote/relay.mjs', join(out,'relay.mjs'))
  for (const platform of ['browser','node']) {
    const result = await build({
      entryPoints: [platform === 'browser' ? 'packages/daemon/remote/mobile.js' : 'packages/daemon/vendor/jose.ts'],
      outfile: join(out, platform === 'browser' ? 'mobile/mobile.js' : 'daemon/vendor/jose.js'),
      bundle: true, platform, format: 'esm', metafile: true, legalComments: 'eof',
      plugins: [{name:'staged-vendor',setup(b){
        b.onResolve({filter:/^\.\/vendor\/jose\.js$/},()=>({path:resolve('packages/daemon/vendor/jose.ts')}))
      }}],
      target: platform === 'browser' ? 'safari17' : 'node22',
    })
    copyLicenses(result.metafile, out)
  }
  const sdk = await build({
    metafile: true,
    entryPoints: ['packages/daemon/vendor/ai.ts'],
    outfile: out + '/daemon/vendor/ai.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'eof',
    logLevel: 'warning',
    banner: { js: "import { createRequire as __hiveRequire } from 'node:module'; const require = __hiveRequire(import.meta.url);" },
    // Hive never routes through the Vercel AI Gateway; keep it (and its OIDC / child-process code) out of the app.
    plugins: [{
      name: 'hive-no-gateway',
      setup(b) {
        b.onResolve({ filter: /^@ai-sdk\/gateway$/ }, () => ({ path: resolve('packages/daemon/vendor/gateway-stub.ts') }))
      },
    }],
  })
  copyLicenses(sdk.metafile, out)
  // The Node test bundle uses Lit's SSR exports. Only the browser file is served over HTTP.
  for (const platform of ['browser', 'node']) {
    const result = await build({
      entryPoints: ['packages/desktop/vendor/a2ui.js'], bundle: true, format: 'esm',
      platform, target: platform === 'node' ? 'node22' : 'safari17',
      outfile: join(out, 'web/vendor/', platform === 'node' ? 'a2ui-node.js' : 'a2ui.js'),
      legalComments: 'eof', metafile: true,
    })
    copyLicenses(result.metafile, out)
    if (platform === 'browser' && Object.values(result.metafile.outputs).some(f => f.imports.length))
      throw Error('A2UI bundle must be self-contained')
  }
  cpSync('THIRD_PARTY_NOTICES.md', join(out, 'THIRD_PARTY_NOTICES.md'))
}
