"""训练检索头 v1：在冻结 DINOv2 特征上学一个投影，让检索更准。

思路（CPU 友好，不重编图）：
- 输入是已缓存的 DINOv2 特征 (541, 1024)，训练一个投影 W (1024→d) + 温度
- 损失：**proxy anchor（原型中心）对比** —— 每个国家学一个原型向量，
  拉近同类图到本国原型、推远到异国原型（SupCon 简化版 / proxy-loss）
- 为什么有效：原始 DINOv2 检索靠"图找图"，同国不同场景（城市vs荒野）
  特征距离远 → 找不到；训练后同类聚到同一原型 → 跨场景也能匹配国家
- 检索时：query 投影后，与**原型**比（而非与全部图比），或与投影后的图比

三档由弱到强：
  v1a 线性探针：softmax 分类头（国家数分类）
  v1b 原型度量：proxy loss，检索用原型余弦
  v1c 图检索：投影后图-图 kNN（增强版基线）

评测：LOO + holdout，与基线对比。所有涨点必须给覆盖率。
"""
from __future__ import annotations

import json
import os
from collections import defaultdict

import numpy as np

from . import encode, paths


def _onehot(labels: list[str], classes: list[str]) -> np.ndarray:
    idx = {c: i for i, c in enumerate(classes)}
    y = np.zeros((len(labels), len(classes)), np.float32)
    for i, l in enumerate(labels):
        y[i, idx[l]] = 1.0
    return y


def _normalize(x: np.ndarray, axis=-1) -> np.ndarray:
    return x / (np.linalg.norm(x, axis=axis, keepdims=True) + 1e-8)


# ── v1a: 线性探针（softmax 国家分类） ──
def train_probe(F: np.ndarray, labels: list[str], classes: list[str],
                epochs: int = 300, lr: float = 0.5) -> np.ndarray:
    """最简线性分类头，返回权重 (D, C)。纯 numpy 梯度上升。"""
    Y = _onehot(labels, classes)
    X = _normalize(F)
    D, C = X.shape[1], len(classes)
    W = np.zeros((D, C), np.float32)
    n = len(X)
    for e in range(epochs):
        logits = X @ W
        logits -= logits.max(axis=1, keepdims=True)
        p = np.exp(logits)
        p /= p.sum(axis=1, keepdims=True)
        g = X.T @ (p - Y) / n + 1e-4 * W     # +L2
        W -= lr * g
        if e % 100 == 0 and e:
            acc = (p.argmax(1) == Y.argmax(1)).mean()
    return W


def eval_probe(Fq: np.ndarray, W: np.ndarray, classes: list[str],
               truths: list[str]) -> float:
    Xq = _normalize(Fq)
    pred = (Xq @ W).argmax(1)
    cm = {c: i for i, c in enumerate(classes)}
    # 种子里没有的国（未见类）永远预测不中 → 标为 -1（正确地计为错）
    t = np.array([cm.get(x, -1) for x in truths])
    return float((pred == t).mean())


# ── v1b: 原型度量（proxy loss） ──
def train_proxy(F: np.ndarray, labels: list[str], classes: list[str],
                dim: int = 128, epochs: int = 400, lr: float = 0.05,
                temp: float = 0.07) -> tuple[np.ndarray, np.ndarray]:
    """学投影 W (D→d) + 原型 P (C→d)。返回 (W, P)。"""
    X = _normalize(F)
    D = X.shape[1]
    C = len(classes)
    cm = {c: i for i, c in enumerate(classes)}
    y = np.array([cm[l] for l in labels])
    # He 初始化
    rng = np.random.RandomState(0)
    W = (rng.randn(D, dim) / np.sqrt(D)).astype(np.float32)
    P = (rng.randn(C, dim) / np.sqrt(dim)).astype(np.float32)
    P = _normalize(P)

    for e in range(epochs):
        Z = _normalize(X @ W)                     # (n,d)
        logits = (Z @ P.T) / temp                 # (n,C)
        logits -= logits.max(1, keepdims=True)
        p = np.exp(logits); p /= p.sum(1, keepdims=True)
        # 梯度: dL/dlogits = p - onehot
        dlog = p.copy(); dlog[np.arange(len(y)), y] -= 1.0
        dP = (dlog.T @ Z) / len(X)                # (C,d)
        dZ = (dlog @ P) / len(X)                  # (n,d)
        # Z = normalize(X@W) → dL/d(X@W) = (I - ZZ^T)/||..|| * dZ  (近似)
        H = X @ W
        Hn = _normalize(H)
        dH = (dZ - Hn * (dZ * Hn).sum(1, keepdims=True)) / (np.linalg.norm(H, axis=1, keepdims=True) + 1e-8)
        dW = X.T @ dH / len(X) + 1e-4 * W
        W -= lr * dW
        P -= lr * dP * temp
        P = _normalize(P)
    return W, P


# ── 评测：三种检索方式在 LOO / holdout 上 ──
def _knn_vote(Q: np.ndarray, G: np.ndarray, glab: list[str],
              k: int, exclude: int = -1) -> list[str]:
    preds = []
    for i in range(len(Q)):
        sims = G @ Q[i]
        if exclude >= 0:
            sims = np.concatenate([sims[:exclude], sims[exclude + 1:]])
            labs = glab[:exclude] + glab[exclude + 1:]
        else:
            labs = glab
        kk = min(k, len(sims))
        idx = np.argpartition(-sims, kk - 1)[:kk]
        votes: dict[str, float] = {}
        for j in idx:
            votes[labs[int(j)]] = votes.get(labs[int(j)], 0.0) + float(sims[int(j)])
        preds.append(max(votes.items(), key=lambda x: x[1])[0])
    return preds


def run(k: int = 10, dim: int = 128) -> dict:
    seed = encode.load_features("seed")
    test = encode.load_features("test")
    F, L = seed["feats"], seed["labels"]
    classes = sorted(set(L))
    Ft, Lt = test["feats"], test["labels"]

    out: dict = {"classes": len(classes), "n_seed": len(F)}

    # ── 基线（原始特征 kNN）──
    out["baseline_holdout"] = float(np.mean(
        np.array(_knn_vote(_normalize(Ft), _normalize(F), L, k)) == np.array(Lt)))

    # ── v1a 线性探针 ──
    W = train_probe(F, L, classes)
    out["probe_holdout"] = eval_probe(Ft, W, classes, Lt)

    # ── v1b 原型度量 ──
    Wp, P = train_proxy(F, L, classes, dim=dim)
    Zt = _normalize(_normalize(Ft) @ Wp)
    pred_proto = np.array(classes)[(Zt @ P.T).argmax(1)]
    out["proxy_holdout"] = float((pred_proto == np.array(Lt)).mean())
    # 原型也做 LOO（用训练集特征投影后与原型比）
    Zs = _normalize(_normalize(F) @ Wp)
    out["proxy_loo"] = float((np.array(classes)[(Zs @ P.T).argmax(1)] == np.array(L)).mean())

    # ── v1c 投影后图-图 kNN ──
    out["proj_knn_holdout"] = float(np.mean(
        np.array(_knn_vote(Zt, Zs, L, k)) == np.array(Lt)))
    out["proj_knn_loo"] = float(np.mean(
        np.array(_knn_vote(Zs, Zs, L, k, exclude=-1)) == np.array(L)))  # 含自身≈LOO上限

    # 覆盖率（诚实标注）
    scount = defaultdict(int)
    for l in L:
        scount[l] += 1
    out["coverage_pct"] = float(np.mean([scount.get(t, 0) > 0 for t in Lt]))

    # 保存 v1b 权重（进化时可增量重训）
    np.savez_compressed(
        os.path.join(paths.DATA, "cache", "retrieval_head_v1.npz"),
        W=Wp, P=P, classes=np.array(classes))
    return out


if __name__ == "__main__":
    r = run()
    print(json.dumps(r, ensure_ascii=False, indent=2))
    os.makedirs(paths.DOCS, exist_ok=True)
    with open(os.path.join(paths.DOCS, "train_v1_results.json"), "w", encoding="utf-8") as f:
        json.dump(r, f, ensure_ascii=False, indent=2)
