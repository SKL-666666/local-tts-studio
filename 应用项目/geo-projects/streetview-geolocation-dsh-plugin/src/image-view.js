/**
 * 本地图像检视：自动重叠裁切、放大和增强，供视觉模型逐块 read_image。
 * 图像处理交给本机 Python/Pillow；不联网、不上传，任何处理失败都只给出警告。
 */
import { execFile } from 'node:child_process'
import { mkdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/image_views.py', import.meta.url))
let viewSeq = 0

function outputDir() {
  const configured = String(process.env.DSH_TUXUN_ARTIFACT_DIR ?? '').trim()
  return configured ? path.resolve(configured) : path.join(os.tmpdir(), 'dsh-tuxun-artifacts')
}

async function runPython(args, timeout = 30000) {
  const candidates = [process.env.DSH_TUXUN_PYTHON, 'python', 'python3', 'py'].filter(Boolean)
  const failures = []
  for (const executable of candidates) {
    try {
      const { stdout } = await execFileAsync(executable, [SCRIPT, ...args], {
        timeout, windowsHide: true, maxBuffer: 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      })
      const line = String(stdout).trim().split(/\r?\n/).filter(Boolean).at(-1)
      if (!line) throw new Error('图像脚本没有返回结果')
      return JSON.parse(line)
    } catch (err) {
      if (err?.code === 'ENOENT') { failures.push(`${executable}: 未找到可执行文件`); continue }
      const detail = String(err?.stderr ?? err?.message ?? err).trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '未知错误'
      throw new Error(detail.replace(/^Error:\s*/i, '').slice(0, 240))
    }
  }
  throw new Error(`找不到 Python（${failures.join('；') || '未设置 DSH_TUXUN_PYTHON'}）；需要 Python 3 + Pillow 才能自动裁切放大`)
}

/** 对已保存图像自动生成四角重叠裁片和中心放大图。 */
export async function autoInspectImage(file, { prefix = null, target = 1024 } = {}) {
  if (process.env.DSH_TUXUN_DISABLE_AUTO_VIEWS === '1') return { ok: false, error: '自动裁切已通过 DSH_TUXUN_DISABLE_AUTO_VIEWS 禁用' }
  try {
    await stat(file)
    const base = path.basename(file, path.extname(file)).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 70) || 'image'
    const dir = path.dirname(file)
    return await runPython(['auto', file, dir, prefix || `${base}-detail`, String(target)])
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 280) }
  }
}

/** 对任意本地图片按区域裁切并放大；region=auto 生成五个细节块。 */
export async function inspectImageView(args = {}) {
  const raw = String(args.path ?? '').trim().replace(/^["']|["']$/g, '')
  if (!raw) return '无法执行：需要本地图片 path（绝对路径，或当前会话可见的截图/卫星图/街景图路径）。'
  const file = path.resolve(raw)
  try {
    const info = await stat(file)
    if (!info.isFile()) return `无法执行：${file} 不是文件。`
  } catch {
    return `无法执行：读不到图片 ${file}。请确认路径来自用户上传、原图或工具返回值。`
  }
  const targetRaw = Number(args.target ?? 1024)
  const target = Number.isFinite(targetRaw) ? Math.max(256, Math.min(2048, Math.round(targetRaw))) : 1024
  const region = String(args.region ?? 'auto').trim().toLowerCase()
  if (region === 'auto') {
    const result = await autoInspectImage(file, { prefix: `view-${Date.now()}-${++viewSeq}`, target })
    if (!result.ok) return `无法执行自动裁切：${result.error}。原图仍可直接用 read_image 读取。`
    return formatImageViewResult(result, `自动裁切放大（源图 ${result.sourceWidth}×${result.sourceHeight}；整图与细节结合看，像素放大不等于新增信息）：`)
  }
  const fixed = {
    center: ['中心', [0.25, 0.25, 0.75, 0.75]],
    topleft: ['左上', [0.0, 0.0, 0.55, 0.55]],
    topright: ['右上', [0.45, 0.0, 1.0, 0.55]],
    bottomleft: ['左下', [0.0, 0.45, 0.55, 1.0]],
    bottomright: ['右下', [0.45, 0.45, 1.0, 1.0]],
  }
  let box
  let label
  if (region === 'custom' || region === 'box') {
    const nums = [args.x0, args.y0, args.x1, args.y1].map(Number)
    if (nums.some(v => !Number.isFinite(v) || v < 0 || v > 1) || nums[0] >= nums[2] || nums[1] >= nums[3]) {
      return '无法执行：custom 需给 x0、y0、x1、y1（0–1 的比例，且 x0<x1、y0<y1）。'
    }
    box = nums
    label = '自定义'
  } else if (fixed[region]) {
    ;[label, box] = fixed[region]
  } else {
    return '无法执行：region 只能是 auto / center / topleft / topright / bottomleft / bottomright / custom。'
  }
  const enhance = args.enhance === true || args.enhance === 'true' ? '1' : '0'
  const dir = outputDir()
  await mkdir(dir, { recursive: true })
  const out = path.join(dir, `view-${Date.now()}-${++viewSeq}.png`)
  try {
    const result = await runPython(['crop', file, out, ...box.map(String), String(target), enhance])
    const extra = enhance === '1' ? '；已做灰度自动对比度与轻微锐化，适合辨认低对比文字/轮廓，颜色线索不要只看增强图' : ''
    return formatImageViewResult(result, `局部裁切放大（${label}，区域 ${box.map(v => Math.round(v * 100) + '%').join('/')}${extra}）：`)
  } catch (err) {
    return `无法执行裁切：${String(err?.message ?? err).slice(0, 260)}。原图仍可直接用 read_image 读取。`
  }
}

/** 把 auto/crop 结果格式化成模型可执行的读图清单。 */
export function formatImageViewResult(result, title = '自动裁切放大：') {
  const lines = [title]
  for (const file of result.files ?? []) lines.push(`- ${file.label}：${file.path}（${file.width}×${file.height}）`)
  lines.push('下一步：先看原图，再按疑点挑对应小图用 read_image 读取；裁片不会创造原图没有的细节，仍看不清或像素不够就如实说明。')
  return lines.join('\n')
}

/** 给地理查询工具使用的自动裁切提示；失败只降级为一行警告，不影响原图。 */
export function formatAutoViewNotice(result) {
  if (!result?.ok) return `自动裁切放大不可用：${result?.error ?? '未知原因'}（原图仍可读；可试 tuxun_image_view 手动裁切）。`
  return formatImageViewResult(result, '自动裁切放大（已随原图生成；细看文字/屋顶/岔口时再用 read_image 读取对应裁片）：')
}

/** 把多张同尺度候选图拼成带 A/B/C/D 标签的总览，便于一次纵向对照。 */
export async function makeComparisonMontage(paths, labels, { cell = 512 } = {}) {
  if (!Array.isArray(paths) || paths.length < 2 || paths.length > 4) return { ok: false, error: '拼图需要 2–4 张候选图片' }
  try {
    const dir = outputDir()
    await mkdir(dir, { recursive: true })
    const out = path.join(dir, `compare-${Date.now()}-${++viewSeq}.png`)
    const result = await runPython(['montage', out, JSON.stringify(labels), JSON.stringify(paths), String(cell)])
    return result
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 260) }
  }
}
