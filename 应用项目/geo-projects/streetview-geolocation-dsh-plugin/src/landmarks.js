/**
 * 图寻模式 · Wikimedia 地理邻近检索（Wikipedia 条目 / Wikimedia Commons 媒体）。
 * 免 Key、公开 API；每次真正联网前自动登记 1 次 other 用量（不限次数）。返回的是周边资料线索与链接，不是定位结论。
 */
import { acquireQuota, formatAcquireResult, QuotaError } from './quota.js'

export class LandmarkError extends Error {}
const USER_AGENT = 'dsh-tuxun-plugin/0.17 (geolocation research; Wikimedia public API)'

function schema(name, description, properties, required = []) {
  return {
    name, description,
    parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  }
}
function num(args, key, { min = -Infinity, max = Infinity, fallback } = {}) {
  const raw = args?.[key]
  if (raw === undefined || raw === null || raw === '') {
    if (fallback !== undefined) return fallback
    throw new LandmarkError(`缺少参数 ${key}`)
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) throw new LandmarkError(`${key}必须是 ${min}–${max} 之间的数字`)
  return value
}
function round(v, d = 6) { const f = 10 ** d; return Math.round(v * f) / f }
function haversineM(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
function pageDistanceM(page, latitude, longitude) {
  const reported = Number(page?.dist)
  if (Number.isFinite(reported)) return reported
  const coord = Array.isArray(page?.coordinates) ? page.coordinates[0] : null
  const lat = Number(coord?.lat); const lon = Number(coord?.lon)
  return Number.isFinite(lat) && Number.isFinite(lon) ? haversineM(latitude, longitude, lat, lon) : null
}
function clean(value, max = 200) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim().slice(0, max)
}
function errorText(err) {
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return '请求超时'
  return clean(err?.message ?? err, 220)
}
function validate(args = {}) {
  const latitude = num(args, 'latitude', { min: -90, max: 90 })
  const longitude = num(args, 'longitude', { min: -180, max: 180 })
  const radiusM = Math.round(num(args, 'radiusM', { fallback: 3000, min: 100, max: 10000 }))
  const limit = Math.round(num(args, 'limit', { fallback: 8, min: 1, max: 20 }))
  const sourceRaw = String(args.source ?? 'wikipedia').trim().toLowerCase()
  if (!['wikipedia', 'commons'].includes(sourceRaw)) throw new LandmarkError('source 只能是 wikipedia 或 commons')
  const lang = String(args.lang ?? 'en').trim().toLowerCase()
  if (!/^[a-z][a-z0-9-]{1,11}$/.test(lang)) throw new LandmarkError('lang 应是语言代码，如 en / zh / ja / de')
  return { latitude, longitude, radiusM, limit, source: sourceRaw, lang }
}

async function getJson(url, fetchImpl, timeoutMs = 20000) {
  let response
  try {
    response = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) { throw new LandmarkError(errorText(err)) }
  let text = ''
  try { text = await response.text() } catch {}
  if (!response.ok) throw new LandmarkError(`HTTP ${response.status}${text ? `：${clean(text, 140)}` : ''}`)
  try { return JSON.parse(text) } catch { throw new LandmarkError('返回不是有效 JSON') }
}

async function runLandmarks(p, fetchImpl) {
  const url = new URL(p.source === 'wikipedia' ? `https://${p.lang}.wikipedia.org/w/api.php` : 'https://commons.wikimedia.org/w/api.php')
  url.searchParams.set('action', 'query')
  url.searchParams.set('format', 'json')
  url.searchParams.set('formatversion', '2')
  url.searchParams.set('generator', 'geosearch')
  url.searchParams.set('ggscoord', `${p.latitude}|${p.longitude}`)
  url.searchParams.set('ggsradius', String(p.radiusM))
  url.searchParams.set('ggslimit', String(p.limit))
  if (p.source === 'wikipedia') {
    url.searchParams.set('prop', 'coordinates|pageimages|extracts')
    url.searchParams.set('exintro', '1'); url.searchParams.set('explaintext', '1'); url.searchParams.set('exchars', '240'); url.searchParams.set('exlimit', 'max')
    url.searchParams.set('piprop', 'thumbnail'); url.searchParams.set('pithumbsize', '360')
  } else {
    url.searchParams.set('ggsnamespace', '6')
    url.searchParams.set('prop', 'imageinfo|coordinates')
    url.searchParams.set('iiprop', 'url|mime|size|extmetadata')
    url.searchParams.set('iiurlwidth', '480')
  }
  const data = await getJson(url, fetchImpl)
  const raw = Array.isArray(data?.query?.pages) ? data.query.pages : []
  const pages = raw.slice().sort((a, b) => (pageDistanceM(a, p.latitude, p.longitude) ?? 1e12) - (pageDistanceM(b, p.latitude, p.longitude) ?? 1e12))
  const sourceLabel = p.source === 'wikipedia' ? `Wikipedia (${p.lang})` : 'Wikimedia Commons'
  if (!pages.length) {
    return `地理邻近检索：中心 ${round(p.latitude, 6)}, ${round(p.longitude, 6)}，半径 ${p.radiusM} m；${sourceLabel} 无命中。\n这可能表示该坐标周边确实没有词条/带坐标媒体，或半径太小；没命中不等于该地没有任何地标，不要据此排除定位。`
  }
  const lines = [`地理邻近检索：中心 ${round(p.latitude, 6)}, ${round(p.longitude, 6)}，半径 ${p.radiusM} m；来源 ${sourceLabel}；返回 ${pages.length} 条（按直线距离排序，最多 ${p.limit} 条）：`]
  pages.forEach((page, i) => {
    const title = clean(page.title, 160)
    const distanceM = pageDistanceM(page, p.latitude, p.longitude)
    const dist = distanceM === null ? '距离未知' : `${Math.round(distanceM)} m`
    const coords = Array.isArray(page.coordinates) && page.coordinates[0]
      ? `；坐标 ${round(Number(page.coordinates[0].lat), 5)}, ${round(Number(page.coordinates[0].lon), 5)}` : ''
    if (p.source === 'wikipedia') {
      const link = `https://${p.lang}.wikipedia.org/wiki/${encodeURIComponent(String(page.title).replace(/ /g, '_'))}`
      const extract = clean(page.extract, 240)
      const thumb = page.thumbnail?.source ? `；缩略图 ${page.thumbnail.source}` : ''
      lines.push(`${i + 1}. ${title} — 距中心 ${dist}${coords}${thumb}\n   ${extract || '（无导语摘要）'}\n   ${link}`)
    } else {
      const info = (Array.isArray(page.imageinfo) ? page.imageinfo[0] : null) ?? {}
      const desc = clean(info.extmetadata?.ImageDescription?.value, 180)
      const lic = clean(info.extmetadata?.LicenseShortName?.value, 60)
      const link = info.thumburl || info.url || `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(page.title).replace(/ /g, '_'))}`
      lines.push(`${i + 1}. ${title} — 距中心 ${dist}${coords}；${clean(info.mime, 24) || '媒体类型未知'}${lic ? `；许可 ${lic}` : ''}\n   ${desc || '（无描述）'}\n   ${link}`)
    }
  })
  lines.push(p.source === 'wikipedia'
    ? '来源：MediaWiki 公开 API geosearch + 页面导语/缩略图。词条/图片可能离目标点数百米、位置来自地图标注，不等于眼前街景；标题和缩略图只是线索，需用 read_image（若已下载）或网页搜索核对。'
    : '来源：Wikimedia Commons geosearch（File 命名空间带坐标媒体）。只是周边自由许可图片的线索；照片坐标可能来自相机/GPS 且含糊，必须核对画面与来源页，不要直接把图当作当前街景。')
  return lines.join('\n')
}

export function createLandmarkTool({ fetchImpl = (...a) => globalThis.fetch(...a), acquire = acquireQuota, decorate = async text => text } = {}) {
  const tool = schema('tuxun_landmarks', '在给定坐标周边做免 Key 的地理邻近检索，补充此前没用的公开来源：source=wikipedia 找指定语言维基百科的邻近条目（标题、导语摘要、坐标、缩略图链接）；source=commons 找 Wikimedia Commons 上带坐标的图片/媒体（标题、描述、许可、缩略图链接）。用途：候选城镇缩小后查找旁边的山、湖、教堂、桥、博物馆、车站等可命名地标，作为 engine 搜索/地图/街景/卫星核对的线索；或反过来从已知地标找周边可命名对象。它不是定位结论，也不返回街景，不覆盖无百科/无坐标媒体的野外。每次联网前自动记录 1 次 other 用量，不限设置次数，失败仍如实记录。', {
    latitude: { type: 'number' }, longitude: { type: 'number' },
    source: { type: 'string', enum: ['wikipedia', 'commons'], description: 'wikipedia（默认，查找词条）或 commons（查找带坐标媒体）' },
    lang: { type: 'string', description: 'Wikipedia 语言代码，默认 en；中文用 zh，日文 ja' },
    radiusM: { type: 'number', description: '检索半径（米）100–10000，默认 3000' },
    limit: { type: 'number', description: '最多返回 1–20 条，默认 8' },
  }, ['latitude', 'longitude'])
  tool.execute = async (args = {}) => {
    let p
    try { p = validate(args) } catch (err) { if (err instanceof LandmarkError) return decorate(`无法执行：${err.message}`); throw err }
    let grant
    try {
      grant = await acquire({ service: 'other', units: 1, purpose: `Wikimedia 地理邻近检索 ${round(p.latitude, 4)},${round(p.longitude, 4)} ${p.source} ${p.lang}` })
    } catch (err) { if (err instanceof QuotaError) return decorate(`无法执行：${err.message}`); throw err }
    if (!grant.allowed) return decorate(formatAcquireResult(grant))
    try {
      return decorate(await runLandmarks(p, fetchImpl))
    } catch (err) {
      if (err instanceof LandmarkError) return decorate(`无法执行：${err.message}\n注意：本次 other 已记录 1 次用量；请先核对参数/网络，不要立即原样重试。`)
      throw err
    }
  }
  return tool
}

export const LANDMARK_TOOL_NAMES = ['tuxun_landmarks']
