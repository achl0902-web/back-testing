// S38 공통: 마틴 럭 방식의 측정값을 종가만으로 계산(모든 시대에서 같은 정의). 인덱스 j는 j일 종가까지만 사용.
// adr: 하루 변동폭(%) 근사 = 2 × 20일 평균 |수익률| (무작위 보행에서 고저 폭 평균 ≈ 2 × 평균 |종가 변화|)
// ext: 지수가 지난주까지의 주봉 9EMA 에서 떨어진 거리 ÷ adr
function ema(x, n) { const o = new Float64Array(x.length), k = 2 / (n + 1); let e = NaN; for (let j = 0; j < x.length; j++) { const v = x[j]; if (v > 0) e = e > 0 ? e + k * (v - e) : v; o[j] = e; } return o; }
function build(D) {
  if (D.__s37) return D.__s37;
  const n = D.n, px = D.px, adr = new Float64Array(n), ext = new Float64Array(n), hi = new Float64Array(n);
  let s = 0; const q = [];
  let wk = null, we = NaN, last = NaN; // we: 끝난 주까지의 주봉 9EMA
  for (let j = 0; j < n; j++) {
    const r = j ? Math.abs(px[j] / px[j - 1] - 1) * 100 : 0; q.push(r); s += r; if (q.length > 20) s -= q.shift();
    adr[j] = 2 * s / q.length;
    const w = Math.floor((D.day[j] + 3) / 7); // 월요일 시작
    if (wk !== null && w !== wk) we = we > 0 ? we + 0.2 * (last - we) : last;
    wk = w; last = px[j];
    ext[j] = we > 0 && j > 60 && adr[j] > 0 ? (px[j] / we - 1) * 100 / adr[j] : 0;
    let h = 0; for (let k = Math.max(0, j - 251); k <= j; k++) if (px[k] > h) h = px[k]; hi[j] = h;
  }
  return D.__s37 = { adr, ext, hi, e9: ema(px, 9), e21: ema(px, 21), e50: ema(px, 50) };
}
module.exports = { build, ema };
