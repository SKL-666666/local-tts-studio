/**
 * 地理数据的透明缓存与离线包。
 *
 * 正常模式仍是网络优先：拿到 2xx 后顺手落盘；网络失败才回退最近一次成功结果。
 * DSH_TUXUN_OFFLINE=1 时只读缓存，不再联网。所有条目按真实 URL 的 SHA-256 分文件，
 * 索引里不保存带 Key 的查询串，避免导出离线包时泄露凭据。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const GEO_CACHE_VERSION = 'tuxun-geo-cache-v1'
const DEFAULT_TTL_MS = 7 * 24 * 3600 * 1000
const DEFAULT_MAX_BYTES = 96 * 1024 * 1024
const DEFAULT_MAX_ITEM_BYTES = 12 * 1024 * 1024

function defaultDirectory() {
  const configured = String(process.env.DSH_TUXUN_CACHE_DIR ?? '').trim()
  if (configured) return path.resolve(configured)
  const artifacts = String(process.env.DSH_TUXUN_ARTIFACT_DIR ?? '').trim()
  return path.join(artifacts ? path.resolve(artifacts) : path.join(os.tmpdir(), 'dsh-tuxun-artifacts'), 'geo-cache')
}

function hashKey(value) {
  return createHash('sha256').update(value).digest('hex')
}

function requestKey(url, options = {}) {
  const method = String(options.method ?? 'GET').toUpperCase()
  if (method !== 'GET') return null
  const accept = typeof options.headers?.get === 'function'
    ? options.headers.get('accept')
    : options.headers?.Accept ?? options.headers?.accept ?? ''
  return `${url}\naccept:${accept ?? ''}`
}

export function safeUrlLabel(url) {
  try {
    const parsed = new URL(url)
    const names = [...new Set([...parsed.searchParams.keys()])]
    return `${parsed.origin}${parsed.pathname}${names.length ? `?${names.map(name => `${name}=…`).join('&')}` : ''}`.slice(0, 360)
  } catch {
    return String(url).replace(/[?#].*$/, '').slice(0, 360)
  }
}

async function normalizeResponse(response) {
  if (response && typeof response.arrayBuffer === 'function') {
    const body = Buffer.from(await response.arrayBuffer())
    const headers = {}
    if (response.headers?.forEach) response.headers.forEach((value, key) => { headers[key] = value })
    return { status: response.status ?? 200, statusText: response.statusText ?? '', headers, body }
  }
  // 测试用最小响应 { ok, status, headers.get, text()/arrayBuffer() }
  const headers = {}
  const contentType = response?.headers?.get?.('content-type') ?? response?.headers?.['content-type'] ?? 'application/octet-stream'
  headers['content-type'] = contentType
  if (typeof response.arrayBuffer === 'function') {
    return { status: response.status ?? 200, statusText: response.statusText ?? '', headers, body: Buffer.from(await response.arrayBuffer()) }
  }
  const text = await response.text()
  return { status: response.status ?? 200, statusText: response.statusText ?? '', headers, body: Buffer.from(text, 'utf8') }
}

function responseFromEntry(entry, cacheHeader = 'hit') {
  const headers = new Headers(entry.headers ?? {})
  headers.set('x-dsh-geo-cache', cacheHeader)
  return new Response(Buffer.from(entry.bodyBase64, 'base64'), { status: entry.status || 200, statusText: entry.statusText || '', headers })
}

export function createGeoCache({
  directory = defaultDirectory(),
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  maxItemBytes = DEFAULT_MAX_ITEM_BYTES,
  offline = process.env.DSH_TUXUN_OFFLINE === '1',
} = {}) {
  const root = path.resolve(directory)
  const entriesDir = path.join(root, 'entries')
  let ready = null
  const ensure = () => {
    if (!ready) ready = mkdir(entriesDir, { recursive: true })
    return ready
  }
  const entryPath = (hash) => path.join(entriesDir, `${hash}.json`)

  async function readEntry(hash) {
    try {
      const entry = JSON.parse(await readFile(entryPath(hash), 'utf8'))
      return entry?.version === GEO_CACHE_VERSION ? entry : null
    } catch {
      return null
    }
  }

  async function writeEntry(entry) {
    await ensure()
    await writeFile(entryPath(entry.hash), JSON.stringify(entry), 'utf8')
    await prune(maxBytes).catch(() => {})
  }

  async function listEntries() {
    await ensure()
    let names = []
    try { names = (await readdir(entriesDir)).filter(name => name.endsWith('.json')) } catch { return [] }
    const rows = []
    for (const name of names) {
      try {
        const file = entryPath(name.slice(0, -5))
        const info = await stat(file)
        const entry = JSON.parse(await readFile(file, 'utf8'))
        if (entry?.version === GEO_CACHE_VERSION) rows.push({ ...entry, bytes: info.size })
      } catch { /* 单个坏文件不影响其余缓存 */ }
    }
    return rows.sort((a, b) => (b.storedAt ?? 0) - (a.storedAt ?? 0))
  }

  async function prune(limitBytes = maxBytes) {
    const rows = await listEntries()
    let total = rows.reduce((sum, row) => sum + row.bytes, 0)
    for (let i = rows.length - 1; i >= 0 && total > limitBytes; i--) {
      try { await unlink(entryPath(rows[i].hash)); total -= rows[i].bytes } catch { /* ignore */ }
    }
    return total
  }

  async function put(url, options, normalized) {
    const key = requestKey(url, options)
    if (!key || normalized.body.length > maxItemBytes) return null
    const hash = hashKey(key)
    const entry = {
      version: GEO_CACHE_VERSION, hash, url: safeUrlLabel(url),
      contentType: normalized.headers?.['content-type'] ?? '', status: normalized.status,
      statusText: normalized.statusText ?? '', headers: normalized.headers ?? {},
      storedAt: now(), bodyBase64: normalized.body.toString('base64'),
      originalBytes: normalized.body.length,
    }
    try { await writeEntry(entry) } catch { /* 缓存写失败不阻断在线请求 */ }
    return entry
  }

  async function fetchCached(url, options = {}) {
    const key = requestKey(url, options)
    if (!key) return fetchImpl(url, options)
    const hash = hashKey(key)
    let cached = await readEntry(hash)
    if (offline) {
      if (!cached) throw new Error(`离线模式没有缓存：${safeUrlLabel(url)}`)
      return responseFromEntry(cached, 'offline')
    }
    try {
      const response = await fetchImpl(url, options)
      if (response?.ok) {
        const normalized = await normalizeResponse(response)
        cached = await put(url, options, normalized) ?? cached
        return responseFromEntry({ ...normalized, bodyBase64: normalized.body.toString('base64') }, 'miss')
      }
      // 404 等确定性业务错误不用旧结果掩盖；只有网络异常/5xx 才考虑回退。
      if (response?.status < 500 || !cached) return response
      return responseFromEntry(cached, 'stale')
    } catch (err) {
      if (cached) return responseFromEntry(cached, 'stale')
      throw err
    }
  }

  async function stats() {
    const rows = await listEntries()
    const expired = rows.filter(row => now() - (row.storedAt ?? 0) > ttlMs).length
    const totalBytes = rows.reduce((sum, row) => sum + (row.originalBytes ?? 0), 0)
    return { ok: true, directory: root, offline, version: GEO_CACHE_VERSION, entries: rows.length, expired, totalBytes, ttlDays: Math.round(ttlMs / 86400000), maxBytes }
  }

  async function clear({ expiredOnly = false } = {}) {
    const rows = await listEntries()
    let removed = 0
    for (const row of rows) {
      if (expiredOnly && now() - (row.storedAt ?? 0) <= ttlMs) continue
      try { await unlink(entryPath(row.hash)); removed++ } catch { /* ignore */ }
    }
    return { ok: true, removed, remaining: rows.length - removed }
  }

  async function exportPack(packPath, { limit = 500 } = {}) {
    const rows = (await listEntries()).slice(0, Math.max(1, Math.min(2000, Number(limit) || 500)))
    const pack = {
      version: GEO_CACHE_VERSION, exportedAt: new Date(now()).toISOString(),
      note: '只含匿名化的 URL 标签与响应正文；导入后方可离线查询这些 URL。', entries: rows,
    }
    const target = path.resolve(String(packPath))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, JSON.stringify(pack), 'utf8')
    return { ok: true, path: target, entries: rows.length, bytes: Buffer.byteLength(JSON.stringify(pack)) }
  }

  async function importPack(packPath) {
    const raw = await readFile(path.resolve(String(packPath)), 'utf8')
    if (raw.length > maxBytes * 2) throw new Error('离线包超过允许大小')
    const pack = JSON.parse(raw)
    if (pack?.version !== GEO_CACHE_VERSION || !Array.isArray(pack.entries)) throw new Error('离线包版本或结构不受支持')
    let imported = 0
    for (const entry of pack.entries.slice(0, 5000)) {
      if (!entry?.hash || !/^[a-f0-9]{64}$/.test(entry.hash) || typeof entry.bodyBase64 !== 'string') continue
      if (Buffer.byteLength(entry.bodyBase64, 'base64') > maxItemBytes) continue
      await writeEntry({ ...entry, version: GEO_CACHE_VERSION })
      imported++
    }
    return { ok: true, imported, source: path.resolve(String(packPath)) }
  }

  return { directory: root, offline, fetch: fetchCached, list: listEntries, put, stats, clear, exportPack, importPack, prune, readEntry }
}

/**
 * 给需要 fetch(url, options) 的内部函数套上透明缓存；返回原始 fetch 兼容函数。
 * 非 GET 或缓存被明确禁用时直接透传。
 */
export function wrapFetchWithCache(fetchImpl, cache) {
  if (!cache) return fetchImpl
  return (url, options) => cache.fetch(String(url), options ?? {})
}

export async function geoCacheToolText(args, cache, decorate = async text => text) {
  const action = String(args?.action ?? 'stats').toLowerCase()
  try {
    if (action === 'stats') {
      const s = await cache.stats()
      return decorate(`地理缓存：${s.directory}\n条目 ${s.entries}，已过期 ${s.expired}，正文合计 ${(s.totalBytes / 1024).toFixed(1)} KB；离线模式 ${s.offline ? '开' : '关'}；TTL ${s.ttlDays} 天，容量上限 ${(s.maxBytes / 1048576).toFixed(0)} MB。`)
    }
    if (action === 'list') {
      const rows = (await cache.list()).slice(0, 30)
      if (!rows.length) return decorate('地理缓存为空。')
      return decorate(['地理缓存条目（最近写入在前）：', ...rows.map((row, i) => `${i + 1}. ${row.url} · HTTP ${row.status} · ${(row.originalBytes / 1024).toFixed(1)} KB`), rows.length >= 30 ? '…仅列最近 30 条' : ''].filter(Boolean).join('\n'))
    }
    if (action === 'clear') {
      const result = await cache.clear({ expiredOnly: args?.expiredOnly === true })
      return decorate(`已清理缓存：删除 ${result.removed} 条，剩余 ${result.remaining} 条。`)
    }
    if (action === 'export') {
      if (!args?.path) return decorate('无法执行：export 需要 path（离线包输出路径）。')
      const result = await cache.exportPack(args.path, { limit: args?.limit })
      return decorate(`离线包已导出：${result.path}\n包含 ${result.entries} 条缓存，${(result.bytes / 1024).toFixed(1)} KB。把它复制到另一台机器后执行 import。`)
    }
    if (action === 'import') {
      if (!args?.path) return decorate('无法执行：import 需要 path（离线包输入路径）。')
      const result = await cache.importPack(args.path)
      return decorate(`离线包已导入：${result.imported} 条 → ${cache.directory}。设置环境变量 DSH_TUXUN_OFFLINE=1 并更新插件后即可只读缓存。`)
    }
    return decorate('无法执行：action 只能是 stats / list / clear / export / import。')
  } catch (err) {
    return decorate(`无法执行地理缓存操作：${err?.message ?? err}`)
  }
}

