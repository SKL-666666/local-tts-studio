#!/usr/bin/env node
/** 离线验收：候选坐标校验、地图投影接口数据与只读路由。 */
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
  let status = 0, body = ''
  await registered.handler(Object.assign(Readable.from([]), { method: 'GET' }), {
    writeHead(code) { status = code }, end(chunk) { body += String(chunk ?? '') },
  })
  assert.equal(status, 200)
  const parsed = JSON.parse(body)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.current.title, '地图自检案件')
  console.log(JSON.stringify({ ok: true, route: MAP_PATH, status, candidates: parsed.current.hypotheses.length, located: 2, invalidCoordinateRejected: rejected }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
