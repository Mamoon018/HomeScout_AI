/** Actual PostgreSQL migration checks and JSON-line RPC bridge for the Python runner.
 * Uses the existing local PGlite installation, without network or hosted database writes.
 */
import { PGlite } from '../../.tmp/queue-sql-tools/node_modules/@electric-sql/pglite/dist/index.js'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const db = new PGlite()
const user = randomUUID(), other = randomUUID()
const migrations = ['20261206000000_create_apartment_search_tasks.sql',
  '20261216010000_add_apartment_task_collection_columns.sql',
  '20261220000000_remove_collection_queue_metadata.sql',
  '20261221000000_extend_collecting_stall_window.sql',
  '20261221010000_add_queue_geocoding.sql']
const migrationText = name => readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8')
async function rpc(name, params) {
  assert(['apartment_task_operation', 'apartment_collection_operation'].includes(name))
  return (await db.query(`select public.${name}($1,$2,$3,$4) as result`, [
    params.p_operation, params.p_user_id, params.p_task_id ?? null, params.p_payload ?? {},
  ])).rows[0].result
}
const lifecycle = (operation, task = null, payload = {}, owner = user) => rpc('apartment_task_operation', {
  p_operation: operation, p_user_id: owner, p_task_id: task, p_payload: payload,
})
const collection = (operation, task, payload, owner = user) => rpc('apartment_collection_operation', {
  p_operation: operation, p_user_id: owner, p_task_id: task, p_payload: payload,
})
async function start() {
  const result = await lifecycle('start', null, { idempotency_key: randomUUID(), fingerprint: 'fixture',
    input: { version: 1, requirements: 'Queue geocoding fixture', target_sites: ['https://www.wg-gesucht.de/'] } })
  assert(!result.error, JSON.stringify(result))
  return result.value.task_id
}
const row = async task => (await db.query('select * from public.apartment_search_tasks where task_id=$1', [task])).rows[0]
let checks = 0
try {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);')
  await db.query('insert into auth.users values ($1),($2)', [user, other])
  for (const migration of migrations) await db.exec(await migrationText(migration))

  if (process.argv.includes('--rpc')) {
    const task = await start()
    console.log(JSON.stringify({ ready: true, user, task }))
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      try {
        const request = JSON.parse(line)
        const data = request.command === 'row' ? await row(task) : await rpc(request.rpc, request.params)
        console.log(JSON.stringify({ data }))
      } catch (error) {
        console.log(JSON.stringify({ bridge_error: error.message }))
      }
    }
  } else {
    const task = await start()
    const urls = [0, 1, 2].map(n => `https://www.wg-gesucht.de/${10000000 + n}.html`)
    const queue = { kind: 'queue', entries: urls.map(url => ({ url, ss_id: randomUUID() })),
      evidence: 'total_reconciled', expected_total: 3, explanation: 'Three observed outcomes' }
    const data = { kind: 'data', listings: urls.map((url, n) => ({ url,
      captured_at: '2026-12-21T00:00:00.000000Z', status: n === 2 ? 'failure' : 'success',
      text: n === 2 ? null : 'Adresse\nStreet\n12345 Berlin\nVerfügbarkeit',
      screenshot: n === 2 ? null : 'data:image/png;base64,iVBORw0KGgo=', reason: n === 2 ? 'Blocked' : null })) }
    const entries = urls.map((url, n) => ({url, address: n ? null : 'Street, 12345 Berlin',
      latitude: n ? null : 52.52, longitude: n ? null : 13.405, partial_match: n ? null : true,
      geocoding_status: n === 0 ? 'available' : n === 1 ? 'no_address' : 'capture_failed'}))
    // Deliberately reverse provider results: queue URL and ss_id, not array index, own identity.
    const payload = { content: data, queue_geocoding: [...entries].reverse() }
    assert.equal((await collection('prepare', task, {content: data})).error, 'queue_not_saved'); checks++
    assert.equal((await collection('save', task, {content: queue})).value.saved, true); checks++
    const original = await row(task)
    assert.equal((await collection('prepare', task, {content: data}, other)).error, 'task_not_found'); checks++
    assert.equal((await collection('prepare', task, {content: {...data, listings: []}})).error, 'coverage_mismatch'); checks++
    assert.equal((await collection('prepare', task, {content: data})).value.task_id, task); checks++
    assert.deepEqual(await row(task), original); checks++

    const bad = [
      undefined, [], [entries[0], entries[0], entries[2]],
      entries.map((e,n) => n ? e : {...e, latitude: 91}),
      entries.map((e,n) => n ? e : {...e, longitude: '13.4'}),
      entries.map((e,n) => n ? e : {...e, latitude: null}),
      entries.map((e,n) => n ? e : {...e, partial_match: 'true'}),
      entries.map((e,n) => n ? e : {...e, geocoding_status: 'unknown'}),
      entries.map((e,n) => n ? e : {...e, ss_id: randomUUID()}),
      entries.map((e,n) => n ? e : {...e, address: null}),
      entries.map((e,n) => n ? e : {...e, url: 'https://www.wg-gesucht.de/other.html'}),
      entries.map((e,n) => n ? e : {...e, geocoding_status: 'error'}),
    ]
    for (const queue_geocoding of bad) {
      const result = await collection('save', task, {content: data, queue_geocoding})
      assert.equal(result.error, 'invalid_geocoding', JSON.stringify(result)); checks++
      assert.deepEqual(await row(task), original); checks++
    }
    const saved = await collection('save', task, payload)
    assert(saved.value.saved); assert.equal(saved.value.successful, 2); assert.equal(saved.value.failed, 1); checks++
    const committed = await row(task)
    assert.deepEqual(committed.data_content, data); checks++
    assert.deepEqual(committed.queue_content, {...queue, entries: queue.entries.map((e,n) => ({...e,...entries[n]}))}); checks++
    assert.deepEqual((await collection('save', task, {content:queue})).value, { ...saved.value, kind:'queue', successful:0, failed:0 }); checks++
    assert.equal((await collection('save', task, payload)).replayed, true); checks++
    assert.deepEqual(await row(task), committed); checks++
    const changed = {content:data, queue_geocoding: entries.map((e,n) => n ? e : {...e, longitude:13.406})}
    assert.equal((await collection('save', task, changed)).error, 'data_conflict'); checks++
    assert.deepEqual(await row(task), committed); checks++
    const simultaneous = await Promise.all([collection('save', task, payload), collection('save', task, changed)])
    assert.equal(simultaneous[0].replayed, true); assert.equal(simultaneous[1].error, 'data_conflict'); checks++

    await db.exec(await migrationText(migrations.at(-1)))
    assert.deepEqual(await row(task), committed); checks++
    assert.equal((await collection('save', task, payload)).replayed, true); checks++
    await lifecycle('cancel', task)
    assert.equal((await collection('prepare', task, {content:data})).error, 'terminal_task'); checks++
    assert.equal((await collection('save', task, payload)).error, 'terminal_task'); checks++
    const permissions = (await db.query("select has_function_privilege('authenticated','public.apartment_collection_operation(text,uuid,uuid,jsonb)','execute') as public_allowed, has_function_privilege('service_role','public.apartment_collection_operation(text,uuid,uuid,jsonb)','execute') as service_allowed")).rows[0]
    assert.deepEqual(permissions, {public_allowed:false,service_allowed:true}); checks++

    const emptyTask = await start()
    const emptyQueue = {...queue, entries:[], expected_total:0, evidence:'zero_results'}
    const emptyData = {kind:'data', listings:[]}
    assert((await collection('save',emptyTask,{content:emptyQueue})).value.saved); checks++
    assert((await collection('save',emptyTask,{content:emptyData,queue_geocoding:[]})).value.saved); checks++
    assert((await collection('save',emptyTask,{content:emptyQueue})).replayed); checks++
    await lifecycle('cancel',emptyTask)

    // New data saves remain blocked after a state transition during external work.
    const stopped = await start()
    await collection('save',stopped,{content:queue})
    await collection('prepare',stopped,{content:data})
    await lifecycle('cancel',stopped)
    assert.equal((await collection('save',stopped,payload)).error,'terminal_task'); checks++
    assert.equal((await row(stopped)).data_content,null); checks++

    // Identical completed-task replays must not trip the immutable-terminal trigger.
    const completed = await start()
    await collection('save',completed,{content:queue})
    await collection('save',completed,payload)
    await db.query("update public.apartment_search_tasks set state='analyzing',analysis_token=$2 where task_id=$1",[completed,randomUUID()])
    await db.query(`update public.apartment_search_tasks set state='completed',results='{"version":1}',result_version=1 where task_id=$1`,[completed])
    const completeRow = await row(completed)
    assert.equal((await collection('save',completed,payload)).replayed,true); checks++
    assert.equal((await collection('save',completed,{content:queue})).replayed,true); checks++
    assert.equal((await collection('save',completed,changed)).error,'data_conflict'); checks++
    assert.deepEqual(await row(completed),completeRow); checks++

    // Older saved tasks have no enrichment. Never backfill them on a replay.
    const legacy = await start()
    await collection('save',legacy,{content:queue})
    await db.query('update public.apartment_search_tasks set data_content=$2 where task_id=$1',[legacy,data])
    const legacyRow = await row(legacy)
    assert.equal((await collection('save',legacy,payload)).error,'data_conflict'); checks++
    assert.deepEqual(await row(legacy),legacyRow); checks++
    await lifecycle('cancel',legacy)
    console.log(JSON.stringify({ok:true, checks, database:'embedded PostgreSQL', liveServices:false}))
  }
} finally { await db.close() }
