import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, meta, mock, v1Node } from './fixture.mjs'

const deletion = d => ({ id:d.id, revision:d.revision, action:'delete', confirm:true,
  fingerprint:createHash('sha256').update(JSON.stringify(d)).digest('hex') })
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nido-draft-'))
  const open = () => fixture(mock([v1Node('整理候选书目')]), undefined, dir)
  const w = { f:await open(), async restart(){ w.f.close(); w.f=await open() } }
  t.after(()=>{ w.f.close(); rmSync(dir,{recursive:true,force:true}) })
  return w
}

test('未排期草稿独立删除并持久化；不审批、不影响其他计划，旧页面无法继续使用',async t=>{
  const w=await setup(t), {ui}=w.f
  const a=await ui.plan('【模拟】书目',{...meta(),project:{id:'club',goal:'读书会',round:1}})
  const b=await ui.plan('【模拟】另一份',meta())
  assert.deepEqual(await ui.draftParents(), { [a.id]: { parentId: 'club', parentTitle: '【模拟】邀请函' } })
  const cmd=deletion(a)
  await assert.rejects(ui.draftLifecycle({...cmd,confirm:false}),/CONFIRM_DELETE/)
  await assert.rejects(ui.draftLifecycle({...cmd,revision:2}),/STALE_DRAFT/)
  await assert.rejects(ui.draftLifecycle({...cmd,fingerprint:'stale'}),/STALE_DRAFT/)
  assert.equal((await ui.drafts()).length,2)
  const receipt=await ui.draftLifecycle(cmd)
  assert.equal(receipt.deleted,true)
  assert.deepEqual(w.f.service.store.progress.events(a.id),[])
  await w.restart()
  const next=w.f.ui
  assert.deepEqual(await next.draftParents(), {})
  assert.deepEqual((await next.drafts()).map(d=>d.id),[b.id])
  assert.deepEqual(await next.projects(),[])
  assert.deepEqual(await next.list(),[])
  await assert.rejects(next.confirm(a,meta()),/UNKNOWN_PLAN|STALE_DRAFT/)
  await assert.rejects(next.revise('调整书目',{...meta(a.revision),planId:a.id}),/UNKNOWN_PLAN|STALE_DRAFT/)
  await assert.rejects(next.surface({planId:a.id}),/UNKNOWN_PLAN|STALE_DRAFT/)
  await assert.rejects(next.draftLifecycle(cmd),/UNKNOWN_PLAN|STALE_DRAFT/)
  const undo={id:a.id,revision:a.revision,action:'undo',token:receipt.token}
  await assert.rejects(next.draftLifecycle({...undo,token:'wrong'}),/UNDO_EXPIRED/)
  assert.equal((await next.draftLifecycle(undo)).deleted,false)
  assert.deepEqual((await next.drafts()).find(d=>d.id===a.id),a)
  assert.equal((await next.projects())[0].rounds[0].planId,a.id)
  await next.draftLifecycle(cmd)
  await assert.rejects(next.draftLifecycle(undo),/UNDO_EXPIRED/)
})

test('撤销由本机限时；旧版和已确认草稿不能删除',async t=>{
  const {f}=await setup(t), {ui}=f
  const a=await ui.plan('【模拟】书目',meta())
  const b=await ui.revise('【模拟】调整顺序',{...meta(a.revision),planId:a.id})
  await assert.rejects(ui.draftLifecycle(deletion(a)),/STALE_DRAFT/)
  const r=await ui.draftLifecycle(deletion(b))
  const clock=t.mock.method(Date,'now',()=>r.undoUntil)
  await assert.rejects(ui.draftLifecycle({id:b.id,revision:b.revision,action:'undo',token:r.token}),/UNDO_EXPIRED/)
  clock.mock.restore()
  const c=await ui.plan('【模拟】可执行',meta())
  await ui.confirm(c,meta())
  await assert.rejects(ui.draftLifecycle(deletion(c)),/STALE_DRAFT/)
  assert.equal((await ui.list())[0].id,c.id)
})
