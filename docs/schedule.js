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

const textDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const textWeekday = new Intl.DateTimeFormat("ru-RU", { weekday: "long" });
const noon = (day) => new Date(day + "T12:00:00");
const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function textRange(first, last) {
  const from = noon(first), to = noon(last);
  if (first.slice(0, 7) === last.slice(0, 7)) return `${from.getDate()}–${textDate.format(to)}`;
  return `${textDate.format(from)} — ${textDate.format(to)}`;
}

// The week as plain text that reads well when pasted into a chat.
// Each day is { day: "YYYY-MM-DD", lessons: [...] | null, controls: [...] }.
export function weekText(title, days, { teachers = false, link = "" } = {}) {
  // Weekdays always show; Saturday and Sunday only when something is on.
  const busy = ({ lessons, controls = [] }) => Boolean(lessons?.some((lesson) => !lesson.free) || controls.length);
  const shown = days.filter((entry, index) => index < 5 || busy(entry));
  if (!shown.some((entry) => entry.lessons !== null || busy(entry))) return "";
  const blocks = shown.map(({ day, lessons, controls = [] }) => {
    const lines = [`${capitalized(textWeekday.format(noon(day)))}, ${textDate.format(noon(day))}`];
    for (const control of controls.filter(({ number }) => !number)) {
      const details = [control.start, control.room ? "каб. " + control.room : ""].filter(Boolean);
      lines.push([`${controlLabels[control.kind]}: ${control.name || "без названия"}`, ...details].join(", "));
    }
    const list = (lessons || []).filter((lesson) => !lesson.free);
    list.forEach((lesson, index) => {
      const number = lesson.number || index + 1;
      const own = scheduledControl(lesson.name, lesson.topic);
      const kinds = new Set([own?.kind, ...controls.filter((item) => item.number === number).map(({ kind }) => kind)]);
      kinds.delete(undefined);
      const time = lesson.start && lesson.end ? `${lesson.start}–${lesson.end} ` : lesson.start ? lesson.start + " " : "";
      let line = `${number}. ${time}${own?.name || lesson.name}`;
      if (kinds.size) line += " — " + [...kinds].map((kind) => controlLabels[kind].toLowerCase()).join(", ");
      if (lesson.room) line += `, каб. ${lesson.room}`;
      if (teachers && lesson.teacher) line += `, ${lesson.teacher}`;
      if (lesson.replacement) line += " (замена)";
      lines.push(line);
    });
    if (!list.length && lines.length === 1) lines.push(lessons === null ? "Расписания нет" : "Нет пар");
    return lines.join("\n");
  });
  const head = `${title} · ${textRange(shown[0].day, shown.at(-1).day)}`;
  return [head, ...blocks, ...(link ? [`Расписание из Diary: ${link}`] : [])].join("\n\n");
}
