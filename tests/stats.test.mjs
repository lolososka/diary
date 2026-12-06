import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker, { parseVisit, readStats, recordVisit } from "../stats/src/index.js";
import { adminJs } from "../stats/src/admin-page.js";

// A minimal D1 stand-in over SQLite, enough for the statements the Worker uses.
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../stats/migrations/0001_visits.sql", import.meta.url), "utf8"));
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: () => /^\s*(SELECT|WITH)\b/i.test(sql) ?{ results: db.prepare(sql).all(...params) } : (db.prepare(sql).run(...params), { results: [] }),
  });
  return {
    sql: db,
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((item) => item.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const visit = (device, extra = {}) => parseVisit(JSON.stringify({ device, platform: "web", version: "1.1.26", ...extra }));
const minute = 60_000;
const start = Date.parse("2026-12-06T09:00:00Z");

test("reports are validated before they are stored", () => {
  assert.deepEqual(visit("device-0000000001", { name: "  Иванов\nИван ", group: "ИС-21" }),
    { device: "device-0000000001", platform: "web", version: "1.1.26", name: "Иванов Иван", grp: "ИС-21" });
  assert.equal(parseVisit("{"), null);
  assert.equal(visit("short"), null);
  assert.equal(visit("device-0000000001", { platform: "ios" }), null);
  assert.equal(visit("device-0000000001", { version: "1.1" }), null);
  assert.equal(parseVisit(JSON.stringify({ device: "device-0000000001", platform: "web", version: "1.1.26", name: "a".repeat(3000) })), null);
  assert.equal(visit("device-0000000001", { name: 5 }).name, "");
});

test("a visit starts after 30 minutes away and names earlier anonymous visits", async () => {
  const db = d1();
  assert.equal(await recordVisit(db, visit("phone-00000000001", { platform: "android" }), start), true);
  assert.equal(await recordVisit(db, visit("phone-00000000001", { platform: "android" }), start + 29 * minute), false);
  assert.equal(await recordVisit(db, visit("phone-00000000001", { platform: "android", name: "Петров Пётр", group: "ИС-21" }), start + 40 * minute), false);
  // The profile has not loaded yet: the device keeps its student and group.
  assert.equal(await recordVisit(db, visit("phone-00000000001", { platform: "android" }), start + 80 * minute), true);
  const rows = db.sql.prepare("SELECT name, grp FROM visits ORDER BY at").all();
  assert.deepEqual(rows.map(({ name, grp }) => [name, grp]), [["Петров Пётр", "ИС-21"], ["Петров Пётр", "ИС-21"]]);
});

test("the report counts people across devices and keeps another student apart", async () => {
  const db = d1();
  await recordVisit(db, visit("laptop-0000000001", { name: "Иванов Иван", group: "ТО-31" }), start);
  await recordVisit(db, visit("phone-00000000002", { platform: "pwa", version: "1.1.25", name: "Иванов Иван", group: "ТО-31" }), start + minute);
  // His newest visit runs neither the newest nor the first version he used.
  await recordVisit(db, visit("phone-00000000002", { platform: "pwa", version: "1.1.24", name: "Иванов Иван", group: "ТО-31" }), start + 2 * 60 * minute);
  await recordVisit(db, visit("tablet-0000000003"), start + 3 * minute);
  // Another student signs in on the same laptop.
  await recordVisit(db, visit("laptop-0000000001", { name: "Сидорова Анна", group: "ИС-21" }), start + 3 * 60 * minute);
  await recordVisit(db, visit("old-device-000004", { version: "1.1.23", name: "Иванов Иван", group: "ТО-31" }), start - 10 * 86_400_000);

  const stats = await readStats(db, start + 4 * 60 * minute);
  assert.deepEqual({ ...stats.totals, since: undefined }, {
    people: 3, visits: 6, today: 3, todayVisits: 5, week: 3, month: 3, newWeek: 2, since: undefined,
  });
  const people = Object.fromEntries(stats.people.map((row) => [row.name || "anon", row]));
  assert.equal(people["Иванов Иван"].visits, 4);
  assert.equal(people["Иванов Иван"].devices, 3);
  assert.equal(people["Иванов Иван"].version, "1.1.24");
  assert.deepEqual(people["Иванов Иван"].platforms.split(",").sort(), ["pwa", "web"]);
  assert.equal(people["Сидорова Анна"].grp, "ИС-21");
  assert.equal(people.anon.visits, 1);
  assert.deepEqual(stats.groups.map(({ grp, people: count, visits }) => [grp, count, visits]),
    [["ТО-31", 1, 4], ["ИС-21", 1, 1], ["", 1, 1]]);
  assert.deepEqual({ ...stats.days.at(-1) }, { day: "2026-12-06", visits: 5, people: 3 });
  assert.equal(stats.recent[0].name, "Сидорова Анна");
});

test("the Worker accepts reports from Diary only and guards the statistics", async () => {
  const env = { DB: d1(), ADMIN_TOKEN: "admin-token-0123456789", ALLOWED_ORIGINS: "https://diary-mmis.onrender.com" };
  const post = (origin, body) => worker.fetch(new Request("https://stats.test/v", {
    method: "POST", headers: origin ? { Origin: origin } : {}, body,
  }), env);
  const body = JSON.stringify({ device: "device-0000000009", platform: "web", version: "1.1.26", name: "<b>x</b>" });
  assert.equal((await post(null, body)).status, 403);
  assert.equal((await post("https://evil.example", body)).status, 403);
  assert.equal((await post("https://diary-mmis.onrender.com", "nope")).status, 400);
  const accepted = await post("https://diary-mmis.onrender.com", body);
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get("Access-Control-Allow-Origin"), "https://diary-mmis.onrender.com");

  const stats = (token) => worker.fetch(new Request("https://stats.test/api/stats",
    { headers: token ? { Authorization: "Bearer " + token } : {} }), env);
  assert.equal((await stats()).status, 401);
  assert.equal((await stats("admin-token-012345678X")).status, 401);
  const response = await stats("admin-token-0123456789");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).people[0].name, "<b>x</b>");
  assert.equal((await worker.fetch(new Request("https://stats.test/api/stats", { headers: { Authorization: "Bearer x" } }),
    { ...env, ADMIN_TOKEN: "" })).status, 401);

  const page = await worker.fetch(new Request("https://stats.test/"), env);
  assert.match(page.headers.get("Content-Security-Policy"), /script-src 'self'/);
  assert.match(await page.text(), /<script src="\/admin.js" defer><\/script>/);
  assert.doesNotThrow(() => new Function(adminJs));
  assert.match(adminJs, /const esc = /);
});
