// S38 B (복귀 금지): 최근 120거래일 안에 지수가 주봉 9EMA 위 x ADR 이상(포물선)이었고, 최근 60거래일 저점이 252일 고점보다 dd 이상 낮으면
// (포물선이 무너진 뒤) 지수가 252일 고점을 되찾거나 포물선에서 120거래일이 지날 때까지 복귀 금지.
const C = require('./champ_v2.js'), U = require('./S38_common.js');
module.exports = (D, p) => {
  const x = p.x ?? 4, dd = p.dd ?? 0.1, { ext, hi } = U.build(D), on = new Uint8Array(D.n); let last = -1e9;
  for (let j = 0; j < D.n; j++) {
    if (ext[j] >= x) last = j;
    let lo = Infinity; for (let k = Math.max(0, j - 59); k <= j; k++) if (D.px[k] < lo) lo = D.px[k];
    on[j] = j - last <= 120 && lo <= hi[j] * (1 - dd) && D.px[j] < hi[j] ? 1 : 0;
  }
  return C.run(D, { enterOk: j => !on[j] });
};
