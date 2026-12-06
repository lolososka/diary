import assert from "node:assert/strict";
import test from "node:test";
import {
  archiveSummary, expectedGrade, gradeReport, gradeStats, markValues, marksNeeded, nextGradeTarget,
  validArchiveRecord,
} from "../docs/grade-report.js";

test("the average uses numeric marks and excludes attendance and credits", () => {
  const marks = [{ value: 2 }, { value: 5 }, { value: 4, attendance: true }, { value: null, label: "Зачёт" }];
  assert.deepEqual(gradeStats(marks), { count: 2, sum: 7, average: 3.5, distribution: { 2: 1, 3: 0, 4: 0, 5: 1 } });
});

test("a journal cell with two marks counts both of them", () => {
  assert.deepEqual(markValues({ value: null, label: "5/4" }), [5, 4]);
  assert.deepEqual(markValues({ value: null, label: "4 5 3" }), [4, 5, 3]);
  assert.deepEqual(markValues({ value: 4, label: "4" }), [4]);
  assert.deepEqual(markValues({ value: null, label: "н/а" }), []);
  assert.deepEqual(markValues({ value: null, label: "10/5" }), []);
  assert.deepEqual(markValues({ value: 1, label: "1" }), []);
  assert.deepEqual(markValues({ value: null, label: "5/4", attendance: true }), []);
  assert.equal(gradeStats([{ value: null, label: "5/4" }, { value: 3 }]).average, 4);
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

test("final grades round from the average at x,50", () => {
  assert.equal(expectedGrade(4.5), 5);
  assert.equal(expectedGrade(4.49), 4);
  assert.equal(expectedGrade(3.5), 4);
  assert.equal(expectedGrade(2.5), 3);
  assert.equal(expectedGrade(2.4), 2);
  assert.equal(expectedGrade(null), null);
  assert.equal(nextGradeTarget(3.2), 3.5);
  assert.equal(nextGradeTarget(4.2), 4.5);
  assert.equal(nextGradeTarget(2), 2.5);
  assert.equal(nextGradeTarget(4.5), null);
});

test("the report matches a semester with 19 fives, 20 fours and 8 threes", () => {
  const marks = [
    ...Array.from({ length: 19 }, (_, i) => ({ subject: i % 2 ? "Физика" : "Математика", value: 5 })),
    ...Array.from({ length: 20 }, () => ({ subject: "Математика", value: 4 })),
    ...Array.from({ length: 8 }, () => ({ subject: "История", value: 3 })),
    { subject: "История", label: "СО", attendance: true },
    { subject: "Лек. История", label: "ОК", attendance: true },
    { subject: "Химия", label: "Д", attendance: true },
  ];
  const report = gradeReport(marks);
  assert.equal(report.count, 47);
  assert.equal(report.sum, 199);
  assert.equal(report.average.toFixed(2), "4.23");
  assert.deepEqual(report.distribution, { 2: 0, 3: 8, 4: 20, 5: 19 });
  const subjects = Object.fromEntries(report.subjects.map((item) => [item.name, item]));
  assert.equal(subjects["Физика"].average, 5);
  assert.equal(subjects["История"].average, 3);
  assert.equal(subjects["История"].absences, 2);
  assert.equal(subjects["Химия"].count, 0);
  assert.equal(subjects["Химия"].absences, 1);
  const maths = subjects["Математика"];
  assert.equal(maths.count, 30);
  assert.equal(report.subjectAverage, (5 + 3 + maths.average) / 3);
});

test("archived school years join the all-time report without their marks", () => {
  const archived = archiveSummary([
    { subject: "Математика", value: 5 }, { subject: "Математика", value: 3 },
    { subject: "Физика", label: "5/5" }, { subject: "Физика", label: "СО", attendance: true },
  ]);
  assert.deepEqual(archived, {
    count: 4, sum: 18, distribution: [0, 1, 0, 3],
    subjects: [["Математика", 2, 8, 0], ["Физика", 2, 10, 1]],
  });
  assert.deepEqual(validArchiveRecord({ ...archived, complete: true, at: "x" }), archived);
  assert.deepEqual(validArchiveRecord({ count: 2, sum: 9 }), { count: 2, sum: 9 });
  assert.deepEqual(validArchiveRecord({ ...archived, distribution: [0, 0, 0, 3] }), { count: 4, sum: 18 });
  assert.equal(validArchiveRecord({ count: 2, sum: 11 }), null);

  const report = gradeReport([{ subject: "Математика", value: 4 }], [archived, { count: 1, sum: 2 }]);
  assert.equal(report.count, 6);
  assert.equal(report.sum, 24);
  assert.equal(report.average, 4);
  assert.deepEqual(report.distribution, { 2: 0, 3: 1, 4: 1, 5: 3 });
  const maths = report.subjects.find(({ name }) => name === "Математика");
  assert.equal(maths.count, 3);
  assert.equal(maths.marks.length, 1);
  assert.equal(maths.archived, true);
  assert.equal(report.subjects.find(({ name }) => name === "Физика").absences, 1);
});
