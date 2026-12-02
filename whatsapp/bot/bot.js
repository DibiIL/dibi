const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const { productImage, prepareImages } = require('./media');
const { compose } = require('./voice');
const qrcode = require('qrcode');
const fs = require('fs');
const { exec } = require('child_process');
const path = require('path');
const { canSend, todayInfo, TZ } = require('./holidays');
const catalog = require('./catalog');
const staticProducts = (() => { try { return require('./products'); } catch (e) { return []; } })();
// המוצרים מגיעים מהאתר (catalog.js) ומתרעננים לפני כל שימוש; products.js נשאר רק כגיבוי
let products = catalog.load(staticProducts);
const refresh = () => (products = catalog.load(staticProducts));
const keyOf = p => (p && (p.id || p.name)) || null;
// הגדרות מקומיות של השרת (לא ב-GitHub): local.json בתיקיית הבוט
const LOCAL = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'local.json'), 'utf8')); } catch (e) { return {}; } })();
const { withTracking, prepareLinks } = require('./afflinks');
const { opener, vary, shuffle } = require('./messages');

// ═══════════════════════════════════════
// ⚙️ שנה רק כאן
// ═══════════════════════════════════════
const GROUP_NAME   = '';   // שם הקבוצה בדיוק כמו בוואטסאפ — אם ממלאים, הבוט מתחיל לבד בלי פקודה
const ACTIVE_START = 9;    // משעה זו שולחים (שעון ישראל)
const ACTIVE_END   = 21;   // עד שעה זו שולחים
const MIN_GAP_MIN  = 180;  // מרווח מינימלי בין דילים, בדקות (3 שעות)
const MAX_GAP_MIN  = 300;  // מרווח מקסימלי בין דילים, בדקות (5 שעות)
const TRACKING_ID  = 'whatsapp'; // ה-Tracking ID מ-AliExpress Portals, בדיוק כפי שכתוב שם — כל לינק שנשלח יומר אליו
const SITE_URL     = 'https://dibi.co.il';   // קישור לאתר — מופיע בסוף כל דיל
const GROUP_INVITE = LOCAL.groupInvite || 'https://chat.whatsapp.com/DvEnXLhU2RY2DSl3z3tAzM';   // קישור הצטרפות לקבוצה (https://chat.whatsapp.com/...). אם ריק — הבוט מנסה לקחת אותו לבד מהקבוצה (צריך להיות מנהל בקבוצה)
const SEND_IMAGES  = true; // לצרף תמונת מוצר לכל דיל
// 📱 פקודות לבוט שולחים רק בצ׳אט שלך עם עצמך בוואטסאפ ("שלח הודעה לעצמך") — אף פעם לא בקבוצה. שלח שם !help
// הבוט בוחר זמן אקראי בין המינימום למקסימום, ולא שולח בלילה, בשבת, בחג ובימי זיכרון.

// ═══════════════════════════════════════
const STATE_FILE = path.join(__dirname, 'state.json');
let queue = [];          // סדר אקראי של המוצרים שנשארו לסבב הנוכחי (מזהי מוצרים)
let lastProduct = null;  // המוצר האחרון שנשלח
let lastOpener = null;   // שורת הפתיחה האחרונה (כדי לא לחזור עליה)
let groupId = null;
let paused = false;       // !stop עוצר את השליחה אבל זוכר את הקבוצה
let groupList = [];       // הקבוצות האחרונות שהוצגו (לבחירה לפי מספר)
let nextSendAt = null;   // מתי הדיל הבא (מילישניות)
let ticker = null;

// זיכרון בין הפעלות — הקבוצה, סדר המוצרים והזמן הבא נשמרים בקובץ state.json
function loadState() {
  try {
    const st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    // גרסה קודמת שמרה מספרי שורות — מתחילים סבב חדש לפי מזהי מוצרים
    queue = Array.isArray(st.queue) ? st.queue.filter(x => typeof x === 'string') : [];
    lastProduct = typeof st.lastProduct === 'string' ? st.lastProduct : null;
    lastOpener = st.lastOpener || null;
    groupId = st.groupId || null;
    paused = !!st.paused;
    nextSendAt = st.nextSendAt || null;
  } catch (e) {}
}
function saveState() {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify({ queue, lastProduct, lastOpener, groupId, paused, nextSendAt }, null, 2)); } catch (e) {}
}
loadState();

// המוצר הבא בתור. כשהסבב נגמר (או שרשימת המוצרים השתנתה) — מערבבים מחדש
function nextIndex() {
  refresh();
  const keys = products.map(keyOf);
  queue = queue.filter(k => keys.includes(k));
  if (!queue.length) queue = shuffle(keys.length, keys.indexOf(lastProduct)).map(i => keys[i]);
  return keys.indexOf(queue[0]);
}

// בשרת (לינוקס) אין מסך — הדפדפן רץ מוסתר, וה-QR מודפס בטרמינל
const IS_SERVER = process.platform !== 'win32';
const CHROME_PATH = '/usr/bin/google-chrome-stable';

const client = new Client({
  authStrategy: new LocalAuth(),
  webVersionCache: { type: 'none' },
  puppeteer: {
    headless: IS_SERVER,
    ...(IS_SERVER && fs.existsSync(CHROME_PATH) ? { executablePath: CHROME_PATH } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  }
});

// QR בדפדפן
client.on('qr', async qr => {
  if (IS_SERVER) {
    console.log('\n📱 סרוק עם WhatsApp → מכשירים מקושרים → קשר מכשיר:\n');
    console.log(await qrcode.toString(qr, { type: 'terminal', small: true }));
    return;
  }
  const imgData = await qrcode.toDataURL(qr);
  const html = `<html><body style="display:flex;align-items:center;justify-content:center;height:100vh;background:#fff;flex-direction:column;font-family:Arial">
    <h2>סרוק עם WhatsApp</h2>
    <img src="${imgData}" style="width:300px;height:300px"/>
    <p style="color:#666">WhatsApp → שלוש נקודות → מכשירים מקושרים → קשר מכשיר</p>
  </body></html>`;
  fs.writeFileSync('qr.html', html);
  exec('start qr.html');
  console.log('\n✅ נפתח QR בדפדפן — סרוק!\n');
});

client.on('ready', async () => {
  console.log('\n✅ הבוט מחובר!\n');
  if (!ticker) ticker = setInterval(tick, 30 * 1000);

  // אם כבר חיברת קבוצה בעבר — ממשיכים לבד, בלי שום פקודה
  if (groupId) {
    if (paused) {
      console.log('⏸️  הבוט בהשהיה. כדי להמשיך — שלח !start בצ׳אט שלך עם עצמך.\n');
    } else {
      console.log('▶️  ממשיך לשלוח לקבוצה שחוברה בפעם הקודמת.');
      if (!nextSendAt || nextSendAt < Date.now()) planNext(true);  // זמן ישן שעבר — מתזמנים מחדש
      printNext();
    }
    return;
  }

  // התחלה אוטומטית לפי GROUP_NAME, אחרת מחכים לבחירת קבוצה בצ׳אט הפרטי
  try {
    const groups = await getGroups();
    if (GROUP_NAME) {
      const g = groups.find(g => g.name.trim() === GROUP_NAME.trim());
      if (g) {
        console.log(`✅ נמצאה הקבוצה "${g.name}" — מתחיל לשלוח.`);
        await startDeals(g.id._serialized);
        return;
      }
      console.log(`⚠️ לא נמצאה קבוצה בשם "${GROUP_NAME}".`);
    }
  } catch (e) {
    console.log('⚠️ לא הצלחתי לקרוא את רשימת הקבוצות:', e.message);
  }
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📋 כדי לבחור קבוצה: פתח בוואטסאפ את הצ׳אט שלך עם עצמך ושלח שם  !start');
  console.log('   (אף אחד בקבוצה לא רואה את זה)');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
});

async function getGroups() {
  const chats = await Promise.race([
    client.getChats(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 60000)),
  ]);
  groupList = chats.filter(c => c.isGroup);
  return groupList;
}

// ── תזמון ──────────────────────────────────────────────
const allowed = (ms) => canSend(new Date(ms), ACTIVE_START, ACTIVE_END);
const rand = (min, max) => min + Math.random() * (max - min);

// קובע מתי הדיל הבא. soon=true → בהזדמנות הראשונה שמותר לשלוח
function planNext(soon) {
  let t = Date.now() + (soon ? 0 : rand(MIN_GAP_MIN, MAX_GAP_MIN) * 60000);
  if (!allowed(t)) {
    // מדלגים קדימה עד לחלון הבא שמותר (בוקר / מוצאי שבת וחג), ומוסיפים פיזור אקראי
    while (!allowed(t)) t += 15 * 60000;
    t += rand(5, 75) * 60000;
    while (!allowed(t)) t += 15 * 60000;
  }
  nextSendAt = Math.round(t);
  saveState();
}

function fmt(ms) {
  return new Date(ms).toLocaleString('he-IL', { timeZone: TZ, weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function printNext() {
  if (groupId && nextSendAt) console.log(`⏱️  הדיל הבא: ${fmt(nextSendAt)}\n`);
}

let sending = false;
async function tick() {
  if (!groupId || paused || !nextSendAt || sending || Date.now() < nextSendAt) return;
  sending = true;
  try {
    if (allowed(Date.now())) await sendDeal();
    planNext(false);
    printNext();
  } finally { sending = false; }
}

async function startDeals(id) {
  groupId = id;
  paused = false;
  if (allowed(Date.now())) {
    await sendDeal();
    planNext(false);
  } else {
    console.log('🌙 עכשיו לא שולחים (לילה / שבת / חג) — הדיל הראשון יישלח בחלון הבא.');
    planNext(true);
  }
  printNext();
}

// ── פקודות ─────────────────────────────────────────────
// פקודות מתקבלות רק בצ׳אט שלך עם עצמך ("שלח הודעה לעצמך"). התשובות נשלחות לאותו צ׳אט.
// פקודה שנשלחה בטעות בקבוצה לא מבוצעת, ונמחקת משם.
const HELP = [
  '🤖 *פקודות הבוט* (רק כאן, בצ׳אט עם עצמך):',
  '▶️ !start — הפעלה / המשך',
  '⏸️ !stop — השהיה',
  '⏭️ !next — שלח דיל עכשיו',
  'ℹ️ !status — מה הבא ומתי',
  '👥 !groups — רשימת הקבוצות, ואז !group 2 לבחירה',
  '📦 !products — רשימת המוצרים, ואז !send 3 לשליחת מוצר מסוים',
].join('\n');

// האם הפקודה נשלחה בצ׳אט שלך עם עצמך? וואטסאפ משתמש היום גם במזהי @lid,
// לכן משווים כמה מזהים אפשריים של "אני".
// המזהה הפנימי (@lid) של המספר שלך בוואטסאפ — נלמד מהלוג
const SELF_LID = String(LOCAL.selfLid || '');
let myIds = new Set(SELF_LID ? [SELF_LID] : []);
async function isSelfChat(msg, chatId) {
  if (chatId.endsWith('@g.us')) return false;
  const user = id => String(id || '').split('@')[0].split(':')[0];
  const me = client.info && client.info.wid;
  if (me) { myIds.add(user(me._serialized)); myIds.add(user(me.user)); }
  if (msg.from) myIds.add(user(msg.from));          // הודעה שלי → from הוא המזהה שלי
  if (myIds.has(user(chatId)) || myIds.has(user(msg.to))) return true;
  try {   // ספריות חדשות יודעות לתרגם @lid למספר טלפון
    if (typeof client.getContactLidAndPhone === 'function') {
      const r = await client.getContactLidAndPhone([chatId]);
      if (r && r.some(x => myIds.has(user(x.pn)) || myIds.has(user(x.lid)))) { myIds.add(user(chatId)); return true; }
    }
  } catch (e) {}
  try {
    const chat = await msg.getChat();
    if (myIds.has(user(chat.id && chat.id._serialized))) return true;
    const c = await chat.getContact();
    if (c && c.isMe) return true;
  } catch (e) {}
  return false;
}

async function listGroups() {
  const groups = await getGroups();
  if (!groups.length) return '⚠️ לא נמצאו קבוצות.';
  return '👥 *הקבוצות שלך:*\n' + groups.map((g, i) => `${i + 1}. ${g.name}`).join('\n') + '\n\nלבחירה שלח למשל: !group 1';
}

client.on('message_create', async msg => {
  if (!msg.fromMe) return; // רק הודעות שלך
  const raw = (msg.body || '').trim();
  if (!raw.startsWith('!')) return;

  // בהודעות ששלחת בעצמך, הצ׳אט נמצא ב-msg.to
  const chatId = msg.to || msg.from;
  const body = raw.toLowerCase();
  const say = async text => { console.log(`[${time()}] ↩️ ${text.split('\n')[0]}`); try { await client.sendMessage(chatId, text); } catch (e) {} };

  console.log(`[${time()}] ✉️ נקלטה פקודה "${raw}" | from=${msg.from} | to=${msg.to}`);
  if (!(await isSelfChat(msg, chatId))) {
    if (chatId.endsWith('@g.us')) {
      deleteCmd(msg);
      console.log(`[${time()}] ⚠️ פקודה נשלחה בקבוצה ולא בוצעה. פקודות שולחים רק בצ׳אט שלך עם עצמך.`);
    }
    return;
  }
  console.log(`[${time()}] 📩 פקודה: ${body}`);
  const arg = body.replace(/^!\S*?(?=\d|\s|$)/, '').trim();   // מה שבא אחרי שם הפקודה ("!send 3" / "!send3")
  const cmd = body.match(/^![a-z]+/)?.[0] || body;

  try {
    if (cmd === '!help') return say(HELP);

    if (cmd === '!groups') return say(await listGroups());

    if (cmd === '!group') {
      if (!groupList.length) await getGroups();
      const g = groupList[parseInt(arg, 10) - 1] || groupList.find(g => g.name.trim().toLowerCase() === arg);
      if (!g) return say('⚠️ לא מצאתי קבוצה כזו.\n\n' + await listGroups());
      await startDeals(g.id._serialized);
      return say(`✅ מחובר לקבוצה "${g.name}".\n⏱️ הדיל הבא: ${fmt(nextSendAt)}`);
    }

    if (cmd === '!start') {
      if (!groupId) return say('עוד לא נבחרה קבוצה.\n\n' + await listGroups());
      paused = false;
      if (!nextSendAt || nextSendAt < Date.now()) planNext(true); else saveState();
      return say(`▶️ הבוט פעיל.\n⏱️ הדיל הבא: ${fmt(nextSendAt)}`);
    }

    if (cmd === '!stop') {
      paused = true;
      saveState();
      return say('⏸️ הבוט בהשהיה. להמשך שלח !start');
    }

    if (cmd === '!next') {
      if (!groupId) return say('עוד לא נבחרה קבוצה. שלח !start');
      const name = await sendDeal();
      return say(name ? `✅ נשלח לקבוצה: ${name}` : '❌ השליחה נכשלה — פרטים בחלון הבוט.');
    }

    if (cmd === '!status') {
      const p = products[nextIndex()];
      const info = todayInfo(new Date());
      return say([
        `${!groupId ? '⚪ לא נבחרה קבוצה' : paused ? '⏸️ בהשהיה' : '🟢 פעיל'}`,
        `📦 המוצר הבא: ${p.name}`,
        `📅 היום: ${info.label || 'יום רגיל'}`,
        `⏱️ הדיל הבא: ${groupId && !paused && nextSendAt ? fmt(nextSendAt) : '—'}`,
      ].join('\n'));
    }

    if (cmd === '!products') { refresh(); return say('📦 *המוצרים:*\n' + products.map((p, i) => `${i + 1}. ${p.name}`).join('\n') + '\n\nלשליחה שלח למשל: !send 3'); }

    if (cmd === '!send') {
      if (!groupId) return say('עוד לא נבחרה קבוצה. שלח !start');
      refresh();
      const num = parseInt(arg, 10);
      if (isNaN(num) || num < 1 || num > products.length) return say(`⚠️ שלח מספר בין 1 ל-${products.length}. לרשימה: !products`);
      const name = await sendDeal(groupId, num - 1);
      return say(name ? `✅ נשלח לקבוצה: ${name}` : '❌ השליחה נכשלה — פרטים בחלון הבוט.');
    }

    return say('לא הכרתי את הפקודה.\n\n' + HELP);
  } catch (e) {
    return say('❌ שגיאה: ' + e.message);
  }
});

client.on('disconnected', async (reason) => {
  console.log('⚠️ התנתק (' + reason + ') — מתחבר מחדש...');
  try { await client.destroy(); } catch (e) {} // סוגר את הדפדפן הישן לפני פתיחה מחדש
  await wait(5000);
  startBot();
});

// הפעלה עם ניסיונות חוזרים — WhatsApp Web לפעמים מרענן את הדף באמצע הטעינה
async function startBot(attempt = 1) {
  try {
    await client.initialize();
  } catch (e) {
    console.log(`⚠️ ניסיון ${attempt} נכשל: ${e.message}`);
    try { await client.destroy(); } catch (_) {}
    if (attempt >= 5) { console.log('❌ לא הצלחתי להתחבר אחרי 5 ניסיונות.'); process.exit(1); }
    await wait(5000);
    return startBot(attempt + 1);
  }
}

// ── קישור הצטרפות לקבוצה ──
let inviteCache = { groupId: null, link: null };
async function getInviteLink(gid) {
  if (GROUP_INVITE) return GROUP_INVITE;
  if (inviteCache.groupId === gid && inviteCache.link) return inviteCache.link;
  try {
    const chat = await client.getChatById(gid);
    const code = await chat.getInviteCode();
    if (code) { inviteCache = { groupId: gid, link: 'https://chat.whatsapp.com/' + code }; return inviteCache.link; }
  } catch (e) {
    console.log(`[${time()}] ⚠️ לא הצלחתי לקבל קישור הצטרפות לקבוצה (צריך להיות מנהל, או למלא GROUP_INVITE): ${e.message}`);
  }
  return null;
}

// ── שורות הסיום של כל דיל: קבוצה + אתר ──
const CLOSER_RE = /^📲|^🎵 _Dibi/;
async function withFooter(text, gid) {
  const lines = text.replace(/\s+$/, '').split('\n');
  if (CLOSER_RE.test(lines[lines.length - 1] || '')) lines.pop();   // במקום שורת הסיום הישנה
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const invite = await getInviteLink(gid);
  const footer = [];
  if (invite) footer.push(`👥 *הצטרפו לקבוצת הדילים:*\n${invite}`);
  footer.push(`🌐 *כל הדילים באתר:*\n${SITE_URL}`);
  return lines.join('\n') + '\n\n' + footer.join('\n\n');
}

// ── שליחה עם תמונה (ואם אין תמונה — טקסט בלבד) ──
async function sendWithImage(to, p, text) {
  if (SEND_IMAGES) {
    try {
      const url = await productImage(p);
      if (url) {
        const media = await MessageMedia.fromUrl(url, { unsafeMime: true });
        await client.sendMessage(to, media, { caption: text });
        return true;
      }
    } catch (e) {
      console.log(`[${time()}] ⚠️ תמונה נכשלה (${e.message}) — שולח בלי תמונה`);
    }
  }
  await client.sendMessage(to, text);
  return false;
}

async function sendDeal(target, forcedIndex) {
  const to = target || groupId;
  if (!to) return;
  try {
    const idx = Number.isInteger(forcedIndex) ? forcedIndex : nextIndex();   // מוצר אקראי, בלי חזרות בתוך סבב
    const p = products[idx];
    const now = new Date();
    const info = todayInfo(now);
    const draft = compose(p, now, info, lastOpener);            // הדיל בסגנון רשמי (voice.js)
    const head = draft.opener;
    const tracked = await withTracking(draft.text, TRACKING_ID);  // לינק עם ה-Tracking ID של וואטסאפ
    if (!tracked.ok) console.log(`[${time()}] ⚠️ לא הצלחתי לעדכן Tracking ID (נשלח לינק השותפים של האתר): ${tracked.errors[0]}`);
    // אף פעם לא שולחים כתובת מוצר בלי עמלה: אם ההמרה נכשלה — לינק השותפים של האתר
    if (p.itemUrl && p.fallbackLink && tracked.text.includes(p.itemUrl)) tracked.text = tracked.text.split(p.itemUrl).join(p.fallbackLink);
    const text = await withFooter(tracked.text, to);
    const withImg = await sendWithImage(to, p, text);
    queue = queue.filter(k => k !== keyOf(p));
    lastProduct = keyOf(p);
    lastOpener = head;
    saveState();
    console.log(`[${time()}] ✅ נשלח: ${p.name}${withImg ? ' 🖼️' : ''}${info.label ? ' (' + info.label + ')' : ''}`);
    return p.name;
  } catch (e) {
    console.log(`[${time()}] ❌ שגיאה בשליחה: ${e.message}`);
  }
}

// מחיקת פקודה שנשלחה בטעות בקבוצה — לכולם
async function deleteCmd(msg) {
  await wait(1500);
  try {
    await Promise.race([
      msg.delete(true),
      new Promise((_, rej) => setTimeout(() => rej(new Error('המחיקה נתקעה (timeout)')), 10000)),
    ]);
    console.log(`[${time()}] 🗑️ הפקודה נמחקה מהקבוצה`);
  } catch (e) {
    console.log(`[${time()}] ⚠️ לא הצלחתי למחוק את הפקודה: ${e.message}`);
  }
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
function time() { return new Date().toLocaleTimeString('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }); }

prepareLinks(refresh(), TRACKING_ID)
  .catch(e => console.log('⚠️ בדיקת הלינקים נכשלה: ' + e.message))
  .then(() => SEND_IMAGES && prepareImages(products))
  .catch(e => console.log('⚠️ בדיקת התמונות נכשלה: ' + e.message));
// ── הגנה מקריסות ──────────────────────────────────────────
// WhatsApp Web מרענן לפעמים את הדף אחרי החיבור, והספרייה זורקת שגיאה כמו
// "detached Frame". במקום שהבוט ייסגר — סוגרים את הדפדפן ומתחברים מחדש.
let recovering = false;
const BROWSER_ERRORS = /detached Frame|Execution context|Target closed|Session closed|Protocol error|Navigating frame/i;
async function recover(err) {
  const msg = (err && err.message) || String(err);
  console.log(`[${time()}] ⚠️ שגיאה: ${msg}`);
  if (!BROWSER_ERRORS.test(msg)) return;   // שגיאה אחרת — רק רושמים, לא מפילים
  if (recovering) return;
  recovering = true;
  console.log(`[${time()}] 🔄 מתחבר מחדש בעוד 10 שניות...`);
  try { await client.destroy(); } catch (e) {}
  await wait(10000);
  recovering = false;
  startBot();
}
process.on('unhandledRejection', recover);
process.on('uncaughtException', recover);

startBot();
