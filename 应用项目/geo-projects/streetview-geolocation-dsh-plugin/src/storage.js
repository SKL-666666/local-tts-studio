/**
 * 图寻插件的本地持久状态：证据账本与配额账本。
 * 默认保存在 ~/.dsh-tuxun-state；可用 DSH_TUXUN_STATE_DIR 指向别的目录（自检/隔离环境）。
 * 写入使用同目录临时文件 + 原子替换；同一进程内按文件串行，避免并发工具调用互相覆盖。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const queues = new Map()

export function stateDir() {
  const custom = String(process.env.DSH_TUXUN_STATE_DIR ?? '').trim()
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.dsh-tuxun-state')
}

export function nowIso() {
  return new Date().toISOString()
}

export function dayKey(date = new Date(), timeZone = 'Asia/Shanghai') {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  }
}

function statePath(file) {
  return path.join(stateDir(), file)
}

async function load(file, initial) {
  try {
    return JSON.parse(await readFile(statePath(file), 'utf8'))
  } catch (err) {
    if (err?.code === 'ENOENT') return structuredClone(initial)
    throw new Error(`图寻插件状态文件损坏（${statePath(file)}）：${err?.message ?? err}`)
  }
}

export async function readState(file, initial) {
  return load(file, initial)
}

/**
 * 读取→修改→写回。mutate 抛错时不会写回；同一状态文件的修改按到达顺序执行。
 */
export function withState(file, initial, mutate) {
  const full = statePath(file)
  const previous = queues.get(full) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(async () => {
    const state = await load(file, initial)
    const result = await mutate(state)
    await mkdir(stateDir(), { recursive: true, mode: 0o700 })
    const temp = `${full}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    await rename(temp, full)
    return result
  })
  queues.set(full, run.catch(() => {}))
  return run
}
