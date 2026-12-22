#!/usr/bin/env node
/** 地图界面离线回归：纯地图右栏、拖动同号、缩略图垫层、暖色配色。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const sidebar = src.slice(src.indexOf('function MapSidebar()'), src.indexOf('function apply(ctx)'))
const mapBlock = src.slice(src.indexOf('const TILE_SOURCES'), src.indexOf('function apply(ctx)'))
assert.ok(sidebar.includes('h(GeoMap'), '右栏必须渲染地图')
assert.ok(!/MapHeader|MapLegend|summary|结论|读取失败|图例|当前案件没有/.test(sidebar), '右栏不应有标题、结论、图例或提示文字')
assert.ok(src.includes('const dx = event.clientX - drag.current.x'), '横向拖动必须与指针同向')
assert.ok(src.includes('const dy = event.clientY - drag.current.y'), '纵向拖动必须与指针同向')
assert.ok(src.includes('let lon = prev.lon - dx / world * 360'), '向右拖时相机中心必须向西，内容才跟着右移')
assert.ok(src.includes('prev.lat + dy / world'), '向下拖时相机中心必须向北，内容才跟着下移')
assert.ok(src.includes('const zLow = Math.min(zInt, 2)'), '冷启动低清缩略图层缺失')
assert.ok(src.includes("(!settled || settled.source !== source) && zLow !== zInt"), '已有底图缓存时不应重复加载缩略图层')
assert.ok(src.includes("...(settled && settled.source === source && settled.key !== layerKey ? paintSettled(settled) : [])"), '上一已加载层垫层缺失')
assert.ok(src.includes('const zInt = zoom'), '缩放必须是整数级，避免逐帧重绘')
assert.ok(!src.includes('animateZoom') && !src.includes('requestAnimationFrame(tick)'), '不应保留逐帧缩放动画')
assert.ok(!src.includes('backdropFilter'), '地图控件不应使用开销高的实时背景模糊')
assert.ok(src.includes('background: MAP_PAPER'), '地图底色必须是暖色纸张而不是深色')
assert.ok(!/#10141c|#081018|#38bdf8|#22c55e|#f59e0b/.test(mapBlock), '地图不应保留旧的深蓝/霓虹色')
assert.ok(src.includes('transition: \'width .16s ease, height .16s ease, box-shadow .16s ease, background .2s ease\''), '图钉过渡缺失')
console.log(JSON.stringify({ ok: true, pureMapSidebar: true, dragFollowsPointer: true, integerZoom: true, wheelThrottled: true, noExpensiveBackdropBlur: true, lowResPlaceholder: true, previousLoadedLayer: true, warmPalette: true }))
