const controlName = "(экзамен|экз\\.?|(?:(?:дифференцированный|дифф?\\.)\\s+)?зач[её]т(?: с оценкой)?)";
const controlPrefix = new RegExp(`^${controlName}(?=$|[\\s:—–(-])\\s*[:—–-]?\\s*`, "iu");
const controlSuffix = new RegExp(`\\s*(?:[([]|\\s[—–-]\\s)${controlName}\\s*[)\\]]?$`, "iu");

export const controlLabels = { exam: "Экзамен", credit: "Зачёт" };

export function scheduledControl(name, topic = "") {
  const marker = name.match(controlPrefix) || name.match(controlSuffix);
  const explicit = topic.trim().match(controlPrefix);
  const matched = marker || (explicit?.[0] === topic.trim() ? explicit : null);
  if (!matched) return null;
  const kind = /^экз/iu.test(matched[1]) ? "exam" : "credit";
  const subject = marker ? name.replace(controlPrefix, "").replace(controlSuffix, "").trim() : name;
  return { kind, name: subject };
}

export function semesterPeriod(day) {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  // The MMIS timetable groups February–July as spring and August–January as fall.
  if (month >= 2 && month <= 7) return { from: `${year}-02-01`, to: `${year}-07-31`, semester: 2 };
  const fall = month === 1 ? year - 1 : year;
  return { from: `${fall}-08-01`, to: `${fall + 1}-01-31`, semester: 1 };
}
