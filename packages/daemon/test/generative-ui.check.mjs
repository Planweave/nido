import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Surfaces } from '../../../dist/connect/app/daemon/surface-builder.js'
import { Service } from '../../../dist/connect/app/daemon/service.js'
import { decode } from '../../../dist/connect/app/web/a2ui.js'
import { meta, mock, v1Node } from './fixture.mjs'

function svc(t, model) {
  const dir = mkdtempSync(join(tmpdir(), 'nido-genui-'))
  const s = new Service(dir, model || mock([v1Node('整理')]), '模拟', true, { simulation: true })
  t.after(() => { s.close(); rmSync(dir, { recursive: true, force: true }) })
  return s
}

test('七个生成式组件通过官方 A2UI 解码器校验，非法字段一律拒绝', () => {
  const host = new Surfaces()
  const cases = [
    ['NidoDraft', { title: '草稿', goal: '目标', criteria: ['完成标准'], canConfirm: true }],
    ['NidoDecision', { question: '选哪个', options: [{ label: 'A', note: '不变' }, { label: 'B', note: '延 1 天' }] }],
    ['NidoTimeline', { title: '时间对比', items: [{ label: '原方案', start: 0, end: 70, value: '1月6日' }] }],
    ['NidoArtifact', { title: '文档', excerpt: '摘录', interactive: true }],
    ['NidoCriteria', { items: [{ label: '含时间地点', state: 'passed' }, { label: '语气', state: 'review' }] }],
    ['NidoCompare', { title: '对比', rows: [{ label: '轮次', before: 3.2, after: 1.4, beforeText: '3.2', afterText: '1.4' }] }],
    ['NidoForm', { fields: [{ id: 'count', label: '人数', required: true }] }],
  ]
  for (const [type, props] of cases) {
    const body = [{ '@catalogId': 'hive:task-v1', id: 'w', component: type, ...props }]
    const frame = { surfaceId: 's', revision: 1, base: 0, messages: [
      { version: '1.0', createSurface: { surfaceId: 's', catalogId: 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json' } },
      { version: '1.0', updateComponents: { surfaceId: 's', components: [{ id: 'root', component: 'Column', children: ['w'] }, ...body] } },
    ] }
    const state = decode(frame)
    assert.equal(state.components.get('w').component, type)
    // forged extra action / script prop must fail schema
    const bad = structuredClone(frame)
    Object.assign(bad.messages[1].updateComponents.components[1], { onClick: 'run()' })
    assert.throws(() => decode(bad), /INVALID_COMPONENT/)
  }
})

test('草稿与表单 intent 只放行受控动作，不直接执行删除或确认', async t => {
  const s = svc(t)
  const d = await s.plan('【模拟】草稿', meta())
  const host = new Surfaces()
  const f = host.project(s, { planId: d.id })
  const act = (id, context) => host.act({ requestId: randomUUID(), revision: f.revision, message: { version: '1.0', action: { surfaceId: f.surfaceId, sourceComponentId: id, name: 'select', context, timestamp: new Date().toISOString() } } }, s)
  assert.deepEqual(act('draftCard', { op: 'delete' }), { kind: 'draft', op: 'delete', planId: d.id, revision: d.revision })
  assert.equal(s.store.draftDeletion(d.id), undefined, '组件点击绝不直接删除草稿')
  assert.throws(() => act('draftCard', { op: 'execute' }), /INVALID/)
  // form intent via chat blocks
  const host2 = new Surfaces()
  const mockChat = svc(t)
  mockChat.router.authorize = () => {}
  mockChat.router.model = async () => ({ value: {
    answer: '需要你补充两点', choices: [], multiple: false,
    blocks: [
      { kind: 'form', title: '补充条件', fields: [{ id: 'date', label: '日期', required: true }, { id: 'extra', label: '备注', required: false }] },
      { kind: 'decision', title: '是否印刷？', items: [{ label: '电子版', note: '不变' }, { label: '纸质版', note: '延后' }] },
      { kind: 'timeline', title: '时间影响', items: [{ label: '电子版', start: 0, end: 50, value: '1月4日' }] },
      { kind: 'evil' },
    ],
  } })
  const frame = await host2.chat(mockChat, { text: '规划下', revision: 1 })
  const state = decode(frame).components
  assert.equal(state.get('blk0').component, 'NidoForm')
  assert.equal(state.get('blk1').component, 'NidoDecision')
  assert.equal(state.get('blk2').component, 'NidoTimeline')
  const cact = (id, context) => host2.act({ requestId: randomUUID(), revision: frame.revision, message: { version: '1.0', action: { surfaceId: frame.surfaceId, sourceComponentId: id, name: 'select', context, timestamp: new Date().toISOString() } } })
  assert.match(cact('blk0', { values: { date: '1月9日' } }).value, /日期：1月9日/)
  assert.throws(() => cact('blk0', { values: {} }), /INVALID/)
  assert.throws(() => cact('blk0', { values: { date: '1月9日', evil: 'x' } }), /INVALID/)
  assert.deepEqual(cact('blk1', { indexes: [0], supplement: '' }), { kind: 'fill', value: '电子版' })
  assert.throws(() => cact('blk1', { indexes: [0, 1], supplement: '' }), /INVALID/)
})
