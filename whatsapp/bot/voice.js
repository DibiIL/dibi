// ═══════════════════════════════════════════════════════════
// הקול של Dibi — רשמי ומקצועי, אבל טבעי: משפטים רגילים, בלי סלנג,
// בלי פרסונה ובלי סימני קריאה מיותרים. המבנה משתנה מעט בכל הודעה
// כדי שהקבוצה לא תקבל את אותה תבנית שוב ושוב.
// הטקסט נבנה מהנתונים שב-products.js (שם, תיאור, יתרונות, מחיר, לינק).
// ═══════════════════════════════════════════════════════════
const { israelParts, dayDate } = require('./holidays');

const pick = (arr, avoid) => {
  const pool = arr.length > 1 ? arr.filter(x => x !== avoid) : arr;
  return pool[Math.floor(Math.random() * pool.length)];
};
const chance = p => Math.random() < p;

// ⚙️ פתיחות לפי שעה (שעון ישראל)
const OPENERS = {
  morning: ['בוקר טוב 🌤️ הדיל של הבוקר:', 'בוקר טוב מ-Dibi. הנה הדיל הראשון להיום:', 'בוקר טוב. בחרנו עבורכם את המוצר הבא:'],
  noon: ['צהריים טובים. הדיל הבא:', 'הדיל של הצהריים מ-Dibi:', 'צהריים טובים 🎵 מוצר ששווה להכיר:'],
  afternoon: ['אחר צהריים טובים. הדיל הבא:', 'הדיל של אחר הצהריים מ-Dibi:', 'מוצר נוסף שבחרנו עבורכם היום:'],
  evening: ['ערב טוב 🌙 הדיל האחרון להיום:', 'ערב טוב מ-Dibi. הדיל של הערב:', 'ערב טוב. לסיום היום, המוצר הבא:'],
};
const WEEKDAY_OPENERS = {
  0: ['שבוע טוב מ-Dibi. פותחים את השבוע עם הדיל הבא:'],
  4: ['לקראת סוף השבוע, הדיל הבא:'],
};

// ⚙️ משפט קצר שמסביר למי המוצר מתאים, לפי הקטגוריה (מילה מתוך הכותרת ב-products.js)
const HOOKS = [
  { re: /אוזניות גיימינג|גיימינג|מקלדת|עכבר|סטאפ|משטח/, lines: [
    'מתאים לעמדת גיימינג שנראית ונשמעת טוב.',
    'שדרוג קטן לעמדה שמרגישים בכל משחק.',
  ] },
  { re: /קונטרולר|DJ|דיג׳?'?יי/, lines: [
    'מתאים לסטים בבית, לאירועים ולמי שרוצה להתחיל לתקלט.',
    'כלי עבודה לדיג׳ייז, במחיר שלא תמצאו בארץ.',
  ] },
  { re: /פטיפון/, lines: ['לאוהבי ויניל, לאספנים ולדיג׳ייז.'] },
  { re: /תאורת במה/, lines: ['תאורה שהופכת סט רגיל להופעה.'] },
  { re: /מקרן/, lines: ['מסך ענק לסרטים ולמשחקים, על כל קיר בבית.', 'מקרן קומפקטי שנכנס לכל חדר.'] },
  { re: /מסך/, lines: ['עוד מסך = יותר מקום לעבוד, לערוך ולשחק.', 'עמדת עבודה נוחה ומסודרת יותר.'] },
  { re: /מצלמ/, lines: ['מתאימה לשידורים, לוולוגים ולשיחות וידאו.', 'תמונה חדה ונקייה, במחיר נגיש.'] },
  { re: /תאורת צילום|תאורה|תאורת/, lines: ['תאורה טובה משדרגת כל צילום, גם בטלפון.'] },
  { re: /חצובה|מייצב/, lines: ['לצילום יציב ונקי, בטלפון או במצלמה.'] },
  { re: /עדשה|פילטר/, lines: ['זווית חדשה לצילום בלי להחליף ציוד.'] },
  { re: /עריכה|טאבלט/, lines: ['עבודה מהירה ונוחה יותר על וידאו, סאונד ועיצוב.'] },
  { re: /לכידה/, lines: ['לשדר מהמצלמה או מהקונסולה ישר למחשב.'] },
  { re: /זרוע/, lines: ['המיקרופון בגובה הנכון, והשולחן נשאר פנוי.'] },
  { re: /אביזר/, lines: ['אביזר קטן שעושה את העבודה קלה יותר.'] },
  { re: /ממשק אודיו|כרטיס סאונד/, lines: [
    'מתאים למי שמקליט בבית ורוצה איכות הקלטה טובה יותר מהמחשב.',
    'פתרון פשוט וזול להתחלת הקלטה ביתית.',
  ] },
  { re: /מיקרופון/, lines: [
    'מתאים לפודקאסטים, לשירה ולסטרימינג.',
    'מיקרופון שמשפר משמעותית את איכות ההקלטה, במחיר נגיש.',
  ] },
  { re: /MIDI|פדים/, lines: [
    'מתאים להפקת מוזיקה בבית או בדרכים.',
    'בקר קומפקטי שנכנס לכל תיק ועובד עם רוב תוכנות ההפקה.',
  ] },
  { re: /אוזניות/, lines: [
    'מתאימות לעבודה בסטודיו, ל-DJ ולהאזנה יומיומית.',
    'אוזניות סגורות עם סאונד מדויק, במחיר נמוך יחסית.',
  ] },
  { re: /מיקסר/, lines: [
    'מתאים לסטרימינג, להקלטה ולחיבור כמה מקורות שמע יחד.',
    'מיקסר קומפקטי לשליטה נוחה בכל מקורות הסאונד.',
  ] },
  { re: /פדל|לופר/, lines: [
    'מתאים לגיטריסטים שרוצים לבנות לופים בהופעה או בבית.',
    'פדל לופר פשוט לתפעול, עם זמן הקלטה ארוך.',
  ] },
  { re: /מוניטור/, lines: [
    'מתאימים לסטודיו ביתי ולמי שרוצה לשמוע את המיקס כמו שהוא.',
    'שדרוג משמעותי לעומת רמקולים רגילים של מחשב.',
  ] },
];
const DEFAULT_HOOKS = ['מוצר ששווה להכיר.', 'בחרנו אותו בגלל היחס בין המחיר לאיכות.'];

// ⚙️ איך מציגים את רשימת היתרונות
const FEATURE_INTRO = ['עיקרי המוצר:', 'מה כולל:', ''];
const BULLETS = ['✅', '▪️', '•'];

// ⚙️ שורת המחיר. {price} = המחיר
const PRICE_LINES = ['💰 מחיר: *{price}*', '💰 *{price}* בלבד', 'מחיר: *{price}*'];
// ⚙️ לפני הלינק
const CTA = ['לפרטים ולהזמנה:', 'לרכישה:', 'לצפייה במוצר:'];
// ⚙️ שורת סיום (רק בחלק מההודעות)
const SIGN_OFF = ['שאלות על המוצר? אפשר לכתוב לנו בפרטי.', 'מכירים מישהו שזה יתאים לו? מוזמנים לשתף.'];

// ───────────────────────────────────────────────────────────
function timeSlot(hour) {
  return hour < 12 ? 'morning' : hour < 16 ? 'noon' : hour < 19 ? 'afternoon' : 'evening';
}

// מפרק את ההודעה מ-products.js לחלקים
function parse(message) {
  const lines = message.split('\n').map(l => l.trim());
  const title = lines.find(l => /\|/.test(l)) || '';
  const category = (title.split('|')[1] || '').replace(/\*/g, '').trim();
  const headline = lines.find(l => /^\*[^*]+\*\s*—/.test(l)) || '';
  const features = lines.filter(l => l.startsWith('✅')).map(l => l.replace(/^✅\s*/, ''));
  const shipping = lines.find(l => l.startsWith('✈️')) || '';
  const priceM = message.match(/₪\s?[\d,.]+/);
  const linkLine = lines.find(l => /https?:\/\//.test(l)) || '';
  const link = (linkLine.match(/https?:\/\/\S+/) || [''])[0];
  return { category, headline, features, shipping, price: priceM ? priceM[0].replace(/\s/g, '') : '', link };
}

// "4,000+ מכירות" → משפט חי
function liven(f) {
  const m = f.match(/([\d,]+)\+?\s*מכירות/);
  if (m) return pick([`יותר מ-${m[1]} הזמנות`, `${m[1]}+ מכירות`]);
  return f.replace(/\s*—\s*מוצר מוכח$/, '');
}

// בונה דיל בסגנון רשמי וטבעי. info = todayInfo(). מחזיר { text, opener }
function compose(product, date, info, lastOpener) {
  const d = parse(product.message);
  const p = israelParts(date);
  const wd = dayDate(p.y, p.m, p.d).getUTCDay();

  // פתיחה: חג/ערב שבת/אירוע קניות קודם, אחרת לפי שעה (ולפעמים לפי יום)
  let open;
  if (info && info.header) open = info.header;
  else {
    const pool = WEEKDAY_OPENERS[wd] && chance(0.35) ? WEEKDAY_OPENERS[wd] : OPENERS[timeSlot(p.hour)];
    open = pick(pool, lastOpener);
  }

  const hookSet = (HOOKS.find(h => h.re.test(d.category)) || {}).lines || DEFAULT_HOOKS;
  // לא לחזור על אותו ביטוי בפתיחה ובמשפט המוצר ("חייבת לשתף", "מצאתי"...)
  const clash = h => /^מוצר/.test(h) && /מוצר/.test(open);
  const hookPool = hookSet.filter(h => !clash(h));
  const hook = pick(hookPool.length ? hookPool : hookSet);

  const bullet = pick(BULLETS);
  const intro = pick(FEATURE_INTRO);
  const feats = d.features.map(liven).map(f => `${bullet} ${f}`);
  if (d.shipping) feats.push(d.shipping);

  const price = d.price ? pick(PRICE_LINES).replace('{price}', d.price) : '';
  const parts = [open, hook, d.headline];
  parts.push((intro ? intro + '\n' : '') + feats.join('\n'));
  if (price) parts.push(price);
  if (d.link) parts.push(`${pick(CTA)}\n${d.link}`);
  if (chance(0.25)) parts.push(pick(SIGN_OFF));

  return { text: parts.filter(Boolean).join('\n\n'), opener: open };
}

module.exports = { compose };
