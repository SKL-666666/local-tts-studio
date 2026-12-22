/**
 * 图寻模式 · 本地枚举与候选集工具（不联网、不占配额）。
 * 把“卡住时从粗到细枚举、Top-K 必须地理分散”等规则变成可复算的计划/去重，
 * 不替模型打分、不生成结论；真正的数据检索由模型按配额使用已有工具或脚本完成。
 */
const EARTH_R_KM = 6371.0088
class EnumError extends Error {}

function n(args, k, min, max, fallback) {
  const raw = args?.[k]
  if (raw === undefined || raw === null || raw === '') {
    if (fallback !== undefined) return fallback
    throw new EnumError(`缺少参数 ${k}`)
  }
  const v = Number(raw)
  if (!Number.isFinite(v) || v < min || v > max) throw new EnumError(`${k} 必须是 ${min}–${max} 之间的数字`)
  return v
}

function bboxOf(args) {
  const minLat = n(args, 'minLat', -85, 85)
  const maxLat = n(args, 'maxLat', -85, 85)
  const minLon = n(args, 'minLon', -180, 180)
  const maxLon = n(args, 'maxLon', -180, 180)
  if (minLat > maxLat || minLon > maxLon) throw new EnumError('bbox 需要 minLat≤maxLat 且 minLon≤maxLon（跨日期变更线请拆成两个框）')
  return { minLat, maxLat, minLon, maxLon }
}

function plan(args = {}) {
  const { minLat, maxLat, minLon, maxLon } = bboxOf(args)
  const spacingKm = n(args, 'spacingKm', 0.02, 500, 3)
  const maxBatch = Math.trunc(n(args, 'maxBatch', 1, 100000, 5000))
  const headingStepDeg = n(args, 'headingStepDeg', 0, 90, 0)
  const latStepDeg = spacingKm / 111.32
  const rows = Math.floor((maxLat - minLat) / latStepDeg + 1e-9) + 1
  const midLat = (minLat + maxLat) / 2
  const kmPerLonDeg = 111.32 * Math.max(0.05, Math.cos(midLat * Math.PI / 180))
  const lonStepDeg = spacingKm / kmPerLonDeg
  const cols = Math.floor((maxLon - minLon) / lonStepDeg + 1e-9) + 1
  const points = rows * cols
  const headings = headingStepDeg > 0 ? Math.ceil(360 / headingStepDeg) : 1
  const evaluations = points * headings
  return [
    '【枚举计划｜本地计算，不是已执行查询】',
    `范围：纬度 ${minLat}..${maxLat}，经度 ${minLon}..${maxLon}；目标间距 ${spacingKm} km。`,
    `网格：${rows} 行 × ${cols} 列 ≈ ${points} 个点位（纬度步长 ${latStepDeg.toFixed(5)}°，经度步长 ${lonStepDeg.toFixed(5)}°@中纬 ${midLat.toFixed(2)}°；经度步长随纬度变化，高纬需按带分块）。`,
    `朝向：${headings === 1 ? '只评位置（不扫朝向）' : `按每 ${headingStepDeg}° 一个方位 → ${headings} 个朝向/点`}；总评估量 ≈ ${evaluations} 次。`,
    `分批：每批最多 ${maxBatch} 个，约 ${Math.ceil(evaluations / maxBatch)} 批；可写成脚本并行，每批先算廉价过滤再算昂贵评分并缓存断点。`,
    '流程：先全球/大区粗网格或候选国先验 → 用海拔/覆盖/路网等便宜条件剪枝 → 只在存活单元内加密到 1 km、300 m、50 m；每层保留 top 候选与分数，不把“最像”直接当答案。',
    '注意：这是笛卡尔网格，不是行政区/陆地采样；需要时叠加陆地、道路、桥面或视域过滤。大规模脚本本地计算不占外部配额；实际抓取/查询仍按工具规则。',
  ].join('\n')
}

function points(args = {}) {
  const { minLat, maxLat, minLon, maxLon } = bboxOf(args)
  const spacingKm = n(args, 'spacingKm', 0.02, 500, 3)
  const limit = Math.trunc(n(args, 'limit', 1, 2000, 200))
  const latStepDeg = spacingKm / 111.32
  const midLat = (minLat + maxLat) / 2
  const kmPerLonDeg = 111.32 * Math.max(0.05, Math.cos(midLat * Math.PI / 180))
  const lonStepDeg = spacingKm / kmPerLonDeg
  const rows = Math.floor((maxLat - minLat) / latStepDeg + 1e-9) + 1
  const cols = Math.floor((maxLon - minLon) / lonStepDeg + 1e-9) + 1
  if (rows * cols > limit) throw new EnumError(`网格有 ${rows * cols} 个点，超过当前 limit=${limit}；先用 plan 估计规模，或分批/写脚本生成，不要一次吐出海量坐标`)
  const out = []
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) out.push({ lat: Number((minLat + i * latStepDeg).toFixed(6)), lon: Number((minLon + j * lonStepDeg).toFixed(6)) })
  }
  return `【枚举点位（${out.length} 个）】\n${out.map(p => `${p.lat},${p.lon}`).join('\n')}\n这些只是待评估假设；每个点仍需按证据过滤/评分，不代表任何一个是答案。`
}

function haversineKm(a, b) {
  const rad = d => d * Math.PI / 180
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(s)))
}

function cluster(args = {}) {
  if (!Array.isArray(args.candidates) || !args.candidates.length) throw new EnumError('candidates 必须是非空数组，每项含 lat、lon、score，可带 label')
  const radiusKm = n(args, 'radiusKm', 0.01, 20000, 200)
  const topK = Math.trunc(n(args, 'topK', 1, 50, 5))
  const cands = args.candidates.map((c, i) => {
    const lat = Number(c?.lat), lon = Number(c?.lon), score = Number(c?.score ?? 0)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isFinite(score)) throw new EnumError(`candidates[${i}] 需要有效 lat/lon/score`)
    return { lat, lon, score, label: String(c?.label ?? `candidate-${i + 1}`) }
  }).sort((a, b) => b.score - a.score)
  const reps = []
  for (const c of cands) {
    const near = reps.findIndex(r => haversineKm(c, r) < radiusKm)
    if (near >= 0) { reps[near].members++; reps[near].memberBest.push(c.label); continue }
    reps.push({ ...c, members: 1, memberBest: [c.label] })
  }
  const picked = reps.slice(0, topK)
  return [
    `【Top-K 地理分散候选｜本地聚类，不代表概率】输入 ${cands.length} 个，去重半径 ${radiusKm} km，得到 ${reps.length} 个地理簇；取前 ${picked.length} 个。`,
    ...picked.map((r, i) => `${i + 1}. ${r.label} (${r.lat}, ${r.lon}) score=${r.score}；簇内 ${r.members} 个，${r.members > 1 ? `同簇合并：${r.memberBest.slice(0, 8).join('、')}${r.members > 8 ? '…' : ''}` : '独立点'}`),
    reps.length < topK ? `注意：仅有 ${reps.length} 个地理簇；不要为凑满 Top-K 把同簇相邻点伪装成多个独立答案。` : '每个入选代表必须来自不同地理簇；若它们其实是同一山脊/同一条路两侧，请合并解释为一个假设。',
    '分数必须来自你自己的证据/观测预测，不是工具给的置信度；聚类只防同质化，不替你做真假判断。',
  ].join('\n')
}

export function createEnumTool({ decorate = async text => text } = {}) {
  const tool = {
    name: 'tuxun_enum',
    description: '本地枚举计划与 Top-K 去重（不联网、不占配额）。action=plan：给 bbox 经纬度范围、spacingKm、可选 headingStepDeg/maxBatch，估算由粗到细枚举的点数、方位评估量、批次数与剪枝流程；action=points：小规模生成网格坐标（最多 limit=2000，大枚举请先 plan 再写脚本）；action=cluster：给 candidates=[{lat,lon,score,label}]、radiusKm、topK，按分数贪心选互不重叠的地理簇代表，避免“同一山脊的相邻点”被当成多个独立答案。它只做本地规划/聚类，不代表已经执行搜索，也不替模型判断真假。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['plan', 'points', 'cluster'] },
        minLat: { type: 'number' }, maxLat: { type: 'number' }, minLon: { type: 'number' }, maxLon: { type: 'number' },
        spacingKm: { type: 'number', description: '网格间距 km（默认 3，粗筛可 25–100 km，加密可 0.05–1 km）' },
        headingStepDeg: { type: 'number', description: 'plan：扫描朝向的步长（如 5°，只评位置则不填）' },
        maxBatch: { type: 'number', description: 'plan：每批最多评估数（默认 5000）' },
        limit: { type: 'number', description: 'points：一次最多输出的坐标数（默认 200，硬上限 2000）' },
        candidates: { type: 'array', items: { type: 'object' }, description: 'cluster：候选数组，每项 {lat,lon,score,label?}' },
        radiusKm: { type: 'number', description: 'cluster：同簇的最小间隔 km（小于它视为重复位置，默认 200）' },
        topK: { type: 'number', description: 'cluster：最多返回多少个不同地理簇代表（默认 5）' },
      },
      required: ['action'],
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args = {}) {
      try {
        const action = String(args.action ?? 'plan').trim().toLowerCase()
        if (action === 'plan') return await decorate(plan(args))
        if (action === 'points') return await decorate(points(args))
        if (action === 'cluster') return await decorate(cluster(args))
        throw new EnumError('action 只能是 plan / points / cluster')
      } catch (err) {
        if (err instanceof EnumError) return decorate(`无法执行：${err.message}`)
        throw err
      }
    },
  }
  return tool
}

export const REASON_TOOL_NAMES = ['tuxun_enum']
