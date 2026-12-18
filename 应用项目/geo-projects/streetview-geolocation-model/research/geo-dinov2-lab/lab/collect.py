"""KartaView 数据采集器：按国家坐标点抓原图 → 带国家标签入种子库。

设计要点
--------
1. **标签来源**：从"某国的坐标点"抓到的图，国家标签 = 该坐标点所属国（市中心点必在境内）。
2. **原图**：用 imageProcUrl（处理后的原图），**不用缩略图**（200x150 会毁特征）。
3. **去重**：md5 去重（跨轮次 + 跨国家），避免重复入库。
4. **多样性**：每国多坐标点 + 每点取多张（默认 3），从序列不同 index 取。
5. **健壮**：UA/Referer 头、重试、跳过 archived（URL 为空）、跳过过小图(<20KB)。

目标：把种子库从 189 张扩到 ~500，覆盖 geo_points 里的 ~80 国。
按"测试集无参考的国家优先"分配（priority 参数控制）。
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import time
import urllib.parse
import urllib.request

from . import dataset, paths
from .geo_points import COUNTRY_POINTS

API = "https://api.kartaview.org/2.0/photo/"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

# 测试集完全无参考的国家 → 最高优先级（直接提升 holdout 覆盖率）
PRIORITY = {
    "Colombia", "Egypt", "Ethiopia", "Georgia", "Iran", "Kyrgyzstan",
    "Madagascar", "Namibia", "Papua New Guinea", "Peru", "South Africa",
}


def _get(url: str, referer: str | None = None, tries: int = 3) -> bytes | None:
    for i in range(tries):
        try:
            h = {"User-Agent": UA}
            if referer:
                h["Referer"] = referer
            req = urllib.request.Request(url, headers=h)
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.read()
        except Exception:
            time.sleep(1.0 + i * 1.5)
    return None


def _query_photos(lat: float, lng: float, radius: int = 300) -> list[dict]:
    qs = urllib.parse.urlencode({"lat": lat, "lng": lng, "radius": radius})
    raw = _get(f"{API}?{qs}", referer="https://kartaview.org/")
    if not raw:
        return []
    try:
        d = json.loads(raw)
    except Exception:
        return []
    return (d.get("result") or {}).get("data") or []


def _is_good_jpeg(b: bytes | None) -> bool:
    if not b or len(b) < 20_000:
        return False
    return b[:2] == b"\xff\xd8" and b[-2:] == b"\xff\xd9"


def _md5(b: bytes) -> str:
    return hashlib.md5(b).hexdigest()


def _order_points(country: str, seed_by_country: dict[str, int],
                  per_country: int) -> list[tuple[float, float]]:
    """优先补稀有国家：无参考 > 参考少 > 其他。返回该国坐标点（打散顺序）。"""
    pts = COUNTRY_POINTS[country]
    have = seed_by_country.get(country, 0)
    # 参考少的国家，点数用满；参考多的国家只用前 1 个点（省请求）
    if have == 0:
        return pts
    if have < per_country:
        return pts
    return pts[:1]


def collect(per_country: int = 6, target_total: int = 500,
            max_requests: int = 4000, delay: float = 0.35,
            dry_run: bool = False) -> dict:
    """采集到种子库达到 target_total 或国家数满意为止。

    per_country: 每国目标张数（稀有国优先吃满）
    返回 {added, seed_total, countries, per_country_final}
    """
    rows = dataset.seed()
    existing_md5 = {r["md5"] for r in rows}
    by_country: dict[str, int] = {}
    for r in rows:
        by_country[r["country"]] = by_country.get(r["country"], 0) + 1

    # 国家顺序：无参考(测试集缺口) → 覆盖少 → 其余
    def sort_key(c: str):
        return (0 if c in PRIORITY else 1, by_country.get(c, 0), c)

    order = sorted(COUNTRY_POINTS, key=sort_key)
    added = 0
    requests = 0
    os.makedirs(paths.SEED_IMG, exist_ok=True)

    for country in order:
        if len(rows) >= target_total or requests >= max_requests:
            break
        have = by_country.get(country, 0)
        if have >= per_country and country not in PRIORITY:
            continue
        need = max(0, per_country - have)
        if need == 0 and country in PRIORITY:
            need = per_country          # 缺口国吃满
        if need == 0:
            continue

        got = 0
        for lat, lng in _order_points(country, by_country, per_country):
            if got >= need or len(rows) >= target_total:
                break
            photos = _query_photos(lat, lng)
            requests += 1
            # 跳过 archived(无 URL) + 取原图，按序列 index 打散保证视角多样
            usable = [p for p in photos if p.get("imageProcUrl")]
            usable.sort(key=lambda p: int(p.get("sequenceIndex") or 0))
            # 每点最多取 3 张（多点保证多样性）
            for p in usable[:3]:
                if got >= need or len(rows) >= target_total:
                    break
                if requests > max_requests:
                    break
                img = _get(p["imageProcUrl"], referer="https://kartaview.org/")
                requests += 1
                if not _is_good_jpeg(img):
                    continue
                h = _md5(img)
                if h in existing_md5:
                    continue
                # 二次校验：不得与测试集内容重复
                if h in _test_md5():
                    continue
                if dry_run:
                    got += 1
                    continue
                idx = len(rows)
                fn = f"kv_{idx:04d}_{country.replace(' ', '')}_{p.get('id', 'x')}.jpg"
                dst = os.path.join(paths.SEED_IMG, fn)
                with open(dst, "wb") as f:
                    f.write(img)
                row = {"file": fn, "country": country, "city": "",
                       "md5": h, "src": "kartaview",
                       "lat": float(p.get("lat") or 0),
                       "lng": float(p.get("lng") or 0),
                       "photo_id": str(p.get("id") or "")}
                rows.append(row)
                existing_md5.add(h)
                by_country[country] = by_country.get(country, 0) + 1
                got += 1
                added += 1
            time.sleep(delay)

    # 写回 meta
    dataset.write_seed(rows)
    final_countries = sorted(by_country)
    return {
        "added": added,
        "seed_total": len(rows),
        "countries": len(final_countries),
        "requests": requests,
        "per_country_final": dict(sorted(by_country.items(), key=lambda x: -x[1])[:15]),
    }


_test_md5_cache: set | None = None


def _test_md5() -> set:
    global _test_md5_cache
    if _test_md5_cache is None:
        _test_md5_cache = {r["md5"] for r in dataset.test()}
    return _test_md5_cache


if __name__ == "__main__":
    import sys
    target = int(sys.argv[1]) if len(sys.argv) > 1 else 500
    print(json.dumps(collect(target_total=target), ensure_ascii=False, indent=2))
