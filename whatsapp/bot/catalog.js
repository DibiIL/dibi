// ═══════════════════════════════════════════════════════════
// המוצרים של הבוט = המוצרים שבאתר dibi.co.il.
// הקובץ data/products.json נמשך לשרת ומתעדכן כל 6 שעות ע"י dibi-finder (מחירים, תמונות, מוצרים חדשים),
// והבוט קורא אותו מחדש לפני כל שליחה — בלי הפעלה מחדש.
// כל מוצר הופך להודעה באותו מבנה שהבוט מכיר (voice.js מפרק אותה לחלקים).
// אם הקובץ לא נמצא — חוזרים לרשימה הקבועה ב-products.js.
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');

const FILES = [
  path.join(__dirname, '..', 'dibi-finder', 'repo', 'data', 'products.json'),
  path.join(__dirname, 'products.json'),
];

let cache = { file: null, mtime: 0, list: null };

const firstSentence = t => String(t || '').split(/(?<=[.!?])\s/)[0].replace(/[.\s]+$/, '').trim();
// "…כולל: Bluetooth, סראונד 7.1." → ['Bluetooth', 'סראונד 7.1']
const featuresOf = t => {
  const m = String(t || '').match(/כולל:\s*([^.]+)/);
  return m ? m[1].split(',').map(s => s.trim()).filter(Boolean).slice(0, 3) : [];
};

function toMessage(p, categories) {
  const cat = (categories[p.cat] || {}).name || p.tag || '';
  const label = p.tag || cat;
  const lines = [`${p.icon || '🎧'} *דיל מ-Dibi | ${label}*`, '', `*${p.name}* — ${firstSentence(p.desc)}`, ''];
  const feats = featuresOf(p.desc);
  const sold = String(p.sold || '').replace(/[()]/g, '').trim();
  if (sold) feats.push(sold);
  if (p.rating) feats.push(`דירוג ${p.rating} מתוך 5`);
  else if (p.positive) feats.push(`${p.positive}% חוות דעת חיוביות`);
  feats.forEach(f => lines.push(`✅ ${f}`));
  if (p.freeShip !== false) lines.push('✈️ משלוח חינם לישראל');
  lines.push('', `💰 *רק ₪${Math.round(p.price)}*`, '', `👉 ${itemUrl(p)}`, '', '📲 _Dibi.co.il — ציוד ליוצרים, מוזיקאים וגיימרים_');
  return lines.join('\n');
}

// הלינק בהודעה הוא כתובת המוצר; afflinks.js ממיר אותה ללינק שותפים עם ה-Tracking ID של וואטסאפ.
// אם ההמרה נכשלת, bot.js שם במקומה את לינק השותפים של האתר (fallback), כך שלעולם לא יוצא לינק בלי עמלה.
const itemUrl = p => `https://www.aliexpress.com/item/${p.id}.html`;

function load(fallback) {
  for (const file of FILES) {
    try {
      const st = fs.statSync(file);
      if (cache.file === file && cache.mtime === st.mtimeMs && cache.list) return cache.list;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const cats = data.categories || {};
      const list = (data.products || [])
        .filter(p => p.active !== false && p.id && p.link && p.price)
        .map(p => ({
          id: String(p.id), name: p.name, cat: p.cat, image: p.image || undefined,
          itemUrl: itemUrl(p), fallbackLink: p.link,
          message: toMessage(p, cats),
        }));
      if (list.length) { cache = { file, mtime: st.mtimeMs, list }; return list; }
    } catch (e) { /* ננסה את הקובץ הבא */ }
  }
  return fallback;
}

module.exports = { load };
