/**
 * `/tuxun` 斜杠命令：在交互式 UI 的命令面板里直接速查本地知识库。
 * 命令不产生模型消息、不消耗 token；完整街景推理仍在「图寻模式」会话里完成。
 */
import { browseCatalog, readArticle, searchKnowledge, SEARCH_MODE_LABELS } from './knowledge.js'
import { formatLedger, getLedger } from './ledger.js'
import { formatQuotaStatus, getQuotaStatus } from './quota.js'

const HELP_TEXT = [
  '图寻速查（/tuxun）',
  '  /tuxun <线索词>        本地《图寻文档》智能检索，如 /tuxun 棱状电线杆',
  '  /tuxun read <slug> [offset]  读一篇文章（默认 3000 字，从 offset 继续）',
  '  /tuxun catalog [词]    看完整目录树或按标题/路径找条目',
  '  /tuxun status          看当前证据账本与配额',
  '  /tuxun help            显示本帮助',
  '要完整分析一张街景图，请新建会话并选择「图寻模式」发送图片或描述。',
].join('\n')

function shortText(text, max = 190) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)} …` : clean
}

function formatQuickSearch(result, limit = 5) {
  const modeLabel = SEARCH_MODE_LABELS[result.mode] ?? result.mode
  if (result.error) return `图寻速查：${result.error}`
  if (!result.hits.length) {
    const fallback = result.fallback
    return [
      `图寻速查：“${result.query}” — 检索强度：无命中（${modeLabel}）`,
      '建议：先短词或同义线索再试；本地没有时用现有 web_search 联网搜，不必另装搜索工具。',
      `外搜词：${fallback.query}；站内：${fallback.siteQuery}`,
      `Bing：${fallback.bingUrl}`,
      `百度：${fallback.baiduUrl}`,
    ].join('\n')
  }
  const lines = [`图寻速查：“${result.query}” — 检索强度：${result.quality.label}（${modeLabel}）；共 ${result.total} 篇候选。`]
  if (result.expanded?.length) {
    lines.push(`模糊扩展：${result.expanded.map(g => `${g.name} → ${g.terms.join(' / ')}`).join('；')}`)
  }
  result.hits.slice(0, limit).forEach((hit, i) => {
    lines.push(`${i + 1}. 《${hit.title}》 [${hit.slug}]${hit.path?.length ? ` — ${hit.path.join(' / ')}` : ''}`)
    if (hit.snippet) lines.push(`   ${shortText(hit.snippet)}`)
  })
  const first = result.hits[0]?.slug
  if (first) lines.push(`读全文：/tuxun read ${first}`)
  if (result.quality.level === 'weak') {
    lines.push('命中偏弱：只作线索，不要当结论。可换更短关键词，或 /tuxun catalog 找目录；仍不够再用现有 web_search / web_fetch 查外网。')
    const fallback = result.fallback
    if (fallback) {
      lines.push(`外搜词：${fallback.query}${fallback.siteQuery ? `；语雀站内：${fallback.siteQuery}` : ''}`)
      lines.push(`Bing：${fallback.bingUrl}`)
      lines.push(`百度：${fallback.baiduUrl}`)
    }
  } else if (result.quality.level === 'medium') {
    lines.push('命中中等：先读原文核对，再决定是否补当前事实；别只凭标题下结论。')
  } else {
    lines.push('命中较强：读原文核对；具体年份、覆盖和政策仍以实图/官方资料为准。')
  }
  return lines.join('\n')
}

function formatQuickCatalog(result) {
  if (!result.rows.length) return `图寻目录：没有匹配“${result.query}”。`
  const lines = [result.scope === 'top' ? '图寻文档·顶级目录：' : `图寻目录匹配“${result.query}”：`]
  for (const e of result.rows.slice(0, 18)) {
    if (e.kind === 'section') lines.push(`▸ ${[...e.path, e.title].join(' / ')}（${e.childCount} 项）`)
    else if (e.kind === 'doc') lines.push(`《${e.title}》 [${e.slug}]${e.available === false ? '（正文不可读）' : ''}`)
    else if (e.kind === 'link') lines.push(`↗ ${[...e.path, e.title].join(' / ')} → ${e.href}`)
  }
  if (result.total > 18) lines.push(`… 还有 ${result.total - 18} 条，用更具体的词再次 /tuxun catalog。`)
  return lines.join('\n')
}

async function runCommand(rawInput) {
  const raw = String(rawInput ?? '').trim()
  if (!raw || /^(help|帮助|\?)$/i.test(raw)) return { kind: 'success', text: HELP_TEXT }
  if (/^(status|状态)$/i.test(raw)) {
    const { active } = await getLedger()
    return {
      kind: 'success',
      text: [formatLedger(active), '', formatQuotaStatus(await getQuotaStatus())].join('\n'),
    }
  }
  const read = raw.match(/^read\s+(\S+)(?:\s+(\d+))?/i)
  if (read) {
    const ref = read[1]
    const offset = Number(read[2] ?? 0)
    const result = await readArticle(ref, { offset, limit: 3000 })
    if (result.status === 'not-found') return { kind: 'success', text: `图寻速查：没有找到文章“${ref}”。可先 /tuxun ${ref} 搜一下。` }
    if (result.status === 'ambiguous') {
      return {
        kind: 'success',
        text: [`“${ref}”匹配多篇，请用 slug：`, ...result.candidates.map(c => `- 《${c.title}》 [${c.slug}]`)].join('\n'),
      }
    }
    if (result.status !== 'ok') {
      return { kind: 'success', text: `《${result.doc.title}》当前不可读：${result.doc.unavailableReason || '语雀未返回正文'}` }
    }
    return {
      kind: 'success',
      text: [
        `《${result.doc.title}》 [${result.doc.slug}]${result.doc.sectionPath?.length ? ` — ${result.doc.sectionPath.join(' / ')}` : ''}`,
        result.offset > 0 ? `（正文第 ${result.offset + 1}–${result.end} 字，共 ${result.total} 字）` : `（${result.total} 字）`,
        '',
        result.content,
        result.hasMore ? `\n… 未读完，继续：/tuxun read ${result.doc.slug} ${result.end}` : '\n（已到文末）',
      ].join('\n'),
    }
  }
  const catalog = raw.match(/^catalog(?:\s+(.+))?$/i)
  if (catalog) return { kind: 'success', text: formatQuickCatalog(await browseCatalog({ query: catalog[1]?.trim() ?? '', limit: 80 })) }
  const query = raw.replace(/^search\s+/i, '').trim()
  const result = await searchKnowledge(query, { limit: 5, mode: 'smart' })
  return { kind: 'success', text: formatQuickSearch(result, 5) }
}

export function registerTuxunCommands(commandCtx) {
  commandCtx.commands.register({
    name: 'tuxun',
    description: '图寻速查：查本地《图寻文档》、读原文或看状态（不经过模型，不耗 token）',
    input: { hint: '<线索词> | read <slug> | catalog [词] | status | help' },
    handler: async ({ rawInput }) => {
      try {
        return await runCommand(rawInput)
      } catch (err) {
        return { kind: 'error', text: `图寻速查出错：${err?.message ?? err}` }
      }
    },
  })
}
