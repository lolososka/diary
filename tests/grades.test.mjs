import assert from "node:assert/strict";
import test from "node:test";
import { gradeStats, marksNeeded } from "../docs/grades.js";

test("the average uses numeric marks and excludes attendance and credits", () => {
  const marks = [{ value: 2 }, { value: 5 }, { value: 4, attendance: true }, { value: null, label: "Зачёт" }];
  assert.deepEqual(gradeStats(marks), { count: 2, sum: 7, average: 3.5 });
});

test("the planner handles exact thresholds, empty marks and unreachable targets", () => {
  const stats = gradeStats([2, 3, 4].map((value) => ({ value })));
  assert.equal(marksNeeded(stats, 5, 3.5), 1);
  assert.equal(marksNeeded(stats, 4, 3.5), 3);
  assert.equal(marksNeeded(stats, 5, 4), 3);
  assert.equal(marksNeeded(stats, 4, 4), null);
  assert.equal(marksNeeded(stats, 4, 3), 0);
  assert.equal(marksNeeded(gradeStats([{ value: 3.49 }]), 4, 3.5), 1);
  assert.equal(marksNeeded(gradeStats([]), 5, 5), 1);
  assert.equal(marksNeeded(gradeStats([]), 4, 5), null);
});
