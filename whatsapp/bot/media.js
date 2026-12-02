// ═══════════════════════════════════════════════════════════
// תמונת מוצר לכל דיל — נלקחת מ-AliExpress (ה-API של השותפים),
// ונשמרת ב-images-cache.json כדי לא לחפש אותה בכל שליחה.
// אפשר גם לקבוע תמונה ידנית: במוצר ב-products.js מוסיפים  image: 'https://...'
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveItemUrl, loadCreds } = require('./afflinks');

const CACHE_FILE = path.join(__dirname, 'images-cache.json');
const API = 'https://api-sg.aliexpress.com/sync';
const LINK_RE = /https?:\/\/s\.click\.aliexpress\.com\/e\/[A-Za-z0-9_]+/;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; } }
function saveCache(c) { try { fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 2)); } catch (e) {} }

// 1) דרך ה-API של AliExpress (aliexpress.affiliate.productdetail.get)
async function fromApi(itemId, creds) {
  if (!creds.key || !creds.secret) return null;
  const params = {
    method: 'aliexpress.affiliate.productdetail.get',
    app_key: creds.key,
    timestamp: String(Date.now()),
    sign_method: 'sha256',
    product_ids: itemId,
    target_currency: 'ILS',
    target_language: 'HE',
  };
  const base = Object.keys(params).sort().map(k => k + params[k]).join('');
  params.sign = crypto.createHmac('sha256', creds.secret).update(base).digest('hex').toUpperCase();
  const res = await fetch(API + '?' + new URLSearchParams(params), { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  const p = data?.aliexpress_affiliate_productdetail_get_response?.resp_result?.result?.products?.product?.[0];
  return p?.product_main_image_url || null;
}

// 2) גיבוי: תמונת og:image מעמוד המוצר
async function fromPage(itemUrl) {
  const res = await fetch(itemUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  const html = await res.text();
  const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
         || html.match(/"imagePathList":\["([^"]+)"/);
  if (!m) return null;
  let url = m[1];
  if (url.startsWith('//')) url = 'https:' + url;
  return url;
}

// מחזיר כתובת תמונה למוצר, או null אם לא נמצאה
async function productImage(product) {
  if (product.image) return product.image;
  const link = (product.message.match(LINK_RE) || [])[0];
  if (!link) return null;
  const cache = loadCache();
  if (cache[link]) return cache[link];
  const itemUrl = await resolveItemUrl(link);
  if (!itemUrl) return null;
  const itemId = (itemUrl.match(/\/item\/(\d+)\.html/) || [])[1];
  let url = null;
  try { url = await fromApi(itemId, loadCreds()); } catch (e) {}
  if (!url) { try { url = await fromPage(itemUrl); } catch (e) {} }
  if (url) { cache[link] = url; saveCache(cache); }
  return url;
}

// בודק מראש את כל המוצרים ומדפיס סיכום — נקרא פעם אחת כשהבוט עולה
async function prepareImages(products) {
  let good = 0;
  const missing = [];
  for (const p of products) {
    const url = await productImage(p).catch(() => null);
    if (url) good++; else missing.push(p.name);
  }
  console.log(`🖼️  תמונות: ${good}/${products.length} מוצרים עם תמונה`);
  missing.forEach(n => console.log('   ⚠️ אין תמונה (יישלח בלי תמונה): ' + n));
}

module.exports = { productImage, prepareImages };
