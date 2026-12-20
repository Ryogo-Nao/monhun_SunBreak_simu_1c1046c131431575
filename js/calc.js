// 火力計算エンジン（サンブレイク）。UI非依存。
//
// 1ヒットあたりのダメージ = 物理 + 属性
//   物理 = 攻撃力 × モーション値/100 × 肉質/100 × 斬れ味補正(物理) × 会心補正 × 威力補正
//   属性 = 属性値 × 属性肉質/100 × 斬れ味補正(属性) × 属性会心補正 × 属性ダメージ補正 × 威力補正
//   攻撃力 = 武器攻撃力 × Π(倍率) + Σ(加算)  （ゲーム内表記「攻撃力を1.05倍し、＋7」の順）
//   会心: 会心率 p（-100〜100%）。p>0 は会心時 ×会心倍率（基本1.25・超会心で強化）、p<0 は ×0.75
//   期待値 = 会心しない時 ×(1-|p|) + 会心時 ×|p|
// スキルの効果量はゲーム内のスキル詳細に書かれた数値を使う。数値が書かれていないスキルは計算しない。

export const SHARP = ["red", "orange", "yellow", "green", "blue", "white", "purple"];
export const SHARP_LABEL = { red: "赤", orange: "橙", yellow: "黄", green: "緑", blue: "青", white: "白", purple: "紫" };
const SHARP_RAW = { red: 0.5, orange: 0.75, yellow: 1.0, green: 1.05, blue: 1.2, white: 1.32, purple: 1.39 };
const SHARP_ELE = { red: 0.25, orange: 0.5, yellow: 0.75, green: 1.0, blue: 1.0625, white: 1.15, purple: 1.25 };
export const ELEMENTS = ["fire", "water", "thunder", "ice", "dragon"];
export const ELEMENT_LABEL = { fire: "火", water: "水", thunder: "雷", ice: "氷", dragon: "龍", poison: "毒", paralysis: "麻痺", sleep: "睡眠", blast: "爆破" };
export const HIT_LABEL = { cut: "斬", blunt: "打", shot: "弾" };
export const WEAK_RAW = 45;   // 弱点特効の発動条件（物理肉質）
export const WEAK_ELE = 20;   // 弱点特効【属性】の発動条件（属性肉質）
const BASE_CRIT = 1.25, NEG_CRIT = 0.75;
export const AMMO_ELEM = 40;   // 属性弾（単発）の属性値
export const AMMO_ELEM_MV = 16; // 属性弾（単発）の物理モーション値

// 武器種 → 肉質の種類
export const WEAPON_HIT = {
  "大剣": "cut", "太刀": "cut", "片手剣": "cut", "双剣": "cut", "ハンマー": "blunt", "狩猟笛": "blunt", "ランス": "cut",
  "ガンランス": "cut", "スラッシュアックス": "cut", "チャージアックス": "cut", "操虫棍": "cut",
  "ライトボウガン": "shot", "ヘビィボウガン": "shot", "弓": "shot",
};
export const isRanged = (type) => WEAPON_HIT[type] === "shot";

// ---- スキル効果表（サンブレイク）。cond: 条件付き（初期オフ）、auto: 計算で自動判定 ----
// atk: 攻撃力加算 / atkMul: 攻撃力倍率 / aff: 会心率 / crit: 会心倍率 / elem: 属性値加算 / elemMul: 属性値倍率
// elemCrit: 属性会心倍率 / elemDmg: 属性ダメージ倍率 / dmg: 威力（物理・属性とも）倍率 / rawDmg: 物理ダメージ倍率
const L = (arr, f) => arr.map(f);
const ELEM_BOOST = [{ elem: 2 }, { elem: 3 }, { elemMul: 1.05, elem: 4 }, { elemMul: 1.1, elem: 4 }, { elemMul: 1.2, elem: 4 }];
export const SKILL_EFFECTS = {
  "攻撃": { lv: [{ atk: 3 }, { atk: 6 }, { atk: 9 }, { atkMul: 1.05, atk: 7 }, { atkMul: 1.06, atk: 8 }, { atkMul: 1.08, atk: 9 }, { atkMul: 1.1, atk: 10 }] },
  "見切り": { lv: L([5, 10, 15, 20, 25, 30, 40], (v) => ({ aff: v })) },
  "超会心": { lv: L([1.3, 1.35, 1.4], (v) => ({ crit: v })) },
  "弱点特効": { auto: "weak", lv: L([15, 30, 50], (v) => ({ aff: v })) },
  "弱点特効【属性】": { auto: "weakEle", lv: L([1.1, 1.125, 1.15], (v) => ({ elemDmg: v })) },
  "会心撃【属性】": { lv: L([1.05, 1.1, 1.15], (v) => ({ elemCrit: v })) },
  "火属性攻撃強化": { element: "fire", lv: ELEM_BOOST },
  "水属性攻撃強化": { element: "water", lv: ELEM_BOOST },
  "雷属性攻撃強化": { element: "thunder", lv: ELEM_BOOST },
  "氷属性攻撃強化": { element: "ice", lv: ELEM_BOOST },
  "龍属性攻撃強化": { element: "dragon", lv: ELEM_BOOST },
  "鈍器使い": { auto: "dull", lv: [{ atkMul: 1.05 }, { atkMul: 1.1 }, { atkMul: 1.1 }] },
  "挑戦者": { cond: "モンスターが怒り中", lv: [4, 8, 12, 16, 20].map((a, i) => ({ atk: a, aff: [3, 5, 7, 10, 15][i] })) },
  "攻勢": { cond: "毒・麻痺・属性やられの相手", lv: [{ atk: 10 }, { atk: 10, aff: 10 }, { atk: 15, aff: 20 }] },
  "フルチャージ": { cond: "体力が最大", lv: L([5, 10, 20], (v) => ({ atk: v })) },
  "逆恨み": { cond: "赤ゲージがある", lv: L([5, 10, 15, 20, 25], (v) => ({ atk: v })) },
  "死中に活": { cond: "状態異常中", lv: L([5, 10, 20], (v) => ({ atk: v })) },
  "逆襲": { cond: "ふきとばされた後", lv: L([10, 15, 25], (v) => ({ atk: v })) },
  "巧撃": { cond: "回避が決まった後", lv: L([10, 15, 30], (v) => ({ atk: v })) },
  "火事場力": { cond: "体力35%以下", lv: L([1, 1.05, 1.05, 1.1, 1.3], (v) => ({ atkMul: v })) },
  "不屈": { cond: "力尽きた回数", stackOpts: [[2, "2回"], [1, "1回"]], fx: (lv, n) => ({ atkMul: Math.pow(1.1, n) }) },
  "力の解放": { cond: "発動中", lv: L([10, 20, 30, 40, 50], (v) => ({ aff: v })) },
  "渾身": { cond: "スタミナ満タンを維持", lv: L([10, 20, 30], (v) => ({ aff: v })) },
  "連撃": { cond: "連続ヒット", stackOpts: [[2, "5回以上"], [1, "初期段階"]], src: "5回以上は攻略サイト",
    fx: (lv, st, ctx) => {
      if (st < 2) return { atk: 5, elem: 5 };
      const t = ctx.weaponType;
      const tbl = t === "双剣" ? [[10, 6], [12, 8], [15, 12]] : t === "弓" ? [[8, 6], [9, 8], [10, 10]]
        : (t === "ライトボウガン" || t === "ヘビィボウガン") ? [[8, 6], [9, 7], [10, 8]] : [[10, 8], [12, 10], [15, 15]];
      const [a, e] = tbl[lv - 1];
      return { atk: a, elem: e };
    } },
  "闇討ち": { cond: "背後から攻撃", lv: L([1.05, 1.1, 1.2], (v) => ({ dmg: v })) },
  "蓄積時攻撃強化": { cond: "状態異常が蓄積した攻撃", lv: L([1.1, 1.15, 1.2], (v) => ({ dmg: v })) },
  "災禍転福": { cond: "状態異常を解除した後", lv: [{ atk: 12, elem: 2 }, { atk: 15, elem: 3 }, { atk: 18, elem: 4 }] },
  "攻めの守勢": { cond: "ジャストガードの後", lv: L([1.05, 1.1, 1.15], (v) => ({ atkMul: v })) },
  "抜刀術【技】": { cond: "武器出し攻撃の後", lv: L([10, 20, 40], (v) => ({ aff: v })) },
  "抜刀術【力】": { cond: "武器出し攻撃", lv: L([3, 5, 7], (v) => ({ atk: v })) },
  "心眼": { auto: "hard", lv: L([1.1, 1.15, 1.3], (v) => ({ rawDmg: v })) }, // 肉質45未満の部位への物理ダメージ（剣士）
  "通常弾・連射矢強化": { auto: "normalShot", src: "攻略サイト", lv: L([1.05, 1.1, 1.2], (v) => ({ rawDmg: v })) }, // 通常弾・連射矢の物理ダメージ
  "龍気活性": { cond: "体力が一定以下", lv: L([1, 1, 1, 1.05, 1.1], (v) => ({ atkMul: v })) },
  // ---- 以下はゲーム内に数値がなく、攻略サイトの検証値を使うスキル（src: 出典の目安） ----
  // stackOpts: 状態の選択肢（[値, 表示]）。fx(Lv, 状態, ctx) で効果を返す
  "業鎧【修羅】": { cond: "疾替えの書で効果が変わる", src: "攻略サイト", book: true,
    fx: (lv, st, ctx) => (ctx.book === "blue" ? { elemMul: [1.05, 1.1, 1.2][lv - 1] } : { atk: [15, 25, 35][lv - 1] }) },
  "伏魔響命": { cond: "キュリアの数", src: "攻略サイト", book: true, stackOpts: [[3, "キュリア3匹"], [2, "キュリア2匹"], [1, "キュリア1匹"]],
    fx: (lv, n, ctx) => (ctx.book === "blue" ? { atk: [15, 20, 25][lv - 1] + (n - 1) * 5 } : { elem: [[5, 8, 12], [7, 12, 15], [10, 15, 20]][lv - 1][n - 1] }) },
  // 血氣覚醒: 攻撃で回復した体力量に応じた段階（GameWith の武器種別の表）。ボウガンの属性は数値不明のため攻撃力のみ
  "血氣覚醒": { cond: "回復量の段階", src: "攻略サイト", stackOpts: [[2, "2段階目（累計約150回復）"], [1, "1段階目（約50回復）"]],
    fx: (lv, st, ctx) => {
      const t = ctx.weaponType, i = lv - 1;
      if (t === "ライトボウガン" || t === "ヘビィボウガン") return { atk: st >= 2 ? [8, 15, 25][i] : [4, 4, 10][i] };
      if (t === "弓") return st >= 2 ? { atk: [8, 15, 25][i], elem: [8, 10, 15][i] } : { atk: [4, 4, 10][i], elem: [4, 4, 8][i] };
      return st >= 2 ? { atk: [10, 20, 40][i], elem: [10, 20, 30][i] } : { atk: [5, 5, 15][i], elem: [5, 5, 15][i] };
    } },
  // チャージマスター: 溜め攻撃の属性ダメージ倍率（GameWith の武器別の概算。範囲で示された値は中間を採用）。表にない武器種は計算しない
  "チャージマスター": { cond: "溜め攻撃", src: "攻略サイト（概算）",
    fx: (lv, st, ctx) => {
      const tbl = { "片手剣": [1.5, 1.8, 2.0], "ランス": [1.35, 1.6, 1.9], "ガンランス": [1.3, 1.5, 1.8], "大剣": [1.1, 1.3, 1.5], "太刀": [1.1, 1.2, 1.3], "弓": [1.05, 1.1, 1.15] }[ctx.weaponType];
      return tbl ? { elemDmg: tbl[lv - 1] } : null;
    } },
  // 龍気変換: 疾替えの書【朱】で、全属性耐性の合計 × 変換率 を属性値に加算（各耐性は最大50。スキル自身の耐性+3/+5/+10を含む）
  "龍気変換": { cond: "疾替えの書【朱】", src: "攻略サイト", book: true, needsRes: true,
    fx: (lv, st, ctx) => {
      if (ctx.book !== "red") return null;
      const gunner = ["弓", "ライトボウガン", "ヘビィボウガン"].includes(ctx.weaponType);
      const rate = gunner ? [0.04, 0.04, 0.08][lv - 1] : [0.15, 0.15, 0.25][lv - 1];
      const bonus = [3, 5, 10][lv - 1];
      const sum = (ctx.res || [0, 0, 0, 0, 0]).reduce((a, r) => a + Math.max(0, Math.min(50, (r || 0) + bonus)), 0);
      return { elem: sum * rate };
    } },
  "奮闘": { cond: "赤ゲージの長さ", src: "攻略サイト", stackOpts: [[2, "赤ゲージ60%以上"], [1, "赤ゲージ60%未満"]],
    fx: (lv, st) => (st >= 2 ? { aff: [10, 15, 20][lv - 1], elemMul: [1.1, 1.15, 1.2][lv - 1] } : { aff: [5, 10, 10][lv - 1], elemMul: [1.05, 1.1, 1.15][lv - 1] }) },
  "冰気錬成": { cond: "冰気ゲージ満タン", src: "攻略サイト", lv: L([1.05, 1.2, 1.3], (v) => ({ atkMul: v })) },
  "狂竜症【蝕】": { cond: "感染中／克服後", src: "攻略サイト", stackOpts: [[1, "感染中"], [2, "克服後"]],
    fx: (lv, st) => (st >= 2 ? { aff: [20, 25, 25][lv - 1] } : { atk: [10, 15, 20][lv - 1], elem: [5, 7, 10][lv - 1] }) },
  "鋼殻の恩恵": { elements: ["water", "ice"], lv: L([1.05, 1.1, 1.1, 1.1], (v) => ({ elemMul: v })) },
  "炎鱗の恩恵": { elements: ["fire"], lv: L([1.05, 1.1, 1.1, 1.1], (v) => ({ elemMul: v })) },
  "風雷合一": { elements: ["thunder", "dragon"], lv: L([1.05, 1.1, 1.15, 1.15, 1.15], (v) => ({ elemMul: v })) },
};
// 効果量がゲーム内に数値で書かれていない火力スキル（計算しない）
// ゲーム内の説明に数値がないスキルの、Lvごとの数値つき説明（上の効果表と同じ値。スキル詳細の画面で使う）
// 自動で判定するスキルが発動しないときの理由
export const AUTO_OFF = { weak: "この部位では発動しない", weakEle: "この部位では発動しない", hard: "この部位では発動しない", dull: "斬れ味が低いときだけ", normalShot: "通常弾・連射矢のときだけ" };

export const SKILL_DESC = {
  "通常弾・連射矢強化": [
    "通常弾・連射矢の物理ダメージ×1.05",
    "通常弾・連射矢の物理ダメージ×1.1",
    "通常弾・連射矢の物理ダメージ×1.2",
  ],
  "業鎧【修羅】": [
    "【朱】攻撃力＋15（防御力が減少）\n【蒼】属性値×1.05（耐性値が減少）",
    "【朱】攻撃力＋25（防御力がさらに減少）\n【蒼】属性値×1.1（耐性値がさらに減少）",
    "【朱】攻撃力＋35（防御力が大きく減少）\n【蒼】属性値×1.2（耐性値が大きく減少）",
  ],
  "伏魔響命": [
    "キュリア1／2／3匹のとき\n【朱】属性値＋5／＋8／＋12\n【蒼】攻撃力＋15／＋20／＋25\n（体力が減り続け、疾替えで回復）",
    "キュリア1／2／3匹のとき\n【朱】属性値＋7／＋12／＋15\n【蒼】攻撃力＋20／＋25／＋30",
    "キュリア1／2／3匹のとき\n【朱】属性値＋10／＋15／＋20\n【蒼】攻撃力＋25／＋30／＋35",
  ],
  "奮闘": [
    "赤ゲージ60%未満: 会心率＋5%・属性値×1.05\n赤ゲージ60%以上: 会心率＋10%・属性値×1.1",
    "赤ゲージ60%未満: 会心率＋10%・属性値×1.1\n赤ゲージ60%以上: 会心率＋15%・属性値×1.15",
    "赤ゲージ60%未満: 会心率＋10%・属性値×1.15\n赤ゲージ60%以上: 会心率＋20%・属性値×1.2\n（最大まで上昇するとスタミナ消費無効）",
  ],
  "冰気錬成": [
    "冰気ゲージ満タンで攻撃力×1.05",
    "冰気ゲージ満タンで攻撃力×1.2（ゲージが長くなる）",
    "冰気ゲージ満タンで攻撃力×1.3（ゲージがさらに長くなる）",
  ],
  "狂竜症【蝕】": [
    "感染中: 攻撃力＋10・属性値＋5\n克服後: 会心率＋20%（赤ゲージ全回復）",
    "感染中: 攻撃力＋15・属性値＋7\n克服後: 会心率＋25%",
    "感染中: 攻撃力＋20・属性値＋10\n克服後: 会心率＋25%（効果時間が延びる）",
  ],
  "連撃": [
    "初期段階: 攻撃力＋5・属性値＋5\n5回以上: 攻撃力＋10・属性値＋8\n（双剣 攻＋10・属＋6／弓 攻＋8・属＋6／ボウガン 攻＋8・属＋6）",
    "初期段階: 攻撃力＋5・属性値＋5\n5回以上: 攻撃力＋12・属性値＋10\n（双剣 攻＋12・属＋8／弓 攻＋9・属＋8／ボウガン 攻＋9・属＋7）",
    "初期段階: 攻撃力＋5・属性値＋5\n5回以上: 攻撃力＋15・属性値＋15\n（双剣 攻＋15・属＋12／弓 攻＋10・属＋10／ボウガン 攻＋10・属＋8）",
  ],
  "血氣覚醒": [
    "1段階目（約50回復）／2段階目（累計約150回復）\n近接: 攻撃力＋5／＋10・属性値＋5／＋10\n弓: 攻撃力＋4／＋8・属性値＋4／＋8\nボウガン: 攻撃力＋4／＋8",
    "1段階目／2段階目\n近接: 攻撃力＋5／＋20・属性値＋5／＋20\n弓: 攻撃力＋4／＋15・属性値＋4／＋10\nボウガン: 攻撃力＋4／＋15",
    "1段階目／2段階目\n近接: 攻撃力＋15／＋40・属性値＋15／＋30\n弓: 攻撃力＋10／＋25・属性値＋8／＋15\nボウガン: 攻撃力＋10／＋25",
  ],
  "チャージマスター": [
    "溜め攻撃の属性ダメージ（概算）\n片手剣×1.5・ランス×1.35・ガンランス×1.3\n大剣×1.1・太刀×1.1・弓×1.05\n（状態異常の蓄積値も上昇）",
    "溜め攻撃の属性ダメージ（概算）\n片手剣×1.8・ランス×1.6・ガンランス×1.5\n大剣×1.3・太刀×1.2・弓×1.1",
    "溜め攻撃の属性ダメージ（概算）\n片手剣×2.0・ランス×1.9・ガンランス×1.8\n大剣×1.5・太刀×1.3・弓×1.15",
  ],
  "龍気変換": [
    "全属性耐性値＋3\n【朱】耐性値が0になり、耐性値の合計×15%（弓・ボウガン×4%）を属性値に加算（各耐性は最大50で計算）\n【蒼】攻撃を当て続けると耐性値が上昇",
    "全属性耐性値＋5\n【朱】耐性値の合計×15%（弓・ボウガン×4%）を属性値に加算\n【蒼】耐性値の上昇量が増える",
    "全属性耐性値＋10\n【朱】耐性値の合計×25%（弓・ボウガン×8%）を属性値に加算\n【蒼】耐性値の上昇量が増える",
  ],
};

// 火力に関係するが計算しないスキル（スキル名 → 理由）。火力画面では隠さずに「計算しない」と表示する。
// ここにもスキル効果表にもないスキルは「火力に関係しないスキル」として初期は隠す
export const SKILL_UNSUPPORTED = {
  "速射強化": "速射の弾だけに効く",
  "貫通弾・貫通矢強化": "貫通弾・貫通矢だけに効く",
  "散弾・拡散矢強化": "散弾・拡散矢だけに効く",
  "特殊射撃強化": "特殊弾・竜の一矢だけに効く",
  "砲術": "砲撃・竜撃砲などだけに効く",
  "高速変形": "変形攻撃だけに効く",
  "壁面移動": "Lv3の攻撃力アップの数値が不明",
  "粉塵纏": "爆発のダメージ",
  "鬼火纏": "鬼火爆発のダメージ",
};

export function skillKind(name) {
  const e = SKILL_EFFECTS[name];
  if (e) return e.cond ? "cond" : e.auto ? "auto" : "always";
  return name in SKILL_UNSUPPORTED ? "unsupported" : "other";
}

// 風雷合一 Lv4/5: 他の防具スキルのレベル +1/+2（各スキルの最大Lvまで）
export function effectiveLevels(skills, skillMax = {}) {
  const fu = skills["風雷合一"] || 0;
  const bonus = fu >= 5 ? 2 : fu >= 4 ? 1 : 0;
  const out = {};
  for (const [k, v] of Object.entries(skills)) {
    out[k] = k === "風雷合一" || !bonus ? v : Math.min(v + bonus, skillMax[k] || v + bonus);
  }
  return out;
}

// weapon: { type, attack, affinity, element(種類|""), elementValue, sharp }
// skills: { name: lv }（有効なものだけ。条件スキルのオンオフは呼び出し側で反映）
// opts: { mv, hitType, stacks:{不屈:n}, skillMax }
// part: { cut, blunt, shot, fire, water, thunder, ice, dragon }
export function calcHit(weapon, skills, part, opts = {}) {
  const mv = opts.mv ?? 100;
  const hitType = opts.hitType || WEAPON_HIT[weapon.type] || "cut";
  const ranged = hitType === "shot" && isRanged(weapon.type);
  // ボウガンの属性弾: 物理は弾のモーション値、属性は 弾の属性値(40) × 攻撃力/100（攻略サイトの検証による）
  const bowgun = weapon.type === "ライトボウガン" || weapon.type === "ヘビィボウガン";
  const elemAmmo = bowgun && weapon.ammo === "elem" && ELEMENTS.includes(weapon.ammoElement);
  const sharp = ranged ? null : weapon.sharp || "white";
  const lv = effectiveLevels(skills, opts.skillMax);
  const hz = part ? part[hitType] ?? 0 : 100;
  const ele = elemAmmo ? weapon.ammoElement : bowgun ? null : ELEMENTS.includes(weapon.element) ? weapon.element : null;
  const ehz = part && ele ? part[ele] ?? 0 : 0;
  // 通常弾（ボウガン: 弾が「通常弾」）・連射矢（弓: 矢が「連射矢」）
  const normalShot = (bowgun && !weapon.ammo) || (weapon.type === "弓" && !weapon.arrow);
  const ctx = { normalShot, weak: hz >= WEAK_RAW, hard: !ranged && !!part && hz < WEAK_RAW, weakEle: !!ele && ehz >= WEAK_ELE, dull: !!sharp && SHARP.indexOf(sharp) <= SHARP.indexOf("yellow"),
    weaponType: weapon.type, book: opts.book === "blue" ? "blue" : "red", res: opts.res };

  let atkMul = 1, atkAdd = 0, aff = weapon.affinity || 0, crit = BASE_CRIT;
  const affParts = [{ name: "", v: weapon.affinity || 0 }]; // 会心率の内訳（name 空 = 武器）
  let elemMul = 1, elemAdd = 0, elemCrit = 1, elemDmg = 1, dmg = 1, rawDmg = 1;
  const active = []; // 実際に効果が乗ったスキル
  for (const [name, level] of Object.entries(lv)) {
    const e = SKILL_EFFECTS[name];
    if (!e || !level) continue;
    if (e.auto === "weak" && !ctx.weak) continue;
    if (e.auto === "weakEle" && !ctx.weakEle) continue;
    if (e.auto === "hard" && !ctx.hard) continue;
    if (e.auto === "normalShot" && !ctx.normalShot) continue;
    if (e.auto === "dull") {
      if (!sharp) continue;
      const limit = level >= 3 ? "green" : "yellow";
      if (SHARP.indexOf(sharp) > SHARP.indexOf(limit)) continue;
    }
    if (e.element && e.element !== ele) continue;
    if (e.elements && !e.elements.includes(ele)) continue;
    let f;
    if (e.fx) {
      const st = (opts.stacks || {})[name] ?? (e.stackOpts ? e.stackOpts[0][0] : 1);
      f = e.fx(Math.min(level, 3), st, ctx);
    } else f = e.lv[Math.min(level, e.lv.length) - 1];
    if (!f) continue;
    if (f.atk) atkAdd += f.atk;
    if (f.atkMul) atkMul *= f.atkMul;
    if (f.aff) { aff += f.aff; affParts.push({ name, lv: level, v: f.aff }); }
    if (f.crit) crit = Math.max(crit, f.crit);
    if (f.elem && ele) elemAdd += f.elem;
    if (f.elemMul && ele) elemMul *= f.elemMul;
    if (f.elemCrit && ele) elemCrit = Math.max(elemCrit, f.elemCrit);
    if (f.elemDmg && ele) elemDmg *= f.elemDmg;
    if (f.dmg) dmg *= f.dmg;
    if (f.rawDmg) rawDmg *= f.rawDmg;
    active.push(name);
  }
  const attack = (weapon.attack || 0) * atkMul + atkAdd;
  const baseElem = elemAmmo ? AMMO_ELEM : weapon.elementValue || 0;
  const elementValue = ele ? baseElem * elemMul + elemAdd : 0;
  const affinity = Math.max(-100, Math.min(100, aff));
  const p = Math.abs(affinity) / 100;
  const cm = affinity >= 0 ? crit : NEG_CRIT;            // 会心（またはマイナス会心）時の物理倍率
  const ecm = affinity >= 0 ? elemCrit : 1;               // 属性会心は正の会心時のみ
  const rawBase = attack * mv / 100 * hz / 100 * (sharp ? SHARP_RAW[sharp] : 1) * dmg * rawDmg;
  const ammoScale = elemAmmo ? attack / 100 : 1; // 属性弾の属性は攻撃力に比例
  const eleBase = ele ? elementValue * ammoScale * ehz / 100 * (sharp ? SHARP_ELE[sharp] : 1) * elemDmg * dmg : 0;
  const normal = { raw: rawBase, ele: eleBase };
  const critHit = { raw: rawBase * cm, ele: eleBase * ecm };
  const expected = { raw: rawBase * (1 - p) + rawBase * cm * p, ele: eleBase * (1 - p) + eleBase * ecm * p };
  const sum = (o) => o.raw + o.ele;
  return {
    attack, affinity, affinityRaw: aff, affParts, critMul: crit, elementValue, element: ele, hitType, hitzone: hz, eleHitzone: ehz, sharp,
    weak: ctx.weak, weakEle: ctx.weakEle,
    normal: sum(normal), crit: sum(critHit), expected: sum(expected),
    parts: { normal, crit: critHit, expected },
    max: Math.max(sum(normal), sum(critHit)), // 最大ダメージ（会心時。マイナス会心なら非会心）
    active,
  };
}

// ---- 伸ばすと効く数値（段階1） ----
// いまの条件（武器・部位・オンのスキル）での期待値を基準に、数値やスキルを1段上げたら期待値が何%増えるかを出す
const pctUp = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);

// 数値ごと: 武器の攻撃力+10 / 会心率+10% / 属性値+10
export function statGains(weapon, skills, part, opts = {}, style = null) {
  const val = (w, sk) => (style ? styleValue(w, sk, part, opts, style, weapon) : calcHit(w, sk, part, opts).expected);
  const base = calcHit(weapon, skills, part, opts);
  const b = val(weapon, skills);
  const out = [];
  const add = (key, label, w2) => out.push({ key, label, pct: pctUp(val(w2, skills), b) });
  add("attack", "攻撃力 ＋10", { ...weapon, attack: (weapon.attack || 0) + 10 });
  add("affinity", "会心率 ＋10%", { ...weapon, affinity: (weapon.affinity || 0) + 10 });
  if (base.element && !(weapon.ammo === "elem")) add("element", "属性値 ＋10", { ...weapon, elementValue: (weapon.elementValue || 0) + 10 });
  return { base: b, list: out };
}

// スキルごと: いまのLvから1つ上げたら（持っていないスキルはLv1にしたら）
// held: 持っているがオフのスキル {名前: Lv}。これは「条件を満たしてオンにしたら」で計算する
// skillMax: 各スキルの最大Lv
export function skillGains(weapon, skills, part, opts = {}, held = {}, skillMax = {}, style = null) {
  const val = (sk) => (style ? styleValue(weapon, sk, part, opts, style) : calcHit(weapon, sk, part, opts).expected);
  const base = val(skills);
  const out = [];
  const names = [...Object.keys(SKILL_EFFECTS), ...(style ? styleBoostSkills(style) : [])];
  for (const name of new Set(names)) {
    const e = SKILL_EFFECTS[name] || {};
    const max = skillMax[name] || (e.lv ? e.lv.length : 3);
    const cur = skills[name] || 0;
    let from = cur, to = cur + 1, turnOn = false;
    if (!cur && held[name]) { from = 0; to = held[name]; turnOn = true; }
    if (to > max) continue;
    const pct = pctUp(val({ ...skills, [name]: to }), base);
    if (pct > 0.05) out.push({ name, from, to, pct, cond: e.cond || "", turnOn });
  }
  return out.sort((a, b) => b.pct - a.pct);
}

// ---- 型（段階2） ----
// 型 = ダメージの成分の組み合わせ。share は「スキルなし」のときの割合（%）の目安。合計が100でなくても比で扱う。
// 成分の種類（kind）:
//   hit   … 技の攻撃。攻撃力・会心・斬れ味・肉質・属性で伸びる（mv: モーション値。null なら火力画面の技のモーション値）
//   atk   … 攻撃力だけで伸びる（会心・斬れ味・肉質の影響なし。例: 榴弾ビンの爆発）
//   elem  … 属性値だけで伸びる（会心の影響なし。例: 強属性ビンの爆発）
//   fixed … スキルで伸びない
// boost: その成分だけに掛かるスキル {スキル名: [Lv1の倍率, Lv2, ...]}
const HOJUTSU = { "砲術": [1.1, 1.2, 1.3] }; // ゲーム内の説明の値（ビン攻撃・砲撃など爆破系）
export const STD_STYLE = {
  id: "std", name: "標準（技のモーション値で計算）",
  comps: [{ label: "技の攻撃", kind: "hit", share: 100, mv: null }, { label: "スキルで伸びない分", kind: "fixed", share: 0 }],
};
// 武器種ごとの型（数値は目安。火力画面で調整できる）
export const STYLES = {
  "チャージアックス": [
    { id: "cb-axe-impact", name: "斧強化型（榴弾ビン）", note: "斧強化状態の斧攻撃が主体。回転ノコの追加ダメージは攻撃力・砲術で伸びる",
      comps: [{ label: "斧の攻撃", kind: "hit", share: 80, mv: 30 }, { label: "ノコの追加（ビン）", kind: "atk", share: 20, boost: HOJUTSU }] },
    { id: "cb-axe-elem", name: "斧強化型（強属性ビン）", note: "斧強化状態の斧攻撃が主体。回転ノコの追加ダメージは属性値で伸びる",
      comps: [{ label: "斧の攻撃", kind: "hit", share: 80, mv: 30 }, { label: "ノコの追加（ビン）", kind: "elem", share: 20 }] },
    { id: "cb-saed-impact", name: "超高出力型（榴弾ビン）", note: "超高出力属性解放斬りが主体。ビン爆発は攻撃力・砲術で伸び、会心・斬れ味は関係しない",
      comps: [{ label: "斧の叩きつけ", kind: "hit", share: 25, mv: 80 }, { label: "ビン爆発", kind: "atk", share: 75, boost: HOJUTSU }] },
    { id: "cb-saed-elem", name: "超高出力型（強属性ビン）", note: "超高出力属性解放斬りが主体。ビン爆発は属性値で伸び、会心は関係しない",
      comps: [{ label: "斧の叩きつけ", kind: "hit", share: 25, mv: 80 }, { label: "ビン爆発", kind: "elem", share: 75 }] },
  ],
};
export const stylesFor = (type) => [STD_STYLE, ...(STYLES[type] || [])];

// 型の総合値: Σ 割合 × （成分の値 / スキルなしの成分の値）。スキルなしのとき1になる
// ref: 「スキルなし」の基準にする武器（数値を変えた武器を比べるときは、元の武器を渡す）
export function styleValue(weapon, skills, part, opts, style, ref = weapon) {
  const comps = style.comps.filter((c) => c.share > 0);
  const total = comps.reduce((a, c) => a + c.share, 0) || 1;
  let v = 0;
  for (const c of comps) {
    const o = { ...opts, mv: c.mv || opts.mv || 100 };
    const comp = (sk, w = weapon) => {
      if (c.kind === "fixed") return 1;
      const r = calcHit(w, sk, part, o);
      let x = c.kind === "hit" ? r.expected : c.kind === "atk" ? r.attack : r.elementValue;
      for (const [n, muls] of Object.entries(c.boost || {})) if (sk[n]) x *= muls[Math.min(sk[n], muls.length) - 1];
      return x;
    };
    const b0 = comp({}, ref);
    v += c.share / total * (b0 > 0 ? comp(skills) / b0 : 1);
  }
  return v;
}
// 型で使う、成分だけに効くスキル（砲術など）
export const styleBoostSkills = (style) => [...new Set(style.comps.flatMap((c) => Object.keys(c.boost || {})))];
