import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { normalizeGradeAverage, normalizeGrades } from "../docs/grades.js";
import { reportMmisReachability } from "./mmis-probe.mjs";
import { fetchStudentJournal, journalYear } from "./mmis-journal.mjs";
import {
  accessExpiresAt, browserSessionCodec, readCookie, REMEMBER_TTL, validFingerprint, validMmisToken,
} from "./browser-session.mjs";

const STATE_COOKIE = "__Host-diary-oauth";
const SESSION_COOKIE = "__Host-diary-session";
const STATE_TTL = 300;
const SESSION_TTL = 1800;
const APK_RESULT_TTL = 120;
const MAX_ACTIVE = 2000;
const MAX_EXPORT = 2_000_000;
const MAX_LOGS = 200;
const CATALOG_TTL = 6 * 60 * 60 * 1000;
const catalogTypes = { group: "Group", teacher: "Teacher", room: "Aud" };
const viewTypes = { group: "Group", teacher: "Teacher", prepod: "PrepodLine", room: "AudLine" };
const monitored = new Map([
  ["/api/mmis/grades", "gradebook"], ["/api/mmis/schedule", "schedule"], ["/api/mmis/average", "average"],
  ["/api/mmis/journal", "attendance"],
]);
const normalizedLogin = (value) => typeof value === "string" ? value.trim().toLowerCase() : "";
const callbackPath = "/auth/mmis/callback";
const apkStart = "/auth/mmis/apk/start";
const apkReturn = "io.github.lolososka.diary://mmis/return";
const adminLoginPath = "/auth/mmis/start?provider=eatk&reauth=1&next=admin";
const keyPattern = /^[a-f0-9]{64}$/;
const site = new URL("../docs/", import.meta.url);
const files = new Map([
  ["/index.html", "text/html; charset=utf-8"],
  ["/app.js", "text/javascript; charset=utf-8"],
  ["/sync.js", "text/javascript; charset=utf-8"],
  ["/grades.js", "text/javascript; charset=utf-8"],
  ["/grade-report.js", "text/javascript; charset=utf-8"],
  ["/schedule.js", "text/javascript; charset=utf-8"],
  ["/college-groups.js", "text/javascript; charset=utf-8"],
  ["/style.css", "text/css; charset=utf-8"],
  ["/sw.js", "text/javascript; charset=utf-8"],
  ["/manifest.webmanifest", "application/manifest+json"],
  ["/assets/diary.svg", "image/svg+xml"],
  ["/assets/icons.svg", "image/svg+xml"],
  ["/assets/diary-192.png", "image/png"],
  ["/assets/diary-512.png", "image/png"],
  ["/assets/manrope-cyrillic.woff2", "font/woff2"],
  ["/assets/manrope-latin.woff2", "font/woff2"],
]);

function httpsOrigin(value, name) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error(name + " must be an HTTPS origin.");
  return url.origin;
}

function exportUrl(path, origin) {
  if (path == null || path === "") return;
  if (typeof path !== "string" || !path.startsWith("/"))
    throw new Error(
      "Export must be an authorized path on the provider origin.",
    );
  const url = new URL(path, origin);
  if (
    url.origin !== origin ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error(
      "Export must be an authorized path on the provider origin.",
    );
  return url;
}

function providerConfig(entry) {
  if (!entry || typeof entry !== "object")
    throw new Error("Missing MMIS provider configuration.");
  const { id, name, clientId, clientSecret, csvPath, gradesPath } = entry;
  if (
    typeof id !== "string" ||
    !/^[a-z0-9-]{1,48}$/.test(id) ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 100
  )
    throw new Error("Invalid MMIS provider ID or name.");
  if (entry.mode === "password") {
    if (entry.origin !== "http://82.194.246.66" || id !== "eatk")
      throw new Error("Password mode is limited to the EATK MMIS host.");
    return { id, name: name.trim(), origin: entry.origin, mode: "password" };
  }
  const origin = httpsOrigin(entry.origin, "MMIS provider origin");
  if (
    typeof clientId !== "string" ||
    !clientId.trim() ||
    typeof clientSecret !== "string" ||
    !clientSecret.trim()
  )
    throw new Error("Missing MMIS OAuth client credentials.");
  const csv = exportUrl(csvPath, origin);
  const grades = exportUrl(gradesPath, origin);
  return { id, name: name.trim(), origin, clientId, clientSecret, csv, grades, mode: "oauth" };
}

function configFor(settings) {
  const renderOrigin =
    settings.RENDER === "true" ? settings.RENDER_EXTERNAL_URL : undefined;
  const publicOrigin = httpsOrigin(
    settings.DIARY_ORIGIN || renderOrigin,
    "DIARY_ORIGIN",
  );
  let entries;
  try {
    entries = JSON.parse(settings.MMIS_PROVIDERS || "[]");
  } catch {
    throw new Error("MMIS_PROVIDERS is not valid JSON.");
  }
  const minimum = settings.DIARY_ALLOW_UNCONFIGURED === "true" ? 0 : 1;
  if (
    !Array.isArray(entries) ||
    entries.length < minimum ||
    entries.length > 50
  )
    throw new Error("Configure between one and 50 MMIS providers.");
  const providers = new Map();
  for (const entry of entries) {
    const provider = providerConfig(entry);
    if (providers.has(provider.id))
      throw new Error("Duplicate MMIS provider ID.");
    providers.set(provider.id, provider);
  }
  if ([...providers.values()].some((provider) => provider.mode === "password") &&
      (!settings.DIARY_SCOPE_SECRET || settings.DIARY_SCOPE_SECRET.length < 32))
    throw new Error("DIARY_SCOPE_SECRET must be at least 32 characters.");
  const adminOwner = (settings.DIARY_ADMIN_OWNER || "").trim();
  if (adminOwner && (!/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(adminOwner) ||
      providers.get("eatk")?.mode !== "password"))
    throw new Error("DIARY_ADMIN_OWNER requires a valid EATK owner verifier.");
  return { publicOrigin, providers, adminOwner, scopeSecret: settings.DIARY_SCOPE_SECRET };
}

function cookie(name, value, maxAge) {
  return (
    name +
    "=" +
    value +
    "; Path=/; Max-Age=" +
    maxAge +
    "; Secure; HttpOnly; SameSite=Lax"
  );
}

function cookieValue(request, name) {
  const value = readCookie(request, name);
  return keyPattern.test(value) ? value : "";
}

function apkSessionId(req) {
  return /^Diary ([a-f0-9]{64})$/.exec(req.headers.authorization || "")?.[1] || "";
}

function freshKey() {
  return randomBytes(32).toString("hex");
}

function activeRecord(records, key) {
  const now = Date.now();
  for (const [id, record] of records) {
    if (record.expiresAt <= now) records.delete(id);
  }
  return records.get(key);
}

function reply(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type });
  res.end(body);
}

function json(res, status, value) {
  reply(res, status, JSON.stringify(value), "application/json; charset=utf-8");
}

function redirect(res, destination) {
  res.writeHead(303, { Location: destination });
  res.end();
}

function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

function studentText(value, limit) {
  return typeof value === "string" ? value.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, limit) : "";
}

function adminEntryPage(res, status, message, headOnly = false) {
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  return reply(res, status, headOnly ? "" : `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Админ-панель Diary</title><link rel="stylesheet" href="/style.css">
<main class="app"><h1>Админ-панель Diary</h1><p>${htmlEscape(message)}</p>
<div class="actions"><a class="primary web-login" href="${htmlEscape(adminLoginPath)}">Войти в ММИС для панели</a>
<a class="secondary web-login" href="/">Открыть Diary</a></div></main></html>`, "text/html; charset=utf-8");
}

function passwordPage(res, state, provider, notice = "", otp = false) {
  // Native form submissions need their same-origin Origin header to pass the login check.
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  return reply(res, 200, `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#101010">
<title>Вход в ММИС · Diary</title><style>
:root{color-scheme:dark;background:#101010;color:#f4f4f4;font:16px system-ui}
body{max-width:28rem;padding:clamp(1rem,6vw,2rem);margin:clamp(1.5rem,10vh,5rem) auto;line-height:1.5}
main{background:#1b1b1b;border:1px solid #343434;border-radius:22px;padding:clamp(1rem,6vw,1.8rem)}
h1{font-size:clamp(1.4rem,5vw,1.85rem);line-height:1.2;margin:.2rem 0 .7rem}
p{color:#b4b4b4;font-size:.88rem;margin:.5rem 0 1rem}
[role=alert]{color:#ff9797}
label{display:block;margin:1rem 0}
input{display:block;width:100%;box-sizing:border-box;margin-top:.35rem;padding:.7rem;font:inherit;border:1px solid #464646;border-radius:10px;background:#101010}
button{width:100%;padding:.75rem;border:0;border-radius:12px;background:#f4f4f4;color:#101010;font:600 1rem system-ui;cursor:pointer}
a{display:inline-block;margin-top:1rem;color:#c6d6ef}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid #9aceff;outline-offset:3px}
</style><main><h1>Вход в ММИС</h1><p>${htmlEscape(provider.name)}</p>
<p>Пароль передаётся от Diary к Render по HTTPS, затем от Render к ММИС по HTTP.</p>
${notice ? `<p role="alert">${htmlEscape(notice)}</p>` : ""}
<form method="post" action="/auth/mmis/password" autocomplete="on">
<input type="hidden" name="state" value="${state}">
<label>Логин<input name="username" type="text" autocomplete="username" required maxlength="200"></label>
<label>Пароль<input name="password" type="password" autocomplete="current-password" required maxlength="200"></label>
${otp ? '<label>Код подтверждения<input name="otp" inputmode="numeric" autocomplete="one-time-code" required maxlength="20"></label>' : ""}
<button type="submit">Войти</button></form><a href="/">Назад в Diary</a></main></html>`, "text/html; charset=utf-8");
}

async function boundedRequest(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request exceeds limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

function mmisGradebook(result) {
  if (result?.state !== 1 || !Array.isArray(result?.data?.zachBook))
    throw new Error("Invalid MMIS gradebook.");
  const rows = result.data.zachBook;
  if (rows.length > 2000) throw new Error("MMIS gradebook exceeds limit.");
  const subjects = new Map();
  for (const row of rows) {
    if (typeof row?.dis !== "string") continue;
    const number = Number(row.markNumber);
    const numeric = Number.isInteger(number) && number >= 2 && number <= 5;
    const label = typeof row.mark === "string" ? row.mark.trim().slice(0, 40) : "";
    if (!numeric && (!label || /^[-–—0]+$/.test(label))) continue;
    const key = row.dis.trim().slice(0, 160);
    if (!key) continue;
    let date = null;
    if (typeof row.date === "string" && row.date.trim()) {
      const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(row.date.trim());
      const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(row.date.trim());
      const candidate = match ? `${match[3]}-${match[2]}-${match[1]}` : iso?.[1];
      if (candidate) {
        const parsed = new Date(candidate + "T12:00:00Z");
        if (Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === candidate) date = candidate;
      }
    }
    const teacher = typeof row.teacherName === "string" ? row.teacherName.trim().slice(0, 160) : "";
    const kind = typeof row.controlForm === "string" ? row.controlForm.trim().slice(0, 80) : "";
    if (!subjects.has(key)) subjects.set(key, { subject: key, teacher, marks: [] });
    subjects.get(key).marks.push({
      value: numeric ? number : null,
      label,
      date,
      kind,
      teacher,
      course: row.course,
      semester: row.sem,
      session: row.session,
    });
  }
  return normalizeGrades([...subjects.values()]);
}

function apkLanding(res, title) {
  res.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  return reply(res, 200, `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><h1>${title}</h1>
<p><a href="${apkReturn}">Вернуться в Diary</a></p></html>`, "text/html; charset=utf-8");
}

async function boundedBody(response, limit) {
  if (Number(response.headers.get("content-length")) > limit || !response.body)
    throw new Error("Invalid upstream response size.");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Upstream response exceeds limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function mmisSchedule(result) {
  const rows = result?.data?.rasp;
  if (result?.state !== 1 || result.data.isCyclicalSchedule || !Array.isArray(rows) || rows.length > 3000)
    throw new Error("MMIS did not return a dated schedule.");
  const field = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";
  let group = field(result.data.info?.group?.name, 40);
  const lessons = [];
  const calendarEvents = [];
  for (const row of rows) {
    if (!row) continue;
    group ||= field(row.группа, 40);
    const date = field(row.дата, 10) || field(row.датаНачала, 10);
    const number = Number(row.номерЗанятия);
    const name = field(row.дисциплина, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) continue;
    const timestamp = new Date(date + "T00:00:00.000Z");
    if (!Number.isFinite(+timestamp) || timestamp.toISOString().slice(0, 10) !== date) continue;
    const topic = field(row.тема, 100);
    const room = field(row.аудитория, 40);
    const start = field(row.начало, 5) || field(row.датаНачала, 16).slice(11);
    const end = field(row.конец, 5) || field(row.датаОкончания, 16).slice(11);
    const semester = Number(row.код_Семестра);
    const entry = { date, name, room, start, end, ...(topic ? { topic } : {}),
      ...(semester === 1 || semester === 2 ? { semester } : {}) };
    if (row.элементГрафика) {
      calendarEvents.push(entry);
      continue;
    }
    if (!Number.isInteger(number) || number < 1 || number > 12) continue;
    lessons.push({
      ...entry, number,
      teacher: field(row.фиоПреподавателя, 100) || field(row.преподаватель, 100),
      replacement: row.замена === true,
    });
  }
  return { group, lessons, ...(calendarEvents.length ? { calendarEvents } : {}) };
}

// The public MMIS lists of groups, teachers and rooms, in the shape the Android app uses.
function mmisCatalog(result, kind) {
  const rows = result?.data;
  if (result?.state !== 1 || !Array.isArray(rows) || rows.length > 2000)
    throw new Error("MMIS did not return a schedule list.");
  const field = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";
  const items = [];
  for (const row of rows) {
    const id = Number(row?.id);
    const name = field(row?.name, 100);
    if (!Number.isInteger(id) || id === 0 || Math.abs(id) > 2147483647 || !name) continue;
    const source = kind === "teacher" && row.idFromRasp === true ? "prepod" : kind;
    const course = Number(row.kurs);
    const detail = kind !== "group" ? "" : [field(row.facul, 40),
      Number.isInteger(course) && course > 0 && course < 10 ? course + " курс" : ""].filter(Boolean).join(" · ");
    items.push({ id, name, source, ...(detail ? { detail } : {}) });
  }
  return items;
}

async function fetchUpstream(address, accept, accessToken) {
  const headers = { Accept: accept };
  if (accessToken) headers.Authorization = "Bearer " + accessToken;
  return fetch(address, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
}

function mmisSessionRequest(session, path) {
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: `Bearer ${session.token}`,
    Cookie: [`authToken=${encodeURIComponent(session.token)}`,
      `refreshToken=${encodeURIComponent(session.refreshToken || "")}`].join("; "),
  };
  if (session.fingerprint) headers.fp = session.fingerprint;
  return fetch(new URL(path, session.provider.origin), {
    method: "POST", headers, body: "{}", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
}

async function renewBrowserToken(session, previousToken) {
  if (session.token !== previousToken) return true;
  if (!session.remembered || !session.refreshToken) return false;
  if (!session.refreshing) {
    session.refreshing = (async () => {
      const response = await mmisSessionRequest(session, "/api/Auth/UpdateToken");
      if (response.status === 401 || response.status === 403) return false;
      if (!response.ok) throw new Error("MMIS could not renew the session.");
      const result = JSON.parse((await boundedBody(response, 65_536)).toString("utf8"));
      const data = result?.data || result;
      if (!validMmisToken(data?.token)) return false;
      session.token = data.token;
      session.accessExpiresAt = accessExpiresAt(data.token);
      if (validMmisToken(data.refreshToken)) session.refreshToken = data.refreshToken;
      return true;
    })().finally(() => { session.refreshing = null; });
  }
  return session.refreshing;
}

async function fetchForSession(session, destination, accept) {
  const previous = session.token;
  const expired = session.accessExpiresAt && session.accessExpiresAt <= Date.now() && session.refreshToken;
  if (expired && !await renewBrowserToken(session, previous)) return new Response(null, { status: 401 });
  const token = session.token;
  const response = await fetchUpstream(destination, accept, token);
  if (expired || response.status !== 401 || !await renewBrowserToken(session, token)) return response;
  await response.body?.cancel();
  return fetchUpstream(destination, accept, session.token);
}

export function createDiaryServer(settings) {
  const cfg = configFor(settings);
  const studyAiKey = settings.DIARY_OPENAI_API_KEY?.trim();
  const studyAiModel = settings.DIARY_OPENAI_MODEL?.trim() || "gpt-4.1-mini";
  let studyAiDay = "";
  let studyAiRequests = 0;
  const callback = new URL(callbackPath, cfg.publicOrigin).href;
  const pending = new Map();
  const apkLaunches = new Map();
  const apkResults = new Map();
  const sessions = new Map();
  const revoked = new Map();
  const remembered = browserSessionCodec(cfg);
  const events = [];
  const totals = { logins: 0, requests: 0, errors: 0 };
  const startedAt = new Date().toISOString();
  const catalogs = new Map();
  // The lists are public and change rarely, so one copy serves everyone for a few hours.
  function scheduleCatalog(provider, kind) {
    const year = journalYear();
    const cached = catalogs.get(kind);
    if (cached?.year === year && cached.expiresAt > Date.now()) return cached.items;
    const items = (async () => {
      const url = new URL(`/api/rasp${catalogTypes[kind]}list`, provider.origin);
      url.searchParams.set("year", `${year}-${year + 1}`);
      const response = await fetchUpstream(url, "application/json");
      if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) {
        await response.body?.cancel();
        throw new Error("MMIS schedule list unavailable.");
      }
      return mmisCatalog(JSON.parse((await boundedBody(response, 1_000_000)).toString("utf8")), kind);
    })();
    catalogs.set(kind, { year, expiresAt: Date.now() + CATALOG_TTL, items });
    items.catch(() => {
      if (catalogs.get(kind)?.items === items) catalogs.delete(kind);
    });
    return items;
  }
  function recordEvent(kind, status, elapsed) {
    events.push({ kind, status, ms: Math.round(elapsed), at: new Date().toISOString() });
    if (events.length > MAX_LOGS) events.shift();
  }
  function isOwnerLogin(username) {
    if (!cfg.adminOwner) return false;
    const [salt, expected] = cfg.adminOwner.split(":");
    const actual = createHash("sha256").update(salt + "\0" + normalizedLogin(username)).digest("hex");
    return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  }
  const adminProof = (subjectId) => createHmac("sha256", cfg.scopeSecret)
    .update(JSON.stringify(["diary:admin:v1", cfg.adminOwner, subjectId])).digest("hex");
  function isAdmin(session) {
    return Boolean(cfg.adminOwner && session?.provider.id === "eatk" && !session.apk &&
      session.adminProof && timingSafeEqual(Buffer.from(session.adminProof), Buffer.from(adminProof(session.subjectId))));
  }

  function getSession(req, id, isApk) {
    if (!id) return null;
    const active = activeRecord(sessions, id);
    if (active) return active.apk === isApk ? active : null;
    if (isApk || activeRecord(revoked, id) || sessions.size >= MAX_ACTIVE) return null;
    const restored = remembered.open(id, req);
    if (restored) sessions.set(id, restored);
    return restored;
  }

  function removeSession(id, session) {
    sessions.delete(id);
    if (session?.remembered) revoked.set(id, { expiresAt: session.expiresAt });
  }

  const clearRemembered = () => remembered.parts.map((name) => cookie(name, "", 0));
  const clearBrowserSession = () => [cookie(SESSION_COOKIE, "", 0), ...clearRemembered()];
  function rememberedCookies(id, session) {
    const entries = remembered.seal(id, session);
    if (!entries) return null;
    const seconds = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000));
    return entries.map(([name, value]) => cookie(name, value, value ? seconds : 0));
  }
  function writeNewSessionCookies(req, res, id, session) {
    if (!session.remembered) return;
    const cookieSession = remembered.open(id, req);
    if (cookieSession?.token !== session.token || cookieSession?.refreshToken !== session.refreshToken)
      res.setHeader("Set-Cookie", rememberedCookies(id, session) || clearRemembered());
  }

  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const { pathname, searchParams } = new URL(req.url, cfg.publicOrigin);
      const method = req.method;
      if (pathname === "/healthz" && method === "GET")
        return reply(res, 200, "ok");
      if (pathname === "/auth/mmis/apk/prepare" && method === "POST") {
        if (!cfg.providers.size)
          return reply(res, 503, "Вход через ММИС пока не подключён.");
        const provider = cfg.providers.get(searchParams.get("provider"));
        const challenge = req.headers["x-diary-challenge"];
        if (!provider || typeof challenge !== "string" || !keyPattern.test(challenge))
          return reply(res, 400, "Неверные данные для входа в Diary.");
        activeRecord(apkLaunches, "");
        if (apkLaunches.size >= MAX_ACTIVE)
          return reply(res, 503, "Попробуй войти позже.");
        const launch = freshKey();
        apkLaunches.set(launch, {
          provider,
          challenge,
          expiresAt: Date.now() + STATE_TTL * 1000,
        });
        return json(res, 200, { launch });
      }

      if (pathname === "/auth/mmis/apk/redeem" && method === "POST") {
        const verifier = req.headers["x-diary-verifier"];
        if (typeof verifier !== "string" || !keyPattern.test(verifier))
          return reply(res, 400, "Неверные данные для входа в Diary.");
        const challenge = createHash("sha256").update(verifier).digest("hex");
        const result = activeRecord(apkResults, challenge);
        if (!result) return reply(res, 404, "Вход в ММИС ещё не завершён.");
        const previous = apkSessionId(req);
        const old = activeRecord(sessions, previous);
        if (old?.apk) sessions.delete(previous);
        if (sessions.size >= MAX_ACTIVE)
          return reply(res, 503, "Попробуй войти позже.");
        apkResults.delete(challenge);
        const session = freshKey();
        sessions.set(session, {
          ...result,
          apk: true,
          expiresAt: Date.now() + SESSION_TTL * 1000,
        });
        return json(res, 200, { session });
      }

      if ((pathname === "/auth/mmis/start" || pathname === apkStart) && method === "GET") {
        if (!cfg.providers.size)
          return reply(res, 503, "Вход через ММИС пока не подключён.");
        const launch = searchParams.get("launch");
        const apk = pathname === apkStart ? activeRecord(apkLaunches, launch) : null;
        if (pathname === apkStart && !apk)
          return reply(res, 400, "Начни вход заново в приложении Diary.");
        const provider = apk?.provider || cfg.providers.get(searchParams.get("provider"));
        if (!provider)
          return reply(res, 400, "Выбери учебное заведение в Diary.");
        if (!apk && !searchParams.has("reauth") && getSession(req, cookieValue(req, SESSION_COOKIE), false))
          return redirect(res, "/");
        const browser = cookieValue(req, STATE_COOKIE);
        activeRecord(pending, browser);
        if (pending.size >= MAX_ACTIVE)
          return reply(res, 503, "Попробуй войти позже.");
        if (apk) apkLaunches.delete(launch);
        if (browser) pending.delete(browser);
        const id = freshKey();
        const state = freshKey();
        pending.set(id, {
          state,
          provider,
          apkChallenge: apk?.challenge,
          returnToAdmin: !apk && provider.id === "eatk" && searchParams.get("next") === "admin",
          attempts: 0,
          expiresAt: Date.now() + STATE_TTL * 1000,
        });
        res.setHeader("Set-Cookie", cookie(STATE_COOKIE, id, STATE_TTL));
        if (provider.mode === "password")
          return passwordPage(res, state, provider);
        const authorize = new URL("/WebApp/", provider.origin);
        const params = new URLSearchParams({
          client_id: provider.clientId,
          redirect_uri: callback,
          state,
        });
        authorize.hash = "/Authorize?" + params.toString();
        return redirect(res, authorize.href);
      }

      if (pathname === "/auth/mmis/password" && method === "POST") {
        if (req.headers.origin && req.headers.origin !== cfg.publicOrigin)
          return reply(res, 403, "Источник запроса недопустим.");
        if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers["content-type"] || ""))
          return reply(res, 415, "Неверный формат входа.");
        const id = cookieValue(req, STATE_COOKIE);
        const record = activeRecord(pending, id);
        if (!record || record.provider.mode !== "password")
          return reply(res, 400, "Начни вход заново в Diary.");
        if (++record.attempts > 5)
          return reply(res, 429, "Слишком много попыток. Начни вход заново.");
        const form = new URLSearchParams(await boundedRequest(req, 4096));
        const state = form.get("state") || "";
        if (!keyPattern.test(state) ||
            !timingSafeEqual(Buffer.from(state), Buffer.from(record.state)))
          return reply(res, 403, "Неверный код входа.");
        const username = form.get("username") || "";
        const password = form.get("password") || "";
        const otp = form.get("otp") || "";
        if (!username || username.length > 200 || !password || password.length > 200 || otp.length > 20)
          return passwordPage(res, state, record.provider, "Проверь поля входа.");
        if (!record.fingerprint) {
          const fpResponse = await fetchUpstream(
            new URL("/api/UserInfo/Devices/RandomIdentity", record.provider.origin),
            "application/json",
          );
          if (!fpResponse.ok) return reply(res, 502, "ММИС не выдал идентификатор устройства.");
          const fpData = JSON.parse((await boundedBody(fpResponse, 4096)).toString("utf8"));
          record.fingerprint = fpData?.data?.randomIdentity;
        }
        const fingerprint = record.fingerprint;
        if (!validFingerprint(fingerprint))
          return reply(res, 502, "ММИС не выдал идентификатор устройства.");
        const loginResponse = await fetch(new URL("/api/tokenauth", record.provider.origin), {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", fp: fingerprint },
          body: JSON.stringify({ userName: username, password, fingerprint, otpCode: otp || undefined, redirect: false }),
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        const login = JSON.parse((await boundedBody(loginResponse, 65_536)).toString("utf8"));
        if (login?.data?.require2FA)
          return passwordPage(res, state, record.provider, "Введи код подтверждения и повтори вход.", true);
        const token = login?.data?.accessToken;
        if (!loginResponse.ok || login?.state !== 1 || !validMmisToken(token))
          return passwordPage(res, state, record.provider, "ММИС отклонил логин или пароль.");
        const infoResponse = await fetchUpstream(
          new URL("/api/tokenauth", record.provider.origin), "application/json", token,
        );
        if (!infoResponse.ok) return reply(res, 502, "ММИС не подтвердил профиль студента.");
        const info = JSON.parse((await boundedBody(infoResponse, 65_536)).toString("utf8"));
        const subjectId = info?.data?.user?.userID;
        if (info?.state !== 1 || !Number.isSafeInteger(subjectId) || subjectId >= 0)
          return reply(res, 403, "Войти может только студент.");
        pending.delete(id);
        res.setHeader("Set-Cookie", cookie(STATE_COOKIE, "", 0));
        const scope = remembered.scopeFor(record.provider, subjectId);
        const account = { provider: record.provider, scope, subjectId, token };
        if (record.apkChallenge) {
          activeRecord(apkResults, "");
          if (apkResults.size >= MAX_ACTIVE) return reply(res, 503, "Попробуй войти позже.");
          apkResults.set(record.apkChallenge, { ...account, expiresAt: Date.now() + APK_RESULT_TTL * 1000 });
          return apkLanding(res, "ММИС подтвердил вход");
        }
        const previous = cookieValue(req, SESSION_COOKIE);
        removeSession(previous, getSession(req, previous, false));
        if (sessions.size >= MAX_ACTIVE) return reply(res, 503, "Попробуй войти позже.");
        const sessionId = freshKey();
        const refreshToken = validMmisToken(login.data.refreshToken) ? login.data.refreshToken : "";
        const knownExpiry = accessExpiresAt(token);
        const limit = Date.now() + REMEMBER_TTL * 1000;
        const expiresAt = !refreshToken && knownExpiry ? Math.min(knownExpiry, limit) : limit;
        const session = { ...account, apk: false, expiresAt, refreshToken, fingerprint, accessExpiresAt: knownExpiry };
        if (record.provider.id === "eatk" && isOwnerLogin(username))
          session.adminProof = adminProof(subjectId);
        const persistent = rememberedCookies(sessionId, session);
        session.remembered = Boolean(persistent);
        if (!persistent) session.expiresAt = Date.now() + SESSION_TTL * 1000;
        sessions.set(sessionId, session);
        totals.logins++;
        recordEvent("login", 303, 0);
        const seconds = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000));
        res.setHeader("Set-Cookie", [cookie(STATE_COOKIE, "", 0), cookie(SESSION_COOKIE, sessionId, seconds),
          ...(persistent || clearRemembered())]);
        return redirect(res, record.returnToAdmin ? "/admin" : "/");
      }

      if (pathname === callbackPath && method === "GET") {
        const id = cookieValue(req, STATE_COOKIE);
        const record = activeRecord(pending, id);
        const state = searchParams.get("state") || "";
        if (
          !record ||
          !keyPattern.test(state) ||
          !timingSafeEqual(Buffer.from(state), Buffer.from(record.state))
        )
          return reply(
            res,
            400,
            "Сеанс входа истёк. Начни вход в Diary заново.",
          );
        pending.delete(id);
        const expiredState = cookie(STATE_COOKIE, "", 0);
        res.setHeader("Set-Cookie", expiredState);
        if (searchParams.has("error"))
          return record.apkChallenge
            ? apkLanding(res, "Вход в ММИС отменён")
            : redirect(res, "/?mmis=cancelled");
        const code = searchParams.get("code");
        if (!code || code.length > 2000)
          return reply(res, 400, "MMIS не вернул код входа.");
        const previous = cookieValue(req, SESSION_COOKIE);
        activeRecord(sessions, previous);
        if (!record.apkChallenge && sessions.size >= MAX_ACTIVE && !sessions.has(previous))
          return reply(
            res,
            503,
            "Слишком много активных сеансов. Попробуй позже.",
          );

        const { provider } = record;
        const exchange = new URL("/api/auth/OAuth/Token", provider.origin);
        exchange.search = new URLSearchParams({
          client_id: provider.clientId,
          client_secret: provider.clientSecret,
          redirect_uri: callback,
          code,
        }).toString();
        const response = await fetchUpstream(exchange, "application/json");
        if (!response.ok) return reply(res, 502, "MMIS не подтвердил вход.");
        const data = JSON.parse(
          (await boundedBody(response, 65_536)).toString("utf8"),
        );
        const subjectId = data?.user?.userID;
        if (
          typeof data?.access_token !== "string" ||
          !/^[\x21-\x7e]{1,8192}$/.test(data.access_token) ||
          !Number.isSafeInteger(subjectId) ||
          subjectId === 0
        )
          return reply(res, 502, "MMIS вернул неполный ответ.");
        const idNew = freshKey();
        const scope = createHmac("sha256", provider.clientSecret)
          .update(provider.id + ":" + String(subjectId))
          .digest("hex");
        const account = { provider, scope, subjectId, token: data.access_token };
        if (record.apkChallenge) {
          activeRecord(apkResults, "");
          if (apkResults.size >= MAX_ACTIVE)
            return reply(res, 503, "Попробуй войти позже.");
          apkResults.set(record.apkChallenge, {
            ...account,
            expiresAt: Date.now() + APK_RESULT_TTL * 1000,
          });
          return apkLanding(res, "ММИС подтвердил вход");
        }
        removeSession(previous, getSession(req, previous, false));
        if (sessions.size >= MAX_ACTIVE)
          return reply(
            res,
            503,
            "Слишком много активных сеансов. Попробуй позже.",
          );
        sessions.set(idNew, {
          ...account,
          apk: false,
          expiresAt: Date.now() + SESSION_TTL * 1000,
        });
        res.setHeader("Set-Cookie", [
          expiredState,
          cookie(SESSION_COOKIE, idNew, SESSION_TTL),
          ...clearRemembered(),
        ]);
        return redirect(res, "/?mmis=account");
      }

      const apkId = apkSessionId(req);
      const id = apkId || cookieValue(req, SESSION_COOKIE);
      if (pathname === "/api/diary/study-chat" && method === "POST") {
        const session = getSession(req, id, Boolean(apkId));
        if (!session) return json(res, 401, { error: "Войди через ММИС." });
        if (!isAdmin(session) || req.headers.origin !== cfg.publicOrigin)
          return json(res, 403, { error: "Нет доступа к ИИ." });
        if (!studyAiKey) return json(res, 503, { error: "ИИ пока не подключён." });
        let messages;
        try {
          ({ messages } = JSON.parse(await boundedRequest(req, 24 * 1024)));
        } catch {
          return json(res, 400, { error: "Не удалось прочитать сообщение." });
        }
        if (!Array.isArray(messages) || ![1, 3, 5].includes(messages.length) ||
            messages.some((message, index) => !message || message.role !== (index % 2 ? "assistant" : "user") ||
              typeof message.content !== "string" || !message.content.trim() || message.content.length > 900))
          return json(res, 400, { error: "Проверь длину и формат сообщения." });
        const day = new Date().toISOString().slice(0, 10);
        if (day !== studyAiDay) {
          studyAiDay = day;
          studyAiRequests = 0;
        }
        if (studyAiRequests >= 30)
          return json(res, 429, { error: "Достигнут дневной лимит ИИ." });
        studyAiRequests++;
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        try {
          const response = await fetch("https://api.openai.com/v1/responses", {
            method: "POST",
            headers: { Authorization: "Bearer " + studyAiKey, "Content-Type": "application/json" },
            redirect: "error",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22_000)]),
            body: JSON.stringify({
              model: studyAiModel,
              store: false,
              max_output_tokens: 400,
              instructions: "Ты учебный помощник Diary. Отвечай кратко и понятно на языке ученика. У тебя нет доступа к его аккаунту, расписанию и оценкам. Для точных расчётов по журналу направляй в калькулятор Diary.",
              input: messages.map(({ role, content }) => ({ role, content })),
            }),
          });
          if (!response.ok) {
            await response.body?.cancel();
            return json(res, response.status === 429 ? 429 : 502, { error: "ИИ сейчас недоступен. Попробуй позже." });
          }
          const output = JSON.parse((await boundedBody(response, 64 * 1024)).toString("utf8")).output;
          const answer = output?.filter(({ type }) => type === "message")
            .flatMap(({ content }) => content)
            .filter(({ type }) => type === "output_text" || type === "refusal")
            .map(({ text, refusal }) => text || refusal).join("\n").trim();
          if (!answer) return json(res, 502, { error: "ИИ не вернул ответ." });
          return json(res, 200, { answer });
        } catch {
          if (!controller.signal.aborted) return json(res, 502, { error: "Не удалось получить ответ от ИИ." });
          return;
        }
      }
      if (pathname === "/admin" && (method === "GET" || method === "HEAD")) {
        const session = getSession(req, id, Boolean(apkId));
        if (!isAdmin(session)) return adminEntryPage(res, session ? 403 : 200, session
          ? "Этот сеанс не получил доступ к панели. Войди через ММИС под аккаунтом владельца."
          : "Для панели войди через ММИС под аккаунтом владельца.", method === "HEAD");
      }
      const event = monitored.get(pathname);
      if (event && method === "GET" && getSession(req, id, Boolean(apkId))) {
        const start = performance.now();
        res.once("finish", () => {
          totals.requests++;
          if (res.statusCode >= 500) totals.errors++;
          recordEvent(event, res.statusCode, performance.now() - start);
        });
      }
      if (pathname === "/api/diary/admin" && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (!isAdmin(session)) return json(res, session ? 403 : 401, { error: "Нет доступа к панели." });
        const scopes = new Set([...sessions.values()].filter((item) => item.expiresAt > Date.now())
          .map(({ scope }) => scope));
        return json(res, 200, { startedAt, active: scopes.size, ...totals, events: events.slice().reverse() });
      }
      if (pathname === "/api/mmis/session" && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (session)
          return json(res, 200, {
            connected: true,
            scope: session.scope,
            name: session.provider.name,
            csv: Boolean(session.provider.csv),
            grades: session.provider.mode === "password" || Boolean(session.provider.grades),
            profileAverage: session.provider.mode === "password",
            schedule: session.provider.mode === "password",
            journal: session.provider.mode === "password",
            journalHistory: session.provider.mode === "password",
            ...(isAdmin(session) ? { admin: true, studyAi: Boolean(studyAiKey) } : {}),
          });
        const providers = [...cfg.providers.values()].map(
          ({ id: providerId, name }) => ({ id: providerId, name }),
        );
        return json(res, 200, {
          connected: false,
          configured: providers.length > 0,
          providers,
        });
      }

      if (pathname === "/api/mmis/average" && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (!session) return reply(res, 401, "Войди через ММИС.");
        if (session.provider.mode !== "password") return reply(res, 404, "Источник не подключён.");
        const url = new URL("/api/EducationalActivity/StudentAvgMark", session.provider.origin);
        url.searchParams.set("studentID", String(-session.subjectId));
        const response = await fetchForSession(session, url, "application/json");
        if (!response.ok) return reply(res, 502, "ММИС не вернул средний балл.");
        const result = JSON.parse((await boundedBody(response, 65_536)).toString("utf8"));
        if (sessions.get(id) !== session) return reply(res, 401, "Сеанс завершён.");
        if (!result?.data || !Object.hasOwn(result.data, "avgMark"))
          return reply(res, 502, "ММИС не вернул средний балл.");
        writeNewSessionCookies(req, res, id, session);
        res.setHeader("X-Diary-Account", session.scope);
        return json(res, 200, { average: normalizeGradeAverage(result.data.avgMark) });
      }

      // The student's name and group label their visits in the owner's statistics.
      if (pathname === "/api/mmis/student" && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (!session) return reply(res, 401, "Войди через ММИС.");
        if (session.provider.mode !== "password") return reply(res, 404, "Источник не подключён.");
        const response = await fetchForSession(session, new URL("/api/tokenauth", session.provider.origin), "application/json");
        if (!response.ok) return reply(res, 502, "ММИС не вернул профиль.");
        const user = JSON.parse((await boundedBody(response, 65_536)).toString("utf8"))?.data?.user;
        if (sessions.get(id) !== session) return reply(res, 401, "Сеанс завершён.");
        if (user?.userID !== session.subjectId) return reply(res, 502, "ММИС не вернул профиль.");
        writeNewSessionCookies(req, res, id, session);
        res.setHeader("X-Diary-Account", session.scope);
        return json(res, 200, { name: studentText(user.fullName, 120), group: studentText(user.group, 40) });
      }

      const catalog = /^\/api\/mmis\/catalog\/(group|teacher|room)$/.exec(pathname);
      if (catalog && method === "GET") {
        const provider = cfg.providers.get("eatk");
        if (provider?.mode !== "password") return reply(res, 404, "Источник не подключён.");
        const items = await scheduleCatalog(provider, catalog[1]);
        res.setHeader("Cache-Control", "private, max-age=3600");
        return json(res, 200, { items });
      }

      // Any group's, teacher's or room's timetable, read with the student's own MMIS session.
      const view = /^\/api\/mmis\/view\/(group|teacher|prepod|room)\/(-?[1-9]\d{0,9})$/.exec(pathname);
      if (view && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (!session) return reply(res, 401, "Войди через ММИС.");
        if (session.provider.mode !== "password") return reply(res, 404, "Источник не подключён.");
        const scheduleId = Number(view[2]);
        if (Math.abs(scheduleId) > 2147483647) return reply(res, 400, "Неверное расписание.");
        const url = new URL("/api/Rasp", session.provider.origin);
        url.searchParams.set("id" + viewTypes[view[1]], String(scheduleId));
        const response = await fetchForSession(session, url, "application/json");
        if (response.status === 401) {
          await response.body?.cancel();
          if (sessions.get(id) === session) {
            removeSession(id, session);
            if (!apkId) res.setHeader("Set-Cookie", clearBrowserSession());
          }
          return reply(res, 401, "Сеанс ММИС истёк. Войди снова.");
        }
        if (response.status === 403) {
          await response.body?.cancel();
          return reply(res, 403, "ММИС ограничил доступ к этому расписанию.");
        }
        if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) {
          await response.body?.cancel();
          return reply(res, 502, "ММИС не вернул расписание.");
        }
        const result = JSON.parse((await boundedBody(response, MAX_EXPORT)).toString("utf8"));
        if (sessions.get(id) !== session) return reply(res, 401, "Сеанс завершён.");
        if (result?.state !== 1) return reply(res, 403, "ММИС ограничил доступ к этому расписанию.");
        const schedule = mmisSchedule(result);
        writeNewSessionCookies(req, res, id, session);
        res.setHeader("X-Diary-Account", session.scope);
        return json(res, 200, schedule);
      }

      if (pathname === "/auth/mmis/logout" && method === "POST") {
        if (!apkId && req.headers.origin !== cfg.publicOrigin)
          return reply(res, 403, "Источник запроса недопустим.");
        const session = getSession(req, id, Boolean(apkId));
        if (session) removeSession(id, session);
        if (!apkId) {
          res.setHeader("Set-Cookie", clearBrowserSession());
          if (session?.remembered) {
            try {
              const logout = await mmisSessionRequest(session, "/api/auth/logout");
              await logout.body?.cancel();
            } catch {}
          }
        }
        return reply(res, 204, "");
      }

      const archive = /^\/api\/mmis\/journal\/(\d{4})$/.exec(pathname);
      if ((pathname === "/api/mmis/journal" || archive) && method === "GET") {
        const session = getSession(req, id, Boolean(apkId));
        if (!session) return reply(res, 401, "Войди через ММИС.");
        if (session.provider.mode !== "password") return reply(res, 503, "Журнал не подключён.");
        const currentYear = journalYear();
        const year = archive ? Number(archive[1]) : currentYear;
        if (archive && (year < currentYear - 4 || year >= currentYear))
          return reply(res, 400, "Учебный год недоступен.");
        const isActive = () => sessions.get(id) === session && session.expiresAt > Date.now();
        const getJson = async (path) => {
          if (!isActive()) throw new Error("Session ended");
          const response = await fetchForSession(session, new URL(path, session.provider.origin), "application/json");
          if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) {
            await response.body?.cancel();
            throw Object.assign(new Error("MMIS journal unavailable"), { status: response.status });
          }
          const result = JSON.parse((await boundedBody(response, MAX_EXPORT)).toString("utf8"));
          if (result?.state !== 1 || !result.data) throw new Error("MMIS journal not available");
          return result.data;
        };
        const requests = session.journalPending ??= new Map();
        if (!requests.has(year))
          requests.set(year, fetchStudentJournal(session.subjectId, getJson, isActive, year)
            .finally(() => requests.delete(year)));
        let journal;
        try {
          journal = await requests.get(year);
        } catch (error) {
          if (error.status !== 401) throw error;
          if (isActive()) {
            removeSession(id, session);
            if (!apkId) res.setHeader("Set-Cookie", clearBrowserSession());
          }
          return reply(res, 401, "Сеанс ММИС истёк. Войди снова.");
        }
        if (!isActive()) return reply(res, 401, "Сеанс завершён.");
        writeNewSessionCookies(req, res, id, session);
        res.setHeader("X-Diary-Account", session.scope);
        return json(res, 200, journal);
      }

      if (
        (pathname === "/api/mmis/csv" || pathname === "/api/mmis/grades" || pathname === "/api/mmis/schedule") &&
        method === "GET"
      ) {
        const session = getSession(req, id, Boolean(apkId));
        if (!session)
          return reply(res, 401, "Войди через MMIS.");
        const grades = pathname.endsWith("/grades");
        const schedule = pathname.endsWith("/schedule");
        const destination = schedule
          ? session.provider.mode === "password" && new URL(
            "/api/Rasp?idStudent=" + (-session.subjectId), session.provider.origin)
          : grades
          ? session.provider.mode === "password"
            ? new URL("/api/EducationalActivity/ZachBook?studentID=null", session.provider.origin)
            : session.provider.grades
          : session.provider.csv;
        const format = grades || schedule ? "application/json" : "text/csv";
        const contentType = grades || schedule
          ? /^application\/json(?:\s*;|$)/i
          : /^text\/csv(?:\s*;|$)/i;
        if (!destination) return reply(res, 503, "Выгрузка ещё не подключена.");
        const response = await fetchForSession(session, destination, format);
        if (response.status === 401 ||
            (response.status === 403 && !(grades && session.provider.mode === "password"))) {
          removeSession(id, session);
          if (!apkId) res.setHeader("Set-Cookie", clearBrowserSession());
          return reply(res, 401, "Доступ истёк. Войди через MMIS ещё раз.");
        }
        if (
          !response.ok ||
          !contentType.test(response.headers.get("content-type") || "")
        )
          return reply(res, 502, "MMIS не вернул выгрузку.");
        const body = await boundedBody(response, MAX_EXPORT);
        if (sessions.get(id) !== session)
          return reply(res, 401, "Сеанс завершён.");
        writeNewSessionCookies(req, res, id, session);
        if (schedule) {
          const result = mmisSchedule(JSON.parse(body.toString("utf8")));
          res.setHeader("X-Diary-Account", session.scope);
          return json(res, 200, result);
        }
        if (grades) {
          const result = JSON.parse(body.toString("utf8"));
          if (session.provider.mode === "password") {
            const subjects = mmisGradebook(result);
            res.setHeader("X-Diary-Account", session.scope);
            return json(res, 200, { subjects, average: normalizeGradeAverage(result.data.avgPoint) });
          }
          if (result?.studentId !== session.subjectId)
            return reply(res, 403, "Источник не подтвердил владельца оценок.");
          const subjects = normalizeGrades(result.subjects);
          res.setHeader("X-Diary-Account", session.scope);
          return json(res, 200, { subjects });
        }
        res.setHeader("X-Diary-Account", session.scope);
        return reply(res, 200, body, "text/csv; charset=utf-8");
      }

      const file = pathname === "/" || pathname === "/admin" ? "/index.html" : pathname;
      if ((method === "GET" || method === "HEAD") && files.has(file)) {
        let body = await readFile(new URL(file.slice(1), site));
        if (file === "/index.html") {
          body = body
            .toString("utf8")
            .replace(
              "<head>",
              '<head><meta name="diary-mmis-account" content="hosted">',
            );
          if (pathname === "/admin") body = body
            .replace("<head>", '<head><meta name="diary-entry" content="admin">')
            .replace('src="./app.js"', 'src="/app.js?v=1.1.30"')
            .replace('href="./style.css"', 'href="/style.css?v=1.1.30"');
        } else {
          res.setHeader("Cache-Control", "no-cache");
        }
        return reply(res, 200, method === "HEAD" ? "" : body, files.get(file));
      }
      return reply(res, 404, "Страница не найдена.");
    } catch {
      // Не пишем URL обмена, cookies и ответы поставщика в журналы.
      if (!res.headersSent) reply(res, 502, "Не удалось связаться с MMIS.");
      else res.end();
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const render = process.env.RENDER === "true";
  const port = Number(
    process.env.DIARY_PORT || (render ? process.env.PORT : "") || 8080,
  );
  const bind = process.env.DIARY_BIND || (render ? "0.0.0.0" : "127.0.0.1");
  if (bind !== "127.0.0.1" && bind !== "0.0.0.0")
    throw new Error("Invalid DIARY_BIND.");
  const server = createDiaryServer(process.env);
  server.listen(port, bind, () => {
    console.log("Diary listens on " + bind + ":" + port);
    if (render && process.env.DIARY_MMIS_STARTUP_PROBE !== "false") {
      void reportMmisReachability().catch(() =>
        console.warn("[mmis-startup] Probe could not run"),
      );
    }
  });
}
