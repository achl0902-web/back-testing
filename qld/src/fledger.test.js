const test = require('node:test'), assert = require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {readLedger,firstPaired,isConfirmed}=require('./fledger');
test('ledger read errors fail closed, older records survive',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'fledger-')), p=path.join(d,'ledger.json');
 try {
 assert.throws(()=>readLedger(p));
 for(const bad of ['','{','{}','[null]','[{"v":2,"date":"2026-12-04","items":{}},{"v":2,"date":"2026-12-04","rev":0,"items":{}}]']){
 fs.writeFileSync(p,bad);assert.throws(()=>readLedger(p));assert.equal(fs.readFileSync(p,'utf8'),bad);
 }
 const items=Object.fromEntries(['vol','crash','trend','expand','infl','regime'].map(k=>[k,{now:0,p:10,cdf:[.1,.5,.8,.9,1]}]));
 const old=[{v:1,date:'2026-12-03',legacy:true},{v:2,date:'2026-12-04',items}];
 fs.writeFileSync(p,JSON.stringify(old));assert.deepEqual(readLedger(p),old);
 const paired={...old[1],model:'fsim-2.1',rev:1,displayModel:'fsim-3.0-m3',shadow:{model:'fsim-3.0-m3',operational:{ok:true},items}};
 fs.writeFileSync(p,JSON.stringify([...old,paired]));assert.deepEqual(readLedger(p),[...old,paired]);
 fs.writeFileSync(p,JSON.stringify([...old,{...paired,shadow:null}]));assert.throws(()=>readLedger(p),/invalid display ledger/);
 const duplicate=[...old,{...old[1],rev:0}]; fs.writeFileSync(p,JSON.stringify(duplicate));assert.throws(()=>readLedger(p),/duplicate/);
 const broken=structuredClone(old);broken[1].items.vol.cdf=[.2,.1,.8,.9,1];fs.writeFileSync(p,JSON.stringify(broken));assert.throws(()=>readLedger(p),/invalid forecast ledger item/);
 } finally {fs.rmSync(d,{recursive:true,force:true});}
});
test('first valid paired issue, before next session open; no retrospective revisions',()=>{
 const base={v:2,date:'2026-12-04',model:'fsim-2.1'};
 const shadow={model:'fsim-3.0-m3',operational:{ok:true}};
 const a={...base,rev:0,issuedAt:'2026-12-04T21:45:00Z'};
 const b={...base,rev:1,issuedAt:'2026-12-04T22:40:00Z',shadow:{...shadow,operational:{ok:false}}};
 const c={...base,rev:2,issuedAt:'2026-12-04T23:07:00Z',shadow};
 const late={...base,rev:3,issuedAt:'2026-12-07T14:30:00Z',shadow};
 assert.deepEqual(firstPaired([a,b,late,c],()=> '2026-12-07'),[c]);
 assert.deepEqual(firstPaired([a,b,late],()=> '2026-12-07'),[]);
});
test('confirmed regime is not a future forecast',()=>{
 assert.equal(isConfirmed({confirmed:'exit'},'regime',{p:0}),true);
 assert.equal(isConfirmed({confirmed:'exit'},'vol',{p:1}),false);
 assert.equal(isConfirmed({},'regime',{p:0}),true);
 assert.equal(isConfirmed({},'regime',{p:10}),false);
});
