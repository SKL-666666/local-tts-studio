"""DINOv2 图库扩充：覆盖41个谷歌街景国家，目标~200张。
KartaView radius<=300（API限制），每国2-3个城市坐标点，多点重试。
拉 imageProcUrl 原图（非缩略图）。追加到 backend/data/dinov2_gallery/images/ + gallery.json。
"""
import json
import os
import time
import urllib.parse
import urllib.request

API = "https://api.kartaview.org/2.0/photo/"
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
GALLERY_DIR = os.path.join(ROOT, "street-geolocator-streetclip", "backend",
                           "data", "dinov2_gallery")
IMG_DIR = os.path.join(GALLERY_DIR, "images")
GALLERY_JSON = os.path.join(ROOT, "street-geolocator-streetclip", "backend",
                            "app", "retrieval", "gallery.json")
os.makedirs(IMG_DIR, exist_ok=True)

# 41国 × 2-3个城市坐标点（市中心，KartaView城市覆盖最好）
COUNTRY_POINTS = {
    "Argentina": [(-34.6037, -58.3816), (-31.4201, -64.1888)],
    "Australia": [(-33.8688, 151.2093), (-37.8136, 144.9631)],
    "Austria": [(48.2082, 16.3738)],
    "Bolivia": [(-16.5000, -68.1500), (-17.7800, -63.1800)],
    "Brazil": [(-23.5505, -46.6333), (-22.9068, -43.1729)],
    "Canada": [(43.6532, -79.3832), (45.5017, -73.5673)],
    "Chile": [(-33.4489, -70.6693), (-33.4500, -70.6500)],
    "Colombia": [(4.7110, -74.0721), (6.2442, -75.5812)],
    "Czechia": [(50.0755, 14.4378), (49.1951, 16.6068)],
    "Egypt": [(30.0444, 31.2357), (31.2001, 29.9187)],
    "Finland": [(60.1699, 24.9384)],
    "France": [(48.8566, 2.3522), (45.7640, 4.8357)],
    "Georgia": [(41.7151, 44.8271)],
    "Germany": [(52.5200, 13.4050), (48.1351, 11.5820)],
    "Hungary": [(47.4979, 19.0402)],
    "Iceland": [(64.1466, -21.9426)],
    "India": [(28.6139, 77.2090), (19.0760, 72.8777)],
    "Indonesia": [(-6.2088, 106.8456), (-7.7956, 110.3695)],
    "Ireland": [(53.3498, -6.2603)],
    "Italy": [(41.9028, 12.4964), (45.4642, 9.1900)],
    "Japan": [(35.6762, 139.6503), (34.6937, 135.5023)],
    "Jordan": [(31.9539, 35.9106)],
    "Kenya": [(-1.2921, 36.8219)],
    "Mexico": [(19.4326, -99.1332), (20.6597, -103.3496)],
    "Mongolia": [(47.8864, 106.9057)],
    "Morocco": [(33.5731, -7.5898), (31.6295, -7.9811)],
    "New Zealand": [(-36.8485, 174.7633), (-41.2866, 174.7756)],
    "Norway": [(59.9139, 10.7522)],
    "Peru": [(-12.0464, -77.0428)],
    "Poland": [(52.2297, 21.0122), (50.0647, 19.9450)],
    "Portugal": [(38.7223, -9.1393)],
    "Russia": [(55.7558, 37.6173), (59.9311, 30.3609)],
    "South Africa": [(-26.2041, 28.0473), (-33.9249, 18.4241)],
    "Spain": [(40.4168, -3.7038), (41.3874, 2.1686)],
    "Sweden": [(59.3293, 18.0686), (57.7089, 11.9746)],
    "Thailand": [(13.7563, 100.5018), (18.7883, 98.9853)],
    "Turkey": [(41.0082, 28.9784), (39.9334, 32.8597)],
    "Ukraine": [(50.4501, 30.5234)],
    "United Kingdom": [(51.5074, -0.1278), (53.4808, -2.2426)],
    "United States": [(40.7128, -74.0060), (34.0522, -118.2437)],
    "Vietnam": [(21.0278, 105.8342), (10.8231, 106.6297)],
}
TARGET_PER_COUNTRY = 4  # 每国目标张数


def fetch_country(country, coords):
    """拉一国的原图，最多 target 张，跨坐标点分配。"""
    got = []
    for lat, lon in coords:
        if len(got) >= TARGET_PER_COUNTRY:
            break
        q = urllib.parse.urlencode({"lat": lat, "lng": lon, "radius": 300,
                                    "page": 1, "itemsPerPage": 12})
        try:
            with urllib.request.urlopen(f"{API}?{q}", timeout=20) as r:
                data = json.load(r)
            photos = (data.get("result") or {}).get("data") or []
        except Exception:
            time.sleep(2)
            continue
        for ph in photos:
            if len(got) >= TARGET_PER_COUNTRY:
                break
            url = ph.get("imageProcUrl")
            if not url:
                continue
            try:
                with urllib.request.urlopen(url, timeout=25) as ir:
                    content = ir.read()
                if len(content) < 20000:  # 原图应>20KB
                    continue
                # 唯一文件名
                idx = ph.get("id", f"{lat}_{lon}_{len(got)}")
                fn = f"exp_{country.replace(' ', '')}_{idx}.jpg"
                path = os.path.join(IMG_DIR, fn)
                with open(path, "wb") as f:
                    f.write(content)
                got.append({"file": fn, "country": country, "city": ""})
            except Exception:
                continue
        time.sleep(0.8)
    return got


def main():
    gallery = json.load(open(GALLERY_JSON, encoding="utf-8"))
    have = {}
    for g in gallery:
        have.setdefault(g["country"], 0)
        have[g["country"]] += 1

    added = []
    stats = {}
    for country, coords in COUNTRY_POINTS.items():
        if have.get(country, 0) >= TARGET_PER_COUNTRY:
            stats[country] = f"skip(已有{have[country]})"
            continue
        need = TARGET_PER_COUNTRY - have.get(country, 0)
        rows = fetch_country(country, coords)
        added.extend(rows)
        stats[country] = f"+{len(rows)}"
        print(f"  {country}: {stats[country]}", flush=True)

    # 合并 gallery.json
    gallery.extend(added)
    json.dump(gallery, open(GALLERY_JSON, "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    n_c = len(set(g["country"] for g in gallery))
    print(f"\n新增 {len(added)} 张，图库总计 {len(gallery)} 张 / {n_c} 国")
    # 覆盖检查
    test49 = set(json.load(open(os.path.join(
        HERE, "bench_final", "categories.json"), encoding="utf-8")).values())
    missing = test49 - set(g["country"] for g in gallery)
    print(f"测试49国中图库未覆盖: {sorted(missing)}")


if __name__ == "__main__":
    main()
