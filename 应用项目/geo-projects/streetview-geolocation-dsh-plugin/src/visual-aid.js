/**
 * 本地视觉增强工具：坐标网格、四角透视拉正、本地 OCR、消失点拟合和影子测高。
 * 图像/OCR 只调用本机 Python + Pillow / tesseract，不联网。
 */
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants as fsConstants, existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const PYTHON_SCRIPT = fileURLToPath(new URL('../scripts/visual_aid.py', import.meta.url))
let outputSequence = 0

export const VISUAL_AID_TOOL_NAME = 'tuxun_visual_aid'
const OCR_UNAVAILABLE = 'OCR 引擎不可用：未检测到 tesseract；但仍可用 grid 精确定位并裁切给视觉模型读取'
const OCR_LANG_FAILURE = /failed loading language|error opening data file|couldn't load any languages|tessdata/i
const LANG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_+./-]{0,79}$/
const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
const NO_SPACE_BEFORE = new Set([',', '.', '!', '?', ';', ':', '%', ')', ']', '}', '，', '。', '！', '？', '；', '：', '、', '）', '》', '」', '』', '】'])
const NO_SPACE_AFTER = new Set(['(', '[', '{', '（', '《', '「', '『', '【'])

const SHADOW_ASSUMPTIONS = [
  '参考人物的身高、影长与杆的像素长度需来自同一地面、同一景深尺度；倾斜拍摄或透视明显时先 rectify。',
  '参考高度须为真实已知值（米）；像素长度须用与 grid 一致的、已按 EXIF 方向校正的原图坐标。',
  '仅当参考对象与杆直立在同一平地、由同一太阳照明、影子方向一致且影子长度测量口径一致时，才可用比例估算杆高和比较太阳高度角。',
  '影子长度需对应物体顶端到影尖的水平地面距离；被遮挡、坡地、墙面/水面倒影或多光源会使估算不可用。',
]

function describeError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.replace(/^Error:\s*/i, '').trim().slice(0, 1000) || '未知错误'
}

function requirePositiveNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} 需为正的有限数值`)
  }
  return value
}

async function requireLocalImage(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('path 必填，指向本地图片文件')
  }
  const source = path.resolve(value.trim())
  let info
  try {
    info = await stat(source)
  } catch (error) {
    throw new Error(`读不到本地图片：${source}（${describeError(error)}）`)
  }
  if (!info.isFile()) throw new Error(`path 不是图片文件：${source}`)
  return source
}

function artifactDir() {
  const configured = String(process.env.DSH_TUXUN_ARTIFACT_DIR ?? '').trim()
  return configured ? path.resolve(configured) : path.join(os.tmpdir(), 'dsh-tuxun-artifacts')
}

function cleanStem(name) {
  let stem = path.basename(String(name).trim())
  stem = stem.replace(/\.(?:png|jpe?g|webp|bmp|tiff?)$/i, '')
  stem = stem.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 80).replace(/[._-]+$/g, '')
  if (!stem) return null
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) return `_${stem}`
  return stem
}

function baseNameFor(source, outputName, kind) {
  if (outputName !== undefined && outputName !== null && String(outputName).trim()) {
    if (typeof outputName !== 'string') throw new Error('outputName 需为字符串')
    let stem = cleanStem(outputName)
    if (stem) {
      stem = stem.replace(new RegExp(`-${kind}$`, 'i'), '')
      return stem || 'image'
    }
  }
  const sourceStem = cleanStem(path.parse(source).name) || 'image'
  return `${sourceStem}-${Date.now().toString(36)}-${++outputSequence}`
}

async function availableArtifactNames(dir, base, suffixes, extension = '.png') {
  await mkdir(dir, { recursive: true })
  for (let ordinal = 1; ordinal <= 999; ordinal += 1) {
    const marker = ordinal === 1 ? '' : `-${ordinal}`
    const candidates = suffixes.map((suffix) => path.join(dir, `${base}-${suffix}${marker}${extension}`))
    let free = true
    for (const candidate of candidates) {
      try {
        await access(candidate, fsConstants.F_OK)
        free = false
        break
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    if (free) return candidates
  }
  const marker = `-${randomBytes(4).toString('hex')}`
  return suffixes.map((suffix) => path.join(dir, `${base}-${suffix}${marker}${extension}`))
}

async function runPython(args, timeout = 30000) {
  const candidates = [process.env.DSH_TUXUN_PYTHON, 'python', 'python3', 'py'].filter(Boolean)
  const failures = []
  for (const executable of candidates) {
    try {
      const { stdout } = await execFileAsync(executable, [PYTHON_SCRIPT, ...args], {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      })
      return normalizeRunnerResult(stdout, '视觉脚本没有返回结果')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        failures.push(`${executable}: 未找到可执行文件`)
        continue
      }
      const detail = String(error?.stderr ?? error?.message ?? error)
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .at(-1) || '未知错误'
      throw new Error(detail.replace(/^Error:\s*/i, '').slice(0, 500))
    }
  }
  throw new Error(
    `找不到 Python（${failures.join('；') || '未设置 DSH_TUXUN_PYTHON'}）；需要 Python 3 + Pillow 才能生成网格或拉正图片`,
  )
}

function normalizeRunnerResult(raw, emptyMessage = 'Python 脚本未返回 JSON 对象') {
  let value = raw
  if (typeof value === 'string' || Buffer.isBuffer(value)) value = value.toString()
  if (typeof value === 'string') {
    const line = value.trim().split(/\r?\n/).filter(Boolean).at(-1)
    if (!line) throw new Error(emptyMessage)
    try {
      value = JSON.parse(line)
    } catch {
      throw new Error(`Python 脚本返回了非 JSON 内容：${line.slice(0, 160)}`)
    }
  } else if (value && typeof value === 'object' && !('ok' in value) && 'stdout' in value) {
    return normalizeRunnerResult(value.stdout, emptyMessage)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Python 脚本未返回 JSON 对象')
  }
  return value
}

function jsonReport(title, details, data) {
  return [title, ...details, '', '```json', JSON.stringify(data, null, 2), '```'].join('\n')
}

async function handleGrid(args, invokePython, verifyOutputs = true) {
  const source = await requireLocalImage(args.path)
  let cellSize = 256
  if (args.cellSize !== undefined && args.cellSize !== null) {
    const number = Number(args.cellSize)
    if (!Number.isInteger(number) || number < 32 || number > 4096) {
      throw new Error('cellSize 需为 32–4096 的整数像素')
    }
    cellSize = number
  }
  const dir = artifactDir()
  const base = baseNameFor(source, args.outputName, 'grid')
  const [gridPath, cellsPath] = await availableArtifactNames(dir, base, ['grid', 'cells'])
  const result = await invokePython([
    'grid', '--input', source, '--grid-out', gridPath, '--cells-out', cellsPath, '--cell-size', String(cellSize),
  ], 60000)
  if (result.ok === false) throw new Error(result.error || '网格生成失败')
  for (const output of verifyOutputs ? [result.gridPath || gridPath, result.cellsPath || cellsPath] : []) {
    try {
      const info = await stat(output)
      if (!info.isFile() || info.size === 0) throw new Error('输出文件为空')
    } catch (error) {
      throw new Error(`网格输出未生成：${output}（${describeError(error)}）`)
    }
  }
  const data = {
    ...result,
    action: 'grid',
    source,
    cellSize: result.cellSize ?? cellSize,
    gridPath: result.gridPath || gridPath,
    cellsPath: result.cellsPath || cellsPath,
  }
  return jsonReport(
    `网格生成完成：原图 ${data.sourceWidth}×${data.sourceHeight}px，cellSize=${data.cellSize}px，${data.columns} 列 × ${data.rows} 行，共 ${data.cellCount} 格。`,
    [
      `坐标网格图（不缩放，叠印 x/y 标尺）：${data.gridPath}`,
      `单元格候选标注图（G 编号按行从左到右）：${data.cellsPath}`,
      '格号从 G001 起，行优先；原图坐标以左上为 (0,0)，x 向右、y 向下，单位为原图像素。',
      '每格标注的 [x0,y0,x1,y1) 是该格在原图的半开边界；截图局部时请保留格号或格界作参照。',
    ],
    data,
  )
}

async function handleRectify(args, invokePython, verifyOutputs = true) {
  const source = await requireLocalImage(args.path)
  if (!Array.isArray(args.corners) || args.corners.length !== 4) {
    throw new Error('corners 需为 4 个 [x,y] 像素点，按 [左上,右上,右下,左下] 顺序')
  }
  const corners = args.corners.map((point, index) => {
    if (!Array.isArray(point) || point.length !== 2) throw new Error(`corners[${index}] 需为 [x,y]`)
    const pair = point.map((value) => {
      if (value === null || value === '' || typeof value === 'boolean') throw new Error(`corners[${index}] 的坐标需为有限数值`)
      const number = Number(value)
      if (!Number.isFinite(number)) throw new Error(`corners[${index}] 的坐标需为有限数值`)
      return number
    })
    return pair
  })
  const enhance = args.enhance === undefined || args.enhance === null ? true : args.enhance !== false
  const dir = artifactDir()
  const base = baseNameFor(source, args.outputName, 'rectified')
  const [output] = await availableArtifactNames(dir, base, ['rectified'])
  const result = await invokePython([
    'rectify', '--input', source, '--output', output, '--corners', JSON.stringify(corners), '--enhance', enhance ? '1' : '0',
  ], 120000)
  if (result.ok === false) throw new Error(result.error || '透视拉正失败')
  const outputPath = result.output || output
  if (verifyOutputs) {
    try {
      const info = await stat(outputPath)
      if (!info.isFile() || info.size === 0) throw new Error('输出文件为空')
    } catch (error) {
      throw new Error(`拉正输出未生成：${outputPath}（${describeError(error)}）`)
    }
  }
  const data = {
    ...result,
    action: 'rectify',
    source,
    output: outputPath,
    outputWidth: result.outputWidth ?? result.width,
    outputHeight: result.outputHeight ?? result.height,
    enhance,
  }
  return jsonReport(
    `透视拉正完成：原图 ${data.sourceWidth}×${data.sourceHeight}px → 输出 ${data.outputWidth}×${data.outputHeight}px${enhance ? '（已灰度增强文字）' : '（保留彩色）'}。`,
    [
      `拉正图：${data.output}`,
      'corners 的顺序：左上 → 右上 → 右下 → 左下；拉正后的像素不等同于原图像素，要回到原图定位请使用 grid。',
    ],
    data,
  )
}

function normalizeRegion(region) {
  if (region === undefined || region === null) return null
  if (!Array.isArray(region) || region.length !== 4) throw new Error('region 需为 [x,y,w,h]（原图像素，整数）')
  const values = region.map((value) => {
    if (value === null || value === '' || typeof value === 'boolean') throw new Error('region 需为 [x,y,w,h]（原图像素，整数）')
    const number = Number(value)
    if (!Number.isInteger(number)) throw new Error('region 需为 [x,y,w,h]（原图像素，整数）')
    return number
  })
  const [x, y, width, height] = values
  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new Error('region 需满足 x≥0、y≥0、w>0、h>0')
  }
  return values
}

function detectTesseract() {
  const configured = String(process.env.DSH_TUXUN_TESSERACT ?? '').trim().replace(/^["']|["']$/g, '')
  const candidates = configured ? [configured] : ['tesseract']
  for (const executable of candidates) {
    const probe = spawnSync(executable, ['--version'], {
      encoding: 'utf8', timeout: 8000, windowsHide: true, maxBuffer: 1024 * 1024,
    })
    if (probe.error || probe.status !== 0) continue
    const output = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`
    if (/tesseract/i.test(output)) {
      const version = output.split(/\r?\n/).map((line) => line.trim()).find((line) => /tesseract/i.test(line)) || ''
      return { available: true, executable, version }
    }
  }
  return { available: false }
}

function invokeTesseract(executable, inputPath, outputBase, lang) {
  const run = spawnSync(executable, [inputPath, outputBase, '-l', lang, 'tsv'], {
    encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  })
  const detail = [run.stderr, run.stdout].filter(Boolean).join('\n').trim()
  const tsvPath = `${outputBase}.tsv`
  if (run.error) {
    return { ok: false, detail: `${run.error.message}\n${detail}`.trim(), tsvPath, spawnError: run.error }
  }
  return { ok: run.status === 0 && existsSync(tsvPath), detail, tsvPath, status: run.status }
}

function joinOcrWords(tokens) {
  let text = ''
  for (const token of tokens) {
    if (!text) {
      text = token
      continue
    }
    const previous = Array.from(text).at(-1)
    const following = Array.from(token)[0]
    if (CJK_PATTERN.test(previous) && CJK_PATTERN.test(following)) text += token
    else if (NO_SPACE_BEFORE.has(following) || NO_SPACE_AFTER.has(previous)) text += token
    else text += ` ${token}`
  }
  return text
}

function parseTsv(text, offsetX = 0, offsetY = 0) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const words = []
  const groups = []
  let currentKey = null
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (!row.trim()) continue
    const cells = row.split('\t')
    if (index === 0) continue
    if (cells.length < 12) continue
    const level = Number(cells[0])
    const word = cells.slice(11).join('\t').trim()
    const confidence = Number(cells[10])
    if (level !== 5 || !word || !Number.isFinite(confidence) || confidence < 0) continue
    const left = Number(cells[6])
    const top = Number(cells[7])
    const width = Number(cells[8])
    const height = Number(cells[9])
    if (![left, top, width, height].every(Number.isFinite)) continue
    const entry = {
      text: word,
      conf: Math.round(confidence * 100) / 100,
      bbox: [Math.round(left) + offsetX, Math.round(top) + offsetY, Math.round(width), Math.round(height)],
    }
    const key = `${cells[1]}:${cells[2]}:${cells[3]}:${cells[4]}`
    if (key !== currentKey) {
      groups.push([])
      currentKey = key
    }
    groups.at(-1).push(entry)
    words.push(entry)
  }
  const lines = groups.map((group) => {
    const x1 = Math.min(...group.map((entry) => entry.bbox[0]))
    const y1 = Math.min(...group.map((entry) => entry.bbox[1]))
    const x2 = Math.max(...group.map((entry) => entry.bbox[0] + entry.bbox[2]))
    const y2 = Math.max(...group.map((entry) => entry.bbox[1] + entry.bbox[3]))
    return {
      text: joinOcrWords(group.map((entry) => entry.text)),
      conf: Math.round((group.reduce((sum, entry) => sum + entry.conf, 0) / group.length) * 100) / 100,
      bbox: [x1, y1, x2 - x1, y2 - y1],
    }
  })
  return { lines, words }
}

async function handleOcr(args, invokePython, verifyOutputs = true) {
  const source = await requireLocalImage(args.path)
  const langRequested = String(args.lang ?? '').trim() || 'chi_sim+eng'
  if (!LANG_PATTERN.test(langRequested)) {
    throw new Error('lang 只能包含字母、数字及 _ + . / -（例如 chi_sim+eng）')
  }
  const region = normalizeRegion(args.region)
  const engine = detectTesseract()
  if (!engine.available) return OCR_UNAVAILABLE

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tuxun-ocr-'))
  try {
    let inputPath = source
    let sourceWidth
    let sourceHeight
    if (region) {
      const [x, y, width, height] = region
      inputPath = path.join(tempDir, 'region.png')
      const crop = await invokePython([
        'rectify', '--input', source, '--output', inputPath, '--enhance', '0', '--width', String(width), '--height', String(height),
        '--corners', JSON.stringify([[x, y], [x + width, y], [x + width, y + height], [x, y + height]]),
      ], 120000)
      if (crop.ok === false) throw new Error(crop.error || 'OCR region 裁剪失败')
      sourceWidth = crop.sourceWidth
      sourceHeight = crop.sourceHeight
      if (verifyOutputs && !existsSync(inputPath)) throw new Error('OCR region 裁剪输出缺失')
    }

    let attempt = invokeTesseract(engine.executable, inputPath, path.join(tempDir, 'ocr-requested'), langRequested)
    if (!attempt.ok && attempt.spawnError?.code === 'ENOENT' && !attempt.detail) return OCR_UNAVAILABLE
    let langUsed = langRequested
    let fallback = false
    if (!attempt.ok && langRequested !== 'eng' && OCR_LANG_FAILURE.test(attempt.detail)) {
      const retry = invokeTesseract(engine.executable, inputPath, path.join(tempDir, 'ocr-fallback-eng'), 'eng')
      if (retry.ok) {
        attempt = retry
        langUsed = 'eng'
        fallback = true
      } else {
        const detail = retry.detail.replace(/\s+/g, ' ').trim().slice(0, 300)
        throw new Error(`tesseract 识别失败：语言 ${langRequested} 不可用，回退 eng 也失败${detail ? `（${detail}）` : ''}`)
      }
    }
    if (!attempt.ok) {
      const detail = attempt.detail.replace(/\s+/g, ' ').trim().slice(0, 300)
      throw new Error(`tesseract 识别失败${detail ? `：${detail}` : '（未生成 TSV）'}`)
    }
    const tsv = await readFile(attempt.tsvPath, 'utf8')
    const { lines, words } = parseTsv(tsv, region ? region[0] : 0, region ? region[1] : 0)
    const data = {
      ok: true,
      action: 'ocr',
      engine: 'tesseract',
      engineVersion: engine.version,
      source,
      langRequested,
      langUsed,
      fallback,
      region,
      ...(sourceWidth !== undefined ? { sourceWidth } : {}),
      ...(sourceHeight !== undefined ? { sourceHeight } : {}),
      bboxMode: 'xywh',
      coordinateSpace: '原图像素（左上原点；bbox 已加回 region 的左上角偏移）',
      text: lines.map((line) => line.text).join('\n'),
      lineCount: lines.length,
      wordCount: words.length,
      lines,
      words,
    }
    const notes = [
      `引擎：tesseract（lang=${langUsed}${fallback ? `；请求 ${langRequested} 加载失败，已回退 eng` : ''}）。`,
      region ? `已对原图区域 [${region.join(', ')}] 裁剪后识别；所有 bbox 已加回原图偏移，为 [x,y,w,h]。` : 'bbox 为原图像素 [x,y,w,h]；未传 region，整图作为识别域。',
    ]
    if (!words.length) notes.push('没有识别到可用文字（可能因字号过小、倾斜或对比度不足）；不要据此认定原图无文字，可用 grid 定位后裁切放大给视觉模型。')
    else notes.push('OCR 是辅助读取，不保证完全准确；请结合 conf 与拉正图核对，尤其核对数字、路牌和易混字符。')
    return jsonReport(`OCR 完成：识别到 ${data.lineCount} 行 / ${data.wordCount} 个词。`, notes, data)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

function jacobiEigenvectors(matrix) {
  const a = matrix.map((row) => row.slice())
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const pairs = [[0, 1], [0, 2], [1, 2]]
  for (let sweep = 0; sweep < 64; sweep += 1) {
    const scale = Math.max(1, Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]))
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2])
    if (off <= 1e-15 * scale) break
    for (const [p, q] of pairs) {
      if (Math.abs(a[p][q]) <= 1e-18 * scale) continue
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
      const sign = theta >= 0 ? 1 : -1
      const t = sign / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(1 + t * t)
      const s = t * c
      const app = a[p][p]
      const aqq = a[q][q]
      const apq = a[p][q]
      const next = a.map((row) => row.slice())
      next[p][p] = c * c * app - 2 * c * s * apq + s * s * aqq
      next[q][q] = s * s * app + 2 * c * s * apq + c * c * aqq
      next[p][q] = 0
      next[q][p] = 0
      for (let r = 0; r < 3; r += 1) {
        if (r === p || r === q) continue
        const arp = a[r][p]
        const arq = a[r][q]
        next[r][p] = c * arp - s * arq
        next[p][r] = c * arp - s * arq
        next[r][q] = s * arp + c * arq
        next[q][r] = s * arp + c * arq
      }
      for (let r = 0; r < 3; r += 1) {
        const vrp = vectors[r][p]
        const vrq = vectors[r][q]
        vectors[r][p] = c * vrp - s * vrq
        vectors[r][q] = s * vrp + c * vrq
      }
      for (let r = 0; r < 3; r += 1) for (let col = 0; col < 3; col += 1) a[r][col] = next[r][col]
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors }
}

function computeVanishingPoint(rawLines) {
  if (!Array.isArray(rawLines) || rawLines.length < 2) {
    throw new Error('lines 至少需要 2 条图像像素直线，每项 {x1,y1,x2,y2}')
  }
  const input = rawLines.map((line, index) => {
    if (!line || typeof line !== 'object') throw new Error(`lines[${index}] 需为 {x1,y1,x2,y2}`)
    const coordinates = ['x1', 'y1', 'x2', 'y2'].map((key) => line[key])
    if (!coordinates.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(`lines[${index}] 的 x1,y1,x2,y2 需为有限数值像素`)
    }
    const [x1, y1, x2, y2] = coordinates
    const length = Math.hypot(x2 - x1, y2 - y1)
    if (length <= 1e-12) throw new Error(`lines[${index}] 两端点重合，无法确定直线`)
    return { x1, y1, x2, y2, dx: x2 - x1, dy: y2 - y1, length }
  })

  // 平移到全部端点的质心，避免大图坐标导致 c 项病态。
  const centerX = input.reduce((sum, line) => sum + line.x1 + line.x2, 0) / (2 * input.length)
  const centerY = input.reduce((sum, line) => sum + line.y1 + line.y2, 0) / (2 * input.length)
  const normalized = input.map((line) => {
    const px = line.x1 - centerX
    const py = line.y1 - centerY
    const a = line.dy / line.length
    const b = -line.dx / line.length
    const c = -(a * px + b * py)
    return { a, b, c, px, py, dx: line.dx, dy: line.dy, length: line.length }
  })

  // 每行是 [a,b,c]；求 A^T A 最小特征值对应的齐次向量。
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (const line of normalized) {
    const vector = [line.a, line.b, line.c]
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) matrix[row][col] += vector[row] * vector[col]
    }
  }
  const { values, vectors } = jacobiEigenvectors(matrix)
  const order = [0, 1, 2].sort((left, right) => values[right] - values[left])
  const sortedValues = order.map((index) => Math.max(0, values[index]))
  const eigenIndex = order[2]
  let unit = [vectors[0][eigenIndex], vectors[1][eigenIndex], vectors[2][eigenIndex]]
  const norm = Math.hypot(...unit)
  if (!Number.isFinite(norm) || norm <= 0) throw new Error('消失点退化：无法得到稳定的齐次解')
  unit = unit.map((value) => value / norm)

  let maxPairwiseAngleDeg = 0
  for (let i = 0; i < normalized.length; i += 1) {
    for (let j = i + 1; j < normalized.length; j += 1) {
      const first = normalized[i]
      const second = normalized[j]
      const dot = Math.abs((first.dx * second.dx + first.dy * second.dy) / (first.length * second.length))
      const angle = Math.acos(Math.min(1, Math.max(0, dot))) * 180 / Math.PI
      if (angle > maxPairwiseAngleDeg) maxPairwiseAngleDeg = angle
    }
  }
  const nearParallel = maxPairwiseAngleDeg < 1.0
  const rankDeficient = sortedValues[0] <= 0 || sortedValues[1] / sortedValues[0] < 1e-9
  const degenerate = rankDeficient || !sortedValues.every(Number.isFinite)

  let finite = false
  let pixel = null
  if (!degenerate && Math.abs(unit[2]) > 1e-12) {
    finite = true
    if (unit[2] < 0) unit = unit.map((value) => -value)
    pixel = [unit[0] / unit[2] + centerX, unit[1] / unit[2] + centerY]
    if (!pixel.every(Number.isFinite)) {
      finite = false
      pixel = null
    }
  }
  if (!finite) {
    const signSource = Math.abs(unit[0]) >= Math.abs(unit[1]) && Math.abs(unit[0]) > 1e-15 ? unit[0] : unit[1]
    if (signSource < 0) unit = unit.map((value) => -value)
  }

  let residualsPx = null
  let residualMedianPx = null
  let residualMaxPx = null
  if (finite) {
    residualsPx = normalized.map((line) => {
      const x = pixel[0] - centerX
      const y = pixel[1] - centerY
      return Math.abs(line.a * x + line.b * y + line.c)
    })
    const ordered = residualsPx.slice().sort((left, right) => left - right)
    const middle = Math.floor(ordered.length / 2)
    residualMedianPx = ordered.length % 2 === 1 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2
    residualMaxPx = ordered.at(-1)
  }
  const algebraicResiduals = normalized.map((line) => Math.abs(line.a * unit[0] + line.b * unit[1] + line.c * unit[2]))
  const conditions = []
  if (degenerate) conditions.push('退化（直线方向/约束不足或端点过短）')
  if (nearParallel) conditions.push(`近平行（直线间最大夹角 ${maxPairwiseAngleDeg.toFixed(4)}° < 1°）`)
  if (!finite && !nearParallel && !degenerate) conditions.push('齐次解 W≈0，交点在无穷远（平行线束）')
  const status = degenerate ? 'degenerate' : nearParallel ? 'near-parallel' : finite ? 'ok' : 'at-infinity'
  return {
    ok: true,
    action: 'lines',
    lineCount: input.length,
    status,
    homogeneous: unit,
    pixel,
    residualsPx,
    residualMedianPx,
    residualMaxPx,
    angularResiduals: algebraicResiduals,
    maxPairwiseAngleDeg,
    nearParallel,
    degenerate,
    atInfinity: !finite && !degenerate,
    finite,
    usableForPerspective: finite && !nearParallel && !degenerate,
    eigenvaluesDescending: sortedValues,
    eigenvalueRatio12: sortedValues[0] > 0 ? sortedValues[1] / sortedValues[0] : null,
    center: [centerX, centerY],
    conventions: {
      homogeneous: '[hx,hy,hw]：L2 范数=1；有限解取 hw>0，无穷远解取首个非零分量为正。',
      pixel: 'W≠0 时 pixel=[hx/hw+centerX, hy/hw+centerY]，原图像素；否则 null。',
      residualPx: '每线残差=|a*x+b*y+c|，因 (a,b) 为单位法向量，等于像素点到直线的垂直距离。',
      nearParallelThresholdDeg: 1.0,
      eigenvalueRatio: 'λ2/λ1（λ1≥λ2≥λ3）；<1e-9 视为秩不足/退化。',
    },
    conditions,
  }
}

function handleLines(args) {
  const data = computeVanishingPoint(args.lines)
  const residualText = data.finite
    ? `残差中位数 ${data.residualMedianPx.toPrecision(6)}px，最大 ${data.residualMaxPx.toPrecision(6)}px`
    : '无有限像素交点，残差（像素）不适用'
  return jsonReport(
    `消失点拟合完成（${data.lineCount} 条直线）：像素交点 ${data.pixel ? `(${data.pixel[0].toPrecision(8)}, ${data.pixel[1].toPrecision(8)})` : '无有限值'}；${residualText}。`,
    [
      `状态：${data.status}；近平行=${data.nearParallel}，退化=${data.degenerate}，可用于透视=${data.usableForPerspective}。`,
      '齐次坐标 homogeneous=[hx,hy,hw] 采用单位范数；pixel=[hx/hw,hy/hw]（已加回质心）。残差是原图像素垂直距离。',
    ],
    data,
  )
}

function handleShadow(args) {
  const figureHeightPx = requirePositiveNumber(args.figureHeightPx, 'figureHeightPx')
  const figureShadowPx = requirePositiveNumber(args.figureShadowPx, 'figureShadowPx')
  const referenceHeightM = requirePositiveNumber(args.referenceHeightM, 'referenceHeightM')
  const hasPoleHeight = args.poleHeightPx !== undefined && args.poleHeightPx !== null
  const hasPoleShadow = args.shadowLengthPx !== undefined && args.shadowLengthPx !== null
  if (hasPoleShadow && !hasPoleHeight) throw new Error('shadowLengthPx（杆的阴影像素长度）需与 poleHeightPx 同时提供')
  const poleHeightPx = hasPoleHeight ? requirePositiveNumber(args.poleHeightPx, 'poleHeightPx') : null
  const shadowLengthPx = hasPoleShadow ? requirePositiveNumber(args.shadowLengthPx, 'shadowLengthPx') : null

  const scaleMetersPerPixel = referenceHeightM / figureHeightPx
  const referenceShadowM = figureShadowPx * scaleMetersPerPixel
  const referenceSunElevationRad = Math.atan2(referenceHeightM, referenceShadowM)
  const referenceSunElevationDeg = referenceSunElevationRad * 180 / Math.PI
  const poleHeightM = poleHeightPx === null ? null : poleHeightPx * scaleMetersPerPixel
  const poleShadowM = shadowLengthPx === null ? null : shadowLengthPx * scaleMetersPerPixel
  const poleSunElevationRad = poleShadowM === null ? null : Math.atan2(poleHeightM, poleShadowM)
  const poleSunElevationDeg = poleSunElevationRad === null ? null : poleSunElevationRad * 180 / Math.PI
  const sunElevationDifferenceRad = poleSunElevationRad === null ? null : poleSunElevationRad - referenceSunElevationRad
  const sunElevationDifferenceDeg = sunElevationDifferenceRad === null ? null : sunElevationDifferenceRad * 180 / Math.PI
  const computed = [scaleMetersPerPixel, referenceShadowM, referenceSunElevationRad, referenceSunElevationDeg, poleHeightM, poleShadowM, poleSunElevationRad, poleSunElevationDeg, sunElevationDifferenceRad, sunElevationDifferenceDeg].filter((value) => value !== null)
  if (!computed.every(Number.isFinite)) throw new Error('数值超出可计算范围，请检查输入单位与数量级')

  const data = {
    ok: true,
    action: 'shadow',
    inputs: {
      figureHeightPx,
      figureShadowPx,
      referenceHeightM,
      poleHeightPx,
      shadowLengthPx,
    },
    scaleMetersPerPixel,
    referenceShadowM,
    referenceSunElevationRad,
    referenceSunElevationDeg,
    poleHeightM,
    poleShadowM,
    poleSunElevationRad,
    poleSunElevationDeg,
    sunElevationDifferenceRad,
    sunElevationDifferenceDeg,
    unit: { lengths: '米（m）', angles: '弧度 rad 与度 °', pixels: '图像像素（px）' },
    formulas: {
      scale: 'scaleMetersPerPixel = referenceHeightM / figureHeightPx',
      referenceShadowM: 'referenceShadowM = figureShadowPx × referenceHeightM / figureHeightPx',
      referenceSunElevation: 'referenceSunElevation = atan(referenceHeightM / referenceShadowM)',
      poleHeightM: 'poleHeightM = poleHeightPx × referenceHeightM / figureHeightPx',
      poleShadowM: 'poleShadowM = shadowLengthPx × referenceHeightM / figureHeightPx',
      poleSunElevation: 'poleSunElevation = atan(poleHeightM / poleShadowM)',
      sunElevationDifference: 'sunElevationDifference = poleSunElevation - referenceSunElevation',
    },
    assumptions: SHADOW_ASSUMPTIONS,
  }
  const details = [
    `参考对象：像素身高 ${figureHeightPx}px，像素影长 ${figureShadowPx}px，真实身高 ${referenceHeightM}m → 影长 ${referenceShadowM.toPrecision(8)}m，太阳高度角 ${referenceSunElevationDeg.toPrecision(8)}°。`,
  ]
  if (poleHeightPx !== null) {
    details.push(`杆高估算：${poleHeightPx}px × (${referenceHeightM}m / ${figureHeightPx}px) = ${poleHeightM.toPrecision(8)}m（沿用同一像素尺度）。`)
    if (shadowLengthPx !== null) {
      details.push(`杆影估算：${shadowLengthPx}px → ${poleShadowM.toPrecision(8)}m，太阳高度角 ${poleSunElevationDeg.toPrecision(8)}°；两对象角度差（杆 − 参考）= ${sunElevationDifferenceDeg.toPrecision(8)}°。`)
      details.push('角度差仅作内部一致性提示：明显非零时先核对是否同地面、同阴影方向、同一景深尺度及像素端点是否对应；不要用不一致的角度直接下结论。')
    } else {
      details.push('未提供影子 shadowLengthPx，因此不计算杆的太阳高度角或角度差。')
    }
  } else {
    details.push('未提供 poleHeightPx，因此不估算杆高；如提供 poleHeightPx 与杆的 shadowLengthPx，可再比较两对象太阳高度角。')
  }
  details.push('适用前提：只能用于同平地、同方向、同一尺度测量的近似估算，不可据此虚构未测量的真实尺寸或角度。')
  return jsonReport('影子比例估算：', details, data)
}

export function createVisualAidTool({ decorate = async (text) => text, artifactDir: configuredArtifactDir = null, runPythonImpl = null } = {}) {
  if (configuredArtifactDir) {
    process.env.DSH_TUXUN_ARTIFACT_DIR = String(configuredArtifactDir)
  }
  if (runPythonImpl !== null && typeof runPythonImpl !== 'function') {
    throw new TypeError('runPythonImpl 需为函数或 null')
  }
  const invokePython = async (args, timeout) => {
    const raw = runPythonImpl ? await runPythonImpl(args, timeout) : await runPython(args, timeout)
    return normalizeRunnerResult(raw)
  }
  const verifyOutputs = runPythonImpl === null
  return {
    name: VISUAL_AID_TOOL_NAME,
    description: [
      '本地视觉几何增强（不联网，不上传图片）：',
      'grid 对本地图片叠加坐标网格与标尺，另出带 G 编号/像素边界的单元格候选图，帮视觉模型读出精确像素；',
      'rectify 将按左上→右上→右下→左下选出的四边形拉正为矩形并可用 LANCZOS 放大增强，供读取路牌文字；',
      'ocr 优先使用本机 tesseract（默认 chi_sim+eng，可退 eng）返回文字/置信度/原图 bbox，可用 region 先裁剪；无引擎会明确提示降级；',
      'lines 接收图像像素直线求最小二乘消失点并报告残差与平行/退化；',
      'shadow 按同地面同方向的影子比例由已知真实高度估算影长、太阳高度角与杆高（只做数值估算，不编造测量值）。',
      '默认 action=grid；path 对 grid/rectify/ocr 必填。所有几何坐标以原图左上角为 (0,0)，x 向右、y 向下，单位像素。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['grid', 'rectify', 'ocr', 'lines', 'shadow'],
          default: 'grid',
          description: '操作类型：grid=坐标网格（默认）；rectify=四角透视拉正；ocr=本机 tesseract 识别；lines=多线公共消失点拟合；shadow=影子比例估算。',
        },
        path: {
          type: 'string',
          description: '本地图片文件路径；grid、rectify、ocr 必填，支持 PNG/JPEG/WEBP 等 Pillow 可读格式。不传 URL。',
        },
        cellSize: {
          type: 'integer',
          minimum: 32,
          maximum: 4096,
          default: 256,
          description: '仅 grid：网格/单元格步长，默认 256 像素；格号 G001 起按行从左到右。',
        },
        outputName: {
          type: 'string',
          description: 'grid/rectify 可选输出名词干；自动净化路径字符并写入产物目录，不覆盖已有文件。grid 生成 <name>-grid.png 与 <name>-cells.png。',
        },
        corners: {
          type: 'array',
          minItems: 4,
          maxItems: 4,
          description: '仅 rectify：四个原图像素角点，顺序严格为 [左上,右上,右下,左下]，每个是 [x,y]，坐标从 grid 图读出。',
          items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
        },
        enhance: {
          type: 'boolean',
          default: true,
          description: '仅 rectify：true（默认）输出自动对比度+锐化的灰度文字增强图；false 保留彩色。',
        },
        lang: {
          type: 'string',
          default: 'chi_sim+eng',
          description: '仅 ocr：tesseract 语言包，如 chi_sim+eng（默认）或 eng；若 chi_sim/组合加载失败自动回退 eng。',
        },
        region: {
          type: 'array',
          minItems: 4,
          maxItems: 4,
          description: '仅 ocr 可选：先裁剪的原图区域 [x,y,w,h]（整数像素）；返回文字 bbox/word bbox 仍是加回偏移后的原图坐标 [x,y,w,h]。',
          items: { type: 'integer' },
        },
        lines: {
          type: 'array',
          minItems: 2,
          description: '仅 lines：≥2 条图像/屏幕像素直线 [{x1,y1,x2,y2}, ...]；方程 a*x+b*y+c=0 用单位法向量，在端点质心坐标下做 A^T A 最小二乘。',
          items: {
            type: 'object',
            properties: {
              x1: { type: 'number', description: '直线第一端 x（px）' },
              y1: { type: 'number', description: '直线第一端 y（px）' },
              x2: { type: 'number', description: '直线第二端 x（px）' },
              y2: { type: 'number', description: '直线第二端 y（px）' },
            },
            required: ['x1', 'y1', 'x2', 'y2'],
          },
        },
        figureHeightPx: { type: 'number', exclusiveMinimum: 0, description: '仅 shadow：参考人物/已知高度物体在图上的像素身高。' },
        figureShadowPx: { type: 'number', exclusiveMinimum: 0, description: '仅 shadow：同一参考对象的像素影长。' },
        referenceHeightM: { type: 'number', exclusiveMinimum: 0, description: '仅 shadow：参考对象的真实已知高度（米），如 1.7。' },
        poleHeightPx: { type: 'number', exclusiveMinimum: 0, description: '仅 shadow 可选：待估杆的像素高度；由相同比例换算杆高（米）。' },
        shadowLengthPx: { type: 'number', exclusiveMinimum: 0, description: '仅 shadow 可选：待估杆的像素影长；须与 poleHeightPx 同时给，用于杆的影长、太阳高度角及两对象角度差。' },
      },
      required: [],
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? '') }]
      },
    },
    async execute(args = {}) {
      try {
        const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
        const action = input.action === undefined || input.action === null || String(input.action).trim() === ''
          ? 'grid'
          : String(input.action).trim().toLowerCase()
        let report
        if (action === 'grid') report = await handleGrid(input, invokePython, verifyOutputs)
        else if (action === 'rectify') report = await handleRectify(input, invokePython, verifyOutputs)
        else if (action === 'ocr') report = await handleOcr(input, invokePython, verifyOutputs)
        else if (action === 'lines') report = handleLines(input)
        else if (action === 'shadow') report = handleShadow(input)
        else throw new Error('action 只能是 grid / rectify / ocr / lines / shadow')
        return await decorate(report)
      } catch (error) {
        return await decorate(`无法执行：${describeError(error)}`)
      }
    },
  }
}
