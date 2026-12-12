// Production-grid integration using tracked latest research series and real paired ledger.
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path'), cp=require('node:child_process');
const root=path.join(__dirname,'..'), E=require('../src/engine'), I=require('../research/lib/v2'), L=require('../src/fledger');
const raw=require('../research/data/ndx_ms.json'), status=require('../data/status.json'), ledger=L.readLedger(path.join(root,'data/forecast_log.json'));
const D=E.prepData(raw);D.name='M3-display-ci';raw.ib=Array.from(I.inflBlock(D));
assert.equal(new Date(D.day[D.n-1]*864e5).toISOString().slice(0,10),status.date,'fixture date mismatch');
assert.equal(status.forecast.shadow.operational.ready,true);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m3-display-')), input=path.join(dir,'raw.json'), log=path.join(dir,'log.json');
fs.writeFileSync(input,JSON.stringify(raw));fs.writeFileSync(log,JSON.stringify(ledger));
function run(extra={}){
 const env={...process.env,FC_DISPLAY_FRESH:'1',FC_DISPLAY_M3:'1',...extra};
 const out=cp.spawnSync(process.execPath,[path.join(__dirname,'forecast_daily.js'),input,log],{env,encoding:'utf8',maxBuffer:32*1024*1024,timeout:600000});
 if(out.status!==0)throw Error(out.stderr||String(out.error));
 return JSON.parse(out.stdout.trim().split('\n').at(-1));
}
try{
 const a=run(), f=a.forecast;
 assert.equal(f.model,'fsim-3.0-m3');assert.equal(f.shadow.operational.ready,true);assert.equal(f.shadow.operational.ok,true);
 for(const k of ['items','bottleneck','reentryGates'])assert.deepEqual(f[k],f.shadow[k],k);
 assert.equal(f.legacy.model,'fsim-2.1');assert.equal(a.calib.displayModel,f.model);
 assert.deepEqual(a.log.slice(0,ledger.length),ledger);assert.equal(a.log.length,ledger.length+1);
 const rec=a.log.at(-1);assert.equal(rec.displayModel,f.model);assert.equal(rec.model,'fsim-2.1');assert.equal(rec.rev,f.rev);
 for(const x of f.items){assert.deepEqual(rec.shadow.items[x.k].cdf,x.cdf);assert.equal(x.verify.model,f.model);}
 for(const x of f.legacy.items)assert.deepEqual(rec.items[x.k].cdf,x.cdf);
 fs.writeFileSync(log,JSON.stringify(a.log));assert.deepEqual(L.readLedger(log),a.log);
 const repeat=run();assert.deepEqual(repeat.log,a.log,'same inputs must not append a revision');
 const fallback=run({FC_M3:'0'});assert.equal(fallback.forecast.model,'fsim-2.1');assert.equal(fallback.forecast.shadow,null);assert.deepEqual(fallback.forecast.items,f.legacy.items);
 assert.deepEqual(fallback.log.slice(0,a.log.length),a.log);assert.equal(fallback.log.at(-1).displayModel,'fsim-2.1');
 console.log('M3_DISPLAY_INTEGRATION_OK',f.date,f.shadow.operational.consecutive,'paired',f.shadow.live.n);
}finally{fs.rmSync(dir,{recursive:true,force:true});}
