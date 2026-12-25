import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hermes } from '../../../dist/connect/app/adapters/planner/model.js'
import { fixture, meta, mock, v1Node } from './fixture.mjs'

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))
const until = async (read, ok) => {
  for (let i = 0; i < 150; i++) {
    const value = await read()
    if (ok(value)) return value
    await tick()
  }
  throw Error('等待超时')
}

test('规划和执行期间都能看到 AI 正在做什么，结束后保留用时和用量', async (t) => {
  const gates = { plan: Promise.withResolvers(), write: Promise.withResolvers() }
  const base = mock([v1Node('成品')])
  const f = await fixture(async (prompt, schema, tier, note) => {
    const phase = schema.properties.nodes ? 'plan' : schema.properties.text ? 'write' : null
    if (phase) {
      note?.('先核对目标')
      await gates[phase].promise
    }
    return { ...(await base(prompt, schema, tier)), usage: { input_tokens: 40, output_tokens: 2 } }
  })
  t.after(() => {
    gates.plan.resolve()
    gates.write.resolve()
    f.close()
  })
  const request = meta()
  const planning = f.ui.plan('【模拟】进展', request)
  const [live] = await until(
    () => f.ui.activity({ requestId: request.requestId }),
    (rows) => rows[0]?.notes.length,
  )
  assert.equal(live.kind, 'plan')
  assert.deepEqual(live.notes, ['先核对目标'])
  assert.equal(live.endedAt, undefined)
  gates.plan.resolve()
  const draft = await planning

  await f.ui.confirm(draft, meta())
  const rows = await until(
    () => f.ui.activity({ planId: draft.id }),
    (r) => r.some((x) => x.kind === 'write'),
  )
  const plan = rows.find((x) => x.kind === 'plan')
  assert(plan.endedAt)
  assert.equal(plan.tokens, 42)
  assert.equal(rows.find((x) => x.kind === 'write').nodeId, 'n1')
  gates.write.resolve()
  await until(
    () => f.ui.activity({ planId: draft.id }),
    (r) => r.some((x) => x.kind === 'review' && x.nodeId === 'n1' && x.endedAt) && r.every((x) => x.endedAt),
  )
  assert.deepEqual(await f.ui.activity({ planId: 'unknown' }), [])
})

test('Codex 输出的思路摘要会在调用结束前传回', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hive-notes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Stands in for the Python adapter: writes a note, then waits before answering.
  const python = join(dir, 'python')
  writeFileSync(
    python,
    `#!/bin/sh
cat > /dev/null
echo '"正在比较两种写法"' >> notes.jsonl
sleep 1.2
echo '{"value":{"text":"好"},"model":"m","session":null,"usage":null,"cost":null}' > result.json
`,
  )
  chmodSync(python, 0o755)
  const seen = []
  let done = false
  const call = hermes({}, python)('p', {}, 'cheap', (note) => seen.push([note, done])).then((r) => {
    done = true
    return r
  })
  assert.deepEqual((await call).value, { text: '好' })
  assert.deepEqual(seen, [['正在比较两种写法', false]])
})

test('引用文件夹会合并可读文件，跳过密钥、依赖目录和目录外的链接', async (t) => {
  const f = await fixture(mock([v1Node('成品')]))
  const root = mkdtempSync(join(tmpdir(), 'hive-folder-'))
  t.after(() => {
    f.close()
    rmSync(root, { recursive: true, force: true })
  })
  const folder = join(root, 'lane')
  const put = (path, body) => {
    mkdirSync(join(folder, path, '..'), { recursive: true })
    writeFileSync(join(folder, path), body)
  }
  put('README.md', '# Lane 现状')
  put('docs/反馈.md', '缓存店铺列表')
  put('src/app.ts', 'export const a = 1')
  put('.env', 'TOKEN=secret')
  put('deploy.pem', 'secret')
  put('credentials.json', 'secret')
  put('node_modules/x/index.js', 'dependency')
  put('logo.png', Buffer.from([0x89, 0x50, 0, 1]))
  writeFileSync(join(root, 'outside.md'), 'outside')
  symlinkSync(join(root, 'outside.md'), join(folder, 'link.md'))

  const file = await f.ui.readFolder(folder)
  assert.deepEqual(file.files, ['README.md', 'docs/反馈.md', 'src/app.ts'])
  assert.match(file.name, /lane/)
  for (const text of ['# Lane 现状', '缓存店铺列表', 'export const a = 1']) assert(file.content.includes(text))
  assert.doesNotMatch(file.content, /secret|dependency|outside/)
  assert(file.skipped >= 4)

  // Too much text for one task: the most useful files stay and the rest is counted.
  for (let i = 0; i < 6; i++) put(`src/big${i}.ts`, 'x'.repeat(30_000))
  const limited = await f.ui.readFolder(folder)
  assert(Buffer.byteLength(limited.content) <= 120_000)
  assert(limited.files.includes('README.md') && limited.files.includes('docs/反馈.md'))
  assert(limited.files.length < 9)

  await assert.rejects(f.ui.readFolder('relative/path'), /文件夹/)
  await assert.rejects(f.ui.readFolder(join(root, 'none')), /文件夹/)
  mkdirSync(join(root, 'empty'))
  await assert.rejects(f.ui.readFolder(join(root, 'empty')), /没有可读/)
})

test('规划时只告诉 AI 文件夹里有哪些文件，不发送正文', async (t) => {
  const prompts = []
  const base = mock([v1Node('成品')])
  const f = await fixture((prompt, ...rest) => {
    prompts.push(prompt)
    return base(prompt, ...rest)
  })
  const root = mkdtempSync(join(tmpdir(), 'hive-folder-'))
  t.after(() => {
    f.close()
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(join(root, '反馈.md'), '- 缓存店铺列表')
  const { files, skipped, folder, ...file } = await f.ui.readFolder(root)
  await f.ui.plan('【模拟】改进', { ...meta(), materials: [{ id: crypto.randomUUID(), ...file }] })
  assert.match(prompts[0], /反馈\.md/)
  assert.doesNotMatch(prompts[0], /缓存店铺列表/)
})

test('长期项目按轮次关联计划，重新拆解同一轮不增加轮次', async (t) => {
  const f = await fixture(mock([v1Node('成品')]))
  t.after(() => f.close())
  const project = { id: crypto.randomUUID(), goal: '持续改进 Lane', folder: '/tmp/lane', round: 1 }
  const plan = (extra) => f.ui.plan('【模拟】本轮', { ...meta(), project: { ...project, ...extra } })
  const first = await plan()
  const again = await plan()
  const second = await plan({ round: 2 })
  const [saved, ...others] = await f.ui.projects()
  assert.deepEqual(others, [])
  assert.equal(saved.goal, '持续改进 Lane')
  assert.equal(saved.folder, '/tmp/lane')
  assert.equal(saved.name, first.name)
  assert.deepEqual(
    saved.rounds.map((r) => [r.round, r.planId]),
    [[1, first.id], [1, again.id], [2, second.id]],
  )
  await plan({ round: 3, folder: undefined })
  const [withoutFolder] = await f.ui.projects()
  assert.equal(withoutFolder.folder, undefined, '已移除的文件夹不应被下一轮自动读入')
  await assert.rejects(plan({ round: 9 }), /BAD_PROJECT/)
  await assert.rejects(plan({ goal: '' }), /BAD_PROJECT/)

  // An ordinary finished plan can become round one of a new project.
  const single = await f.ui.plan('【模拟】单次', meta())
  const next = await f.ui.plan('【模拟】第二轮', {
    ...meta(),
    project: { id: crypto.randomUUID(), goal: '继续', round: 2, firstPlanId: single.id },
  })
  const grown = (await f.ui.projects()).find((p) => p.goal === '继续')
  assert.deepEqual(grown.rounds.map((r) => [r.round, r.planId]), [[1, single.id], [2, next.id]])
})
