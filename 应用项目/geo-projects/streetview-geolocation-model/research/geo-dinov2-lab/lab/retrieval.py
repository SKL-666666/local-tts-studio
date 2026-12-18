"""检索器：余弦相似度 kNN 投票 → 国家分。

支持：
- 'max'    : 取 Top-1 邻居的国家（简单）
- 'softmax': 对所有邻居按相似度加权投票（更稳，默认）
- αQE      : 查询扩展（Top-k 邻居平均后重查）—— 2026-10-16 实测 +1.2pp（559库）
- GSV 先验加权
"""
from __future__ import annotations

import numpy as np


def alpha_qe(query: np.ndarray, gallery: np.ndarray, k: int = 3,
             alpha: float = 3.0) -> np.ndarray:
    """αQE 查询扩展：q' = normalize(α·q + mean(Top-k 邻居))。

    2026-10-16 实测：559库 +1.2pp(29.4→30.6%)，189库 -4.7pp → 增益依赖库规模。
    alpha 越大越接近原始 query（α=3 时约 75% 自身 + 25% 邻居）。
    """
    sims = gallery @ query
    k = min(k, len(sims))
    idx = np.argsort(-sims)[:k]
    new = alpha * query + gallery[idx].mean(axis=0)
    return new / (np.linalg.norm(new) + 1e-8)


def cosine_topk(query: np.ndarray, gallery: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray]:
    """返回 (topk 索引, topk 余弦相似度)。query (D,), gallery (N,D)。"""
    sims = gallery @ query                      # 已 L2 归一化 → 点积=余弦
    k = min(k, len(sims))
    idx = np.argpartition(-sims, k - 1)[:k]
    idx = idx[np.argsort(-sims[idx])]
    return idx, sims[idx]


def vote(query: np.ndarray, gallery: np.ndarray, labels: list[str],
         k: int = 10, exclude: int = -1,
         weighting: str = "softmax",
         gsv_prior: dict[str, float] | None = None,
         gamma: float = 0.0,
         qe: bool = False, qe_k: int = 3, qe_alpha: float = 3.0) -> dict[str, float]:
    """kNN 投票 → {country: score}（归一化，和为1）。

    exclude: LOO 时排除自身在 gallery 中的下标（-1=不排除）。
    gsv_prior/gamma: GSV 覆盖先验加权（可选）。γ=0.3 实测 k=10 涨 3.5pp。
    qe: αQE 查询扩展（2026-10-16 实测 559库 +1.2pp；库小时可能负向）。
    """
    if qe:
        query = alpha_qe(query, gallery, k=qe_k, alpha=qe_alpha)
    sims = gallery @ query
    if exclude >= 0:
        sims = np.concatenate([sims[:exclude], sims[exclude + 1:]])
        labs = labels[:exclude] + labels[exclude + 1:]
    else:
        labs = labels
    k = min(k, len(sims))
    idx = np.argpartition(-sims, k - 1)[:k]
    idx = idx[np.argsort(-sims[idx])]

    scores: dict[str, float] = {}
    if weighting == "max":
        top = labs[int(idx[0])]
        scores[top] = 1.0
    else:
        # softmax 权重（温度 τ）：相似度差放大，负相似度压低
        sel = sims[idx].astype(np.float64)
        sel = sel - sel.max()
        w = np.exp(sel / 0.07)
        for j, wi in zip(idx, w):
            scores[labs[int(j)]] = scores.get(labs[int(j)], 0.0) + float(wi)
    tot = sum(scores.values()) or 1.0
    scores = {c: v / tot for c, v in scores.items()}
    if gsv_prior is not None and gamma:
        # GSV 覆盖先验加权（2026-10-11 实测 γ=0.3 k=10: 25.9→29.4pp）
        scores = {c: s * (gsv_prior.get(c, 1e-6) ** gamma)
                  for c, s in scores.items()}
        t2 = sum(scores.values()) or 1.0
        scores = {c: v / t2 for c, v in scores.items()}
    return scores


def top1(scores: dict[str, float]) -> str:
    return max(scores.items(), key=lambda x: x[1])[0]


def margin(scores: dict[str, float]) -> float:
    """Top1 - Top2 分差（置信度指标）。"""
    v = sorted(scores.values(), reverse=True)
    return float(v[0] - (v[1] if len(v) > 1 else 0.0))
