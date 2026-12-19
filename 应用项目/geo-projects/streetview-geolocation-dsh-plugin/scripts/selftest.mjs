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
import * as plugin from '../src/index.js'
import { QuotaError, getQuotaStatus, readPolicyDocument, savePolicyDocument, validatePolicyDocument } from '../src/quota.js'
import { stateDir } from '../src/storage.js'

const root = path.resolve(import.meta.dirname, '..')
const tempState = await mkdtemp(path.join(os.tmpdir(), 'tuxun-selftest-'))
process.env.DSH_TUXUN_STATE_DIR = tempState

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
    /1\. 分析图片[\s\S]*?2\. 引擎搜索[\s\S]*?3\. 调用知识库[\s\S]*?4\. 查询数据[\s\S]*?5\. 确定位置/,
  )
  assert.match(patch, /至少落到一级行政区\/地级市[\s\S]*?100 米内范围[\s\S]*?10 米级/)
  assert.equal(plugin.name, 'dsh-tuxun-knowledge')
  assert.deepEqual(plugin.inject, ['tools'])
  const expectedTools = ['tuxun_kb_search', 'tuxun_kb_read', 'tuxun_kb_catalog', 'tuxun_ledger', 'tuxun_quota']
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
  assert.match(missingText, /tuxun_quota/)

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
  await ledger.execute({ action: 'add_hypothesis', label: '马来半岛', level: '中观' })
  await ledger.execute({ action: 'add_hypothesis', label: '日本', level: '宏观' })
  const added = await ledger.execute({
    action: 'add_evidence',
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
  assert.match(added, /支持 1 \/ 反对 0/)
  const conflict = await ledger.execute({
    action: 'add_evidence', claim: '不应成功的自相矛盾证据', supports: ['马来半岛'], rejects: ['h1'],
  })
  assert.match(conflict, /无法执行：同一证据不能同时支持与反对同一候选/)
  const auto = await ledger.execute({
    action: 'add_evidence', claim: '右舵左行', supports: ['泰国', '马来西亚'], reliability: '高',
  })
  assert.match(auto, /自动登记了未分层候选/)
  assert.match(auto, /h3/)
  await ledger.execute({ action: 'update_evidence', id: 'e1', reliability: '高', context: '裁切图，右半可见' })
  await ledger.execute({ action: 'update_hypothesis', label: '泰国', status: 'rejected', note: '自检演示' })
  await ledger.execute({ action: 'add_next_check', text: '查知识库：马来西亚 电线杆' })
  const statusText = await ledger.execute({ action: 'status' })
  assert.match(statusText, /裁切图，右半可见/)
  assert.match(statusText, /支持：马来半岛；反对：日本/)
  assert.match(statusText, /待确认（1）/)
  assert.match(statusText, /泰国/)
  const exported = JSON.parse(await ledger.execute({ action: 'export' }))
  assert.equal(exported.evidence.length, 2)
  assert.equal(exported.hypotheses.length, 4)
  const closed = await ledger.execute({ action: 'close', summary: '自检结束：仅验证结构，不代表真实定位。' })
  assert.match(closed, /案件已封存/)
  assert.equal(await ledger.execute({ action: 'export' }), '当前没有进行中的案件。')
  assert.match(await ledger.execute({ action: 'bogus' }), /未知 action/)

  // 配额：open 已自动登记第 1 张图（img-...-1），封案会结束该图计时；再显式开配额自检图。
  // 每日 500 次/服务，每图 50 次。
  // 1) 恰用满本图默认额度 50 → 允许；2) 第 51 次 → 需用户批准，且不扣额度；
  // 3) approve 后第 51 次 → 允许；4) 新图一次要 450 → 超当日 500，拒绝。
  const qStatus0 = await quota.execute({ action: 'status' })
  assert.match(qStatus0, /今日图片任务：1\/10；暂无当前图片/)
  assert.match(qStatus0, /时间预算：单图 15 分钟；今日 \d+\.\d\/180 分钟/)
  assert.match(qStatus0, /satellite（卫星\/航拍影像，次查询）：今日 0\/500；本图 —/)
  assert.match(await quota.execute({ action: 'start_image', title: '配额自检图' }), /今日图片任务已登记：img-\d+-2《配额自检图》（2\/10）/)
  assert.match(await quota.execute({ action: 'status' }), /satellite（卫星\/航拍影像，次查询）：今日 0\/500；本图 0\/50/)
  assert.match(await quota.execute({ action: 'acquire', service: 'streetview', units: 50, purpose: '自检用满单图额度' }), /配额允许/)
  const denied = await quota.execute({ action: 'acquire', service: 'streetview', units: 1, purpose: '自检超额' })
  assert.match(denied, /配额闸门暂停/)
  assert.match(denied, /本图已用 50\/50/)
  assert.match(denied, /尚未扣额度/)
  assert.match(await quota.execute({ action: 'approve', service: 'streetview', units: 1, note: '   ' }), /无法执行：approve 必须填写 note/)
  assert.match(await quota.execute({ action: 'approve', service: 'streetview', units: 1, note: '用户说：同意多用一次' }), /已登记用户批准/)
  const approvedCall = await quota.execute({ action: 'acquire', service: 'streetview', units: 1, purpose: '自检经批准的超额' })
  assert.match(approvedCall, /配额允许/)
  assert.match(approvedCall, /本图 51\/50\+已批 1/)
  assert.match(await quota.execute({ action: 'acquire', service: 'mystery', units: 1 }), /未知服务/)
  assert.match(await quota.execute({ action: 'start_image', title: '第二张' }), /今日图片任务已登记：img-\d+-3《第二张》（3\/10）/)
  const dailyDenied = await quota.execute({ action: 'acquire', service: 'streetview', units: 450 })
  assert.match(dailyDenied, /今日总额度不足/)
  assert.match(dailyDenied, /今日已用 51\/500/)
  for (let i = 4; i <= 10; i++) assert.match(await quota.execute({ action: 'start_image', title: `占位图 ${i}` }), /已登记/)
  const overImages = await quota.execute({ action: 'start_image', title: '第十一张' })
  assert.match(overImages, /配额拒绝：今日图片任务已达上限 10\/10/)
  assert.match(await quota.execute({ action: 'bogus' }), /无法执行：未知 action/)

  // 状态文件确实落盘（临时目录），并能从磁盘读回；真实用户目录不受影响。
  assert.equal(stateDir(), tempState)
  const quotaDisk = JSON.parse(await readFile(path.join(tempState, 'quota.json'), 'utf8'))
  assert.equal(quotaDisk.usage.streetview, 51)
  assert.equal(quotaDisk.images.length, 10)
  assert.equal(quotaDisk.imageUsage[quotaDisk.images[1].id].streetview, 51)
  const ledgerDisk = JSON.parse(await readFile(path.join(tempState, 'ledger.json'), 'utf8'))
  assert.equal(ledgerDisk.cases.length, 1)
  assert.equal(ledgerDisk.cases[0].status, 'closed')
  assert.equal(ledgerDisk.cases[0].summary, '自检结束：仅验证结构，不代表真实定位。')

  // ---- 参数面板：校验、原子保存、Host GET/POST 路由（全部在临时策略文件上） ----
  const originalPolicy = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))
  process.env.DSH_TUXUN_POLICY_FILE = path.join(tempState, 'quota-policy.json')
  assert.equal(validatePolicyDocument(originalPolicy).dailyImageLimit, 10)
  assert.equal(validatePolicyDocument(originalPolicy).perImageTimeMinutes, 15)
  assert.equal(validatePolicyDocument(originalPolicy).dailyTimeMinutes, 180)
  assert.equal(validatePolicyDocument(originalPolicy).timeWarnPercent, 80)
  assert.equal(validatePolicyDocument(originalPolicy).enforceTimeBudget, true)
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

  // ---- 时间预算 / 到点闸门 / 服务停用 / finish_image（隔离策略与状态文件） ----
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
  assert.match(timeStarted, /时间预算：本图已用 0\.0\/1 分钟/)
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
  const timeDenied = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '到点后拒绝' })
  assert.match(timeDenied, /配额闸门暂停（时间预算到点）/)
  assert.match(timeDenied, /尚未扣额度、也未发请求/)
  assert.match(timeDenied, /【本图时间预算到点】/)
  timeQuotaDisk = JSON.parse(await readFile(timeQuotaFile, 'utf8'))
  assert.equal(timeQuotaDisk.usage.road, 1, '时间到点被拒不扣额度')
  const searchWithBudget = await registered.get('tuxun_kb_search').execute({ query: '日本 电线杆', limit: 1 })
  assert.match(searchWithBudget, /时间预算：本图已用/)
  assert.match(searchWithBudget, /【本图时间预算到点】/)
  const beforeDaily = await readPolicyDocument()
  await savePolicyDocument({ ...beforeDaily, perImageTimeMinutes: 3, dailyTimeMinutes: 1 })
  const dailyTimeDenied = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '每日到点拒绝' })
  assert.match(dailyTimeDenied, /配额闸门暂停（今日时间预算到点）/)
  assert.match(dailyTimeDenied, /今日累计已用 1\.0\/1 分钟/)
  const beforeRelax = await readPolicyDocument()
  await savePolicyDocument({ ...beforeRelax, enforceTimeBudget: false })
  assert.match(await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '关闭闸门仅提醒' }), /配额允许/)
  const beforeDisable = await readPolicyDocument()
  await savePolicyDocument({
    ...beforeDisable,
    services: { ...beforeDisable.services, road: { ...beforeDisable.services.road, enabled: false } },
  })
  const disabledOut = await tq.execute({ action: 'acquire', service: 'road', units: 1, purpose: '停用服务不扣' })
  assert.match(disabledOut, /已停用；未扣额度、未发请求/)
  assert.match(disabledOut, /【今日时间预算到点·仅提醒】/)
  let timeAfter = await getQuotaStatus()
  assert.equal(timeAfter.services.road.usedToday, 2)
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
    quotaChecks: { perImageBase: 50, approvedExtra: 1, dailyUsed: 51, dailyLimit: 500, imageLimit: 10 },
    ledgerChecks: { hypotheses: exported.hypotheses.length, evidence: exported.evidence.length },
    panelChecks: { saved: 12, routeGet: got.status, routePost: posted.status, routeRefused: refused.status },
    timeChecks: {
      defaultPerImageMinutes: 15, defaultDailyMinutes: 180, warnPercent: 80,
      perImageGateSeconds: 60, dailyGateSeconds: 60, usageAfterDenied: 1, usageAfterRelax: 2,
      serviceDisabledRefused: true, finishClearsActive: true,
    },
  }))
} finally {
  await rm(tempState, { recursive: true, force: true })
}
