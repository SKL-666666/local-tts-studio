/**
 * 图寻证据账本：把“看到了什么、支持/反对哪些候选、哪里还不知道”落在本地，
 * 而不是只留在对话上下文里。只记录结构化证据，不自动算概率、不替模型选答案。
 */
import { nowIso, readState, withState } from './storage.js'

const FILE = 'ledger.json'
const INITIAL = { version: 1, activeCaseId: null, cases: [] }

export class LedgerError extends Error {}

// 证据的“来源类型”与“有多可靠”分开：前者防止把印象、摘要和直接事实混算成支持票。
const EVIDENCE_KINDS = {
  fact: { label: '事实观察', grade: '硬' },
  document: { label: '原文核对', grade: '硬' },
  inference: { label: '推断', grade: '中' },
  snippet: { label: '仅看摘要', grade: '软' },
  impression: { label: '印象/猜测', grade: '软' },
  absence: { label: '查无结果', grade: '参考' },
}
const COVERAGE_LEVELS = {
  rich: '丰富', normal: '一般', sparse: '稀疏', rare: '极稀疏', unknown: '未知',
}
// 证据“有多能区分”：常见/存在只能参与排序，不能把候选钉死或一票否决对手。
const DIAGNOSTICITY_LEVELS = {
  exclusive: '排他/唯一', diagnostic: '特征/诊断性', frequency: '频率/常见', presence: '存在/相容',
}
// 证据本身的分辨率；不能拿全国级线索直接锁州/城市。
const PRECISION_LEVELS = { context: '背景', country: '国家', region: '州/省', locality: '城市/地点' }
const PRECISION_RANK = { context: 0, country: 1, region: 2, locality: 3 }

function text(value) {
  return String(value ?? '').trim()
}

function requireText(value, label) {
  const out = text(value)
  if (!out) throw new LedgerError(`缺少 ${label}`)
  return out
}

function asList(value) {
  if (value == null) return []
  const items = Array.isArray(value) ? value : String(value).split(/[,，;；\n]+/)
  const seen = new Set()
  const out = []
  for (const item of items) {
    const v = text(item)
    if (!v) continue
    const key = v.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
  }
  return out
}

function normalizeReliability(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return ''
  const map = {
    '高': '高', high: '高',
    '中': '中', medium: '中',
    '低': '低', low: '低',
  }
  if (!map[raw]) throw new LedgerError('reliability 只接受 高 / 中 / 低（或 high / medium / low）')
  return map[raw]
}

function normalizeKind(value) {
  const raw = text(value).toLowerCase()
  const aliases = {
    fact: 'fact', '事实': 'fact', '观察': 'fact',
    document: 'document', '原文': 'document', '文档': 'document',
    inference: 'inference', '推断': 'inference',
    snippet: 'snippet', '摘要': 'snippet',
    impression: 'impression', '印象': 'impression', '猜测': 'impression',
    absence: 'absence', '无结果': 'absence',
  }
  if (!aliases[raw]) {
    throw new LedgerError('kind 只接受 fact / document / inference / snippet / impression / absence（事实观察/原文核对/推断/仅看摘要/印象猜测/查无结果）')
  }
  return aliases[raw]
}

function normalizeCoverage(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return 'unknown'
  const aliases = {
    rich: 'rich', '丰富': 'rich', dense: 'rich',
    normal: 'normal', '一般': 'normal', medium: 'normal',
    sparse: 'sparse', '稀疏': 'sparse',
    rare: 'rare', '极稀疏': 'rare', '非常稀疏': 'rare', very_sparse: 'rare',
    unknown: 'unknown', '未知': 'unknown', '未评估': 'unknown',
  }
  if (!aliases[raw]) {
    throw new LedgerError('coverage 只接受 rich / normal / sparse / rare / unknown（丰富/一般/稀疏/极稀疏/未知）')
  }
  return aliases[raw]
}

function normalizeDiagnosticity(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return ''
  const aliases = {
    exclusive: 'exclusive', '排他': 'exclusive', '唯一': 'exclusive', '仅此': 'exclusive', only: 'exclusive',
    diagnostic: 'diagnostic', '特征': 'diagnostic', '诊断': 'diagnostic', '决定性': 'diagnostic',
    frequency: 'frequency', '频率': 'frequency', '常见': 'frequency', '概率': 'frequency', common: 'frequency',
    presence: 'presence', '存在': 'presence', '相容': 'presence', compatible: 'presence',
  }
  if (!aliases[raw]) {
    throw new LedgerError('diagnosticity 只接受 exclusive / diagnostic / frequency / presence（排他唯一/特征诊断/频率常见/存在相容）')
  }
  return aliases[raw]
}

function normalizePrecision(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return ''
  const aliases = {
    country: 'country', '国家': 'country', '国别': 'country', '国家级': 'country',
    region: 'region', '州': 'region', '省': 'region', '州省': 'region', '地区': 'region', '省级': 'region',
    locality: 'locality', '城市': 'locality', '地点': 'locality', '地方': 'locality', '街口': 'locality', '本地': 'locality',
    context: 'context', '背景': 'context', '环境': 'context', '气候': 'context', '语言': 'context',
  }
  if (!aliases[raw]) {
    throw new LedgerError('precision 只接受 country / region / locality / context（国家/州省/城市地点/背景）')
  }
  return aliases[raw]
}

function hypothesisRank(h) {
  const raw = text(h?.level).toLowerCase()
  if (/(微观|城市|地点|街口|道路|街道|locality|city|street)/.test(raw)) return 3
  if (/(中观|省|州|地区|郡|半岛|region|state|province)/.test(raw)) return 2
  if (/(宏观|国家|国别|洲|country|continent)/.test(raw)) return 1
  return 0
}

function scopeLabel(rank) {
  return rank === 1 ? '国家级' : rank === 2 ? '州/省级' : rank === 3 ? '城市/地点级' : '未分层级'
}

function isDecisiveHardEvidence(e) {
  return EVIDENCE_KINDS[e.kind]?.grade === '硬'
    && ['exclusive', 'diagnostic'].includes(e.diagnosticity)
    && (PRECISION_RANK[e.precision] ?? 0) > 0
}

function assertKindEvidence(kind, evidence) {
  if (kind === 'fact' && !text(evidence.observation)) {
    throw new LedgerError('kind=fact（事实观察）必须写 observation：具体看到/读到什么，不能只写结论')
  }
  if (kind === 'document' && !text(evidence.source)) {
    throw new LedgerError('kind=document（原文核对）必须写 source：读过的知识库文章标题/slug 或原文 URL')
  }
}

function assertEvidenceClassification(e) {
  if (EVIDENCE_KINDS[e.kind]?.grade !== '硬') return
  const directed = (e.supports ?? []).length || (e.rejects ?? []).length
  if (!directed) return
  if (!e.diagnosticity) {
    throw new LedgerError(`硬证据 ${e.id} 必须写 diagnosticity：exclusive/diagnostic/frequency/presence（排他/特征/常见/相容）；常见或相容不能一票否决对手`)
  }
  if (!e.precision) {
    throw new LedgerError(`硬证据 ${e.id} 必须写 precision：country/region/locality/context（国家/州省/城市地点/背景）`)
  }
  if (e.precision === 'context') {
    throw new LedgerError(`背景线索（precision=context）不能挂 supports/rejects；${e.id} 请写进 observation/context 作背景，不作直接票数`)
  }
  if ((e.rejects ?? []).length && ['frequency', 'presence'].includes(e.diagnosticity)) {
    throw new LedgerError(`${e.id} 只是${DIAGNOSTICITY_LEVELS[e.diagnosticity]}证据，不能用来 rejects 候选；请改为支持它指向的候选，或把“不符”交给真正有排他/诊断力的证据`)
  }
}

function evidenceCounts(c, hypothesisId, direction = 'supports') {
  const counts = { hard: 0, decisive: 0, medium: 0, soft: 0, ungraded: 0 }
  for (const e of c.evidence ?? []) {
    if (!(e[direction] ?? []).includes(hypothesisId)) continue
    const grade = EVIDENCE_KINDS[e.kind]?.grade
    if (grade === '硬') {
      counts.hard++
      if (isDecisiveHardEvidence(e)) counts.decisive++
    }
    else if (grade === '中') counts.medium++
    else if (grade === '软' || grade === '参考') counts.soft++
    else counts.ungraded++
  }
  return counts
}

function formatCounts(n) {
  return `硬${n.hard}（可锁定${n.decisive}） 中${n.medium} 软${n.soft}${n.ungraded ? ` 未分级${n.ungraded}` : ''}`
}

/**
 * 不判断证据真假，只审计“证据结构和排序是否违反规则”。
 * allowWeak=true 表示这是可以明确披露的“证据不足”类问题，允许 acknowledgeWeak 低置信封案；
 * allowWeak=false 表示必须先修正的分类/逻辑矛盾（如把摘要当支持、并列两个首选），不能靠声明低置信跳过。
 */
export function auditLedgerDetailed(c) {
  if (!c) return []
  const findings = []
  const add = (allowWeak, message) => findings.push({ allowWeak, message })
  for (const e of c.evidence ?? []) {
    if (!EVIDENCE_KINDS[e.kind]) {
      add(false, `${e.id} 没有证据类别 kind（事实/原文/推断/摘要/印象/无结果），不计入硬证据；请用 update_evidence 补全。`)
    } else if (!e.reliability) {
      add(false, `${e.id} 未标可靠度 reliability（高/中/低）。`)
    }
    if (e.kind === 'snippet' && ((e.supports ?? []).length || (e.rejects ?? []).length)) {
      add(false, `${e.id} 只是摘要/搜索片段，未读原文，不能当国别证据；先读原文并更新为 document/事实。`)
    } else if (e.kind === 'impression' && ((e.supports ?? []).length || (e.rejects ?? []).length)) {
      add(false, `${e.id} 是印象/猜测，不是事实支持；请去掉 supports/rejects，只保留为线索。`)
    } else if (e.kind === 'absence' && (e.supports ?? []).length) {
      add(false, `${e.id} 是查无结果，只能作参考，不能证明“不在这里”或拿来支持某候选。`)
    }
    const directed = (e.supports ?? []).length || (e.rejects ?? []).length
    if (EVIDENCE_KINDS[e.kind]?.grade === '硬' && directed) {
      if (!e.diagnosticity) add(false, `硬证据 ${e.id} 未标 diagnosticity（排他/特征/常见/相容）；旧账请 update_evidence 补齐。`)
      if (!e.precision) add(false, `硬证据 ${e.id} 未标 precision（国家/州省/城市地点/背景）；旧账请 update_evidence 补齐。`)
      else if (e.precision === 'context') add(false, `${e.id} 是背景线索（precision=context），不能挂 supports/rejects；请移出票数。`)
      if ((e.rejects ?? []).length && ['frequency', 'presence'].includes(e.diagnosticity)) {
        add(false, `${e.id} 只是${DIAGNOSTICITY_LEVELS[e.diagnosticity]}证据，不能拿来反对候选；频率不能一票否决低先验地区。`)
      }
    }
  }
  const supported = (c.hypotheses ?? []).filter(h => h.status === 'supported')
  if (!supported.length) {
    if ((c.hypotheses ?? []).length) add(false, '尚无 status=supported 的收束候选；请把最可能候选设为 supported，其余明确 uncertain/rejected。')
  }
  if (supported.length > 1) {
    add(false, `同时有 ${supported.length} 个 supported 候选（${supported.map(h => `[${h.id}]${h.label}`).join('、')}）；应保留一个最可能候选，其余降为 uncertain/备选。`)
  }
  for (const h of c.hypotheses ?? []) {
    const active = h.status === 'supported' || h.status === 'uncertain'
    if (!active) continue
    const sup = evidenceCounts(c, h.id, 'supports')
    const rej = evidenceCounts(c, h.id, 'rejects')
    if (h.status === 'supported') {
      const rank = hypothesisRank(h)
      const decisiveSupports = c.evidence.filter(e => (e.supports ?? []).includes(h.id) && isDecisiveHardEvidence(e))
      if (!sup.hard) add(true, `候选 [${h.id}] ${h.label} 没有硬证据支持（支持项：${formatCounts(sup)}）。不能靠推断/摘要/印象把它排第一；先找能区分的硬字符（货币符号、价格/电话位数、可读机构/品牌、车牌、道路编号、街景车），找不到只能明示低置信。`)
      else if (!sup.decisive) {
        add(true, `候选 [${h.id}] ${h.label} 只有概率/相容类硬证据（支持项：${formatCounts(sup)}），没有“排他/特征 + 非背景精度”的可锁定证据；常见≠只此一家，不能把概率表述当排他条件，结论只能写低置信首选或候选清单。`)
      }
      if (rank > 0 && sup.decisive) {
        const fine = decisiveSupports.filter(e => (PRECISION_RANK[e.precision] ?? 0) >= rank)
        if (!fine.length) {
          const top = Math.max(...decisiveSupports.map(e => PRECISION_RANK[e.precision] ?? 0))
          add(true, `候选 [${h.id}] ${h.label} 标为${scopeLabel(rank)}（level=${h.level}），但可锁定证据最高只到${PRECISION_LEVELS[Object.keys(PRECISION_RANK).find(k => PRECISION_RANK[k] === top)]}级；不能用国家级线索锁州/城市，最高只能说清到它实际能支撑的层级。`)
        }
      }
      const unrechecked = decisiveSupports.filter(e => e.kind === 'fact' && e.rechecked !== true)
      if (unrechecked.length) {
        add(true, `首选 [${h.id}] ${h.label} 的关键事实观察 ${unrechecked.map(e => e.id).join('、')} 未标 rechecked=true：先把最关键的细像素判读（如横担/支撑杆、文字、车型）再做一次反证复核，再用于锁定。`)
      }
      if (rej.hard) add(false, `候选 [${h.id}] ${h.label} 已有硬证据反对（反对项：${formatCounts(rej)}），却仍标 supported；必须先解释、改分级或降权。`)
      const cov = h.coverage || 'unknown'
      if (cov === 'sparse' || cov === 'rare') {
        add(true, `覆盖先验：首选 [${h.id}] ${h.label} 覆盖${COVERAGE_LEVELS[cov]}；随机街景下先验低。${sup.hard ? '已有硬证据，仍要确认它真能区分该国而非泛区域共性，并在结论里说明这一低先验。' : '没有硬证据就不能把它当高置信首选，应让覆盖更广且有硬证据的候选优先。'}`)
      }
      if (cov === 'unknown') {
        add(true, `首选候选 [${h.id}] ${h.label} 尚未评估覆盖先验 coverage；请按知识库/已知覆盖标 rich/normal/sparse/rare；确实不知道才留 unknown 并作为低置信缺口披露。`)
      }
    } else if (h.status === 'uncertain') {
      const total = sup.hard + sup.medium + sup.soft + sup.ungraded + rej.hard + rej.medium + rej.soft + rej.ungraded
      if (!total) add(false, `候选 [${h.id}] ${h.label} 处于 uncertain，却没有任何支持或反对证据；不能只空挂一个备选以示谨慎，请给至少一条支持/反证，或说明它为何被排除后改为 rejected。`)
    }
  }
  return findings
}

export function auditLedger(c) {
  return auditLedgerDetailed(c).map(f => f.message)
}

function activeCase(state) {
  const found = state.cases.find(c => c.id === state.activeCaseId)
  if (!found) throw new LedgerError('还没有打开的推断案；先调用 tuxun_ledger action="open" title="..." 开案')
  return found
}

function nextCounter(c, key) {
  c.counters ??= { h: 0, e: 0 }
  c.counters[key] = (c.counters[key] ?? 0) + 1
  return c.counters[key]
}

function resolveHypothesis(c, label) {
  const raw = requireText(label, '假设标签/编号')
  const found = c.hypotheses.find(h => h.id.toLowerCase() === raw.toLowerCase() || h.label.toLowerCase() === raw.toLowerCase())
  if (found) return { hypothesis: found, created: false }
  const h = {
    id: `h${nextCounter(c, 'h')}`,
    label: raw,
    level: '未分层',
    status: '候选',
    coverage: 'unknown',
    note: '',
    createdAt: nowIso(),
  }
  c.hypotheses.push(h)
  return { hypothesis: h, created: true }
}

export async function getLedger() {
  const state = await readState(FILE, INITIAL)
  return {
    cases: state.cases,
    active: state.cases.find(c => c.id === state.activeCaseId) ?? null,
  }
}

export async function openCase({ title } = {}) {
  const name = requireText(title, 'title（本次图片/推断案的名称）')
  return withState(FILE, INITIAL, state => {
    const now = nowIso()
    for (const c of state.cases) {
      if (c.status === 'open' && c.id === state.activeCaseId) {
        c.status = 'archived'
        c.updatedAt = now
      }
    }
    const c = {
      id: `case-${state.cases.length + 1}`,
      title: name,
      status: 'open',
      createdAt: now,
      updatedAt: now,
      counters: { h: 0, e: 0 },
      hypotheses: [],
      evidence: [],
      nextChecks: [],
    }
    state.cases.push(c)
    state.activeCaseId = c.id
    return c
  })
}

export async function closeCase({ summary = '', acknowledgeWeak = false } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const findings = auditLedgerDetailed(c)
    const warnings = findings.map(f => f.message)
    const blocking = findings.filter(f => !f.allowWeak).map(f => f.message)
    if (blocking.length || (warnings.length && !acknowledgeWeak)) {
      return { closed: false, warnings, blocking, weakOnly: warnings.length > 0 && blocking.length === 0, case: c }
    }
    c.status = 'closed'
    c.summary = text(summary)
    c.updatedAt = nowIso()
    state.activeCaseId = null
    return { closed: true, warnings, case: c }
  })
}

export async function addHypothesis({ label, level, note, coverage } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const raw = requireText(label, 'label（候选名称）')
    const existing = c.hypotheses.find(h => h.label.toLowerCase() === raw.toLowerCase())
    if (existing) {
      if (coverage !== undefined) {
        existing.coverage = normalizeCoverage(coverage)
        c.updatedAt = nowIso()
      }
      return { case: c, hypothesis: existing, existed: true }
    }
    const h = {
      id: `h${nextCounter(c, 'h')}`,
      label: raw,
      level: text(level) || '未分层',
      status: '候选',
      coverage: normalizeCoverage(coverage),
      note: text(note),
      createdAt: nowIso(),
    }
    c.hypotheses.push(h)
    c.updatedAt = nowIso()
    return { case: c, hypothesis: h, existed: false }
  })
}

function addEvidenceInState(state, input) {
  const c = activeCase(state)
  const claim = requireText(input.claim, 'claim（这条证据本身打算证明/排除什么）')
  const reliability = normalizeReliability(input.reliability)
  const kind = normalizeKind(requireText(input.kind, 'kind（证据类别：fact/document/inference/snippet/impression/absence）'))
  assertKindEvidence(kind, input)
  const supports = []
  const rejects = []
  const created = []
  for (const label of asList(input.supports)) {
    const r = resolveHypothesis(c, label)
    if (r.created) created.push(r.hypothesis)
    supports.push(r.hypothesis.id)
  }
  for (const label of asList(input.rejects)) {
    const r = resolveHypothesis(c, label)
    if (r.created) created.push(r.hypothesis)
    rejects.push(r.hypothesis.id)
  }
  const overlap = supports.filter(id => rejects.includes(id))
  if (overlap.length) {
    const labels = [...new Set(overlap)].map(id => c.hypotheses.find(h => h.id === id)?.label ?? id)
    throw new LedgerError(`同一证据不能同时支持与反对同一候选：${labels.join('、')}`)
  }
  const now = nowIso()
  const ev = {
    id: `e${nextCounter(c, 'e')}`,
    claim,
    kind,
    observation: text(input.observation),
    scale: text(input.scale),
    scope: text(input.scope),
    context: text(input.context),
    reliability,
    supports: [...new Set(supports)],
    rejects: [...new Set(rejects)],
    source: text(input.source),
    diagnosticity: normalizeDiagnosticity(input.diagnosticity),
    precision: normalizePrecision(input.precision),
    rechecked: input.rechecked === true,
    createdAt: now,
    updatedAt: now,
  }
  assertEvidenceClassification(ev)
  c.evidence.push(ev)
  c.updatedAt = now
  return { case: c, evidence: ev, createdHypotheses: [...new Map(created.map(h => [h.id, h])).values()] }
}

export async function addEvidence(input = {}) {
  return withState(FILE, INITIAL, state => addEvidenceInState(state, input))
}

export async function updateEvidence({ id, ...patch } = {}) {
  const eid = requireText(id, 'id（要修改的证据编号，如 e1）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const ev = c.evidence.find(e => e.id.toLowerCase() === eid.toLowerCase())
    if (!ev) throw new LedgerError(`没有证据 ${eid}`)
    if (patch.claim !== undefined) ev.claim = requireText(patch.claim, 'claim')
    for (const key of ['observation', 'scale', 'scope', 'context', 'source']) {
      if (patch[key] !== undefined) ev[key] = text(patch[key])
    }
    if (patch.kind !== undefined) ev.kind = normalizeKind(requireText(patch.kind, 'kind'))
    if (patch.reliability !== undefined) ev.reliability = normalizeReliability(patch.reliability)
    if (patch.diagnosticity !== undefined) ev.diagnosticity = normalizeDiagnosticity(patch.diagnosticity)
    if (patch.precision !== undefined) ev.precision = normalizePrecision(patch.precision)
    if (patch.rechecked !== undefined) ev.rechecked = patch.rechecked === true
    const added = []
    if (patch.supports !== undefined) {
      const ids = []
      for (const label of asList(patch.supports)) {
        const r = resolveHypothesis(c, label)
        if (r.created) added.push(r.hypothesis)
        ids.push(r.hypothesis.id)
      }
      ev.supports = [...new Set(ids)]
    }
    if (patch.rejects !== undefined) {
      const ids = []
      for (const label of asList(patch.rejects)) {
        const r = resolveHypothesis(c, label)
        if (r.created) added.push(r.hypothesis)
        ids.push(r.hypothesis.id)
      }
      ev.rejects = [...new Set(ids)]
    }
    const overlap = ev.supports.filter(hid => ev.rejects.includes(hid))
    if (overlap.length) throw new LedgerError('修改后同一证据会同时支持与反对同一候选，请修正 supports / rejects')
    assertKindEvidence(ev.kind, ev)
    assertEvidenceClassification(ev)
    ev.updatedAt = nowIso()
    c.updatedAt = ev.updatedAt
    return { case: c, evidence: ev, createdHypotheses: [...new Map(added.map(h => [h.id, h])).values()] }
  })
}

export async function updateHypothesis({ label, status, level, note, coverage } = {}) {
  const target = requireText(label, 'label（候选名称或编号 h1）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const h = c.hypotheses.find(x => x.id.toLowerCase() === target.toLowerCase() || x.label.toLowerCase() === target.toLowerCase())
    if (!h) throw new LedgerError(`没有候选 ${target}`)
    if (status !== undefined) h.status = requireText(status, 'status')
    if (level !== undefined) h.level = text(level) || '未分层'
    if (note !== undefined) h.note = text(note)
    if (coverage !== undefined) h.coverage = normalizeCoverage(coverage)
    c.updatedAt = nowIso()
    return { case: c, hypothesis: h }
  })
}

export async function addNextCheck({ text: content } = {}) {
  const value = requireText(content, 'text（下一步要确认的线索）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    c.nextChecks ??= []
    const check = { id: `n${nextCounter(c, 'n')}`, text: value, done: false, createdAt: nowIso() }
    c.nextChecks.push(check)
    c.updatedAt = nowIso()
    return { case: c, check }
  })
}

export function formatLedger(c) {
  if (!c) return '图寻证据账本：还没有打开推断案。先调用 tuxun_ledger action="open" title="图片/线索简述"。'
  const lines = [`图寻证据账本｜${c.title}（${c.id}，${c.status}）`]
  const hypById = new Map(c.hypotheses.map(h => [h.id, h]))
  if (!c.hypotheses.length) lines.push('候选：暂无。先用 add_hypothesis 建立分层候选。')
  else {
    lines.push(`候选（${c.hypotheses.length}）：`)
    for (const h of c.hypotheses) {
      const supports = evidenceCounts(c, h.id, 'supports')
      const rejects = evidenceCounts(c, h.id, 'rejects')
      const rank = hypothesisRank(h)
      lines.push(`- [${h.id}] ${h.label}（${h.level || '未分层'}${rank ? `·${scopeLabel(rank)}` : ''}）｜${h.status}｜支持 ${formatCounts(supports)} / 反对 ${formatCounts(rejects)}｜覆盖先验 ${COVERAGE_LEVELS[h.coverage || 'unknown']}${h.note ? `｜${h.note}` : ''}`)
    }
  }
  if (!c.evidence.length) lines.push('证据：暂无。先把观察独立记账，再下判断。')
  else {
    lines.push(`证据（${c.evidence.length}）：`)
    for (const e of c.evidence) {
      const sup = e.supports.map(id => hypById.get(id)?.label ?? id)
      const rej = e.rejects.map(id => hypById.get(id)?.label ?? id)
      const kind = EVIDENCE_KINDS[e.kind]
      lines.push(`- [${e.id}]（${kind ? `${kind.label}·${kind.grade}证据` : '未分级'}）${e.claim}`)
      const meta = [
        e.reliability ? `可靠度 ${e.reliability}` : '', e.scale || '', e.scope ? `适用范围：${e.scope}` : '',
        e.diagnosticity ? `诊断性 ${DIAGNOSTICITY_LEVELS[e.diagnosticity]}` : '',
        e.precision ? `精度 ${PRECISION_LEVELS[e.precision]}` : '',
        e.kind === 'fact' ? (e.rechecked ? '关键观察已复核' : '关键观察未标复核') : '',
      ].filter(Boolean)
      if (meta.length) lines.push(`    ${meta.join('｜')}`)
      if (e.observation) lines.push(`    观察：${e.observation}`)
      if (e.context) lines.push(`    条件/例外：${e.context}`)
      lines.push(`    支持：${sup.join('、') || '—'}；反对：${rej.join('、') || '—'}${e.source ? `；来源：${e.source}` : ''}`)
    }
  }
  if (c.nextChecks?.length) {
    lines.push(`待确认（${c.nextChecks.length}）：`)
    for (const n of c.nextChecks) lines.push(`- ${n.done ? '✓' : '○'} ${n.text}`)
  }
  const warnings = auditLedger(c)
  if (warnings.length) {
    lines.push(`证据硬度审计（${warnings.length} 项提醒）：`)
    for (const w of warnings) lines.push(`- ⚠ ${w}`)
  } else if (c.evidence.length) lines.push('证据硬度审计：通过（没有未分级/软证据充硬/覆盖先验冲突提醒）。')
  if (c.summary) lines.push(`结论摘要：${c.summary}`)
  return lines.join('\n')
}
