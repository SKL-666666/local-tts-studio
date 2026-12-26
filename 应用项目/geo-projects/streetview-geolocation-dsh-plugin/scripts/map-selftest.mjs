#!/usr/bin/env node
/** 离线验收：候选坐标校验、地图投影接口数据、人工拖动写回与路由边界。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { addHypothesis, openCase, updateHypothesis } from '../src/ledger.js'
import { MAP_PATH, getMapSnapshot, registerMapRoute } from '../src/map-route.js'

const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-map-selftest-'))
process.env.DSH_TUXUN_STATE_DIR = temp
try {
  await openCase({ title: '地图自检案件' })
  const first = await addHypothesis({ label: '东京', level: '城市', coverage: 'rich', lat: 35.6762, lon: 139.6503, confidence: 62 })
  assert.equal(first.hypothesis.lat, 35.6762)
  assert.equal(first.hypothesis.confidence, 62)
  await addHypothesis({ label: '候选二', level: '国家', coverage: 'normal' })
  let rejected = false
  try { await addHypothesis({ label: '坏坐标', lat: 91, lon: 0 }) } catch (err) { rejected = /lat \/ lon/.test(err.message) }
  assert.equal(rejected, true, '越界坐标必须被拒绝')
  await updateHypothesis({ label: '候选二', lat: 48.8566, lon: 2.3522, confidence: 41 })
  const snap = await getMapSnapshot()
  assert.equal(snap.current.hypotheses.length, 2)
  assert.equal(snap.current.hypotheses.filter(h => typeof h.lat === 'number').length, 2)
  assert.equal(snap.current.hypotheses.find(h => h.label === '候选二').lon, 2.3522)

  let registered = null
  const ctx = { webServer: { register(def) { registered = def; return () => {} } } }
  registerMapRoute(ctx)
  assert.equal(registered.path, MAP_PATH)
  const request = async (method, payload = null, headers = {}) => {
    let status = 0, body = ''
    const req = Object.assign(Readable.from(payload === null ? [] : [Buffer.from(JSON.stringify(payload), 'utf8')]), {
      method, headers: payload === null ? headers : { 'content-type': 'application/json', ...headers },
    })
    await registered.handler(req, {
      writeHead(code) { status = code }, end(chunk) { body += String(chunk ?? '') },
    })
    return { status, body, parsed: JSON.parse(body) }
  }
  const get = await request('GET')
  assert.equal(get.status, 200)
  const parsed = get.parsed
  assert.equal(parsed.ok, true)
  assert.equal(parsed.current.title, '地图自检案件')
  assert.equal((await request('DELETE')).status, 405, '只允许 GET / POST')

  const caseId = parsed.current.id
  const tokyo = parsed.current.hypotheses.find(h => h.label === '东京')
  const moved = await request('POST', { action: 'move_hypothesis', caseId, hypothesisId: tokyo.id, lat: 35.6895, lon: 139.6917 })
  assert.equal(moved.status, 200)
  assert.equal(moved.parsed.current.hypotheses.find(h => h.id === tokyo.id).lat, 35.6895)
  assert.equal(moved.parsed.current.hypotheses.find(h => h.id === tokyo.id).lon, 139.6917)
  const persisted = await getMapSnapshot()
  assert.equal(persisted.current.hypotheses.find(h => h.id === tokyo.id).lat, 35.6895, '拖动后坐标必须持久化')
  assert.equal((await request('POST', { action: 'move_hypothesis', caseId, hypothesisId: tokyo.id, lat: 91, lon: 0 })).status === 400, true)
  assert.equal((await request('POST', { action: 'delete_case', caseId })).status, 400, '不得通过地图路由删改其它字段')
  assert.equal((await request('POST', { action: 'move_hypothesis', caseId, hypothesisId: 'nope', lat: 1, lon: 2 })).status, 400)
  assert.equal((await request('POST', 'not json', { 'content-type': 'text/plain' })).status, 415)
  console.log(JSON.stringify({ ok: true, route: MAP_PATH, status: get.status, candidates: parsed.current.hypotheses.length, located: 2, invalidCoordinateRejected: rejected, pinDragWriteBack: true, invalidRouteRequestsRejected: true }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
