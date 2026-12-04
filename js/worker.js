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

self.onmessage = (e) => {
  const input = e.data;
  try {
    // Infinity は structured clone で保持されるが念のため null も無制限扱い
    input.decos = input.decos.map((d) => ({ ...d, count: d.count == null ? Infinity : d.count }));
    const upgrades = input.upgrades || [];
    delete input.upgrades;
    input.opts.onProgress = (p) => self.postMessage({ type: "progress", ...p });
    const out = simulate(input);
    self.postMessage({ type: "done", out, suggesting: upgrades.length > 0 && out.results.length > 0 });
    // 結果を先に返してから、上位の提案を調べる
    if (upgrades.length && out.results.length) {
      self.postMessage({ type: "suggest", list: findUpgrades(input, upgrades) });
    }
  } catch (err) {
    self.postMessage({ type: "error", message: String(err && err.stack || err) });
  }
};
