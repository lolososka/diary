const moscowDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" });
const absenceCodes = new Map([
  ...["Д", "D"].map((label) => [label, "duty"]),
  ...["ОК", "OK", "OК", "ОK"].map((label) => [label, "ok"]),
  ...["СО", "CO", "CО", "СO"].map((label) => [label, "so"]),
]);
const field = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";

function ownJournal(data, studentId, today) {
  const { journalData, journalInfo, journalVal, journalDates } = data;
  if (!Array.isArray(journalData) || !Array.isArray(journalVal) ||
      !Array.isArray(journalDates) || journalDates.length > 2000)
    throw new Error("Unexpected MMIS journal");
  const own = journalData.find((row) => Math.abs(Number(row?.id)) === Math.abs(studentId));
  const subject = field(journalInfo?.dis, 100);
  const marks = [];
  const attendance = {};
  if (!own || !subject) return { marks, attendance };
  const teacher = field(journalInfo.teacherName, 100);
  const kind = field(journalInfo.type, 80);
  const values = new Map();
  for (const value of journalVal) {
    const label = field(value?.value, 40);
    const absence = absenceCodes.get(label.toUpperCase()) ||
      (value?.isPass || value?.isValidPass === true ? "other" : "");
    if (!value?.isMark && !value?.isPass && !absence) continue;
    values.set(String(value.id), { label, absence, attendance: Boolean(absence),
      number: Number(value.numberValue) || (/^[2-5]$/.test(label) ? Number(label) : null) });
  }
  const seen = new Set();
  for (const item of journalDates) {
    const id = String(item?.dateID ?? "");
    const date = field(item?.date, 10);
    if (item?.virtual || item?.isVirtual || !/^\d+$/.test(id) || seen.has(id) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) continue;
    const parsed = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) continue;
    seen.add(id);
    const value = values.get(String(own[id]));
    // MMIS stores actual lesson columns in journalDates, including blank grade cells.
    if (date < today || item.confirmedTeacher || value) {
      const day = attendance[date] ??= { total: 0 };
      day.total++;
      if (value?.absence) day[value.absence] = (day[value.absence] || 0) + 1;
    }
    if (!value?.label) continue;
    const number = value.number >= 2 && value.number <= 5 ? value.number :
      /^[2-5]$/.test(value.label) ? Number(value.label) : null;
    marks.push({ date, subject, teacher, kind, label: value.label, attendance: value.attendance,
      value: !value.attendance ? number : null });
  }
  return { marks, attendance };
}

export function journalYear() {
  const date = moscowDate.format(new Date());
  return +date.slice(0, 4) - (date.slice(5, 7) < "09" ? 1 : 0);
}

export async function fetchStudentJournal(studentId, getJson, isActive, year = journalYear()) {
  const today = moscowDate.format(new Date());
  const deadline = Date.now() + 42_000;
  const ids = new Set();
  let listComplete = true;
  for (const semester of [1, 2]) {
    if (!isActive()) throw new Error("Session ended");
    try {
      const list = await getJson("/api/Journals/JournalList?prepID=null&groupID=null&typeJournal=1" +
        `&year=${year}-${year + 1}&sem=${semester}`);
      if (!Array.isArray(list?.returnList) || list.returnList.length > 1000)
        throw new Error("Unexpected MMIS journal list");
      for (const row of list.returnList) {
        const id = Number(row?.id);
        if (Number.isSafeInteger(id) && id > 0) ids.add(id);
      }
    } catch (error) {
      if (error.status === 401) throw error;
      listComplete = false;
    }
  }
  if (ids.size > 80) throw new Error("Too many MMIS journals");

  const items = [...ids];
  const journals = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, async () => {
    while (next < items.length && isActive() && Date.now() < deadline) {
      const index = next++;
      try {
        const data = await getJson("/api/Journals/Journal?journalID=" + items[index]);
        journals[index] = ownJournal(data, studentId, today);
      } catch (error) {
        if (error.status === 401) throw error;
        if (error.status === 429) return;
      }
    }
  }));
  const marks = [];
  const attendanceDays = {};
  let loaded = 0;
  for (const journal of journals) {
    if (!journal) continue;
    loaded++;
    marks.push(...journal.marks);
    if (marks.length > 5000) throw new Error("Too many journal marks");
    for (const [date, counts] of Object.entries(journal.attendance)) {
      const day = attendanceDays[date] ??= { total: 0 };
      for (const [key, count] of Object.entries(counts)) day[key] = (day[key] || 0) + count;
    }
  }
  const complete = listComplete && loaded === items.length;
  if (!complete && !loaded) throw new Error("MMIS journals are unavailable");
  return { complete, loaded, total: items.length, marks, attendanceDays, attendanceVersion: 2 };
}
