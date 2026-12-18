"""数据层：构建种子库与独立测试集，强制去污染。

原则
----
1. 测试集（holdout）与种子库**内容级零重复**（md5），否则"检索命中"是作弊。
2. 每张图必须有国家标签（缺标签的图不入库）。
3. 记录数据来源与规模到 manifest.json，供回溯。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from typing import Iterable

from . import paths


def md5_file(path: str) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _ensure(p: str) -> str:
    os.makedirs(os.path.dirname(p) if os.path.splitext(p)[1] else p, exist_ok=True)
    return p


def _load_json(p: str):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _dump_json(p: str, obj) -> None:
    _ensure(p)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1, sort_keys=True)


def build(force: bool = False) -> dict:
    """从主项目复制种子库与测试集，去污染，写 meta/manifest。"""
    if os.path.exists(paths.SEED_META) and not force:
        return _load_json(paths.SEED_META)

    # --- 1. 种子库：主项目 189 张带标签参考图 ---
    gallery = _load_json(paths.SRC_GALLERY_JSON)  # [{file, country, city}]
    _ensure(paths.SEED_IMG)
    seed: list[dict] = []
    for row in gallery:
        src = os.path.join(paths.SRC_GALLERY_IMG, row["file"])
        if not os.path.exists(src):
            continue
        dst = os.path.join(paths.SEED_IMG, row["file"])
        if not os.path.exists(dst):
            shutil.copy2(src, dst)
        seed.append({
            "file": row["file"],
            "country": row["country"],
            "city": row.get("city", ""),
            "md5": md5_file(dst),
            "src": "main-gallery",
        })

    # --- 2. 测试集：89 张带真值，剔除与种子内容重复的 ---
    gt = _load_json(paths.SRC_GT)
    cat = _load_json(paths.SRC_CAT)
    seed_md5 = {r["md5"] for r in seed}
    _ensure(paths.TEST_DIR)
    test: list[dict] = []
    removed: list[str] = []
    for fname, country in sorted(gt.items()):
        src = os.path.join(paths.SRC_BENCH, fname)
        if not os.path.exists(src):
            continue
        if md5_file(src) in seed_md5:
            removed.append(fname)          # 内容级污染 → 不进测试集
            continue
        dst = os.path.join(paths.TEST_DIR, fname)
        if not os.path.exists(dst):
            shutil.copy2(src, dst)
        c = cat.get(fname, {})
        test.append({
            "file": fname,
            "country": country,
            "cat": c.get("cat", ""),
            "md5": md5_file(dst),
            "src": c.get("src", ""),
        })

    seed_countries = sorted({r["country"] for r in seed})
    test_countries = sorted({r["country"] for r in test})
    manifest = {
        "seed_count": len(seed),
        "seed_countries": len(seed_countries),
        "test_count": len(test),
        "test_countries": len(test_countries),
        "contaminated_removed": removed,
        "test_covered_by_seed": sum(1 for r in test if r["country"] in set(seed_countries)),
        "note": "holdout 与 seed 内容级零重复（md5）",
    }

    _dump_json(paths.SEED_META, seed)
    _dump_json(paths.TEST_META, test)
    _dump_json(paths.MANIFEST, manifest)
    return manifest


def seed() -> list[dict]:
    if not os.path.exists(paths.SEED_META):
        build()
    return _load_json(paths.SEED_META)


def test() -> list[dict]:
    if not os.path.exists(paths.TEST_META):
        build()
    return _load_json(paths.TEST_META)


def assert_no_contamination() -> None:
    """回归：测试集与种子库不得有任何 md5 交集。"""
    s = {r["md5"] for r in seed()}
    t = {r["md5"] for r in test()}
    bad = s & t
    if bad:
        raise AssertionError(f"测试集与种子库存在 {len(bad)} 张内容重复")


def write_seed(rows: list[dict]) -> None:
    """直接写回种子库 meta（供采集器批量追加后落盘）。"""
    _dump_json(paths.SEED_META, rows)


def add_to_seed(image_path: str, country: str, city: str = "",
                note: str = "", origin: str = "correction") -> dict:
    """自我进化：把一张带标准答案的图追加进种子库（幂等）。"""
    rows = seed()
    h = md5_file(image_path)
    for r in rows:
        if r["md5"] == h:
            return r                            # 已存在 → 不重复入库
    os.makedirs(paths.SEED_IMG, exist_ok=True)
    base = os.path.basename(image_path)
    dst = os.path.join(paths.SEED_IMG, f"evo_{len(rows):04d}_{base}")
    if os.path.abspath(image_path) != os.path.abspath(dst):
        shutil.copy2(image_path, dst)
    row = {"file": os.path.basename(dst), "country": country, "city": city,
           "md5": h, "src": origin, "note": note}
    rows.append(row)
    _dump_json(paths.SEED_META, rows)
    return row


if __name__ == "__main__":
    print(json.dumps(build(force=True), ensure_ascii=False, indent=2))
