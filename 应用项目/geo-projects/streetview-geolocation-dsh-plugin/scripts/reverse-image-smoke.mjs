#!/usr/bin/env node
/**
 * 真实联网冒烟：用临时状态目录，不消耗用户的图寻配额，也不写入用户账本。
 * 用法：node scripts/reverse-image-smoke.mjs <本地图片路径>
 *
 * 会启动一次本机无头 Chrome/Edge 让百度识图页面生成 ACS 令牌，然后上传图片到
 * 百度识图公开网页接口并读取结果。需要本机能访问 graph.baidu.com。
 * 默认临时策略每日总额 500；只预占 reverse_image 1 次。测试图请用已公开、可上传的小图。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const input = process.argv[2]
if (!input) {
  console.error('用法：node scripts/reverse-image-smoke.mjs <本地图片路径>')
  process.exit(2)
}
const temp = await mkdtemp(path.join(os.tmpdir(), 'tuxun-reverse-smoke-'))
process.env.DSH_TUXUN_STATE_DIR = temp
try {
  const { createReverseImageTool } = await import('../src/reverse-image.js')
  const tool = createReverseImageTool()
  const output = await tool.execute({ imagePath: input })
  console.log(output)
  if (!/上传成功并取到结果|配额闸门未放行/.test(output)) process.exitCode = 1
} finally {
  await rm(temp, { recursive: true, force: true })
}
