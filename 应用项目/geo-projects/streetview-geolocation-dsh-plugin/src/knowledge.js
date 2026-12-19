/**
 * 图寻知识库：全量目录（含公开不可读条目）+ 全文检索 + 模糊线索扩展 + 原文读取。
 * 数据由 scripts/sync-yuque.mjs 从公开语雀《图寻文档》同步而来。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(HERE, '..', 'data')

// 只过滤没有检索价值的疑问/停用词；其余词语由关键词与模糊扩展自行决定。
const STOP_BIGRAMS = new Set([
  '什么', '哪些', '怎么', '怎样', '如何', '可以', '是否', '有没', '没有', '这个', '那个',
  '一个', '一些', '哪里', '在哪', '为什', '为什么', '请问', '告诉', '一下', '我们', '你们',
  '他们', '以及', '或者', '关于', '对于', '如果', '的话', '是不', '不是', '还是', '就是',
  '这种', '那种', '看起来', '起来', '可能', '应该', '大概', '左边', '右边', '上面', '下面',
])

const AVAILABILITY_FALLBACK = {
  forbidden: '语雀限制匿名读取（HTTP 403）',
  'not-public': '语雀未公开该文档（HTTP 404 / 页面 401）',
  unpublished: '语雀施工中草稿，暂无公开正文',
  sheet: '语雀表格，正文不在公开文档文本中',
  empty: '语雀未返回正文',
  unknown: '当前不可读',
}

let cached

export function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function walkCatalog(nodes, ancestors, flat) {
  for (const node of nodes ?? []) {
    const sectionPath = node.kind === 'section' ? [...ancestors, node.title] : [...ancestors]
    flat.push({
      kind: node.kind,
      title: node.title,
      path: sectionPath,
      slug: node.slug ?? null,
      docId: node.docId ?? null,
      href: node.href ?? null,
      depth: ancestors.length,
      childCount: node.children?.length ?? 0,
      hidden: Boolean(node.hidden),
    })
    if (node.children?.length) walkCatalog(node.children, sectionPath, flat)
  }
}

function deriveAvailability(failure) {
  const error = String(failure?.error ?? '')
  if (/403/.test(error)) return 'forbidden'
  if (/40[14]/.test(error)) return 'not-public'
  if (/正文为空|empty/i.test(error)) return 'empty'
  return 'unknown'
}

async function loadJsonOptional(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

export async function openKnowledge() {
  if (!cached) {
    cached = (async () => {
      let knowledge
      let catalog
      try {
        ;[knowledge, catalog] = await Promise.all([
          readFile(path.join(DATA_DIR, 'knowledge.json'), 'utf8').then(JSON.parse),
          readFile(path.join(DATA_DIR, 'catalog.json'), 'utf8').then(JSON.parse),
        ])
      } catch (err) {
        throw new Error(`图寻知识库尚未同步或损坏：${err?.message ?? err}。请在插件目录运行 node scripts/sync-yuque.mjs`)
      }
      const [availabilityInfo, aliases] = await Promise.all([
        loadJsonOptional(path.join(DATA_DIR, 'doc-availability.json'), {}),
        loadJsonOptional(path.join(DATA_DIR, 'fuzzy-aliases.json'), []),
      ])
      const flat = []
      walkCatalog(catalog.roots, [], flat)
      const storedBySlug = new Map(Object.values(knowledge.docs ?? {}).map(doc => [String(doc.slug).toLowerCase(), doc]))
      const failuresBySlug = new Map((catalog.failures ?? []).map(f => [String(f.slug).toLowerCase(), f]))
      const docs = []
      const seen = new Set()

      const makeDoc = (entry, stored) => {
        const slug = String(entry.slug)
        const content = String(stored?.content ?? '')
        let availability = content.trim() ? 'ok' : 'empty'
        let unavailableReason = ''
        if (availability !== 'ok') {
          const info = availabilityInfo[slug]
          availability = info?.status ?? deriveAvailability(failuresBySlug.get(slug.toLowerCase()))
          unavailableReason = info?.reason ?? AVAILABILITY_FALLBACK[availability] ?? AVAILABILITY_FALLBACK.unknown
        }
        return {
          slug,
          docId: stored?.docId ?? entry.docId ?? null,
          title: entry.title || stored?.title || slug,
          url: stored?.url ?? `${knowledge.source ?? catalog.source}/${slug}`,
          updatedAt: stored?.updatedAt ?? null,
          wordCount: stored?.wordCount ?? 0,
          content,
          availability,
          available: availability === 'ok',
          unavailableReason,
          hidden: Boolean(entry.hidden),
          sectionPath: entry.path ?? [],
        }
      }

      for (const entry of flat.filter(e => e.kind === 'doc' && e.slug)) {
        const key = entry.slug.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        docs.push(makeDoc(entry, storedBySlug.get(key)))
      }
      // 极端情况下目录缓存里没有、正文缓存里却有：仍纳入，避免丢文章。
      for (const stored of Object.values(knowledge.docs ?? {})) {
        const key = String(stored.slug).toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        docs.push(makeDoc({ slug: stored.slug, title: stored.title, docId: stored.docId ?? null, doctId: stored.docId }, stored))
      }
      for (const doc of docs) {
        doc.titleLower = normalizeText(doc.title)
        doc.pathLower = normalizeText(doc.sectionPath.join(' '))
        doc.contentLower = normalizeText(doc.content)
      }
      const bySlug = new Map(docs.map(d => [d.slug.toLowerCase(), d]))
      return { knowledge, catalog, docs, bySlug, flat, aliases, availabilityInfo }
    })()
  }
  return cached
}

function includesTrigger(text, trigger) {
  const t = normalizeText(trigger)
  if (!t) return false
  if (/^[a-z0-9][a-z0-9 ._-]*$/.test(t)) {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text)
  }
  return text.includes(t)
}

function activeAliases(text, aliasGroups) {
  return (aliasGroups ?? []).filter(g => (g.triggers ?? []).some(trigger => includesTrigger(text, trigger)))
}

/**
 * 从自然语言查询里提检索词：
 * - 英文/数字词整体匹配；
 * - 中文整词 + 二元组；
 * - 命中词表中的描述性线索时，扩展到同义/近义检索词（例如“棱状”→“凹槽/条纹/棱柱”）。
 */
export function extractTerms(query, aliasGroups = []) {
  const text = normalizeText(query)
  const weights = new Map()
  const add = (term, weight) => {
    const normalized = normalizeText(term)
    if (!normalized || [...normalized].length < 2) return
    weights.set(normalized, Math.max(weights.get(normalized) ?? 0, weight))
  }
  const re = /[a-z0-9][a-z0-9._-]*|[\u3400-\u9fff]+/g
  let match
  let matched = false
  while ((match = re.exec(text)) !== null) {
    matched = true
    const token = match[0]
    if (/^[a-z0-9]/.test(token)) {
      add(token, 2)
      continue
    }
    if (!STOP_BIGRAMS.has(token)) add(token, token.length <= 10 ? 3 : 1.2)
    if (token.length >= 2) {
      const bgWeight = token.length <= 8 ? 0.45 : 0.25
      for (let i = 0; i < token.length - 1; i++) {
        const bg = token.slice(i, i + 2)
        if (!STOP_BIGRAMS.has(bg)) add(bg, bgWeight)
      }
    }
  }
  if (!matched) return []
  for (const group of activeAliases(text, aliasGroups)) {
    for (const term of group.expand ?? []) add(term, 1.65)
  }
  return [...weights].map(([term, weight]) => ({ term, weight })).sort((a, b) => b.weight - a.weight)
}

function countOccurrences(haystack, needle, cap = 100) {
  if (!needle) return 0
  let count = 0
  let from = 0
  while (count < cap) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) break
    count++
    from = at + needle.length
  }
  return count
}

function cleanSnippet(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => (alt ? `[图:${alt}]` : '[图]'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

function makeSnippet(doc, terms) {
  const content = doc.content
  if (!content.trim()) return ''
  let chosen = null
  for (const item of terms) {
    const at = doc.contentLower.indexOf(item.term)
    if (at !== -1 && (!chosen || item.weight > chosen.weight)) chosen = { term: item.term, at, weight: item.weight }
  }
  if (!chosen) return cleanSnippet(content.slice(0, 320)) + (content.length > 320 ? ' …' : '')
  const start = Math.max(0, chosen.at - 110)
  const end = Math.min(content.length, chosen.at + 290)
  return (start > 0 ? '…' : '') + cleanSnippet(content.slice(start, end)) + (end < content.length ? ' …' : '')
}

export async function searchKnowledge(query, { limit = 5 } = {}) {
  const q = String(query ?? '').trim()
  if (!q) return { query: q, total: 0, hits: [], expanded: [], readableDocs: 0 }
  const { docs, aliases } = await openKnowledge()
  const terms = extractTerms(q, aliases)
  const expanded = activeAliases(normalizeText(q), aliases).map(group => ({ name: group.name, terms: group.expand ?? [] }))
  if (!terms.length) return { query: q, total: 0, hits: [], expanded, readableDocs: docs.filter(d => d.available).length }
  const scored = []
  for (const doc of docs) {
    if (!doc.available) continue
    let score = 0
    let titleHits = 0
    let contentHits = 0
    for (const { term, weight } of terms) {
      const tc = countOccurrences(doc.titleLower, term, 4)
      if (tc) {
        titleHits += tc
        score += weight * (9 + Math.min(tc - 1, 2) * 2)
      }
      const pc = countOccurrences(doc.pathLower, term, 2)
      if (pc) score += weight * pc * 2.2
      const bc = countOccurrences(doc.contentLower, term, 40)
      if (bc) {
        contentHits += bc
        score += weight * Math.min(bc, 12) * 0.62
      }
    }
    if (score <= 0) continue
    scored.push({ doc, score, titleHits, contentHits })
  }
  scored.sort((a, b) => b.score - a.score || b.titleHits - a.titleHits || a.doc.title.localeCompare(b.doc.title))
  const max = Math.max(1, Math.min(10, Math.trunc(Number(limit)) || 5))
  return {
    query: q,
    total: scored.length,
    readableDocs: docs.filter(d => d.available).length,
    expanded,
    hits: scored.slice(0, max).map(({ doc, score, titleHits, contentHits }) => ({
      slug: doc.slug,
      title: doc.title,
      url: doc.url,
      path: doc.sectionPath,
      score: Math.round(score * 10) / 10,
      titleHits,
      contentHits,
      snippet: makeSnippet(doc, terms),
    })),
  }
}

function compactKey(value) {
  return normalizeText(value).replace(/[\s\-_—:：·|｜/\\（）()【】\[\]《》<>「」"'“”‘’]+/g, '')
}

export async function resolveArticle(ref) {
  const { docs, bySlug } = await openKnowledge()
  let q = String(ref ?? '').trim()
  if (!q) return { status: 'not-found', candidates: [] }
  if (/^https?:\/\//i.test(q)) {
    const m = q.match(/yuque\.com\/chaofun\/tuxun\/([^/?#]+)/i)
    if (m) q = decodeURIComponent(m[1])
  } else if (q.includes('/')) {
    const tail = q.split(/[?#]/)[0].split('/').filter(Boolean).pop()
    if (tail && bySlug.has(tail.toLowerCase())) q = tail
  }
  const direct = bySlug.get(q.toLowerCase())
  if (direct) return { status: 'ok', doc: direct }
  const byId = docs.find(d => d.docId != null && String(d.docId) === q)
  if (byId) return { status: 'ok', doc: byId }
  const key = compactKey(q)
  if (!key) return { status: 'not-found', candidates: [] }
  const exact = docs.filter(d => compactKey(d.title) === key)
  if (exact.length === 1) return { status: 'ok', doc: exact[0] }
  const candidates = (exact.length > 1 ? exact : docs.filter(d => compactKey(d.title).includes(key) || (key.length >= 3 && key.includes(compactKey(d.title)))))
    .slice(0, 10)
    .map(d => ({ slug: d.slug, title: d.title, path: d.sectionPath }))
  if (candidates.length === 1 && exact.length !== 1) {
    const doc = bySlug.get(candidates[0].slug.toLowerCase())
    if (doc) return { status: 'ok', doc }
  }
  return { status: candidates.length ? 'ambiguous' : 'not-found', candidates }
}

export async function readArticle(ref, { offset = 0, limit = 8000 } = {}) {
  const resolved = await resolveArticle(ref)
  if (resolved.status !== 'ok') return resolved
  const doc = resolved.doc
  const content = doc.content ?? ''
  const total = content.length
  if (!content.trim()) return { status: 'unavailable', doc }
  const start = Math.max(0, Math.min(total, Math.trunc(Number(offset)) || 0))
  const max = Math.max(200, Math.min(20000, Math.trunc(Number(limit)) || 8000))
  const end = Math.min(total, start + max)
  return {
    status: 'ok',
    doc,
    offset: start,
    end,
    total,
    hasMore: end < total,
    content: content.slice(start, end),
  }
}

export async function browseCatalog({ query = '', limit = 60, includeHidden = false } = {}) {
  const { flat, docs } = await openKnowledge()
  const statusBySlug = new Map(docs.map(d => [d.slug, d.availability]))
  const max = Math.max(1, Math.min(200, Math.trunc(Number(limit)) || 60))
  let rows = flat.filter(e => includeHidden || !e.hidden)
  rows = rows.map(e => e.kind === 'doc'
    ? { ...e, availability: statusBySlug.get(e.slug) ?? 'unknown', available: statusBySlug.get(e.slug) === 'ok' }
    : e)
  const q = normalizeText(query)
  if (q) {
    const tokens = q.split(' ').filter(Boolean)
    rows = rows.filter(e => {
      const hay = normalizeText([...e.path, e.title, e.slug ?? '', e.href ?? ''].join(' '))
      return tokens.every(t => hay.includes(t))
    })
    return { scope: 'search', query: q, total: rows.length, rows: rows.slice(0, max) }
  }
  // 不传 query：给顶级目录（目录节点 + 顶级文档），不把 262 篇全部倒出来
  const tops = rows.filter(e => e.depth === 0)
  return { scope: 'top', query: '', total: tops.length, rows: tops.slice(0, max) }
}
