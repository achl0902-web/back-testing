// Build smoke test: actual generated page, every inline script parses, source variants present.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(process.argv[2],'utf8');
const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
for(const [i,s] of scripts.entries()) new vm.Script(s,{filename:'page-inline-'+i+'.js'});
const s=scripts.find(x=>x.includes('const RAW'));
assert.ok(s);
const raw=JSON.parse(s.match(/const RAW\s*=\s*(\{[^\n]*\});/)[1]);
assert.ok(raw.history?.px?.length===raw.px.length);
assert.ok(raw.history.ms.length===raw.ms.length && raw.history.ib.length===raw.ib.length);
assert.ok(raw.history.meta.ndx.matched>10000 && raw.history.meta.ndx.changed>0);
assert.ok(raw.history.meta.vintage.ppi_z_unknown>0);
assert.ok(html.includes('id="historyMode"'));
console.log('HISTORY_PAGE_OK',JSON.stringify({n:raw.px.length,ndx:raw.history.meta.ndx,macro:raw.history.meta.vintage.ppi_z_unknown}));
