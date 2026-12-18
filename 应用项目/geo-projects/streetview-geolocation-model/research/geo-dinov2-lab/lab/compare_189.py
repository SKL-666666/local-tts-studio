"""对比：远古 189 张（主项目原图库） vs 当前 600 张（本项目丰富数据层）。

在**同一个评测集**（data/test/holdout，85张去污染）上，用同一种检索方法
（原始 DINOv2 kNN，k 扫描取最优），量出数据层丰富带来的准确率涨幅。

三个数据点：
  A. 189张主项目原图库（远古基线）
  B. 当前丰富数据层（600张，场景均衡）
  C. 涨幅 = B - A（pp）

严格控制变量：同 holdout、同 DINOv2 特征、同 kNN、同 k 扫描。
"""
from __future__ import annotations

import json
import os
from collections import defaultdict

import numpy as np

from . import encode, paths, retrieval

# 主项目原图库 189 张（远古）
SRC_189_META = os.path.join(
    paths.MAIN, "backend", "app", "retrieval", "gallery.json")
SRC_189_IMG = os.path.join(
    paths.MAIN, "backend", "data", "dinov2_gallery", "images")


def _norm(x):
    return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-8)


def _knn_acc(Q, G, glab, qlab, ks=(1, 3, 5, 10, 20)) -> dict:
    """k 扫描，返回 {k: acc}，并给 best。"""
    Qn, Gn = _norm(Q), _norm(G)
    out = {}
    for k in ks:
        ok = 0
        for i in range(len(Qn)):
            sims = Gn @ Qn[i]
            kk = min(k, len(sims))
            idx = np.argpartition(-sims, kk - 1)[:kk]
            votes: dict[str, float] = {}
            for j in idx:
                votes[glab[int(j)]] = votes.get(glab[int(j)], 0.0) + float(sims[int(j)])
            if max(votes.items(), key=lambda x: x[1])[0] == qlab[i]:
                ok += 1
        out[k] = ok / len(Qn)
    out["best"] = max(v for k, v in out.items() if k != "best")
    out["best_k"] = max((k for k in out if k != "best"), key=lambda k: out[k])
    return out


def encode_189() -> dict:
    """编码主项目原 189 张（远古图库）。"""
    import shutil
    import hashlib
    cache = os.path.join(paths.DATA, "cache", "features_189.npz")
    if os.path.exists(cache):
        d = np.load(cache, allow_pickle=False)
        return {"files": [str(x) for x in d["files"]], "feats": d["feats"],
                "labels": [str(x) for x in d["labels"]]}

    gallery = json.load(open(SRC_189_META, encoding="utf-8"))
    files, feats, labels = [], [], []
    for row in gallery:
        p = os.path.join(SRC_189_IMG, row["file"])
        if not os.path.exists(p):
            continue
        v = encode.encode_image(p)
        files.append(row["file"]); feats.append(v); labels.append(row["country"])
    F = np.stack(feats)
    np.savez_compressed(cache, files=np.array(files), feats=F, labels=np.array(labels))
    return {"files": files, "feats": F, "labels": labels}


def run(ks=(1, 3, 5, 10, 20)) -> dict:
    # holdout（同评测集）
    test = encode.load_features("test")
    Qt, Lt = test["feats"], test["labels"]

    # A. 远古 189
    g189 = encode_189()
    a = _knn_acc(Qt, g189["feats"], g189["labels"], Lt, ks)

    # B. 当前丰富数据层
    seed = encode.load_features("seed")
    b = _knn_acc(Qt, seed["feats"], seed["labels"], Lt, ks)

    # 覆盖率（诚实）
    c189 = set(g189["labels"]); cseed = set(seed["labels"])
    cov = lambda cs: float(np.mean([t in cs for t in Lt]))

    out = {
        "holdout_n": len(Lt),
        "A_189": {"n": len(g189["labels"]), "countries": len(c189),
                  "acc_by_k": {str(k): a[k] for k in a if k != "best_k"},
                  "best": a["best"], "best_k": a["best_k"],
                  "coverage": cov(c189)},
        "B_current": {"n": len(seed["labels"]), "countries": len(cseed),
                      "acc_by_k": {str(k): b[k] for k in b if k != "best_k"},
                      "best": b["best"], "best_k": b["best_k"],
                      "coverage": cov(cseed)},
        "gain_pp": round((b["best"] - a["best"]) * 100, 1),
        "gain_by_k": {str(k): round((b.get(k, 0) - a.get(k, 0)) * 100, 1) for k in ks},
    }
    return out


if __name__ == "__main__":
    r = run()
    print(json.dumps(r, ensure_ascii=False, indent=2))
    with open(os.path.join(paths.DOCS, "compare_189_vs_current.json"), "w",
              encoding="utf-8") as f:
        json.dump(r, f, ensure_ascii=False, indent=2)
