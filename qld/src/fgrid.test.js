// node --test qld/src/fgrid.test.js : 스레드로 나눠 만든 격자 = 한 번에 만든 격자
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const E = require('./engine.js'), X = require('./fsim.js'), G = require('./fselect.js'), V = require('../research/lib/v2.js'), { buildGrids } = require('./fgrid.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json'), 'utf8'));
{ const D = E.prepData(raw); D.name = 'FGRID'; raw.ib = Array.from(V.inflBlock(D)); }

test('나눠 만든 격자는 차례로 만든 격자와 완전히 같다', () => {
  const S = X.prepare(raw), jobs = [{ from: '2024-01-01', step: 25, opt: { full: true } }, { from: '2010-01-01', step: 150, opt: { nmc: 20 } }];
  const want = jobs.map(j => G.buildGrid(S, j.from, j.step, j.opt));
  for (const parts of [1, 3]) assert.deepStrictEqual(buildGrids(raw, jobs, parts), want);
});

test('스레드 안의 오류는 부른 쪽에 오류로 전해진다', () => {
  assert.throws(() => buildGrids({ ...raw, ib: null }, [{ from: '2024-01-01', step: 50, opt: {} }], 2), /raw\.ib missing/);
});
