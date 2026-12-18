# geo-dinov2-lab · 纯检索地理定位探索

> 一个**不依赖任何现成地理定位模型**（StreetCLIP / GeoCLIP / GeoGuessr 专用模型全部不用）的独立探索项目。
> 只用**通用视觉骨干 + 自建数据库 + 自我进化闭环**，回答一个问题：

> **「只靠图像检索 + 一个能自我进化的数据库，地理定位能做到多强？天花板在哪？」**

主项目（StreetCLIP 主干，国家级 62.9%）见 `../../app/street-geolocator-streetclip`。

---

## 1. 目标

1. **不做「用现成地理模型」，做「自己攒」**：骨干只当冻结特征提取器，地理知识全部来自自建数据库
2. **测清纯检索路线天花板**：不靠模型先验、只靠"图找图"，到底能到多少
3. **建自我进化闭环**：`随机图 → 预测 → 对比标准答案 → 诊断 → 对症操作 → 回归守门 → 记住`
4. **诚实**：每一轮实验都记录**证伪**，不美化数字

---

## 2. 当前结论（定版 2026-10-17）

### 主线：ConvNeXt-L (DINOv3) 单模型

| 方案 | 准确率 | 内存 | 权重 | 编码 |
|---|---|---|---|---|
| DINOv2-L | 30.6% | 1.7GB | 1218MB | 1.46s |
| DINOv3 ConvNeXt-B | 31.8% | 0.7GB | 350MB | 0.25s |
| **DINOv3 ConvNeXt-L** | **35.3%** | **1.2GB** | **785MB** | **0.77s** |
| 三模型融合（已弃用） | 37.6% | 2.9GB | 2353MB | 2.92s |

（holdout = 85 张去污染独立测试集，559 张库，k=5）

**选型**：ConvNeXt-L 在准确率/内存/速度上全面优于 DINOv2-L；融合只多 2.3pp 却要 2.4 倍内存，不划算。

### 被证伪的路径（诚实台账）

| 尝试 | 实测 | 结论 |
|---|---|---|
| 扩数据 189→609 | **-5.9pp** | **稀释效应**：泛泛加图稀释精准匹配 |
| 训练检索头（探针/度量） | 27-31% | 闭集分类 < 开集检索 |
| αQE / k-reciprocal / 白化 / Per-country | -2 ~ -16pp | 全部无效或有害 |
| 多尺度 TTA | -3.5 ~ -4.7pp | 无效 |
| 库内剪枝 | -7pp | 删图有害 |
| GSV 分布加权 | 当前库上有害 | 旧库结论作废 |
| DINOv3 ViT 全系列 | 9-15% | 特征"太通用"，抹平国别差异 |
| GeoGuessr 专用分类模型 | 8.3% | 训练分布偏向欧日美，对均衡+荒野评测崩塌 |
| 自我进化闭环（同源图） | +12.94pp **假象** | 剔除污染后真实 +0.0pp |

### 三条重要洞察

1. **库规模饱和**：每国 8-15 张即饱和，再加无收益（每国1张10.6% → 8张27.1% → 15张31.8% → 30张30.6%）
2. **架构 > 版本**：同是 DINOv3，ConvNeXt 版 35.3%，ViT 版 10.6%
3. **通用 ≠ 判别**：模型越"通用"，越擅长"这是什么"，越不擅长"这是哪里"

---

## 3. 架构

```
随机图/真实图
   │
   ▼
ConvNeXt-L 编码（DINOv3 权重，冻结，GAP池化 1536维）
   │
   ▼
SQLite 数据库检索（余弦 kNN，k=5）
   │
   ▼
预测地点 → 对比标准答案
   │
   ├─ 对 → 跳过（避免无谓稀释）
   └─ 错 → 诊断根因
            ├─ MISS_COVERAGE  真值国无参考 → 入库补参考
            ├─ MISS_CONFUSION 邻国混淆     → 入库 + 加权
            └─ ...
                     │
                     ▼
             回归守门（holdout 掉分 → 自动回滚）
                     │
                     ▼
             记账（evolution 表，可追溯）
```

---

## 4. 代码结构

```
geo-dinov2-lab/
  lab/
    paths.py         路径配置
    dataset.py       种子/测试集构建 + md5去污染 + 幂等入库
    geo_points.py    124国城市坐标表（GSV覆盖）
    collect.py       KartaView 采集器（原图/去重/国家标签）
    osv5m.py         OSV-5M 接入（21万张带标签，land_cover场景字段）
    encode.py        特征编码/缓存层（委托 cnxl，增量缓存）
    cnxl.py          ConvNeXt-L (DINOv3) 编码器 —— 当前唯一骨干
    fusion.py        检索/预测入口（单模型 k=5）
    retrieval.py     底层 kNN 工具
    baseline.py      LOO + holdout 双评测 + k扫描
    train.py         检索头训练（线性探针/原型度量）—— 已证伪
    compare_189.py   189 vs 当前 同评测集对比
    database.py      SQLite（元数据+特征+进化账本，支持事务回滚）
    evolve_db.py     自我进化闭环（诊断→操作→回归守门）
  tests/             回归测试（无污染/标签完整/幂等/闭环）
  data/
    seed/            种子图库（559张/85国，GSV分布配额）
    test/holdout/    85张独立测试集（与种子md5零重复）
    evolution.db     进化数据库
    manifest.json    数据来源与规模
  docs/              实验记录（按时间）
```

---

## 5. 数据资产

| 资产 | 规模 | 说明 |
|---|---|---|
| 种子图库 | **559张 / 85国** | GSV分布配额，含land_cover场景多样 |
| 独立测试集 | 85张 / 46国 | md5去污染，覆盖率98.8% |
| OSV-5M 元数据 | 21万张 / 219国 | test.csv本地缓存，含country/land_cover/GPS |
| OSV-5M 图片 | 按需抽取 | zip用完即删，存储零增长 |
| GSV先验 | 89国占比 | data/cache/gsv_prior.json |
| 进化账本 | SQLite | 每轮预测/诊断/操作/前后分 |

---

## 6. 快速开始

```bash
# 依赖: torch(CPU), transformers, numpy, pillow (无需GPU)
pip install torch transformers numpy pillow

# 1. 构建数据集（从主项目复制+去污染）
python -m lab.dataset

# 2. 编码 + 跑基线（LOO + holdout + k扫描）
python -m lab.baseline

# 3. 初始化进化数据库（导入种子特征）
python -c "from lab import database; print(database.bootstrap_from_seed())"

# 4. 单张图预测
python -m lab.fusion                    # 全量评测
python -c "from lab import fusion; print(fusion.predict('某图.jpg'))"

# 5. 自我进化一步（带回归守门）
python -c "from lab import evolve_db; print(evolve_db.correct('某图.jpg','Japan',gate=True))"

# 6. 查看进化账本
python -c "from lab import evolve_db; print(evolve_db.history())"
```

**性能**（CPU）：模型加载 4.4s（一次性）；单图编码 **0.77s**；检索 <10ms。

---

## 7. 关键设计决策

- **开集检索 > 闭集分类**：kNN 能匹配未见过的图，分类头（85类竞争）小样本必输
- **架构 > 版本**：同是 DINOv3，ConvNeXt 版 35.3%，ViT 版仅 10.6%
- **GSV分布配额**：按真实世界街景覆盖密度配比（美/印/澳多给，冷门国保底）
- **回归守门**：任何入库操作后跑 holdout，掉分自动软删除回滚（防毒数据）
- **存储控制**：OSV-5M zip 用完即删；权重仅保留 ConvNeXt-L（749MB）
- **诚实台账**：每轮实验记录证伪路径，不美化

---

## 8. 待办 / 下一步

- [ ] **独立进化评测**：拆进化集/测评集，干净度量进化真实效果
- [ ] **接真实流量**：进化图≠测评图，天然无污染（接主项目/插件）
- [ ] **同类参考簇**：入库同国多张而非单张，治 MISS_CONFUSION
- [ ] **回喂主项目**：把 OSV 管线 + ConvNeXt-L 检索接进主项目
- [ ] **坐标回归**：从"选国家"改为"输出经纬度"（换评估口径）

---

## 9. 环境

- Python 3.13 / PyTorch 2.14 **CPU**（无 GPU）
- **ConvNeXt-L (DINOv3) 权重**（785MB，本地 `weights/convnext_l/`）
- 依赖：timm、safetensors、transformers、numpy、pillow
- 数据源：KartaView API（城市）、OSV-5M（全域，经 hf-mirror.com 直连）
- 许可：DINOv3 (DINOv3 License) / OSV-5M (CC-BY-SA-4.0) / KartaView (开放)

---

## 10. 许可与声明

本项目为**研究性探索**，验证"纯检索+自进化"路线。所有证伪结论与负结果均如实保留，
供后续研究参考。DINOv3 权重、OSV-5M 数据集、KartaView 图片版权归各自所有者。
