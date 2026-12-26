/**
 * 「图寻地点图」数据接口。GET 只读；POST 仅允许人工在地图上拖动已登记候选点，
 * 不能新建候选、改结论或接触 API Key。写入沿用 Host WebServer 自身鉴权。
 */
import { LedgerError, getLedger, moveHypothesis } from './ledger.js'

export const MAP_PATH = '/plugins/dsh-tuxun-knowledge/map'
const TUXUN_PRESET = 'tuxun'

function isForeignPreset(sessions, sessionId) {
  try {
    const live = sessions?.binding?.(sessionId)?.session?.projections?.faceOf?.('agentPreset')?.getSnapshot?.()
    if (typeof live === 'string') return live !== TUXUN_PRESET && !live.includes('图寻')
    const snap = sessions?.getSnapshot?.()
    const value = snap?.projectionsBySession?.[sessionId]?.values?.agentPreset
      ?? snap?.items?.find(item => item.id === sessionId)?.projectionValues?.agentPreset
    if (typeof value === 'string') return value !== TUXUN_PRESET && !value.includes('图寻')
  } catch { /* 服务不可用时只靠 sessionId 隔离 */ }
  return false
}

function voteCounts(c, hypothesisId, field) {
  return (c.evidence ?? []).filter(e => Array.isArray(e[field]) && e[field].includes(hypothesisId)).length
}

function projectCase(c) {
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    summary: c.summary ?? '',
    updatedAt: c.updatedAt ?? c.createdAt ?? null,
    hypotheses: (c.hypotheses ?? []).map(h => ({
      id: h.id,
      label: h.label,
      level: h.level ?? '',
      status: h.status ?? '候选',
      coverage: h.coverage ?? 'unknown',
      note: h.note ?? '',
      confidence: Number.isFinite(Number(h.confidence)) && h.confidence !== null ? Number(h.confidence) : null,
      lat: Number.isFinite(h.lat) && h.lat !== null ? Number(h.lat) : null,
      lon: Number.isFinite(h.lon) && h.lon !== null ? Number(h.lon) : null,
      supports: voteCounts(c, h.id, 'supports'),
      rejects: voteCounts(c, h.id, 'rejects'),
    })),
  }
}

export async function getMapSnapshot({ sessionId } = {}) {
  const key = String(sessionId ?? '').trim()
  if (!key) return { ok: true, activeCaseId: null, current: null, cases: [] }
  const { cases, active } = await getLedger({ sessionId: key })
  const chosen = active ?? [...cases].reverse().find(c => c.hypotheses?.some(h => Number.isFinite(h.lat)))
    ?? [...cases].reverse()[0] ?? null
  const projected = chosen ? projectCase(chosen) : null
  return {
    ok: true,
    activeCaseId: active?.id ?? null,
    current: projected,
    cases: [...cases].reverse().slice(0, 30).map(c => ({ id: c.id, title: c.title, status: c.status, hasActive: active?.id === c.id })),
  }
}

async function readJsonBody(req) {
  // 人工拖动坐标只需很小的 JSON；限制大小，避免把地图路由变成大文件入口。
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 16 * 1024) throw Object.assign(new Error('请求体过大'), { statusCode: 413 })
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('请求体不是有效 JSON'), { statusCode: 400 }) }
}

async function handleMapRequest(req, res, sessions) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET, POST' })
    res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
    return
  }
  try {
    const url = new URL(req.url || MAP_PATH, 'http://localhost')
    const sessionId = String(url.searchParams.get('sessionId') ?? '').trim()
    if (!sessionId && req.method === 'GET') throw Object.assign(new Error('缺少 sessionId'), { statusCode: 400 })
    if (sessionId && isForeignPreset(sessions, sessionId)) throw Object.assign(new Error('当前会话未启用图寻预设'), { statusCode: 403 })
    let effectiveSessionId = sessionId
    if (req.method === 'POST') {
      const type = String(req.headers?.['content-type'] ?? '').toLowerCase()
      if (!type.includes('application/json')) throw Object.assign(new Error('POST 需要 application/json'), { statusCode: 415 })
      const payload = await readJsonBody(req)
      if (payload?.action !== 'move_hypothesis') throw Object.assign(new Error('仅支持 action=move_hypothesis'), { statusCode: 400 })
      effectiveSessionId = String(payload.sessionId ?? sessionId ?? '').trim()
      if (!effectiveSessionId) throw Object.assign(new Error('缺少 sessionId'), { statusCode: 400 })
      if (isForeignPreset(sessions, effectiveSessionId)) throw Object.assign(new Error('当前会话未启用图寻预设'), { statusCode: 403 })
      await moveHypothesis({
        caseId: payload.caseId, hypothesisId: payload.hypothesisId,
        lat: payload.lat, lon: payload.lon, sessionId: effectiveSessionId,
      })
    }
    const body = Buffer.from(JSON.stringify(await getMapSnapshot({ sessionId: effectiveSessionId })), 'utf8')
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch (err) {
    const body = Buffer.from(JSON.stringify({ ok: false, error: err?.message ?? String(err) }), 'utf8')
    const status = err?.statusCode ?? (err instanceof LedgerError ? 400 : 500)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' })
    res.end(body)
  }
}

/** 挂到 Host WebServer（沿用 DSH Web GUI 自身鉴权）。 */
export function registerMapRoute(ctx) {
  let sessions = null
  try { sessions = ctx.get?.('sessions') ?? null } catch { /* 无会话服务时只做 sessionId 隔离 */ }
  return ctx.webServer.register({ kind: 'exact', path: MAP_PATH, handler: (req, res) => handleMapRequest(req, res, sessions) })
}
