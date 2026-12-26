#!/usr/bin/env node
/**
 * 简版设置 / 每题普通工具调用上限 / 地理实测豁免 / 动态补充提示词自检。
 * 不连 DSH、不读写真实用户状态：策略与配额状态都指向临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  checkToolCallBudget, formatTimeNotice, getQuotaStatus, readPolicyDocument, readSupplementPrompt,
  savePolicyDocument, startImage, validatePolicyDocument,
} from '../src/quota.js'
import { registerRuntimeControls, tools } from '../src/index.js'

const root = path.resolve(import.meta.dirname, '..')
const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-settings-'))
process.env.DSH_TUXUN_STATE_DIR = path.join(temp, 'state')
process.env.DSH_TUXUN_POLICY_FILE = path.join(temp, 'quota-policy.json')
const original = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))

try {
  assert.equal(tools.length, 19, '应保留 15 个既有工具并新增地理缓存、调查计划器、视觉辅助、线索图谱')

  // 1) 新字段校验与默认值
  const { toolCallLimit: _ignoredLimit, customPrompt: _ignoredPrompt, ...oldPolicy } = original
  const defaults = validatePolicyDocument(oldPolicy)
  assert.equal(defaults.toolCallLimit, 0, '旧策略缺 toolCallLimit 时默认 0=不设次数上限，避免固定门槛打断推理')
  assert.equal(defaults.customPrompt, '', '旧策略缺 customPrompt 时默认空')
  for (const bad of [-1, 501, 1.5, 'many']) {
    assert.throws(() => validatePolicyDocument({ ...original, toolCallLimit: bad }), /toolCallLimit/)
  }
  assert.throws(() => validatePolicyDocument({ ...original, customPrompt: 42 }), /customPrompt/)
  assert.throws(() => validatePolicyDocument({ ...original, customPrompt: '字'.repeat(4001) }), /customPrompt/)

  // 2) 原子保存并从策略文件动态读取补充提示词
  const saved = await savePolicyDocument({
    ...original, toolCallLimit: 3, customPrompt: '  优先读路牌文字；结论先给。  ',
  })
  assert.equal(saved.toolCallLimit, 3)
  assert.equal(saved.customPrompt, '优先读路牌文字；结论先给。')
  assert.equal((await readPolicyDocument()).toolCallLimit, 3)
  assert.equal(readSupplementPrompt(), '优先读路牌文字；结论先给。')

  // 3) 工具调用计数：开案前不计；开案后普通工具每次计 1；书签与地理实测工具豁免
  const before = await checkToolCallBudget({ toolName: 'ordinary_external_tool' })
  assert.equal(before.allowed, true)
  assert.equal(before.counted, false)
  assert.equal((await getQuotaStatus()).imagesUsed, 0, '开案前检查不应创建图片任务')
  const started = await startImage({ title: '每题预算自检' })
  assert.equal(started.allowed, true)
  for (let i = 1; i <= 3; i++) {
    const counted = await checkToolCallBudget({ toolName: 'ordinary_external_tool' })
    assert.equal(counted.allowed, true)
    assert.equal(counted.counted, true)
    assert.equal(counted.used, i)
  }
  for (const exempt of ['tuxun_ledger', 'tuxun_quota', 'tuxun_kb_search', 'tuxun_satellite', 'tuxun_roads', 'tuxun_terrain', 'tuxun_measure', 'tuxun_streetview', 'tuxun_landmarks']) {
    const result = await checkToolCallBudget({ toolName: exempt })
    assert.equal(result.allowed, true, exempt + ' 到限后仍可查看/整理')
    assert.equal(result.counted, false, exempt + ' 不计次')
  }
  const exceeded = await checkToolCallBudget({ toolName: 'ordinary_external_tool' })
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
  assert.match(notice, /工具调用：本图已用 3 次（上限 3 次，余 0 次）/)
  assert.match(notice, /【用户自行设置了普通工具调用上限并已到达】/)

  // 4) 0.26.0：墙钟到点只提醒收敛，不禁用任何工具
  await savePolicyDocument({
    ...original, perImageTimeMinutes: 1, dailyTimeMinutes: 5, toolCallLimit: 10, customPrompt: '先文字后地图',
  })
  const quotaStateFile = path.join(process.env.DSH_TUXUN_STATE_DIR, 'quota.json')
  let disk = JSON.parse(await readFile(quotaStateFile, 'utf8'))
  disk.images[0].startedAt = new Date(Date.now() - 61_000).toISOString()
  await writeFile(quotaStateFile, JSON.stringify(disk, null, 2))
  const timeAllowed = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(timeAllowed.allowed, true)
  assert.equal(timeAllowed.reason, 'engine_search_metered')
  assert.match(formatTimeNotice(timeAllowed.timeBudget), /【本图时间预算到点·仅提醒】/)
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
  const allowedTime = await preExecute({ name: 'tuxun_ledger' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(allowedTime.kind, 'allow')
  assert.equal(nextCount, 1, '时间到点不禁用工具，书签工具直接进入 next()')
  assert.equal((await preExecute({ name: 'tuxun_enum' }, async () => { nextCount++; return { kind: 'allow' } })).kind, 'allow')
  assert.equal(nextCount, 2, '时间到点后普通工具仍可执行')

  // 放宽时间后用掉剩余第 4 次额度，验证钩子在次数到限后拒绝真实调用
  await savePolicyDocument({ ...original, toolCallLimit: 4, customPrompt: '新的补充要求' })
  const allowedByHook = await preExecute({ name: 'ordinary_external_tool' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(allowedByHook.kind, 'allow')
  assert.equal(nextCount, 3)
  const blockedByCount = await preExecute({ name: 'ordinary_external_tool' }, async () => { nextCount++; return { kind: 'allow' } })
  assert.equal(blockedByCount.kind, 'deny')
  assert.match(blockedByCount.reason, /用户设置了本图部分工具调用上限 4 次，现已用 4 次/)
  assert.equal(nextCount, 3, '次数到限后不得执行下一次工具')
  assert.match(sectionOptions.text(), /新的补充要求/)
  await savePolicyDocument({ ...original, customPrompt: '' })
  assert.equal(sectionOptions.text(), '', '清除补充提示词后动态段应返回空')

  console.log(JSON.stringify({
    ok: true,
    tools: tools.length,
    defaultToolCallLimit: defaults.toolCallLimit,
    countedUpToLimit: exceeded.used,
    exemptBookkeeping: true,
    timeGateBlocksTools: false,
    timeGateRemindsOnly: true,
    dynamicPromptOrder: sectionOptions.order,
    dynamicPromptCleared: true,
  }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
