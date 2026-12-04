import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDiaryServer } from "../server/mmis.mjs";

const realFetch = globalThis.fetch;
let server;
let local;
let tokenExpired = false;
let sessionRevoked = false;
let refreshes = 0;
const settings = {
  DIARY_ORIGIN: "https://diary.example.test",
  DIARY_SCOPE_SECRET: "1234567890abcdef1234567890abcdef",
  MMIS_PROVIDERS: JSON.stringify([{ id: "eatk", name: "ЕАТК", mode: "password", origin: "http://82.194.246.66" }]),
};

async function listen(instance) {
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${instance.address().port}`;
}

function close(instance) {
  return new Promise((resolve) => { instance.close(resolve); instance.closeAllConnections(); });
}

before(async () => {
  globalThis.fetch = async (url, options = {}) => {
    const address = String(url);
    if (!address.startsWith("http://82.194.246.66/")) return realFetch(url, options);
    const path = new URL(address).pathname;
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json" },
    });
    if (path === "/api/UserInfo/Devices/RandomIdentity")
      return json({ state: 1, data: { randomIdentity: "device-1" } });
    if (path === "/api/tokenauth" && options.method === "POST") {
      const body = JSON.parse(options.body);
      return body.userName === "student" && body.password === "correct" && body.fingerprint === "device-1"
        ? json({ state: 1, data: { accessToken: "fixture-token", refreshToken: "fixture-refresh" } })
        : json({ state: -1, msg: "invalid" }, 400);
    }
    if (path === "/api/tokenauth")
      return json({ state: 1, data: { user: { userID: -42 } } });
    if (path === "/api/Auth/UpdateToken") {
      assert.equal(options.method, "POST");
      assert.match(options.headers.Cookie, /refreshToken=fixture-refresh/);
      assert.equal(options.headers.fp, "device-1");
      if (sessionRevoked) return json({}, 401);
      refreshes++;
      return json({ token: "fixture-renewed", refreshToken: "fixture-refresh-new" });
    }
    if (path === "/api/auth/logout") {
      sessionRevoked = true;
      return json({ state: 1 });
    }
    if (path === "/api/EducationalActivity/ZachBook") {
      assert.equal(new URL(address).searchParams.get("studentID"), "null");
      if (sessionRevoked || (tokenExpired && options.headers.Authorization === "Bearer fixture-token"))
        return json({}, 401);
      assert.equal(options.headers.Authorization, tokenExpired ? "Bearer fixture-renewed" : "Bearer fixture-token");
      return json({ state: 1, data: { zachBook: [
        { dis: "Физика", teacherName: "Иванова", markNumber: 5, mark: "5", date: "03.12.2026", controlForm: "Экзамен" },
        { dis: "История", teacherName: "Петров", markNumber: 7, mark: "Зачтено", controlForm: "Зачёт" },
        { dis: "Физика", markNumber: "4", date: "2026-12-01T10:00:00" },
        { dis: "Физика", markNumber: 3, date: "31.11.2026" },
        { dis: "История", markNumber: 0, mark: "—" },
      ] } });
    }
    if (path === "/api/Rasp") {
      assert.equal(new URL(address).searchParams.get("idStudent"), "42");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      return json({ state: 1, data: { rasp: [
        { дата: "2026-12-03T00:00:00", номерЗанятия: 3, дисциплина: "Физика",
          группа: "Тест-101", преподаватель: "Иванова", аудитория: "312", начало: "12:20:00", конец: "13:45:00" },
        { дата: "2026-12-03T00:00:00", номерЗанятия: 4, дисциплина: "График", элементГрафика: true },
      ] } });
    }
    if (path === "/api/Journals/JournalList") {
      const { searchParams } = new URL(address);
      assert.equal(searchParams.get("groupID"), "null");
      assert.equal(searchParams.get("prepID"), "null");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      return json({ state: 1, data: { returnList: [{ id: 21 }, { id: 22 }] } });
    }
    if (path === "/api/Journals/Journal") {
      const id = new URL(address).searchParams.get("journalID");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      assert.ok(["21", "22"].includes(id));
      if (id === "22") return json({ state: -2 });
      return json({ state: 1, data: {
        journalInfo: { dis: "Физика", type: "Практика", teacherName: "Иванова" },
        journalVal: [{ id: 5, value: "5", numberValue: 5, isMark: true }, { id: 8, value: "Д" }, { id: 9, value: "СО" }],
        journalDates: [
          { dateID: 2, date: "2026-11-10" }, { dateID: 3, date: "2026-11-11" },
          { dateID: 4, date: "2026-11-11" }, { dateID: 5, date: "2026-11-12" },
          { dateID: 6, date: "2099-12-01" },
        ],
        journalData: [{ id: 99, 2: 9, 3: 5, 5: 9, name: "Чужая запись" },
          { id: 42, 2: 5, 3: 8, 6: 5 }],
      } });
    }
    throw new Error("Unexpected upstream request: " + address);
  };
  server = createDiaryServer(settings);
  local = await listen(server);
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await close(server);
});

async function signIn() {
  const start = await realFetch(local + "/auth/mmis/start?provider=eatk");
  assert.equal(start.status, 200);
  assert.equal(start.headers.get("Referrer-Policy"), "same-origin");
  const cookie = start.headers.getSetCookie()[0].split(";")[0];
  const state = /name="state" value="([a-f0-9]{64})"/.exec(await start.text())?.[1];
  assert.ok(state);
  const login = await realFetch(local + "/auth/mmis/password", {
    method: "POST", redirect: "manual",
    headers: { Cookie: cookie, Origin: "https://diary.example.test", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ state, username: "student", password: "correct" }),
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/");
  return login.headers.getSetCookie().filter((item) => !item.includes("Max-Age=0;"));
}

test("student login returns only the account's normalized gradebook and schedule", async () => {
  const sessionCookie = (await signIn()).map((item) => item.split(";")[0]).join("; ");
  const session = await realFetch(local + "/api/mmis/session", { headers: { Cookie: sessionCookie } });
  const account = await session.json();
  assert.equal(account.grades, true);
  assert.equal(account.schedule, true);
  assert.equal(account.journal, true);
  const grades = await realFetch(local + "/api/mmis/grades", { headers: { Cookie: sessionCookie } });
  assert.equal(grades.status, 200);
  const output = await grades.text();
  assert.doesNotMatch(output, /fixture-token/);
  const rows = JSON.parse(output).subjects;
  assert.equal(rows[0].marks[0].value, 5);
  assert.equal(rows[0].marks[0].date, "2026-12-03");
  assert.equal(rows[1].marks[0].label, "Зачтено");
  assert.deepEqual(rows[0].marks.map(({ value, date }) => [value, date]),
    [[5, "2026-12-03"], [4, "2026-12-01"], [3, null]]);
  assert.equal(rows[1].marks.length, 1);
  const publicSchedule = await realFetch(local + "/api/mmis/schedule");
  assert.equal(publicSchedule.status, 401);
  const schedule = await realFetch(local + "/api/mmis/schedule?idStudent=99", {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(schedule.status, 200);
  assert.equal(schedule.headers.get("X-Diary-Account"), account.scope);
  assert.equal(schedule.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await schedule.json(), { group: "Тест-101", lessons: [
    { date: "2026-12-03", number: 3, name: "Физика", teacher: "Иванова", room: "312",
      start: "12:20", end: "13:45", replacement: false },
  ] });
  assert.equal((await realFetch(local + "/api/mmis/journal")).status, 401);
  const journal = await realFetch(local + "/api/mmis/journal", { headers: { Cookie: sessionCookie } });
  assert.equal(journal.status, 200);
  assert.equal(journal.headers.get("X-Diary-Account"), account.scope);
  assert.equal(journal.headers.get("Cache-Control"), "no-store");
  const gradeJournal = await journal.json();
  assert.equal(gradeJournal.loaded, 1);
  assert.equal(gradeJournal.total, 2);
  assert.equal(gradeJournal.complete, false);
  assert.deepEqual(gradeJournal.marks.map(({ label, value }) => [label, value]), [["5", 5], ["Д", null]]);
  assert.deepEqual(gradeJournal.attendanceDays, {
    "2026-11-10": { total: 1 },
    "2026-11-11": { total: 2, duty: 1 },
    "2026-11-12": { total: 1 },
  });
});

test("a remembered browser stays signed in after a restart and renews an expired MMIS token", async (t) => {
  const stored = await signIn();
  assert.ok(stored.some((item) => item.startsWith("__Host-diary-browser=")));
  assert.ok(stored.every((item) => /HttpOnly; SameSite=Lax/.test(item)));
  assert.ok(stored.some((item) => /Max-Age=12096\d\d;/.test(item)));
  assert.doesNotMatch(stored.join(" "), /fixture-(?:token|refresh)|correct/);
  const original = Object.fromEntries(stored.map((item) => item.split(";")[0].split("=")));
  const cookieHeader = (values) => Object.entries(values).map(([name, value]) => `${name}=${value}`).join("; ");
  const restarted = createDiaryServer(settings);
  t.after(() => close(restarted));
  const resumed = await listen(restarted);
  const bad = { ...original, "__Host-diary-browser": "A" + original["__Host-diary-browser"].slice(1) };
  if (bad["__Host-diary-browser"] === original["__Host-diary-browser"])
    bad["__Host-diary-browser"] = "B" + original["__Host-diary-browser"].slice(1);
  const tampered = await realFetch(resumed + "/api/mmis/session", { headers: { Cookie: cookieHeader(bad) } });
  assert.equal((await tampered.json()).connected, false);

  const headers = { Cookie: cookieHeader(original) };
  const account = await realFetch(resumed + "/api/mmis/session", { headers });
  assert.equal((await account.json()).connected, true);
  const start = await realFetch(resumed + "/auth/mmis/start?provider=eatk", { headers, redirect: "manual" });
  assert.equal(start.status, 303);
  assert.equal(start.headers.get("location"), "/");
  tokenExpired = true;
  const results = await Promise.all([1, 2].map(() => realFetch(resumed + "/api/mmis/grades", { headers })));
  assert.ok(results.every((result) => result.status === 200));
  assert.equal(refreshes, 1);
  const renewed = { ...original, ...Object.fromEntries(results[0].headers.getSetCookie()
    .map((item) => item.split(";")[0].split("="))) };
  const restartedAgain = createDiaryServer(settings);
  t.after(() => close(restartedAgain));
  const resumedAgain = await listen(restartedAgain);
  const refreshed = await realFetch(resumedAgain + "/api/mmis/grades", { headers: { Cookie: cookieHeader(renewed) } });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshes, 1);
  const logout = await realFetch(resumedAgain + "/auth/mmis/logout", {
    method: "POST", headers: { Cookie: cookieHeader(renewed), Origin: settings.DIARY_ORIGIN },
  });
  assert.equal(logout.status, 204);
  assert.equal(logout.headers.getSetCookie().length, 4);
  assert.ok(logout.headers.getSetCookie().every((item) => item.includes("Max-Age=0;")));
  const signedOut = await realFetch(resumedAgain + "/api/mmis/session", { headers: { Cookie: cookieHeader(renewed) } });
  assert.equal((await signedOut.json()).connected, false);
  tokenExpired = false;
  sessionRevoked = false;
});

test("password login rejects requests without matching browser state", async () => {
  const response = await realFetch(local + "/auth/mmis/password", {
    method: "POST",
    headers: { Origin: "https://diary.example.test", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ state: "0".repeat(64), username: "student", password: "correct" }),
  });
  assert.equal(response.status, 400);
});
