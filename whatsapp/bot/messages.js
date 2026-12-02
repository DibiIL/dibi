// ═══════════════════════════════════════════════════════════
// גיוון ההודעות — פתיחה שמתאימה לשעה, ליום ולתקופה, וסיומת מתחלפת.
// אפשר לערוך כאן את כל הטקסטים. כל שורה היא נוסח אחד; הבוט בוחר באקראי.
// ═══════════════════════════════════════════════════════════
const { israelParts, dayDate } = require('./holidays');

// ⚙️ לפי שעה (שעון ישראל)
const BY_TIME = {
  morning: [   // 09:00–11:59
    '☀️ *בוקר טוב!* פותחים את היום עם דיל',
    '☕ *דיל של בוקר* — לפני שהיום מתחיל לרוץ',
    '🌅 *בוקר טוב מ-Dibi* — הנה משהו לסטודיו',
  ],
  noon: [      // 12:00–15:59
    '🍽️ *דיל של צהריים* — שווה הצצה בהפסקה',
    '🕛 *הפסקת צהריים?* הנה דיל ששווה לראות',
    '🎯 *דיל אמצע היום* מ-Dibi',
  ],
  afternoon: [ // 16:00–18:59
    '🌇 *דיל של אחר הצהריים*',
    '🎶 *סוגרים את היום?* הנה משהו לסשן של הערב',
    '⏰ *דיל אחר הצהריים* מ-Dibi',
  ],
  evening: [   // 19:00 ומעלה
    '🌙 *דיל של ערב* — בדיוק בזמן לסשן לילי',
    '✨ *ערב טוב!* דיל אחרון להיום',
    '🎧 *ערב טוב מ-Dibi* — הנה משהו לסטודיו הביתי',
  ],
};

// ⚙️ לפי יום בשבוע (0=ראשון ... 4=חמישי). שישי מטופל ב-holidays.js, בשבת לא שולחים
const BY_WEEKDAY = {
  0: ['💪 *פותחים שבוע חדש* עם דיל', '🚀 *שבוע טוב!* דיל ראשון לשבוע'],
  2: ['🎛️ *אמצע השבוע* — זמן טוב לשדרג את הסטודיו'],
  4: ['🎉 *חמישי שמח!* דיל לקראת הסופ"ש', '🥁 *סופ"ש בפתח* — זמן ליצור מוזיקה'],
};

// ⚙️ לפי עונה — ניסוחים של אווירה, בלי להבטיח הנחה
const BY_SEASON = {
  winter: ['🌧️ *חורף בחוץ, סטודיו בפנים* — דיל לימים הגשומים', '☔ *מזג אוויר של להישאר בבית וליצור*'],
  spring: ['🌸 *אביב!* מרעננים את הציוד', '🌼 *עונה חדשה, סאונד חדש*'],
  summer: ['🏖️ *דיל של קיץ* מ-Dibi', '🌞 *חם בחוץ?* נשארים במזגן ויוצרים'],
  autumn: ['🍂 *סתיו* — חוזרים לסטודיו', '🍁 *דיל של סתיו* מ-Dibi'],
};

// ⚙️ תקופות מיוחדות לפי תאריך לועזי (חודש-יום, כולל). אפשר להוסיף כאן שורות.
// ⚠️ מבצע אמיתי (למשל "סייל חורף" של AliExpress) מוסיפים רק עם התאריכים האמיתיים שלו,
//    כדי שהקבוצה לא תקבל הבטחה למבצע שלא קיים. דוגמה מוכנה — מחק את ה-// והתאם תאריכים:
const PERIODS = [
  // { from: '12-01', to: '12-07', lines: ['❄️ *סייל החורף של AliExpress התחיל!*', '❄️ *Winter Sale* — דילים של חורף'] },
  { from: '08-20', to: '09-10', lines: ['🎒 *חוזרים לשגרה* — זמן לשדרג את הסטודיו', '📚 *תחילת שנה* — מתחילים אותה עם ציוד חדש'] },
  { from: '12-25', to: '12-31', lines: ['🎆 *סוגרים את השנה* עם דיל', '📅 *דיל אחרון ל-{year}*'] },
  { from: '01-01', to: '01-07', lines: ['🎊 *שנה חדשה, סאונד חדש* — דיל ראשון ל-{year}'] },
];

// ⚙️ "אחרי החגים" — מכ"ג בתשרי עד ז' בחשוון
const AFTER_HOLIDAYS = ['🍎 *אחרי החגים זה עכשיו* — חוזרים ליצור', '🎼 *נגמרו החגים* — זמן לחזור לסטודיו'];

// ⚙️ שורת הסיום (מחליפה את השורה האחרונה של המוצר)
const CLOSERS = [
  '📲 _Dibi.co.il — ציוד מוזיקה מקצועי_',
  '📲 _עוד דילים באתר: Dibi.co.il_',
  '🎵 _Dibi — ציוד מוזיקה במחיר שפוי_',
  '📲 _מכירים מישהו שמחפש ציוד? שתפו אותו בקבוצה_',
];

// ⚙️ הסימן שלפני הלינק
const LINK_PREFIX = ['👉', '🛒 להזמנה:', '🔗 לדיל:', '👉 לרכישה:'];

// ───────────────────────────────────────────────────────────
const hebFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const pick = (arr, avoid) => {
  const pool = arr.length > 1 ? arr.filter(x => x !== avoid) : arr;
  return pool[Math.floor(Math.random() * pool.length)];
};

function timeSlot(hour) {
  return hour < 12 ? 'morning' : hour < 16 ? 'noon' : hour < 19 ? 'afternoon' : 'evening';
}
function season(month) {
  return month === 12 || month <= 2 ? 'winter' : month <= 5 ? 'spring' : month <= 8 ? 'summer' : 'autumn';
}
function inPeriod(p, m, d) {
  const cur = m * 100 + d;
  const [fm, fd] = p.from.split('-').map(Number), [tm, td] = p.to.split('-').map(Number);
  const from = fm * 100 + fd, to = tm * 100 + td;
  return from <= to ? cur >= from && cur <= to : cur >= from || cur <= to;
}
function isAfterHolidays(y, m, d) {
  const h = {};
  for (const x of hebFmt.formatToParts(dayDate(y, m, d))) if (x.type !== 'literal') h[x.type] = x.value;
  const day = parseInt(h.day, 10);
  return (h.month === 'Tishri' && day >= 23) || (h.month === 'Heshvan' && day <= 7);
}

// פתיחה להודעה. info = todayInfo() מ-holidays.js. lastOpener = הפתיחה הקודמת (כדי לא לחזור עליה)
function opener(date, info, lastOpener) {
  if (info && info.header) return info.header;          // חג / ערב שבת / אירוע קניות — תמיד קודם
  const p = israelParts(date);
  const wd = dayDate(p.y, p.m, p.d).getUTCDay();

  const period = PERIODS.find(x => inPeriod(x, p.m, p.d));
  const special = period ? period.lines : isAfterHolidays(p.y, p.m, p.d) ? AFTER_HOLIDAYS : null;

  // תקופה מיוחדת מקבלת עדיפות, אבל לא בכל הודעה — כדי שלא יחזור אותו נושא כל היום
  const options = [];
  if (special) options.push(special, special);
  options.push(BY_TIME[timeSlot(p.hour)], BY_TIME[timeSlot(p.hour)]);
  if (BY_WEEKDAY[wd]) options.push(BY_WEEKDAY[wd]);
  options.push(BY_SEASON[season(p.m)]);

  let line = pick(pick(options), lastOpener);
  if (line === lastOpener) line = pick(BY_TIME[timeSlot(p.hour)], lastOpener);
  return line.replace('{year}', String(p.y));
}

// מגוון את גוף ההודעה: הסימן שלפני הלינק ושורת הסיום
function vary(message) {
  const lines = message.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^👉\s+https?:\/\//.test(lines[i])) lines[i] = lines[i].replace(/^👉/, pick(LINK_PREFIX));
  }
  let last = lines.length - 1;
  while (last > 0 && !lines[last].trim()) last--;
  if (/Dibi\.co\.il/i.test(lines[last])) lines[last] = pick(CLOSERS);
  return lines.join('\n');
}

// ── סדר אקראי: כל המוצרים נשלחים פעם אחת בכל סבב, בסדר אחר בכל פעם ──
function shuffle(n, notFirst) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  if (n > 1 && a[0] === notFirst) [a[0], a[1]] = [a[1], a[0]];   // לא אותו מוצר פעמיים ברצף
  return a;
}

module.exports = { opener, vary, shuffle };
