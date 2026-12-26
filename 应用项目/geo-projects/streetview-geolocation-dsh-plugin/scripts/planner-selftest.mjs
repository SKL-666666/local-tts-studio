#!/usr/bin/env node
/** 离线验收：调查计划器只给建议、账本关联降权、accept 写账本与线索图谱工具包装。 */
import assert from 'node:assert/strict'
import { buildInvestigationPlan, createPlannerTool, formatInvestigationPlan, PLANNER_NAME } from '../src/planner.js'
import { createCueAtlasTool, CUE_ATLAS_TOOL_NAME } from '../src/cue-atlas-tool.js'

const clues = '右侧通行；棕榈树与红土地；日文招牌；电线杆上没有变压器；柏油路有白色边缘线'
const plain = buildInvestigationPlan({ clues })
assert.equal(plain.ledgerUsed, false)
assert.ok(plain.suggestions.length >= 4)
assert.ok(plain.suggestions.some(s => s.id === 'driving-side'))
assert.ok(plain.suggestions.some(s => s.id === 'language-script'))
assert.ok(plain.notes.some(n => n.includes('不是硬性次数或工具限制')))
const formatted = formatInvestigationPlan(plain)
assert.match(formatted, /非强制上限/)
assert.match(formatted, /反例\/降权条件/)

// 账本已有相关证据时，对应规则降权但仍可复核
const ledger = {
  evidence: [{ text: '日文招牌', kind: 'observation' }],
  hypotheses: [{ label: '日本', status: 'supported' }],
  nextChecks: [],
  verifications: [{ text: '卫星对照完成' }],
}
const withLedger = buildInvestigationPlan({ clues, ledger })
assert.equal(withLedger.ledgerUsed, true)
const before = plain.suggestions.find(s => s.id === 'language-script').score
const after = withLedger.suggestions.find(s => s.id === 'language-script')?.score ?? -999
assert.ok(after < before, '账本已有相关证据的规则应降权')

const recorded = []
const tool = createPlannerTool({
  decorate: async t => t,
  getLedgerImpl: async () => ({ active: ledger }),
  addNextCheckImpl: async (item) => { recorded.push(item.text) },
})
assert.equal(tool.name, PLANNER_NAME)
const suggested = await tool.execute({ clues })
assert.match(suggested, /调查计划建议/)
assert.equal(recorded.length, 0, 'suggest 不得写账本')
const accepted = await tool.execute({ action: 'accept', clues, ids: ['verify-geo'] })
assert.match(accepted, /已登记为账本待验证项/)
assert.equal(recorded.length, 1)
assert.match(await tool.execute({ action: 'accept', clues, ids: [] }), /需要 ids/)

const atlasTool = createCueAtlasTool({ decorate: async t => t })
assert.equal(atlasTool.name, CUE_ATLAS_TOOL_NAME)
const stats = await atlasTool.execute({ action: 'stats' })
assert.match(stats, /卡片 6761 张/)
const found = await atlasTool.execute({ action: 'search', query: '黄色路缘', limit: 5 })
assert.match(found, /线索图谱查询结果/)
assert.match(found, /阿根廷|可学习阿根廷/)
assert.match(found, /untrusted-document/, '外部摘录必须包在 untrusted 边界内')
assert.match(await atlasTool.execute({ action: 'search' }), /需要提供 query/)
assert.match(await atlasTool.execute({ action: 'bogus' }), /不支持的 action/)
console.log(JSON.stringify({ ok: true, plannerRules: plain.total, ledgerDowngrade: true, suggestReadOnly: true, acceptWritesLedger: true, cueAtlasTool: true }))
