function text(value, limit, required = false) {
  if (
    typeof value !== "string" ||
    value.length > limit ||
    (required && !value.trim())
  )
    throw new Error("Неверный формат оценок MMIS.");
  return value.trim();
}

export function normalizeGradeAverage(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const score = typeof value === "number" ? value : Number(value.trim().replace(",", "."));
  return Number.isFinite(score) && score >= 1 && score <= 5 ? score : null;
}

export function gradeStats(marks) {
  let count = 0;
  let sum = 0;
  for (const { value, attendance } of marks) {
    if (attendance || !Number.isFinite(value) || value < 2 || value > 5) continue;
    count++;
    sum += value;
  }
  return { count, sum, average: count ? sum / count : null };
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

export function normalizeGrades(subjects) {
  if (!Array.isArray(subjects) || subjects.length > 200)
    throw new Error("Неверный список дисциплин MMIS.");
  let total = 0;
  return subjects.map((item) => {
    if (!item || !Array.isArray(item.marks))
      throw new Error("Неверный список оценок MMIS.");
    total += item.marks.length;
    if (total > 2000)
      throw new Error("Слишком много оценок в одном ответе MMIS.");
    const subject = text(item.subject, 160, true);
    const teacher = text(item.teacher ?? "", 160);
    const marks = item.marks.map((mark) => {
      if (!mark || typeof mark !== "object")
        throw new Error("Неверная запись об оценке.");
      const { value, date } = mark;
      if (
        value !== null &&
        (typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 2 ||
          value > 5)
      )
        throw new Error("Неверная оценка MMIS.");
      if (date != null) {
        const time =
          typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
            ? new Date(date + "T12:00:00Z")
            : null;
        if (
          !time ||
          !Number.isFinite(+time) ||
          time.toISOString().slice(0, 10) !== date
        )
          throw new Error("Неверная дата оценки.");
      }
      const period = {};
      for (const key of ["course", "semester", "session"]) {
        const number = typeof mark[key] === "number" || typeof mark[key] === "string" ? Number(mark[key]) : 0;
        if (Number.isInteger(number) && number > 0 && number <= 40) period[key] = number;
      }
      return {
        value,
        label: text(mark.label ?? "", 40),
        date: date ?? null,
        kind: text(mark.kind ?? "", 80),
        teacher: text(mark.teacher ?? "", 160),
        ...period,
      };
    });
    marks.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    return { subject, teacher, marks };
  });
}
