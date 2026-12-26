/**
 * 《图寻文档》本地检索核心：中文二元组 BM25F + 短语加权 + 别名概念覆盖。
 *
 * 不依赖 DSH，也不联网。knowledge.js 负责加载语料与裁剪原文摘录，这里只负责
 * 分词、索引和排序，便于单独做离线质量回归。
 */

export const SEARCH_ENGINE = 'bm25f-zh-bigram-v3-hybrid-char-vector'

// 本地稀疏字符向量：不依赖嵌入模型或网络。字符 n-gram 哈希到固定维度后做余弦，
// 用来捞回“字面词项不重合但说法接近/有错别字”的候选；精排仍由 BM25F 主导。
const VECTOR_DIM = 4096
const VECTOR_MAX_TERMS = 640
const VECTOR_MIN_SIMILARITY = 0.095
const VECTOR_SCORE_WEIGHT = 6.5

function hashFeature(feature) {
  let h = 2166136261
  for (let i = 0; i < feature.length; i++) {
    h ^= feature.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % VECTOR_DIM
}

export function buildLocalVector(text, { maxTerms = VECTOR_MAX_TERMS } = {}) {
  const compact = normalizeText(text).replace(/\s+/g, '')
  if (!compact) return []
  const counts = new Map()
  const add = (feature) => {
    const bucket = hashFeature(feature)
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
  }
  const unit = compact.length < 3 ? 1 : 3
  for (let i = 0; i + unit <= compact.length; i++) add(compact.slice(i, i + unit))
  // 短查询/短标题再补二元组，避免只有一两个三元组的向量过于稀疏。
  if (compact.length <= 16) for (let i = 0; i + 2 <= compact.length; i++) add(compact.slice(i, i + 2))
  let vector = []
  for (const [bucket, tf] of counts) vector.push([bucket, 1 + Math.log(tf)])
  // 只保留权重最高的一批特征，长文不会拖垮每次查询的余弦开销。
  vector.sort((a, b) => b[1] - a[1] || a[0] - b[0])
  vector = vector.slice(0, maxTerms)
  const norm = Math.sqrt(vector.reduce((sum, [, weight]) => sum + weight * weight, 0)) || 1
  return vector.map(([bucket, weight]) => [bucket, weight / norm]).sort((a, b) => a[0] - b[0])
}

export function cosineLocalVector(a, b) {
  if (!a?.length || !b?.length) return 0
  let i = 0
  let j = 0
  let dot = 0
  while (i < a.length && j < b.length) {
    if (a[i][0] === b[j][0]) {
      dot += a[i][1] * b[j][1]
      i++
      j++
    } else if (a[i][0] < b[j][0]) i++
    else j++
  }
  return Math.max(0, Math.min(1, dot))
}

const K1 = 1.25
const FIELD_CONFIG = Object.freeze({
  title: Object.freeze({ weight: 4.2, b: 0.35 }),
  slug: Object.freeze({ weight: 3.0, b: 0.25 }),
  path: Object.freeze({ weight: 1.7, b: 0.4 }),
  content: Object.freeze({ weight: 1.0, b: 0.75 }),
})
const FIELD_NAMES = Object.keys(FIELD_CONFIG)

// 查询里的疑问/停用片段。索引仍保留它们，因为长文中的这些字词可能参与专名；
// 只是不从查询侧拿它们当有辨别力的关键词。
const STOP_BIGRAMS = new Set([
  '什么', '哪些', '怎么', '怎样', '如何', '可以', '是否', '有没', '没有', '这个', '那个',
  '一个', '一些', '哪里', '在哪', '为什', '为什么', '请问', '告诉', '一下', '我们', '你们',
  '他们', '以及', '或者', '关于', '对于', '如果', '的话', '是不', '不是', '还是', '就是',
  '这种', '那种', '看起来', '起来', '可能', '应该', '大概', '左边', '右边', '上面', '下面',
])

const STOP_UNIGRAMS = new Set([
  '的', '了', '是', '在', '和', '与', '及', '有', '为', '不', '也', '就', '都', '而',
  '其', '中', '上', '下', '个', '这', '那', '我', '你', '他', '她', '它', '们', '吗',
  '呢', '啊', '吧', '被', '把', '对', '从', '到', '或', '但', '很', '可', '能', '要',
  '会', '将', '等', '着', '过', '地', '得', '之', '于', '以', '并', '且',
])

const LEXICAL_CHUNK_RE = /[a-z0-9][a-z0-9._-]*|[\p{Script=Han}]+/gu
// 字母与数字分段：Gen4 / gen-4 / Gen 4 都产生 gen + 4，避免连写版本漏检。
const TOKEN_SCAN_RE = /[\p{Script=Han}]+|[a-z]+|[0-9]+/gu

export function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * 语料里混有大量图片 URL、链接和表格 HTML（颜色值、签名参数等）。这些字符串不是
 * 玩家可读的知识，却会让 4K / g20 之类的短英文数字词随机命中，必须先从可检索正文
 * 中剥离。保留链接的可见标题，图片占位符直接删除，标签只换成空白。
 */
export function cleanKnowledgeContent(value) {
  const text = String(value ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/[^\s<>"')]+/g, ' ')
    .replace(/&nbsp;|&emsp;|&ensp;/gi, ' ')
  return normalizeText(text)
}

function charLength(value) {
  return [...value].length
}

function codePointLength(value) {
  return charLength(value)
}

/**
 * 对已经 normalizeText 的文本分词。Han 连续段产出二元组；单字查询/索引另存
 * unigram。英文数字按连续字母数字词保存，单个数字（如 Gen 4 的 4）也保留。
 */
function scanNormalizedTokens(text, output = []) {
  TOKEN_SCAN_RE.lastIndex = 0
  let match
  while ((match = TOKEN_SCAN_RE.exec(text)) !== null) {
    const segment = match[0]
    if (/^[a-z0-9]/.test(segment)) {
      output.push(`w:${segment}`)
      continue
    }
    const chars = [...segment]
    for (const ch of chars) {
      if (!STOP_UNIGRAMS.has(ch)) output.push(`u:${ch}`)
    }
    for (let i = 0; i < chars.length - 1; i++) {
      const bigram = chars[i] + chars[i + 1]
      if (!STOP_BIGRAMS.has(bigram)) output.push(`b:${bigram}`)
    }
  }
  return output
}

export function tokenizeText(text) {
  return scanNormalizedTokens(normalizeText(text))
}

function countNormalizedTokens(text) {
  const counts = new Map()
  for (const token of scanNormalizedTokens(text)) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

function tokenLabel(token) {
  return token.slice(2)
}

function includesTrigger(text, trigger) {
  const t = normalizeText(trigger)
  if (!t) return false
  if (/^[a-z0-9][a-z0-9 ._-]*$/.test(t)) {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // 纯字母词允许紧邻数字（Gen 可命中 Gen4）；纯数字同理（4 可命中 Gen4），
    // 但绝不允许把 taxi 命中进 taxicab，也不允许 gen 命中 generations。
    const before = /^[a-z]+$/.test(t) ? '(^|[^a-z])' : /^[0-9]+$/.test(t) ? '(^|[^0-9])' : '(^|[^a-z0-9])'
    const after = /^[a-z]+$/.test(t) ? '([^a-z]|$)' : /^[0-9]+$/.test(t) ? '([^0-9]|$)' : '([^a-z0-9]|$)'
    return new RegExp(`${before}${escaped}${after}`).test(text)
  }
  return text.includes(t)
}

function activeAliases(text, aliasGroups) {
  return (aliasGroups ?? []).filter(group => (group.triggers ?? []).some(trigger => includesTrigger(text, trigger)))
}

function meaningfulPhrase(value) {
  const term = normalizeText(value)
  return term.length >= 2 && charLength(term) >= 2
}

/** 把别名或原始词拆成可进入 BM25 的词项（Han 二元组，英文数字词）。 */
function phraseTokens(term) {
  const normalized = normalizeText(term)
  const tokens = []
  TOKEN_SCAN_RE.lastIndex = 0
  let match
  while ((match = TOKEN_SCAN_RE.exec(normalized)) !== null) {
    const segment = match[0]
    if (/^[a-z0-9]/.test(segment)) {
      tokens.push(`w:${segment}`)
      continue
    }
    const chars = [...segment]
    if (chars.length === 1) {
      if (!STOP_UNIGRAMS.has(chars[0])) tokens.push(`u:${chars[0]}`)
      continue
    }
    for (let i = 0; i < chars.length - 1; i++) {
      const bigram = chars[i] + chars[i + 1]
      if (!STOP_BIGRAMS.has(bigram)) tokens.push(`b:${bigram}`)
    }
  }
  return tokens
}

/**
 * 解析查询为三层：
 * - groups：原始词块 + 命中的别名组，用来判断“命中了一个概念还是只有字碎片”；
 * - tokens：供 BM25F 计算的加权词项；
 * - phrases：原始词/别名/完整查询，用来奖励相邻出现，惩罚分散凑词。
 */
export function createQueryPlan(query, aliasGroups = []) {
  const text = normalizeText(query)
  const groups = []
  const tokens = new Map()
  const snippets = new Map()
  const phrases = new Map()
  const requiredTokens = new Set()

  const addToken = (token, weight) => {
    if (!token || !(weight > 0)) return
    tokens.set(token, Math.max(tokens.get(token) ?? 0, weight))
  }
  const addSnippetTerm = (term, weight) => {
    if (!term) return
    snippets.set(term, Math.max(snippets.get(term) ?? 0, weight))
  }
  const addPhrase = (term, weight) => {
    if (!term || !meaningfulPhrase(term) || !(weight > 0)) return
    phrases.set(term, Math.max(phrases.get(term) ?? 0, weight))
  }

  let originalIndex = 0
  let maxOriginalWeight = 0
  LEXICAL_CHUNK_RE.lastIndex = 0
  let match
  while ((match = LEXICAL_CHUNK_RE.exec(text)) !== null) {
    const chunk = match[0]
    if (/^[a-z0-9]/.test(chunk)) {
      const words = chunk.split(/[._-]+/).filter(Boolean)
      const normalizedWords = words.length ? words : [chunk]
      const weight = 2
      maxOriginalWeight = Math.max(maxOriginalWeight, weight)
      const lexical = phraseTokens(chunk)
      // 连字符/下划线把多个词并成一个查询块时，各词都应实际出现，避免
      // “zzzzzz-no-such-clue”仅凭 no/clue 等常见词就召回一批弱相关长文。
      if (words.length > 1) for (const token of lexical) requiredTokens.add(token)
      const decomposed = lexical.map(tokenLabel).join(' ')
      const variants = [...new Set([normalizedWords.join(' '), decomposed].filter(Boolean))]
      groups.push({
        id: `orig:${originalIndex++}`, kind: 'query', label: chunk,
        variants, weight,
      })
      const perToken = lexical.length ? weight / Math.sqrt(lexical.length) : weight
      for (const token of lexical) addToken(token, perToken)
      addSnippetTerm(chunk, weight)
      continue
    }

    if (STOP_BIGRAMS.has(chunk)) continue
    const chars = [...chunk]
    if (chars.length === 1) {
      if (STOP_UNIGRAMS.has(chars[0])) continue
      const weight = 0.9
      maxOriginalWeight = Math.max(maxOriginalWeight, weight)
      groups.push({ id: `orig:${originalIndex++}`, kind: 'query', label: chunk, variants: [chunk], weight })
      addToken(`u:${chars[0]}`, weight)
      addSnippetTerm(chunk, weight)
      continue
    }

    const weight = chars.length <= 10 ? 3 : 1.2
    maxOriginalWeight = Math.max(maxOriginalWeight, weight)
    const lexical = phraseTokens(chunk)
    // 常见疑问二元组已被剔除；只把有意义的二元组送进 BM25。
    const usefulTokens = lexical.length ? lexical : scanNormalizedTokens(chunk).filter(t => t.startsWith('b:'))
    const perToken = usefulTokens.length ? weight / Math.sqrt(usefulTokens.length) : weight
    for (const token of usefulTokens) addToken(token, perToken)
    groups.push({ id: `orig:${originalIndex++}`, kind: 'query', label: chunk, variants: [chunk], weight })
    addSnippetTerm(chunk, weight)
    addPhrase(chunk, weight)
  }

  const activeRaw = activeAliases(text, aliasGroups)
  // 同一句话可能同时触发上下位概念：“黄色路缘石”既触发“路缘/路牙”，
  // 也触发更具体的“黄色路缘/道路黄边”。此时泛化别名只应作为召回补充，
  // 不能再把裸“路缘/curb”的权重叠上去，否则只谈普通路缘的长文会压过
  // 真正写到黄色路沿/黄色路缘的短段落。
  const activeMeta = activeRaw.map(group => ({
    group,
    matchedTriggers: [...new Set((group.triggers ?? []).map(normalizeText).filter(t => t && includesTrigger(text, t)))],
  }))
  const active = activeMeta.filter(item => !activeMeta.some(other =>
    other !== item && other.matchedTriggers.some(long => item.matchedTriggers.some(short =>
      codePointLength(long) > codePointLength(short) && long.includes(short))))).map(item => item.group)
  for (const group of active) {
    const variants = []
    for (const rawTerm of group.expand ?? []) {
      const term = normalizeText(rawTerm)
      if (!meaningfulPhrase(term) || variants.includes(term)) continue
      variants.push(term)
      const lexical = phraseTokens(term)
      const perToken = lexical.length ? 1.65 / Math.sqrt(lexical.length) : 1.65
      for (const token of lexical) addToken(token, perToken)
      addSnippetTerm(term, 1.65)
      addPhrase(term, 1.35)
    }
    if (!variants.length) continue
    groups.push({
      // 别名概念比单个 BM25 词更能代表用户真正要找的东西；权重太低会让
      // 只命中泛化词（如“路缘”）的长文压过命中特定概念（如“黄色路缘”）的文档。
      id: `alias:${group.name}`, kind: 'alias', label: group.name, variants, weight: 2.2,
      near: Array.isArray(group.near) ? group.near : [],
    })
  }

  // “Gen 4”“yellow curb”这类多词查询额外奖励完整相邻出现；中文多词查询同理。
  if (maxOriginalWeight > 0 && text.length <= 100) {
    const phraseWeight = Math.min(maxOriginalWeight, 3)
    const asciiCompound = /^[a-z0-9]+$/.test(text) && /[a-z]/.test(text) && /[0-9]/.test(text)
    const asciiMultiple = /^[a-z0-9]+(?:[\s._-]+[a-z0-9]+)+$/.test(text)
    if (asciiCompound || asciiMultiple) {
      // Gen 4 / Gen4 / gen-4：同时奖励原写法和连写/空格写法。
      addPhrase(text, phraseWeight)
      addPhrase(text.replace(/[\s._-]+/g, ''), phraseWeight)
      addPhrase(phraseTokens(text).map(tokenLabel).join(' '), phraseWeight)
    } else if (/[\s._-]/.test(text)) {
      addPhrase(text, phraseWeight)
    }
  }

  const tokenList = [...tokens].map(([token, weight]) => ({ token, weight }))
  const snippetTerms = [...snippets].map(([term, weight]) => ({ term, weight }))
    .sort((a, b) => b.weight - a.weight || b.term.length - a.term.length)
  const phraseList = [...phrases].map(([text, weight]) => ({ text, weight }))
  const totalTokenWeight = tokenList.reduce((sum, item) => sum + item.weight, 0)
  const coreGroups = groups.filter(group => group.weight >= 1)
  const totalCoreGroupWeight = coreGroups.reduce((sum, group) => sum + group.weight, 0)

  return {
    query: text,
    groups,
    tokens: tokenList,
    requiredTokens: [...requiredTokens],
    phrases: phraseList,
    snippetTerms,
    expanded: active.map(group => ({ name: group.name, terms: group.expand ?? [] })),
    totalTokenWeight,
    totalCoreGroupWeight,
  }
}

/** all 模式：每个原始词块都必须出现；触发别名时可用同组扩展词替代。 */
export function extractRequirements(query, aliasGroups = []) {
  const text = normalizeText(query)
  const requirements = []
  const re = /[a-z0-9][a-z0-9._-]*|[\u3400-\u9fff]+/g
  let match
  while ((match = re.exec(text)) !== null) {
    const token = match[0]
    if (STOP_BIGRAMS.has(token) || codePointLength(token) < 2) continue
    const alternatives = new Set([token])
    for (const group of activeAliases(token, aliasGroups)) {
      for (const term of group.expand ?? []) {
        const normalized = normalizeText(term)
        if (normalized) alternatives.add(normalized)
      }
    }
    requirements.push([...alternatives])
  }
  return requirements
}

/** 对全部可读文档构建一次内存倒排；得分与查询无关的部分都在这里预计算。 */
export function buildKnowledgeIndex(docs) {
  const available = (docs ?? []).filter(doc => doc.available)
  const postings = new Map()
  const lengths = []
  const vectors = []

  const prepared = available.map(doc => ({
    ...doc,
    contentLower: cleanKnowledgeContent(doc.content ?? doc.contentLower ?? ''),
  }))
  prepared.forEach((doc, docIndex) => {
    const fieldTexts = {
      title: doc.titleLower ?? normalizeText(doc.title),
      slug: doc.slugLower ?? normalizeText(String(doc.slug ?? '').replace(/[-_]+/g, ' ')),
      path: doc.pathLower ?? normalizeText((doc.sectionPath ?? []).join(' ')),
      content: doc.contentLower,
    }
    const combined = new Map()
    const docLengths = {}
    FIELD_NAMES.forEach((field, fieldIndex) => {
      const counts = countNormalizedTokens(fieldTexts[field])
      let total = 0
      for (const [token, tf] of counts) {
        total += tf
        let row = combined.get(token)
        if (!row) {
          row = [docIndex, 0, 0, 0, 0]
          combined.set(token, row)
        }
        row[fieldIndex + 1] = tf
      }
      docLengths[field] = total
    })
    lengths.push(docLengths)
    vectors.push(buildLocalVector(`${doc.title ?? ''} ${doc.title ?? ''} ${doc.sectionPath?.join(' ') ?? ''} ${doc.contentLower}`))
    for (const [token, row] of combined) {
      let list = postings.get(token)
      if (!list) {
        list = []
        postings.set(token, list)
      }
      list.push(row)
    }
  })

  const avg = {}
  for (const field of FIELD_NAMES) {
    const total = lengths.reduce((sum, item) => sum + item[field], 0)
    avg[field] = Math.max(1, total / Math.max(1, available.length))
  }
  return {
    engine: SEARCH_ENGINE,
    docs: prepared,
    postings,
    lengths,
    avg,
    vectors,
    vectorConfig: Object.freeze({ dimension: VECTOR_DIM, maxTerms: VECTOR_MAX_TERMS, similarityThreshold: VECTOR_MIN_SIMILARITY, weight: VECTOR_SCORE_WEIGHT }),
    N: available.length,
    k1: K1,
    fields: FIELD_CONFIG,
  }
}

function countRaw(haystack, needle, cap = 40) {
  if (!needle) return 0
  let count = 0
  let from = 0
  while (count < cap) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) break
    count++
    from = at + needle.length
  }
  return count
}

/** 英文数字短语按词边界计数；中文短词仍按连续子串计数。 */
export function countPhrase(haystack, needle, cap = 40) {
  const t = normalizeText(needle)
  if (!t) return 0
  if (/^[a-z0-9][a-z0-9 ._-]*$/.test(t)) {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const before = /^[a-z]+$/.test(t) ? '(^|[^a-z])' : /^[0-9]+$/.test(t) ? '(^|[^0-9])' : '(^|[^a-z0-9])'
    const after = /^[a-z]+$/.test(t) ? '([^a-z]|$)' : /^[0-9]+$/.test(t) ? '([^0-9]|$)' : '([^a-z0-9]|$)'
    const re = new RegExp(`${before}${escaped}${after}`, 'g')
    let count = 0
    while (count < cap && re.exec(haystack) !== null) count++
    return count
  }
  return countRaw(haystack, t, cap)
}

function pushUnique(list, value, cap = 12) {
  if (value && !list.includes(value) && list.length < cap) list.push(value)
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** “黄色…路缘石”一类带修饰语的同义概念：允许中间隔着短定语，但不跨句。 */
function findNearMatch(text, rule) {
  if (!text || !rule) return ''
  const left = (rule.left ?? []).map(normalizeText).filter(Boolean)
  const right = (rule.right ?? []).map(normalizeText).filter(Boolean)
  if (!left.length || !right.length) return ''
  const window = Math.max(0, Math.min(24, Number(rule.window) || 0))
  const re = new RegExp(`(?:${left.map(escapeRegExp).join('|')})[^。；;！？!?\\n]{0,${window}}?(?:${right.map(escapeRegExp).join('|')})`)
  return text.match(re)?.[0] ?? ''
}

// 一个完整概念命中，应当胜过从长文里零散凑出的普通词。这个加分只作用于
// plan.groups 中已实际命中的组，不会因为文章长或重复堆词而无限增长。
const MATCHED_GROUP_BONUS = 14

/**
 * 排序流程：
 * 1. 每个查询词项按 IDF × BM25F 饱和词频累加（标题 > slug > 目录 > 正文）；
 * 2. 原始词/别名/完整查询若相邻出现，再加短语证据；
 * 3. 完整同义概念命中给固定加分，压过“黄色”“路缘”各自散落在长文里的伪命中；
 * 4. 最后乘上有上限的词项覆盖与概念覆盖系数，防止只靠一个普通词堆频。
 */
export function scoreKnowledgeIndex(index, plan, { mode = 'smart' } = {}) {
  const titleOnly = mode === 'title'
  const states = new Map()
  const ensureState = (docIndex) => {
    let state = states.get(docIndex)
    if (!state) {
      state = {
        docIndex, doc: index.docs[docIndex], score: 0,
        titleHits: 0, contentHits: 0, matchedTokenWeight: 0, matchedTitleTokenWeight: 0,
        matchedCoreWeight: 0, maxMatchedWeight: 0, matchedGroups: [], matchedTokens: new Set(),
        titleMatched: [], contentMatched: [], phraseHits: [], tokenLabels: [],
      }
      states.set(docIndex, state)
    }
    return state
  }

  for (const { token, weight } of plan.tokens) {
    const posting = index.postings.get(token)
    if (!posting?.length) continue
    const df = posting.length
    const idf = Math.log(1 + (index.N - df + 0.5) / (df + 0.5))
    for (const row of posting) {
      const [docIndex, titleTf, slugTf, pathTf, contentTf] = row
      const docLengths = index.lengths[docIndex]
      let tfWeighted = 0
      const addField = (name, tf) => {
        if (!tf) return
        const config = FIELD_CONFIG[name]
        const norm = 1 - config.b + config.b * (docLengths[name] / index.avg[name])
        tfWeighted += config.weight * tf / Math.max(0.05, norm)
      }
      addField('title', titleTf)
      addField('slug', slugTf)
      addField('path', pathTf)
      if (!titleOnly) addField('content', contentTf)
      if (!(tfWeighted > 0)) continue
      const saturated = tfWeighted * (K1 + 1) / (K1 + tfWeighted)
      const contribution = weight * idf * saturated
      const state = ensureState(docIndex)
      state.score += contribution
      state.matchedTokens.add(token)
      state.matchedTokenWeight += weight
      if (titleTf || slugTf) state.matchedTitleTokenWeight += weight
      state.titleHits += titleTf + slugTf
      if (!titleOnly) state.contentHits += contentTf
      state.tokenLabels.push({ label: tokenLabel(token), weight, title: Boolean(titleTf || slugTf) })
    }
  }

  // 混合召回：BM25 候选之外，再按本地字符向量余弦补一批近似表达候选。
  // 这是加分项而非全文语义模型，不能单独把错别字候选推成“强证据”。
  if (!titleOnly && Array.isArray(index.vectors) && index.vectors.length) {
    const queryVector = buildLocalVector(plan.groups.map(group => `${group.label} ${group.variants.join(' ')}`).join(' '))
    if (queryVector.length) {
      for (let docIndex = 0; docIndex < index.vectors.length; docIndex++) {
        const similarity = cosineLocalVector(queryVector, index.vectors[docIndex])
        if (similarity < VECTOR_MIN_SIMILARITY) continue
        const state = ensureState(docIndex)
        state.vectorSimilarity = similarity
        state.score += VECTOR_SCORE_WEIGHT * similarity
      }
    }
  }

  for (const state of states.values()) {
    const doc = state.doc
    const titleFields = [doc.titleLower, doc.slugLower, doc.pathLower]
    let matchedCoreWeight = 0
    let maxMatchedWeight = 0
    for (const group of plan.groups) {
      let groupMatched = false
      for (const variant of group.variants) {
        const inTitle = titleFields.some(field => includesTrigger(field ?? '', variant))
        const inContent = !titleOnly && includesTrigger(doc.contentLower, variant)
        if (!inTitle && !inContent) continue
        groupMatched = true
        if (inTitle) pushUnique(state.titleMatched, variant)
        if (inContent) pushUnique(state.contentMatched, variant)
      }
      if (!groupMatched && group.kind === 'alias' && group.near?.length) {
        for (const rule of group.near) {
          for (const field of titleFields) {
            const hit = findNearMatch(field ?? '', rule)
            if (!hit) continue
            groupMatched = true
            pushUnique(state.titleMatched, hit)
          }
          if (titleOnly) continue
          const hit = findNearMatch(doc.contentLower, rule)
          if (hit) {
            groupMatched = true
            pushUnique(state.contentMatched, hit)
          }
        }
      }
      if (!groupMatched) continue
      pushUnique(state.matchedGroups, group.label, 10)
      if (group.weight >= 1) {
        matchedCoreWeight += group.weight
        maxMatchedWeight = Math.max(maxMatchedWeight, group.weight)
      }
    }
    state.matchedCoreWeight = matchedCoreWeight
    state.maxMatchedWeight = maxMatchedWeight
    state.score += MATCHED_GROUP_BONUS * matchedCoreWeight

    // 短语证据：奖励相邻出现。正文里的奖励饱和，长文不会因为重复而无限加分。
    for (const phrase of plan.phrases) {
      const tc = countPhrase(doc.titleLower, phrase.text, 4)
      const sc = countPhrase(doc.slugLower, phrase.text, 3)
      const pc = countPhrase(doc.pathLower, phrase.text, 3)
      const bc = titleOnly ? 0 : countPhrase(doc.contentLower, phrase.text, 24)
      if (!tc && !sc && !pc && !bc) continue
      let boost = 0
      if (tc) boost += phrase.weight * (2.4 + Math.min(tc - 1, 2) * 0.6)
      if (sc) boost += phrase.weight * 1.8 * Math.min(sc, 2)
      if (pc) boost += phrase.weight * 0.65
      if (bc) boost += phrase.weight * 1.8 * (bc / (bc + 3))
      state.score += boost
      if (tc || sc) pushUnique(state.phraseHits, `${phrase.text}（标题/标识）`, 5)
      else if (bc >= 2) pushUnique(state.phraseHits, `${phrase.text}（正文相邻）`, 5)
    }

    const tokenCoverage = plan.totalTokenWeight > 0 ? Math.min(1, state.matchedTokenWeight / plan.totalTokenWeight) : 0
    const groupCoverage = plan.totalCoreGroupWeight > 0 ? Math.min(1, matchedCoreWeight / plan.totalCoreGroupWeight) : 0
    const titleCoverage = plan.totalTokenWeight > 0 ? Math.min(1, state.matchedTitleTokenWeight / plan.totalTokenWeight) : 0
    state.score *= 1 + 0.26 * tokenCoverage + 0.42 * groupCoverage + 0.06 * titleCoverage
    state.tokenCoverage = tokenCoverage
    state.groupCoverage = groupCoverage
    state.titleCoverage = titleCoverage

    const explain = []
    if (state.titleMatched.length) explain.push(`标题/标识匹配：${state.titleMatched.slice(0, 5).join('、')}`)
    if (state.contentMatched.length) explain.push(`正文匹配：${state.contentMatched.slice(0, 5).join('、')}`)
    if (state.phraseHits.length) explain.push(`短语加权：${state.phraseHits.slice(0, 3).join('、')}`)
    if (state.vectorSimilarity >= VECTOR_MIN_SIMILARITY) explain.push(`本地字符向量近似：${state.vectorSimilarity.toFixed(2)}`)
    if (!explain.length && state.tokenLabels.length) {
      const top = [...state.tokenLabels].sort((a, b) => b.weight - a.weight).slice(0, 4).map(item => item.label)
      explain.push(`仅词项碎片命中：${top.join('、')}`)
    }
    state.explain = explain
  }

  return [...states.values()].filter(state => state.score > 0)
}
