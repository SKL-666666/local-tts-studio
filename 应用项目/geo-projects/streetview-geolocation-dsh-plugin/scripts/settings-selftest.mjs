#!/usr/bin/env node
/**
 * 简版设置 / 每题工具调用上限 / 动态补充提示词自检。
 * 不连 DSH、不读写真实用户状态：策略与配额状态都指向临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  checkToolCallBudget, formatQuotaStatus, formatTimeNotice, formatToolBudgetDenial, getQuotaStatus, readPolicyDocument, readSupplementPrompt,
  savePolicyDocument, startImage, validatePolicyDocument,
} from '../src/quota.js'
import { registerRuntimeControls, tools } from '../src/index.js'

const root = path.resolve(import.meta.dirname, '..')
const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-settings-'))
process.env.DSH_TUXUN_STATE_DIR = path.join(temp, 'state')
process.env.DSH_TUXUN_POLICY_FILE = path.join(temp, 'quota-policy.json')
const original = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))

try {
  assert.equal(tools.length, 14, '应保留原有 14 个工具')

  // 1) 新字段校验与默认值
  const { toolCallLimit: _ignoredLimit, customPrompt: _ignoredPrompt, ...oldPolicy } = original
  const defaults = validatePolicyDocument(oldPolicy)
  assert.equal(defaults.toolCallLimit, 40, '旧策略缺 toolCallLimit 时默认 40')
  assert.equal(defaults.maxWebSearchPerImage, 6, '旧策略缺 maxWebSearchPerImage 时默认 6')
  assert.equal(defaults.maxReverseImagePerImage, 2, '旧策略缺 maxReverseImagePerImage 时默认 2')
  assert.equal(defaults.customPrompt, '', '旧策略缺 customPrompt 时默认空')
  for (const bad of [0, 501, 1.5, 'many']) {
    assert.throws(() => validatePolicyDocument({ ...original, toolCallLimit: bad }), /toolCallLimit/)
  }
  assert.throws(() => validatePolicyDocument({ ...original, customPrompt: 42 }), /customPrompt/)
  assert.throws(() => validatePolicyDocument({ ...original, customPrompt: '字'.repeat(4001) }), /customPrompt/)
  for (const bad of [-1, 51, 1.5, 'many']) {
    assert.throws(() => validatePolicyDocument({ ...original, maxWebSearchPerImage: bad }), /maxWebSearchPerImage/)
  }
  for (const bad of [-1, 21, 1.5, 'many']) {
    assert.throws(() => validatePolicyDocument({ ...original, maxReverseImagePerImage: bad }), /maxReverseImagePerImage/)
  }

  // 2) 原子保存并从策略文件动态读取补充提示词
  const saved = await savePolicyDocument({
    ...original, toolCallLimit: 3, customPrompt: '  优先读路牌文字；结论先给。  ',
  })
  assert.equal(saved.toolCallLimit, 3)
  assert.equal(saved.customPrompt, '优先读路牌文字；结论先给。')
  assert.equal((await readPolicyDocument()).toolCallLimit, 3)
  assert.equal(readSupplementPrompt(), '优先读路牌文字；结论先给。')

  // 3) 工具调用计数：开案前不计；开案后非书签工具每次计 1；书签工具豁免
  const before = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(before.allowed, true)
  assert.equal(before.counted, false)
  assert.equal((await getQuotaStatus()).imagesUsed, 0, '开案前检查不应创建图片任务')
  const started = await startImage({ title: '每题预算自检' })
  assert.equal(started.allowed, true)
  for (let i = 1; i <= 3; i++) {
    const counted = await checkToolCallBudget({ toolName: 'web_search' })
    assert.equal(counted.allowed, true)
    assert.equal(counted.counted, true)
    assert.equal(counted.used, i)
  }
  for (const exempt of ['tuxun_ledger', 'tuxun_quota']) {
    const result = await checkToolCallBudget({ toolName: exempt })
    assert.equal(result.allowed, true, exempt + ' 到限后仍可查看/整理')
    assert.equal(result.counted, false, exempt + ' 不计次')
  }
  const exceeded = await checkToolCallBudget({ toolName: 'web_fetch' })
  assert.equal(exceeded.allowed, false)
  assert.equal(exceeded.reason, 'tool_call_limit_exhausted')
  assert.equal(exceeded.used, 3)
  assert.equal(exceeded.limit, 3)
  const status = await getQuotaStatus()
  assert.equal(status.timeBudget.toolCallsUsed, 3)
  assert.equal(status.timeBudget.toolCallLimit, 3)
  assert.equal(status.timeBudget.toolCallsRemaining, 0)
  assert.equal(status.timeBudget.toolCallLevel, 'reached')
  const notice = formatTimeNotice(status.timeBudget)
  assert.match(notice, /工具调用：本图已用 3\/3 次（余 0）/)
  assert.match(notice, /【本图工具调用次数已达上限】/)

  // 4) 墙钟到点后所有非书签工具被拒；仅账本/配额查看可继续
  await savePolicyDocument({
    ...original, perImageTimeMinutes: 1, dailyTimeMinutes: 5, toolCallLimit: 10, customPrompt: '先文字后地图',
  })
  const quotaStateFile = path.join(process.env.DSH_TUXUN_STATE_DIR, 'quota.json')
  let disk = JSON.parse(await readFile(quotaStateFile, 'utf8'))
  disk.images[0].startedAt = new Date(Date.now() - 61_000).toISOString()
  await writeFile(quotaStateFile, JSON.stringify(disk, null, 2))
  const timeDenied = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(timeDenied.allowed, false)
  assert.equal(timeDenied.reason, 'per_image_time_exhausted')
  assert.equal((await checkToolCallBudget({ toolName: 'tuxun_ledger' })).allowed, true)

  // 5) 运行期钩子：pre-execute 真正阻断；动态系统提示段按最新策略读取、清除后返回空
  let preExecute
  let sectionOptions
  const disposers = []
  const mockCtx = {
    on(event, handler) {
      assert.equal(event, 'tools/pre-execute')
      preExecute = handler
      return () => {}
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['systemPrompt'])
      callback({
        systemPrompt: {
          section(options) {
            sectionOptions = options
            return () => {}
          },
        },
      })
    },
  }
  registerRuntimeControls(mockCtx)
  assert.equal(typeof preExecute, 'function')
  assert.equal(sectionOptions.name, 'tuxun:user-supplement')
  assert.equal(sectionOptions.order, 10300)
  assert.equal(sectionOptions.interpolate, false)
  assert.match(sectionOptions.text(), /先文字后地图/)
  let nextCount = 0
  const blockedTime = await preExecute({ name: 'web_search' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(blockedTime.kind, 'deny')
  assert.match(blockedTime.reason, /图寻时间闸门/)
  assert.equal(nextCount, 0, '被闸门拦截时不得进入 next()/工具执行')
  assert.equal((await preExecute({ name: 'tuxun_ledger' }, async () => { nextCount++; return { kind: 'allow' } })).kind, 'allow')
  assert.equal(nextCount, 1, '书签工具应豁免并进入 next()')

  // 放宽时间后用掉剩余第 4 次额度，验证钩子在次数到限后拒绝真实调用
  await savePolicyDocument({ ...original, toolCallLimit: 4, customPrompt: '新的补充要求' })
  const allowedByHook = await preExecute({ name: 'tuxun_kb_search' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(allowedByHook.kind, 'allow')
  assert.equal(nextCount, 2)
  const blockedByCount = await preExecute({ name: 'tuxun_kb_read' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(blockedByCount.kind, 'deny')
  assert.match(blockedByCount.reason, /本图工具调用已达上限（4\/4 次）/)
  assert.equal(nextCount, 2, '次数到限后不得执行下一次工具')
  assert.match(sectionOptions.text(), /新的补充要求/)
  await savePolicyDocument({ ...original, customPrompt: '' })
  assert.equal(sectionOptions.text(), '', '清除补充提示词后动态段应返回空')

  // 6) 视觉优先专项闸门：普通外搜与反向图搜分开计次，到限拒绝且不消耗总工具额度
  await savePolicyDocument({
    ...original, perImageTimeMinutes: 15, dailyTimeMinutes: 180, toolCallLimit: 30,
    maxWebSearchPerImage: 2, maxReverseImagePerImage: 1, customPrompt: '',
  })
  await startImage({ title: '视觉优先专项预算自检' })
  assert.equal((await checkToolCallBudget({ toolName: 'web_search' })).webSearchUsed, 1)
  assert.equal((await checkToolCallBudget({ toolName: 'web_fetch' })).webSearchUsed, 2)
  const webDenied = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(webDenied.allowed, false)
  assert.equal(webDenied.reason, 'web_search_limit_exhausted')
  assert.match(formatToolBudgetDenial(webDenied), /本图普通联网搜索\/网页读取已达上限（2\/2 次）/)
  assert.equal(formatToolBudgetDenial(webDenied).includes('未执行'), true)
  // 到达外搜上限不影响读图、知识库、地理数据；也不把被拒绝的尝试计入总次数
  assert.equal((await checkToolCallBudget({ toolName: 'tuxun_image_view' })).allowed, true)
  assert.equal((await checkToolCallBudget({ toolName: 'tuxun_kb_search' })).allowed, true)
  assert.equal((await checkToolCallBudget({ toolName: 'tuxun_roads' })).allowed, true)
  assert.equal((await checkToolCallBudget({ toolName: 'tuxun_reverse_image' })).reverseImageUsed, 1)
  const reverseDenied = await checkToolCallBudget({ toolName: 'tuxun_reverse_image' })
  assert.equal(reverseDenied.allowed, false)
  assert.equal(reverseDenied.reason, 'reverse_image_limit_exhausted')
  assert.match(formatToolBudgetDenial(reverseDenied), /本图反向图搜已达上限（1\/1 次）/)
  const searchStatus = await getQuotaStatus()
  assert.equal(searchStatus.timeBudget.webSearchUsed, 2)
  assert.equal(searchStatus.timeBudget.reverseImageUsed, 1)
  assert.equal(searchStatus.timeBudget.toolCallsUsed, 6, '被专项闸门拒绝的调用不计入总工具次数')
  const searchNotice = formatTimeNotice(searchStatus.timeBudget)
  assert.match(searchNotice, /联网搜索：2\/2 次（余 0）/)
  assert.match(searchNotice, /反向图搜：1\/1 次（余 0）/)
  assert.match(searchNotice, /停止 web_search\/web_fetch/)
  assert.match(formatQuotaStatus(searchStatus), /普通联网搜索\/网页读取合计 2 次、反向图搜 1 次/)

  console.log(JSON.stringify({
    ok: true,
    tools: tools.length,
    defaultToolCallLimit: defaults.toolCallLimit,
    countedUpToLimit: exceeded.used,
    exemptBookkeeping: true,
    timeGateBlocksTools: true,
    dynamicPromptOrder: sectionOptions.order,
    dynamicPromptCleared: true,
    webSearchLimit: defaults.maxWebSearchPerImage,
    reverseImageLimit: defaults.maxReverseImagePerImage,
    visualPriorityGate: true,
  }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
