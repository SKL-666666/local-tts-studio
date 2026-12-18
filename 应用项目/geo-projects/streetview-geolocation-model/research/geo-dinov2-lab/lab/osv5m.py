"""OSV-5M 数据接入：从 test.csv 元数据 + zip 包按需抽取场景均衡的种子图。

设计（控存储）：
1. 元数据 test.csv（116MB）本地缓存 → 已在 data/cache/osv5m_test.csv
2. zip 图片包按需下载（453MB~2.2GB），**只抽配额内的图**，抽完即删 zip
3. 每国配额按 **land_cover 均衡抽样**（保证城市/荒野/道路多场景），
   而非简单随机（随机会偏向数据多的场景）
4. 图片名 = CSV 的 id → 直接关联 country/land_cover/city/lat/lng 标签

目标：重点国（holdout 46国）每个 6~10 张、land_cover 覆盖全，补足种子到 ~800。
"""
from __future__ import annotations

import csv
import io
import os
import random
import time
import urllib.request
import zipfile

from . import dataset, paths

HF = "https://hf-mirror.com/datasets/osv5m/osv5m/resolve/main"
CSV_URL = f"{HF}/test.csv"
_op = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 直连，不走代理（代理会封hf-mirror）

# holdout 的 46 个国家（ISO alpha-2，OSV-5M 用这个）
PRIORITY_ISO = {
    "AR", "AT", "AU", "BO", "BR", "CA", "CH", "CL", "CO", "CR", "CZ", "DE",
    "DK", "EG", "ES", "ET", "FI", "FR", "GB", "GR", "GT", "HU", "ID", "IE",
    "IN", "IS", "IT", "JP", "KE", "KZ", "LK", "MA", "MN", "MX", "NG", "NI",
    "NL", "NO", "NZ", "PE", "PL", "PT", "RS", "SE", "SI", "SK", "TH", "TR",
    "UA", "US", "UY", "VN", "ZA",
}
# ISO alpha-2 → 我们种子库用的英文国名
ISO2NAME = {
    "AR": "Argentina", "AT": "Austria", "AU": "Australia", "BO": "Bolivia",
    "BR": "Brazil", "CA": "Canada", "CH": "Switzerland", "CL": "Chile",
    "CO": "Colombia", "CR": "Costa Rica", "CZ": "Czechia", "DE": "Germany",
    "DK": "Denmark", "EG": "Egypt", "ES": "Spain", "ET": "Ethiopia",
    "FI": "Finland", "FR": "France", "GB": "United Kingdom", "GR": "Greece",
    "GT": "Guatemala", "HU": "Hungary", "ID": "Indonesia", "IE": "Ireland",
    "IN": "India", "IS": "Iceland", "IT": "Italy", "JP": "Japan",
    "KE": "Kenya", "KZ": "Kazakhstan", "LK": "Sri Lanka", "MA": "Morocco",
    "MN": "Mongolia", "MX": "Mexico", "NG": "Nigeria", "NI": "Nicaragua",
    "NL": "Netherlands", "NO": "Norway", "NZ": "New Zealand", "PE": "Peru",
    "PL": "Poland", "PT": "Portugal", "RS": "Serbia", "SE": "Sweden",
    "SI": "Slovenia", "SK": "Slovakia", "TH": "Thailand", "TR": "Turkey",
    "UA": "Ukraine", "US": "United States", "UY": "Uruguay", "VN": "Vietnam",
    "ZA": "South Africa",
    # 补全：测试集里 OSV 有数据但原表缺的国
    "GE": "Georgia", "IR": "Iran", "MG": "Madagascar", "PG": "Papua New Guinea",
    "TZ": "Tanzania", "CD": "DR Congo", "CI": "Ivory Coast", "SN": "Senegal",
    "GH": "Ghana", "TN": "Tunisia", "DZ": "Algeria", "UG": "Uganda",
    "RW": "Rwanda", "ZM": "Zambia", "ZW": "Zimbabwe", "BW": "Botswana",
    "MZ": "Mozambique", "AO": "Angola", "CM": "Cameroon", "SD": "Sudan",
    "QA": "Qatar", "KW": "Kuwait", "BH": "Bahrain", "OM": "Oman",
    "JO": "Jordan", "LB": "Lebanon", "IQ": "Iraq", "SY": "Syria",
    "MM": "Myanmar", "KH": "Cambodia", "LA": "Laos", "NP": "Nepal",
    "BD": "Bangladesh", "PK": "Pakistan", "MY": "Malaysia", "PH": "Philippines",
    "SG": "Singapore", "BN": "Brunei", "MN": "Mongolia", "GE": "Georgia",
    "AM": "Armenia", "AZ": "Azerbaijan", "CY": "Cyprus", "MT": "Malta",
    "LU": "Luxembourg", "EE": "Estonia", "LV": "Latvia", "LT": "Lithuania",
    "BY": "Belarus", "MD": "Moldova", "AL": "Albania", "MK": "North Macedonia",
    "ME": "Montenegro", "BA": "Bosnia and Herzegovina", "HR": "Croatia",
    "BG": "Bulgaria", "RO": "Romania", "SK": "Slovakia", "SI": "Slovenia",
    "JE": "Jamaica", "PA": "Panama", "DO": "Dominican Republic",
    "TT": "Trinidad and Tobago", "FJ": "Fiji", "PG": "Papua New Guinea",
}


def _ensure_csv() -> str:
    p = os.path.join(paths.DATA, "cache", "osv5m_test.csv")
    if os.path.exists(p) and os.path.getsize(p) > 100_000_000:
        return p
    os.makedirs(os.path.dirname(p), exist_ok=True)
    for i in range(6):
        try:
            req = urllib.request.Request(CSV_URL, headers={"User-Agent": "Mozilla/5.0"})
            with _op.open(req, timeout=90) as r, open(p, "wb") as f:
                f.write(r.read())
            return p
        except Exception:
            time.sleep(5)
    raise RuntimeError("OSV-5M test.csv 下载失败")


def load_meta() -> list[dict]:
    p = _ensure_csv()
    with open(p, encoding="utf-8", errors="ignore") as f:
        return list(csv.DictReader(f))


def plan(per_country: int = 8, meta: list[dict] | None = None) -> dict[str, list[dict]]:
    """按国家 × land_cover 均衡抽样，返回 {iso2: [row,...]}。

    每国抽 per_country 张：优先覆盖不同 land_cover（场景多样），
    同 land_cover 内随机（区域多样）。
    """
    if meta is None:
        meta = load_meta()
    existing = dataset.seed()
    have = {}
    for r in existing:
        # 种子里已是英文名 → 反查 ISO
        for iso, nm in ISO2NAME.items():
            if nm == r["country"]:
                have[iso] = have.get(iso, 0) + 1
    by: dict[str, dict[str, list[dict]]] = {}
    for r in meta:
        c = r.get("country", "")
        if c not in PRIORITY_ISO:
            continue
        lc = r.get("land_cover", "?")
        by.setdefault(c, {}).setdefault(lc, []).append(r)

    plan_out: dict[str, list[dict]] = {}
    rng = random.Random(42)
    for iso in PRIORITY_ISO:
        need = per_country - have.get(iso, 0)
        if need <= 0 or iso not in by:
            continue
        lcs = sorted(by[iso].keys())
        rng.shuffle(lcs)
        picked: list[dict] = []
        # 轮转每个 land_cover 取 1 张（场景均衡），取满 need 为止
        round_i = 0
        while len(picked) < need and round_i < 20:
            got_any = False
            for lc in lcs:
                if len(picked) >= need:
                    break
                pool = by[iso][lc]
                if pool:
                    row = pool.pop(rng.randrange(len(pool)))
                    picked.append(row)
                    got_any = True
            if not got_any:
                break
            round_i += 1
        plan_out[iso] = picked
    return plan_out


def _download_zip(idx: int) -> str | None:
    """下载第 idx 个 test zip 到临时目录（抽完要删）。"""
    url = f"{HF}/images/test/{idx:02d}.zip"
    dest = os.path.join(os.environ.get("TEMP", "/tmp"), f"osv5m_{idx:02d}.zip")
    if os.path.exists(dest) and os.path.getsize(dest) > 1_000_000:
        return dest
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with _op.open(req, timeout=180) as r, open(dest, "wb") as f:
            while True:
                c = r.read(1 << 20)
                if not c:
                    break
                f.write(c)
        return dest
    except Exception:
        return None


def collect(per_country: int = 8, keep_zips: bool = False) -> dict:
    """按 plan 抽取图片入种子库。控存储：zip 用完即删（keep_zips=False）。"""
    import hashlib
    from . import dataset as ds

    reset()
    plan_out = plan(per_country)
    # 需要的图 id → (iso, row)
    all_want = {r["id"]: (iso, r) for iso, rows in plan_out.items() for r in rows}
    if not all_want:
        return {"added": 0, "note": "无需新增", "seed_total": len(ds.seed())}

    test_md5 = {t["md5"] for t in ds.test()}
    extracted = 0
    for zidx in range(5):
        remaining = {i: v for i, v in all_want.items() if i not in _got_ids}
        if not remaining:
            break
        zp = _download_zip(zidx)
        if not zp:
            continue
        try:
            with zipfile.ZipFile(zp) as zf:
                for n in zf.namelist():
                    if not n.endswith(".jpg"):
                        continue
                    img_id = os.path.basename(n)[:-4]
                    if img_id not in remaining:
                        continue
                    iso, row = remaining[img_id]
                    data = zf.read(n)
                    if len(data) < 20_000:
                        continue
                    h = hashlib.md5(data).hexdigest()
                    if h in test_md5:          # 不污染测试集
                        continue
                    country = ISO2NAME.get(iso, iso)
                    fn = f"osv_{len(_got_ids):04d}_{iso}_{img_id[:10]}.jpg"
                    dst = os.path.join(paths.SEED_IMG, fn)
                    with open(dst, "wb") as f:
                        f.write(data)
                    _got_ids.add(img_id)
                    _pending_rows.append({
                        "file": fn, "country": country, "city": row.get("city", ""),
                        "md5": h, "src": "osv5m", "land_cover": row.get("land_cover", ""),
                        "lat": float(row.get("latitude") or 0),
                        "lng": float(row.get("longitude") or 0),
                        "photo_id": img_id,
                    })
                    extracted += 1
        finally:
            if not keep_zips and os.path.exists(zp):
                try:
                    os.remove(zp)
                except OSError:
                    pass

    if _pending_rows:
        rows = ds.seed() + _pending_rows
        seen: set[str] = set()
        clean = []
        for r in rows:
            if r["md5"] in seen:
                continue
            seen.add(r["md5"])
            clean.append(r)
        ds.write_seed(clean)
    return {"added": extracted, "seed_total": len(ds.seed())}


# 模块级状态（单次采集内共享）
_got_ids: set[str] = set()
_pending_rows: list[dict] = []


def reset():
    _got_ids.clear()
    _pending_rows.clear()


if __name__ == "__main__":
    import json
    reset()
    print(json.dumps(collect(), ensure_ascii=False, indent=2))
