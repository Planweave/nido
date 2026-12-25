import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { demos } from '../../../dist/connect/app/daemon/demos.js'

// The desktop app's way of starting the host.
async function open(t, home, port) {
  const host = spawn(process.execPath, ['dist/connect/app/daemon/main.js', '--home', home, String(port)], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  t.after(() => host.kill('SIGKILL'))
  for await (const line of createInterface({ input: host.stdout }))
    if (line.startsWith('http://')) {
      const { origin, hash } = new URL(line)
      const post = async (path, body = {}) => {
        const response = await fetch(origin + '/api/' + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + hash.slice(1), 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        assert.equal(response.status, 200, await response.clone().text())
        return response.json()
      }
      return { host, origin, post }
    }
  throw Error('宿主未启动')
}

test('桌面应用再次打开时地址和计划不变，应用退出后宿主随之结束', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hive-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const first = await open(t, home, 0)
  assert.doesNotMatch((await first.post('info')).source, /模拟/)
  const { id: demoId, goal } = demos[0]
  const draft = await first.post('plan', { text: goal, meta: { requestId: 'home', demoId } })

  // The app may crash without sending a signal, so the closed pipe alone must end the host.
  const exit = once(first.host, 'exit')
  first.host.stdin.end()
  assert.deepEqual(await exit, [0, null])
  assert(!existsSync(join(home, 'data/daemon.json')))

  const second = await open(t, home, new URL(first.origin).port)
  assert.equal(second.origin, first.origin)
  assert.deepEqual((await second.post('drafts')).map((d) => d.id), [draft.id])

  // Another program may already hold the usual port.
  const other = mkdtempSync(join(tmpdir(), 'hive-home-'))
  t.after(() => rmSync(other, { recursive: true, force: true }))
  assert.notEqual((await open(t, other, new URL(first.origin).port)).origin, first.origin)
})
