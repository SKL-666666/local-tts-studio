# 街景地理定位 DSH 插件版 · 图寻模式

这是一个可直接装进 DeepSeek Harness（DSH）的本地插件，包名 `dsh-tuxun-knowledge`，版本 `0.21.3`。它提供：

- **0.21.3 修复放大闪回**：上一版在缩放动画收尾时先清了 GPU transform、React 稍后才提交新视角，导致每次放大末尾旧图层瞬间回跳。现在保留末帧 transform 直到新视角 DOM 提交完成，再用 `useLayoutEffect` 在浏览器绘制前同步归零，屏幕不会闪现旧视角。同时把低清缩略层改作换层/平移补瓦期间始终最底层的兜底（新层稳定后撤掉），并在换层前等待新瓦片 `decode()` 完成后再撤旧层，避免新层尚未画出时的空白。
- **0.21.2 顺滑缩放、鼠标锚定**：地图相机改为连续小数 zoom，瓦片仍按整数层取图；缩放期间用 `requestAnimationFrame` 指数平滑逼近目标，只直接更新地图平面的 `translate3d + scale` GPU transform 和标记坐标，不触发 React 每帧重绘。滚轮/捏合缩放以鼠标为锚点，鼠标指向的地物在动画中保持在同一像素（离线数值验证漂移为 0）；连续滚轮只合并目标级别，不再按 140ms 节流一跳一级。按钮缩放以视图中心为锚点；拖动、适配候选仍即时响应。瓦片层沿用整数层加载、上一已加载层垫底与冷启动低清占位，避免黑块。
- **0.21.1 侧边栏纯地图**：右侧栏去掉标题、结论、图例和说明，只保留地图、编号图钉与缩放/图层控件；缩放改为整数级即时响应并对滚轮做 140ms 节流，去掉高开销逐帧缩放与背景模糊；冷启动/换图源先用低清世界缩略图，已有底图后用上一张已加载地图垫底，不再露黑块也不重复加载缩略层；配色为暖砂底与柔和自然色。拖动按地图跟手方向修正（鼠标右移内容右移）。

- **0.20.0 高强度推理协议（20 条硬规则）**：先读图、找参照、量几何、读文字、做文字检索，再用地图/卫星/路网/地形/脚本检验。明确证据分级、模糊文字只记猜读、先验与诊断力、去重独立性、反证优先、保留最强竞争、已知尺寸测距、相机几何、多尺校验、可审计测量、先查前预测与淘汰线、置信与误差、**禁止弃权并保底给出 ≥10 km 可画候选范围**、卡住自动转枚举、由粗到细、廉价剪枝、Top-K 地理分散、时间反演、工具路由与重复无效检测、最终地物一致性核验。最终要过卫星和路网核验；明显矛盾默认怀疑地方找错并阻断封案。
- **工具次数不再默认卡死**：`toolCallLimit` 默认改为 `0=不限次`，只保留用户自选的正整数上限；到点也只暂停外部查询而不许低质量交卷，可改用读图、测量、本地枚举继续收束。

0. **0.19.2 只纠正提示词中的反向图搜导向**：撤销 0.19.0 的搜索次数硬上限（不限制工具调用次数，允许有目的的大规模枚举）；仅明确反向图搜不是默认或主要推理手段，只在清晰可命名的局部目标且确需辨认时使用，不应因整图猜不出而习惯性上传整图/模糊图或反复刷图；普通文字搜索、读图、知识库、路网/卫星/地形与脚本枚举仍按需要充分使用。
1. **「图寻模式」Agent 预设**：街景定位分析提示词；先观察、先大后小、查知识库、记录证据、诚实表达把握度。**不再阉割默认编程工具**：保留 `pwsh`/`bash`、可写完整文件工具、`fs-search`、`jobs`、`agent-instructions` 与时区上下文，可写 Node/Python 脚本做大规模枚举、批量计算与反证；提示词明确要求不要吝惜免费/免 Key 或限制少的额度，在配额预算内积极调用，但不能绕过闸门或刷额度。
2. **《图寻文档》本地知识库**：把公开的语雀《图寻文档》全量目录与正文同步到本地；支持 5 种检索模式（智能加权、全部词、整句、正则、标题/目录）、模糊线索扩展、检索强度评估和「何时改去 Bing/百度外搜」的明确提示，断网也能查。
3. **证据账本 + 证据硬度、定量与反证审计（0.14.0 增强）**：把候选地点、覆盖先验、支持/反对证据、可靠度、适用范围、待验证清单、计量锚点与反证检验落在本地，不靠上下文记忆。`add_evidence` 必须填 `kind`（fact 事实观察 / document 原文核对 / inference 推断 / snippet 仅看摘要 / impression 印象猜测 / absence 查无结果），只有 fact/document 算硬证据；`fact` 还须填 `legibility`（clear 逐字清晰 / partial 部分模糊 / guess 猜读），只有 clear 才可锁定，partial 只能当线索，guess 须改 impression。`add_hypothesis` / `update_hypothesis` 可标 `coverage`（rich/normal/sparse/rare/unknown），并可带真实坐标 `lat`/`lon` 与把握度 `confidence`（0–100）供地点地图打点。**`add_measurement` 记录可复算的尺度/几何计量**（名称、已知基准、实际量得的像素/角度/推算、结论）；**`add_counter_check` 对首选写出可证伪预测并实际查证**（prediction、test、result=survived/refuted/inconclusive）。没有计量锚点或没有 survived 反证检验只算证据不足、只能低置信；反证结果 refuted 却仍标 supported 属结构性问题，必须先改候选状态。缺少硬证据支持、软证据充硬、查无结果当支持、未评估覆盖、未读原文或强制封案的候选取向，会在 `status` 显示警告并阻止 `close`；缺 kind/可靠度、fact 缺可读性、partial 冒充排他、guess 挂票、软证据挂支持、硬反对仍 supported、并列首选等**结构性问题必须修正**，不能靠 `acknowledgeWeak` 跳过；只有证据不足类（领先无硬证据、覆盖先验低/未知、关键事实只到 partial、未计量、未完成 survived 反证）才可在 summary 明写首选/备选/置信度低/缺口并传 `acknowledgeWeak=true` 低置信封案。该机制来自真实错案复盘（把秘鲁普卡尔帕判成巴拉圭、把巴西朗多尼亚判成圣保罗/里约、把波兰北部误判成捷克，以及雾中铁路、夜间车队、湖区酒店、贵州河谷四题的逐题复盘）：泛语言词只证语言、不证国家；可读词形与模糊图案要分开；稀疏覆盖要降先验；强检索必须读原文；不能自造“某国没有”的反证；不能把语义先验当几何验证，不能把写进观察的反证搁置。见下方「证据硬度审计」。
4. **配额与时间预算闸门**：按「每日图片任务 + 每图每服务 1/10 当日免费额度」预占外部查询次数；另有单图/每日墙钟时间预算，到点提醒，开启闸门时拒绝新的 acquire；服务也可单独停用。额度超额必须停下经用户明确同意。
5. **`/tuxun` 内置速查指令**：交互式 DSH/触手界面的斜杠命令菜单里直接查本地知识库、读某篇原文、看目录或状态；不经过模型、不花 token。完整街景分析仍走「图寻模式」。
6. **左侧栏「图寻设置」快捷面板**：全局左侧栏直接点开，不必进插件页找配置；可调每日图片数、单图/每日时间预算、提醒阈值、到点闸门、各服务启停与每日上限、每图比例、时区和备注；刷新查看今日用量、当前图片配额与时间预算，保存即原子写回本地策略文件。主按钮使用 DSH 官方主题前景/填充 token，暗色主题不再白底白字。
7. **真实外部地理数据工具（0.6.0 新增，0.9.0 增强）**：模型可直接调用 `tuxun_geocode`（地名↔坐标/行政区）、`tuxun_roads`（Overpass 路网；0.9.0 起同时返回每条路最近路段的轴线走向 0–359°/正北顺时针及最近点距离，用于与截图路口几何匹配）、`tuxun_terrain`（高程网格/坡度；可从矩阵自算山脊仰角轮廓）、`tuxun_satellite`（卫星影像裁片存本地图路径）、`tuxun_streetview`（KartaView 众包街景照片）；工具内部联网前自动登记配额，卫星/街景下载后用图像读取工具看图。不填 Key 即可用；另新增 **`tuxun_reverse_image`（0.10.0）**：对本地裁剪图做百度识图反查，返回识别出的实体/主题、相同或近同图源标题+链接、相似图片所在页面；自动预占 `reverse_image` 配额。它用本机无头 Chrome/Edge 现场生成百度 ACS 令牌后直接上传图片，不通过浏览器上传；Mapillary（需 token）仍未接入。图搜结果只是线索（可能被搬运、广告或错配），必须先写清假设再用于查证。
   - **0.16.0 自动裁切放大与主动几何**：新增本地工具 `tuxun_image_view`（`region=auto` 自动给四角重叠裁片+中心放大；可指定区域/比例重裁、enhance 只用于辨字）。`tuxun_satellite`、`tuxun_streetview` 保存原图后自动生成同款裁片并在返回中列出路径；用本机 Python+Pillow，不上传不联网，处理失败只显示「自动裁切放大不可用」不影响原图。路网工具可传 `observedAxes` 自动比较无向路轴匹配分；地形工具自动输出八方位最大仰角/最高采样点，并可传 `eyeHeightM`。提示词要求把这种正向预测提前写出来，并与反方预测/实测结果核对。
   - **0.9.0 工具实战方法**：系统提示词和工具说明写清四类数据的用法与判定标准——路网把截图路口走向/岔路拓扑与工具返回轴线比较；卫星用于核对城镇形态、桥/河、建筑与院落布局（必须先读图）；地形用于把高程矩阵按相对中心方位与距离换算为仰角轮廓；街景只在前几步把候选缩到具体路口/街段后作最终确认。强调先写可证伪预测、再查询、写回账本；禁止拿几个候选城镇各跑一遍后把“有路/有山/查询成功”当成定位证据。
8. **简版参数面板、每题工具调用上限与自定义补充提示词（0.19.0）**：左侧栏「图寻设置」默认只显示常用模式（快速 / 标准 / 深挖 / 长考）、每题时长上限、每题工具调用上限（默认 40 次，1–500）与自定义补充提示词（≤4000 字）；其他配额、服务开关和 Key 收进「高级设置」。时间到点且闸门开启时会暂停新工具；工具次数默认不限，只有用户显式填正整数才启用该可选上限，且不把到限当成“证据已够”；自定义补充提示词经 `systemPrompt` 动态段附在末尾，修改保存后下一条模型请求即生效。详见下方「可调参数与每题限制」。
9. **服务 Key 自动通道（0.8.0 更新）**：左侧「图寻设置」里可填写百度全景 AK、KartaView Access Token、TomTom API Key、OpenTopography API Key，每个输入框下方都有官方获取链接。不填任何 Key 时照旧自动走免 Key 通道。填了 Key 就直接优先用 Key 主源（百度全景限中国大陆坐标优先，KartaView Token 全球优先，TomTom 卫星优先，OpenTopography COP30 30 米地形优先，地形主源半径限 ≤10 km）；Key 通道本地配额闸门未放行或请求失败时，自动回退对应免 Key 通道并在结果中说明。Key 只存本机 `data/provider-keys.json`（已忽略 Git，权限 0600，GET 不回传明文），也支持环境变量 `DSH_TUXUN_BAIDU_AK`、`DSH_TUXUN_KARTAVIEW_TOKEN`、`DSH_TUXUN_TOMTOM_KEY`、`DSH_TUXUN_OPEN_TOPO_KEY`（环境变量优先）。**路网 Key 主源仍未接入**；`tuxun_roads` 目前只有 Overpass 免 Key 通道。**Esri World Imagery 已接入**（`tuxun_satellite` 免 Key 备选）；**OpenTopography 已接入 Key 主源**；**Copernicus GLO-30 Public（AWS S3 COG）尚未接入**，当前只通过 OpenTopography 的 COP30 或 Open-Meteo 间接使用 Copernicus DEM 数据。
10. **0.19.1 客户端同步修复**：`sidebarRightTabs.register` 的 `guide` 必须是带 `id` 的条目数组；0.18–0.19.0 把单个对象传进去，触发了 `entries.map is not a function`，导致整个浏览器端模块回滚，左侧「图寻设置」和右侧「图寻地点图」入口一起消失。现已改为 `guide: [{ id: 'dsh-tuxun-knowledge.map', ... }]`，并加入离线回归断言；Host 数据与启用状态不受影响。

> 目录：`streetview-geolocation-dsh-plugin`（街景地理定位 DSH 插件版）  
> 姊妹项目：`../streetview-geolocation-model`（街景地理定位 Model 版）

## Geo-sleuth 式推理与地标反查（0.17.0）

- **提示词升级为“排除与排序”**：新增 5 条高手总纲（先大层级后细节、观察与推断分开、必须保留最强竞争假设并预注册轨迹/角度/位置等可证伪预测、按信息增益分配行动）；原 10 条规则扩为 11 条，新增规则 9 子代理并行（仅当预设确有 `subagent` 工具，主代理仍负责核验入账）。图片分析步骤显式要求裁切和 `enhance` 辨字后再入库；几何分析要求先量像素/角度并对照卫星图记录 `spanM`。
- **`tuxun_measure` 本地几何计算器**：不联网不扣配额；支持 `distance`（物宽/视场反推距离）、`size`（距离×视角反推尺寸）、`angle`（像素/焦距换算视角）、`shadow`（影长比→太阳高度角）、`bearing`（航向＋相对偏角→绝对方位）。用于车牌/标志/电线杆间距、影长判定南北半球和太阳高度等相对可靠的线索；没有测量依据时它会明确报无法执行。
- **`tuxun_landmarks` 地标候选核对**：只读检索 Wikimedia Wikipedia（默认英文；可换语言）或 Wikimedia Commons 的周边条目/文件，返回标题、距离、摘要、坐标、缩略图和来源链接；自动预占 `other` 配额 1 次，参数错误不预占，失败也不退额度。它是“找候选”的旁证，不能直接当作画面中地标已匹配；仍需与画面可读特征二次核对，证据入账。
- **提示词中的使用边界**：先算几何和尺度再选工具；地标输出只用于提出下一步核查，不因名称相似就挂硬证据。`subagent` 仅在当前会话工具清单确实出现时可用，否则按单代理流程继续。

## 可调参数与每题限制（0.19.0）

- **左侧栏简版面板**：重启 DSH 后打开「图寻设置」，默认只展示四块：**常用模式**（快速 5 分钟 / 15 次 / 每日 120 分钟；标准 15 / 40 / 180；深挖 30 / 90 / 360；长考 60 / 180 / 720）、**每题时长上限**（1–240 分钟）、**每题工具调用上限**（1–500，默认 40 次）与**自定义补充提示词**（最多 4000 字）。填充模式会同步设置单图/每日时间、工具次数、提醒阈值 80% 与到点闸门开启；点「保存并立即生效」才写入。模式的「每题次数」指整张图完成定位的全部模型工具调用，不是每题按天；每张图仍是每天 10 张图片任务中的一题。不改每日图片数、每服务每日上限、每图比例、服务开关或 Key。
- **工具层硬拦截**：插件在「图寻模式」实例上注册 `tools/pre-execute`。开案后，除 `tuxun_ledger`（证据账本/封案）与 `tuxun_quota`（配额查看）外，任何工具真正执行前都计数一次；达到每题工具调用上限，或 `enforceTimeBudget: true` 下当前图片/今日墙钟时间到点，就返回 `deny` 并附收束提示，不进入工具执行。尚未开案时放行且不计次；账本与配额查看始终豁免，便于到限后整理与封案。每次 `tuxun_quota status` 的时间预算会显示 `toolCallsUsed / toolCallLimit / toolCallsRemaining`。这是工具调用层限制，不中断已经开始的工具请求；一次 `web_search` 记 1 次，与搜索服务内部额度次数分开。
- **自定义补充提示词动态生效**：保存后可读取策略的 `customPrompt`（自动去除首尾空白）；系统提示组装时插件读取并附上独立动态段 `tuxun:user-supplement`（`order: 10300`、`interpolate: false`），放在末尾。清空并保存后该段返回空；已开始生成的回复不会改写，通常从下一条模型请求起生效。补充要求受现有预算/取证规则约束，不能绕过配额、证据账本与真实性要求；提示词中不会写死用户自己的内容。
- **高级设置入口**：简版面板底部「高级设置与用量」打开完整 `ConfigPage`（可返回），保留每日图片上限、时区、每图比例、提醒阈值、到点闸门、每服务每日上限/启停、备注与四个服务 Key。普通版表单的保存请求会携带现有完整策略字段；策略文件仍是 `data/quota-policy.json`（新字段 `toolCallLimit`、`customPrompt`）。

## 自动裁切放大与主动几何（0.16.0）

- **先取图，自动裁**：取图工具把原图写入 `dsh-tuxun-artifacts`（可用 `DSH_TUXUN_ARTIFACT_DIR` 覆盖），随后调用本机 `scripts/image_views.py` 生成 5 个细节块：左上/右上/左下/右下（各覆盖 55% 边长，中心区重叠）+ 中心（50%），按 `target=1024` 等比放大，返回绝对路径；对用户手发截图则用 `tuxun_image_view`。
- **要能把它读出来**：需要 Python 3 + Pillow，默认依次尝试 `DSH_TUXUN_PYTHON`、`python`、`python3`、`py`；`DSH_TUXUN_DISABLE_AUTO_VIEWS=1` 可关闭自动处理。裁片不会创造细节，模型必须先用可用 `read_image` 真正看完原图和裁片再下结论。
- **主动几何，不是看见就信**：`tuxun_roads observedAxes="35,105"` 可与附近路轴自动对齐，输出每条观测轴线匹配/未匹配、最近轴偏差、平均偏差与轴对齐分；分数只反映轴对齐，不含左右/岔口夹角/单行/铺装/距离。`tuxun_terrain` 除高程矩阵外，自动算八个方位的最大仰角及其方位/距离/相对高度，以及最高采样点列表；可给 `eyeHeightM` 表示相机或视点高出中心地面的米数。峰位/山肩顺序、路轴等与截图相反时应降低候选权重或淘汰，不能只看分数定案。

## 图寻地点图（0.15.0）

- **左侧栏**：只保留 **「图寻设置」**（不再单列「图寻地图」入口）；点开后在主区域调参数。**右侧栏**默认引导页里仍有 **「图寻地点图」** Tab，可把当前案件带坐标候选直接显示在地图上；地图每 3 秒只读刷新，模型更新候选后标记自动移动/新增。
- 地图由 `client.js` 自绘，不依赖外部地图库：Esri World Street Map / World Imagery 免 Key 栅格瓦片，支持拖拽平移、滚轮/捏合平滑连续缩放（以鼠标位置为锚点）、按钮平滑缩放、街道/卫星切换、点击候选看坐标/状态/把握度/正反票数和备注、重新适配全部候选。
- **让标记出现的唯一方式是把坐标写进账本**：`tuxun_geocode`、路网或实测确实给出坐标后，模型在 `tuxun_ledger` 的 `add_hypothesis` 传 `lat`、`lon`、可选 `confidence`（0–100 自评）；已有候选改用 `update_hypothesis`。工具与模型提示词已同步此约定；禁止为地图好看编坐标；没有坐标的候选仍列在图例中并标「未定位」。
- Host 新增只读 `GET /plugins/dsh-tuxun-knowledge/map`（沿用 DSH 鉴权，不返回 Key，不接受写入）；`GET config` 语义不变。离线自检 `node scripts/map-selftest.mjs` 覆盖坐标校验、越界拒绝、补坐标更新、接口投影和 200 路由；0.19.0 起客户端不再注册左侧「图寻地图」入口或主区域地图页，只保留右侧栏 `tuxun-map` 类型标签页，左侧只保留「图寻设置」。浏览器真实渲染仍需重启后验收。
## 当前状态

- 已安装到本机 `desktop` Profile（本地 link），bundle `dsh-tuxun-knowledge`，预设行 `preset-tuxun` 为 active。**改完源码/预设后完全重启 DSH 桌面端，新建会话并选「图寻模式」让 0.9.x 的实战方法提示与路网走向输出生效；旧进程不会热加载。设置页若提示“当前 DSH 主进程还没有加载带 Key 的设置接口”，就是旧进程未退出。**
- 插件只声明预设，不向其他模式全局注入工具；工具只在「图寻模式」的 Agent 组合里出现。参数面板是独立的根级 UI 行 `tool-tuxun-ui`（`config.uiOnly: true`），只注册同源配置路由，不注册工具或命令；预设内的同名插件行才注册工具和 `/tuxun`。
- 离线自检已覆盖：完整目录、可读/不可读文档、5 种检索模式的命中/质量/降级提示、读取、目录浏览、12 个工具与 `/tuxun` 命令的注册和调用、证据账本（0.14.0 含 kind 必选、fact 须有 observation 和 legibility、document 须有 source、仅推断支撑时 close 被拒并保留计时、snippet 摘要触发封案闸门、改 document 后放行、partial 不能排他/单独锁案、guess 不能当事实挂票、升级为 clear 后放行；`add_measurement` 缺字段报错、登记与展示；`add_counter_check` 非法 result 报错、survived 展示；缺计量/缺 survived 会提醒并阻止高置信封案；refuted 仍 supported 被结构性闸门拒绝；覆盖先验/分类计数显示）、配额闸门和落盘文件；参数校验/原子保存/配置 GET、POST、拒绝非法值与 405 的临时路由自检；时间预算提醒、单图/每日到点拒绝、关闭闸门仅提醒、服务停用拒绝和 `finish_image` 收尾；以及用 mock fetch 验证五个数据工具的 URL/参数、解析、卫星/街景本地存图、自动预占配额、非法参数不扣配额、停用服务不预留；反图搜用 mock 上传/结果页/相似接口验证解析、本地存图前校验、自动预占及配额未放行时不取令牌。`client.js` 另用 `node --check` 校验语法，未在测试中渲染 React。
- 尚未在当前已运行的桌面端做侧栏点击、保存后下一轮生效或新按钮配色的端到端验收（需要重启 DSH 并刷新客户端，见「已知边界」）。

## 怎么用

1. 在 DSH 新建会话时打开模式/预设选择，选 **图寻模式**。
2. 直接贴街景截图或描述看到的内容，例如：  
   「这是我在图寻里遇到的一张图，先判断国家，再给依据。」
3. 模型默认按「图寻模式」的**五步标准工作流**做完整张图，用户只要其中一步时除外：
   1. **分析图片**：先放大、分区观察，逐项列文字、路牌/路桩、车牌、道路标线、护栏、杆线、建筑、植被、土壤、太阳/阴影、车辆、人物、街景车与相机代际等线索，逐条判断有用/待定/无用，形成半球→大洲→国家→地区的初步假设。
   2. **引擎搜索**：把最可核验的文字、语言、区号、道路编号、品牌、地标转成多语言关键词，先 `web_search`，需要时 `web_fetch` 打开原始页面核对；还可对裁剪后的本地图调用 `tuxun_reverse_image` 做百度识图反查，它自动预占 `reverse_image` 配额。图搜返回的实体、相同/近同图源标题和相似图来源域名都是待核实的线索，可能来自搬运、旅游广告或旧图；必须再用文字搜索或地图工具核对，不能直接当定位事实。`web_search`/`web_fetch` 仍先手动 `tuxun_quota acquire service=web_search`。
   3. **调用知识库**：带着候选调用 `tuxun_kb_search`（支持描述性别名，如「棱状电线杆」）；强/中命中必须 `tuxun_kb_read` 读原文，弱/无命中最多换一次短词或 `tuxun_kb_catalog` 查目录，仍无则回到第 2 步补搜。
   4. **查询数据**：只在有具体缺口时调用五个真实数据工具；它们联网前会自动预占 1 次对应服务配额，不要再手动 `tuxun_quota acquire` 这五类，每张图每服务默认最多用当日额度的 1/10，额度不足必须停下取得用户明确同意再 `approve`。已有候选城镇→`tuxun_geocode`；路网/编号→`tuxun_roads`（用返回的最近路段轴线走向、岔口/路面/桥等匹配截图）；地形坡度/山脊轮廓→`tuxun_terrain`；道路走向/建筑/水体→`tuxun_satellite` 并立刻读本地图；街景细节→`tuxun_streetview` 并读本地图，仅作候选缩到街段后的最终确认。结果不足、无照片、失败要如实说明，不能编造查询结果；每次结果写进证据账本。提示词另设「外部数据工具实战方法」：先量化截图中的方位/山形/路口布局，再写“若是此处会看到什么”，查询后回填支持/反对/无信息；禁止无依据挑城镇各跑一遍或用“有路/有山/查询成功”冒充定位进展。
   5. **确定位置**：用 `tuxun_ledger` 把候选、支持/反对证据和待查项落盘并做反证检查，再给结论；至少尽量落到一级行政区/地级市，证据够时给坐标或 100 米内范围，把握很高才到 10 米级；不足时给首选、备选、置信度与下一步，最后 `close`。
   整张图开始时用 `tuxun_ledger open` 开案（同时占用当天一个图片名额），各步证据随时入库。

**提示**：只在新建会话时选择模式；已有会话的预设组合在开始后不可切换。若列表或新工具暂时没显示，刷新客户端或重启 DSH 桌面端。

### 从左侧栏直接调参数

重启 DSH 后，全局左侧栏会出现 **「图寻设置」**（带指南针图标），任何模式下都能看到；点击后面板在主区域打开，页面会从 `GET /plugins/dsh-tuxun-knowledge/config` 读取当前策略和今日状态：

- 简版可改：常用模式、单图时间预算（默认 15 分钟，1–240）、每题工具调用上限（默认 40 次，1–500）和自定义补充提示词。要改每日图片任务上限、时区（IANA，如 `Asia/Shanghai`）、每图每服务额度比例（界面填百分比，如 `10` 表示 10%）、每日累计时间预算（默认 180 分钟，1–1440）、提醒阈值（默认 80%，50–100）、到点后是否暂停新的外部查询（默认开启）、各服务是否启用与每日上限（如 `satellite`、`streetview`、`web_search`）、备注和 Key，点底部「高级设置与用量」进入完整页；两页共用同一份草稿保存请求，保存后原子写回。
- 「保存并立即生效」会把表单校验为数字后 `POST` 到同一路由；Host 端再次校验并原子替换 `data/quota-policy.json`，非法值返回 400 且不覆盖旧文件。保存只改本地预算策略，不改任何服务商的真实额度。
- 页面同时显示：今日图片任务及上限、当前图片标题/编号、各服务今日已用/上限、每图上限和当前图片的额外批准量、今日累计/本图已用时间，以及停用标记。「刷新」重新取状态，「恢复为已保存值」放弃未保存编辑。
- 时间按**墙钟**从开案到封案累计（暂停聊天也算）；离开当前图请 `tuxun_ledger close`（或 `tuxun_quota finish_image`），否则计时继续。到点并开启闸门时，`tuxun_quota acquire` 返回 `per_image_time_exhausted` / `daily_time_exhausted` 并拒绝，不扣额度；关闭闸门则只在工具结果中提醒收束。时间预算不会中断已发出的请求或模型生成。
- 面板由 `client.js` 通过 DSH 的 `sidebar.panellist` 与 `main` 槽位注册，`config-route.js` 由 Host 通过 `webServer.register` 注册同源路由，鉴权沿用 DSH 会话。如果重启后仍看不到入口，先刷新客户端，再检查插件管理里 `dsh-tuxun-knowledge` 是否为 0.19.0、enabled，并确认已完全退出再启动 DSH（包括托盘进程）。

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
| `tuxun_kb_search` | 检索 253 篇可读正文；返回标题、slug、路径、链接、摘录、模糊扩展、检索强度（强/中/弱/无）和弱命中/无命中时的 Bing/百度外搜建议 | `query` 必填；`mode`：`smart` 默认 / `all` 每词命中 / `phrase` 整句 / `regex` 正则 / `title` 标题目录；`limit` 1–10，默认 5 |
| `tuxun_kb_read` | 读文章；可用 slug、唯一标题片段或语雀链接；长文分段读；不可读文档会说明原因 | `ref` 必填；`offset` 已读字数，默认 0；`limit` 200–20000，默认 8000 |
| `tuxun_kb_catalog` | 不带 `query` 看顶级目录；带 `query` 按标题/路径找条目；共 262 篇 DOC（另 43 目录分组、6 外链） | `query` 可选；`limit` 1–200，默认 60 |
| `tuxun_ledger` | 证据账本：`open` / `add_hypothesis` / `add_evidence` / `update_evidence` / `update_hypothesis` / `add_next_check` / `add_measurement` / `add_counter_check` / `status` / `export` / `close`；`status` 显示证据硬度、计量与反证审计及封案闸门 | `action` 必填；`add_evidence` 必须带 `kind`（fact/document/inference/snippet/impression/absence）及可靠度/尺度/适用条件；`add_measurement` 需 `name/reference/measured/conclusion`；`add_counter_check` 需 `hypothesis/prediction/test/result`；`add_verification` 需 `hypothesis/dataKind(roads/satellite/terrain/streetview)/prediction/observed/result(supports/contradicts/inconclusive)`，记录最终地物核验；`coverage` 标候选覆盖先验；`close` 可用 `acknowledgeWeak=true` 确认低置信封案 |
| `tuxun_quota` | 配额与时间闸门：`status` 看额度/时间；`start_image` 新图片任务（结束上一张计时）；`acquire` 预占（服务停用或开启闸门时时间到点会拒）；`approve` 登记用户同意后的超额；`finish_image` 提前结束计时 | `action` 必填；`service`、`units`、`purpose`/`note` |
| `tuxun_geocode` | 地名↔坐标/行政区；内部自动扣 1 次 `geocode` 配额 | `action`: `search` 用 `query`/`count`/`language`；`reverse` 用 `latitude`/`longitude` |
| `tuxun_roads` | Overpass 查询坐标周围 OSM 道路；输出路名、ref、等级、路面、限速、单行、桥隧、最近路段轴向与最近点相对中心方位；`observedAxes` 自动算轴对齐匹配分；自动扣 `road` 配额 | `latitude`、`longitude` 必填；`radiusM` 20–2000 默认 300；`limit` 5–100 默认 35；`observedAxes` 如 `35,105`；`toleranceDeg` 2–45 默认 12 |
| `tuxun_terrain` | 有 OpenTopography Key 且半径 ≤10000m 时优先 COP30（30m）Key 主源，失败回退 Open-Meteo 90m；输出高程矩阵、高差、极值位置、坡度坡向，并自动算八方位最大仰角/最高采样点；自动扣 `terrain_key` 或 `terrain` 配额 | `latitude`、`longitude` 必填；`radiusM` 100–50000 默认 800；`steps` 1–7 默认 3；`eyeHeightM` 0–500 默认 0 |
| `tuxun_satellite` | 有 TomTom Key 时优先 Orbis Satellite 单瓦片，额度未放行或失败自动回退 Esri World Imagery；存原图并自动生成 5 张细节裁片路径；自动扣 `satellite_key` 或 `satellite` 配额；之后必须读图 | `latitude`、`longitude` 必填；`spanM` 100–5000 默认 700；`size` 256–2048 默认 1024 |
| `tuxun_streetview` | 中国区坐标且配百度 Key 时优先百度全景；否则 KartaView Key 主源→KartaView 公开接口免 Key 保底；存原图并自动生成 5 张细节裁片路径；自动扣对应配额；之后必须读图 | `latitude`、`longitude` 必填；`zoomLevel` 12–18 默认 16；`limit` 1–8 默认 5；`download` 默认 true；`pick` 可选 0 起下标 |
| `tuxun_image_view` | 本地裁切放大用户截图/已有图，不上传、不联网、不扣外部配额；auto 生成 5 张细节块，可选区重裁、enhance 辨字；需要本机 Python+Pillow，失败只给警告 | `path` 必填；`region` auto/center/topleft/topright/bottomleft/bottomright/custom；`target` 256–2048 默认 1024；`enhance`；custom 加 `x0,y0,x1,y1` |
| `tuxun_measure` | 本地几何/影子/方位换算，不联网不扣配额：物宽+视角求距离、距离+视角求尺寸、像素求视角、影长求太阳高度角、航向求方位；新增地平线测距与误差区间 | `mode`：distance/size/angle/shadow/bearing/horizon/uncertainty；常规参数同上；`horizon` 给 `cameraHeightM/horizonRowPx/targetBaseRowPx/focalPx`；`uncertainty` 给 `estimate/plusMinusPct` |
| `tuxun_enum` | 本地枚举与候选地理分散，不联网不扣配额；`plan` 算网格规模/朝向评估量/批次；`points` 列待评估点；`cluster` 把同地重复候选合并为一个簇，防止凑数 | `action` 必填；`plan/points` 给 `minLat/maxLat/minLon/maxLon/spacingKm/headingStepDeg/maxBatch`；`cluster` 给 `candidates[{lat,lon,score,label}]/radiusKm/topK` |
| `tuxun_landmarks` | Wikipedia/Commons 周边条目与图片检索，返回标题、距离、坐标、摘要及许可；自动扣 `other` 配额；属于候选旁证而非已匹配地标 | `latitude`、`longitude` 必填；`source`：wikipedia 默认 / commons；`lang` 默认 en；`radiusM` 100–10000 默认 3000；`limit` 1–20 默认 8 |
| `tuxun_reverse_image` | 百度识图反向图片搜索：上传本地裁剪图，返回识别实体、相同/近同图源标题+链接、相似图片所在页面；自动扣 `reverse_image` 配额；仅作线索 | `imagePath` 必填（本地 JPG/PNG/WebP/GIF/BMP，≤5 MB）；`maxResults` 1–15 默认 8 |

查询建议短而具体：`马来西亚 车牌`、`日本 电线杆`、`Gen 4`、`路桩`。也支持自然描述，如 `棱状电线杆`（会扩展为凹槽/条纹/棱柱/螺纹等同义说法再检索）。  
例如 `tuxun_kb_search(query="Gen ?[1-4]", mode="regex")`、`tuxun_kb_search(query="日本 电线杆", mode="all")`、`tuxun_kb_search(query="电线杆", mode="phrase")`。只命中零散二元组等低权重碎片会判「弱」，不会因为命中篇数多就冒充强；弱/无命中的输出自带 `site:yuque.com/chaofun/tuxun`、Bing、百度搜索词/链接，并提醒先 `tuxun_quota acquire service=web_search`。`tuxun_kb_search` 本身不联网，不会自动调用搜索工具；由 Agent 看完强度后决定去用现有 `web_search` / `web_fetch`。

例如 `tuxun_kb_read(ref="japan", offset=0, limit=2000)`；读到 `end=2000` 后，下次传 `offset=2000`。

## 配额闸门

配置文件：`data/quota-policy.json`，默认：

- 每天最多 **10 张图片任务**（时区 Asia/Shanghai）。
- 每个外部服务本地默认预算 **500 次/日**，每张图最多用当日额度的 **10% → 50 次**。
- **时间预算**：单图默认 **15 分钟**、每日累计默认 **180 分钟**（`Asia/Shanghai` 日界），从开案到封案的墙钟时间；默认到 80% 在工具结果中提醒，到点且 `enforceTimeBudget: true` 时拒绝新的 acquire（不扣额度）。关闭 `enforceTimeBudget` 只提醒；可在面板调分钟数/阈值。
- **每题工具调用上限**：默认 **40 次**（`toolCallLimit`，1–500）。开案后除 `tuxun_ledger` 与 `tuxun_quota` 外，每个真正发起的工具调用计 1 次；达到上限或（开启闸门时）时间预算到点，`tools/pre-execute` 在工具执行前直接拒绝。账本与配额查看不计次且不被拦，到限后应据此收束、封案。可用简版面板的模式或「每题工具调用上限」调整。
- **服务开关**：每个服务有 `enabled`（默认 true）；停用后 `acquire` 返回 `service_disabled`，不扣额度也不占图片任务。空白未填过的面板字段会保留默认值/校验报错，不会静默变成 0。
- 服务名：`geocode`（地名/坐标互查）、`satellite`（卫星/航拍）、`streetview`（街景/全景）、`road`（路网/矢量瓦片）、`terrain`（高程/地形）、`reverse_image`（以图搜图）、`web_search`（联网搜索/抓取）、`other`。五个数据工具和 `tuxun_reverse_image` 调用时自动 acquire 对应服务 1 次；内置 `web_search`/`web_fetch` 仍由模型手动 acquire `web_search`。
- 实际免费 Key 的额度与默认 500 不同时：注册后把对应服务的 `dailyLimit` 改成真实每日免费额度，重启插件。单图上限自动按 `floor(dailyLimit × perImageFraction)` 计算。

流程：

1. 新图开案 → `tuxun_ledger action="open"` 自动登记图片任务（也占每日图数）。
2. 实际发外部请求前 → `tuxun_quota action="acquire", service, units, purpose`。
3. 只有「配额允许」才发请求；一次 acquire 对应一次实际请求，失败不退额度，重试会再次 acquire；相同参数应先查缓存。
4. 被拒 `approval_required`（超单图上限）或 `daily_limit_exhausted`（超当日总额）→ 停下向用户说明并取得明确同意；只有用户同意后可 `approve`（`note` 记下用户同意的原话），再 acquire。模型不得自行 approve。
5. `status` 可随时看用量；每日 0 点（Asia/Shanghai）自动重置。

**这是本地、工具层的协作式闸门**：每题工具调用次数与时间到点由 `tools/pre-execute` 在工具执行层拒绝新调用；但单次服务额度的预占仍需模型先调 `tuxun_quota acquire`（内置 `web_search`/`web_fetch` 仍靠工作流手动登记，不经过 `acquire` 就不会被服务预算拦），模型自己写脚本发 HTTP 也无法被拦截；`approve` 也只是本地记录。它不是 API 服务端配额、计费或防篡改审计。提示词已明确要求先 acquire；自检验证闸门逻辑、钩子与文件落盘，不把它当系统级强制计费。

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

- **persona**：内嵌在 `cordis.patch.yml` 的中文图寻分析提示词，`complete: true`，不拼默认的通用/编程提示词；含知识库检索、模糊描述、证据账本、配额闸门规则。
- **persona 搜索决策树（0.3.0 新增）**：按检索强度行动；知识库弱/无命中或需最新事实时，直接使用现有 `web_search` / `web_fetch`（Bing、百度、站内 `site:`）外搜，不另造搜索工具、不反复刷本地库。
- **tool-fs / tool-pwsh / tool-bash / tool-fs-search / tool-jobs（0.19.0）**：图寻模式恢复默认完整代码工具链——文件读写编辑、终端、文件搜索、后台任务；只把地理定位和证据规则作为任务重点，不禁止或削弱编程与脚本能力。
- **tool-web**：联网搜索与网页抓取。
- **tool-tuxun-knowledge**：本插件 11 个工具（知识库 3 + 账本 + 配额 + 地名/路网/地形/卫星/街景 5 + 反图搜）；工具结果附带当前图片的时间预算提醒（`tuxun_ledger export` 除外），证据账本封案会结束当前图计时。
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

预期 `ok: true`，当前基线：`docs: 262`、`readable: 253`、`unavailable: 9`、十四个工具（新增 `tuxun_measure`、`tuxun_landmarks`，含 `tuxun_reverse_image`）、`commands: ["tuxun"]`、`searchChecks {modes:["smart","all","phrase","regex","title"], fuzzyQuality:"strong", weakFallback:true}`、`quotaChecks {perImageBase:50, approvedExtra:1, dailyUsed:51, dailyLimit:500, imageLimit:10}`、`ledgerChecks {hypotheses:4, evidence:2}`、`geoChecks {tools:五件套, autoReserved:[geocode,geocode,road,terrain,satellite,streetview], satelliteSaved:true, streetSaved:true}`、`panelChecks {saved:12, routeGet:200, routePost:200, routeRefused:400}`、`timeChecks {defaultPerImageMinutes:15, defaultDailyMinutes:180, warnPercent:80, perImageGateSeconds:60, dailyGateSeconds:60, usageAfterDenied:1, usageAfterRelax:2, serviceDisabledRefused:true, finishClearsActive:true}`。`insight-selftest.mjs` 基线 `ok:true`、`measure:["distance","size","shadow","bearing","angle"]`、`landmarkSources:["wikipedia","commons"]`、`acquireLog:["other","other"]`。自检还会用 mock 验证反图搜上传/结果页/相似接口、自动预占、参数无效不联网不预占、服务停用不取令牌。自检使用独立临时状态目录和临时策略文件并在结束后删除；真正运行仍读写 `data/`。
真实联网冒烟（不占用户额度，用临时状态目录；地理数据冒烟会真实访问五个免 Key 数据源并删除临时图片）：

```bash
node scripts/geodata-smoke.mjs
```

2026-12-19 实测六项全部 `ok: true`（地名搜索、反查、地形、路网约 11 秒、卫星、KartaView 街景），配额临时账本显示一次图片任务内 `geocode:2, road:1, terrain:1, satellite:1, streetview:1`，证明自动预占实际生效。网络服务可能变动，失败时按工具提示如实说明，不要编造。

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
src/quota.js        配额与墙钟时间预算闸门（本地文件），含策略读取、校验、原子保存、时间快照
src/storage.js      状态路径、原子写入、按文件串行
src/geodata.js      五个免 Key 外部地理数据工具（自动预占配额、下载图到临时目录、解析排版）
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
- 配额和时间预算约束经 `tuxun_quota acquire`、五个数据工具或 `tuxun_reverse_image` 内置 acquire 的调用；内置 `web_search`/`web_fetch` 仍靠提示词要求手动 acquire，不在传输层拦截（协作式，不是安全强制）。默认每日 500 次是本地预算假设，不是任何特定免费 API 的官方额度，也无公开服务 SLA；数据源限流、超时、失效或覆盖缺口要如实报告，失败不退额度以防重试烧额度。时间预算只在新 acquire 时检查，不会中止已发请求或模型生成；按墙钟计时，不按模型 token 或真实算力成本计费。
- 0.6.0 已接入五个免 Key 取数工具；0.10.0 已接百度识图反向图搜（依赖本机 Chrome/Edge 取令牌，不是官方开放 API，百度页面结构/风控可能变化）；0.13.0 新增事实可读性门槛（`clear` 才能锁定，`partial` 仅线索，`guess` 须改 `impression`）；0.14.0 新增计量锚点与反证检验审计（缺 survived/计量仅提醒，refuted 仍 supported 阻断）。Mapillary（需要免费 token）或付费商业 API 仍未接入。卫星/街景保存到系统临时目录（默认 `os.tmpdir()/dsh-tuxun-artifacts`，可用 `DSH_TUXUN_ARTIFACT_DIR` 覆盖）；是否长期保留和再分发请核对各数据源条款。工具层自动预占已离线/真实冒烟验证，但新版本需重启 DSH 后才进入运行中的会话。
- `total` 是候选篇数（命中查询任一词即计入），不是精确相关度；模糊别名只覆盖预置同义说法，没命中的长句可拆成短词。检索强度是按命中位置与词项权重算的启发式标签，不是模型置信度。
- `regex` 只做本地正则扫描（上限 160 字符、逐篇最多计数 50 次），复杂正则可能较慢；`phrase` 是规范化后的连续子串，不跨标点/换行。`all` 对无空格长句较严格，建议用空格分隔关键词。
- `/tuxun` 依赖界面组合了 `commands` 注册表；是否显示在手机/触手菜单由此决定。命令不能被模型调用（它是面向用户的斜杠命令），离线自检只验证了注册和 handler，未做真实 UI 点击验收。
- 参数面板与地图的离线测试只能证明路由校验、参数保存/生效、模板函数、槽位注册、投影公式、锚点数值不变性和源码结构；不证明真实浏览器渲染帧率或按钮主题对比度，也不能替代重启后的真实 UI 验收。Host 新路由返回 404 说明当前运行进程仍是旧版，不是参数文件错误。地图的真实滚轮手感、GPU transform 流畅度和 Esri 图片加载仍需重启并刷新客户端后实看；地图只显示账本中显式带坐标的候选，不自动从自然语言地点名猜坐标。
- 参数面板没有新增独立管理员权限：能打开该 DSH 会话并访问其同源 API 的人即可改配额策略；不要把 DSH 端口暴露给不可信网络。修改每日上限只影响本工具后续 `tuxun_quota` 的判断，不冻结已经发生的调用。
- 目录日期：2026-12-18；知识库/多模式检索/`/tuxun` 升级、账本与闸门实现：2026-12-19；侧栏参数面板与配置路由：2026-12-19；时间预算、服务开关与按钮主题修复（0.5.0）：2026-12-19；事实可读性门槛（0.13.0）：2026-12-19；计量锚点与反证检验（0.14.0）：2026-12-20。
