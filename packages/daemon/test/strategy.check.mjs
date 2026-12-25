import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Service } from '../../../dist/connect/app/daemon/service.js'
import { meta, mock, sign, v1Node } from './fixture.mjs'

const input = { text: '【模拟】筹备展览', answers: [], limit: 2, skip: false }
const stages = [
  { title: '采访', depends: [] }, { title: '场地', depends: [] },
  { title: '定稿', depends: [1, 2] },
]
const ask = { kind: 'ask', question: '举办日期？' }
const long = { kind: 'long', stages }
const merge = (targetId, stageNumber) => ({ kind: 'merge', targetId, stageNumber, impact: '沿用主题，独立安排场地，不改旧排期' })
function workspace(t, compose) {
  const dir = mkdtempSync(join(tmpdir(), 'nido-strategy-'))
  const plan = mock([v1Node('邀请函')], compose)
  let reply = long
  const model = async (prompt, schema, ...rest) => {
    if (!schema.properties?.kind) return plan(prompt, schema, ...rest)
    const answer = typeof reply === 'function' ? reply(JSON.parse(prompt.split('\n').at(-1))) : reply
    return { model: 'mock', session: null, cost: null, usage: null, value: {
      reason: '海报需要日期', assumptions: [], question: '', stages: [], targetId: '', stageNumber: 0, impact: '', ...answer,
    } }
  }
  const open = () => new Service(dir, model, '模拟', true, { simulation: true })
  const f = { s: open(), set(value) { reply = value }, restart() { f.s.close(); f.s = open() } }
  t.after(() => { f.s.close(); rmSync(dir, { recursive: true, force: true }) })
  return f
}
const draft = (s, strategy) => s.plan(strategy.planText, { ...meta(), strategy })
async function settle(s) {
  for (let i = 0; i < 200 && s.isBusy(); i++) await delay(10)
  assert.equal(s.isBusy(), false)
}

test('只追问到上限；跳过时保留原话、回答和未决条件，不伪造联网依据', async t => {
  const f = workspace(t)
  f.set(ask)
  assert.equal((await f.s.strategy(input)).question, '举办日期？')
  for (const opts of [{ skip: true }, { limit: 0 }, { answers: ['室内', '本市'] }]) {
    const result = await f.s.strategy({ ...input, ...opts })
    assert.equal(result.kind, 'short')
    assert.match(result.planText, /筹备展览/)
    assert.match(result.planText, /举办日期/)
    if (opts.answers) assert.match(result.planText, /本市/)
    assert.ok(result.assumptions.some(x => x.includes('举办日期')))
    assert.equal(result.research.web, false)
  }
  assert.deepEqual(f.s.drafts(), [])
  assert.deepEqual(f.s.list(), [])
})

test('拒绝无效阶段依赖、模型伪造合并目标和客户端改写后的策略', async t => {
  const f = workspace(t)
  f.set({ kind: 'long', stages: [stages[0], { title: '自环', depends: [2] }] })
  await assert.rejects(f.s.strategy(input), /INVALID_STRATEGY/)
  f.set(merge('forged', 2))
  await assert.rejects(f.s.strategy(input), /INVALID_STRATEGY/)
  f.set(long)
  const strategy = await f.s.strategy(input)
  await assert.rejects(draft(f.s, { ...strategy, stages: stages.slice(1) }), /INVALID_STRATEGY/)
  assert.deepEqual(f.s.drafts(), [])
})

test('长期只确认当前阶段，合并绑定可恢复；无依赖可并行，依赖待签收时不能执行', async t => {
  const f = workspace(t)
  const a = await draft(f.s, await f.s.strategy(input))
  assert.deepEqual(f.s.list(), [])
  f.restart()
  await f.s.confirm(a, meta())
  await settle(f.s)
  const [first] = f.s.list()
  assert.ok(first.parentId)
  assert.equal(first.stageNumber, 1)
  assert.deepEqual(first.stages, stages)
  f.set(({ plans }) => plans.some(p => p.id === a.id && p.stage === 'active' && p.revision === first.revision && p.goal) ? merge(a.id, 2) : ask)
  const b = await draft(f.s, await f.s.strategy(input))
  assert.equal(f.s.list().length, 1)
  await f.s.confirm(b, meta())
  await settle(f.s)
  f.restart()
  const second = f.s.list().find(p => p.id === b.id)
  assert.equal(second.parentId, first.parentId)
  assert.equal(second.stageNumber, 2)
  assert.equal(f.s.show(a.id).revision, first.revision)
  f.set(merge(a.id, 3))
  const c = await draft(f.s, await f.s.strategy(input))
  await assert.rejects(f.s.confirm(c, meta()), /STAGE_DEPENDENCY/)
  assert.equal(f.s.list().length, 2)
  for (const id of [a.id, b.id]) {
    const p = f.s.show(id)
    await f.s.decide(id, sign(p), meta(p.revision))
  }
  // Progress since the original recommendation requires a fresh target review.
  await assert.rejects(f.s.confirm(c, meta()), /STALE_REVISION/)
  const next = await draft(f.s, await f.s.strategy(input))
  await f.s.confirm(next, meta())
  await settle(f.s)
  assert.deepEqual(f.s.show(next.id).dependsOnPlans, [a.id, b.id])
})

test('策略中暂定的限制不能被规划器当成用户硬性要求', async t => {
  const f = workspace(t)
  f.set({ kind: 'short', assumptions: ['必须当天到账'] })
  const strategy = await f.s.strategy(input)
  const proposed = await draft(f.s, strategy)
  assert.deepEqual(proposed.hardConstraints ?? [], [])
  assert.equal(proposed.sourceGoal, input.text)
  assert.match(proposed.strategyContext, /必须当天到账/)
  const revised = await f.s.revise('完善标题', { ...meta(proposed.revision), planId: proposed.id })
  assert.deepEqual(revised.hardConstraints ?? [], [])
  assert.equal(revised.sourceGoal, input.text)
  assert.match(revised.strategyContext, /必须当天到账/)
})

test('未提交的建议重启后仍可原样使用，但不能再次创建相同草稿', async t => {
  const f = workspace(t)
  const strategy = await f.s.strategy(input)
  f.restart()
  const a = await draft(f.s, strategy)
  await assert.rejects(draft(f.s, strategy), /INVALID_STRATEGY/)
  assert.deepEqual(f.s.drafts().map(d => d.id), [a.id])
})

test('按需核实本机交付记录，不把原文带入新规划；核实期间删除后拒绝复用', async t => {
  const f = workspace(t, async () => ({ text: '【模拟】私人邀请函内容' }))
  const a = await f.s.plan(input.text, meta())
  await f.s.confirm(a, meta())
  await settle(f.s)
  const inspect = { kind: 'inspect', targetId: a.id }
  f.set(context => {
    if (!context.evidence) return inspect
    if (JSON.stringify(context).includes('私人邀请函内容')) return ask
    return context.evidence.nodes.some(n => n.outputs.some(o => o.checked)) && context.evidence.research?.length === 0
      ? merge(a.id, 0) : ask
  })
  const recommendation = await f.s.strategy(input)
  assert.equal(recommendation.kind, 'merge')
  assert.deepEqual(recommendation.research, { web: false, inspectedPlanId: a.id })
  f.set(() => {
    f.s.lifecycle({ id: a.id, revision: f.s.show(a.id).revision, action: 'delete', confirm: true })
    return inspect
  })
  await assert.rejects(f.s.strategy(input), /STALE_REVISION/)
})

test('归档、恢复、删除均校验版本并保留审计；删除不等于归档，重启后不可访问或合并', async t => {
  const f = workspace(t)
  const a = await f.s.plan(input.text, meta())
  await f.s.confirm(a, meta())
  await settle(f.s)
  const initial = f.s.show(a.id)
  f.set(merge(a.id, 0))
  const b = await draft(f.s, await f.s.strategy(input))
  const act = async (action, revision = initial.revision, confirm = true) => f.s.lifecycle({ id: a.id, revision, action, confirm })
  await assert.rejects(act('delete', initial.revision, false), /CONFIRM/)
  await assert.rejects(act('delete', initial.revision - 1), /STALE_REVISION/)
  const archived = await act('archive')
  assert.equal(f.s.list()[0].archived, true)
  assert.equal(f.s.list()[0].readOnly, true)
  await assert.rejects(f.s.confirm(b, meta()), /STALE_REVISION/)
  const restored = await act('restore', archived.revision)
  assert.equal(f.s.list()[0].archived, false)
  await assert.rejects(act('delete'), /STALE_REVISION/)
  await act('delete', restored.revision)
  f.restart()
  assert.deepEqual(f.s.list(), [])
  assert.throws(() => f.s.show(a.id), /UNKNOWN_PLAN/)
  await assert.rejects(act('restore', restored.revision + 1), /UNKNOWN_PLAN/)
  await assert.rejects(f.s.strategy(input), /INVALID_STRATEGY/)
  assert.equal(f.s.store.progress.events(a.id).at(-1).command.action, 'delete')
  assert.ok(f.s.store.progress.show(a.id).nodes.some(n => n.outputs.length))
})

test('运行中的计划不能被删掉或归档', async t => {
  const gate = Promise.withResolvers()
  const f = workspace(t, async () => { await gate.promise; return { text: '【模拟】样稿' } })
  const a = await f.s.plan(input.text, meta())
  await f.s.confirm(a, meta())
  try {
    for (const action of ['archive', 'delete']) {
      await assert.rejects(async () => f.s.lifecycle({ id: a.id, revision: f.s.show(a.id).revision, action, confirm: true }), /PLAN_BUSY/)
    }
  } finally {
    gate.resolve()
    await settle(f.s)
  }
  assert.equal(f.s.list().length, 1)
})
