"""GeoGuessr 专项模型（Simon-Kotchou DINOv3 ConvNeXt-S, 55国, 官方 74.31%）。

加载方式：权重含骨干+分类头，用 HF 原生 DINOv3ConvNextModel 加载骨干，
分类头 = [Dropout, LayerNorm, Linear(hidden,55)]。
"""
from __future__ import annotations

import json
import os
import re

import numpy as np
import torch
import torch.nn as nn
from PIL import Image

from . import paths

MDL_DIR = os.path.join(paths.ROOT, "weights", "geo_simon")
CKPT = os.path.join(MDL_DIR, "model.safetensors")

_m = None
_head = None
_id2label = None


def _infer_depths(sd) -> list[int]:
    depths = []
    for si in range(4):
        ls = {int(re.search(rf"stages\.{si}\.layers\.(\d+)\.", k).group(1))
              for k in sd if re.search(rf"stages\.{si}\.layers\.(\d+)\.", k)}
        depths.append(max(ls) + 1 if ls else 0)
    return depths


def _load():
    global _m, _head, _id2label
    if _m is not None:
        return
    from safetensors.torch import load_file
    from transformers import DINOv3ConvNextConfig, DINOv3ConvNextModel

    sd = load_file(CKPT)
    bb = {k[len("backbone."):]: v for k, v in sd.items() if k.startswith("backbone.")}
    cfg = DINOv3ConvNextConfig(depths=_infer_depths(bb),
                               hidden_sizes=[96, 192, 384, 768])
    m = DINOv3ConvNextModel(cfg)
    m.load_state_dict(bb, strict=True)
    m.eval()
    hidden = 768
    head = nn.Sequential(
        nn.Dropout(0.1),
        nn.LayerNorm(hidden),
        nn.Linear(hidden, 55),
    )
    head[1].weight.data.copy_(sd["classifier.1.weight"])
    head[1].bias.data.copy_(sd["classifier.1.bias"])
    head[2].weight.data.copy_(sd["classifier.2.weight"])
    head[2].bias.data.copy_(sd["classifier.2.bias"])
    head.eval()
    c = json.load(open(os.path.join(MDL_DIR, "config.json"), encoding="utf-8"))
    _m, _head = m, head
    _id2label = {int(k): v for k, v in c["id2label"].items()}


def _prep(p: str, size: int = 384) -> torch.Tensor:
    img = Image.open(p).convert("RGB")
    w, h = img.size
    s = min(w, h)
    img = img.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2))
    img = img.resize((size, size), Image.BICUBIC)
    x = torch.from_numpy(np.asarray(img, dtype=np.float32) / 255.0).permute(2, 0, 1)
    mean = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)
    return ((x - mean) / std).unsqueeze(0)


def classify(p: str) -> tuple[str, np.ndarray]:
    """直接分类 → (国家, 55维概率)。"""
    _load()
    with torch.no_grad():
        out = _m(_prep(p))
        f = out.pooler_output if hasattr(out, "pooler_output") else out.last_hidden_state.mean(1)
        logits = _head(f)
        pr = torch.softmax(logits, -1).squeeze(0).numpy()
    return _id2label[int(pr.argmax())], pr


def feature(p: str) -> np.ndarray:
    """骨干 pooler 特征（用于检索）。"""
    _load()
    with torch.no_grad():
        out = _m(_prep(p))
        f = out.pooler_output if hasattr(out, "pooler_output") else out.last_hidden_state.mean(1)
        v = f.squeeze(0).numpy().astype(np.float32)
    return v / (np.linalg.norm(v) + 1e-8)


def labels() -> dict[int, str]:
    _load()
    return _id2label


if __name__ == "__main__":
    from . import dataset
    rows = dataset.test()
    preds, truths, in_scope = [], [], []
    labs = set(labels().values())
    for r in rows:
        p = os.path.join(paths.TEST_DIR, r["file"])
        if not os.path.exists(p):
            continue
        pred, _ = classify(p)
        preds.append(pred)
        truths.append(r["country"])
        in_scope.append(r["country"] in labs)
    n = len(truths)
    acc = sum(a == b for a, b in zip(preds, truths)) / n
    cov = [i for i in range(n) if in_scope[i]]
    acc_c = sum(preds[i] == truths[i] for i in cov) / len(cov)
    print(json.dumps({"acc_all": round(acc, 4), "acc_in_scope": round(acc_c, 4),
                      "n": n, "n_in_scope": len(cov)}, ensure_ascii=False, indent=2))
