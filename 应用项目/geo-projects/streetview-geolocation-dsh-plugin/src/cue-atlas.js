/**
 * 《图寻文档》线索图谱（cue-atlas-v1）。
 *
 * 把 knowledge.json 的长文离线压缩为可本地检索的「原句 + 线索概念 + 极性 + 来源」
 * 卡片。运行时只读 data/cue-atlas.json，不再把全量长文交给模型上下文。
 *
 * - buildCueAtlas(knowledge, options?)：纯内存构建，不读写文件、不依赖模块可变状态。
 * - matchCueAtlas(atlas, query, {limit})：只读 atlas，按线索概念、同义扩展、原文短语、
 *   标题/地区命中综合打分，返回 top 卡及按 region 的分组摘录。
 * - 直接运行 `node src/cue-atlas.js`：读 data/knowledge.json + data/fuzzy-aliases.json，
 *   生成 data/cue-atlas.json。
 *
 * 重要边界：极性是基于原句连接词/限定词的启发式分类；卡片只是来源句摘录，不是统计结论。
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { normalizeText } from './knowledge-search.js'

export const CUE_ATLAS_VERSION = 'cue-atlas-v1'
export const DISCLAIMER_NOTE = '这是对来源句子的分组摘录，出现次数不等于真实世界频率；absence只表示该文章未描述/否定，不代表当地绝无。'
export const REGION_NOTE = 'region是来源文章归属，不等于线索只适用该地区，须读原句条件与来源。'
export const POLARITY_NOTE = '极性由否定、条件或限定词启发式标注，可能受同句其他成分影响，须回到原句核实。'

const MIN_CARD_CHARS = 8
const MAX_CARD_CHARS = 320
const PER_DOC_CUE_MAX = 4
const PER_CUE_MAX = 240
const PER_REGION_CUE_MAX = 2
const DEFAULT_LIMIT = 8
const MAX_CARDS_LIMIT = 12000
// 目标：紧凑 JSON 的 UTF-8 字节数尽量低于 3 MB；预算留出统计字段与序列化余量。
const DEFAULT_MAX_BYTES = 2_950_000

/** data/fuzzy-aliases.json 的内置快照；CLI/调用方也可传入 options.aliases 覆盖。 */
export const BUILTIN_ALIAS_GROUPS = Object.freeze([
  {
    name: '波纹/棱状杆体',
    triggers: ['棱状', '棱形', '棱柱', '凹槽', '沟槽', '条纹', '螺纹', '波纹', '横纹', '竖纹', 'ribbed', 'fluted', 'grooved'],
    expand: ['凹槽', '条纹', '棱柱', '螺纹', '沟槽', '波纹', '棱', 'ribbed', 'fluted', 'grooved'],
  },
  {
    name: '电线杆',
    triggers: ['电线杆', '电杆', '电线柱', '电线木杆', '线杆', 'utility pole', 'utility poles', 'power pole', 'power poles', 'telephone pole', 'telephone poles'],
    expand: ['电线杆', '电杆', '电线柱', '电线木杆', 'utility pole', 'power pole', 'telephone pole'],
  },
  {
    name: '路桩/防撞柱',
    triggers: ['路桩', '防撞柱', '警示柱', '示警柱', '导向柱', '导向标', '轮廓标', '反光柱', 'bollard', 'bollards', 'delineator', 'delineators', 'reflector post', 'reflective post'],
    expand: ['路桩', '防撞柱', '警示柱', '示警柱', '导向柱', '轮廓标', '反光柱', 'bollard', 'bollards', 'delineator'],
  },
  {
    name: '车牌/牌照',
    triggers: ['车牌', '牌照', '号牌', '车辆号牌', '车牌号', 'license plate', 'license plates', 'number plate', 'number plates', 'registration plate', 'registration plates'],
    expand: ['车牌', '牌照', '号牌', '车牌号', 'license plate', 'number plate', 'registration plate'],
  },
  {
    name: '蓝色车牌/蓝底白字',
    triggers: ['蓝牌', '蓝色车牌', '蓝底车牌', '蓝底白字', '蓝底', 'blue license plate', 'blue plate'],
    expand: ['蓝色车牌', '蓝底车牌', '蓝底白字', '蓝牌', '蓝色牌照', 'blue license plate'],
  },
  {
    name: '黄色车牌/黄底黑字',
    triggers: ['黄牌', '黄色车牌', '黄底车牌', '黄底黑字', '黄底', 'yellow license plate', 'yellow plate'],
    expand: ['黄色车牌', '黄底车牌', '黄底黑字', '黄牌', '黄色牌照', 'yellow license plate'],
  },
  {
    name: '路缘/路牙',
    triggers: ['路缘', '路缘石', '路牙', '道牙', '路沿', '路沿石', '马路牙子', 'curb', 'curbs', 'kerb', 'kerbs'],
    expand: ['路缘', '路缘石', '路沿', '路沿石', '路牙', '道牙', '马路牙子', 'curb', 'kerb'],
  },
  {
    name: '黄色路缘/黄色路牙',
    triggers: ['黄色路缘', '黄色路缘石', '黄色路牙', '黄色路沿', '黄色路侧石', 'yellow curb', 'yellow curbs', 'yellow kerb', 'yellow kerbs'],
    expand: ['黄色路缘', '黄色路缘石', '黄色路沿', '黄色路沿石', '黄色路牙', '黄色路牙石', 'yellow curb', 'yellow kerb'],
    near: [{ left: ['黄色'], right: ['路缘石', '路缘', '路沿石', '路沿', '路牙石', '路牙'], window: 10 }],
  },
  {
    name: '黄色道路标线/黄色边线',
    triggers: ['黄色边线', '道路黄边', '黄色标线', '黄色实线', '黄色路侧线', '黄色道路标线', '黄色车道线', 'yellow edge line', 'yellow line', 'yellow lines', 'yellow road line'],
    expand: ['黄色边线', '道路黄边', '道路黄线', '黄色标线', '黄色实线', '黄色路侧线', 'yellow edge line', 'yellow road line'],
  },
  {
    name: '道路标线/车道线',
    triggers: ['道路标线', '路面标线', '地面标线', '交通标线', '标线', '车道线', 'road marking', 'road markings', 'lane marking', 'lane markings'],
    expand: ['道路标线', '路面标线', '地面标线', '交通标线', '标线', '车道线', 'road markings', 'lane markings'],
  },
  {
    name: '双黄线',
    triggers: ['双黄线', '双黄实线', 'double yellow line', 'double yellow lines'],
    expand: ['双黄线', '双黄实线', 'double yellow line', 'double yellow lines'],
  },
  {
    name: '路牌/交通标志',
    triggers: ['交通标志', '交通标识', '道路标志', '路牌', '指示牌', '路名牌', '街名牌', '街道名牌', 'road sign', 'road signs', 'traffic sign', 'traffic signs'],
    expand: ['交通标志', '交通标识', '道路标志', '路牌', '指示牌', '路名牌', '街名牌', '街道名牌', 'road sign', 'traffic sign'],
  },
  {
    name: '出租车',
    triggers: ['出租车', '出租汽车', '计程车', '的士', '出租车涂装', 'taxi', 'taxis', 'taxicab', 'cab', 'cabs'],
    expand: ['出租车', '出租汽车', '出租车涂装', '的士', 'taxi', 'taxicab', 'cab'],
  },
  {
    name: '街景车/特殊采集车',
    triggers: ['街景车', '街景拍摄车', '谷歌车', '谷歌街景车', '特殊街景车', 'google car', 'google street view car', 'street view car', 'metacar', 'meta car'],
    expand: ['街景车', '特殊街景车', '谷歌街景车', '谷歌车', 'street view car', 'google car', 'metacar'],
  },
  {
    name: '屋顶水箱/水塔',
    triggers: ['水箱', '水塔', '屋顶水箱', 'water tank', 'water tanks', 'water tower', 'water towers', 'rooftop tank'],
    expand: ['水箱', '屋顶水箱', '水塔', 'water tank', 'water tower'],
  },
  {
    name: '路灯/街灯',
    triggers: ['路灯', '街灯', '路灯杆', 'street light', 'street lights', 'streetlight', 'streetlights', 'street lamp', 'street lamps', 'lamp post', 'lamp posts'],
    expand: ['路灯', '街灯', '路灯杆', 'street light', 'streetlight', 'street lamp', 'lamp post'],
  },
])

/**
 * 通用中文特征词（与别名组去重后作为独立主概念）。一个概念的 terms 是该概念的
 * 同义/变体短语，命中任意一条即归到同一个 cue。
 */
export const BUILTIN_COMMON_CUES = Object.freeze([
  { cue: '路肩', terms: ['路肩', '硬路肩', '土路肩', 'shoulder'] },
  { cue: '路标', terms: ['路标', '路标牌', '路标线'] },
  { cue: '信号灯', terms: ['信号灯', '交通信号灯', '交通灯', '红绿灯', 'traffic light', 'traffic lights', 'traffic signal'] },
  { cue: '护栏', terms: ['护栏', '波形护栏', '防撞护栏', '栏杆', 'guardrail', 'guardrails'] },
  { cue: '围栏', terms: ['围栏', '栅栏', '铁栅栏', '篱笆', '围墙', 'fence', 'fences'] },
  { cue: '屋顶', terms: ['屋顶', '房顶', '楼顶', '屋面', 'rooftop', 'roofs'] },
  { cue: '房屋', terms: ['房屋', '房子', '民居', '住宅', '平房', '楼房', 'house', 'houses'] },
  { cue: '建筑', terms: ['建筑', '建筑物', '建筑群', 'building', 'buildings'] },
  { cue: '门窗', terms: ['门窗', '窗户', '窗框', '门框', '防盗窗', '卷帘门', '百叶窗'] },
  { cue: '树木', terms: ['树木', '行道树', '树冠', '树干', '树枝', '树林', '树皮', '树叶', '树形'] },
  { cue: '植被', terms: ['植被', '草木', '植物', '绿化', '草丛', '草地', 'vegetation'] },
  { cue: '棕榈', terms: ['棕榈', '棕榈树', '棕榈科', '椰子树', '椰树', '棕树', 'palm tree', 'palm trees'] },
  { cue: '仙人掌', terms: ['仙人掌', '仙人球', 'cactus', 'cacti'] },
  { cue: '红土', terms: ['红土', '红壤', '红色土壤', '红土地'] },
  { cue: '土壤', terms: ['土壤', '泥土', '土质', '沙土', '沙质土'] },
  { cue: '山脉', terms: ['山脉', '群山', '山岭', '山地', '山丘', '丘陵', 'mountains', 'mountain range'] },
  { cue: '山峰', terms: ['山峰', '峰顶', '山头', '峰峦', '雪峰', 'mountain peak'] },
  { cue: '岩层', terms: ['岩层', '岩石', '岩壁', '砂岩', '石灰岩', '玄武岩', '花岗岩', '礁石'] },
  { cue: '路名', terms: ['路名', '街名', '街道名', '道路名', '街道路名', '巷名', '路牌名'] },
  { cue: '车牌颜色', terms: ['车牌颜色', '车牌底色', '车牌背景色', '牌照颜色', '车牌配色', '车牌的底色'] },
  { cue: '警车', terms: ['警车', '警用车辆', 'police car', 'police cars', 'police vehicle', 'police vehicles'] },
  { cue: '公交车', terms: ['公交车', '公共汽车', '巴士', 'bus', 'buses'] },
  { cue: '卡车', terms: ['卡车', '货车', '载重卡车', 'truck', 'trucks', 'lorry'] },
  { cue: '车辆', terms: ['车辆', '汽车', '机动车', 'vehicle', 'vehicles'] },
  { cue: '驾驶方向', terms: ['驾驶方向', '行驶方向', '行车方向', '通行方向'] },
  { cue: '靠右', terms: ['靠右行驶', '靠右通行', '右侧通行', '右行制', '靠右', 'right-hand traffic', 'drive on the right'] },
  { cue: '靠左', terms: ['靠左行驶', '靠左通行', '左侧通行', '左行制', '靠左', 'left-hand traffic', 'drive on the left'] },
  { cue: '右舵', terms: ['右舵', '右舵车', 'right-hand drive', 'right hand drive'] },
  { cue: '左舵', terms: ['左舵', '左舵车', 'left-hand drive', 'left hand drive'] },
  { cue: '语言', terms: ['语言', '语种', '官方语言', '母语', '方言'] },
  { cue: '文字', terms: ['文字', '书写系统', '拼写', '字体'] },
  { cue: '字母', terms: ['字母', '拉丁字母', '西里尔字母', '希腊字母', '阿拉伯字母', '英文字母', 'alphabet'] },
  { cue: '电话', terms: ['电话', '电话号码', '电话区号', '固话', '手机号'] },
  { cue: '邮编', terms: ['邮编', '邮政编码', '邮区编号', 'postal code', 'zip code'] },
  { cue: '建筑风格', terms: ['建筑风格', '建筑样式', '建筑形式', '建筑特色', '建筑风貌', '殖民地建筑', '苏联建筑'] },
  { cue: '外墙', terms: ['外墙', '外立面', '墙漆', '墙体', '墙面'] },
  { cue: '砖', terms: ['砖', '砖墙', '砖房', '红砖', '青砖', '瓷砖'] },
  { cue: '瓦', terms: ['瓦片', '瓦房', '屋瓦', '红瓦', '灰瓦', '青瓦', '瓦顶', '瓦屋面', '琉璃瓦', '彩钢瓦', '瓦楞', '瓦面'] },
  { cue: '涂装', terms: ['涂装', '车身涂装', '车漆', '喷漆'] },
  { cue: 'Gen 4', terms: ['gen 4', 'gen4', 'gen-4', '四代街景', '第四代街景', 'gen4街景'] },
])

/* -------------------------------------------------------------------------- */
/* 1. 清洗与分句                                                               */
/* -------------------------------------------------------------------------- */

const URL_RE = /https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/gi
const MD_IMAGE_RE = /!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g
const MD_LINK_RE = /\[([^\[\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g

function decodeHtmlEntities(input) {
  return String(input).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (whole, entity) => {
    const lower = entity.toLowerCase()
    if (lower === 'nbsp' || lower === 'emsp' || lower === 'ensp' || lower === 'thinsp') return ' '
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower === 'copy') return '©'
    if (lower === 'hellip') return '…'
    if (lower === 'mdash') return '—'
    if (lower === 'ndash') return '–'
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        const ch = String.fromCodePoint(code)
        return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(ch) ? ' ' : ch
      }
      return ''
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        const ch = String.fromCodePoint(code)
        return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(ch) ? ' ' : ch
      }
      return ''
    }
    return whole
  })
}

/** HTML（语雀导出）转成保留块级换行的 Markdown-ish 文本；图片标签直接移除。 */
function htmlToMarkdownLines(raw) {
  let s = String(raw ?? '').replace(/\r\n?/g, '\n')
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  s = s.replace(/<img\b[^>]*>/gi, ' ')
  s = s.replace(/<hr\b[^>]*>/gi, '\n')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|details|summary|table|thead|tbody|section|article|ul|ol|pre)>/gi, '\n')
  s = s.replace(/<(?:p|div|li|tr|h[1-6]|blockquote|details|summary|table|thead|tbody|section|article|ul|ol|pre)\b[^>]*>/gi, '\n')
  s = s.replace(/<\/(?:td|th)\s*>/gi, ' ')
  s = s.replace(/<(?:td|th)\b[^>]*>/gi, ' ')
  // 其余行内标签（font/span/strong/a/summary 等）只去掉标记，保留可见文字。
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '')
  return decodeHtmlEntities(s)
}

function isTableSeparator(line) {
  const compact = line.replace(/\s+/g, '')
  if (!compact.includes('|')) return false
  return /^\|?(?::?-{2,}:?\|)+(?::?-{2,}:?)?\|?$/.test(compact)
}

function isHorizontalRule(line) {
  const t = line.trim()
  return /^([-*_])(?:\s*\1){2,}$/.test(t) || /^={3,}$/.test(t)
}

/** 清洗一行 Markdown/HTML 文本，返回可见文本（保留原句用词与标点）。 */
export function cleanCueLine(rawLine) {
  let line = String(rawLine ?? '').trim()
  if (!line) return ''
  line = line.replace(/^(?:\s{0,3}>\s?)+/, '').trim()
  if (!line) return ''
  if (isTableSeparator(line) || isHorizontalRule(line)) return ''

  const bulletMatch = line.match(/^\s*(?:[-*+•·▪▫◦]|\d+[.)、])\s+/)
  let work = line.replace(MD_IMAGE_RE, ' ')
  // “纯链接/引用卡片”判定：去掉链接整体与裸 URL 后不剩实词，或项目符号后只剩 by/图源等署名。
  const outside = work
    .replace(MD_LINK_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(/^\s*(?:[-*+•·▪▫◦]|\d+[.)、])\s+/, '')
    .replace(/[*_~`#>\-–—:：,，.。;；!！?？、()[\]（）【】「」『』"“”'‘’/\\|｜]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const hadLink = MD_LINK_RE.test(work) || /https?:\/\//i.test(line) || /www\./i.test(line)
  MD_LINK_RE.lastIndex = 0
  if (!/[A-Za-z0-9\p{Script=Han}]/u.test(outside)) return ''
  if (bulletMatch && hadLink && /^(?:by|via|credit|photo|image|图源|图片|译者|作者|编辑)\b/i.test(outside)) return ''

  work = work.replace(/^\s*#{1,6}\s*/, '')
  work = work.replace(/^\s*(?:[-*+•·▪▫◦]\s+|\d+[.)、]\s+)/, '')
  work = work.replace(MD_LINK_RE, (whole, label) => label)
  work = work.replace(/\[([^\[\]\n]+)\]\[[^\[\]\n]*\]/g, '$1')
  work = work.replace(/<https?:\/\/[^>]*>/gi, ' ')
  work = work.replace(URL_RE, ' ')
  work = work.replace(/\*\*|__|~~|`+/g, '')
  work = work.replace(/\*/g, '')
  work = work.replace(/\|/g, ' ')
  work = work.replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/gi, '')
  work = work.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\t\r\n]+/g, ' ')
  work = work.replace(/\\([\\`*{}[\]()#+\-.!_>|])/g, '$1')
  work = work.replace(/\s+/g, ' ').trim()
  // 行首/行尾残留的纯排版符号（例如孤立表格竖线、标题装饰）不属于原句。
  work = work.replace(/^[\s|]+|[\s|]+$/g, '')
  return work
}

const LICENSE_NOISE_RE = /(?:版权|著作权|知识共享|CC[ -]?BY\b|Creative\s+Commons|licensed\s+under|license\s*[:：]|all\s+rights\s+reserved|copyright|©|未经(?:作者)?(?:许可|授权|允许)|禁止转载|谢绝转载|禁止复制|转载请注明|转载请(?:联系|注明)|转载(?:前|或者|请|须|需|时|本文)|保留所有权利)/i
const AD_NOISE_RE = /(?:微信公众号|公众号|扫码关注|关注公众号|长按二维码|扫描二维码|二维码关注|加微信群|加QQ群|QQ群|交流群|粉丝群|广告合作|商务合作|投稿邮箱|欢迎投稿|打赏|赞赏|赞助商|点击阅读原文|阅读原文|关注我们|欢迎关注|免责声明|侵权请联系|联系.{0,12}删除)/i
const META_PREFIX_RE = /^(?:作者|编者|译者|原文|翻译|校对|排版|审核|来源|编辑|整理|鸣谢|致谢|参考|参考文献|版权|免责声明|转载|投稿|监制|策划|出品|原文链接|本文链接|公众号|关注|往期|推荐阅读|相关阅读|上一篇|下一篇)\s*[：:｜|]/
const NAV_ONLY_RE = /^(?:目录|目\s*录|table\s+of\s+contents|返回顶部|回到顶部|展开全部|收起|点击展开|上一页|下一页|导航)$/i

/** 行级元信息/目录导航过滤（在分句前）。 */
function isMetaOnlyLine(line) {
  const t = line.trim()
  if (!t) return true
  if (NAV_ONLY_RE.test(t)) return true
  if ([...t].length <= 80 && META_PREFIX_RE.test(t)) return true
  return false
}

/** 句级噪声过滤：版权/license、广告/引流、纯符号/纯链接残留。 */
export function isCueNoise(text) {
  const t = String(text ?? '').trim()
  if (!t) return true
  if (!/[A-Za-z0-9\p{Script=Han}]/u.test(t)) return true
  if (LICENSE_NOISE_RE.test(t)) return true
  if (AD_NOISE_RE.test(t)) return true
  if (NAV_ONLY_RE.test(t)) return true
  if ([...t].length <= 80 && META_PREFIX_RE.test(t)) return true
  return false
}

const SENTENCE_END = new Set(['。', '！', '？', '!', '?', '；', ';'])
const CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '〉', '"', "'"])

function splitSentences(block) {
  const out = []
  const len = block.length
  let start = 0
  let i = 0
  while (i < len) {
    const ch = block[i]
    let boundary = SENTENCE_END.has(ch)
    if (!boundary && ch === '.') {
      const prev = block[i - 1] ?? ''
      const next = block[i + 1] ?? ''
      if (!(/\d/.test(prev) && /\d/.test(next)) && (next === '' || /\s/.test(next) || CLOSERS.has(next))) boundary = true
    }
    if (boundary) {
      let j = i + 1
      while (j < len && (SENTENCE_END.has(block[j]) || block[j] === '.' || block[j] === '…')) j++
      while (j < len && CLOSERS.has(block[j])) j++
      const piece = block.slice(start, j).trim()
      if (piece) out.push(piece)
      start = j
      i = j
      continue
    }
    i++
  }
  const tail = block.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

/** 超过 320 字符的长句按中文逗号/顿号/冒号切为连续片段，仍超长再按码点硬切。 */
function splitLongSentence(sentence) {
  if ([...sentence].length <= MAX_CARD_CHARS) return [sentence]
  const pieces = sentence.match(/[^，,、：:]+[，,、：:]?/g) ?? [sentence]
  const chunks = []
  let current = ''
  for (const piece of pieces) {
    if ([...`${current}${piece}`].length <= MAX_CARD_CHARS) {
      current += piece
      continue
    }
    if (current.trim()) chunks.push(current.trim())
    current = ''
    if ([...piece].length <= MAX_CARD_CHARS) {
      current = piece
    } else {
      const chars = [...piece]
      for (let k = 0; k < chars.length; k += MAX_CARD_CHARS) {
        const seg = chars.slice(k, k + MAX_CARD_CHARS).join('').trim()
        if (seg) chunks.push(seg)
      }
    }
  }
  if (current.trim()) chunks.push(current.trim())
  return chunks
}

/**
 * 从一篇原文抽取候选句子（未做线索命中筛选）。导出以便离线质检清洗/分句。
 * 返回字符串数组，保持原文顺序；同一行中的图片、URL、纯链接卡片不会进入。
 */
export function extractCueSentences(content) {
  const out = []
  const lines = htmlToMarkdownLines(content).split('\n')
  for (const rawLine of lines) {
    const cleaned = cleanCueLine(rawLine)
    if (!cleaned || isMetaOnlyLine(cleaned)) continue
    for (const sentence of splitSentences(cleaned)) {
      const trimmed = sentence.replace(/^[\s，,、;；:：|]+/, '').replace(/[\s|]+$/, '').trim()
      if (!trimmed) continue
      for (const chunk of splitLongSentence(trimmed)) {
        const text = chunk.trim()
        if (!text) continue
        const len = [...text].length
        if (len < MIN_CARD_CHARS || len > MAX_CARD_CHARS) continue
        if (isCueNoise(text)) continue
        out.push(text)
      }
    }
  }
  return out
}

/* -------------------------------------------------------------------------- */
/* 2. 极性启发                                                                 */
/* -------------------------------------------------------------------------- */

const ABSENCE_PHRASES = [
  '没有', '沒冇', '没看到', '没见到', '没发现', '没出现', '没使用', '没用', '未见', '不见', '并未', '并无', '暂无',
  '不存在', '不使用', '不允许', '不发', '缺乏', '缺少', '匮乏', '罕见', '很少见', '少有',
  '少见', '不常见', '几乎不', '几乎没有', '几乎无', '极少见', '极少出现', '极少', '从不', '从未', '绝不', '绝无',
  '全无', '毫无', '不会出现', '不会看到', '不会见到', '看不到', '见不到', '不设', '不施划', '未施划', '不画', '不涂',
  '不刷', '不印', '不含', '不带', '不提供', '很少有', '未发现', '未见到', '未看到', '未配备', '不配备', '不安装',
  '未安装', '不用', '不发', '无任何', '并未见', '不太常见', '并不常见', '很难见到', '难见到',
]
// 单独的“无”按否定前缀处理；避开“无论/无线/无人机/无法/无锡”等固定词。
const WU_NEGATION_RE = /无(?!人机|论|线|法|需|须|疑|比|数|尽|边|忧|偿|私|声|色|味|趣|聊|限|轨|锡|辜)/

export function hasAbsenceMarker(sentence) {
  const text = normalizeText(sentence)
  if (ABSENCE_PHRASES.some(phrase => text.includes(phrase))) return true
  return WU_NEGATION_RE.test(text)
}

const CONDITIONAL_MARKERS = [
  '如果', '假如', '假设', '若是', '若干', '只有', '只要', '除了', '除外', '除非', '但', '不过', '然而', '通常', '一般',
  '多数', '大多', '常见', '多见', '有时', '部分', '一些', '有些', '有的', '某些', '可能', '也许', '或许', '大概',
  '往往', '基本上', '多为', '并非都', '不一定', '取决于', '根据', '视情况', '仅', '只', '几乎',
  '偶尔', '偶见', '多数情况下', '一般来说', '总体上', '不少',
]
const SINGLE_CONDITIONAL_RE = /[但若仅只]/

export function hasConditionalMarker(sentence) {
  const text = normalizeText(sentence)
  if (CONDITIONAL_MARKERS.some(marker => text.includes(marker))) return true
  return SINGLE_CONDITIONAL_RE.test(text)
}

/**
 * 启发式极性：absence 标记优先于 conditional，再否则 present。
 * 只是句子层面的阅读提示，不是事实判定；否定/条件词可能修饰同句其他成分。
 */
export function classifyPolarity(sentence) {
  if (hasAbsenceMarker(sentence)) return 'absence'
  if (hasConditionalMarker(sentence)) return 'conditional'
  return 'present'
}

/**
 * 卡片级极性：否定通常只作用于所在分句，因此在含该线索的分句里找 absence 标记，
 * 避免把“无应急车道，路灯曲线优美”之类判成“没有路灯”。条件/限定仍按整句读取。
 */
function classifyCuePolarity(sentence, cueTerms, nearRules) {
  const norm = normalizeText(sentence)
  const clauses = norm.split(/[，,。；;：:、！？!?]+/u).map(s => s.trim()).filter(Boolean)
  const cueClauses = clauses.filter(clause =>
    matchesAnyTerm(clause, cueTerms) || (nearRules ? matchesNear(clause, nearRules) : false))
  const absenceScope = cueClauses.length ? cueClauses.join('；') : norm
  if (hasAbsenceMarker(absenceScope)) return 'absence'
  if (hasConditionalMarker(sentence)) return 'conditional'
  return 'present'
}

/* -------------------------------------------------------------------------- */
/* 3. 线索词库与术语匹配                                                        */
/* -------------------------------------------------------------------------- */

function uniqueNormalized(values) {
  const seen = new Set()
  const out = []
  for (const value of values ?? []) {
    const n = normalizeText(value)
    if (n && !seen.has(n)) {
      seen.add(n)
      out.push(n)
    }
  }
  return out
}

function sortTermsByLength(terms) {
  return [...terms].sort((a, b) => [...b].length - [...a].length || a.localeCompare(b))
}

function normalizeNear(near) {
  if (!Array.isArray(near)) return null
  const rules = []
  for (const rule of near) {
    if (!rule || typeof rule !== 'object') continue
    const left = uniqueNormalized(rule.left)
    const right = uniqueNormalized(rule.right)
    if (!left.length || !right.length) continue
    const window = Number(rule.window)
    rules.push({ left, right, window: Number.isFinite(window) && window >= 0 ? window : 10 })
  }
  return rules.length ? rules : null
}

/** 把 fuzzy-aliases 与通用词规范成 atlas.lexicon；纯函数，未命中/非法项跳过。 */
export function buildCueLexicon(aliases = BUILTIN_ALIAS_GROUPS, commonCues = BUILTIN_COMMON_CUES) {
  const aliasEntries = []
  const aliasTermSet = new Set()
  for (const group of Array.isArray(aliases) ? aliases : []) {
    if (!group || typeof group !== 'object') continue
    const name = String(group.name ?? '').trim()
    if (!name) continue
    const terms = sortTermsByLength(uniqueNormalized([...(group.triggers ?? []), ...(group.expand ?? [])]))
    if (!terms.length) continue
    const near = normalizeNear(group.near)
    aliasEntries.push({ name, terms, ...(near ? { near } : {}) })
    for (const term of terms) aliasTermSet.add(term)
  }
  const commonEntries = []
  const seenCommon = new Set()
  for (const entry of Array.isArray(commonCues) ? commonCues : []) {
    if (!entry || typeof entry !== 'object') continue
    const cue = String(entry.cue ?? '').trim()
    if (!cue || seenCommon.has(cue) || aliasEntries.some(a => a.name === cue)) continue
    const terms = sortTermsByLength(uniqueNormalized(entry.terms ?? []).filter(t => !aliasTermSet.has(t)))
    if (!terms.length) continue
    seenCommon.add(cue)
    commonEntries.push({ cue, terms })
  }
  return { aliases: aliasEntries, common: commonEntries }
}

/**
 * 归一化文本中是否完整出现 term。
 * - 纯 ASCII 字母/数字/空格/点/下划线/连字符：按英文词边界，cab 不命中 taxicab，gen 不命中 generations。
 * - 中文或混合词：按规范化后的连续子串，直接 includes。
 */
export function includesCueTerm(normalizedText, term) {
  if (!normalizedText || !term) return false
  if (/^[a-z0-9][a-z0-9 ._-]*$/.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const before = /^[a-z]+$/.test(term) ? '(^|[^a-z])' : /^[0-9]+$/.test(term) ? '(^|[^0-9])' : '(^|[^a-z0-9])'
    const after = /^[a-z]+$/.test(term) ? '([^a-z]|$)' : /^[0-9]+$/.test(term) ? '([^0-9]|$)' : '([^a-z0-9]|$)'
    return new RegExp(`${before}${escaped}${after}`).test(normalizedText)
  }
  return normalizedText.includes(term)
}

function matchesAnyTerm(normalizedText, terms) {
  for (const term of terms) {
    if (includesCueTerm(normalizedText, term)) return term
  }
  return null
}

function matchesNear(normalizedText, near) {
  if (!Array.isArray(near)) return false
  for (const rule of near) {
    for (const left of rule.left) {
      let from = 0
      while (from <= normalizedText.length - left.length) {
        const idx = normalizedText.indexOf(left, from)
        if (idx < 0) break
        const after = idx + left.length
        for (const right of rule.right) {
          const j = normalizedText.indexOf(right, after)
          if (j >= 0 && j - after <= rule.window) return true
        }
        from = idx + 1
      }
    }
  }
  return false
}

/* -------------------------------------------------------------------------- */
/* 4. 地区名与卡片构建                                                          */
/* -------------------------------------------------------------------------- */

function cleanTitleForRegion(title) {
  let t = String(title ?? '')
  t = t.replace(/<[^>]*>/g, ' ').replace(MD_IMAGE_RE, ' ').replace(MD_LINK_RE, '$1')
  t = decodeHtmlEntities(t)
  t = t.replace(/\*\*|__|~~|`+/g, '')
  // 清理标题括号（全角/半角/方头括号等）及其内部年份、状态、副标题备注。
  for (let i = 0; i < 3; i++) {
    t = t.replace(/【[^】]*】|〔[^〕]*〕|（[^）]*）|\([^)]*\)|\[[^\]]*\]/g, ' ')
  }
  t = t.replace(/[\u200b-\u200d\ufeff]/gi, '')
  t = t.replace(/^[\s\p{P}\p{S}\p{Extended_Pictographic}]+/u, '').replace(/[\s\p{P}\p{S}\p{Extended_Pictographic}]+$/u, '')
  t = t.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  // 作者后缀：“标题 | 作者”“标题｜作者”“标题 - 作者”。
  const pipeParts = t.split(/\s*[|｜]\s*/).map(s => s.trim()).filter(Boolean)
  if (pipeParts.length > 1) t = pipeParts[0]
  const dashParts = t.split(/\s+[-–—]\s+/).map(s => s.trim()).filter(Boolean)
  if (dashParts.length > 1 && !/^(?:chap(?:ter)?\.?|part|section|第).*\d+$/i.test(dashParts[0])) t = dashParts[0]
  // “可学习阿根廷：学习指南”取冒号前的地区名；“图寻：中国匹配入门”前缀太短则保留全标题。
  const colonParts = t.split(/\s*[：:]\s*/).map(s => s.trim()).filter(Boolean)
  if (colonParts.length > 1 && [...colonParts[0]].length >= 3 && !/^(?:图寻|教程|指南|概览|总览|介绍|简介)$/.test(colonParts[0])) t = colonParts[0]
  t = t.replace(/^(?:图寻|可学习的|一个可学习的|一个对走向的|一个完整的)\s*/u, '').trim()
  t = t.replace(/^[\s\p{P}\p{S}]+/u, '').replace(/[\s\p{P}\p{S}]+$/u, '').trim()
  if ([...t].length > 60) t = [...t].slice(0, 60).join('').trim()
  return t
}

function humanizeSlug(slug) {
  return String(slug ?? '').replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 由标题/可选 sectionPath 推导来源归属 region（清理括号、作者后缀、装饰前缀）。 */
export function deriveCueRegion(doc, slug = '') {
  let region = cleanTitleForRegion(doc?.title)
  if (!region) {
    const section = Array.isArray(doc?.sectionPath) ? doc.sectionPath.join(' / ') : doc?.sectionPath
    region = cleanTitleForRegion(section)
  }
  if (!region) region = humanizeSlug(slug)
  return region
}

function extractDocs(knowledge) {
  let raw = null
  if (knowledge && typeof knowledge === 'object') {
    if (knowledge.docs && typeof knowledge.docs === 'object') raw = knowledge.docs
    else if (knowledge.doc && typeof knowledge.doc === 'object') raw = knowledge.doc
    else if (typeof knowledge.content === 'string') raw = [knowledge]
    else raw = knowledge
  }
  const entries = []
  if (Array.isArray(raw)) {
    raw.forEach((doc, index) => { if (doc && typeof doc === 'object') entries.push([String(doc.slug ?? `doc-${index + 1}`), doc]) })
  } else if (raw && typeof raw === 'object') {
    for (const [key, doc] of Object.entries(raw)) {
      if (doc && typeof doc === 'object' && ('content' in doc || 'title' in doc || 'slug' in doc)) entries.push([key, doc])
    }
  }
  return entries.map(([key, doc], index) => {
    const slug = String(doc.slug ?? key ?? `doc-${index + 1}`)
    const title = String(doc.title ?? slug)
    const content = typeof doc.content === 'string' ? doc.content : ''
    const url = String(doc.url ?? '')
    const updatedAt = typeof doc.updatedAt === 'string' ? doc.updatedAt : (doc.updatedAt ?? null)
    return { index, slug, title, url, updatedAt, content, region: deriveCueRegion(doc, slug) }
  })
}

function cardId(slug, cue, text) {
  return createHash('sha1').update(`${slug}\u0000${cue}\u0000${text}`).digest('hex').slice(0, 12)
}

function codePointLen(value) {
  let n = 0
  for (const _ of value) n++
  return n
}

function qualityScore(text) {
  const len = codePointLen(text)
  let q = 0
  if (/[。！？!?.]$/.test(text)) q += 6
  else if (/[；;，,：:]$/.test(text)) q += 1
  if (len >= 28 && len <= 180) q += 4
  else if (len >= 16 && len <= 260) q += 2
  else if (len < 12) q -= 2
  if (len > 260) q -= 1
  if (/\d/.test(text)) q += 1
  if (/[，,；;]/.test(text)) q += 1
  if (/^(?:[a-z]|\p{Script=Han}{1,3}[：:])/u.test(text)) q -= 1
  return q
}

function normalizeForDedup(text) {
  return normalizeText(text).replace(/[\s\p{P}\p{S}]+/gu, '')
}

function bigramSet(compact) {
  const chars = [...compact]
  const set = new Set()
  if (chars.length < 2) {
    if (compact) set.add(compact)
    return set
  }
  for (let i = 0; i < chars.length - 1; i++) set.add(chars[i] + chars[i + 1])
  return set
}

function isNearDuplicate(a, b) {
  if (!a.compact || !b.compact) return false
  if (a.compact === b.compact) return true
  if (a.compact.length < 8 || b.compact.length < 8) return false
  let inter = 0
  for (const g of a.grams) if (b.grams.has(g)) inter++
  const union = a.grams.size + b.grams.size - inter
  return union > 0 && inter / union >= 0.82
}

function selectBucketCandidates(list, maxCount) {
  const normalized = list.map(c => ({ ...c, dedup: { compact: normalizeForDedup(c.text), grams: null } }))
  for (const c of normalized) c.dedup.grams = bigramSet(c.dedup.compact)
  const byPolarity = { present: [], absence: [], conditional: [] }
  for (const c of normalized) byPolarity[c.polarity].push(c)
  for (const pol of Object.keys(byPolarity)) {
    byPolarity[pol].sort((a, b) => b.quality - a.quality || a.position - b.position || a.text.localeCompare(b.text))
  }
  const chosen = []
  const taken = new Set()
  const tryAdd = (c, rankKey) => {
    if (!c || chosen.length >= maxCount) return false
    const id = `${c.docIndex}:${c.cueIndex}:${c.position}`
    if (taken.has(id)) return false
    if (chosen.some(x => isNearDuplicate(x.dedup, c.dedup))) return false
    taken.add(id)
    chosen.push({ ...c, orderInBucket: chosen.length, rankKey })
    return true
  }
  // 每个文档×线索最多4条：尽量让 present / absence / conditional 都有代表，再补综合质量最高的句子。
  for (const pol of ['present', 'absence', 'conditional']) if (byPolarity[pol].length) tryAdd(byPolarity[pol][0], `${pol}:0`)
  const remaining = [...normalized]
  remaining.sort((a, b) => b.quality - a.quality || a.position - b.position || a.text.localeCompare(b.text))
  for (const c of remaining) {
    if (chosen.length >= maxCount) break
    tryAdd(c, 'fill')
  }
  // 若第一轮某个极性未选中（被近重复拒绝），再从该极性其余候选补位。
  if (chosen.length < maxCount) {
    for (const pol of ['present', 'absence', 'conditional']) {
      for (const c of byPolarity[pol]) {
        if (chosen.length >= maxCount) break
        tryAdd(c, 'refill')
      }
    }
  }
  return chosen
}

/* -------------------------------------------------------------------------- */
/* 5. 构建 atlas                                                               */
/* -------------------------------------------------------------------------- */

/**
 * 给定 knowledge（含 docs 对象）或直接给 docs 映射，离线抽取线索卡片。
 * 不读写文件；除 generatedAt 默认取当前时钟外，无外部副作用。测试可用 options.generatedAt 固定时间。
 *
 * options: { aliases?, commonCues?, generatedAt?, maxCards?, maxBytes?, perCueMax? }
 */
export function buildCueAtlas(knowledge, options = {}) {
  const aliasesInput = options.aliases ?? BUILTIN_ALIAS_GROUPS
  const commonInput = options.commonCues ?? BUILTIN_COMMON_CUES
  const lexicon = buildCueLexicon(aliasesInput, commonInput)
  const cueDefs = [
    ...lexicon.aliases.map(a => ({ cue: a.name, kind: 'alias', terms: a.terms, near: a.near ?? null, index: 0 })),
    ...lexicon.common.map(c => ({ cue: c.cue, kind: 'common', terms: c.terms, near: null, index: 0 })),
  ]
  cueDefs.forEach((def, index) => { def.index = index })
  const docs = extractDocs(knowledge)
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  const maxCards = Math.max(0, Math.min(MAX_CARDS_LIMIT, Math.trunc(Number.isFinite(Number(options.maxCards)) ? Number(options.maxCards) : MAX_CARDS_LIMIT)))
  const maxBytes = Math.max(10_000, Math.trunc(Number.isFinite(Number(options.maxBytes)) ? Number(options.maxBytes) : DEFAULT_MAX_BYTES))
  const perCueMax = Math.max(1, Math.trunc(Number.isFinite(Number(options.perCueMax)) ? Number(options.perCueMax) : PER_CUE_MAX))

  const buckets = new Map() // `${docIndex}:${cueIndex}` -> candidates[]
  let docsScanned = 0
  for (const doc of docs) {
    if (!doc.content.trim()) continue
    docsScanned++
    const sentences = extractCueSentences(doc.content)
    const seenNorm = new Set()
    let position = 0
    for (const text of sentences) {
      const sentenceNorm = normalizeText(text)
      if (!sentenceNorm || seenNorm.has(sentenceNorm)) continue
      seenNorm.add(sentenceNorm)
      position++
      let polarity = null
      let quality = null
      for (const def of cueDefs) {
        const termHit = matchesAnyTerm(sentenceNorm, def.terms)
        const nearHit = !termHit && def.near ? matchesNear(sentenceNorm, def.near) : false
        if (!termHit && !nearHit) continue
        if (quality === null) quality = qualityScore(text)
        polarity = classifyCuePolarity(text, def.terms, def.near)
        const key = `${doc.index}:${def.index}`
        let bucket = buckets.get(key)
        if (!bucket) buckets.set(key, bucket = [])
        bucket.push({
          docIndex: doc.index,
          cueIndex: def.index,
          cue: def.cue,
          kind: def.kind,
          polarity,
          text,
          quality,
          position,
          region: doc.region,
          source: { slug: doc.slug, title: doc.title, url: doc.url, updatedAt: doc.updatedAt },
        })
      }
    }
  }

  // 每文档×线索最多4条，内部按极性平衡选句。
  const perCueCandidates = cueDefs.map(() => [])
  for (const [key, list] of buckets) {
    const [docStr, cueStr] = key.split(':')
    const cueIndex = Number(cueStr)
    const picked = selectBucketCandidates(list, PER_DOC_CUE_MAX)
    for (const c of picked) perCueCandidates[cueIndex].push(c)
  }

  // 每个 cue 内：按极性分别把不同文档的卡片排前，再以 present/absence/conditional 轮转交错，
  // 这样全局砍预算时不会只剩常见极性或只集中在一篇文档。
  const orderedPerCue = perCueCandidates.map(list => {
    const byPol = { present: [], absence: [], conditional: [] }
    for (const c of list) byPol[c.polarity].push(c)
    for (const pol of Object.keys(byPol)) {
      byPol[pol].sort((a, b) => {
        const ar = a.orderInBucket === undefined ? 9 : a.orderInBucket
        const br = b.orderInBucket === undefined ? 9 : b.orderInBucket
        return ar - br || b.quality - a.quality || a.docIndex - b.docIndex || a.position - b.position
      })
      // 同一极性内先保证每个文档各来一条，再取各文档第二条。
      const passes = []
      for (let pass = 0; pass < PER_DOC_CUE_MAX; pass++) {
        for (const c of byPol[pol]) if (c.orderInBucket === pass) passes.push(c)
      }
      if (passes.length) byPol[pol] = passes
    }
    const out = []
    let counts = { present: 0, absence: 0, conditional: 0 }
    while (out.length < perCueMax) {
      let added = false
      for (const pol of ['present', 'absence', 'conditional']) {
        if (byPol[pol].length && out.length < perCueMax) {
          out.push(byPol[pol].shift())
          counts[pol]++
          added = true
        }
      }
      if (!added) break
    }
    return out
  })

  // 预留固定字段与 lexicon 的序列化体积；卡片预算 = maxBytes - 基础开销。
  const skeleton = {
    version: CUE_ATLAS_VERSION,
    generatedAt,
    stats: {
      docsScanned: 999999,
      docsWithCards: 999999,
      cards: 999999,
      polarities: { present: 999999, absence: 999999, conditional: 999999 },
      uniqueCues: 999999,
      uniqueRegions: 999999,
    },
    lexicon,
    cards: [],
  }
  const baseBytes = Buffer.byteLength(JSON.stringify(skeleton), 'utf8')
  const cardBudget = Math.max(0, maxBytes - baseBytes - 64)

  // 全局：各 cue 轮转取卡，兼顾线索覆盖；同 cue 最多 perCueMax；按字节预算与 maxCards 截断。
  const selected = []
  const indices = new Array(orderedPerCue.length).fill(0)
  let usedBytes = 0
  let exhausted = false
  while (!exhausted && selected.length < maxCards) {
    let progressed = false
    for (let ci = 0; ci < orderedPerCue.length; ci++) {
      if (selected.length >= maxCards) break
      if (indices[ci] >= orderedPerCue[ci].length) continue
      const c = orderedPerCue[ci][indices[ci]]
      const card = {
        id: `cue-${cardId(c.source.slug, c.cue, c.text)}`,
        region: c.region,
        cue: c.cue,
        polarity: c.polarity,
        text: c.text,
        source: c.source,
      }
      const size = Buffer.byteLength(JSON.stringify(card), 'utf8') + 1
      if (usedBytes + size > cardBudget) {
        exhausted = true
        break
      }
      indices[ci]++
      usedBytes += size
      selected.push({ ...c, card })
      progressed = true
    }
    if (!progressed) break
  }

  selected.sort((a, b) => a.docIndex - b.docIndex || a.cueIndex - b.cueIndex || a.position - b.position || a.text.localeCompare(b.text))
  const finalCards = selected.map(item => item.card)
  const polarities = { present: 0, absence: 0, conditional: 0 }
  const uniqueCueSet = new Set()
  const uniqueRegionSet = new Set()
  const docsWithCardsSet = new Set()
  for (const c of finalCards) {
    polarities[c.polarity]++
    uniqueCueSet.add(c.cue)
    uniqueRegionSet.add(c.region)
  }
  for (const item of selected) docsWithCardsSet.add(item.docIndex)

  const stats = {
    docsScanned,
    docsWithCards: docsWithCardsSet.size,
    cards: finalCards.length,
    polarities,
    uniqueCues: uniqueCueSet.size,
    uniqueRegions: uniqueRegionSet.size,
  }
  return {
    version: CUE_ATLAS_VERSION,
    generatedAt,
    stats,
    lexicon,
    cards: finalCards,
  }
}

/* -------------------------------------------------------------------------- */
/* 6. 查询匹配                                                                 */
/* -------------------------------------------------------------------------- */

const QUERY_STOP_PHRASES = [
  '告诉我', '我想知道', '想了解一下', '想了解', '有哪些', '有什么', '有没有', '是不是', '能不能', '可不可以', '是什么样',
  '为什么', '怎么样', '怎么', '怎样', '如何', '哪些', '哪里', '哪个', '哪儿', '什么', '是否', '可以', '能够', '看到',
  '见到', '找得到', '判断', '识别', '区分', '街景里', '街景中', '图片里', '图片中', '照片里', '照片中', '图中',
  '的样子', '长什么样', '是什么', '请问', '一下', '吗', '呢', '呀', '啊', '吧', '嘛', '哦', '哈',
]
const FREE_SPLIT_RE = /[的地得是在有和与及或用为对把被都也就会能要可]+/g

function addActiveEntry(target, entry, queryNorm) {
  const matchedTerms = []
  for (const term of entry.terms) {
    if (includesCueTerm(queryNorm, term)) matchedTerms.push(term)
  }
  if (!matchedTerms.length) return null
  const active = { ...entry, matchedTerms }
  target.push(active)
  return active
}

function isDominatedEntry(entry, allOthers) {
  if (!entry.matchedTerms.length) return false
  return entry.matchedTerms.every(term => allOthers.some(other => other !== entry && other.matchedTerms.some(ot => ot !== term && ot.includes(term))))
}

function deriveFreeTerms(queryNorm, removedTerms) {
  let residual = queryNorm
  const sorted = [...new Set(removedTerms)].filter(Boolean).sort((a, b) => b.length - a.length || a.localeCompare(b))
  for (const term of sorted) {
    if (!term) continue
    // 英文/数字词按词边界移除，中文直接替换；避免把 gen 4 被拆成 gen + 4 残留。
    if (/^[a-z0-9][a-z0-9 ._-]*$/.test(term)) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      residual = residual.replace(new RegExp(escaped, 'g'), ' ')
    } else {
      residual = residual.split(term).join(' ')
    }
  }
  residual = normalizeText(residual)
  for (const stop of [...QUERY_STOP_PHRASES].sort((a, b) => b.length - a.length)) {
    residual = residual.split(stop).join(' ')
  }
  residual = residual.replace(FREE_SPLIT_RE, ' ')
  const terms = []
  const seen = new Set()
  for (const token of residual.match(/[a-z0-9]+/g) ?? []) {
    if (token.length < 2 || seen.has(token)) continue
    seen.add(token)
    terms.push({ value: token, kind: 'latin' })
  }
  for (const run of residual.match(/\p{Script=Han}+/gu) ?? []) {
    if ([...run].length < 2 || seen.has(run)) continue
    seen.add(run)
    terms.push({ value: run, kind: 'han' })
  }
  return terms
}

function planQuery(query, lexicon) {
  const queryNorm = normalizeText(query)
  if (!queryNorm) return { queryNorm: '', aliases: [], common: [], freeTerms: [], qPhrase: '' }
  const aliasesAll = []
  for (const a of lexicon.aliases) addActiveEntry(aliasesAll, { name: a.name, terms: a.terms, near: a.near ?? null }, queryNorm)
  const commonAll = []
  for (const c of lexicon.common) addActiveEntry(commonAll, { cue: c.cue, terms: c.terms }, queryNorm)
  const removedTerms = []
  for (const a of aliasesAll) removedTerms.push(...a.matchedTerms)
  for (const c of commonAll) removedTerms.push(...c.matchedTerms)

  const combined = [...aliasesAll.map(a => ({ ...a, _kind: 'alias' })), ...commonAll.map(c => ({ ...c, _kind: 'common' }))]
  const kept = combined.filter(entry => !isDominatedEntry(entry, combined))
  const aliases = kept.filter(e => e._kind === 'alias')
  const common = kept.filter(e => e._kind === 'common')
  const freeTerms = deriveFreeTerms(queryNorm, removedTerms)
  const qPhrase = /\s/.test(queryNorm) ? '' : queryNorm
  return { queryNorm, aliases, common, freeTerms, qPhrase }
}

function scoreCardForPlan(card, plan, cache) {
  const getText = () => cache.textNorm ?? (cache.textNorm = normalizeText(card.text ?? ''))
  const getTitle = () => cache.titleNorm ?? (cache.titleNorm = normalizeText(card.source?.title ?? ''))
  const getRegion = () => cache.regionNorm ?? (cache.regionNorm = normalizeText(card.region ?? ''))
  const textNorm = getText()
  const titleNorm = getTitle()
  const regionNorm = getRegion()
  let score = 0
  let primaryHits = 0
  let evidenceHits = 0

  for (const alias of plan.aliases) {
    const cueHit = card.cue === alias.name
    if (cueHit) { score += 16; primaryHits++; evidenceHits++ }
    let textHit = null
    for (const term of alias.terms) {
      if (includesCueTerm(textNorm, term)) { textHit = term; break }
    }
    if (textHit) {
      score += cueHit ? 2 : ([...textHit].length >= 4 ? 5 : 4)
      evidenceHits++
    } else if (alias.near && matchesNear(textNorm, alias.near)) {
      score += cueHit ? 1 : 3
      evidenceHits++
    }
    // 标题/来源归属匹配：问“阿根廷 黄色路缘”时阿根廷文章里的证据上浮。
    let titleHit = false
    for (const term of alias.terms) {
      if (includesCueTerm(titleNorm, term) || includesCueTerm(regionNorm, term)) { titleHit = true; break }
    }
    if (titleHit) score += cueHit ? 1 : 3
  }
  for (const common of plan.common) {
    const cueHit = card.cue === common.cue
    if (cueHit) { score += 14; primaryHits++; evidenceHits++ }
    let textHit = false
    for (const term of common.terms) {
      if (includesCueTerm(textNorm, term)) { textHit = true; break }
    }
    if (textHit) {
      score += cueHit ? 1 : 4
      evidenceHits++
    }
    let titleHit = false
    for (const term of common.terms) {
      if (includesCueTerm(titleNorm, term) || includesCueTerm(regionNorm, term)) { titleHit = true; break }
    }
    if (titleHit) score += cueHit ? 1 : 2
  }
  let freeMatched = 0
  for (const f of plan.freeTerms) {
    let hitText = false
    let hitMeta = false
    if (f.kind === 'latin') {
      hitText = includesCueTerm(textNorm, f.value)
      hitMeta = includesCueTerm(titleNorm, f.value) || includesCueTerm(regionNorm, f.value)
    } else {
      hitText = textNorm.includes(f.value)
      hitMeta = titleNorm.includes(f.value) || regionNorm.includes(f.value)
    }
    if (hitText || hitMeta) {
      freeMatched++
      score += hitText ? 4 : 2
      if (hitMeta) score += 2
      evidenceHits++
    }
  }
  const fullPhrase = plan.qPhrase
  if (fullPhrase && [...fullPhrase].length >= 2 && textNorm.includes(fullPhrase)) score += 2
  if (plan.freeTerms.length > 0 && freeMatched > 0) score += Math.round((6 * freeMatched) / plan.freeTerms.length)
  if (plan.freeTerms.length > 0 && freeMatched === 0 && primaryHits === 0) {
    // 只有正文命中同义词而无主概念命中时仍可凭 text evidence 返回；score 已由上面累计。
  }
  if (primaryHits >= 2) score += Math.min(6, (primaryHits - 1) * 3)
  return evidenceHits > 0 && score > 0 ? score : 0
}

/**
 * 在 atlas 上查询线索。不修改 atlas，不读文件，不依赖模块级缓存。
 * 返回的 cards 按分数降序，同一 region×cue 最多 2 条；groups 对返回的 cards 按 region 聚合。
 */
export function matchCueAtlas(atlas, query, options = {}) {
  const rawQuery = String(query ?? '')
  const limitRaw = options && options.limit !== undefined ? Number(options.limit) : DEFAULT_LIMIT
  const limit = Number.isFinite(limitRaw) ? Math.max(0, Math.trunc(limitRaw)) : DEFAULT_LIMIT
  const notes = [DISCLAIMER_NOTE, REGION_NOTE, POLARITY_NOTE]
  const empty = (extraNote) => {
    if (extraNote) notes.push(extraNote)
    return { query: rawQuery, cards: [], groups: [], notes }
  }
  const q = normalizeText(rawQuery)
  if (!q) return empty('查询为空。')
  const cards = Array.isArray(atlas?.cards) ? atlas.cards : []
  if (!cards.length || limit === 0) return empty('未在本地线索图谱中找到与查询匹配的卡片；可改用更短或同义的线索词。')

  const lexicon = atlas?.lexicon && Array.isArray(atlas.lexicon.aliases) && Array.isArray(atlas.lexicon.common)
    ? atlas.lexicon
    : buildCueLexicon(BUILTIN_ALIAS_GROUPS, BUILTIN_COMMON_CUES)
  const plan = planQuery(rawQuery, lexicon)
  const hasEvidenceSource = plan.aliases.length || plan.common.length || plan.freeTerms.length || plan.qPhrase
  if (!hasEvidenceSource) return empty('未在本地线索图谱中找到与查询匹配的卡片；可改用更短或同义的线索词。')

  const scored = []
  for (const card of cards) {
    if (!card || typeof card.text !== 'string') continue
    const score = scoreCardForPlan(card, plan, {})
    if (score > 0) scored.push({ card, score, quality: qualityScore(card.text), length: codePointLen(card.text) })
  }
  if (!scored.length) return empty('未在本地线索图谱中找到与查询匹配的卡片；可改用更短或同义的线索词。')

  scored.sort((a, b) => b.score - a.score || b.quality - a.quality || a.length - b.length || a.card.id.localeCompare(b.card.id))
  const picked = []
  const regionCueCounts = new Map()
  const seenSentences = new Set()
  for (const item of scored) {
    if (picked.length >= limit) break
    // 同一原句可能同时命中多个线索概念（如“黄色路缘”同时归入专名与上位概念）。
    // 返回时按来源文档 + 原句去重，只保留分数最高的一条，避免同句刷屏。
    const sentenceKey = `${item.card.source?.slug ?? ''}\u0000${normalizeText(item.card.text)}`
    if (seenSentences.has(sentenceKey)) continue
    const key = `${item.card.region}\u0000${item.card.cue}`
    const used = regionCueCounts.get(key) ?? 0
    if (used >= PER_REGION_CUE_MAX) continue
    seenSentences.add(sentenceKey)
    regionCueCounts.set(key, used + 1)
    picked.push(item)
  }

  const groupsMap = new Map()
  const outCards = []
  for (const { card, score } of picked) {
    outCards.push({
      id: card.id,
      region: card.region,
      cue: card.cue,
      polarity: card.polarity,
      text: card.text,
      source: {
        slug: card.source?.slug ?? '',
        title: card.source?.title ?? '',
        url: card.source?.url ?? '',
        updatedAt: card.source?.updatedAt ?? null,
      },
      score,
    })
    let g = groupsMap.get(card.region)
    if (!g) {
      g = { region: card.region, count: 0, present: 0, absence: 0, conditional: 0, score: 0, cues: [] }
      groupsMap.set(card.region, g)
    }
    g.count++
    g[card.polarity] = (g[card.polarity] ?? 0) + 1
    g.score += score
    if (!g.cues.includes(card.cue)) g.cues.push(card.cue)
  }
  const groups = [...groupsMap.values()].sort((a, b) => b.score - a.score || b.count - a.count || a.region.localeCompare(b.region, 'zh-Hans-CN'))
  return { query: rawQuery, cards: outCards, groups, notes }
}

/* -------------------------------------------------------------------------- */
/* 7. 离线 CLI：node src/cue-atlas.js                                          */
/* -------------------------------------------------------------------------- */

function isMainModule() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(entry).href
  } catch {
    return false
  }
}

if (isMainModule()) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(here, '..')
  const knowledgePath = path.join(root, 'data', 'knowledge.json')
  const aliasesPath = path.join(root, 'data', 'fuzzy-aliases.json')
  const outPath = path.join(root, 'data', 'cue-atlas.json')
  const knowledge = JSON.parse(readFileSync(knowledgePath, 'utf8'))
  const aliases = JSON.parse(readFileSync(aliasesPath, 'utf8'))
  const generatedAt = new Date().toISOString()
  const atlas = buildCueAtlas(knowledge, { aliases, generatedAt })
  const json = JSON.stringify(atlas)
  const bytes = Buffer.byteLength(json, 'utf8')
  if (bytes > DEFAULT_MAX_BYTES) throw new Error(`cue-atlas.json 超出体积预算：${bytes} > ${DEFAULT_MAX_BYTES}`)
  writeFileSync(outPath, json, 'utf8')
  const examples = {}
  for (const q of ['黄色路缘', '路灯 白色', 'Gen 4']) {
    const hit = matchCueAtlas(atlas, q, { limit: 5 })
    examples[q] = hit.cards.map(c => `${c.region} [${c.cue}|${c.polarity}] ${c.text.slice(0, 72)}`)
  }
  console.log(JSON.stringify({ ok: true, out: outPath, bytes, stats: atlas.stats, examples }, null, 2))
}
