/**
 * 调查计划器：把“我看到了什么”排成一组可证伪的下一步。
 *
 * 规划器只给建议，不设工具次数/墙钟硬上限，也不替模型做定位结论。
 * 排序依据：线索触发、当前账本是否已有对应证据、反证是否仍未收口。
 */

export const PLANNER_NAME = 'tuxun_investigation_plan'

const RULES = [
  {
    id: 'plant-climate', lab: '植被/气候带', base: 58, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_kb_search / tuxun_cue_atlas',
    match: /棕榈|椰|香蕉|旅人蕉|猴面包|仙人掌|针叶|白桦|冷杉|甘蔗|茶园|热带|亚热带|温带|寒带|苔原|荒漠|干旱|橘子树/i,
    why: '植被是气候带线索，但单棵观赏植物、盆栽、人工绿化会反例；同一张图里找多种独立植物并看野外/同纬度其他线索。',
    steps: ['裁出最清楚的整株/叶片/树干，记录形态与所处环境（行道树/野生/盆栽）。', '在知识库/线索图谱查该植被的分布与“不出现/条件”句。', '找同图第二个生态线索（土壤、建筑屋顶、取暖设施）与植被预测是否同向。'],
    reject: '若植被只出现在花坛/盆栽，或与气候带预测冲突的另一强线索，降权而非硬排除整个地区。',
  },
  {
    id: 'driving-side', lab: '行驶方向/右舵左舵', base: 66, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_kb_search',
    match: /右舵|左舵|驾驶方向|行驶方向|右侧通行|左侧通行|靠右|靠左|方向盘|车辆朝向|超车|对向车道/,
    why: '行驶侧是高区分度制度线索，但方向盘、镜像、单行道、游客车都可能造成假反例。',
    steps: ['找能重复验证的车辆朝向/停靠侧/道路标志朝向，不只凭一个模糊物体。', '核对是否有左右镜像的文字或车牌来排除翻转。', '把候选国家按通行方向分组，再用车牌/标线细分。'],
    reject: '若只有一辆车或文字可能镜像，标成待复核，不能单独定国家。',
  },
  {
    id: 'language-script', lab: '文字/语言/招牌', base: 70, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_visual_aid(rectify/ocr) → tuxun_kb_search',
    match: /文字|字母|招牌|路牌|路名|街名|广告牌|文字|字母表|西里尔|拉丁|阿拉伯文|泰文|高棉|日文|韩文|谚文|天城文|格鲁吉亚文|亚美尼亚文/,
    why: '文字是最直接的制度/语言线索；必须记录实际字样与使用场景，避免把品牌总部语言当拍摄地。',
    steps: ['先自动放大并裁出文字区域；若斜拍/反光，用 visual_aid rectify 拉正，再 grid 精定位后增强辨字。', '逐字记录可确认的字符与不确定字符，不把猜测补全成词。', '查该文字/字母在哪些国家官方/路牌常用，以及边境双语反例。'],
    reject: '单个国际品牌招牌、机场/旅游区多语标识不足以定国；能读出具体道路/机构名时再用定位地图验证。',
  },
  {
    id: 'road-marking', lab: '道路标线/路缘/中心线', base: 60, kinds: ['local', 'knowledge', 'geo'], tool: 'tuxun_image_view → tuxun_kb_search → tuxun_roads / tuxun_satellite',
    match: /标线|路缘|路牙|路肩|黄线|白线|中心线|双黄|虚线|斑马线|停止线|导向箭头|菱形|黄色路沿|道路颜色/,
    why: '标线颜色与道路规则相关，但同一国常有多套、天气/维护/停车场例外也多。',
    steps: ['记录颜色、线型、干湿路面、位置（主路/支路/停车场）和车辆停靠方向。', '检索时保留反例条件，如“黄色中心线仅/部分/不用于”。', '有坐标候选后再用道路/卫星/街景交叉核对道路等级与标线，而非用地图图例猜街景。'],
    reject: '一场雨、阴影或褪色可能改变观感；颜色不清时不要强套国家规则。',
  },
  {
    id: 'plate-vehicle', lab: '车牌/车辆制服', base: 76, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_kb_search / tuxun_cue_atlas',
    match: /车牌|号牌|车头灯|车尾灯|车辆|出租车|警车|巴士|卡车|货车|消防车|救护车|制服|徽章/,
    why: '车牌配色/形状与制式车辆是高信息量线索，但拖车、跨境车、无牌车、旧款与模糊会造成误读。',
    steps: ['先报车牌形状、底色、字符颜色、行数、长宽比，不先报猜的国家名。', '把同图多辆车的配色分别记下，排除阴影、泥污和变色。', '用线索图谱按底色+形状分组，再核对字符行数与牌照制度；有候选后用地理/路网验证道路环境。'],
    reject: '单辆车颜色可能是旧款、营运涂装或不同国家/地区制度；模糊到看不清文字时降为弱线索。',
  },
  {
    id: 'pole-fixture', lab: '电线杆/路灯/道路设施', base: 52, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_kb_search / tuxun_cue_atlas',
    match: /电线杆|电杆|棱状|棱柱|凹槽|路灯|灯杆|路桩|反光柱|护栏|交通灯|红绿灯|信号灯|变压器|电缆/,
    why: '杆型、灯臂、路桩和反光件是常见街景指纹，但可跨区域采购、旧线留存，必须组合区分。',
    steps: ['裁出杆体截面/横担/绝缘子/灯臂/路桩反光条的清晰细节。', '记录组合特征与相对排列，而非只用一个“有电线杆”。', '查线索图谱并寻找同图第二个独立线索是否落在同一候选组。'],
    reject: '单一通用杆型不淘汰任何大区域；若同一特征在多候选都常见，不能作为定国证据。',
  },
  {
    id: 'architecture', lab: '建筑/屋顶/材质', base: 50, kinds: ['local', 'knowledge'], tool: 'tuxun_image_view → tuxun_kb_search',
    match: /建筑|屋顶|外墙|砖|瓦|水泥|木屋|阳台|排水管|窗户|百叶|烟囱|教堂|清真寺|寺庙|民居|房子|楼/,
    why: '建筑受气候、材料、法规与历史影响；殖民风格、景区仿建与移民社区是常见反例。',
    steps: ['拆成屋顶形式/外墙材料/窗框/排水/装饰/楼层等可观察部件。', '找同图多栋普通民居（非景区地标）确认是否一致。', '用产业/气候/历史资料检验，不把单个地标建筑直接当国家。'],
    reject: '酒店、主题公园、使馆或殖民风格建筑不代表普通民居；至少需要普通街道样本。',
  },
  {
    id: 'terrain-sky', lab: '地形/山脉/光照', base: 46, kinds: ['local', 'geo'], tool: 'tuxun_image_view → tuxun_measure(阴影/透视) → tuxun_terrain',
    match: /山|峰|山脉|山脊|丘陵|崖|峡谷|湖|河|海|海岸|沙漠|草原|雪线|阴影|影子|太阳|朝向|坡向/,
    why: '地形可给出大尺度机会，但“有山/有海”在太广区域成立；要用相对峰形、仰角、阴影方向和海拔约束。',
    steps: ['先写盲预测：海在哪个方位、山脊相对镜头仰角、阴影指向。', '用测量工具把像素比例换成角度/相对长度，明确假设。', '有候选中心后用 terrain 高程网格预测山脊轮廓，再看是否与截图匹配；不一致不能只靠“附近也有山”保留。'],
    reject: '照片看不到海不等于内陆；看不到山也不等于平原。只在大区域都预测时才可作弱剔除。',
  },
  {
    id: 'camera-time', lab: '相机/时间/天气', base: 42, kinds: ['local', 'geo'], tool: 'tuxun_measure(阴影/消失点) → tuxun_visual_aid(lines)',
    match: /相机|镜头|广角|鱼眼|全景|俯仰|时间|季节|冬|雪|雨|阴天|日出|日落|上午|下午|阴影长度|太阳角/,
    why: '相机模型只能约束拍摄装备/画幅，不能定位；阴影和太阳角可约束方向/季节，但依赖平地、已知高度与时间假设。',
    steps: ['记录可确定的相机/天气事实与不确定的反光、拼接、镜像。', '测阴影时先找同一平地、同一时段的已知高度参照；未知就只报角比，不硬转绝对时间。', '把结果作为一致性检查，不替代地理定位。'],
    reject: '相机型号、季节天气随游客/搬运/存储而变；阴影若落在斜面/墙面，平面高度公式失效。',
  },
  {
    id: 'verify-geo', lab: '候选地理核验', base: 72, kinds: ['geo', 'verify'], tool: 'tuxun_geocode / tuxun_roads / tuxun_terrain / tuxun_satellite',
    match: /候选|坐标|城市|国家|地区|定位|在哪|位置|这里|这是/,
    why: '任何候选都必须先写可证伪预测，再用独立地理数据检验；地图“有这个地名/有路/有山”不是支持定位的证据。',
    steps: ['为每个候选写至少两条：应看到什么、不应看到什么（方向/地形/道路/建筑密度等）。', '先做能淘汰候选的便宜测试，再决定是否取街景/卫星细看。', '若关键反证仍在，标未收口并保留备选，不用“更像/感觉”强行结案。'],
    reject: '用户提示与外部识图答案都只是待检验主张；候选坐标附近找到相似元素不能自动算独立确认。',
  },
]

function normalizeClues(clues) {
  if (Array.isArray(clues)) return clues.flatMap(item => String(item).split(/[\n；;]+/)).map(item => item.trim()).filter(Boolean)
  return String(clues ?? '').split(/[\n；;]+/).map(item => item.trim()).filter(Boolean)
}

function textOfLedger(ledger) {
  if (!ledger) return { evidence: [], checks: [], verifications: [], raw: '' }
  return {
    evidence: Array.isArray(ledger.evidence) ? ledger.evidence : [],
    checks: [...(Array.isArray(ledger.nextChecks) ? ledger.nextChecks : []), ...(Array.isArray(ledger.counterChecks) ? ledger.counterChecks : [])],
    verifications: Array.isArray(ledger.verifications) ? ledger.verifications : [],
    raw: JSON.stringify({ evidence: ledger.evidence ?? [], nextChecks: ledger.nextChecks ?? [], counterChecks: ledger.counterChecks ?? [], verifications: ledger.verifications ?? [] }),
  }
}

export function buildInvestigationPlan({ clues = '', ledger = null, limit = 8 } = {}) {
  const items = normalizeClues(clues)
  const text = items.join(' ； ')
  const ledgerText = textOfLedger(ledger)
  const max = Math.max(1, Math.min(12, Number(limit) || 8))
  const suggestions = []
  for (const rule of RULES) {
    const regex = new RegExp(rule.match.source, rule.match.flags.includes('g') ? rule.match.flags : `${rule.match.flags}g`)
    const hits = [...new Set((text.match(regex) ?? []).map(String))]
    const generic = ['verify-geo', 'camera-time'].includes(rule.id)
    if (!hits.length && !generic) continue
    const alreadyChecked = rule.id === 'verify-geo'
      ? ledgerText.verifications.length > 0
      : new RegExp(rule.match.source, rule.match.flags.includes('i') ? rule.match.flags : `${rule.match.flags}i`).test(ledgerText.raw)
    let score = rule.base + hits.length * 8 + (generic ? 0 : 4)
    if (ledgerText.evidence.length === 0) score += 10
    if (!ledger && !generic) score += 4
    if (alreadyChecked) score -= 46
    suggestions.push({
      id: rule.id, title: rule.lab, priority: score >= 72 ? 'P0' : score >= 56 ? 'P1' : 'P2', score,
      kinds: rule.kinds, tool: rule.tool, matchedClues: hits, why: rule.why, steps: rule.steps, reject: rule.reject,
      ledgerHasRelated: alreadyChecked,
    })
  }
  suggestions.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh'))
  const chosen = suggestions.slice(0, max)
  const notes = [
    '这是建议队列，不是硬性次数或工具限制；允许并行调用互不依赖的廉价探测。',
    '先写可证伪预测，再取证据；已有相关证据或反证的项目已自动降权，关键反证未收口时优先补它。',
  ]
  if (!items.length) notes.push('没有读到具体线索：先记录 3–5 条独立可见事实，再生成计划。')
  return { clues: items, total: suggestions.length, suggestions: chosen, ledgerUsed: Boolean(ledger), notes }
}

export function formatInvestigationPlan(plan) {
  const lines = [`调查计划建议（线索 ${plan.clues.length} 条；${plan.suggestions.length} 项，非强制上限）`]
  if (plan.clues.length) lines.push(`当前线索：${plan.clues.join('；')}`)
  for (const [index, item] of plan.suggestions.entries()) {
    lines.push('', `${index + 1}. [${item.priority}] ${item.title}${item.ledgerHasRelated ? '（账本似已有相关记录，已降权复核）' : ''}`)
    lines.push(`   建议工具链：${item.tool}`)
    if (item.matchedClues.length) lines.push(`   触发线索：${item.matchedClues.join('、')}`)
    lines.push(`   为什么：${item.why}`)
    lines.push(`   做法：${item.steps.map((step, i) => `${i + 1}) ${step}`).join(' ')}`)
    lines.push(`   反例/降权条件：${item.reject}`)
  }
  if (!plan.suggestions.length) lines.push('暂时没有足够线索生成专项建议；先记录图中可见事实。')
  lines.push('', ...plan.notes.map(note => `- ${note}`))
  return lines.join('\n')
}

export function createPlannerTool({ decorate = async text => text, getLedgerImpl = getLedgerSafe, addNextCheckImpl = null } = {}) {
  return {
    name: PLANNER_NAME,
    description: '动态调查计划器（纯建议，不限制工具次数）：输入当前图中可见线索 clues（字符串或数组），结合进行中证据账本，给出按优先级排序的下一步验证、建议工具链、互补观察和反证/降权条件。action="suggest" 默认只返回建议；action="accept" 可把指定 id 的建议登记为账本待验证项（此时才写账本）。适合在开始大范围取图前或卡住时重排计划。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['suggest', 'accept'], description: 'suggest 生成建议（默认）；accept 把选中建议写入待验证项' },
        clues: { type: 'string', description: '已观察到的图中线索，用分号/换行分隔；accept 时可留空' },
        limit: { type: 'number', description: '最多返回几条建议，1–12，默认 8' },
        ids: { type: 'array', items: { type: 'string' }, description: 'accept：要登记的建议 id，如 plant-climate、verify-geo' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args = {}, runCtx = null) {
      const sessionId = runCtx?.agent?.id ?? null
      let ledger = null
      try { ledger = (await getLedgerImpl({ sessionId }))?.active ?? null } catch { /* 无账本也可规划 */ }
      const plan = buildInvestigationPlan({ clues: args.clues, ledger, limit: args.limit })
      if (String(args.action ?? 'suggest').toLowerCase() !== 'accept') return decorate(formatInvestigationPlan(plan))
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
      if (!ids.length) return decorate('无法执行：accept 需要 ids（要登记为待验证项的建议 id）。')
      if (!addNextCheckImpl) return decorate('无法执行：当前实例未连接账本。')
      const chosen = plan.suggestions.filter(item => ids.includes(item.id))
      if (!chosen.length) return decorate(`没有在本次建议中找到这些 id：${ids.join('、')}。先看 suggest 的结果。`)
      const recorded = []
      for (const item of chosen) {
        await addNextCheckImpl({ text: `[计划·${item.title}] ${item.steps[0]}（注意反例：${item.reject}）`, sessionId })
        recorded.push(item.title)
      }
      return decorate(`已登记为账本待验证项：${recorded.join('、')}。\n\n${formatInvestigationPlan({ ...plan, suggestions: chosen })}`)
    },
  }
}

async function getLedgerSafe() {
  try {
    const mod = await import('./ledger.js')
    return await mod.getLedger()
  } catch {
    return { active: null }
  }
}
