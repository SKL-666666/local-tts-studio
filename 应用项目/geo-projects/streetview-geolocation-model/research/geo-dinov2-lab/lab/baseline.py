"""基线评测：原始 DINOv2 检索（不训练）在 LOO + holdout 上的准确率。

LOO    : 种子库内部留一法 —— 量"训练侧"能力（排除自己抄自己）
holdout: 85 张独立测试集 —— 量"泛化"能力（检索器对没见过的图）

输出按覆盖率分层（有同国参考 vs 无参考），因为无参考时检索天然无发言权。
"""
from __future__ import annotations

import json
import os
from collections import defaultdict

import numpy as np

from . import encode, paths, retrieval


def _seed_country_counts() -> dict[str, int]:
    from . import dataset
    c: dict[str, int] = {}
    for r in dataset.seed():
        c[r["country"]] = c.get(r["country"], 0) + 1
    return c


def eval_loo(k: int = 10) -> dict:
    d = encode.load_features("seed")
    feats, labels = d["feats"], d["labels"]
    if len(feats) == 0:
        return {"error": "无种子特征"}
    correct = 0
    total = 0
    for i in range(len(feats)):
        scores = retrieval.vote(feats[i], feats, labels, k=k, exclude=i)
        if retrieval.top1(scores) == labels[i]:
            correct += 1
        total += 1
    return {"n": total, "acc": round(correct / total, 4), "k": k, "split": "LOO"}


def eval_holdout(k: int = 10) -> dict:
    from . import dataset
    seed = encode.load_features("seed")
    test = encode.load_features("test")
    counts = _seed_country_counts()
    sfeats, slabels = seed["feats"], seed["labels"]

    covered_ok = covered_n = uncovered_ok = uncovered_n = 0
    per_country = defaultdict(lambda: [0, 0])
    for i in range(len(test["feats"])):
        truth = test["labels"][i]
        scores = retrieval.vote(test["feats"][i], sfeats, slabels, k=k)
        pred = retrieval.top1(scores)
        has_ref = truth in counts
        ok = pred == truth
        if has_ref:
            covered_n += 1
            covered_ok += ok
        else:
            uncovered_n += 1
            uncovered_ok += ok
        per_country[truth][1] += 1
        per_country[truth][0] += ok

    n = len(test["feats"])
    return {
        "n": n, "acc": round((covered_ok + uncovered_ok) / n, 4), "k": k,
        "split": "holdout",
        "covered": {"n": covered_n, "acc": round(covered_ok / covered_n, 4) if covered_n else 0},
        "uncovered": {"n": uncovered_n, "acc": round(uncovered_ok / uncovered_n, 4) if uncovered_n else 0},
        "coverage_pct": round(covered_n / n, 4) if n else 0,
    }


def scan_k(ks=(1, 3, 5, 10, 20, 50)) -> dict:
    """k 值敏感度：LOO 与 holdout 各扫一遍，找最优 k。"""
    out = {"loo": {}, "holdout": {}}
    for k in ks:
        out["loo"][k] = eval_loo(k)["acc"]
        out["holdout"][k] = eval_holdout(k)["acc"]
    return out


def run(k: int = 10, do_scan: bool = True) -> dict:
    # 确保特征已建
    from . import dataset
    dataset.build()
    encode.build_features("seed")
    encode.build_features("test")

    result = {
        "loo": eval_loo(k),
        "holdout": eval_holdout(k),
    }
    if do_scan:
        result["k_scan"] = scan_k()
    return result


if __name__ == "__main__":
    r = run()
    print(json.dumps(r, ensure_ascii=False, indent=2))
    os.makedirs(paths.DOCS, exist_ok=True)
    with open(os.path.join(paths.DOCS, "baseline_raw_dinov2.json"), "w", encoding="utf-8") as f:
        json.dump(r, f, ensure_ascii=False, indent=2)
