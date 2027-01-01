// S38 C (복귀 완화): 9·21·50 EMA 가 모여 있고(폭 w ADR 이하) 지수가 셋 모두 위, 9EMA 가 5거래일 전보다 높으면
// 켜진 축 2개까지, 10일<60일 변동성 조건 없이 복귀. 인플레 복귀 금지는 그대로(엔진 timeout 경로).
const C = require('./champ_v2.js'), U = require('./S38_common.js');
module.exports = (D, p) => {
  const w = p.w ?? 1.5, { adr, e9, e21, e50 } = U.build(D);
  return C.run(D, { timeout: { N: 0, ok: (j, st) => {
    if (j < 60 || st.a > 2) return false;
    const a = Math.max(e9[j], e21[j], e50[j]), b = Math.min(e9[j], e21[j], e50[j]);
    return D.px[j] > a && e9[j] > e9[j - 5] && (a / b - 1) * 100 <= w * adr[j]; } } });
};
