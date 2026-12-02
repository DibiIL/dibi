// ═══════════════════════════════════════════════════════════
// לוח שנה עברי + אירועי קניות — בלי אינטרנט ובלי ספריות חיצוניות
// ═══════════════════════════════════════════════════════════
const TZ = 'Asia/Jerusalem';

// ⚙️ אירועי קניות לפי תאריך לועזי — אפשר להוסיף כאן שורות (חודש, יום)
const SHOPPING_EVENTS = [
  { month: 11, day: 11, header: '🔥 *11.11 — יום הרווקים הסיני!* הדילים הכי חמים של השנה' },
];

// ⚙️ נוסחי הפתיחה — אפשר לשנות כאן את הטקסטים
const TEXT = {
  erev:    name => `🎉 *דיל לכבוד ${name}!* חג שמח מ-Dibi`,
  during:  name => `🎉 *דיל של ${name}!* חג שמח מ-Dibi`,
  erevYK:  '🙏 *גמר חתימה טובה מ-Dibi*',
  friday:  '🕯️ *דיל אחרון לפני שבת* — שבת שלום מ-Dibi',
  blackFriday: '🖤 *Black Friday!* הדילים הכי שווים של השנה',
  cyberMonday: '💻 *Cyber Monday!* דילים של יום אחד',
};

const hebFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const ilFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// התאריך והשעה בישראל (גם אם השרת יושב בחו"ל)
function israelParts(date) {
  const p = {};
  for (const x of ilFmt.formatToParts(date)) if (x.type !== 'literal') p[x.type] = parseInt(x.value, 10);
  return { y: p.year, m: p.month, d: p.day, hour: p.hour, minute: p.minute };
}

// יום קלנדרי (y,m,d) כ-Date בצהרי UTC — נוח לחישובים
function dayDate(y, m, d) { return new Date(Date.UTC(y, m - 1, d, 12)); }
function addDays(dt, n) { return new Date(dt.getTime() + n * 86400000); }

function hebrew(dt) {
  const p = {};
  for (const x of hebFmt.formatToParts(dt)) if (x.type !== 'literal') p[x.type] = x.value;
  return { day: parseInt(p.day, 10), month: p.month };
}
const is = (h, month, day) => h.month === month && h.day === day;
const isAdarPurim = h => h.month === 'Adar' || h.month === 'Adar II';

// יום העצמאות: ה' באייר, עם הזזות כדי לא לפגוע בשבת
function atzmautOffset(dt) {
  // מחזיר true אם dt הוא יום העצמאות הנצפה
  for (let k = -2; k <= 1; k++) {
    const base = addDays(dt, -k);          // היום שבו חל ה' באייר
    if (!is(hebrew(base), 'Iyar', 5)) continue;
    const wd = base.getUTCDay();           // 0=ראשון ... 6=שבת
    const shift = wd === 5 ? -1 : wd === 6 ? -2 : wd === 1 ? 1 : 0;
    return shift === k;
  }
  return false;
}
function isYomHaShoah(dt) {
  for (let k = -1; k <= 1; k++) {
    const base = addDays(dt, -k);
    if (!is(hebrew(base), 'Nisan', 27)) continue;
    const wd = base.getUTCDay();
    const shift = wd === 5 ? -1 : wd === 0 ? 1 : 0;
    return shift === k;
  }
  return false;
}
function isTishaBeAv(dt) {
  const h = hebrew(dt), wd = dt.getUTCDay();
  return (is(h, 'Av', 9) && wd !== 6) || (is(h, 'Av', 10) && wd === 0);
}
function isChanukah(dt) {
  for (let k = 0; k < 8; k++) if (is(hebrew(addDays(dt, -k)), 'Kislev', 25)) return true;
  return false;
}

// מידע על יום קלנדרי אחד
function dayInfo(dt) {
  const h = hebrew(dt), wd = dt.getUTCDay();
  const info = { rest: false, somber: false, header: null, label: null };

  // ── ימי מנוחה: שבת ויום טוב (לא שולחים) ──
  const yomTov =
    (h.month === 'Tishri' && [1, 2, 10, 15, 22].includes(h.day)) ||
    (h.month === 'Nisan' && [15, 21].includes(h.day)) ||
    is(h, 'Sivan', 6);
  if (wd === 6) { info.rest = true; info.label = 'שבת'; }
  if (yomTov) { info.rest = true; info.label = 'יום טוב'; }

  // ── ימי זיכרון וצום (לא שולחים) ──
  if (isYomHaShoah(dt)) { info.somber = true; info.label = 'יום השואה'; }
  if (atzmautOffset(addDays(dt, 1))) { info.somber = true; info.label = 'יום הזיכרון'; }
  if (isTishaBeAv(dt)) { info.somber = true; info.label = 'תשעה באב'; }
  if (info.rest || info.somber) return info;

  // ── ערבי חג ──
  const erev = (name) => { info.header = TEXT.erev(name); info.label = 'ערב ' + name; };
  if (is(h, 'Elul', 29)) erev('ראש השנה');
  else if (is(h, 'Tishri', 9)) { info.header = TEXT.erevYK; info.label = 'ערב יום כיפור'; }
  else if (is(h, 'Tishri', 14)) erev('סוכות');
  else if (is(h, 'Tishri', 21)) erev('שמחת תורה');
  else if (is(h, 'Nisan', 14)) erev('פסח');
  else if (is(h, 'Nisan', 20)) erev('שביעי של פסח');
  else if (is(h, 'Sivan', 5)) erev('שבועות');
  else if (is(h, 'Kislev', 24)) erev('חנוכה');
  // ── חגים וימים שמחים שבהם שולחים כרגיל ──
  else {
    const during = (name) => { info.header = TEXT.during(name); info.label = name; };
    if (h.month === 'Tishri' && h.day >= 16 && h.day <= 20) during('חול המועד סוכות');
    else if (h.month === 'Nisan' && h.day >= 16 && h.day <= 19) during('חול המועד פסח');
    else if (isChanukah(dt)) during('חנוכה');
    else if (isAdarPurim(h) && (h.day === 14 || h.day === 15)) during('פורים');
    else if (is(h, 'Shevat', 15)) during('ט"ו בשבט');
    else if (is(h, 'Iyar', 18)) during('ל"ג בעומר');
    else if (is(h, 'Av', 15)) during('ט"ו באב');
    else if (atzmautOffset(dt)) during('יום העצמאות');
  }

  // ── אירועי קניות (רק אם אין חג) ──
  if (!info.header) {
    const m = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    const ev = SHOPPING_EVENTS.find(e => e.month === m && e.day === d);
    if (ev) { info.header = ev.header; info.label = 'אירוע קניות'; }
    else if (m === 11) {
      // Black Friday = יום שישי שאחרי יום חמישי הרביעי בנובמבר
      const first = new Date(Date.UTC(dt.getUTCFullYear(), 10, 1, 12));
      const firstThu = 1 + ((4 - first.getUTCDay() + 7) % 7);
      const bf = firstThu + 21 + 1;
      if (d === bf) { info.header = TEXT.blackFriday; info.label = 'Black Friday'; }
      else if (d === bf + 3) { info.header = TEXT.cyberMonday; info.label = 'Cyber Monday'; }
    } else if (m === 12) {
      const first = new Date(Date.UTC(dt.getUTCFullYear(), 10, 1, 12));
      const bf = 1 + ((4 - first.getUTCDay() + 7) % 7) + 22;
      if (bf + 3 > 30 && d === bf + 3 - 30) { info.header = TEXT.cyberMonday; info.label = 'Cyber Monday'; }
    }
  }
  // ── יום שישי רגיל ──
  if (!info.header && wd === 5) { info.header = TEXT.friday; info.label = 'ערב שבת'; }
  return info;
}

// האם מותר לשלוח ברגע נתון? (שעות פעילות + שבת/חג/ימי זיכרון)
function canSend(date, startHour, endHour) {
  const p = israelParts(date);
  if (p.hour < startHour || p.hour >= endHour) return false;
  const today = dayDate(p.y, p.m, p.d);
  const t = dayInfo(today);
  if (t.rest || t.somber) return false;
  const tomorrow = dayInfo(addDays(today, 1));
  if (tomorrow.rest && p.hour >= 15) return false;    // ערב שבת/חג — עוצרים ב-15:00
  if (tomorrow.somber && p.hour >= 19) return false;  // ערב יום זיכרון/צום — עוצרים ב-19:00
  return true;
}

// מה מיוחד היום (לכותרת ההודעה)
function todayInfo(date) {
  const p = israelParts(date);
  return dayInfo(dayDate(p.y, p.m, p.d));
}

module.exports = { canSend, todayInfo, dayInfo, dayDate, israelParts, TZ };
