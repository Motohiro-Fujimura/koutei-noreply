import fs from 'node:fs';
const st = JSON.parse(fs.readFileSync('tests/perf/.state/perf.json', 'utf8'));
const base = 'http://127.0.0.1:3300';
const r = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base },
  body: JSON.stringify({ loginId: st.members[0], password: st.password }),
});
const b = await r.json();
const cookie = r.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');
const g = async (p) => {
  const x = await fetch(base + '/api/v1' + p, { headers: { cookie } });
  return { s: x.status, j: await x.json().catch(() => null) };
};
const pr = await g('/projects');
const projects = pr.j?.items ?? pr.j;
const pid = projects[0].id;
const pro = await g(`/projects/${pid}/processes`);
const tk = await g(`/tasks?projectId=${pid}&limit=1`);
const dir = await g('/users/directory');
const ids = {
  user: b.user.id,
  project: pid,
  process: (pro.j?.items ?? pro.j)?.[0]?.id,
  task: (tk.j?.items ?? tk.j)?.[0]?.id,
  status: undefined,
};
console.log(
  pr.s,
  pro.s,
  tk.s,
  dir.s,
  JSON.stringify(Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, !!v]))),
);
console.log(Object.keys(pro.j ?? {}), Object.keys(tk.j ?? {}));
ids.cursor = String(b.cursor);
fs.writeFileSync('.diag-out/ids.json', JSON.stringify(ids));
