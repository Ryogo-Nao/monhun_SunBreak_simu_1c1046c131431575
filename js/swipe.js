// 左へスワイプして削除（スマホ向け）
// 使い方: 行の要素に data-swipe、行の中の削除ボタンに data-swipe-del を付ける。
// 行を左へ一定以上スワイプして離すと、data-swipe-del のボタンを押したのと同じ動きになる
// （登録した装備など、削除の前に確認が出るものは、確認でキャンセルすると元に戻る）。
// 削除ボタンを普段は出さない行は、hidden のボタンに data-swipe-del を付けておく。

const START = 10;   // 動き出したと見なす距離(px)
const MAX_PX = 110; // これだけ動かせば削除（行が狭いときは幅の35%）
let st = null;
let suppressUntil = 0; // スワイプ直後に起きるタップ（クリック）を無視する

const threshold = (row) => Math.min(MAX_PX, row.offsetWidth * 0.35);

function reset(row) {
  row.classList.remove("swipe-ready");
  row.classList.add("swipe-anim");
  row.style.setProperty("--sw", "0px");
  setTimeout(() => {
    row.classList.remove("swiping", "swipe-anim");
    row.style.removeProperty("--sw");
  }, 200);
}

document.addEventListener("touchstart", (e) => {
  st = null;
  if (e.touches.length !== 1) return;
  const row = e.target.closest && e.target.closest("[data-swipe]");
  // 文字の入力欄の上では、文字の選択・カーソル移動を優先する
  if (!row || e.target.closest('input[type="text"], input[type="search"], input[type="number"], textarea')) return;
  const t = e.touches[0];
  st = { row, x: t.clientX, y: t.clientY, dx: 0, mode: "" };
}, { passive: true });

document.addEventListener("touchmove", (e) => {
  if (!st) return;
  const t = e.touches[0];
  const dx = t.clientX - st.x, dy = t.clientY - st.y;
  if (!st.mode) {
    if (Math.abs(dx) < START && Math.abs(dy) < START) return;
    // 横（左向き）の動きのときだけスワイプにする。縦なら画面のスクロールに任せる
    st.mode = dx < 0 && Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
    if (st.mode === "h") st.row.classList.add("swiping");
  }
  if (st.mode !== "h") return;
  e.preventDefault();
  st.dx = Math.min(0, dx);
  st.row.style.setProperty("--sw", -st.dx + "px");
  st.row.classList.toggle("swipe-ready", -st.dx >= threshold(st.row));
}, { passive: false });

function end(cancel) {
  if (!st) return;
  const { row, mode, dx } = st;
  st = null;
  if (mode !== "h") return;
  suppressUntil = Date.now() + 400;
  if (cancel || -dx < threshold(row)) { reset(row); return; }
  // 行を左へ送り切ってから削除する
  row.classList.add("swipe-anim");
  row.style.setProperty("--sw", row.offsetWidth + "px");
  setTimeout(() => {
    const btn = row.querySelector("[data-swipe-del]");
    if (btn) btn.click();
    if (row.isConnected) reset(row); // 確認でキャンセルしたときなど
  }, 180);
}
document.addEventListener("touchend", () => end(false));
document.addEventListener("touchcancel", () => end(true));

// スワイプの指を離したときのタップを、行の中のボタンなどに届けない
document.addEventListener("click", (e) => {
  if (e.isTrusted && Date.now() < suppressUntil) { e.preventDefault(); e.stopPropagation(); }
}, true);
