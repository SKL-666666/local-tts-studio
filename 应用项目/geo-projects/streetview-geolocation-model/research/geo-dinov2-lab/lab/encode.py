"""特征编码层 —— 当前唯一骨干：ConvNeXt-L (DINOv3)。

历史背景：曾用 DINOv2-L（30.6%），2026-10-17 实测 ConvNeXt-L 35.3%，
且内存更小、权重更小、编码更快（0.77s vs 1.46s），已完全替换。

本模块保留原接口，内部委托给 `cnxl.py`。
特征缓存文件仍为 features_seed.npz / features_test.npz。
"""
from __future__ import annotations

import os
from typing import Iterable

import numpy as np

from . import cnxl, paths

# 对外暴露：编码单图
encode_image = cnxl.encode_image
DIM = cnxl.DIM


def _feature_path(kind: str) -> str:
    os.makedirs(os.path.dirname(paths.FEATURES), exist_ok=True)
    return paths.FEATURES.replace("features.npz", f"features_{kind}.npz")


def build_features(kind: str = "seed", rows: Iterable[dict] | None = None,
                   img_dir: str | None = None) -> dict:
    """编码一组图，只新增未编码的（增量）。返回 {files, feats, labels, new, path}。"""
    if rows is None:
        from . import dataset
        rows = dataset.seed() if kind == "seed" else dataset.test()
    if img_dir is None:
        img_dir = paths.SEED_IMG if kind == "seed" else paths.TEST_DIR

    fp = _feature_path(kind)
    files: list[str] = []
    feats: list[np.ndarray] = []
    labels: list[str] = []
    old: dict[str, np.ndarray] = {}

    if os.path.exists(fp):
        d = np.load(fp, allow_pickle=False)
        if d["feats"].shape[1] == DIM:
            old = {str(f): d["feats"][i] for i, f in enumerate(d["files"])}

    n_new = 0
    for r in rows:
        fn = r["file"]
        p = os.path.join(img_dir, fn)
        if fn in old:
            v = old[fn]
        elif os.path.exists(p):
            v = encode_image(p)
            n_new += 1
        else:
            continue
        files.append(fn)
        feats.append(v)
        labels.append(r["country"])

    F = np.stack(feats) if feats else np.zeros((0, DIM), np.float32)
    np.savez_compressed(fp, files=np.array(files), feats=F, labels=np.array(labels))
    return {"files": files, "feats": F, "labels": labels, "new": n_new, "path": fp}


def load_features(kind: str = "seed") -> dict:
    fp = _feature_path(kind)
    if not os.path.exists(fp):
        return build_features(kind)
    d = np.load(fp, allow_pickle=False)
    if d["feats"].shape[1] != DIM:
        # 维度不符（旧骨干缓存）→ 重建
        return build_features(kind)
    return {"files": [str(x) for x in d["files"]], "feats": d["feats"],
            "labels": [str(x) for x in d["labels"]]}


def encode_new_and_merge(kind: str = "seed") -> dict:
    return build_features(kind)
