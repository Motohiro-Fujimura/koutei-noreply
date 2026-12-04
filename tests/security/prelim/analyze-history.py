import json,sys,collections,re
from urllib.parse import urlparse
role=sys.argv[1]; sfx=sys.argv[2] if len(sys.argv)>2 else ''; har=sys.argv[3] if len(sys.argv)>3 else f'fullhistory-{role}.har'
j=json.load(open(f'/w/zap-prelim{sfx}-{role}.json',encoding='utf-8'))
print('zap',j['@version'],'generated',j['@generated'])
for s in j['site']:
    print('site',s['@name'])
    for a in s['alerts']:
        print(' risk',a['riskcode'],'| plugin',a['pluginid'],'|',a['name'],'| count',a['count'],'| conf',a['confidence'])
        for i in a['instances'][:4]:
            print('    ',i['method'],re.sub(r'[0-9a-f]{8}-[0-9a-f-]{27}','<uuid>',i['uri'])[:110],'| param',i.get('param'),'| attack',(i.get('attack') or '')[:40],'| evid',(i.get('evidence') or '')[:50])
h=json.load(open(f'/w/{har}',encoding='utf-8'))['log']['entries']
hosts=collections.Counter(); auth=0; st=collections.Counter(); meth=collections.Counter(); minute=collections.Counter(); r429=0; paths=collections.Counter()
for e in h:
    p=urlparse(e['request']['url']); hosts[p.netloc]+=1
    if '/api/v1/auth' in p.path or 'auth/' in p.path: auth+=1
    st[e['response']['status']]+=1; meth[e['request']['method']]+=1; minute[e['startedDateTime'][:16]]+=1
print('entries',len(h),'hosts',dict(hosts),'auth-path',auth)
print('status',dict(sorted(st.items()))); print('methods',dict(meth))
print('max per minute',max(minute.values()),'avg per minute',round(len(h)/len(minute),1),'minutes',len(minute))
first=min(e['startedDateTime'] for e in h); last=max(e['startedDateTime'] for e in h); print(first,last)
