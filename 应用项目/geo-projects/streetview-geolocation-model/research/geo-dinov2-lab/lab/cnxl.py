"""ConvNeXt-L (DINOv3) 编码器 —— 当前唯一骨干。

模型：timm `convnext_large` 架构，加载 DINOv3 预训练权重
      （timm/convnext_large.dinov3_lvd1689m，785MB，非 gated）

2026-10-17 实测（559张库 / 85张 holdout / k=5）：
  ConvNeXt-L  35.3%   ← 单模型最优（vs DINOv2-L 30.6%）
  编码 0.77s/张，内存 ~1.2GB，权重 785MB（全面优于 DINOv2-L）

特性：
  - 1536 维特征（GAP 池化），无需 LayerNorm 修补/中心化
  - 输入 256×256，ImageNet 归一化
"""
from __future__ import annotations

import os
import threading

import numpy as np

from . import paths

MODEL_DIR = os.path.join(paths.ROOT, "weights", "convnext_l")
CKPT = os.path.join(MODEL_DIR, "model.safetensors")

_lock = threading.Lock()
_model = None


def _load():
    global _model
    if _model is not None:
        return
    import timm
    from safetensors.torch import load_file
    with _lock:
        if _model is not None:
            return
        m = timm.create_model("convnext_large", pretrained=False, num_classes=0)
        missing, unexpected = m.load_state_dict(load_file(CKPT), strict=False)
        m.eval()
        _model = m


def encode_image(path: str, size: int = 256) -> np.ndarray:
    """单图 → L2 归一化特征 (1536,)。"""
    import torch
    from PIL import Image

    _load()
    img = Image.open(path).convert("RGB")
    w, h = img.size
    s = min(w, h)
    img = img.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2))
    img = img.resize((size, size), Image.BICUBIC)
    x = torch.from_numpy(np.asarray(img, dtype=np.float32) / 255.0).permute(2, 0, 1)
    mean = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)
    x = ((x - mean) / std).unsqueeze(0)
    with torch.no_grad():
        v = _model(x).squeeze(0).numpy().astype(np.float32)
    return v / (np.linalg.norm(v) + 1e-8)


DIM = 1536
