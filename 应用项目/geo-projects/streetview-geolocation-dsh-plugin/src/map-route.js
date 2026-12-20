/**
 * 「图寻地点图」只读数据接口。供 DSH 左侧地图页和右侧地图 Tab 轮询。
 * 只返回当前/最近案件的候选、坐标、把握度与证据票数；不返回 API Key，不接受写入。
 */
import { getLedger } from './ledger.js'

export const MAP_PATH = '/plugins/dsh-tuxun-knowledge/map'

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

export async function getMapSnapshot() {
  const { cases, active } = await getLedger()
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

async function handleMapRequest(req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' })
    res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
    return
  }
  try {
    const body = Buffer.from(JSON.stringify(await getMapSnapshot()), 'utf8')
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch (err) {
    const body = Buffer.from(JSON.stringify({ ok: false, error: err?.message ?? String(err) }), 'utf8')
    res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' })
    res.end(body)
  }
}

/** 挂到 Host WebServer（沿用 DSH Web GUI 自身鉴权）。 */
export function registerMapRoute(ctx) {
  return ctx.webServer.register({ kind: 'exact', path: MAP_PATH, handler: handleMapRequest })
}
