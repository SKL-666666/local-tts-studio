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
assert.ok(src.includes('const zLow = Math.min(zInt, 2)'), '低清缩略图层缺失')
assert.ok(src.includes("...(settled && settled.source === source && settled.key !== layerKey ? paintSettled(settled) : [])"), '上一已加载层垫层缺失')
assert.ok(src.includes('background: MAP_PAPER'), '地图底色必须是暖色纸张而不是深色')
assert.ok(!/#10141c|#081018|#38bdf8|#22c55e|#f59e0b/.test(mapBlock), '地图不应保留旧的深蓝/霓虹色')
assert.ok(src.includes('transition: \'width .16s ease, height .16s ease, box-shadow .16s ease, background .2s ease\''), '图钉过渡缺失')
console.log(JSON.stringify({ ok: true, pureMapSidebar: true, dragFollowsPointer: true, lowResPlaceholder: true, previousLoadedLayer: true, warmPalette: true }))
