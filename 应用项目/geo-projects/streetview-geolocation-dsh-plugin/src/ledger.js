/**
 * 图寻证据账本：把“看到了什么、支持/反对哪些候选、哪里还不知道”落在本地，
 * 而不是只留在对话上下文里。只记录结构化证据，不自动算概率、不替模型选答案。
 */
import { nowIso, readState, withState } from './storage.js'

const FILE = 'ledger.json'
const INITIAL = { version: 1, activeCaseId: null, activeBySession: {}, cases: [] }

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
// 直接观察的“可读性”：猜读/仅凭轮廓不能当排他硬证据；部分可读只能作线索，不能单独锁案。
const LEGIBILITY_LEVELS = { clear: '清晰可逐字读', partial: '部分/模糊', guess: '猜读/凭轮廓' }
// 证据本身的分辨率；不能拿全国级线索直接锁州/城市。
const PRECISION_LEVELS = { context: '背景', country: '国家', region: '州/省', locality: '城市/地点' }
const PRECISION_RANK = { context: 0, country: 1, region: 2, locality: 3 }
// 反证检验的实际结果；只有经历检验仍成立的首选才不是停留在锚定假设。
const COUNTER_CHECK_RESULTS = {
  survived: { label: '经受住反证检验', pass: true },
  refuted: { label: '反证成立/首选被推翻', pass: false },
  inconclusive: { label: '无区分力/尚无结论', pass: false },
}
const VERIFICATION_KINDS = { roads: '路网', satellite: '卫星/航拍', terrain: '地形', streetview: '街景' }
const VERIFICATION_RESULTS = { supports: '基本吻合/支持', contradicts: '明显矛盾/应怀疑找错', inconclusive: '无覆盖/无法判断' }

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

function normalizeLegibility(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return ''
  const aliases = {
    clear: 'clear', '清晰': 'clear', '可读': 'clear', '逐字可读': 'clear', readable: 'clear',
    partial: 'partial', '部分': 'partial', '模糊': 'partial', '部分可读': 'partial', blurry: 'partial',
    guess: 'guess', '猜读': 'guess', '凭轮廓': 'guess', '推测': 'guess', '仅轮廓': 'guess', unreadable: 'guess',
  }
  if (!aliases[raw]) {
    throw new LedgerError('legibility 只接受 clear / partial / guess（清晰可逐字读/部分模糊/猜读凭轮廓）')
  }
  return aliases[raw]
}

function normalizeCounterCheckResult(value) {
  const raw = text(value).toLowerCase()
  const aliases = {
    survived: 'survived', pass: 'survived', passed: 'survived', '成立': 'survived', '经受住': 'survived', '通过': 'survived',
    refuted: 'refuted', refute: 'refuted', failed: 'refuted', '被推翻': 'refuted', '推翻': 'refuted', '削弱': 'refuted',
    inconclusive: 'inconclusive', unclear: 'inconclusive', '无结论': 'inconclusive', '无区分力': 'inconclusive', '不确定': 'inconclusive',
  }
  if (!aliases[raw]) {
    throw new LedgerError('result 只接受 survived / refuted / inconclusive（经受住反证/首选被推翻/尚无区分力）')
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
    && (e.kind !== 'fact' || e.legibility === 'clear')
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
  if (e.kind === 'fact') {
    if (!e.legibility) {
      throw new LedgerError(`事实观察 ${e.id} 必须写 legibility：clear/partial/guess（清晰可逐字读/部分模糊/猜读凭轮廓）；只有 clear 才可锁案`)
    }
    if (e.legibility === 'guess') {
      throw new LedgerError(`${e.id} 的 legibility=guess（猜读/仅凭轮廓）不能当事实证据挂 supports/rejects；请改为 kind=impression 或只把可逐字确认的字符写进事实观察`)
    }
    if (e.legibility === 'partial' && e.diagnosticity === 'exclusive') {
      throw new LedgerError(`${e.id} 只有部分可读（legibility=partial），不能标 exclusive 排他；改为 diagnostic/frequency/presence，或先复核到 clear`)
    }
  }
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
      if (e.kind === 'fact') {
        if (!e.legibility) add(false, `事实观察 ${e.id} 未标 legibility（清晰可逐字读/部分模糊/猜读凭轮廓）；旧账请 update_evidence 补 clear/partial/guess。`)
        else if (e.legibility === 'guess') add(false, `${e.id} 只是猜读/凭轮廓（legibility=guess），不能挂 supports/rejects 当事实；改为 impression 或只保留确定读到的字符。`)
        else if (e.legibility === 'partial' && e.diagnosticity === 'exclusive') add(false, `${e.id} 仅部分可读却标 exclusive 排他；降为 diagnostic/frequency/presence，或先复核到逐字清晰。`)
      }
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
      const unclearDeceive = c.evidence.filter(e => (e.supports ?? []).includes(h.id) && e.kind === 'fact'
        && ['exclusive', 'diagnostic'].includes(e.diagnosticity) && (PRECISION_RANK[e.precision] ?? 0) > 0
        && e.legibility !== 'clear' && !(e.legibility === 'guess'))
      if (!sup.hard) add(true, `候选 [${h.id}] ${h.label} 没有硬证据支持（支持项：${formatCounts(sup)}）。不能靠推断/摘要/印象把它排第一；先找能区分的硬字符（货币符号、价格/电话位数、可读机构/品牌、车牌、道路编号、街景车），找不到只能明示低置信。`)
      else if (!sup.decisive) {
        if (unclearDeceive.length) {
          add(true, `候选 [${h.id}] ${h.label} 的可锁定事实 ${unclearDeceive.map(e => e.id).join('、')} 可读性为${unclearDeceive.map(e => LEGIBILITY_LEVELS[e.legibility] ?? '未标').join('、')}，只能当线索，不能单独锁定或否决；请说明它只支持到哪、还缺什么硬证据，结论至多低置信首选/候选清单。`)
        } else {
          add(true, `候选 [${h.id}] ${h.label} 只有概率/相容类硬证据（支持项：${formatCounts(sup)}），没有“排他/特征 + 非背景精度”的可锁定证据；常见≠只此一家，不能把概率表述当排他条件，结论只能写低置信首选或候选清单。`)
        }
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
      if (!(c.measurements ?? []).length) {
        add(true, `首选 [${h.id}] ${h.label} 的案件没有任何定量计量锚点（尺度、像素比、透视、朝向或山脊剖面）。只用语义先验、反查或几条地理印象时，不能把结论说成高把握；请先找已知尺寸目标做计量并调用 add_measurement，或明确低置信。`)
      }
      const checks = (c.counterChecks ?? []).filter(n => n.hypothesisId === h.id)
      const failedChecks = checks.filter(n => n.result === 'refuted')
      if (failedChecks.length) {
        add(false, `候选 [${h.id}] ${h.label} 的反证检验 ${failedChecks.map(n => n.id).join('、')} 结果为“首选被推翻/削弱”，却仍标 supported；先重评候选、状态与证据，再封案。`)
      }
      if (!checks.some(n => n.result === 'survived')) {
        add(true, `首选 [${h.id}] ${h.label} 没有一项结果为 survived 的针对性反证检验。请用 add_counter_check 写明“若答案是另一候选，画面/数据哪一处会不同”，实际查证并记录结果；否则只能按低置信候选披露。`)
      }
      const verifications = (c.verifications ?? []).filter(v => v.hypothesisId === h.id)
      const contradicted = verifications.filter(v => v.result === 'contradicts')
      if (contradicted.length) {
        add(false, `最终地物核验 ${contradicted.map(v => `${v.id}(${VERIFICATION_KINDS[v.kind]})`).join('、')} 与首选 [${h.id}] ${h.label} 明显矛盾；这通常意味着地方找错了，必须降权/改候选或解释矛盾后再封案。`)
      }
      if (!verifications.some(v => v.kind === 'roads' && (v.result === 'supports' || v.result === 'contradicts'))) {
        add(true, `首选 [${h.id}] ${h.label} 尚缺路网最终核验：请用 tuxun_roads 对照道路走向/岔口拓扑是否吻合，再用 tuxun_ledger add_verification kind=roads 记录预测、实际与判定。`)
      }
      if (!verifications.some(v => v.kind === 'satellite' && (v.result === 'supports' || v.result === 'contradicts'))) {
        add(true, `首选 [${h.id}] ${h.label} 尚缺卫星最终核验：请用 tuxun_satellite 对照山体大致走向、水体位置、建筑与道路格局是否对应，再用 tuxun_ledger add_verification kind=satellite 记录；工具查询成功不等于地物吻合。`)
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

function sessionKey(sessionId) {
  const key = String(sessionId ?? '').trim()
  return key || null
}

function activeCaseIdFor(state, sessionId) {
  const key = sessionKey(sessionId)
  if (key) return state.activeBySession?.[key] ?? null
  // 不带会话 ID 的调用（旧脚本/自检）沿用 legacy 指针
  return state.activeCaseId ?? null
}

function activeCase(state, sessionId) {
  const key = sessionKey(sessionId)
  const id = activeCaseIdFor(state, sessionId)
  const found = (state.cases ?? []).find(c =>
    c.id === id && (key === null || c.sessionId === key))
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

export async function getLedger({ sessionId } = {}) {
  const state = await readState(FILE, INITIAL)
  const key = sessionKey(sessionId)
  const cases = key
    ? (state.cases ?? []).filter(c => c.sessionId === key)
    : (state.cases ?? [])
  return {
    cases,
    active: cases.find(c => c.id === activeCaseIdFor(state, sessionId)) ?? null,
  }
}

export async function openCase({ title, sessionId } = {}) {
  const name = requireText(title, 'title（本次图片/推断案的名称）')
  const key = sessionKey(sessionId)
  return withState(FILE, INITIAL, state => {
    const now = nowIso()
    state.activeBySession ??= {}
    state.cases ??= []
    const currentActive = activeCaseIdFor(state, sessionId)
    for (const c of state.cases) {
      if (c.status === 'open' && c.id === currentActive && (key === null || c.sessionId === key)) {
        c.status = 'archived'
        c.updatedAt = now
      }
    }
    const c = {
      id: `case-${state.cases.length + 1}`,
      title: name,
      status: 'open',
      sessionId: key,
      createdAt: now,
      updatedAt: now,
      counters: { h: 0, e: 0 },
      hypotheses: [],
      evidence: [],
      nextChecks: [],
      measurements: [],
      counterChecks: [],
      verifications: [],
    }
    state.cases.push(c)
    if (key) state.activeBySession[key] = c.id
    else state.activeCaseId = c.id
    return c
  })
}

export async function closeCase({ summary = '', acknowledgeWeak = false, sessionId } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    const findings = auditLedgerDetailed(c)
    const warnings = findings.map(f => f.message)
    const blocking = findings.filter(f => !f.allowWeak).map(f => f.message)
    if (blocking.length || (warnings.length && !acknowledgeWeak)) {
      return { closed: false, warnings, blocking, weakOnly: warnings.length > 0 && blocking.length === 0, case: c }
    }
    c.status = 'closed'
    c.summary = text(summary)
    c.updatedAt = nowIso()
    const key = sessionKey(sessionId)
    if (key) delete state.activeBySession?.[key]
    else state.activeCaseId = null
    return { closed: true, warnings, case: c }
  })
}

/**
 * 候选的可选地图字段：只有证据/工具真的给出坐标时才写，不能为了在地图上好看而编坐标。
 * confidence 是模型自评把握（0–100），不是统计概率。
 */
function normalizeMapFields(input, existing) {
  const out = {}
  if (input.lat !== undefined || input.lon !== undefined) {
    if (input.lat === null && input.lon === null) {
      out.lat = null
      out.lon = null
    } else {
      const lat = Number(input.lat)
      const lon = Number(input.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        throw new LedgerError('lat / lon 必须同时给出且为有效 WGS-84 坐标（纬度 -90..90，经度 -180..180）；不知道坐标就留空，不能编造')
      }
      out.lat = Math.round(lat * 100000) / 100000
      out.lon = Math.round(lon * 100000) / 100000
    }
  }
  if (input.confidence !== undefined) {
    if (input.confidence === null || input.confidence === '') out.confidence = null
    else {
      const n = Number(input.confidence)
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new LedgerError('confidence 必须是 0–100 的数字（候选把握度，不是统计概率）')
      out.confidence = Math.round(n)
    }
  }
  return out
}

export async function addHypothesis({ label, level, note, coverage, lat, lon, confidence, sessionId } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    const raw = requireText(label, 'label（候选名称）')
    const existing = c.hypotheses.find(h => h.label.toLowerCase() === raw.toLowerCase())
    const mapFields = normalizeMapFields({ lat, lon, confidence })
    if (existing) {
      if (coverage !== undefined) {
        existing.coverage = normalizeCoverage(coverage)
        c.updatedAt = nowIso()
      }
      if (Object.keys(mapFields).length) {
        Object.assign(existing, mapFields)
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
      ...mapFields,
      createdAt: nowIso(),
    }
    c.hypotheses.push(h)
    c.updatedAt = nowIso()
    return { case: c, hypothesis: h, existed: false }
  })
}

function addEvidenceInState(state, input) {
  const c = activeCase(state, input.sessionId)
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
    legibility: normalizeLegibility(input.legibility),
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

export async function updateEvidence({ id, sessionId, ...patch } = {}) {
  const eid = requireText(id, 'id（要修改的证据编号，如 e1）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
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
    if (patch.legibility !== undefined) ev.legibility = normalizeLegibility(patch.legibility)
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

export async function updateHypothesis({ label, status, level, note, coverage, lat, lon, confidence, sessionId } = {}) {
  const target = requireText(label, 'label（候选名称或编号 h1）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    const h = c.hypotheses.find(x => x.id.toLowerCase() === target.toLowerCase() || x.label.toLowerCase() === target.toLowerCase())
    if (!h) throw new LedgerError(`没有候选 ${target}`)
    if (status !== undefined) h.status = requireText(status, 'status')
    if (level !== undefined) h.level = text(level) || '未分层'
    if (note !== undefined) h.note = text(note)
    if (coverage !== undefined) h.coverage = normalizeCoverage(coverage)
    Object.assign(h, normalizeMapFields({ lat, lon, confidence }, h))
    c.updatedAt = nowIso()
    return { case: c, hypothesis: h }
  })
}

/** 地图工作台拖拽候选点：按案件 id 定位，只改坐标，不依赖该案件此刻是否 active。 */
export async function moveHypothesis({ caseId, hypothesisId, lat, lon, sessionId } = {}) {
  const wantedCase = requireText(caseId, 'caseId')
  const wantedHyp = requireText(hypothesisId, 'hypothesisId')
  if (lat === undefined && lon === undefined) throw new LedgerError('拖拽移动至少需要 lat 或 lon')
  return withState(FILE, INITIAL, state => {
    const c = (state.cases ?? []).find(item => item.id === wantedCase)
    if (!c) throw new LedgerError(`没有案件 ${wantedCase}`)
    const key = sessionKey(sessionId)
    if (key && c.sessionId && c.sessionId !== key) throw new LedgerError(`案件 ${wantedCase} 不属于当前会话`)
    const h = c.hypotheses.find(item => item.id === wantedHyp)
    if (!h) throw new LedgerError(`案件 ${wantedCase} 中没有候选 ${wantedHyp}`)
    const next = normalizeMapFields({ lat, lon }, h)
    if (next.lat == null || next.lon == null) throw new LedgerError('候选点必须同时具有合法经纬度才能移动')
    h.lat = next.lat
    h.lon = next.lon
    c.updatedAt = nowIso()
    return { case: c, hypothesis: h }
  })
}

export async function addNextCheck({ text: content, sessionId } = {}) {
  const value = requireText(content, 'text（下一步要确认的线索）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    c.nextChecks ??= []
    const check = { id: `n${nextCounter(c, 'n')}`, text: value, done: false, createdAt: nowIso() }
    c.nextChecks.push(check)
    c.updatedAt = nowIso()
    return { case: c, check }
  })
}

/** 记录可复算的尺度/几何计量；不是让文字看起来更专业，而是给结论一个能被反驳的数值锚点。 */
export async function addMeasurement({ name, reference, measured, conclusion, sessionId } = {}) {
  const label = requireText(name, 'name（计量名称，如 轨距反演相机高度）')
  const known = requireText(reference, 'reference（已知基准及数值，如 米轨轨距 1067 mm；不知道就别编）')
  const value = requireText(measured, 'measured（实际量到的像素/比例/角度/推算值）')
  const meaning = requireText(conclusion, 'conclusion（这个数值支持、削弱或排除了什么）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    c.measurements ??= []
    const m = { id: `m${nextCounter(c, 'm')}`, name: label, reference: known, measured: value, conclusion: meaning, createdAt: nowIso() }
    c.measurements.push(m)
    c.updatedAt = m.createdAt
    return { case: c, measurement: m }
  })
}

/** 登记一条有竞争解释的预测及其查证结果；仅写“可能是别处”不算完成反证检验。 */
export async function addCounterCheck({ hypothesis: target, prediction, test: check, result, note, sessionId } = {}) {
  const wanted = requireText(target, 'hypothesis（要检验的首选/候选标签或编号）')
  const predict = requireText(prediction, 'prediction（若是该候选应看到什么；若实际在另一候选，哪一处会不同）')
  const how = requireText(check, 'test（实际用了什么裁剪/工具/对照，以及观察到了什么）')
  const verdict = normalizeCounterCheckResult(requireText(result, 'result（survived/refuted/inconclusive）'))
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    const h = c.hypotheses.find(x => x.id.toLowerCase() === wanted.toLowerCase() || x.label.toLowerCase() === wanted.toLowerCase())
    if (!h) throw new LedgerError(`没有候选 ${wanted}；先 add_hypothesis 登记再对它做反证检验`)
    c.counterChecks ??= []
    const v = {
      id: `v${nextCounter(c, 'v')}`, hypothesisId: h.id, prediction: predict, test: how,
      result: verdict, note: text(note), createdAt: nowIso(),
    }
    c.counterChecks.push(v)
    c.updatedAt = v.createdAt
    return { case: c, counterCheck: v, hypothesis: h }
  })
}

/**
 * 最终一致性核验：卫星/路网回答的是“山体方向、道路走向、水体与建筑位置是否对得上”，
 * 不是拿候选点直接宣布答案。这里只保存可复核的预测与实际观测，不把工具成功当作支持。
 */
export async function addVerification({ hypothesis: target, kind, prediction, observed, result, note, sessionId } = {}) {
  const wanted = requireText(target, 'hypothesis（要做最终核验的候选标签或编号）')
  const k = String(kind ?? '').trim().toLowerCase()
  if (!VERIFICATION_KINDS[k]) throw new LedgerError('kind 只能是 roads / satellite / terrain / streetview')
  const verdict = String(result ?? '').trim().toLowerCase()
  if (!VERIFICATION_RESULTS[verdict]) throw new LedgerError('result 只能是 supports / contradicts / inconclusive')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state, sessionId)
    const h = c.hypotheses.find(x => x.id.toLowerCase() === wanted.toLowerCase() || x.label.toLowerCase() === wanted.toLowerCase())
    if (!h) throw new LedgerError(`没有候选 ${wanted}；先 add_hypothesis 登记再做最终核验`)
    const v = {
      id: `f${nextCounter(c, 'f')}`, hypothesisId: h.id, kind: k,
      prediction: requireText(prediction, 'prediction（若候选为真，山体方向/道路走向/水体/建筑位置应是什么样）'),
      observed: requireText(observed, 'observed（实际在卫星或路网上看到了什么，点出了哪些地物）'),
      result: verdict, note: text(note), createdAt: nowIso(),
    }
    c.verifications ??= []
    c.verifications.push(v)
    c.updatedAt = v.createdAt
    return { case: c, verification: v, hypothesis: h }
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
        e.kind === 'fact' ? (e.legibility ? `可读性 ${LEGIBILITY_LEVELS[e.legibility]}` : '可读性未标') : '',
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
  if (c.measurements?.length) {
    lines.push(`计量锚点（${c.measurements.length}）：`)
    for (const m of c.measurements) lines.push(`- [${m.id}] ${m.name}｜基准：${m.reference}｜量得：${m.measured}｜结论：${m.conclusion}`)
  }
  if (c.counterChecks?.length) {
    lines.push(`反证检验（${c.counterChecks.length}）：`)
    for (const n of c.counterChecks) {
      const target = hypById.get(n.hypothesisId)?.label ?? n.hypothesisId
      lines.push(`- [${n.id}] 目标 ${target}｜${COUNTER_CHECK_RESULTS[n.result]?.label ?? n.result}｜预测：${n.prediction}｜查证：${n.test}${n.note ? `｜备注：${n.note}` : ''}`)
    }
  }
  if (c.verifications?.length) {
    lines.push(`最终地物核验（${c.verifications.length}）：`)
    for (const v of c.verifications) {
      const target = hypById.get(v.hypothesisId)?.label ?? v.hypothesisId
      lines.push(`- [${v.id}] 目标 ${target}｜${VERIFICATION_KINDS[v.kind]}｜${VERIFICATION_RESULTS[v.result]}｜预测：${v.prediction}｜实际：${v.observed}${v.note ? `｜备注：${v.note}` : ''}`)
    }
  }
  const warnings = auditLedger(c)
  if (warnings.length) {
    lines.push(`证据硬度审计（${warnings.length} 项提醒）：`)
    for (const w of warnings) lines.push(`- ⚠ ${w}`)
  } else if (c.evidence.length) lines.push('证据硬度审计：通过（没有未分级/软证据充硬/覆盖先验冲突提醒）。')
  if (c.summary) lines.push(`结论摘要：${c.summary}`)
  return lines.join('\n')
}
