#!/usr/bin/env node
/**
 * 联网冒烟：真实调用五个免 Key 数据源并走真实配额预占，全部用临时状态目录，
 * 不会读写真实用户的 ~/.dsh-tuxun-state 或默认配额文件。需要可访问相应公网服务。
 * 用法：node scripts/geodata-smoke.mjs
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createGeoTools } from '../src/geodata.js'
import { getQuotaStatus } from '../src/quota.js'

const tempState = await mkdtemp(path.join(os.tmpdir(), 'tuxun-live-smoke-'))
process.env.DSH_TUXUN_STATE_DIR = tempState
process.env.DSH_TUXUN_ARTIFACT_DIR = path.join(tempState, 'artifacts')
const geo = Object.fromEntries(createGeoTools({ decorate: async text => text }).map(tool => [tool.name, tool]))

const cases = [
  ['geocode search', 'tuxun_geocode', { action: 'search', query: 'Interlaken', count: 2, language: 'zh' }],
  ['geocode reverse', 'tuxun_geocode', { action: 'reverse', latitude: 46.6863, longitude: 7.8632 }],
  ['terrain', 'tuxun_terrain', { latitude: 46.6863, longitude: 7.8632, radiusM: 800, steps: 3 }],
  ['roads', 'tuxun_roads', { latitude: 46.6863, longitude: 7.8632, radiusM: 300, limit: 35 }],
  ['satellite', 'tuxun_satellite', { latitude: 46.6863, longitude: 7.8632, spanM: 700, size: 512 }],
  ['streetview', 'tuxun_streetview', { latitude: 47.3769, longitude: 8.5417, zoomLevel: 16, limit: 5, download: true }],
]
const results = []
try {
  for (const [label, toolName, args] of cases) {
    const started = Date.now()
    let text
    try {
      text = await geo[toolName].execute(args)
    } catch (err) {
      text = `UNCAUGHT ${err?.stack ?? err}`
    }
    const ms = Date.now() - started
    const firstLines = text.split('\n').slice(0, 5).join('\n')
    results.push({ label, ms, ok: !/^无法执行|UNCAUGHT/.test(text) && !/\n注意：本次/.test(text), preview: firstLines.slice(0, 620) })
    console.log(`\n[${label}] ${ms} ms\n${firstLines.slice(0, 620)}`)
  }
  const status = await getQuotaStatus()
  console.log('\n[quota status after live smoke]', JSON.stringify({
    services: Object.fromEntries(Object.entries(status.services).map(([name, info]) => [name, info.usedToday])),
    images: status.imagesUsed,
    activeImage: status.activeImage?.id ?? null,
  }))
} finally {
  await rm(tempState, { recursive: true, force: true })
}
const allOk = results.every(item => item.ok)
console.log('\n' + JSON.stringify({ ok: allOk, checks: results.map(({ label, ms, ok }) => ({ label, ms, ok })) }))
if (!allOk) process.exitCode = 1
