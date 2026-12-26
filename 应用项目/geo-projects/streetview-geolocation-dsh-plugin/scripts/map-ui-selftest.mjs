#!/usr/bin/env node
/** 地图界面离线回归：纯地图右栏、拖动同号、连续缩放、鼠标锚点、暖色配色。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const sidebar = src.slice(src.indexOf('function MapSidebar('), src.indexOf('function apply(ctx)'))
const mapBlock = src.slice(src.indexOf('const TILE_SOURCES'), src.indexOf('function apply(ctx)'))
assert.ok(sidebar.includes('h(GeoMap'), '右栏必须渲染地图')
assert.ok(!/MapHeader|MapLegend|summary|结论|读取失败|图例|当前案件没有/.test(sidebar), '右栏不应有标题、结论、图例或提示文字')
assert.ok(src.includes('function isTuxunSession(ctx)'), '必须按当前会话预设判断是否图寻')
assert.ok(src.includes("ctx?.get?.('uiSession')?.adapter?.current?.getSnapshot?.()?.key"), '必须从 DSH 当前会话读取 sessionId')
assert.ok(src.includes("faceOf?.('agentPreset')"), '必须从会话预设投影判断是否启用图寻')
assert.ok(src.includes('if (!isTuxunSession(ctx)) return null'), '非图寻会话不得出现图寻设置与地图入口')
assert.ok(src.includes('slots.inject(\'sidebar.panellist\'') && src.includes('slots.inject(\'main\''), '左侧设置入口必须随会话切换')
assert.ok(src.includes("useMapSnapshot(3000, sessionId)"), '地图数据必须跟随当前会话')
assert.ok(src.includes('const sid = activeSessionId(ctx)'), '地图写回必须带当前会话 ID')
assert.ok(src.includes('const dx = event.clientX - d.x'), '横向拖动必须与指针同向')
assert.ok(src.includes('const dy = event.clientY - d.y'), '纵向拖动必须与指针同向')
assert.ok(src.includes('let lon = prev.lon - dx / world * 360'), '向右拖时相机中心必须向西，内容才跟着右移')
assert.ok(src.includes('prev.lat + dy / world'), '向下拖时相机中心必须向北，内容才跟着下移')
assert.ok(src.includes('const zLow = Math.min(zInt, 2)'), '冷启动低清缩略图层缺失')
assert.ok(src.includes("zLow !== zInt && (!settled || settled.source !== source || settled.key !== layerKey)"), '换层/平移补瓦覆盖不全时必须用缩略层垫底，新层稳定后撤掉')
assert.ok(src.includes("...(settled && settled.source === source && settled.key !== layerKey ? paintSettled(settled) : [])"), '上一已加载层垫层缺失')
assert.ok(src.includes('const zInt = clamp(Math.round(zoom), 1, 18)'), '瓦片取整数层，连续小数缩放交给 GPU transform')
assert.ok(src.includes('function zoomAround(view, targetZoom, ax, ay, size)'), '必须按屏幕锚点计算缩放后的相机')
assert.ok(src.includes('requestAnimationFrame(tickZoom)'), '缩放必须由 requestAnimationFrame 连续推进')
assert.ok(src.includes('Math.exp(-dt / 70)') && !src.includes('lastWheel'), '滚轮必须使用指数平滑，而不是 140ms 节流跳级')
assert.ok(src.includes('plane.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`'), '动画帧必须直接更新地图平面的 GPU transform')
assert.ok(src.includes('animateZoomTo(goal, clamp(event.clientX - rect.left, 0, size.w), clamp(event.clientY - rect.top, 0, size.h))'), '滚轮缩放锚点必须是鼠标位置')
assert.ok(src.includes('useLayoutEffect') && src.includes('}, [view])'), '必须在最终视角 DOM 提交后、绘制前清除临时 transform')
assert.ok(!src.slice(src.indexOf('const tickZoom = now =>'), src.indexOf('const animateZoomTo')).includes("style.transform = 'none'"), '动画收尾不能先清 transform 再等 React 提交，否则会闪回旧视角')
assert.ok(!src.slice(src.indexOf('const stopZoom = () =>'), src.indexOf('// 指数趋近目标')).includes("style.transform = 'none'"), '中断动画时也不能提前清除 transform')
assert.ok(src.includes('img.decode().then(() => resolve(true)'), '换层必须等新瓦片解码完成后再撤掉旧层')
assert.ok(!src.includes('backdropFilter'), '地图控件不应使用开销高的实时背景模糊')
assert.ok(src.includes('background: MAP_PAPER'), '地图底色必须是暖色纸张而不是深色')
assert.ok(!/#10141c|#081018|#38bdf8|#22c55e|#f59e0b/.test(mapBlock), '地图不应保留旧的深蓝/霓虹色')
assert.ok(src.includes('transition: \'width .16s ease, height .16s ease, box-shadow .16s ease, background .2s ease, opacity .16s ease\''), '图钉过渡缺失')
assert.ok(src.includes("action: 'move_hypothesis'"), '地图图钉必须写回候选坐标')
assert.ok(src.includes('mode: \'pin\''), '图钉必须支持拖动模式')
assert.ok(src.includes("title: '测距"), '地图必须具备测距入口')
assert.ok(src.includes('geoDistanceMeters'), '测距必须按大圆距离计算')
assert.ok(src.includes('selectedPoint ? h('), '点击候选必须展示详情卡')
assert.ok(src.includes('const fitKey ='), '单个候选坐标变化不应重置用户视野')
// 数值验证：同一锚点在连续缩放的起点、中间帧、终点都必须落在同一屏幕像素。
const project = (lon, lat, z) => {
  const n = 256 * (2 ** z), x = (lon + 180) / 360 * n
  const s = Math.sin(lat * Math.PI / 180)
  return { x, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n }
}
const unproject = (px, py, z) => {
  const n = 256 * (2 ** z)
  return { lon: px / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * py / n))) * 180 / Math.PI }
}
const around = (v, tz, ax, ay, size) => {
  const r = 2 ** (tz - v.zoom), c = project(v.lon, v.lat, v.zoom), ox = ax - size.w / 2, oy = ay - size.h / 2
  const n = unproject((c.x + ox) * r - ox, (c.y + oy) * r - oy, tz)
  return { lon: n.lon, lat: n.lat, zoom: tz }
}
const screen = (geo, v, size) => {
  const p = project(geo.lon, geo.lat, v.zoom), c = project(v.lon, v.lat, v.zoom)
  return [size.w / 2 + p.x - c.x, size.h / 2 + p.y - c.y]
}
const size = { w: 360, h: 420 }, anchor = [271, 133], start = { lon: 8.4, lat: 47.2, zoom: 4 }
const c0 = project(start.lon, start.lat, start.zoom)
const geo = unproject(c0.x + anchor[0] - size.w / 2, c0.y + anchor[1] - size.h / 2, start.zoom)
for (const tz of [4.07, 4.3, 4.6]) {
  const out = screen(geo, around(start, tz, ...anchor, size), size)
  assert.ok(Math.abs(out[0] - anchor[0]) < 1e-7 && Math.abs(out[1] - anchor[1]) < 1e-7, `鼠标锚点在 zoom ${tz} 发生漂移`)
}
console.log(JSON.stringify({ ok: true, pureMapSidebar: true, dragFollowsPointer: true, fractionalZoom: true, gpuTransformAnimation: true, cursorAnchoredZoom: true, anchorDriftPx: 0, noExpensiveBackdropBlur: true, lowResPlaceholder: true, previousLoadedLayer: true, warmPalette: true, pinDragWriteBack: true, ruler: true, candidateCard: true }))
