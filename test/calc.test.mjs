import assert from "node:assert/strict";
import { calcHit, effectiveLevels, skillKind, SKILL_EFFECTS, SKILL_DESC, statGains, skillGains, STD_STYLE, stylesFor, styleValue } from "../js/calc.js";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} != ${b}`);
const W = { type: "太刀", attack: 200, affinity: 0, element: "", elementValue: 0, sharp: "white" };
const head = { cut: 65, blunt: 70, shot: 40, fire: 15, water: 0, thunder: 25, ice: 10, dragon: 10 };
const leg = { cut: 30, blunt: 30, shot: 25, fire: 10, water: 0, thunder: 15, ice: 5, dragon: 5 };

// 攻撃Lv7: 200×1.1+10 = 230 / 物理 = 230 × 0.65 × 1.32
let r = calcHit(W, { "攻撃": 7 }, head);
near(r.attack, 230, "attack");
near(r.normal, 230 * 0.65 * 1.32, "raw");
near(r.expected, r.normal, "no crit");
// 見切り7(40%) + 超会心3(1.4): 期待値 = 物理 × (0.6 + 0.4×1.4)
r = calcHit(W, { "攻撃": 7, "見切り": 7, "超会心": 3 }, head);
near(r.affinity, 40, "aff");
near(r.expected, 230 * 0.65 * 1.32 * (0.6 + 0.4 * 1.4), "expected");
near(r.max, 230 * 0.65 * 1.32 * 1.4, "max");
// 弱点特効: 肉質45以上だけ +50%。会心率は100%で頭打ち
r = calcHit(W, { "見切り": 7, "弱点特効": 3 }, head);
near(r.affinity, 90, "weak on");
assert.ok(r.active.includes("弱点特効"));
r = calcHit(W, { "見切り": 7, "弱点特効": 3 }, leg);
near(r.affinity, 40, "weak off");
r = calcHit({ ...W, affinity: 30 }, { "見切り": 7, "弱点特効": 3 }, head);
near(r.affinity, 100, "cap");
// マイナス会心: -20% → 期待値 = 物理 × (0.8 + 0.2×0.75)
r = calcHit({ ...W, affinity: -20 }, {}, head);
near(r.expected, 200 * 0.65 * 1.32 * 0.95, "negative");
// 属性: 雷30 + 雷属性攻撃強化5（×1.2+4=40）、白の属性補正1.15、属性肉質25
const T = { ...W, element: "thunder", elementValue: 30 };
r = calcHit(T, { "雷属性攻撃強化": 5 }, head);
near(r.elementValue, 40, "elem value");
near(r.parts.normal.ele, 40 * 0.25 * 1.15, "elem dmg");
// 属性違いの強化は乗らない
r = calcHit(T, { "火属性攻撃強化": 5 }, head);
near(r.elementValue, 30, "other element boost ignored");
// 弱点特効【属性】: 属性肉質20以上で ×1.15
r = calcHit(T, { "弱点特効【属性】": 3 }, head);
near(r.parts.normal.ele, 30 * 0.25 * 1.15 * 1.15, "weak ele");
r = calcHit(T, { "弱点特効【属性】": 3 }, leg); // 雷15 → 発動しない
near(r.parts.normal.ele, 30 * 0.15 * 1.15, "weak ele off");
// 会心撃【属性】: 正の会心時だけ属性にも乗る
r = calcHit({ ...T, affinity: 100 }, { "会心撃【属性】": 3 }, head);
near(r.parts.expected.ele, 30 * 0.25 * 1.15 * 1.15, "elem crit");
// 風雷合一Lv4: 他の防具スキル+1（最大Lvまで）
assert.deepEqual(effectiveLevels({ "攻撃": 6, "見切り": 7, "風雷合一": 4 }, { "攻撃": 7, "見切り": 7 }), { "攻撃": 7, "見切り": 7, "風雷合一": 4 });
r = calcHit(T, { "攻撃": 6, "風雷合一": 4 }, head, { skillMax: { "攻撃": 7 } });
near(r.attack, 230, "fuurai level bonus");
near(r.elementValue, 30 * 1.15, "fuurai element");
// 不屈 2回: ×1.21
r = calcHit(W, { "不屈": 1 }, head, { stacks: { "不屈": 2 } });
near(r.attack, 200 * 1.21, "fukutsu");
// 弓: 弾肉質・斬れ味なし
r = calcHit({ type: "弓", attack: 200, affinity: 0, element: "", elementValue: 0 }, {}, head);
near(r.normal, 200 * 0.4, "bow");
// 鈍器使い: 斬れ味が黄色以下のときだけ
near(calcHit({ ...W, sharp: "yellow" }, { "鈍器使い": 1 }, head).attack, 210, "dull on");
near(calcHit(W, { "鈍器使い": 1 }, head).attack, 200, "dull off");
// モーション値
near(calcHit(W, {}, head, { mv: 50 }).normal, 200 * 0.5 * 0.65 * 1.32, "mv");
assert.equal(skillKind("挑戦者"), "cond");
assert.equal(skillKind("血氣覚醒"), "cond");
assert.equal(skillKind("粉塵纏"), "unsupported"); // 火力に関係するが計算しない（表示する）
assert.equal(skillKind("速射強化"), "unsupported");
assert.equal(skillKind("ガード性能"), "other");      // 火力に関係しない（初期は隠す）
assert.equal(skillKind("伏魔響命"), "cond");
console.log("calc ok");

// ---- 攻略サイトの値を使うスキル・属性弾 ----
{
  const { calcHit } = await import("../js/calc.js");
  const near2 = (a, b, m) => { if (Math.abs(a - b) > 1e-6) throw new Error(`${m}: ${a} != ${b}`); };
  const W = { type: "太刀", attack: 200, affinity: 0, element: "thunder", elementValue: 30, sharp: "white" };
  const P = { cut: 65, blunt: 70, shot: 40, fire: 15, water: 0, thunder: 25, ice: 10, dragon: 10 };
  // 業鎧【修羅】Lv3: 朱=攻撃+35、蒼=属性×1.2
  near2(calcHit(W, { "業鎧【修羅】": 3 }, P, { book: "red" }).attack, 235, "gougai red");
  near2(calcHit(W, { "業鎧【修羅】": 3 }, P, { book: "blue" }).elementValue, 36, "gougai blue");
  // 伏魔響命Lv3: 蒼 キュリア3匹=攻撃+35、朱 キュリア2匹=属性+15、Lv1の朱は計算しない
  near2(calcHit(W, { "伏魔響命": 3 }, P, { book: "blue", stacks: { "伏魔響命": 3 } }).attack, 235, "fukuma blue");
  near2(calcHit(W, { "伏魔響命": 3 }, P, { book: "red", stacks: { "伏魔響命": 2 } }).elementValue, 45, "fukuma red");
  near2(calcHit(W, { "伏魔響命": 1 }, P, { book: "red", stacks: { "伏魔響命": 3 } }).elementValue, 42, "fukuma red lv1 (+12)");
  // 奮闘Lv3: 60%以上=会心+20・属性×1.2
  let r = calcHit(W, { "奮闘": 3 }, P, { stacks: { "奮闘": 2 } });
  near2(r.affinity, 20, "funtou aff"); near2(r.elementValue, 36, "funtou elem");
  // 連撃Lv3 5回以上: 太刀 攻撃+15/属性+15、双剣 攻撃+15/属性+12
  near2(calcHit(W, { "連撃": 3 }, P, { stacks: { "連撃": 2 } }).attack, 215, "rengeki tachi");
  near2(calcHit({ ...W, type: "双剣" }, { "連撃": 3 }, P, { stacks: { "連撃": 2 } }).elementValue, 42, "rengeki db");
  // 冰気錬成Lv3: ×1.3
  near2(calcHit(W, { "冰気錬成": 3 }, P).attack, 260, "hyouki");
  // 狂竜症【蝕】Lv3: 感染中=攻撃+20・属性+10、克服後=会心+25
  near2(calcHit(W, { "狂竜症【蝕】": 3 }, P, { stacks: { "狂竜症【蝕】": 1 } }).attack, 220, "kyouryu infect");
  near2(calcHit(W, { "狂竜症【蝕】": 3 }, P, { stacks: { "狂竜症【蝕】": 2 } }).affinity, 25, "kyouryu overcome");
  // ボウガン属性弾: 属性 = 40 × 攻撃力/100 × 属性肉質。武器の属性は使わない
  const LB = { type: "ライトボウガン", attack: 300, affinity: 0, element: "", elementValue: 0, ammo: "elem", ammoElement: "fire" };
  r = calcHit(LB, {}, P, { mv: 16 });
  near2(r.parts.normal.raw, 300 * 0.16 * 0.4, "ammo raw");
  near2(r.parts.normal.ele, 40 * 3 * 0.15, "ammo elem");
  near2(calcHit(LB, { "火属性攻撃強化": 5 }, P, { mv: 16 }).parts.normal.ele, (40 * 1.2 + 4) * 3 * 0.15, "ammo elem boost");
  near2(calcHit({ ...LB, ammo: "" }, {}, P, { mv: 100 }).parts.normal.ele, 0, "normal ammo no elem");
  console.log("calc extra ok");
}
{
  const { calcHit } = await import("../js/calc.js");
  const near3 = (a, b, m) => { if (Math.abs(a - b) > 1e-6) throw new Error(`${m}: ${a} != ${b}`); };
  const W = { type: "太刀", attack: 200, affinity: 0, element: "thunder", elementValue: 30, sharp: "white" };
  const P = { cut: 65, blunt: 70, shot: 40, fire: 15, water: 0, thunder: 25, ice: 10, dragon: 10 };
  // 伏魔響命 朱 Lv1 キュリア3匹 = 属性+12
  near3(calcHit(W, { "伏魔響命": 1 }, P, { book: "red", stacks: { "伏魔響命": 3 } }).elementValue, 42, "fukuma red lv1");
  // 血氣覚醒 Lv3 2段階目（剣士）= 攻撃+40・属性+30、ボウガンは攻撃のみ
  let r = calcHit(W, { "血氣覚醒": 3 }, P, { stacks: { "血氣覚醒": 2 } });
  near3(r.attack, 240, "kekki atk"); near3(r.elementValue, 60, "kekki elem");
  near3(calcHit({ type: "ヘビィボウガン", attack: 300, affinity: 0, element: "", elementValue: 0 }, { "血氣覚醒": 2 }, P, { stacks: { "血氣覚醒": 1 } }).attack, 304, "kekki bowgun");
  // チャージマスター Lv3 太刀 = 属性ダメージ×1.3、ハンマー（表にない）は計算しない
  near3(calcHit(W, { "チャージマスター": 3 }, P).parts.normal.ele, 30 * 0.25 * 1.15 * 1.3, "charge tachi");
  assert.ok(!calcHit({ ...W, type: "ハンマー" }, { "チャージマスター": 3 }, P).active.includes("チャージマスター"));
  // 龍気変換 Lv3（剣士）: 耐性 [3,2,-1,0,48] + 各10 → [13,12,9,10,50]=94 × 0.25 = +23.5
  near3(calcHit(W, { "龍気変換": 3 }, P, { book: "red", res: [3, 2, -1, 0, 48] }).elementValue, 30 + 23.5, "ryuki melee");
  near3(calcHit(W, { "龍気変換": 3 }, P, { book: "blue", res: [3, 2, -1, 0, 48] }).elementValue, 30, "ryuki blue");
  console.log("calc gamewith ok");
}

// 数値つきの説明（SKILL_DESC）が効果表と食い違っていないか（太刀で確認。龍気変換は耐性で変わるので除く）
{
  const srcSkills = Object.keys(SKILL_EFFECTS).filter((n) => SKILL_EFFECTS[n].src);
  for (const n of srcSkills) assert.equal((SKILL_DESC[n] || []).length, 3, "desc " + n);
  const fmt = { atk: (v) => "＋" + v, elem: (v) => "＋" + v, aff: (v) => "＋" + v + "%", atkMul: (v) => "×" + v, rawDmg: (v) => "×" + v, elemMul: (v) => "×" + v, elemDmg: (v) => "×" + v };
  for (const n of srcSkills.filter((x) => x !== "龍気変換")) {
    const e = SKILL_EFFECTS[n];
    for (let lv = 1; lv <= 3; lv++) {
      for (const book of e.book ? ["red", "blue"] : ["red"]) {
        for (const [st] of e.stackOpts || [[1]]) {
          const f = e.fx ? e.fx(lv, st, { weaponType: "太刀", book }) : e.lv[lv - 1];
          for (const [k, v] of Object.entries(f || {})) {
            assert.ok(SKILL_DESC[n][lv - 1].includes(fmt[k](v)), `${n} Lv${lv} ${book} ${st}: ${k}=${v} が説明にない`);
          }
        }
      }
    }
  }
  console.log("calc desc ok");
}

// 攻めの守勢・抜刀術・心眼
{
  const P2 = { cut: 30, blunt: 30, shot: 30, fire: 0, water: 0, thunder: 0, ice: 0, dragon: 0 };
  const P3 = { cut: 60, blunt: 60, shot: 60, fire: 0, water: 0, thunder: 0, ice: 0, dragon: 0 };
  near(calcHit(W, { "攻めの守勢": 3 }, P3).attack, 200 * 1.15, "offensive guard");
  near(calcHit(W, { "抜刀術【技】": 3 }, P3).affinity, 40, "critical draw");
  near(calcHit(W, { "抜刀術【力】": 2 }, P3).attack, 205, "punishing draw");
  const base = calcHit(W, {}, P2).normal;
  near(calcHit(W, { "心眼": 3 }, P2).normal, base * 1.3, "mind's eye hard");
  near(calcHit(W, { "心眼": 3 }, P3).normal, calcHit(W, {}, P3).normal, "mind's eye not on soft");
  near(calcHit({ ...W, type: "弓" }, { "心眼": 3 }, P2).normal, calcHit({ ...W, type: "弓" }, {}, P2).normal, "mind's eye not for gunner");
  console.log("calc guard/draw/mind ok");
}

// 通常弾・連射矢強化: ボウガンの通常弾・弓の連射矢だけ物理×1.05/1.1/1.2
{
  const P3 = { cut: 60, blunt: 60, shot: 60, fire: 0, water: 0, thunder: 0, ice: 0, dragon: 0 };
  const HB = { type: "ヘビィボウガン", attack: 300, affinity: 0, element: "", elementValue: 0 };
  const BOW = { type: "弓", attack: 300, affinity: 0, element: "fire", elementValue: 20 };
  const sk = { "通常弾・連射矢強化": 3 };
  const r = (w) => calcHit(w, {}, P3);
  const s3 = (w) => calcHit(w, sk, P3);
  near(s3(HB).normal, r(HB).normal * 1.2, "normal ammo");
  near(s3({ ...HB, ammo: "phys" }).normal, r({ ...HB, ammo: "phys" }).normal, "pierce ammo");
  near(s3({ ...HB, ammo: "elem", ammoElement: "fire" }).normal, r({ ...HB, ammo: "elem", ammoElement: "fire" }).normal, "elem ammo");
  const a = s3(BOW), b = r(BOW);
  near(a.normal - b.normal, 300 * 60 / 100 * 0.2, "rapid arrow: raw only ×1.2"); // 属性は変わらない
  assert.ok(a.active.includes("通常弾・連射矢強化"), "rapid arrow active");
  assert.ok(!s3({ ...BOW, arrow: "other" }).active.includes("通常弾・連射矢強化"), "pierce arrow inactive");
  assert.ok(!s3(W).active.includes("通常弾・連射矢強化"), "melee inactive");
  console.log("calc normal shots ok");
}

// 会心率: 100%を超えても合計（affinityRaw）と内訳を返す。計算は100%まで
{
  const Wn = { ...W, affinity: 20 };
  const r = calcHit(Wn, { "見切り": 7, "弱点特効": 3, "挑戦者": 5 }, head);
  assert.equal(r.affinityRaw, 20 + 40 + 50 + 15);
  assert.equal(r.affinity, 100);
  assert.deepEqual(r.affParts.map((p) => [p.name, p.v]), [["", 20], ["見切り", 40], ["弱点特効", 50], ["挑戦者", 15]]);
  console.log("calc affinity parts ok");
}

// 伸ばすと効く数値
{
  const P = { cut: 60, blunt: 60, shot: 50, fire: 20, water: 0, thunder: 0, ice: 0, dragon: 0 };
  const Wf = { type: "太刀", attack: 200, affinity: 0, element: "fire", elementValue: 30, sharp: "white" };
  const g = statGains(Wf, {}, P, { mv: 100 });
  // 攻撃力+10 → 物理だけ 210/200 倍
  const b = calcHit(Wf, {}, P, { mv: 100 });
  near(g.list[0].pct, (b.parts.expected.raw * 0.05) / b.expected * 100, "stat attack");
  assert.equal(g.list.length, 3);
  // 属性なし武器は属性値の行なし
  assert.equal(statGains(W, {}, P).list.length, 2);
  // スキル: 攻撃Lv4→5、最大Lvのスキルは出ない、オフで持っているスキルは「オンにしたら」
  const sg = skillGains(Wf, { "攻撃": 4, "見切り": 7 }, P, { mv: 100 }, { "挑戦者": 5 }, { "攻撃": 7, "見切り": 7, "挑戦者": 5 });
  const atk = sg.find((x) => x.name === "攻撃");
  assert.deepEqual([atk.from, atk.to], [4, 5]);
  assert.ok(!sg.some((x) => x.name === "見切り"), "max level excluded");
  const ch = sg.find((x) => x.name === "挑戦者");
  assert.ok(ch.turnOn && ch.to === 5, "held skill turned on");
  assert.ok(!sg.some((x) => x.name === "水属性攻撃強化"), "other element excluded");
  for (let i = 1; i < sg.length; i++) assert.ok(sg[i - 1].pct >= sg[i].pct, "sorted");
  console.log("calc gains ok");
}

// 型
{
  const P = { cut: 60, blunt: 60, shot: 50, fire: 20, water: 0, thunder: 0, ice: 0, dragon: 0 };
  const Wc = { type: "チャージアックス", attack: 200, affinity: 0, element: "fire", elementValue: 30, sharp: "white" };
  const [std, axeImp, , saedImp, saedEle] = stylesFor("チャージアックス");
  assert.equal(stylesFor("太刀").length, 1);
  // スキルなしは1
  for (const st of [std, axeImp, saedImp, saedEle]) near(styleValue(Wc, {}, P, { mv: 100 }, st), 1, "no skill = 1 " + st.id);
  // 標準は期待値の比と同じ
  const e0 = calcHit(Wc, {}, P, { mv: 100 }).expected, e1 = calcHit(Wc, { "攻撃": 4 }, P, { mv: 100 }).expected;
  near(styleValue(Wc, { "攻撃": 4 }, P, { mv: 100 }, STD_STYLE), e1 / e0, "std = expected ratio");
  // 砲術Lv3: 超高出力榴弾はビン爆発(75%)だけ1.3倍
  near(styleValue(Wc, { "砲術": 3 }, P, {}, saedImp), 0.25 + 0.75 * 1.3, "hojutsu");
  near(styleValue(Wc, { "砲術": 3 }, P, {}, saedEle), 1, "hojutsu no effect on elem phial");
  // 会心は超高出力（強属性）では叩きつけ分しか伸びない
  const gE = statGains(Wc, {}, P, {}, saedEle).list, gS = statGains(Wc, {}, P, {}, std).list;
  const pick = (l, k) => l.find((x) => x.key === k).pct;
  assert.ok(pick(gE, "affinity") < pick(gS, "affinity"), "saed elem: affinity weaker");
  assert.ok(pick(gE, "element") > pick(gS, "element"), "saed elem: element stronger");
  assert.ok(skillGains(Wc, {}, P, {}, {}, { "砲術": 3 }, saedImp).some((x) => x.name === "砲術"), "boost skill listed");
  // 標準に伸びない分50%: 伸びが半分
  const half = { ...STD_STYLE, comps: [{ ...STD_STYLE.comps[0], share: 50 }, { ...STD_STYLE.comps[1], share: 50 }] };
  near(pick(statGains(Wc, {}, P, { mv: 100 }, half).list, "attack"), pick(statGains(Wc, {}, P, { mv: 100 }).list, "attack") / 2, "fixed half");
  console.log("calc styles ok");
}
