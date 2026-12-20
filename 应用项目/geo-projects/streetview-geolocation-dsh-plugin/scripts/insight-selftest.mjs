#!/usr/bin/env node
/** 离线自检：本地几何计算 + Wikimedia 邻近检索（mock 网络与配额，不连外网）。 */
import assert from 'node:assert/strict'
import { createLandmarkTool } from '../src/landmarks.js'
import { createMeasureTools } from '../src/measure.js'

const measures = Object.fromEntries(createMeasureTools().map(t => [t.name, t]))
const m = measures.tuxun_measure
assert.match(await m.execute({ mode: 'distance', knownSizeM: 10, pixelSize: 100, focalPx: 1000 }), /距离 = 尺寸 \/ \(2·tan\(角宽\/2\)\) ≈ 100\.00 m/)
assert.match(await m.execute({ mode: 'distance', knownSizeM: 10, pixelSize: 100, fovDeg: 60, imageSizePx: 1000 }), /由视场角 60°/)
assert.match(await m.execute({ mode: 'size', distanceM: 100, angleDeg: 1.1459 }), /≈ 2\.00 m/)
assert.match(await m.execute({ mode: 'shadow', knownSizeM: 10, shadowLengthM: 10 }), /太阳高度角 = atan\(物高 \/ 影长\) = 45\.00°/)
assert.match(await m.execute({ mode: 'bearing', headingDeg: 350, offsetDeg: 20 }), /10\.00°/)
assert.match(await m.execute({ mode: 'angle', angleDeg: 5 }), /5\.00°/)
assert.match(await m.execute({ mode: 'distance', knownSizeM: 10 }), /无法执行：需要给出 angleDeg/)
assert.match(await m.execute({ mode: 'bogus' }), /无法执行：mode 只能是/)

const calls = []
const acquireLog = []
const mockFetch = async (url) => {
  const u = new URL(String(url))
  calls.push(u)
  assert.equal(acquireLog.length, calls.length, '必须先预占配额再联网')
  const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.hostname === 'en.wikipedia.org') {
    assert.equal(u.searchParams.get('generator'), 'geosearch')
    assert.equal(u.searchParams.get('ggscoord'), '46.6863|7.8632')
    return json({ query: { pages: [
      { pageid: 2, title: 'Harder Kulm', dist: 1500.4, coordinates: [{ lat: 46.697, lon: 7.855 }], extract: 'A mountain near Interlaken.', thumbnail: { source: 'https://upload.example/h.jpg' } },
      { pageid: 1, title: 'Interlaken', dist: 10.2, coordinates: [{ lat: 46.686, lon: 7.863 }], extract: 'A town in Switzerland.' },
    ] } })
  }
  if (u.hostname === 'commons.wikimedia.org') {
    assert.equal(u.searchParams.get('ggsnamespace'), '6')
    return json({ query: { pages: [
      { pageid: 3, title: 'File:Interlaken.jpg', dist: 25, coordinates: [{ lat: 46.6864, lon: 7.8633 }], imageinfo: [{ thumburl: 'https://upload.example/t.jpg', mime: 'image/jpeg', extmetadata: { ImageDescription: { value: '<p>A street</p>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
    ] } })
  }
  throw new Error(`unexpected URL ${url}`)
}
const tool = createLandmarkTool({
  fetchImpl: mockFetch,
  acquire: async ({ service }) => { acquireLog.push(service); return { allowed: true, service, requested: 1 } },
  decorate: async text => text,
})
const wiki = await tool.execute({ latitude: 46.6863, longitude: 7.8632 })
assert.match(wiki, /来源 Wikipedia \(en\)；返回 2 条/)
assert.ok(wiki.indexOf('Interlaken — 距中心 10 m') < wiki.indexOf('Harder Kulm — 距中心 1500 m'))
assert.match(wiki, /A mountain near Interlaken\./)
assert.match(wiki, /wikipedia\.org\/wiki\/Harder_Kulm/)
assert.deepEqual(acquireLog, ['other'])
const commons = await tool.execute({ latitude: 46.6863, longitude: 7.8632, source: 'commons', lang: 'zh', radiusM: 1200, limit: 3 })
assert.match(commons, /来源 Wikimedia Commons；返回 1 条/)
assert.match(commons, /File:Interlaken\.jpg — 距中心 25 m/)
assert.match(commons, /A street/)
assert.match(commons, /CC BY-SA 4\.0/)
assert.equal(calls[1].hostname, 'commons.wikimedia.org')
const before = acquireLog.length
assert.match(await tool.execute({ latitude: 100, longitude: 7 }), /无法执行：latitude必须是/)
assert.equal(acquireLog.length, before, '参数错误不得预占额度')

console.log(JSON.stringify({ ok: true, measure: ['distance', 'size', 'shadow', 'bearing', 'angle'], landmarkSources: ['wikipedia', 'commons'], acquireLog }))
