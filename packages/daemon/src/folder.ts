import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { check } from './store.js'

/** Everything a step reads is paid for as tokens, so a folder has to fit in one task. */
const totalLimit = 120_000
const fileLimit = 40_000
const scanLimit = 5_000

const ignored = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'coverage', 'venv', '__pycache__', 'Pods', 'DerivedData',
])
const documents = new Set(['.md', '.markdown', '.txt', '.csv'])
const code = new Set(
  `.json .yaml .yml .toml .xml .html .css .scss .less .js .mjs .cjs .jsx .ts .tsx .vue .svelte .py .rb .go .rs .java
   .kt .swift .c .h .cc .cpp .hpp .cs .php .sh .sql .graphql .proto .ini .conf`.split(/\s+/),
)
// Names that commonly hold credentials. Hidden files are always skipped as well.
const secret = /secret|credential|password|passwd|private[-_]?key|token|keystore|id_(rsa|dsa|ecdsa|ed25519)/i
const lockfile = /(^|[-.])lock(file)?\b|-lock\./i

function text(path: string) {
  // Refuse links, so a folder can never pull in files from outside it.
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = fstatSync(file)
    if (!info.isFile() || !info.size || info.size > fileLimit) return
    const body = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))
    return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body) || !body.trim() ? undefined : body
  } catch {
    return
  } finally {
    closeSync(file)
  }
}

/** Reads a project folder as one reference document: a list of its files, then their text. */
export function readFolder(folder: unknown) {
  check(typeof folder === 'string' && isAbsolute(folder), '请选择本机上的文件夹')
  let root: string
  try {
    root = realpathSync(folder)
    check(statSync(root).isDirectory(), '')
  } catch {
    throw Error('找不到这个文件夹，请重新选择')
  }

  const found: string[] = []
  let skipped = 0
  let scanned = 0
  const walk = (dir: string) => {
    let entries
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true })
    } catch {
      skipped++
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++scanned > scanLimit) return
      const path = dir ? dir + '/' + entry.name : entry.name
      const extension = extname(entry.name).toLowerCase()
      if (entry.name.startsWith('.') || ignored.has(entry.name)) skipped++
      else if (entry.isDirectory()) walk(path)
      else if (
        entry.isFile() &&
        (documents.has(extension) || code.has(extension)) &&
        !secret.test(entry.name) &&
        !lockfile.test(entry.name)
      )
        found.push(path)
      else skipped++
    }
  }
  walk('')

  // Read documents before code and shallow files before deep ones, because space is limited.
  const rank = (path: string) =>
    (/^readme/i.test(basename(path)) ? 0 : documents.has(extname(path).toLowerCase()) ? 1 : 2) * 100 +
    path.split('/').length
  const parts: { path: string; block: string }[] = []
  let size = 4_000 // Room for the heading and the file list.
  for (const path of found.sort((a, b) => rank(a) - rank(b))) {
    let body: string | undefined
    try {
      body = text(join(root, path))
    } catch {
      body = undefined
    }
    const block = `\n\n===== ${path} =====\n${body}`
    const bytes = Buffer.byteLength(block) + Buffer.byteLength(path) + 3
    if (body === undefined || size + bytes > totalLimit) {
      skipped++
      continue
    }
    size += bytes
    parts.push({ path, block })
  }
  check(parts.length, '这个文件夹里没有可读的文本文件')

  const files = parts.map((p) => p.path)
  const title = basename(root)
  const content =
    `# 项目文件夹 ${title}\n\n共 ${files.length} 个文件，另有 ${skipped} 项未读取。\n\n` +
    files.map((path) => '- ' + path).join('\n') +
    parts.map((p) => p.block).join('')
  return {
    name: `${title}（文件夹，${files.length} 个文件）`,
    folder: root,
    kind: 'text/markdown',
    size: Buffer.byteLength(content),
    sha256: createHash('sha256').update(content).digest('hex'),
    content,
    files,
    skipped,
  }
}
