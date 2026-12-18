"""补第二轮: 11零覆盖国 + 6薄国, 换更密集坐标点。"""
import json,os,sys,time,urllib.parse,urllib.request
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from expand_gallery import fetch_country, IMG_DIR, GALLERY_JSON

# 备选更密坐标点(多点、知名城市)
RETRY = {
    "Canada": [(43.6532,-79.3832),(45.5017,-73.5673),(51.0447,-114.0719),(49.2827,-123.1207),(45.5019,-73.5674),(53.5461,-113.4938)],
    "Colombia": [(4.7110,-74.0721),(6.2442,-75.5812),(3.4516,-76.5320),(7.1193,-73.1227)],
    "Egypt": [(30.0444,31.2357),(31.2001,29.9187),(30.0000,31.2000),(31.2000,29.9200)],
    "Finland": [(60.1699,24.9384),(60.1700,24.9400),(60.4518,22.2666),(61.4978,23.7610)],
    "Georgia": [(41.7151,44.8271),(41.7200,44.8000),(41.7000,44.8000)],
    "India": [(28.6139,77.2090),(19.0760,72.8777),(28.6100,77.2100),(17.3850,78.4867),(13.0827,80.2707)],
    "Indonesia": [(-6.2088,106.8456),(-7.7956,110.3695),(-6.2000,106.8500),(-6.9175,107.6191)],
    "Japan": [(35.6762,139.6503),(34.6937,135.5023),(35.1815,136.9066),(34.6900,135.5000),(35.0116,135.7681)],
    "Kenya": [(-1.2921,36.8219),(-1.3000,36.8200),(-4.0435,39.6682)],
    "Peru": [(-12.0464,-77.0428),(-12.0500,-77.0400),(-16.4090,-71.5375)],
    "South Africa": [(-26.2041,28.0473),(-33.9249,18.4241),(-26.2000,28.0500),(-29.8587,31.0218)],
    "Argentina": [(-34.6037,-58.3816),(-31.4201,-64.1888),(-34.6100,-58.4000)],
    "Chile": [(-33.4489,-70.6693),(-33.4400,-70.6500),(-33.4500,-70.6400)],
    "Ireland": [(53.3498,-6.2603),(53.3500,-6.2600),(51.8985,-8.4756)],
    "Mongolia": [(47.8864,106.9057),(47.9000,106.9100),(48.0000,97.0000)],
    "Portugal": [(38.7223,-9.1393),(38.7100,-9.1400),(41.1579,-8.6291)],
    "Sweden": [(59.3293,18.0686),(57.7089,11.9746),(59.3300,18.0700)],
}

def main():
    g=json.load(open(GALLERY_JSON,encoding='utf-8'))
    import collections
    have=collections.Counter(x['country'] for x in g)
    added=[]
    for country,coords in RETRY.items():
        if have.get(country,0)>=4:
            print(f'  {country}: skip(已有{have[country]})'); continue
        rows=fetch_country(country,coords)
        added.extend(rows)
        print(f'  {country}: +{len(rows)} (总{have.get(country,0)+len(rows)})',flush=True)
    g.extend(added)
    json.dump(g,open(GALLERY_JSON,'w',encoding='utf-8'),ensure_ascii=False,indent=1)
    have2=collections.Counter(x['country'] for x in g)
    print(f'\n第二轮新增 {len(added)}，图库总计 {len(g)} 张 / {len(have2)} 国')
    targets=list(RETRY.keys())
    still=[c for c in targets if have2.get(c,0)==0]
    print('仍零覆盖:',still)
main()
