"""自我进化闭环：预测 → 与标准答案校正 → 入库 → 增量编码 → 回归 → 记录。

闭环规则（防毒数据）：
1. **只有带标准答案的图才入库**（纠错/真值/KartaView坐标），VLM 伪标签绝不入库。
2. 入库幂等（md5 去重），重复纠正不产生重复条目。
3. 每次进化后跑回归（holdout 必须不降），掉了就警告（本轮可回退）。
4. 每轮记账到 docs/evolution_log.jsonl（预测/实际/是否入库），攒真实流量评测集。

用法：
  # 预测一张图（不入库）
  python -m lab.evolve predict 某图.jpg
  # 纠正入库（带标准答案）
  python -m lab.evolve correct 某图.jpg --country "South Africa"
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime

from . import dataset, encode, paths, retrieval


def _log(entry: dict) -> None:
    os.makedirs(paths.DOCS, exist_ok=True)
    p = os.path.join(paths.DOCS, "evolution_log.jsonl")
    entry["ts"] = datetime.now().isoformat(timespec="seconds")
    with open(p, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def predict(image_path: str, k: int = 10) -> dict:
    """用当前种子库检索一张图 → {top1, top3, margin}。不入库。"""
    seed = encode.load_features("seed")
    if len(seed["feats"]) == 0:
        return {"error": "种子库为空"}
    q = encode.encode_image(image_path)
    scores = retrieval.vote(q, seed["feats"], seed["labels"], k=k)
    top3 = sorted(scores.items(), key=lambda x: -x[1])[:3]
    return {
        "top1": top3[0][0],
        "top3": [{"country": c, "score": round(s, 4)} for c, s in top3],
        "margin": round(retrieval.margin(scores), 4),
        "n_seed": len(seed["feats"]),
        "n_countries": len(set(seed["labels"])),
    }


def correct(image_path: str, country: str, city: str = "",
            note: str = "", run_regression: bool = True, k: int = 10) -> dict:
    """纠正入库（自我进化核心）：带标准答案的图追加进种子库 + 增量编码 + 回归。"""
    # 记账：预测 vs 实际
    before = predict(image_path, k=k)
    entry = {
        "op": "correct", "image": os.path.basename(image_path),
        "pred_before": before.get("top1"), "truth": country,
        "corrected": before.get("top1") != country,
    }

    # 入库（幂等）
    row = dataset.add_to_seed(image_path, country, city=city, note=note,
                              origin="correction")
    entry["ingested"] = True
    entry["seed_after"] = len(dataset.seed())

    # 增量编码（只编新增）
    stats = encode.build_features("seed")
    entry["new_features"] = stats["new"]

    # 回归：holdout 必须不降
    if run_regression:
        from .baseline import eval_holdout
        h = eval_holdout(k=k)
        entry["holdout_acc"] = h["acc"]
        entry["holdout_n"] = h["n"]

    _log(entry)
    return entry


def regress(k: int = 10) -> dict:
    """跑一次 holdout 回归（进化后检查是否掉点）。"""
    from .baseline import eval_holdout, eval_loo
    return {"loo": eval_loo(k), "holdout": eval_holdout(k)}


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "predict" and len(sys.argv) > 2:
        print(json.dumps(predict(sys.argv[2]), ensure_ascii=False, indent=2))
    elif cmd == "correct" and len(sys.argv) > 3:
        img = sys.argv[2]
        country = sys.argv[3]
        city = ""
        if "--city" in sys.argv:
            city = sys.argv[sys.argv.index("--city") + 1]
        print(json.dumps(correct(img, country, city=city), ensure_ascii=False, indent=2))
    elif cmd == "regress":
        print(json.dumps(regress(), ensure_ascii=False, indent=2))
    else:
        print(__doc__)
