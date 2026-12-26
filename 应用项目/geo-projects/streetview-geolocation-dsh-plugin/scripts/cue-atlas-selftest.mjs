#!/usr/bin/env node
// 线索图谱自测：node scripts/cue-atlas-selftest.mjs
// 使用已生成的 data/cue-atlas.json；若文件不存在，则从 data/knowledge.json 在内存里构建。
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildCueAtlas,
  matchCueAtlas,
  DISCLAIMER_NOTE,
  REGION_NOTE,
  POLARITY_NOTE,
} from '../src/cue-atlas.js'
import { normalizeText } from '../src/knowledge-search.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const atlasPath = path.join(root, 'data', 'cue-atlas.json')
const knowledgePath = path.join(root, 'data', 'knowledge.json')
const aliasesPath = path.join(root, 'data', 'fuzzy-aliases.json')

let atlas
let atlasSource
if (existsSync(atlasPath)) {
  atlas = JSON.parse(readFileSync(atlasPath, 'utf8'))
  atlasSource = 'data/cue-atlas.json（真实文件）'
} else {
  const knowledge = JSON.parse(readFileSync(knowledgePath, 'utf8'))
  const aliases = JSON.parse(readFileSync(aliasesPath, 'utf8'))
  atlas = buildCueAtlas(knowledge, { aliases, generatedAt: new Date().toISOString() })
  atlasSource = 'memory（data/cue-atlas.json 不存在，由 knowledge 临时构建）'
}

let passed = 0
const failures = []
function test(name, fn) {
  try {
    fn()
    passed++
    console.log(`ok ${passed} - ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`not ok - ${name}\n  ${String(error?.message ?? error).replace(/\n/g, '\n  ')}`)
  }
}
const cpLen = s => [...s].length

console.log('cue-atlas selftest')
console.log(`atlas source: ${atlasSource}`)
console.log(`stats: ${JSON.stringify(atlas.stats)}`)

test('atlas 结构、版本与统计自洽', () => {
  assert.equal(atlas.version, 'cue-atlas-v1')
  assert.ok(!Number.isNaN(Date.parse(atlas.generatedAt)), 'generatedAt 应是可解析的时间')
  assert.ok(Array.isArray(atlas.cards))
  assert.ok(atlas.lexicon && Array.isArray(atlas.lexicon.aliases) && Array.isArray(atlas.lexicon.common))
  const s = atlas.stats
  assert.equal(s.cards, atlas.cards.length)
  assert.ok(s.docsScanned >= 200, '真实库应扫描 200+ 篇文档')
  assert.ok(s.docsWithCards > 0 && s.docsWithCards <= s.docsScanned)
  assert.ok(s.cards >= 500, '真实库应产出数百条以上卡片')
  const polSum = s.polarities.present + s.polarities.absence + s.polarities.conditional
  assert.equal(polSum, s.cards)
  assert.ok(s.polarities.present > 0 && s.polarities.absence > 0 && s.polarities.conditional > 0)
  assert.equal(new Set(atlas.cards.map(c => c.cue)).size, s.uniqueCues)
  assert.equal(new Set(atlas.cards.map(c => c.region)).size, s.uniqueRegions)
  assert.ok(s.uniqueCues >= 50, '应覆盖多数线索概念')
  if (existsSync(atlasPath) && atlasSource.startsWith('data/')) {
    const bytes = statSync(atlasPath).size
    assert.ok(bytes < 3_000_000, `atlas 文件应小于 3MB，实际 ${bytes}`)
  }
})

test('每张 card 有合法 cue/region/polarity/text/source 且 id 唯一', () => {
  const cueNames = new Set([
    ...atlas.lexicon.aliases.map(a => a.name),
    ...atlas.lexicon.common.map(c => c.cue),
  ])
  const ids = new Set()
  for (const card of atlas.cards) {
    assert.ok(card && typeof card === 'object')
    assert.ok(typeof card.id === 'string' && card.id.startsWith('cue-'), 'id 缺失')
    assert.ok(!ids.has(card.id), `重复 id: ${card.id}`)
    ids.add(card.id)
    assert.ok(typeof card.region === 'string' && card.region.trim().length > 0)
    assert.ok(cueNames.has(card.cue), `cue 不在词库中: ${card.cue}`)
    assert.ok(['present', 'absence', 'conditional'].includes(card.polarity), `坏 polarity: ${card.polarity}`)
    assert.ok(typeof card.text === 'string' && card.text.trim().length > 0)
    const len = cpLen(card.text)
    assert.ok(len >= 8 && len <= 320, `text 长度越界 ${len}: ${card.text.slice(0, 40)}`)
    assert.ok(!/\*\*|<\/?[a-z][^>]*>|https?:\/\//i.test(card.text), `疑似 Markdown/HTML/URL 噪声: ${card.text.slice(0, 80)}`)
    assert.ok(card.source && typeof card.source === 'object')
    assert.ok(typeof card.source.slug === 'string' && card.source.slug.length > 0)
    assert.ok(typeof card.source.title === 'string' && card.source.title.length > 0)
    assert.ok(typeof card.source.url === 'string')
    assert.ok(Object.prototype.hasOwnProperty.call(card.source, 'updatedAt'))
  }
})

test('黄色路缘：返回卡片且含 Argentina / North Macedonia 归属', () => {
  const res = matchCueAtlas(atlas, '黄色路缘')
  assert.equal(res.query, '黄色路缘')
  assert.ok(res.cards.length > 0, '黄色路缘没有卡片')
  assert.ok(res.cards.length <= 8)
  const regions = res.cards.map(c => c.region)
  const hasArgentina = regions.some(r => /阿根廷|Argentina/i.test(r))
  const hasNorthMacedonia = regions.some(r => /北马其顿|North\s*Macedonia/i.test(r))
  console.log(`  黄色路缘 regions: ${regions.join(' | ')}`)
  for (const card of res.cards.slice(0, 4)) {
    console.log(`    [${card.polarity}] ${card.region} | ${card.text.slice(0, 72)}`)
  }
  assert.ok(hasArgentina || hasNorthMacedonia, `应含 Argentina 或 North Macedonia，实际: ${regions.join(', ')}`)
  assert.ok(res.cards.some(c => /黄色/.test(c.text) && /路沿|路缘|路牙/.test(c.text)), '应返回包含黄色路缘语义的原句')
  assert.ok(res.groups.length > 0)
  for (const g of res.groups) {
    assert.equal(g.count, res.cards.filter(c => c.region === g.region).length)
    assert.equal(g.present + g.absence + g.conditional, g.count)
  }
})

test('路灯 / 路灯 白色 / Gen 4 有结果', () => {
  const street = matchCueAtlas(atlas, '路灯')
  assert.ok(street.cards.length > 0, '路灯没有卡片')
  assert.ok(street.cards.some(c => /路灯/.test(c.cue)), '应命中路灯 cue')
  const white = matchCueAtlas(atlas, '路灯 白色')
  assert.ok(white.cards.length > 0, '路灯 白色没有卡片')
  assert.ok(white.cards.some(c => /白/.test(c.text) && /路灯|街灯/.test(c.text)), '应返回同时谈白色与路灯/街灯的句子')
  const gen = matchCueAtlas(atlas, 'Gen 4')
  assert.ok(gen.cards.length > 0, 'Gen 4 没有卡片')
  assert.ok(gen.cards.some(c => /gen\s*4|gen4|四代/i.test(c.text)), '应返回 Gen 4 相关原句')
  for (const res of [street, white, gen]) {
    console.log(`  ${res.query}: ${res.cards.length} 张 -> ${res.groups.map(g => `${g.region}×${g.count}`).join(', ')}`)
    for (const card of res.cards.slice(0, 2)) console.log(`    [${card.cue}|${card.polarity}] ${card.region} | ${card.text.slice(0, 72)}`)
  }
})

test('无命中查询返回空 cards/groups 并带说明', () => {
  const noHit = matchCueAtlas(atlas, 'zzzz-no-such-cue-987654')
  assert.equal(noHit.cards.length, 0)
  assert.equal(noHit.groups.length, 0)
  assert.ok(noHit.notes.some(n => n === DISCLAIMER_NOTE))
  assert.ok(noHit.notes.some(n => n === REGION_NOTE))
  assert.ok(noHit.notes.some(n => n.includes('未在本地线索图谱中找到')))
  const emptyQuery = matchCueAtlas(atlas, '')
  assert.equal(emptyQuery.cards.length, 0)
  assert.equal(emptyQuery.groups.length, 0)
  assert.ok(emptyQuery.notes.some(n => n.includes('查询为空')))
})

test('notes 自动包含频率/归属/极性提醒', () => {
  const res = matchCueAtlas(atlas, '路灯')
  assert.ok(res.notes.includes(DISCLAIMER_NOTE))
  assert.ok(res.notes.includes(REGION_NOTE))
  assert.ok(res.notes.includes(POLARITY_NOTE))
  assert.ok(res.notes.some(n => n.includes('出现次数不等于真实世界频率')))
  assert.ok(res.notes.some(n => n.includes('region是来源文章归属')))
})

test('真实 atlas 含明显 absence / conditional 样例', () => {
  const absence = atlas.cards.filter(c => c.polarity === 'absence')
  const conditional = atlas.cards.filter(c => c.polarity === 'conditional')
  assert.ok(absence.length >= 50, 'absence 样本过少')
  assert.ok(conditional.length >= 50, 'conditional 样本过少')
  const clearAbsence = absence.find(c => c.polarity === 'absence' && /没有路灯|不存在这种屋顶|不常见|几乎无/.test(c.text))
  const clearConditional = conditional.find(c => c.polarity === 'conditional' && /通常|如果|有时|可能|但/.test(c.text))
  assert.ok(clearAbsence, '应能找到带明确否定词的 absence 样例')
  assert.ok(clearConditional, '应能找到带明确条件/限定义的 conditional 样例')
  console.log(`  absence(${absence.length}) 示例: ${clearAbsence.region} [${clearAbsence.cue}] ${clearAbsence.text.slice(0, 78)}`)
  console.log(`  conditional(${conditional.length}) 示例: ${clearConditional.region} [${clearConditional.cue}] ${clearConditional.text.slice(0, 78)}`)
})

test('limit、分组计数、region×cue 上限与同句去重', () => {
  for (const [query, limit] of [['路灯 白色', 5], ['Gen 4', 6], ['车牌', 8], ['白色', 7], ['黄色路缘', 8]]) {
    const res = matchCueAtlas(atlas, query, { limit })
    assert.ok(res.cards.length <= limit, `${query}: 超过 limit`)
    assert.equal(new Set(res.groups.map(g => g.region)).size, res.groups.length, 'groups 应按 region 唯一')
    let total = 0
    for (const g of res.groups) {
      const inRegion = res.cards.filter(c => c.region === g.region)
      assert.equal(g.count, inRegion.length)
      assert.equal(g.present, inRegion.filter(c => c.polarity === 'present').length)
      assert.equal(g.absence, inRegion.filter(c => c.polarity === 'absence').length)
      assert.equal(g.conditional, inRegion.filter(c => c.polarity === 'conditional').length)
      assert.ok(g.score > 0)
      total += g.count
    }
    assert.equal(total, res.cards.length)
    const rc = new Map()
    const sentences = new Set()
    for (const c of res.cards) {
      const k = `${c.region}\0${c.cue}`
      rc.set(k, (rc.get(k) ?? 0) + 1)
      assert.ok(rc.get(k) <= 2, `${query}: ${k} 超过每区每 cue 2 条`)
      const s = `${c.source.slug}\0${normalizeText(c.text)}`
      assert.ok(!sentences.has(s), `${query}: 返回了重复原句`)
      sentences.add(s)
      assert.ok(c.source.slug && c.text && c.polarity)
    }
  }
})

test('buildCueAtlas 是确定性纯函数，支持 knowledge.docs 与 docs 直传', () => {
  const docs = {
    aa: { slug: 'aa', title: '测试地区A', url: 'https://example.test/aa', updatedAt: '2026-01-01T00:00:00.000Z', content: '这个测试地区的当地没有路灯，夜晚很暗。' },
    bb: { slug: 'bb', title: '测试地区B', url: 'https://example.test/bb', updatedAt: '2026-01-01T00:00:00.000Z', content: '当地的路灯通常为白色，分布在主路两旁。' },
    cc: { slug: 'cc', title: '测试地区C', url: 'https://example.test/cc', updatedAt: '2026-01-01T00:00:00.000Z', content: '当地的路灯为白色，看起来十分整齐。' },
    dd: { slug: 'dd', title: '测试地区D', url: 'https://example.test/dd', updatedAt: '2026-01-01T00:00:00.000Z', content: '这个地区的道路无应急车道，路灯曲线十分优美。' },
    ee: { slug: 'ee', title: '测试地区E', url: 'https://example.test/ee', updatedAt: '2026-01-01T00:00:00.000Z', content: '这个地区的双黄线表示此处禁止停车，请驾驶员注意。' },
    ff: { slug: 'ff', title: '测试地区F', url: 'https://example.test/ff', updatedAt: '2026-01-01T00:00:00.000Z', content: '' },
  }
  const before = JSON.stringify(docs)
  const opts = { generatedAt: '2026-01-01T00:00:00.000Z' }
  const a1 = buildCueAtlas({ docs }, opts)
  assert.equal(JSON.stringify(docs), before, 'build 不应修改输入')
  const a2 = buildCueAtlas(docs, opts)
  assert.deepEqual(a2, a1, '同一输入/固定时间应产生完全一致的 atlas')
  assert.equal(a1.generatedAt, opts.generatedAt)
  assert.equal(a1.version, 'cue-atlas-v1')
  assert.equal(a1.stats.docsScanned, 5)
  assert.equal(a1.stats.docsWithCards, 5)
  assert.deepEqual(a1.stats.polarities, { present: 3, absence: 1, conditional: 1 })
  const cuePolarity = (slug, cue) => a1.cards.filter(c => c.source.slug === slug && c.cue === cue).map(c => c.polarity)
  assert.deepEqual(cuePolarity('aa', '路灯/街灯'), ['absence'], '没有路灯 -> absence')
  assert.deepEqual(cuePolarity('bb', '路灯/街灯'), ['conditional'], '通常/一般/部分类 -> conditional')
  assert.deepEqual(cuePolarity('cc', '路灯/街灯'), ['present'], '无标记 -> present')
  assert.deepEqual(cuePolarity('dd', '路灯/街灯'), ['present'], '同句“无应急车道”不应否定路灯')
  assert.deepEqual(cuePolarity('ee', '双黄线'), ['present'], '“禁止停车”不等于没有双黄线')
})

test('matchCueAtlas 不修改 atlas，合成数据查询可排序', () => {
  const docs = {
    a1: { slug: 'a1', title: '甲地', content: '甲地的路灯通常很低。' },
    a2: { slug: 'a2', title: '乙地', content: '乙地的路灯是白色的，形状很特别。' },
    a3: { slug: 'a3', title: '丙地', content: '丙地没有路灯，夜晚很暗。' },
  }
  const built = buildCueAtlas({ docs }, { generatedAt: '2026-01-01T00:00:00.000Z' })
  const snapshot = JSON.stringify(built)
  const res = matchCueAtlas(built, '路灯 白色', { limit: 2 })
  assert.equal(JSON.stringify(built), snapshot, 'match 不应修改 atlas')
  assert.ok(res.cards.length > 0 && res.cards.length <= 2)
  assert.equal(res.cards[0].source.slug, 'a2', '带“白色”的乙地卡片应排第一')
  assert.ok(res.cards.every(c => c.cue === '路灯/街灯'))
  const abs = matchCueAtlas(built, '路灯 没有')
  assert.ok(abs.cards.some(c => c.polarity === 'absence' && c.source.slug === 'a3'))
})

if (failures.length) {
  console.error(`\nFAILED: ${failures.length} 项，通过 ${passed} 项`)
  for (const f of failures) console.error(`- ${f.name}: ${f.error?.message ?? f.error}`)
  process.exitCode = 1
} else {
  console.log(`\nALL PASS: ${passed} 项测试全部通过`)
}
