#!/usr/bin/env node
/*
 * dibi finder — רץ על השרת (Vultr), בלי תלויות חיצוניות (Node 18+).
 *
 *   node finder.js prices   מעדכן מחירים/תמונות של כל המוצרים באתר (data/products.json)
 *   node finder.js find     מחפש מוצרים חדשים לפי finder/keywords.json → data/candidates.json
 *   node finder.js all      שניהם
 *   node finder.js test     בודק מפתחות API וגישה ל-GitHub, בלי לשנות כלום
 *
 * המפתחות נקראים מקובץ .env שנמצא בתיקייה שמעל ה-repo (נוצר ע"י install.sh) — לא נשמרים ב-git.
 * כל שינוי נדחף ל-GitHub, ו-Netlify מעלה אותו לאתר אוטומטית.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// ---------- config ----------
const HOME = process.env.DIBI_HOME || path.resolve(__dirname, '..', '..'); // <home>/repo/finder/finder.js
const ENV_FILE = path.join(HOME, '.env');
const REPO = process.env.DIBI_REPO_DIR || path.join(HOME, 'repo');
const STATE_FILE = path.join(HOME, 'state.json');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv(ENV_FILE);
const E = process.env;
const CFG = {
  key: E.ALI_APP_KEY, secret: E.ALI_APP_SECRET, tracking: E.ALI_TRACKING_ID,
  api: E.ALI_API_URL || 'https://api-sg.aliexpress.com/sync',
  token: E.GITHUB_TOKEN, repo: E.GITHUB_REPO || 'DibiIL/dibi', branch: E.GITHUB_BRANCH || 'main',
  gitRemote: E.GIT_REMOTE_URL, // לבדיקות בלבד
  sshKey: E.GIT_SSH_KEY,        // מפתח Deploy key (חלופה לטוקן)
  minCommission: +(E.MIN_COMMISSION || 5),   // %
  minOrders: +(E.MIN_ORDERS || 100),
  minRating: +(E.MIN_RATING || 90),          // % ביקורות חיוביות
  keywordsPerRun: +(E.KEYWORDS_PER_RUN || 20),
  perCat: +(E.CANDIDATES_PER_CAT || 4),
  maxPending: +(E.MAX_PENDING || 60),
  sleepMs: +(E.API_SLEEP_MS || 1100),
  autoPerDay: +(E.AUTO_ADD_PER_DAY ?? 3),         // כמה מוצרים הבוט מוסיף לאתר בעצמו כל יום (0 = רק רשימת אישור)
  publishMinOrders: +(E.PUBLISH_MIN_ORDERS || 200), // סף מחמיר יותר למוצר שעולה לאתר בלי אישור
  publishMinRating: +(E.PUBLISH_MIN_RATING || 95),
  dryRun: E.DRY_RUN === '1',
};

const log = (...a) => console.log(`[${new Date().toISOString().replace('T', ' ').slice(0, 19)}]`, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const list = x => (Array.isArray(x) ? x : x ? [x] : []);
const num = x => { const n = parseFloat(String(x ?? '').replace(/[^\d.]/g, '')); return isNaN(n) ? null : n; };
const readJson = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return def; } };
const writeJson = (f, d) => fs.writeFileSync(f, JSON.stringify(d, null, 1) + '\n', 'utf8');
const nowIso = () => new Date().toISOString();

// ---------- AliExpress API ----------
class FatalApiError extends Error {}
async function api(method, params) {
  const p = { app_key: CFG.key, method, sign_method: 'sha256', timestamp: String(Date.now()) };
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p[k] = String(v);
  const base = Object.keys(p).sort().map(k => k + p[k]).join('');
  p.sign = crypto.createHmac('sha256', CFG.secret).update(base, 'utf8').digest('hex').toUpperCase();
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(CFG.api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: new URLSearchParams(p).toString(),
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      let j;
      try { j = JSON.parse(text); } catch (_) { throw new Error(`HTTP ${res.status}: ${text.slice(0, 150)}`); }
      if (j.error_response) {
        const e = j.error_response, msg = `${e.code || ''} ${e.msg || ''} ${e.sub_msg || ''}`.trim();
        if (/sign|appkey|app key|InvalidApp|permission|Invalid.*key/i.test(msg)) throw new FatalApiError(msg);
        throw new Error(msg);
      }
      const w = j[method.replace(/\./g, '_') + '_response'] || j;
      const rr = w.resp_result || w;
      if (rr.resp_code !== undefined && Number(rr.resp_code) !== 200) {
        // 405 = "no result" אצל אליאקספרס — לא שגיאה אמיתית
        if (Number(rr.resp_code) === 405) return {};
        throw new Error(`resp ${rr.resp_code} ${rr.resp_msg || ''}`);
      }
      return rr.result || {};
    } catch (e) {
      if (e instanceof FatalApiError) throw e;
      lastErr = e;
      await sleep((/limit|frequency/i.test(String(e.message)) ? 3000 : 1500) * attempt);
    }
  }
  throw lastErr;
}
const products = r => list(r.products && (r.products.product || r.products));

function commission(p) {
  const r = [p.commission_rate, p.hot_product_commission_rate, p.relevant_market_commission_rate].map(num).filter(x => x !== null);
  return r.length ? Math.max(...r) : null;
}
// המחיר שהגולש רואה: הנמוך מבין מחיר האתר ומחיר האפליקציה (מבצעים זמניים)
function bestPrice(p) {
  const c = [p.target_app_sale_price, p.target_sale_price, p.app_sale_price && p.app_sale_price_currency === 'ILS' ? p.app_sale_price : null]
    .map(num).filter(x => x && x > 0);
  return c.length ? Math.min(...c) : null;
}

// ---------- git ----------
function git(args, opts = {}) {
  const user = CFG.repo.split('/')[0];
  const auth = CFG.token && !CFG.sshKey ? ['-c', 'http.extraHeader=Authorization: Basic ' + Buffer.from(user + ':' + CFG.token).toString('base64')] : [];
  return execFileSync('git', [...auth, ...args], {
    cwd: opts.cwd || REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
      ...(CFG.sshKey ? { GIT_SSH_COMMAND: `ssh -i ${CFG.sshKey} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes` } : {}) }, // אף פעם לא לעצור ולשאול סיסמה
  }).trim();
}
function remoteUrl() { return CFG.gitRemote || (CFG.sshKey ? `git@github.com:${CFG.repo}.git` : `https://github.com/${CFG.repo}.git`); }
function syncRepo() {
  if (!fs.existsSync(path.join(REPO, '.git'))) {
    log('משכפל את האתר מ-GitHub…');
    git(['clone', '--branch', CFG.branch, remoteUrl(), REPO], { cwd: HOME });
  }
  git(['remote', 'set-url', 'origin', remoteUrl()]);
  git(['fetch', '--quiet', 'origin', CFG.branch]);
  git(['checkout', '--quiet', '-B', CFG.branch, 'origin/' + CFG.branch]);
  git(['reset', '--quiet', '--hard', 'origin/' + CFG.branch]);
  git(['config', 'user.name', 'dibi-bot']);
  git(['config', 'user.email', 'dibi-bot@users.noreply.github.com']);
}
/* מבצע שינוי על עותק עדכני ודוחף. אם מישהו (Claude) דחף באמצע — מושך שוב ומריץ את השינוי מחדש. */
async function commitChange(files, message, mutate) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    syncRepo();
    const changed = await mutate();
    if (!changed) { log('אין שינויים לשמור.'); return false; }
    const status = git(['status', '--porcelain', '--', ...files]);
    if (!status) { log('אין שינויים לשמור.'); return false; }
    if (CFG.dryRun) { log('[DRY_RUN] לא דוחף:', message); log(git(['diff', '--stat'])); return true; }
    git(['add', '--', ...files]);
    git(['commit', '--quiet', '-m', message]);
    try {
      git(['push', '--quiet', 'origin', 'HEAD:' + CFG.branch]);
      log('✅ נדחף ל-GitHub:', message);
      return true;
    } catch (e) {
      log(`הדחיפה נכשלה (ניסיון ${attempt}), מנסה שוב…`, String(e.stderr || e.message).split('\n')[0]);
      await sleep(3000 * attempt);
    }
  }
  throw new Error('לא הצלחתי לדחוף ל-GitHub אחרי 3 ניסיונות');
}

// ---------- status report (data/bot-status.json) ----------
// דוח פומבי בלי סודות: מתי הבוט רץ, מה ה-API החזיר בפועל לכל מוצר, ומה נכתב לאתר. משמש לבקרה.
const STATUS = () => path.join(REPO, 'data', 'bot-status.json');
function writeStatus(part, value) {
  const st = readJson(STATUS(), {});
  st[part] = value;
  writeJson(STATUS(), st);
}
async function reportFailure(part, message) {
  try {
    await commitChange(['data/bot-status.json'], 'דוח בוט: תקלה', () => { writeStatus(part, { at: nowIso(), ok: false, error: String(message).slice(0, 300) }); return true; });
  } catch (e) { log('לא הצלחתי לשמור דוח תקלה:', e.message); }
}

// ---------- prices ----------
const PRODUCTS = () => path.join(REPO, 'data', 'products.json');

async function fetchDetails(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20);
    const r = await api('aliexpress.affiliate.productdetail.get', {
      product_ids: batch.join(','), target_currency: 'ILS', target_language: 'EN', country: 'IL', tracking_id: CFG.tracking,
    });
    for (const p of products(r)) out.set(String(p.product_id), p);
    await sleep(CFG.sleepMs);
  }
  return out;
}

async function updatePrices() {
  // קודם מושכים את הנתונים מה-API (פעם אחת), ואז מחילים על העותק העדכני של הקובץ
  syncRepo();
  const ids = readJson(PRODUCTS(), { products: [] }).products.map(p => String(p.id)).filter(Boolean);
  if (!ids.length) { log('אין מוצרים לעדכן.'); return; }
  log(`בודק מחירים ל-${ids.length} מוצרים…`);
  const details = await fetchDetails(ids);
  log(`התקבלו פרטים ל-${details.size}/${ids.length} מוצרים.`);
  if (details.size === 0) {
    log('⚠️ לא התקבל אף מוצר מה-API — לא משנה מחירים (כנראה תקלה זמנית).');
    await reportFailure('prices', 'ה-API לא החזיר אף מוצר');
    return;
  }

  const changes = [];
  await commitChange(['data/products.json', 'data/bot-status.json'], 'עדכון מחירים אוטומטי', () => {
    const data = readJson(PRODUCTS(), null);
    const report = [];
    if (!data) throw new Error('data/products.json לא תקין');
    changes.length = 0;
    let dirty = false;
    for (const p of data.products) {
      const d = details.get(String(p.id));
      const before = p.price;
      if (d) report.push({
        id: String(p.id), name: p.short || p.name, before,
        api: { sale: d.target_sale_price ?? null, app: d.target_app_sale_price ?? null, original: d.target_original_price ?? null,
               currency: d.target_sale_price_currency || d.target_app_sale_price_currency || null },
        image: d.product_main_image_url || null,
      });
      else report.push({ id: String(p.id), name: p.short || p.name, before, missing: (p.missing || 0) + 1 });
      if (!d) {
        p.missing = (p.missing || 0) + 1;
        if (p.missing >= 3 && p.active !== false) { p.active = false; p.autoHidden = true; changes.push(`🚫 הוסתר (לא זמין): ${p.short || p.name}`); }
        dirty = true;
        continue;
      }
      if (p.missing) { delete p.missing; dirty = true; }
      if (p.autoHidden) { p.active = true; delete p.autoHidden; changes.push(`♻️ חזר למלאי: ${p.short || p.name}`); dirty = true; }
      const price = bestPrice(d);
      if (price) {
        const np = Math.round(price);
        if (np !== p.price) {
          const ratio = p.price ? np / p.price : 1;
          if (ratio < 0.3 || ratio > 3) changes.push(`⚠️ קפיצת מחיר חריגה ${p.short || p.name}: ₪${p.price}→₪${np} (עודכן, כדאי לבדוק)`);
          else changes.push(`${p.short || p.name}: ₪${p.price} → ₪${np}`);
          p.price = np; dirty = true;
        }
      }
      const lp = num(d.target_original_price);
      const nlp = lp && price && lp > price * 1.05 ? Math.round(lp) : undefined;
      if (nlp !== p.listPrice) { if (nlp) p.listPrice = nlp; else delete p.listPrice; dirty = true; }
      if (!p.image && d.product_main_image_url) { p.image = d.product_main_image_url; dirty = true; }
      const cr = commission(d);
      if (cr !== null && cr !== p.commission) { p.commission = cr; dirty = true; }
    }
    const last = Date.parse(data.updated || 0) || 0;
    // את תאריך "המחירים עודכנו" מרעננים כשיש שינוי, ולפחות פעם ביום
    if (changes.length || Date.now() - last > 20 * 3600e3) { data.updated = nowIso(); dirty = true; }
    if (dirty) writeJson(PRODUCTS(), data);
    const byId = new Map(data.products.map(p => [String(p.id), p]));
    report.forEach(r => { const p = byId.get(r.id); if (p) { r.after = p.price; r.listPrice = p.listPrice ?? null; r.siteImage = p.image || null; r.active = p.active !== false; } });
    writeStatus('prices', { at: nowIso(), ok: true, checked: data.products.length, returned: details.size, changes: changes.slice(), items: report });
    return true; // תמיד שומרים את הדוח — גם משמש "דופק" שהבוט חי
  });
  if (changes.length) changes.forEach(c => log('  ' + c)); else log('המחירים לא השתנו.');
  try { await verifyLinks(details); } catch (e) { log('בדיקת קישורים נכשלה:', e.message); }
}

// ---------- find ----------
const STOP = new Set(['for', 'with', 'and', 'the', 'new', 'pro', 'mini', 'set', 'kit', 'pcs', 'professional', 'portable', 'original', 'upgraded', 'upgrade', '2023', '2024', '2025', '2026', '2027', 'hot', 'sale', 'usb', 'xlr', 'microphone', 'mic', 'speaker', 'speakers', 'headphones', 'headphone', 'headset', 'earphones', 'wireless', 'bluetooth', 'guitar', 'audio', 'studio', 'gaming', 'recording', 'condenser', 'dynamic', 'stand', 'rgb', 'led', 'light', 'video', 'camera', 'phone', 'controller', 'keyboard', 'type', 'c', 'type-c']);
const EXCL = /^(ps[1-5]|usb\d?|mp[34]|win\d+|ios\d*|bt\d+|v\d+(\.\d+)?|x\d+|[1-9]d|\d+in\d*|(dc|ac)\d+v|\d+(v|w|hz|khz|bit|k|mm|cm|m|pcs|ch|in|inch|db|ohm|mah|g|kg|x|d|p|keys?|ft))$/;
function modelKey(title) {
  const raw = String(title || '').toLowerCase().replace(/[^a-z0-9\- ]+/g, ' ');
  const w = raw.replace(/-/g, '').split(/\s+/).filter(x => x.length > 1 && !STOP.has(x));
  const brand = w[0] || '';
  const isModel = x => /[a-z]/.test(x) && /\d/.test(x) && x.length <= 9 && !EXCL.test(x);
  let model = w.slice(1).find(isModel);
  if (!model) { const m = raw.match(/\b(pro|max|plus|lite|mini|air|studio)\s+(\d{1,4})\b/); if (m) model = m[1] + m[2]; }
  return model ? brand + '|' + model : w.slice(0, 3).join(' ');
}
const JUNK = /\b(replacement|spare|repair|parts?|sticker|decal|cover only|case only|ear ?pads?|cushions?|cable only|adapter only|dummy|toy|kids?|children|glow stick|glow sticks|cheer|foam stick|wedding|costume|halloween|christmas)\b/i;
// מילים משמעותיות בכותרת — לזיהוי מוצרים כמעט זהים ממוכרים שונים (בלי מותג)
const words = t => new Set(String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)));
function similar(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let both = 0; A.forEach(w => { if (B.has(w)) both++; });
  return both / Math.min(A.size, B.size) >= 0.6;
}
const brandOf = t => { const w = String(t || '').trim().split(/\s+/)[0] || ''; return /^[A-Za-z][A-Za-z-]{2,}$/.test(w) && w === w.toUpperCase() ? w.toLowerCase() : ''; };
function relevant(title, kw) {
  const t = title.toLowerCase();
  const words = kw.toLowerCase().split(/\s+/).filter(w => w.length > 2 && !/^\d/.test(w) && !['with', 'for', 'and'].includes(w));
  const hits = words.filter(w => t.includes(w.replace(/s$/, ''))).length;
  return words.length === 0 || hits >= Math.ceil(words.length * 0.6);
}

const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (title, w) => new RegExp('(^|[^a-z0-9])' + esc(w.toLowerCase()) + '(e?s)?($|[^a-z0-9])').test(title.toLowerCase());
// כללי הקטגוריה מ-keywords.json: מילה נדרשת (need), מילים פוסלות (not), טווח מחיר
function catRules(kwTree, niche, cat) { return ((kwTree || {})[niche] || {})[cat] || null; }
function fitsCategory(title, price, conf) {
  if (!conf) return true;
  if (JUNK.test(title)) return false;
  if (conf.need && conf.need.length && !conf.need.some(w => hasWord(title, w))) return false;
  if (conf.not && conf.not.some(w => hasWord(title, w))) return false;
  if (price && conf.min && price < conf.min * 0.9) return false;
  if (price && conf.max && price > conf.max * 1.1) return false;
  return true;
}

// כמה מוצרים פעילים יש באתר בכל תחום/קטגוריה
function siteCounts(site) {
  const count = {};
  (site.products || []).filter(p => p.active !== false).forEach(p => (p.niches || []).forEach(n => { const k = n + '/' + p.cat; count[k] = (count[k] || 0) + 1; }));
  return count;
}
// ספים לכל קטגוריה: ברירת המחדל מ-.env, וקטגוריות של ציוד יקר (קונטרולרים, מסכים) יכולות להגדיר ספים משלהן ב-keywords.json
function thresholds(conf, siteCount) {
  conf = conf || {};
  const empty = !siteCount;
  return {
    minCommission: conf.minCommission ?? CFG.minCommission,
    minOrders: conf.minOrders ?? CFG.minOrders,
    minRating: conf.minRating ?? CFG.minRating,
    pubOrders: conf.publishMinOrders ?? (empty ? Math.min(CFG.publishMinOrders, 50) : CFG.publishMinOrders),
    pubRating: conf.publishMinRating ?? (empty ? Math.min(CFG.publishMinRating, 92) : CFG.publishMinRating),
  };
}

function pickKeywords(kwTree, state, count = {}) {
  const all = [];
  for (const [niche, cats] of Object.entries(kwTree)) {
    if (niche.startsWith('_')) continue;
    for (const [cat, conf] of Object.entries(cats)) for (const kw of conf.kw) all.push({ niche, cat, kw, min: conf.min, max: conf.max });
  }
  const used = state.kw || {};
  // הכי פחות בשימוש לאחרונה קודם; גיוון — לא יותר משתי מילים מאותה קטגוריה בריצה
  // איזון: קודם הקטגוריות עם הכי מעט מוצרים באתר, ובתוכן — מילת החיפוש שהכי מזמן לא נוסתה
  const c = k => count[k.niche + '/' + k.cat] || 0;
  all.sort((a, b) => c(a) - c(b) || ((used[a.kw] || {}).at || 0) - ((used[b.kw] || {}).at || 0) || Math.random() - 0.5);
  const picked = [], perCat = {};
  for (const k of all) {
    const key = k.niche + '/' + k.cat;
    if ((perCat[key] || 0) >= (c(k) === 0 ? 3 : 2)) continue;
    perCat[key] = (perCat[key] || 0) + 1;
    picked.push(k);
    if (picked.length >= CFG.keywordsPerRun) break;
  }
  return picked;
}

async function findProducts() {
  syncRepo();
  const kwTree = readJson(path.join(REPO, 'finder', 'keywords.json'), null);
  if (!kwTree) throw new Error('finder/keywords.json חסר או לא תקין');
  const state = readJson(STATE_FILE, { kw: {} });
  const siteNow = readJson(PRODUCTS(), { products: [] });
  const counts = siteCounts(siteNow);
  const picked = pickKeywords(kwTree, state, counts);
  const reasons = {};
  log(`מחפש ${picked.length} מילות חיפוש: ${picked.map(k => k.kw).join(' · ')}`);

  const found = []; // מועמדים גולמיים מהריצה הזו
  for (const k of picked) {
    const st = state.kw[k.kw] || { page: 0 };
    const page = (st.page % 3) + 1; // עמודים 1→2→3→1 כדי לקבל מוצרים אחרים בכל פעם
    try {
      const r = await api('aliexpress.affiliate.product.query', {
        keywords: k.kw, page_no: page, page_size: 50, sort: 'LAST_VOLUME_DESC',
        target_currency: 'ILS', target_language: 'EN', ship_to_country: 'IL', tracking_id: CFG.tracking,
        min_sale_price: k.min ? k.min * 100 : undefined, max_sale_price: k.max ? k.max * 100 : undefined,
      });
      const items = products(r);
      let ok = 0;
      for (const p of items) {
        const title = p.product_title || '';
        const c = {
          id: String(p.product_id), title, niche: k.niche, cat: k.cat, keyword: k.kw,
          price: bestPrice(p), listPrice: num(p.target_original_price), commission: commission(p),
          orders: num(p.lastest_volume), rating: num(p.evaluate_rate),
          image: p.product_main_image_url || '', link: p.promotion_link || '', url: p.product_detail_url || '',
        };
        const th = thresholds(catRules(kwTree, k.niche, k.cat), counts[k.niche + '/' + k.cat] || 0);
        const why = !c.link ? 'link' : !c.price ? 'price' : (c.commission === null || c.commission < th.minCommission) ? 'commission'
          : (c.orders || 0) < th.minOrders ? 'orders' : (c.rating !== null && c.rating < th.minRating) ? 'rating' : null;
        if (why) { reasons[k.kw] = reasons[k.kw] || {}; reasons[k.kw][why] = (reasons[k.kw][why] || 0) + 1; continue; }
        if (JUNK.test(title) || !relevant(title, k.kw)) continue;
        if (!fitsCategory(title, c.price, catRules(kwTree, k.niche, k.cat))) continue;
        c.model = modelKey(title);
        found.push(c); ok++;
      }
      log(`  "${k.kw}" עמוד ${page}: ${items.length} תוצאות, ${ok} עברו סינון`);
      state.kw[k.kw] = { page: items.length < 50 ? 0 : page, at: Date.now() };
    } catch (e) {
      if (e instanceof FatalApiError) throw e;
      log(`  "${k.kw}": שגיאה — ${e.message}`);
      state.kw[k.kw] = { page: st.page || 0, at: Date.now() };
    }
    await sleep(CFG.sleepMs);
  }
  if (!CFG.dryRun) writeJson(STATE_FILE, state);

  let added = [];
  await commitChange(['data/candidates.json', 'data/bot-status.json'], 'חיפוש מוצרים: מועמדים לאישור', () => {
    const site = readJson(PRODUCTS(), { products: [] });
    const cand = readJson(path.join(REPO, 'data', 'candidates.json'), { nextNum: 1, pending: [], rejected: [] });
    cand.pending = cand.pending || []; cand.rejected = cand.rejected || []; cand.nextNum = cand.nextNum || 1;

    const siteIds = new Set(site.products.map(p => String(p.id)));
    const siteModels = new Set(site.products.map(p => modelKey(p.name)));
    const rejIds = new Set(cand.rejected.map(r => String(r.id || r)));
    const rejModels = new Set(cand.rejected.map(r => r.model).filter(Boolean));
    // מנקים מהרשימה מוצרים שכבר נוספו לאתר
    cand.pending = cand.pending.filter(c => !siteIds.has(c.id) && !siteModels.has(c.model));
    // מוצרים ישנים ברשימה שכבר לא עומדים בכללי הקטגוריה — יוצאים
    const before = cand.pending.length;
    cand.pending = cand.pending.filter(c => fitsCategory(c.title, c.price, catRules(kwTree, c.niche, c.cat)));
    if (cand.pending.length < before) log(`ניקיתי ${before - cand.pending.length} מוצרים לא רלוונטיים מהרשימה`);
    const takenIds = new Set(cand.pending.map(c => c.id));
    const takenModels = new Set(cand.pending.map(c => c.model));
    const perCat = {};
    cand.pending.forEach(c => { const k = c.niche + '/' + c.cat; perCat[k] = (perCat[k] || 0) + 1; });

    // ציון: הרבה הזמנות + עמלה טובה + דירוג גבוה
    const score = c => Math.log10((c.orders || 1) + 1) * 10 + (c.commission || 0) * 0.8 + ((c.rating || 90) - 90);
    found.sort((a, b) => score(b) - score(a));
    added = [];
    for (const c of found) {
      const k = c.niche + '/' + c.cat;
      if (siteIds.has(c.id) || rejIds.has(c.id) || takenIds.has(c.id)) continue;
      if (siteModels.has(c.model) || rejModels.has(c.model) || takenModels.has(c.model)) continue;
      // גיוון: מוצר כמעט זהה או אותו מותג באותה קטגוריה — פעם אחת בלבד
      const sameCat = cand.pending.filter(x => x.niche === c.niche && x.cat === c.cat);
      if (sameCat.some(x => similar(x.title, c.title))) continue;
      const br = brandOf(c.title);
      if (br && sameCat.some(x => brandOf(x.title) === br)) continue;
      if (site.products.some(p => p.cat === c.cat && similar(p.name, c.title))) continue;
      if ((perCat[k] || 0) >= CFG.perCat) continue;
      perCat[k] = (perCat[k] || 0) + 1;
      takenIds.add(c.id); takenModels.add(c.model);
      const entry = {
        num: cand.nextNum++, id: c.id, title: c.title, niche: c.niche, cat: c.cat,
        price: Math.round(c.price), listPrice: c.listPrice && c.listPrice > c.price * 1.05 ? Math.round(c.listPrice) : undefined,
        commission: c.commission, orders: c.orders, rating: c.rating, image: c.image, link: c.link, url: c.url,
        keyword: c.keyword, model: c.model, found: nowIso(),
      };
      cand.pending.push(entry); added.push(entry);
    }
    // מגבלת גודל: שומרים את הטובים ביותר
    // כשהרשימה מלאה — שומרים קודם מועמדים לקטגוריות הריקות באתר
    const cc = c => counts[c.niche + '/' + c.cat] || 0;
    if (cand.pending.length > CFG.maxPending) cand.pending = cand.pending.sort((a, b) => cc(a) - cc(b) || score(b) - score(a)).slice(0, CFG.maxPending);
    cand.pending.sort((a, b) => a.niche.localeCompare(b.niche) || a.cat.localeCompare(b.cat) || b.num - a.num);
    cand.updated = nowIso();
    writeJson(path.join(REPO, 'data', 'candidates.json'), cand);
    writeStatus('find', { at: nowIso(), ok: true, keywords: picked.map(k => k.kw), reasons, rawMatches: found.length, added: added.map(c => c.num), pending: cand.pending.length });
    return true;
  });
  log(added.length ? `🆕 ${added.length} מועמדים חדשים:` : 'לא נמצאו מועמדים חדשים בריצה הזו.');
  added.forEach(c => log(`  #${c.num} [${c.niche}/${c.cat}] ₪${c.price} · ${c.orders} הזמנות · ${c.commission}% · ${c.title.slice(0, 70)}`));
}

// ---------- publish: מוסיף לאתר לבד את המועמדים הטובים ביותר ----------
// כל מוצר נבדק שוב מול ה-API לפני שהוא עולה: קיים, יש מחיר, יש קישור Affiliate ויש עמלה.
const FEATURES = [
  [/\b2\.4 ?g(hz)?\b/i, 'חיבור אלחוטי 2.4GHz'], [/bluetooth|\bbt ?5/i, 'Bluetooth'],
  [/\b(usb[- ]?c|type[- ]?c)\b/i, 'חיבור USB-C'], [/\bxlr\b/i, 'חיבור XLR'],
  [/\b4k\b/i, 'תומך בתוכן 4K', ['projector'], 'res'], [/\b1080p|full ?hd/i, 'תומך Full HD', ['projector'], 'res'],
  [/\b8k\b/i, 'רזולוציית 8K', null, 'res'], [/\b4k\b/i, 'רזולוציית 4K', null, 'res'], [/\b2k\b|1440p/i, 'רזולוציית 2K', null, 'res'], [/1080p|full ?hd/i, 'Full HD', null, 'res'],
  [/\b(1[2-9]\d|2[0-4]\d)\s?hz\b/i, m => `קצב רענון ${m[1]}Hz`, ['display']],
  [/(\d{3,5}) ?(ansi )?lumens?/i, m => `בהירות ${m[1]} לומן`, ['projector']],
  [/android/i, 'מערכת Android מובנית', ['projector']], [/auto ?(focus|keystone)/i, 'פוקוס ויישור תמונה אוטומטיים', ['projector']],
  [/(?<![\d.])(\d{1,3}(?:\.\d+)?) ?(inch|")/i, m => `${m[1]} אינץ'`, ['display', 'projector', 'screen-acc']],
  [/(\d+) ?(tb|gb)\b/i, m => `נפח ${m[1]}${m[2].toUpperCase()}`, ['editing']],
  [/(\d{2,3}) ?keys?\b/i, m => `${m[1]} קלידים`, ['midi']], [/(\d{1,2}) ?pads?\b/i, m => `${m[1]} פדים`, ['midi']],
  [/(\d) ?-?channels?\b/i, m => `${m[1]} ערוצים`, ['mixer', 'interface', 'dj-controller']],
  [/noise (cancel|reduc)|\banc\b/i, 'סינון רעשים'], [/7\.1/, 'סראונד 7.1'],
  [/cardioid/i, 'קליטה כיוונית'], [/condenser/i, 'מיקרופון קונדנסר'], [/dynamic/i, 'מיקרופון דינמי'],
  [/phantom|48v/i, 'פנטום 48V'], [/\bmute\b/i, 'כפתור השתקה'], [/monitoring|zero latency|headphone (jack|output)/i, 'האזנה בזמן אמת'],
  [/serato|rekordbox|virtual ?dj|djay/i, 'תואם תוכנות DJ'], [/jog ?wheel/i, 'גלגלי Jog'],
  [/sound activated|music activated|voice control/i, 'מגיב למוזיקה'], [/\bdmx\b/i, 'שליטת DMX'],
  [/\brgb\b/i, 'תאורת RGB'], [/dimm(able|ing)|stepless/i, 'עוצמה מתכווננת'], [/cri ?9\d/i, 'צבעים נאמנים (CRI 95+)'],
  [/auto ?focus/i, 'פוקוס אוטומטי'], [/(ai|face|auto) tracking/i, 'מעקב אוטומטי אחרי הפנים'], [/gesture/i, 'שליטה בתנועות יד'],
  [/stabiliz|\beis\b|gimbal/i, 'ייצוב תמונה'], [/waterproof|ipx\d/i, 'עמיד במים'], [/remote/i, 'שלט רחוק'],
  [/mechanical/i, 'מקלדת מכנית'], [/hot[- ]?swap/i, 'מתגים מתחלפים'], [/\bips\b/i, 'פאנל IPS'], [/\bhdr\b/i, 'HDR'],
  [/touch ?screen|touchscreen/i, 'מסך מגע'], [/magnetic/i, 'הצמדה מגנטית'], [/fold(able|ing)/i, 'מתקפל'],
  [/alumin(um|ium)|metal/i, 'גוף מתכת'], [/rechargeable|\d{3,5} ?mah/i, 'סוללה נטענת'],
  [/plug ?(and|&|n) ?play/i, 'Plug & Play'], [/ps5|ps4|xbox|nintendo|switch/i, 'תואם קונסולות'],
  [/iphone|\bios\b/i, 'תואם iPhone'],
];
function hebrewFeatures(title, cat) {
  const out = [];
  const groups = new Set();
  for (const [re, label, cats, group] of FEATURES) {
    if (cats && !cats.includes(cat)) continue;
    if (group && groups.has(group)) continue;
    const m = title.match(re);
    if (!m) continue;
    const l = typeof label === 'function' ? label(m) : label;
    if (!out.includes(l)) out.push(l);
    if (group) groups.add(group);
    if (out.length >= 4) break;
  }
  return out;
}
function cleanName(title) {
  let t = String(title || '').replace(/【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）/g, ' ').split(/[,，|;]/)[0].replace(/\s+/g, ' ').trim();
  const words = t.split(' '), out = [];
  for (const w of words) {
    if (out.length >= 3 && /^(for|with|compatible|suitable)$/i.test(w)) break;
    out.push(w);
    if (out.join(' ').length > 42) break;
  }
  return out.join(' ').replace(/(\s+\d+)+$/, '').replace(/[-–:\s]+$/, '');
}
function soldLabel(n) {
  if (!n) return '';
  if (n < 100) return `${n} מכירות`;
  const d = Math.pow(10, Math.floor(Math.log10(n)) - 1);
  return `${(Math.floor(n / d) * d).toLocaleString('en-US')}+ מכירות`;
}
const todayIL = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

async function publishProducts(kwTree) {
  if (!(CFG.autoPerDay > 0)) return;
  const state = readJson(STATE_FILE, { kw: {} });
  const day = todayIL();
  const already = (state.published || {})[day] || 0;
  const quota = CFG.autoPerDay - already;
  if (quota <= 0) { log(`כבר נוספו היום ${already} מוצרים לאתר — ממשיך מחר.`); return; }

  syncRepo();
  const site = readJson(PRODUCTS(), { products: [], categories: {} });
  const cand = readJson(path.join(REPO, 'data', 'candidates.json'), { pending: [] });
  const count = siteCounts(site);
  // איזון: מספר שווה של מוצרים בכל קטגוריה — קודם הקטגוריות הכי ריקות, ובתוך אותה רמה לפי הזמנות, עמלה ודירוג
  const cnt = c => count[c.niche + '/' + c.cat] || 0;
  const allCats = Object.entries(kwTree).filter(([n]) => !n.startsWith('_')).flatMap(([n, cats]) => Object.keys(cats).map(c => count[n + '/' + c] || 0));
  const floor = allCats.length ? Math.min(...allCats) : 0;
  const score = c => Math.log10((c.orders || 1) + 1) * 10 + (c.commission || 0) + ((c.rating || 95) - 95);
  const eligible = (cand.pending || [])
    .filter(c => { const th = thresholds(catRules(kwTree, c.niche, c.cat), cnt(c)); return (c.orders || 0) >= th.pubOrders && (c.rating || 0) >= th.pubRating && (c.commission || 0) >= th.minCommission && c.link; })
    .filter(c => fitsCategory(c.title, c.price, catRules(kwTree, c.niche, c.cat)))
    .filter(c => !site.products.some(p => String(p.id) === c.id || (p.cat === c.cat && similar(p.name, c.title))))
    .sort((a, b) => cnt(a) - cnt(b) || score(b) - score(a));
  // קטגוריות שכבר מלאות הרבה מעל הממוצע לא מקבלות עוד מוצרים כל עוד יש קטגוריות חסרות
  const balanced = eligible.filter(c => cnt(c) <= floor + 2);
  if (balanced.length >= quota) eligible.splice(0, eligible.length, ...balanced);
  // גיוון: מוצר אחד לכל קטגוריה, ועדיפות לתחומים שונים
  const picks = [], usedCats = new Set(), usedNiches = new Set();
  for (const pass of [0, 1]) for (const c of eligible) {
    if (picks.length >= quota * 3) break;
    const k = c.niche + '/' + c.cat;
    if (picks.includes(c) || usedCats.has(k) || (pass === 0 && usedNiches.has(c.niche))) continue;
    picks.push(c); usedCats.add(k); usedNiches.add(c.niche);
  }
  if (!picks.length) { log('אין כרגע מועמדים שעומדים בכל התנאים להוספה אוטומטית.'); return; }

  // בדיקה חוזרת מול AliExpress — רק מה שבאמת קיים עם קישור ועמלה עולה לאתר
  const details = await fetchDetails(picks.map(c => c.id));
  const ready = [];
  for (const c of picks) {
    const d = details.get(c.id);
    if (!d) { log(`  דילגתי (לא נמצא ב-API): ${c.title.slice(0, 60)}`); continue; }
    const price = bestPrice(d), cr = commission(d) ?? c.commission, link = d.promotion_link || c.link;
    if (!price || !link || !/^https:\/\/s\.click\.aliexpress\.com\//.test(link) || !(cr >= thresholds(catRules(kwTree, c.niche, c.cat), cnt(c)).minCommission)) { log(`  דילגתי (אין מחיר/קישור/עמלה): ${c.title.slice(0, 60)}`); continue; }
    const conf = catRules(kwTree, c.niche, c.cat) || {};
    const title = d.product_title && similar(d.product_title, c.title) ? d.product_title : c.title;
    const feats = hebrewFeatures(title, c.cat);
    const lp = num(d.target_original_price);
    ready.push({
      id: c.id, name: cleanName(title), short: cleanName(title).split(' ').slice(0, 3).join(' '),
      cat: c.cat, niches: [c.niche], tag: conf.tag || (site.categories[c.cat] || {}).name || '',
      icon: (site.categories[c.cat] || {}).icon || '📦',
      badge: c.orders >= 1000 ? `🔥 ${soldLabel(c.orders)}` : '✨ חדש באתר',
      desc: (conf.pitch || '') + (feats.length ? ` כולל: ${feats.join(', ')}.` : ''),
      positive: c.rating ? Math.round(c.rating) : undefined, sold: soldLabel(c.orders),
      price: Math.round(price), ...(lp && lp > price * 1.05 ? { listPrice: Math.round(lp) } : {}),
      commission: cr, freeShip: true, image: d.product_main_image_url || c.image || '', link,
      active: true, auto: true, added: day,
    });
    if (ready.length >= quota) break;
  }
  if (!ready.length) { log('לא נמצא מוצר שעבר את הבדיקה החוזרת.'); return; }

  await commitChange(['data/products.json', 'data/candidates.json', 'data/bot-status.json'], `הוספה אוטומטית: ${ready.map(r => r.short).join(', ')}`, () => {
    const data = readJson(PRODUCTS(), null);
    const cd = readJson(path.join(REPO, 'data', 'candidates.json'), { pending: [] });
    const fresh = ready.filter(r => !data.products.some(p => String(p.id) === r.id));
    if (!fresh.length) return false;
    data.products.push(...fresh);
    data.updated = nowIso();
    cd.pending = (cd.pending || []).filter(c => !fresh.some(r => r.id === c.id));
    writeJson(PRODUCTS(), data);
    writeJson(path.join(REPO, 'data', 'candidates.json'), cd);
    writeStatus('publish', { at: nowIso(), ok: true, added: fresh.map(r => ({ id: r.id, name: r.name, niche: r.niches[0], cat: r.cat, price: r.price, commission: r.commission })) });
    return true;
  });
  state.published = state.published || {};
  state.published[day] = already + ready.length;
  Object.keys(state.published).sort().slice(0, -40).forEach(k => delete state.published[k]);
  if (!CFG.dryRun) writeJson(STATE_FILE, state);
  log(`🟢 נוספו לאתר ${ready.length} מוצרים:`);
  ready.forEach(r => log(`  [${r.niches[0]}/${r.cat}] ₪${r.price} · ${r.commission}% · ${r.name}`));
}

// ---------- verify: בדיקה מוצר-מוצר של קישור ה-Affiliate והעמלה ----------
// לכל מוצר באתר: עוקבים אחרי ההפניות של קישור s.click ובודקים שהוא מגיע לעמוד של אותו מוצר ב-AliExpress,
// ורושמים את שלושת שדות העמלה שה-API מחזיר (רגילה / מוצר חם / שוק מקומי). נכתב ל-data/link-report.json פעם ביום.
async function followLink(url) {
  const hops = [];
  let cur = url;
  for (let i = 0; i < 6; i++) {
    let r;
    try { r = await fetch(cur, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36', 'Accept-Language': 'he-IL,he;q=0.9' }, signal: AbortSignal.timeout(15000) }); }
    catch (e) { return { ok: false, error: e.message, hops }; }
    const loc = r.headers.get('location');
    hops.push({ status: r.status, host: (() => { try { return new URL(cur).hostname; } catch (_) { return ''; } })() });
    if (r.status >= 300 && r.status < 400 && loc) {
      cur = new URL(loc, cur).toString();
      if (/\/item\/\d{10,}/.test(cur)) return { ok: true, final: cur, status: r.status, hops }; // הגענו לעמוד המוצר — לא צריך לטעון אותו
      continue;
    }
    let body = '';
    if (r.status === 200 && !/aliexpress\.(com|us|ru)\/item\//.test(cur)) { try { body = (await r.text()).slice(0, 200000); } catch (_) {} }
    return { ok: r.status < 400, final: cur, status: r.status, hops, body };
  }
  return { ok: true, final: cur, hops };
}
async function verifyLinks(details) {
  const state = readJson(STATE_FILE, { kw: {} });
  const today = todayIL();
  if (state.linksChecked === today && process.argv[2] !== 'verify') return;
  syncRepo();
  const site = readJson(PRODUCTS(), { products: [] });
  const items = [];
  for (const p of site.products.filter(x => x.active !== false)) {
    const d = details.get(String(p.id));
    const f = p.link ? await followLink(p.link) : { ok: false, error: 'אין קישור' };
    const text = (f.final || '') + ' ' + (f.body || '');
    const idMatch = text.includes(String(p.id));
    const rate = x => (x === undefined || x === null || x === '' ? null : num(x));
    items.push({
      id: String(p.id), name: p.short || p.name,
      link: { ok: !!f.ok, reachesProduct: idMatch, status: f.status || null, hops: (f.hops || []).length, finalHost: (() => { try { return new URL(f.final).hostname; } catch (_) { return null; } })(), error: f.error || null },
      commission: d ? { regular: rate(d.commission_rate), hot: rate(d.hot_product_commission_rate), market: rate(d.relevant_market_commission_rate) } : null,
      shownOnSite: p.commission ?? null,
      inApi: !!d,
    });
    await sleep(400);
  }
  const summary = {
    total: items.length,
    linkOk: items.filter(i => i.link.reachesProduct).length,
    linkProblem: items.filter(i => !i.link.reachesProduct).map(i => i.name),
    noCommission: items.filter(i => i.commission && !(i.commission.regular > 0) && !(i.commission.hot > 0) && !(i.commission.market > 0)).map(i => i.name),
    regularBelowShown: items.filter(i => i.commission && i.commission.regular !== null && i.shownOnSite !== null && i.commission.regular < i.shownOnSite).length,
  };
  await commitChange(['data/link-report.json'], 'בדיקת קישורים ועמלות', () => {
    writeJson(path.join(REPO, 'data', 'link-report.json'), { at: nowIso(), summary, items });
    return true;
  });
  state.linksChecked = today;
  if (!CFG.dryRun) writeJson(STATE_FILE, state);
  log(`🔗 קישורים תקינים: ${summary.linkOk}/${summary.total}` + (summary.linkProblem.length ? ` · בעיה ב: ${summary.linkProblem.join(', ')}` : ''));
}

// ---------- whatsapp: עדכון בוט הוואטסאפ בשרת מתוך whatsapp/bot ב-GitHub ----------
// מעתיק רק קבצי קוד (.js). לא נוגע ב-state.json, בקבצי ה-cache, בחיבור לוואטסאפ (.wwebjs_auth) ולא ב-node_modules.
// לפני כל עדכון: בדיקת תחביר, גיבוי, ואחרי ההפעלה מחדש — בדיקה שהבוט עלה; אם לא — חזרה לגרסה הקודמת.
const WA_DIR = E.WA_BOT_DIR || '/root/dibi-bot';
function pm2List() {
  try { return JSON.parse(sh('pm2 jlist 2>/dev/null') || '[]'); } catch (_) { return []; }
}
function pm2Bot() { return pm2List().find(p => (p.pm2_env.pm_exec_path || '').startsWith(WA_DIR)) || null; }
async function deployWhatsApp() {
  const src = path.join(REPO, 'whatsapp', 'bot');
  if (!fs.existsSync(src) || !fs.existsSync(path.join(WA_DIR, 'bot.js'))) return;
  const report = { at: nowIso() };
  // הגדרות מקומיות שלא נשמרות ב-GitHub (מזהה הצ'אט שלך עם עצמך, קישור הקבוצה)
  const localFile = path.join(WA_DIR, 'local.json');
  if (!fs.existsSync(localFile)) {
    const old = fs.readFileSync(path.join(WA_DIR, 'bot.js'), 'utf8');
    const lid = (old.match(/SELF_LID\s*=\s*'(\d+)'/) || [])[1] || '';
    writeJson(localFile, { selfLid: lid, groupInvite: 'https://chat.whatsapp.com/DvEnXLhU2RY2DSl3z3tAzM' });
    log('נוצר local.json לבוט הוואטסאפ');
  }
  const changed = fs.readdirSync(src).filter(f => f.endsWith('.js')).filter(f => {
    const cur = path.join(WA_DIR, f);
    return !fs.existsSync(cur) || fs.readFileSync(cur, 'utf8') !== fs.readFileSync(path.join(src, f), 'utf8');
  });
  // מצב הבוט (בלי מזהים): מושהה? מתי הדיל הבא? כמה מוצרים בקטלוג?
  try {
    const st = readJson(path.join(WA_DIR, 'state.json'), {});
    const bot = pm2Bot();
    report.bot = { online: bot ? bot.pm2_env.status === 'online' : null, restarts: bot ? bot.pm2_env.restart_time : null,
      paused: !!st.paused, hasGroup: !!st.groupId, nextSendAt: st.nextSendAt ? new Date(st.nextSendAt).toISOString() : null, lastProduct: st.lastProduct || null };
  } catch (_) {}
  if (!changed.length) { report.deployed = []; writeStatusSoon('whatsapp', report); return; }
  for (const f of changed) {
    try { execFileSync(process.execPath, ['--check', path.join(src, f)], { stdio: 'pipe' }); }
    catch (e) { log(`❌ בוט וואטסאפ: שגיאת תחביר ב-${f}, לא מעדכן`); report.error = 'syntax ' + f; writeStatusSoon('whatsapp', report); return; }
  }
  const backup = path.join(WA_DIR, 'backup-' + nowIso().replace(/[:.]/g, '-'));
  fs.mkdirSync(backup, { recursive: true });
  for (const f of changed) { const cur = path.join(WA_DIR, f); if (fs.existsSync(cur)) fs.copyFileSync(cur, path.join(backup, f)); }
  for (const f of changed) fs.copyFileSync(path.join(src, f), path.join(WA_DIR, f));
  const before = pm2Bot();
  const name = before ? before.name : 'dibi';
  const restarts0 = before ? before.pm2_env.restart_time : 0;
  sh(`pm2 restart ${name} --update-env`);
  log(`🔄 בוט וואטסאפ עודכן (${changed.join(', ')}) והופעל מחדש — בודק שהוא עלה…`);
  await sleep(90000);
  const after = pm2Bot();
  const ok = after && after.pm2_env.status === 'online' && after.pm2_env.restart_time - restarts0 <= 2 && Date.now() - after.pm2_env.pm_uptime > 60000;
  report.deployed = changed;
  if (ok) { log('✅ בוט הוואטסאפ רץ עם הגרסה החדשה'); sh('pm2 save'); }
  else {
    log('❌ הבוט לא עלה תקין — מחזיר לגרסה הקודמת');
    for (const f of changed) { const b = path.join(backup, f); if (fs.existsSync(b)) fs.copyFileSync(b, path.join(WA_DIR, f)); else fs.unlinkSync(path.join(WA_DIR, f)); }
    sh(`pm2 restart ${name} --update-env`);
    report.rolledBack = true;
    report.logTail = mask(sh(`pm2 logs ${name} --nostream --lines 25 2>&1 | tail -25`)).split('\n').slice(-25);
  }
  report.ok = !!ok;
  writeStatusSoon('whatsapp', report);
}
let pendingStatus = {};
function writeStatusSoon(part, value) { pendingStatus[part] = value; }
async function flushStatus() {
  const parts = Object.keys(pendingStatus);
  if (!parts.length) return;
  const vals = pendingStatus; pendingStatus = {};
  try { await commitChange(['data/bot-status.json'], 'דוח בוט וואטסאפ', () => { for (const k of parts) writeStatus(k, vals[k]); return true; }); }
  catch (e) { log('לא הצלחתי לשמור דוח וואטסאפ:', e.message); }
}

// ---------- diagnose: בדיקת מצב השרת והאתר (קריאה בלבד) ----------
// נכתב ל-data/bot-status.json תחת "server". בלי מפתחות, בלי מזהי קבוצות ובלי מספרי טלפון.
const DIAG_VERSION = 2;
function sh(cmd) {
  try { return execFileSync('bash', ['-c', cmd], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch (e) { return String(e.stdout || '').trim(); }
}
const mask = t => String(t || '')
  .replace(/\d{8,}(@[gc]\.us)?/g, '<id>')
  .replace(/((key|secret|token|password|pass)\W{0,3}[:=]\s*['"]?)[^'"\s,;]+/gi, '$1***')
  .replace(/[A-Za-z0-9_\-]{28,}/g, '<long>');
async function diagnose() {
  const state = readJson(STATE_FILE, { kw: {} });
  const today = todayIL();
  if (state.diag && state.diag.v === DIAG_VERSION && state.diag.day === today) return;
  const out = { at: nowIso() };
  // האתר החי: האם זו הגרסה החדשה (Cloudflare) או הישנה (Netlify)
  try {
    const r = await fetch('https://dibi.co.il/', { signal: AbortSignal.timeout(15000) });
    const html = await r.text();
    out.site = { status: r.status, newVersion: html.includes('loadData'), server: r.headers.get('server'), cf: !!r.headers.get('cf-ray') };
  } catch (e) { out.site = { error: e.message }; }
  out.ns = sh('getent hosts dibi.co.il | head -2; (command -v dig >/dev/null && dig +short NS dibi.co.il) || (command -v host >/dev/null && host -t NS dibi.co.il)').split('\n').filter(Boolean).slice(0, 6);
  // בוט הוואטסאפ
  out.node = sh('node -v');
  out.processes = sh(`ps -eo etime,cmd | grep -E "[n]ode " | grep -v finder.js | cut -c1-160`).split('\n').filter(Boolean).map(mask).slice(0, 10);
  out.pm2 = sh(`command -v pm2 >/dev/null && pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{JSON.parse(s).forEach(p=>console.log(p.name+" | "+p.pm2_env.status+" | "+p.pm2_env.pm_exec_path+" | restarts "+p.pm2_env.restart_time))}catch(e){}})'`).split('\n').filter(Boolean).slice(0, 10);
  out.services = sh(`systemctl list-units --type=service --no-legend 2>/dev/null | grep -iE "dibi|bot|whats|node" | cut -c1-120`).split('\n').filter(Boolean).slice(0, 10);
  out.cron = sh('crontab -l 2>/dev/null | grep -v "^#"').split('\n').filter(Boolean).map(mask).slice(0, 12);
  const dirs = sh(`find /root /home /opt -maxdepth 4 -type d \\( -name .wwebjs_auth -o -name "auth_info*" -o -name "baileys_auth*" \\) 2>/dev/null | xargs -r -n1 dirname | sort -u`).split('\n').filter(Boolean).slice(0, 5);
  out.whatsapp = dirs.map(d => {
    const files = sh(`ls -1p "${d}" | grep -v node_modules | head -40`).split('\n').filter(Boolean);
    const pkg = readJson(path.join(d, 'package.json'), {});
    const js = files.filter(f => /\.(c|m)?js$/.test(f));
    return {
      dir: d, files,
      deps: Object.keys({ ...(pkg.dependencies || {}) }), scripts: pkg.scripts || {}, main: pkg.main || null,
      code: js.slice(0, 6).map(f => ({
        file: f, lines: +sh(`wc -l < "${d}/${f}"`) || 0,
        hits: sh(`grep -nE "setInterval|setTimeout\\(|cron|schedule|INTERVAL|MINUTES|HOURS?\\b|GROUP|g\\.us|getChats|products|tracking|link\\.generate|require\\(|sendMessage|MessageMedia|headless|LocalAuth|RemoteAuth" "${d}/${f}" | head -40`).split('\n').filter(Boolean).map(l => mask(l).slice(0, 170)),
      })),
      productsSample: files.includes('products.js') || files.includes('products.json') ? mask(sh(`head -c 600 "${d}/${files.includes('products.js') ? 'products.js' : 'products.json'}"`)) : null,
    };
  });
  // קוד בוט הוואטסאפ — מוצפן במפתח הציבורי finder/claude-pub.pem, כך שרק Claude יכול לקרוא אותו (ה-repo ציבורי)
  let dump = null;
  try {
    const pub = fs.readFileSync(path.join(REPO, 'finder', 'claude-pub.pem'), 'utf8');
    const files = {};
    for (const d of dirs) for (const f of fs.readdirSync(d)) {
      if (/\.(js|json|sh|md)$/.test(f) && !/^(package-lock|state|links-cache|images-cache)\.json$/.test(f)) {
        const full = path.join(d, f);
        if (fs.statSync(full).size < 300000) files[full] = fs.readFileSync(full, 'utf8');
      }
    }
    const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(files), 'utf8'), c.final()]);
    dump = { at: nowIso(), k: crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key).toString('base64'),
      iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64'), files: Object.keys(files).length };
  } catch (e) { log('הצפנת קוד הבוט נכשלה:', e.message); }
  try {
    await commitChange(['data/bot-status.json', 'data/wa-code.enc.json'], 'דוח שרת (בדיקה בלבד)', () => { writeStatus('server', out); if (dump) writeJson(path.join(REPO, 'data', 'wa-code.enc.json'), dump); return true; });
    state.diag = { v: DIAG_VERSION, day: today };
    if (!CFG.dryRun) writeJson(STATE_FILE, state);
    log('🩺 דוח שרת נשמר');
  } catch (e) { log('לא הצלחתי לשמור דוח שרת:', e.message); }
}

// ---------- test ----------
async function selfTest() {
  let ok = true;
  for (const k of ['ALI_APP_KEY', 'ALI_APP_SECRET', 'ALI_TRACKING_ID']) if (!E[k]) { log(`❌ חסר ${k} בקובץ ${ENV_FILE}`); ok = false; }
  if (!CFG.token && !CFG.sshKey) { log('❌ חסר חיבור ל-GitHub (מפתח או טוקן)'); ok = false; }
  if (!ok) return false;
  try {
    const r = await api('aliexpress.affiliate.product.query', { keywords: 'usb microphone', page_no: 1, page_size: 5, target_currency: 'ILS', target_language: 'EN', ship_to_country: 'IL', tracking_id: CFG.tracking });
    log(`✅ AliExpress API עובד (${products(r).length} תוצאות לדוגמה)`);
  } catch (e) {
    const m = String(e.message);
    if (/tracking/i.test(m)) log('❌ AliExpress: ה-Tracking ID לא נכון. צריך להעתיק אותו בדיוק כמו שהוא מופיע בפורטלים, בעמוד Tracking ID.');
    else if (/sign|appkey|app key|InvalidApp/i.test(m)) log('❌ AliExpress: ה-App Key או ה-App Secret לא נכונים.');
    else log('❌ AliExpress API:', m);
    ok = false;
  }
  try {
    if (CFG.token && !CFG.sshKey) {
    const r = await fetch(`https://api.github.com/repos/${CFG.repo}`, { headers: { Authorization: 'Bearer ' + CFG.token, 'User-Agent': 'dibi-finder' }, signal: AbortSignal.timeout(20000) });
    if (r.status === 401) { log('❌ GitHub: הטוקן לא תקין — כנראה לא הועתק שלם, או שנמחק. צריך ליצור טוקן חדש.'); return false; }
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.permissions && !j.permissions.push) { log(`❌ GitHub: לטוקן אין הרשאת כתיבה. בהגדרות הטוקן צריך Contents: Read and write, ולבחור את ${CFG.repo}.`); return false; }
    }
  } catch (_) { /* בדיקה משלימה בלבד */ }
  try {
    syncRepo();
    git(['push', '--dry-run', '--quiet', 'origin', 'HEAD:' + CFG.branch]);
    log('✅ GitHub: יש הרשאת כתיבה ל-' + CFG.repo);
  } catch (e) {
    const m = String(e.stderr || e.message);
    if (CFG.sshKey && /Permission denied|denied to deploy key|publickey|read-only|not allowed/i.test(m)) log('❌ GitHub: המפתח עוד לא נוסף, או שלא סומן Allow write access. מוסיפים אותו ב-github.com/' + CFG.repo + '/settings/keys');
    else log('❌ GitHub:', m.split('\n').filter(Boolean).slice(-1)[0]);
    ok = false;
  }
  return ok;
}

// ---------- main ----------
(async () => {
  const cmd = process.argv[2] || 'all';
  const lock = path.join(HOME, '.finder.lock');
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
  catch (_) {
    const pid = +fs.readFileSync(lock, 'utf8');
    let alive = false; try { process.kill(pid, 0); alive = true; } catch (_) {}
    if (alive) { log('ריצה אחרת עדיין פעילה — יוצא.'); return; }
    fs.writeFileSync(lock, String(process.pid));
  }
  // עדכון עצמי: מושכים את הקוד העדכני מ-GitHub, ואם הבוט עצמו השתנה — מריצים מיד את הגרסה החדשה
  if (!process.env.DIBI_REEXEC && !CFG.gitRemote) {
    try {
      const before = fs.readFileSync(__filename, 'utf8');
      syncRepo();
      if (fs.readFileSync(__filename, 'utf8') !== before) {
        log('נמשך קוד חדש של הבוט מ-GitHub — מריץ את הגרסה החדשה');
        fs.unlinkSync(lock);
        const r = require('child_process').spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, DIBI_REEXEC: '1' } });
        process.exit(r.status ?? 1);
      }
    } catch (e) { log('עדכון הקוד נכשל, ממשיך עם הגרסה הקיימת:', e.message); }
  }
  try {
    if (cmd === 'test') process.exitCode = (await selfTest()) ? 0 : 1;
    else {
      if (!CFG.key || !CFG.secret || !CFG.tracking) throw new Error(`חסרים מפתחות בקובץ ${ENV_FILE} — הריצו שוב את install.sh`);
      if (cmd === 'diagnose' || cmd === 'prices' || cmd === 'all' || cmd === 'verify') { try { await diagnose(); } catch (e) { log('דוח שרת נכשל:', e.message); } }
      if (cmd === 'prices' || cmd === 'all' || cmd === 'verify') { try { await updatePrices(); } catch (e) { log('❌ מחירים:', e.message); await reportFailure('prices', e.message); process.exitCode = 1; } }
      if (cmd === 'find' || cmd === 'all') { try { await findProducts(); } catch (e) { log('❌ חיפוש:', e.message); await reportFailure('find', e.message); process.exitCode = 1; } }
      if (cmd === 'prices' || cmd === 'find' || cmd === 'all' || cmd === 'deploy-wa') {
        try { syncRepo(); await deployWhatsApp(); } catch (e) { log('❌ עדכון בוט וואטסאפ:', e.message); writeStatusSoon('whatsapp', { at: nowIso(), ok: false, error: e.message }); }
        await flushStatus();
      }
      if (cmd === 'find' || cmd === 'all' || cmd === 'publish') {
        try { await publishProducts(readJson(path.join(REPO, 'finder', 'keywords.json'), {})); }
        catch (e) { log('❌ הוספה לאתר:', e.message); await reportFailure('publish', e.message); process.exitCode = 1; }
      }
      if (!['prices', 'find', 'all', 'publish', 'diagnose', 'verify', 'deploy-wa'].includes(cmd)) log('פקודות: prices | find | publish | all | test');
    }
  } catch (e) {
    log('❌', e.message);
    process.exitCode = 1;
  } finally {
    try { fs.unlinkSync(lock); } catch (_) {}
  }
})();
