#!/usr/bin/env node
/** 0.20.0 离线回归：枚举计划/Top-K 地理分散、透视测距、误差区间、最终核验反证闸门。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const state = await mkdtemp(path.join(os.tmpdir(), 'tuxun-reason-'))
process.env.DSH_TUXUN_STATE_DIR = state
const { createEnumTool } = await import('../src/reason.js')
const { createMeasureTools } = await import('../src/measure.js')
const ledger = await import('../src/ledger.js')
try {
  const enumerate = createEnumTool()
  const plan = await enumerate.execute({ action: 'plan', minLat: 45, maxLat: 47, minLon: 5, maxLon: 8, spacingKm: 10 })
  assert.match(plan, /枚举计划/)
  assert.match(plan, /≈ 552 个点位/)
  assert.match(plan, /粗网格/)
  const points = await enumerate.execute({ action: 'points', minLat: 45, maxLat: 45.1, minLon: 5, maxLon: 5.1, spacingKm: 10 })
  assert.match(points, /待评估假设/)
  assert.match(points, /45\.089831,5/)
  const clustered = await enumerate.execute({
    action: 'cluster', radiusKm: 200, topK: 5,
    candidates: [{ lat: 10, lon: 10, score: 0.9, label: 'A' }, { lat: 10.02, lon: 10.02, score: 0.8, label: 'B' }, { lat: 41.9, lon: 12.5, score: 0.7, label: 'C' }],
  })
  assert.match(clustered, /得到 2 个地理簇/)
  assert.match(clustered, /同簇合并：A、B/)
  assert.match(clustered, /不要为凑满 Top-K/)
  assert.match(await enumerate.execute({ action: 'points', minLat: 0, maxLat: 90, minLon: 0, maxLon: 180, spacingKm: 1, limit: 5000 }), /无法执行|超过|上限|limit/)

  const measure = createMeasureTools()[0]
  const horizon = await measure.execute({ mode: 'horizon', cameraHeightM: 1.5, horizonRowPx: 500, targetBaseRowPx: 700, focalPx: 1000 })
  assert.match(horizon, /水平地面距离 ≈ f·h \/ Δy = 7\.50 m/)
  assert.match(horizon, /前提：地面近似水平/)
  const uncertainty = await measure.execute({ mode: 'uncertainty', estimate: 820, plusMinusPct: 25 })
  assert.match(uncertainty, /区间 ≈ \[615\.00, 1025\.00\]/)
  assert.match(uncertainty, /不能伪装精确坐标/)
  assert.match(await measure.execute({ mode: 'horizon', cameraHeightM: 1.5, horizonRowPx: 500, targetBaseRowPx: 400, focalPx: 1000 }), /无法执行/)

  await ledger.openCase({ title: '核验反证回归' })
  await ledger.addHypothesis({ label: '候选A', level: '中观', coverage: 'normal' })
  await ledger.updateHypothesis({ label: '候选A', status: 'supported' })
  await ledger.addVerification({ hypothesis: '候选A', kind: 'roads', prediction: '道路走向应一致', observed: '路网与预测一致', result: 'supports' })
  const warned = await ledger.closeCase({ summary: '测试' })
  assert.equal(warned.closed, false)
  assert.ok(warned.warnings.some(w => /尚缺卫星最终核验/.test(w)))
  await ledger.addVerification({ hypothesis: '候选A', kind: 'satellite', prediction: '河流应在建筑北侧', observed: '卫星影像显示河流在南侧，明显矛盾', result: 'contradicts' })
  const blocked = await ledger.closeCase({ summary: '测试' })
  assert.equal(blocked.closed, false)
  assert.ok(blocked.blocking.some(w => /f2\(卫星\/航拍\).*明显矛盾/.test(w)))
  assert.ok(!blocked.warnings.some(w => /尚缺卫星最终核验/.test(w)), '有卫星反证时不应再误报缺卫星核验')
  console.log(JSON.stringify({ ok: true, enumActions: ['plan', 'points', 'cluster'], measureModes: ['horizon', 'uncertainty'], blockedByContradictorySatellite: true }))
} finally {
  await rm(state, { recursive: true, force: true })
}
