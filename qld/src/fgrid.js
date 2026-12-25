// 과거 격자를 여러 스레드로 나눠 만든다. 격자의 각 날짜는 난수 씨앗까지 그날 값만으로 정해져 서로 독립이라,
// 나눠 만들어 합친 결과는 한 번에 만든 것(fselect.buildGrid)과 비트까지 같다(fgrid.test.js).
const { Worker, isMainThread, workerData, receiveMessageOnPort, MessageChannel } = require('worker_threads');
const os = require('os');
const X = require('./fsim.js'), G = require('./fselect.js');

if (!isMainThread && workerData && workerData.fgrid) {
  const { raw, jobs, part, parts, port, flag } = workerData;
  let msg;
  try { const S = X.prepare(raw); msg = { grids: jobs.map(j => G.buildGrid(S, j.from, j.step, { ...j.opt, part, parts })) }; }
  catch (e) { msg = { error: String(e && e.stack || e) }; }
  port.postMessage(msg);
  Atomics.add(flag, 0, 1); Atomics.notify(flag, 0);
}

// 조각은 자기 차례(i % parts === part)의 칸만 채웠다. 같은 자리의 칸을 옮겨 하나로 합친다
function mergeInto(dst, src, n, part, parts) {
  if (ArrayBuffer.isView(dst)) {
    const w = dst.length / n;
    for (let i = part; i < n; i += parts) dst.set(src.subarray(i * w, (i + 1) * w), i * w);
  } else for (const k of Object.keys(dst)) mergeInto(dst[k], src[k], n, part, parts);
}

// jobs: [{ from, step, opt }] → 같은 순서의 격자들. 부른 쪽은 동기 코드라 끝날 때까지 기다린다
function buildGrids(raw, jobs, parts = Math.min(4, os.availableParallelism())) {
  const flag = new Int32Array(new SharedArrayBuffer(4)), limit = Date.now() + 15 * 60e3;
  const runs = Array.from({ length: parts }, (_, part) => {
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(__filename, { workerData: { fgrid: true, raw, jobs, part, parts, port: port2, flag }, transferList: [port2] });
    worker.unref();
    return { port: port1, worker };
  });
  try {
    for (let done; (done = Atomics.load(flag, 0)) < parts;) if (Atomics.wait(flag, 0, done, limit - Date.now()) === 'timed-out') throw new Error('fgrid: timed out');
    const got = runs.map(r => receiveMessageOnPort(r.port).message), bad = got.find(m => m.error);
    if (bad) throw new Error('fgrid worker: ' + bad.error);
    return jobs.map((_, j) => {
      const g = got[0].grids[j];
      for (let part = 1; part < parts; part++) for (const k of ['P', 'Q1', 'Q3', 'PR', 'C', 'A', 'N', 'AT', ...(g.CF ? ['CF'] : [])]) mergeInto(g[k], got[part].grids[j][k], g.ts.length, part, parts);
      return g;
    });
  } finally { for (const r of runs) { r.port.close(); r.worker.terminate(); } }
}
module.exports = { buildGrids };
