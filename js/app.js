import { getState, getGame, setGame, update, save, exportJSON, importJSON, resetAll, uid, setNormalizer, onChange } from "./store.js";
import { norm, match, matchAny, score, resolveByScore } from "./search.js";
import "./swipe.js"; // 左スワイプで削除（data-swipe / data-swipe-del）
import { calcHit, skillKind, SKILL_EFFECTS, WEAPON_HIT, HIT_LABEL, ELEMENTS, ELEMENT_LABEL, WEAK_RAW, WEAK_ELE, AMMO_ELEM_MV, SKILL_DESC, AUTO_OFF, SKILL_UNSUPPORTED, statGains, skillGains, stylesFor, styleBoostSkills } from "./calc.js";

// ======================================================================
// ゲームタイトル定義
// ======================================================================
const GAMES = {
  sb: {
    id: "sb", title: "モンスターハンターライズ：サンブレイク", short: "サンブレイク", data: "data/master.json",
    slotMax: 4, charmSkills: 2, typed: false, aug: "傀異錬成",
  },
  wilds: {
    id: "wilds", title: "モンスターハンターワイルズ", short: "ワイルズ", data: "data/wilds/master.json",
    slotMax: 3, charmSkills: 3, typed: true, aug: "アーティア",
  },
};
const G = () => GAMES[getGame()];
const isW = () => getGame() === "wilds";

const PARTS = ["head", "body", "arm", "waist", "leg"];
const PART_LABEL = { weapon: "武器", head: "頭", body: "胴", arm: "腕", waist: "腰", leg: "脚", charm: "護石" };
const SB_WEAPON_TYPES = ["大剣", "太刀", "片手剣", "双剣", "ハンマー", "狩猟笛", "ランス", "ガンランス", "スラッシュアックス", "チャージアックス", "操虫棍", "ライトボウガン", "ヘビィボウガン", "弓"];
const RES_LABEL = ["火", "水", "雷", "氷", "龍"];

let M = null;            // master.json
let SKILL = {};          // name -> skill
let ARMOR = {};          // id -> armor
let WEAPON = {};         // id -> weapon (ワイルズ)
let FCHARM = {};         // id -> 固定護石 (ワイルズ)
let CATS = [];           // スキルカテゴリ一覧

const S = () => getState();
const view = document.getElementById("view");
const modalRoot = document.getElementById("modal-root");

let last = null;         // 検索結果（メモリのみ） { out, keyMap, conds, targets, at }
let worker = null;
let tab = "search";
let equipTab = "armor";
let resultShown = 30;

// ======================================================================
// ユーティリティ
// ======================================================================
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ICON_CHEVRON = '<svg class="ico chev" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
const ICON_STAR = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 3.5 2.6 5.3 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/></svg>';
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 3500); // 読み切れるよう3〜5秒の範囲で表示
}
const weaponTypes = () => (isW() ? M.weaponTypes : SB_WEAPON_TYPES);

// ---- スキルLv ⇔ ポイント（ワイルズのシリーズ/グループスキルは部位数の閾値で発動） ----
const thr = (name) => SKILL[name]?.thresholds || null;
function lvToPts(name, lv) { const t = thr(name); return t ? (t[lv - 1] ?? t[t.length - 1]) : lv; }
function ptsToLv(name, pts) { const t = thr(name); if (!t) return pts; let l = 0; t.forEach((x, i) => { if (pts >= x) l = i + 1; }); return l; }
function maxPts(name) { const s = SKILL[name]; return s ? (s.thresholds ? s.thresholds[s.thresholds.length - 1] : s.max) : 0; }
function lvLabel(name, lv) {
  const s = SKILL[name];
  if (s?.thresholds) return `Lv${lv} ${s.names[lv - 1]}（${s.thresholds[lv - 1]}pt）`;
  return `Lv${lv}${s && lv === s.max ? "(最大)" : ""}`;
}
function condText(c) {
  const s = SKILL[c.skill];
  return s?.thresholds ? `${c.skill} ${s.names[c.level - 1]}` : `${c.skill}Lv${c.level}`;
}

function slotsHTML(slots, opt = {}) {
  const ws = (opt.wslots || []).filter((s) => s > 0).sort((a, b) => b - a);
  const arr = (slots || []).filter((s) => s > 0).sort((a, b) => b - a);
  const n = opt.pad ? Math.max(3 - ws.length, arr.length) : arr.length;
  let h = '<span class="slots">';
  for (const s of ws) h += `<span class="slot w s${s}" title="武器用スロット">${s}</span>`;
  for (let i = 0; i < n; i++) {
    const s = arr[i];
    h += s ? `<span class="slot s${s}">${s}</span>` : '<span class="slot empty">-</span>';
  }
  if (!n && !ws.length) h += '<span class="muted small">なし</span>';
  return h + "</span>";
}
// スロット1つ: 塗り＝装飾品あり（fill）／枠＝空き。ワイルズの武器用は丸
function slotTag(size, type, free, fill) {
  return `<span class="slot${type === "W" && isW() ? " w" : ""}${free ? " free" : ""}${fill ? " fill" : ""} s${size}">${size}</span>`;
}
// opt: { targets(pt), result, delta }
function skillChips(skills, opt = {}) {
  // 結果表示では、条件外で未発動のシリーズ/グループスキルは省略
  const ent = Object.entries(skills || {}).filter(([k, v]) => (v !== 0 || (opt.result && (opt.targets || {})[k] != null)) &&
    !(opt.result && thr(k) && ptsToLv(k, v) === 0 && (opt.targets || {})[k] == null));
  if (!ent.length) return '<span class="muted small">スキルなし</span>';
  const tg = opt.targets || {};
  return ent.map(([k, v]) => {
    let cls = "chip";
    if (v < 0) cls += " minus";
    else if (tg[k] != null) cls += v >= tg[k] ? " ok" : " ng";
    let txt;
    const t = thr(k);
    if (opt.delta) txt = `${k}${v > 0 ? "+" : ""}${v}`;
    else if (t) {
      if (opt.result) {
        const lv = ptsToLv(k, v);
        txt = `${k} ${v}pt` + (lv ? `→${SKILL[k].names[lv - 1]}` : "（未発動）");
        if (!lv && tg[k] == null) cls += " dim";
      } else txt = `${k}+${v}`;
    } else txt = `${k}Lv${v}`;
    // 結果: 条件を満たしていないスキルは「今/目標」で示す
    if (opt.result && tg[k] != null && v < tg[k]) txt = t ? `${k} ${v}/${tg[k]}pt` : `${k} Lv${v}/${tg[k]}`;
    return `<button type="button" class="${cls} sk" data-skill-info="${esc(k)}">${esc(txt)}</button>`;
  }).join("");
}
function slotSum(slots) { return (slots || []).reduce((a, b) => a + b, 0); }
function slotCount(slots, min = 1) { return (slots || []).filter((s) => s >= min).length; }
function cmp(a, b) {
  if (typeof a === "string" || typeof b === "string") return String(a ?? "").localeCompare(String(b ?? ""), "ja");
  return (a ?? 0) - (b ?? 0);
}
function sorted(list, key, dir, keyFns) {
  const fn = keyFns[key] || (key.startsWith("skill:") ? keyFns.__skill(key.slice(6)) : null);
  if (!fn) return list;
  const d = dir === "asc" ? 1 : -1;
  return list.map((x, i) => [x, fn(x), i]).sort((a, b) => cmp(a[1], b[1]) * d || a[2] - b[2]).map((x) => x[0]);
}
function sortState(id, defKey, defDir = "desc") {
  const ui = S().ui;
  ui.sort = ui.sort || {};
  if (!ui.sort[id]) ui.sort[id] = { key: defKey, dir: defDir };
  return ui.sort[id];
}
function sortBar(id, options, defKey, defDir) {
  const st = sortState(id, defKey, defDir);
  const opts = options.slice();
  if (st.key.startsWith("skill:") && !opts.some((o) => o[0] === st.key)) opts.push([st.key, "スキル: " + st.key.slice(6)]);
  return `<div class="sortbar" data-sort="${id}">
    <span class="lbl">並び替え</span>
    <select data-act="sort-key">${opts.map(([k, l]) => `<option value="${esc(k)}" ${k === st.key ? "selected" : ""}>${esc(l)}</option>`).join("")}
      <option value="__pick">スキルLvで並べる…</option></select>
    <button class="btn sm" data-act="sort-dir">${st.dir === "asc" ? "▲ 昇順" : "▼ 降順"}</button>
  </div>`;
}

// ---- スキル詳細（ゲーム内の「スキル内容」「スキル詳細」）。スキル名をタップすると開く ----
function showSkillInfo(name) {
  const s = SKILL[name];
  if (!s) return;
  const series = !!s.thresholds;
  // ゲーム内の説明に数値がないスキル（サンブレイク）は、攻略サイトの検証値で数値つきの説明にする
  const quant = !isW() && SKILL_DESC[name];
  const rows = (quant || s.details || []).map((d, i) => {
    const lbl = series ? `${s.names[i]}（${s.thresholds[i]}部位）` : `Lv${i + 1}`;
    return `<div class="lvrow"><div class="lv">${esc(lbl)}</div><div class="tx">${d ? esc(d) : '<span class="muted">―</span>'}</div></div>`;
  }).join("");
  openModal({
    title: name,
    body: `<div class="chips" style="margin-bottom:10px"><span class="chip">${esc(s.cat)}</span><span class="chip">${series ? s.names.length + "段階" : "最大Lv" + s.max}</span></div>` +
      (s.explain ? fsec("スキル内容", `<p class="sktext">${esc(s.explain)}</p>`) : "") +
      fsec("スキル詳細", (rows ? `<div class="${series ? "" : "lvrows-n"}">${rows}</div>` : '<p class="muted" style="margin:0">データなし</p>') +
        (quant ? '<p class="muted small" style="margin:8px 0 0">数値は攻略サイトの検証値（目安）</p>' : "")),
  });
}
// どの画面のスキル名でも反応するよう、捕捉段階で拾って他の操作より先に処理する
document.addEventListener("click", (e) => {
  const el = e.target.closest && e.target.closest("[data-skill-info]");
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  showSkillInfo(el.dataset.skillInfo);
}, true);

// ---- 登録番号: 登録した装備（傀異錬成・護石・アーティア・登録武器）を画面間で特定するための番号 ----
const REG_LISTS = ["qurious", "charms", "artians", "weapons", "savedConds"];
function ensureRegNos(st) {
  for (const key of REG_LISTS) {
    const list = st[key] || [];
    const seen = new Set();
    const order = list.map((x, i) => [x, i]).sort((a, b) => (a[0].createdAt || 0) - (b[0].createdAt || 0) || a[1] - b[1]).map((x) => x[0]);
    const todo = [];
    for (const x of order) {
      if (Number.isInteger(x.no) && x.no > 0 && !seen.has(x.no)) seen.add(x.no); // 複製などで重複した番号は振り直す
      else todo.push(x);
    }
    // 削除された番号も再利用しない（保存済みマイセットとの対応が崩れないように）
    st.regSeq = st.regSeq || {};
    let next = Math.max(0, ...seen, st.regSeq[key] || 0) + 1;
    for (const x of todo) x.no = next++;
    st.regSeq[key] = Math.max(st.regSeq[key] || 0, next - 1);
  }
}
setNormalizer(ensureRegNos);
const regNoHTML = (no) => (no ? ` <span class="regno">No.${no}</span>` : "");
// 装備1つ分のスキルを短く表記（例: 攻撃Lv3・見切りLv1 / シリーズは +pt）
function skillText(skills) {
  const ent = Object.entries(skills || {}).filter(([, v]) => v > 0);
  if (!ent.length) return "";
  return ent.map(([k, v]) => `<button type="button" class="sk-link" data-skill-info="${esc(k)}">${esc(k)}${thr(k) ? "+" + v : "Lv" + v}</button>`).join("・");
}
// 結果・マイセット共通: 部位1行（装備名＋登録番号＋メモ、その装備のスキル、装着する装飾品）
function pieceRowHTML({ part, tag = "", name, no, note, skills, decos, extra = "" }) {
  const decoTxt = (decos || []).map((d) => d.deco ? `${slotTag(d.size, d.type, false, true)}${esc(d.deco)}` : `${slotTag(d.size, d.type, true)}空き`).join(" ");
  const st = skillText(skills);
  return `<tr><td class="p">${PART_LABEL[part]}</td><td class="n">
    <div class="pname">${tag}${esc(name)}${regNoHTML(no)}${note ? ` <span class="pnote">${esc(note)}</span>` : ""} ${extra}</div>
    ${st ? `<div class="pskills">${st}</div>` : ""}
    ${decoTxt ? `<div class="decos">${decoTxt}</div>` : ""}</td></tr>`;
}

// ---- 装備アイテム化 ----
function quriousItem(q) {
  const base = ARMOR[q.base];
  if (!base) return null;
  const skills = { ...base.skills };
  for (const [k, v] of Object.entries(q.delta || {})) {
    skills[k] = (skills[k] || 0) + v;
    if (skills[k] <= 0) delete skills[k];
  }
  return {
    key: "q:" + q.id, q, base, part: base.part, name: base.name, note: q.note || "", no: q.no,
    slots: (q.slots || []).filter((s) => s > 0).sort((a, b) => b - a),
    skills, def: base.def + (q.defDelta || 0),
    res: base.res.map((v, i) => v + ((q.resDelta || [])[i] || 0)),
    rarity: base.rarity,
  };
}
function charmItem(c) {
  const skills = {};
  for (const [k, v] of c.skills || []) if (k && v) skills[k] = (skills[k] || 0) + v;
  const label = isW() ? "光るお守り" : "護石";
  return {
    key: "c:" + c.id, c, name: label, note: c.note || "", no: c.no,
    slots: (c.slots || []).filter((s) => s > 0).sort((a, b) => b - a),
    wslots: (c.wslots || []).filter((s) => s > 0).sort((a, b) => b - a),
    skills, def: 0, res: [0, 0, 0, 0, 0],
  };
}
function weaponItem(w) { // SB 登録武器
  return { key: "w:" + w.id, w, no: w.no, note: w.note || "", name: w.name || "武器", slots: (w.slots || []).filter((s) => s > 0).sort((a, b) => b - a), skills: {}, def: 0, res: [0, 0, 0, 0, 0] };
}
function wildsWeaponItem(w) {
  return { key: w.id, name: w.name, type: w.type, wslots: w.slots, slots: [], skills: w.skills, def: w.def || 0, res: [0, 0, 0, 0, 0], attack: w.attack, pref: S().ownedWeapons[w.id] ? 1 : 0 };
}
function artianItem(a) {
  return { key: "ar:" + a.id, a, no: a.no, name: a.name || `アーティア（${a.type}）`, type: a.type, note: a.note || "", wslots: (a.wslots || [3, 3, 3]).filter((s) => s > 0).sort((x, y) => y - x), slots: [], skills: { ...(a.skills || {}) }, def: 0, res: [0, 0, 0, 0, 0], pref: 2 };
}
function fixedCharmItem(c) {
  return { key: c.id, name: c.name, slots: [], wslots: [], skills: c.skills, def: 0, res: [0, 0, 0, 0, 0], pref: S().ownedCharms[c.id] ? 1 : 0 };
}
function sexOk(a) {
  const sx = S().settings.sex;
  return isW() || !a.sex || !sx || a.sex === sx;
}
function download(name, text) {
  const blob = new Blob([text], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

// ======================================================================
// モーダル
// ======================================================================
function openModal({ title, body, foot = "", onMount, wide }) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(title)}" ${wide ? 'style="max-width:860px"' : ""}>
    <div class="mh"><h3>${esc(title)}</h3><button class="btn sm" data-close>閉じる</button></div>
    <div class="mb">${body}</div>${foot ? `<div class="mf">${foot}</div>` : ""}</div>`;
  const opener = document.activeElement; // 閉じたらここへフォーカスを戻す（キーボード操作用）
  const close = () => {
    back.remove();
    if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus({ preventScroll: true });
  };
  // 登録・編集など保存ボタンのある画面は、入力を変えた後に外側をうっかり押しても閉じない（確認する）
  const hasSave = !!back.querySelector("[data-save], [data-go]");
  let dirty = false;
  const markDirty = (e) => { if (!e.target.closest || !e.target.closest(".modal .mf")) dirty = true; };
  back.addEventListener("input", markDirty);
  back.addEventListener("change", markDirty);
  const closeSafely = () => {
    if (hasSave && dirty && !confirm("入力内容を破棄して閉じますか？")) return;
    close();
  };
  back.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) close();
    else if (e.target === back) closeSafely();
    else if (e.target.closest(".mb button")) dirty = true; // スキル追加・✕などのボタン操作も変更とみなす
  });
  back._closeSafely = closeSafely; // Esc キーで閉じる用
  modalRoot.appendChild(back);
  const modal = back.querySelector(".modal");
  onMount && onMount(modal, close);
  // 開いたらフォーカスを画面（シート）自体へ移す。入力欄には移さない（スマホでキーボードが勝手に出ないように）
  if (!modal.contains(document.activeElement)) modal.focus({ preventScroll: true });
  return close;
}

// キーボード操作: Esc で一番上の画面（シート）を閉じる／Tab のフォーカスを画面内に留める
document.addEventListener("keydown", (e) => {
  const top = modalRoot.lastElementChild;
  if (!top) return;
  if (e.key === "Escape") { e.preventDefault(); top._closeSafely ? top._closeSafely() : top.remove(); return; }
  if (e.key !== "Tab") return;
  const items = [...top.querySelectorAll('button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea, [href], label.btn')].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], lastEl = items[items.length - 1];
  if (!top.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first || document.activeElement === top.querySelector(".modal") : document.activeElement === lastEl)) {
    e.preventDefault();
    (e.shiftKey ? lastEl : first).focus();
  }
});

// スキル選択モーダル  filter: (skill) => boolean
// multi: 複数選択（選択済みをもう一度押すと選択を外す。onUnpick で通知）
function pickSkill({ title = "スキルを選択", onPick, onUnpick = null, multi = false, selected = [], filter = null, query = "" }) {
  let q = query, cat = "";
  const sel = new Set(selected);
  const base = M.skills.filter((s) => s.cat !== "汎用錬成スキル" && (!filter || filter(s)));
  const cats = CATS.filter((c) => base.some((s) => s.cat === c));
  openModal({
    title,
    body: `<input type="search" placeholder="スキル名の一部・読み（例: 弱特、こうげき）" data-q value="${esc(q)}" style="width:100%">
      <div class="chips" style="margin:8px 0" data-cats>
        <button class="chip on" data-cat="">すべて</button>${cats.map((c) => `<button class="chip" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}
      </div>
      <div class="pick-list" data-list></div>`,
    foot: multi ? '<button class="btn primary" data-close>完了</button>' : "",
    onMount(m, close) {
      const list = m.querySelector("[data-list]");
      const render = () => {
        let h = "", lastCat = null;
        let arr = base.filter((s) => (!cat || s.cat === cat) && (match(s.name, q) || (s.names || []).some((n) => match(n, q))));
        if (norm(q)) arr = arr.map((s, i) => [s, Math.min(score(s.name, q), ...(s.names || []).map((n) => score(n, q))), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
        for (const s of arr) {
          if (!norm(q) && s.cat !== lastCat) { h += `<div class="cat">${esc(s.cat)}</div>`; lastCat = s.cat; }
          const info = s.thresholds ? s.names.map((n, i) => `${n}(${s.thresholds[i]}pt)`).join(" / ") : `最大Lv${s.max}`;
          h += `<div class="prow"><button data-skill="${esc(s.name)}" class="${sel.has(s.name) ? "sel" : ""}">${sel.has(s.name) ? "✓ " : ""}${esc(s.name)} <span class="muted small">${norm(q) ? esc(s.cat) + " / " : ""}${esc(info)}</span></button>
            <button type="button" class="info-btn" data-skill-info="${esc(s.name)}" aria-label="${esc(s.name)}の詳細">詳細</button></div>`;
        }
        list.innerHTML = h || '<p class="muted">該当なし</p>';
      };
      render();
      m.querySelector("[data-q]").addEventListener("input", (e) => { q = e.target.value; render(); });
      m.querySelector("[data-cats]").addEventListener("click", (e) => {
        const b = e.target.closest("[data-cat]");
        if (!b) return;
        cat = b.dataset.cat;
        m.querySelectorAll("[data-cat]").forEach((x) => x.classList.toggle("on", x === b));
        render();
      });
      list.addEventListener("click", (e) => {
        const b = e.target.closest("[data-skill]");
        if (!b) return;
        const name = b.dataset.skill;
        if (multi) {
          if (sel.has(name)) {
            if (!onUnpick) return;
            sel.delete(name);
            onUnpick(name);
          } else {
            sel.add(name);
            onPick(name);
          }
          render();
        } else {
          close();
          onPick(name);
        }
      });
    },
  });
}

// 防具選択モーダル（傀異錬成のベース）
function pickArmor({ onPick, part = "head", query = "" }) {
  let q = query, p = part;
  openModal({
    title: "ベース防具を選択",
    body: `<div class="seg" data-parts>${PARTS.map((x) => `<button data-p="${x}" class="${x === p ? "on" : ""}">${PART_LABEL[x]}</button>`).join("")}</div>
      <input type="search" placeholder="防具名・スキル名で検索" data-q value="${esc(q)}" style="width:100%;margin-top:8px">
      <div class="pick-list" data-list style="margin-top:6px"></div>`,
    onMount(m, close) {
      const list = m.querySelector("[data-list]");
      const render = () => {
        const arr = M.armors.filter((a) => a.part === p && matchAny([a.name, ...Object.keys(a.skills)], q));
        list.innerHTML = arr.slice(0, 300).map((a) => `<button data-id="${esc(a.id)}"><span class="grow"><b>${esc(a.name)}</b><br><span class="muted small">R${a.rarity} 防${a.def} ${Object.entries(a.skills).map(([k, v]) => esc(k) + v).join(" ")}</span></span>${slotsHTML(a.slots)}</button>`).join("") || '<p class="muted">該当なし</p>';
      };
      render();
      m.querySelector("[data-q]").addEventListener("input", (e) => { q = e.target.value; render(); });
      m.querySelector("[data-parts]").addEventListener("click", (e) => {
        const b = e.target.closest("[data-p]");
        if (!b) return;
        p = b.dataset.p;
        m.querySelectorAll("[data-p]").forEach((x) => x.classList.toggle("on", x === b));
        render();
      });
      list.addEventListener("click", (e) => {
        const b = e.target.closest("[data-id]");
        if (!b) return;
        close();
        onPick(ARMOR[b.dataset.id]);
      });
    },
  });
}

// ---- フォーム部品（ラベルは上・入力欄は全幅、の統一レイアウト） ----
const fld = (label, ctl) => `<div class="field"><div class="field-lbl">${label}</div><div class="field-ctl">${ctl}</div></div>`;
const fsec = (title, body) => `<section class="fsec">${title ? `<h4>${title}</h4>` : ""}${body}</section>`;
// 数値のプルダウンは「上ほど大きい値」（降順）で統一
function lvOptions(max, cur, label = (v) => "Lv" + v) {
  let h = "";
  for (let v = max; v >= 1; v--) h += `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(label(v))}</option>`;
  return h;
}
function slotOptions(max, cur) {
  return lvOptions(max, cur) + `<option value="0" ${!cur ? "selected" : ""}>なし</option>`;
}
function slotSelects(slots, name = "slot", max = G().slotMax) {
  const arr = (slots || []).slice().sort((a, b) => b - a);
  return `<div class="g3">${[0, 1, 2].map((i) => `<select data-${name}="${i}" aria-label="スロット${i + 1}">${slotOptions(max, arr[i] || 0)}</select>`).join("")}</div>`;
}
function readSlots(m, name = "slot") {
  return [...m.querySelectorAll(`[data-${name}]`)].map((s) => +s.value).filter((v) => v > 0).sort((a, b) => b - a);
}
// 種別付きスロット入力（ワイルズの光るお守り）
function typedSlotRows(slots, wslots) {
  const list = [...(wslots || []).map((s) => [s, "W"]), ...(slots || []).map((s) => [s, "A"])];
  return [0, 1, 2].map((i) => {
    const [sz, ty] = list[i] || [0, "A"];
    return `<div class="g2"><select data-tsize="${i}" aria-label="スロット${i + 1}">${slotOptions(3, sz)}</select>
      <select data-ttype="${i}" aria-label="スロット${i + 1}の種別"><option value="A" ${ty === "A" ? "selected" : ""}>防具用</option><option value="W" ${ty === "W" ? "selected" : ""}>武器用</option></select></div>`;
  }).join("");
}
function readTypedSlots(m) {
  const slots = [], wslots = [];
  for (let i = 0; i < 3; i++) {
    const sz = +m.querySelector(`[data-tsize="${i}"]`).value;
    if (!sz) continue;
    (m.querySelector(`[data-ttype="${i}"]`).value === "W" ? wslots : slots).push(sz);
  }
  return { slots: slots.sort((a, b) => b - a), wslots: wslots.sort((a, b) => b - a) };
}

// ======================================================================
// 検索条件の保存・呼び出し・共有（タイトルごと）
//  保存する内容: スキル条件（並び順＝優先度）・武器の指定・検索対象スイッチ・最大件数
//  所持登録・装飾品の所持数などの「手持ち側の状態」は含めない
// ======================================================================
const COND_OPT_KEYS = ["includeUnowned", "includeQurious", "pruneDominated", "onlyFullSoft", "useDecoCount", "limit"];
function currentCond() {
  const st = S();
  const o = st.simOpts;
  return {
    conds: st.conds.map((c) => ({ skill: c.skill, level: c.level, required: !!c.required })),
    weapon: { weapon: o.weapon, weaponType: o.weaponType || "", weaponSlots: (o.weaponSlots || []).filter((v) => v > 0).sort((a, b) => b - a) },
    opts: Object.fromEntries(COND_OPT_KEYS.map((k) => [k, o[k]])),
  };
}
// 中身の比較用（検索結果に影響しない差は無視する）
function condSig(c) {
  if (!c) return "";
  const w = c.weapon || {};
  return JSON.stringify([
    (c.conds || []).map((x) => [x.skill, x.level, !!x.required]),
    [w.weapon, isW() ? w.weaponType || "" : "", w.weapon === "manual" ? (w.weaponSlots || []).filter((v) => v > 0).sort((a, b) => b - a) : []],
    COND_OPT_KEYS.map((k) => (c.opts || {})[k]),
  ]);
}
const condName = (x) => x.name || `検索条件（${x.no}）`;
function nextCondNo() {
  const st = S();
  return Math.max(0, ...st.savedConds.map((x) => x.no || 0), (st.regSeq || {}).savedConds || 0) + 1;
}
const activeSaved = () => (S().activeCondId ? S().savedConds.find((x) => x.id === S().activeCondId) || null : null);
function condDirty() {
  const a = activeSaved();
  return a ? condSig(a.cond) !== condSig(currentCond()) : false;
}
// 今の条件がどこにも保存されていない（呼び出す前に確認が必要）か
function condUnsaved() {
  const cur = currentCond();
  if (!cur.conds.length) return false;
  const sig = condSig(cur);
  return !S().savedConds.some((x) => condSig(x.cond) === sig);
}
// 一覧用の短い要約
function condSkillsText(c) {
  return (c.conds || []).map((x) => `<button type="button" class="sk-link" data-skill-info="${esc(x.skill)}">${esc(condText(x))}</button>${x.required ? "" : '<span class="muted">（希望）</span>'}`).join("・") || '<span class="muted">スキルなし</span>';
}
function condWeaponText(c) {
  const w = c.weapon || {};
  const slots = (w.weaponSlots || []).join("-") || "なし";
  if (isW()) {
    const t = w.weaponType || M.weaponTypes[0];
    if (w.weapon === "manual") return `${t}・スロット指定 ${slots}`;
    if ((w.weapon || "").startsWith("ar:")) { const a = S().artians.find((x) => "ar:" + x.id === w.weapon); return a ? `${t}・No.${a.no} ${artianItem(a).name}` : `${t}・アーティア（削除済み）`; }
    if (WEAPON[w.weapon]) return `${t}・${WEAPON[w.weapon].name}`;
    return `${t}すべて`;
  }
  if (w.weapon === "manual" || !w.weapon) return `スロット指定 ${slots}`;
  if (w.weapon === "all") return "登録武器すべて";
  const x = S().weapons.find((y) => y.id === w.weapon);
  return x ? `No.${x.no} ${x.name}` : "登録武器（削除済み）";
}

// 条件を今の検索条件に反映。データにないスキルや武器は外して知らせる
function applyCond(cond, opt = {}) {
  const dropped = [];
  const conds = [];
  for (const c of cond.conds || []) {
    const s = SKILL[c.skill];
    if (!s) { dropped.push(c.skill); continue; }
    conds.push({ skill: c.skill, level: Math.max(1, Math.min(c.level || 1, s.max)), required: !!c.required });
  }
  const w = { ...(cond.weapon || {}) };
  let weaponNote = "";
  if (isW()) {
    if (!M.weaponTypes.includes(w.weaponType)) w.weaponType = M.weaponTypes[0];
    const ok = w.weapon === "type" || w.weapon === "manual" || WEAPON[w.weapon] ||
      ((w.weapon || "").startsWith("ar:") && S().artians.some((a) => "ar:" + a.id === w.weapon));
    if (!ok) { w.weapon = "type"; weaponNote = "武器"; }
  } else {
    const ok = w.weapon === "manual" || w.weapon === "all" || S().weapons.some((x) => x.id === w.weapon);
    if (!ok) { w.weapon = "manual"; weaponNote = "武器"; }
  }
  update((s) => {
    s.conds = conds;
    if (cond.weapon) {
      s.simOpts.weapon = w.weapon;
      if (w.weaponType) s.simOpts.weaponType = w.weaponType;
      s.simOpts.weaponSlots = (w.weaponSlots || []).slice();
    }
    if (cond.opts) for (const k of COND_OPT_KEYS) if (cond.opts[k] !== undefined) s.simOpts[k] = cond.opts[k];
    s.activeCondId = opt.id || null;
    if (opt.id) {
      const x = s.savedConds.find((y) => y.id === opt.id);
      if (x) { x.usedAt = Date.now(); x.useCount = (x.useCount || 0) + 1; }
    }
  });
  const msg = [];
  if (dropped.length) msg.push(`スキル${dropped.length}件`);
  if (weaponNote) msg.push("武器の指定");
  toast(msg.length ? `${msg.join("・")}が見つからず外しました` : (opt.label || "呼び出しました"));
}
// 置き換え前の確認（今の条件が未保存・変更ありのとき）
function confirmReplace() {
  if (!S().conds.length) return true;
  if (condDirty()) return confirm("呼び出し中の条件に保存していない変更があります。置き換えますか？");
  if (!activeSaved() && condUnsaved()) return confirm("今の条件は保存されていません。置き換えますか？");
  return true;
}

// 保存シート。cond: 保存する条件（既定は今の条件）。fromCurrent: 今の条件から（上書き保存を選べる）
function saveCondDialog(cond = currentCond(), fromCurrent = true) {
  const act = fromCurrent ? activeSaved() : null;
  let mode = act ? "over" : "new";
  openModal({
    title: "検索条件を保存",
    body: '<div data-form></div>',
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      const f = m.querySelector("[data-form]");
      const render = () => {
        f.innerHTML = (act ? `<div class="seg" style="margin-bottom:12px" data-mode>
            <button data-md="over" class="${mode === "over" ? "on" : ""}">上書き保存</button><button data-md="new" class="${mode === "new" ? "on" : ""}">新規保存</button></div>` : "") +
          fsec("", fld("ニックネーム", `<input type="text" data-name value="${esc(mode === "over" ? act.name || "" : "")}" placeholder="${esc(mode === "over" ? condName(act) : `検索条件（${nextCondNo()}）`)}" maxlength="40">`)) +
          fsec("保存する内容", `<div class="pskills">${condSkillsText(cond)}</div><div class="meta" style="margin-top:4px">${esc(condWeaponText(cond))}</div>`);
      };
      render();
      f.addEventListener("click", (e) => {
        const b = e.target.closest("[data-md]");
        if (b) { mode = b.dataset.md; render(); }
      });
      m.querySelector("[data-save]").addEventListener("click", () => {
        const name = f.querySelector("[data-name]").value.trim();
        const now = Date.now();
        const rec = mode === "over"
          ? { ...act, name, cond: JSON.parse(JSON.stringify(cond)), updatedAt: now }
          : { id: uid(), name, cond: JSON.parse(JSON.stringify(cond)), createdAt: now, updatedAt: now, usedAt: now, useCount: 0 };
        if (!okToSave("savedConds", rec)) return;
        update((s) => {
          const i = s.savedConds.findIndex((x) => x.id === rec.id);
          if (i >= 0) s.savedConds[i] = rec; else s.savedConds.push(rec);
          if (fromCurrent) s.activeCondId = rec.id;
        });
        close();
        toast(mode === "over" ? "上書き保存しました" : "保存しました");
        rerender();
      });
    },
  });
}

// 一覧（呼び出し）シート
function condListDialog() {
  let q = "", sortKey = "updatedAt";
  const SORTS = [["updatedAt", "更新日"], ["useCount", "よく使う順"], ["usedAt", "最近使った順"], ["no", "登録順"], ["name", "名前"]];
  openModal({
    title: "検索条件の呼び出し",
    body: `<div class="row nowrap"><input type="search" class="grow" data-q placeholder="名前・スキル名" aria-label="絞り込み">
        <select data-sort aria-label="並び替え" style="width:auto">${SORTS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
      <div class="row" style="margin-top:8px"><button class="btn sm" data-paste>共有リンクを貼り付け</button></div>
      <div class="list" data-list style="margin-top:10px"></div>`,
    onMount(m, close) {
      const list = m.querySelector("[data-list]");
      const render = () => {
        const st = S();
        let arr = st.savedConds.slice();
        if (q) arr = arr.filter((x) => matchAny([condName(x), "No." + x.no, ...(x.cond.conds || []).map((c) => c.skill)], q));
        const key = { name: (x) => condName(x), no: (x) => x.no }[sortKey] || ((x) => x[sortKey] || 0);
        arr.sort((a, b) => (sortKey === "name" || sortKey === "no" ? cmp(key(a), key(b)) : cmp(key(b), key(a))));
        list.innerHTML = arr.map((x) => `<div class="item" data-scid="${x.id}">
            <div class="ttl"><span class="grow">${esc(condName(x))}${regNoHTML(x.no)}</span>${x.id === st.activeCondId ? '<span class="tag own">呼び出し中</span>' : ""}</div>
            <div class="pskills" style="margin-top:4px">${condSkillsText(x.cond)}</div>
            <div class="meta">${esc(condWeaponText(x.cond))}・${new Date(x.updatedAt || x.createdAt).toLocaleDateString("ja-JP")}</div>
            <div class="acts"><button class="btn sm primary" data-load>呼び出す</button><button class="btn sm" data-share>共有</button><button class="btn sm" data-edit>編集</button></div>
          </div>`).join("") || `<p class="muted">${st.savedConds.length ? "該当なし" : "未保存"}</p>`;
      };
      render();
      m.querySelector("[data-q]").addEventListener("input", (e) => { q = e.target.value; render(); });
      m.querySelector("[data-sort]").addEventListener("change", (e) => { sortKey = e.target.value; render(); });
      m.querySelector("[data-paste]").addEventListener("click", () => pasteShareDialog());
      list.addEventListener("click", (e) => {
        const row = e.target.closest("[data-scid]");
        if (!row) return;
        const x = S().savedConds.find((y) => y.id === row.dataset.scid);
        if (!x) return;
        if (e.target.closest("[data-load]")) {
          if (!confirmReplace()) return;
          close();
          applyCond(x.cond, { id: x.id, label: `「${condName(x)}」を呼び出しました` });
          setTab("search");
        } else if (e.target.closest("[data-share]")) {
          shareCondDialog(x.cond, x.name || condName(x));
        } else if (e.target.closest("[data-edit]")) {
          editCondDialog(x, render);
        }
      });
    },
  });
}

// 編集シート（ニックネーム・複製・削除）
function editCondDialog(x, onDone) {
  openModal({
    title: "検索条件を編集",
    body: fsec("", fld("ニックネーム", `<input type="text" data-name value="${esc(x.name || "")}" placeholder="${esc(`検索条件（${x.no}）`)}" maxlength="40">`)) +
      fsec("内容", `<div class="pskills">${condSkillsText(x.cond)}</div><div class="meta" style="margin-top:4px">${esc(condWeaponText(x.cond))}</div>`) +
      `<div class="row"><button class="btn sm" data-copy>複製</button><button class="btn sm danger" data-del>削除</button></div>`,
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      m.querySelector("[data-save]").addEventListener("click", () => {
        const name = m.querySelector("[data-name]").value.trim();
        update((s) => { const y = s.savedConds.find((z) => z.id === x.id); if (y) { y.name = name; y.updatedAt = Date.now(); } });
        close(); toast("保存しました"); onDone && onDone(); rerender();
      });
      m.querySelector("[data-copy]").addEventListener("click", () => {
        const now = Date.now();
        update((s) => { s.savedConds.push({ id: uid(), name: x.name ? x.name + "（コピー）" : "", cond: JSON.parse(JSON.stringify(x.cond)), createdAt: now, updatedAt: now, usedAt: now, useCount: 0 }); });
        close(); toast("複製しました"); onDone && onDone(); rerender();
      });
      m.querySelector("[data-del]").addEventListener("click", () => {
        if (!confirm(`「${condName(x)}」を削除しますか？`)) return;
        update((s) => { s.savedConds = s.savedConds.filter((z) => z.id !== x.id); if (s.activeCondId === x.id) s.activeCondId = null; });
        close(); toast("削除しました"); onDone && onDone(); rerender();
      });
    },
  });
}

// 条件を変えるたびに、検索タブ上部の「変更あり」表示だけを更新する
onChange(() => {
  if (tab !== "search" || !M) return;
  const el = view.querySelector(".condbar .cb-name");
  const a = activeSaved();
  if (!el || !a) return;
  const dirty = condDirty();
  const tag = el.querySelector(".tag.warn");
  if (dirty && !tag) el.insertAdjacentHTML("beforeend", ' <span class="tag warn">変更あり</span>');
  if (!dirty && tag) tag.remove();
});

// ---- 共有: 条件を URL（?share=...）にして送る。受け取った側は開くだけで取り込める ----
// 他の端末にない登録武器・アーティアは、スロット指定に置き換えて送る
function portableCond(cond) {
  const c = JSON.parse(JSON.stringify(cond));
  const w = c.weapon || {};
  if (isW() && (w.weapon || "").startsWith("ar:")) {
    const a = S().artians.find((x) => "ar:" + x.id === w.weapon);
    c.weapon = { ...w, weapon: "manual", weaponSlots: a ? (a.wslots || [3, 3, 3]).slice() : w.weaponSlots };
  } else if (!isW() && w.weapon && w.weapon !== "manual" && w.weapon !== "all") {
    const x = S().weapons.find((y) => y.id === w.weapon);
    c.weapon = { ...w, weapon: "manual", weaponSlots: x ? (x.slots || []).slice() : w.weaponSlots };
  } else if (!isW() && w.weapon === "all") {
    c.weapon = { ...w, weapon: "manual" };
  }
  return c;
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
async function encodeShare(cond, name) {
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, g: getGame(), n: name || "", c: portableCond(cond) }));
  if (typeof CompressionStream === "function") {
    try { return "z" + b64url(await pipe(json, new CompressionStream("deflate-raw"))); } catch (e) { /* 圧縮できない環境はそのまま */ }
  }
  return "j" + b64url(json);
}
async function decodeShare(code) {
  const kind = code[0], body = unb64url(code.slice(1));
  const bytes = kind === "z" ? await pipe(body, new DecompressionStream("deflate-raw")) : body;
  const obj = JSON.parse(new TextDecoder().decode(bytes));
  if (!obj || obj.v !== 1 || !obj.c || !Array.isArray(obj.c.conds)) throw new Error("形式が正しくありません");
  return obj;
}
function shareUrl(code) {
  return `${location.origin}${location.pathname}?share=${code}#search`;
}
function shareCondDialog(cond, name) {
  openModal({
    title: "検索条件を共有",
    body: fsec("", `<div class="pname">${esc(name)}</div><div class="pskills" style="margin-top:4px">${condSkillsText(cond)}</div>`) +
      fsec("リンク", `<input type="text" readonly data-url value="作成中…" aria-label="共有リンク">`),
    foot: `<button class="btn" data-copy disabled>リンクをコピー</button>${navigator.share ? '<button class="btn primary" data-send disabled>共有…</button>' : ""}`,
    async onMount(m) {
      const url = shareUrl(await encodeShare(cond, name));
      const inp = m.querySelector("[data-url]");
      inp.value = url;
      m.querySelectorAll("[data-copy],[data-send]").forEach((b) => (b.disabled = false));
      m.querySelector("[data-copy]").addEventListener("click", () => {
        navigator.clipboard.writeText(url).then(() => toast("リンクをコピーしました"), () => { inp.focus(); inp.select(); toast("リンクを選択しました。コピーしてください"); });
      });
      m.querySelector("[data-send]")?.addEventListener("click", () => {
        navigator.share({ title: `検索条件: ${name}`, url }).catch(() => {});
      });
    },
  });
}
// 受け取った条件の確認シート
function importCondDialog(obj) {
  const name = obj.n || "共有された検索条件";
  openModal({
    title: "共有された検索条件",
    body: fsec("", `<div class="pname">${esc(name)}</div><div class="pskills" style="margin-top:4px">${condSkillsText(obj.c)}</div><div class="meta" style="margin-top:4px">${esc(condWeaponText(obj.c))}</div>`),
    foot: '<button class="btn" data-use>呼び出すだけ</button><button class="btn primary" data-keep>保存して呼び出す</button>',
    onMount(m, close) {
      m.querySelector("[data-use]").addEventListener("click", () => {
        if (!confirmReplace()) return;
        close(); modalRoot.innerHTML = ""; applyCond(obj.c, { label: "呼び出しました（未保存）" }); setTab("search");
      });
      m.querySelector("[data-keep]").addEventListener("click", () => {
        const now = Date.now();
        const rec = { id: uid(), name: obj.n || "", cond: obj.c, createdAt: now, updatedAt: now, usedAt: now, useCount: 0 };
        if (!okToSave("savedConds", rec)) return;
        if (!confirmReplace()) return;
        update((s) => { s.savedConds.push(rec); });
        close(); modalRoot.innerHTML = ""; applyCond(rec.cond, { id: rec.id, label: "保存して呼び出しました" }); setTab("search");
      });
    },
  });
}
async function openShareCode(code) {
  try {
    const obj = await decodeShare(code);
    if (obj.g !== getGame()) await switchGame(obj.g);
    importCondDialog(obj);
  } catch (e) {
    alert("共有リンクを読み込めませんでした: " + e.message);
  }
}
function pasteShareDialog() {
  openModal({
    title: "共有リンクを貼り付け",
    body: fsec("", fld("リンク", '<textarea data-text style="min-height:96px" placeholder="https://…?share=…"></textarea>')),
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-go>取り込む</button>',
    onMount(m, close) {
      m.querySelector("[data-go]").addEventListener("click", () => {
        const t = m.querySelector("[data-text]").value.trim();
        const mm = /share=([A-Za-z0-9_-]+)/.exec(t) || /^([zj][A-Za-z0-9_-]+)$/.exec(t);
        if (!mm) { toast("共有リンクが見つかりません"); return; }
        close();
        openShareCode(mm[1]);
      });
    },
  });
}

// ======================================================================
// 画面: 検索
// ======================================================================
let condEdit = false; // スキル条件の「並べ替え」中（↑↓✕を出す）
// スキル条件の行に出す短いLv表記（例: Lv7 / 力自慢Ⅱ）。プルダウンの幅を抑えるため
const condLvLabel = (name, v) => (SKILL[name]?.thresholds ? SKILL[name].names[v - 1] : "Lv" + v);
function renderSearch() {
  const st = S();
  const o = st.simOpts;
  const conds = st.conds;
  if (!conds.length) condEdit = false;
  const condHTML = conds.length ? conds.map((c, i) => {
    const sk = SKILL[c.skill];
    const max = sk ? sk.max : 7;
    const ctl = condEdit
      ? `<button class="btn icon" data-act="cond-up" ${i === 0 ? "disabled" : ""} aria-label="${esc(c.skill)}の優先度を上げる">↑</button>
        <button class="btn icon" data-act="cond-down" ${i === conds.length - 1 ? "disabled" : ""} aria-label="${esc(c.skill)}の優先度を下げる">↓</button>
        <button class="btn icon danger" data-act="cond-del" data-swipe-del aria-label="${esc(c.skill)}を削除">✕</button>`
      : `<select class="lv-sel" data-act="cond-lv" aria-label="${esc(c.skill)}のLv">${lvOptions(max, c.level, (v) => condLvLabel(c.skill, v))}</select>
        <button type="button" class="req-chip ${c.required ? "on" : ""}" data-act="cond-req" aria-pressed="${c.required ? "true" : "false"}" aria-label="${esc(c.skill)}: ${c.required ? "必須" : "希望"}（押すと切り替え）">${c.required ? "必須" : "希望"}</button>
        <button hidden data-act="cond-del" data-swipe-del aria-label="${esc(c.skill)}を削除"></button>`;
    return `<div class="cond ${c.required ? "req" : ""}" data-i="${i}" data-swipe>
      <span class="pri" title="優先度">${i + 1}</span>
      <button type="button" class="nm sk-link" data-skill-info="${esc(c.skill)}">${esc(c.skill)}</button>
      <span class="ctl">${ctl}</span></div>`;
  }).join("") : '<p class="muted" style="margin:0">スキル未選択</p>';
  const nReq = conds.filter((c) => c.required).length;

  const act = activeSaved();
  const nSaved = st.savedConds.length;
  view.innerHTML = `
  <div class="condbar">
    <div class="cb-name">${act
      ? `<b>${esc(condName(act))}</b>${regNoHTML(act.no)}${condDirty() ? ' <span class="tag warn">変更あり</span>' : ""}`
      : '<span class="muted">保存していない条件</span>'}</div>
    <button class="btn sm" data-act="cond-save" ${conds.length ? "" : "disabled"}>保存</button>
    <button class="btn sm" data-act="cond-load">呼び出し${nSaved ? ` <span class="cnt">${nSaved}</span>` : ""}</button>
  </div>
  <div class="grid2">
  <div>
    <h2><span class="grow">スキル${conds.length ? ` <span class="muted h-sub">必須${nReq}・希望${conds.length - nReq}</span>` : ""}</span>
      ${condEdit ? '<button class="btn sm danger" data-act="cond-clear">すべて削除</button>' : ""}
      <button class="btn sm" data-act="cond-edit" ${conds.length ? "" : "disabled"} aria-pressed="${condEdit ? "true" : "false"}">${condEdit ? "完了" : "並べ替え"}</button>
      ${condEdit ? "" : '<button class="btn sm primary" data-act="cond-add">＋追加</button>'}</h2>
    <div class="card conds">${condHTML}</div>
  </div>
  <div>
    ${isW() ? wildsWeaponSection() : sbWeaponSection()}
    <h2>検索対象</h2>
    <button type="button" class="card sum-btn" data-act="opts"><span class="grow">${esc(optsSummary())}</span>${ICON_CHEVRON}</button>
  </div>
  </div>
  <div class="runbar">
    <button class="btn primary block" data-act="run" ${conds.length ? "" : "disabled"}>検索</button>
    <button class="btn hide" data-act="cancel">中止</button>
  </div>
  <div class="progress" id="progress"></div>`;
  view.insertAdjacentHTML("afterbegin", searchSegHTML());
}
// 検索対象の要約（1行）。押すとシートで切り替える
function optsSummary() {
  const st = S();
  const o = st.simOpts;
  const w = isW();
  const augCount = w ? st.artians.filter((a) => a.enabled !== false).length : st.qurious.filter((q) => q.enabled !== false).length;
  const aug = w ? "アーティア" : "傀異";
  return [
    o.includeUnowned ? "未所持も使う" : "所持のみ",
    o.includeQurious ? `${aug} ${augCount}件` : `${aug}なし`,
    o.useDecoCount ? "珠の所持数" : "",
    o.pruneDominated ? "" : "下位互換も",
    o.onlyFullSoft ? "希望全達成のみ" : "",
    `${o.limit.toLocaleString()}件まで`,
  ].filter(Boolean).join("・");
}
function openOptsSheet() {
  const body = () => {
    const st = S();
    const o = st.simOpts;
    const w = isW();
    const augCount = w ? st.artians.filter((a) => a.enabled !== false).length : st.qurious.filter((q) => q.enabled !== false).length;
    return `<div class="card">
      <label class="switch"><span class="txt">未所持の装備も使う</span><input type="checkbox" data-opt="includeUnowned" ${o.includeUnowned ? "checked" : ""}></label>
      <label class="switch"><span class="txt">${w ? "アーティアを使う" : "傀異錬成防具を使う"} <span class="muted small">${augCount}件</span></span><input type="checkbox" data-opt="includeQurious" ${o.includeQurious ? "checked" : ""}></label>
      <label class="switch"><span class="txt">装飾品の所持数を反映</span><input type="checkbox" data-opt="useDecoCount" ${o.useDecoCount ? "checked" : ""}></label>
      <label class="switch"><span class="txt">下位互換を除外（高速）</span><input type="checkbox" data-opt="pruneDominated" ${o.pruneDominated ? "checked" : ""}></label>
      <label class="switch"><span class="txt">希望スキル全達成のみ</span><input type="checkbox" data-opt="onlyFullSoft" ${o.onlyFullSoft ? "checked" : ""}></label>
    </div>
    <div class="card">${fld("最大件数", `<select data-act="limit">${[100000, 20000, 5000, 1000, 500, 100].map((v) => `<option value="${v}" ${o.limit === v ? "selected" : ""}>${v.toLocaleString()}件</option>`).join("")}</select>`)}</div>`;
  };
  openModal({
    title: "検索対象", body: body(),
    onMount(modal) {
      modal.addEventListener("change", (e) => {
        const t = e.target;
        if (t.dataset.opt) update((s) => { s.simOpts[t.dataset.opt] = t.checked; });
        else if (t.dataset.act === "limit") update((s) => { s.simOpts.limit = +t.value; });
        else return;
        if (tab === "search") renderSearch(); // 下の画面の要約も更新
      });
    },
  });
}

function sbWeaponSection() {
  const o = S().simOpts;
  const weapons = S().weapons;
  return `<h2>武器</h2>
    <div class="card">
      <div class="field"><select data-act="weapon-sel" aria-label="武器">
        <option value="manual" ${o.weapon === "manual" ? "selected" : ""}>スロット指定</option>
        ${weapons.length ? `<option value="all" ${o.weapon === "all" ? "selected" : ""}>登録武器すべて（${weapons.filter((w) => w.enabled !== false).length}）</option>` : ""}
        ${weapons.map((w) => `<option value="${w.id}" ${o.weapon === w.id ? "selected" : ""}>No.${w.no} ${esc(w.name)}（${(w.slots || []).join("-") || "スロなし"}）</option>`).join("")}
      </select></div>
      <div class="${o.weapon === "manual" ? "" : "hide"}">${fld("スロット", slotSelects(o.weaponSlots, "wslot"))}</div>
    </div>`;
}

function wildsWeaponSection() {
  const st = S();
  const o = st.simOpts;
  const type = o.weaponType || M.weaponTypes[0];
  const arts = st.artians.filter((a) => a.type === type);
  const owned = M.weapons.filter((w) => w.type === type && st.ownedWeapons[w.id]);
  const all = M.weapons.filter((w) => w.type === type);
  const wsel = ["manual", "type"].includes(o.weapon) || o.weapon.startsWith("ar:") || WEAPON[o.weapon] ? o.weapon : "type";
  const opt = (v, l) => `<option value="${esc(v)}" ${wsel === v ? "selected" : ""}>${esc(l)}</option>`;
  const wlabel = (w) => `${w.name}（${w.slots.join("-") || "スロなし"}${Object.keys(w.skills).length ? " / " + Object.entries(w.skills).map(([k, v]) => k + v).join(" ") : ""}）`;
  return `<h2>武器</h2>
    <div class="card">
      ${fld("武器種", `<select data-act="wtype">${M.weaponTypes.map((t) => `<option ${t === type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`)}
      <div class="field"><div class="field-lbl">武器</div><select data-act="weapon-sel">
        ${opt("type", `${type}すべて（${(o.includeUnowned ? all.length : owned.length) + (o.includeQurious ? arts.filter((a) => a.enabled !== false).length : 0)}）`)}
        ${opt("manual", "スロット指定")}
        ${arts.length ? `<optgroup label="アーティア">${arts.map((a) => opt("ar:" + a.id, `No.${a.no} ${artianItem(a).name}（${Object.keys(a.skills || {}).join("・") || "スキルなし"}）`)).join("")}</optgroup>` : ""}
        ${owned.length ? `<optgroup label="所持武器">${owned.map((w) => opt(w.id, wlabel(w))).join("")}</optgroup>` : ""}
        <optgroup label="すべての武器">${all.map((w) => opt(w.id, wlabel(w))).join("")}</optgroup>
      </select></div>
      <div class="${wsel === "manual" ? "" : "hide"}">${fld("スロット", slotSelects(o.weaponSlots, "wslot", 3))}</div>
    </div>`;
}

function buildInput() {
  const st = S();
  const o = st.simOpts;
  const w = isW();
  const parts = {};
  const keyMap = {};
  const pack = (it) => ({ key: it.key, name: it.name, slots: it.slots || [], wslots: it.wslots || [], skills: it.skills, def: it.def || 0, res: it.res || [0, 0, 0, 0, 0], pref: it.pref || 0 });
  for (const p of PARTS) {
    const arr = [];
    for (const a of M.armors) {
      if (a.part !== p || !sexOk(a) || st.excludedArmor[a.id]) continue;
      if (!o.includeUnowned && !st.ownedArmor[a.id]) continue;
      const it = { key: a.id, name: a.name, slots: a.slots, skills: a.skills, def: a.def, res: a.res, pref: st.ownedArmor[a.id] ? 1 : 0 };
      arr.push(pack(it));
      keyMap[it.key] = { ...it, kind: "armor", rarity: a.rarity };
    }
    if (!w && o.includeQurious) {
      for (const q of st.qurious) {
        if (q.enabled === false) continue;
        const it = quriousItem(q);
        if (!it || it.part !== p || !sexOk(it.base)) continue;
        arr.push(pack({ ...it, pref: 2 }));
        keyMap[it.key] = { ...it, kind: "qurious" };
      }
    }
    parts[p] = arr;
  }
  // 護石
  const charms = st.charms.filter((c) => c.enabled !== false).map((c) => { const it = charmItem(c); keyMap[it.key] = { ...it, kind: "charm" }; return pack({ ...it, pref: 2 }); });
  if (w) {
    for (const c of M.charms) {
      if (!o.includeUnowned && !st.ownedCharms[c.id]) continue;
      const it = fixedCharmItem(c);
      keyMap[it.key] = { ...it, kind: "fcharm" };
      charms.push(pack(it));
    }
  }
  parts.charm = charms;
  // 武器
  let ws = [];
  const manual = { key: "w:manual", name: "武器（スロット指定）", slots: [], wslots: [], skills: {}, def: 0 };
  if (w) {
    manual.wslots = o.weaponSlots.filter((s) => s > 0);
    const type = o.weaponType || M.weaponTypes[0];
    if (o.weapon === "manual") ws = [manual];
    else if (o.weapon.startsWith("ar:")) { const a = st.artians.find((x) => "ar:" + x.id === o.weapon); ws = a ? [{ ...artianItem(a), kind: "artian" }] : []; }
    else if (WEAPON[o.weapon]) ws = [{ ...wildsWeaponItem(WEAPON[o.weapon]), kind: "weapon" }];
    else {
      ws = M.weapons.filter((x) => x.type === type && (o.includeUnowned || st.ownedWeapons[x.id])).map((x) => ({ ...wildsWeaponItem(x), kind: "weapon" }));
      if (o.includeQurious) ws.push(...st.artians.filter((a) => a.type === type && a.enabled !== false).map((a) => ({ ...artianItem(a), kind: "artian" })));
    }
  } else {
    manual.slots = o.weaponSlots.filter((s) => s > 0);
    if (o.weapon === "manual" || !st.weapons.length) ws = [manual];
    else if (o.weapon === "all") ws = st.weapons.filter((x) => x.enabled !== false).map(weaponItem);
    else { const x = st.weapons.find((y) => y.id === o.weapon); ws = x ? [weaponItem(x)] : [manual]; }
  }
  if (!ws.length) ws = [manual];
  for (const x of ws) keyMap[x.key] = { kind: "weapon", ...x };
  parts.weapon = ws.map(pack);

  const decos = M.decos.map((d) => ({
    name: d.name, size: d.size, type: d.type || "A", skills: d.skills,
    count: o.useDecoCount ? (st.decoCount[d.name] == null ? null : st.decoCount[d.name]) : null,
  }));
  const skillMax = Object.fromEntries(M.skills.map((s) => [s.name, maxPts(s.name)]));
  const conds = st.conds.map((c) => ({ ...c }));
  return {
    input: { parts, decos, conds: conds.map((c) => ({ ...c, level: lvToPts(c.skill, c.level) })), skillMax, opts: { limit: o.limit, pruneDominated: o.pruneDominated, onlyFullSoft: o.onlyFullSoft } },
    keyMap, conds,
  };
}

function runSearch() {
  const { input, keyMap, conds } = buildInput();
  const condAtSearch = currentCond();
  const prog = document.getElementById("progress");
  const runBtn = view.querySelector('[data-act="run"]');
  const cancelBtn = view.querySelector('[data-act="cancel"]');
  if (worker) worker.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  runBtn.disabled = true;
  runBtn.textContent = "検索中…";
  cancelBtn.classList.remove("hide");
  prog.textContent = "探索を開始しました…";
  const t0 = Date.now();
  const finish = () => {
    runBtn.disabled = false;
    runBtn.textContent = "検索";
    cancelBtn.classList.add("hide");
  };
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") {
      prog.textContent = `探索中… ${m.found.toLocaleString()}件見つかりました（${((Date.now() - t0) / 1000).toFixed(1)}秒）`;
    } else if (m.type === "done") {
      // 上位の提案を続けて調べる間は Worker を残す
      if (!m.suggesting && !m.diagnosing) { worker.terminate(); worker = null; }
      finish();
      last = { out: m.out, keyMap, conds, cond: condAtSearch, targets: Object.fromEntries(input.conds.map((c) => [c.skill, c.level])), at: new Date(), suggest: m.suggesting ? "pending" : [], diag: m.diagnosing ? "pending" : null };
      resultShown = 30;
      prog.textContent = "";
      toast(`${m.out.results.length.toLocaleString()}件見つかりました`);
      setTab("results");
    } else if (m.type === "suggest") {
      worker.terminate();
      worker = null;
      if (last) last.suggest = m.list;
      const box = document.getElementById("suggest-box");
      if (box) box.outerHTML = suggestHTML();
    } else if (m.type === "diagnose-progress") {
      const box = document.getElementById("diag-box");
      if (box) box.querySelector(".muted").textContent = `組めない原因を調べています…（${m.done}/${m.total}）`;
    } else if (m.type === "diagnose") {
      worker.terminate();
      worker = null;
      if (last) last.diag = m.diag;
      const box = document.getElementById("diag-box");
      if (box) box.outerHTML = diagHTML();
    } else if (m.type === "error") {
      worker.terminate();
      worker = null;
      finish();
      prog.textContent = "エラー: " + m.message;
    }
  };
  worker.onerror = (e) => {
    finish();
    prog.textContent = "エラー: " + (e.message || "Worker の起動に失敗しました");
  };
  input.upgrades = conds.map((c, i) => {
    const max = SKILL[c.skill]?.max || c.level;
    const steps = [];
    for (let L = c.level + 1; L <= max; L++) steps.push({ lv: L, pts: lvToPts(c.skill, L) });
    return { i, steps };
  }).filter((u) => u.steps.length);
  // 該当なしのときの原因調べ用: 必須の条件を1つずつ下げる候補（高いLvから。0 = 外す）
  input.downs = conds.map((c, i) => {
    if (!c.required) return null;
    const steps = [];
    for (let L = c.level - 1; L >= 1; L--) steps.push({ lv: L, pts: lvToPts(c.skill, L) });
    return { i, steps };
  }).filter(Boolean);
  worker.postMessage(input);
  cancelBtn.onclick = () => {
    if (worker) worker.terminate();
    worker = null;
    finish();
    prog.textContent = "中止しました";
  };
}

// ======================================================================
// 画面: 結果
// ======================================================================
function isOwnedItem(it) {
  if (!it) return false;
  const st = S();
  return it.kind === "qurious" || it.kind === "charm" || it.kind === "artian" ||
    (it.kind === "armor" && st.ownedArmor[it.key]) || (it.kind === "weapon" && st.ownedWeapons[it.key]) || (it.kind === "fcharm" && st.ownedCharms[it.key]);
}
// ---- 結果の会心率（最低〜最大） ----
// always: 常に発動するスキル。cond: 条件つきのスキル（[Lvごとの値, 条件]。最大にだけ入れる。状態で変わるものは高い方）
const AFF_TABLE = {
  sb: {
    always: { "見切り": [5, 10, 15, 20, 25, 30, 40] },
    cond: {
      "弱点特効": [[15, 30, 50], "肉質45以上の部位"], "挑戦者": [[3, 5, 7, 10, 15], "モンスターが怒り中"],
      "攻勢": [[0, 10, 20], "毒・麻痺・属性やられの相手"], "力の解放": [[10, 20, 30, 40, 50], "発動中"],
      "渾身": [[10, 20, 30], "スタミナ満タンを維持"], "抜刀術【技】": [[10, 20, 40], "武器出し攻撃の後"],
      "奮闘": [[10, 15, 20], "赤ゲージ60%以上"], "狂竜症【蝕】": [[20, 25, 25], "克服後"],
    },
  },
  wilds: {
    always: { "見切り": [4, 8, 12, 16, 20] },
    cond: {
      "弱点特効": [[8, 15, 25, 35, 50], "弱点の傷口"], "挑戦者": [[3, 5, 7, 10, 15], "モンスターが怒り中"],
      "攻勢": [[0, 5, 10, 15, 20], "毒・麻痺の相手"], "力の解放": [[10, 20, 30, 40, 50], "発動中"],
      "渾身": [[10, 20, 30], "スタミナ満タンを維持"], "抜刀術【技】": [[50, 75, 100], "抜刀攻撃"],
      "濡れ刃紋": [[7, 14, 21], "泡状態"], "無我の境地": [[3, 6, 10], "狂竜ウイルス克服状態"],
    },
  },
};
// { min, max, weapon: 武器の会心率が分かるか, parts: 内訳 }。値は100%で切らない（内訳で確認できるように）
// 武器の会心率は、登録武器（サンブレイク）のときだけ分かる
function affRange(r) {
  if (r._aff) return r._aff;
  const t = AFF_TABLE[isW() ? "wilds" : "sb"];
  const wp = r.pieces.find((p) => p.part === "weapon");
  const wa = wp && last.keyMap[wp.items[0]]?.w?.affinity;
  const known = typeof wa === "number";
  const at = (v, lv) => v[Math.min(lv, v.length) - 1];
  const parts = [{ name: "", v: known ? wa : 0 }];
  for (const [n, v] of Object.entries(t.always)) if (r.skills[n]) parts.push({ name: n, lv: r.skills[n], v: at(v, r.skills[n]) });
  for (const [n, [v, label]] of Object.entries(t.cond)) if (r.skills[n] && at(v, r.skills[n])) parts.push({ name: n, lv: r.skills[n], v: at(v, r.skills[n]), cond: label });
  const min = parts.filter((p) => !p.cond).reduce((a, p) => a + p.v, 0);
  const max = parts.reduce((a, p) => a + p.v, 0);
  return (r._aff = { min, max, weapon: known, parts });
}
// 会心率の内訳シート。parts: [{name(空=武器), lv, v, cond}]
function affSheet({ parts, weapon = true, total, min, max }) {
  const row = (p) => `<div class="aff-row"><span class="grow">${p.name ? `<button type="button" class="sk-link" data-skill-info="${esc(p.name)}">${esc(p.name)}</button> ${esc(shortLv(p.name, p.lv))}` : (weapon ? "武器" : '武器 <span class="muted small">不明（0%）</span>')}${p.cond ? `<small class="muted">${esc(p.cond)}</small>` : ""}</span><b>${pct(p.v)}</b></div>`;
  const tot = (label, v) => `<div class="aff-row aff-tot"><span class="grow">${label}</span><b>${pct(v)}</b></div>`;
  const cap = (v) => (v > 100 ? `<p class="muted small" style="margin:6px 0 0">100%を超えた分（${v - 100}%）は効果なし</p>` : "");
  const always = parts.filter((p) => !p.cond), conds = parts.filter((p) => p.cond);
  const body = total != null
    ? fsec("発動中", always.map(row).join("") + tot("合計", total) + cap(total))
    : fsec("常に", always.map(row).join("") + tot("最低", min)) +
      (conds.length ? fsec("条件つき（すべて発動したとき）", conds.map(row).join("") + tot("最大", max) + cap(max)) : "");
  openModal({ title: "会心率の内訳", body });
}
const pct = (v) => (v > 0 ? "+" : "") + v + "%";
function resultKeyFns() {
  const capOf = (arr) => (arr || []).reduce((a, n, k) => a + n * k, 0);
  return {
    priority: (r) => r._i,
    freeCount: (r) => r.freeCount,
    freeCap: (r) => r.freeCap,
    freeCapA: (r) => capOf(r.freeA),
    freeCapW: (r) => capOf(r.freeW),
    free4: (r) => r.free[4],
    free3: (r) => r.free[3] + r.free[4],
    free2: (r) => r.free[2] + r.free[3] + r.free[4],
    def: (r) => r.def,
    affMin: (r) => affRange(r).min,
    affMax: (r) => affRange(r).max,
    res0: (r) => r.res[0], res1: (r) => r.res[1], res2: (r) => r.res[2], res3: (r) => r.res[3], res4: (r) => r.res[4],
    softMet: (r) => r.softMet,
    upg: (r) => (r.upgrades || []).reduce((a, u) => a + (u.to - u.from), 0),
    owned: (r) => r.pieces.filter((p) => isOwnedItem(last.keyMap[p.items[0]])).length,
    skillTotal: (r) => Object.values(r.skills).reduce((a, b) => a + b, 0),
    __skill: (name) => (r) => r.skills[name] || 0,
  };
}
const RESULT_SORTS = () => [
  ["priority", "優先度順"],
  ["freeCount", "空きスロット数"],
  ["freeCap", "空きスロット合計Lv"],
  ...(isW() ? [["freeCapW", "空き武器スロット合計Lv"], ["freeCapA", "空き防具スロット合計Lv"]] : [["free4", "空きLv4スロット数"]]),
  ["free3", isW() ? "空きLv3スロット数" : "空きLv3以上スロット数"],
  ["free2", "空きLv2以上スロット数"],
  ["def", "防御力"],
  ["affMax", "会心率（最大）"],
  ["affMin", "会心率（最低）"],
  ...RES_LABEL.map((l, i) => ["res" + i, l + "耐性"]),
  ["softMet", "希望スキル達成数"],
  ["upg", "空きで上げられるLv"],
  ["owned", "所持装備の数"],
  ["skillTotal", "スキルLv合計"],
  ...(last ? last.conds.map((c) => ["skill:" + c.skill, "スキル: " + c.skill]) : []),
];

function freeHTML(free, freeW) {
  let h = "";
  if (isW() && freeW) {
    const fa = free.map((n, k) => n - (freeW[k] || 0));
    h += freeW.map((n, k) => (k && n ? `${slotTag(k, "W", true)}×${n}` : "")).join(" ");
    h += " " + fa.map((n, k) => (k && n ? `${slotTag(k, "A", true)}×${n}` : "")).join(" ");
  } else {
    h = free.map((n, k) => (k && n ? `${slotTag(k, "A", true)}×${n}` : "")).join(" ");
  }
  return h.trim() || "なし";
}

// 検索タブの上部: 条件と結果の切り替え（検索しないと結果は出ないので、同じタブにまとめる）
function searchSegHTML() {
  const n = last ? last.out.results.length : null;
  return `<div class="seg search-seg" data-search-seg>
    <button data-sseg="search" class="${tab === "search" ? "on" : ""}">条件</button>
    <button data-sseg="results" class="${tab === "results" ? "on" : ""}">結果${n != null ? ` <span class="cnt">${n.toLocaleString()}</span>` : ""}</button></div>`;
}
// 「Lv4」「力自慢Ⅱ」のような短い表記
const shortLv = (name, lv) => (SKILL[name]?.thresholds ? SKILL[name].names[lv - 1] : "Lv" + lv);
// 上位の提案: 条件のスキルをもっと上のLvでも組めるか
function suggestHTML() {
  if (!last || !last.out.results.length) return "";
  const sg = last.suggest;
  if (sg === "pending") return '<div class="card suggest" id="suggest-box"><span class="muted small">上位の提案を確認中…</span></div>';
  if (!sg || !sg.length) return '<div id="suggest-box"></div>';
  return `<div class="card suggest" id="suggest-box"><h4>上位の提案</h4>${sg.map((u) => {
    const c = last.conds[u.i];
    return `<div class="sg-row"><span class="grow"><button type="button" class="sk-link" data-skill-info="${esc(u.skill)}">${esc(u.skill)}</button> ${esc(shortLv(u.skill, c.level))} → <b>${esc(shortLv(u.skill, u.lv))}</b> まで組めます</span>
      <button class="btn sm" data-act="up-apply" data-i="${u.i}" data-lv="${u.lv}">${esc(shortLv(u.skill, u.lv))}で検索</button></div>`;
  }).join("")}</div>`;
}
// 該当なしのとき、組めない原因（装飾品の所持数・下げれば組める条件）
function diagHTML() {
  if (!last || last.out.results.length) return "";
  const d = last.diag;
  if (d === "pending") return '<div class="card suggest" id="diag-box"><h4>該当なし</h4><span class="muted small">組めない原因を調べています…</span></div>';
  if (!d) return '<div class="notice" id="diag-box">該当なし</div>';
  const rows = [];
  for (const x of d.decos) rows.push(`<div class="sg-row"><span class="grow">装飾品 <b>${esc(x.deco || x.name)}</b> が足りません（必要${x.need}・所持${x.have}）</span></div>`);
  if (d.fullSoft) rows.push('<div class="sg-row"><span class="grow">「希望スキル全達成のみ」をオフにすると組めます</span></div>');
  for (const u of d.conds) {
    const c = last.conds[u.i];
    rows.push(`<div class="sg-row"><span class="grow"><button type="button" class="sk-link" data-skill-info="${esc(u.skill)}">${esc(u.skill)}</button> ${u.lv ? `${esc(shortLv(u.skill, c.level))} → <b>${esc(shortLv(u.skill, u.lv))}</b> なら組めます` : "を<b>外せば</b>組めます"}</span>
      <button class="btn sm" data-act="up-apply" data-i="${u.i}" data-lv="${u.lv}">${u.lv ? esc(shortLv(u.skill, u.lv)) + "で検索" : "外して検索"}</button></div>`);
  }
  return `<div class="card suggest" id="diag-box"><h4>該当なし</h4>${rows.join("") || '<p class="muted small" style="margin:0">条件を1つ下げるだけでは組めません。複数の条件を下げるか、装備の登録を確認してください</p>'}</div>`;
}
function renderResults() {
  if (!last) {
    view.innerHTML = searchSegHTML() + '<div class="card"><p class="muted">まだ検索していません</p></div>';
    return;
  }
  const { out } = last;
  const filter = S().ui.resFilter || "";
  view.innerHTML = `
    <h2><span class="grow">検索結果 ${out.results.length.toLocaleString()}件</span><span class="muted small">${(out.stats.ms / 1000).toFixed(2)}秒</span>
      <button class="btn sm" data-act="res-save-cond">条件を保存</button></h2>
    ${suggestHTML()}
    ${out.truncated ? `<div class="notice">最大件数で打ち切り</div>` : ""}
    ${diagHTML()}
    <div class="card">
      <div class="muted small">条件: ${last.conds.map((c) => `${esc(condText(c))}${c.required ? "(必須)" : ""}`).join(" / ")}</div>
      ${sortBar("results", RESULT_SORTS(), "priority", "asc")}
      <input type="search" placeholder="絞り込み" data-act="res-filter" value="${esc(filter)}" style="width:100%">
    </div>
    <div id="res-list">${resListHTML()}</div>
  `;
  view.insertAdjacentHTML("afterbegin", searchSegHTML());
}
// 検索結果の一覧（絞り込みへの入力では、ここだけを書き換える）
function resListHTML() {
  const { out } = last;
  out.results.forEach((r, i) => (r._i = i));
  const st = sortState("results", "priority", "asc");
  const filter = S().ui.resFilter || "";
  let list = out.results;
  if (filter) list = list.filter((r) => matchAny([...r.pieces.flatMap((p) => p.items.flatMap((k) => { const it = last.keyMap[k]; return it ? [it.name, it.note, it.no ? "No." + it.no : ""] : []; })), ...Object.keys(r.skills)], filter));
  list = sorted(list, st.key, st.dir, resultKeyFns());
  const shown = list.slice(0, resultShown);
  return `<div class="list cols">${shown.map((r) => resultCard(r, last.targets)).join("")}</div>
    ${list.length > resultShown ? `<button class="btn block" style="margin-top:10px" data-act="more">さらに表示（残り ${(list.length - resultShown).toLocaleString()}件）</button>` : (filter && out.results.length && !list.length ? '<p class="muted">該当なし</p>' : "")}`;
}

function itemTag(it) {
  if (!it) return "";
  if (it.kind === "qurious") return '<span class="tag q">傀異</span> ';
  if (it.kind === "artian") return '<span class="tag q">アーティア</span> ';
  if (it.kind === "charm" && isW()) return '<span class="tag q">光</span> ';
  return isOwnedItem(it) && it.kind !== "charm" ? '<span class="tag own">所持</span> ' : "";
}
function itemName(it) {
  return it ? it.name : "（なし）";
}

function resultCard(r, targets) {
  const km = last.keyMap;
  const rows = r.pieces.map((p, pi) => {
    const main = km[p.items[0]];
    const alts = p.items.length > 1 ? `<button class="alt" data-act="alts" data-k="${esc(p.items.join("\n"))}">同等+${p.items.length - 1}</button>` : "";
    return pieceRowHTML({
      part: p.part, tag: itemTag(main), name: itemName(main), no: main?.no, note: main?.note,
      skills: main?.skills, decos: r.decos.filter((d) => d.piece === pi), extra: alts,
    });
  }).join("");
  // 条件のスキル（未達も含む）を先に、残りはLvの高い順
  const all = { ...Object.fromEntries(Object.keys(targets).map((k) => [k, 0])), ...r.skills };
  const skills = Object.fromEntries(Object.entries(all).sort((a, b) => (targets[b[0]] != null) - (targets[a[0]] != null) || b[1] - a[1]));
  const a = affRange(r);
  const aff = a.min === a.max ? pct(a.min) : `${pct(a.min)}〜${pct(a.max)}`;
  return `<div class="item res">
    <div class="res-head"><span class="no">#${r._i + 1}</span>
      <span class="right"></span>${isW() ? "" : `<button class="btn sm" data-act="res-calc" data-i="${r._i}">火力</button>`}<button class="btn sm save" data-act="save-set" data-i="${r._i}">${ICON_STAR}保存</button></div>
    <div class="stats">
      <div><span class="sl">防御</span><b>${r.def}</b></div>
      <button type="button" class="stat-btn" data-act="aff-res" data-i="${r._i}"><span class="sl">会心${a.weapon ? "" : "（スキル）"}</span><b>${aff}</b></button>
      <div><span class="sl">空き</span><span class="sv">${freeHTML(r.free, r.freeW)}</span></div>
    </div>
    <div class="chips res-goals">${skillChips(skills, { targets, result: true })}</div>
    ${(r.upgrades || []).length ? `<div class="upg">空きで ${r.upgrades.map((u) => `<button type="button" class="sk-link" data-skill-info="${esc(u.skill)}">${esc(u.skill)}</button>→${thr(u.skill) ? u.to + "pt" : "Lv" + u.to}`).join("・")}</div>` : ""}
    <table class="pieces">${rows}</table>
    <div class="muted small res-foot">耐性 ${RES_LABEL.map((l, i) => l + r.res[i]).join(" ")}</div>
  </div>`;
}

function snapshot(r) {
  const km = last.keyMap;
  return {
    id: uid(),
    savedAt: Date.now(),
    conds: last.conds,
    cond: last.cond,
    targets: last.targets,
    pieces: r.pieces.map((p, pi) => {
      const it = km[p.items[0]];
      return {
        part: p.part,
        key: it?.key || "",
        name: it?.name || "（なし）",
        kind: it?.kind,
        no: it?.no,
        note: it?.note || "",
        skills: { ...(it?.skills || {}) },
        slots: (it?.slots || []).slice(),
        wslots: (it?.wslots || []).slice(),
        decos: r.decos.filter((d) => d.piece === pi).map((d) => ({ size: d.size, type: d.type, deco: d.deco })),
      };
    }),
    skills: r.skills, def: r.def, res: r.res, free: r.free, freeW: r.freeW, freeCount: r.freeCount, freeCap: r.freeCap, memo: "",
  };
}

// ======================================================================
// 画面: 火力（サンブレイク）
//  武器・モンスターの部位・スキル（オンオフ可）から、1ヒットのダメージ（期待値・最大）と会心率を出す。
//  基準はモーション値100の1ヒット。登録した技（モーション値）にも切り替えられる。
// ======================================================================
let CALC = null; // data/calc_sb.json
async function loadCalcData() {
  if (CALC) return CALC;
  const res = await fetch("data/calc_sb.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(res.status + " data/calc_sb.json");
  CALC = await res.json();
  return CALC;
}
function calcState() {
  const st = S();
  if (!st.calc) st.calc = { weaponId: "", weapon: { type: "太刀", attack: 200, affinity: 0, element: "", elementValue: 0, sharp: "white" }, monsterId: "", part: 0, mv: 100, moveId: "", hitType: "", skills: [], showOther: false };
  if (!st.moves) st.moves = [];
  return st.calc;
}
const KIND_ORDER = { always: 0, auto: 1, cond: 2, unsupported: 3, other: 4 };
function calcSkillsFrom(skills) {
  return Object.entries(skills || {}).filter(([, v]) => v > 0)
    .map(([name, lv]) => ({ name, lv, on: skillKind(name) !== "cond" }))
    .sort((a, b) => KIND_ORDER[skillKind(a.name)] - KIND_ORDER[skillKind(b.name)]);
}
// 結果・マイセットから火力画面へ（スキルと登録武器を引き継ぐ）
function openCalcWith(skills, weaponKey, res) {
  if (isW()) { toast("ワイルズの火力計算は準備中です"); return; }
  update((s) => {
    const c = calcState();
    c.skills = calcSkillsFrom(skills);
    c.showOther = false; // 読み込み直したら「非火力」は閉じる
    if (Array.isArray(res)) c.res = res.slice(0, 5);
    const id = (weaponKey || "").startsWith("w:") ? weaponKey.slice(2) : "";
    const w = id && s.weapons.find((x) => x.id === id);
    if (w) {
      c.weaponId = w.id;
      c.weapon = { type: w.type, attack: w.attack || c.weapon.attack, affinity: w.affinity || 0, element: w.element || "", elementValue: w.elementValue || 0, sharp: w.sharp || "white", ammo: c.weapon.ammo, ammoElement: c.weapon.ammoElement, arrow: c.weapon.arrow };
      c.hitType = "";
    }
  });
  setTab("calc");
  toast("スキルを読み込みました");
}
function calcInputs() {
  const c = calcState();
  const mon = CALC.monsters.find((m) => m.id === c.monsterId) || CALC.monsters[0];
  const part = mon.parts[c.part] || mon.parts[0];
  const skillMax = Object.fromEntries(M.skills.map((x) => [x.name, x.max]));
  const on = {}, stacks = {};
  for (const x of c.skills) {
    if (!x.on || !SKILL_EFFECTS[x.name]) continue;
    on[x.name] = x.lv;
    const so = SKILL_EFFECTS[x.name].stackOpts;
    if (so) stacks[x.name] = so.some(([v]) => v === x.stack) ? x.stack : so[0][0];
  }
  const opts = { mv: c.mv || 100, hitType: c.hitType || "", stacks, skillMax, book: c.book || "red", res: c.res || [0, 0, 0, 0, 0] };
  // 型の成分だけに効くスキル（砲術など）は、選んでいる型で使うときだけ計算に入れる
  const style = curStyle(c);
  for (const n of styleBoostSkills(style)) { const x = c.skills.find((y) => y.name === n); if (x) on[n] = x.lv; }
  return { c, mon, part, on, opts, style };
}
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);

// ---- 型: ダメージの成分（技の攻撃・ビン爆発など）の割合。武器種ごとに選び、割合・モーション値は調整できる ----
function curStyle(c) {
  const list = stylesFor(c.weapon.type);
  const id = (c.style || {})[c.weapon.type] || "std";
  const base = list.find((x) => x.id === id) || list[0];
  let ed = (c.styleEdits || {})[base.id];
  // 旧「スキルで伸びない分」の設定は、標準の型の調整として引き継ぐ
  if (!ed && base.id === "std" && c.fixedShare) ed = [{ share: 100 - c.fixedShare }, { share: c.fixedShare }];
  return ed ? { ...base, edited: true, comps: base.comps.map((x, i) => ({ ...x, ...(ed[i] || {}) })) } : base;
}
const COMP_GROW = { hit: "攻撃力・会心・属性", atk: "攻撃力", elem: "属性値", fixed: "スキルで伸びない" };
function styleSummaryHTML(style, mv) {
  const comps = style.comps.filter((x) => x.share > 0);
  const total = comps.reduce((a, x) => a + x.share, 0) || 1;
  return comps.map((x) => {
    const grow = [COMP_GROW[x.kind], ...Object.keys(x.boost || {})].join("・");
    const m = x.kind === "hit" ? `・MV${x.mv || mv}` : "";
    return `<div class="sty-comp"><b>${Math.round(x.share / total * 100)}%</b><span>${esc(x.label)}<small>${esc(grow)}で伸びる${m}</small></span></div>`;
  }).join("");
}

// ---- 伸ばすと効く数値: 数値・スキルを1段上げたら、型の総合ダメージが何%増えるか ----
function calcGainHTML() {
  const { c, part, on, opts, style } = calcInputs();
  const boosts = styleBoostSkills(style);
  const held = {};
  for (const x of c.skills) if (!x.on && SKILL_EFFECTS[x.name]) held[x.name] = x.lv;
  const stats = statGains(c.weapon, on, part, opts, style).list;
  const gains = skillGains(c.weapon, on, part, opts, held, opts.skillMax, style);
  const always = gains.filter((x) => skillKind(x.name) !== "cond" || boosts.includes(x.name)).slice(0, 8);
  const conds = gains.filter((x) => skillKind(x.name) === "cond" && !boosts.includes(x.name)).slice(0, 6);
  // 棒の長さは「数値＋いつも効くスキル」と「条件つき」で別々に揃える（条件つきは大きく出やすいため）
  const topA = Math.max(0.1, ...stats.map((x) => x.pct), ...always.map((x) => x.pct));
  const topC = Math.max(0.1, ...conds.map((x) => x.pct));
  const pctTxt = (v) => "＋" + (Math.round(v * 10) / 10).toFixed(1) + "%";
  const bar = (v, top = topA) => `<span class="gbar"><span style="width:${Math.max(2, v / top * 100)}%"></span></span>`;
  const statRows = stats.map((x) => `<div class="grow-row"><span class="gl">${esc(x.label)}</span>${bar(x.pct)}<b>${pctTxt(x.pct)}</b></div>`).join("");
  const skRow = (x, top) => `<div class="grow-row"><span class="gl"><button type="button" class="sk-link" data-skill-info="${esc(x.name)}">${esc(x.name)}</button>
      <small>${x.turnOn ? `Lv${x.to}（${esc(x.cond)}のとき）` : `${x.from ? "Lv" + x.from + " → " : ""}Lv${x.to}${x.cond ? `・${esc(x.cond)}` : ""}`}</small></span>${bar(x.pct, top)}<b>${pctTxt(x.pct)}</b></div>`;
  const list = stylesFor(c.weapon.type);
  return `${fld("型", `<select data-act="c-style">${list.map((x) => `<option value="${x.id}" ${x.id === style.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>`)}
    <div class="sty-box">${styleSummaryHTML(style, opts.mv)}
      <div class="sty-foot">${style.note ? `<small class="muted">${esc(style.note)}</small>` : "<span></span>"}<button type="button" class="btn sm" data-act="c-style-edit">${style.edited ? "調整中" : "調整"}</button></div></div>
    <h4 class="gh">数値</h4>${statRows}
    <h4 class="gh">スキル（いつも効く）</h4>${always.map((x) => skRow(x, topA)).join("") || '<p class="muted small" style="margin:0">上げられるスキルなし</p>'}
    ${conds.length ? `<h4 class="gh">スキル（条件つき）</h4>${conds.map((x) => skRow(x, topC)).join("")}` : ""}
    <p class="muted small" style="margin:8px 0 0">この部位・この型での総合ダメージの伸び</p>`;
}
function styleEditSheet() {
  const c = calcState();
  const style = curStyle(c);
  const base = stylesFor(c.weapon.type).find((x) => x.id === style.id);
  const shareOpts = (v) => { let h = ""; for (let k = 100; k >= 0; k -= 5) h += `<option value="${k}" ${k === v ? "selected" : ""}>${k}</option>`; return h; };
  const rows = style.comps.map((x, i) => `<div class="sty-row">
      <span class="sty-l">${esc(x.label)}<small>${esc([COMP_GROW[x.kind], ...Object.keys(x.boost || {})].join("・"))}</small></span>
      <label class="cell"><span>割合</span><select data-sshare="${i}">${shareOpts(Math.round(x.share / 5) * 5)}</select></label>
      ${x.kind === "hit" ? `<label class="cell"><span>MV</span><input type="number" inputmode="numeric" min="1" data-smv="${i}" value="${x.mv || ""}" placeholder="${base.comps[i].mv || "技のMV"}"></label>` : '<span class="cell"></span>'}</div>`).join("");
  openModal({
    title: `型の調整（${style.name}）`,
    body: fsec("", rows + '<p class="muted small" style="margin:8px 0 0">割合は合計100でなくても比で計算します。MVを空にすると、標準は技のモーション値を使います</p>'),
    foot: '<button class="btn" data-reset>元に戻す</button><button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>反映</button>',
    onMount(m, close) {
      m.querySelector("[data-reset]").addEventListener("click", () => {
        update(() => { if (c.styleEdits) delete c.styleEdits[style.id]; if (style.id === "std") c.fixedShare = 0; });
        close(); refreshCalc();
      });
      m.querySelector("[data-save]").addEventListener("click", () => {
        const ed = style.comps.map((x, i) => {
          const o = { share: +m.querySelector(`[data-sshare="${i}"]`).value };
          const mi = m.querySelector(`[data-smv="${i}"]`);
          if (mi) o.mv = +mi.value > 0 ? +mi.value : base.comps[i].mv;
          return o;
        });
        if (!ed.some((x) => x.share > 0)) { toast("どれかの割合を1以上にしてください"); return; }
        update(() => { c.styleEdits = c.styleEdits || {}; c.styleEdits[style.id] = ed; if (style.id === "std") c.fixedShare = 0; });
        close(); refreshCalc();
      });
    },
  });
}
function calcSummaryHTML() {
  const { c, mon, part, on, opts } = calcInputs();
  const r = calcHit(c.weapon, on, part, opts);
  const affTxt = pct(Math.round(r.affinityRaw));
  return `<div class="calc-sum" id="calc-sum">
    <div class="cs-main"><span class="lbl">期待値</span><b>${f1(r.expected)}</b><span class="muted small">${esc(mon.name)}・${esc(part.name)}（${HIT_LABEL[r.hitType]}${r.hitzone}${r.element ? `・${ELEMENT_LABEL[r.element]}${r.eleHitzone}` : ""}）</span></div>
    <div class="stats cs-stats">
      <div><span class="sl">最大</span><b>${f1(r.max)}</b></div>
      <div><span class="sl">非会心</span><b>${f1(r.normal)}</b></div>
      <button type="button" class="stat-btn" data-act="aff-calc"><span class="sl">会心率</span><b>${affTxt}</b></button>
      <div><span class="sl">会心倍率</span><b>×${r.affinity >= 0 ? r.critMul.toFixed(2) : "0.75"}</b></div>
    </div>
    <div class="cs-sub muted small"><span>攻撃力 ${f1(r.attack)}</span>${r.element ? `<span>${ELEMENT_LABEL[r.element]}属性 ${f1(r.elementValue)}</span>` : ""}<span>モーション値${opts.mv}</span></div></div>`;
}
function calcChartHTML() {
  const { c, mon, on, opts } = calcInputs();
  const rows = mon.parts.map((p, i) => ({ i, p, r: calcHit(c.weapon, on, p, opts) }));
  const max = Math.max(1, ...rows.map((x) => x.r.expected));
  return `<div class="calc-chart" id="calc-chart">${rows.map(({ i, p, r }) => {
    const raw = r.parts.expected.raw / max * 100, ele = r.parts.expected.ele / max * 100;
    return `<button type="button" class="bar-row ${i === c.part ? "sel" : ""}" data-cpart="${i}" aria-label="${esc(p.name)} 期待値${f1(r.expected)}">
      <span class="bn">${esc(p.name)}</span>
      <span class="bt"><span class="br" style="width:${raw.toFixed(1)}%"></span><span class="be" style="width:${ele.toFixed(1)}%"></span></span>
      <span class="bv">${f1(r.expected)}</span></button>`;
  }).join("")}</div>
  <div class="legend"><span><i class="br"></i>物理</span>${calcInputs().c.weapon.element && ELEMENTS.includes(calcInputs().c.weapon.element) ? '<span><i class="be"></i>属性</span>' : ""}</div>`;
}
const so = (e, x) => (e.stackOpts.some(([v]) => v === x.stack) ? x.stack : e.stackOpts[0][0]);
function calcSkillRowsHTML() {
  const { c, part, on, opts, style } = calcInputs();
  const r = calcHit(c.weapon, on, part, opts);
  const inStyle = (n) => styleBoostSkills(style).includes(n);
  const list = c.skills.map((x, i) => ({ x, i, kind: skillKind(x.name) }));
  const main = list.filter((y) => y.kind !== "other");
  const others = list.filter((y) => y.kind === "other");
  const rowHTML = ({ x, i, kind }) => {
    const e = SKILL_EFFECTS[x.name];
    const max = SKILL[x.name]?.max || 7;
    let note = "";
    if (kind === "cond") note = e.cond;
    else if (kind === "auto") note = x.on ? (r.active.includes(x.name) ? "自動: 発動中" : "自動: " + (AUTO_OFF[SKILL_EFFECTS[x.name]?.auto] || "発動しない")) : "自動";
    else if (kind === "unsupported") note = inStyle(x.name) ? "型の計算で使う（" + SKILL_UNSUPPORTED[x.name] + "）" : "計算しない: " + SKILL_UNSUPPORTED[x.name];
    else if ((e?.element || e?.elements) && !r.active.includes(x.name) && x.on) note = "武器の属性と違うため無効";
    const live = x.on && r.active.includes(x.name);
    const canToggle = kind !== "unsupported" && kind !== "other";
    return `<div class="csk ${live ? "live" : ""}" data-csk="${i}" data-swipe>
      <input type="checkbox" class="mini-switch" data-act="c-sk-on" ${x.on && canToggle ? "checked" : ""} ${canToggle ? "" : "disabled"} aria-label="${esc(x.name)}を有効にする">
      <span class="cn"><button type="button" class="sk-link" data-skill-info="${esc(x.name)}">${esc(x.name)}</button>${note ? `<small>${esc(note)}</small>` : ""}</span>
      <select data-act="c-sk-lv" aria-label="${esc(x.name)}のLv">${lvOptions(max, x.lv)}</select>
      <button class="btn sm icon danger" data-act="c-sk-del" data-swipe-del aria-label="${esc(x.name)}を外す">✕</button>
      ${e?.stackOpts ? `<select class="cst" data-act="c-sk-stack" aria-label="${esc(x.name)}の状態">${e.stackOpts.map(([v, l]) => `<option value="${v}" ${(so(e, x)) === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}
      ${e?.needsRes ? `<div class="cst cres"><span>耐性 ${RES_LABEL.map((l, k) => l + ((c.res || [])[k] || 0)).join("・")}</span><button class="btn sm" data-act="c-res">変更</button></div>` : ""}
      ${e?.src ? `<small class="csrc">数値: ${esc(e.src)}</small>` : ""}</div>`;
  };
  // 火力に関係しないスキルは「非火力」にまとめ、初期は閉じておく（押すと開く）
  const otherGroup = others.length ? `<div class="csk-other">
      <button type="button" class="grp-head" data-act="c-other" aria-expanded="${c.showOther ? "true" : "false"}">
        <span class="gh-t">非火力 <span class="cnt">${others.length}</span></span>
        <span class="gh-names">${others.map((y) => esc(y.x.name)).join("・")}</span>
        <span class="gh-arrow" aria-hidden="true">${c.showOther ? "▲" : "▼"}</span></button>
      ${c.showOther ? others.map(rowHTML).join("") : ""}</div>` : "";
  return (main.map(rowHTML).join("") || (others.length ? "" : '<p class="muted" style="margin:0">スキルなし</p>')) + otherGroup;
}
function renderCalc() {
  if (isW()) {
    view.innerHTML = '<h2>火力</h2><div class="card"><p class="muted" style="margin:0">ワイルズの火力計算は準備中です（サンブレイクから対応しています）</p></div>';
    return;
  }
  if (!CALC) {
    view.innerHTML = '<p class="loading">データ読み込み中…</p>';
    loadCalcData().then(() => { if (tab === "calc") renderCalc(); }, (e) => { view.innerHTML = `<div class="notice">データの読み込みに失敗しました: ${esc(e.message)}</div>`; });
    return;
  }
  const st = S();
  const c = calcState();
  const mon = CALC.monsters.find((m) => m.id === c.monsterId) || CALC.monsters[0];
  const w = c.weapon;
  const ranged = isRangedType(w.type);
  const hit = c.hitType || WEAPON_HIT[w.type] || "cut";
  const moves = st.moves.filter((m) => m.type === w.type);
  const ele = ELEMENTS.includes(w.element) ? w.element : "";
  view.innerHTML = `
    ${calcSummaryHTML()}
    ${fsec("モンスター・部位", `
      ${fld("モンスター", `<select data-act="c-mon">${CALC.monsters.map((m) => `<option value="${m.id}" ${m.id === mon.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>`)}
      <div class="calc-chart-box">${calcChartHTML()}</div>
      <button class="btn sm hz-toggle" data-act="c-hz" aria-expanded="${st.ui.calcHz ? "true" : "false"}">肉質の表${st.ui.calcHz ? "を閉じる" : ""}</button>
      <div class="hz-wrap ${st.ui.calcHz ? "" : "hide"}"><table class="hz"><thead><tr><th>部位</th>${["cut", "blunt", "shot"].map((k) => `<th class="${k === hit ? "cur" : ""}">${HIT_LABEL[k]}</th>`).join("")}${ELEMENTS.map((k) => `<th class="${k === ele ? "cur" : ""}">${ELEMENT_LABEL[k]}</th>`).join("")}</tr></thead>
        <tbody>${mon.parts.map((p, i) => `<tr data-cpart="${i}" class="${i === c.part ? "sel" : ""}"><th>${esc(p.name)}</th>${["cut", "blunt", "shot"].map((k) => `<td class="${p[k] >= WEAK_RAW ? "weak" : ""}">${p[k]}</td>`).join("")}${ELEMENTS.map((k) => `<td class="${p[k] >= WEAK_ELE ? "weak-e" : ""}">${p[k]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`)}
    ${fsec("武器", `
      ${fld("登録武器", `<select data-act="c-weapon"><option value="">手入力</option>${st.weapons.map((x) => `<option value="${x.id}" ${c.weaponId === x.id ? "selected" : ""}>No.${x.no} ${esc(x.name)}${x.attack ? "" : "（性能未入力）"}</option>`).join("")}</select>`)}
      <div data-calc-weapon style="margin-top:12px">${weaponStatFields(w, { typeAttr: 'data-act="c-wtype"', calc: true })}</div>`)}
    ${fsec("攻撃", `<div class="g2">
        ${fld("肉質", `<select data-act="c-hit">${["cut", "blunt", "shot"].map((k) => `<option value="${k}" ${k === hit ? "selected" : ""}>${HIT_LABEL[k]}${k === (WEAPON_HIT[w.type] || "cut") ? "（標準）" : ""}</option>`).join("")}</select>`)}
        ${fld("モーション値", `<input type="number" inputmode="numeric" min="1" data-act="c-mv" value="${c.mv || 100}">`)}</div>
      ${c.skills.some((x) => SKILL_EFFECTS[x.name]?.book) ? fld("疾替えの書", `<div class="seg" data-book>${[["red", "朱"], ["blue", "蒼"]].map(([k, l]) => `<button type="button" data-act="c-book" data-v="${k}" class="${(c.book || "red") === k ? "on" : ""}">${l}</button>`).join("")}</div>`) : ""}
      ${fld("技", `<div class="row nowrap"><select data-act="c-move" class="grow" aria-label="技"><option value="">${isBowgunType(w.type) && w.ammo === "elem" ? `属性弾（モーション値${AMMO_ELEM_MV}）` : "基準（モーション値100）"}</option>${moves.map((m) => `<option value="${m.id}" ${c.moveId === m.id ? "selected" : ""}>${esc(m.name)}（${m.mv}）</option>`).join("")}<option value="__new">＋技を登録…</option></select>
        ${c.moveId ? '<button class="btn sm icon danger" data-act="c-move-del" aria-label="この技を削除">✕</button>' : ""}</div>`)}`)}
    ${fsec("スキル", `<div id="calc-skills">${calcSkillRowsHTML()}</div>
      <div class="g2" style="margin-top:12px"><button class="btn" data-act="c-sk-add">＋スキル追加</button><button class="btn" data-act="c-from-set">マイセットから</button></div>`)}
    ${fsec("伸ばすと効く数値", `<div id="calc-gain">${calcGainHTML()}</div>`)}
`;
  bindWeaponStatFields(view.querySelector("[data-calc-weapon]"));
}
// 数値入力中は画面全体を描き直さず、結果だけ更新する（入力欄のフォーカスを保つ）
function refreshCalc() {
  const sum = document.getElementById("calc-sum");
  if (!sum) return;
  sum.outerHTML = calcSummaryHTML();
  const ch = view.querySelector(".calc-chart-box");
  if (ch) ch.innerHTML = calcChartHTML();
  const sk = document.getElementById("calc-skills");
  if (sk) sk.innerHTML = calcSkillRowsHTML();
  const gn = document.getElementById("calc-gain");
  if (gn) gn.innerHTML = calcGainHTML();
}
function calcReadWeapon() {
  const box = view.querySelector("[data-calc-weapon]");
  if (!box) return;
  const c = calcState();
  const v = readWeaponStats(box);
  if (isRangedType(c.weapon.type)) v.sharp = c.weapon.sharp;
  c.weapon = { ...c.weapon, ...v };
  c.weaponId = ""; // 手で変えたら「手入力」扱い
  const sel = view.querySelector('[data-act="c-weapon"]');
  if (sel) sel.value = "";
  save();
}
// 火力画面: マイセットを選んで、そのスキルと武器を読み込む
function calcFromSetDialog() {
  let q = "";
  openModal({
    title: "マイセットから読み込み",
    body: `<input type="search" data-q placeholder="メモ・装備名・スキル名" aria-label="絞り込み" style="width:100%">
      <div class="list" data-list style="margin-top:10px"></div>`,
    onMount(m, close) {
      const list = m.querySelector("[data-list]");
      const render = () => {
        let arr = S().mysets.slice().sort((a, b) => b.savedAt - a.savedAt);
        if (q) arr = arr.filter((x) => matchAny([x.memo, ...(x.pieces || []).flatMap((p) => [p.name, p.note]), ...Object.keys(x.skills || {})], q));
        list.innerHTML = arr.map((x) => {
          const wp = (x.pieces || []).find((p) => p.part === "weapon");
          return `<div class="item" data-msid="${x.id}">
            <div class="ttl"><span class="grow">${esc(x.memo || "マイセット")}</span><span class="muted small">${new Date(x.savedAt).toLocaleDateString("ja-JP")}</span></div>
            <div class="meta">${wp ? `${esc(wp.name)}${wp.no ? " No." + wp.no : ""}` : ""}・防御${x.def}</div>
            <div class="pskills" style="margin-top:2px">${skillText(Object.fromEntries(Object.entries(x.skills || {}).filter(([k]) => skillKind(k) !== "other")))}</div>
            <div class="acts"><button class="btn sm primary" data-pick-set>読み込む</button></div></div>`;
        }).join("") || `<p class="muted">${S().mysets.length ? "該当なし" : "未保存"}</p>`;
      };
      render();
      m.querySelector("[data-q]").addEventListener("input", (e) => { q = e.target.value; render(); });
      list.addEventListener("click", (e) => {
        if (!e.target.closest("[data-pick-set]")) return;
        const x = S().mysets.find((y) => y.id === e.target.closest("[data-msid]").dataset.msid);
        if (!x) return;
        close();
        openCalcWith(x.skills, (x.pieces || []).find((p) => p.part === "weapon")?.key, x.res);
      });
    },
  });
}
function moveForm() {
  const c = calcState();
  openModal({
    title: `技を登録（${c.weapon.type}）`,
    body: fsec("", fld("技の名前", '<input type="text" data-name placeholder="例: 気刃大回転斬り" maxlength="30">') +
      fld("モーション値", '<input type="number" inputmode="numeric" min="1" data-mv placeholder="例: 40">')),
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      m.querySelector("[data-save]").addEventListener("click", () => {
        const name = m.querySelector("[data-name]").value.trim();
        const mv = +m.querySelector("[data-mv]").value;
        if (!name || !(mv > 0)) { toast("名前とモーション値を入れてください"); return; }
        const id = uid();
        update((s) => { s.moves.push({ id, type: c.weapon.type, name, mv }); const cc = calcState(); cc.moveId = id; cc.mv = mv; });
        close(); toast("登録しました"); renderCalc();
      });
    },
  });
}

// ======================================================================
// 画面: 装備
// ======================================================================
function equipTabs() {
  return isW()
    ? [["armor", "防具"], ["artian", "アーティア"], ["charm", "護石"], ["weapon", "武器"], ["deco", "装飾品"]]
    : [["armor", "防具"], ["qurious", "傀異錬成"], ["charm", "護石"], ["weapon", "武器"], ["deco", "装飾品"]];
}
function renderEquip() {
  const tabs = equipTabs();
  if (!tabs.some((t) => t[0] === equipTab)) equipTab = "armor";
  view.innerHTML = `<div class="seg" data-equip-tabs>${tabs.map(([k, l]) => `<button data-et="${k}" class="${equipTab === k ? "on" : ""}">${l}</button>`).join("")}</div><div id="equip-body"></div>`;
  renderEquipBody();
}
function renderEquipBody() {
  const el = document.getElementById("equip-body");
  if (!el) return;
  if (equipTab === "armor") el.innerHTML = armorView();
  else if (equipTab === "qurious") el.innerHTML = quriousView();
  else if (equipTab === "artian") el.innerHTML = artianView();
  else if (equipTab === "charm") el.innerHTML = charmView();
  else if (equipTab === "weapon") el.innerHTML = isW() ? wildsWeaponView() : weaponView();
  else el.innerHTML = decoView();
}

// ---- 防具 ----
const armorKeyFns = {
  name: (a) => a.name, rarity: (a) => a.rarity, def: (a) => a.def, no: (a) => a.no,
  slotSum: (a) => slotSum(a.slots), slot4: (a) => slotCount(a.slots, 4), slot3: (a) => slotCount(a.slots, 3), slotCount: (a) => slotCount(a.slots),
  skillTotal: (a) => Object.values(a.skills).reduce((x, y) => x + y, 0),
  owned: (a) => (S().ownedArmor[a.id] ? 1 : 0),
  __skill: (n) => (a) => a.skills[n] || 0,
};
const ARMOR_SORTS = () => [["no", "標準（データ順）"], ["name", "名前"], ["rarity", "レア度"], ["def", "防御力"], ["slotSum", "スロット合計Lv"], ["slotCount", "スロット数"], isW() ? ["slot3", "Lv3スロット数"] : ["slot4", "Lv4スロット数"], ["skillTotal", "スキルLv合計"], ["owned", "所持"]];

function armorFilterList() {
  const st = S();
  const ui = st.ui;
  const part = ui.armorPart || "head";
  let arr = M.armors.filter((a) => a.part === part && sexOk(a));
  if (ui.armorOwned) arr = arr.filter((a) => st.ownedArmor[a.id]);
  if (ui.armorQ) arr = arr.filter((a) => matchAny([a.name, ...Object.keys(a.skills)], ui.armorQ));
  const ss = sortState("armor", "no", "asc");
  return sorted(arr, ss.key, ss.dir, armorKeyFns);
}
function armorView() {
  const st = S();
  const ui = st.ui;
  const part = ui.armorPart || "head";
  const arr = armorFilterList();
  return `
    <h2><span class="grow">防具（所持 <span data-armor-count>${Object.keys(st.ownedArmor).length}</span>件）</span></h2>
    <div class="card">
      <div class="seg" data-armor-parts>${PARTS.map((p) => `<button data-ap="${p}" class="${p === part ? "on" : ""}">${PART_LABEL[p]}</button>`).join("")}</div>
      <div class="row" style="margin-top:8px"><input type="search" class="grow" placeholder="防具名・スキル名" data-act="armor-q" value="${esc(ui.armorQ || "")}"></div>
      <label class="switch"><span class="txt">所持のみ表示</span><input type="checkbox" data-ui="armorOwned" ${ui.armorOwned ? "checked" : ""}></label>
      ${sortBar("armor", ARMOR_SORTS(), "no", "asc")}
      <div class="row"><button class="btn sm" data-act="own-all">表示中を所持に</button><button class="btn sm" data-act="own-none">表示中の所持を解除</button></div>
    </div>
    <div class="list cols" id="armor-list">${armorRows(arr)}</div>`;
}
// 防具の状態は3択（未所持／所持／除外）。除外は所持より優先
const ARMOR_STATES = ["未所持", "所持", "除外"];
const armorState = (id) => (S().excludedArmor[id] ? 2 : S().ownedArmor[id] ? 1 : 0);
function armorStateHTML(a) {
  const cur = armorState(a.id);
  return `<div class="tri" role="group" aria-label="${esc(a.name)}の所持">${ARMOR_STATES.map((l, v) =>
    `<button type="button" data-act="armor-state" data-v="${v}" class="${v === cur ? "on" : ""} v${v}" aria-pressed="${v === cur ? "true" : "false"}">${l}</button>`).join("")}</div>`;
}
function armorRows(arr) {
  const st = S();
  const qByBase = {};
  for (const q of st.qurious) qByBase[q.base] = (qByBase[q.base] || 0) + 1;
  return arr.map((a) => `<div class="item ${st.excludedArmor[a.id] ? "off" : ""}" data-id="${esc(a.id)}">
      <div class="ttl"><span class="grow">${esc(a.name)}</span>${slotsHTML(a.slots, { pad: true })}</div>
      <div class="meta"><span>R${a.rarity}</span><span>防御${a.def}</span><span>${RES_LABEL.map((l, i) => l + a.res[i]).join(" ")}</span>${a.sex ? `<span>${a.sex === 1 ? "男性用" : "女性用"}</span>` : ""}${qByBase[a.id] ? `<span class="tag q">傀異 ${qByBase[a.id]}件</span>` : ""}</div>
      <div class="chips">${skillChips(a.skills)}</div>
      <div class="acts">${armorStateHTML(a)}
        ${isW() ? "" : '<button class="btn sm" data-act="q-new-from">＋傀異錬成</button>'}
      </div></div>`).join("") || '<p class="muted">該当する防具がありません</p>';
}

// ---- 傀異錬成（SB） ----
const qKeyFns = {
  added: (x) => x.q.createdAt || 0, name: (x) => x.name, part: (x) => PARTS.indexOf(x.part), def: (x) => x.def,
  slotSum: (x) => slotSum(x.slots), slot4: (x) => slotCount(x.slots, 4), slotCount: (x) => slotCount(x.slots),
  skillTotal: (x) => Object.values(x.skills).reduce((a, b) => a + b, 0),
  __skill: (n) => (x) => x.skills[n] || 0,
};
const Q_SORTS = [["added", "登録順"], ["part", "部位"], ["name", "名前"], ["def", "防御力"], ["slotSum", "スロット合計Lv"], ["slotCount", "スロット数"], ["slot4", "Lv4スロット数"], ["skillTotal", "スキルLv合計"]];
function quriousView() {
  const st = S();
  const fp = st.ui.qPart || "";
  return `
    <h2><span class="grow">傀異錬成防具（${st.qurious.length}件）</span>
      <button class="btn sm" data-act="q-import">インポート</button>
      <button class="btn sm primary" data-act="q-new">＋登録</button></h2>
    <div class="card">
      <div class="seg" data-q-parts><button data-qp="" class="${!fp ? "on" : ""}">すべて</button>${PARTS.map((p) => `<button data-qp="${p}" class="${p === fp ? "on" : ""}">${PART_LABEL[p]}</button>`).join("")}</div>
      <input type="search" placeholder="防具名・スキル名・No." data-act="q-q" value="${esc(st.ui.qQ || "")}" style="width:100%;margin-top:8px">
      ${sortBar("qurious", Q_SORTS, "added", "desc")}
    </div>
    <div class="list cols" id="q-list">${quriousListHTML()}</div>`;
}
// 傀異錬成防具の一覧（検索ボックスへの入力では、ここだけを書き換える）
function quriousListHTML() {
  const st = S();
  const ss = sortState("qurious", "added", "desc");
  const fp = st.ui.qPart || "";
  let arr = st.qurious.map(quriousItem).filter(Boolean);
  if (fp) arr = arr.filter((x) => x.part === fp);
  const q = (st.ui.qQ || "").trim();
  if (q) {
    const no = q.replace(/^no\.?\s*/i, "");
    arr = /^\d+$/.test(no) ? arr.filter((x) => String(x.no) === no) : arr.filter((x) => matchAny([x.name, x.note, ...Object.keys(x.skills)], q));
  }
  arr = sorted(arr, ss.key, ss.dir, qKeyFns);
  return `${arr.map((x) => {
      return `<div class="item ${x.q.enabled === false ? "off" : ""}" data-qid="${x.q.id}" data-swipe>
        <div class="ttl"><span class="tag part">${PART_LABEL[x.part]}</span><span class="grow">${esc(x.name)}${regNoHTML(x.no)}${x.note ? ` <span class="pnote">${esc(x.note)}</span>` : ""}</span>${slotsHTML(x.slots, { pad: true })}</div>
        <div class="meta"><span>防御${x.def}</span><span>${RES_LABEL.map((l, i) => l + x.res[i]).join(" ")}</span></div>
        <div class="chips">${skillChips(x.skills)}</div>
        <div class="acts">
          <label class="inline"><input type="checkbox" class="mini-switch" data-act="q-enable" ${x.q.enabled !== false ? "checked" : ""}>検索対象</label>
          <span class="right"></span>
          <button class="btn sm" data-act="q-copy">複製</button>
          <button class="btn sm" data-act="q-edit">編集</button>
          <button class="btn sm danger" data-act="q-del" data-swipe-del>削除</button>
        </div></div>`;
    }).join("") || `<p class="muted">${st.qurious.length ? "該当なし" : "未登録"}</p>`}`;
}

// 傀異錬成防具の登録・編集。入力は「錬成後の実際の値」（ゲーム画面に表示される値）で行い、
// 保存時にベース防具との差分（delta）へ変換する
function quriousForm(q, base, asCopy = false) {
  const src = q ? JSON.parse(JSON.stringify(q)) : null;
  const id = src ? src.id : uid();
  const createdAt = src?.createdAt || Date.now();
  const enabled = src ? src.enabled !== false : true;
  const isNew = !q || asCopy;
  // 編集用の状態（スロット・スキルは錬成後の値、防御・耐性はゲーム画面の表示どおり増減で持つ）
  const cur = { base: src ? src.base : base?.id, slots: [], skills: {}, defDelta: 0, resDelta: [0, 0, 0, 0, 0], note: src?.note || "" };
  const loadFromBase = (keepSkills) => {
    const b = ARMOR[cur.base];
    if (!b) return;
    if (!keepSkills) {
      cur.slots = b.slots.slice();
      cur.skills = { ...b.skills };
      cur.defDelta = 0;
      cur.resDelta = [0, 0, 0, 0, 0];
    }
  };
  if (src && ARMOR[src.base]) {
    const it = quriousItem(src);
    cur.slots = it.slots.slice();
    cur.skills = { ...it.skills };
    cur.defDelta = src.defDelta || 0;
    cur.resDelta = [0, 1, 2, 3, 4].map((i) => (src.resDelta || [])[i] || 0);
  } else loadFromBase(false);
  // 増減のプルダウン（上ほど大きい値）。iPhone の数字キーボードにはマイナスがないため選択式にする
  const signed = (v) => (v > 0 ? "+" + v : String(v));
  const deltaOptions = (hi, lo, v) => {
    const top = Math.max(hi, v), bottom = Math.min(lo, v);
    let h = "";
    for (let x = top; x >= bottom; x--) h += `<option value="${x}" ${x === v ? "selected" : ""}>${signed(x)}</option>`;
    return h;
  };
  const totalLine = (b) => `計 防御${b.def + cur.defDelta} ／ ${RES_LABEL.map((l, i) => l + (b.res[i] + cur.resDelta[i])).join(" ")}`;

  openModal({
    title: asCopy ? "傀異錬成防具を複製" : isNew ? "傀異錬成防具を登録" : "傀異錬成防具を編集",
    body: '<div data-form></div>',
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      const f = m.querySelector("[data-form]");
      const render = () => {
        const b = ARMOR[cur.base];
        const baseSec = fsec("ベース防具", `<div class="pick-row"><span class="grow">${b
          ? `<b>${esc(b.name)}</b><br><span class="muted small">${PART_LABEL[b.part]}・防御${b.def}</span> ${slotsHTML(b.slots)}<div class="chips" style="margin-top:4px">${skillChips(b.skills)}</div>`
          : '<span class="muted">未選択</span>'}</span>
          <button class="btn sm" data-pick-base>${b ? "変更" : "選択"}</button></div>`);
        if (!b) { f.innerHTML = baseSec; return; }
        const skillRows = Object.entries(cur.skills).map(([k, v]) => {
          const max = Math.max(SKILL[k]?.max || 7, v);
          return `<div class="skill-row" data-sk="${esc(k)}" data-swipe><span class="nm">${esc(k)}</span>
            <select data-sklv aria-label="${esc(k)}のLv">${lvOptions(max, v)}</select>
            <button class="btn sm icon danger" data-del-sk data-swipe-del aria-label="${esc(k)}を外す">✕</button></div>`;
        }).join("") || '<p class="muted small" style="margin:4px 0">なし</p>';
        f.innerHTML = baseSec +
          fsec("スロット", slotSelects(cur.slots, "slot")) +
          fsec("スキル", `${skillRows}<button class="btn sm" data-add-sk style="margin-top:6px">＋スキル追加</button>`) +
          fsec("防御・耐性の増減", fld("防御力", `<select data-def>${deltaOptions(60, -30, cur.defDelta)}</select>`) +
            `<div class="g5">${RES_LABEL.map((l, i) => `<label class="cell"><span>${l}耐性</span><select data-res="${i}">${deltaOptions(10, -10, cur.resDelta[i])}</select></label>`).join("")}</div>
            <div class="muted small" style="margin-top:8px" data-total>${totalLine(b)}</div>`) +
          fsec("", fld("メモ", `<input type="text" data-note value="${esc(cur.note)}" placeholder="例: 攻撃特化">`));
      };
      const sync = () => {
        if (!ARMOR[cur.base]) return;
        cur.slots = readSlots(f, "slot");
        f.querySelectorAll("[data-sk]").forEach((row) => { cur.skills[row.dataset.sk] = +row.querySelector("[data-sklv]").value; });
        const num = (el) => (el && el.value !== "" ? +el.value : 0);
        cur.defDelta = num(f.querySelector("[data-def]"));
        cur.resDelta = [0, 1, 2, 3, 4].map((i) => num(f.querySelector(`[data-res="${i}"]`)));
        cur.note = f.querySelector("[data-note]")?.value || "";
      };
      render();
      if (!cur.base) setTimeout(() => f.querySelector("[data-pick-base]").click(), 0);
      f.addEventListener("change", (e) => { if (e.target.matches("select")) { sync(); render(); } });
      f.addEventListener("click", (e) => {
        if (e.target.closest("[data-pick-base]")) {
          sync();
          pickArmor({ part: ARMOR[cur.base]?.part || S().ui.armorPart || "head", onPick(a) { cur.base = a.id; loadFromBase(false); render(); } });
        } else if (e.target.closest("[data-add-sk]")) {
          sync();
          pickSkill({ title: "スキルを追加", onPick(n) { if (!cur.skills[n]) cur.skills[n] = 1; render(); } });
        } else if (e.target.closest("[data-del-sk]")) {
          sync();
          delete cur.skills[e.target.closest("[data-sk]").dataset.sk];
          render();
        }
      });
      m.querySelector("[data-save]").addEventListener("click", () => {
        sync();
        const b = ARMOR[cur.base];
        if (!b) { toast("ベース防具を選択してください"); return; }
        const delta = {};
        for (const k of new Set([...Object.keys(b.skills), ...Object.keys(cur.skills)])) {
          const d = (cur.skills[k] || 0) - (b.skills[k] || 0);
          if (d) delta[k] = d;
        }
        const rec = {
          id, no: asCopy ? undefined : src?.no, base: b.id, slots: cur.slots, delta, defDelta: cur.defDelta,
          resDelta: cur.resDelta.slice(), note: cur.note, enabled, createdAt,
        };
        if (!okToSave("qurious", rec)) return;
        update((st) => {
          const i = st.qurious.findIndex((x) => x.id === rec.id);
          if (i >= 0) st.qurious[i] = rec; else st.qurious.push(rec);
        });
        close();
        toast("保存しました");
        rerender();
      });
    },
  });
}

// ---- アーティア武器（ワイルズ） ----
const artianKeyFns = {
  added: (x) => x.a.createdAt || 0, name: (x) => x.name, type: (x) => M.weaponTypes.indexOf(x.type),
  slotSum: (x) => slotSum(x.wslots),
  __skill: (n) => (x) => x.skills[n] || 0,
};
function artianView() {
  const st = S();
  const ss = sortState("artian", "added", "desc");
  const ft = st.ui.artianType || "";
  let arr = st.artians.map(artianItem);
  if (ft) arr = arr.filter((x) => x.type === ft);
  arr = sorted(arr, ss.key, ss.dir, artianKeyFns);
  return `
    <h2><span class="grow">アーティア武器（${st.artians.length}件）</span><button class="btn sm primary" data-act="ar-new">＋登録</button></h2>
    <div class="card">
      <div class="field"><div class="field-lbl">武器種</div><select data-act="artian-type"><option value="">すべて</option>${M.weaponTypes.map((t) => `<option ${t === ft ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
      ${sortBar("artian", [["added", "登録順"], ["type", "武器種"], ["name", "名前"], ["slotSum", "スロット合計Lv"]], "added", "desc")}
    </div>
    <div class="list cols">${arr.map((x) => `<div class="item ${x.a.enabled === false ? "off" : ""}" data-arid="${x.a.id}" data-swipe>
        <div class="ttl"><span class="tag part">${esc(x.type)}</span><span class="grow">${esc(x.name)}${regNoHTML(x.no)}${x.note ? ` <span class="pnote">${esc(x.note)}</span>` : ""}</span>${slotsHTML([], { wslots: x.wslots })}</div>
        <div class="chips">${skillChips(x.skills)}</div>
        <div class="acts"><label class="inline"><input type="checkbox" class="mini-switch" data-act="ar-enable" ${x.a.enabled !== false ? "checked" : ""}>検索対象</label>
          <span class="right"></span><button class="btn sm" data-act="ar-copy">複製</button><button class="btn sm" data-act="ar-edit">編集</button><button class="btn sm danger" data-act="ar-del" data-swipe-del>削除</button></div></div>`).join("") || '<p class="muted">未登録</p>'}</div>`;
}
function artianForm(a, asCopy = false) {
  const cur = a ? JSON.parse(JSON.stringify(a)) : { id: uid(), type: S().ui.artianType || S().simOpts.weaponType || M.weaponTypes[0], name: "", skills: {}, wslots: [3, 3, 3], note: "", enabled: true, createdAt: Date.now() };
  const groups = M.skills.filter((s) => s.kind === "G" && s.artian);
  const series = M.skills.filter((s) => s.kind === "S" && s.artian);
  const curG = Object.keys(cur.skills).find((k) => SKILL[k]?.kind === "G") || "";
  const curS = Object.keys(cur.skills).find((k) => SKILL[k]?.kind === "S") || "";
  openModal({
    title: asCopy ? "アーティア武器を複製" : a ? "アーティア武器を編集" : "アーティア武器を登録",
    body: fsec("武器", fld("武器種", `<select data-type>${M.weaponTypes.map((t) => `<option ${t === cur.type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`) +
        fld("名前", `<input type="text" data-name value="${esc(cur.name)}" placeholder="例: アーティアセイバー 火会心">`)) +
      fsec("スキル", fld("グループスキル", `<select data-g><option value="">なし</option>${groups.map((s) => `<option value="${esc(s.name)}" ${s.name === curG ? "selected" : ""}>${esc(s.name)}（${esc(s.names[0])}）</option>`).join("")}</select>`) +
        fld("シリーズスキル", `<select data-s><option value="">なし</option>${series.map((s) => `<option value="${esc(s.name)}" ${s.name === curS ? "selected" : ""}>${esc(s.name)}（${esc(s.names.join("/"))}）</option>`).join("")}</select>`)) +
      fsec("スロット", slotSelects(cur.wslots, "slot", 3)) +
      fsec("", fld("メモ", `<input type="text" data-note value="${esc(cur.note || "")}" placeholder="例: 火属性 会心強化×3">`)),
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      m.querySelector("[data-save]").addEventListener("click", () => {
        cur.type = m.querySelector("[data-type]").value;
        cur.name = m.querySelector("[data-name]").value.trim();
        cur.skills = {};
        const g = m.querySelector("[data-g]").value, s = m.querySelector("[data-s]").value;
        if (g) cur.skills[g] = 1;
        if (s) cur.skills[s] = 1;
        cur.wslots = readSlots(m, "slot");
        cur.note = m.querySelector("[data-note]").value;
        if (!okToSave("artians", cur)) return;
        update((st) => {
          const i = st.artians.findIndex((x) => x.id === cur.id);
          if (i >= 0) st.artians[i] = cur; else st.artians.push(cur);
        });
        close();
        toast("保存しました");
        rerender();
      });
    },
  });
}

// ---- 護石 ----
const charmKeyFns = {
  added: (x) => x.c.createdAt || 0, slotSum: (x) => slotSum(x.slots) + slotSum(x.wslots), slot4: (x) => slotCount(x.slots, 4), slotCount: (x) => slotCount(x.slots) + slotCount(x.wslots),
  wslot: (x) => slotSum(x.wslots),
  skillTotal: (x) => Object.values(x.skills).reduce((a, b) => a + b, 0),
  skill1: (x) => (x.c.skills?.[0]?.[0] || ""),
  __skill: (n) => (x) => x.skills[n] || 0,
};
const CHARM_SORTS = () => [["added", "登録順"], ["skill1", "第1スキル名"], ["skillTotal", "スキルLv合計"], ["slotSum", "スロット合計Lv"], ["slotCount", "スロット数"], isW() ? ["wslot", "武器スロット合計Lv"] : ["slot4", "Lv4スロット数"]];
function charmView() {
  const st = S();
  if (isW() && (st.ui.charmSeg || "shining") === "fixed") return fixedCharmView();
  return `
    ${isW() ? charmSeg() : ""}
    <h2><span class="grow">${isW() ? "光るお守り" : "護石"}（${st.charms.length}件）</span>
      <button class="btn sm" data-act="c-import">インポート</button>
      <button class="btn sm primary" data-act="c-new">＋登録</button></h2>
    <div class="card">
      <input type="search" placeholder="スキル名" data-act="charm-q" value="${esc(st.ui.charmQ || "")}" style="width:100%">
      ${sortBar("charm", CHARM_SORTS(), "added", "desc")}
    </div>
    <div class="list cols" id="charm-list">${charmListHTML()}</div>`;
}
// 護石の一覧（検索ボックスへの入力では、ここだけを書き換える）
function charmListHTML() {
  const st = S();
  const ss = sortState("charm", "added", "desc");
  let arr = st.charms.map(charmItem);
  if (st.ui.charmQ) arr = arr.filter((x) => matchAny([...Object.keys(x.skills), x.c.note], st.ui.charmQ));
  arr = sorted(arr, ss.key, ss.dir, charmKeyFns);
  return `${arr.map((x) => `<div class="item ${x.c.enabled === false ? "off" : ""}" data-cid="${x.c.id}" data-swipe>
        <div class="ttl"><span class="grow">${esc(x.name)}${regNoHTML(x.no)}${x.note ? ` <span class="pnote">${esc(x.note)}</span>` : ""}</span>${slotsHTML(x.slots, { pad: true, wslots: x.wslots })}</div>
        <div class="chips">${skillChips(x.skills)}</div>
        <div class="acts"><label class="inline"><input type="checkbox" class="mini-switch" data-act="c-enable" ${x.c.enabled !== false ? "checked" : ""}>検索対象</label>
        <span class="right"></span><button class="btn sm" data-act="c-edit">編集</button><button class="btn sm danger" data-act="c-del" data-swipe-del>削除</button></div></div>`).join("") || `<p class="muted">${st.charms.length ? "該当なし" : "未登録"}</p>`}`;
}
function charmSeg() {
  const seg = S().ui.charmSeg || "shining";
  return `<div class="seg" style="margin-top:10px" data-charm-seg><button data-cs="shining" class="${seg === "shining" ? "on" : ""}">光るお守り</button><button data-cs="fixed" class="${seg === "fixed" ? "on" : ""}">固定護石</button></div>`;
}
const fcharmKeyFns = {
  no: (c) => c.no, name: (c) => c.name, rarity: (c) => c.rarity, owned: (c) => (S().ownedCharms[c.id] ? 1 : 0),
  skillTotal: (c) => Object.values(c.skills).reduce((a, b) => a + b, 0),
  __skill: (n) => (c) => c.skills[n] || 0,
};
function fixedCharmList() {
  const st = S();
  let arr = M.charms;
  if (st.ui.fcharmOwned) arr = arr.filter((c) => st.ownedCharms[c.id]);
  if (st.ui.fcharmQ) arr = arr.filter((c) => matchAny([c.name, ...Object.keys(c.skills)], st.ui.fcharmQ));
  const ss = sortState("fcharm", "no", "asc");
  return sorted(arr, ss.key, ss.dir, fcharmKeyFns);
}
function fixedCharmView() {
  const st = S();
  const arr = fixedCharmList();
  return `${charmSeg()}
    <h2>固定護石（所持 ${Object.keys(st.ownedCharms).length}件）</h2>
    <div class="card">
      <input type="search" placeholder="護石名・スキル名" data-act="fcharm-q" value="${esc(st.ui.fcharmQ || "")}" style="width:100%">
      <label class="switch"><span class="txt">所持のみ表示</span><input type="checkbox" data-ui="fcharmOwned" ${st.ui.fcharmOwned ? "checked" : ""}></label>
      ${sortBar("fcharm", [["no", "標準（データ順）"], ["name", "名前"], ["rarity", "レア度"], ["skillTotal", "スキルLv合計"], ["owned", "所持"]], "no", "asc")}
      <div class="row"><button class="btn sm" data-act="fc-own-all">表示中を所持に</button><button class="btn sm" data-act="fc-own-none">表示中の所持を解除</button></div>
    </div>
    <div class="list cols" id="fcharm-list">${fixedCharmRows(arr)}</div>`;
}
function fixedCharmRows(arr) {
  const st = S();
  return arr.map((c) => `<div class="item" data-fcid="${esc(c.id)}"><div class="ttl"><span class="grow">${esc(c.name)}</span>
      <label class="inline small"><input type="checkbox" class="mini-switch" data-act="fc-own" ${st.ownedCharms[c.id] ? "checked" : ""}>所持</label></div>
      <div class="chips">${skillChips(c.skills)}</div></div>`).join("") || '<p class="muted">該当なし</p>';
}
function charmForm(c) {
  const N = G().charmSkills;
  const cur = c ? JSON.parse(JSON.stringify(c)) : { id: uid(), skills: [], slots: [], wslots: [], note: "", enabled: true, createdAt: Date.now() };
  while (cur.skills.length < N) cur.skills.push(["", 1]);
  const label = isW() ? "光るお守り" : "護石";
  openModal({
    title: c ? `${label}を編集` : `${label}を登録`,
    body: '<div data-form></div>',
    foot: `${c ? "" : '<label class="inline small" style="margin-right:auto"><input type="checkbox" data-cont> 続けて登録</label>'}<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>`,
    onMount(m, close) {
      const f = m.querySelector("[data-form]");
      const render = () => {
        f.innerHTML = fsec("スキル", cur.skills.map(([n, v], i) => {
          const max = SKILL[n] ? (isW() && M.charmSkillMax?.[n]) || SKILL[n].max : 7;
          return `<div class="skill-row" ${n ? "data-swipe" : ""}><button class="btn pick" data-pick="${i}">${n ? esc(n) : '<span class="muted">スキル' + (i + 1) + 'を選択</span>'}</button>
            <select data-lv="${i}" ${n ? "" : "disabled"} aria-label="スキル${i + 1}のLv">${lvOptions(Math.max(max, v || 1), v)}</select>
            ${n ? `<button class="btn sm icon danger" data-clear="${i}" data-swipe-del aria-label="スキル${i + 1}を外す">✕</button>` : '<span></span>'}</div>`;
        }).join("")) +
          fsec(isW() ? "スロット（サイズ・種別）" : "スロット", isW() ? typedSlotRows(cur.slots, cur.wslots) : slotSelects(cur.slots, "slot")) +
          fsec("", fld("メモ", `<input type="text" data-note value="${esc(cur.note || "")}">`));
      };
      const sync = () => {
        cur.skills.forEach((s, i) => { const el = f.querySelector(`[data-lv="${i}"]`); if (el && s[0]) s[1] = +el.value; });
        if (isW()) Object.assign(cur, readTypedSlots(f)); else cur.slots = readSlots(f, "slot");
        cur.note = f.querySelector("[data-note]").value;
      };
      render();
      f.addEventListener("click", (e) => {
        const p = e.target.closest("[data-pick]");
        const cl = e.target.closest("[data-clear]");
        if (p) {
          sync();
          const i = +p.dataset.pick;
          pickSkill({
            filter: isW() && M.charmSkillMax ? (s) => M.charmSkillMax[s.name] != null || s.kind === "A" || s.kind === "W" : null,
            onPick(n) { cur.skills[i] = [n, Math.min(cur.skills[i][1] || 1, SKILL[n].max)]; render(); },
          });
        }
        if (cl) { sync(); cur.skills[+cl.dataset.clear] = ["", 1]; render(); }
      });
      f.addEventListener("change", sync);
      m.querySelector("[data-save]").addEventListener("click", () => {
        sync();
        const out = { ...cur, skills: cur.skills.filter((s) => s[0]) };
        if (!out.skills.length && !out.slots.length && !(out.wslots || []).length) { toast("スキルかスロットを入力してください"); return; }
        if (!okToSave("charms", out)) return;
        update((st) => {
          const i = st.charms.findIndex((x) => x.id === out.id);
          if (i >= 0) st.charms[i] = out; else st.charms.push(out);
        });
        toast("保存しました");
        rerender();
        const cont = m.querySelector("[data-cont]")?.checked;
        close();
        if (cont) charmForm(null);
      });
    },
  });
}

// ---- 武器（SB: 登録制） ----
const weaponKeyFns = {
  added: (w) => w.createdAt || 0, name: (w) => w.name, type: (w) => SB_WEAPON_TYPES.indexOf(w.type),
  slotSum: (w) => slotSum(w.slots), slotCount: (w) => slotCount(w.slots), slot4: (w) => slotCount(w.slots, 4),
  __skill: () => () => 0,
};
const WEAPON_SORTS = [["added", "登録順"], ["name", "名前"], ["type", "武器種"], ["slotSum", "スロット合計Lv"], ["slotCount", "スロット数"], ["slot4", "Lv4スロット数"]];
function weaponView() {
  const st = S();
  const ss = sortState("weapon", "added", "desc");
  const arr = sorted(st.weapons.slice(), ss.key, ss.dir, weaponKeyFns);
  return `
    <h2><span class="grow">武器（${st.weapons.length}件）</span><button class="btn sm primary" data-act="w-new">＋登録</button></h2>
    <div class="card">${sortBar("weapon", WEAPON_SORTS, "added", "desc")}
</div>
    <div class="list cols">${arr.map((w) => `<div class="item ${w.enabled === false ? "off" : ""}" data-wid="${w.id}" data-swipe>
      <div class="ttl"><span class="grow">${esc(w.name)}${regNoHTML(w.no)}${w.note ? ` <span class="pnote">${esc(w.note)}</span>` : ""}</span>${slotsHTML(w.slots, { pad: true })}</div>
      <div class="meta"><span>${esc(w.type || "")}</span>${weaponStatText(w) ? `<span>${esc(weaponStatText(w))}</span>` : ""}</div>
      <div class="acts"><label class="inline"><input type="checkbox" class="mini-switch" data-act="w-enable" ${w.enabled !== false ? "checked" : ""}>検索対象</label>
      <span class="right"></span><button class="btn sm" data-act="w-edit">編集</button><button class="btn sm danger" data-act="w-del" data-swipe-del>削除</button></div></div>`).join("") || '<p class="muted">未登録</p>'}</div>`;
}
// ---- 武器の性能（ゲーム画面の表示値。百竜スキル・傀異錬成の効果込み）: 登録画面と火力画面で共用 ----
const ELEM_OPTS = [["", "なし"], ["fire", "火"], ["water", "水"], ["thunder", "雷"], ["ice", "氷"], ["dragon", "龍"], ["poison", "毒"], ["paralysis", "麻痺"], ["sleep", "睡眠"], ["blast", "爆破"]];
const SHARP_OPTS = [["purple", "紫"], ["white", "白"], ["blue", "青"], ["green", "緑"], ["yellow", "黄"], ["orange", "橙"], ["red", "赤"]];
function affOptions(cur) {
  let h = "";
  for (let v = 100; v >= -100; v--) h += `<option value="${v}" ${v === (cur || 0) ? "selected" : ""}>${v > 0 ? "+" : ""}${v}%</option>`;
  return h;
}
// opt.typeAttr: 武器種プルダウンの属性（登録画面は data-type、火力画面は data-act="c-wtype"）
function weaponStatFields(w, opt = {}) {
  const x = w || {};
  const ranged = isRangedType(x.type);
  return `<div class="g2">
      ${fld("武器種", `<select ${opt.typeAttr || "data-type"} data-wtype>${SB_WEAPON_TYPES.map((t) => `<option ${t === x.type ? "selected" : ""}>${t}</option>`).join("")}</select>`)}
      ${x.type === "弓" && opt.calc ? fld("矢", `<select data-ws="arrow"><option value="" ${!x.arrow ? "selected" : ""}>連射矢</option><option value="other" ${x.arrow ? "selected" : ""}>貫通矢・拡散矢など</option></select>`) : fld("斬れ味", `<select data-ws="sharp" ${ranged ? "disabled" : ""}>${ranged ? '<option value="">なし</option>' : SHARP_OPTS.map(([k, l]) => `<option value="${k}" ${(x.sharp || "white") === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
    </div>
    <div class="g2">
      ${fld("攻撃力", `<input type="number" inputmode="numeric" min="0" data-ws="attack" value="${x.attack || ""}" placeholder="例: 200">`)}
      ${fld("会心率", `<select data-ws="affinity">${affOptions(x.affinity)}</select>`)}
    </div>
    ${isBowgunType(x.type) && opt.calc ? `<div class="g2">
      ${fld("弾", `<select data-ws="ammo">${[["", "通常弾"], ["phys", "貫通弾・散弾など"], ["elem", "属性弾"]].map(([k, l]) => `<option value="${k}" ${(x.ammo || "") === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
      ${fld("弾の属性", `<select data-ws="ammoElement" ${x.ammo === "elem" ? "" : "disabled"}>${ELEM_OPTS.filter(([k]) => ["fire", "water", "thunder", "ice", "dragon"].includes(k)).map(([k, l]) => `<option value="${k}" ${(x.ammoElement || "fire") === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
    </div>` : `<div class="g2">
      ${fld("属性", `<select data-ws="element" ${isBowgunType(x.type) ? "disabled" : ""}>${ELEM_OPTS.map(([k, l]) => `<option value="${k}" ${(x.element || "") === k && !isBowgunType(x.type) ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
      ${fld("属性値", `<input type="number" inputmode="numeric" min="0" data-ws="elementValue" value="${x.elementValue || ""}" placeholder="0" ${x.element && !isBowgunType(x.type) ? "" : "disabled"}>`)}
    </div>`}`;
}
const isBowgunType = (t) => t === "ライトボウガン" || t === "ヘビィボウガン";
// 属性「なし」のときは属性値を入力不可に
function bindWeaponStatFields(m, onChange) {
  m.addEventListener("change", (e) => {
    if (e.target.matches("[data-wtype]")) {
      const el = m.querySelector('select[data-ws="element"]'), ev = m.querySelector('[data-ws="elementValue"]');
      if (el && ev) {
        const bg = isBowgunType(e.target.value);
        el.disabled = bg;
        if (bg) { el.value = ""; ev.value = ""; ev.disabled = true; } else ev.disabled = !el.value;
      }
      const sh = m.querySelector('[data-ws="sharp"]');
      const ranged = isRangedType(e.target.value);
      if (sh && ranged !== sh.disabled) {
        sh.disabled = ranged;
        sh.innerHTML = ranged ? '<option value="">なし</option>' : SHARP_OPTS.map(([k, l]) => `<option value="${k}" ${k === "white" ? "selected" : ""}>${l}</option>`).join("");
      }
    }
    if (e.target.matches('[data-ws="element"]')) {
      const ev = m.querySelector('[data-ws="elementValue"]');
      ev.disabled = !e.target.value;
      if (!e.target.value) ev.value = "";
    }
    if (e.target.closest("[data-ws]") && onChange) onChange();
  });
  if (onChange) m.addEventListener("input", (e) => { if (e.target.matches('input[data-ws]')) onChange(); });
}
function readWeaponStats(m) {
  const v = (k) => m.querySelector(`[data-ws="${k}"]`);
  const element = v("element") && !v("element").disabled ? v("element").value : "";
  const ammo = v("ammo") ? { ammo: v("ammo").value, ammoElement: v("ammoElement").value } : {};
  const arrow = v("arrow") ? { arrow: v("arrow").value } : {};
  return {
    ...ammo, ...arrow,
    attack: Math.max(0, +v("attack").value || 0),
    affinity: +v("affinity").value || 0,
    element,
    elementValue: element && v("elementValue") ? Math.max(0, +v("elementValue").value || 0) : 0,
    sharp: v("sharp") && v("sharp").value ? v("sharp").value : "white",
  };
}
function weaponStatText(w) {
  if (!w || !w.attack) return "";
  const e = w.element ? `・${ELEM_LABEL_JA[w.element]}${w.elementValue || 0}` : "";
  const sharp = isRangedType(w.type) ? "" : `・${(SHARP_OPTS.find((x) => x[0] === (w.sharp || "white")) || [])[1]}`;
  return `攻撃${w.attack}・会心${w.affinity > 0 ? "+" : ""}${w.affinity || 0}%${e}${sharp}`;
}
const ELEM_LABEL_JA = Object.fromEntries(ELEM_OPTS);
const isRangedType = (t) => ["弓", "ライトボウガン", "ヘビィボウガン"].includes(t);

function weaponForm(w) {
  const cur = w ? JSON.parse(JSON.stringify(w)) : { id: uid(), name: "", type: SB_WEAPON_TYPES[0], slots: [], note: "", enabled: true, createdAt: Date.now() };
  openModal({
    title: w ? "武器を編集" : "武器を登録",
    body: fsec("武器", fld("名前", `<input type="text" data-name value="${esc(cur.name)}" placeholder="例: 天上天下天地無双刀">`)) +
      fsec("種類・性能", weaponStatFields(cur)) +
      fsec("スロット", slotSelects(cur.slots, "slot")) +
      fsec("", fld("メモ", `<input type="text" data-note value="${esc(cur.note || "")}">`)),
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>保存</button>',
    onMount(m, close) {
      bindWeaponStatFields(m);
      m.querySelector("[data-save]").addEventListener("click", () => {
        cur.name = m.querySelector("[data-name]").value.trim() || cur.type;
        cur.type = m.querySelector("[data-type]").value;
        cur.slots = readSlots(m, "slot");
        cur.note = m.querySelector("[data-note]").value;
        Object.assign(cur, readWeaponStats(m));
        if (!okToSave("weapons", cur)) return;
        update((st) => {
          const i = st.weapons.findIndex((x) => x.id === cur.id);
          if (i >= 0) st.weapons[i] = cur; else st.weapons.push(cur);
        });
        close();
        toast("保存しました");
        rerender();
      });
    },
  });
}

// ---- 武器（ワイルズ: マスタから所持登録） ----
const wweaponKeyFns = {
  no: (w) => w.no, name: (w) => w.name, rarity: (w) => w.rarity, attack: (w) => w.attack,
  slotSum: (w) => slotSum(w.slots), slotCount: (w) => slotCount(w.slots), slot3: (w) => slotCount(w.slots, 3),
  owned: (w) => (S().ownedWeapons[w.id] ? 1 : 0),
  skillTotal: (w) => Object.values(w.skills).reduce((a, b) => a + b, 0),
  __skill: (n) => (w) => w.skills[n] || 0,
};
function wildsWeaponList() {
  const st = S();
  const type = st.ui.wwType || st.simOpts.weaponType || M.weaponTypes[0];
  let arr = M.weapons.filter((w) => w.type === type);
  if (st.ui.wwOwned) arr = arr.filter((w) => st.ownedWeapons[w.id]);
  if (st.ui.wwQ) arr = arr.filter((w) => matchAny([w.name, ...Object.keys(w.skills)], st.ui.wwQ));
  const ss = sortState("wweapon", "no", "asc");
  return sorted(arr, ss.key, ss.dir, wweaponKeyFns);
}
function wildsWeaponView() {
  const st = S();
  const type = st.ui.wwType || st.simOpts.weaponType || M.weaponTypes[0];
  return `
    <h2>武器（所持 ${Object.keys(st.ownedWeapons).length}件）</h2>
    <div class="card">
      <div class="field"><div class="field-lbl">武器種</div><select data-act="ww-type">${M.weaponTypes.map((t) => `<option ${t === type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
      <input type="search" placeholder="武器名・スキル名" data-act="ww-q" value="${esc(st.ui.wwQ || "")}" style="width:100%">
      <label class="switch"><span class="txt">所持のみ表示</span><input type="checkbox" data-ui="wwOwned" ${st.ui.wwOwned ? "checked" : ""}></label>
      ${sortBar("wweapon", [["no", "標準（データ順）"], ["name", "名前"], ["rarity", "レア度"], ["attack", "攻撃力"], ["slotSum", "スロット合計Lv"], ["slotCount", "スロット数"], ["slot3", "Lv3スロット数"], ["skillTotal", "スキルLv合計"], ["owned", "所持"]], "no", "asc")}
      <div class="row"><button class="btn sm" data-act="ww-own-all">表示中を所持に</button><button class="btn sm" data-act="ww-own-none">表示中の所持を解除</button></div>
    </div>
    <div class="list cols" id="ww-list">${wildsWeaponRows(wildsWeaponList())}</div>`;
}
function wildsWeaponRows(arr) {
  const st = S();
  return arr.map((w) => `<div class="item" data-wwid="${esc(w.id)}">
      <div class="ttl"><span class="grow">${esc(w.name)}</span>${slotsHTML([], { wslots: w.slots })}</div>
      <div class="meta"><span>R${w.rarity}</span><span>攻撃${w.attack}</span>${w.def ? `<span>防御+${w.def}</span>` : ""}</div>
      <div class="chips">${skillChips(w.skills)}</div>
      <div class="acts"><label class="inline"><input type="checkbox" class="mini-switch" data-act="ww-own" ${st.ownedWeapons[w.id] ? "checked" : ""}>所持</label></div></div>`).join("") || '<p class="muted">該当なし</p>';
}

// ---- 装飾品 ----
const firstSkill = (d) => Object.keys(d.skills)[0] || "";
const decoKeyFns = {
  name: (d) => d.name, size: (d) => d.size, skill: firstSkill, lv: (d) => d.skills[firstSkill(d)] || 0, type: (d) => d.type,
  count: (d) => { const c = S().decoCount[d.name]; return c == null ? 9999 : c; },
  __skill: (n) => (d) => d.skills[n] || 0,
};
function decoView() {
  const st = S();
  const sizes = Array.from({ length: G().slotMax }, (_, i) => i + 1);
  return `
    <h2><span class="grow">装飾品（${M.decos.length}種）</span></h2>
    <div class="card">
      <input type="search" placeholder="装飾品名・スキル名" data-act="deco-q" value="${esc(st.ui.decoQ || "")}" style="width:100%">
      <div class="seg" style="margin-top:8px" data-deco-size><button data-ds="0" class="${!st.ui.decoSize ? "on" : ""}">すべて</button>${sizes.map((s) => `<button data-ds="${s}" class="${st.ui.decoSize === s ? "on" : ""}">Lv${s}</button>`).join("")}</div>
      ${isW() ? `<div class="seg" style="margin-top:6px" data-deco-type>${[["", "すべて"], ["W", "武器用"], ["A", "防具用"]].map(([k, l]) => `<button data-dt="${k}" class="${(st.ui.decoType || "") === k ? "on" : ""}">${l}</button>`).join("")}</div>` : ""}
      ${sortBar("deco", [["skill", "スキル名"], ["name", "名前"], ["size", "スロットLv"], ["lv", "スキルLv"], ["count", "所持数"], ...(isW() ? [["type", "種別（武器/防具）"]] : [])], "skill", "asc")}
      <div class="row"><button class="btn sm" data-act="deco-unlimited">全て無制限</button><button class="btn sm" data-act="deco-zero">表示中を0個に</button></div>
      <p class="muted small" style="margin:6px 0 0">所持数: 空欄（∞）＝無制限</p>
    </div>
    <div class="list cols" id="deco-list">${decoListHTML()}</div>`;
}
// 装飾品の一覧（検索ボックスへの入力では、ここだけを書き換える）
function decoListHTML() {
  const st = S();
  const ss = sortState("deco", "skill", "asc");
  let arr = M.decos;
  if (st.ui.decoQ) arr = arr.filter((d) => matchAny([d.name, ...Object.keys(d.skills)], st.ui.decoQ));
  if (st.ui.decoSize) arr = arr.filter((d) => d.size === st.ui.decoSize);
  if (isW() && st.ui.decoType) arr = arr.filter((d) => d.type === st.ui.decoType);
  arr = sorted(arr, ss.key, ss.dir, decoKeyFns);
  return `${arr.map((d) => {
      const c = st.decoCount[d.name];
      return `<div class="item" data-dn="${esc(d.name)}"><div class="ttl">${slotTag(d.size, d.type)}<span class="grow">${esc(d.name)}</span>
        <input type="number" min="0" inputmode="numeric" data-act="deco-count" value="${c == null ? "" : c}" placeholder="∞" aria-label="${esc(d.name)}の所持数（空欄で無制限）" style="width:72px"></div>
        <div class="meta">${isW() ? `<span class="tag">${d.type === "W" ? "武器用" : "防具用"}</span>` : ""}${Object.entries(d.skills).map(([k, v]) => `${esc(k)} +${v}`).join(" ／ ")}</div></div>`;
    }).join("")}`;
}

// ---- 名前のあいまい解決（インポート用） ----
// 完全一致、または候補が1件に決まるときだけ自動で決める（resolveByScore は search.js）。候補が複数・0件のときはユーザーに選び直してもらう
function resolveSkill(text, filter) {
  const q = String(text || "").trim();
  if (!norm(q)) return { pick: null, count: 0 };
  if (SKILL[q] && (!filter || filter(SKILL[q]))) return { pick: q, count: 1 };
  // 「汎用錬成スキル」（c3 など内部用）は完全一致のときだけ使い、あいまいな候補には出さない
  const pool = M.skills.filter((x) => x.cat !== "汎用錬成スキル" && (!filter || filter(x)));
  const r = resolveByScore(pool, q, (x) => Math.min(score(x.name, q), ...(x.names || []).map((n) => score(n, q))));
  return { pick: r.pick ? r.pick.name : null, count: r.count };
}
function resolveArmor(text) {
  const q = String(text || "").trim();
  const n = norm(q);
  if (!n) return { pick: null, count: 0 };
  const exact = M.armors.filter((a) => norm(a.name) === n && sexOk(a));
  if (exact.length === 1) return { pick: exact[0].id, count: 1 };
  const r = resolveByScore(M.armors.filter(sexOk), q, (a) => score(a.name, q));
  return { pick: r.pick ? r.pick.id : null, count: r.count };
}
// ワイルズの光るお守りに付くスキル（登録画面の選択肢と同じ条件）
const charmSkillFilter = () => (isW() && M.charmSkillMax ? (x) => M.charmSkillMax[x.name] != null || x.kind === "A" || x.kind === "W" : null);

// ---- 重複チェック: メモなどを除いた「中身」が同じものを重複とみなす ----
const descJoin = (a) => (a || []).filter((v) => v > 0).slice().sort((x, y) => y - x).join(".");
const DUP_SIG = {
  qurious: (q) => [q.base, descJoin(q.slots), Object.entries(q.delta || {}).filter(([, v]) => v).map(([k, v]) => k + ":" + v).sort().join("|"), q.defDelta || 0, (q.resDelta || []).map((v) => v || 0).join(".")].join("/"),
  charms: (c) => [(c.skills || []).filter((x) => x[0]).map(([k, v]) => k + ":" + v).sort().join("|"), descJoin(c.slots), descJoin(c.wslots)].join("/"),
  artians: (a) => [a.type, Object.keys(a.skills || {}).sort().join("|"), descJoin(a.wslots)].join("/"),
  weapons: (w) => [w.name, w.type, descJoin(w.slots), w.attack || 0, w.affinity || 0, w.element || "", w.elementValue || 0, w.sharp || ""].join("/"),
  savedConds: (x) => condSig(x.cond),
  mysets: (x) => (x.pieces || []).map((p) => [p.part, p.name, p.note, (p.decos || []).map((d) => d.deco || "-").join(".")].join(":")).join("/"),
};
const DUP_LABEL = { qurious: "傀異錬成防具", artians: "アーティア武器", weapons: "武器", mysets: "マイセット", savedConds: "検索条件" };
function findDup(kind, rec, list = S()[kind]) {
  const sig = DUP_SIG[kind](rec);
  return list.find((x) => x.id !== rec.id && DUP_SIG[kind](x) === sig) || null;
}
// 保存前の確認。重複がなければ true。重複があれば確認し、保存してよければ true
function okToSave(kind, rec) {
  if (!findDup(kind, rec)) return true;
  const label = DUP_LABEL[kind] || (isW() ? "光るお守り" : "護石");
  return confirm(`同じ内容の${label}が既に登録されています。それでも保存しますか？`);
}

// ---- インポート（泣きシミュ等のCSV形式） ----
function parseCSVLines(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.split(/[,\t]/).map((x) => x.trim()));
}
function importDialog(kind) {
  const isQ = kind === "q";
  const w = isW();
  const listKey = isQ ? "qurious" : "charms";
  const sf = isQ ? null : charmSkillFilter();
  const help = isQ
    ? "<code>ベース防具名,防御力増減,火,水,雷,氷,龍,スロット1増加,スロット2増加,スロット3増加,スキル名,増減,スキル名,増減,…</code>"
    : w ? "<code>スキル1,Lv,スキル2,Lv,スキル3,Lv,武器スロ1,武器スロ2,武器スロ3,防具スロ1,防具スロ2,防具スロ3</code>"
      : "<code>スキル1,Lv,スキル2,Lv,スロット1,スロット2,スロット3</code>";
  const ph = isQ ? "ゴアヘルムＳ,0,0,0,0,0,0,1,0,0,攻撃,1" : w ? "攻撃,1,弱点特効,1,,,1,0,0,2,0,0" : "攻撃,2,見切り,1,2,1,0";
  // ユーザーが選び直した名前（入力された文字 → 正式名 / 防具ID）。同じ入力は1回選べば全行に使う
  const fixSkill = new Map(), fixArmor = new Map();
  let reviewed = false; // 確認画面を一度出したか
  const skillOf = (raw) => fixSkill.get(raw) || resolveSkill(raw, sf).pick;
  const armorOf = (raw) => fixArmor.get(raw) || resolveArmor(raw).pick;

  // 1行を登録データにする。名前が決まらないときは unresolved に入れて null を返す
  const build = (cols, unresolved) => {
    const n = (i) => +(cols[i] || 0) || 0;
    let ok = true;
    const needSkill = (raw) => { const nm = skillOf(raw); if (!nm) { unresolved.push(["skill", raw]); ok = false; } return nm; };
    if (isQ) {
      const aid = armorOf(cols[0]);
      if (!aid) { unresolved.push(["armor", cols[0] || ""]); ok = false; }
      const delta = {};
      for (let i = 10; i + 1 < cols.length; i += 2) {
        if (!cols[i]) continue;
        const nm = needSkill(cols[i]);
        if (nm) delta[nm] = (delta[nm] || 0) + n(i + 1);
      }
      if (!ok) return null;
      const a = ARMOR[aid];
      const base = a.slots.slice().sort((x, y) => y - x);
      const slots = [0, 1, 2].map((i) => Math.min(4, (base[i] || 0) + n(7 + i))).filter((v) => v > 0);
      return { id: uid(), base: a.id, slots, delta, defDelta: n(1), resDelta: [n(2), n(3), n(4), n(5), n(6)], note: "", enabled: true };
    }
    const skills = [];
    const nsk = w ? 3 : 2;
    for (let j = 0; j < nsk; j++) {
      const raw = cols[j * 2];
      if (!raw) continue;
      const nm = needSkill(raw);
      if (nm) skills.push([nm, +cols[j * 2 + 1] || 1]);
    }
    if (!ok) return null;
    const o = nsk * 2;
    const desc = (a) => a.filter((v) => v > 0).sort((x, y) => y - x);
    const rec = w
      ? { wslots: desc([n(o), n(o + 1), n(o + 2)]), slots: desc([n(o + 3), n(o + 4), n(o + 5)]) }
      : { slots: desc([n(o), n(o + 1), n(o + 2)]), wslots: [] };
    return { id: uid(), skills, ...rec, note: "", enabled: true };
  };

  openModal({
    title: isQ ? "傀異錬成防具のインポート" : w ? "光るお守りのインポート" : "護石のインポート",
    body: `<p class="muted small">1行1件: ${help}</p>
      <textarea data-text placeholder="${esc(ph)}"></textarea>
      <div data-review></div>`,
    foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-go>取り込む</button>',
    onMount(m, close) {
      const review = m.querySelector("[data-review]");
      const goBtn = m.querySelector("[data-go]");
      const ta = m.querySelector("[data-text]");
      ta.addEventListener("input", () => { reviewed = false; review.innerHTML = ""; goBtn.textContent = "取り込む"; });

      // 全行を解析: 取り込める行・名前待ちの行・重複（登録済み、または貼り付けた中で同じ内容）
      const analyze = () => {
        const recs = [], pending = [], need = new Map(), dups = [], batch = [];
        const existing = S()[listKey];
        for (const cols of parseCSVLines(ta.value)) {
          const un = [];
          const rec = build(cols, un);
          if (!rec) {
            pending.push(cols);
            for (const [k, raw] of un) need.set(k + "\u0000" + raw, [k, raw]);
            continue;
          }
          const dup = !!(findDup(listKey, rec, existing) || findDup(listKey, rec, batch));
          batch.push(rec);
          recs.push({ rec, dup });
          if (dup) dups.push(cols);
        }
        return { recs, pending, need: [...need.values()], dups };
      };

      const renderReview = (a) => {
        const keep = review.querySelector("[data-dup-ok]")?.checked;
        let h = "";
        if (a.need.length) {
          h += `<div class="fsec" style="margin-top:10px"><h4>名前を選び直す（${a.need.length}件）</h4>` + a.need.map(([k, raw]) => {
            const r = k === "skill" ? resolveSkill(raw, sf) : resolveArmor(raw);
            return `<div class="skill-row"><span class="nm">「${esc(raw)}」<span class="muted small"> ${k === "armor" ? "防具 " : ""}${r.count ? `候補${r.count}件` : "該当なし"}</span></span>
              <span></span><button class="btn sm" data-fix="${k}" data-raw="${esc(raw)}">選ぶ</button></div>`;
          }).join("") + "</div>";
        }
        const fixed = [...[...fixSkill], ...[...fixArmor].map(([raw, id]) => [raw, ARMOR[id]?.name || id])];
        if (fixed.length) h += `<p class="muted small" style="margin:8px 0 0">選んだ名前: ${fixed.map(([raw, nm]) => `${esc(raw)}→${esc(nm)}`).join("、")}</p>`;
        if (a.dups.length) {
          h += `<div class="fsec" style="margin-top:10px"><h4>登録済みと同じ内容（${a.dups.length}件）</h4>
            <p class="muted small" style="margin:0 0 4px">${a.dups.map((c) => esc(c.join(","))).join("<br>")}</p>
            <label class="inline small"><input type="checkbox" class="mini-switch" data-dup-ok ${keep ? "checked" : ""}> 重複も取り込む</label></div>`;
        }
        review.innerHTML = h;
        goBtn.textContent = a.need.length || a.dups.length ? "この内容で取り込む" : "取り込む";
      };

      review.addEventListener("click", (e) => {
        const b = e.target.closest("[data-fix]");
        if (!b) return;
        const raw = b.dataset.raw;
        const after = () => renderReview(analyze());
        if (b.dataset.fix === "skill") {
          pickSkill({ title: `「${raw}」のスキルを選択`, query: raw, filter: sf, onPick(nm) { fixSkill.set(raw, nm); after(); } });
        } else {
          // 候補の多い部位を最初に開く
          const hit = M.armors.filter(sexOk).find((x) => score(x.name, raw) < 9);
          pickArmor({ query: raw, part: hit?.part || "head", onPick(a) { fixArmor.set(raw, a.id); after(); } });
        }
      });

      goBtn.addEventListener("click", () => {
        const a = analyze();
        if (!a.recs.length && !a.pending.length) { toast("取り込む行がありません"); return; }
        // 名前が決まらない行や重複があれば、まず確認画面を出す（あいまいなまま取り込まない）
        if (!reviewed && (a.need.length || a.dups.length)) { reviewed = true; renderReview(a); return; }
        if (a.need.length && !confirm(`名前が決まっていない行（${a.pending.length}行）は取り込みません。よろしいですか？`)) { renderReview(a); return; }
        const dupOk = review.querySelector("[data-dup-ok]")?.checked;
        const take = a.recs.filter((x) => dupOk || !x.dup).map((x, i) => ({ ...x.rec, createdAt: Date.now() + i }));
        if (take.length) update((st) => { st[listKey].push(...take); });
        rerender();
        const skipped = a.recs.length - take.length;
        toast(`${take.length}件取り込みました${skipped ? `（重複${skipped}件は除外）` : ""}${a.pending.length ? `（未取り込み${a.pending.length}行）` : ""}`);
        close();
      });
    },
  });
}

// ======================================================================
// 画面: マイセット
// ======================================================================
const setKeyFns = {
  savedAt: (x) => x.savedAt, def: (x) => x.def, freeCount: (x) => x.freeCount, freeCap: (x) => x.freeCap,
  __skill: (n) => (x) => x.skills[n] || 0,
};
// マイセットの装備が、いまの登録内容と同じか（傀異錬成・護石などは後から編集・削除されうる）
function currentRegItem(key) {
  const st = S();
  const [k, id] = [key.split(":")[0], key.slice(key.indexOf(":") + 1)];
  // 見つからない（削除済み）は null、マスタ装備は undefined
  if (k === "q") { const q = st.qurious.find((x) => x.id === id); return q ? quriousItem(q) : null; }
  if (k === "c") { const c = st.charms.find((x) => x.id === id); return c ? charmItem(c) : null; }
  if (k === "ar") { const a = st.artians.find((x) => x.id === id); return a ? artianItem(a) : null; }
  if (k === "w" && id !== "manual") { const w = st.weapons.find((x) => x.id === id); return w ? weaponItem(w) : null; }
  return undefined; // マスタ装備（変化しない）
}
function regStatusHTML(p) {
  if (!p.key || !p.skills) return "";
  const cur = currentRegItem(p.key);
  if (cur === undefined) return "";
  if (!cur) return '<span class="tag warn">削除済み</span>';
  const sig = (it) => JSON.stringify([Object.entries(it.skills || {}).filter(([, v]) => v > 0).sort(), (it.slots || []).slice().sort(), (it.wslots || []).slice().sort()]);
  return sig(cur) !== sig(p) ? '<span class="tag warn">登録変更あり</span>' : "";
}

// 旧形式のマイセット（部位ごとのスキルを記録する前に保存したもの）を、登録内容から補完する。
// 防具・固定護石・マスタ武器は名前で一意に決まる。傀異錬成・護石・アーティア・登録武器は
// 名前・メモ・装飾品のスロット構成が一致する登録が1つだけなら、それを当てはめる（推定）。
function backfillSet(x) {
  let changed = false;
  const st = S();
  for (const p of x.pieces || []) {
    if (p.skills) continue;
    const decoSlots = (type) => (p.decos || []).filter((d) => (d.type || "A") === type).map((d) => d.size).sort((a, b) => b - a).join(",");
    const slotsOk = (it) => (it.slots || []).slice().sort((a, b) => b - a).join(",") === decoSlots("A") &&
      (it.wslots || []).slice().sort((a, b) => b - a).join(",") === decoSlots("W");
    // 旧形式は「護石（メモ）」のように名前にメモを含むことがある
    let name = p.name, note = p.note || "";
    const m = /^(護石|光るお守り)（(.*)）$/.exec(name || "");
    if (m) { name = m[1]; note = note || m[2]; }
    let found = null, cands = [];
    if (p.kind === "armor" || (!p.kind && PARTS.includes(p.part))) {
      found = M.armors.find((a) => a.part === p.part && a.name === name);
      if (found) found = { key: found.id, skills: found.skills, slots: found.slots, wslots: [] };
    } else if (p.kind === "fcharm") {
      const c = (M.charms || []).find((c) => c.name === name);
      if (c) found = { key: c.id, skills: c.skills, slots: [], wslots: [] };
    } else if (p.kind === "weapon" && isW() && name !== "武器（スロット指定）") {
      const w = (M.weapons || []).find((w) => w.name === name);
      if (w) found = { key: w.id, skills: w.skills, slots: [], wslots: w.slots };
    } else {
      const pool = p.kind === "qurious" ? st.qurious.map(quriousItem).filter((it) => it && it.part === p.part && it.name === name)
        : p.kind === "charm" ? st.charms.map(charmItem)
        : p.kind === "artian" ? st.artians.map(artianItem).filter((it) => it.name === name)
        : p.kind === "weapon" ? st.weapons.map(weaponItem).filter((it) => it.name === name) : [];
      cands = pool.filter((it) => (!note || it.note === note) && slotsOk(it));
      if (cands.length === 1) found = { ...cands[0], inferred: true };
    }
    if (found) {
      p.key = found.key; p.skills = { ...found.skills }; p.slots = (found.slots || []).slice(); p.wslots = (found.wslots || []).slice();
      if (found.no) p.no = found.no;
      if (found.inferred) p.inferred = true;
      if (note && !p.note) p.note = note;
      p.name = name;
      changed = true;
    } else if (cands.length > 1 && !p.cands) {
      p.cands = cands.map((c) => c.no);
      changed = true;
    }
  }
  return changed;
}

function renderMysets() {
  const st = S();
  if (st.mysets.map(backfillSet).some(Boolean)) save();
  const ss = sortState("mysets", "savedAt", "desc");
  const arr = sorted(st.mysets.slice(), ss.key, ss.dir, setKeyFns);
  view.innerHTML = `
    <h2>マイセット（${G().short} ${st.mysets.length}件）</h2>
    <div class="card">${sortBar("mysets", [["savedAt", "保存日時"], ["def", "防御力"], ["freeCount", "空きスロット数"], ["freeCap", "空きスロット合計Lv"]], "savedAt", "desc")}</div>
    <div class="list cols">${arr.map((x) => {
      const targets = x.targets || Object.fromEntries((x.conds || []).map((c) => [c.skill, lvToPts(c.skill, c.level)]));
      return `<div class="item res" data-sid="${x.id}" data-swipe>
        <div class="res-head"><input type="text" class="grow" data-act="set-memo" value="${esc(x.memo || "")}" placeholder="メモ（例: 太刀 火力）">
          <button class="btn sm danger" data-act="set-del" data-swipe-del>削除</button></div>
        <div class="row" style="margin-top:6px"><button class="btn sm" data-act="set-load-cond">条件を呼び出す</button><button class="btn sm" data-act="set-save-cond">条件を保存</button>${isW() ? "" : '<button class="btn sm" data-act="set-calc">火力</button>'}</div>
        <div class="stats">
          <div><span class="sl">防御</span><b>${x.def}</b></div>
          <div><span class="sl">保存日</span><b>${new Date(x.savedAt).toLocaleDateString("ja-JP")}</b></div>
          <div><span class="sl">空き</span><span class="sv">${freeHTML(x.free, x.freeW)}</span></div>
        </div>
        <div class="chips res-goals">${skillChips(x.skills, { targets, result: true })}</div>
        <table class="pieces">${x.pieces.map((p) => pieceRowHTML({
          part: p.part, tag: itemTag({ kind: p.kind, key: p.key }), name: p.name, no: p.no, note: p.note,
          skills: p.skills, decos: p.decos,
          extra: regStatusHTML(p) + (p.inferred ? '<span class="tag">推定</span>' : "") + (p.cands ? `<span class="pnote">候補 ${p.cands.map((n) => "No." + n).join("・")}</span>` : ""),
        })).join("")}</table></div>`;
    }).join("") || '<p class="muted">未保存</p>'}</div>`;
}

// ======================================================================
// 画面: 設定
// ======================================================================
function renderSettings() {
  const st = S();
  const w = isW();
  view.innerHTML = `
    <h2>ゲームタイトル</h2>
    <div class="card">
      <div class="seg" data-game>${Object.values(GAMES).map((g) => `<button data-gm="${g.id}" class="${g.id === getGame() ? "on" : ""}">${g.short}</button>`).join("")}</div>
    </div>
    <h2>基本設定</h2>
    <div class="card">
      ${w ? "" : `<div class="field"><div class="field-lbl">性別</div><div class="seg" data-sex>${["指定なし", "男性", "女性"].map((l, i) => `<button data-sx="${i}" class="${st.settings.sex === i ? "on" : ""}">${l}</button>`).join("")}</div></div>`}
      <div class="field"><div class="field-lbl">テーマ</div><div class="seg" data-theme>${[["", "自動"], ["light", "ライト"], ["dark", "ダーク"]].map(([k, l]) => `<button data-th="${k}" class="${(st.settings.theme || "") === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
    </div>
    <h2>バックアップ（${G().short}）</h2>
    <div class="card">
      <div class="row"><button class="btn" data-act="export">ファイルに保存</button><button class="btn" data-act="export-copy">コピー</button></div>
      <div class="row" style="margin-top:8px"><label class="btn">ファイルから復元<input type="file" accept="application/json,.json,.txt" data-act="import-file" hidden></label><button class="btn" data-act="import-text">貼り付けて復元</button></div>
      <div class="row" style="margin-top:8px"><button class="btn danger" data-act="reset">全データ削除</button></div>
    </div>
    <h2>データ</h2>
    <div class="card small">
      <dl class="kv">
        <dt>データ</dt><dd>${esc(M.version)}<br>防具 ${M.armors.length} ／ スキル ${M.skills.length} ／ 装飾品 ${M.decos.length}${w ? ` ／ 武器 ${M.weapons.length} ／ 固定護石 ${M.charms.length}` : ""}</dd>
        <dt>登録数</dt><dd>${w
          ? `所持防具 ${Object.keys(st.ownedArmor).length} ／ 所持武器 ${Object.keys(st.ownedWeapons).length} ／ アーティア ${st.artians.length} ／ 光るお守り ${st.charms.length}`
          : `所持防具 ${Object.keys(st.ownedArmor).length} ／ 傀異錬成 ${st.qurious.length} ／ 護石 ${st.charms.length} ／ 武器 ${st.weapons.length}`}</dd>
      </dl>
      <p class="muted" style="margin:6px 0 0">出典: ${w
        ? '<a href="https://github.com/EXXXI/WildsSim" target="_blank" rel="noopener">WildsSim</a>（MIT, © 2025 EXXXI）'
        : '<a href="https://github.com/EXXXI/RiseSim" target="_blank" rel="noopener">RiseSim</a>（MIT, © 2022 EXXXI）'}</p>
    </div>`;
}

// ======================================================================
// 画面: 説明（ヘッダーの「？」から開く）
// ======================================================================
let helpKey = "search";
let helpBack = null;   // { tab, equipTab, scroll }

function helpTopics() {
  const w = isW();
  return [
    ["search", "検索"], ["results", "結果"], ["calc", "火力"], ["armor", "防具"],
    w ? ["artian", "アーティア"] : ["qurious", "傀異錬成"],
    ["charm", "護石"], ["weapon", "武器"], ["deco", "装飾品"], ["mysets", "マイセット"], ["settings", "設定"],
  ];
}

// スワイプで削除できる一覧がある画面の説明に添える文
const SWIPE_HELP = { qurious: "傀異錬成防具", artian: "アーティア武器", charm: "護石", weapon: "武器", mysets: "マイセット" };
function helpBody(key) {
  const h = helpBodyMain(key);
  if (!SWIPE_HELP[key] || (key === "weapon" && isW())) return h;
  const what = key === "charm" && isW() ? "光るお守り" : SWIPE_HELP[key];
  return h + `<h3>スワイプで削除</h3><ul><li>スマホでは、${what}のカードを<b>左へスワイプ</b>すると削除できます（削除の前に確認が出ます）。${key === "qurious" || key === "charm" ? "登録画面のスキルの行も、左へスワイプで外せます。" : ""}</li></ul>`;
}
function helpBodyMain(key) {
  const w = isW();
  const ex = (html) => `<span class="ex">${html}</span>`;
  switch (key) {
    case "search": return `
      <h3>検索条件の保存・呼び出し</h3>
      <ul>
        <li><b>保存</b>: スキル条件・武器の指定・検索対象・最大件数を保存します（所持登録や装飾品の所持数は含みません）。ニックネームを入れなければ「検索条件（番号）」になります。呼び出し中の条件は<b>上書き保存</b>か<b>新規保存</b>を選べます。</li>
        <li><b>呼び出し</b>: 保存した条件の一覧です。<b>呼び出す</b>で今の条件と置き換えます（保存していない変更があれば確認します）。<b>編集</b>でニックネームの変更・複製・削除ができます。</li>
        <li>上部に呼び出し中の条件名が出ます。呼び出した後に変えると<span class="tag warn">変更あり</span>が付きます。</li>
        <li><b>共有</b>: 条件をリンクにして送ります（iPhoneの共有メニュー、またはリンクのコピー）。受け取った人はリンクを開くと「保存して呼び出す」か「呼び出すだけ」を選べます。リンクを開けないときは、呼び出し画面の<b>共有リンクを貼り付け</b>から取り込めます。</li>
        <li>共有では、相手の端末にないアーティア・登録武器は、そのスロットの「スロット指定」に置き換えて送ります。</li>
      </ul>
      <h3>スキル条件</h3>
      <ul>
        <li><b>＋追加</b>: 発動させたいスキルを選びます。名前の一部・読み（例:「弱特」「こうげき」）でも探せます。選択済み（✓）のスキルをもう一度押すと、選択を外して条件から削除します。</li>
        <li><b>スキル名</b>を押すと、そのスキルの<b>スキル内容</b>と<b>スキル詳細</b>（Lvごとの効果）を表示します。スキル選択画面では各行の<b>詳細</b>で表示します。</li>
        <li><b>並び順＝優先度</b>: 上ほど優先。<b>並べ替え</b>を押すと<b>↑↓</b>で入れ替え、<b>✕</b>で削除できます（<b>すべて削除</b>もここ）。<b>完了</b>で戻ります。スマホでは、スキルの行を<b>左へスワイプ</b>しても削除できます。</li>
        <li><b>Lv</b>: 必要なスキルLvを選びます。${w ? "シリーズ／グループスキルは発動段階（例: 力自慢Ⅱ＝4部位）を選びます。" : ""}</li>
        <li><b>必須／希望</b>: 押すたびに切り替わります。見出しの横に必須と希望の数が出ます。</li>
        <li><b>必須</b>: 必ず満たす組み合わせだけを表示します。数の制限はありません。</li>
        <li><b>希望</b>: 満たせなくても表示し、優先度の高いスキルから順にできるだけ満たすよう装飾品を割り当てます。</li>
      </ul>
      <h3>武器</h3>
      ${w ? `<ul>
        <li><b>武器種</b>: 検索する武器種を選びます。</li>
        <li><b>（武器種）すべて</b>: その武器種の武器とアーティアから探します。「未所持の装備も使う」がOFFなら所持登録した武器だけが対象です。</li>
        <li><b>アーティア／個別の武器</b>: その武器に固定して探します。</li>
        <li><b>スロット指定</b>: 武器スキルなしで、武器スロットだけを指定します。</li>
      </ul>` : `<ul>
        <li><b>スロット指定</b>: 武器のスロットだけを指定します（武器の登録は不要）。</li>
        <li><b>登録武器すべて</b>: 装備タブで登録した武器すべてから探します。</li>
        <li><b>個別の武器</b>: その武器に固定して探します。</li>
      </ul>`}
      <h3>検索対象</h3>
      <p>今の設定が1行にまとめて出ます。押すと切り替える画面が開きます。</p>
      <dl>
        <dt>未所持の装備も使う</dt><dd>OFFにすると、所持登録した${w ? "防具・武器・固定護石" : "防具"}と、登録した${w ? "アーティア・光るお守り" : "傀異錬成防具・護石"}だけで探します。</dd>
        <dt>${w ? "アーティアを使う" : "傀異錬成防具を使う"}</dt><dd>登録した${w ? "アーティア武器" : "傀異錬成防具"}を候補に入れます。</dd>
        <dt>装飾品の所持数を反映</dt><dd>装飾品タブの所持数を上限にします。OFFならすべて無制限です。</dd>
        <dt>下位互換を除外</dt><dd>条件スキルとスロットが完全に劣る装備を省きます。速くなり、結果も見やすくなります。</dd>
        <dt>希望スキル全達成のみ</dt><dd>希望スキルも全部満たす組み合わせだけを表示します。</dd>
        <dt>最大件数</dt><dd>見つかった件数がここに達すると探索を打ち切ります。</dd>
      </dl>
      <p>護石は、登録した${w ? "光るお守りと固定護石（未所持OFF時は所持登録したもの）" : "護石すべて"}が候補です。${w ? "" : "性別は設定タブで指定します。"}</p>
      <h3>検索</h3>
      <p>結果タブに切り替わります。時間がかかるときは<b>中止</b>できます。</p>`;
    case "calc": return w ? `<p>ワイルズの火力計算は準備中です（サンブレイクから対応しています）。</p>` : `
      <h3>できること</h3>
      <p>武器・モンスターの部位・スキルから、1回の攻撃の<b>期待値</b>（会心率を考慮した平均）・<b>最大</b>（会心時）・<b>会心率</b>を計算します。作ったスキル構成の火力の確認や比較に使います。数値は<b>目安</b>です。</p>
      <h3>使い方</h3>
      <ul>
        <li><b>スキルの読み込み</b>: 検索結果やマイセットの<b>火力</b>、または火力画面の<b>マイセットから</b>で、そのスキルと登録武器を読み込みます。<b>＋スキル追加</b>で手で足すこともできます。</li>
        <li><b>武器</b>: 登録武器を選ぶと、登録した性能（攻撃力・会心率・属性・斬れ味）が入ります。その場で数値を変えて試すこともできます（「手入力」になり、登録内容は変わりません）。性能は<b>装備 &gt; 武器</b>で、ゲーム画面の表示値（百竜スキル・傀異錬成込み）を登録します。</li>
        <li><b>モンスター・部位</b>: 部位ごとの期待値のグラフの棒を押すと、その部位で計算します（上の期待値・最大などが切り替わります）。<b>肉質の表</b>で各部位の肉質を開閉でき、表の行を押しても部位を選べます。表の<span style="color:var(--ng);font-weight:800">赤字</span>は肉質45以上（弱点特効が発動）、<span style="color:#1d6fd6;font-weight:800">青字</span>は属性肉質20以上（弱点特効【属性】が発動）です。</li>
        <li><b>攻撃</b>: 基準はモーション値100の1ヒットです。<b>技を登録</b>で、武器種ごとに技の名前とモーション値を保存できます。肉質（斬・打・弾）は武器種から自動で選びます。</li>
        <li><b>スキルのオンオフ</b>: スイッチで効果を入れたり外したりできます。発動に条件があるスキル（挑戦者など）は、条件を下に表示し、初期はオフです。弱点特効（肉質45以上）・心眼（肉質45未満、剣士）などは部位の肉質から<b>自動</b>で判定します。緑色の名前は、いま効果が乗っているスキルです。</li>
        <li><b>状態の選択</b>: 状態で効果が変わるスキルは、スキル名の下で状態を選びます（伏魔響命=キュリアの数、奮闘=赤ゲージの長さ、連撃=段階、狂竜症【蝕】=感染中／克服後、不屈=回数）。業鎧【修羅】・伏魔響命があるときは、攻撃の区画で<b>疾替えの書</b>（朱／蒼）を選びます。</li>
        <li><b>数値の出典</b>: スキルの効果量はゲーム内のスキル詳細の数値です。ゲーム内に数値がないスキルは攻略サイトの検証値を使い、行に「数値: 攻略サイト」と表示します。</li>
        <li><b>龍気変換</b>: 疾替えの書【朱】のとき、全属性耐性の合計 × 変換率（剣士15%/15%/25%、ガンナー4%/4%/8%）を属性値に加えます。耐性は読み込んだ組み合わせの防具の値で、行の<b>変更</b>で直せます（各耐性は最大50、スキル自身の耐性アップを含む）。</li>
        <li><b>血氣覚醒</b>: 回復量の段階（1段階目・2段階目）を選びます。ボウガンは属性の上昇量が不明なため攻撃力だけ計算します。</li>
        <li><b>チャージマスター</b>: 溜め攻撃のときだけオンにします。倍率が分かっている武器種（片手剣・ランス・ガンランス・大剣・太刀・弓）だけ計算します（概算）。</li>
        <li><b>伸ばすと効く数値</b>: 今の武器・部位・技・スキルと選んだ<b>型</b>を基準に、<b>攻撃力＋10・会心率＋10%・属性値＋10</b>と、<b>スキルを1Lv上げたとき</b>に総合ダメージが何%増えるかを、効く順に出します。防具でどのスキルを優先するかの目安です。「条件つき」は条件を満たしたときの伸びです。</li>
        <li><b>型</b>: 戦い方ごとのダメージの内訳です（例: チャージアックスの超高出力型は、ビン爆発が大半で会心が効きにくい）。成分ごとに伸びる数値が違います。<b>技の攻撃</b>は攻撃力・会心・斬れ味・肉質・属性、<b>榴弾ビンなど</b>は攻撃力と砲術、<b>強属性ビンなど</b>は属性値だけで伸びます。割合は目安なので<b>調整</b>で変えられます（武器種ごとに保存）。型がない武器種は「標準」で、技のモーション値で計算します。手数の多い戦い方はモーション値を小さめ（20〜30）にすると属性の比重が上がり、砲撃など伸びない分があれば標準の「スキルで伸びない分」の割合を上げます。</li>
        <li><b>非火力</b>: 火力に関係しないスキル（ガード性能・回避性能など）は、スキル一覧の下の「非火力」にまとめて閉じています。押すと開きます。スキルを読み込み直すと閉じた状態に戻ります。</li>
        <li>スマホでは、スキルの行を<b>左へスワイプ</b>すると外せます。</li>
        <li><b>計算しない</b>: 火力に関係するけれど計算しないスキル（速射強化・砲術・高速変形など特定の弾や技だけに効くもの、粉塵纏などの爆発、数値が分からない壁面移動）は、理由を添えて表示します。</li>
        <li><b>会心率</b>: 100%を超えても合計の値を表示します（計算は100%まで）。押すと<b>内訳</b>（武器と各スキルの会心率）が開きます。</li>
        <li><b>弾・矢</b>: ボウガンは<b>弾</b>、弓は<b>矢</b>（斬れ味の欄）で種類を選びます。通常弾・連射矢のときだけ<b>通常弾・連射矢強化</b>（物理ダメージ×1.05/1.1/1.2、攻略サイトの値）が自動で乗ります。</li>
        <li><b>ボウガンの弾</b>: <b>通常弾</b>・<b>貫通弾・散弾など</b>は属性なしです（モーション値は技として登録します）。<b>属性弾</b>を選ぶとモーション値16になり、属性は「弾の属性値40 × 攻撃力/100 × 属性肉質」で計算します（攻略サイトの検証による）。貫通属性弾・速射は含みません。</li>
      </ul>
      <h3>計算式</h3>
      <ul>
        <li>物理 = 攻撃力 × モーション値/100 × 肉質/100 × 斬れ味補正 × 会心補正</li>
        <li>属性 = 属性値 × 属性肉質/100 × 斬れ味補正（属性） × 属性会心補正</li>
        <li>攻撃力 = 武器の攻撃力 × 倍率 ＋ 加算（スキル詳細の「〜倍し、＋〜」の順）</li>
        <li>会心補正: 会心時 ×1.25（超会心で最大×1.4）。マイナス会心時 ×0.75。会心率は−100〜100%</li>
        <li>斬れ味補正（物理/属性）: 紫1.39/1.25・白1.32/1.15・青1.2/1.0625・緑1.05/1.0・黄1.0/0.75・橙0.75/0.5・赤0.5/0.25</li>
        <li>含まないもの: モンスターの怒り・クエストによる防御率、属性値の上限、武器種ごとの特殊な補正</li>
      </ul>
      <h3>データ</h3>
      <p>肉質: Kiranico の値（LinuxExCalibur/mhrise-damage-calculator 経由、MIT）。モンスター名はゲーム内の表記、部位名は翻訳です。スキルの効果量はゲーム内のスキル詳細の数値です。</p>`;
    case "results": return `
      <h3>見方</h3>
      <ul>
        <li>上の枠に防御・会心・空きスロット、その下に発動スキル（条件を満たしたものは緑、満たしていないものは赤で「今/目標」）が出ます。</li>
        <li>部位ごとに、装備名・その装備のスキル・付ける装飾品が表示されます。${ex(slotTag(2, "A", false, true))} 塗りは装飾品あり、${ex(slotTag(2, "A", true))} 枠は空きスロットです。</li>
        <li><span class="regno">No.3</span> は登録番号です。装備タブの一覧と同じ番号で、どの${w ? "アーティア・光るお守り" : "傀異錬成防具・護石・武器"}が選ばれたか分かります（メモも表示）。</li>
        ${w ? `<li>${ex(slotTag(3, "W"))} 丸は武器用スロット、${ex(slotTag(3, "A"))} 四角は防具用スロットです。武器用の装飾品は武器用スロットにだけ付きます。</li>` : ""}
        <li>スキルの色: <span class="chip ok">緑</span> 条件を達成、<span class="chip ng">赤</span> 未達（希望スキル）。</li>
        ${w ? "<li>シリーズ／グループスキルは「4pt→力自慢Ⅱ」のようにポイントと発動スキルを表示します。</li>" : ""}
        <li><b>上位の提案</b>: 検索のあと、条件のスキルを1つずつ上のLvにしても（他の条件はそのまま）組めるかを調べ、組めるものを結果の上に表示します。<b>LvNで検索</b>でその条件にして検索し直します。</li>
        <li><b>該当なし</b>のとき: 組めない原因を調べて表示します。装飾品の所持数が足りないとき（所持数を使う設定のとき）はその装飾品を、必須の条件を1つだけ下げる・外すと組めるときはそのLvを出します。ボタンでその条件にして検索し直します。</li>
        <li><b>会心</b>: その組み合わせの会心率。左が<b>最低</b>（武器＋見切りなど常に発動するスキル）、右が<b>最大</b>（弱点特効・挑戦者・渾身など条件つきのスキルがすべて発動したとき）。登録武器のときは武器の会心率を含みます。武器の会心率が分からないとき（スロット指定・ワイルズ）は「会心(スキル)」としてスキルの分だけ表示します。100%を超えても合計の値を表示し、押すと<b>内訳</b>（武器・各スキルと発動条件）が開きます。</li>
        <li><b>空きで</b>: その組み合わせの空きスロットに装飾品を足すと、条件のスキルを何Lvまで上げられるかの目安です（スキルごとに別々に見積もり）。</li>
        <li><b>火力</b>: その組み合わせのスキルと武器で、火力タブを開きます。</li>
        <li><b>同等+N</b>: 条件スキルとスロットが同じ装備が他にN件あります。押すと一覧を表示します。</li>
        <li>スキル名（色付きのラベルや、装備名の下のスキル）を押すと、スキル内容とスキル詳細を表示します。</li>
        <li><b>${ICON_STAR}保存</b>: マイセットに保存します。同じ組み合わせが保存済みなら確認します。</li>
      </ul>
      <h3>並び替え・絞り込み</h3>
      <ul>
        <li><b>優先度順</b>: 希望スキルを優先度の高い順に多く満たすもの → 空きスロットが多いもの → 防御力の順です。</li>
        <li>空きスロット数・合計Lv${w ? "（武器用/防具用別）" : ""}、防御力、耐性、条件スキルなどで並べ替えられます。「スキルLvで並べる…」で任意のスキルも選べます。▲▼で昇順/降順。</li>
        <li><b>絞り込み</b>: 装備名・スキル名を含む結果だけを表示します。</li>
      </ul>
      <h3>打ち切り・該当なし</h3>
      <ul>
        <li><b>最大件数で打ち切り</b>: 検索タブで最大件数を増やすか、条件を絞ってください。打ち切った場合、有望な組み合わせから順に探していますが全体の上位とは限りません。</li>
        <li><b>該当なし</b>: 必須スキルを減らす、Lvを下げる、「未所持の装備も使う」をONにする${w ? "、武器の選び方を変える" : ""}などを試してください。</li>
      </ul>`;
    case "armor": return `
      <ul>
        <li>部位を切り替え、名前やスキル名で探せます。</li>
        <li><b>未所持／所持／除外</b>: 防具ごとに1つ選びます。</li>
        <li><b>所持</b>: 持っている防具。「未所持の装備も使う」をOFFにしたときの候補になります。</li>
        <li><b>除外</b>: 常に検索に使いません（薄く表示されます）。</li>
        <li><b>表示中を所持に／所持を解除</b>: いま一覧に出ている防具をまとめて切り替えます。</li>
        ${w ? "" : "<li><b>＋傀異錬成</b>: その防具をベースに傀異錬成防具を登録します。</li>"}
        <li>スロット: ${ex(slotTag(3, "A") + '<span class="slot empty">-</span>')} 数字はスロットLv、「-」は空きなしです。</li>
      </ul>`;
    case "qurious": return `
      <ul>
        <li><b>＋登録</b>: ベース防具を選ぶと、そのスロット・スキル・防御・耐性が入った状態で始まります。スロット・スキルは<b>錬成後の値</b>に書き換えてください。</li>
        <li><b>防御・耐性の増減</b>: ゲーム画面に表示される増減（例: 防御+12、火-2）をそのまま選びます。下の「計」に合計値が出ます。</li>
        <li><b>スキル</b>: Lvを変える／<b>✕</b>で外す（錬成で消えたスキル）／<b>＋スキル追加</b>で追加します。</li>
        <li><b>インポート</b>: 泣きシミュ形式のCSVを貼り付けて一括登録します。<br><code>ベース防具名,防御,火,水,雷,氷,龍,スロ1増,スロ2増,スロ3増,スキル,増減,…</code></li>
        <li>インポートの防具名・スキル名は、一部や読みでも構いません（例: 弱特、こうげき）。1つに決まらない名前は、取り込む前に<b>選ぶ</b>で選び直します。</li>
        <li><b>重複</b>: 登録済みと同じ内容（メモ以外が同じ）は取り込みません。<b>重複も取り込む</b>をONにすると取り込みます。手で登録するときも、同じ内容があれば確認します。</li>
        <li><b>検索対象</b>: OFFにすると検索に使いません。</li>
        <li><b>絞り込み</b>: 防具名・スキル名・メモで絞り込みます。ひらがなや一部でも構いません（例: ぷらいまる、弱特）。数字だけ（例: 164、No.164）なら登録番号で探します。</li>
        <li><b>複製</b>: 似た錬成結果をコピーして登録できます。</li>
      </ul>`;
    case "artian": return `
      <ul>
        <li>付与スキルやスロットが個体ごとに違うアーティア武器を登録します（サンブレイクの傀異錬成に相当）。</li>
        <li><b>＋登録</b>: 武器種、グループスキル、シリーズスキル、武器スロットを選びます。</li>
        <li>付与スキルは<b>それぞれ1部位分</b>として数えます（例: 防具3部位＋アーティアでシリーズスキル4部位）。</li>
        <li><b>検索対象</b>: OFFにすると検索に使いません。</li>
      </ul>`;
    case "charm": return w ? `
      <h3>光るお守り</h3>
      <ul>
        <li>鑑定で入手したランダムスキルの護石を登録します。</li>
        <li><b>＋登録</b>: スキルを3つまで、スロットは「武器用／防具用」を選んで入力します。「続けて登録」で連続入力できます。</li>
        <li><b>インポート</b>: 泣きシミュ形式のCSVを貼り付けて一括登録します。<br><code>スキル1,Lv,スキル2,Lv,スキル3,Lv,武器スロ1,武器スロ2,武器スロ3,防具スロ1,防具スロ2,防具スロ3</code></li>
        <li>インポートのスキル名は、一部や読みでも構いません（例: 弱特、こうげき）。1つに決まらない名前は、取り込む前に<b>選ぶ</b>で選び直します。</li>
        <li><b>重複</b>: 登録済みと同じ内容（メモ以外が同じ）は取り込みません。<b>重複も取り込む</b>をONにすると取り込みます。手で登録するときも、同じ内容があれば確認します。</li>
      </ul>
      <h3>固定護石</h3>
      <ul><li><b>所持</b>: 持っている護石に付けます。「未所持の装備も使う」がOFFのときは所持した固定護石だけが候補です。</li></ul>` : `
      <ul>
        <li><b>＋登録</b>: スキル2つとスロットを入力します。「続けて登録」で連続入力できます。</li>
        <li><b>インポート</b>: 泣きシミュ形式のCSVを貼り付けて一括登録します。<br><code>スキル1,Lv,スキル2,Lv,スロ1,スロ2,スロ3</code></li>
        <li>インポートのスキル名は、一部や読みでも構いません（例: 弱特、こうげき）。1つに決まらない名前は、取り込む前に<b>選ぶ</b>で選び直します。</li>
        <li><b>重複</b>: 登録済みと同じ内容（メモ以外が同じ）は取り込みません。<b>重複も取り込む</b>をONにすると取り込みます。手で登録するときも、同じ内容があれば確認します。</li>
        <li><b>検索対象</b>: OFFにすると検索に使いません。護石が1つもなければ「護石なし」で検索します。</li>
      </ul>`;
    case "weapon": return w ? `
      <ul>
        <li>武器種を選び、持っている武器の<b>所持</b>をONにします。「未所持の装備も使う」がOFFのとき、所持した武器だけが候補です。</li>
        <li>武器スキルと武器用スロット ${ex(slotTag(3, "W"))} は武器ごとのデータで計算します。</li>
        <li>アーティア武器は「アーティア」タブで登録します。</li>
      </ul>` : `
      <ul>
        <li>武器はスキル計算ではスロットとして扱います。</li>
        <li><b>＋登録</b>: 名前・武器種・スロットを入力します。スロットは錬成後の値を入れます。</li>
        <li><b>検索対象</b>: 検索タブの「登録武器すべて」に含めるかどうかです。</li>
        <li>登録しなくても、検索タブの「スロット指定」で探せます。</li>
      </ul>`;
    case "deco": return `
      <ul>
        <li>所持数を入力します。<b>空欄＝無制限</b>です。</li>
        <li>所持数は、検索タブの「装飾品の所持数を反映」がONのときだけ使います。</li>
        <li><b>全て無制限</b>: すべての所持数を空欄に戻します。<b>表示中を0個に</b>: 一覧に出ている装飾品を0個にします。</li>
        ${w ? `<li>${ex(slotTag(3, "W"))} 武器用、${ex(slotTag(3, "A"))} 防具用の装飾品です。</li>` : ""}
      </ul>`;
    case "mysets": return `
      <ul>
        <li>結果タブの<b>${ICON_STAR}保存</b>で追加されます。保存時の装備名・登録番号・スキル・装飾品が記録されます。</li>
        <li><b>条件を呼び出す</b>: そのセットを出したときの検索条件を検索タブに戻します。<b>条件を保存</b>: その条件を検索条件として保存します。</li>
        <li>以前の形式で保存したマイセットは、装備名・メモ・スロット構成から登録装備を当てはめて表示します（<span class="tag">推定</span>）。1つに決まらないときは候補の登録番号を表示します。</li>
        <li><span class="tag warn">登録変更あり</span>: 保存後に、その登録装備のスキルやスロットを編集しました。<span class="tag warn">削除済み</span>: その登録装備を削除しました。</li>
        <li>メモ欄に自由に名前を付けられます。並び替えもできます。</li>
      </ul>`;
    case "settings": return `
      <dl>
        <dt>ゲームタイトル</dt><dd>サンブレイク／ワイルズを切り替えます。手持ち装備・条件・マイセットはタイトルごとに別々に保存されます。</dd>
        ${w ? "" : "<dt>性別</dt><dd>男性専用・女性専用の防具を一覧と検索から外します。</dd>"}
        <dt>テーマ</dt><dd>画面の明るさを切り替えます。</dd>
        <dt>ファイルに保存／コピー</dt><dd>いま選んでいるタイトルの登録データをバックアップします。</dd>
        <dt>ファイルから復元／貼り付けて復元</dt><dd>バックアップを読み込みます。現在のデータは上書きされます。</dd>
        <dt>全データ削除</dt><dd>いま選んでいるタイトルの登録データを消します。</dd>
      </dl>
      <h3>データの保存について</h3>
      <p>登録データはこの端末のブラウザ内に保存されます（サーバーには送られません）。機種変更やブラウザのデータ削除に備え、定期的にバックアップしてください。PCとスマホでデータを移すときもバックアップを使います。</p>
      <h3>アプリとして使う</h3>
      <p>iPhone: Safariの共有ボタン →「ホーム画面に追加」。オフラインでも動きます。</p>
      <h3>データ出典</h3>
      <p>サンブレイク: <a href="https://github.com/EXXXI/RiseSim" target="_blank" rel="noopener">RiseSim</a>（MIT, © 2022 EXXXI）<br>ワイルズ: <a href="https://github.com/EXXXI/WildsSim" target="_blank" rel="noopener">WildsSim</a>（MIT, © 2025 EXXXI）</p>`;
  }
  return "";
}

function renderHelp() {
  const topics = helpTopics();
  if (!topics.some((t) => t[0] === helpKey)) helpKey = "search";
  view.innerHTML = `
    <h2><button class="btn sm" data-act="help-back">← 戻る</button><span class="grow">説明（${G().short}）</span></h2>
    <div class="seg" data-help-topics>${topics.map(([k, l]) => `<button data-hk="${k}" class="${k === helpKey ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="card help" style="margin-top:10px">${helpBody(helpKey)}</div>`;
  const on = view.querySelector("[data-hk].on");
  if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
}

function openHelp() {
  if (tab === "help") { closeHelp(); return; }
  helpBack = { tab, scroll: window.scrollY };
  helpKey = tab === "equip" ? equipTab : tab;
  tab = "help";
  markTabs("help");
  renderHelp();
  window.scrollTo(0, 0);
}
function closeHelp() {
  const back = helpBack || { tab: "search", scroll: 0 };
  helpBack = null;
  tab = back.tab;
  markTabs(tab);
  rerender();
  window.scrollTo(0, back.scroll);
}
document.getElementById("help-btn").addEventListener("click", openHelp);

// ======================================================================
// ルーティング・イベント
// ======================================================================
// 下部タブの選択表示。見た目（on）に加え、読み上げ機能にも現在の画面を伝える（aria-current）
function markTabs(t) {
  document.querySelectorAll("#tabbar button").forEach((b) => {
    const on = b.dataset.tab === (t === "results" ? "search" : t);
    b.classList.toggle("on", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  const hb = document.getElementById("help-btn");
  hb.classList.toggle("on", t === "help");
  hb.setAttribute("aria-pressed", t === "help" ? "true" : "false");
  // URL に画面名を反映（#results など）。ブックマークや共有でその画面を直接開ける。
  // 履歴は積まない（replaceState）: ホーム画面アプリには戻るボタンがなく、戻る操作で画面が行き来すると混乱するため
  if (TABS.includes(t) && location.hash !== "#" + t) history.replaceState(null, "", "#" + t);
}
const TABS = ["search", "results", "calc", "equip", "mysets", "settings"];
function setTab(t) {
  tab = t;
  helpBack = null;
  markTabs(t);
  rerender();
  window.scrollTo(0, 0);
}
function rerender() {
  if (!M) return;
  if (tab === "search") renderSearch();
  else if (tab === "results") renderResults();
  else if (tab === "calc") renderCalc();
  else if (tab === "equip") renderEquip();
  else if (tab === "mysets") renderMysets();
  else if (tab === "help") renderHelp();
  else renderSettings();
}

document.getElementById("tabbar").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) setTab(b.dataset.tab);
});

function applyTheme() {
  const th = S().settings.theme || "";
  if (th) document.documentElement.dataset.theme = th; else delete document.documentElement.dataset.theme;
}

let qTimer = null;
function debounced(fn) {
  clearTimeout(qTimer);
  qTimer = setTimeout(fn, 180);
}

// ---- 火力画面の操作 ----
function calcOnInput(t) {
  const c = calcState();
  if (t.dataset.act === "c-mv") {
    c.mv = Math.max(1, +t.value || 100);
    c.moveId = "";
    const sel = view.querySelector('[data-act="c-move"]');
    if (sel) sel.value = "";
    save(); refreshCalc(); return true;
  }
  if (t.matches("input[data-ws]")) { calcReadWeapon(); refreshCalc(); return true; }
  return false;
}
function calcOnChange(t) {
  const c = calcState();
  const act = t.dataset.act;
  if (t.matches('select[data-ws="ammo"], select[data-ws="ammoElement"], select[data-ws="arrow"]')) {
    // 弾は武器の性能ではないので、登録武器の選択は外さない
    const keep = c.weaponId;
    calcReadWeapon();
    update(() => {
      c.weaponId = keep;
      if (t.dataset.ws === "ammo" && !c.moveId) c.mv = c.weapon.ammo === "elem" ? AMMO_ELEM_MV : 100;
    });
    renderCalc(); return true;
  }
  if (t.matches("select[data-ws]")) { calcReadWeapon(); refreshCalc(); return true; }
  if (act === "c-weapon") {
    const w = S().weapons.find((x) => x.id === t.value);
    update(() => {
      c.weaponId = w ? w.id : "";
      if (w) { c.weapon = { type: w.type, attack: w.attack || 0, affinity: w.affinity || 0, element: w.element || "", elementValue: w.elementValue || 0, sharp: w.sharp || "white", ammo: c.weapon.ammo, ammoElement: c.weapon.ammoElement, arrow: c.weapon.arrow }; c.hitType = ""; c.moveId = ""; c.mv = 100; }
    });
    if (w && !w.attack) toast("この武器は性能が未入力です（装備 > 武器で入力）");
    renderCalc(); return true;
  }
  if (act === "c-wtype") { update(() => { c.weapon.type = t.value; c.hitType = ""; c.moveId = ""; c.mv = 100; c.weaponId = ""; }); renderCalc(); return true; }
  if (act === "c-mon") { update(() => { c.monsterId = t.value; c.part = 0; }); renderCalc(); return true; }
  if (act === "c-style") { update(() => { c.style = c.style || {}; c.style[c.weapon.type] = t.value; }); renderCalc(); return true; }
  if (act === "c-hit") { update(() => { c.hitType = t.value === (WEAPON_HIT[c.weapon.type] || "cut") ? "" : t.value; }); renderCalc(); return true; }
  if (act === "c-move") {
    if (t.value === "__new") { t.value = c.moveId || ""; moveForm(); return true; }
    const m = S().moves.find((x) => x.id === t.value);
    update(() => { c.moveId = m ? m.id : ""; c.mv = m ? m.mv : 100; });
    renderCalc(); return true;
  }
  const row = t.closest("[data-csk]");
  if (row) {
    const x = c.skills[+row.dataset.csk];
    if (!x) return true;
    if (act === "c-sk-on") x.on = t.checked;
    if (act === "c-sk-lv") x.lv = +t.value;
    if (act === "c-sk-stack") x.stack = +t.value;
    save(); refreshCalc(); return true;
  }
  return false;
}

view.addEventListener("input", (e) => {
  const t = e.target;
  if (tab === "calc" && calcOnInput(t)) return;
  const act = t.dataset.act;
  if (act === "armor-q") { S().ui.armorQ = t.value; save(); debounced(() => { document.getElementById("armor-list").innerHTML = armorRows(armorFilterList()); }); }
  else if (act === "ww-q") { S().ui.wwQ = t.value; save(); debounced(() => { document.getElementById("ww-list").innerHTML = wildsWeaponRows(wildsWeaponList()); }); }
  else if (act === "fcharm-q") { S().ui.fcharmQ = t.value; save(); debounced(() => { document.getElementById("fcharm-list").innerHTML = fixedCharmRows(fixedCharmList()); }); }
  // 検索ボックスは作り直さず、下の一覧だけを書き換える（作り直すと、iPhoneでは日本語入力が途切れ、キーボードも閉じてしまう）
  else if (act === "res-filter") { S().ui.resFilter = t.value; debounced(() => { resultShown = 30; const el = document.getElementById("res-list"); if (el) el.innerHTML = resListHTML(); }); }
  else if (act === "q-q") { S().ui.qQ = t.value; save(); debounced(() => { const el = document.getElementById("q-list"); if (el) el.innerHTML = quriousListHTML(); }); }
  else if (act === "charm-q") { S().ui.charmQ = t.value; debounced(() => { const el = document.getElementById("charm-list"); if (el) el.innerHTML = charmListHTML(); }); }
  else if (act === "deco-q") { S().ui.decoQ = t.value; debounced(() => { const el = document.getElementById("deco-list"); if (el) el.innerHTML = decoListHTML(); }); }
  else if (act === "set-memo") {
    const id = t.closest("[data-sid]").dataset.sid;
    const s = S().mysets.find((x) => x.id === id);
    if (s) { s.memo = t.value; save(); }
  }
});

view.addEventListener("change", (e) => {
  const t = e.target;
  if (tab === "calc" && calcOnChange(t)) return;
  const act = t.dataset.act;
  if (t.dataset.opt) { update((s) => { s.simOpts[t.dataset.opt] = t.checked; }); rerender(); return; }
  if (t.dataset.ui) { update((s) => { s.ui[t.dataset.ui] = t.checked; }); rerender(); return; }
  if (t.dataset.wslot != null) { update((s) => { s.simOpts.weaponSlots = readSlots(view, "wslot"); }); return; }
  const condEl = t.closest(".cond");
  if (act === "cond-lv") { update((s) => { s.conds[+condEl.dataset.i].level = +t.value; }); return; }
  if (act === "weapon-sel") { update((s) => { s.simOpts.weapon = t.value; }); rerender(); return; }
  if (act === "wtype") { update((s) => { s.simOpts.weaponType = t.value; s.simOpts.weapon = "type"; }); rerender(); return; }
  if (act === "ww-type") { update((s) => { s.ui.wwType = t.value; }); renderEquipBody(); return; }
  if (act === "artian-type") { update((s) => { s.ui.artianType = t.value; }); renderEquipBody(); return; }
  if (act === "limit") { update((s) => { s.simOpts.limit = +t.value; }); return; }
  if (act === "sort-key") {
    const id = t.closest("[data-sort]").dataset.sort;
    if (t.value === "__pick") {
      pickSkill({ title: "並び替えに使うスキル", onPick(n) { sortState(id).key = "skill:" + n; sortState(id).dir = "desc"; save(); rerender(); } });
      t.value = sortState(id).key;
      return;
    }
    sortState(id).key = t.value;
    // 検索結果は「優先度順」以外は大きい方が良い値なので、選んだら降順にする
    if (id === "results") sortState(id).dir = t.value === "priority" ? "asc" : "desc";
    save();
    rerender();
    return;
  }
  if (act === "ww-own") { const id = t.closest("[data-wwid]").dataset.wwid; update((s) => { if (t.checked) s.ownedWeapons[id] = true; else delete s.ownedWeapons[id]; }); return; }
  if (act === "fc-own") { const id = t.closest("[data-fcid]").dataset.fcid; update((s) => { if (t.checked) s.ownedCharms[id] = true; else delete s.ownedCharms[id]; }); return; }
  const toggle = (list, attr) => { const id = t.closest(`[${attr}]`).getAttribute(attr); update((s) => { s[list].find((x) => x.id === id).enabled = t.checked; }); t.closest(".item").classList.toggle("off", !t.checked); };
  if (act === "q-enable") return toggle("qurious", "data-qid");
  if (act === "c-enable") return toggle("charms", "data-cid");
  if (act === "w-enable") return toggle("weapons", "data-wid");
  if (act === "ar-enable") return toggle("artians", "data-arid");
  if (act === "deco-count") {
    const name = t.closest("[data-dn]").dataset.dn;
    update((s) => { if (t.value === "") delete s.decoCount[name]; else s.decoCount[name] = Math.max(0, +t.value | 0); });
    return;
  }
  if (act === "import-file") {
    const file = t.files[0];
    if (!file) return;
    file.text().then((txt) => {
      try { importJSON(txt); applyTheme(); toast("復元しました"); rerender(); } catch (err) { alert("復元に失敗しました: " + err.message); }
    });
  }
});

view.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act],[data-et],[data-ap],[data-qp],[data-ds],[data-dt],[data-sx],[data-th],[data-gm],[data-cs],[data-hk],[data-sseg],[data-cpart]");
  if (!el || el.tagName === "SELECT" || (el.tagName === "INPUT" && el.type !== "button")) return;
  const st = S();
  if (el.dataset.hk) { helpKey = el.dataset.hk; renderHelp(); return; }
  if (el.dataset.sseg) { setTab(el.dataset.sseg); return; }
  if (el.dataset.cpart != null && tab === "calc") { update(() => { calcState().part = +el.dataset.cpart; }); renderCalc(); return; }
  if (el.dataset.et) { equipTab = el.dataset.et; renderEquip(); return; }
  if (el.dataset.gm) { switchGame(el.dataset.gm); return; }
  if (el.dataset.cs) { update((s) => { s.ui.charmSeg = el.dataset.cs; }); renderEquipBody(); return; }
  if (el.dataset.ap) { update((s) => { s.ui.armorPart = el.dataset.ap; }); renderEquipBody(); return; }
  if (el.dataset.qp != null && el.closest("[data-q-parts]")) { update((s) => { s.ui.qPart = el.dataset.qp; }); renderEquipBody(); return; }
  if (el.dataset.ds != null && el.closest("[data-deco-size]")) { update((s) => { s.ui.decoSize = +el.dataset.ds; }); renderEquipBody(); return; }
  if (el.dataset.dt != null && el.closest("[data-deco-type]")) { update((s) => { s.ui.decoType = el.dataset.dt; }); renderEquipBody(); return; }
  if (el.dataset.sx != null) { update((s) => { s.settings.sex = +el.dataset.sx; }); renderSettings(); return; }
  if (el.dataset.th != null && el.closest("[data-theme]")) { update((s) => { s.settings.theme = el.dataset.th; }); applyTheme(); renderSettings(); return; }
  const act = el.dataset.act;
  const condEl = el.closest(".cond");
  const byId = (list, attr) => st[list].find((x) => x.id === el.closest(`[${attr}]`).getAttribute(attr));
  switch (act) {
    case "cond-add":
      pickSkill({
        title: "条件に追加するスキル", multi: true, selected: st.conds.map((c) => c.skill),
        onPick(n) { update((s) => { s.conds.push({ skill: n, level: SKILL[n].max, required: true }); }); rerender(); },
        onUnpick(n) { update((s) => { s.conds = s.conds.filter((c) => c.skill !== n); }); rerender(); },
      });
      break;
    case "armor-state": {
      const item = el.closest("[data-id]");
      const id = item.dataset.id;
      const v = +el.dataset.v;
      update((s) => {
        if (v === 2) { s.excludedArmor[id] = true; delete s.ownedArmor[id]; }
        else { delete s.excludedArmor[id]; if (v === 1) s.ownedArmor[id] = true; else delete s.ownedArmor[id]; }
      });
      // 一覧のスクロール位置を保つため、その行だけ書き換える
      item.classList.toggle("off", v === 2);
      item.querySelectorAll("[data-act=armor-state]").forEach((b) => { const on = +b.dataset.v === v; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
      const h = view.querySelector("[data-armor-count]");
      if (h) h.textContent = Object.keys(S().ownedArmor).length;
      break;
    }
    case "c-hz":
      update((s) => { s.ui.calcHz = !s.ui.calcHz; });
      renderCalc();
      break;
    case "cond-req":
      update((s) => { const c = s.conds[+condEl.dataset.i]; c.required = !c.required; });
      rerender();
      break;
    case "cond-edit":
      condEdit = !condEdit;
      rerender();
      break;
    case "opts":
      openOptsSheet();
      break;
    case "cond-clear":
      if (confirm("スキル条件をすべて削除しますか？")) { update((s) => { s.conds = []; }); rerender(); }
      break;
    case "cond-up":
    case "cond-down": {
      const i = +condEl.dataset.i;
      const j = act === "cond-up" ? i - 1 : i + 1;
      update((s) => { [s.conds[i], s.conds[j]] = [s.conds[j], s.conds[i]]; });
      rerender();
      break;
    }
    case "cond-del":
      update((s) => { s.conds.splice(+condEl.dataset.i, 1); });
      rerender();
      break;
    case "run":
      runSearch();
      break;
    case "help-back":
      closeHelp();
      break;
    case "sort-dir": {
      const id = el.closest("[data-sort]").dataset.sort;
      const ss = sortState(id);
      ss.dir = ss.dir === "asc" ? "desc" : "asc";
      save();
      rerender();
      break;
    }
    case "more":
      resultShown += 50;
      renderResults();
      break;
    case "alts": {
      const keys = el.dataset.k.split("\n");
      openModal({
        title: "同等の装備",
        body: `<div class="list">${keys.map((k) => {
          const it = last.keyMap[k];
          if (!it) return "";
          return `<div class="item"><div class="ttl"><span class="grow">${itemTag(it)}${esc(itemName(it))}${regNoHTML(it.no)}${it.note ? ` <span class="pnote">${esc(it.note)}</span>` : ""}</span>${slotsHTML(it.slots, { wslots: it.wslots })}</div>
            <div class="meta">防御${it.def || 0}${it.attack ? " 攻撃" + it.attack : ""}</div><div class="chips">${skillChips(it.skills)}</div></div>`;
        }).join("")}</div>`,
      });
      break;
    }
    case "save-set": {
      const r = last.out.results[+el.dataset.i];
      const snap = snapshot(r);
      if (!okToSave("mysets", snap)) break;
      update((s) => { s.mysets.push(snap); });
      toast("マイセットに保存しました");
      break;
    }
    case "own-all":
    case "own-none": {
      const arr = armorFilterList();
      update((s) => { for (const a of arr) { if (act === "own-all") { if (!s.excludedArmor[a.id]) s.ownedArmor[a.id] = true; } else delete s.ownedArmor[a.id]; } });
      renderEquipBody();
      break;
    }
    case "ww-own-all":
    case "ww-own-none": {
      const arr = wildsWeaponList();
      update((s) => { for (const w of arr) { if (act === "ww-own-all") s.ownedWeapons[w.id] = true; else delete s.ownedWeapons[w.id]; } });
      renderEquipBody();
      break;
    }
    case "fc-own-all":
    case "fc-own-none": {
      const arr = fixedCharmList();
      update((s) => { for (const c of arr) { if (act === "fc-own-all") s.ownedCharms[c.id] = true; else delete s.ownedCharms[c.id]; } });
      renderEquipBody();
      break;
    }
    case "q-new-from": quriousForm(null, ARMOR[el.closest("[data-id]").dataset.id]); break;
    case "q-new": quriousForm(null, null); break;
    case "q-edit": quriousForm(byId("qurious", "data-qid")); break;
    case "q-copy": quriousForm({ ...JSON.parse(JSON.stringify(byId("qurious", "data-qid"))), id: uid(), createdAt: Date.now() }, null, true); break;
    case "q-del":
      if (confirm("この傀異錬成防具を削除しますか？")) { const id = byId("qurious", "data-qid").id; update((s) => { s.qurious = s.qurious.filter((x) => x.id !== id); }); renderEquipBody(); }
      break;
    case "q-import": importDialog("q"); break;
    case "ar-new": artianForm(null); break;
    case "ar-edit": artianForm(byId("artians", "data-arid")); break;
    case "ar-copy": artianForm({ ...JSON.parse(JSON.stringify(byId("artians", "data-arid"))), id: uid(), createdAt: Date.now() }, true); break;
    case "ar-del":
      if (confirm("このアーティア武器を削除しますか？")) { const id = byId("artians", "data-arid").id; update((s) => { s.artians = s.artians.filter((x) => x.id !== id); }); renderEquipBody(); }
      break;
    case "c-new": charmForm(null); break;
    case "c-edit": charmForm(byId("charms", "data-cid")); break;
    case "c-del":
      if (confirm("この護石を削除しますか？")) { const id = byId("charms", "data-cid").id; update((s) => { s.charms = s.charms.filter((x) => x.id !== id); }); renderEquipBody(); }
      break;
    case "c-import": importDialog("c"); break;
    case "w-new": weaponForm(null); break;
    case "w-edit": weaponForm(byId("weapons", "data-wid")); break;
    case "w-del":
      if (confirm("この武器を削除しますか？")) { const id = byId("weapons", "data-wid").id; update((s) => { s.weapons = s.weapons.filter((x) => x.id !== id); }); renderEquipBody(); }
      break;
    case "deco-unlimited":
      if (confirm("すべての装飾品の所持数を無制限に戻しますか？")) { update((s) => { s.decoCount = {}; }); renderEquipBody(); }
      break;
    case "deco-zero":
      view.querySelectorAll("[data-dn]").forEach((x) => { st.decoCount[x.dataset.dn] = 0; });
      save();
      renderEquipBody();
      break;
    case "c-sk-add": {
      const c = calcState();
      pickSkill({
        title: "火力計算に使うスキル", multi: true, selected: c.skills.map((x) => x.name),
        onPick(n) { update(() => { c.skills.push({ name: n, lv: SKILL[n].max, on: skillKind(n) !== "cond" }); }); renderCalc(); },
        onUnpick(n) { update(() => { c.skills = c.skills.filter((x) => x.name !== n); }); renderCalc(); },
      });
      break;
    }
    case "c-sk-del": {
      const c = calcState();
      update(() => { c.skills.splice(+el.closest("[data-csk]").dataset.csk, 1); });
      renderCalc();
      break;
    }
    case "c-res": {
      const c = calcState();
      const cur = (c.res || [0, 0, 0, 0, 0]).slice();
      openModal({
        title: "属性耐性",
        body: fsec("", `<div class="g5">${RES_LABEL.map((l, k) => `<label class="cell"><span>${l}耐性</span><select data-resv="${k}">${(() => { let h = ""; for (let v = 60; v >= -50; v--) h += `<option value="${v}" ${v === (cur[k] || 0) ? "selected" : ""}>${v}</option>`; return h; })()}</select></label>`).join("")}</div>`),
        foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-save>反映</button>',
        onMount(m, close) {
          m.querySelector("[data-save]").addEventListener("click", () => {
            update(() => { c.res = [0, 1, 2, 3, 4].map((k) => +m.querySelector(`[data-resv="${k}"]`).value); });
            close(); renderCalc();
          });
        },
      });
      break;
    }
    case "c-book":
      update(() => { calcState().book = el.dataset.v; });
      renderCalc();
      break;
    case "c-from-set":
      calcFromSetDialog();
      break;
    case "c-style-edit":
      styleEditSheet();
      break;
    case "c-other":
      update(() => { calcState().showOther = !calcState().showOther; });
      renderCalc();
      break;
    case "c-move-del": {
      const c = calcState();
      const m = st.moves.find((x) => x.id === c.moveId);
      if (m && confirm(`技「${m.name}」を削除しますか？`)) { update((s) => { s.moves = s.moves.filter((x) => x.id !== m.id); c.moveId = ""; c.mv = 100; }); renderCalc(); }
      break;
    }
    case "up-apply": {
      const i = +el.dataset.i, lv = +el.dataset.lv;
      const name = last?.conds[i]?.skill;
      update((s) => { if (lv > 0) { const c = s.conds.find((x) => x.skill === name); if (c) c.level = lv; } else s.conds = s.conds.filter((x) => x.skill !== name); });
      setTab("search");
      runSearch();
      break;
    }
    case "aff-res": {
      const a = affRange(last.out.results[+el.dataset.i]);
      affSheet({ parts: a.parts, weapon: a.weapon, min: a.min, max: a.max });
      break;
    }
    case "aff-calc": {
      const { c, part, on, opts } = calcInputs();
      const r = calcHit(c.weapon, on, part, opts);
      affSheet({ parts: r.affParts, total: Math.round(r.affinityRaw) });
      break;
    }
    case "res-calc": {
      const r = last.out.results[+el.dataset.i];
      openCalcWith(r.skills, r.pieces.find((p) => p.part === "weapon")?.items[0], r.res);
      break;
    }
    case "set-calc": {
      const x = st.mysets.find((y) => y.id === el.closest("[data-sid]").dataset.sid);
      if (x) openCalcWith(x.skills, (x.pieces || []).find((p) => p.part === "weapon")?.key, x.res);
      break;
    }
    case "cond-save":
      saveCondDialog();
      break;
    case "cond-load":
      condListDialog();
      break;
    case "res-save-cond":
      if (last?.cond) saveCondDialog(last.cond, false);
      break;
    case "set-load-cond":
    case "set-save-cond": {
      const x = st.mysets.find((y) => y.id === el.closest("[data-sid]").dataset.sid);
      if (!x) break;
      // 旧形式（武器・検索対象を記録していない）は、スキル条件だけ使い、他は今の設定
      const cur = currentCond();
      const cond = x.cond || { conds: x.conds || [], weapon: cur.weapon, opts: cur.opts };
      if (act === "set-save-cond") { saveCondDialog(cond, false); break; }
      if (!confirmReplace()) break;
      applyCond(cond, { label: x.cond ? "マイセットの条件を呼び出しました" : "スキル条件を呼び出しました（武器・検索対象は今の設定）" });
      setTab("search");
      break;
    }
    case "set-del":
      if (confirm("このマイセットを削除しますか？")) { const id = el.closest("[data-sid]").dataset.sid; update((s) => { s.mysets = s.mysets.filter((x) => x.id !== id); }); renderMysets(); }
      break;
    case "export":
      download(`mh-sim-${getGame()}-backup-${new Date().toISOString().slice(0, 10)}.json`, exportJSON());
      break;
    case "export-copy":
      navigator.clipboard.writeText(exportJSON()).then(() => toast("コピーしました"), () => {
        openModal({ title: "バックアップ（テキスト）", body: `<textarea readonly style="min-height:50vh">${esc(exportJSON())}</textarea>` });
      });
      break;
    case "import-text":
      openModal({
        title: "貼り付けて復元",
        body: '<p class="muted small">現在のデータは上書きされます</p><textarea data-text></textarea>',
        foot: '<button class="btn" data-close>キャンセル</button><button class="btn primary" data-go>復元</button>',
        onMount(m, close) {
          m.querySelector("[data-go]").addEventListener("click", () => {
            try { importJSON(m.querySelector("[data-text]").value); applyTheme(); close(); toast("復元しました"); rerender(); } catch (err) { alert("復元に失敗しました: " + err.message); }
          });
        },
      });
      break;
    case "reset":
      if (confirm(`${G().short}の登録データをすべて削除します。よろしいですか？`) && confirm("本当に削除しますか？（元に戻せません）")) { resetAll(); applyTheme(); last = null; rerender(); toast("削除しました"); }
      break;
  }
});

// ======================================================================
// 起動・タイトル切り替え
// ======================================================================
const masterCache = {};
async function loadMaster() {
  const g = G();
  if (!masterCache[g.id]) {
    const res = await fetch(g.data, { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status + " " + g.data);
    masterCache[g.id] = await res.json();
  }
  M = masterCache[g.id];
  SKILL = {}; ARMOR = {}; WEAPON = {}; FCHARM = {};
  for (const s of M.skills) SKILL[s.name] = s;
  for (const a of M.armors) ARMOR[a.id] = a;
  for (const w of M.weapons || []) WEAPON[w.id] = w;
  for (const c of M.charms || []) FCHARM[c.id] = c;
  CATS = [...new Set(M.skills.map((s) => s.cat))].filter((c) => c !== "汎用錬成スキル");
  document.getElementById("appbar-sub").textContent = g.short;
  document.title = `${g.short} 手持ち装備シミュ`;
  update((s) => {
    s.conds = s.conds.filter((c) => SKILL[c.skill]);
    if (isW() && !s.simOpts.weaponType) s.simOpts.weaponType = M.weaponTypes[0];
    if (isW() && s.simOpts.weapon === "manual" && !s._init) { s.simOpts.weapon = "type"; s._init = true; }
  });
}
async function switchGame(id) {
  if (id === getGame()) return;
  if (worker) { worker.terminate(); worker = null; }
  setGame(id);
  M = null;
  view.innerHTML = '<p class="loading">データ読み込み中…</p>';
  try {
    await loadMaster();
  } catch (e) {
    view.innerHTML = `<div class="notice">データの読み込みに失敗しました: ${esc(e.message)}</div>`;
    return;
  }
  last = null;
  equipTab = "armor";
  applyTheme();
  rerender();
  toast(`${G().short}に切り替えました`);
}

// ======================================================================
// ソフトウェアキーボード対応
//  iOS ではキーボード表示中も固定要素は画面全体基準のままなので、キーボードの裏に隠れる。
//  visualViewport（実際に見えている領域）の位置・高さを CSS 変数に流し、シートをその中に収める。
// ======================================================================
function syncViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  root.style.setProperty("--vv-h", vv.height + "px");
  root.style.setProperty("--vv-top", vv.offsetTop + "px");
  const kb = window.innerHeight - vv.height > 120; // キーボード（またはそれに相当する縮小）が出ている
  if (root.classList.contains("kb-open") !== kb) root.classList.toggle("kb-open", kb);
}
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", syncViewport);
  window.visualViewport.addEventListener("scroll", syncViewport);
  syncViewport();
}
// 入力欄にフォーカスしたら、キーボードが出た後に入力欄を見える位置へ
document.addEventListener("focusin", (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement) || !t.matches("input[type=text], input[type=search], input[type=number], textarea")) return;
  setTimeout(() => {
    syncViewport();
    t.scrollIntoView({ block: "nearest" });
  }, 350);
});

// 開いている間に URL の #画面名 が変わったら（リンクなど）、その画面へ
window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  if (M && TABS.includes(h) && h !== tab) setTab(h);
});

async function init() {
  applyTheme();
  try {
    await loadMaster();
  } catch (e) {
    view.innerHTML = `<div class="notice">データの読み込みに失敗しました: ${esc(e.message)}</div>`;
    return;
  }
  const h = location.hash.slice(1);
  if (TABS.includes(h)) tab = h; // URL の #画面名 から開く
  // 共有リンク（?share=...）で開いたら取り込み確認を出し、URL からは消す
  const shareCode = new URLSearchParams(location.search).get("share");
  if (shareCode) {
    history.replaceState(null, "", location.pathname + location.hash);
    setTimeout(() => openShareCode(shareCode), 0);
  }
  markTabs(tab);
  rerender();
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
init();
