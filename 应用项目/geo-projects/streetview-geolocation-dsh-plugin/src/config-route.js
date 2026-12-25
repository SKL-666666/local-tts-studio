/**
 * 图寻设置面板的 Host 接口（只注册到本机 Web GUI 的带鉴权路由）。
 *
 * GET  /plugins/dsh-tuxun-knowledge/config  → 策略原文 + 今日配额状态 + Key 是否已配置（不回传明文）
 * POST /plugins/dsh-tuxun-knowledge/config  → 校验策略；可同时保存/清除服务 Key，立即生效
 *
 * 路由留给 DSH WebServer 的默认鉴权（auth required），不接受跨站匿名写入。
 */
import { getQuotaStatus, readPolicyDocument, savePolicyDocument, validatePolicyDocument } from './quota.js'
import { getKeyStatus, saveProviderKeys } from './provider-keys.js'

export const CONFIG_PATH = '/plugins/dsh-tuxun-knowledge/config'
const MAX_BODY_BYTES = 64 * 1024

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体超过 64KB 限制')
    chunks.push(chunk)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层必须是 JSON 对象')
    return parsed
  } catch (err) {
    throw new Error(`请求 JSON 无效：${err?.message ?? err}`)
  }
}

async function handleConfigRequest(req, res) {
  if (req.method === 'GET') {
    try {
      const policy = await readPolicyDocument()
      const status = await getQuotaStatus()
      const keys = await getKeyStatus()
      sendJson(res, 200, { ok: true, policy, status, keys })
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message ?? String(err) })
    }
    return
  }
  if (req.method === 'POST') {
    try {
      const body = await readJsonBody(req)
      const { keys, ...policyBody } = body
      validatePolicyDocument(policyBody)
      if (keys !== undefined) await saveProviderKeys(keys)
      const policy = await savePolicyDocument(policyBody)
      const status = await getQuotaStatus()
      const keyStatus = await getKeyStatus()
      sendJson(res, 200, { ok: true, policy, status, keys: keyStatus })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message ?? String(err) })
    }
    return
  }
  res.setHeader('allow', 'GET, POST')
  sendJson(res, 405, { ok: false, error: 'method not allowed' })
}

/**
 * 挂到 Host WebServer。用法：ctx.inject(['webServer'], c => registerConfigRoute(c))
 * 没有 webServer 的纯 CLI / 无界面运行不会调用本函数。
 */
export function registerConfigRoute(ctx) {
  return ctx.webServer.register({
    kind: 'exact',
    path: CONFIG_PATH,
    handler: handleConfigRequest,
  })
}
