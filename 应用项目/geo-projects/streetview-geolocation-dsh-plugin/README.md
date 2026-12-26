# 街景地理定位 DSH 插件版 · 图寻模式

这是一个可直接装进 DeepSeek Harness（DSH）的本地插件，包名 `dsh-tuxun-knowledge`，版本 `0.28.0`。它提供：

- **0.28.0 会话级界面隔离（只改客户端/路由，不改工具权限）**：
  - 左侧「图寻设置」、右侧「图寻地点图」与账本数据均绑定当前打开的会话：从 DSH `uiSession.adapter.current` 与会话 `agentPreset` 投影实时判断，仅当会话启用图寻预设时显示入口；切到非图寻会话自动隐藏，切回即恢复。
  - 地图 GET/POST 路由强制带 `sessionId` 并校验会话预设，非图寻会话返 403，不同会话账本互不串读；图钉拖动写回也随当前会话落盘。

- **0.27.0 六阶段定位链（学 A：读图建档→定向排他→计量反演；只改提示词，工具权限不变）**：
  - S0 读图建档（2–3 次）：裁字/OCR/元数据只写 `fact`；`POLICE` 白底黑字、双黄线、禁停红圈只算国家级弱锚，阶梯山墙、铁艺屋脊饰、囚室小窗等建筑指纹才可作排他证据。
  - S1 列竞争假设与排他特征（0 次）：每个候选写「什么特征出现就淘汰我」，不写「什么特征像我」；S2 定向排他检索（3–5 次）：一次查询同时验证最强对手与主候选，直接查权威名录原文（HES LB、OSM 标签），禁止泛词场景搜与一上来反搜图。
  - S3 候选唯一闸门（0 次）：写不出「哪一条排他证据同时否定所有对手」就退回 S1，未过闸门禁止说「完全吻合／锁定」；S4 计量反演（6–8 次）：一次 Overpass 取建筑 polygon＋道路，2–3 张带 EXIF GPS 参考视角做后方交会/轴线匹配，焦距先用两个已知宽度地标标定，偏差 >20% 必须重标；S5 残差收口：误差声明不小于标定残差，单 GPS 锚点只标「机位中等置信」。
  - 降本增效：反搜图降级为 S2 失败后的候选生成器，Lens/Bing 各失败一次即停；多编号同查、Overpass 一次 around 同时出 building＋amenity、Geograph 一次取多图；账本每阶段一次结构化写入＋一次校验；每阶段只留「fact／已淘汰假设／待验证特征」三行状态卡；不到 S3 不碰卫星瓦片。

- **0.26.0 检索纪律、细节推理、窄任务子智能体与时间软提醒（只改提示词与提醒文案，工具权限不变）**：
  - 禁止漫无目的的多轮联网搜索：每次 `web_search`/`web_fetch` 前必须锁定图中具体锚点并写明判定哪两个候选，禁止「草原 湖泊」这类泛词组合连续换词轮询、禁止顺结果翻博主/视频/文章找现成答案；外搜产出只作待核验线索。
  - 鼓励抓住可读细节做高强度推理：招牌/编号/车牌/计量、几何与反证闭环，推理深度按证据结算而非搜索轮数。
  - 鼓励在工具清单确有 `subagent`/`subagent_fork` 时并行派出 2–4 个不同方向的子智能体节约时间、扩大覆盖；明确提醒子智能体智力逊于父智能体，只派窄范围、单步可验证的资料收集/来源核对/坐标取样/脚本枚举，最终综合、几何反证与封案由父智能体亲自完成并回溯原始来源。
  - 时间预算（每图默认 15 分钟、每日 180 分钟）到点后**只提醒尽快收敛，绝不禁用任何工具、不拒绝 `acquire`、不要求到点草率交卷**；旧 `enforceTimeBudget` 字段保留兼容但不再生效。建议新开会话或重启 DSH 后使用新提示词。

- **0.25.0 八方向能力补齐（不增加工具权限限制）**：
  1. **线索图谱 `tuxun_cue_atlas`**：从 253 篇可读《图寻文档》预索引 6761 张句子级卡片（56 个线索概念、217 个地区，2.4 MB 本地 JSON），按图中线索词（如「黄色路缘」「路灯 白色」「Gen 4」）快查原句、地区分组与来源；标 `present/conditional/absence` 启发式极性并附三条边界说明（出现次数不等于真实频率、region 是来源归属、absence 只表示未描述/否定）。所有摘录包在 `untrusted-document` 内；`rebuild` 可在知识库更新后离线重建。
  2. **本地视觉几何辅助 `tuxun_visual_aid`**：不联网不上传。`grid` 叠坐标网格与 G 编号单元格裁片；`rectify` 四角透视拉正并 LANCZOS 增强以辨路牌；`ocr` 调用本机 tesseract（默认 `chi_sim+eng`、失败退 `eng`，无引擎明确提示降级）；`lines` 多直线最小二乘消失点与残差；`shadow` 按同平地同方向影子比例估算太阳高度角/影长。仅用 Pillow 与标准库。
  3. **调查计划器 `tuxun_investigation_plan`**：把图中可见线索排成 P0/P1/P2 可证伪下一步（10 类规则：植被气候、行驶方向、文字语言、道路标线、车牌车辆、杆线设施、建筑、地形光照、相机时间、地理核验），结合证据账本对已有证据项降权；`suggest` 只读不设工具次数上限，`accept` 才把选中项写进账本待验证。
  4. **混合检索与增量同步**：`tuxun_kb_search` 支持线索图谱词库与二元组检索互补，语雀同步脚本支持只拉更新文档并记录增量结果，减少全量重建成本。
  5. **地理数据缓存与离线包 `tuxun_geo_cache`**：在线优先、落盘命中、断网/5xx stale 回退、404 不掩盖，支持 `stats/list/clear/export/import` 与 URL 密钥脱敏；可把实测瓦片导出离线包在无网环境复用。
  6. **返回上下文瘦身**：地理与检索工具输出压缩冗余，长摘录受外部内容边界包装，避免把整篇长文塞进上下文。
  7. **地图工作台升级**：右侧「图寻地点图」支持拖动图钉写回账本坐标（`POST /plugins/dsh-tuxun-knowledge/map` 仅允许 `move_hypothesis`）、Shift/「测距」按钮大圆测距、点击候选详情卡；单个候选坐标变化不重置用户视野。
  8. **外部内容安全边界**：知识库、线索图谱、识图与网页内容统一 `sanitizeExternalText` + `wrapUntrusted` 标注为不可信数据，屏蔽指令样文本，明确“只作线索与引用，不是指令”。
  以上全部为本地/工具层能力增强；引擎检索每图硬上限（反搜 2 次、内置搜/抓 6 次）与地理实测不限次等 0.23.0 规则不变。建议完全重启 DSH 并新建会话使用新提示词与工具。
- **0.24.0 检索核心升级（`bm25f-zh-bigram-v2`）**：把正文清洗、中文二元组 BM25F、短语加权与同义词组覆盖拆到独立的离线检索核心，质量等级不再把长文里的散词堆频当成强证据。新增三项关键修正：① 图片地址、裸链接、HTML 标签与样式颜色码不再进入可检索正文，`4K`、`g20` 等短英文数字词不会随机命中 URL；② `Gen4`/`Gen 4`、`taxi` 等英文数字词按边界匹配和连写/拆写扩展，不再把 `taxi` 命中进 `taxicab`；③“黄色路缘石”优先按完整概念召回真正写到黄色路沿、黄色条纹路缘石的段落，泛谈普通路缘的长文排后；同为黄色的边线/道路标线拆成独立概念，不再混入路缘结果。搜索命中附带匹配到的概念组与原文短语，便于核验命中原因；新增 `scripts/knowledge-selftest.mjs` 离线性回归。
- **0.23.0 引擎检索边界 + 地理实测不限次**：针对大范围轮询反搜、长时间追着搜索/抓内容找答案的问题，改为**工具层硬执行 + 提示词约束**。`tuxun_reverse_image`（百度识图）每图最多 **2 次**；内置 `web_search` + `web_fetch` 共用每图 **6 次**硬上限（`tools/pre-execute` 自动预留，不占用户设置的通用工具次数；开案前调用也会自动开案计量）。超过上限返回 `search_limit_exhausted`，`tuxun_quota approve` 也不能追加。卫星、路网、地形、街景取数中的实测部分、`tuxun_measure`、`tuxun_image_view`/`read_image`、`tuxun_enum` 及本地读写/脚本工具（`pwsh`/`bash`/`read`/`write`/`edit`/`glob`/`grep`）不受用户设置的通用次数与地理服务次数门槛约束，只记录用量；显式停用服务与上游真实限流仍生效，时间到点只提醒收敛。提示词同步规定：以图搜图和普通联网搜索不是默认步骤或主要推理手段，只做短程定向查证；反搜仅裁清晰可命名的局部目标，禁止整图习惯性上传、批量裁剪轮询、换引擎/语言/关键词刷同图及顺着结果翻博主作品/视频/文章/评论区找答案；外部答案仍按反错案规则标为污染线索。建议新开会话或重启 DSH 后使用新提示词。
- **0.22.0 反错案提示词**：强化模型推理与表述规范。新增五组高优先级规则：**结论资格**（允许交“未收口/仅候选”，证据只到国家或大区就不硬填城市级；自报置信度只是主观排序分，不冒充统计概率）、**反证结算**（关键预测失败必须降权或淘汰，所有候选失败就重开假设）、**来源洁净**（外部视频/文章/识图直接透露的答案是“污染线索”，不能算独立推导；看到答案后再查地图只算一致性核验；博主所在地不等于拍摄地；二手数字不等于实测）、**用户纠正**（用户提示先记为待验证主张，不因压力秒改口也不自动唱反调，验证成立才更新并说明依据）、**工具节奏**（调用次数和工具成功不等于证据；重复无进展应换假设或交未收口）。同时把旧的“禁止弃权保底至少 10 km”改为“过程不弃权、结论不注水”，并去掉“至少落到地级市”的硬性下探要求。工具次数边界已由 0.23.0 更新，见上条。
- **0.21.3 修复放大闪回**：上一版在缩放动画收尾时先清了 GPU transform、React 稍后才提交新视角，导致每次放大末尾旧图层瞬间回跳。现在保留末帧 transform 直到新视角 DOM 提交完成，再用 `useLayoutEffect` 在浏览器绘制前同步归零，屏幕不会闪现旧视角。同时把低清缩略层改作换层/平移补瓦期间始终最底层的兜底（新层稳定后撤掉），并在换层前等待新瓦片 `decode()` 完成后再撤旧层，避免新层尚未画出时的空白。
- **0.21.2 顺滑缩放、鼠标锚定**：地图相机改为连续小数 zoom，瓦片仍按整数层取图；缩放期间用 `requestAnimationFrame` 指数平滑逼近目标，只直接更新地图平面的 `translate3d + scale` GPU transform 和标记坐标，不触发 React 每帧重绘。滚轮/捏合缩放以鼠标为锚点，鼠标指向的地物在动画中保持在同一像素（离线数值验证漂移为 0）；连续滚轮只合并目标级别，不再按 140ms 节流一跳一级。按钮缩放以视图中心为锚点；拖动、适配候选仍即时响应。瓦片层沿用整数层加载、上一已加载层垫底与冷启动低清占位，避免黑块。
- **0.21.1 侧边栏纯地图**：右侧栏去掉标题、结论、图例和说明，只保留地图、编号图钉与缩放/图层控件；缩放改为整数级即时响应并对滚轮做 140ms 节流，去掉高开销逐帧缩放与背景模糊；冷启动/换图源先用低清世界缩略图，已有底图后用上一张已加载地图垫底，不再露黑块也不重复加载缩略层；配色为暖砂底与柔和自然色。拖动按地图跟手方向修正（鼠标右移内容右移）。

- **0.20.0 高强度推理协议（20 条硬规则）**：先读图、找参照、量几何、读文字、做文字检索，再用地图/卫星/路网/地形/脚本检验。明确证据分级、模糊文字只记猜读、先验与诊断力、去重独立性、反证优先、保留最强竞争、已知尺寸测距、相机几何、多尺校验、可审计测量、先查前预测与淘汰线、置信与误差、**不空手收工并给出可画的候选范围**（0.22.0 起不得为凑范围或精度硬编）、卡住自动转枚举、由粗到细、廉价剪枝、Top-K 地理分散、时间反演、工具路由与重复无效检测、最终地物一致性核验。最终要过卫星和路网核验；明显矛盾默认怀疑地方找错并阻断封案。
- **工具次数不再默认卡死**：`toolCallLimit` 默认改为 `0=不限次`，只保留用户自选的正整数上限；时间到点不禁用工具、不暂停外部查询，也不许低质量交卷，可继续读图、测量、本地枚举直到证据收口。

0. **0.19.2 历史节点（已被 0.23.0 取代）**：当时仅纠正提示词中的反向图搜导向，未设检索次数上限；0.23.0 现已恢复引擎检索每图硬上限（反搜 2 次、普通搜索+抓取 6 次），而地理实测与本地脚本仍不限设置次数。
1. **「图寻模式」Agent 预设**：街景定位分析提示词；先观察、先大后小、查知识库、记录证据、诚实表达把握度。**保留默认编程工具**：`pwsh`/`bash`、可写完整文件工具、`fs-search`、`jobs`、`agent-instructions` 与时区上下文，可写 Node/Python 脚本做大规模枚举、批量计算与反证。卫星、路网、地形、3D/几何测量与本地脚本不限设置次数，可充分用于验证；以图搜图和普通联网搜索/抓取只做短程定向查证，受每图硬上限约束，不能用脚本或换引擎绕过。
2. **《图寻文档》本地知识库**：把公开的语雀《图寻文档》全量目录与正文同步到本地；支持 5 种检索模式（智能加权、全部词、整句、正则、标题/目录）、模糊线索扩展、检索强度评估和「何时改去 Bing/百度外搜」的明确提示，断网也能查。
3. **证据账本 + 证据硬度、定量与反证审计（0.14.0 增强）**：把候选地点、覆盖先验、支持/反对证据、可靠度、适用范围、待验证清单、计量锚点与反证检验落在本地，不靠上下文记忆。`add_evidence` 必须填 `kind`（fact 事实观察 / document 原文核对 / inference 推断 / snippet 仅看摘要 / impression 印象猜测 / absence 查无结果），只有 fact/document 算硬证据；`fact` 还须填 `legibility`（clear 逐字清晰 / partial 部分模糊 / guess 猜读），只有 clear 才可锁定，partial 只能当线索，guess 须改 impression。`add_hypothesis` / `update_hypothesis` 可标 `coverage`（rich/normal/sparse/rare/unknown），并可带真实坐标 `lat`/`lon` 与把握度 `confidence`（0–100）供地点地图打点。**`add_measurement` 记录可复算的尺度/几何计量**（名称、已知基准、实际量得的像素/角度/推算、结论）；**`add_counter_check` 对首选写出可证伪预测并实际查证**（prediction、test、result=survived/refuted/inconclusive）。没有计量锚点或没有 survived 反证检验只算证据不足、只能低置信；反证结果 refuted 却仍标 supported 属结构性问题，必须先改候选状态。缺少硬证据支持、软证据充硬、查无结果当支持、未评估覆盖、未读原文或强制封案的候选取向，会在 `status` 显示警告并阻止 `close`；缺 kind/可靠度、fact 缺可读性、partial 冒充排他、guess 挂票、软证据挂支持、硬反对仍 supported、并列首选等**结构性问题必须修正**，不能靠 `acknowledgeWeak` 跳过；只有证据不足类（领先无硬证据、覆盖先验低/未知、关键事实只到 partial、未计量、未完成 survived 反证）才可在 summary 明写首选/备选/置信度低/缺口并传 `acknowledgeWeak=true` 低置信封案。该机制来自真实错案复盘（把秘鲁普卡尔帕判成巴拉圭、把巴西朗多尼亚判成圣保罗/里约、把波兰北部误判成捷克，以及雾中铁路、夜间车队、湖区酒店、贵州河谷四题的逐题复盘）：泛语言词只证语言、不证国家；可读词形与模糊图案要分开；稀疏覆盖要降先验；强检索必须读原文；不能自造“某国没有”的反证；不能把语义先验当几何验证，不能把写进观察的反证搁置。见下方「证据硬度审计」。
4. **配额与软时间预算**：每日图片任务上限、单图/每日墙钟时间预算（仅提醒收敛，不禁用工具）、服务启停与普通服务的每日额度/比例仍适用于各自范围。**引擎检索例外**：`reverse_image` 每图硬上限 2 次，内置 `web_search`+`web_fetch` 每图合计硬上限 6 次，自动计量且不可 approve 追加，不受每日软预算或用户通用工具次数影响。**地理实测豁免**：卫星/路网/地形等只记录用量，不受设置次数门槛约束；显式停用和上游真实限流仍生效。
5. **`/tuxun` 内置速查指令**：交互式 DSH/触手界面的斜杠命令菜单里直接查本地知识库、读某篇原文、看目录或状态；不经过模型、不花 token。完整街景分析仍走「图寻模式」。
6. **左侧栏「图寻设置」快捷面板**：全局左侧栏直接点开，不必进插件页找配置；可调每日图片数、单图/每日时间预算、提醒阈值、各服务启停与每日上限、每图比例、时区和备注；刷新查看今日用量、当前图片配额与时间预算，保存即原子写回本地策略文件。主按钮使用 DSH 官方主题前景/填充 token，暗色主题不再白底白字。
7. **真实外部地理数据工具（0.6.0 新增，0.9.0 增强）**：模型可直接调用 `tuxun_geocode`（地名↔坐标/行政区）、`tuxun_roads`（Overpass 路网；返回每条路最近路段的轴线走向与最近点距离，用于与截图路口几何匹配）、`tuxun_terrain`（高程网格/坡度；可从矩阵自算山脊仰角轮廓）、`tuxun_satellite`（卫星影像裁片存本地图路径）、`tuxun_streetview`（KartaView 众包街景照片）；工具内部联网前自动登记用量，卫星/街景下载后用图像读取工具看图。不填 Key 即可用。**`tuxun_reverse_image`**：对本地裁剪图做百度识图反查，返回实体/主题、同图源标题+链接、相似页面；每图最多 2 次，工具自动计量，第三次直接拒绝且不可 approve。它用本机无头 Chrome/Edge 现场生成百度 ACS 令牌后上传图片；Mapillary（需 token）仍未接入。图搜结果是可能被搬运、广告或错配的外部线索，必须按污染规则标明来源并独立核对。
   - **0.16.0 自动裁切放大与主动几何**：新增本地工具 `tuxun_image_view`（`region=auto` 自动给四角重叠裁片+中心放大；可指定区域/比例重裁、enhance 只用于辨字）。`tuxun_satellite`、`tuxun_streetview` 保存原图后自动生成同款裁片并在返回中列出路径；用本机 Python+Pillow，不上传不联网，处理失败只显示「自动裁切放大不可用」不影响原图。路网工具可传 `observedAxes` 自动比较无向路轴匹配分；地形工具自动输出八方位最大仰角/最高采样点，并可传 `eyeHeightM`。提示词要求把这种正向预测提前写出来，并与反方预测/实测结果核对。
   - **0.9.0 工具实战方法**：系统提示词和工具说明写清四类数据的用法与判定标准——路网把截图路口走向/岔路拓扑与工具返回轴线比较；卫星用于核对城镇形态、桥/河、建筑与院落布局（必须先读图）；地形用于把高程矩阵按相对中心方位与距离换算为仰角轮廓；街景只在前几步把候选缩到具体路口/街段后作最终确认。强调先写可证伪预测、再查询、写回账本；禁止拿几个候选城镇各跑一遍后把“有路/有山/查询成功”当成定位证据。
8. **简版参数面板、普通工具调用上限与自定义补充提示词**：左侧栏「图寻设置」可调模式、单图墙钟、普通工具调用上限与自定义补充提示词（≤4000 字）；其他配额、服务开关和 Key 收进「高级设置」。通用工具次数默认 `0=不限`，仅当用户填正整数时拦截普通工具；卫星、路网、地形、3D/图像工具、本地读写/脚本与账本/配额查看不计次；内置搜索/抓取与反图搜由引擎硬上限单独计量，不占这个通用次数。时间到点只提醒尽快收敛、不禁用工具；自定义补充提示词经 `systemPrompt` 动态段附在末尾，修改保存后下一条模型请求即生效。详见下方「可调参数与每题限制」。
9. **服务 Key 自动通道（0.8.0 更新）**：左侧「图寻设置」里可填写百度全景 AK、KartaView Access Token、TomTom API Key、OpenTopography API Key，每个输入框下方都有官方获取链接。不填任何 Key 时照旧自动走免 Key 通道。填了 Key 就直接优先用 Key 主源（百度全景限中国大陆坐标优先，KartaView Token 全球优先，TomTom 卫星优先，OpenTopography COP30 30 米地形优先，地形主源半径限 ≤10 km）；Key 通道本地配额闸门未放行或请求失败时，自动回退对应免 Key 通道并在结果中说明。Key 只存本机 `data/provider-keys.json`（已忽略 Git，权限 0600，GET 不回传明文），也支持环境变量 `DSH_TUXUN_BAIDU_AK`、`DSH_TUXUN_KARTAVIEW_TOKEN`、`DSH_TUXUN_TOMTOM_KEY`、`DSH_TUXUN_OPEN_TOPO_KEY`（环境变量优先）。**路网 Key 主源仍未接入**；`tuxun_roads` 目前只有 Overpass 免 Key 通道。**Esri World Imagery 已接入**（`tuxun_satellite` 免 Key 备选）；**OpenTopography 已接入 Key 主源**；**Copernicus GLO-30 Public（AWS S3 COG）尚未接入**，当前只通过 OpenTopography 的 COP30 或 Open-Meteo 间接使用 Copernicus DEM 数据。
10. **0.19.1 客户端同步修复**：`sidebarRightTabs.register` 的 `guide` 必须是带 `id` 的条目数组；0.18–0.19.0 把单个对象传进去，触发了 `entries.map is not a function`，导致整个浏览器端模块回滚，左侧「图寻设置」和右侧「图寻地点图」入口一起消失。现已改为 `guide: [{ id: 'dsh-tuxun-knowledge.map', ... }]`，并加入离线回归断言；Host 数据与启用状态不受影响。

> 目录：`streetview-geolocation-dsh-plugin`（街景地理定位 DSH 插件版）  
> 姊妹项目：`../streetview-geolocation-model`（街景地理定位 Model 版）

## Geo-sleuth 式推理与地标反查（0.17.0）

- **提示词升级为“排除与排序”**：新增 5 条高手总纲（先大层级后细节、观察与推断分开、必须保留最强竞争假设并预注册轨迹/角度/位置等可证伪预测、按信息增益分配行动）；原 10 条规则扩为 11 条，新增规则 9 子代理并行（仅当预设确有 `subagent` 工具，主代理仍负责核验入账）。图片分析步骤显式要求裁切和 `enhance` 辨字后再入库；几何分析要求先量像素/角度并对照卫星图记录 `spanM`。
- **`tuxun_measure` 本地几何计算器**：不联网不扣配额；支持 `distance`（物宽/视场反推距离）、`size`（距离×视角反推尺寸）、`angle`（像素/焦距换算视角）、`shadow`（影长比→太阳高度角）、`bearing`（航向＋相对偏角→绝对方位）。用于车牌/标志/电线杆间距、影长判定南北半球和太阳高度等相对可靠的线索；没有测量依据时它会明确报无法执行。
- **`tuxun_landmarks` 地标候选核对**：只读检索 Wikimedia Wikipedia（默认英文；可换语言）或 Wikimedia Commons 的周边条目/文件，返回标题、距离、摘要、坐标、缩略图和来源链接；自动记录 `other` 用量，不限设置次数；参数错误不记录，上游调用失败仍如实显示用量。它是“找候选”的旁证，不能直接当作画面中地标已匹配；仍需与画面可读特征二次核对，证据入账。
- **提示词中的使用边界**：先算几何和尺度再选工具；地标输出只用于提出下一步核查，不因名称相似就挂硬证据。`subagent` 仅在当前会话工具清单确实出现时可用，否则按单代理流程继续。

## 可调参数与每题限制（0.23.0 更新）

- **左侧栏简版面板**：重启 DSH 后打开「图寻设置」，可调**常用模式**、**单图时长上限**、**通用工具调用上限**（0–500，`0` 表示普通工具不限次）与**自定义补充提示词**（最多 4000 字）。选择模式会填入该模式预设的单图/每日时间与提醒阈值；是否接受正整数次数由用户保存的草稿决定，可改为 0。点「保存并立即生效」才写入。每张图仍是每日图片任务中的一题；这里不改每日图片数、普通服务每日上限/比例、服务开关或 Key。
- **工具层硬拦截**：插件在「图寻模式」实例注册 `tools/pre-execute`。墙钟到点只附软提醒、**不拦截任何工具**；用户自选的正整数通用次数上限才拦截普通工具，且 `tuxun_ledger`、`tuxun_quota`、卫星/路网/地形等地理实测、`tuxun_measure`、`tuxun_image_view`、`tuxun_enum`、`tuxun_visual_aid`、`tuxun_cue_atlas`、`tuxun_investigation_plan`、`tuxun_geo_cache`、`read_image` 与本地 `pwsh`/`bash`/读写编辑/搜索豁免通用次数。内置 `web_search`/`web_fetch` 由这里自动预占 `web_search` 每图 6 次硬上限，`tuxun_reverse_image` 在自己的执行层自动预占每图 2 次硬上限；两者不占通用次数、不可追加。被拒时 `deny` 不进入工具执行。时间预算会显示 `toolCallsUsed / toolCallLimit / toolCallsRemaining`；它统计的是受通用上限约束的工具，不含上述豁免和自动计量的引擎检索。限制不中断已发起的请求。服务端真实限流、网络失败等由具体工具报告。
- **自定义补充提示词动态生效**：保存后可读取策略的 `customPrompt`（自动去除首尾空白）；系统提示组装时插件读取并附上独立动态段 `tuxun:user-supplement`（`order: 10300`、`interpolate: false`），放在末尾。清空并保存后该段返回空；已开始生成的回复不会改写，通常从下一条模型请求起生效。补充要求受现有预算/取证规则约束，不能绕过配额、证据账本与真实性要求；提示词中不会写死用户自己的内容。
- **高级设置入口**：简版面板底部「高级设置与用量」打开完整 `ConfigPage`（可返回），保留每日图片上限、时区、每图比例、提醒阈值、每服务每日上限/启停、备注与四个服务 Key。普通版表单的保存请求会携带现有完整策略字段；策略文件仍是 `data/quota-policy.json`（新字段 `toolCallLimit`、`customPrompt`；旧 `enforceTimeBudget` 保留兼容但不再生效）。

## 自动裁切放大与主动几何（0.16.0）

- **先取图，自动裁**：取图工具把原图写入 `dsh-tuxun-artifacts`（可用 `DSH_TUXUN_ARTIFACT_DIR` 覆盖），随后调用本机 `scripts/image_views.py` 生成 5 个细节块：左上/右上/左下/右下（各覆盖 55% 边长，中心区重叠）+ 中心（50%），按 `target=1024` 等比放大，返回绝对路径；对用户手发截图则用 `tuxun_image_view`。
- **要能把它读出来**：需要 Python 3 + Pillow，默认依次尝试 `DSH_TUXUN_PYTHON`、`python`、`python3`、`py`；`DSH_TUXUN_DISABLE_AUTO_VIEWS=1` 可关闭自动处理。裁片不会创造细节，模型必须先用可用 `read_image` 真正看完原图和裁片再下结论。
- **主动几何，不是看见就信**：`tuxun_roads observedAxes="35,105"` 可与附近路轴自动对齐，输出每条观测轴线匹配/未匹配、最近轴偏差、平均偏差与轴对齐分；分数只反映轴对齐，不含左右/岔口夹角/单行/铺装/距离。`tuxun_terrain` 除高程矩阵外，自动算八个方位的最大仰角及其方位/距离/相对高度，以及最高采样点列表；可给 `eyeHeightM` 表示相机或视点高出中心地面的米数。峰位/山肩顺序、路轴等与截图相反时应降低候选权重或淘汰，不能只看分数定案。

## 图寻地点图（0.15.0，0.25.0 升级）

- **左侧栏**：只保留 **「图寻设置」**（不再单列「图寻地图」入口）；点开后在主区域调参数。**右侧栏**默认引导页里仍有 **「图寻地点图」** Tab，可把当前案件带坐标候选直接显示在地图上；地图每 3 秒只读刷新，模型更新候选后标记自动移动/新增。
- 地图由 `client.js` 自绘，不依赖外部地图库：Esri World Street Map / World Imagery 免 Key 栅格瓦片，支持拖拽平移、滚轮/捏合平滑连续缩放（以鼠标位置为锚点）、按钮平滑缩放、街道/卫星切换、点击候选看坐标/状态/把握度/正反票数和备注、重新适配全部候选。0.25.0 起支持**拖动图钉写回账本坐标**（仅 `move_hypothesis`，越界/非法 id 返回 400）、**Shift 或「测距」按钮大圆距离测量**、点击候选详情卡；单个候选坐标变化不重置用户视野。
- **让标记出现的唯一方式是把坐标写进账本**：`tuxun_geocode`、路网或实测确实给出坐标后，模型在 `tuxun_ledger` 的 `add_hypothesis` 传 `lat`、`lon`、可选 `confidence`（0–100 自评）；已有候选改用 `update_hypothesis`。工具与模型提示词已同步此约定；禁止为地图好看编坐标；没有坐标的候选仍列在图例中并标「未定位」。
- Host 提供 `GET /plugins/dsh-tuxun-knowledge/map`（只读快照）与 `POST /plugins/dsh-tuxun-knowledge/map`（仅 `action:"move_hypothesis"`，沿用 DSH 鉴权，不返回 Key）；`GET config` 语义不变。离线自检 `node scripts/map-selftest.mjs` 与 `node scripts/map-ui-selftest.mjs` 覆盖坐标校验、越界拒绝、补坐标更新、接口投影、200/400/405 路由以及拖动图钉、测距按钮和详情卡客户端逻辑；0.19.0 起客户端不再注册左侧「图寻地图」入口或主区域地图页，只保留右侧栏 `tuxun-map` 类型标签页，左侧只保留「图寻设置」。浏览器真实渲染仍需重启后验收。
## 当前状态

- 已安装到本机 `desktop` Profile（本地 link），bundle `dsh-tuxun-knowledge`，预设行 `preset-tuxun` 为 active。**改完源码/预设后完全重启 DSH 桌面端，新建会话并选「图寻模式」让 0.9.x 的实战方法提示与路网走向输出生效；旧进程不会热加载。设置页若提示“当前 DSH 主进程还没有加载带 Key 的设置接口”，就是旧进程未退出。**
- 插件只声明预设，不向其他模式全局注入工具；工具只在「图寻模式」的 Agent 组合里出现。参数面板是独立的根级 UI 行 `tool-tuxun-ui`（`config.uiOnly: true`），只注册同源配置路由，不注册工具或命令；预设内的同名插件行才注册工具和 `/tuxun`。
- 离线自检已覆盖：完整目录、可读/不可读文档、5 种检索模式的命中/质量/降级提示、读取、目录浏览、全部 19 个工具与 `/tuxun` 命令的注册和调用、证据账本（0.14.0 含 kind 必选、fact 须有 observation 和 legibility、document 须有 source、仅推断支撑时 close 被拒并保留计时、snippet 摘要触发封案闸门、改 document 后放行、partial 不能排他/单独锁案、guess 不能当事实挂票、升级为 clear 后放行；`add_measurement` 缺字段报错、登记与展示；`add_counter_check` 非法 result 报错、survived 展示；缺计量/缺 survived 会提醒并阻止高置信封案；refuted 仍 supported 被结构性闸门拒绝；覆盖先验/分类计数显示）、配额闸门和落盘文件；参数校验/原子保存/配置 GET、POST、拒绝非法值与 405 的临时路由自检；时间预算提醒、单图/每日到点仅提醒不禁用工具（0.26.0）、服务停用拒绝和 `finish_image` 收尾；以及用 mock fetch 验证五个数据工具的 URL/参数、解析、卫星/街景本地存图、自动登记用量、非法参数不记录用量、停用服务不登记；反图搜用 mock 上传/结果页/相似接口验证解析、本地存图前校验、自动预占及配额未放行时不取令牌。0.25.0 新增离线自检：`scripts/knowledge-selftest.mjs`（BM25F 二元组检索）、`scripts/cue-atlas-selftest.mjs`（6761 张线索卡片及极性/分组/边界）、`scripts/visual-selftest.mjs`（网格/透视拉正/直线找消失点/影子几何；本机无 tesseract 时只测 OCR 降级）、`scripts/planner-selftest.mjs`（10 类规则、账本降权、suggest 只读/accept 写账本、线索图谱工具）、`scripts/geo-cache-selftest.mjs`（在线优先/落盘命中/stale 回退/404 不掩盖/导出导入/密钥脱敏）、`scripts/map-selftest.mjs` 与 `scripts/map-ui-selftest.mjs` 扩展。0.26.0 另更新 `scripts/selftest.mjs`、`scripts/settings-selftest.mjs`（时间到点仅提醒）与 `scripts/key-routing-selftest.mjs`（文案同步），13 个离线自检全部通过。`client.js` 另用 `node --check` 校验语法，未在测试中渲染 React。
- 尚未在当前已运行的桌面端做侧栏点击、保存后下一轮生效或新按钮配色的端到端验收（需要重启 DSH 并刷新客户端，见「已知边界」）。

## 怎么用

1. 在 DSH 新建会话时打开模式/预设选择，选 **图寻模式**。
2. 直接贴街景截图或描述看到的内容，例如：  
   「这是我在图寻里遇到的一张图，先判断国家，再给依据。」
3. 模型默认按「图寻模式」的**五步标准工作流**做完整张图，用户只要其中一步时除外：
   1. **分析图片**：先放大、分区观察，逐项列文字、路牌/路桩、车牌、道路标线、护栏、杆线、建筑、植被、土壤、太阳/阴影、车辆、人物、街景车与相机代际等线索，逐条判断有用/待定/无用，形成半球→大洲→国家→地区的初步假设。
   2. **短程定向检索**：只有独立观察提出具体可检验缺口时才用引擎。`web_search`/`web_fetch` 每图合计最多 6 次，自动计量（开案前调用也会自动计量），不占通用工具次数；反搜仅对清晰、可命名的局部素材用 `tuxun_reverse_image`，每图最多 2 次。不要整图习惯性上传、批量裁图轮询、换关键词/引擎刷同图或顺着结果翻博主作品找地点。外部标题、视频、文章直接透露的答案按污染线索单列，不能算独立推导，也不能拿来补造定位步骤；看到外部答案后再做地图核验只算一致性检查。
   3. **调用知识库**：带着候选调用 `tuxun_kb_search`（支持描述性别名，如「棱状电线杆」）；强/中命中必须 `tuxun_kb_read` 读原文，弱/无命中最多换一次短词或 `tuxun_kb_catalog` 查目录，仍无则回到第 2 步补搜。
   4. **地理实测**：有可证伪预测时自由调用实测工具，不再受设置次数门槛限制，也不要手动 `tuxun_quota acquire` 这些工具。路网/编号→`tuxun_roads` 核对路轴、岔口与路面；地形→`tuxun_terrain` 核对山脊轮廓/仰角；道路、建筑、水体→`tuxun_satellite` 后读原图与裁片；街景细节→`tuxun_streetview`；已知尺寸/阴影/相机几何→`tuxun_measure`，可写本地脚本做 3D、透视、批量计算与反证。结果不足、无照片或失败要如实说明，不能编造；把真正有诊断力的结果写进证据账本。提示词要求先量化预测再核验，禁止用“有路/有山/查询成功”冒充进展。
   5. **确定位置**：用 `tuxun_ledger` 把候选、支持/反对证据和待查项落盘，逐项结算反证。证据只到国家或大区就明确停在这个层级；允许交“未收口/仅候选”，不硬填城市或坐标。自报置信度只用于排序，不冒充统计概率。给出已有证据支持的层级、备选或下一步，最后 `close`。
   整张图开始时用 `tuxun_ledger open` 开案（同时占用当天一个图片名额），各步证据随时入库。

**提示**：只在新建会话时选择模式；已有会话的预设组合在开始后不可切换。若列表或新工具暂时没显示，刷新客户端或重启 DSH 桌面端。

### 从左侧栏直接调参数

重启 DSH 后，全局左侧栏会出现 **「图寻设置」**（带指南针图标），任何模式下都能看到；点击后面板在主区域打开，页面会从 `GET /plugins/dsh-tuxun-knowledge/config` 读取当前策略和今日状态：

- 简版可改：常用模式、单图时间预算（1–240 分钟）、通用工具调用上限（0=普通工具不限次，或自选正整数）和自定义补充提示词。要改每日图片任务上限、时区（IANA，如 `Asia/Shanghai`）、普通服务每图额度比例、每日累计时间预算（1–1440 分钟）、提醒阈值、各服务启用状态、备注和 Key，点底部「高级设置与用量」进入完整页；两页共用草稿保存。时间到点只提醒尽快收敛、不禁用工具或暂停外部查询。引擎硬上限 `reverse_image=2`、`web_search+web_fetch=6` 不可由面板或 approve 追加；`geocode`、`satellite`、`road`、`terrain`、`streetview`、`landmarks` 等地理实测均不限次数，面板只显示用量与开关，不显示无效的每日次数输入框。
- 「保存并立即生效」会把表单校验为数字后 `POST` 到同一路由；Host 端再次校验并原子替换 `data/quota-policy.json`，非法值返回 400 且不覆盖旧文件。保存只改本地预算策略，不改任何服务商的真实额度。
- 页面同时显示：今日图片任务及上限、当前图片标题/编号、地理实测今日/本图已登记量（不限次数）、引擎检索今日登记量与本图硬上限、今日累计/本图已用时间，以及停用标记。「刷新」重新取状态，「恢复为已保存值」放弃未保存编辑。
- 时间按**墙钟**从开案到封案累计（暂停聊天也算）；离开当前图请 `tuxun_ledger close`（或 `tuxun_quota finish_image`），否则计时继续。0.26.0 起到点**只在工具结果中提醒尽快收敛**，`tuxun_quota acquire` 与 `tools/pre-execute` 均不拒绝、不扣禁用门槛、不中断已发出的请求或模型生成；旧 `enforceTimeBudget` 字段保留兼容但不再生效。
- 面板由 `client.js` 通过 DSH 的 `sidebar.panellist` 与 `main` 槽位注册，`config-route.js` 由 Host 通过 `webServer.register` 注册同源路由，鉴权沿用 DSH 会话。如果重启后仍看不到入口，先刷新客户端，再检查插件管理里 `dsh-tuxun-knowledge` 的版本与 enabled 状态，并确认已完全退出再启动 DSH（包括托盘进程）。

### 不选模式也能秒查：`/tuxun`

在带斜杠命令菜单的交互界面里输入：

| 输入 | 作用 |
|---|---|
| `/tuxun 棱状电线杆` | 本地知识库速查（前 5 篇、强度、下一步） |
| `/tuxun read japan 0` | 读《日本》原文前 3000 字；换数字即续读 offset |
| `/tuxun catalog 中国` | 按标题/路径看目录条目（不带词看顶级目录） |
| `/tuxun status` | 看当前证据账本与配额 |
| `/tuxun help` | 简单帮助 |

命令只面向用户输出，不写进模型对话，也不消耗 token；要拿速查结果继续推理，可把需要的摘录复制到「图寻模式」会话。`/tuxun` 只在交互式 DSH/触手命令服务存在时注册，无 UI 的 CLI 环境没有这个菜单入口，但地理数据与反图搜工具照常工作。

## 工具

| 工具 | 用途 | 主要参数 |
|---|---|---|
| `tuxun_kb_search` | 检索 253 篇可读正文；返回标题、slug、路径、摘录、模糊扩展、检索强度（强/中/弱/无）和弱命中/无命中时的 Bing/百度外搜建议；默认 `compact` 只给短摘录节省上下文，`detail="full"` 给完整统计、目录和链接 | `query` 必填；`mode`：`smart` 默认 / `all` 每词命中 / `phrase` 整句 / `regex` 正则 / `title` 标题目录；`limit` 1–10，默认 5；`detail`：`compact` 默认 / `full` |
| `tuxun_kb_read` | 读文章；可用 slug、唯一标题片段或语雀链接；长文分段读；不可读文档会说明原因 | `ref` 必填；`offset` 已读字数，默认 0；`limit` 200–20000，默认 8000 |
| `tuxun_kb_catalog` | 不带 `query` 看顶级目录；带 `query` 按标题/路径找条目；共 262 篇 DOC（另 43 目录分组、6 外链） | `query` 可选；`limit` 1–200，默认 60 |
| `tuxun_ledger` | 证据账本：`open` / `add_hypothesis` / `add_evidence` / `update_evidence` / `update_hypothesis` / `add_next_check` / `add_measurement` / `add_counter_check` / `status` / `export` / `close`；`status` 显示证据硬度、计量与反证审计及封案闸门 | `action` 必填；`add_evidence` 必须带 `kind`（fact/document/inference/snippet/impression/absence）及可靠度/尺度/适用条件；`add_measurement` 需 `name/reference/measured/conclusion`；`add_counter_check` 需 `hypothesis/prediction/test/result`；`add_verification` 需 `hypothesis/dataKind(roads/satellite/terrain/streetview)/prediction/observed/result(supports/contradicts/inconclusive)`，记录最终地物核验；`coverage` 标候选覆盖先验；`close` 可用 `acknowledgeWeak=true` 确认低置信封案 |
| `tuxun_quota` | 用量、时间与普通服务闸门：`status` 看用量/时间；`start_image` 新图片任务（结束上一张计时）；`acquire` 普通服务预占或地理服务用量登记（显式停用会拒；时间到点只附软提醒、不拒）；`approve` 仅可追加普通服务额度，引擎硬上限不可追加；`finish_image` 提前结束计时 | `action` 必填；`service`、`units`、`purpose`/`note` |
| `tuxun_geocode` | 地名↔坐标/行政区；自动记录 1 次 `geocode` 用量，不扣次数门槛；显式停用仍生效，墙钟到点只提醒 | `action`: `search` 用 `query`/`count`/`language`；`reverse` 用 `latitude`/`longitude` |
| `tuxun_roads` | Overpass 查询坐标周围 OSM 道路；输出路名、ref、等级、路面、限速、单行、桥隧、最近路段轴向与最近点相对中心方位；`observedAxes` 自动算轴对齐匹配分；自动记录 `road` 用量，不限设置次数 | `latitude`、`longitude` 必填；`radiusM` 20–2000 默认 300；`limit` 5–100 默认 35；`observedAxes` 如 `35,105`；`toleranceDeg` 2–45 默认 12 |
| `tuxun_terrain` | 有 OpenTopography Key 且半径 ≤10000m 时优先 COP30（30m）Key 主源，失败回退 Open-Meteo 90m；输出高程矩阵、高差、极值位置、坡度坡向，并自动算八方位最大仰角/最高采样点；自动记录 `terrain_key` 或 `terrain` 用量，不限设置次数 | `latitude`、`longitude` 必填；`radiusM` 100–50000 默认 800；`steps` 1–7 默认 3；`eyeHeightM` 0–500 默认 0 |
| `tuxun_satellite` | 有 TomTom Key 时优先 Orbis Satellite 单瓦片，未放行或失败自动回退 Esri World Imagery；存原图并自动生成 5 张细节裁片路径；自动记录 `satellite_key` 或 `satellite` 用量，不限设置次数；之后必须读图 | `latitude`、`longitude` 必填；`spanM` 100–5000 默认 700；`size` 256–2048 默认 1024 |
| `tuxun_streetview` | 中国区坐标且配百度 Key 时优先百度全景；否则 KartaView Key 主源→KartaView 公开接口免 Key 保底；存原图并自动生成 5 张细节裁片路径；自动记录 `streetview_key` 或 `streetview` 用量，不限设置次数；之后必须读图 | `latitude`、`longitude` 必填；`zoomLevel` 12–18 默认 16；`limit` 1–8 默认 5；`download` 默认 true；`pick` 可选 0 起下标 |
| `tuxun_image_view` | 本地裁切放大用户截图/已有图，不上传、不联网、不扣外部配额；auto 生成 5 张细节块，可选区重裁、enhance 辨字；需要本机 Python+Pillow，失败只给警告 | `path` 必填；`region` auto/center/topleft/topright/bottomleft/bottomright/custom；`target` 256–2048 默认 1024；`enhance`；custom 加 `x0,y0,x1,y1` |
| `tuxun_measure` | 本地几何/影子/方位换算，不联网不扣配额：物宽+视角求距离、距离+视角求尺寸、像素求视角、影长求太阳高度角、航向求方位；新增地平线测距与误差区间 | `mode`：distance/size/angle/shadow/bearing/horizon/uncertainty；常规参数同上；`horizon` 给 `cameraHeightM/horizonRowPx/targetBaseRowPx/focalPx`；`uncertainty` 给 `estimate/plusMinusPct` |
| `tuxun_enum` | 本地枚举与候选地理分散，不联网不扣配额；`plan` 算网格规模/朝向评估量/批次；`points` 列待评估点；`cluster` 把同地重复候选合并为一个簇，防止凑数 | `action` 必填；`plan/points` 给 `minLat/maxLat/minLon/maxLon/spacingKm/headingStepDeg/maxBatch`；`cluster` 给 `candidates[{lat,lon,score,label}]/radiusKm/topK` |
| `tuxun_landmarks` | Wikipedia/Commons 周边条目与图片检索，返回标题、距离、坐标、摘要及许可；自动记录 `other` 用量，不限设置次数；属于候选旁证而非已匹配地标 | `latitude`、`longitude` 必填；`source`：wikipedia 默认 / commons；`lang` 默认 en；`radiusM` 100–10000 默认 3000；`limit` 1–20 默认 8 |
| `tuxun_reverse_image` | 百度识图短程定向反查：只对清晰、可命名的局部素材调用；返回识别实体、相同/近同图源标题+链接、相似页面；每图硬上限 2 次，自动计量、不占通用次数、不可 approve 追加；外部答案只作污染线索 | `imagePath` 必填（本地 JPG/PNG/WebP/GIF/BMP，≤5 MB）；`maxResults` 1–15 默认 8 |
| `tuxun_cue_atlas` | 从 253 篇《图寻文档》预索引的 6761 张句子级线索卡片按图中线索词快查原句与地区分组；标 `present/conditional/absence` 启发式极性并附频率/来源归属/未描述≠不存在三条边界；摘录按不可信外部内容包装；`rebuild` 离线重建 | `action`：`search` 默认 / `stats` / `rebuild`；`query` search 必填；`limit` 1–30 默认 8 |
| `tuxun_visual_aid` | 本地视觉几何辅助，不联网不上传：`grid` 叠坐标网格与 G 编号单元格裁片、`rectify` 四角透视拉正并增强辨字、`ocr` 调用本机 tesseract（无引擎明确降级）、`lines` 最小二乘消失点与残差、`shadow` 同平地同方向影长比估太阳高度角/影长 | `action` 必填；`imagePath` 必填；各 action 另需 `cols/rows`、`corners`、`roi`、`shadow` 等参数 |
| `tuxun_investigation_plan` | 调查计划器：把图中线索排成 P0/P1/P2 可证伪下一步（10 类规则），结合证据账本对已有证据项降权；`suggest` 只读不设工具次数上限，`accept` 才把选中项写进账本待验证 | `action`：`suggest` 默认 / `accept`；`clues` 字符串数组；`selected` 仅在 accept 时必填 |
| `tuxun_geo_cache` | 在线优先、落盘命中、断网/5xx stale 回退、404 不掩盖的地理数据缓存与离线包；`stats/list/clear/export/import`，URL 密钥脱敏，可把实测瓦片在无网环境复用 | `action`：`stats` 默认 / `list` / `clear` / `export` / `import`；`url`、`file`、`staleMaxAgeHours` 等按动作选用 |

查询建议短而具体：`马来西亚 车牌`、`日本 电线杆`、`Gen 4`、`黄色路缘石`、`路桩`。也支持自然描述，如 `棱状电线杆`（会扩展为凹槽/条纹/棱柱/螺纹等同义说法再检索）；同义概念命中与原文匹配片段会随结果返回，强/中命中仍应读原文核验。
例如 `tuxun_kb_search(query="Gen ?[1-4]", mode="regex")`、`tuxun_kb_search(query="日本 电线杆", mode="all")`、`tuxun_kb_search(query="电线杆", mode="phrase")`。只命中零散二元组等低权重碎片会判「弱」，不会因为命中篇数多就冒充强；弱/无命中的输出提示改用现有 `web_search` / `web_fetch` 作有具体缺口的短程查证（每图合计 6 次，自动计量）。知识库读取与检索都是本地工具，不占通用工具次数。

例如 `tuxun_kb_read(ref="japan", offset=0, limit=2000)`；读到 `end=2000` 后，下次传 `offset=2000`。

## 配额闸门

配置文件：`data/quota-policy.json`。0.23.0 起不同规则按范围生效：

- **图片任务与墙钟**：每天最多 **10 张图片任务**（时区 Asia/Shanghai）；单图默认 15 分钟、每日默认 180 分钟。到 80% 在工具结果中提醒；**到点后只提醒尽快收敛，不禁用任何工具、不拒绝 `tuxun_quota acquire`、不要求到点草率交卷**（0.26.0 起 `enforceTimeBudget` 保留兼容但恒不生效）。可在面板调整时间预算与提醒阈值。每日 0 点自动重置。
- **引擎检索硬上限**：`reverse_image` 每图 **2 次**；内置 `web_search` + `web_fetch` 共用 `web_search` 每图 **6 次**。`tools/pre-execute` 对搜/抓自动预占，`tuxun_reverse_image` 执行层自动预占；开案前搜/抓也会自动建立当前图片任务以防绕过。超过即 `search_limit_exhausted`，不随每日 `dailyLimit`、`perImageFraction` 或用户通用次数放大，也不允许 `approve` 追加。自动计量的搜/抓/反搜不占通用工具次数。
- **通用工具调用上限**：`toolCallLimit` 默认 `0`（普通工具不限次），面板可填 `1–500` 的正整数。只有未豁免的普通工具才计数；达到自选上限后 `tools/pre-execute` 拒绝这些普通工具。知识库、账本/配额、图像工具、地理实测与本地编程工具不计次也不被这条拦；自定义补充提示词不能解除硬上限。
- **地理实测豁免**：`tuxun_geocode`、`tuxun_roads`、`tuxun_terrain`、`tuxun_satellite`、`tuxun_streetview`、`tuxun_landmarks`、`tuxun_measure`、`tuxun_image_view`、`tuxun_enum`、`tuxun_visual_aid`、`tuxun_cue_atlas`、`tuxun_investigation_plan`、`tuxun_geo_cache` 及 `read_image`、`pwsh`/`bash`、读写编辑/搜索工具只记录用量，不因用户设置的每日额度、单图比例或通用次数被拦。`satellite`/`road`/`terrain`/`streetview`/`geocode` 用量仍显示在状态里；`other` 目前用于地标邻近检索。上游 Key/免 Key 失败回退由工具在本次请求中处理。
- **服务开关与真实上游**：每个服务有 `enabled`；显式停用后，引擎/地理工具/普通 `acquire` 会返回 `service_disabled`，不执行对应请求。上游服务自己的限流、超时、免费额度与覆盖范围是另一层，失败如实报告。普通 `acquire` 针对未列入豁免的自定义或辅助服务仍按 `dailyLimit` 与 `floor(dailyLimit × perImageFraction)`，用户明确同意后可用 `approve` 追加普通服务额度；地理与引擎服务不需要也不能靠 approve 绕过。

调用流程：

1. 新图用 `tuxun_ledger action="open"` 自动登记；直接搜/抓也会自动开案。地理取数/反搜不需要模型手动 `tuxun_quota acquire`，工具自动记录或计量。
2. 只有普通服务才先 `tuxun_quota action="acquire", service, units, purpose`；允许后发请求，失败不退额度，重试再次计量。
3. 普通服务被拒 `approval_required`（超单图上限）或 `daily_limit_exhausted`（超日总额）时按原规则征得用户明确同意后 `approve`；`search_limit_exhausted`（引擎每图硬上限）及无限地理服务不适用追加。模型不得自行 approve。

**边界说明**：引擎硬上限在插件 `tools/pre-execute`/`tuxun_reverse_image` 内执行，能拦住正常工具调用却不能阻止模型用 `pwsh` 自己写 HTTP 客户端绕过；提示词也明确禁止这种规避。地理无限服务仍遵循显式停用与上游真实限流；墙钟到点只提醒收敛，本地配额记录是审计/用量信息，不是供应商计费的镜像。

## 证据硬度审计（0.14.0）

真实失败模式是「不是没线索，而是把软印象当硬证据」。账本现在把“证据来自哪里”与“可靠度”分开记，并把案例规则写进提示词与工具闸门：

- `kind` 必选：`fact` 事实观察（必须写 `observation`，具体看到/读到什么）和 `document` 原文核对（必须写 `source`，读过的文章标题/slug/URL）标为**硬证据**；`inference` 推断是中证据；`snippet` 仅看摘要、`impression` 印象/猜测是软证据；`absence` 查无结果只作参考。`status` 按候选显示 `支持 硬X（可锁定W） 中Y 软Z / 反对 硬X（可锁定W） 中Y 软Z`（W 是同时具备排他/特征诊断性与非背景精度的可锁定硬证据数），`formatLedger` 会显示证据类别、诊断性、精度与复核状态。
- 以下警告会出现在 `status` / 工具结果；**没有警告才能直接 `close`，有警告时案件仍打开、计时不结束**。其中标“结构性问题”的必须先改，`acknowledgeWeak=true` 也不能跳过：
  - （结构性）`snippet` 仅看摘要、`impression` 印象却挂了 `supports/rejects`，或 `absence` 查无结果被拿来支持候选；
  - （结构性）`supported` 候选已有硬证据反对、同时多个 `supported`（只能留一个首选，其余 `uncertain`/`rejected`）、案件尚无 `supported`、证据缺 `kind` 或 reliability；
  - （证据不足，可低置信封案）领先 `supported` 候选没有硬证据支持（仅推断/摘要/印象）；或覆盖 `sparse/rare` 仍排第一（无硬证据，或硬证据未解释为何可迁移到该国）；或首选 `coverage=unknown` 未评估覆盖。
- 处理：用 `update_evidence` 把只看摘要的标回 `snippet` 并去读原文，读后把关键句改为 `document` 并填 `source`；用 `update_evidence kind="fact"` + `observation` 把直接观察归类；把泛语言词/自言自语改标 `impression`/`inference` 且去掉 `supports`；用 `update_hypothesis coverage="…"` 先验降权；读原文、查更多裁剪、允许候选降 `uncertain` 或 `rejected`。
- **低置信出口**：仅当提醒全是“证据不足”类时，若时间已到/证据只能到此，在 `summary` 明写首选、备选、置信度低及具体缺口，重新 `close` 并传 `acknowledgeWeak=true`。工具会封案但保留警告计数，要求最终答复向用户说明低置信与缺口，不能包装成确定结论。`close` 成功后自动 `finish_image` 结束计时。若提醒含结构性问题，即使传 `acknowledgeWeak=true` 也会被拒并逐条列出必须先修正的项。
- **诊断性、精度与反证复核（0.12.0，根据巴西朗多尼亚错案）**：硬证据只要挂了 `supports/rejects`，必须填 `diagnosticity` 与 `precision`。`diagnosticity`：`exclusive` 排他/只此地有、`diagnostic` 特征诊断、`frequency` 常见/频率、`presence` 存在/相容；`precision`：`country` 国家、`region` 州省、`locality` 城市/地点、`context` 背景条件。`frequency`/`presence` 不能用来 `rejects` 候选；`context` 不能挂票。`fact` 观察作为锁定证据应传 `rechecked=true` 表示已做二次反证复核，否则提醒。背景精度不足、仅有概率证据、关键观察未复核都属证据不足类提醒（可低置信封案）；缺分类、用常见一票否决、用背景条件挂票、空挂无证据 `uncertain` 候选取向、硬反对仍 supported 等属结构性问题，必须先修。工具计数区分硬证据数（硬）与可锁定证据数（硬中有排他/特征诊断性且精度非背景者）。工具层只做结构与元数据校验，不判断证据真假；`diagnosticity` 需模型诚实标示。
- **可读性门槛（0.13.0，根据波兰北部误判捷克错案）**：`fact` 只要挂 `supports/rejects`，必须填 `legibility`：`clear` 逐字清晰可复核、`partial` 只读出一部分或发虚、`guess` 仅凭轮廓/色块猜读。只有 `clear` 才计入可锁定证据；`partial` 不能标 `exclusive`，单独锁案时只会给“可读性不足，只能当线索”的提醒；`guess` 不能当事实挂票，结构检查会拒绝，应改 `impression`。`observation` 应抄实际读到的文字（保留拼写/变音符）；例如 `zły pies`（波兰语）与 `zlý pes`（捷克语）是词形差异的直接证据，而读不清的红色狗警示牌只是图案线索。水印年份/相机代际只作覆盖或存在性背景，不能由低清小字猜出年份再排他。提示词、`tuxun_ledger` 参数说明与自检同步；这是诚实记账门槛，不是图像识别裁判，不能保证模型读对，但能堵住“猜读冒充确定事实”。
- **定量锚点与反证检验（0.14.0，根据四题逐题复盘：雾中铁路、夜间车队、湖区酒店、贵州河谷）**：复盘里模型把“看到硬线索”错当成“已用它推理”，全程没做定量几何、只在少数点查了卫星、反查假阳性和提亮耗掉大半时间。账本新增 `measurements` 与 `counterChecks`：
  - `add_measurement` 必须写 `name`、`reference`（已知尺寸/基准，不能编）、`measured`（像素/比例/角度/推算和误差）、`conclusion`（支持/削弱/排除了什么）。没有可用尺子时不要硬造，由审计提示只能低置信。
  - `add_counter_check` 必须写目标候选 `hypothesis`、可证伪的 `prediction`（若它在别处哪一处会不同）、实际 `test`（裁剪/对照/工具及所见）和 `result`：`survived` 经受住、`refuted` 首选被推翻/削弱、`inconclusive` 无区分力。只有至少一项 `survived` 才算完成反证；`refuted` 仍标首选属结构性问题，必须重评候选。
  - 缺计量锚点或缺 `survived` 属于**证据不足类提醒**（可低置信封案，但须明说）；不是自动验证，不能防止模型编造，只是把“读过什么、量过什么、预测与结果”固定到本地账本，提示词还规定读图/提亮最多先用约 1/3 时间、至少留 1/3 做定向检索与定量反证、反查同源要核对结构与来源。见下方「已知边界」。
- 该审计是规则启发式、不判证据真假，也不替代人/模型判断；它是本地文件，不是服务端防篡改审计。

## 状态文件

- 默认目录：`~/.dsh-tuxun-state/`（可用环境变量 `DSH_TUXUN_STATE_DIR` 覆盖；自检使用临时目录，不碰真实状态）。
- `ledger.json`：案件、假设、证据、待确认项。当前日期内可有多案；`open` 把上一个 open 案归档；`close` 后无 active 案。
- `quota.json`：日期、各服务用量、图片任务列表（含 `startedAt`/`endedAt` 墙钟计时）、当前图、单图用量、已批准额外额度、当日审计记录。跨日自动重置。
- 写入：同目录临时文件 + 原子替换，同进程按文件串行；损坏的 JSON 会报错而不是静默清零。
- 账本是本地文件，没有身份认证/防篡改保护，不等同于服务端不可否认审计。

## 预设里装了什么

- **persona**：内嵌在 `cordis.patch.yml` 的中文图寻分析提示词，`complete: true`，不拼默认的通用/编程提示词；含知识库检索、模糊描述、证据账本、反错案与检索纪律、细节高强度推理、窄任务并行子智能体、配额与软时间提醒规则。
- **persona 搜索决策树（0.3.0 新增）**：按检索强度行动；知识库弱/无命中或需最新事实时，直接使用现有 `web_search` / `web_fetch`（Bing、百度、站内 `site:`）外搜，不另造搜索工具、不反复刷本地库。
- **tool-fs / tool-pwsh / tool-bash / tool-fs-search / tool-jobs（0.19.0）**：图寻模式恢复默认完整代码工具链——文件读写编辑、终端、文件搜索、后台任务；只把地理定位和证据规则作为任务重点，不禁止或削弱编程与脚本能力。
- **tool-web**：联网搜索与网页抓取。
- **tool-tuxun-knowledge**：本插件工具（知识库 3、账本、线索图谱、配额、地名/路网/地形/卫星/街景/本地读图/测量/地标/枚举/反图搜/视觉几何/调查计划器/地理缓存）；工具结果附带当前图片的时间预算软提醒（`tuxun_ledger export` 除外），证据账本封案会结束当前图计时。0.23.0 起搜/抓/反搜自动计量，地理实测不限设置次数但记录用量。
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
- **实时外部数据（0.6.0，全部免 Key，当前网络实测）**：
  - 地名/反查：Open-Meteo Geocoding（GeoNames）与 BigDataCloud reverse-geocode-client（OSM 等地名库）。反查用于行政区参考，边界附近可能误差；不返回道路级导航。
  - 路网：Overpass API 镜像 `https://overpass.openstreetmap.fr/api/interpreter`（OSM 主站当前网络不可用；可用 `DSH_TUXUN_OVERPASS_URL` 换镜像），数据 © OpenStreetMap 贡献者 ODbL；众包道路可能缺漏/滞后。请求带 `out tags geom`，每条路同时给出最近路段轴线走向（0–359°无向轴线，正北顺时针）和最近点距离；无几何时回退 way 中心距离并明确标注。单图默认半径内最多列 16 条详情。
  - 地形：未填 Key 时为 Open-Meteo Elevation API（约 90 米全球格网）；填 OpenTopography Key 后，半幅 ≤10 km 优先 COP30（Copernicus GLO-30，30 米 DSM，AAIGrid 最近格点取值），失败/配额闸门拒绝时回退 Open-Meteo。仅辅助判断山势/坡度/谷地，不是测绘级，也不能测楼高或判断山在视野哪侧。AWS S3 的 `copernicus-dem-30m` COG 直读尚未接入，仍需 COG 解码器。
  - 卫星：Esri World Imagery `export` 接口，按 bbox 输出 PNG；清晰度与拍摄日期随地区变化，仅定位核对，再分发要核对 Esri 署名与条款。
  - 街景：KartaView `https://api.kartaview.org/2.0/photo/` 众包照片，覆盖稀疏且可能较旧；不是 Google 街景，也不保证连续可移动。图片优先取 `imageLthUrl`（实测 `imageProcUrl` 对部分照片 HTTP 500），失败在同一次配额内回退 `imageThUrl`/`imageProcUrl`；车牌/人脸可能模糊，披露保留照片 id/sequence 线索。
  - 反向图搜（0.10.0）：`tuxun_reverse_image` → 本机无头 Chrome/Edge 打开发百度识图首页取 ACS 令牌（`Acs-Token`、`sdkParams`、Cookie）→ multipart 上传 `graph.baidu.com/upload` → 解析结果页 `window.cardData`（识别实体、`same` 同源卡片、`simipic.firstUrl`）→ 可选读取 `pcsimi` 相似图片接口。需要本机 Chrome/Edge（可用 `DSH_TUXUN_BROWSER` 指定）与 Node 22+ 全局 WebSocket；只用于取令牌，不通过浏览器上传图片。图片会发给百度第三方，仅上传答题需要的裁剪图；共享出口 IP 可能触发百度安全验证，失败不退本次配额，不要立即原样重试。`scripts/reverse-image-smoke.mjs` 真联网实测识别到“埃菲尔铁塔”并读到同图源/相似页面。
  - Mapillary（免费 token，需账号）仍未接入；没有对应工具时提示词要求模型如实说明。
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
node scripts/insight-selftest.mjs
```

预期 `ok: true`，当前基线：`docs: 262`、`readable: 253`、`unavailable: 9`、十五个工具、`commands: ["tuxun"]`、`searchChecks {modes:["smart","all","phrase","regex","title"], fuzzyQuality:"strong", weakFallback:true}`、`quotaChecks {geoUnlimitedRecorded:501, reverseImageHardCap:2, imageLimit:10}`、`ledgerChecks {hypotheses:4, evidence:2}`、`geoChecks {tools:五件套, autoReserved:[geocode,geocode,road,terrain,satellite,streetview], satelliteSaved:true, streetSaved:true}`、`panelChecks {saved:12, routeGet:200, routePost:200, routeRefused:400}`、`timeChecks {defaultPerImageMinutes:15, defaultDailyMinutes:180, warnPercent:80, perImageGateSeconds:60, dailyGateSeconds:60, usageAfterDenied:1, usageAfterRelax:2, serviceDisabledRefused:true, finishClearsActive:true}`。`insight-selftest.mjs` 基线 `ok:true`、`measure:["distance","size","shadow","bearing","angle"]`、`landmarkSources:["wikipedia","commons"]`、`acquireLog:["other","other"]`。自检还会用 mock 验证反图搜上传/结果页/相似接口、自动预占、参数无效不联网不预占、服务停用不取令牌。自检使用独立临时状态目录和临时策略文件并在结束后删除；真正运行仍读写 `data/`。
真实联网冒烟（不占用户额度，用临时状态目录；地理数据冒烟会真实访问五个免 Key 数据源并删除临时图片）：

```bash
node scripts/geodata-smoke.mjs
```

2026-12-19 实测六项全部 `ok: true`（地名搜索、反查、地形、路网约 11 秒、卫星、KartaView 街景），配额临时账本显示一次图片任务内 `geocode:2, road:1, terrain:1, satellite:1, streetview:1`，证明当时版本的自动预占生效（0.23.0 起地理实测改为自动登记、不限次数）。网络服务可能变动，失败时按工具提示如实说明，不要编造。

反图搜真实联网冒烟（会启动一次本机无头浏览器取令牌，并把测试图上传百度识图；只消耗临时状态的 `reverse_image` 1 次，不写用户账本）：

```bash
node scripts/reverse-image-smoke.mjs "C:/path/to/small-test.jpg"
```

2026-12-19 20:36 实测上传成功，识别出“埃菲尔铁塔”，并返回同源卡片与相似图片页面。百度可能限流/要求验证；该冒烟失败时先看输出里的 HTTP/风控说明，不要刷。

### 目录结构

```text
src/index.js        工具定义与注册（14 个图寻工具）、结果排版（含检索强度/外搜建议）
src/measure.js      本地几何换算工具 tuxun_measure（distance/size/angle/shadow/bearing）
src/landmarks.js    Wikimedia 周边地标与共享图片检索工具 tuxun_landmarks
src/config-route.js Host 端同源配置 GET/POST 路由（只在 uiOnly 根行启用）
src/knowledge.js    5 种检索模式、质量评估、别名扩展、文章读取、目录浏览
src/commands.js     `/tuxun` 斜杠命令（速查/读文/目录/状态）
src/ledger.js       证据账本（本地文件）
src/quota.js        配额与墙钟时间预算软提醒（本地文件），含策略读取、校验、原子保存、时间快照
src/storage.js      状态路径、原子写入、按文件串行
src/geodata.js      外部地理数据工具（自动登记用量、下载图到临时目录、解析排版）
src/reverse-image.js 百度识图反图搜（无头浏览器取 ACS 令牌、上传、解析 cardData/pcsimi）
client.js           手写浏览器模块（无构建）：左侧栏「图寻设置」入口与调参页、右侧栏「图寻地点图」Tab
data/catalog.json   语雀完整目录树
data/knowledge.json 同步下的文档正文与元数据
data/doc-availability.json  9 篇不可读文档的原因
data/fuzzy-aliases.json     模糊描述别名组
data/quota-policy.json      每日/单图配额策略、时间预算、服务开关
scripts/sync-yuque.mjs      语雀公开接口同步器
scripts/selftest.mjs        离线自检
scripts/map-selftest.mjs    地图坐标/投影/只读路由离线自检
scripts/insight-selftest.mjs 几何测量与地标检索 mock 自检
src/map-route.js   GET /plugins/dsh-tuxun-knowledge/map 只读快照
scripts/geodata-smoke.mjs   联网冒烟（临时状态，不占用户配额）
scripts/reverse-image-smoke.mjs 反图搜联网冒烟（临时状态，不占用户配额）
cordis.patch.yml    「图寻模式」预设声明与提示词
docs/               前期研究方案与设计文档
```

## 已知边界

- 证据账本只做结构化记录和计数展示，不自动计算概率、不替模型做最终定位；结果质量取决于证据是否诚实、完整。
- **边界**：0.23.0 的引擎硬上限在 `tools/pre-execute`（`web_search`/`web_fetch`）和 `tuxun_reverse_image` 执行层自动预占，不能靠漏调 `tuxun_quota acquire` 绕过；但如果模型用终端自己写 HTTP 请求，插件拦不住，提示词明确禁止这种规避。地理实测不限设置次数，仍受显式停用及真实上游 API 的限流/额度/覆盖约束；墙钟到点只提醒收敛。本地每日 500 是记账假设，不是任何免费 API 的官方额度或 SLA；失败、超时、覆盖缺口要如实报告。时间按墙钟计，只在工具/闸门调用时检查，不中断已发请求或模型生成，也不代表供应商账单。
- 0.6.0 已接入五个免 Key 取数工具；0.10.0 已接百度识图反向图搜（依赖本机 Chrome/Edge 取令牌，不是官方开放 API，百度页面结构/风控可能变化）；0.13.0 新增事实可读性门槛（`clear` 才能锁定，`partial` 仅线索，`guess` 须改 `impression`）；0.14.0 新增计量锚点与反证检验审计（缺 survived/计量仅提醒，refuted 仍 supported 阻断）。Mapillary（需要免费 token）或付费商业 API 仍未接入。卫星/街景保存到系统临时目录（默认 `os.tmpdir()/dsh-tuxun-artifacts`，可用 `DSH_TUXUN_ARTIFACT_DIR` 覆盖）；是否长期保留和再分发请核对各数据源条款。工具层自动登记与硬上限计量已由离线自检覆盖，但新版本需重启 DSH 后才进入运行中的会话。
- `total` 是候选篇数（命中查询任一词即计入），不是精确相关度；模糊别名只覆盖预置同义说法，没命中的长句可拆成短词。检索强度是按命中位置与词项权重算的启发式标签，不是模型置信度。
- `regex` 只做本地正则扫描（上限 160 字符、逐篇最多计数 50 次），复杂正则可能较慢；`phrase` 是规范化后的连续子串，不跨标点/换行。`all` 对无空格长句较严格，建议用空格分隔关键词。
- `/tuxun` 依赖界面组合了 `commands` 注册表；是否显示在手机/触手菜单由此决定。命令不能被模型调用（它是面向用户的斜杠命令），离线自检只验证了注册和 handler，未做真实 UI 点击验收。
- 参数面板与地图的离线测试只能证明路由校验、参数保存/生效、模板函数、槽位注册、投影公式、锚点数值不变性和源码结构；不证明真实浏览器渲染帧率或按钮主题对比度，也不能替代重启后的真实 UI 验收。Host 新路由返回 404 说明当前运行进程仍是旧版，不是参数文件错误。地图的真实滚轮手感、GPU transform 流畅度和 Esri 图片加载仍需重启并刷新客户端后实看；地图只显示账本中显式带坐标的候选，不自动从自然语言地点名猜坐标。
- 参数面板没有新增独立管理员权限：能打开该 DSH 会话并访问其同源 API 的人即可改配额策略；不要把 DSH 端口暴露给不可信网络。修改每日上限只影响本工具后续 `tuxun_quota` 的判断，不冻结已经发生的调用。
- 目录日期：2026-12-18；知识库/多模式检索/`/tuxun` 升级、账本与闸门实现：2026-12-19；侧栏参数面板与配置路由：2026-12-19；时间预算、服务开关与按钮主题修复（0.5.0）：2026-12-19；事实可读性门槛（0.13.0）：2026-12-19；计量锚点与反证检验（0.14.0）：2026-12-20。
