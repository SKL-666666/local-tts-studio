#!/usr/bin/env node
/**
 * 视觉增强工具自测：真实调用 Python/Pillow 生成网格、透视拉正和颜色方向校验；
 * lines / shadow 验证数学结果；OCR 强制不可用以验证明确降级提示。所有临时文件都在 OS 临时目录。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createVisualAidTool, VISUAL_AID_TOOL_NAME } from '../src/visual-aid.js'

const OCR_UNAVAILABLE = 'OCR 引擎不可用：未检测到 tesseract；但仍可用 grid 精确定位并裁切给视觉模型读取'
const makeImageCode = [
  'import sys',
  'from PIL import Image, ImageDraw',
  'img = Image.new("RGB", (700, 480), (210, 222, 232))',
  'draw = ImageDraw.Draw(img)',
  'for y in range(480):',
  '    t = y / 479',
  '    draw.line((0, y, 699, y), fill=(int(155 + 45 * t), int(190 + 28 * (1 - t)), 228))',
  'quad = [(100, 60), (600, 105), (560, 420), (70, 390)]',
  'draw.polygon(quad, fill=(246, 246, 242))',
  'def point(u, v):',
  '    tl, tr, br, bl = quad',
  '    x = (1-u)*(1-v)*tl[0] + u*(1-v)*tr[0] + u*v*br[0] + (1-u)*v*bl[0]',
  '    y = (1-u)*(1-v)*tl[1] + u*(1-v)*tr[1] + u*v*br[1] + (1-u)*v*bl[1]',
  '    return (round(x), round(y))',
  'patches = [',
  '    ((0.03, 0.03, 0.45, 0.45), (220, 35, 35)),',
  '    ((0.55, 0.03, 0.97, 0.45), (30, 175, 70)),',
  '    ((0.55, 0.55, 0.97, 0.97), (35, 80, 215)),',
  '    ((0.03, 0.55, 0.45, 0.97), (240, 205, 25)),',
  ']',
  'for (u0, v0, u1, v1), color in patches:',
  '    draw.polygon([point(u0, v0), point(u1, v0), point(u1, v1), point(u0, v1)], fill=color)',
  'draw.line(quad + [quad[0]], fill=(15, 15, 15), width=4)',
  'draw.rectangle((300, 205, 400, 245), fill=(252, 252, 252), outline=(30, 30, 30), width=2)',
  'draw.line((322, 225, 378, 225), fill=(30, 30, 30), width=5)',
  'img.save(sys.argv[1], "PNG")',
].join('\n')

const sampleCode = [
  'import json, sys',
  'from PIL import Image',
  'im = Image.open(sys.argv[1]).convert("RGB")',
  'w, h = im.size',
  'points = {"tl": (0.18, 0.18), "tr": (0.82, 0.18), "br": (0.82, 0.82), "bl": (0.18, 0.82)}',
  'result = {}',
  'for name, (u, v) in points.items():',
  '    x, y = int(w * u), int(h * v)',
  '    rgb = [0, 0, 0]',
  '    count = 0',
  '    for xx in range(x - 2, x + 3):',
  '        for yy in range(y - 2, y + 3):',
  '            pixel = im.getpixel((xx, yy))',
  '            for channel in range(3):',
  '                rgb[channel] += pixel[channel]',
  '            count += 1',
  '    result[name] = [round(channel / count, 2) for channel in rgb]',
  'print(json.dumps(result))',
].join('\n')

function pngDimensions(file) {
  const bytes = readFileSync(file)
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a', `${file} 应为 PNG`)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function reportFrom(text) {
  assert.equal(typeof text, 'string', 'execute 应返回字符串')
  const match = text.match(/```json\r?\n([\s\S]*?)\r?\n```/)
  assert.ok(match, '成功结果应包含 JSON 数据块')
  return JSON.parse(match[1])
}

function runPythonScript(python, code, args = []) {
  const run = spawnSync(python, ['-c', code, ...args], {
    encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (run.error) throw run.error
  if (run.status !== 0) throw new Error(`Python/Pillow 执行失败（${run.status}）：${(run.stderr || run.stdout || '').trim()}`)
  return run.stdout
}

const envBefore = {
  artifact: process.env.DSH_TUXUN_ARTIFACT_DIR,
  tesseract: process.env.DSH_TUXUN_TESSERACT,
}
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-tuxun-visual-selftest-'))
let python = null
try {
  const pythonCandidates = [...new Set([process.env.DSH_TUXUN_PYTHON, 'python', 'python3', 'py'].filter(Boolean))]
  const failures = []
  for (const candidate of pythonCandidates) {
    try {
      runPythonScript(candidate, 'import PIL\nassert hasattr(PIL, "__version__")')
      python = candidate
      break
    } catch (error) {
      failures.push(`${candidate}: ${error.message.split(/\r?\n/)[0]}`)
    }
  }
  assert.ok(python, `本自测需要 Python 3 + Pillow。尝试：${failures.join('；')}`)

  const imagePath = path.join(tempDir, 'synthetic-scene.png')
  runPythonScript(python, makeImageCode, [imagePath])
  assert.deepEqual(pngDimensions(imagePath), { width: 700, height: 480 })

  const artifactDir = path.join(tempDir, 'artifacts')
  const tool = createVisualAidTool({ artifactDir })
  assert.equal(tool.name, VISUAL_AID_TOOL_NAME)
  assert.equal(tool.name, 'tuxun_visual_aid')
  assert.equal(tool.parameters.type, 'object')
  assert.equal(typeof tool.parameters.properties, 'object')
  assert.equal(tool.output.schema.type, 'string')
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(process.env.DSH_TUXUN_ARTIFACT_DIR, artifactDir, 'artifactDir 应写入环境变量')
  const rendered = tool.output.render({}, 'render-probe')
  assert.deepEqual(rendered, [{ type: 'text', text: 'render-probe' }])

  // 1) grid：默认 action、默认 cellSize=256；实查 PNG 尺寸、路径、格数和候选格编号。
  const grid = reportFrom(await tool.execute({ path: imagePath }))
  assert.equal(grid.action, 'grid')
  assert.equal(grid.ok, true)
  assert.equal(grid.sourceWidth, 700)
  assert.equal(grid.sourceHeight, 480)
  assert.equal(grid.cellSize, 256)
  assert.equal(grid.columns, 3)
  assert.equal(grid.rows, 2)
  assert.equal(grid.cellCount, 6)
  for (const output of [grid.gridPath, grid.cellsPath]) {
    assert.ok(path.isAbsolute(output), '输出路径应为绝对路径')
    assert.equal(path.dirname(path.resolve(output)), path.resolve(artifactDir), '产物应写入 artifactDir')
    assert.ok(existsSync(output), `缺少输出 ${output}`)
    assert.ok(statSync(output).size > 1000, '网格 PNG 不应为空')
    assert.deepEqual(pngDimensions(output), { width: 700, height: 480 }, '网格输出应保持原图尺寸')
  }
  assert.ok(grid.gridPath.endsWith('-grid.png'))
  assert.ok(grid.cellsPath.endsWith('-cells.png'))

  // 2) rectify：独立按四边 max 估算，验证输出尺寸、最长边上限、文件与透视方向。
  const corners = [[100, 60], [600, 105], [560, 420], [70, 390]]
  const expectedWidth = Math.round(Math.max(Math.hypot(500, 45), Math.hypot(490, 30)))
  const expectedHeight = Math.round(Math.max(Math.hypot(-30, 330), Math.hypot(-40, 315)))
  const rectified = reportFrom(await tool.execute({
    action: 'rectify', path: imagePath, corners, outputName: 'selftest-rectify',
  }))
  assert.equal(rectified.action, 'rectify')
  assert.equal(rectified.ok, true)
  assert.equal(rectified.enhance, true)
  assert.equal(rectified.sourceWidth, 700)
  assert.equal(rectified.sourceHeight, 480)
  assert.equal(rectified.outputWidth, expectedWidth)
  assert.equal(rectified.outputHeight, expectedHeight)
  assert.equal(rectified.width, expectedWidth)
  assert.equal(rectified.height, expectedHeight)
  assert.ok(Math.max(rectified.outputWidth, rectified.outputHeight) <= 2048)
  assert.equal(rectified.output, path.join(artifactDir, 'selftest-rectify-rectified.png'))
  assert.ok(existsSync(rectified.output), 'rectify 默认输出不存在')
  assert.ok(statSync(rectified.output).size > 1000)
  assert.deepEqual(pngDimensions(rectified.output), { width: expectedWidth, height: expectedHeight })
  const graySamples = JSON.parse(runPythonScript(python, sampleCode, [rectified.output]))
  for (const [corner, rgb] of Object.entries(graySamples)) {
    assert.ok(Math.max(...rgb) - Math.min(...rgb) < 0.01, `默认增强输出应为灰度（${corner}: ${rgb}）`)
  }

  const oriented = reportFrom(await tool.execute({
    action: 'rectify', path: imagePath, corners, enhance: false, outputName: 'selftest-orientation.png',
  }))
  assert.equal(oriented.enhance, false)
  assert.equal(oriented.output, path.join(artifactDir, 'selftest-orientation-rectified.png'))
  assert.deepEqual(pngDimensions(oriented.output), { width: expectedWidth, height: expectedHeight })
  const colors = JSON.parse(runPythonScript(python, sampleCode, [oriented.output]))
  const [tr, tg, tb] = colors.tl
  assert.ok(tr > 170 && tg < 100 && tb < 100, `rectify 左上应为红块，实际 ${colors.tl}`)
  const [gr, gg, gb] = colors.tr
  assert.ok(gg > 120 && gr < 100 && gb < 120, `rectify 右上应为绿块，实际 ${colors.tr}`)
  const [br, bg, bb] = colors.br
  assert.ok(bb > 150 && br < 100 && bg < 130, `rectify 右下应为蓝块，实际 ${colors.br}`)
  const [yr, yg, yb] = colors.bl
  assert.ok(yr > 180 && yg > 150 && yb < 100, `rectify 左下应为黄块，实际 ${colors.bl}`)

  const invalidRect = await tool.execute({
    action: 'rectify', path: imagePath, corners: [corners[1], corners[0], corners[2], corners[3]],
  })
  assert.ok(invalidRect.startsWith('无法执行：'), '非凸/自交 corners 应返回可读错误而非抛异常')

  // 3) lines：构造 6 条严格共点直线，验证交点与残差；同时验证退化输入。
  const knownPoint = [640, 180]
  const starts = [[20, 40], [30, 400], [360, 460], [680, 440], [700, 30], [100, 220]]
  const factors = [0.6, 0.55, 0.35, 0.4, 0.5, 0.7]
  const testLines = starts.map(([x, y], index) => {
    const t = factors[index]
    return { x1: x, y1: y, x2: x + (knownPoint[0] - x) * t, y2: y + (knownPoint[1] - y) * t }
  })
  const vp = reportFrom(await tool.execute({ action: 'lines', lines: testLines }))
  assert.equal(vp.ok, true)
  assert.equal(vp.status, 'ok')
  assert.equal(vp.nearParallel, false)
  assert.equal(vp.degenerate, false)
  assert.equal(vp.finite, true)
  assert.equal(vp.usableForPerspective, true)
  assert.equal(vp.homogeneous.length, 3)
  assert.ok(Math.abs(Math.hypot(...vp.homogeneous) - 1) < 1e-10, '齐次解应为单位范数')
  assert.ok(vp.homogeneous[2] > 0, '有限点的齐次 W 应为正')
  assert.ok(Math.abs(vp.pixel[0] - knownPoint[0]) < 1e-6, `消失点 x 误差过大：${vp.pixel[0]}`)
  assert.ok(Math.abs(vp.pixel[1] - knownPoint[1]) < 1e-6, `消失点 y 误差过大：${vp.pixel[1]}`)
  assert.ok(Math.abs(vp.pixel[0] - (vp.homogeneous[0] / vp.homogeneous[2] + vp.center[0])) < 1e-9)
  assert.ok(Math.abs(vp.pixel[1] - (vp.homogeneous[1] / vp.homogeneous[2] + vp.center[1])) < 1e-9)
  assert.ok(vp.residualMedianPx >= 0 && vp.residualMaxPx >= 0)
  assert.ok(vp.residualMedianPx < 1e-6, `共点误差应接近 0，实际中位数 ${vp.residualMedianPx}`)
  assert.ok(vp.residualMaxPx < 1e-6, `共点误差应接近 0，实际最大 ${vp.residualMaxPx}`)

  const parallel = reportFrom(await tool.execute({
    action: 'lines', lines: [{ x1: 0, y1: 0, x2: 100, y2: 0 }, { x1: 0, y1: 20, x2: 100, y2: 20 }],
  }))
  assert.equal(parallel.nearParallel, true)
  assert.equal(parallel.finite, false)
  assert.equal(parallel.pixel, null)
  assert.equal(parallel.usableForPerspective, false)
  assert.equal(parallel.residualMaxPx, null, '无穷远交点不应伪造像素残差')
  const tooFewLines = await tool.execute({ action: 'lines', lines: [testLines[0]] })
  assert.ok(tooFewLines.startsWith('无法执行：'), '少于 2 条线应返回可读错误')

  // 4) shadow：3-4-5 与 3-4-5 的相似三角比例，核对影长、角度与杆估算。
  const shadow = reportFrom(await tool.execute({
    action: 'shadow', figureHeightPx: 340, figureShadowPx: 255, referenceHeightM: 1.7,
    poleHeightPx: 500, shadowLengthPx: 300,
  }))
  assert.equal(shadow.ok, true)
  assert.ok(Math.abs(shadow.scaleMetersPerPixel - 0.005) < 1e-12)
  assert.ok(Math.abs(shadow.referenceShadowM - 1.275) < 1e-12)
  const expectedReferenceDeg = Math.atan(1.7 / 1.275) * 180 / Math.PI
  assert.ok(Math.abs(shadow.referenceSunElevationRad - Math.atan(4 / 3)) < 1e-12)
  assert.ok(Math.abs(shadow.referenceSunElevationDeg - expectedReferenceDeg) < 1e-10)
  assert.ok(Math.abs(shadow.poleHeightM - 2.5) < 1e-12)
  assert.ok(Math.abs(shadow.poleShadowM - 1.5) < 1e-12)
  assert.ok(Math.abs(shadow.poleSunElevationDeg - Math.atan(2.5 / 1.5) * 180 / Math.PI) < 1e-10)
  assert.ok(Math.abs(shadow.sunElevationDifferenceDeg - (Math.atan(2.5 / 1.5) - Math.atan(4 / 3)) * 180 / Math.PI) < 1e-10)
  assert.ok(shadow.formulas && Object.keys(shadow.formulas).length >= 6)
  assert.ok(shadow.assumptions.some((line) => line.includes('同一地面')) && shadow.assumptions.some((line) => line.includes('方向一致')))
  const missingPole = await tool.execute({ action: 'shadow', figureHeightPx: 340, figureShadowPx: 255, referenceHeightM: 1.7, shadowLengthPx: 300 })
  assert.ok(missingPole.startsWith('无法执行：'), '只给 shadowLengthPx 而缺 poleHeightPx 应返回错误')

  // 5) OCR 不可用：明确覆盖到不存在的引擎，必须正常 resolve 且给出约定提示，不能伪造结果。
  process.env.DSH_TUXUN_TESSERACT = path.join(tempDir, 'no-such-tesseract.exe')
  const ocrText = await tool.execute({ action: 'ocr', path: imagePath, region: [0, 0, 100, 100] })
  assert.equal(ocrText, OCR_UNAVAILABLE)

  // 6) decorate 约定：成功文本经 decorate；失败也经 decorate 返回“无法执行：…”，不 reject。
  const decorated = createVisualAidTool({ decorate: async (text) => `已装饰\n${text}` })
  const failure = await decorated.execute({ action: 'not-an-action' })
  assert.ok(failure.startsWith('已装饰\n无法执行：'), '失败应经 decorate 返回可读文本')
  assert.ok(failure.includes('action 只能是'))
  const goodDecorated = await decorated.execute({ action: 'shadow', figureHeightPx: 100, figureShadowPx: 100, referenceHeightM: 1 })
  assert.ok(goodDecorated.startsWith('已装饰\n影子比例估算：'))

  // 7) runPythonImpl 注入：参数不含脚本路径，测试桩的模拟产物路径无需真实落盘。
  const injectedArtifactDir = path.join(tempDir, 'injected-artifacts')
  const injectedCalls = []
  const fakeGridPath = path.join(tempDir, 'simulated-grid.png')
  const fakeCellsPath = path.join(tempDir, 'simulated-cells.png')
  const fakeRectifiedPath = path.join(tempDir, 'simulated-rectified.png')
  const injected = createVisualAidTool({
    artifactDir: injectedArtifactDir,
    runPythonImpl: async (argv, timeout) => {
      injectedCalls.push({ argv, timeout })
      if (argv[0] === 'grid') {
        return {
          ok: true, gridPath: fakeGridPath, cellsPath: fakeCellsPath, sourceWidth: 700, sourceHeight: 480,
          cellSize: Number(argv[argv.indexOf('--cell-size') + 1]), columns: 4, rows: 3, cellCount: 12,
        }
      }
      if (argv[0] === 'rectify') {
        return { ok: true, output: fakeRectifiedPath, sourceWidth: 700, sourceHeight: 480, outputWidth: 200, outputHeight: 100 }
      }
      return { ok: false, error: 'unexpected simulated call' }
    },
  })
  assert.equal(process.env.DSH_TUXUN_ARTIFACT_DIR, injectedArtifactDir)
  const injectedGrid = reportFrom(await injected.execute({ action: 'grid', path: imagePath, cellSize: 128, outputName: 'mock' }))
  assert.equal(injectedGrid.gridPath, fakeGridPath)
  assert.equal(injectedGrid.cellsPath, fakeCellsPath)
  assert.equal(injectedGrid.cellSize, 128)
  assert.equal(existsSync(fakeGridPath), false)
  assert.equal(injectedCalls[0].argv[0], 'grid')
  assert.equal(injectedCalls[0].argv.includes('src/visual-aid.js'), false)
  assert.ok(injectedCalls[0].argv.includes('--input'))
  assert.equal(injectedCalls[0].timeout, 60000)
  const injectedRectify = reportFrom(await injected.execute({
    action: 'rectify', path: imagePath, outputName: 'mock', enhance: false, corners: [[100, 60], [600, 105], [560, 420], [70, 390]],
  }))
  assert.equal(injectedRectify.output, fakeRectifiedPath)
  assert.equal(injectedRectify.outputWidth, 200)
  assert.equal(injectedRectify.outputHeight, 100)
  assert.equal(injectedRectify.enhance, false)
  assert.ok(injectedCalls[1].argv.includes('--enhance'))
  assert.equal(injectedCalls[1].argv[injectedCalls[1].argv.indexOf('--enhance') + 1], '0')
  assert.equal(existsSync(fakeRectifiedPath), false)
  process.env.DSH_TUXUN_ARTIFACT_DIR = artifactDir

  console.log('visual-aid selftest 通过：')
  console.log(`- grid：700×480 PNG → ${grid.gridPath}（3×2=6 格，outputName 自动命名）`)
  console.log(`- grid cells：${grid.cellsPath}`)
  console.log(`- rectify：${expectedWidth}×${expectedHeight}px；默认增强灰度、enhance=false 四色方向 TL红/TR绿/BR蓝/BL黄均正确`)
  console.log(`- lines：已知 VP (${knownPoint.join(', ')}) → (${vp.pixel[0].toFixed(10)}, ${vp.pixel[1].toFixed(10)})；残差中位数 ${vp.residualMedianPx.toExponential(3)}px，最大 ${vp.residualMaxPx.toExponential(3)}px`)
  console.log(`- shadow：参考影长 ${shadow.referenceShadowM}m，参考角 ${shadow.referenceSunElevationDeg.toFixed(6)}°，杆高 ${shadow.poleHeightM}m，杆影 ${shadow.poleShadowM}m，角度差 ${shadow.sunElevationDifferenceDeg.toFixed(6)}°`)
  console.log('- ocr：强制引擎不存在时返回约定的明确降级提示，未抛出异常，未伪造结果')
  console.log('- decorate / runPythonImpl 注入 / 错误输入包装：通过')
} finally {
  rmSync(tempDir, { recursive: true, force: true })
  if (envBefore.tesseract === undefined) delete process.env.DSH_TUXUN_TESSERACT
  else process.env.DSH_TUXUN_TESSERACT = envBefore.tesseract
  if (envBefore.artifact === undefined) delete process.env.DSH_TUXUN_ARTIFACT_DIR
  else process.env.DSH_TUXUN_ARTIFACT_DIR = envBefore.artifact
}
