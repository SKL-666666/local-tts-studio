#!/usr/bin/env node
/**
 * 《图寻文档》检索质量回归：正文清洗、英文数字词边界、上下位别名抑制和
 * “完整概念优先于零散词”的排序约束。只读本地语料，不联网、不改用户设置。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { cleanKnowledgeContent, countPhrase, createQueryPlan } from '../src/knowledge-search.js'
import { searchKnowledge } from '../src/knowledge.js'

const root = path.resolve(import.meta.dirname, '..')
const aliases = JSON.parse(await readFile(path.join(root, 'data', 'fuzzy-aliases.json'), 'utf8'))

// 图片地址、裸 URL、HTML 属性里的颜色码不再进入正文索引。
const cleaned = cleanKnowledgeContent('![4K 街景](https://cdn.example/a-4K.png) 看[车牌指南](https://example.com/g20) <br> 黄色路沿 <span style="color:#123456">实拍</span> https://example.com/Gen4')
assert.match(cleaned, /看车牌指南/)
assert.match(cleaned, /黄色路沿/)
assert.doesNotMatch(cleaned, /4k|g20|gen4|https?:|span|123456/i)

// 英文数字短语有词边界，不用一次子串命中冒充完整概念。
assert.equal(countPhrase('gen4 generations gen4x gen 4', 'gen4'), 1)
assert.equal(countPhrase('gen4 generations gen4x gen 4', 'gen 4'), 1)

// 查询“黄色路缘石”时，更具体的黄色路缘组替代泛化的“路缘/路牙”组。
const curbPlan = createQueryPlan('黄色路缘石', aliases)
assert.deepEqual(curbPlan.expanded.map(item => item.name), ['黄色路缘/黄色路牙'])

const curb = await searchKnowledge('黄色路缘石', { limit: 6 })
assert.equal(curb.quality.level, 'medium')
assert.ok(curb.hits.slice(0, 2).some(hit => hit.slug === 'north-macedonia'), '应召回带定语的黄色条纹路缘石')
assert.ok(curb.hits.slice(0, 2).some(hit => hit.slug === 'a_learnable_argentina'), '应召回明确写黄色路沿的文档')
assert.ok(curb.hits[0].matchedGroups.includes('黄色路缘/黄色路牙'))
assert.ok(!curb.hits.slice(0, 3).some(hit => hit.slug === 'hunan_sidelines'), '只写黄色边线的文档不应挤进黄色路缘前三')
assert.ok(curb.hits.findIndex(hit => hit.slug === 'metas_and_tips_for_south_africa') > 1, '只零散出现 yellow/curb 的长文不能压过完整概念')

// 黄色边线是道路标线，不再混入路缘同义词组。
const line = await searchKnowledge('黄色边线', { limit: 6 })
assert.equal(line.quality.level, 'strong')
assert.match(line.expanded.map(item => item.name).join('+'), /黄色道路标线\/黄色边线/)
assert.doesNotMatch(line.expanded.map(item => item.name).join('+'), /路缘/)
assert.equal(line.hits[0].slug, 'hunan_sidelines')

// 短英文数字词不能靠图片/链接 URL 随机刷分。
for (const query of ['4K', 'g20']) {
  const result = await searchKnowledge(query, { limit: 5 })
  assert.equal(result.quality.level, 'weak', `${query} 不应因 URL 噪声被评为强命中`)
  assert.equal(result.hits[0].matchedGroups.length, 0)
}
assert.equal((await searchKnowledge('Gen4', { limit: 5 })).quality.level, 'medium')
assert.equal((await searchKnowledge('Gen 4', { limit: 5 })).quality.level, 'strong')
assert.equal((await searchKnowledge('zzzzzz-no-such-clue', { limit: 5 })).hits.length, 0, '连字符查询不能只靠 no/clue 等常见词召回长文')

// 常见地理词组的首屏仍然稳定，且同义概念不会把不相关长文顶到前面。
assert.equal((await searchKnowledge('出租车', { limit: 5 })).hits[0].slug, 'cn_taxi_all')
assert.equal((await searchKnowledge('蓝色车牌', { limit: 5 })).hits[0].slug, 'cn_taxi_major_city')

console.log(JSON.stringify({
  ok: true,
  contentCleaned: true,
  compoundWordBoundary: true,
  subtypeSuppressesGeneric: true,
  conceptBeatsScatteredTokens: true,
  yellowCurbTop: curb.hits.slice(0, 3).map(hit => hit.slug),
  yellowLineTop: line.hits.slice(0, 3).map(hit => hit.slug),
}))
