/**
 * 图寻配额闸门：按服务记录本地每日预算 + 单张图 10% 上限。
 *
 * 默认策略在 data/quota-policy.json：
 * - 每天最多 10 张图片任务；
 * - 每张图对每个服务的调用上限 = floor(该服务 dailyLimit × perImageFraction)；
 * - 超过单图上限必须由用户明确同意，先登记 approve 才能继续 acquire；
 * - 当日总消耗绝不超过 dailyLimit。
 *
 * 插件自己接入的外部请求必须先 await acquireQuota(...)，allowed=false 时不发请求。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dayKey, nowIso, withState } from './storage.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const POLICY_FILE = path.resolve(HERE, '..', 'data', 'quota-policy.json')
const FILE = 'quota.json'
const INITIAL = {
  version: 1,
  day: null,
  usage: {},
  images: [],
  activeImageId: null,
  imageUsage: {},
  approvals: {},
  audit: [],
}

export class QuotaError extends Error {}

async function loadPolicy() {
  let raw
  try {
    raw = JSON.parse(await readFile(POLICY_FILE, 'utf8'))
  } catch (err) {
    throw new QuotaError(`无法读取配额策略 ${POLICY_FILE}：${err?.message ?? err}`)
  }
  const tz = String(raw.timezone || 'Asia/Shanghai')
  const dailyImageLimit = Math.trunc(Number(raw.dailyImageLimit))
  const fraction = Number(raw.perImageFraction)
  if (!(dailyImageLimit >= 1)) throw new QuotaError('quota-policy.json：dailyImageLimit 必须为正整数')
  if (!(fraction > 0 && fraction <= 1)) throw new QuotaError('quota-policy.json：perImageFraction 必须在 (0, 1]')
  const services = {}
  for (const [key, value] of Object.entries(raw.services ?? {})) {
    const dailyLimit = Math.trunc(Number(value?.dailyLimit))
    if (!(dailyLimit >= 1)) throw new QuotaError(`quota-policy.json：服务 ${key} 的 dailyLimit 必须为正整数`)
    services[key] = { ...value, dailyLimit }
  }
  if (!Object.keys(services).length) throw new QuotaError('quota-policy.json：没有配置任何服务')
  return { timezone: tz, dailyImageLimit, fraction, services, note: String(raw.note ?? '') }
}

function ensureDay(state, day) {
  if (state.day === day) return false
  state.day = day
  state.usage = {}
  state.images = []
  state.activeImageId = null
  state.imageUsage = {}
  state.approvals = {}
  state.audit = []
  return true
}

function pushAudit(state, event) {
  state.audit ??= []
  state.audit.push({ at: nowIso(), ...event })
  if (state.audit.length > 300) state.audit = state.audit.slice(-300)
}

function perImageLimitFor(service, policy) {
  return Math.max(1, Math.floor(service.dailyLimit * policy.fraction))
}

function serviceInfo(policy, name) {
  const service = String(name ?? '').trim().toLowerCase()
  const cfg = policy.services[service]
  if (!cfg) throw new QuotaError(`未知服务“${name}”。可用服务：${Object.keys(policy.services).join(' / ')}`)
  return { service, cfg }
}

function normalizeUnits(value, label = 'units') {
  const units = Math.trunc(Number(value))
  if (!Number.isFinite(units) || units < 1) throw new QuotaError(`${label} 必须是 ≥1 的整数`)
  return units
}

function createImage(state, policy, title) {
  if (state.images.length >= policy.dailyImageLimit) return null
  const seq = state.images.length + 1
  const id = `img-${String(state.day).replace(/-/g, '')}-${seq}`
  const image = { id, title: String(title ?? '').trim() || `图片任务 ${seq}`, startedAt: nowIso() }
  state.images.push(image)
  state.activeImageId = id
  state.imageUsage[id] ??= {}
  state.approvals[id] ??= {}
  pushAudit(state, { type: 'start_image', imageId: id, title: image.title })
  return image
}

function currentImage(state, requestedId) {
  if (requestedId) {
    const id = String(requestedId).trim()
    const found = state.images.find(i => i.id === id)
    if (!found) throw new QuotaError(`当前日期 ${state.day} 没有图片任务 ${id}`)
    return found
  }
  return state.images.find(i => i.id === state.activeImageId) ?? null
}

export async function getQuotaStatus() {
  const policy = await loadPolicy()
  const now = new Date()
  const day = dayKey(now, policy.timezone)
  return withState(FILE, INITIAL, state => {
    ensureDay(state, day)
    const active = currentImage(state, state.activeImageId)
    const services = {}
    for (const [name, cfg] of Object.entries(policy.services)) {
      const perImageLimit = perImageLimitFor(cfg, policy)
      const imageId = active?.id
      services[name] = {
        label: cfg.label ?? name,
        unit: cfg.unit ?? '次',
        dailyLimit: cfg.dailyLimit,
        usedToday: state.usage[name] ?? 0,
        perImageLimit,
        usedByActiveImage: imageId ? (state.imageUsage[imageId]?.[name] ?? 0) : 0,
        approvedExtraForActiveImage: imageId ? (state.approvals[imageId]?.[name] ?? 0) : 0,
      }
    }
    return {
      day,
      timezone: policy.timezone,
      dailyImageLimit: policy.dailyImageLimit,
      imagesUsed: state.images.length,
      activeImage: active,
      fraction: policy.fraction,
      note: policy.note,
      services,
      auditsToday: state.audit.length,
    }
  })
}

export async function startImage({ title } = {}) {
  const policy = await loadPolicy()
  const day = dayKey(new Date(), policy.timezone)
  return withState(FILE, INITIAL, state => {
    ensureDay(state, day)
    const image = createImage(state, policy, title)
    if (!image) {
      return { allowed: false, reason: 'daily_image_limit', day, used: state.images.length, limit: policy.dailyImageLimit }
    }
    return { allowed: true, day, image, used: state.images.length, limit: policy.dailyImageLimit }
  })
}

/**
 * 预占额度。allowed=true 才可执行外部请求；调用失败不退额度（防止循环重试烧免费额度）。
 * 过量时返回 reason='approval_required' 或 'daily_limit_exhausted'，不扣额度、不发请求。
 */
export async function acquireQuota({ service: serviceName, units = 1, purpose = '', imageId } = {}) {
  const policy = await loadPolicy()
  const { service, cfg } = serviceInfo(policy, serviceName)
  const amount = normalizeUnits(units, 'units')
  const day = dayKey(new Date(), policy.timezone)
  return withState(FILE, INITIAL, state => {
    ensureDay(state, day)
    let image = currentImage(state, imageId)
    if (!image) {
      image = createImage(state, policy, purpose)
      if (!image) {
        return {
          allowed: false,
          reason: 'daily_image_limit',
          service,
          requested: amount,
          day,
          imagesUsed: state.images.length,
          dailyImageLimit: policy.dailyImageLimit,
        }
      }
    }
    const dailyLimit = cfg.dailyLimit
    const perImageLimit = perImageLimitFor(cfg, policy)
    const usedToday = state.usage[service] ?? 0
    const usedByImage = state.imageUsage[image.id]?.[service] ?? 0
    const extraApproved = state.approvals[image.id]?.[service] ?? 0
    const base = { service, requested: amount, imageId: image.id, day, dailyLimit, usedToday, perImageLimit, usedByImage, extraApproved }
    if (usedToday + amount > dailyLimit) {
      return {
        ...base,
        allowed: false,
        reason: 'daily_limit_exhausted',
        remainingToday: Math.max(0, dailyLimit - usedToday),
      }
    }
    if (usedByImage + amount > perImageLimit + extraApproved) {
      return {
        ...base,
        allowed: false,
        reason: 'approval_required',
        baseRemainingForImage: Math.max(0, perImageLimit - usedByImage),
        excess: usedByImage + amount - (perImageLimit + extraApproved),
      }
    }
    state.usage[service] = usedToday + amount
    state.imageUsage[image.id] ??= {}
    state.imageUsage[image.id][service] = usedByImage + amount
    pushAudit(state, { type: 'acquire', service, units: amount, imageId: image.id, purpose: String(purpose ?? '').trim() })
    return {
      ...base,
      allowed: true,
      usedToday: usedToday + amount,
      usedByImage: usedByImage + amount,
    }
  })
}

/**
 * 只在用户于对话中明确同意后调用：为当前图片的某个服务登记额外额度。
 * 批准不会消耗额度，也不会绕过当日总额度。
 */
export async function approveQuota({ service: serviceName, units = 1, note, imageId } = {}) {
  const policy = await loadPolicy()
  const { service, cfg } = serviceInfo(policy, serviceName)
  const amount = normalizeUnits(units, 'units')
  const consent = String(note ?? '').trim()
  if (!consent) throw new QuotaError('approve 必须填写 note（记录用户在哪句话里明确同意）')
  const day = dayKey(new Date(), policy.timezone)
  return withState(FILE, INITIAL, state => {
    ensureDay(state, day)
    const image = currentImage(state, imageId)
    if (!image) throw new QuotaError('还没有当前图片任务；先开案 / 使用配额，再登记用户批准')
    state.approvals[image.id] ??= {}
    state.approvals[image.id][service] = (state.approvals[image.id][service] ?? 0) + amount
    pushAudit(state, { type: 'approve', service, units: amount, imageId: image.id, note: consent })
    return {
      allowed: true,
      service,
      units: amount,
      imageId: image.id,
      day,
      approvedExtra: state.approvals[image.id][service],
      dailyLimit: cfg.dailyLimit,
      usedToday: state.usage[service] ?? 0,
      perImageLimit: perImageLimitFor(cfg, policy),
      usedByImage: state.imageUsage[image.id]?.[service] ?? 0,
    }
  })
}

export function formatQuotaStatus(status) {
  const lines = [
    `图寻配额闸门｜${status.day}（${status.timezone}）`,
    `今日图片任务：${status.imagesUsed}/${status.dailyImageLimit}${status.activeImage ? `；当前 ${status.activeImage.id}《${status.activeImage.title}》` : '；暂无当前图片'}`,
    '服务预算（本地统计，调用前须 acquire 预留）：',
  ]
  for (const [name, s] of Object.entries(status.services)) {
    const imagePart = status.activeImage
      ? `本图 ${s.usedByActiveImage}/${s.perImageLimit}${s.approvedExtraForActiveImage ? ` + 已批 ${s.approvedExtraForActiveImage}` : ''}`
      : '本图 —'
    lines.push(`- ${name}（${s.label}，${s.unit}）：今日 ${s.usedToday}/${s.dailyLimit}；${imagePart}`)
  }
  lines.push(`规则：每天最多 ${status.dailyImageLimit} 张图；每张图每服务默认 ≤ 当日额度的 ${Math.round(status.fraction * 100)}%。超单图上限须停下征得用户明确同意，再 approve；当日总额度是硬上限。`)
  return lines.join('\n')
}

export function formatStartResult(result) {
  if (!result.allowed) {
    return `配额拒绝：今日图片任务已达上限 ${result.used}/${result.limit}。今天不能再自动开始新图片；等到次日重置，或由你在配置中明确提高 dailyImageLimit。`
  }
  return `今日图片任务已登记：${result.image.id}《${result.image.title}》（${result.used}/${result.limit}）。分析这张图时，外部数据调用必须经 tuxun_quota acquire 预留。`
}

export function formatAcquireResult(result) {
  if (result.allowed) {
    const extra = result.extraApproved ? `+已批 ${result.extraApproved}` : ''
    return `配额允许：${result.service} ${result.requested} 次（${result.imageId}；今日 ${result.usedToday}/${result.dailyLimit}；本图 ${result.usedByImage}/${result.perImageLimit}${extra}）。已扣预留，现在才可发这一次实际请求；同一结果应缓存，失败/重试不要重复 acquire。`
  }
  if (result.reason === 'approval_required') {
    return `配额闸门暂停：${result.service} 请求 ${result.requested} 次会超过本图上限（本图已用 ${result.usedByImage}/${result.perImageLimit}${result.extraApproved ? ` + 已批 ${result.extraApproved}` : ''}；今日 ${result.usedToday}/${result.dailyLimit}）。尚未扣额度、也未发请求。\n必须：向用户说明用途、次数和预计收益，等用户明确同意后，才能调用 tuxun_quota action="approve"（units=超出所需、note=用户同意的原话）；不要自行 approve，也不要绕过闸门。`
  }
  if (result.reason === 'daily_limit_exhausted') {
    return `今日总额度不足：${result.service} 今日已用 ${result.usedToday}/${result.dailyLimit}，再要 ${result.requested} 次会超额；剩余 ${result.remainingToday}。未扣额度、未发请求。不能再 acquire，等次日重置或改配置。`
  }
  if (result.reason === 'daily_image_limit') {
    return `配额拒绝：今日图片任务已达 ${result.imagesUsed}/${result.dailyImageLimit}，无法为新图片扣额度；未发请求。`
  }
  return `配额闸门拒绝：${result.reason ?? 'unknown'}`
}

export function formatApproveResult(result) {
  return `已登记用户批准：${result.imageId} 的 ${result.service} 额外 +${result.units}（该图累计批准 ${result.approvedExtra}）。这只放宽单图上限；实际发请求前仍要 acquire，并受今日总额度 ${result.usedToday}/${result.dailyLimit} 约束。`
}
