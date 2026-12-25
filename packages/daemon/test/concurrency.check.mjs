import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, meta, mock, v1Node } from './fixture.mjs'

const count = (plan, phase) => plan.nodes.filter((node) => node.phase === phase).length
const finished = (plan) => plan.cards.some((card) => card.kind === 'signoff')

async function open(t, size, failFirst = false) {
  const materials = Array.from({ length: size }, (_, i) =>
    v1Node('素材' + (i + 1), [], '探索', null, 'material'),
  )
  const nodes = [...materials, v1Node('成品', materials.map((_, i) => i + 1))]
  const first = Promise.withResolvers()
  const rest = Promise.withResolvers()
  const model = mock(nodes, async (_, call) => {
    await (call === 1 ? first : rest).promise
    if (call === 1 && failFirst) throw Error('MODEL_FAILED')
    return { text: '【模拟】结果' + call }
  })
  const f = await fixture(model)
  t.after(() => {
    first.resolve()
    rest.resolve()
    f.close()
  })
  async function start(name) {
    const draft = await f.ui.plan('【模拟】' + name, meta())
    await f.ui.confirm(draft, meta())
    return draft.id
  }
  return { ...f, start, first, rest }
}

test('单计划四步就绪时只运行三步，释放一个空位后自动补位', async (t) => {
  const f = await open(t, 4)
  await f.start('单计划并发')
  const initial = await f.read()
  assert.equal(count(initial, 'running'), 3)
  assert.equal(count(initial, 'ready'), 1)
  assert.equal(initial.needsReview, false)

  f.first.resolve()
  await f.wait((p) => count(p, 'done') === 1 && count(p, 'running') === 3)
  f.rest.resolve()
  await f.wait(finished)
})

for (const fail of [false, true])
  test('两计划共享三个空位，首个步骤' + (fail ? '失败' : '成功') + '后另一计划自动启动', async (t) => {
    const f = await open(t, 3, fail)
    const a = await f.start('计划甲')
    const b = await f.start('计划乙')
    async function waitForPlans(condition) {
      for (const end = Date.now() + 3000; Date.now() < end; await delay(15)) {
        const plans = await f.ui.list()
        const [left, right] = [a, b].map((id) => plans.find((p) => p.id === id))
        assert.equal(right.needsReview, false)
        assert.equal(count(right, 'failed'), 0)
        assert(count(left, 'running') + count(right, 'running') <= 3)
        if (condition(left, right)) return [left, right]
      }
      throw Error('等待计划进度超时')
    }
    const [busy, waiting] = await waitForPlans(() => true)
    assert.equal(count(busy, 'running'), 3)
    assert.equal(count(waiting, 'running'), 0)
    assert.equal(count(waiting, 'ready'), 3)

    f.first.resolve()
    const [left] = await waitForPlans((_, right) => count(right, 'running') === 1)
    assert.equal(count(left, 'running'), 2)
    assert.equal(count(left, fail ? 'failed' : 'done'), 1)
    f.rest.resolve()
    await waitForPlans((p, q) => finished(q) && (fail || finished(p)))
  })
