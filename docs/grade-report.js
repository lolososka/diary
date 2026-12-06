// Grade analytics for the profile and subject cards. It is a separate module so a browser
// never pairs a new app.js with an older cached copy of grades.js.
export function subjectKey(value) {
  return value.toLowerCase().replaceAll("ё", "е")
    .replace(/^(лек(?:ция)?|пр(?:актика)?|лаб(?:ораторная)?|сем(?:инар)?)\.?\s+/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const isGrade = (value) => Number.isFinite(value) && value >= 2 && value <= 5;
const compositeLabel = /^[2-5](?:\s*[/,;]\s*[2-5]|\s+[2-5])+$/u;

// One journal cell can hold several marks, such as "5/4": each of them counts.
export function markValues(mark) {
  if (!mark || mark.attendance) return [];
  if (isGrade(mark.value)) return [mark.value];
  if (Number.isFinite(mark.value)) return [];
  const label = typeof mark.label === "string" ? mark.label.trim() : "";
  return compositeLabel.test(label) ? label.match(/[2-5]/gu).map(Number) : [];
}

function emptyStats() {
  return { count: 0, sum: 0, average: null, distribution: { 2: 0, 3: 0, 4: 0, 5: 0 } };
}

function addGrade(stats, value) {
  stats.count++;
  stats.sum += value;
  stats.distribution[Math.min(5, Math.max(2, Math.round(value)))]++;
}

function finishStats(stats) {
  stats.average = stats.count ? stats.sum / stats.count : null;
  return stats;
}

export function gradeStats(marks) {
  const stats = emptyStats();
  for (const mark of marks) for (const value of markValues(mark)) addGrade(stats, value);
  return finishStats(stats);
}

// A final grade is rounded from the average: 4,50 gives 5, 3,50 gives 4, 2,50 gives 3.
const gradeSteps = [[4.5, 5], [3.5, 4], [2.5, 3]];
const tolerance = 1e-9;

export function expectedGrade(average) {
  if (!Number.isFinite(average)) return null;
  return gradeSteps.find(([threshold]) => average + tolerance >= threshold)?.[1] ?? 2;
}

export function nextGradeTarget(average) {
  if (!Number.isFinite(average)) return null;
  return gradeSteps.findLast(([threshold]) => average + tolerance < threshold)?.[0] ?? null;
}

// Summarises one period: the overall average, every subject, absences and the mean of subject averages.
// Archive records hold totals from earlier school years, so their marks are not stored on the device.
export function gradeReport(marks, archive = []) {
  const totals = emptyStats();
  const subjects = new Map();
  const subjectFor = (name) => {
    const label = typeof name === "string" ? name.trim() : "";
    const key = label && subjectKey(label);
    if (!key) return null;
    if (!subjects.has(key)) subjects.set(key, { key, name: label, marks: [], absences: 0, archived: false, ...emptyStats() });
    return subjects.get(key);
  };
  for (const mark of marks) {
    const subject = subjectFor(mark.subject);
    if (mark.attendance) {
      if (subject) subject.absences++;
      continue;
    }
    const values = markValues(mark);
    for (const value of values) {
      addGrade(totals, value);
      if (subject) addGrade(subject, value);
    }
    if (subject && values.length) subject.marks.push(mark);
  }
  for (const record of archive) {
    if (!record?.count && !record?.subjects?.length) continue;
    totals.count += record.count;
    totals.sum += record.sum;
    record.distribution?.forEach((count, index) => totals.distribution[index + 2] += count);
    for (const [name, count, sum, absences] of record.subjects ?? []) {
      const subject = subjectFor(name);
      if (!subject) continue;
      subject.count += count;
      subject.sum += sum;
      subject.absences += absences;
      subject.archived = true;
    }
  }
  finishStats(totals);
  const list = [...subjects.values()].map(finishStats);
  const graded = list.filter(({ count }) => count);
  return {
    ...totals,
    subjects: list,
    subjectAverage: graded.length ? graded.reduce((sum, { average }) => sum + average, 0) / graded.length : null,
  };
}

// Compact yearly record for the journal archive: totals, the 2–5 distribution and subject totals.
export function archiveSummary(marks) {
  const report = gradeReport(marks);
  return {
    count: report.count,
    sum: report.sum,
    distribution: [2, 3, 4, 5].map((value) => report.distribution[value]),
    subjects: report.subjects.slice(0, 80).map(({ name, count, sum, absences }) =>
      [name.slice(0, 100), count, sum, absences]),
  };
}

export function validArchiveRecord(record) {
  const count = (value) => Number.isInteger(value) && value >= 0 && value <= 5000;
  const totals = (value, sum) => count(value) && Number.isFinite(sum) && sum >= 2 * value && sum <= 5 * value;
  if (!record || !totals(record.count, record.sum)) return null;
  const clean = { count: record.count, sum: record.sum };
  const { distribution, subjects } = record;
  if (Array.isArray(distribution) && distribution.length === 4 && distribution.every(count) &&
      distribution.reduce((sum, value) => sum + value, 0) === record.count &&
      Array.isArray(subjects) && subjects.length <= 80 &&
      subjects.every((row) => Array.isArray(row) && row.length === 4 && typeof row[0] === "string" &&
        row[0].trim() && row[0].length <= 100 && totals(row[1], row[2]) && count(row[3]))) {
    clean.distribution = [...distribution];
    clean.subjects = subjects.map((row) => [...row]);
  }
  return clean;
}

export function marksNeeded({ count, sum }, value, target) {
  if (!count) return value >= target ? 1 : null;
  const deficit = target * count - sum;
  const tolerance = Number.EPSILON * Math.max(sum, target * count) * 8;
  if (deficit <= tolerance) return 0;
  if (value <= target) return null;
  const needed = (deficit - tolerance) / (value - target);
  return Math.max(1, Math.ceil(needed));
}
