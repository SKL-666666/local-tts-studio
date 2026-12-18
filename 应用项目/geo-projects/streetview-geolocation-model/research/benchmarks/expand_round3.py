"""第三轮: 6顽固零覆盖国, 用次级城市/农村点多点快试。"""
import json,os,sys,collections,urllib.parse,urllib.request,time
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from expand_gallery import IMG_DIR, GALLERY_JSON
API="https://api.kartaview.org/2.0/photo/"
# 每国多个次级城市坐标(首都不行换第二城)
MANY={
 "Colombia":[(6.2442,-75.5812),(3.4516,-76.5320),(4.5709,-74.2973),(7.1193,-73.1227),(8.0000,-73.0000)],
 "Egypt":[(31.2001,29.9187),(30.0000,31.2000),(29.9792,31.1342),(31.2000,29.9000),(30.0444,31.2400)],
 "Georgia":[(41.7151,44.8271),(41.7200,44.8300),(41.7000,44.8200),(42.2679,42.6760)],
 "Indonesia":[(-6.2088,106.8456),(-7.7956,110.3695),(-6.9175,107.6191),(-5.1477,119.4327),(-0.7893,113.9213)],
 "Peru":[(-12.0464,-77.0428),(-16.4090,-71.5375),(-13.5319,-71.9675),(-9.9250,-75.0000),(-5.1945,-80.6328)],
 "South Africa":[(-26.2041,28.0473),(-33.9249,18.4241),(-29.8587,31.0218),(-25.7479,28.2293),(-33.9258,18.4232)],
}
def get(lat,lon):
    q=urllib.parse.urlencode({"lat":lat,"lng":lon,"radius":300,"page":1,"itemsPerPage":12})
    try:
        with urllib.request.urlopen(f"{API}?{q}",timeout=18) as r: d=json.load(r)
        return (d.get("result") or {}).get("data") or []
    except Exception: return []
def main():
    g=json.load(open(GALLERY_JSON,encoding='utf-8'))
    have=collections.Counter(x['country'] for x in g)
    added=[]
    for country,coords in MANY.items():
        if have.get(country,0)>0: continue
        got=0
        for lat,lon in coords:
            if got>=4: break
            for ph in get(lat,lon):
                if got>=4: break
                u=ph.get("imageProcUrl")
                if not u: continue
                try:
                    with urllib.request.urlopen(u,timeout=22) as ir: c=ir.read()
                    if len(c)<20000: continue
                    fn=f"exp3_{country.replace(' ','')}_{ph.get('id',f'{lat}_{lon}')}.jpg"
                    open(os.path.join(IMG_DIR,fn),'wb').write(c)
                    added.append({"file":fn,"country":country,"city":""}); got+=1
                except Exception: continue
            time.sleep(0.6)
        print(f'  {country}: +{got}',flush=True)
    g.extend(added)
    json.dump(g,open(GALLERY_JSON,'w',encoding='utf-8'),ensure_ascii=False,indent=1)
    have2=collections.Counter(x['country'] for x in g)
    print(f'\n第三轮 +{len(added)}，总计 {len(g)} 张 / {len(have2)} 国')
    print('仍零:',[c for c in MANY if have2.get(c,0)==0])
main()
