/**
 * 图寻模式 · 本地几何计算器（不联网、不占配额）。
 * 只做透明可复核的三角/投影计算；所有结果都是基于输入假设的估算，不是测量结论。
 */
class MeasureError extends Error {}

function schema(name, description, properties, required = []) {
  return {
    name,
    description,
    parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  }
}

function num(args, key, { min = -Infinity, max = Infinity, fallback } = {}) {
  const raw = args?.[key]
  if (raw === undefined || raw === null || raw === '') {
    if (fallback !== undefined) return fallback
    throw new MeasureError(`缺少参数 ${key}`)
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) throw new MeasureError(`${key} 必须是 ${min}–${max} 之间的数字`)
  return value
}

function focalFrom(args) {
  const focalPx = num(args, 'focalPx', { min: 1, max: 100000, fallback: null })
  if (focalPx != null) return { focalPx, basis: `focalPx=${focalPx.toFixed(1)} px（输入标定）` }
  const fovDeg = num(args, 'fovDeg', { min: 5, max: 170, fallback: null })
  const imageSizePx = num(args, 'imageSizePx', { min: 64, max: 100000, fallback: null })
  if (fovDeg != null && imageSizePx != null) {
    const f = imageSizePx / (2 * Math.tan(fovDeg * Math.PI / 360))
    return { focalPx: f, basis: `由视场角 ${fovDeg}°、对应图幅 ${imageSizePx}px 反推等效焦距 ${f.toFixed(1)}px` }
  }
  return null
}

function deg(rad) { return rad * 180 / Math.PI }
function rad(d) { return d * Math.PI / 180 }
function f2(v) { return Number(v).toFixed(2) }

function compute(args = {}) {
  const mode = String(args.mode ?? 'distance').trim().toLowerCase()
  if (!['distance', 'size', 'angle', 'shadow', 'bearing'].includes(mode)) {
    throw new MeasureError('mode 只能是 distance / size / angle / shadow / bearing')
  }
  if (mode === 'shadow') {
    const heightM = num(args, 'knownSizeM', { min: 0.01, max: 1e5 })
    const shadowM = num(args, 'shadowLengthM', { min: 0.01, max: 1e6 })
    const elevationDeg = deg(Math.atan2(heightM, shadowM))
    return [
      `影子/太阳高度角计算：物高 ${heightM} m，影长 ${shadowM} m。`,
      `太阳高度角 = atan(物高 / 影长) = ${f2(elevationDeg)}°。`,
      `长度比 影/物 = ${f2(shadowM / heightM)}；物/影 = ${f2(heightM / shadowM)}。`,
      '这只是几何关系：影子末端边界草率、倾斜地面、镜头透视都会带来误差；还需经度和日期/时角才能推纬度，不能直接当纬度。',
    ].join('\n')
  }
  if (mode === 'bearing') {
    const headingDeg = num(args, 'headingDeg', { min: -360, max: 720 })
    const offsetDeg = num(args, 'offsetDeg', { min: -180, max: 180 })
    const absolute = ((headingDeg + offsetDeg) % 360 + 360) % 360
    return [
      `方位换算：镜头/相机朝向 ${headingDeg}°，画面内目标向右偏 ${offsetDeg}°（向左用负值）。`,
      `目标正北方位 ≈ (${headingDeg} + ${offsetDeg}) mod 360 = ${f2(absolute)}°（0°=正北，顺时针）。`,
      '这只在 headingDeg 可靠时成立；街景指南针/相机朝向可能因截图旋转、拼接或镜像而失真，必须说明来源。',
    ].join('\n')
  }
  const focal = focalFrom(args)
  let angleDeg
  let angleBasis
  const givenAngle = num(args, 'angleDeg', { min: 0.0001, max: 120, fallback: null })
  if (givenAngle != null) {
    angleDeg = givenAngle
    angleBasis = `角宽 ${givenAngle}°（直接输入）`
  } else {
    if (!focal) throw new MeasureError('需要给出 angleDeg，或给出 focalPx，或同时给出 fovDeg 与 imageSizePx')
    const pixelSize = num(args, 'pixelSize', { min: 0.1, max: 100000 })
    angleDeg = deg(2 * Math.atan(pixelSize / (2 * focal.focalPx)))
    angleBasis = `${pixelSize}px；${focal.basis}；角宽 = 2·atan(pixel / 2f) = ${f2(angleDeg)}°`
  }
  if (mode === 'distance') {
    const knownSizeM = num(args, 'knownSizeM', { min: 0.01, max: 1e6 })
    const distanceM = knownSizeM / (2 * Math.tan(rad(angleDeg) / 2))
    return [
      `小孔模型估算距离：已知真实尺寸 ${knownSizeM} m；${angleBasis}。`,
      `距离 = 尺寸 / (2·tan(角宽/2)) ≈ ${f2(distanceM)} m（约 ${f2(distanceM / 1000)} km）。`,
      '误差传播：角宽越小，对像素边界与焦距越敏感；斜视、广角畸变、裁切/截图缩放、物体并未正对镜头都会使答案偏小或偏大。这里只算估算，写成证据时必须注明假设与像素依据。',
    ].join('\n')
  }
  if (mode === 'size') {
    const distanceM = num(args, 'distanceM', { min: 0.01, max: 1e6 })
    const sizeM = 2 * distanceM * Math.tan(rad(angleDeg) / 2)
    return [
      `小孔模型估算尺寸：距离 ${distanceM} m；${angleBasis}。`,
      `尺寸 = 2·距离·tan(角宽/2) ≈ ${f2(sizeM)} m。`,
      '距离与焦距都是假设时结果只反映该假设；挂钩像素测量后再写入证据，不能把估算说成实测。',
    ].join('\n')
  }
  if (mode === 'angle') {
    return [
      `张角计算：${angleBasis}。`,
      `角度 ≈ ${f2(angleDeg)}°；弧度 ≈ ${Number(rad(angleDeg)).toFixed(5)} rad。`,
      '要用它做进一步估算，可在 mode=distance 给 knownSizeM，或在 mode=size 给 distanceM；焦距/视场角若未知，先说明这是假设。',
    ].join('\n')
  }
  throw new MeasureError('无法识别的 mode')
}

export function createMeasureTools({ decorate = async text => text } = {}) {
  const tool = schema('tuxun_measure', '本地计算几何估算，不联网、不占配额。用于把截图中的像素/角度/影子等测量转成可复核、可引用的算式：mode=distance 由已知尺寸与角宽/pixels估算距离；mode=size 由距离与角宽估算尺寸；mode=angle 由像素与焦距/视场角算张角；mode=shadow 由物高与影长算太阳高度角（不是纬度）；mode=bearing 由相机朝向与画面内偏角算正北方位。像素换算要传 focalPx，或同时传 fovDeg 与 imageSizePx；不传 angles 就按小孔模型算。必须如实区分输入假设与输出估算，结果含误差提示；它不是测绘工具，也不能替代实地/卫星核对。', {
    mode: { type: 'string', enum: ['distance', 'size', 'angle', 'shadow', 'bearing'], description: '计算类型，默认 distance' },
    knownSizeM: { type: 'number', description: 'distance：已知物体真实尺寸（m）；shadow：物高（m）' },
    distanceM: { type: 'number', description: 'size：已知距离（m）' },
    shadowLengthM: { type: 'number', description: 'shadow：影长（m）' },
    pixelSize: { type: 'number', description: '目标在图上跨的像素数（水平或垂直与焦距对应）' },
    focalPx: { type: 'number', description: '估算的等效焦距（px），优先于 fovDeg' },
    fovDeg: { type: 'number', description: '与 imageSizePx 对应的视场角（度）' },
    imageSizePx: { type: 'number', description: 'fovDeg 所对应的图幅像素边长（宽或高，与 focal 同方向）' },
    angleDeg: { type: 'number', description: '已给定的角宽（度），给出后不再由像素算' },
    headingDeg: { type: 'number', description: 'bearing：相机/镜头朝向（度，正北顺时针）' },
    offsetDeg: { type: 'number', description: 'bearing：目标在画面中相对镜头向右的偏角（度，左为负）' },
  })
  tool.execute = async (args = {}) => {
    try {
      return await decorate(compute(args))
    } catch (err) {
      if (err instanceof MeasureError) return decorate(`无法执行：${err.message}`)
      throw err
    }
  }
  return [tool]
}

export const MEASURE_TOOL_NAMES = ['tuxun_measure']
