import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Router, parseModels } from '../../../dist/connect/app/daemon/model-router.js'

const none = async () => { throw Error('no network expected') }
const save = (router, providers, models = [], routes = {}) =>
  router.update({ requestId: randomUUID(), expectedRevision: router.revision, providers, models, routes })

test('ai_schema v2 migrates protocol chat and is idempotent', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE ai_schema(version INTEGER PRIMARY KEY); INSERT INTO ai_schema VALUES(1);
    CREATE TABLE ai_settings(singleton INTEGER PRIMARY KEY,revision INTEGER); INSERT INTO ai_settings VALUES(1,3);
    CREATE TABLE ai_providers(id TEXT PRIMARY KEY,label TEXT,protocol TEXT,endpoint TEXT,secretRef TEXT,enabled INTEGER);
    CREATE TABLE ai_models(id TEXT PRIMARY KEY,providerId TEXT,remoteId TEXT,capabilities TEXT,enabled INTEGER,UNIQUE(providerId,remoteId));
    INSERT INTO ai_providers VALUES('p','旧服务','chat','https://old.invalid/v1','p@x',1);
    INSERT INTO ai_models VALUES('m','p','old','["json"]',1);`)
  new Router(db, none, none)
  const router = new Router(db, none, none)
  const s = router.snapshot()
  assert.equal(s.revision, 3)
  assert.deepEqual(s.providers[0], { id: 'p', label: '旧服务', protocol: 'openai-chat', endpoint: 'https://old.invalid/v1', enabled: true, kind: 'custom', presetId: null })
  assert.equal(s.models[0].meta, null)
  assert.deepEqual(db.prepare('SELECT version FROM ai_schema ORDER BY version').all().map(r => r.version), [1, 2])
  // An old client that still sends protocol 'chat' and no kind is accepted as the same settings.
  save(router, [{ id: 'p', label: '旧服务', protocol: 'chat', endpoint: 'https://old.invalid/v1', enabled: true }])
  assert.equal(router.snapshot().providers[0].protocol, 'openai-chat')
  db.close()
})

test('http only for loopback gateways; everything else https without credentials, query or hash', () => {
  const db = new DatabaseSync(':memory:'), router = new Router(db, none, none)
  const p = (kind, endpoint) => [{ id: 'p', label: 'x', protocol: 'openai-chat', enabled: true, kind, presetId: null, endpoint }]
  for (const [kind, endpoint] of [['local','https://external.invalid/v1'], ['magpie','https://external.invalid/v1'], ['custom', 'http://127.0.0.1:3425/v1'], ['preset', 'http://localhost:3425/v1'], ['magpie', 'http://example.com:3425/v1'], ['magpie', 'http://127.0.0.1/v1'], ['local', 'http://10.0.0.2:11434/v1'], ['custom', 'https://a.invalid/v1?x=1'], ['custom', 'https://u:p@a.invalid/v1'], ['custom', 'https://a.invalid/v1#x'], ['custom', 'https://a.invalid/v1/']])
    assert.throws(() => save(router, p(kind, endpoint)), /INVALID_ENDPOINT/, kind + ' ' + endpoint)
  for (const [kind, endpoint] of [['magpie', 'http://127.0.0.1:3425/v1'], ['local', 'http://localhost:11434/v1'], ['preset', 'https://api.deepseek.com']])
    save(router, p(kind, endpoint))
  db.close()
})

test('Magpie model metadata becomes capabilities and meta; credential status is only a state', async () => {
  const listed = parseModels('openai-chat', { data: [
    { id: 'a', display_name: 'A (CoreCode)', owned_by: 'corecode', tool_call: true, reasoning_levels: ['low', 'high'], context_window: 1000000, pricing: { input: 1 } },
    { id: 'b', tool_call: false },
    { id: 'c' },
    { id: 'a' },
  ] })
  assert.deepEqual(listed.map(m => [m.id, m.capabilities]), [['a', ['json', 'tools', 'reasoning']], ['b', ['json']], ['c', null]])
  assert.deepEqual(listed[0].meta, { displayName: 'A (CoreCode)', source: 'catalog', contextWindow: 1000000, reasoningLevels: ['low', 'high'], ownedBy: 'corecode', pricing: { input: 1 } })
  assert.deepEqual(parseModels('google', { models: [{ name: 'models/g', inputTokenLimit: 9, supportedGenerationMethods: ['generateContent'] }, { name: 'models/e', supportedGenerationMethods: ['embedContent'] }] }).map(m => m.id), ['g'])
  assert.throws(() => parseModels('openai-chat', { models: [] }), /INVALID_RESPONSE/)

  const db = new DatabaseSync(':memory:')
  const asked = []
  const router = new Router(db, async () => { throw Error('secret must not be read') }, none, async p => { asked.push(p.id); return 'saved' })
  save(router, [
    { id: 'mp', label: 'Magpie', protocol: 'openai-chat', enabled: true, kind: 'magpie', presetId: null, endpoint: 'http://127.0.0.1:3425/v1' },
    { id: 'ds', label: 'DeepSeek', protocol: 'openai-chat', enabled: true, kind: 'preset', presetId: 'deepseek', endpoint: 'https://api.deepseek.com' },
  ])
  assert.deepEqual(await router.credentials(), { mp: 'not-needed', ds: 'saved' })
  assert.deepEqual(asked, ['ds'])
  const blind = new Router(db, none, none)
  assert.deepEqual(await blind.credentials(), { mp: 'not-needed', ds: 'unavailable' })
  db.close()
})
