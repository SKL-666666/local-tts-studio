#!/usr/bin/env node
/**
 * 同步公开的「图寻文档」语雀知识库到 data/。
 *
 * 用法：
 *   node scripts/sync-yuque.mjs
 *   node scripts/sync-yuque.mjs --refresh-toc   # 重新抓语雀目录页
 *   node scripts/sync-yuque.mjs --incremental --ttl-hours=24  # 只重新验证过期文档（ETag/Last-Modified）
 *   node scripts/sync-yuque.mjs --full          # 忽略本地 TTL，强制重新验证全部文档
 *   node scripts/sync-yuque.mjs --incremental --offline --dry-run  # 只用本地缓存校验，不联网、不写结果
 *
 * 目录来自公开首页的 appData；正文来自公开文档接口（免登录）。
 * 已下载的正文缓存在 .work/yuque-cache/，再次运行只补缺失文章。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const ROOT = path.resolve(import.meta.dirname, '..')
const WORK = path.join(ROOT, '.work')
const CACHE = path.join(WORK, 'yuque-cache')
const MANIFEST = path.join(WORK, 'sync-manifest.json')
const HOME_URL = 'https://www.yuque.com/chaofun/tuxun'
const HOME_FILE = path.join(WORK, 'appdata.json')
const BOOK_ID = '35361605'
const NAMESPACE = 'chaofun/tuxun'
const CONCURRENCY = 4
const RETRIES = 3

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function loadToc(refresh) {
  if (!refresh && existsSync(HOME_FILE)) {
    const raw = await readFile(HOME_FILE, 'utf8')
    return JSON.parse(raw.replace(/^\uFEFF/, '')).book
  }
  const res = await fetch(HOME_URL, {
    headers: { 'user-agent': 'Mozilla/5.0 Chrome/131 Safari/537.36', accept: 'text/html' },
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`目录页 HTTP ${res.status}`)
  const html = await res.text()
  await mkdir(WORK, { recursive: true })
  await writeFile(path.join(WORK, 'yuque-home.html'), html, 'utf8')
  // 语雀把 decodeURIComponent 后的 appData JSON 放在内联 script 里
  const marker = html.indexOf('appData')
  const start = html.indexOf('decodeURIComponent("', marker)
  if (start < 0) throw new Error('目录页里没有找到 appData')
  let i = start + 'decodeURIComponent("'.length
  let j = i
  while (j < html.length) {
    if (html[j] === '\\') { j += 2; continue }
    if (html[j] === '"') break
    j++
  }
  const rawText = JSON.parse('"' + html.slice(i, j) + '"')
  const data = JSON.parse(decodeURIComponent(rawText))
  await writeFile(HOME_FILE, JSON.stringify(data), 'utf8')
  return data.book
}

function buildCatalog(book) {
  const toc = book.toc ?? []
  const count = type => toc.filter(e => e.type === type).length
  const roots = []
  const stack = []
  for (const e of toc) {
    const node = {
      kind: e.type === 'DOC' ? 'doc' : e.type === 'LINK' ? 'link' : 'section',
      title: e.title,
      ...(e.type === 'DOC' ? { slug: e.url, docId: e.doc_id ?? null } : {}),
      ...(e.type === 'LINK' ? { href: e.url } : {}),
      ...(e.visible === 0 ? { hidden: true } : {}),
      children: [],
    }
    while (stack.length > 0 && stack[stack.length - 1].level >= e.level) stack.pop()
    if (stack.length > 0) stack[stack.length - 1].node.children.push(node)
    else roots.push(node)
    stack.push({ level: e.level, node })
  }
  return {
    title: book.name ?? '图寻文档',
    source: HOME_URL,
    bookId: String(book.id ?? BOOK_ID),
    namespace: NAMESPACE,
    counts: { docs: count('DOC'), sections: count('TITLE'), links: count('LINK'), hidden: toc.filter(e => e.visible === 0).length },
    roots,
  }
}

function cacheFileFor(entry) {
  return path.join(CACHE, `${String(entry.doc_id ?? entry.url).replace(/[^\w.-]/g, '_')}.json`)
}

async function readCachedDoc(entry) {
  const cacheFile = cacheFileFor(entry)
  if (!existsSync(cacheFile)) return null
  try {
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'))
    if (!cached?.data) return null
    const info = await stat(cacheFile)
    return { json: cached, mtimeMs: info.mtimeMs }
  } catch {
    return null
  }
}

function digest(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex')
}

function docMeta(json, extra = {}) {
  const d = json?.data ?? {}
  const content = d.sourcecode ?? d.content ?? ''
  return {
    contentHash: digest(content),
    updatedAt: d.content_updated_at ?? d.updated_at ?? null,
    wordCount: Number(d.word_count ?? 0) || [...String(content)].length,
    ...extra,
  }
}

async function fetchDoc(entry, { mode = 'legacy', ttlHours = 24, offline = false, manifest = {} } = {}) {
  const cacheFile = path.join(CACHE, `${String(entry.doc_id ?? entry.url).replace(/[^\w.-]/g, '_')}.json`)
  const cached = await readCachedDoc(entry)
  const previous = cached ? (manifest[entry.url] ?? { fetchedAt: cached.mtimeMs }) : null
  if (cached && (mode === 'legacy' || offline)) return { json: cached.json, disposition: 'cache', meta: docMeta(cached.json, previous ?? {}) }
  if (offline) throw new Error('离线模式缺少该文档的本地缓存')
  if (cached && mode === 'incremental') {
    const age = Date.now() - Number(previous?.fetchedAt ?? cached.mtimeMs)
    if (age < ttlHours * 3600 * 1000) return { json: cached.json, disposition: 'cache', meta: docMeta(cached.json, previous ?? {}) }
  }
  const url = `https://www.yuque.com/api/docs/${encodeURIComponent(entry.url)}?book_id=${BOOK_ID}&merge_dynamic_data=false&mode=markdown`
  const conditional = {}
  if (cached && mode === 'incremental' && previous?.etag) conditional['if-none-match'] = previous.etag
  if (cached && mode === 'incremental' && previous?.lastModified) conditional['if-modified-since'] = previous.lastModified
  let lastErr
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 Chrome/131 Safari/537.36',
          accept: 'application/json, text/plain, */*',
          referer: `${HOME_URL}/${entry.url}`,
          ...conditional,
        },
        signal: AbortSignal.timeout(30000),
      })
      if (res.status === 304 && cached) {
        return { json: cached.json, disposition: 'revalidated', meta: docMeta(cached.json, { ...previous, fetchedAt: Date.now() }) }
      }
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`)
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true })
      const json = await res.json()
      if (!json?.data) throw new Error('响应中没有 data')
      await writeFile(cacheFile, JSON.stringify(json), 'utf8')
      return {
        json, disposition: 'network',
        meta: docMeta(json, {
          fetchedAt: Date.now(), etag: res.headers.get('etag') ?? previous?.etag ?? null,
          lastModified: res.headers.get('last-modified') ?? previous?.lastModified ?? null,
        }),
      }
    } catch (err) {
      lastErr = err
      if (err?.fatal) break
      await sleep(900 * (attempt + 1) ** 2)
    }
  }
  if (cached) return { json: cached.json, disposition: 'stale-fallback', meta: docMeta(cached.json, previous ?? {}) }
  throw lastErr ?? new Error('fetch failed')
}

async function main() {
  const refresh = process.argv.includes('--refresh-toc')
  const full = process.argv.includes('--full')
  const incremental = !full && process.argv.includes('--incremental')
  const offline = process.argv.includes('--offline')
  const dryRun = process.argv.includes('--dry-run')
  const ttlArg = process.argv.find(arg => arg.startsWith('--ttl-hours='))
  const ttlHours = ttlArg ? Math.max(0, Number(ttlArg.split('=')[1]) || 0) : 24
  const mode = full ? 'full' : incremental ? 'incremental' : 'legacy'
  let manifest = {}
  if (existsSync(MANIFEST)) {
    try { manifest = JSON.parse(await readFile(MANIFEST, 'utf8')) } catch { manifest = {} }
  }
  if (offline && !existsSync(HOME_FILE)) throw new Error('--offline 需要已有 .work/appdata.json 目录缓存')
  const book = await loadToc(refresh && !offline)
  await mkdir(CACHE, { recursive: true })
  await mkdir(path.join(ROOT, 'data'), { recursive: true })
  const catalog = buildCatalog(book)
  const entries = (book.toc ?? []).filter(e => e.type === 'DOC' && e.url)
  const docs = {}
  const failures = []
  let done = 0
  let next = 0
  const started = Date.now()
  const dispositions = { cache: 0, revalidated: 0, network: 0, 'stale-fallback': 0 }
  const nextManifest = { ...manifest }
  if (!dryRun) console.log(`[yuque] 目录 ${entries.length} 篇；模式 ${mode}${offline ? '/offline' : ''}，TTL ${ttlHours}h，并发 ${CONCURRENCY}，缓存 ${CACHE}`)

  async function worker() {
    while (true) {
      const idx = next++
      if (idx >= entries.length) return
      const e = entries[idx]
      try {
        const fetched = await fetchDoc(e, { mode, ttlHours, offline, manifest })
        const json = fetched.json
        dispositions[fetched.disposition] = (dispositions[fetched.disposition] ?? 0) + 1
        nextManifest[e.url] = fetched.meta
        const d = json.data
        const content = d.sourcecode ?? d.content ?? ''
        // 保留目录里的显示标题（接口标题偶有差别）
        docs[e.url] = {
          slug: e.url,
          docId: d.id ?? e.doc_id ?? null,
          title: e.title || d.title || e.url,
          url: `${HOME_URL}/${e.url}`,
          updatedAt: d.content_updated_at ?? d.updated_at ?? null,
          wordCount: Number(d.word_count ?? 0) || [...content].length,
          content: String(content),
        }
        if (!content.trim()) failures.push({ slug: e.url, title: e.title, error: '正文为空' })
      } catch (err) {
        failures.push({ slug: e.url, title: e.title, error: String(err?.message ?? err) })
      }
      done++
      if (!dryRun && (done % 20 === 0 || done === entries.length)) {
        const rate = (done / Math.max(1, Date.now() - started) * 1000).toFixed(1)
        console.log(`[yuque] ${done}/${entries.length} 失败 ${failures.length} ${rate}篇/秒`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  const syncedAt = new Date().toISOString()
  const stats = {
    docsInToc: entries.length,
    docsWithContent: Object.values(docs).filter(d => d.content.trim()).length,
    chars: Object.values(docs).reduce((n, d) => n + [...d.content].length, 0),
    failures: failures.length,
    syncMode: `${mode}${offline ? '/offline' : ''}`, cache: { ...dispositions },
  }
  if (!dryRun) {
    await writeFile(path.join(ROOT, 'data', 'catalog.json'), JSON.stringify({ ...catalog, syncedAt, stats, failures }, null, 2) + '\n', 'utf8')
    await writeFile(path.join(ROOT, 'data', 'knowledge.json'), JSON.stringify({ syncedAt, source: HOME_URL, ...stats, docs }, null, 0), 'utf8')
    await writeFile(MANIFEST, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8')
  }
  console.log(`[yuque] ${dryRun ? '试运行完成（未写盘）' : '完成'}：${stats.docsWithContent}/${entries.length} 篇，${stats.chars} 字符，失败 ${failures.length}；缓存命中 ${dispositions.cache}，304复用 ${dispositions.revalidated}，联网更新 ${dispositions.network}，断网回退 ${dispositions['stale-fallback']}`)
  if (failures.length) {
    for (const f of failures.slice(0, 12)) console.log(`  - ${f.slug}: ${f.error}`)
    if (failures.length > 12) console.log(`  …其余 ${failures.length - 12} 条见 data/catalog.json`)
  }
  if (failures.length) process.exitCode = 2
}

main().catch(err => { console.error(err); process.exitCode = 1 })
