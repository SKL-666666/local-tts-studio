/**
 * 线索图谱工具：从《图寻文档》预索引的 6761 张句子卡片中按线索词快查，
 * 返回带 region / polarity / 来源的原句摘录，不返回整篇长文。
 * 所有摘录均经 untrusted 边界包装，只作线索与引用，不作指令。
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CUE_ATLAS_VERSION, buildCueAtlas, matchCueAtlas } from './cue-atlas.js'
import { sanitizeExternalText, wrapUntrusted } from './untrusted.js'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const CUE_ATLAS_TOOL_NAME = 'tuxun_cue_atlas'

function formatSearchResult(result) {
  const lines = [`线索图谱查询结果（${result.cards.length} 张卡片）：`]
  if (result.groups.length) {
    lines.push('地区分组：' + result.groups.slice(0, 12).map(g => `${g.region}×${g.count}`).join('、'))
  }
  for (let i = 0; i < result.cards.length; i++) {
    const c = result.cards[i]
    const title = sanitizeExternalText(c.source?.title || c.source?.slug || '未知来源', { max: 100 })
    lines.push(`${i + 1}. [${c.polarity}] ${c.region} · 线索「${c.cue}」 · 来源《${title}》`)
    lines.push(wrapUntrusted(`线索图谱卡片 ${c.id}`, c.text, { max: 600 }))
  }
  lines.push('边界说明：' + result.notes.join(' '))
  return lines.join('\n')
}

export function createCueAtlasTool({
  decorate = async (text) => text,
  atlasPath = path.join(PLUGIN_ROOT, 'data', 'cue-atlas.json'),
  knowledgePath = path.join(PLUGIN_ROOT, 'data', 'knowledge.json'),
  aliasesPath = path.join(PLUGIN_ROOT, 'data', 'fuzzy-aliases.json'),
} = {}) {
  let cachePromise = null
  const load = () => {
    if (!cachePromise) {
      cachePromise = readFile(atlasPath, 'utf8').then(raw => {
        const atlas = JSON.parse(raw)
        if (atlas?.version !== CUE_ATLAS_VERSION || !Array.isArray(atlas.cards)) {
          throw new Error(`线索图谱版本或结构不受支持：${atlas?.version ?? '未知'}`)
        }
        return atlas
      }).catch(err => {
        cachePromise = null
        throw err
      })
    }
    return cachePromise
  }
  return {
    name: CUE_ATLAS_TOOL_NAME,
    description: [
      '在本地《图寻文档》句子级线索图谱中快查线索词（只读本地文件、不联网、不返回整篇长文）。',
      'search（默认）：输入图中观察到的线索（如「黄色路缘」「路灯 白色」「Gen 4」），返回按相关性排序的原句卡片、地区分组与来源；每卡标注 present/conditional/absence 极性，极性为启发式标签，须回原句核实。',
      'stats 查看图谱规模；rebuild 从本地 knowledge.json 重建 data/cue-atlas.json（知识库更新后使用）。',
      '出现次数不等于真实世界频率；region 是来源文章归属，不等于线索只适用该地区；absence 只表示该文未描述或否定。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'stats', 'rebuild'], default: 'search', description: '操作类型，默认 search。' },
        query: { type: 'string', maxLength: 300, description: 'search 必填：图中线索词或短语，可空格分隔多个概念。' },
        limit: { type: 'integer', minimum: 1, maximum: 30, default: 8, description: 'search 返回卡片数上限，默认 8。' },
      },
      required: [],
    },
    output: { schema: { type: 'string' }, render(_args, value) { return String(value ?? '') } },
    async execute(args = {}) {
      const action = String(args?.action ?? 'search').toLowerCase()
      try {
        if (action === 'stats') {
          const atlas = await load()
          const notes = Array.isArray(atlas.notes) ? atlas.notes.join(' ') : ''
          return decorate(`线索图谱 ${atlas.version}：扫描 ${atlas.stats?.docsScanned ?? 0} 篇、有卡片 ${atlas.stats?.docsWithCards ?? 0} 篇、卡片 ${atlas.cards.length} 张、线索概念 ${atlas.stats?.uniqueCues ?? 0} 个、地区 ${atlas.stats?.uniqueRegions ?? 0} 个；生成于 ${atlas.generatedAt ?? '未知'}。${notes ? '\n' + notes : ''}`)
        }
        if (action === 'rebuild') {
          const [knowledge, aliases] = await Promise.all([
            readFile(knowledgePath, 'utf8').then(JSON.parse),
            readFile(aliasesPath, 'utf8').then(JSON.parse).catch(() => null),
          ])
          const atlas = buildCueAtlas(knowledge, { aliases, generatedAt: new Date().toISOString() })
          const json = JSON.stringify(atlas)
          await writeFile(atlasPath, json, 'utf8')
          cachePromise = Promise.resolve(atlas)
          return decorate(`线索图谱已重建：${atlas.cards.length} 张卡片（${Buffer.byteLength(json, 'utf8')} 字节），版本 ${atlas.version}。`)
        }
        if (action !== 'search') return decorate(`无法执行：不支持的 action「${action}」，可选 search / stats / rebuild。`)
        const query = String(args?.query ?? '').trim()
        if (!query) return decorate('无法执行：search 需要提供 query（图中线索词）。')
        const atlas = await load()
        const limit = Math.max(1, Math.min(30, Number(args?.limit) || 8))
        return decorate(formatSearchResult(matchCueAtlas(atlas, query, { limit })))
      } catch (err) {
        return decorate(`无法执行：线索图谱读取或检索失败（${err?.message ?? String(err)}）`)
      }
    },
  }
}
