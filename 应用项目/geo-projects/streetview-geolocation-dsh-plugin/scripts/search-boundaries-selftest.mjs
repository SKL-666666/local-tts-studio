#!/usr/bin/env node
/**
 * 引擎检索每图硬上限与地理实测豁免自检。
 * 全部使用临时策略/账本；不联网、不读写用户真实配额状态。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  ENGINE_SEARCH_CAPS, UNLIMITED_GEO_SERVICES, UNLIMITED_GEO_TOOLS,
  acquireQuota, approveQuota, checkToolCallBudget,
  formatAcquireResult, formatQuotaStatus, formatToolBudgetDenial,
  getQuotaStatus, savePolicyDocument,
} from '../src/quota.js'

const root = path.resolve(import.meta.dirname, '..')
const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-search-boundaries-'))
process.env.DSH_TUXUN_STATE_DIR = path.join(temp, 'state')
process.env.DSH_TUXUN_POLICY_FILE = path.join(temp, 'quota-policy.json')
const original = JSON.parse(await readFile(path.join(root, 'data', 'quota-policy.json'), 'utf8'))

function withTinyLimits(policy) {
  const services = structuredClone(policy.services)
  for (const name of UNLIMITED_GEO_SERVICES) {
    if (services[name]) {
      services[name].enabled = true
      services[name].dailyLimit = 1
    }
  }
  for (const name of ['reverse_image', 'web_search']) {
    services[name].dailyLimit = 1
  }
  return { ...policy, toolCallLimit: 1, services }
}

try {
  assert.deepEqual(ENGINE_SEARCH_CAPS, { reverse_image: 2, web_search: 6 })
  await savePolicyDocument(withTinyLimits(original))

  // 开案前调用内置联网搜索也会自动开案并计量，不能借“还没开案”绕过每图上限。
  const first = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(first.allowed, true)
  assert.equal(first.counted, false)
  assert.equal(first.reason, 'engine_search_metered')
  assert.equal(first.usedByImage, 1)
  assert.equal((await getQuotaStatus()).imagesUsed, 1)

  // web_search 与 web_fetch 共用 6 次硬上限；即使服务每日上限只有 1、用户通用上限只有 1，也不混用这两套门槛。
  const rest = ['web_fetch', 'web_search', 'web_fetch', 'web_search', 'web_fetch']
  for (let i = 0; i < rest.length; i++) {
    const hit = await checkToolCallBudget({ toolName: rest[i] })
    assert.equal(hit.allowed, true, `第 ${i + 2} 次引擎检索应放行`)
    assert.equal(hit.counted, false)
    assert.equal(hit.usedByImage, i + 2)
  }
  const denied = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(denied.allowed, false)
  assert.equal(denied.reason, 'search_limit_exhausted')
  assert.equal(denied.autoMetered, true)
  assert.equal(denied.quota.usedByImage, 6)
  assert.equal(denied.quota.perImageLimit, 6)
  assert.match(formatToolBudgetDenial(denied), /6\/6/)
  assert.match(formatToolBudgetDenial(denied), /硬上限|检索限流/)
  let status = await getQuotaStatus()
  assert.equal(status.timeBudget.toolCallsUsed, 0, '自动计量的引擎检索不占用户设置的通用工具次数')

  // 未列入豁免的普通工具仍受用户自选正整数上限约束。
  assert.equal((await checkToolCallBudget({ toolName: 'some_other_tool' })).counted, true)
  const genericDenied = await checkToolCallBudget({ toolName: 'another_other_tool' })
  assert.equal(genericDenied.allowed, false)
  assert.equal(genericDenied.reason, 'tool_call_limit_exhausted')
  assert.match(formatToolBudgetDenial(genericDenied), /部分工具调用上限 1 次/)

  // 地理实测、3D/图像工具和本地读写/脚本即使在通用次数到限后也可继续，不计次。
  for (const toolName of UNLIMITED_GEO_TOOLS) {
    const hit = await checkToolCallBudget({ toolName })
    assert.equal(hit.allowed, true, toolName + ' 应豁免通用次数')
    assert.equal(hit.counted, false)
    assert.equal(hit.unlimited, true)
    assert.equal(hit.reason, 'geo_verification_exempt')
  }
  const reverseHook = await checkToolCallBudget({ toolName: 'tuxun_reverse_image' })
  assert.equal(reverseHook.allowed, true)
  assert.equal(reverseHook.counted, false, '反图搜由自己的执行层计量，不应再占通用次数')
  assert.equal(reverseHook.reason, 'engine_search_metered')

  // 无限服务连每日额度设成 1 也不拦截；只累计记录，不扣成拒绝。
  for (const service of ['geocode', 'satellite', 'road', 'terrain', 'streetview', 'other']) {
    for (let i = 1; i <= 3; i++) {
      const grant = await acquireQuota({ service, purpose: 'selftest' })
      assert.equal(grant.allowed, true, `${service} 第 ${i} 次不应被设置次数拦住`)
      assert.equal(grant.unlimited, true)
      assert.equal(grant.usedByImage, i)
      assert.match(formatAcquireResult(grant), /不限次数/)
    }
  }
  status = await getQuotaStatus()
  assert.equal(status.services.satellite.unlimited, true)
  assert.equal(status.services.road.unlimited, true)
  assert.equal(status.services.terrain.unlimited, true)
  assert.equal(status.services.web_search.hardCapped, true)
  assert.equal(status.services.reverse_image.hardCapped, true)
  assert.equal(status.services.web_search.perImageLimit, 6)
  assert.equal(status.services.reverse_image.perImageLimit, 2)
  const statusText = formatQuotaStatus(status)
  assert.match(statusText, /web_search.*硬上限 6 次/s)
  assert.match(statusText, /satellite.*不限次数/s)

  // 反向图搜每图 2 次，第三次直接拒绝，且不能靠 approve 追加。
  for (let i = 1; i <= 2; i++) {
    const grant = await acquireQuota({ service: 'reverse_image', purpose: 'selftest' })
    assert.equal(grant.allowed, true)
    assert.equal(grant.hardCapped, true)
    assert.equal(grant.usedByImage, i)
  }
  const third = await acquireQuota({ service: 'reverse_image', purpose: 'selftest' })
  assert.equal(third.allowed, false)
  assert.equal(third.reason, 'search_limit_exhausted')
  assert.match(formatAcquireResult(third), /硬上限|硬限流/)
  await assert.rejects(() => approveQuota({ service: 'reverse_image', units: 1, note: 'selftest' }), /不允许追加/)
  const webAppend = await approveQuota({ service: 'web_search', units: 1, note: 'selftest' }).then(() => 'resolved', error => error.message)
  assert.match(String(webAppend), /不允许追加/)

  // 显式停用仍然生效：停用后自动计量直接拒绝；其它无限服务不受影响。
  await savePolicyDocument(withTinyLimits({
    ...original,
    services: { ...original.services, web_search: { ...original.services.web_search, enabled: false } },
  }))
  const disabled = await checkToolCallBudget({ toolName: 'web_search' })
  assert.equal(disabled.allowed, false)
  assert.equal(disabled.quota.reason, 'service_disabled')
  assert.match(formatToolBudgetDenial(disabled), /检索已停用/)
  const geoStillWorks = await acquireQuota({ service: 'satellite', purpose: 'selftest-disabled-isolation' })
  assert.equal(geoStillWorks.allowed, true)

  console.log(JSON.stringify({
    ok: true,
    reverseImagePerImageCap: ENGINE_SEARCH_CAPS.reverse_image,
    webSearchPerImageCap: ENGINE_SEARCH_CAPS.web_search,
    sharedWebSearchWebFetchCap: true,
    autoMeteredWithoutGenericToolCount: true,
    unlimitedGeoRecordedOnly: true,
    hardCapNotApprovable: true,
    disabledServiceStillHonored: true,
  }))
} finally {
  await rm(temp, { recursive: true, force: true })
}
