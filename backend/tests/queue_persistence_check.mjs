/** Embedded PostgreSQL acceptance check; no hosted database or API calls.
 * npm install --prefix .tmp/queue-sql-tools --no-audit --no-fund @electric-sql/pglite@0.6.3
 * node backend/tests/queue_persistence_check.mjs
 */
import { PGlite } from '../../.tmp/queue-sql-tools/node_modules/@electric-sql/pglite/dist/index.js'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const db = new PGlite()
const user = randomUUID(), other = randomUUID(), revision = randomUUID(), screenshot = randomUUID()
const url = 'https://www.apartments.com/fixture/abc1234/?unit=1'
let checks = 0
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);`)
  await db.query('insert into auth.users values ($1),($2)', [user, other])
  for (const migration of ['20261206000000_create_apartment_search_tasks.sql', '20261213000000_create_apartment_ui_actions.sql',
    '20261216000000_add_apartment_ui_action_input.sql', '20261216010000_add_apartment_task_collection_columns.sql',
    '20261216020000_allow_wg_gesucht_ui_actions.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + migration, import.meta.url), 'utf8'))
  }
  // Reapplication preserves both data and function permissions.
  const migration = await readFile(new URL('../supabase/migrations/20261220000000_remove_collection_queue_metadata.sql', import.meta.url), 'utf8')
  async function lifecycle(operation, task = null, payload = {}, owner = user) {
    return (await db.query('select public.apartment_task_operation($1,$2,$3,$4) as result', [operation, owner, task, payload])).rows[0].result
  }
  async function operation(kind, task, payload, owner = user) {
    return (await db.query('select public.apartment_collection_operation($1,$2,$3,$4) as result', [kind, owner, task, payload])).rows[0].result
  }
  const start = () => lifecycle('start', null, { idempotency_key: randomUUID(), fingerprint: 'f'.repeat(64), input: { version: 1, requirements: 'Offline SQL fixture', target_sites: ['https://www.apartments.com/'] } })
  // Upgrade a terminal legacy task; only obsolete metadata may change.
  const legacyTask = (await start()).value.task_id
  const legacyQueue = { kind: 'queue', filter_revision: revision, queue_version: 3, entries: [{url, ss_id:screenshot}], evidence: 'end_marker', expected_total:null, explanation:'Legacy saved queue' }
  const legacyData = { kind: 'data', filter_revision: revision, queue_version: 3, listings:[{url,captured_at:'2026-12-16T00:00:00.000000Z',status:'success',text:'Preserved listing text',screenshot:'data:image/png;base64,iVBORw0KGgo=',reason:null}] }
  await operation('save', legacyTask, {content:legacyQueue})
  await operation('save', legacyTask, {content:legacyData})
  await lifecycle('cancel',legacyTask)
  const before = (await db.query('select * from public.apartment_search_tasks where task_id=$1',[legacyTask])).rows[0]
  await db.exec(migration)
  const after = (await db.query('select * from public.apartment_search_tasks where task_id=$1',[legacyTask])).rows[0]
  const {filter_revision:ignoredRevision,queue_version:ignoredVersion,...plainQueue}=legacyQueue
  const {filter_revision:ignoredDataRevision,queue_version:ignoredDataVersion,...plainData}=legacyData
  assert.deepEqual(after,{...before,queue_content:plainQueue,data_content:plainData}); checks++
  await assert.rejects(()=>db.query("update public.apartment_search_tasks set stage='changed' where task_id=$1",[legacyTask]),/terminal apartment task is immutable/); checks++
  await db.exec(migration)
  assert.deepEqual((await db.query('select * from public.apartment_search_tasks where task_id=$1',[legacyTask])).rows[0],after); checks++
  const task = (await start()).value.task_id
  const siteMigration = await readFile(new URL('../supabase/migrations/20261216020000_allow_wg_gesucht_ui_actions.sql', import.meta.url), 'utf8')
  await db.exec(siteMigration) // Reapplication also preserves existing constraints.
  async function insertCapture(site) {
    const ss = randomUUID()
    return db.query(`insert into public.apartment_ui_actions(task_id,ss_id,user_id,requirements,target_site,screenshot,element_map,payload_fingerprint)
      values($1,$2,$3,'Offline site fixture',$4,decode('89504e470d0a1a0a','hex'),$5::jsonb,repeat('a',64))`,
      [task, ss, user, site, JSON.stringify({ task_id: task, ss_id: ss })])
  }
  await insertCapture('https://www.wg-gesucht.de/'); checks++
  await insertCapture('https://www.apartments.com/'); checks++
  await assert.rejects(() => insertCapture('https://evil.example/'), /apartment_ui_actions_payload/); checks++
  const queue = { kind: 'queue', entries: [{ url, ss_id: screenshot }], evidence: 'total_reconciled', expected_total: 1, explanation: 'One observed result' }
  const data = { kind: 'data', listings: [{ url, captured_at: '2026-12-16T00:00:00.000000Z', status: 'failure', reason: 'Blocked after two attempts', text: null, screenshot: null }] }
  const payload = content => ({ content })
  assert.equal((await operation('save', task, payload(data))).error, 'queue_not_saved'); checks++
  assert.equal((await operation('done', task, { status: 'done', processing_available: true })).error, 'queue_not_saved'); checks++
  assert.equal((await operation('save', task, payload(queue), other)).error, 'task_not_found'); checks++
  const saved = await operation('save', task, payload(queue))
  assert.equal(saved.value.saved, true); checks++
  assert.deepEqual(Object.keys(saved.value).sort(),['failed','kind','saved','successful','task_id']); checks++
  assert.deepEqual((await operation('save', task, payload(queue))).value, saved.value); checks++
  assert.equal((await operation('save', task, payload({ ...queue, entries: [{ url: url.replace('unit=1','unit=2'), ss_id: screenshot }] }))).error,'queue_conflict'); checks++
  assert.equal((await operation('save', task, payload({ explanation: queue.explanation, ...queue }))).replayed,true); checks++
  assert.equal((await operation('save', task, payload({ ...queue, queue_version: 2 }))).error, 'invalid_transition'); checks++
  assert.equal((await operation('save', task, payload({ ...data, listings: [] }))).error, 'coverage_mismatch'); checks++
  assert.equal((await operation('save', task, payload({ ...data, listings: [{...data.listings[0],url:url.replace('unit=1','unit=2')}] }))).error, 'coverage_mismatch'); checks++
  assert.equal((await operation('save', task, payload({ ...data, filter_revision: randomUUID() }))).error, 'invalid_transition'); checks++
  const final = await operation('save', task, payload(data))
  assert.equal(final.value.failed, 1); assert.equal(final.value.successful, 0); checks++
  assert.deepEqual((await operation('save', task, payload(data))).value, final.value); checks++
  assert.equal((await operation('save', task, payload({ ...data, listings: [{ ...data.listings[0], reason: 'different' }] }))).error, 'data_conflict'); checks++
  await db.exec(migration)
  assert.deepEqual((await operation('save', task, payload(data))).value, final.value); checks++
  const stored = (await db.query('select results,result_version,state,queue_content,data_content from public.apartment_search_tasks where task_id=$1', [task])).rows[0]
  assert.deepEqual(stored.queue_content,queue); assert.deepEqual(stored.data_content,data); assert.equal(stored.results, null); assert.equal(stored.result_version, null); assert.equal(stored.state, 'collecting'); checks++
  const done = await operation('done', task, { status: 'done', processing_available: true })
  assert.equal(done.value.directive.state, 'analyzing'); assert(done.value.handoff); checks++
  await lifecycle('cancel', task)
  assert.equal((await operation('save', task, payload(data))).error, 'terminal_task'); checks++
  const second = (await start()).value.task_id
  await operation('save', second, payload(queue))
  const stuck = { ss_id: screenshot, phase: 'queue_discovery', reason: 'No visible progress after bounded recovery' }
  const failed = await operation('stuck', second, stuck)
  assert.equal(failed.value.state, 'failed'); assert.match(failed.value.stage, /No visible progress/); checks++
  assert.deepEqual((await operation('stuck', second, stuck)).value, failed.value); checks++
  assert.equal((await operation('save', second, payload(data))).error, 'terminal_task'); checks++
  const permissions = await db.query("select has_function_privilege('authenticated','public.apartment_collection_operation(text,uuid,uuid,jsonb)','execute') as allowed")
  assert.equal(permissions.rows[0].allowed, false); checks++
  assert.equal((await db.query("select to_regclass('public.apartment_task_collections') as table_name")).rows[0].table_name,null); checks++;
  assert.equal((await db.query("select count(*)::int as total from information_schema.columns where table_name='apartment_search_tasks' and column_name in ('queue_fingerprint','data_fingerprint')")).rows[0].total,0); checks++;
  console.log(JSON.stringify({ ok: true, checks, database: 'embedded PostgreSQL', liveServices: false }))
} finally { await db.close() }
