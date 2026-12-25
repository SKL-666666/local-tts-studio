#!/usr/bin/env node
/**
 * 离线验收：本机 Key 存储（不回显明文）+ Key 主源优先 + 配额/失败自动回退免 Key 通道。
 * 不联网、不使用真实 Key；所有状态写在独立临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { registerConfigRoute } from '../src/config-route.js'
import { createGeoTools } from '../src/geodata.js'
import { getKeyStatus, getProviderKeys, KeyStoreError, providerKeyFile, saveProviderKeys } from '../src/provider-keys.js'

const root = path.resolve(import.meta.dirname, '..')
const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-keys-'))
const keyFile = path.join(temp, 'provider-keys.json')
const artifactDir = path.join(temp, 'artifacts')
const stateDir = path.join(temp, 'state')
const policyFile = path.join(temp, 'quota-policy.json')
const policy = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))
process.env.DSH_TUXUN_KEY_FILE = keyFile
process.env.DSH_TUXUN_ARTIFACT_DIR = artifactDir
process.env.DSH_TUXUN_STATE_DIR = stateDir
process.env.DSH_TUXUN_POLICY_FILE = policyFile
await writeFile(policyFile, JSON.stringify(policy, null, 2))
for (const name of ['DSH_TUXUN_KARTAVIEW_TOKEN', 'DSH_TUXUN_BAIDU_AK', 'DSH_TUXUN_TOMTOM_KEY', 'DSH_TUXUN_OPEN_TOPO_KEY']) delete process.env[name]

const TC = 'secret-tomtom-wxyz'
const BK = 'secret-baidu-1234'
const KK = 'secret-karta-9876'
const OTK = 'secret-opentopo-5566'
const image = (bytes, type = 'image/jpeg', status = 200) => new Response(bytes, { status, headers: { 'content-type': type } })
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const findTool = (tools, name) => tools.find(t => t.name === name)

try {
  // ---- 本机 Key 存储：掩码状态、环境覆盖、旧值保留、清除与输入校验 ----
  assert.equal(providerKeyFile(), keyFile)
  await saveProviderKeys({ baiduAk: BK, tomtomKey: TC })
  await saveProviderKeys({ kartaviewToken: KK })
  assert.deepEqual(await getProviderKeys(), { baiduAk: BK, kartaviewToken: KK, tomtomKey: TC })
  let keyStatus = await getKeyStatus()
  assert.equal(keyStatus.baiduAk.hint, '尾号 1234')
  assert.equal(keyStatus.tomtomKey.source, 'file')
  assert.ok(!JSON.stringify(keyStatus).includes(TC) && !JSON.stringify(keyStatus).includes(BK))
  if (process.platform !== 'win32') assert.equal((await stat(keyFile)).mode & 0o777, 0o600)
  process.env.DSH_TUXUN_TOMTOM_KEY = 'env-tomtom-override-zz99'
  assert.equal((await getProviderKeys()).tomtomKey, 'env-tomtom-override-zz99')
  assert.equal((await getKeyStatus()).tomtomKey.source, 'env')
  delete process.env.DSH_TUXUN_TOMTOM_KEY
  await saveProviderKeys({ tomtomKey: null })
  assert.deepEqual(await getProviderKeys(), { baiduAk: BK, kartaviewToken: KK })
  await assert.rejects(() => saveProviderKeys({ unknownKey: 'x' }), KeyStoreError)
  await assert.rejects(() => saveProviderKeys({ baiduAk: 'bad\nline' }), /单行/)
  // 恢复全套测试 Key。
  await saveProviderKeys({ baiduAk: BK, kartaviewToken: KK, tomtomKey: TC, openTopoKey: OTK })

  // ---- 卫星：TomTom Key 优先，Key 只放请求头、不写入结果，图保存到本地 ----
  let calls = []
  let acquired = []
  const allowed = async ({ service }) => { acquired.push(service); return { allowed: true } }
  const fetchSat = async (input, init = {}) => {
    calls.push({ url: String(input), headers: init.headers ?? {} })
    if (String(input).includes('api.tomtom.com')) return image(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    return image(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  }
  let tools = createGeoTools({ fetchImpl: fetchSat, acquire: allowed, artifactDir })
  let out = await findTool(tools, 'tuxun_satellite').execute({ latitude: 46.6863, longitude: 7.8632, spanM: 700, size: 512 })
  assert.deepEqual(acquired, ['satellite_key'])
  assert.equal(calls.length, 1)
  const ttUrl = new URL(calls[0].url)
  assert.equal(ttUrl.hostname, 'api.tomtom.com')
  assert.match(ttUrl.pathname, /^\/maps\/orbis\/display\/satellite\/tile\/\d+\/\d+\/\d+$/)
  assert.equal(ttUrl.searchParams.get('apiVersion'), '2')
  assert.equal(ttUrl.searchParams.get('key'), null, 'TomTom Key 不应出现在 URL 查询串')
  assert.equal(calls[0].headers['TomTom-Api-Key'], TC)
  assert.match(out, /TomTom Orbis Satellite（Key 主源/)
  assert.ok(!out.includes(TC))
  const ttPath = out.match(/卫星影像已保存：([^\n]+)/)?.[1]
  assert.match(ttPath, /tomtom-sat-/)
  assert.equal((await readFile(ttPath)).length, 4)

  // Key 主源显式停用：不请求主源，自动改用 Esri 免 Key，并明确标出回退。
  calls = []
  acquired = []
  const denyKey = async ({ service }) => {
    acquired.push(service)
    return service === 'satellite_key'
      ? { allowed: false, reason: 'service_disabled', service: 'satellite_key', label: '卫星主源（Key 通道）', dailyLimit: 2500, usedToday: 0, perImageLimit: 250 }
      : { allowed: true }
  }
  tools = createGeoTools({ fetchImpl: fetchSat, acquire: denyKey, artifactDir })
  out = await findTool(tools, 'tuxun_satellite').execute({ latitude: 46.6863, longitude: 7.8632 })
  assert.deepEqual(acquired, ['satellite_key', 'satellite'])
  assert.equal(calls.length, 1)
  assert.equal(new URL(calls[0].url).hostname, 'server.arcgisonline.com')
  assert.match(out, /Esri World Imagery（免 Key 备选）/)
  assert.match(out, /TomTom Orbis Satellite（Key 主源） 当前不可用（服务停用或墙钟到点）/)
  assert.match(out, /通道回退说明/)

  // Key 主源 HTTP 429（额度/频率耗尽）：该通道已预占 1 次不退，切到 Esri 并需再登记备选额度。
  calls = []
  acquired = []
  const fetch429 = async (input, init = {}) => {
    calls.push({ url: String(input), headers: init.headers ?? {} })
    if (String(input).includes('api.tomtom.com')) return json({ detailedError: { message: 'Quota exceeded' } }, 429)
    return image(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  }
  tools = createGeoTools({ fetchImpl: fetch429, acquire: allowed, artifactDir })
  out = await findTool(tools, 'tuxun_satellite').execute({ latitude: 46.6863, longitude: 7.8632 })
  assert.deepEqual(acquired, ['satellite_key', 'satellite'])
  assert.equal(calls.length, 2)
  assert.match(calls[1].url, /server\.arcgisonline\.com/)
  assert.match(out, /TomTom Satellite HTTP 429/)
  assert.match(out, /已自动改用当前成功通道/)
  assert.ok(!out.includes(TC))

  // ---- 街景：中国范围百度 Key 优先；Key 主源停用自动回退 KartaView 免 Key ----
  calls = []
  acquired = []
  const fetchStreet = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, headers: init.headers ?? {} })
    if (url.includes('api.map.baidu.com')) return image(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    if (url.includes('api.kartaview.org')) return json({ result: { data: [] } })
    return json({}, 404)
  }
  tools = createGeoTools({ fetchImpl: fetchStreet, acquire: allowed, artifactDir })
  out = await findTool(tools, 'tuxun_streetview').execute({ latitude: 39.9042, longitude: 116.4074 })
  assert.deepEqual(acquired, ['streetview_key'])
  const bd = new URL(calls[0].url)
  assert.equal(bd.hostname, 'api.map.baidu.com')
  assert.equal(bd.searchParams.get('ak'), BK)
  assert.equal(bd.searchParams.get('location'), '116.4074,39.9042')
  assert.equal(bd.searchParams.get('coordtype'), 'wgs84ll')
  assert.match(out, /百度全景（中国区 Key 主源）|街景查询（百度全景）/)
  assert.match(out, /baidu-panorama-/)
  assert.ok(!out.includes(BK))

  calls = []
  acquired = []
  const denyStreetKey = async ({ service }) => {
    acquired.push(service)
    return service === 'streetview_key'
      ? { allowed: false, reason: 'service_disabled', service: 'streetview_key', label: '街景主源（Key 通道）', dailyLimit: 2500, usedToday: 0, perImageLimit: 250 }
      : { allowed: true }
  }
  tools = createGeoTools({ fetchImpl: fetchStreet, acquire: denyStreetKey, artifactDir })
  out = await findTool(tools, 'tuxun_streetview').execute({ latitude: 39.9042, longitude: 116.4074 })
  assert.deepEqual(acquired, ['streetview_key', 'streetview'])
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /api\.kartaview\.org/)
  assert.equal(calls[0].headers['Access-Token'], undefined)
  assert.match(out, /KartaView 公开接口（免 Key 备选）/)
  assert.match(out, /百度全景（中国区 Key 主源） 当前不可用（服务停用或墙钟到点）/)

  // ---- 境外：KartaView Token 放请求头、不输出；未填 Key 的既有免 Key 行为由 selftest 覆盖 ----
  calls = []
  acquired = []
  const fetchKarta = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, headers: init.headers ?? {} })
    if (url.includes('api.kartaview.org')) {
      return json({ result: { data: [{ id: 7, distance: 12, autoImgProcessingResult: 'OK', shotDate: '2025-01', heading: 90, imageLthUrl: 'https://example.test/photo.jpg' }] } })
    }
    if (url.includes('example.test/photo.jpg')) return image(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    return json({}, 404)
  }
  tools = createGeoTools({ fetchImpl: fetchKarta, acquire: allowed, artifactDir })
  out = await findTool(tools, 'tuxun_streetview').execute({ latitude: 46.6863, longitude: 7.8632, limit: 1 })
  assert.deepEqual(acquired, ['streetview_key'])
  assert.equal(calls[0].headers['Access-Token'], KK)
  assert.ok(!out.includes(KK))
  assert.match(out, /KartaView 账号认证（Key 主源）/)
  assert.match(out, /kartaview-/)

  // ---- 地形：OpenTopography COP30 Key 优先，AAIGrid 最近格点取值，Key 不回显；额度被拒回退 Open-Meteo ----
  calls = []
  acquired = []
  const fetchTerrain = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, headers: init.headers ?? {} })
    if (url.includes('portal.opentopography.org')) {
      const u = new URL(url)
      assert.equal(u.searchParams.get('demtype'), 'COP30')
      assert.equal(u.searchParams.get('outputFormat'), 'AAIGrid')
      assert.equal(u.searchParams.get('API_Key'), OTK)
      const west = Number(u.searchParams.get('west'))
      const south = Number(u.searchParams.get('south'))
      const north = Number(u.searchParams.get('north'))
      const cellsize = (north - south) / 3
      const grid = `ncols 3\nnrows 3\nxllcorner ${west}\nyllcorner ${south}\ncellsize ${cellsize}\nNODATA_value -9999\n600 610 620\n590 600 610\n580 590 600\n`
      return new Response(grid, { status: 200, headers: { 'content-type': 'text/plain' } })
    }
    if (url.includes('api.open-meteo.com')) return json({ elevation: [600, 610, 620, 590, 600, 610, 580, 590, 600] })
    throw new Error('unexpected URL')
  }
  tools = createGeoTools({ fetchImpl: fetchTerrain, acquire: allowed, artifactDir })
  out = await findTool(tools, 'tuxun_terrain').execute({ latitude: 46.6863, longitude: 7.8632, radiusM: 800, steps: 3 })
  assert.deepEqual(acquired, ['terrain_key'])
  assert.equal(calls.length, 1)
  assert.match(out, /OpenTopography · COP30/)
  assert.match(out, /最低 580 m/)
  assert.match(out, /近似坡度约 1\.8%/)
  assert.ok(!out.includes(OTK))
  calls = []
  acquired = []
  const denyTerrainKey = async ({ service }) => {
    acquired.push(service)
    return service === 'terrain_key' ? { allowed: false, reason: 'daily_limit' } : { allowed: true }
  }
  tools = createGeoTools({ fetchImpl: fetchTerrain, acquire: denyTerrainKey, artifactDir })
  out = await findTool(tools, 'tuxun_terrain').execute({ latitude: 46.6863, longitude: 7.8632, radiusM: 800, steps: 3 })
  assert.deepEqual(acquired, ['terrain_key', 'terrain'])
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /api\.open-meteo\.com/)
  assert.match(out, /Open-Meteo Elevation（免 Key 备选）/)
  assert.match(out, /通道回退说明/)

  // ---- Host 配置路由：GET 只给掩码状态；POST 同时保存策略和 Key；非法 Key 不落盘 ----
  let handler
  registerConfigRoute({ webServer: { register(route) { handler = route.handler; return () => {} } } })
  async function call(method, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    let statusCode = 0
    let payload = ''
    const res = {
      writeHead(code) { statusCode = code },
      setHeader() {},
      end(value) { payload = Buffer.isBuffer(value) ? value.toString('utf8') : String(value ?? '') },
    }
    await handler(req, res)
    return { statusCode, body: JSON.parse(payload), raw: payload }
  }
  let reply = await call('GET')
  assert.equal(reply.statusCode, 200)
  assert.equal(reply.body.ok, true)
  assert.equal(reply.body.keys.baiduAk.configured, true)
  assert.equal(reply.body.keys.baiduAk.source, 'file')
  assert.ok(!reply.raw.includes(BK) && !reply.raw.includes(TC) && !reply.raw.includes(KK) && !reply.raw.includes(OTK))
  const newKeys = { ...(await getProviderKeys()), tomtomKey: 'secret-tomtom-new-4433' }
  const nextPolicy = { ...policy, dailyImageLimit: 12 }
  reply = await call('POST', { ...nextPolicy, keys: { tomtomKey: newKeys.tomtomKey } })
  assert.equal(reply.statusCode, 200)
  assert.equal(reply.body.keys.tomtomKey.configured, true)
  assert.equal(reply.body.policy.dailyImageLimit, 12)
  assert.ok(!reply.raw.includes(newKeys.tomtomKey) && !reply.raw.includes(BK))
  assert.equal((await getProviderKeys()).tomtomKey, newKeys.tomtomKey)
  reply = await call('POST', { ...nextPolicy, keys: { notAllowed: 'should-not-store' } })
  assert.equal(reply.statusCode, 400)
  assert.match(reply.body.error, /未知 Key 字段/)
  reply = await call('GET')
  assert.equal(reply.body.policy.dailyImageLimit, 12)
  assert.equal(reply.body.keys.tomtomKey.configured, true)

  console.log(JSON.stringify({
    ok: true,
    keyStore: { masked: true, envOverride: true, clear: true, rejectUnknown: true },
    satellite: { keyFirst: true, keyHeaderOnly: true, quotaFallback: true, error429Fallback: true },
    streetview: { baiduChinaKeyFirst: true, baiduKeyNotEchoed: true, quotaFallbackKartaView: true, kartaviewTokenHeader: true },
    configRoute: { getMasked: true, postKeyWithPolicy: true, invalidKeyRejected: true },
  }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
