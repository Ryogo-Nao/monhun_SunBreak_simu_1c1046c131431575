// 画面の見た目の確認（UI刷新 段階6）。全画面を iPhone 15 Plus 幅（430px）で撮り、次を測って表示する:
//   入力欄・プルダウン・ボタンの高さの種類 / 使われている文字サイズ（5段階＋入力欄16px以外は「段階外」）/
//   同じ行に並ぶ入力欄の上端・高さのずれ / 横方向のはみ出し
// 使い方: python3 -m http.server 8123 を別に起動しておき、
//   node tools/ui_check.cjs <出力フォルダ（リポジトリの外に）> [sb|wilds] [light|dark]
// 撮った画像は必ず自分の目でも見る（文字の折り返し・重なり・はみ出し）
const { chromium } = require('playwright');
const out = process.argv[2] || 'shots2', game = process.argv[3] || 'sb', theme = process.argv[4] || 'light';
const fs = require('fs'); fs.mkdirSync(out, { recursive: true });
const SB = {
  conds: [{skill:'攻撃',level:7,required:true},{skill:'見切り',level:7,required:true},{skill:'超会心',level:3,required:true},{skill:'弱点特効',level:3,required:false},{skill:'業鎧【修羅】',level:3,required:false}],
  simOpts:{includeUnowned:true,includeQurious:true,pruneDominated:true,onlyFullSoft:false,useDecoCount:false,weapon:'manual',weaponType:'',weaponSlots:[4,2,1],limit:1000},
  charms:[{id:'c1',skills:[['攻撃',2],['見切り',1]],slots:[2,1,0],note:'',enabled:true}],
  settings:{sex:0, theme},
};
const WI = {
  conds: [{skill:'攻撃',level:5,required:true},{skill:'見切り',level:5,required:true},{skill:'弱点特効',level:5,required:false}],
  simOpts:{includeUnowned:true,includeQurious:true,pruneDominated:true,onlyFullSoft:false,useDecoCount:false,weapon:'type',weaponType:'太刀',weaponSlots:[3,3,3],limit:1000},
  charms:[{id:'c1',skills:[['攻撃',1]],slots:[1],wslots:[2],note:'',enabled:true}],
  settings:{sex:0, theme},
};
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  p.on('console', m => m.type()==='error' && console.log('CONSOLE ERR', m.text()));
  p.on('pageerror', e => console.log('PAGE ERR', e.message));
  await p.addInitScript(([game, st]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded','1'); localStorage.clear();
    localStorage.setItem('mh-sim-game', game);
    localStorage.setItem(game==='sb'?'mhrsb-sim-v1':'mhwilds-sim-v1', JSON.stringify(st));
  }, [game, game==='sb'?SB:WI]);
  await p.goto('http://localhost:8123/'); await p.waitForTimeout(1500);
  const measure = async (name) => {
    const r = await p.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const H = {}; const add = (k, v) => { (H[k] = H[k] || {}); H[k][v] = (H[k][v] || 0) + 1; };
      document.querySelectorAll('#view input[type=text],#view input[type=number],#view input[type=search],#view select,.modal input[type=text],.modal input[type=number],.modal input[type=search],.modal select').forEach((el) => vis(el) && add('入力欄・プルダウン', Math.round(el.getBoundingClientRect().height)));
      document.querySelectorAll('#view .btn:not(.sm),.modal .btn:not(.sm)').forEach((el) => vis(el) && add('ボタン', Math.round(el.getBoundingClientRect().height)));
      document.querySelectorAll('#view .btn.sm,.modal .btn.sm').forEach((el) => vis(el) && add('小ボタン', Math.round(el.getBoundingClientRect().height)));
      const fs = {}; const odd = [];
      const ok = new Set(['11','13','15','16','17','28']);
      document.querySelectorAll('body *').forEach((el) => {
        if (!vis(el)) return;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own) return;
        const f = String(parseFloat(getComputedStyle(el).fontSize));
        fs[f] = (fs[f] || 0) + 1;
        if (!ok.has(f) && odd.length < 8) odd.push(f + 'px:' + (el.className || el.tagName) + ':' + el.textContent.trim().slice(0, 14));
      });
      // 同じ行に並ぶ入力欄の上端・高さのずれ
      const rows = []; const els = [...document.querySelectorAll('#view input:not([type=checkbox]):not([type=file]),#view select,.modal input:not([type=checkbox]):not([type=file]),.modal select')].filter(vis);
      els.forEach((a, i) => els.slice(i + 1).forEach((b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        if (Math.abs(ra.top - rb.top) < 30 && (Math.abs(ra.top - rb.top) >= 1 || Math.abs(ra.height - rb.height) >= 1)) rows.push(`${a.dataset.act||a.type}/${b.dataset.act||b.type} top差${Math.round(ra.top-rb.top)} 高さ差${Math.round(ra.height-rb.height)}`); }));
      const over = document.documentElement.scrollWidth > window.innerWidth + 1;
      return { H, fs, odd, rows: rows.slice(0, 6), over };
    });
    console.log(`== ${name}`, JSON.stringify(r.H), '文字', JSON.stringify(r.fs), r.odd.length ? '段階外:' + r.odd.join(' | ') : '', r.rows.length ? 'ずれ:' + r.rows.join(' | ') : '', r.over ? '★横はみ出し' : '');
    await p.screenshot({ path: `${out}/${game}-${theme}-${name}.png` });
  };
  const step = async (name, fn) => { try { await fn(); await p.waitForTimeout(700); await measure(name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); } };
  const closeModal = async () => { await p.evaluate(() => document.querySelectorAll('.modal-back').forEach((x) => x.remove())); await p.waitForTimeout(200); };
  await step('01検索', async () => {});
  await step('02検索-下', async () => { await p.evaluate(() => window.scrollTo(0, 99999)); });
  await step('03並べ替え', async () => { await p.evaluate(() => window.scrollTo(0, 0)); const e = await p.$('[data-act=cond-edit]'); if (e) await e.click(); });
  await step('04検索対象', async () => { const e = await p.$('[data-act=cond-edit]'); if (e) await e.click(); await p.click('[data-act=opts]'); });
  await closeModal();
  await step('05結果', async () => { await p.click('[data-act=run]'); await p.waitForTimeout(7000); });
  await step('06結果-下', async () => { await p.evaluate(() => window.scrollTo(0, 700)); });
  try { await p.click('[data-act=save-set]'); await p.waitForTimeout(500); const sv = await p.$('.modal [data-save]'); if (sv) await sv.click(); await p.waitForTimeout(300); } catch (e) { console.log('save-set', e.message.split('\n')[0]); }
  await closeModal();
  await step('07火力', async () => { await p.click('[data-tab=calc]'); await p.waitForTimeout(800); });
  await step('08火力-下', async () => { await p.evaluate(() => window.scrollTo(0, 800)); });
  await step('08b肉質の表', async () => { const e = await p.$('[data-act=c-hz]'); if (e) await e.click(); });
  await step('09装備', async () => { await p.click('[data-tab=equip]'); });
  const ets = await p.$$eval('[data-et]', (a) => a.map((x) => x.dataset.et));
  let k = 10;
  for (const et of ets) {
    await step(`${k++}装備-${et}`, async () => { await p.click(`[data-et=${et}]`); });
    const add = await p.$('#view [data-act=c-new],#view [data-act=q-new],#view [data-act=ar-new],#view [data-act=w-new]');
    if (add && ['charm', 'qurious', 'artian'].includes(et)) { await step(`${k++}登録-${et}`, async () => { await add.click(); }); await closeModal(); }
  }
  await step('30マイセット', async () => { await p.click('[data-tab=mysets]'); });
  await step('31設定', async () => { await p.click('[data-tab=settings]'); });
  await step('32説明', async () => { await p.click('#help-btn'); });
  await b.close();
})();
