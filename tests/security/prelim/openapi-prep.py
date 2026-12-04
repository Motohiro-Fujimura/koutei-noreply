import yaml, json, copy
ids = json.load(open('/zap/wrk/ids.json'))
d = yaml.safe_load(open('/in/openapi.yaml', encoding='utf-8'))
T = 'http://host.docker.internal:3300'
d['servers'] = [{'url': T + '/api/v1'}]
dummy = '00000000-0000-4000-8000-000000000001'
comp = d['components']['parameters']
qmap = {'projectId': ids['project'], 'plannedAssigneeId': ids['user'], 'actualAssigneeId': ids['user']}
def resolve(p):
    return copy.deepcopy(comp[p['$ref'].split('/')[-1]]) if '$ref' in p else copy.deepcopy(p)
def fix(plist):
    out = []
    for p in plist:
        p = resolve(p)
        if p.get('in') == 'path': continue   # 値はパスに直接入れる
        if p.get('name') in ('statusId', 'sort'): continue
        if p.get('name') in ('plannedEndFrom', 'plannedEndTo'): p['schema'] = dict(p['schema'], enum=['2026-12-01' if p['name'] == 'plannedEndFrom' else '2026-12-31'])
        if p.get('name') == 'since': p['schema'] = dict(p['schema'], enum=['0'])
        if p.get('name') in qmap:
            v = qmap[p['name']]; p['example'] = v; sch = copy.deepcopy(p.get('schema', {})); tgt = sch.get('items', sch); tgt['enum'] = [v]; p['schema'] = sch
        out.append(p)
    return out
paths = {}
for path, item in d['paths'].items():
    if path.startswith('/auth/'): continue
    item = copy.deepcopy(item)
    seg = path.strip('/').split('/')
    first = {'users': ids['user'], 'projects': ids['project'], 'processes': ids['process'], 'tasks': ids['task']}.get(seg[0], dummy)
    newpath = path.replace('{id}', first).replace('{userId}', ids['user'])
    if path == '/healthz': item['servers'] = [{'url': T}]
    if 'parameters' in item: item['parameters'] = fix(item['parameters'])
    for m in ('get','post','put','patch','delete'):
        if m in item and 'parameters' in item[m]: item[m]['parameters'] = fix(item[m]['parameters'])
    paths[newpath] = item
d['paths'] = paths
yaml.safe_dump(d, open('/zap/wrk/openapi-prelim.yaml', 'w', encoding='utf-8'), allow_unicode=True, sort_keys=False)
print('paths', len(paths), 'ops', sum(1 for p in paths.values() for m in p if m in ('get','post','put','patch','delete')))
