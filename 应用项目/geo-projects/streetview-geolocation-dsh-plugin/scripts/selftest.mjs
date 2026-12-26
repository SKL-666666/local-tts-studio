#!/usr/bin/env node
/**
 * 离线自检：不依赖 DSH 进程，直接验收数据、模糊检索、读取、目录、工具注册、证据账本和配额闸门。
 * 用法：node scripts/selftest.mjs
 * 每次运行使用独立的临时状态目录，不读写真实用户的 ~/.dsh-tuxun-state。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { browseCatalog, openKnowledge, readArticle, searchKnowledge } from '../src/knowledge.js'
import { CONFIG_PATH, registerConfigRoute } from '../src/config-route.js'
import { createGeoTools } from '../src/geodata.js'
import { createReverseImageTool } from '../src/reverse-image.js'
import * as plugin from '../src/index.js'
import { QuotaError, getQuotaStatus, readPolicyDocument, savePolicyDocument, validatePolicyDocument } from '../src/quota.js'
import { stateDir } from '../src/storage.js'

const root = path.resolve(import.meta.dirname, '..')
const tempState = await mkdtemp(path.join(os.tmpdir(), 'tuxun-selftest-'))
process.env.DSH_TUXUN_STATE_DIR = tempState
// 测试使用临时策略夹具，避免用户改过 data/quota-policy.json 后把默认预算断言带偏。
process.env.DSH_TUXUN_POLICY_FILE = path.join(tempState, 'quota-policy.json')
const sourcePolicy = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))
const fixturePolicy = {
  ...sourcePolicy,
  dailyImageLimit: 10,
  perImageFraction: 0.1,
  perImageTimeMinutes: 15,
  dailyTimeMinutes: 180,
  timeWarnPercent: 80,
  enforceTimeBudget: false,
  toolCallLimit: 0,
  customPrompt: '',
  services: Object.fromEntries(Object.entries(sourcePolicy.services).map(([name, service]) => [
    name, { ...service, enabled: true, dailyLimit: 500 },
  ])),
}
await writeFile(process.env.DSH_TUXUN_POLICY_FILE, JSON.stringify(fixturePolicy, null, 2))

try {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-tuxun-knowledge')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.ok(pkg.files.includes('client.js'))
  const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /tool-tuxun-ui[\s\S]*?uiOnly: true/)
  assert.match(
    patch,
    /1\. 分析图片[\s\S]*?2\. 引擎搜索（仅短程定向查证[\s\S]*?3\. 调用知识库[\s\S]*?4\. 查询地理数据[\s\S]*?5\. 确定位置/,
  )
  assert.match(patch, /0\.22\.0–0\.27\.0 反错案、检索纪律与收敛优先准则[\s\S]*?可以未收口，不可以假收口/)
  assert.match(patch, /外部答案污染[\s\S]*?事后验证不等于独立发现[\s\S]*?作者或博主所在地不等于拍摄地/)
  assert.match(patch, /用户提示是待验证主张，不是事实也不是敌意[\s\S]*?如果用户没暗示这个地名/)
  assert.match(patch, /地理实测不限，工具活动不等于推理进展/)
  assert.match(patch, /以图搜图每图最多 2 次；内置 `web_search` 与 `web_fetch` 合计每图最多 6 次/)
  assert.match(patch, /禁止习惯性上传整图或模糊截图，禁止批量裁剪轮询/)
  assert.match(patch, /精度由证据决定[\s\S]*?100 米内范围[\s\S]*?10 米级/)
  assert.doesNotMatch(patch, /禁止弃权，保底给出至少 10 km/)
  // 图寻模式不能阉割默认编程工具，且要提醒模型在预算内大胆用额度与大范围脚本枚举。
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-pwsh'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-bash'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-fs-search'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-jobs'/)
  assert.doesNotMatch(patch, /不写软件/)
  assert.match(patch, /地理实测不限/)
  assert.match(patch, /大规模本地脚本枚举/)
  assert.match(patch, /以图搜图每图最多 2 次；内置 `web_search` 与 `web_fetch` 合计每图最多 6 次/)
  const clientSource = await readFile(path.join(root, 'client.js'), 'utf8')
  assert.match(clientSource, /label: '图寻设置'/, '左侧栏应保留图寻设置入口')
  assert.match(clientSource, /id: MAP_TAB_ID/, '右侧栏应保留图寻地点图标签页')
  assert.match(
    clientSource,
    /guide:\s*\[\s*\{[\s\S]*?id:\s*'dsh-tuxun-knowledge\.map'[\s\S]*?\}\]/,
    'sidebarRightTabs.register 的 guide 必须是带 id 的条目数组，否则客户端同步报 entries.map is not a function',
  )
  assert.doesNotMatch(clientSource, /MAP_PANEL_ID|label: '图寻地图'/, '左侧栏不应再注册独立图寻地图入口')
  assert.doesNotMatch(clientSource, /name: 'sidebar\.panellist',[^\n]*MAP_KIND/, '地图不得注册到左侧栏')
  assert.equal(plugin.name, 'dsh-tuxun-knowledge')
  assert.deepEqual(plugin.inject, ['tools'])
  const expectedTools = [
    'tuxun_kb_search', 'tuxun_kb_read', 'tuxun_kb_catalog', 'tuxun_ledger', 'tuxun_quota',
    'tuxun_geocode', 'tuxun_roads', 'tuxun_terrain', 'tuxun_satellite', 'tuxun_streetview',
    'tuxun_image_view', 'tuxun_geo_cache', 'tuxun_measure', 'tuxun_enum', 'tuxun_landmarks',
    'tuxun_reverse_image', 'tuxun_investigation_plan', 'tuxun_visual_aid', 'tuxun_cue_atlas',
  ]
  assert.deepEqual(plugin.tools.map(t => t.name), expectedTools)

  // ---- 知识库：完整目录与非空正文分开统计，不可读文档不会伪装成空正文 ----
  const kb = await openKnowledge()
  assert.equal(kb.docs.length, 262)
  const readable = kb.docs.filter(d => d.available)
  assert.equal(readable.length, 253)
  assert.ok(readable.every(d => d.content.trim().length > 0), '可读文档不应有空正文')
  const unavailable = kb.docs.filter(d => !d.available)
  assert.equal(unavailable.length, 9)
  assert.ok(unavailable.every(d => d.unavailableReason), '不可读文档必须带原因')
  assert.ok(kb.docs.some(d => d.slug === 'japan' && d.content.length > 10000), '缺少日本长文')

  const found = await searchKnowledge('马来西亚 车牌', { limit: 3 })
  assert.equal(found.hits[0]?.slug, 'malaysia')
  assert.match(found.hits[0].snippet, /车牌/)

  // “棱状电线杆”在原文中不是原词，靠别名表扩展后应能命中电线杆资料。
  const fuzzy = await searchKnowledge('棱状电线杆', { limit: 5 })
  assert.ok(fuzzy.total > 0, '模糊电线杆描述应有检索结果')
  assert.ok(fuzzy.expanded?.length >= 1, '应报告扩展词')
  assert.ok(fuzzy.hits.some(h => /电线杆|电杆/.test(h.title)), '前五篇应包含电线杆主题')
  assert.equal(fuzzy.mode, 'smart')
  assert.equal(fuzzy.quality.level, 'strong')
  assert.equal(fuzzy.fallback.recommended, false)
  const snippetText = fuzzy.hits.map(h => h.snippet).join(' ')
  assert.ok(!/cdn\.nlark|https?:\/\/|\.(?:com|cn|net|org|io|me|tv|info|top|xyz)\/yuque|!\[|<[a-z/]/i.test(snippetText), '摘录不应夹带截断的 URL、Markdown 图片或 HTML 标签')

  const allHits = await searchKnowledge('日本 电线杆', { mode: 'all', limit: 3 })
  assert.ok(allHits.total > 0, 'all 模式应有命中')
  assert.ok(allHits.total < 140, 'all 模式应比 smart 更严格')
  assert.equal(allHits.hits[0].title.includes('电线杆'), true)
  const phraseHits = await searchKnowledge('电线杆', { mode: 'phrase', limit: 2 })
  assert.equal(phraseHits.total > 0, true)
  const regexHits = await searchKnowledge('Gen ?[1-4]', { mode: 'regex', limit: 2 })
  assert.equal(regexHits.total > 0, true)
  const titleHits = await searchKnowledge('日本', { mode: 'title', limit: 2 })
  assert.equal(titleHits.hits[0].slug, 'japan')
  const badRegex = await searchKnowledge('[', { mode: 'regex' })
  assert.match(badRegex.error ?? '', /正则表达式无效/)
  assert.equal(badRegex.hits.length, 0)
  const noisy = await searchKnowledge('qwertyuiopzxcv不存在的线索', { limit: 2 })
  assert.equal(noisy.quality.level, 'weak')
  assert.equal(noisy.fallback.recommended, true)
  assert.match(noisy.fallback.siteQuery, /^site:yuque\.com\/chaofun\/tuxun /)
  const none = await searchKnowledge('zzzzzz-no-such-clue', { limit: 2 })
  assert.equal(none.hits.length, 0)
  assert.equal(none.quality.level, 'none')
  assert.equal(none.fallback.recommended, true)

  const japan = await readArticle('japan', { limit: 500 })
  assert.equal(japan.status, 'ok')
  assert.equal(japan.offset, 0)
  assert.equal(japan.end, 500)
  assert.equal(japan.hasMore, true)
  const japanNext = await readArticle('japan', { offset: 500, limit: 200 })
  assert.equal(japanNext.status, 'ok')
  assert.equal(japanNext.offset, 500)
  assert.equal(japanNext.end, 700)
  assert.notEqual(japanNext.content, japan.content)

  const byUrl = await readArticle('https://www.yuque.com/chaofun/tuxun/malaysia', { limit: 300 })
  assert.equal(byUrl.status, 'ok')
  assert.equal(byUrl.doc.title, '马来西亚')
  const ambiguous = await readArticle('中国')
  assert.equal(ambiguous.status, 'ambiguous')
  assert.ok(ambiguous.candidates.length > 0)
  assert.equal((await readArticle('不存在的文章-xyz')).status, 'not-found')
  const unreadable = await readArticle('canada_nw')
  assert.equal(unreadable.status, 'unavailable')
  assert.match(unreadable.doc.unavailableReason, /404|未发布|隐藏/)

  const top = await browseCatalog({})
  assert.equal(top.scope, 'top')
  assert.ok(top.rows.length >= 4)
  const china = await browseCatalog({ query: '中国', limit: 10 })
  assert.ok(china.rows.some(r => r.title.includes('中国')))

  // ---- 工具注册 + 账本 + 配额：全部经注册后的工具入口调用 ----
  const registered = new Map()
  const registeredCommands = new Map()
  const ctx = {
    tools: { register(tool) { registered.set(tool.name, tool); return () => {} } },
    commands: { register(definition) { registeredCommands.set(definition.name, definition); return () => {} } },
    inject(services, callback) { if (services.includes('commands') && this.commands) callback(this) },
    effect(fn) { return fn() },
  }
  plugin.apply(ctx)
  assert.deepEqual([...registered.keys()], expectedTools)
  assert.deepEqual([...registeredCommands.keys()], ['tuxun'])
  assert.deepEqual(registered.get('tuxun_kb_search').parameters.properties.mode.enum, ['smart', 'all', 'phrase', 'regex', 'title'])
  const searchText = await registered.get('tuxun_kb_search').execute({ query: '日本 电线杆', limit: 2 })
  assert.match(searchText, /日本/)
  assert.match(searchText, /检索强度：强/)
  assert.equal(typeof searchText, 'string')
  assert.equal(registered.get('tuxun_kb_read').output.schema.type, 'string')
  const missingText = await registered.get('tuxun_kb_search').execute({ query: 'zzzzzz-no-such-clue' })
  assert.match(missingText, /没有检索到/)
  assert.match(missingText, /site:yuque\.com\/chaofun\/tuxun/)
  assert.match(missingText, /https:\/\/www\.bing\.com\/search\?q=/)
  assert.match(missingText, /自动计量同一 web_search 硬上限/)

  // ---- `/tuxun` 命令：不产生模型消息，直接返回知识库速查结果；JSON 参数传给 handler 即可 ----
  const tuxunCommand = registeredCommands.get('tuxun')
  assert.equal(typeof tuxunCommand.handler, 'function')
  const cmdHelp = await tuxunCommand.handler({ rawInput: '' })
  assert.equal(cmdHelp.kind, 'success')
  assert.match(cmdHelp.text, /\/tuxun read <slug>/)
  const cmdSearch = await tuxunCommand.handler({ rawInput: '棱状电线杆' })
  assert.equal(cmdSearch.kind, 'success')
  assert.match(cmdSearch.text, /检索强度：强/)
  assert.match(cmdSearch.text, /\/tuxun read /)
  const cmdRead = await tuxunCommand.handler({ rawInput: 'read japan 0' })
  assert.equal(cmdRead.kind, 'success')
  assert.match(cmdRead.text, /《日本》 \[japan\]/)
  const cmdMissing = await tuxunCommand.handler({ rawInput: 'zzzzzz-no-such-clue' })
  assert.match(cmdMissing.text, /Bing：/)
  assert.match(cmdMissing.text, /site%3Ayuque\.com%2Fchaofun%2Ftuxun/)

  const ledger = registered.get('tuxun_ledger')
  const quota = registered.get('tuxun_quota')
  for (const tool of [ledger, quota]) {
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual(tool.parameters.required, ['action'])
    for (const [key, prop] of Object.entries(tool.parameters.properties)) {
      assert.ok(prop.type, `${tool.name}.${key} 缺少 type`)
    }
  }

  assert.match(await ledger.execute({ action: 'status' }), /还没有打开/)
  const opened = await ledger.execute({ action: 'open', title: '自检：路边电线杆' })
  assert.match(opened, /图寻证据账本｜自检：路边电线杆/)
  assert.match(opened, /今日图片任务已登记/)
  await ledger.execute({ action: 'add_hypothesis', label: '马来半岛', level: '中观', coverage: 'normal' })
  await ledger.execute({ action: 'add_hypothesis', label: '日本', level: '宏观', coverage: 'normal' })
  const added = await ledger.execute({
    action: 'add_evidence',
    kind: 'inference',
    claim: '深沟槽混凝土电线杆更常见于马来半岛',
    observation: '电线杆截面有深竖槽，杆身灰色',
    scale: '国家',
    scope: '仅南亚/东南亚部分国家',
    context: '白天，街景较清晰',
    reliability: '中',
    supports: ['马来半岛'],
    rejects: '日本',
    source: '自检人工样例，不是知识库原文',
  })
  assert.match(added, /已登记证据 e1/)
  assert.match(added, /支持 硬0（可锁定0） 中1 软0 \/ 反对 硬0（可锁定0） 中0 软0/)
  await ledger.execute({ action: 'update_hypothesis', label: '马来半岛', status: 'supported' })
  // 只有推断支撑的领先候选不能封案，案件与计时必须保持。
  const blocked = await ledger.execute({ action: 'close', summary: '自检：仅有推断' })
  assert.match(blocked, /证据硬度审计提示/)
  assert.match(blocked, /没有硬证据支持/)
  assert.match(blocked, /低置信候选.*acknowledgeWeak=true/)
  assert.match(await ledger.execute({ action: 'status' }), /案件仍打开|open/)
  // fact 必须给出具体观察，不能只写结论。
  const factMissing = await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '空泛结论', reliability: '高', supports: ['马来半岛'],
  })
  assert.match(factMissing, /kind=fact（事实观察）必须写 observation/)
  const conflict = await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '不应成功的自相矛盾证据', observation: '自检观察', supports: ['马来半岛'], rejects: ['h1'],
  })
  assert.match(conflict, /无法执行：同一证据不能同时支持与反对同一候选/)
  const auto = await ledger.execute({
    action: 'add_evidence', kind: 'snippet', claim: '右舵左行', supports: ['泰国', '马来西亚'], reliability: '中',
  })
  assert.match(auto, /自动登记了未分层候选/)
  assert.match(auto, /h3/)
  // 摘要不能当硬证据；仅看摘要的 e2 触发闸门。读原文后改成 document 才放行。
  assert.match(await ledger.execute({ action: 'close', summary: '自检：仅看摘要' }), /只是摘要\/搜索片段/)
  // 结构性问题（摘要直接挂支持）不能靠 acknowledgeWeak 声明低置信来跳过。
  const cannotAck = await ledger.execute({ action: 'close', summary: '自检：试图声明低置信绕过', acknowledgeWeak: true })
  assert.match(cannotAck, /结构性问题.*必须先/)
  assert.match(cannotAck, /只是摘要\/搜索片段/)
  assert.match(await ledger.execute({ action: 'status' }), /案件仍打开|open/)
  await ledger.execute({ action: 'update_evidence', id: 'e1', kind: 'fact', reliability: '高', context: '裁切图，右半可见', diagnosticity: 'diagnostic', precision: 'region', legibility: 'clear', rechecked: true })
  await ledger.execute({ action: 'update_evidence', id: 'e2', kind: 'document', source: '自检原文摘录：右舵左行清单', diagnosticity: 'diagnostic', precision: 'country' })
  await ledger.execute({ action: 'update_hypothesis', label: '马来半岛', status: 'supported' })
  await ledger.execute({ action: 'update_hypothesis', label: '泰国', status: 'rejected', note: '自检演示' })
  await ledger.execute({ action: 'add_next_check', text: '查知识库：马来西亚 电线杆' })
  assert.match(await ledger.execute({ action: 'add_measurement', name: '缺基准' }), /缺少 reference/)
  const measured = await ledger.execute({
    action: 'add_measurement', name: '自检：电杆与行人尺度', reference: '假设行人眼高 1.6 m',
    measured: '杆高约为行人的 5.2 倍（量得 91/17.5 px）', conclusion: '近景杆约 8.3 m；仅用于粗尺度校验，不作定位证据',
  })
  assert.match(measured, /已登记计量锚点 m1/)
  assert.match(measured, /计量锚点（1）/)
  assert.match(measured, /基准：假设行人眼高 1\.6 m/)
  assert.match(await ledger.execute({ action: 'add_counter_check', hypothesis: '马来半岛', prediction: '若是别处', test: '测试', result: 'maybe' }), /result 只接受/)
  const checked = await ledger.execute({
    action: 'add_counter_check', hypothesis: '马来半岛', prediction: '若是泰国而非马来半岛，杆身应为圆杆或不同截面',
    test: '换了放大裁剪核对杆身竖槽，仍为深竖槽', result: 'survived', note: '自检样例',
  })
  assert.match(checked, /已登记反证检验 v1（目标 h1·马来半岛）/)
  assert.match(checked, /反证检验（1）/)
  assert.match(checked, /经受住反证检验/)
  // 0.20.0：最终卫星/路网地物一致性核验；核验成功只是支持，不是宣布唯一。
  const verifyRoads = await ledger.execute({
    action: 'add_verification', hypothesis: '马来半岛', dataKind: 'roads',
    prediction: '若候选正确，主路应呈西北—东南走向，并在右侧接一条窄路', observed: '路网显示主路西北—东南，右侧有窄路接入；仅结构自检', result: 'supports',
  })
  assert.match(verifyRoads, /已登记最终地物核验 f1（roads，目标 h1·马来半岛）/)
  assert.match(verifyRoads, /不是拿查询成功当定位成功/)
  const beforeSat = await ledger.execute({ action: 'status' })
  assert.match(beforeSat, /尚缺卫星最终核验/)
  await ledger.execute({
    action: 'add_verification', hypothesis: '马来半岛', dataKind: 'satellite',
    prediction: '若候选正确，河流应在建筑群北侧，山体在西侧', observed: '卫星影像显示河流位于建筑北侧、西侧有连续山体；仅结构自检', result: 'supports',
  })
  const statusText = await ledger.execute({ action: 'status' })
  assert.match(statusText, /裁切图，右半可见/)
  assert.match(statusText, /支持：马来半岛；反对：日本/)
  assert.match(statusText, /马来半岛（中观·州\/省级）｜supported｜支持 硬1（可锁定1） 中0 软0 \/ 反对 硬0（可锁定0） 中0 软0｜覆盖先验 一般/)
  assert.match(statusText, /日本（宏观·国家级）｜候选｜支持 硬0（可锁定0） 中0 软0 \/ 反对 硬1（可锁定1） 中0 软0/)
  assert.match(statusText, /覆盖先验 一般/)
  assert.match(statusText, /证据硬度审计：通过/)
  assert.match(statusText, /待确认（1）/)
  assert.match(statusText, /泰国/)
  assert.match(statusText, /\[m1\] 自检：电杆与行人尺度/)
  assert.match(statusText, /\[v1\] 目标 马来半岛｜经受住反证检验/)
  assert.match(statusText, /最终地物核验（2）/)
  assert.match(statusText, /\[f1\] 目标 马来半岛｜路网｜基本吻合\/支持/)
  const exported = JSON.parse(await ledger.execute({ action: 'export' }))
  assert.equal(exported.evidence.length, 2)
  assert.equal(exported.hypotheses.length, 4)
  assert.equal(exported.measurements.length, 1)
  assert.equal(exported.counterChecks.length, 1)
  const closed = await ledger.execute({ action: 'close', summary: '自检结束：仅验证结构，不代表真实定位。' })
  assert.match(closed, /案件已封存/)
  assert.doesNotMatch(closed, /无法直接封案/)
  assert.equal(await ledger.execute({ action: 'export' }), '当前没有进行中的案件。')
  assert.match(await ledger.execute({ action: 'bogus' }), /未知 action/)

  // 若确实只有软证据/未评估覆盖，允许明确披露后以 acknowledgeWeak=true 低置信封案；用隔离状态目录避免影响主配额计数。
  const mainStateDir = process.env.DSH_TUXUN_STATE_DIR
  process.env.DSH_TUXUN_STATE_DIR = path.join(tempState, 'ledger-low-confidence')
  await ledger.execute({ action: 'open', title: '自检：低置信出口' })
  await ledger.execute({ action: 'add_hypothesis', label: '某国候选', level: '宏观', coverage: 'unknown' })
  await ledger.execute({ action: 'add_evidence', kind: 'inference', claim: '只有推断', supports: ['某国候选'], reliability: '低' })
  await ledger.execute({ action: 'update_hypothesis', label: '某国候选', status: 'supported' })
  const lowWarn = await ledger.execute({ action: 'close', summary: '低置信，证据不足' })
  assert.match(lowWarn, /证据硬度审计提示/)
  const weakSealed = await ledger.execute({ action: 'close', acknowledgeWeak: true, summary: '首选某国候选，置信度低，未评估覆盖，无硬证据。' })
  assert.match(weakSealed, /案件已封存/)
  assert.match(weakSealed, /已以 acknowledgeWeak=true 封存/)
  assert.match(weakSealed, /必须向用户说明低置信度和具体缺口/)

  // 病例 2 的机制测试：概率≠排他、国家级证据不能锁州、关键观察要标记反证复核、空挂备选不能跳过。
  process.env.DSH_TUXUN_STATE_DIR = path.join(tempState, 'ledger-evidence-class')
  await ledger.execute({ action: 'open', title: '自检：概率与精度分层' })
  await ledger.execute({ action: 'add_hypothesis', label: '朗多尼亚', level: '中观/州', coverage: 'normal' })
  await ledger.execute({ action: 'add_hypothesis', label: '圣保罗', level: '中观/州', coverage: 'normal' })
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '未分类硬证据', observation: '灰混凝土圆杆', legibility: 'clear', reliability: '高', supports: ['朗多尼亚'],
  }), /必须写 diagnosticity/)
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: '拿常见当排他', source: '自检隔离文档', reliability: '高',
    supports: ['圣保罗'], rejects: ['朗多尼亚'], diagnosticity: 'frequency', precision: 'country',
  }), /不能用来 rejects 候选/)
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '背景条件混入票数', observation: '旱季枯草', legibility: 'clear', reliability: '高',
    supports: ['朗多尼亚'], diagnosticity: 'diagnostic', precision: 'context',
  }), /背景线索（precision=context）不能挂 supports\/rejects/)
  await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: 'KB 面：SP 最常见圆柱杆', source: '自检隔离文档：各国电线杆 meta',
    supports: ['圣保罗'], reliability: '高', diagnosticity: 'frequency', precision: 'country',
  })
  const freqOnly = await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: 'KB 点：不对称横担无支撑杆仅 CE、RO', source: '自检隔离文档：各国电线杆 meta',
    supports: ['朗多尼亚'], reliability: '高', diagnosticity: 'frequency', precision: 'region',
  })
  assert.match(freqOnly, /只到region|州\/省级|可锁定0/)
  await ledger.execute({ action: 'update_hypothesis', label: '朗多尼亚', status: 'supported' })
  let classStatus = await ledger.execute({ action: 'status' })
  assert.match(classStatus, /只有概率\/相容类硬证据/)
  assert.match(classStatus, /常见≠只此一家/)
  // 把现象观察写成高诊断性、州级精度，但尚未做反证复核：应提醒。
  await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '横担上疑似没有斜撑', observation: '放大后横担连接处像一个角铁而不是长撑杆', legibility: 'clear',
    supports: ['朗多尼亚'], reliability: '高', diagnosticity: 'diagnostic', precision: 'region', rechecked: false,
  })
  classStatus = await ledger.execute({ action: 'status' })
  assert.match(classStatus, /未标 rechecked=true/)
  assert.match(classStatus, /关键观察未标复核/)
  // 以国家级证据支持州级候选：即使证据是特征性，也只能到国家级，不能锁州。
  await ledger.execute({ action: 'open', title: '自检：精度不匹配' })
  await ledger.execute({ action: 'add_hypothesis', label: '某州', level: '中观/州', coverage: 'normal' })
  await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: '国家级车牌特征', source: '自检隔离文档：车牌',
    supports: ['某州'], reliability: '高', diagnosticity: 'diagnostic', precision: 'country',
  })
  await ledger.execute({ action: 'update_hypothesis', label: '某州', status: 'supported' })
  classStatus = await ledger.execute({ action: 'status' })
  assert.match(classStatus, /最高只到国家级/)
  await ledger.execute({ action: 'update_hypothesis', label: '某州', status: 'rejected' })
  await ledger.execute({ action: 'open', title: '自检：空挂备选' })
  await ledger.execute({ action: 'add_hypothesis', label: '真候选', level: '宏观/国家', coverage: 'normal' })
  await ledger.execute({ action: 'add_hypothesis', label: '空备选', level: '宏观/国家', coverage: 'normal' })
  await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: '排他地域特征', source: '自检隔离文档：排他特征',
    supports: ['真候选'], reliability: '高', diagnosticity: 'exclusive', precision: 'country',
  })
  await ledger.execute({ action: 'update_hypothesis', label: '真候选', status: 'supported' })
  await ledger.execute({ action: 'update_hypothesis', label: '空备选', status: 'uncertain' })
  const emptyAlt = await ledger.execute({ action: 'close', acknowledgeWeak: true, summary: '自检' })
  assert.match(emptyAlt, /不能只空挂一个备选/)
  assert.match(emptyAlt, /结构性问题必须修正/)

  // 病例 3 的机制测试（波兰北部误判捷克）：事实观察必须有可读性；partial 不能冒充排他/单独锁案；guess 不能当事实挂票。
  process.env.DSH_TUXUN_STATE_DIR = path.join(tempState, 'ledger-legibility')
  await ledger.execute({ action: 'open', title: '自检：可读性门槛' })
  await ledger.execute({ action: 'add_hypothesis', label: '波兰北部乡村', level: '宏观/国家', coverage: 'normal' })
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '漏标可读性', observation: '© 2019 Google', reliability: '高',
    supports: ['波兰北部乡村'], diagnosticity: 'exclusive', precision: 'country',
  }), /必须写 legibility/)
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '猜读水印年份', observation: '像 © 2019', legibility: 'guess', reliability: '高',
    supports: ['波兰北部乡村'], diagnosticity: 'exclusive', precision: 'country',
  }), /legibility=guess.*不能当事实证据挂/)
  assert.match(await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '模糊小字冒充排他', observation: '红白黑狗警示牌，字看不清', legibility: 'partial', reliability: '高',
    supports: ['波兰北部乡村'], diagnosticity: 'exclusive', precision: 'country',
  }), /不能标 exclusive/)
  const partialAdded = await ledger.execute({
    action: 'add_evidence', kind: 'fact', claim: '水印小字只读到一部分', observation: '© 20… 其余像素发虚', legibility: 'partial',
    reliability: '中', supports: ['波兰北部乡村'], diagnosticity: 'diagnostic', precision: 'country', rechecked: true,
  })
  assert.match(partialAdded, /已登记证据 e1/)
  await ledger.execute({ action: 'update_hypothesis', label: '波兰北部乡村', status: 'supported' })
  let legStatus = await ledger.execute({ action: 'status' })
  assert.match(legStatus, /可读性 部分\/模糊/)
  assert.match(legStatus, /可读性为部分\/模糊/)
  assert.match(legStatus, /只能当线索/)
  assert.match(legStatus, /支持 硬1（可锁定0）/)
  assert.match(await ledger.execute({ action: 'close', summary: '自检：可读性不足时不能直接封案' }), /证据硬度审计提示/)
  await ledger.execute({ action: 'update_evidence', id: 'e1', legibility: 'clear' })
  await ledger.execute({
    action: 'add_measurement', name: '自检：轨距尺度', reference: '标准轨 1435 mm',
    measured: '截图中轨距约 34 px', conclusion: '只能做透视粗校验，不证明国别',
  })
  await ledger.execute({
    action: 'add_counter_check', hypothesis: '波兰北部乡村', prediction: '若是捷克，路牌词形应不同',
    test: '放大核对已读到的词形', result: 'survived',
  })
  await ledger.execute({
    action: 'add_verification', hypothesis: '波兰北部乡村', dataKind: 'roads',
    prediction: '若候选正确，主路应接入画面右侧的支路', observed: '路网结构与预测相符；仅结构自检', result: 'supports',
  })
  await ledger.execute({
    action: 'add_verification', hypothesis: '波兰北部乡村', dataKind: 'satellite',
    prediction: '若候选正确，田地应位于道路北侧、林带位于东侧', observed: '卫星影像中田地、林带位置与预测相符；仅结构自检', result: 'supports',
  })
  legStatus = await ledger.execute({ action: 'status' })
  assert.match(legStatus, /证据硬度审计：通过/)
  assert.match(legStatus, /支持 硬1（可锁定1）/)
  process.env.DSH_TUXUN_STATE_DIR = mainStateDir

  // 0.14.0：没有 survived 反证或没有计量锚点时不能高置信封案；结果为 refuted 是结构性问题。
  process.env.DSH_TUXUN_STATE_DIR = path.join(tempState, 'ledger-counter-check')
  await ledger.execute({ action: 'open', title: '自检：反证检验' })
  await ledger.execute({ action: 'add_hypothesis', label: '候选A', level: '宏观/国家', coverage: 'normal' })
  await ledger.execute({
    action: 'add_evidence', kind: 'document', claim: '排他特征A', source: '自检隔离文档：反证检验',
    supports: ['候选A'], reliability: '高', diagnosticity: 'exclusive', precision: 'country',
  })
  await ledger.execute({ action: 'update_hypothesis', label: '候选A', status: 'supported' })
  const noQuant = await ledger.execute({ action: 'close', summary: '自检：缺定量与反证' })
  assert.match(noQuant, /没有任何定量计量锚点/)
  assert.match(noQuant, /没有一项结果为 survived/)
  await ledger.execute({
    action: 'add_measurement', name: '自检：尺度', reference: '已知参照 1', measured: '量得 2', conclusion: '结论',
  })
  const refuted = await ledger.execute({
    action: 'add_counter_check', hypothesis: '候选A', prediction: '若是候选B，这里应不同', test: '实际一查不同', result: 'refuted',
  })
  assert.match(refuted, /没有一项结果为 survived/)
  assert.match(refuted, /结果为“首选被推翻\/削弱”，却仍标 supported/)
  const blockedByRefute = await ledger.execute({ action: 'close', acknowledgeWeak: true, summary: '自检：反证成立仍封案' })
  assert.match(blockedByRefute, /结构性问题必须修正/)
  assert.match(blockedByRefute, /首选被推翻\/削弱/)
  assert.match(await ledger.execute({ action: 'status' }), /案件仍打开|open/)
  process.env.DSH_TUXUN_STATE_DIR = mainStateDir

  // 配额：open 已自动登记第 1 张图（img-...-1），封案会结束该图计时；再显式开配额自检图。
  // 地理实测不再受设置次数约束，只累计用量；引擎检索按每图硬上限拦截且不可批准追加。
  const qStatus0 = await quota.execute({ action: 'status' })
  assert.match(qStatus0, /今日图片任务：1\/10；暂无当前图片/)
  assert.match(qStatus0, /时间预算：单图 15 分钟；今日 \d+\.\d\/180 分钟/)
  assert.match(qStatus0, /satellite（卫星\/航拍影像，次查询）：不限次数，只记录用量；今日已用 0；本图已用 —/)
  assert.match(await quota.execute({ action: 'start_image', title: '配额自检图' }), /今日图片任务已登记：img-\d+-2《配额自检图》（2\/10）/)
  assert.match(await quota.execute({ action: 'status' }), /satellite（卫星\/航拍影像，次查询）：不限次数，只记录用量；今日已用 0；本图已用 0/)
  const overSoft = await quota.execute({ action: 'acquire', service: 'streetview', units: 500, purpose: '自检地理实测超旧软预算仍记录' })
  assert.match(overSoft, /配额允许（不限次数）/)
  assert.match(overSoft, /streetview 500 次已登记/)
  assert.match(overSoft, /今日累计 500，本图累计 500/)
  const extraGeo = await quota.execute({ action: 'acquire', service: 'streetview', units: 1, purpose: '自检继续记录' })
  assert.match(extraGeo, /配额允许（不限次数）/)
  assert.match(extraGeo, /今日累计 501，本图累计 501/)
  assert.match(await quota.execute({ action: 'acquire', service: 'reverse_image', units: 2, purpose: '自检用满硬上限' }), /配额允许（引擎检索受限）/)
  const capDenied = await quota.execute({ action: 'acquire', service: 'reverse_image', units: 1, purpose: '自检超硬上限' })
  assert.match(capDenied, /引擎检索硬上限：reverse_image 本图最多 2 次，已用 2 次/)
  assert.match(capDenied, /不可申请追加/)
  assert.match(await quota.execute({ action: 'approve', service: 'reverse_image', units: 1, note: '用户说：试图追加' }), /不允许追加额度/)
  assert.match(await quota.execute({ action: 'acquire', service: 'mystery', units: 1 }), /未知服务/)
  assert.match(await quota.execute({ action: 'start_image', title: '第二张' }), /今日图片任务已登记：img-\d+-3《第二张》（3\/10）/)
  for (let i = 4; i <= 10; i++) assert.match(await quota.execute({ action: 'start_image', title: `占位图 ${i}` }), /已登记/)
  const overImages = await quota.execute({ action: 'start_image', title: '第十一张' })
  assert.match(overImages, /配额拒绝：今日图片任务已达上限 10\/10/)
  assert.match(await quota.execute({ action: 'bogus' }), /无法执行：未知 action/)

  // 状态文件确实落盘（临时目录），并能从磁盘读回；真实用户目录不受影响。
  assert.equal(stateDir(), tempState)
  const quotaDisk = JSON.parse(await readFile(path.join(tempState, 'quota.json'), 'utf8'))
  assert.equal(quotaDisk.usage.streetview, 501)
  assert.equal(quotaDisk.usage.reverse_image, 2)
  assert.equal(quotaDisk.images.length, 10)
  assert.equal(quotaDisk.imageUsage[quotaDisk.images[1].id].streetview, 501)
  const ledgerDisk = JSON.parse(await readFile(path.join(tempState, 'ledger.json'), 'utf8'))
  assert.equal(ledgerDisk.cases.length, 1)
  assert.equal(ledgerDisk.cases[0].status, 'closed')
  assert.equal(ledgerDisk.cases[0].summary, '自检结束：仅验证结构，不代表真实定位。')

  // ---- 外部地理数据工具：用 mock fetch 验证真实 URL 用法、解析、本地存图与自动预占配额；不消耗任何真实网络额度 ----
  const originalPolicy = JSON.parse(await readFile(process.env.DSH_TUXUN_POLICY_FILE, 'utf8'))
  assert.equal(originalPolicy.services.geocode.enabled, true)
  assert.equal(originalPolicy.services.geocode.dailyLimit, 500)
  const geoDir = path.join(tempState, 'geo-artifacts')
  const geoAcquireLog = []
  const mockGeoTool = async (url, options = {}) => {
    const u = new URL(String(url))
    if (u.hostname === 'geocoding-api.open-meteo.com') {
      return new Response(JSON.stringify({
        results: [{ name: 'Interlaken', latitude: 46.6863, longitude: 7.8632, country: '瑞士', country_code: 'CH', admin1: '伯恩州', feature_code: 'PPLA3' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.hostname === 'api.bigdatacloud.net') {
      return new Response(JSON.stringify({
        countryName: '瑞士', countryCode: 'CH', continent: '欧洲', principalSubdivision: '伯恩州',
        principalSubdivisionCode: 'CH-BE', city: 'Interlaken', locality: 'Interlaken', postcode: '3800', latitude: 46.68, longitude: 7.86,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.hostname === 'api.open-meteo.com') {
      const count = u.searchParams.get('latitude').split(',').length
      return new Response(JSON.stringify({ elevation: [600, 610, 620, 590, 600, 610, 580, 590, 600].slice(0, count) }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    if (u.hostname === 'overpass.openstreetmap.fr') {
      const ql = decodeURIComponent(String(options.body).replace(/^data=/, ''))
      assert.match(ql, /way\(around:300,46\.6863,7\.8632\)\[highway\]/)
      assert.match(ql, /out tags geom 35/)
      return new Response(JSON.stringify({ elements: [
        { id: 11, type: 'way', center: { lat: 46.6864, lon: 7.8633 }, geometry: [{ lat: 46.6863, lon: 7.8627 }, { lat: 46.6863, lon: 7.8639 }], tags: { highway: 'residential', name: 'Höheweg', ref: 'K4', surface: 'asphalt' } },
        { id: 12, type: 'way', center: { lat: 46.6866, lon: 7.8636 }, geometry: [{ lat: 46.6860, lon: 7.8630 }, { lat: 46.6869, lon: 7.8642 }], tags: { highway: 'primary', name: 'Hauptstrasse', ref: 'A8', maxspeed: '80', bridge: 'yes' } },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.hostname === 'server.arcgisonline.com') {
      assert.equal(u.searchParams.get('format'), 'png')
      return new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    if (u.hostname === 'api.kartaview.org') {
      return new Response(JSON.stringify({ result: { data: [
        { id: 41, distance: 9.2, autoImgProcessingResult: 'BLURRED', imageLthUrl: 'https://cdn.example/k1l.jpg', heading: 90, shotDate: '2025-01-01' },
        { id: 42, distance: 15.4, autoImgProcessingResult: 'ORIGINAL', imageLthUrl: 'https://cdn.example/k2l.jpg', imageProcUrl: 'https://cdn.example/k2proc.jpg', heading: 180, shotDate: '2025-02-02' },
      ] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.hostname === 'cdn.example') {
      assert.equal(u.pathname, '/k2l.jpg')
      return new Response(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    throw new Error(`未预期的 mock URL：${url}`)
  }
  const mockAcquire = async ({ service }) => {
    geoAcquireLog.push(service)
    return { allowed: true, service, requested: 1, imageId: 'img-mock', usedToday: 1, dailyLimit: 500, usedByImage: 1, perImageLimit: 50 }
  }
  const mockDecorate = async text => `【时间提醒】${text}`
  const mockGeoTools = Object.fromEntries(createGeoTools({ fetchImpl: mockGeoTool, acquire: mockAcquire, decorate: mockDecorate, artifactDir: geoDir })
    .map(tool => [tool.name, tool]))
  const geocodeOut = await mockGeoTools.tuxun_geocode.execute({ action: 'search', query: 'Interlaken', count: 1, language: 'zh' })
  assert.match(geocodeOut, /^【时间提醒】地名检索：Interlaken/)
  assert.match(geocodeOut, /46\.6863, 7\.8632/)
  assert.equal(geoAcquireLog.at(-1), 'geocode')
  const reverseOut = await mockGeoTools.tuxun_geocode.execute({ action: 'reverse', latitude: 46.6863, longitude: 7.8632 })
  assert.match(reverseOut, /瑞士/)
  assert.match(reverseOut, /伯恩州/)
  assert.equal(geoAcquireLog.at(-1), 'geocode')
  const roadsOut = await mockGeoTools.tuxun_roads.execute({ latitude: 46.6863, longitude: 7.8632, observedAxes: '90,42', toleranceDeg: 5 })
  assert.match(roadsOut, /Höheweg/)
  assert.match(roadsOut, /\[K4\]/)
  assert.match(roadsOut, /Hauptstrasse/)
  assert.match(roadsOut, /桥/)
  assert.match(roadsOut, /最近路段走向 90°\/270°（轴线，正北顺时针）；最近点距 0 m/)
  assert.match(roadsOut, /最近路段走向 42°\/222°（轴线，正北顺时针）/)
  assert.match(roadsOut, /路网几何匹配（仅轴对齐）：观测无向轴线 90°、42°；容差 ±5°；在最近 2 条有走向道路中匹配 2\/2 → 轴对齐分 100\/100/)
  assert.match(roadsOut, /不含左右\/岔口夹角\/单行\/路面\/距离/)
  const roadsMiss = await mockGeoTools.tuxun_roads.execute({ latitude: 46.6863, longitude: 7.8632, observedAxes: '135', toleranceDeg: 5 })
  assert.match(roadsMiss, /匹配 0\/1 → 轴对齐分 0\/100/)
  assert.match(roadsMiss, /观测 135° → 最近候选路轴 90°（偏差 45\.0°，未匹配）/)
  assert.ok(geoAcquireLog.includes('road'))
  assert.equal(geoAcquireLog.at(-1), 'road')
  const terrainOut = await mockGeoTools.tuxun_terrain.execute({ latitude: 46.6863, longitude: 7.8632, radiusM: 800, steps: 3 })
  assert.match(terrainOut, /中心附近高程：600 m|最低 580 m/)
  assert.match(terrainOut, /最低 580 m/)
  assert.match(terrainOut, /近似坡度约 1\.8%/)
  assert.match(terrainOut, /八方位各自最大仰角：/)
  assert.match(terrainOut, /仰角最高采样点：/)
  assert.match(terrainOut, /视点取中心地面（eyeHeightM=0/)
  assert.equal(geoAcquireLog.at(-1), 'terrain')
  const satelliteOut = await mockGeoTools.tuxun_satellite.execute({ latitude: 46.6863, longitude: 7.8632, spanM: 700, size: 512 })
  const satellitePath = satelliteOut.match(/卫星影像已保存：([^\n]+)/)?.[1]
  assert.ok(satellitePath?.startsWith(geoDir), '卫星图应保存到注入的 artifactDir')
  assert.deepEqual([...await readFile(satellitePath)], [0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])
  assert.match(satelliteOut, /下一步：先看原图，再用 read_image 读取下面与疑点对应的自动裁片/)
  assert.match(satelliteOut, /自动裁切放大不可用|自动裁切放大（已随原图生成/)
  assert.equal(geoAcquireLog.at(-1), 'satellite')
  const streetOut = await mockGeoTools.tuxun_streetview.execute({ latitude: 46.6863, longitude: 7.8632 })
  assert.match(streetOut, /id 42/)
  assert.match(streetOut, /选中：下标 1，id 42/)
  assert.match(streetOut, /来自 imageLthUrl/)
  const streetPath = streetOut.match(/图片已保存：(.+?)（/)?.[1]
  assert.ok(streetPath?.startsWith(geoDir), '街景图应保存到注入的 artifactDir')
  assert.deepEqual([...await readFile(streetPath)], [0xff, 0xd8, 0xff, 0xe0, 0x00])
  assert.equal(geoAcquireLog.at(-1), 'streetview')
  const viewSample = path.join(geoDir, 'view-sample.png')
  // 有效的小 PNG：验证本地 Pillow 自动裁出四角+中心并放大（不联网、不计配额）。
  await writeFile(viewSample, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAARUlEQVR42u3PAQkAMAgAMH0QMxnH+G8hCFuD5XTFZS+OExAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQENjzAXEnAUYiSLXMAAAAAElFTkSuQmCC', 'base64'))
  const geoLogBeforeView = geoAcquireLog.length
  const viewOut = await mockGeoTools.tuxun_image_view.execute({ path: viewSample, region: 'auto', target: 512 })
  assert.match(viewOut, /自动裁切放大（源图 64×48/)
  assert.match(viewOut, /左上：.*\.png（280×208）/)
  assert.match(viewOut, /中心：.*\.png（256×192）/)
  assert.match(viewOut, /下一步：先看原图/)
  assert.equal(geoAcquireLog.length, geoLogBeforeView, '本地裁切不应登记外部配额')
  const customView = await mockGeoTools.tuxun_image_view.execute({ path: viewSample, region: 'center', target: 128, enhance: true })
  assert.match(customView, /局部裁切放大（中心，区域 25%\/25%\/75%\/75%；已做灰度自动对比度/)
  assert.match(await mockGeoTools.tuxun_image_view.execute({}), /无法执行：需要本地图片 path/)
  const geoCallsBeforeInvalid = geoAcquireLog.length
  assert.match(await mockGeoTools.tuxun_geocode.execute({ action: 'search' }), /无法执行：search 需要非空 query/)
  assert.equal(geoAcquireLog.length, geoCallsBeforeInvalid, '参数校验失败不能先扣配额')
  const deniedGeo = Object.fromEntries(createGeoTools({
    fetchImpl: mockGeoTool, acquire: async () => ({ allowed: false, reason: 'service_disabled', service: 'satellite' }), decorate: mockDecorate,
  }).map(tool => [tool.name, tool]))
  const deniedGeoOut = await deniedGeo.tuxun_satellite.execute({ latitude: 46.6, longitude: 7.8 })
  assert.match(deniedGeoOut, /^【时间提醒】配额闸门未放行：外部服务 satellite 已停用/)
  assert.ok(!deniedGeoOut.includes('已保存'))

  // ---- 百度识图反查（mock 上传/结果页/相似接口，不访问真实百度或浏览器） ----
  const revImage = path.join(geoDir, 'rev-sample.jpg')
  await writeFile(revImage, Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]))
  const revCards = [
    { cardName: 'cardHeader', tplData: { pano: { list: [{ subTitle: '埃菲尔铁塔' }] } } },
    { cardName: 'same', tplData: { list: [{ title: ['巴黎 · 埃菲尔铁塔'], url: 'https://travel.example/eiffel', website: '示例旅行', image_src: 'https://img.example/e.jpg' }] } },
    { cardName: 'simipic', tplData: { firstUrl: 'https://graph.baidu.com/ajax/pcsimi?token=fake' } },
  ]
  const revHtml = `<html><script>window.cardData = ${JSON.stringify(revCards)};</script></html>`
  const revCalls = []
  let revMint = 0
  const revAcquireLog = []
  const revFetch = async (url, options = {}) => {
    const target = String(url)
    revCalls.push(target)
    if (target.startsWith('https://graph.baidu.com/upload?uptime=')) {
      assert.equal(options.method, 'POST')
      assert.equal(options.headers['Acs-Token'], 'fake-acs-token')
      assert.equal(options.headers.Cookie, 'BAIDUID=fake')
      assert.ok(options.body instanceof FormData)
      return new Response(JSON.stringify({ status: 0, data: { url: 'https://graph.baidu.com/s?session_id=fake&sign=fake', sign: 'fake' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (target.startsWith('https://graph.baidu.com/s?')) {
      assert.equal(options.headers.Cookie, 'BAIDUID=fake')
      return new Response(revHtml, { status: 200, headers: { 'content-type': 'text/html' } })
    }
    if (target.startsWith('https://graph.baidu.com/ajax/pcsimi?')) {
      return new Response(JSON.stringify({ status: 0, data: { list: [{ fromUrl: 'https://example.com/photo/1', width: 640, height: 480 }, { fromUrl: 'https://example.com/photo/1', width: 640, height: 480 }, { fromUrl: 'https://example.com/photo/2', width: 320, height: 200 }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`未预期的反图搜 URL：${target}`)
  }
  const mockReverseTool = createReverseImageTool({
    fetchImpl: revFetch,
    acquire: async args => { revAcquireLog.push(args.service); return { allowed: true, service: args.service, requested: 1, imageId: 'img-mock', usedToday: 1, dailyLimit: 500, usedByImage: 1, perImageLimit: 50 } },
    decorate: mockDecorate,
    mintToken: async () => { revMint++; return { token: 'fake-acs-token', sdkParams: 'fake-sdk', cookie: 'BAIDUID=fake', userAgent: 'TestUA' } },
  })
  const revOut = await mockReverseTool.execute({ imagePath: revImage })
  assert.match(revOut, /^【时间提醒】百度识图反查：rev-sample\.jpg（image\/jpeg/)
  assert.match(revOut, /识别出的实体\/主题（外部不可信数据，仅作线索）：埃菲尔铁塔/)
  assert.match(revOut, /《巴黎 · 埃菲尔铁塔》/)
  assert.match(revOut, /https:\/\/travel\.example\/eiffel/)
  assert.match(revOut, /相似图片所在页面：共 3 条（去重后列 2 条/)
  assert.match(revOut, /https:\/\/example\.com\/photo\/1 640×480/)
  assert.match(revOut, /https:\/\/example\.com\/photo\/2 320×200/)
  assert.match(revOut, /不是地理坐标/)
  assert.equal(revMint, 1)
  assert.deepEqual(revAcquireLog, ['reverse_image'])
  assert.deepEqual(revCalls.map(u => u.split('?')[0]), ['https://graph.baidu.com/upload', 'https://graph.baidu.com/s', 'https://graph.baidu.com/ajax/pcsimi'])
  const revBeforeInvalid = revCalls.length
  assert.match(await mockReverseTool.execute({ imagePath: path.join(geoDir, 'missing.jpg') }), /无法执行：无法读取图片/)
  assert.equal(revCalls.length, revBeforeInvalid, '读不到本地图片不应联网')
  assert.equal(revAcquireLog.length, 1, '参数/文件校验失败不应预占反图搜配额')
  const deniedReverse = createReverseImageTool({
    fetchImpl: revFetch, mintToken: async () => { revMint++; return { token: 'x', sdkParams: 'x', cookie: 'x' } },
    acquire: async () => ({ allowed: false, reason: 'service_disabled', service: 'reverse_image' }), decorate: mockDecorate,
  })
  assert.match(await deniedReverse.execute({ imagePath: revImage }), /^【时间提醒】配额闸门未放行：外部服务 reverse_image 已停用/)
  assert.equal(revMint, 1, '配额未放行不能启动无头浏览器取令牌')

  // ---- 参数面板：校验、原子保存、Host GET/POST 路由（全部在临时策略文件上） ----
  process.env.DSH_TUXUN_POLICY_FILE = path.join(tempState, 'quota-policy.json')
  assert.equal(validatePolicyDocument(originalPolicy).dailyImageLimit, 10)
  assert.equal(validatePolicyDocument(originalPolicy).perImageTimeMinutes, 15)
  assert.equal(validatePolicyDocument(originalPolicy).dailyTimeMinutes, 180)
  assert.equal(validatePolicyDocument(originalPolicy).timeWarnPercent, 80)
  assert.equal(validatePolicyDocument(originalPolicy).enforceTimeBudget, false)
  assert.equal(validatePolicyDocument(originalPolicy).services.satellite.enabled, true)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, dailyImageLimit: 0 }), QuotaError)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, timezone: 'Not/A_Zone' }), /IANA 时区/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, services: { 'bad name': { dailyLimit: 1 } } }), /服务名/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, services: { satellite: { dailyLimit: 0 } } }), /dailyLimit/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, perImageFraction: 1.5 }), /perImageFraction/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, perImageTimeMinutes: 0 }), /perImageTimeMinutes/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, dailyTimeMinutes: 1441 }), /dailyTimeMinutes/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, timeWarnPercent: 49 }), /timeWarnPercent/)
  assert.throws(() => validatePolicyDocument({ ...originalPolicy, enforceTimeBudget: 'yes' }), /enforceTimeBudget/)
  assert.throws(() => validatePolicyDocument({
    ...originalPolicy, services: { satellite: { dailyLimit: 1, enabled: 'no' } },
  }), /enabled/)
  const savedPolicy = await savePolicyDocument({
    ...originalPolicy, dailyImageLimit: 11, perImageFraction: 0.2, note: '面板自检',
  })
  assert.equal(savedPolicy.dailyImageLimit, 11)
  assert.equal((await readPolicyDocument()).note, '面板自检')
  await assert.rejects(savePolicyDocument({ ...originalPolicy, dailyImageLimit: 0 }), QuotaError)
  assert.equal((await readPolicyDocument()).dailyImageLimit, 11, '非法保存不能覆盖旧策略')

  let configHandler
  let routePath
  const disposeConfigRoute = registerConfigRoute({
    webServer: { register(route) { configHandler = route.handler; routePath = route.path; return () => {} } },
  })
  assert.equal(routePath, CONFIG_PATH)
  assert.equal(typeof disposeConfigRoute, 'function')
  async function callRoute(method, body) {
    return await new Promise((resolve, reject) => {
      const req = body === undefined
        ? { method }
        : Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method })
      const res = {
        status: 0, headers: {},
        setHeader(name, value) { this.headers[String(name).toLowerCase()] = value },
        writeHead(status, headers) { this.status = status; this.headers = headers },
        end(chunk) { resolve({ status: this.status, json: JSON.parse(String(chunk)) }) },
      }
      Promise.resolve(configHandler(req, res)).catch(reject)
    })
  }
  const got = await callRoute('GET')
  assert.equal(got.status, 200)
  assert.equal(got.json.ok, true)
  assert.equal(got.json.policy.dailyImageLimit, 11)
  assert.equal(got.json.status.services.satellite.dailyLimit, 500)
  const posted = await callRoute('POST', { ...got.json.policy, dailyImageLimit: 12, perImageFraction: 0.1, timezone: 'Asia/Tokyo' })
  assert.equal(posted.status, 200)
  assert.equal(posted.json.policy.dailyImageLimit, 12)
  assert.equal(posted.json.policy.timezone, 'Asia/Tokyo')
  assert.equal((await readPolicyDocument()).dailyImageLimit, 12)
  const refused = await callRoute('POST', { ...got.json.policy, perImageFraction: 0 })
  assert.equal(refused.status, 400)
  assert.equal(refused.json.ok, false)
  assert.equal((await readPolicyDocument()).dailyImageLimit, 12)
  const methodNotAllowed = await callRoute('DELETE')
  assert.equal(methodNotAllowed.status, 405)
  disposeConfigRoute()
  delete process.env.DSH_TUXUN_POLICY_FILE

  // ---- 时间预算（0.26.0 起仅提醒收敛，不禁用工具）/ 服务停用 / finish_image（隔离策略与状态文件） ----
  const timeState = path.join(tempState, 'time-state')
  const timePolicyFile = path.join(tempState, 'time-policy.json')
  await writeFile(timePolicyFile, JSON.stringify({
    ...originalPolicy, perImageTimeMinutes: 1, dailyTimeMinutes: 2, timeWarnPercent: 80, enforceTimeBudget: true,
  }))
  process.env.DSH_TUXUN_STATE_DIR = timeState
  process.env.DSH_TUXUN_POLICY_FILE = timePolicyFile
  const tq = registered.get('tuxun_quota')
  const timeStarted = await tq.execute({ action: 'start_image', title: '时间预算自检' })
  assert.match(timeStarted, /今日图片任务已登记：img-\d+-1《时间预算自检》（1\/10）/)
  assert.match(timeStarted, /时间预算（软提醒，到点不禁用工具）：本图已用 0\.0\/1 分钟/)
  const timeQuotaFile = path.join(timeState, 'quota.json')
  let timeQuotaDisk = JSON.parse(await readFile(timeQuotaFile, 'utf8'))
  timeQuotaDisk.images[0].startedAt = new Date(Date.now() - 50_000).toISOString()
  await writeFile(timeQuotaFile, JSON.stringify(timeQuotaDisk, null, 2))
  const warningStatus = await tq.execute({ action: 'status' })
  assert.match(warningStatus, /本图已用 0\.[5-9]\/1 分钟/)
  assert.match(warningStatus, /时间预算接近上限/)
  assert.match(await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '到点前允许' }), /配额允许/)
  timeQuotaDisk = JSON.parse(await readFile(timeQuotaFile, 'utf8'))
  assert.equal(timeQuotaDisk.usage.road, 1)
  timeQuotaDisk.images[0].startedAt = new Date(Date.now() - 61_000).toISOString()
  await writeFile(timeQuotaFile, JSON.stringify(timeQuotaDisk, null, 2))
  const timeAllowed = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '到点后仅提醒、不拒绝' })
  assert.match(timeAllowed, /配额允许/)
  assert.match(timeAllowed, /【本图时间预算到点·仅提醒】/)
  assert.match(timeAllowed, /所有工具仍可用，但请尽快收敛/)
  timeQuotaDisk = JSON.parse(await readFile(timeQuotaFile, 'utf8'))
  assert.equal(timeQuotaDisk.usage.road, 2, '时间到点不禁用工具，正常登记用量')
  const searchWithBudget = await registered.get('tuxun_kb_search').execute({ query: '日本 电线杆', limit: 1 })
  assert.match(searchWithBudget, /时间预算（软提醒，到点不禁用工具）：本图已用/)
  assert.match(searchWithBudget, /【本图时间预算到点·仅提醒】/)
  const beforeDaily = await readPolicyDocument()
  await savePolicyDocument({ ...beforeDaily, perImageTimeMinutes: 3, dailyTimeMinutes: 1 })
  const dailyTimeAllowed = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '每日到点仅提醒' })
  assert.match(dailyTimeAllowed, /配额允许/)
  assert.match(dailyTimeAllowed, /【今日时间预算到点·仅提醒】/)
  assert.match(dailyTimeAllowed, /今日累计 1\.0\/1 分钟/)
  const beforeRelax = await readPolicyDocument()
  await savePolicyDocument({ ...beforeRelax, enforceTimeBudget: true })
  assert.match(await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '旧字段 true 也仅提醒' }), /配额允许/)
  const beforeDisable = await readPolicyDocument()
  await savePolicyDocument({
    ...beforeDisable,
    services: { ...beforeDisable.services, road: { ...beforeDisable.services.road, enabled: false } },
  })
  const disabledOut = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '停用服务不扣' })
  assert.match(disabledOut, /已停用；未扣额度、未发请求/)
  assert.match(disabledOut, /时间预算（软提醒，到点不禁用工具）/)
  let timeAfter = await getQuotaStatus()
  assert.equal(timeAfter.services.road.usedToday, 4)
  assert.equal(timeAfter.timeBudget.enforce, false)
  assert.equal(timeAfter.services.road.enabled, false)
  assert.match(await tq.execute({ action: 'finish_image' }), /本图计时已结束/)
  assert.match(await tq.execute({ action: 'finish_image' }), /没有正在计时的图片任务/)
  timeAfter = await getQuotaStatus()
  assert.equal(timeAfter.activeImage, null)
  assert.equal(timeAfter.timeBudget.active, false)
  timeQuotaDisk = JSON.parse(await readFile(timeQuotaFile, 'utf8'))
  assert.ok(timeQuotaDisk.images[0].endedAt, 'finish_image 应写入 endedAt')
  process.env.DSH_TUXUN_STATE_DIR = tempState
  delete process.env.DSH_TUXUN_POLICY_FILE

  console.log(JSON.stringify({
    ok: true,
    docs: kb.docs.length,
    readable: readable.length,
    unavailable: unavailable.length,
    fuzzyTop: fuzzy.hits[0].title,
    tools: [...registered.keys()],
    commands: [...registeredCommands.keys()],
    searchChecks: {
      modes: ['smart', 'all', 'phrase', 'regex', 'title'],
      fuzzyQuality: fuzzy.quality.level,
      weakFallback: noisy.fallback.recommended,
    },
    quotaChecks: { geoUnlimitedRecorded: 501, reverseImageHardCap: 2, imageLimit: 10 },
    ledgerChecks: { hypotheses: exported.hypotheses.length, evidence: exported.evidence.length },
    geoChecks: {
      tools: Object.keys(mockGeoTools), autoReserved: geoAcquireLog,
      satelliteSaved: Boolean(satellitePath), streetSaved: Boolean(streetPath),
    },
    panelChecks: { saved: 12, routeGet: got.status, routePost: posted.status, routeRefused: refused.status },
    timeChecks: {
      defaultPerImageMinutes: 15, defaultDailyMinutes: 180, warnPercent: 80,
      perImageRemindsOnly: true, dailyRemindsOnly: true, usageAfterReminder: 2, usageAfterRelax: 3,
      serviceDisabledRefused: true, finishClearsActive: true,
    },
  }))
} finally {
  await rm(tempState, { recursive: true, force: true })
}
