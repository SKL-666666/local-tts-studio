# 2026-10-17 定版：ConvNeXt-L 单模型主线

> 决策：**完全替换为 ConvNeXt-L (DINOv3) 单模型**，弃用 DINOv2 与三模型融合。

## 一、对比数据（实测）

| 方案 | 准确率 | 模型RSS | 峰值RSS | 权重 | 编码 | 端到端 |
|---|---|---|---|---|---|---|
| DINOv2-L | 30.6% | 1674MB | ~1.7GB | 1218MB | 1.46s | 1.47s |
| DINOv3 ConvNeXt-B | 31.8% | 731MB | ~0.7GB | 350MB | 0.25s | 0.26s |
| **DINOv3 ConvNeXt-L** | **35.3%** | **1172MB** | **~1.2GB** | **785MB** | **0.77s** | **0.78s** |
| 三模型融合 | 37.6% | 1598MB | 2884MB | 2353MB | 2.92s | 2.93s |

## 二、选型理由

**ConvNeXt-L 全面优于 DINOv2-L**：

| 指标 | ConvNeXt-L | DINOv2-L | 优势 |
|---|---|---|---|
| 准确率 | 35.3% | 30.6% | **+4.7pp** |
| 内存 | 1.2GB | 1.7GB | 省 30% |
| 权重 | 785MB | 1218MB | 省 36% |
| 编码速度 | 0.77s | 1.46s | 快 1.9 倍 |

**弃用融合**：只多 2.3pp，却要 2.4 倍内存、3.8 倍耗时。85 张样本上 2.3pp 接近噪声边界（标准误约 ±5pp）。
**中间态无价值**：ConvNeXt-B + ConvNeXt-L 双融合仅 34.1%，反而低于 ConvNeXt-L 单模型。

## 三、主线技术规格

```
输入图 (任意尺寸)
   │
   ▼ 中心裁剪 → 256×256，ImageNet 归一化
ConvNeXt-L (DINOv3 预训练权重, timm convnext_large)
   │
   ▼ GAP 池化 → 1536 维 → L2 归一化
kNN 检索 (库 559 张, k=5, 原始点积求和投票)
   │
   ▼
国家 Top-1
```

| 项 | 值 |
|---|---|
| 模型 | timm `convnext_large` + DINOv3 权重 |
| 权重来源 | `timm/convnext_large.dinov3_lvd1689m`（非 gated，hf-mirror 可下） |
| 特征维度 | 1536 |
| 输入尺寸 | 256×256 |
| 检索参数 | k=5 |
| 准确率 | 35.3%（85张 holdout） |
| 编码耗时 | 0.77s/图（CPU） |
| 内存 | ~1.2GB |
| 权重文件 | 785MB |

## 四、代码

- **`lab/cnxl.py`** —— ConvNeXt-L 编码器（唯一骨干）
- **`lab/encode.py`** —— 特征编码/缓存层（委托给 cnxl，接口不变）
- **`lab/fusion.py`** —— 检索与预测入口（已改为单模型，保留模块名以免破坏调用）
- **`lab/retrieval.py`** —— 底层 kNN 工具

```python
from lab import fusion
fusion.predict("某图.jpg")
# {'top1': 'Brazil', 'top3': [...], 'margin': 0.0429, 'n_db': 559}

fusion.evaluate()
# {'model': 'ConvNeXt-L (DINOv3)', 'acc': 0.3529, 'n': 85, 'k': 5, 'dim': 1536, 'db': 559}
```

## 五、已清理

| 删除项 | 原因 |
|---|---|
| `weights/dinov3{,s,splus}` | ViT 档全线失败（9-15%） |
| `weights/dinov3l` | CPU 265s/张，不可行 |
| `weights/convnext_b` | 单模型 31.8%，低于 ConvNeXt-L |
| `weights/geo_simon` | GeoGuessr 分类模型，训练分布错位（8.3%） |
| DINOv2 权重 | 已被 ConvNeXt-L 全面替代 |

存储：权重从 2.9GB 降到 **749MB**。

## 六、保留的探索结论

| 结论 | 证据 |
|---|---|
| 纯检索天花板 | 35.3%（ConvNeXt-L 单模型） |
| k=5 最优 | k=3: 32.9% / k=5: 35.3% / k=10: 34.1% |
| 库规模饱和 | 每国 8-15 张，再加无收益 |
| 检索算法优化 | αQE/白化/k-reciprocal/TTA/剪枝 全部无效 |
| DINOv3 ViT 失败原因 | 特征"太通用"，抹平国别差异（top1 相似度 0.38 vs DINOv2 0.29） |
| ConvNeXt 成功原因 | 局部感受野保留纹理/材质等国别线索 |
