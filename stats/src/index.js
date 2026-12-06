import { adminCss, adminHtml, adminJs } from "./admin-page.js";

const VISIT_GAP = 30 * 60_000;
const DAY = 86_400_000;
const MOSCOW = 3 * 3_600_000;
const PLATFORMS = new Set(["web", "pwa", "android"]);
// Visits of one student on several devices belong together; anonymous visits stay per device.
const PERSON = "CASE WHEN name <> '' THEN 'n:' || lower(name) || '|' || lower(grp) ELSE 'd:' || device END";

const moscowDay = (time) => new Date(time + MOSCOW).toISOString().slice(0, 10);

function clean(value, limit) {
  return typeof value === "string" ? value.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, limit) : "";
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean);
  return allowed.includes(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST", "Access-Control-Max-Age": "86400", Vary: "Origin" }
    : null;
}

export function parseVisit(text) {
  if (typeof text !== "string" || text.length > 2048) return null;
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const { device, platform, version } = body;
  if (typeof device !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(device)) return null;
  if (!PLATFORMS.has(platform) || typeof version !== "string" || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) return null;
  return { device, platform, version, name: clean(body.name, 120), grp: clean(body.group, 40) };
}

export async function recordVisit(db, visit, now) {
  const known = await db.prepare("SELECT last_at, name, grp FROM devices WHERE id = ?").bind(visit.device).first();
  const fresh = !known || now - known.last_at >= VISIT_GAP;
  const statements = [
    db.prepare(`INSERT INTO devices (id, platform, version, name, grp, first_at, last_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
      ON CONFLICT (id) DO UPDATE SET platform = excluded.platform, version = excluded.version,
        name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE devices.name END,
        grp = CASE WHEN excluded.grp <> '' THEN excluded.grp ELSE devices.grp END,
        last_at = excluded.last_at`)
      .bind(visit.device, visit.platform, visit.version, visit.name, visit.grp, now),
  ];
  // A report sent before the app loaded the profile keeps the student this device last reported.
  const sameStudent = !visit.name || visit.name === known?.name;
  const name = visit.name || known?.name || "";
  const grp = visit.grp || (sameStudent ? known?.grp || "" : "");
  if (fresh) {
    statements.push(db.prepare("INSERT INTO visits (device, at, day, platform, version, name, grp) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(visit.device, now, moscowDay(now), visit.platform, visit.version, name, grp));
  }
  // Signing in later names the visits this device made anonymously.
  if (visit.name) {
    statements.push(db.prepare("UPDATE visits SET name = ?, grp = CASE WHEN ? <> '' THEN ? ELSE grp END WHERE device = ? AND name = ''")
      .bind(visit.name, visit.grp, visit.grp, visit.device));
  }
  await db.batch(statements);
  return fresh;
}

export async function readStats(db, now) {
  const today = moscowDay(now);
  const since = moscowDay(now - 29 * DAY);
  const [totals, days, platforms, versions, groups, people, recent] = await db.batch([
    db.prepare(`SELECT
        (SELECT COUNT(DISTINCT ${PERSON}) FROM visits) AS people,
        (SELECT COUNT(*) FROM visits) AS visits,
        (SELECT COUNT(DISTINCT ${PERSON}) FROM visits WHERE day = ?1) AS today,
        (SELECT COUNT(*) FROM visits WHERE day = ?1) AS todayVisits,
        (SELECT COUNT(DISTINCT ${PERSON}) FROM visits WHERE at >= ?2) AS week,
        (SELECT COUNT(DISTINCT ${PERSON}) FROM visits WHERE at >= ?3) AS month,
        (SELECT COUNT(*) FROM (SELECT MIN(at) AS first FROM visits GROUP BY ${PERSON}) WHERE first >= ?2) AS newWeek,
        (SELECT MIN(at) FROM visits) AS since`).bind(today, now - 7 * DAY, now - 30 * DAY),
    db.prepare(`SELECT day, COUNT(*) AS visits, COUNT(DISTINCT ${PERSON}) AS people FROM visits
      WHERE day >= ? GROUP BY day ORDER BY day`).bind(since),
    db.prepare(`SELECT platform, COUNT(DISTINCT ${PERSON}) AS people, COUNT(*) AS visits FROM visits
      GROUP BY platform ORDER BY visits DESC`),
    db.prepare(`SELECT version, COUNT(*) AS devices FROM devices WHERE last_at >= ?
      GROUP BY version ORDER BY devices DESC LIMIT 12`).bind(now - 30 * DAY),
    db.prepare(`SELECT grp, COUNT(DISTINCT ${PERSON}) AS people, COUNT(*) AS visits, MAX(at) AS last FROM visits
      GROUP BY lower(grp) ORDER BY visits DESC LIMIT 300`),
    // The newest visit of each person supplies the name, group and version shown.
    db.prepare(`WITH marked AS (SELECT *, ${PERSON} AS person FROM visits),
      totals AS (SELECT person, MAX(at) AS last, MIN(at) AS first, COUNT(*) AS visits,
        COUNT(DISTINCT device) AS devices, GROUP_CONCAT(DISTINCT platform) AS platforms FROM marked GROUP BY person),
      latest AS (SELECT person, name, grp, version, ROW_NUMBER() OVER (PARTITION BY person ORDER BY at DESC, id DESC) AS position FROM marked)
      SELECT latest.name, latest.grp, latest.version, totals.last, totals.first, totals.visits, totals.devices, totals.platforms
      FROM totals JOIN latest ON latest.person = totals.person AND latest.position = 1
      ORDER BY totals.last DESC LIMIT 3000`),
    db.prepare("SELECT name, grp, platform, version, at FROM visits ORDER BY at DESC LIMIT 150"),
  ]);
  return {
    now, today,
    totals: totals.results[0],
    days: days.results, platforms: platforms.results, versions: versions.results,
    groups: groups.results, people: people.results, recent: recent.results,
  };
}

async function authorized(request, env) {
  const expected = env.ADMIN_TOKEN || "";
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (expected.length < 16 || !given) return false;
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

const pageHeaders = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-cache",
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const method = request.method;

    if (pathname === "/v") {
      const cors = corsHeaders(request, env);
      if (!cors) return new Response(null, { status: 403 });
      if (method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Headers": "Content-Type" } });
      if (method !== "POST") return new Response(null, { status: 405, headers: cors });
      const visit = parseVisit(await request.text());
      if (!visit) return new Response(null, { status: 400, headers: cors });
      await recordVisit(env.DB, visit, Date.now());
      return new Response(null, { status: 204, headers: cors });
    }

    if (pathname === "/api/stats" && method === "GET") {
      if (!await authorized(request, env)) return json({ error: "Неверный ключ доступа." }, 401);
      return json(await readStats(env.DB, Date.now()));
    }

    if (method === "GET" || method === "HEAD") {
      const files = {
        "/": [adminHtml, "text/html; charset=utf-8"],
        "/admin.js": [adminJs, "text/javascript; charset=utf-8"],
        "/admin.css": [adminCss, "text/css; charset=utf-8"],
      };
      if (pathname === "/healthz") return new Response("ok", { headers: { "Cache-Control": "no-store" } });
      const file = files[pathname];
      if (file) return new Response(method === "HEAD" ? null : file[0], { headers: { "Content-Type": file[1], ...pageHeaders } });
    }
    return new Response("Not found", { status: 404 });
  },
};
