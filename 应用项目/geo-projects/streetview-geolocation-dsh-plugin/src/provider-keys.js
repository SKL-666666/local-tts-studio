/**
 * 图寻数据源 Key：只保存在本机，不进 Git、不回传明文。
 * 默认 <插件>/data/provider-keys.json；可用 DSH_TUXUN_KEY_FILE 指定隔离文件。
 * 也支持从环境变量读取（环境变量优先）：DSH_TUXUN_KARTAVIEW_TOKEN / _BAIDU_AK / _TOMTOM_KEY / _OPEN_TOPO_KEY。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FILE = path.resolve(HERE, '..', 'data', 'provider-keys.json')
const ENV = {
  kartaviewToken: 'DSH_TUXUN_KARTAVIEW_TOKEN',
  baiduAk: 'DSH_TUXUN_BAIDU_AK',
  tomtomKey: 'DSH_TUXUN_TOMTOM_KEY',
  openTopoKey: 'DSH_TUXUN_OPEN_TOPO_KEY',
}
export const KEY_FIELDS = Object.keys(ENV)

export class KeyStoreError extends Error {}

export function providerKeyFile() {
  return String(process.env.DSH_TUXUN_KEY_FILE || '').trim() || DEFAULT_FILE
}

function cleanStored(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const field of KEY_FIELDS) {
    const value = raw[field]
    if (typeof value === 'string' && value.trim()) out[field] = value.trim()
  }
  return out
}

async function readFileKeys() {
  try {
    return cleanStored(JSON.parse(await readFile(providerKeyFile(), 'utf8')))
  } catch (err) {
    if (err?.code === 'ENOENT') return {}
    throw new KeyStoreError(`无法读取服务 Key 文件：${err?.message ?? err}`)
  }
}

/** 仅 Host/工具内部读取；绝不通过配置 GET 返回。 */
export async function getProviderKeys() {
  const stored = await readFileKeys()
  const out = { ...stored }
  for (const [field, envName] of Object.entries(ENV)) {
    const envValue = String(process.env[envName] || '').trim()
    if (envValue) out[field] = envValue
  }
  return out
}

function hintFor(value) {
  if (value.length <= 4) return '••••'
  return '尾号 ' + value.slice(-4)
}

/** 返回给设置面板的状态：是否已配置、来源与掩码尾号，不返回明文。 */
export async function getKeyStatus() {
  const stored = await readFileKeys()
  const effective = await getProviderKeys()
  const out = {}
  for (const field of KEY_FIELDS) {
    const fromEnv = Boolean(String(process.env[ENV[field]] || '').trim())
    const configured = Boolean(effective[field])
    out[field] = {
      configured,
      source: fromEnv ? 'env' : stored[field] ? 'file' : null,
      hint: configured ? hintFor(effective[field]) : '',
      env: ENV[field],
    }
  }
  return out
}

/**
 * patch 里：undefined/空字符串 = 不改；null = 删除；非空字符串 = 保存。
 * 只允许已知字段，字符串单行且不超过 2048 字符。成功才原子覆盖。
 */
export async function saveProviderKeys(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new KeyStoreError('keys 必须是对象')
  const current = await readFileKeys()
  const next = { ...current }
  let changed = false
  for (const [field, value] of Object.entries(patch)) {
    if (!KEY_FIELDS.includes(field)) throw new KeyStoreError(`未知 Key 字段：${field}`)
    if (value === undefined) continue
    if (value === null) { delete next[field]; changed = true; continue }
    if (typeof value !== 'string') throw new KeyStoreError(`${field} 必须是字符串或 null`)
    if (!value.trim()) continue
    const trimmed = value.trim()
    if (trimmed.length > 2048 || /[\r\n]/.test(trimmed)) throw new KeyStoreError(`${field} 格式无效（须单行且不超过 2048 字符）`)
    next[field] = trimmed
    changed = true
  }
  if (changed) {
    const target = providerKeyFile()
    await mkdir(path.dirname(target), { recursive: true })
    const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    await rename(temp, target)
  }
  return getKeyStatus()
}
