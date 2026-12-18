"""Step8: 小米 mimo-v2.6-flash 视觉测国家级+城市级精度。
Key只在环境变量, 不入库。"""
import urllib.request,json,os,base64,re,time
KEY=os.environ.get('MIMO_KEY')
BASE='https://api.xiaomimimo.com/v1/chat/completions'
def norm(s):
    n=(s or '').strip().lower()
    return {"czech republic":"czechia","usa":"united states","uk":"united kingdom",
            "u.s.":"united states","the united states":"united states"}.get(n,n)
def ask(img_path,question,max_tok=400):
    b64=base64.b64encode(open(img_path,'rb').read()).decode()
    payload={'model':'mimo-v2.6-flash','max_tokens':max_tok,
     'messages':[{'role':'user','content':[
       {'type':'text','text':question},
       {'type':'image_url','image_url':{'url':f'data:image/jpeg;base64,{b64}'}}]}]}
    req=urllib.request.Request(BASE,data=json.dumps(payload).encode(),
      headers={'Authorization':f'Bearer {KEY}','Content-Type':'application/json'})
    t0=time.time()
    try:
        with urllib.request.urlopen(req,timeout=45) as r: d=json.load(r)
        return d['choices'][0]['message']['content'], time.time()-t0
    except Exception as e:
        return f'ERR:{type(e).__name__}', time.time()-t0
def main():
    # ---- 国家级: bench_final 89张 ----
    cats=json.load(open('bench_final/categories.json',encoding='utf-8'))
    nat_ok=nat_n=0; times=[]
    print('=== 国家级 (bench_final 89张) ===')
    for fn,meta in sorted(cats.items()):
        truth=meta['country']
        ans,dt=ask('bench_final/'+fn,
            '这张街景照片拍摄于哪个国家? 只输出国家英文名, 不要其他。')
        times.append(dt); nat_n+=1
        pred=ans.strip().split('\n')[-1].strip()
        # 宽松匹配: 包含真值关键词
        hit = norm(truth) in norm(pred) or norm(pred) in norm(truth) or norm(truth)==norm(pred)
        if hit: nat_ok+=1
        else: print(f'  [miss] {fn[:28]}: 真值={truth} 答={pred[:40]}')
    print(f'国家级: {nat_ok}/{nat_n} = {100*nat_ok/nat_n:.1f}% | 平均{sum(times)/len(times):.1f}s/张')
    # ---- 城市级: eval_kartaview 32张(端到端) ----
    EVAL='../street-geolocator-streetclip/backend/data/eval_kartaview'
    rows=json.load(open(EVAL+'/metadata.json',encoding='utf-8'))
    c_ok=c_n=0; ctimes=[]
    print('=== 城市级 (eval_kartaview 32张, 端到端) ===')
    for r in rows:
        fp=os.path.join(EVAL,os.path.basename(r['file']))
        if not os.path.exists(fp): continue
        truth_city=r['city']; truth_country=r['country']
        ans,dt=ask(fp,'这张街景照片拍摄于哪个国家和哪个城市? 最后一行只输出: 国家 | 城市')
        ctimes.append(dt); c_n+=1
        line=ans.strip().split('\n')[-1].strip()
        parts=re.split(r'[|\,，/]+',line)
        pc=parts[0].strip() if parts else ''
        pcity=parts[1].strip() if len(parts)>1 else ''
        # 城市命中(端到端: 国家和城市都要对, 但城市对即隐含国家对)
        hit = norm(truth_city) in norm(pcity) or norm(pcity) in norm(truth_city)
        if hit: c_ok+=1
        else: print(f'  [miss] {os.path.basename(fp)[:20]}: 真值={truth_country}/{truth_city} 答={line[:50]}')
    print(f'城市级(端到端): {c_ok}/{c_n} = {100*c_ok/c_n:.1f}% | 平均{sum(ctimes)/len(ctimes):.1f}s/张')
    print()
    print('=== 对比基线 ===')
    print('国家级: StreetCLIP+融合 62.9~64% | MiMo上面')
    print('城市级: SC+SC 68.8% | MiMo上面')
main()
