const test=require('node:test'),assert=require('node:assert/strict'),X=require('./fsim'),G=require('./fgates');
test('first individual gate can precede simultaneous reentry, including reversals and no crossing',()=>{
 const p={st:new Uint8Array(X.H).fill(3),ma:new Uint8Array(X.H),calm:new Uint8Array(X.H)};
 const ib=new Uint8Array(X.H).fill(1);
 p.ma[1]=1;p.calm[1]=1;p.st[4]=0;
 p.st[9]=0;p.ma[9]=1;p.calm[9]=1;ib[9]=0;
 const a=G.summarize([p],[ib]);
 assert.deepEqual(Object.fromEntries(Object.entries(a).map(([k,v])=>[k,v.p])),{votes:5,ma20:2,calm:2,infl:10});
 assert.equal(X.reentryBottleneck([p],[ib],10).horizons[0].count,0);
 assert.equal(X.reentryBottleneck([p],[ib],10).horizons[1].count,1);
 assert.equal(G.summarize([{...p,ma:new Uint8Array(X.H)}],[ib]).ma20.p,X.H+1);
});
test('gate distributions can broadcast one inflation path, and never infer dates from marginal median',()=>{
 const a={st:new Uint8Array(X.H),ma:new Uint8Array(X.H).fill(1),calm:new Uint8Array(X.H).fill(1)};
 const b={...a,ma:new Uint8Array(X.H)},ib=new Uint8Array(X.H);
 const z=G.summarize([a,b],[ib]);assert.equal(z.ma20.p,1);assert.equal(z.ma20.q3,X.H+1);assert.equal(z.ma20.cdf[0],.5);
});
