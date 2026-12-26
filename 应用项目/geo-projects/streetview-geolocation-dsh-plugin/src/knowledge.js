/**
 * 图寻知识库：全量目录（含公开不可读条目）+ 全文检索 + 模糊线索扩展 + 原文读取。
 * 数据由 scripts/sync-yuque.mjs 从公开语雀《图寻文档》同步而来。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  normalizeText, createQueryPlan, extractRequirements, buildKnowledgeIndex,
  scoreKnowledgeIndex, SEARCH_ENGINE,
} from './knowledge-search.js'

export { normalizeText }

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(HERE, '..', 'data')

const AVAILABILITY_FALLBACK = {
  forbidden: '语雀限制匿名读取（HTTP 403）',
  'not-public': '语雀未公开该文档（HTTP 404 / 页面 401）',
  unpublished: '语雀施工中草稿，暂无公开正文',
  sheet: '语雀表格，正文不在公开文档文本中',
  empty: '语雀未返回正文',
  unknown: '当前不可读',
}

export const SEARCH_MODES = ['smart', 'all', 'phrase', 'regex', 'title']
export const SEARCH_MODE_LABELS = {
  smart: '智能加权（默认）',
  all: '全部词命中',
  phrase: '整句精确',
  regex: '正则表达式',
  title: '标题/目录',
}

let cached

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
        doc.slugLower = normalizeText(doc.slug.replace(/[-_]+/g, ' '))
        doc.pathLower = normalizeText(doc.sectionPath.join(' '))
        doc.contentLower = normalizeText(doc.content)
      }
      const bySlug = new Map(docs.map(d => [d.slug.toLowerCase(), d]))
      return { knowledge, catalog, docs, bySlug, flat, aliases, availabilityInfo, index: null }
    })()
  }
  return cached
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
    // 摘录从图片/链接 Markdown 中间截断时，清掉残留的裸 URL 或域名路径。
    .replace(/(?:https?:)?\/\/[^\s<>()]+/gi, ' ')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|me|tv|info|top|xyz)\/[^\s)）]+/gi, ' ')
    // 截断窗口可能从域名中段（如 `.com/yuque/...`）开始，上面的域名正则会漏掉它。
    .replace(/\.(?:com|cn|net|org|io|me|tv|info|top|xyz)\/[^\s)）]+/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

function makeSnippet(doc, terms) {
  // 先在整篇清理后的正文里定位再截窗：避免窗口切在 Markdown/HTML 标签中间，
  // 留下半截域名、样式属性或未闭合的标签。
  const content = cleanSnippet(doc.content)
  if (!content.trim()) return ''
  const lower = content.toLowerCase()
  let chosen = null
  for (const item of terms) {
    const at = lower.indexOf(item.term)
    if (at !== -1 && (!chosen || item.weight > chosen.weight)) chosen = { term: item.term, at, weight: item.weight }
  }
  if (!chosen) return cleanSnippet(content.slice(0, 320)) + (content.length > 320 ? ' …' : '')
  const start = Math.max(0, chosen.at - 110)
  const end = Math.min(content.length, chosen.at + 290)
  return (start > 0 ? '…' : '') + cleanSnippet(content.slice(start, end)) + (end < content.length ? ' …' : '')
}

function sliceSnippet(text, index) {
  const content = String(text ?? '')
  if (!content.trim()) return ''
  const start = Math.max(0, index - 110)
  const end = Math.min(content.length, index + 290)
  return (start > 0 ? '…' : '') + cleanSnippet(content.slice(start, end)) + (end < content.length ? ' …' : '')
}

function judgeQuality(top, mode, error) {
  if (error) return { level: 'error', label: '检索出错', reason: error }
  if (!top) return { level: 'none', label: '无命中', reason: '知识库没有可读文档匹配这个查询。' }
  const titleHits = top.titleHits ?? 0
  const contentHits = top.contentHits ?? 0
  const score = top.score ?? 0
  const maxTermWeight = top.maxTermWeight ?? 0
  if (mode === 'title') {
    const maxMatchedWeight = top.maxMatchedWeight ?? 0
    const titleMatched = top.titleMatched ?? []
    if (maxTermWeight > 0 && !titleMatched.length) {
      return { level: 'weak', label: '弱', reason: '标题/标识只有低权重碎片，没有命中完整关键词或别名概念。' }
    }
    if (maxMatchedWeight < 1 || !titleMatched.length) {
      return { level: 'weak', label: '弱', reason: '标题/标识没有命中完整关键词或别名概念。' }
    }
    return { level: 'strong', label: '强', reason: '标题、路径标识或目录直接命中完整关键词/别名概念。' }
  }
  if (mode === 'phrase') {
    if (titleHits > 0) return { level: 'strong', label: '强', reason: '精确整句出现在标题中。' }
    if (contentHits >= 2) return { level: 'medium', label: '中', reason: '精确整句在正文中多次出现。' }
    return { level: 'weak', label: '弱', reason: '整句只在正文命中一次。' }
  }
  if (mode === 'regex') {
    if (titleHits > 0) return { level: 'strong', label: '强', reason: '正则直接命中标题。' }
    if (contentHits >= 2) return { level: 'medium', label: '中', reason: '正则在正文中多次命中。' }
    return { level: 'weak', label: '弱', reason: '正则只在正文命中一次。' }
  }
  // smart / all：BM25F 词项分只负责排序；质量等级看是否命中完整概念（原词或别名），
  // 不把“同一个普通二元组重复很多次”误当成多个证据。
  if (maxTermWeight > 0 && !top.matchedGroups?.length) {
    return { level: 'weak', label: '弱', reason: '只有分散的字词碎片命中，没有命中完整关键词或别名概念。' }
  }
  const matchedWeight = top.matchedCoreWeight ?? 0
  const matchedGroups = top.matchedGroups ?? []
  const maxMatchedWeight = top.maxMatchedWeight ?? 0
  const titleConfirmed = (top.titleMatched?.length ?? 0) > 0
  if ((titleConfirmed && maxMatchedWeight >= 2) || matchedWeight >= 2.7) {
    const evidence = titleConfirmed ? '标题/路径标识直接命中' : '多个核心概念/别名共同命中'
    return { level: 'strong', label: '强', reason: `${evidence}；BM25F 词项、短语与字段覆盖加权后排在首位。` }
  }
  if (matchedGroups.length > 0 && maxMatchedWeight >= 1) {
    return { level: 'medium', label: '中', reason: '命中了一个完整别名概念，但核心原词覆盖或标题确认不足。' }
  }
  return { level: 'weak', label: '弱', reason: '只有低权重或零散的词项命中。' }
}

function makeFallback(query, quality) {
  const clean = String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)
  const siteQuery = `site:yuque.com/chaofun/tuxun ${clean}`.trim()
  return {
    recommended: quality.level === 'weak' || quality.level === 'none' || quality.level === 'error',
    query: clean,
    siteQuery,
    bingUrl: `https://www.bing.com/search?q=${encodeURIComponent(siteQuery)}`,
    baiduUrl: `https://www.baidu.com/s?wd=${encodeURIComponent(siteQuery)}`,
  }
}

function finalizeSearch({ q, mode, docs, scored, limit, expanded = [], terms = null, error = null }) {
  scored.sort((a, b) =>
    b.score - a.score || b.titleHits - a.titleHits ||
    (b.tokenCoverage ?? 0) - (a.tokenCoverage ?? 0) || a.doc.title.localeCompare(b.doc.title))
  const max = Math.max(1, Math.min(10, Math.trunc(Number(limit)) || 5))
  const top = scored[0]
  const quality = judgeQuality(top, mode, error)
  const result = {
    query: q,
    mode,
    engine: ['phrase', 'regex'].includes(mode) ? mode : SEARCH_ENGINE,
    total: scored.length,
    readableDocs: docs.filter(d => d.available).length,
    expanded,
    quality,
    fallback: makeFallback(q, quality),
    hits: scored.slice(0, max).map(hit => {
      const { doc, score, titleHits, contentHits, snippet } = hit
      return {
        slug: doc.slug,
        title: doc.title,
        url: doc.url,
        path: doc.sectionPath,
        score: Math.round(score * 100) / 100,
        titleHits,
        contentHits,
        snippet: snippet ?? makeSnippet(doc, terms),
        matchedGroups: hit.matchedGroups ?? [],
        titleMatched: hit.titleMatched ?? [],
        contentMatched: hit.contentMatched ?? [],
        phraseHits: hit.phraseHits ?? [],
        explain: hit.explain ?? [],
        coverage: Math.round((hit.tokenCoverage ?? 0) * 1000) / 1000,
      }
    }),
  }
  if (error) result.error = error
  return result
}

function scanRegex(re, text, cap = 100) {
  re.lastIndex = 0
  let count = 0
  let index = -1
  while (count < cap) {
    const match = re.exec(text)
    if (!match) break
    if (match[0].length === 0) {
      re.lastIndex++
      continue
    }
    if (index < 0) index = match.index
    count++
  }
  return { count, index }
}

export async function searchKnowledge(query, { limit = 5, mode = 'smart' } = {}) {
  const q = String(query ?? '').trim()
  const requestedMode = String(mode ?? 'smart').trim().toLowerCase()
  const searchMode = SEARCH_MODES.includes(requestedMode) ? requestedMode : 'smart'
  if (!q) {
    const quality = { level: 'none', label: '无命中', reason: '查询为空。' }
    return {
      query: q, mode: searchMode, total: 0, hits: [], expanded: [], readableDocs: 0,
      engine: ['phrase', 'regex'].includes(searchMode) ? searchMode : SEARCH_ENGINE,
      quality, fallback: makeFallback(q, quality),
    }
  }
  const kb = await openKnowledge()
  const { docs, aliases } = kb

  // 整句精确：不拆词、不别名扩展；去掉首尾引号，按规范化后的连续子串匹配。
  if (searchMode === 'phrase') {
    const phrase = normalizeText(q.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, ''))
    if (!phrase) {
      return finalizeSearch({ q, mode: searchMode, docs, scored: [], limit })
    }
    const scored = []
    for (const doc of docs) {
      if (!doc.available) continue
      const tc = countOccurrences(doc.titleLower, phrase, 4)
      const pc = countOccurrences(doc.pathLower, phrase, 2)
      const bc = countOccurrences(doc.contentLower, phrase, 50)
      if (!tc && !pc && !bc) continue
      let index = doc.contentLower.indexOf(phrase)
      if (index < 0 && tc) index = 0
      const content = index > 0 ? doc.contentLower : doc.content
      scored.push({
        doc, titleHits: tc, contentHits: bc, coreTitleHits: tc, maxTermWeight: 1, coreTermsMatched: 1,
        score: tc * 40 + pc * 6 + bc * 1.1,
        snippet: index >= 0 ? sliceSnippet(content, index) : '',
      })
    }
    return finalizeSearch({ q, mode: searchMode, docs, scored, limit })
  }

  // 正则表达式：只做本地正则扫描，不执行任意代码；限制长度并挡住明显的嵌套量词。
  if (searchMode === 'regex') {
    if (q.length > 160) {
      const error = '正则表达式过长（最多 160 个字符）。请缩短模式，或改用 smart / phrase 模式。'
      return finalizeSearch({ q, mode: searchMode, docs, scored: [], limit, error })
    }
    let re
    try {
      re = new RegExp(q, 'gi')
    } catch (err) {
      const error = `正则表达式无效：${err?.message ?? err}`
      return finalizeSearch({ q, mode: searchMode, docs, scored: [], limit, error })
    }
    const scored = []
    for (const doc of docs) {
      if (!doc.available) continue
      const title = scanRegex(re, doc.title, 4)
      const pathText = doc.sectionPath.join(' / ')
      const pathHits = scanRegex(re, pathText, 4)
      const content = scanRegex(re, doc.content, 50)
      if (!title.count && !pathHits.count && !content.count) continue
      scored.push({
        doc, titleHits: title.count, contentHits: content.count, coreTitleHits: title.count, maxTermWeight: 1, coreTermsMatched: 1,
        score: title.count * 40 + pathHits.count * 6 + content.count * 1.1,
        snippet: content.index >= 0 ? sliceSnippet(doc.content, content.index) : '',
      })
    }
    return finalizeSearch({ q, mode: searchMode, docs, scored, limit })
  }

  const plan = createQueryPlan(q, aliases)
  const expanded = plan.expanded
  if (!plan.tokens.length) return finalizeSearch({ q, mode: searchMode, docs, scored: [], limit, expanded })
  if (!kb.index) kb.index = buildKnowledgeIndex(docs)
  const requirements = searchMode === 'all' ? extractRequirements(q, aliases) : null
  let scored = scoreKnowledgeIndex(kb.index, plan, { mode: searchMode })
  if (plan.requiredTokens?.length) {
    scored = scored.filter(state => plan.requiredTokens.every(token => state.matchedTokens.has(token)))
  }
  if (requirements) {
    scored = scored.filter(({ doc }) => requirements.every(group =>
      group.some(alt => doc.titleLower.includes(alt) || doc.slugLower.includes(alt) ||
        doc.pathLower.includes(alt) || doc.contentLower.includes(alt))))
  }
  return finalizeSearch({ q, mode: searchMode, docs, scored, limit, expanded, terms: plan.snippetTerms })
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
