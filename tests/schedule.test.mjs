import test from "node:test";
import assert from "node:assert/strict";
import { scheduledControl, semesterPeriod } from "../docs/schedule.js";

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
