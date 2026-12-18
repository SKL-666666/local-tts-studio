"""DINOv3 编码器（timm 实现，离线加载本地权重）。

DINOv3 ViT-B/16, 768维特征。与 encode.py（DINOv2, 1024维）接口对齐，
便于在同一评测集上直接对比。
"""
from __future__ import annotations

import os
import threading

import numpy as np

from . import paths

_MODEL_DIR = os.path.join(paths.ROOT, "weights", "dinov3")
_CKPT = os.path.join(_MODEL_DIR, "model.safetensors")
# L 档（可选）
_L_DIR = os.path.join(paths.ROOT, "weights", "dinov3l")
_L_CKPT = os.path.join(_L_DIR, "model.safetensors")

_lock = threading.Lock()
_model = None
_SIZES = {
    "b": ("vit_base_patch16_dinov3", _CKPT),
    "l": ("vit_large_patch16_dinov3", _L_CKPT),
}


def _load(size: str = "b"):
    global _model
    if _model is not None:
        return
    import timm
    with _lock:
        if _model is not None:
            return
        arch, ckpt = _SIZES[size]
        m = timm.create_model(arch, pretrained=False, num_classes=0)
        sd = _load_safetensors(ckpt)
        m.load_state_dict(sd, strict=False)
        m.eval()
        _model = m


def _load_safetensors(path: str) -> dict:
    """读 safetensors（不依赖 safetensors 库时用原生解析）。"""
    try:
        from safetensors.torch import load_file
        return load_file(path)
    except Exception:
        # 手动解析 safetensors 格式
        import json
        import struct
        import torch
        with open(path, "rb") as f:
            n = struct.unpack("<Q", f.read(8))[0]
            header = json.loads(f.read(n))
            base = 8 + n
            out = {}
            for k, v in header.items():
                if k == "__metadata__":
                    continue
                s, e = v["data_offsets"]
                f.seek(base + s)
                raw = f.read(e - s)
                dt = {"F32": torch.float32, "F16": torch.float16,
                      "BF16": torch.bfloat16}[v["dtype"]]
                out[k] = torch.frombuffer(bytearray(raw), dtype=dt).reshape(v["shape"])
            return out


def encode_image(path: str, size: int = 256, model_size: str = "b") -> np.ndarray:
    """单图 → 特征向量 (768,)，**已中心化**。

    关键：DINOv3 的 CLS 特征有极强的"共同分量"（均值范数≈0.8），
    直接余弦会被淹没（同国/异国 sim 差仅 0.09）。必须先减去库均值。
    这里返回**未归一化的原始 CLS**，由调用方在库级别做中心化+归一化
    （见 encode_set / center_normalize）。
    """
    import torch
    from PIL import Image

    _load(model_size)
    img = Image.open(path).convert("RGB")
    w, h = img.size
    s = min(w, h)
    img = img.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2))
    img = img.resize((size, size), Image.BICUBIC)
    x = torch.from_numpy(np.asarray(img, dtype=np.float32) / 255.0)
    x = x.permute(2, 0, 1)
    mean = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)
    x = ((x - mean) / std).unsqueeze(0)
    with torch.no_grad():
        # forward_features 不含最终 LayerNorm！必须过 m.norm（否则判别力≈0）
        # 取 CLS token（第0位），register 在 1..4，patch 从 5 起
        f = _model.forward_features(x)
        cls = f[:, 0, :]
        if hasattr(_model, "norm") and _model.norm is not None:
            cls = _model.norm(cls)
        v = cls.squeeze(0).numpy().astype(np.float32)
    return v


def center_normalize(G: np.ndarray, Q: np.ndarray | None = None):
    """库级中心化 + 归一化：减去库均值（共同分量），再 L2 归一化。

    返回 (G_norm, Q_norm, mu)。Q 用同一个 mu（关键：不能各算各的均值）。
    """
    mu = G.mean(0, keepdims=True)
    Gn = G - mu
    Gn = Gn / (np.linalg.norm(Gn, axis=1, keepdims=True) + 1e-8)
    if Q is None:
        return Gn, mu
    Qn = Q - mu
    Qn = Qn / (np.linalg.norm(Qn, axis=1, keepdims=True) + 1e-8)
    return Gn, Qn, mu
