// Read fail-closed; preserve every version; score only eligible paired issues.
const fs = require('fs');
function readLedger(path) {
  const rows = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('forecast ledger is not an array');
  const seen = new Set();
  for (const r of rows) {
    if (!r || !Number.isInteger(r.v) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) throw new Error('invalid forecast ledger record');
    if (r.v !== 2) continue;
    const rev = r.rev ?? 0, key = r.date + ':' + rev;
    if (!Number.isInteger(rev) || rev < 0 || seen.has(key) || !r.items || typeof r.items !== 'object' || Array.isArray(r.items)) throw new Error('invalid or duplicate forecast ledger revision: ' + key);
    const keys = ['vol','crash','trend','expand','infl','regime'];
    const validItem = it => it && [0,1].includes(it.now) && (it.start === undefined || [0,1].includes(it.start))
      && Number.isInteger(it.p) && it.p >= 0 && it.p <= 61
      && Array.isArray(it.cdf) && it.cdf.length === 5
      && it.cdf.every((p,i) => Number.isFinite(p) && p >= 0 && p <= 1 && (!i || p >= it.cdf[i-1]));
    if (!keys.every(k => validItem(r.items[k]))) throw new Error('invalid forecast ledger item: ' + key);
    if (r.displayModel !== undefined && (r.model !== 'fsim-2.1' || !['fsim-2.1','fsim-3.0-m3'].includes(r.displayModel) || (r.displayModel === 'fsim-3.0-m3' && (r.shadow?.model !== 'fsim-3.0-m3' || r.shadow?.operational?.ok !== true || !keys.every(k => validItem(r.shadow.items?.[k])))))) throw new Error('invalid display ledger record: ' + key);
    seen.add(key);
  }
  return rows;
}
const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/New_York', year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function firstPaired(rows, nextSession) {
  const by = new Map();
  for (const r of rows) {
    if (r.v !== 2 || r.model !== 'fsim-2.1' || r.shadow?.model !== 'fsim-3.0-m3' || r.shadow?.operational?.ok !== true || !Number.isFinite(Date.parse(r.issuedAt))) continue;
    const issued = local.format(new Date(r.issuedAt)), next = nextSession(r.date);
    // Signal already based on close; do not admit a retrospective prediction after next session starts.
    if (!next || issued < r.date + ' 16:00:00' || issued >= next + ' 09:30:00') continue;
    const p = by.get(r.date);
    if (!p || Date.parse(r.issuedAt) < Date.parse(p.issuedAt) || (r.issuedAt === p.issuedAt && (r.rev??0) < (p.rev??0))) by.set(r.date,r);
  }
  return [...by.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
const isConfirmed = (r,k,it) => k === 'regime' && (!!r.confirmed || it?.p === 0);
module.exports = {readLedger,firstPaired,isConfirmed};
