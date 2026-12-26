/**
 * 图寻模式 · 计划 4 的外部地理查询工具。
 *
 * 全部走当前网络实测可达的免 Key 公共服务，每次工具调用在真发请求前
 * 由本模块内部向 tuxun_quota 记录用量（geocode / road / terrain / satellite / streetview）；按 0.23.0 策略不限设置次数。
 * 模型直接调用这些工具即可，不要再手动 acquire 一遍；重试和拍照失败不退额度。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { acquireQuota, formatAcquireResult, QuotaError } from './quota.js'
import { getProviderKeys, KeyStoreError } from './provider-keys.js'
import { autoInspectImage, formatAutoViewNotice, inspectImageView } from './image-view.js'
import { createGeoCache, geoCacheToolText, wrapFetchWithCache } from './geo-cache.js'

export class GeoError extends Error {}

const OVERPASS_URL = 'https://overpass.openstreetmap.fr/api/interpreter'
const KARTAVIEW_URL = 'https://api.kartaview.org/2.0/photo/'
const NOMINATIM = 'https://geocoding-api.open-meteo.com/v1/search'
const REVERSE_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client'
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation'
const SATELLITE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export'
const TOMTOM_SATELLITE_TILE = 'https://api.tomtom.com/maps/orbis/display/satellite/tile'
const BAIDU_PANORAMA_URL = 'https://api.map.baidu.com/panorama/v2'
const OPENTOPO_DEM_URL = 'https://portal.opentopography.org/API/globaldem'
const USER_AGENT = 'dsh-tuxun-plugin/0.6 (geolocation research; contact: local user)'
const ATTR_SOURCE = '包含 © OpenStreetMap 贡献者，ODbL'
let artifactSeq = 0

function artifactDirectory() {
  const configured = String(process.env.DSH_TUXUN_ARTIFACT_DIR ?? '').trim()
  return configured ? path.resolve(configured) : path.join(os.tmpdir(), 'dsh-tuxun-artifacts')
}

function errorText(err) {
  const msg = err?.name === 'AbortError' || err?.name === 'TimeoutError'
    ? '请求超时'
    : String(err?.message ?? err ?? '未知错误')
  return msg.length > 260 ? `${msg.slice(0, 260)}…` : msg
}

async function request(url, options = {}, fetchImpl = globalThis.fetch, timeoutMs = 20000) {
  try {
    return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    throw new GeoError(errorText(err))
  }
}

async function jsonFrom(response) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  if (!response.ok) {
    const short = text.replace(/\s+/g, ' ').trim().slice(0, 180)
    throw new GeoError(`HTTP ${response.status}${short ? `：${short}` : ''}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new GeoError('返回内容不是有效 JSON')
  }
}

function numberArg(args, name, { fallback, min = -Infinity, max = Infinity } = {}) {
  const raw = args?.[name]
  if (raw === undefined || raw === null || raw === '') {
    if (fallback !== undefined) return fallback
    throw new GeoError(`缺少参数 ${name}`)
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new GeoError(`${name} 必须是 ${min}–${max} 之间的数字（收到 ${raw}）`)
  }
  return value
}

function intArg(args, name, { fallback, min, max }) {
  const value = numberArg(args, name, { fallback, min, max })
  if (!Number.isInteger(value)) throw new GeoError(`${name} 必须是整数`)
  return value
}

function coordinateArgs(args) {
  const latitude = numberArg(args, 'latitude', { min: -90, max: 90 })
  const longitude = numberArg(args, 'longitude', { min: -180, max: 180 })
  return { latitude, longitude }
}

function round(value, digits = 6) {
  const f = 10 ** digits
  return Math.round(value * f) / f
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const rad = d => d * Math.PI / 180
  const dLat = rad(lat2 - lat1)
  const dLon = rad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** 最近路段几何：最近点距离与该段的无向轴线方位（0–359°，正北顺时针）。 */
function nearestRoadGeometry(points, queryLat, queryLon) {
  const pts = Array.isArray(points)
    ? points.map(p => ({ lat: Number(p?.lat), lon: Number(p?.lon) })).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon))
    : []
  if (pts.length < 2) return null
  const mLat = 111320
  const mLon = 111320 * Math.max(0.01, Math.cos(queryLat * Math.PI / 180))
  const xy = pts.map(p => ({ x: (p.lon - queryLon) * mLon, y: (p.lat - queryLat) * mLat }))
  let best = null
  for (let i = 1; i < xy.length; i++) {
    const a = xy[i - 1]
    const b = xy[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 0.01) continue
    const t = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2))
    const px = a.x + t * dx
    const py = a.y + t * dy
    const dist = Math.hypot(px, py)
    if (!best || dist < best.distance) {
      const bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360
      const entry = dist > 0.5 ? (Math.atan2(px, py) * 180 / Math.PI + 360) % 360 : null
      best = { distance: dist, bearing, entry }
    }
  }
  return best
}

/** 解析模型从截图换算的道路无向轴线（统一到 0–180°）；转换失败抛 GeoError。 */
function parseObservedAxes(raw) {
  if (raw == null || raw === '') return []
  const tokens = Array.isArray(raw) ? raw : String(raw).split(/[，,;；\s]+/)
  const values = tokens.filter(token => String(token).trim() !== '').map(Number)
  if (values.length > 8) throw new GeoError('observedAxes 最多 8 个角度')
  if (values.some(v => !Number.isFinite(v) || v < -360 || v > 720)) throw new GeoError('observedAxes 应为角度数字（如 35,105），最多 8 个')
  return values.map(v => ((v % 180) + 180) % 180)
}

function axisDifference(a, b) {
  const diff = Math.abs(a - b) % 180
  return Math.min(diff, 180 - diff)
}

function cleanText(value, max = 180) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 解析 ESRI ASCII Grid（OpenTopography globaldem 的 AAIGrid 输出）。 */
function parseAaiGrid(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const header = {}
  let index = 0
  while (index < lines.length) {
    const match = lines[index].trim().match(/^(ncols|nrows|xllcorner|xllcenter|yllcorner|yllcenter|cellsize|nodata_value)\s+([-+0-9.eE]+)$/i)
    if (!match) break
    header[match[1].toLowerCase()] = Number(match[2])
    index++
  }
  const ncols = Math.trunc(header.ncols)
  const nrows = Math.trunc(header.nrows)
  const cellsize = header.cellsize
  const xll = Number.isFinite(header.xllcorner) ? header.xllcorner : header.xllcenter - cellsize / 2
  const yll = Number.isFinite(header.yllcorner) ? header.yllcorner : header.yllcenter - cellsize / 2
  if (!(ncols > 0 && nrows > 0 && ncols * nrows <= 4_000_000 && cellsize > 0 && Number.isFinite(xll) && Number.isFinite(yll))) {
    throw new GeoError('OpenTopography 返回的 ASCII Grid 头无效或范围过大')
  }
  const values = []
  for (const line of lines.slice(index)) {
    for (const token of line.trim().split(/\s+/)) {
      if (!token) continue
      const value = Number(token)
      if (!Number.isFinite(value)) throw new GeoError('OpenTopography ASCII Grid 含非数字高程')
      values.push(value)
    }
  }
  if (values.length < ncols * nrows) throw new GeoError(`OpenTopography ASCII Grid 高程数量不足（${values.length}/${ncols * nrows}）`)
  return { ncols, nrows, cellsize, xll, yll, nodata: Number.isFinite(header.nodata_value) ? header.nodata_value : -9999, values }
}

function formatTerrain({ values, pts, p, n, heading, sourceLine, channel }) {
  const min = Math.min(...values)
  const max = Math.max(...values)
  const minIndex = values.indexOf(min)
  const maxIndex = values.indexOf(max)
  const lines = [
    heading,
    `中心：${round(p.latitude, 6)}, ${round(p.longitude, 6)}；采样范围：中心 ±${p.radiusM} m；${n}×${n} 网格（步长约 ${n > 1 ? Math.round(2 * p.radiusM / (n - 1)) : 0} m）`,
    ...(n === 1
      ? [`中心附近高程：${values[0]} m`]
      : [
          '高程矩阵（单位为米；每行从北到南，每行内从西到东）：',
          ...Array.from({ length: n }, (_, row) => `${row === 0 ? '北' : row === n - 1 ? '南' : ' '} ${values.slice(row * n, row * n + n).map(v => String(v).padStart(6)).join(' ')}`),
          `最低 ${min} m（约 ${round(pts[minIndex].lat, 5)}, ${round(pts[minIndex].lon, 5)}）；最高 ${max} m（约 ${round(pts[maxIndex].lat, 5)}, ${round(pts[maxIndex].lon, 5)}）；范围内高差约 ${Math.round(max - min)} m。`,
        ]),
  ]
  if (n >= 3) {
    const mid = Math.floor(n / 2)
    const stepM = 2 * p.radiusM / (n - 1)
    const at = (row, col) => values[row * n + col]
    const dzdx = (at(mid, mid + 1) - at(mid, mid - 1)) / (2 * stepM) * 100
    const dzdy = (at(mid - 1, mid) - at(mid + 1, mid)) / (2 * stepM) * 100
    const slopePct = Math.hypot(dzdx, dzdy)
    const aspect = (Math.atan2(dzdx, dzdy) * 180 / Math.PI + 360) % 360
    lines.push(`中心处近似坡度约 ${slopePct.toFixed(1)}%（东向升 ${dzdx >= 0 ? '+' : ''}${dzdx.toFixed(1)}%、北向升 ${dzdy >= 0 ? '+' : ''}${dzdy.toFixed(1)}%）；上坡方向约 ${Math.round(aspect)}°（自正北顺时针）。只按低分辨率格网有限差分，只能作山势/谷地辅助。`)
    // 自动山脊仰角剖面：与截图里“峰位、左右肩相对高度、层叠次序”做正向预测比较。
    const centerIdx = mid * n + mid
    const eyeM = Number.isFinite(p.eyeHeightM) ? p.eyeHeightM : 0
    const eyeAltitude = values[centerIdx] + eyeM
    const sectorNames = ['北 N', '东北 NE', '东 E', '东南 SE', '南 S', '西南 SW', '西 W', '西北 NW']
    const sectors = sectorNames.map(() => ({ value: null }))
    const angles = []
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const index = row * n + col
        if (index === centerIdx) continue
        const north = pts[index].north - pts[centerIdx].north
        const east = pts[index].east - pts[centerIdx].east
        const distance = Math.hypot(north, east)
        if (distance < 0.5) continue
        const azimuth = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360
        const elevation = Math.atan2(values[index] - eyeAltitude, distance) * 180 / Math.PI
        const item = {
          azimuth, elevation, distance, relativeHeight: Math.round((values[index] - eyeAltitude) * 10) / 10,
          altitude: values[index], sector: Math.round(azimuth / 45) % 8,
        }
        angles.push(item)
        const slot = sectors[item.sector]
        if (!slot.value || item.elevation > slot.value.elevation) slot.value = item
      }
    }
    const nice = v => `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`
    lines.push(`山脊仰角轮廓预测（自动由同一高程格网计算；视点取中心地面${eyeM ? ` + eyeHeightM ${eyeM} m` : '（eyeHeightM=0，即眼高忽略；在高楼/山坡上应设 eyeHeightM）'}，地球曲率未单独修正；只覆盖这个网格的采样点）：`)
    lines.push(`- 八方位各自最大仰角：${sectors.map((slot, i) => slot.value ? `${sectorNames[i]} ${nice(slot.value.elevation)}（方位 ${Math.round(slot.value.azimuth)}°、距 ${Math.round(slot.value.distance)} m、高程 ${slot.value.altitude} m）` : `${sectorNames[i]} 无采样点`).join('；')}`)
    const highest = [...angles].sort((a, b) => b.elevation - a.elevation).slice(0, Math.min(8, angles.length))
    if (highest.length) {
      lines.push(`- 仰角最高采样点：${highest.map((it, i) => `${i + 1}) 方位 ${Math.round(it.azimuth)}° / 仰角 ${nice(it.elevation)} / 距 ${Math.round(it.distance)} m / 相对视点 ${it.relativeHeight >= 0 ? '+' : ''}${it.relativeHeight} m`).join('；')}`)
      if (highest[0].elevation <= 0) lines.push('- 当前网格没有高于视点的高地；这不等于平原，可能是半径太小、视点本来就高或山在更远处，增大 radiusM/steps 再看。')
    }
    lines.push('- 用法：把截图中的峰位和左右肩换算为相对镜头的方位/仰角比例，与上面预测比较；先只信相对峰位与仰角排序，不把单个低分格点、绝对海拔或“有山”当匹配，更不能当建筑高度或测绘坐标。')
  }
  if (channel) lines.push(channel)
  lines.push(sourceLine)
  return lines.join('\n')
}

async function saveImage(prefix, buffer, contentType) {
  const dir = artifactDirectory()
  await mkdir(dir, { recursive: true })
  const ext = /jpe?g/i.test(contentType) ? 'jpg' : 'png'
  const file = path.join(dir, `${prefix}-${Date.now()}-${++artifactSeq}.${ext}`)
  await writeFile(file, buffer)
  return file
}

/** 保存原图后立刻生成自动裁切放大细节；本地预处理失败只降级为警告，不影响取图。 */
async function saveImageWithViews(prefix, buffer, contentType) {
  const file = await saveImage(prefix, buffer, contentType)
  const views = await autoInspectImage(file, { prefix: `${path.basename(file, path.extname(file)).slice(0, 58)}-detail`, target: 1024 })
  return { file, views }
}

/** 调外部数据前先记一次用量；仅在服务停用或墙钟到点等闸门拒绝时不发请求。 */
async function external({ service, purpose, decorate, acquire = acquireQuota, fetchImpl = globalThis.fetch, fn }) {
  let grant
  try {
    grant = await acquire({ service, units: 1, purpose })
  } catch (err) {
    if (err instanceof QuotaError) return decorate(`无法执行：${err.message}`)
    throw err
  }
  if (!grant.allowed) return decorate(formatAcquireResult(grant))
  try {
    return decorate(await fn(grant))
  } catch (err) {
    if (err instanceof QuotaError) return decorate(`无法执行：${err.message}`)
    if (err instanceof GeoError) {
      return decorate(`${err.message}\n注意：本次 ${service} 已记录 1 次用量；不要立即重复同一请求，先核对参数或向用户说明。`)
    }
    throw err
  }
}

/**
 * Key 主源 → 免 Key 备选。只有在配置了 Key 的通道时才会走到这里；
 * 没填 Key 时 providers 只有免 Key 通道，仍由原来的 external 处理（保持结果格式）。
 * 每个通道单独记录其服务的 1 次用量；Key 通道失败或不可用不中断，继续回退。
 */
async function routedExternal({ service, keyService, purpose, decorate, acquire = acquireQuota, providers }) {
  if (!providers.length) return decorate('无法执行：当前没有可用的外部数据通道（既未配置 Key，也没有免 Key 备选）。')
  if (providers.every(provider => !provider.keyed)) {
    return external({ service, purpose, decorate, acquire, fn: providers[0].run })
  }
  const failures = []
  let keyBucketBlocked = false
  for (const provider of providers) {
    if (provider.keyed && keyBucketBlocked) continue
    const bucket = provider.keyed ? keyService : service
    let grant
    try {
      grant = await acquire({ service: bucket, units: 1, purpose: `${purpose} · ${provider.label}` })
    } catch (err) {
      if (err instanceof QuotaError) {
        failures.push(`${provider.label}：${err.message}`)
        if (provider.keyed) keyBucketBlocked = true
        continue
      }
      throw err
    }
    if (!grant.allowed) {
      failures.push(`${provider.label} 当前不可用（服务停用或墙钟到点）`)
      if (provider.keyed) keyBucketBlocked = true
      continue
    }
    try {
      const text = await provider.run()
      const note = failures.length
        ? `\n通道回退说明：${failures.join('；')}。已自动改用当前成功通道；前面未成功的 Key 主源若已发请求，其用量仍如实记录。`
        : ''
      return decorate(text + note)
    } catch (err) {
      if (err instanceof QuotaError) { failures.push(`${provider.label}：${err.message}`); continue }
      if (err instanceof GeoError) { failures.push(`${provider.label} 失败：${err.message}`); continue }
      throw err
    }
  }
  return decorate(`无法执行：所有外部数据通道均未成功；若已发出请求，对应用量仍如实记录，不要立即原样重试。\n原因：${failures.join('；')}`)
}

/** 判断坐标是否在中国大陆及近海范围（只用于优先选百度全景，不用来判定定位结果）。 */
function inChinaMainland(latitude, longitude) {
  return latitude >= 3.8 && latitude <= 53.6 && longitude >= 73.6 && longitude <= 135.2
}

function headerContentType(response, fallback = '') {
  return String(response?.headers?.get?.('content-type') ?? fallback)
}

function schema(name, description, properties, required = []) {
  return {
    name,
    description,
    parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  }
}

/**
 * 创建五个地理查询工具。fetchImpl / acquire / decorate / artifactDir 可注入，
 * 便于离线自检；正常运行使用 global fetch 与真实配额状态。
 */
export function createGeoTools({ fetchImpl = (...args) => globalThis.fetch(...args), acquire = acquireQuota, decorate = async text => text, artifactDir = null, readKeys = getProviderKeys, geoCache = null } = {}) {
  if (artifactDir) process.env.DSH_TUXUN_ARTIFACT_DIR = artifactDir
  const cache = geoCache === false ? null : (geoCache ?? createGeoCache({ fetchImpl }))
  const cachedFetch = wrapFetchWithCache(fetchImpl, cache)
  fetchImpl = cachedFetch

  const geocode = schema('tuxun_geocode', '把候选地名转为经纬度，或把经纬度反查为行政区。内部自动记录 1 次 geocode 用量，不受设置次数门槛约束，直接调用即可，不要手动 tuxun_quota acquire。action="search" 用 query 查地名（如 “Interlaken”“巴西 圣保罗”）；action="reverse" 用 latitude/longitude 查国家、一级行政区、城市、邮编。结果只是地理字典，地名同名很常见，需结合图片证据；不返回道路级导航。', {
    action: { type: 'string', description: 'search 查地名坐标 / reverse 坐标反查行政区', enum: ['search', 'reverse'] },
    query: { type: 'string', description: 'search：地名、城市、区县名，可中英文' },
    count: { type: 'number', description: 'search：返回条数 1–8，默认 5' },
    language: { type: 'string', description: 'search：结果语言代码，如 zh、en（默认 zh）' },
    latitude: { type: 'number', description: 'reverse：纬度 -90–90' },
    longitude: { type: 'number', description: 'reverse：经度 -180–180' },
  }, ['action'])

  geocode.execute = async (args = {}) => {
    const action = String(args.action ?? '').trim().toLowerCase()
    if (!['search', 'reverse'].includes(action)) return decorate('无法执行：action 只能是 search 或 reverse。')
    try {
      if (action === 'search') {
        const query = cleanText(args.query, 120)
        if (!query) throw new GeoError('search 需要非空 query')
        const count = intArg(args, 'count', { fallback: 5, min: 1, max: 8 })
        const language = String(args.language ?? 'zh').trim() || 'zh'
        if (!/^[a-zA-Z]{2,3}$/.test(language)) throw new GeoError('language 应为 zh、en 这类 2–3 位语言码')
        return await external({
          service: 'geocode', purpose: `地名转坐标：${query.slice(0, 40)}`, decorate, acquire, fetchImpl: cachedFetch,
          fn: async () => {
            const url = new URL(NOMINATIM)
            url.searchParams.set('name', query)
            url.searchParams.set('count', String(count))
            url.searchParams.set('language', language)
            url.searchParams.set('format', 'json')
            const data = await jsonFrom(await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, fetchImpl))
            const rows = Array.isArray(data?.results) ? data.results : []
            if (!rows.length) return `地名检索无结果：${query}。试着去掉区县名/换当地语言/只留城市名；仍无结果可用 web_search 查行政区坐标。`
            const lines = [`地名检索：${query}（${language}，共 ${rows.length} 条；坐标 0–1 就够，不要连续重复同词调用）`]
            rows.forEach((r, i) => {
              const admin = [r.admin1, r.admin2, r.admin3].filter(Boolean).join(' / ')
              const extra = [r.elevation != null ? `海拔 ${r.elevation} m` : null, r.population ? `人口 ${r.population}` : null, r.postcode ?? null].filter(Boolean).join('；')
              lines.push(`${i + 1}. ${r.name ?? '—'}（${r.country ?? '—'} ${r.country_code ?? ''}）${admin ? ` — ${admin}` : ''}`)
              lines.push(`   坐标：${round(Number(r.latitude), 6)}, ${round(Number(r.longitude), 6)}；类型：${r.feature_code ?? '—'}${extra ? `；${extra}` : ''}`)
            })
            lines.push('来源：Open-Meteo Geocoding（GeoNames）；用于定位候选范围，同名地名需靠其它证据筛选。')
            return lines.join('\n')
          },
        })
      }
      const { latitude, longitude } = coordinateArgs(args)
      return await external({
        service: 'geocode', purpose: `坐标反查行政区：${round(latitude, 4)},${round(longitude, 4)}`, decorate, acquire, fetchImpl: cachedFetch,
        fn: async () => {
          const url = new URL(REVERSE_URL)
          url.searchParams.set('latitude', String(latitude))
          url.searchParams.set('longitude', String(longitude))
          url.searchParams.set('localityLanguage', 'zh')
          const data = await jsonFrom(await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, fetchImpl))
          const lines = [
            `坐标反查：${round(latitude, 6)}, ${round(longitude, 6)}`,
            `国家/地区：${data.countryName ?? '—'}（${data.countryCode ?? '—'}）${data.continent ? `；大洲：${data.continent}` : ''}`,
            `一级行政区：${data.principalSubdivision ?? '—'}${data.principalSubdivisionCode ? `（${data.principalSubdivisionCode}）` : ''}`,
            `城市/区县：${data.city ?? data.locality ?? '—'}${data.locality && data.locality !== data.city ? `；locality：${data.locality}` : ''}`,
            `邮编：${data.postcode ?? '—'}；经纬度：${data.latitude ?? latitude}, ${data.longitude ?? longitude}`,
            '来源：BigDataCloud 反向地理编码（OpenStreetMap 等公开地名库）；边界附近可能有行政归属误差，用路网/卫星核对。',
          ]
          return lines.join('\n')
        },
      })
    } catch (err) {
      if (err instanceof GeoError) return decorate(`无法执行：${err.message}`)
      throw err
    }
  }

  const roads = schema('tuxun_roads', '查询坐标周围的路网并用道路方向做几何匹配：取 Overpass 的 OSM 道路几何，返回路名、编号（ref）、等级、路面、限速、单双行、桥隧，以及每条道路最近路段的轴线走向（0–359° 正北顺时针、无向轴线，如 105°/285° 是同一条直线）、最近点相对中心方位与距离。把截图中主路/岔路相对指南针和相机朝向的方位换算成正北角，写进 observedAxes（逗号分隔的无向轴线，如 "35,105"）；工具会与附近路轴自动算匹配数、平均偏差和每项最近轴。只有方位/拓扑/左右/路面/桥同时相符才算支持，匹配分只量轴对齐，不证明拓扑，不要只因为附近有路就记为匹配。返回最近16条按距离排序，不代表全城。内部自动记录 1 次 road 用量，不限设置次数，直接调用即可。半径默认 300 米，最大 2000 米。', {
    latitude: { type: 'number' }, longitude: { type: 'number' },
    radiusM: { type: 'number', description: '查询半径（米），20–2000，默认 300' },
    limit: { type: 'number', description: '最多读取多少条 OSM 道路元素，5–100，默认 35' },
    observedAxes: { type: 'string', description: '可选：从截图换算成正北后的道路无向轴线角度，逗号分隔（如 "35,105"）；用于自动比较候选路轴' },
    toleranceDeg: { type: 'number', description: '可选：轴对齐容差（度），2–45，默认 12' },
  }, ['latitude', 'longitude'])

  roads.execute = async (args = {}) => {
    let p
    try {
      const { latitude, longitude } = coordinateArgs(args)
      const radiusM = intArg(args, 'radiusM', { fallback: 300, min: 20, max: 2000 })
      const limit = intArg(args, 'limit', { fallback: 35, min: 5, max: 100 })
      const observedAxes = parseObservedAxes(args.observedAxes)
      const toleranceDeg = numberArg(args, 'toleranceDeg', { fallback: 12, min: 2, max: 45 })
      p = { latitude, longitude, radiusM, limit, observedAxes, toleranceDeg }
    } catch (err) {
      if (err instanceof GeoError) return decorate(`无法执行：${err.message}`)
      throw err
    }
    return external({
      service: 'road', purpose: `路网查询 ${round(p.latitude, 4)},${round(p.longitude, 4)} 半径${p.radiusM}m`, decorate, acquire, fetchImpl: cachedFetch,
      fn: async () => {
        const ql = `[out:json][timeout:15];way(around:${p.radiusM},${p.latitude},${p.longitude})[highway];out tags geom ${p.limit};`
        const body = 'data=' + encodeURIComponent(ql)
        const endpoint = String(process.env.DSH_TUXUN_OVERPASS_URL ?? '').trim() || OVERPASS_URL
        const response = await request(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT, Accept: 'application/json' },
          body,
        }, fetchImpl, 25000)
        const data = await jsonFrom(response)
        const elements = Array.isArray(data?.elements) ? data.elements : []
        if (!elements.length) return `路网查询：中心 ${round(p.latitude, 6)}, ${round(p.longitude, 6)}，半径 ${p.radiusM} m，OSM 未返回道路。可能在海面/无人区、坐标有误、道路未录入，或镜像暂不可用；不要直接推断国家。`
        const rows = elements.map(el => {
          const tags = el.tags ?? {}
          const lat = Number(el.center?.lat ?? el.lat)
          const lon = Number(el.center?.lon ?? el.lon)
          const near = nearestRoadGeometry(el.geometry, p.latitude, p.longitude)
          const distance = near
            ? Math.round(near.distance)
            : (Number.isFinite(lat) && Number.isFinite(lon) ? Math.round(haversineMeters(p.latitude, p.longitude, lat, lon)) : null)
          return { id: el.id, lat, lon, distance, bearing: near ? near.bearing : null, entry: near ? near.entry : null, tags }
        }).filter(row => row.tags.highway)
        const count = new Map()
        const names = new Set()
        const refs = new Set()
        for (const row of rows) {
          count.set(row.tags.highway, (count.get(row.tags.highway) ?? 0) + 1)
          if (row.tags.name) names.add(row.tags.name)
          if (row.tags.ref) refs.add(row.tags.ref)
        }
        const fmtCounts = label => [...label.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join('、')
        const lines = [
          `路网查询：中心 ${round(p.latitude, 6)}, ${round(p.longitude, 6)}，半径 ${p.radiusM} m，取到 ${rows.length} 条道路元素（最多 ${p.limit}${rows.length >= p.limit ? '，已到上限，可缩小半径或提高 limit' : ''}）。`,
          `等级分布：${fmtCounts(count) || '—'}`,
          `不同路名 ${names.size} 个：${[...names].slice(0, 20).join(' / ') || '（无路名）'}`,
          `道路编号 ref ${refs.size} 个：${[...refs].slice(0, 20).join(' / ') || '（无编号）'}`,
        ]
        const sorted = rows.filter(r => r.distance != null).sort((a, b) => a.distance - b.distance).slice(0, 16)
        lines.push('最近的道路（有几何时按最近路段点距离）：')
        sorted.forEach((row, i) => {
          const t = row.tags
          const facts = [
            t.surface ? `路面 ${t.surface}` : null, t.maxspeed ? `限速 ${t.maxspeed}` : null,
            t.oneway ? `单行 ${t.oneway}` : null, t.lanes ? `车道 ${t.lanes}` : null,
            t.bridge ? '桥' : null, t.tunnel ? '隧道' : null, t.access ? `通行 ${t.access}` : null,
          ].filter(Boolean).join('；')
          const axis = row.bearing != null
            ? `；最近路段走向 ${Math.round(row.bearing)}°/${(Math.round(row.bearing) + 180) % 360}°（轴线，正北顺时针）；最近点距 ${row.distance} m`
            : (row.distance != null ? `；中心距 ${row.distance} m（未拿到几何方向）` : '')
          const entry = row.entry != null ? `；最近点在中心方位 ${Math.round(row.entry)}°` : ''
          lines.push(`${i + 1}. ${t.name ?? '（无路名）'}${t.ref ? ` [${t.ref}]` : ''} — ${t.highway}${axis}${entry}${facts ? `；${facts}` : ''}`)
        })
        if (p.observedAxes.length) {
          const axisRows = sorted.filter(row => row.bearing != null)
            .map(row => ({ row, axis: ((Math.round(row.bearing) % 180) + 180) % 180 }))
          if (axisRows.length) {
            const comparison = p.observedAxes.map(obs => {
              let best = null
              for (const item of axisRows) {
                const diff = Math.abs(obs - item.axis)
                const delta = Math.min(diff, 180 - diff)
                if (!best || delta < best.delta) best = { delta, axis: item.axis, row: item.row }
              }
              return { obs, delta: best.delta, axis: best.axis, row: best.row }
            })
            const matched = comparison.filter(item => item.delta <= p.toleranceDeg)
            const meanDelta = comparison.reduce((sum, item) => sum + item.delta, 0) / comparison.length
            const score = Math.round(100 * matched.length / comparison.length)
            lines.push(`路网几何匹配（仅轴对齐）：观测无向轴线 ${p.observedAxes.map(v => `${Math.round(v)}°`).join('、')}；容差 ±${p.toleranceDeg}°；在最近 ${sorted.length} 条有走向道路中匹配 ${matched.length}/${comparison.length} → 轴对齐分 ${score}/100；平均最小轴向偏差 ${meanDelta.toFixed(1)}°。`)
            comparison.forEach((item, i) => {
              const verdict = item.delta <= p.toleranceDeg ? '匹配' : '未匹配'
              const t = item.row.tags
              lines.push(`- 观测 ${Math.round(item.obs)}° → 最近候选路轴 ${Math.round(item.axis)}°（偏差 ${item.delta.toFixed(1)}°，${verdict}）${t.name ? `：${t.name}` : ''}${t.ref ? ` [${t.ref}]` : ''}；距 ${item.row.distance} m`)
            })
            lines.push('匹配分只看附近道路轴线是否存在相近方向，不含左右/岔口夹角/单行/路面/距离；分数高也只能算弱支持，分数低要给出道路未录全、截图方向读错或候选排除的解释，不能机械按分数定案。')
          } else {
            lines.push(`路网几何匹配未计算：观测无向轴线 ${p.observedAxes.map(v => `${Math.round(v)}°`).join('、')}，但返回道路没有可用几何走向。`)
          }
        }
        lines.push(`来源：Overpass API / ${ATTR_SOURCE}。只列最近子集；路名拼写、编号可直接用来做引擎搜索，但众包地图可能缺路或滞后。`)
        return lines.join('\n')
      },
    })
  }

  const terrain = schema('tuxun_terrain', '查询坐标周围的局地高程（地形）。一次请求取中心及周边 N×N 均匀网格的近似海拔；输出高程矩阵（每行从北到南、每行内从西到东）、高差、极值位置、中心近似坡度/坡向，并自动给出八方位最大仰角与最高仰角采样点（山脊轮廓预测）。用法：图里有山/山脊时，先从截图读山峰相对镜头方位、峰数、左右肩高度比例与山形（尖脊/圆丘/台地/层叠），对候选中心取网格，直接把工具自动算出的方位仰角队列与截图比较；自己知道镜头爬升/视点高度时用 eyeHeightM。用于核对山势/谷地/地形宏观轮廓，不是拿平均海拔或“有山”当匹配；不能测建筑高度、当测绘或单独定坐标。步长 N=3（默认，建议山势用 5–7）；半径默认 800 m，最大 50000 m。上坡方向是局部坡度朝上方位，不等于山脊或视线方位。自动通道：配置了 OpenTopography API Key 且半径 ≤10000m 时优先用 OpenTopography COP30（Copernicus GLO-30 30 米 DSM，AAIGrid），失败或当前不可用自动回退 Open-Meteo 90 米免 Key；未填 Key 或更大范围直接用免 Key。内部按实际通道自动记录 1 次 terrain_key 或 terrain 用量，不限设置次数，模型直接调用即可。', {
    latitude: { type: 'number' }, longitude: { type: 'number' },
    radiusM: { type: 'number', description: '采样半幅（米），100–50000，默认 800' },
    steps: { type: 'number', description: '每边点数 1–7，默认 3（3×3=9 点；7×7=49 点）' },
    eyeHeightM: { type: 'number', description: '可选：相机/视点高出中心地面多少米，0–500，默认 0（不知道就不要假设很高）' },
  }, ['latitude', 'longitude'])

  terrain.execute = async (args = {}) => {
    let p
    try {
      const { latitude, longitude } = coordinateArgs(args)
      const radiusM = intArg(args, 'radiusM', { fallback: 800, min: 100, max: 50000 })
      const steps = intArg(args, 'steps', { fallback: 3, min: 1, max: 7 })
      const eyeHeightM = numberArg(args, 'eyeHeightM', { fallback: 0, min: 0, max: 500 })
      p = { latitude, longitude, radiusM, steps, eyeHeightM }
    } catch (err) {
      if (err instanceof GeoError) return decorate(`无法执行：${err.message}`)
      throw err
    }
    let keys
    try { keys = await readKeys() } catch (err) { return decorate(`无法执行：${err?.message ?? err}`) }
    const n = p.steps
    const pts = []
    for (let row = 0; row < n; row++) {
      const north = n === 1 ? 0 : p.radiusM - (2 * p.radiusM * row) / (n - 1)
      for (let col = 0; col < n; col++) {
        const east = n === 1 ? 0 : -p.radiusM + (2 * p.radiusM * col) / (n - 1)
        const lat = p.latitude + north / 111320
        const lon = p.longitude + east / (111320 * Math.max(0.01, Math.cos(p.latitude * Math.PI / 180)))
        pts.push({ lat: Math.max(-90, Math.min(90, lat)), lon, north, east })
      }
    }
    async function openMeteoRun() {
      const url = new URL(ELEVATION_URL)
      url.searchParams.set('latitude', pts.map(x => x.lat.toFixed(6)).join(','))
      url.searchParams.set('longitude', pts.map(x => x.lon.toFixed(6)).join(','))
      const data = await jsonFrom(await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, fetchImpl, 20000))
      const values = Array.isArray(data?.elevation) ? data.elevation.map(Number) : []
      if (values.length !== pts.length || values.some(v => !Number.isFinite(v))) throw new GeoError('高程接口返回的点数不匹配或含无效值')
      return formatTerrain({
        values, pts, p, n,
        heading: '地形高程查询（Open-Meteo Elevation；约 90 米全球格网，辅助判断地势，不是测绘数据）',
        channel: '通道：Open-Meteo Elevation（免 Key 备选）。',
        sourceLine: '来源：Open-Meteo Elevation API（Copernicus DEM 系列免费公开格网）；城市内多为平地，无法判断楼房高度或山在视野哪一侧，需结合卫星图/街景阴影。',
      })
    }
    async function openTopographyRun(key) {
      const halfLat = p.radiusM / 111320
      const halfLon = p.radiusM / (111320 * Math.max(0.01, Math.cos(p.latitude * Math.PI / 180)))
      const west = Math.max(-180, p.longitude - halfLon)
      const east = Math.min(180, p.longitude + halfLon)
      const south = Math.max(-90, p.latitude - halfLat)
      const north = Math.min(90, p.latitude + halfLat)
      const url = new URL(OPENTOPO_DEM_URL)
      url.searchParams.set('demtype', 'COP30')
      url.searchParams.set('west', west.toFixed(6))
      url.searchParams.set('south', south.toFixed(6))
      url.searchParams.set('east', east.toFixed(6))
      url.searchParams.set('north', north.toFixed(6))
      url.searchParams.set('outputFormat', 'AAIGrid')
      url.searchParams.set('API_Key', key)
      const response = await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain,application/octet-stream' } }, fetchImpl, 45000)
      let text = ''
      try { text = await response.text() } catch {}
      if (!response.ok) {
        const short = text.replace(/\s+/g, ' ').trim().slice(0, 120)
        throw new GeoError(`OpenTopography HTTP ${response.status}${short ? `：${short}` : ''}`)
      }
      const grid = parseAaiGrid(text)
      const top = grid.yll + grid.nrows * grid.cellsize
      const values = pts.map(pt => {
        const col = Math.max(0, Math.min(grid.ncols - 1, Math.floor((pt.lon - grid.xll) / grid.cellsize)))
        const row = Math.max(0, Math.min(grid.nrows - 1, Math.floor((top - pt.lat) / grid.cellsize)))
        const value = grid.values[row * grid.ncols + col]
        if (!Number.isFinite(value) || Math.abs(value - grid.nodata) < 1e-6) throw new GeoError('OpenTopography 返回窗口含 NODATA 或无效高程')
        return value
      })
      return formatTerrain({
        values, pts, p, n,
        heading: '地形高程查询（OpenTopography · COP30 / Copernicus GLO-30；约 30 米 DSM，辅助判断地势，不是测绘数据）',
        channel: '通道：OpenTopography Global DEM（Key 主源；返回窗口内按最近格点取值）。',
        sourceLine: '来源：OpenTopography Global DEM API，demtype=COP30（Copernicus GLO-30 DSM，30 米；含地表建筑/树冠）；Key 只在本次服务器请求中使用，不写入结果。',
      })
    }
    const providers = []
    if (keys.openTopoKey && p.radiusM <= 10000) {
      providers.push({ keyed: true, label: 'OpenTopography COP30（Key 主源）', run: () => openTopographyRun(keys.openTopoKey) })
    }
    providers.push({ keyed: false, label: 'Open-Meteo Elevation（免 Key 备选）', run: openMeteoRun })
    return routedExternal({
      service: 'terrain', keyService: 'terrain_key',
      purpose: `地形高程 ${round(p.latitude, 4)},${round(p.longitude, 4)} 范围±${p.radiusM}m`, decorate, acquire, providers,
    })
  }

  async function esriSatellite(p) {
    const halfLat = (p.spanM / 2) / 111320
    const halfLon = (p.spanM / 2) / (111320 * Math.max(0.01, Math.cos(p.latitude * Math.PI / 180)))
    const west = p.longitude - halfLon
    const south = Math.max(-85, p.latitude - halfLat)
    const east = p.longitude + halfLon
    const north = Math.min(85, p.latitude + halfLat)
    const url = new URL(SATELLITE_URL)
    url.searchParams.set('bbox', `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`)
    url.searchParams.set('bboxSR', '4326')
    url.searchParams.set('imageSR', '4326')
    url.searchParams.set('size', `${p.size},${p.size}`)
    url.searchParams.set('format', 'png')
    url.searchParams.set('f', 'image')
    const response = await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/png' } }, fetchImpl, 30000)
    const contentType = headerContentType(response)
    const buf = Buffer.from(await response.arrayBuffer())
    if (!response.ok || !/^image\//i.test(contentType) || !buf.length) {
      const short = buf.toString('utf8').replace(/\s+/g, ' ').slice(0, 160)
      throw new GeoError(`Esri 卫星影像接口 HTTP ${response.status}（${contentType || '无内容类型'}）${short ? `：${short}` : ''}`)
    }
    const { file, views } = await saveImageWithViews('satellite', buf, contentType)
    return [
      `卫星影像已保存：${file}`,
      `中心：${round(p.latitude, 6)}, ${round(p.longitude, 6)}；覆盖约 ${p.spanM} m × ${p.spanM} m；像素 ${p.size}×${p.size}；${Math.round(buf.length / 1024)} KB。`,
      '通道：Esri World Imagery（免 Key 备选）。',
      '下一步：先看原图，再用 read_image 读取下面与疑点对应的自动裁片，看完再记证据。',
      formatAutoViewNotice(views),
      '来源：Esri World Imagery（Esri、Maxar、Earthstar Geographics 等）；真彩色影像随地区清晰度和拍摄日期不同。此图仅用于定位核对，是否可再分发请自行核对 Esri 署名与使用条款。',
    ].join('\n')
  }

  /** TomTom Orbis Satellite v2：按中心取一张 256px 瓦片；Key 只放请求头，绝不写进结果。 */
  async function tomtomSatellite(p, key) {
    const latRad = p.latitude * Math.PI / 180
    const cosLat = Math.max(1e-6, Math.cos(latRad))
    const idealZoom = Math.log2(156543.03392 * cosLat * 256 / p.spanM)
    const z = Math.max(0, Math.min(19, Math.round(idealZoom)))
    const n = 2 ** z
    const x = Math.max(0, Math.min(n - 1, Math.floor((p.longitude + 180) / 360 * n)))
    const y = Math.max(0, Math.min(n - 1, Math.floor((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2 * n)))
    const url = new URL(`${TOMTOM_SATELLITE_TILE}/${z}/${x}/${y}`)
    url.searchParams.set('apiVersion', '2')
    const response = await request(url, { headers: { 'User-Agent': USER_AGENT, 'TomTom-Api-Key': key, Accept: 'image/jpeg,image/png,image/*' } }, fetchImpl, 30000)
    const contentType = headerContentType(response)
    const buf = Buffer.from(await response.arrayBuffer())
    if (!response.ok || !/^image\//i.test(contentType) || !buf.length) {
      const short = buf.toString('utf8').replace(/\s+/g, ' ').slice(0, 120)
      const hint = response.status === 403 ? '（Key 无效或无权限）' : response.status === 429 ? '（Key 额度/频率已用尽）' : ''
      throw new GeoError(`TomTom Satellite HTTP ${response.status}${hint}${short ? `：${short}` : ''}`)
    }
    const { file, views } = await saveImageWithViews('tomtom-sat', buf, contentType)
    const tileSpanM = 156543.03392 * cosLat * 256 / n
    return [
      `卫星影像已保存：${file}`,
      `中心：${round(p.latitude, 6)}, ${round(p.longitude, 6)}；主源瓦片 ${z}/${x}/${y} 为 256×256 px，瓦片中心对应覆盖约 ${Math.round(tileSpanM)} m × ${Math.round(tileSpanM / cosLat)} m；图像含中心点附近区域。请求的 spanM=${p.spanM}、size=${p.size} 仅用于估算主源缩放（瓦片为 256px，不能任意裁切放大）。`,
      '通道：TomTom Orbis Satellite（Key 主源，Key 仅在服务器请求头中）。',
      '下一步：先看原图，再用 read_image 读取下面与疑点对应的自动裁片；不要仅凭坐标猜测图内内容。',
      formatAutoViewNotice(views),
      'TomTom 影像版权/使用范围以你的 TomTom 账号条款为准；此图仅用于本次定位核对，不要再分发。',
    ].join('\n')
  }

  const satellite = schema('tuxun_satellite', '按经纬度截取一小块真实卫星/航空正射影像，保存成本地图片并返回绝对路径；随后必须用图像读取工具（read_image 等）查看该文件，不能只凭坐标猜图里有什么。用法：先 1000–2000 m 看城镇形态、主路/河道/海岸/山体格局，缩小候选后用 300–600 m 看路口、建筑与院落布局、屋顶颜色和排列、运动场/厂房、桥/堤、树带与田块边界，把截图中的稳定地物组合与卫星图逐项对应；只有“有路/都是土”不算证据，拍摄季节与年份不同可解释单栋屋顶变化。spanM 是期望影像边长（米，默认 700，100–5000），size 是备选影像像素边长（默认 1024，256–2048）。自动通道：配置了 TomTom Key 时优先用 TomTom Orbis Satellite（主源，每次租 1 张 256px 瓦片；当前不可用或请求失败会自动回退），否则/回退后使用 Esri World Imagery 免 Key 备选。内部按实际使用的通道自动记录 1 次用量（satellite_key 或 satellite），不限设置次数，模型直接调用即可。TomTom 主源固定单瓦片 256px、按核心位置自动选 zoom。清晰度和拍摄时间随地区变化。', {
    latitude: { type: 'number' }, longitude: { type: 'number' },
    spanM: { type: 'number', description: '影像覆盖边长（米），100–5000，默认 700' },
    size: { type: 'number', description: '输出像素边长 256–2048，默认 1024' },
  }, ['latitude', 'longitude'])

  satellite.execute = async (args = {}) => {
    let p
    try {
      const { latitude, longitude } = coordinateArgs(args)
      const spanM = numberArg(args, 'spanM', { fallback: 700, min: 100, max: 5000 })
      const size = intArg(args, 'size', { fallback: 1024, min: 256, max: 2048 })
      p = { latitude, longitude, spanM, size }
    } catch (err) {
      if (err instanceof GeoError) return decorate(`无法执行：${err.message}`)
      throw err
    }
    let keys
    try { keys = await readKeys() } catch (err) { return decorate(`无法执行：${err?.message ?? err}`) }
    const providers = []
    if (keys?.tomtomKey) {
      providers.push({ keyed: true, label: 'TomTom Orbis Satellite（Key 主源）', run: () => tomtomSatellite(p, keys.tomtomKey) })
    }
    providers.push({ keyed: false, label: 'Esri World Imagery（免 Key 备选）', run: () => esriSatellite(p) })
    return routedExternal({
      service: 'satellite', keyService: 'satellite_key',
      purpose: `卫星影像裁片 ${round(p.latitude, 4)},${round(p.longitude, 4)} ±${Math.round(p.spanM / 2)}m`,
      decorate, acquire, providers,
    })
  }

  const streetview = schema('tuxun_streetview', '查询坐标附近的真实街景/全景照片并默认下载所选一张到本地，再用 read_image 等工具查看。用法：只有路网/地形/卫星已把候选压到具体路口或街段后，才把街景作为最终核对；适合覆盖较好的城市与旅游区。KartaView 返回列表含每张距离、heading 朝向、拍摄日期和清晰状态；优先选 100 m 内、朝向与待验证立面一致且清晰的照片（默认 limit 5，可设 1–8；不想先下载图片时可设 download=false 只看列表），不宜一次下载多张，先看列表再挑。读图核对独特店招/门牌/路牌文字、连续店面顺序、建筑立面、斑马线/车道、路口相对位置、标志性杆件；找不到只能记录“无可用照片”，不能证明不在。自动通道：若填了百度全景 AK 且坐标在中国大陆范围，优先百度全景（中国区 Key 主源，单张静态图）；配置了 KartaView Token 时用 KartaView 账号认证（全球 Key 主源）；任一 Key 通道当前不可用或请求失败，会自动回退到 KartaView 免 Key 公开接口（全球，覆盖稀疏）。没填 Key 时直接使用免 Key 公开接口。内部按实际使用通道记录 1 次用量（streetview_key 或 streetview），不限设置次数，模型直接调用即可。KartaView 参数：latitude/longitude；zoomLevel 默认 16；limit 默认 5、最多 1–8 张；download 默认 true；pick 可指定按距离排序下标（0 起）。百度通道使用经纬度固定取中心图（忽略 zoomLevel/limit/pick，download=false 时不下载）；无图/模糊/不在覆盖区须如实说明，不能把缺失当作没有街景。', {
    latitude: { type: 'number' }, longitude: { type: 'number' },
    zoomLevel: { type: 'number', description: '搜索缩放级别 12–18，默认 16（越大范围越小）' },
    limit: { type: 'number', description: '最多列 1–8 张，默认 5' },
    download: { type: 'boolean', description: '是否下载选中照片到本地，默认 true' },
    pick: { type: 'number', description: '可选：按距离排序的照片下标（0 起）' },
  }, ['latitude', 'longitude'])

  streetview.execute = async (args = {}) => {
    let p
    try {
      const { latitude, longitude } = coordinateArgs(args)
      const zoomLevel = Math.round(numberArg(args, 'zoomLevel', { fallback: 16, min: 12, max: 18 }))
      const limit = intArg(args, 'limit', { fallback: 5, min: 1, max: 8 })
      const download = args.download === undefined ? true : args.download === true || args.download === 'true'
      const pick = args.pick === undefined || args.pick === null || args.pick === '' ? null : intArg(args, 'pick', { min: 0, max: 7 })
      p = { latitude, longitude, zoomLevel, limit, download, pick }
    } catch (err) {
      if (err instanceof GeoError) return decorate(`无法执行：${err.message}`)
      throw err
    }
    let keys
    try { keys = await readKeys() } catch (err) { return decorate(`无法执行：${err?.message ?? err}`) }

    /** KartaView：空 token = 免 Key 公开接口；有 token = 账号认证（放请求头，不输出）。 */
    const runKarta = async (token = '') => {
        const url = new URL(KARTAVIEW_URL)
        url.searchParams.set('lat', String(p.latitude))
        url.searchParams.set('lng', String(p.longitude))
        url.searchParams.set('zoomLevel', String(p.zoomLevel))
        url.searchParams.set('join', 'sequence')
        url.searchParams.set('orderBy', 'id')
        url.searchParams.set('orderDirection', 'desc')
        const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(token ? { 'Access-Token': token } : {}) }
        const data = await jsonFrom(await request(url, { headers }, fetchImpl, 20000))
        const all = (Array.isArray(data?.result?.data) ? data.result.data : []).map(x => ({ ...x, _dist: Number(x.distance) }))
        all.sort((a, b) => (Number.isFinite(a._dist) ? a._dist : 1e12) - (Number.isFinite(b._dist) ? b._dist : 1e12))
        const channelLine = token ? '通道：KartaView 账号认证（Key 主源）。' : '通道：KartaView 公开接口（免 Key 备选）。'
        if (!all.length) return `街景查询：${round(p.latitude, 6)}, ${round(p.longitude, 6)} 附近 KartaView 没有返回照片。可能该地无众包覆盖，或 zoomLevel 太近；可试 z14/z12 或换线索。不要推断该地无街景（Google 等另有覆盖）。\n${channelLine}`
        const rows = all.slice(0, p.limit)
        const lines = [`KartaView 街景查询：${round(p.latitude, 6)}, ${round(p.longitude, 6)}，zoomLevel ${p.zoomLevel}，返回 ${all.length} 张，按距离列前 ${rows.length} 张：`]
        rows.forEach((x, i) => {
          const flags = [x.autoImgProcessingResult ? `处理状态 ${x.autoImgProcessingResult}` : null, x.qualityLevel != null ? `quality ${x.qualityLevel}` : null].filter(Boolean).join('；')
          lines.push(`${i}. id ${x.id}；距离 ${Number.isFinite(x._dist) ? Math.round(x._dist) + ' m' : '—'}；拍摄 ${x.shotDate ?? x.dateAdded ?? '—'}；朝向 ${x.heading ?? '—'}°；${x.width ?? '?'}×${x.height ?? '?'}；${flags || '质量未标注'}；sequence ${x.sequenceId ?? '—'}`)
        })
        let chosen = p.pick
        if (chosen != null && chosen >= rows.length) {
          lines.push(`指定的 pick=${chosen} 超出返回张数（0–${rows.length - 1}），未下载。`)
          chosen = null
        } else if (chosen == null) {
          const good = rows.findIndex(x => String(x.autoImgProcessingResult ?? '').toUpperCase() !== 'BLURRED')
          chosen = good >= 0 ? good : 0
        }
        if (chosen == null) return lines.join('\n') + '\n（未下载图片；可把已有图片 URL 交用户或换坐标。）'
        const sel = rows[chosen]
        lines.push(`选中：下标 ${chosen}，id ${sel.id}（${String(sel.autoImgProcessingResult ?? '').toUpperCase() === 'BLURRED' ? '被标 BLURRED，画质可能已模糊，仍可能看出大致环境' : '非模糊标记'}）。`)
        if (p.download) {
          // KartaView 的 imageProcUrl 在部分照片上返回 HTTP 500；实测 imageLthUrl（约 1K 级）最稳，
          // 其次缩略图，最后才试处理图。同一次用量记录内按可靠性顺序回退，不额外记录。
          const candidates = [
            ['imageLthUrl', sel.imageLthUrl],
            ['imageThUrl', sel.imageThUrl],
            ['imageProcUrl', sel.imageProcUrl],
          ].filter(([, url]) => typeof url === 'string' && /^https?:\/\//i.test(url))
          if (!candidates.length) {
            lines.push('该照片没有可下载的图片 URL；仅能用上方元数据。')
          } else {
            const failures = []
            let saved = false
            for (const [sourceKey, imageUrl] of candidates) {
              try {
                const response = await request(imageUrl, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg' } }, fetchImpl, 30000)
                const ct = String(response.headers?.get?.('content-type') ?? '')
                const buf = response.ok ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0)
                if (!response.ok || !/^image\//i.test(ct) || !buf.length) {
                  failures.push(`${sourceKey} HTTP ${response.status}${ct ? ` ${ct}` : ''}`)
                  continue
                }
                const { file, views } = await saveImageWithViews('kartaview', buf, ct)
                lines.push(`图片已保存：${file}（${Math.round(buf.length / 1024)} KB，来自 ${sourceKey}）`)
                lines.push('下一步：先看原图，再用 read_image 读取下面与疑点对应的自动裁片（放大裁片仍可能糊，不要假装看清）。')
                lines.push(formatAutoViewNotice(views), '图像来自众包，车牌/人脸可能模糊；KartaView 只是公开免 Key 的保底，不等于全球覆盖。')
                saved = true
                break
              } catch (err) {
                failures.push(`${sourceKey} ${errorText(err)}`)
              }
            }
            if (!saved) throw new GeoError(`街景图片下载失败（${failures.join('；')}）`)
          }
        }
        lines.push('来源：KartaView（众包街景，多为 CC BY-SA，请保留照片 id/sequence 线索）；不是 Google 街景，覆盖稀疏且可能较旧。')
        lines.push(channelLine)
        return lines.join('\n')
    }

    /** 百度全景静态图：仅中国区；Key 放查询参数（百度接口要求），结果和错误均不回显 Key。 */
    const runBaidu = async (ak) => {
      const url = new URL(BAIDU_PANORAMA_URL)
      url.searchParams.set('ak', ak)
      url.searchParams.set('width', '1024')
      url.searchParams.set('height', '640')
      url.searchParams.set('location', `${p.longitude},${p.latitude}`)
      url.searchParams.set('coordtype', 'wgs84ll')
      url.searchParams.set('fov', '110')
      url.searchParams.set('heading', '0')
      url.searchParams.set('pitch', '0')
      const response = await request(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/png,image/*' } }, fetchImpl, 30000)
      const ct = headerContentType(response)
      if (/json|text/i.test(ct)) {
        const raw = await response.text()
        let msg = raw.replace(/\s+/g, ' ').slice(0, 150)
        try {
          const data = JSON.parse(raw)
          msg = data.message || data.msg || data.status || msg
        } catch {}
        throw new GeoError(`百度全景返回错误（HTTP ${response.status}）：${msg}`)
      }
      const buf = response.ok ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0)
      if (!response.ok || !/^image\//i.test(ct) || !buf.length) {
        throw new GeoError(`百度全景接口 HTTP ${response.status}（${ct || '无内容类型'}），可能 AK 无效、无额度或该坐标无全景`)
      }
      const lines = [`街景查询（百度全景）：${round(p.latitude, 6)}, ${round(p.longitude, 6)}（WGS84；中国区 Key 主源）`]
      if (!p.download) {
        lines.push('download=false：服务可达且返回了全景图片，但本次未保存/未交付图像；需要看图请 download=true 重试。')
      } else {
        const { file, views } = await saveImageWithViews('baidu-panorama', buf, ct)
        lines.push(`图片已保存：${file}（${Math.round(buf.length / 1024)} KB，1024×640，heading 0°、fov 110°；仅中心视角，没有选片/旋转参数）`)
        lines.push('下一步：先看原图，再用 read_image 读取下面与疑点对应的自动裁片；注意百度的街景车、文字水印及覆盖边界。')
        lines.push(formatAutoViewNotice(views))
      }
      lines.push('来源：百度全景静态图 API；仅覆盖中国区，非全球。Key 只在服务器请求中使用；额度以百度控制台为准。')
      return lines.join('\n')
    }

    const providers = []
    const insideChina = inChinaMainland(p.latitude, p.longitude)
    if (keys?.baiduAk && insideChina) {
      providers.push({ keyed: true, label: '百度全景（中国区 Key 主源）', run: () => runBaidu(keys.baiduAk) })
    }
    if (keys?.kartaviewToken) {
      providers.push({ keyed: true, label: 'KartaView 账号认证（Key 主源）', run: () => runKarta(keys.kartaviewToken) })
    }
    providers.push({ keyed: false, label: 'KartaView 公开接口（免 Key 备选）', run: () => runKarta('') })
    return routedExternal({
      service: 'streetview', keyService: 'streetview_key',
      purpose: `街景取图 ${round(p.latitude, 4)},${round(p.longitude, 4)}`,
      decorate, acquire, providers,
    })
  }

  const imageView = schema('tuxun_image_view', '对用户发来的街景截图或工具刚取回的原图做本地裁切放大（不上传、不联网）。region=auto 生成四角重叠裁片和中心放大；也可指定 center/topleft/topright/bottomleft/bottomright、custom+x0..y1（0–1 比例）或已有裁片区域；enhance=true 只对裁片做灰度增强，适合辨字，不用于判断颜色。目标边长 target 默认 1024，最大 2048；放大只提升像素可读性，不创造细节。返回新图片绝对路径，随后必须用可用图像读取工具逐张看。所有取图工具也会自动生成同样的裁片，只有用户手发截图、裁片不够或要重裁时再调用本工具。', {
    path: { type: 'string', description: '本地图片绝对路径（用户上传或已有原图/裁片）' },
    region: { type: 'string', description: 'auto（默认）/center/topleft/topright/bottomleft/bottomright/custom', enum: ['auto', 'center', 'topleft', 'topright', 'bottomleft', 'bottomright', 'custom'] },
    x0: { type: 'number', description: 'custom: 左边界比例 0–1' },
    y0: { type: 'number', description: 'custom: 上边界比例 0–1' },
    x1: { type: 'number', description: 'custom: 右边界比例 0–1（x0<x1）' },
    y1: { type: 'number', description: 'custom: 下边界比例 0–1（y0<y1）' },
    target: { type: 'number', description: '输出长边像素目标，256–2048，默认 1024' },
    enhance: { type: 'boolean', description: '是否对裁片做灰度自动对比度+轻锐化（只用于辨字/轮廓）' },
  }, ['path'])
  imageView.execute = async (args = {}) => decorate(await inspectImageView(args))

  const geoCacheTool = schema('tuxun_geo_cache', '管理地理查询的本地缓存与离线包：stats 看条目/容量；list 列出最近条目；clear 清理（expiredOnly=true 只清过期）；export 把缓存写入 path 指定的离线包；import 从 path 导入离线包。正常查询仍是网络优先，成功后自动缓存，失败才回退旧缓存；设置环境变量 DSH_TUXUN_OFFLINE=1 后进入只读缓存模式。缓存不保存带 Key 的查询串，离线包内容仍按本机普通文件保管。', {
    action: { type: 'string', description: 'stats / list / clear / export / import', enum: ['stats', 'list', 'clear', 'export', 'import'] },
    path: { type: 'string', description: 'export：离线包输出文件路径；import：离线包输入文件路径' },
    expiredOnly: { type: 'boolean', description: 'clear：仅清理超过 TTL 的条目' },
    limit: { type: 'number', description: 'export：最多导出条数 1–2000，默认 500' },
  }, ['action'])
  geoCacheTool.execute = async (args = {}) => cache
    ? geoCacheToolText(args, cache, decorate)
    : decorate('无法执行：地理缓存在本实例中被禁用。')

  return [geocode, roads, terrain, satellite, streetview, imageView, geoCacheTool]
}

export const GEO_TOOL_NAMES = ['tuxun_geocode', 'tuxun_roads', 'tuxun_terrain', 'tuxun_satellite', 'tuxun_streetview', 'tuxun_image_view', 'tuxun_geo_cache']
