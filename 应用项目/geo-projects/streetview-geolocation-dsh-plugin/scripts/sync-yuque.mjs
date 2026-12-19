#!/usr/bin/env node
/**
 * 同步公开的「图寻文档」语雀知识库到 data/。
 *
 * 用法：
 *   node scripts/sync-yuque.mjs
 *   node scripts/sync-yuque.mjs --refresh-toc   # 重新抓语雀目录页
 *
 * 目录来自公开首页的 appData；正文来自公开文档接口（免登录）。
 * 已下载的正文缓存在 .work/yuque-cache/，再次运行只补缺失文章。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const WORK = path.join(ROOT, '.work')
const CACHE = path.join(WORK, 'yuque-cache')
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

async function fetchDoc(entry) {
  const cacheFile = path.join(CACHE, `${String(entry.doc_id ?? entry.url).replace(/[^\w.-]/g, '_')}.json`)
  if (existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'))
      if (cached?.data) return cached
    } catch {}
  }
  const url = `https://www.yuque.com/api/docs/${encodeURIComponent(entry.url)}?book_id=${BOOK_ID}&merge_dynamic_data=false&mode=markdown`
  let lastErr
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 Chrome/131 Safari/537.36',
          accept: 'application/json, text/plain, */*',
          referer: `${HOME_URL}/${entry.url}`,
        },
        signal: AbortSignal.timeout(30000),
      })
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`)
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true })
      const json = await res.json()
      if (!json?.data) throw new Error('响应中没有 data')
      await writeFile(cacheFile, JSON.stringify(json), 'utf8')
      return json
    } catch (err) {
      lastErr = err
      if (err?.fatal) break
      await sleep(900 * (attempt + 1) ** 2)
    }
  }
  throw lastErr ?? new Error('fetch failed')
}

async function main() {
  const refresh = process.argv.includes('--refresh-toc')
  const book = await loadToc(refresh)
  await mkdir(CACHE, { recursive: true })
  await mkdir(path.join(ROOT, 'data'), { recursive: true })
  const catalog = buildCatalog(book)
  const entries = (book.toc ?? []).filter(e => e.type === 'DOC' && e.url)
  const docs = {}
  const failures = []
  let done = 0
  let next = 0
  const started = Date.now()
  console.log(`[yuque] 目录 ${entries.length} 篇；并发 ${CONCURRENCY}，缓存 ${CACHE}`)

  async function worker() {
    while (true) {
      const idx = next++
      if (idx >= entries.length) return
      const e = entries[idx]
      try {
        const json = await fetchDoc(e)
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
      if (done % 20 === 0 || done === entries.length) {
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
  }
  await writeFile(path.join(ROOT, 'data', 'catalog.json'), JSON.stringify({ ...catalog, syncedAt, stats, failures }, null, 2) + '\n', 'utf8')
  await writeFile(path.join(ROOT, 'data', 'knowledge.json'), JSON.stringify({ syncedAt, source: HOME_URL, ...stats, docs }, null, 0), 'utf8')
  console.log(`[yuque] 完成：${stats.docsWithContent}/${entries.length} 篇，${stats.chars} 字符，失败 ${failures.length}`)
  if (failures.length) {
    for (const f of failures.slice(0, 12)) console.log(`  - ${f.slug}: ${f.error}`)
    if (failures.length > 12) console.log(`  …其余 ${failures.length - 12} 条见 data/catalog.json`)
  }
  if (failures.length) process.exitCode = 2
}

main().catch(err => { console.error(err); process.exitCode = 1 })
