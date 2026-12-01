// מקבל אירועי צפייה וקליק מהאתר ושומר אותם ב-D1 (binding בשם DB).
// לא נשמרים IP, עוגיות או פרטים אישיים — רק מקור התנועה, המוצר שנלחץ ומזהה סשן אקראי.
const SOURCES = new Set(['instagram', 'facebook', 'tiktok', 'whatsapp', 'google', 'youtube', 'telegram', 'direct', 'other']);
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|monitor/i;
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

export async function ensureTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS events (
    ts INTEGER, day TEXT, type TEXT, src TEXT, ref TEXT, pid TEXT, niche TEXT, cat TEXT, sid TEXT, mobile INTEGER)`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS ev_day ON events(day)').run();
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return new Response(null, { status: 204 });
  const ua = request.headers.get('user-agent') || '';
  if (BOT.test(ua)) return new Response(null, { status: 204 });
  let e;
  try { e = JSON.parse(await request.text()); } catch (_) { return new Response(null, { status: 400 }); }
  const type = e.t === 'click' ? 'click' : e.t === 'view' ? 'view' : null;
  if (!type) return new Response(null, { status: 400 });
  const src = SOURCES.has(e.src) ? e.src : 'other';
  const now = Date.now();
  const day = new Date(now + 2 * 3600e3).toISOString().slice(0, 10); // יום לפי שעון ישראל (בקירוב)
  const run = () => env.DB.prepare('INSERT INTO events (ts, day, type, src, ref, pid, niche, cat, sid, mobile) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(now, day, type, src, clip(e.ref, 80), clip(e.pid, 24), clip(e.niche, 24), clip(e.cat, 24), clip(e.sid, 24), /Mobi|Android|iPhone/i.test(ua) ? 1 : 0).run();
  try { await run(); }
  catch (err) { await ensureTable(env.DB); await run(); }
  return new Response(null, { status: 204 });
}
