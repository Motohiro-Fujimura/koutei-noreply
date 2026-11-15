// バンドルサイズ（dist と dist-baseline のファイル合計・gzip）を出す
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
function sum(dir) {
  const out = { js: 0, jsGz: 0, css: 0, cssGz: 0 };
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const b = readFileSync(p);
        if (f.endsWith('.js')) {
          out.js += b.length;
          out.jsGz += gzipSync(b).length;
        } else if (f.endsWith('.css')) {
          out.css += b.length;
          out.cssGz += gzipSync(b).length;
        }
      }
    }
  };
  walk(dir);
  return out;
}
const kb = (n) => Math.round(n / 102.4) / 10;
const a = sum('dist'),
  b = sum('dist-baseline');
console.log(
  JSON.stringify(
    {
      spike_kB: { js: kb(a.js), jsGzip: kb(a.jsGz), css: kb(a.css), cssGzip: kb(a.cssGz) },
      reactOnly_kB: { js: kb(b.js), jsGzip: kb(b.jsGz) },
      ganttDelta_kB: {
        js: kb(a.js - b.js),
        jsGzip: kb(a.jsGz - b.jsGz),
        css: kb(a.css),
        cssGzip: kb(a.cssGz),
      },
    },
    null,
    1,
  ),
);
