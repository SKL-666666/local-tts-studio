# 街景地理定位 DSH 插件版 · 图寻模式

这是一个可直接装进 DeepSeek Harness（DSH）的本地插件，包名 `dsh-tuxun-knowledge`，版本 `0.2.0`。它提供：

1. **「图寻模式」Agent 预设**：只做街景定位分析的提示词，不写代码、不跑工程任务；先观察、先大后小、查知识库、记录证据、诚实表达把握度。
2. **《图寻文档》本地知识库**：把公开的语雀《图寻文档》全量目录与正文同步到本地；支持模糊线索扩展检索，断网也能用。
3. **证据账本**：把候选地点、支持/反对证据、可靠度、适用范围、待验证清单落在本地，不靠上下文记忆。
4. **配额闸门**：按「每日图片任务 + 每图每服务 1/10 当日免费额度」预占外部查询次数；超额必须停下经用户明确同意。

> 目录：`streetview-geolocation-dsh-plugin`（街景地理定位 DSH 插件版）  
> 姊妹项目：`../streetview-geolocation-model`（街景地理定位 Model 版）

## 当前状态

- 已安装到本机 `desktop` Profile（本地 link），bundle `dsh-tuxun-knowledge`，预设行 `preset-tuxun` 为 active。**改完源码/预设后重启 DSH 桌面端让 0.2.0 的五个工具与提示词生效。**
- 插件只声明预设，不向其他模式全局注入工具；工具只在「图寻模式」的 Agent 组合里出现。
- 离线自检已覆盖：完整目录、可读/不可读文档、模糊检索、读取、目录浏览、五个工具的注册与调用、证据账本、配额闸门和落盘文件。
- 尚未在本次改动后重启真实客户端做端到端对话验收（见「已知边界」）。

## 怎么用

1. 在 DSH 新建会话时打开模式/预设选择，选 **图寻模式**。
2. 直接贴街景截图或描述看到的内容，例如：  
   「这是我在图寻里遇到的一张图，先判断国家，再给依据。」
3. 模型会：
   - 用 `tuxun_ledger` 开案并记录候选、证据与待查项；开案同时占用当天一张图片名额；
   - 用 `tuxun_kb_search` 查相关国家/地区的线索（支持描述性别名词）；
   - 需要细读时用 `tuxun_kb_read` 看原文或分段继续读；
   - 不知道搜什么时用 `tuxun_kb_catalog` 查完整目录；
   - 遇到知识库没收录的事实，用联网搜索/抓取补证；
   - 调外部数据/搜索 API 前先用 `tuxun_quota acquire` 预占，超出单图额度先征求你同意。

**提示**：只在新建会话时选择模式；已有会话的预设组合在开始后不可切换。若列表或新工具暂时没显示，刷新客户端或重启 DSH 桌面端。

## 工具

| 工具 | 用途 | 主要参数 |
|---|---|---|
| `tuxun_kb_search` | 全文检索 253 篇可读正文；返回标题、slug、目录路径、原文链接、命中摘录和模糊扩展说明 | `query` 必填；`limit` 1–10，默认 5 |
| `tuxun_kb_read` | 读文章；可用 slug、唯一标题片段或语雀链接；长文分段读；不可读文档会说明原因 | `ref` 必填；`offset` 已读字数，默认 0；`limit` 200–20000，默认 8000 |
| `tuxun_kb_catalog` | 不带 `query` 看顶级目录；带 `query` 按标题/路径找条目；共 262 篇 DOC（另 43 目录分组、6 外链） | `query` 可选；`limit` 1–200，默认 60 |
| `tuxun_ledger` | 证据账本：`open` / `add_hypothesis` / `add_evidence` / `update_evidence` / `update_hypothesis` / `add_next_check` / `status` / `export` / `close` | `action` 必填；证据可关联候选、标可靠度/尺度/适用条件 |
| `tuxun_quota` | 配额闸门：`status` 看额度；`start_image` 新图片任务；`acquire` 预占；`approve` 登记用户同意后的超额 | `action` 必填；`service`、`units`、`purpose`/`note` |

查询建议短而具体：`马来西亚 车牌`、`日本 电线杆`、`Gen 4`、`路桩`。也支持自然描述，如 `棱状电线杆`（会扩展为凹槽/条纹/棱柱/螺纹等同义说法再检索）。  
例如 `tuxun_kb_read(ref="japan", offset=0, limit=2000)`；读到 `end=2000` 后，下次传 `offset=2000`。

## 配额闸门

配置文件：`data/quota-policy.json`，默认：

- 每天最多 **10 张图片任务**（时区 Asia/Shanghai）。
- 每个外部服务本地默认预算 **500 次/日**，每张图最多用当日额度的 **10% → 50 次**。
- 服务名：`satellite`（卫星/航拍）、`streetview`（街景/全景）、`road`（路网/矢量瓦片）、`terrain`（高程/地形）、`reverse_image`（以图搜图）、`web_search`（联网搜索/抓取）、`other`。
- 实际免费 Key 的额度与默认 500 不同时：注册后把对应服务的 `dailyLimit` 改成真实每日免费额度，重启插件。单图上限自动按 `floor(dailyLimit × perImageFraction)` 计算。

流程：

1. 新图开案 → `tuxun_ledger action="open"` 自动登记图片任务（也占每日图数）。
2. 实际发外部请求前 → `tuxun_quota action="acquire", service, units, purpose`。
3. 只有「配额允许」才发请求；一次 acquire 对应一次实际请求，失败不退额度，重试会再次 acquire；相同参数应先查缓存。
4. 被拒 `approval_required`（超单图上限）或 `daily_limit_exhausted`（超当日总额）→ 停下向用户说明并取得明确同意；只有用户同意后可 `approve`（`note` 记下用户同意的原话），再 acquire。模型不得自行 approve。
5. `status` 可随时看用量；每日 0 点（Asia/Shanghai）自动重置。

**这是本地、工具层的协作式闸门**：不会拦截模型绕过 `tuxun_quota` 直接调用内置 `web_search`/`web_fetch` 或自己写脚本发 HTTP，也不是 API 服务端配额或防篡改审计。提示词已明确要求先 acquire，自检验证了闸门逻辑与文件落盘；不要把它当作系统级强制计费。

## 状态文件

- 默认目录：`~/.dsh-tuxun-state/`（可用环境变量 `DSH_TUXUN_STATE_DIR` 覆盖；自检使用临时目录，不碰真实状态）。
- `ledger.json`：案件、假设、证据、待确认项。当前日期内可有多案；`open` 把上一个 open 案归档；`close` 后无 active 案。
- `quota.json`：日期、各服务用量、图片任务列表、当前图、单图用量、已批准额外额度、当日审计记录。跨日自动重置。
- 写入：同目录临时文件 + 原子替换，同进程按文件串行；损坏的 JSON 会报错而不是静默清零。
- 账本是本地文件，没有身份认证/防篡改保护，不等同于服务端不可否认审计。

## 预设里装了什么

- **persona**：内嵌在 `cordis.patch.yml` 的中文图寻分析提示词，`complete: true`，不拼默认的通用/编程提示词；含知识库检索、模糊描述、证据账本、配额闸门规则。
- **tool-fs**：只读（`read`、`readImage`），用于看用户给的本地图片路径；不能写文件或改代码。
- **tool-web**：联网搜索与网页抓取。
- **tool-tuxun-knowledge**：本插件五个工具。
- **compaction-basic + command-compact**：长对话压缩。

## 数据来源与更新

- 来源：公开语雀书《图寻文档》`https://www.yuque.com/chaofun/tuxun`（书 ID `35361605`，根命名空间 `chaofun/tuxun`）。
- 目录：**全量 311 个节点**，其中 DOC 262、目录分组 43、外链 6，全部保留在 `data/catalog.json`。
- 正文：262 篇 DOC 中 **253 篇有可读正文**（合计约 486 万字符，图片仅保留占位说明，不抓图片）；**9 篇标为不可读并写明原因**，不再伪装成空正文：
  - 2 篇语雀返回 403（目击百度/腾讯街景车/人；中华人民共和国）；
  - 4 篇语雀返回 404（中国台湾、孟加拉国、希腊为未发布；`canada_nw` 等为隐藏/未公开）；
  - 3 篇为语雀表格/未发布占位（罗马尼亚、两个表格页）。
  - 详见 `data/doc-availability.json`。
- 模糊线索：`data/fuzzy-aliases.json` 内置别名组（棱状/凹槽/条纹/螺纹电线杆、电线杆、路桩、车牌）。检索结果会报告触发了哪些扩展词；这是把“描述翻译成原文可能用的术语”，不是语义向量检索。
- 更新命令（在插件目录）：

```bash
node scripts/sync-yuque.mjs                 # 只补缺失正文，已有缓存复用
node scripts/sync-yuque.mjs --refresh-toc   # 重新抓语雀目录
```

- 同步后重启 DSH 桌面端或重新加载插件，新内容即可被检索。

## 安装与开发

本机当前已装好。换机器或重装时：

```bash
dsh plugin --profile desktop add "link:C:/Users/yifen/Desktop/project/应用项目/geo-projects/streetview-geolocation-dsh-plugin"
```

或在 DSH 插件管理里安装本地目录 `streetview-geolocation-dsh-plugin`。安装方式是本地 link；改完 `src/`、`data/` 或 `cordis.patch.yml` 后重启 DSH 桌面端即可，不需要重新打包。提示词内嵌在 `cordis.patch.yml`，不要另找 `prompts/tuxun.md`。

### 自检

```bash
node scripts/selftest.mjs
```

预期 `ok: true`，当前基线：`docs: 262`、`readable: 253`、`unavailable: 9`、五个工具、`quotaChecks {perImageBase:50, approvedExtra:1, dailyUsed:51, dailyLimit:500, imageLimit:10}`、`ledgerChecks {hypotheses:4, evidence:2}`。自检使用独立临时状态目录并在结束后删除。

### 目录结构

```text
src/index.js        工具定义与注册（5 个工具）、结果排版
src/knowledge.js    检索、别名扩展、文章读取、目录浏览
src/ledger.js       证据账本（本地文件）
src/quota.js        配额闸门（本地文件）
src/storage.js      状态路径、原子写入、按文件串行
data/catalog.json   语雀完整目录树
data/knowledge.json 同步下的文档正文与元数据
data/doc-availability.json  9 篇不可读文档的原因
data/fuzzy-aliases.json     模糊描述别名组
data/quota-policy.json      每日/单图配额策略
scripts/sync-yuque.mjs      语雀公开接口同步器
scripts/selftest.mjs        离线自检
cordis.patch.yml    「图寻模式」预设声明与提示词
docs/               前期研究方案与设计文档
```

## 已知边界

- 证据账本只做结构化记录和计数展示，不自动计算概率、不替模型做最终定位；结果质量取决于证据是否诚实、完整。
- 配额闸门只统计经 `tuxun_quota acquire` 的调用；内置联网工具与自行发起的 HTTP 不在传输层拦截（协作式，不是安全强制）。默认每日 500 次是本地预算假设，不是任何特定免费 API 的官方额度。
- 本阶段没有集成卫星/街景/路网/地形 API 的现场取数工具或反向图搜执行器；外部取数仍需后续工具/脚本，并先在闸门里登记。
- `total` 是候选篇数（命中查询任一词即计入），不是精确相关度；模糊别名只覆盖预置同义说法，没命中的长句可拆成短词。
- 目录日期：2026-12-18；知识库升级、账本与闸门实现：2026-12-19。
