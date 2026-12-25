import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { codex, hidden } from '../../../dist/connect/app/daemon/agent.js'
import { createWorktree, gitDirectory, removeWorktree } from '../../../dist/connect/app/daemon/worktree.js'

const agent = codex(resolve(import.meta.dirname, 'fixtures/agent.mjs'))
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(ok, message) {
  for (const end = Date.now() + 5000; Date.now() < end; await delay(20)) if (ok()) return
  throw Error(message)
}

function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hive-agent-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  git(root, 'init', '-q', 'repo')
  writeFileSync(join(repo, 'app.txt'), 'original\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'start')
  // Work the user has not committed must neither be lost nor leak into the copy.
  writeFileSync(join(repo, 'draft.txt'), 'mine\n')
  const copy = join(root, 'copy')
  createWorktree(repo, copy)
  return { repo, copy }
}
const state = (repo) => [git(repo, 'status', '--porcelain'), git(repo, 'for-each-ref'), readFileSync(join(repo, 'app.txt'), 'utf8')]
const pids = (copy) => (existsSync(join(copy, 'pids')) ? readFileSync(join(copy, 'pids'), 'utf8').trim().split('\n').map(Number) : [])
const killLater = (t, copy) => {
  const kill = () => pids(copy).filter(alive).forEach((pid) => process.kill(pid, 'SIGKILL'))
  t.after(kill)
}

test('改动只发生在副本里，原项目保持不变', async (t) => {
  const { repo, copy } = project(t)
  const before = state(repo)
  assert(!existsSync(join(copy, 'draft.txt')))
  const result = await agent.start({ cwd: copy, prompt: 'edit' }).result
  assert.deepEqual(result, {
    outcome: 'finished',
    session: 'session-1',
    message: 'Changed app.txt',
    usage: { input_tokens: 90, cached_input_tokens: 40, output_tokens: 10 },
  })
  assert.equal(readFileSync(join(copy, 'app.txt'), 'utf8'), 'changed\n')
  assert.deepEqual(state(repo), before)
  removeWorktree(repo, copy)
  assert(!existsSync(copy))
  assert.deepEqual(state(repo), before)
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1)
})

test('运行中即可看到进展，命令失败如实显示', async (t) => {
  const { copy } = project(t)
  const seen = []
  await agent.start({ cwd: copy, prompt: 'edit', onEvent: (e) => seen.push(e) }).result
  assert.deepEqual(seen, [
    { type: 'started', session: 'session-1' },
    { type: 'command', command: 'npm test' },
    { type: 'command', command: 'npm test', exitCode: 1 },
    { type: 'files', paths: [join(copy, 'app.txt')] },
    { type: 'message', text: 'Changed app.txt' },
  ])
})

test('停止会结束 Agent 及其启动的命令', async (t) => {
  const { copy } = project(t)
  killLater(t, copy)
  const seen = []
  const run = agent.start({ cwd: copy, prompt: 'hang', onEvent: (e) => seen.push(e) })
  // Progress arrives while the agent is still working.
  await until(() => seen.some((e) => e.type === 'message') && pids(copy).length === 2, '没有进展')
  assert(pids(copy).every(alive))
  run.stop()
  run.stop()
  const result = await run.result
  assert.equal(result.outcome, 'stopped')
  assert.equal(result.session, 'session-1')
  await until(() => !pids(copy).some(alive), '仍有进程')
})

test('超时后结束并说明原因', async (t) => {
  const { copy } = project(t)
  killLater(t, copy)
  const result = await agent.start({ cwd: copy, prompt: 'hang', timeoutMs: 1000 }).result
  assert.equal(result.outcome, 'failed')
  assert.equal(result.error, 'TIMEOUT')
  assert.equal(pids(copy).length, 2)
  await until(() => !pids(copy).some(alive), '仍有进程')
})

test('Agent 结束后不留下后台命令', async (t) => {
  const { copy } = project(t)
  killLater(t, copy)
  const result = await agent.start({ cwd: copy, prompt: 'leave' }).result
  assert.equal(result.outcome, 'finished')
  assert.equal(pids(copy).length, 2)
  await until(() => !pids(copy).some(alive), '仍有进程')
})

test('没有完成的运行绝不算完成', async (t) => {
  const { copy } = project(t)
  const run = async (prompt) => {
    const { outcome, error } = await agent.start({ cwd: copy, prompt }).result
    return [outcome, error]
  }
  assert.deepEqual(await run('silent'), ['failed', 'INCOMPLETE'])
  assert.deepEqual(await run('crash'), ['failed', 'AGENT_FAILED'])
  assert.deepEqual(await run('limit'), ['failed', 'RATE_LIMIT'])
  const missing = await codex('/nonexistent/codex').start({ cwd: copy, prompt: 'edit' }).result
  assert.deepEqual([missing.outcome, missing.error], ['failed', 'AGENT_MISSING'])
})

test('续跑沿用原会话，限制与首次运行完全相同，且不泄露环境变量', async (t) => {
  const { repo, copy } = project(t)
  process.env.HIVE_TEST_SECRET = 'x'
  t.after(() => delete process.env.HIVE_TEST_SECRET)
  const call = async (session) => {
    const readable = [gitDirectory(copy)]
    const result = await agent.start({ cwd: copy, prompt: 'edit', session, readable }).result
    return { result, ...JSON.parse(readFileSync(join(copy, 'call.json'), 'utf8')) }
  }
  const first = await call()
  const second = await call('session-7')
  assert.equal(second.result.session, 'session-7')
  assert.deepEqual(second.args, ['exec', 'resume', ...first.args.slice(1, -1), 'session-7', '-'])
  assert(first.args.includes('--ignore-user-config'))
  const access = first.args.find((arg) => arg.startsWith('permissions.hive.filesystem='))
  assert(access.includes(`${JSON.stringify(join(realpathSync(homedir()), readdirSync(homedir())[0]))}="deny"`))
  assert(access.includes(`${JSON.stringify(join(repo, '.git'))}="read"`))
  assert.equal(second.cwd, copy)
  assert(!first.env.includes('HIVE_TEST_SECRET'))
  // Each run has a temp folder of its own, which is gone afterwards.
  assert.notEqual(first.tmp, second.tmp)
  assert.notEqual(first.tmp, tmpdir())
  assert(!existsSync(first.tmp) && !existsSync(second.tmp))
})

test('只露出指定目录，其余同级内容全部隐藏', (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hive-home-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const path of ['.ssh', 'work/hive/src', 'work/hive-secret', 'work/other']) mkdirSync(join(home, path), { recursive: true })
  writeFileSync(join(home, 'notes.txt'), 'x')
  assert.deepEqual(
    hidden(home, [join(home, 'work/hive')]).sort(),
    ['.ssh', 'notes.txt', 'work/hive-secret', 'work/other'].map((path) => join(home, path)),
  )
  assert.deepEqual(hidden(home, []).sort(), ['.ssh', 'notes.txt', 'work'].map((path) => join(home, path)))
})
