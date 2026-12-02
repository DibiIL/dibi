// ═══════════════════════════════════════════════════════════
// לינקי שותפים עם Tracking ID — כל לינק שיוצא לוואטסאפ מומר אוטומטית
// ללינק חדש שנוצר דרך ה-API של AliExpress עם ה-Tracking ID שנבחר.
// התוצאות נשמרות ב-links-cache.json, כך שכל לינק מומר פעם אחת בלבד.
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_FILE = path.join(__dirname, 'links-cache.json');
// קודם .env בתיקיית הבוט; אם אין — משתמשים במפתחות שכבר שמורים ב-dibi-finder
const ENV_FILES = [path.join(__dirname, '..', 'dibi-finder', '.env'), path.join(__dirname, '.env')];
const API = 'https://api-sg.aliexpress.com/sync';
// לינקי שותפים קצרים, וגם כתובת מוצר רגילה (מהקטלוג של האתר) — שתיהן מומרות ללינק עם ה-Tracking ID
const LINK_RE = /https?:\/\/s\.click\.aliexpress\.com\/e\/[A-Za-z0-9_]+|https?:\/\/(?:www\.)?aliexpress\.com\/item\/\d+\.html/g;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// ── מפתחות: נקראים מקובץ .env בתיקיית הבוט (או ממשתני סביבה) ──
function loadCreds() {
  const vars = { ...process.env };
  for (const file of ENV_FILES) {
    try {
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && m[2]) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    } catch (e) {}
  }
  const names = Object.keys(vars);
  const pick = re => { const n = names.find(n => re.test(n) && vars[n]); return n ? vars[n] : null; };
  return {
    key: pick(/^(ALI(EXPRESS)?_)?APP_?KEY$/i) || pick(/APP_?KEY/i),
    secret: pick(/^(ALI(EXPRESS)?_)?APP_?SECRET$/i) || pick(/APP_?SECRET/i),
  };
}

function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; } }
function saveCache(c) { try { fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 2)); } catch (e) {} }

// ── מהלינק הקצר אל כתובת המוצר ──
async function resolveItemUrl(shortLink) {
  try {
    const res = await fetch(shortLink, { redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    let decoded = res.url;
    try { decoded = decodeURIComponent(res.url); } catch (e) {}
    let m = (res.url + ' ' + decoded).match(/\/item\/(\d+)\.html/) || decoded.match(/productIds?=(\d+)/);
    if (!m) {
      const body = await res.text();
      m = body.match(/\/item\/(\d+)\.html/);
    }
    return m ? `https://www.aliexpress.com/item/${m[1]}.html` : null;
  } catch (e) { return null; }
}

// ── קריאה ל-API: aliexpress.affiliate.link.generate ──
async function generate(source, trackingId, creds) {
  const params = {
    method: 'aliexpress.affiliate.link.generate',
    app_key: creds.key,
    timestamp: String(Date.now()),
    sign_method: 'sha256',
    promotion_link_type: '0',
    source_values: source,
    tracking_id: trackingId,
  };
  const base = Object.keys(params).sort().map(k => k + params[k]).join('');
  params.sign = crypto.createHmac('sha256', creds.secret).update(base).digest('hex').toUpperCase();
  const res = await fetch(API + '?' + new URLSearchParams(params), { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  if (data.error_response) throw new Error(data.error_response.msg || data.error_response.sub_msg || 'API error');
  const result = data.aliexpress_affiliate_link_generate_response?.resp_result;
  const item = result?.result?.promotion_links?.promotion_link?.[0];
  if (!item || !item.promotion_link) throw new Error(item?.message || result?.resp_msg || 'לא התקבל לינק');
  return item.promotion_link;
}

async function convert(link, trackingId, creds) {
  const itemUrl = /\/item\/\d+\.html/.test(link) ? link : await resolveItemUrl(link);
  if (itemUrl) {
    try { return await generate(itemUrl, trackingId, creds); } catch (e) { /* ננסה עם הלינק המקורי */ }
  }
  return generate(link, trackingId, creds);
}

// מחליף את כל לינקי השותפים בטקסט ללינקים עם ה-Tracking ID.
// מחזיר { text, ok, errors } — אם משהו נכשל, הלינק המקורי נשאר (עדיין לינק שותפים תקין).
async function withTracking(text, trackingId) {
  const links = [...new Set(text.match(LINK_RE) || [])];
  if (!trackingId || !links.length) return { text, ok: true, errors: [] };
  const cache = loadCache();
  const errors = [];
  let creds = null;
  for (const link of links) {
    const cacheKey = trackingId + '|' + link;
    if (!cache[cacheKey]) {
      creds = creds || loadCreds();
      if (!creds.key || !creds.secret) { errors.push('חסרים App Key / App Secret בקובץ .env (בתיקיית הבוט או ב-dibi-finder)'); break; }
      try {
        cache[cacheKey] = await convert(link, trackingId, creds);
        saveCache(cache);
      } catch (e) { errors.push(`${link} — ${e.message}`); continue; }
    }
    text = text.split(link).join(cache[cacheKey]);
  }
  return { text, ok: errors.length === 0, errors };
}

// ממיר מראש את כל המוצרים ומדפיס סיכום — נקרא פעם אחת כשהבוט עולה
async function prepareLinks(products, trackingId) {
  if (!trackingId) return;
  let good = 0;
  const problems = [];
  for (const p of products) {
    const r = await withTracking(p.message, trackingId);
    if (r.ok) good++; else problems.push(`${p.name}: ${r.errors[0]}`);
    if (r.errors.some(e => e.includes('.env'))) break;
  }
  console.log(`🔗 Tracking ID "${trackingId}": ${good}/${products.length} מוצרים עם לינק מעודכן`);
  problems.forEach(x => console.log('   ⚠️ ' + x));
  if (problems.length) console.log('   (מוצרים עם בעיה יישלחו עם הלינק המקורי)\n');
}

module.exports = { withTracking, prepareLinks, resolveItemUrl, loadCreds };
