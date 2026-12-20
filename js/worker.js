import { simulate } from "./solver.js";

// 上位の提案: 条件スキルを1つずつ上のLvにして（他の条件はそのまま）組めるかを調べる。
// upgrades: [{ i: 条件の番号, steps: [{ pts: 上げたLvのポイント, lv: Lv }...] }]（低いLvから順）
function findUpgrades(input, upgrades) {
  const out = [];
  for (const u of upgrades) {
    let best = null;
    for (const step of u.steps) {
      const conds = input.conds.map((c, j) => (j === u.i ? { ...c, level: step.pts, required: true } : c));
      const r = simulate({ ...input, conds, opts: { ...input.opts, limit: 1, onlyFullSoft: false, onProgress: null } });
      if (!r.results.length) break;
      best = step;
    }
    if (best) out.push({ i: u.i, skill: input.conds[u.i].skill, lv: best.lv });
    self.postMessage({ type: "suggest-progress", done: out.length });
  }
  return out;
}

// 該当なしのとき: なぜ組めないかを調べる
// downs: [{ i: 条件の番号, steps: [{ pts, lv }...]（高いLvから順。lv 0 = 外す） }]
function diagnose(input, downs) {
  const one = (inp) => simulate({ ...inp, opts: { ...inp.opts, limit: 1, onProgress: null } }).results[0] || null;
  const out = { decos: [], conds: [], fullSoft: false };
  // 1) 装飾品の所持数
  if (input.decos.some((d) => d.count !== Infinity)) {
    const r = one({ ...input, decos: input.decos.map((d) => ({ ...d, count: Infinity })) });
    if (r) {
      const used = {};
      for (const d of r.decos) if (d.deco) used[d.deco] = (used[d.deco] || 0) + 1;
      for (const d of input.decos) if (used[d.name] > d.count) out.decos.push({ name: d.name, need: used[d.name], have: d.count });
    }
  }
  // 2) 希望スキルを満たすものだけ表示
  if (input.opts.onlyFullSoft && one({ ...input, opts: { ...input.opts, onlyFullSoft: false } })) out.fullSoft = true;
  // 3) 必須の条件を1つだけ下げる（または外す）と組めるか
  downs.forEach((u, n) => {
    self.postMessage({ type: "diagnose-progress", done: n, total: downs.length });
    const withLv = (pts) => ({ ...input, conds: pts ? input.conds.map((c, j) => (j === u.i ? { ...c, level: pts } : c)) : input.conds.filter((_, j) => j !== u.i) });
    if (!one(withLv(0))) return; // 外しても組めないなら、この条件が原因ではない
    let best = 0;
    for (const st of u.steps) if (st.lv > 0 && one(withLv(st.pts))) { best = st.lv; break; }
    out.conds.push({ i: u.i, skill: input.conds[u.i].skill, lv: best });
  });
  return out;
}

self.onmessage = (e) => {
  const input = e.data;
  try {
    // Infinity は structured clone で保持されるが念のため null も無制限扱い
    input.decos = input.decos.map((d) => ({ ...d, count: d.count == null ? Infinity : d.count }));
    const upgrades = input.upgrades || [];
    const downs = input.downs || [];
    delete input.upgrades;
    delete input.downs;
    input.opts.onProgress = (p) => self.postMessage({ type: "progress", ...p });
    const out = simulate(input);
    const diagnosing = !out.results.length;
    self.postMessage({ type: "done", out, suggesting: upgrades.length > 0 && out.results.length > 0, diagnosing });
    if (diagnosing) { self.postMessage({ type: "diagnose", diag: diagnose(input, downs) }); return; }
    // 結果を先に返してから、上位の提案を調べる
    if (upgrades.length && out.results.length) {
      self.postMessage({ type: "suggest", list: findUpgrades(input, upgrades) });
    }
  } catch (err) {
    self.postMessage({ type: "error", message: String(err && err.stack || err) });
  }
};
