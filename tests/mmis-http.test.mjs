import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createDiaryServer } from "../server/mmis.mjs";
import { journalYear } from "../server/mmis-journal.mjs";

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
    if (path === "/api/raspGrouplist")
      return json({ state: 1, data: [
        { id: 77, name: "ИС-21", kurs: 2, facul: "ИТ", yearName: "2026-2027", facultyID: 1 },
        { id: 78, name: "ИС-22", kurs: 1, facul: "ИТ", yearName: "2026-2027", facultyID: 1 },
      ] });
    if (path === "/api/raspTeacherlist")
      return json({ state: 1, data: [
        { id: 17, name: "Иванова Е. В.", kaf: "Информатика", idFromRasp: true },
        { id: 18, name: "Петров П. П.", kaf: "Математика", idFromRasp: false },
      ] });
    if (path === "/api/raspAudlist")
      return json({ state: 1, data: [
        { id: 5, name: "305" },
        { id: 6, name: "210" },
      ] });
    if (path === "/api/UserInfo/Devices/RandomIdentity")
      return json({ state: 1, data: { randomIdentity: "device-1" } });
    if (path === "/api/tokenauth" && options.method === "POST") {
      const body = JSON.parse(options.body);
      return ["student", "other"].includes(body.userName) && body.password === "correct" && body.fingerprint === "device-1"
        ? json({ state: 1, data: { accessToken: body.userName === "student" ? "fixture-token" : "fixture-other",
          refreshToken: "fixture-refresh" } })
        : json({ state: -1, msg: "invalid" }, 400);
    }
    if (path === "/api/tokenauth")
      return json({ state: 1, data: { user: options.headers.Authorization === "Bearer fixture-other" ? { userID: -99 }
        : { userID: -42, fullName: " Иванов\u0000 Иван\nИванович ", group: "ИС-21" } } });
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
      return json({ state: 1, data: { avgPoint: "4,73", zachBook: [
        { dis: "Физика", teacherName: "Иванова", markNumber: 5, mark: "Отлично", date: "03.12.2026",
          controlForm: "Экзамен", course: 2, sem: 3 },
        { dis: "История", teacherName: "Петров", markNumber: 7, mark: "Зачтено", controlForm: "Зачёт" },
        { dis: "Физика", markNumber: "4", date: "2026-12-01T10:00:00" },
        { dis: "Физика", markNumber: 3, date: "31.11.2026" },
        { dis: "История", markNumber: 0, mark: "—" },
      ] } });
    }
    if (path === "/api/EducationalActivity/StudentAvgMark") {
      assert.equal(new URL(address).searchParams.get("studentID"), "42");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      return json({ state: 1, data: { avgMark: "4,86" } });
    }
    if (path === "/api/Rasp") {
      const sp = new URL(address).searchParams;
      const forGroup = sp.get("idGroup");
      const forTeacher = sp.get("idTeacher");
      const forPrepod = sp.get("idPrepodLine");
      const forRoom = sp.get("idAudLine");
      const forStudent = sp.get("idStudent");
      if (forGroup === "77" || forTeacher === "17" || forPrepod === "17" || forRoom === "5") {
        // Catalog view requests come through the student's token.
        assert.equal(options.headers.Authorization, "Bearer fixture-token");
        const name = forGroup ? "Физика" : forTeacher || forPrepod ? "Химия" : "Математика";
        return json({ state: 1, data: { rasp: [
          { дата: "2026-12-07T00:00:00", номерЗанятия: 1, дисциплина: name,
            группа: "Тест-101", аудитория: "10", начало: "08:30:00", конец: "10:00:00" },
        ] } });
      }
      if (forGroup === "88") return json({ state: 0, msg: "Расписание" });
      assert.equal(forStudent, "42");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      return json({ state: 1, data: { rasp: [
        { дата: "2026-12-03T00:00:00", номерЗанятия: 3, дисциплина: "Физика",
          группа: "Тест-101", преподаватель: "Иванова", аудитория: "312", начало: "12:20:00", конец: "13:45:00", код_Семестра: 1 },
        { датаНачала: "2026-12-04T10:00:00", дисциплина: "Физика (экзамен)", элементГрафика: true },
      ] } });
    }
    if (path === "/api/Journals/JournalList") {
      const { searchParams } = new URL(address);
      assert.equal(searchParams.get("groupID"), "null");
      assert.equal(searchParams.get("prepID"), "null");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      if (searchParams.get("year") === `${journalYear() - 1}-${journalYear()}`)
        return json({ state: 1, data: { returnList: [] } });
      return json({ state: 1, data: { returnList: [{ id: 21 }, { id: 22 }] } });
    }
    if (path === "/api/Journals/Journal") {
      const id = new URL(address).searchParams.get("journalID");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      assert.ok(["21", "22"].includes(id));
      if (id === "22") return json({ state: -2 });
      return json({ state: 1, data: {
        journalInfo: { dis: "Физика", type: "Практика", teacherName: "Иванова" },
        journalVal: [{ id: 5, value: "5", numberValue: 5, isMark: true }, { id: 8, value: "Д" },
          { id: 9, value: "СО" }, { id: 10, value: "Н", isPass: true }, { id: 11, value: "ОК" },
          { id: 12, value: "Б", isValidPass: true }],
        journalDates: [
          { dateID: 2, date: "2026-11-10" }, { dateID: 3, date: "2026-11-11" },
          { dateID: 4, date: "2026-11-11" }, { dateID: 5, date: "2026-11-12" },
          { dateID: 6, date: "2099-12-01" }, { dateID: 4, date: "2026-11-11" },
          { dateID: 7, date: "2026-11-12", virtual: true }, { dateID: 8, date: "2026-11-12" },
          { dateID: 9, date: "2026-11-12" },
          { dateID: 10, date: "2026-11-12" },
        ],
        journalData: [{ id: 99, 2: 9, 3: 5, 5: 9, name: "Чужая запись" },
          { id: 42, 2: 5, 3: 8, 5: 10, 6: 5, 7: 9, 8: 11, 9: 9, 10: 12 }],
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

async function signIn(origin = local, username = "student", forAdmin = false, previous = "") {
  const startPath = "/auth/mmis/start?provider=eatk" + (forAdmin ? "&reauth=1&next=admin" : "");
  const start = await realFetch(origin + startPath, { headers: { Cookie: previous } });
  assert.equal(start.status, 200);
  assert.equal(start.headers.get("Referrer-Policy"), "same-origin");
  const cookie = start.headers.getSetCookie()[0].split(";")[0];
  const state = /name="state" value="([a-f0-9]{64})"/.exec(await start.text())?.[1];
  assert.ok(state);
  const login = await realFetch(origin + "/auth/mmis/password", {
    method: "POST", redirect: "manual",
    headers: { Cookie: [cookie, previous].filter(Boolean).join("; "), Origin: "https://diary.example.test", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ state, username, password: "correct" }),
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), forAdmin ? "/admin" : "/");
  return login.headers.getSetCookie().filter((item) => !item.includes("Max-Age=0;"));
}

test("student login returns only the account's normalized gradebook and schedule", async () => {
  const sessionCookie = (await signIn()).map((item) => item.split(";")[0]).join("; ");
  const session = await realFetch(local + "/api/mmis/session", { headers: { Cookie: sessionCookie } });
  const account = await session.json();
  assert.equal(account.grades, true);
  assert.equal(account.profileAverage, true);
  assert.equal(account.schedule, true);
  assert.equal(account.journalHistory, true);
  assert.equal(account.journal, true);
  const grades = await realFetch(local + "/api/mmis/grades", { headers: { Cookie: sessionCookie } });
  assert.equal(grades.status, 200);
  const output = await grades.text();
  assert.doesNotMatch(output, /fixture-token/);
  const gradebook = JSON.parse(output);
  assert.equal(gradebook.average, 4.73);
  assert.equal((await realFetch(local + "/api/mmis/average")).status, 401);
  const profileAverage = await realFetch(local + "/api/mmis/average?studentID=99", {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(profileAverage.status, 200);
  assert.equal(profileAverage.headers.get("X-Diary-Account"), account.scope);
  assert.deepEqual(await profileAverage.json(), { average: 4.86 });
  assert.equal((await realFetch(local + "/api/mmis/student")).status, 401);
  const student = await realFetch(local + "/api/mmis/student", { headers: { Cookie: sessionCookie } });
  assert.equal(student.status, 200);
  assert.equal(student.headers.get("X-Diary-Account"), account.scope);
  assert.deepEqual(await student.json(), { name: "Иванов Иван Иванович", group: "ИС-21" });
  const rows = gradebook.subjects;
  assert.equal(rows[0].marks[0].value, 5);
  assert.equal(rows[0].marks[0].date, "2026-12-03");
  assert.equal(rows[0].marks[0].label, "Отлично");
  assert.equal(rows[0].marks[0].course, 2);
  assert.equal(rows[0].marks[0].semester, 3);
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
      start: "12:20", end: "13:45", replacement: false, semester: 1 },
  ], calendarEvents: [{ date: "2026-12-04", name: "Физика (экзамен)", room: "", start: "10:00", end: "" }] });
  assert.equal((await realFetch(local + "/api/mmis/journal")).status, 401);
  const archiveUrl = local + "/api/mmis/journal/" + (journalYear() - 1);
  assert.equal((await realFetch(archiveUrl)).status, 401);
  const archive = await realFetch(archiveUrl, { headers: { Cookie: sessionCookie } });
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get("X-Diary-Account"), account.scope);
  assert.deepEqual((await archive.json()).marks, []);
  assert.equal((await realFetch(local + "/api/mmis/journal/1900", { headers: { Cookie: sessionCookie } })).status, 400);
  const journal = await realFetch(local + "/api/mmis/journal", { headers: { Cookie: sessionCookie } });
  assert.equal(journal.status, 200);
  assert.equal(journal.headers.get("X-Diary-Account"), account.scope);
  assert.equal(journal.headers.get("Cache-Control"), "no-store");
  const gradeJournal = await journal.json();
  assert.equal(gradeJournal.loaded, 1);
  assert.equal(gradeJournal.total, 2);
  assert.equal(gradeJournal.complete, false);
  assert.equal(gradeJournal.attendanceVersion, 2);
  assert.deepEqual(gradeJournal.marks.map(({ label, value }) => [label, value]),
    [["5", 5], ["Д", null], ["Н", null], ["ОК", null], ["СО", null], ["Б", null]]);
  assert.deepEqual(gradeJournal.attendanceDays, {
    "2026-11-10": { total: 1 },
    "2026-11-11": { total: 2, duty: 1 },
    "2026-11-12": { total: 4, other: 2, ok: 1, so: 1 },
  });
});

test("the Diary owner alone can view technical events", async (t) => {
  const salt = "a".repeat(32);
  const hash = createHash("sha256").update(salt + "\0student").digest("hex");
  const configured = { ...settings, DIARY_ADMIN_OWNER: salt + ":" + hash };
  const instance = createDiaryServer(configured);
  t.after(() => close(instance));
  const origin = await listen(instance);
  const headers = async (username) => ({
    Cookie: (await signIn(origin, username)).map((item) => item.split(";")[0]).join("; "),
  });
  assert.equal((await realFetch(origin + "/api/diary/admin")).status, 401);
  const other = await headers("other");
  assert.equal((await (await realFetch(origin + "/api/mmis/session", { headers: other })).json()).admin, undefined);
  assert.equal((await realFetch(origin + "/api/diary/admin", { headers: other })).status, 403);
  const signedOut = await realFetch(origin + "/admin");
  assert.equal(signedOut.status, 200);
  assert.match(await signedOut.text(), /reauth=1&amp;next=admin/);
  const oldSession = (await signIn()).map((item) => item.split(";")[0]).join("; ");
  const beforeReauth = await realFetch(origin + "/admin", { headers: { Cookie: oldSession } });
  assert.equal(beforeReauth.status, 403);
  assert.match(await beforeReauth.text(), /reauth=1&amp;next=admin/);
  const owner = { Cookie: (await signIn(origin, "student", true, oldSession))
    .map((item) => item.split(";")[0]).join("; ") };
  const ownerPage = await realFetch(origin + "/admin", { headers: owner });
  assert.equal(ownerPage.status, 200);
  assert.match(await ownerPage.text(), /name="diary-entry" content="admin"/);
  assert.equal((await (await realFetch(origin + "/api/mmis/session", { headers: owner })).json()).admin, true);
  assert.equal((await realFetch(origin + "/api/mmis/grades", { headers: owner })).status, 200);
  const reply = await realFetch(origin + "/api/diary/admin", { headers: owner });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get("Cache-Control"), "no-store");
  const output = await reply.text();
  assert.doesNotMatch(output, /fixture-token|Чужая запись|Физика|Иванова|student/);
  const stats = JSON.parse(output);
  assert.equal(stats.active, 2);
  assert.equal(stats.requests, 1);
  assert.equal(stats.events[0].kind, "gradebook");
  const restarted = createDiaryServer(configured);
  t.after(() => close(restarted));
  const afterRestart = await listen(restarted);
  assert.equal((await realFetch(afterRestart + "/api/diary/admin", { headers: owner })).status, 200);
});

test("the optional study AI accepts only owner messages and sends no account details", async (t) => {
  const salt = "a".repeat(32);
  const hash = createHash("sha256").update(salt + "\0student").digest("hex");
  const instance = createDiaryServer({
    ...settings, DIARY_ADMIN_OWNER: salt + ":" + hash, DIARY_OPENAI_API_KEY: "test-key",
  });
  t.after(() => close(instance));
  const origin = await listen(instance);
  const upstreamFetch = globalThis.fetch;
  const question = { role: "user", content: "Объясни дроби." };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url !== "https://api.openai.com/v1/responses") return upstreamFetch(url, options);
    calls.push(JSON.parse(options.body));
    assert.equal(options.headers.Authorization, "Bearer test-key");
    return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "Ответ" }] }] });
  });
  const other = (await signIn(origin, "other")).map((item) => item.split(";")[0]).join("; ");
  const owner = (await signIn(origin)).map((item) => item.split(";")[0]).join("; ");
  const ask = (Cookie, Origin = settings.DIARY_ORIGIN, messages = [question]) =>
    realFetch(origin + "/api/diary/study-chat", {
      method: "POST", headers: { Cookie, Origin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
    });
  assert.equal((await ask("")).status, 401);
  assert.equal((await ask(other)).status, 403);
  assert.equal((await ask(owner, "https://elsewhere.test")).status, 403);
  assert.equal((await ask(owner, settings.DIARY_ORIGIN, [{ role: "system", content: "Test" }])).status, 400);
  assert.equal(calls.length, 0);
  const response = await ask(owner);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { answer: "Ответ" });
  assert.equal(calls[0].store, false);
  assert.deepEqual(calls[0].input, [question]);
  assert.doesNotMatch(JSON.stringify(calls[0]), /fixture-token|test-key|[a-f0-9]{64}/);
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

test("catalog routes return group/teacher/room lists with detail fields", async () => {
  const groups = await realFetch(local + "/api/mmis/catalog/group");
  assert.equal(groups.status, 200);
  assert.equal(groups.headers.get("Cache-Control"), "private, max-age=3600");
  const { items: gItems } = await groups.json();
  assert.equal(gItems.length, 2);
  assert.equal(gItems[0].name, "ИС-21");
  assert.equal(gItems[0].source, "group");
  assert.equal(gItems[0].detail, "ИТ · 2 курс");
  assert.ok(!Object.hasOwn(gItems[1], "detail") || gItems[1].detail === "ИТ · 1 курс");

  const teachers = await realFetch(local + "/api/mmis/catalog/teacher");
  assert.equal(teachers.status, 200);
  const { items: tItems } = await teachers.json();
  assert.equal(tItems[0].source, "prepod");
  assert.equal(tItems[1].source, "teacher");

  const rooms = await realFetch(local + "/api/mmis/catalog/room");
  assert.equal(rooms.status, 200);
  const { items: rItems } = await rooms.json();
  assert.equal(rItems[0].name, "305");
  assert.equal(rItems[0].source, "room");
});

test("view route requires a session and returns schedule via the student's MMIS token", async () => {
  // No session → 401
  assert.equal((await realFetch(local + "/api/mmis/view/group/77")).status, 401);

  const sessionCookie = (await signIn()).map((item) => item.split(";")[0]).join("; ");
  const headers = { Cookie: sessionCookie };

  // group view
  const gr = await realFetch(local + "/api/mmis/view/group/77", { headers });
  assert.equal(gr.status, 200);
  const grBody = await gr.json();
  assert.equal(grBody.lessons[0].name, "Физика");
  assert.equal(grBody.lessons[0].date, "2026-12-07");

  // teacher view (idFromRasp → prepod source, but the view kind is "teacher" in the URL)
  const tr = await realFetch(local + "/api/mmis/view/teacher/17", { headers });
  assert.equal(tr.status, 200);
  assert.equal((await tr.json()).lessons[0].name, "Химия");

  // prepod view
  const pr = await realFetch(local + "/api/mmis/view/prepod/17", { headers });
  assert.equal(pr.status, 200);
  assert.equal((await pr.json()).lessons[0].name, "Химия");

  // room view
  const rm = await realFetch(local + "/api/mmis/view/room/5", { headers });
  assert.equal(rm.status, 200);
  assert.equal((await rm.json()).lessons[0].name, "Математика");

  // MMIS state=0 → 403
  const forbidden = await realFetch(local + "/api/mmis/view/group/88", { headers });
  assert.equal(forbidden.status, 403);
});
