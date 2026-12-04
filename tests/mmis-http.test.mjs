import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDiaryServer } from "../server/mmis.mjs";

const realFetch = globalThis.fetch;
let server;
let local;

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
        ? json({ state: 1, data: { accessToken: "fixture-token" } })
        : json({ state: -1, msg: "invalid" }, 400);
    }
    if (path === "/api/tokenauth")
      return json({ state: 1, data: { user: { userID: -42 } } });
    if (path === "/api/EducationalActivity/ZachBook") {
      assert.equal(new URL(address).searchParams.get("studentID"), "null");
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      return json({ state: 1, data: { zachBook: [
        { dis: "Физика", teacherName: "Иванова", markNumber: 5, mark: "5", date: "03.12.2026", controlForm: "Экзамен" },
        { dis: "История", teacherName: "Петров", markNumber: 7, mark: "Зачтено", controlForm: "Зачёт" },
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
    throw new Error("Unexpected upstream request: " + address);
  };
  server = createDiaryServer({
    DIARY_ORIGIN: "https://diary.example.test",
    DIARY_SCOPE_SECRET: "1234567890abcdef1234567890abcdef",
    MMIS_PROVIDERS: JSON.stringify([{ id: "eatk", name: "ЕАТК", mode: "password", origin: "http://82.194.246.66" }]),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  local = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
});

test("student login returns only the account's normalized gradebook and schedule", async () => {
  const start = await realFetch(local + "/auth/mmis/start?provider=eatk");
  assert.equal(start.status, 200);
  const cookie = start.headers.getSetCookie()[0].split(";")[0];
  const state = /name="state" value="([a-f0-9]{64})"/.exec(await start.text())?.[1];
  assert.ok(state);
  const login = await realFetch(local + "/auth/mmis/password", {
    method: "POST", redirect: "manual",
    headers: { Cookie: cookie, Origin: "https://diary.example.test", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ state, username: "student", password: "correct" }),
  });
  assert.equal(login.status, 303);
  const sessionCookie = login.headers.getSetCookie().find((item) => item.startsWith("__Host-diary-session=")).split(";")[0];
  const session = await realFetch(local + "/api/mmis/session", { headers: { Cookie: sessionCookie } });
  const account = await session.json();
  assert.equal(account.grades, true);
  assert.equal(account.schedule, true);
  const grades = await realFetch(local + "/api/mmis/grades", { headers: { Cookie: sessionCookie } });
  assert.equal(grades.status, 200);
  const output = await grades.text();
  assert.doesNotMatch(output, /fixture-token/);
  const rows = JSON.parse(output).subjects;
  assert.equal(rows[0].marks[0].value, 5);
  assert.equal(rows[0].marks[0].date, "2026-12-03");
  assert.equal(rows[1].marks[0].label, "Зачтено");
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
});

test("password login rejects requests without matching browser state", async () => {
  const response = await realFetch(local + "/auth/mmis/password", {
    method: "POST",
    headers: { Origin: "https://diary.example.test", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ state: "0".repeat(64), username: "student", password: "correct" }),
  });
  assert.equal(response.status, 400);
});
