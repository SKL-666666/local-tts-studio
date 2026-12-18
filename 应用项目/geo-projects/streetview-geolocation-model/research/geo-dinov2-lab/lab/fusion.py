"""主线检索器：ConvNeXt-L (DINOv3) 单模型 kNN。

2026-10-17 定版：完全替换为 ConvNeXt-L 单模型。

| 方案 | 准确率 | 内存 | 权重 | 编码 |
|---|---|---|---|---|
| DINOv2-L | 30.6% | 1.7GB | 1218MB | 1.46s |
| DINOv3 ConvNeXt-B | 31.8% | 0.7GB | 350MB | 0.25s |
| **DINOv3 ConvNeXt-L** | **35.3%** | **1.2GB** | **785MB** | **0.77s** |
| 三模型融合（已弃用） | 37.6% | 2.9GB | 2353MB | 2.92s |

选择理由：ConvNeXt-L 在准确率/内存/速度上全面优于 DINOv2-L；
三模型融合只多 2.3pp 却要 2.4 倍内存、3.8 倍耗时，不划算。

最优超参：k=5
"""
from __future__ import annotations

from collections import defaultdict

import numpy as np

from . import encode

DEFAULT_K = 5


def _norm(x):
    return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-8)


def votes(G: np.ndarray, L: list[str], q: np.ndarray, k: int = DEFAULT_K) -> dict[str, float]:
    """kNN 投票（原始点积求和）→ {国家: 得分}。"""
    sims = G @ q
    idx = np.argsort(-sims)[:k]
    v: dict[str, float] = defaultdict(float)
    for j in idx:
        v[L[int(j)]] += float(sims[int(j)])
    return dict(v)


def predict(img_path: str, k: int = DEFAULT_K) -> dict:
    """单图预测 → {top1, top3, margin}。"""
    seed = encode.load_features("seed")
    G = _norm(seed["feats"])
    q = _norm(encode.encode_image(img_path))
    v = votes(G, seed["labels"], q, k)
    top3 = sorted(v.items(), key=lambda x: -x[1])[:3]
    return {"top1": top3[0][0],
            "top3": [{"country": c, "score": round(s, 4)} for c, s in top3],
            "margin": round(float(top3[0][1] - top3[1][1]) if len(top3) > 1 else top3[0][1], 4),
            "n_db": len(seed["feats"])}


def evaluate(k: int = DEFAULT_K) -> dict:
    """在 holdout 上评测。"""
    seed = encode.load_features("seed")
    test = encode.load_features("test")
    G = _norm(seed["feats"])
    Q = _norm(test["feats"])
    L, QL = seed["labels"], test["labels"]
    ok = sum(max(votes(G, L, Q[i], k).items(), key=lambda x: x[1])[0] == QL[i]
             for i in range(len(Q)))
    return {"model": "ConvNeXt-L (DINOv3)", "acc": round(ok / len(Q), 4),
            "n": len(Q), "k": k, "dim": int(G.shape[1]), "db": len(G)}


if __name__ == "__main__":
    import json
    print(json.dumps(evaluate(), ensure_ascii=False, indent=2))
