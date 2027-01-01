// S37 A (이탈): 지수는 L일 EMA 위인데 반도체(SOX)와 소형주(RUT)가 둘 다 자기 L일 EMA 아래면 이탈에 필요한 표를 1 줄인다.
// SOX 1994-05~, RUT 1987-09~. 둘 중 하나라도 없으면 꺼짐(챔피언과 같음).
const C = require('./champ_v2.js'), U = require('./S37_common.js'), M = require('../lib/macro.js');
module.exports = (D, p) => {
  const L = p.L ?? 50, s = M.series(D, 'Y_SOX', 0), r = M.series(D, 'Y_RUT', 0), es = U.ema(s, L), er = U.ema(r, L), ei = U.ema(D.px, L), on = new Uint8Array(D.n);
  for (let j = 200; j < D.n; j++) on[j] = s[j - 199] > 0 && r[j - 199] > 0 && D.px[j] > ei[j] && s[j] < es[j] && r[j] < er[j] ? 1 : 0;
  return C.run(D, { exitVotes: (j, need) => on[j] ? need - 1 : need });
};
