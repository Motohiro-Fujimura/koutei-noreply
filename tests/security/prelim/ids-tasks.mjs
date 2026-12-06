import fs from 'node:fs';
const st = JSON.parse(fs.readFileSync('tests/perf/.state/perf.json', 'utf8'));
const base = 'http://127.0.0.1:3300';
const r = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base },
  body: JSON.stringify({ loginId: st.members[0], password: st.password }),
});
const cookie = r.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');
const g = async (p) => (await fetch(base + '/api/v1' + p, { headers: { cookie } })).json();
const ids = JSON.parse(fs.readFileSync('.diag-out/ids.json', 'utf8'));
const s = await g('/settings');
console.log(Object.keys(s), Object.keys(s.statuses?.[0] ?? {}));
const tl = await g(`/tasks?projectId=${ids.project}&limit=3`);
console.log(Object.keys(tl.items[0]));
ids.status = s.statuses?.[0]?.id;
ids.task = tl.items[0].id;
ids.taskVersion = String(tl.items[0].version);
ids.task2 = tl.items[1].id;
ids.task2Version = String(tl.items[1].version);
ids.task3 = tl.items[2].id;
ids.process = tl.items[0].processId ?? ids.process;
console.log(
  Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, k.includes('ersion') ? v : !!v])),
);
fs.writeFileSync('.diag-out/ids.json', JSON.stringify(ids));
