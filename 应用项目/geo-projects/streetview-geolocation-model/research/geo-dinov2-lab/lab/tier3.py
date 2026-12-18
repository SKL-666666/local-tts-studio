"""第三梯队探索：此前未试过的方向。

1. 多尺度 TTA      —— 原图 + 缩放裁剪多次编码平均
2. patch池化融合   —— CLS + patch token 均值（需重新编码，成本高，先做轻量版）
3. 得分融合        —— 原始相似度 + 排名归一化 + 距离比，多信号融合
4. 分层两级检索    —— 先检索"地区/气候"粗类，再在类内选国
5. 训练集交叉验证的库加权 —— 用 LOO 准确率给每张国加权（质量感知检索）
6. 类别平衡投票    —— 每国先取 top1 再投票（已验证无效，但可试"top2均值"变体）
"""
from __future__ import annotations

import numpy as np
from collections import defaultdict


def norm(x):
    return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-8)


# ── 3. 多信号得分融合 ──
def rank_normalize(sims: np.ndarray) -> np.ndarray:
    """把相似度转成 [0,1] 排名分，抗尺度。"""
    order = np.argsort(-sims)
    rank = np.empty_like(order, dtype=np.float64)
    rank[order] = np.arange(len(sims))
    return 1.0 - rank / max(len(sims) - 1, 1)


def fused_vote(q, G, L, k=10, w_sim=1.0, w_rank=0.5):
    """相似度 + 排名 双信号融合投票。"""
    sims = G @ q
    idx = np.argsort(-sims)[:k]
    rn = rank_normalize(sims)
    # 局部归一化相似度（只在 top-k 内）
    sel = sims[idx]
    sel_n = (sel - sel.min()) / (sel.max() - sel.min() + 1e-8)
    scores = defaultdict(float)
    for j, s in zip(idx, sel_n):
        score = w_sim * float(s) + w_rank * float(rn[j])
        scores[L[j]] += score
    return max(scores.items(), key=lambda x: x[1])[0]


# ── 5. 质量感知：每张国用 LOO 准确率加权 ──
def loo_quality(G, L, k=5) -> np.ndarray:
    """每张图的"可检索性"：它在库内被正确检索的概率（自身质量 proxy）。"""
    n = len(L)
    q = np.zeros(n)
    for i in range(n):
        sims = G @ G[i]
        sims[i] = -9
        idx = np.argsort(-sims)[:k]
        votes = defaultdict(float)
        for j in idx:
            votes[L[j]] += float(sims[j])
        q[i] = 1.0 if max(votes.items(), key=lambda x: x[1])[0] == L[i] else 0.0
    return q


def quality_weighted_vote(q, G, L, qual, k=10, gamma=1.0):
    sims = G @ q
    idx = np.argsort(-sims)[:k]
    scores = defaultdict(float)
    for j in idx:
        w = (qual[j] + 0.25) ** gamma        # 平滑，避免 0 权重
        scores[L[j]] += float(sims[j]) * w
    return max(scores.items(), key=lambda x: x[1])[0]


# ── 6. 每国 top2 均值（比 top1 稳） ──
def per_country_top2(q, G, L):
    sims = G @ q
    best = {}
    for i, c in enumerate(L):
        best.setdefault(c, []).append(float(sims[i]))
    scores = {c: np.mean(sorted(v, reverse=True)[:2]) for c, v in best.items()}
    return max(scores.items(), key=lambda x: x[1])[0]


# ── 4. 分层检索（用经纬度粗分"大区"，再区内检索） ──
HINT_REGION = {}


def set_regions(meta_by_file: dict[str, dict]):
    """从 meta 建 文件→大区 映射（用经纬度粗略分）。"""
    HINT_REGION.clear()
    for f, r in meta_by_file.items():
        lat, lng = r.get("lat", 0), r.get("lng", 0)
        HINT_REGION[f] = _region(lat, lng)


def _region(lat: float, lng: float) -> str:
    if lat > 35 and -25 < lng < 45:
        return "EU_ME"
    if lat > 35 and lng >= 45:
        return "N_ASIA"
    if -10 < lat <= 35 and lng > 60:
        return "S_ASIA_SEA"
    if -35 < lat <= 35 and -20 < lng <= 60:
        return "AFRICA"
    if lat <= 35 and lng < -30:
        return "LATAM"
    if lat > 35 and lng <= -25:
        return "N_AMERICA"
    return "OCEANIA"


def region_retrieve(q, G, L, files, k=10, region_factor=0.15):
    """大区先验：同大区的邻居轻微加权（不硬过滤，避免划分错误）。"""
    sims = G @ q
    idx = np.argsort(-sims)[:k * 3]           # 先多取
    q_reg = HINT_REGION.get(files[0], "") if files else ""
    scores = defaultdict(float)
    for j in idx:
        rr = HINT_REGION.get(files[j], "")
        boost = 1.0 + (region_factor if rr and q_reg and rr == q_reg else 0.0)
        scores[L[j]] += float(sims[j]) * boost
    return max(scores.items(), key=lambda x: x[1])[0]
