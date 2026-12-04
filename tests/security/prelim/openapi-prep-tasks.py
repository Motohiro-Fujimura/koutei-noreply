import yaml, json, copy
ids = json.load(open('/zap/wrk/ids.json'))
d = yaml.safe_load(open('/in/openapi.yaml', encoding='utf-8'))
T = 'http://host.docker.internal:3300'
d['servers'] = [{'url': T + '/api/v1'}]
dates = {'plannedStartDate': '2026-12-01', 'plannedEndDate': '2026-12-31'}
vals = {'projectId': ids['project'], 'processId': ids['process'], 'statusId': ids['status'], 'plannedAssigneeId': ids['user'], 'actualAssigneeId': ids['user'],
        'beforeTaskId': ids['task3'], 'afterTaskId': ids['task3']}
def walk(o):
    if isinstance(o, dict):
        props = o.get('properties')
        if isinstance(props, dict):
            for k, v in props.items():
                if k in vals and isinstance(v, dict):
                    v.pop('format', None); v.pop('oneOf', None); v.pop('anyOf', None); v['type'] = 'string'; v['enum'] = [vals[k]]; v.pop('nullable', None)
                if k in dates and isinstance(v, dict): v.pop('format', None); v['type'] = 'string'; v['enum'] = [dates[k]]
                if k == 'version' and isinstance(v, dict): v['enum'] = [int(ids['taskVersion'])]; v['type'] = 'integer'
        if isinstance(props, dict):
            for k in ('actualStartAt', 'actualEndAt'): props.pop(k, None)
        for v in o.values(): walk(v)
    elif isinstance(o, list):
        for v in o: walk(v)
walk(d['components'])
comp = d['components']['parameters']
def fixq(plist, ver):
    out = []
    for p in plist:
        p = copy.deepcopy(comp[p['$ref'].split('/')[-1]]) if '$ref' in p else copy.deepcopy(p)
        if p.get('in') == 'path': continue
        if p['name'] == 'version': p['schema'] = dict(p['schema'], enum=[int(ver)])
        out.append(p)
    return out
def inl(op):  # 本文の $ref はそのまま（components を直した）
    return op
src = d['paths']
paths = {}
t = copy.deepcopy(src['/tasks'])
t.pop('get', None)  # 書き込みだけ（読み取りは前の診断で済み）
paths['/tasks'] = t
tid = copy.deepcopy(src['/tasks/{id}'])
pt = {k: v for k, v in tid.items() if k in ('patch',)}
paths['/tasks/' + ids['task']] = pt
dl = {k: v for k, v in tid.items() if k == 'delete'}
if 'parameters' in dl['delete']: dl['delete']['parameters'] = fixq(dl['delete']['parameters'], ids['task2Version'])
paths['/tasks/' + ids['task2']] = dl
mv = copy.deepcopy(src['/tasks/{id}/move'])
paths['/tasks/' + ids['task'] + '/move'] = mv
for p, item in paths.items():
    item.pop('parameters', None) if False else None
    for m in ('get','post','put','patch','delete'):
        if m in item and 'parameters' in item[m] and m != 'delete':
            item[m]['parameters'] = fixq(item[m]['parameters'], ids['taskVersion'])
d['paths'] = paths
yaml.safe_dump(d, open('/zap/wrk/openapi-prelim-tasks.yaml', 'w', encoding='utf-8'), allow_unicode=True, sort_keys=False)
print('paths', len(paths), 'ops', sum(1 for p in paths.values() for m in p if m in ('get','post','put','patch','delete')))
