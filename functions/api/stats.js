// סיכום התנועה לפי רשת חברתית. דורש ?key= שתואם למשתנה STATS_KEY בהגדרות הפרויקט ב-Cloudflare.
import { ensureTable } from './t.js';

const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (!env.STATS_KEY || url.searchParams.get('key') !== env.STATS_KEY) return json({ error: 'unauthorized' }, 401);
  if (!env.DB) return json({ error: 'no-db', message: 'מסד הנתונים DB עוד לא מחובר לפרויקט' }, 503);
  await ensureTable(env.DB);
  const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '30', 10) || 30, 1), 365);
  const since = Date.now() - days * 86400e3;
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then(r => r.results || []);

  const [bySource, byDay, topProducts, byCat, devices] = await Promise.all([
    q(`SELECT src,
         COUNT(DISTINCT sid) AS sessions,
         SUM(type='view') AS views,
         SUM(type='click') AS clicks,
         COUNT(DISTINCT CASE WHEN type='click' THEN sid END) AS clickingSessions
       FROM events WHERE ts >= ? GROUP BY src ORDER BY sessions DESC`, since),
    q(`SELECT day, src, COUNT(DISTINCT sid) AS sessions, SUM(type='click') AS clicks
       FROM events WHERE ts >= ? GROUP BY day, src ORDER BY day`, since),
    q(`SELECT pid, niche, cat, COUNT(*) AS clicks FROM events WHERE ts >= ? AND type='click' AND pid IS NOT NULL
       GROUP BY pid ORDER BY clicks DESC LIMIT 15`, since),
    q(`SELECT cat, SUM(type='click') AS clicks FROM events WHERE ts >= ? AND cat IS NOT NULL GROUP BY cat ORDER BY clicks DESC`, since),
    q(`SELECT mobile, COUNT(DISTINCT sid) AS sessions FROM events WHERE ts >= ? GROUP BY mobile`, since),
  ]);
  return json({ days, generated: new Date().toISOString(), bySource, byDay, topProducts, byCat, devices });
}
