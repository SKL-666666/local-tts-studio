"""第一梯队：零成本检索增强（不改模型不改数据，纯算法）。

包含：
1. 白化（Whitening）  —— DINOv2 各维方差差异大，白化后余弦更公平
2. PCA 降维          —— 去冗余维度
3. αQE 查询扩展      —— Top-k 邻居平均后重查（抗噪）
4. k-reciprocal 重排 —— 互为近邻才加权（检索领域经典）
5. Per-country Top-1 —— 每国取最佳匹配再比（消数量偏置）
6. 距离比检验        —— 最近/次近比值 < θ 才采信（拒识）

全部可独立开关，可叠加。评测：同 holdout，同 kNN。
"""
from __future__ import annotations

import numpy as np


# ── 1. 白化 ──
def whiten_fit(G: np.ndarray, eps: float = 1e-6) -> tuple[np.ndarray, np.ndarray]:
    """在库特征上拟合白化（PCA 白化）。返回 (mean, W)。"""
    mu = G.mean(0, keepdims=True)
    X = G - mu
    # SVD 白化
    U, S, Vt = np.linalg.svd(X, full_matrices=False)
    W = Vt.T @ np.diag(1.0 / np.sqrt(S ** 2 / len(X) + eps))
    return mu, W.astype(np.float32)


def whiten_apply(X: np.ndarray, mu: np.ndarray, W: np.ndarray, dim: int = 0) -> np.ndarray:
    Y = (X - mu) @ W
    if dim and dim < Y.shape[1]:
        Y = Y[:, :dim]
    return _norm(Y)


def _norm(x, axis=-1):
    return x / (np.linalg.norm(x, axis=axis, keepdims=True) + 1e-8)


# ── 2. αQE 查询扩展 ──
def alpha_qe(q: np.ndarray, G: np.ndarray, k: int = 3, alpha: float = 3.0) -> np.ndarray:
    """q 与 Top-k 邻居加权平均（α 控制自身权重）。返回归一化新 query。"""
    sims = G @ q
    idx = np.argsort(-sims)[:k]
    new = alpha * q + (G[idx].mean(0))
    return _norm(new)


# ── 3. k-reciprocal 重排 ──
def k_reciprocal_rerank(q: np.ndarray, G: np.ndarray, k1: int = 20, k2: int = 6,
                        lambda_=0.3, init_k: int = 20) -> np.ndarray:
    """对初始 Top-N 候选做 k-reciprocal 重排，返回重排后的候选索引（距离升序）。

    简化实现（Zhong et al. 2017）：用互近邻集计算 Jaccard 距离。
    """
    n = len(G)
    sims0 = G @ q
    init = np.argsort(-sims0)[:init_k]

    def reciprocal_set(i_idx, q_vec):
        # i 的 k1 近邻
        s = G @ G[i_idx]
        s[i_idx] = -np.inf      # 排除自身
        k1n = set(np.argsort(-s)[:k1].tolist())
        # q 的 k1 近邻
        qs = G @ q_vec
        qk1 = set(np.argsort(-qs)[:k1].tolist())
        r = k1n & qk1
        # 扩展：r 中每个点的 k2 近邻里与 qk1 交集 >= 2/3 也加入
        r_exp = set(r)
        for cand in r:
            s2 = G @ G[cand]
            s2[cand] = -np.inf
            k2n = set(np.argsort(-s2)[:k2].tolist())
            if len(k2n & qk1) >= 2 * len(k2n) / 3:
                r_exp.add(cand)
        return r_exp

    q_set = reciprocal_set(init[0], q) if len(init) else set()
    scores = []
    for i in init:
        i_set = reciprocal_set(i, q)
        inter = len(q_set & i_set)
        union = len(q_set | i_set) or 1
        jac = inter / union
        scores.append((i, (1 - lambda_) * float(sims0[i]) + lambda_ * jac))
    scores.sort(key=lambda x: -x[1])
    return np.array([i for i, _ in scores])


# ── 4. Per-country Top-1 ──
def per_country_top1(q: np.ndarray, G: np.ndarray, L: list[str]) -> str:
    """每个国家取其最高相似度，再在国家间比 → 消数量偏置。"""
    sims = G @ q
    best: dict[str, float] = {}
    for i, c in enumerate(L):
        v = float(sims[i])
        if c not in best or v > best[c]:
            best[c] = v
    return max(best.items(), key=lambda x: x[1])[0]


# ── 5. 距离比检验（拒识） ──
def ratio_test(q: np.ndarray, G: np.ndarray, L: list[str], theta: float = 0.85,
               k: int = 10) -> str | None:
    """最近邻/次近邻（异国）相似度比 < theta 才返回，否则 None（拒识）。"""
    sims = G @ q
    idx = np.argsort(-sims)[:k]
    top = int(idx[0])
    # 找第一个不同国家的邻
    second = None
    for j in idx[1:]:
        if L[int(j)] != L[top]:
            second = int(j)
            break
    if second is None:
        return L[top]
    r = float(sims[second]) / (float(sims[top]) + 1e-8)
    return L[top] if r < theta else None


# ── 统一评测 ──
def evaluate(G: np.ndarray, GL: list[str], Q: np.ndarray, QL: list[str],
             whiten: bool = False, pca_dim: int = 0, qe: bool = False,
             qe_k: int = 3, krr: bool = False, per_country: bool = False,
             k: int = 10) -> dict:
    """在 (库, 查询) 上评测召回/准确。返回 acc 及细节。"""
    mu = W = None
    Gp, Qp = _norm(G), _norm(Q)
    if whiten:
        mu, W = whiten_fit(Gp)
        Gp = whiten_apply(Gp, mu, W, dim=pca_dim)
        Qp = whiten_apply(Qp, mu, W, dim=pca_dim)

    ok = 0
    rejected = 0
    for i in range(len(Qp)):
        q = Qp[i]
        if qe:
            q = alpha_qe(q, Gp, k=qe_k)
        if krr:
            cand = k_reciprocal_rerank(q, Gp, init_k=max(k, 10))
            pred = GL[int(cand[0])]
        elif per_country:
            pred = per_country_top1(q, Gp, GL)
        else:
            sims = Gp @ q
            idx = np.argsort(-sims)[:k]
            votes: dict[str, float] = {}
            for j in idx:
                votes[GL[int(j)]] = votes.get(GL[int(j)], 0.0) + float(sims[int(j)])
            pred = max(votes.items(), key=lambda x: x[1])[0]
        if pred == QL[i]:
            ok += 1
    return {"acc": ok / len(Qp), "n": len(Qp)}
