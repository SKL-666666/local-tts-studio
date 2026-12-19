/**
 * 图寻证据账本：把“看到了什么、支持/反对哪些候选、哪里还不知道”落在本地，
 * 而不是只留在对话上下文里。只记录结构化证据，不自动算概率、不替模型选答案。
 */
import { nowIso, readState, withState } from './storage.js'

const FILE = 'ledger.json'
const INITIAL = { version: 1, activeCaseId: null, cases: [] }

export class LedgerError extends Error {}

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

export async function closeCase({ summary = '' } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    c.status = 'closed'
    c.summary = text(summary)
    c.updatedAt = nowIso()
    state.activeCaseId = null
    return c
  })
}

export async function addHypothesis({ label, level, note } = {}) {
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const raw = requireText(label, 'label（候选名称）')
    const existing = c.hypotheses.find(h => h.label.toLowerCase() === raw.toLowerCase())
    if (existing) return { case: c, hypothesis: existing, existed: true }
    const h = {
      id: `h${nextCounter(c, 'h')}`,
      label: raw,
      level: text(level) || '未分层',
      status: '候选',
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
    observation: text(input.observation),
    scale: text(input.scale),
    scope: text(input.scope),
    context: text(input.context),
    reliability,
    supports: [...new Set(supports)],
    rejects: [...new Set(rejects)],
    source: text(input.source),
    createdAt: now,
    updatedAt: now,
  }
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
    if (patch.reliability !== undefined) ev.reliability = normalizeReliability(patch.reliability)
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
    ev.updatedAt = nowIso()
    c.updatedAt = ev.updatedAt
    return { case: c, evidence: ev, createdHypotheses: [...new Map(added.map(h => [h.id, h])).values()] }
  })
}

export async function updateHypothesis({ label, status, level, note } = {}) {
  const target = requireText(label, 'label（候选名称或编号 h1）')
  return withState(FILE, INITIAL, state => {
    const c = activeCase(state)
    const h = c.hypotheses.find(x => x.id.toLowerCase() === target.toLowerCase() || x.label.toLowerCase() === target.toLowerCase())
    if (!h) throw new LedgerError(`没有候选 ${target}`)
    if (status !== undefined) h.status = requireText(status, 'status')
    if (level !== undefined) h.level = text(level) || '未分层'
    if (note !== undefined) h.note = text(note)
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
      const supports = c.evidence.filter(e => e.supports.includes(h.id)).length
      const rejects = c.evidence.filter(e => e.rejects.includes(h.id)).length
      lines.push(`- [${h.id}] ${h.label}（${h.level || '未分层'}）｜${h.status}｜支持 ${supports} / 反对 ${rejects}${h.note ? `｜${h.note}` : ''}`)
    }
  }
  if (!c.evidence.length) lines.push('证据：暂无。先把观察独立记账，再下判断。')
  else {
    lines.push(`证据（${c.evidence.length}）：`)
    for (const e of c.evidence) {
      const sup = e.supports.map(id => hypById.get(id)?.label ?? id)
      const rej = e.rejects.map(id => hypById.get(id)?.label ?? id)
      lines.push(`- [${e.id}] ${e.claim}`)
      const meta = [e.reliability ? `可靠度 ${e.reliability}` : '', e.scale || '', e.scope ? `适用范围：${e.scope}` : ''].filter(Boolean)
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
  if (c.summary) lines.push(`结论摘要：${c.summary}`)
  return lines.join('\n')
}
