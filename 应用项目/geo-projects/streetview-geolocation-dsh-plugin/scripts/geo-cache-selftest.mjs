#!/usr/bin/env node
/** 离线验收：地理缓存的在线优先、落盘命中、离线包、stale 回退与脱敏。 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GEO_CACHE_VERSION, createGeoCache, geoCacheToolText, safeUrlLabel, wrapFetchWithCache } from '../src/geo-cache.js'

const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-geo-cache-'))
const dir = path.join(temp, 'cache')
const pack = path.join(temp, 'offline-pack.json')
let calls = 0
let mode = 'ok'
const upstream = async (url) => {
  calls++
  if (mode === 'network') throw new Error('network down')
  if (mode === '500') return new Response('upstream error', { status: 500 })
  if (mode === '404') return new Response('not found', { status: 404 })
  return new Response(JSON.stringify({ url, n: calls }), { status: 200, headers: { 'content-type': 'application/json' } })
}
try {
  assert.ok(!safeUrlLabel('https://example.com/a?token=SECRET123&x=1').includes('SECRET123'), '缓存标签必须脱敏疑似密钥')
  const cache = createGeoCache({ directory: dir, fetchImpl: upstream, offline: false })
  const fetchCached = wrapFetchWithCache(upstream, cache)
  const url = 'https://example.test/tiles?token=SECRET123&z=3'
  const miss = await fetchCached(url)
  assert.equal(miss.headers.get('x-dsh-geo-cache'), 'miss')
  assert.equal(miss.status, 200)
  assert.equal(calls, 1)
  const hit = await fetchCached(url)
  assert.equal(hit.headers.get('x-dsh-geo-cache'), 'miss', '在线时优先真实上游')
  assert.equal(calls, 2)
  assert.equal((await (await hit).json()).n, 2)

  const offline = createGeoCache({ directory: dir, fetchImpl: upstream, offline: true })
  const cached = await offline.fetch(url)
  assert.equal(cached.headers.get('x-dsh-geo-cache'), 'offline')
  assert.equal(calls, 2, '离线命中不得调用上游')
  const text = await geoCacheToolText({ action: 'stats' }, offline, async t => t)
  assert.match(text, /离线模式 开/)
  await assert.rejects(() => offline.fetch('https://example.test/missing'), /离线模式没有缓存/)

  mode = 'network'
  const stale = await offline.fetch(url)
  assert.equal(stale.headers.get('x-dsh-geo-cache'), 'offline')
  const onlineStale = await cache.fetch(url)
  assert.equal(onlineStale.headers.get('x-dsh-geo-cache'), 'stale', '断网/5xx 可回退过期缓存')
  mode = '500'
  assert.equal((await cache.fetch(url)).headers.get('x-dsh-geo-cache'), 'stale')
  mode = '404'
  assert.equal((await cache.fetch(url)).status, 404, '404 不得被旧缓存掩盖')

  mode = 'ok'
  const exported = await cache.exportPack(pack)
  assert.equal(JSON.parse(await readFile(pack, 'utf8')).version, GEO_CACHE_VERSION)
  const fresh = createGeoCache({ directory: path.join(temp, 'fresh'), fetchImpl: upstream, offline: true })
  const imported = await fresh.importPack(pack)
  assert.ok(imported.imported >= 1)
  const fromPack = await fresh.fetch(url)
  assert.equal(fromPack.headers.get('x-dsh-geo-cache'), 'offline')
  const cleared = await fresh.clear()
  assert.equal(cleared.removed, imported.imported)
  console.log(JSON.stringify({ ok: true, onlineFirst: true, diskHit: true, offlinePack: true, staleFallback: true, deterministic404NotMasked: true, secretRedacted: true }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
