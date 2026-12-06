import test from "node:test";
import assert from "node:assert/strict";
import { scheduledControl, semesterPeriod, weekText } from "../docs/schedule.js";

test("the timetable recognizes named assessments and avoids ordinary topics", () => {
  assert.deepEqual(scheduledControl("Экзамен: Физика"), { kind: "exam", name: "Физика" });
  assert.deepEqual(scheduledControl("Физика (экзамен)"), { kind: "exam", name: "Физика" });
  assert.deepEqual(scheduledControl("Физика", "Дифф. зачёт"), { kind: "credit", name: "Физика" });
  assert.equal(scheduledControl("Зачётные единицы"), null);
  assert.equal(scheduledControl("Физика", "Подготовка к экзамену"), null);
});

test("January belongs to the fall semester and February starts spring", () => {
  assert.deepEqual(semesterPeriod("2027-01-31"), { from: "2026-08-01", to: "2027-01-31", semester: 1 });
  assert.deepEqual(semesterPeriod("2027-02-01"), { from: "2027-02-01", to: "2027-07-31", semester: 2 });
});

const week = (entries) => ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]
  .map((day, index) => ({ day, lessons: null, controls: [], ...entries[index] }));

test("a week reads as plain text for a chat", () => {
  const text = weekText("ИС-21", week([
    { lessons: [
      { number: 1, start: "08:30", end: "10:00", name: "Математика", room: "305", teacher: "Иванова Е. В." },
      { name: "Окно", free: true, number: 2 },
      { number: 3, start: "11:50", end: "13:20", name: "Физика (экзамен)", room: "210", replacement: true },
    ] },
    { lessons: [] },
    { lessons: [{ number: 2, start: "10:10", end: "11:40", name: "История" }],
      controls: [{ kind: "credit", name: "Химия", start: "14:00", room: "101" }, { kind: "credit", number: 2 }] },
    {},
    { lessons: [] },
    { lessons: [] },
    { lessons: [{ number: 1, name: "Практика" }] },
  ]));
  assert.equal(text, [
    "ИС-21 · 7–13 декабря",
    "Понедельник, 7 декабря\n1. 08:30–10:00 Математика, каб. 305\n3. 11:50–13:20 Физика — экзамен, каб. 210 (замена)",
    "Вторник, 8 декабря\nНет пар",
    "Среда, 9 декабря\nЗачёт: Химия, 14:00, каб. 101\n2. 10:10–11:40 История — зачёт",
    "Четверг, 10 декабря\nРасписания нет",
    "Пятница, 11 декабря\nНет пар",
    "Воскресенье, 13 декабря\n1. Практика",
  ].join("\n\n"));
});

test("teachers and a link are optional and an unknown week has no text", () => {
  const days = week([{ lessons: [{ number: 1, name: "Физика", teacher: "Петров П. П." }] }]);
  const text = weekText("Моё расписание", days, { teachers: true, link: "https://diary-mmis.onrender.com/" });
  assert.match(text, /^Моё расписание · 7–11 декабря\n/);
  assert.match(text, /1\. Физика, Петров П\. П\./);
  assert.match(text, /\n\nРасписание из Diary: https:\/\/diary-mmis\.onrender\.com\/$/);
  assert.equal(weekText("ИС-21", week([])), "");
  const turn = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]
    .map((day) => ({ day, lessons: [] }));
  assert.match(weekText("ИС-21", turn), /^ИС-21 · 28 декабря — 1 января\n/);
});
