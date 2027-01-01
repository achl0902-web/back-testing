// S37 D (노출 크기): 지수가 주봉 9EMA 위 x ADR 이상으로 벌어지면 QLD 목표 비중을 w 로 낮추고(강할 때 일부 매도),
// 지수가 21일 EMA 에 닿으면(종가 기준) 100%로 되돌린다. 이탈·복귀는 챔피언 v2(엔진 final + inflBlock) 그대로.
const U = require('./S37_common.js');
module.exports = (D, p) => {
  const x = p.x ?? 4, w = p.w ?? 0.85, { ext, e21 } = U.build(D), t = new Float64Array(D.n); let trim = false;
  for (let j = 0; j < D.n; j++) { if (ext[j] >= x) trim = true; else if (D.px[j] <= e21[j]) trim = false; t[j] = trim ? w : 1; }
  return { qldTarget: t };
};
