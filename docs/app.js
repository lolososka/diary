import { getSyncUrl, fetchCsv, readCsvResponse } from "./sync.js";
import { normalizeGradeAverage, normalizeGrades } from "./grades.js";
import {
  archiveSummary, expectedGrade, gradeReport, gradeStats, marksNeeded, nextGradeTarget, subjectKey, validArchiveRecord,
} from "./grade-report.js";
import { controlLabels, scheduledControl, semesterPeriod, weekText } from "./schedule.js";
import { collegeGroups } from "./college-groups.js";
const MMIS_ANDROID =
  "https://play.google.com/store/apps/details?id=mmis.mobile";
const MMIS_RUSTORE = "https://www.rustore.ru/catalog/app/mmis.mobile";
const MMIS_IOS = "https://apps.apple.com/ru/app/id1469067207";
const MMIS_WEB_LOGIN = "https://diary-mmis.onrender.com/";
const STATS_ORIGIN = "https://diary-stats.spiny-giganotosaurus.workers.dev";
const VERSION = "1.1.31";
const INTRO_KEY = "diary.intro.v1";
const directMmis = typeof globalThis.DiaryAndroid?.signInMmis === "function";
const browserApp = !globalThis.DiaryAndroid;
const androidBrowser = browserApp && /Android/i.test(navigator.userAgent);
const apkDownload = "https://github.com/lolososka/diary/releases/latest/download/Diary.apk";
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const mmisGroupId = "mmis-eatk";
const mmisAccountMeta = document.querySelector('meta[name="diary-mmis-account"]');
const hostedMmis = mmisAccountMeta?.content === "hosted";
const hasMmisAccount = Boolean(directMmis || mmisAccountMeta);
// The app and the hosted site read the MMIS lists of groups, teachers and rooms; a static copy cannot.
const liveSchedules = directMmis || hostedMmis;
const browserAccountKey = "diary.web.signed-in";
const localKey = "diary.v1";
let storageKey = localKey;
let currentMmisSession;
let pendingMmisGrades;
let pendingMmisAverage;
let pendingMmisSchedule;
let pendingMmisJournal;
let loadingJournalHistory;
const canReadJournal = (session = currentMmisSession) => Boolean(session?.journal || (directMmis && session?.schedule));
const automaticRefreshAt = new Map();
let refreshFrame = 0;
let pendingCalendarRender = false;
const changedMmisData = new Set();

const $ = (s) => document.querySelector(s),
  icon = (n) =>
    `<svg aria-hidden="true"><use href="./assets/icons.svg#${n}"/></svg>`,
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const localGroup = { id: "local", name: "Моё расписание" };
const initial = {
  dark: true,
  motion: true,
  glass: true,
  windows: true,
  groups: [localGroup],
  group: localGroup.id,
  days: {},
  imports: {},
  syncedDays: {},
};
// Used while the saved store is validated at startup, so it is declared before readStore().
const profilePeriods = { semester: "Семестр", year: "Год", all: "Всё время" };
let store;
let tab = "home",
  last = "home",
  date = new Date(),
  modal = $("#modal"),
  toastTimer;
let viewedSchedule;
let searchKind = "group";
let searchQuery = "";
let openingSchedule;
let profileSubject = "";
let profileMarkLimit = 12;
let profileRefresh;
let profileGradeNotice = "";
let profileFilter = "all";
let profileSort = "low";
let profileQuery = "";
const profileReports = new WeakMap();
const gradeSourceCache = new WeakMap();
const scheduleCatalogs = new Map();
const scheduleKinds = { group: "Группы", teacher: "Преподаватели", room: "Аудитории" };
const localSchedules = new WeakMap();
const knownCollegeGroups = collegeGroups.entries.map(([name, department, course]) => ({
  name, detail: [department, course].filter(Boolean).join(" · "),
  key: subjectKey([name, department, course].join(" ")),
}));
const dateFormats = new Map();
const journalDays = new WeakMap();
const attendanceCache = new WeakMap();
const main = $("#main");
const webLoginLink = (style = "secondary") =>
  `<a class="${style} web-login" href="${MMIS_WEB_LOGIN}">Войти в ММИС</a>`;
const daykey = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
  today = () => new Date(),
  fmt = (d, options) => {
    const key = JSON.stringify(options);
    if (!dateFormats.has(key)) dateFormats.set(key, new Intl.DateTimeFormat("ru-RU", options));
    return dateFormats.get(key).format(d);
  },
  add = (d, n) => {
    let x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  },
  mondayFor = (d) => add(d, -((d.getDay() + 6) % 7)),
  cap = (s) => s.charAt(0).toUpperCase() + s.slice(1),
  group = (data = store) =>
    data.groups.find((g) => g.id === data.group) || data.groups[0],
  key = () => group().id + "@" + daykey(date);
let storageError = false;
function isDayKey(day) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    daykey(new Date(day + "T12:00:00")) === day;
}

function readStore() {
  storageError = false;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved)
      return validateBackup(`{"format":"diary-backup-v1","data":${saved}}`);
  } catch {
    storageError = true;
  }
  return structuredClone(initial);
}
store = readStore();

function save(next = store) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    storageError = false;
    return true;
  } catch {
    storageError = true;
    notify("Браузер не разрешил постоянное сохранение");
    return false;
  }
}
function notify(s) {
  clearTimeout(toastTimer);
  $("#toast").textContent = s;
  $("#toast").classList.remove("hidden");
  toastTimer = setTimeout(() => $("#toast").classList.add("hidden"), 2400);
}
function dayLessons(d) {
  if (tab === "schedule" && viewedSchedule) {
    const day = daykey(d);
    const { days, from, to, source } = viewedSchedule;
    return days[day] ?? (source === "Расписание ММИС" && day >= from && day <= to ? [] : null);
  }
  return ownDayLessons(daykey(d), store);
}
function ownDayLessons(day, data) {
  const id = group(data).id;
  const k = id + "@" + day;
  if (id === mmisGroupId && data.mmisSchedule) {
    const { days, from, to } = data.mmisSchedule;
    if (day >= from && day <= to) return days[day] || [];
  }
  if (Object.hasOwn(data.days, k)) return data.days[k];
  return null;
}
function lessons() {
  return dayLessons(date) || [];
}
function controlsForDay(day, slots, snapshot) {
  if (snapshot?.controlDays) return snapshot.controlDays[day] || [];
  return slots.flatMap((lesson) => {
    const control = !lesson.free && scheduledControl(lesson.name, lesson.topic);
    return control ? [{ ...control, number: lesson.number, end: lesson.end }] : [];
  });
}

function scheduleControls(day, slots) {
  const snapshot = tab === "schedule" && viewedSchedule ? viewedSchedule :
    group().id === mmisGroupId && store.mmisSchedule;
  return controlsForDay(day, slots, snapshot && day >= snapshot.from && day <= snapshot.to ? snapshot : null);
}
function visibleLessons(list) {
  const entries = [...list];
  if (list.some((l, i) => (l.number || i + 1) === 4)) return entries;
  const before = list.some((l, i) => !l.free && (l.number || i + 1) < 4);
  const after = list.findIndex((l, i) => !l.free && (l.number || i + 1) > 4);
  if (before && after !== -1) {
    const gap = list.findIndex((l, i) => (l.number || i + 1) > 4);
    entries.splice(gap, 0, { name: "Окно", free: true, number: 4 });
  }
  return entries;
}
function dayState(d) {
  const list = dayLessons(d);
  if (list === null) return { cls: "", label: "расписание неизвестно", count: null };
  const n = list.filter((l) => !l.free).length;
  const control = scheduleControls(daykey(d), list);
  const types = [...new Set(control.map(({ kind }) => controlLabels[kind].toLowerCase()))];
  const label = n === 0 ? "нет пар" : n === 1 ? "1 пара" : n <= 4 ? n + " пары" : n + " пар";
  return {
    cls: types.length ? "control-day" : n === 0 ? "off" : n <= 2 ? "short" : n === 4 ? "four" : "",
    count: n,
    label: [label, ...types].join(", "),
  };
}
let colorMode;
function appearance() {
  document.documentElement.classList.toggle("light", !store.dark);
  document.documentElement.classList.toggle("no-glass", !store.glass);
  document.documentElement.classList.toggle("no-motion", !store.motion);
  if (colorMode !== store.dark) {
    colorMode = store.dark;
    document.querySelector("meta[name=theme-color]").content = colorMode ? "#101010" : "#f4f4f4";
    globalThis.DiaryAndroid?.setLightSystemBars?.(!colorMode);
  }
}
function navigate(t) {
  if (t !== "search" && openingSchedule) {
    openingSchedule.abort();
    openingSchedule = undefined;
  }
  if (t === "settings" && tab !== "settings") last = tab;
  if (t === "schedule" && tab !== "schedule" && viewedSchedule?.date) date = viewedSchedule.date;
  tab = t;
  if (t === "home") date = today();
  $("#flame-message").textContent = "";
  render();
  window.scrollTo(0, 0);
}
function render() {
  appearance();
  document.documentElement.classList.toggle("web-client", browserApp);
  if (document.body.dataset.view !== tab) renderTabs();
  renderFlame();
  renderCurrentScreen();
}

function renderTabs() {
  document.body.dataset.view = tab;
  document.documentElement.classList.toggle("home-view", tab === "home");
  const titles = {
    home: "Дневник",
    schedule: "Расписание",
    search: "Поиск расписания",
    profile: "Профиль",
    settings: "Настройки",
  };
  $("#title").textContent = titles[tab];
  $("#settingsBtn").innerHTML = icon(tab === "settings" ? "back" : "settings");
  $("#settingsBtn").setAttribute(
    "aria-label",
    tab === "settings" ? "Назад" : "Настройки",
  );
  navButtons.forEach((button, index) => {
    const selected = tab === button.dataset.tab;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-current", selected ? "page" : "false");
    if (selected) navPill.style.setProperty("--pill-stop", `${index * 100}%`);
  });
  navPill.style.opacity = tab === "settings" ? "0" : "1";
}

function renderCurrentScreen() {
  if (tab === "schedule" && main.querySelector(".week.nav-held")) {
    pendingCalendarRender = true;
    return;
  }
  if (tab === "search") {
    if ($("#schedule-search")) renderScheduleResults();
    else renderScheduleSearch();
  }
  else if (tab === "profile") renderProfile();
  else if (tab === "settings") renderSettings();
  else renderSchedule();
}

function updateMmisScreen(section) {
  changedMmisData.add(section);
  if (refreshFrame) return;
  refreshFrame = requestAnimationFrame(() => {
    refreshFrame = 0;
    const journalChanged = changedMmisData.has("journal");
    const scheduleChanged = changedMmisData.has("schedule");
    const gradesChanged = changedMmisData.has("grades");
    changedMmisData.clear();
    if (journalChanged) renderFlame();
    if (modal.open && (journalChanged || gradesChanged || scheduleChanged))
      modal.querySelector("#study-report")?.dispatchEvent(new Event("diary:grades-updated"));
    if ((tab === "home" && (journalChanged || scheduleChanged)) ||
        (tab === "schedule" && !viewedSchedule && (scheduleChanged || journalChanged)) ||
        (tab === "profile" && (journalChanged || gradesChanged)) ||
        (tab === "search" && scheduleChanged))
      renderCurrentScreen();
  });
}
function renderSchedule(keepWeek = false) {
  const monday = mondayFor(date),
    ls = lessons();
  const isHome = tab === "home";
  const browsing = !isHome && viewedSchedule;
  if (browsing) browsing.date = date;
  const isMmisGroup = !browsing && group().id === mmisGroupId;
  const journal = isMmisGroup ? journalForDay(daykey(date), ls) : new Map();
  const controls = scheduleControls(daykey(date), ls);
  const heading =
    daykey(date) === daykey(today())
      ? "Сегодня"
      : cap(fmt(date, { weekday: "long" }));
  let html = `<section class="week-panel glass" aria-label="${isHome ? "Сводка на сегодня" : "Календарь"}">
    <div class="bar ${isHome ? "" : "calendar-toolbar"}">
    <button class="groupbtn" data-action="search">${icon("search")}<span>${esc(browsing ? browsing.name : group().name)}</span>${icon("down")}</button>
    ${isHome ? '<button class="secondary compact" data-action="schedule">Вся неделя</button>'
      : `<div class="calendar-actions"><button class="calendar-today calendar-share" data-action="weekText" aria-label="Расписание недели текстом">${icon("send")}<span>Текстом</span></button>
        <button class="calendar-today" data-action="today">Сегодня</button></div>`}</div>`;
  if (isHome)
    html += `<div class="date-summary"><strong>${esc(fmt(date, { day: "numeric", month: "long" }))}</strong><span>${esc(cap(fmt(date, { weekday: "long" })))}${group().id === mmisGroupId && dayState(date).count !== null ? " · " + dayState(date).label : ""}</span></div>`;
  else {
    const end = add(monday, 6);
    const showYear = end.getFullYear() !== today().getFullYear() || monday.getFullYear() !== end.getFullYear();
    const range = `${fmt(monday, { day: "numeric", month: "short", ...(monday.getFullYear() !== end.getFullYear() ? { year: "numeric" } : {}) })} — ${fmt(end, { day: "numeric", month: "short", ...(showYear ? { year: "numeric" } : {}) })}`;
    html += `<div class="weeknav week-heading">
        <button data-action="prev" aria-label="Предыдущая неделя">${icon("left")}</button>
        <p class="week-range" aria-live="polite">${esc(range)}</p>
        <button data-action="next" aria-label="Следующая неделя">${icon("right")}</button>
      </div><div class="week" data-week="${daykey(monday)}"><div class="pill" aria-hidden="true"></div>`;
    for (let i = 0; i < 7; i++) {
      let d = add(monday, i),
        status = dayState(d);
      const selected = daykey(d) === daykey(date);
      html += `<button class="day ${status.cls} ${selected ? "active" : ""} ${daykey(d) === daykey(today()) ? "today" : ""}" data-date="${daykey(d)}" aria-pressed="${selected}" aria-label="${esc(fmt(d, { weekday: "long", day: "numeric", month: "long" }))}, ${status.label}"><small>${["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"][i]}</small>${d.getDate()}<small class="pair-count" aria-hidden="true">${status.count ?? "·"}</small></button>`;
    }
    html += "</div>";
  }
  html += `</section>${browsing ? '<button class="secondary compact back-to-own" data-action="ownSchedule">Моё расписание</button>' : ""}<div class="schedule-content">`;
  const contentStart = html.length;
  html += `<section class="agenda" aria-labelledby="day-heading"><div class="bar agenda-head"><h2 id="day-heading">${esc(heading)}</h2></div>`;
  for (const control of controls.filter(({ number }) => !number)) {
    const label = controlLabels[control.kind];
    const details = [control.start, control.room ? "Кабинет " + control.room : ""].filter(Boolean).join(" · ");
    html += `<article class="control-event"><span>${label}</span>${control.name ? `<strong>${esc(control.name)}</strong>` : ""}${details ? `<small>${esc(details)}</small>` : ""}</article>`;
  }
  if (!controls.length && !ls.some((l) => !l.free))
    html +=
      dayLessons(date) === null
        ? browsing
          ? `<div class="empty">${icon("calendar")}<p>Расписание на эту дату недоступно</p></div>`
          : `<div class="empty">${icon("calendar")}<p>Расписание не добавлено</p>${browserApp && isHome
            ? `<div class="actions empty-actions"><button class="primary" data-action="search">Выбрать группу</button><button class="secondary" data-action="importData">Импорт CSV</button>
                ${hasMmisAccount ? (!currentMmisSession?.connected ? '<button class="secondary" data-action="mmisAccount">Войти в ММИС</button>' : "") : webLoginLink()}</div>`
            : ""}</div>`
        : `<div class="empty">${icon("coffee")}<p>Нет пар</p></div>`;
  const entries = browsing ? ls : visibleLessons(ls);
  const shownToday = daykey(date) === daykey(today());
  entries.forEach((l, i) => {
    if (l.free && !store.windows) return;
    const journalMarks = journal.get(l.number) || [];
    const supplied = journalMarks.map((mark) => mark.label).join(" · ");
    const grade = supplied || l.grade || "—";
    const replaced = l.replacement ? '<span class="lesson-tag">Замена</span>' : "";
    const time = l.start && l.end ? `<span class="lesson-time">${esc(l.start)}–${esc(l.end)}</span>${replaced}` : replaced;
    const teacher = l.teacher ? `<span class="teacher">${esc(l.teacher)}</span>` : "";
    const room = l.room ? `<span class="room">${icon("door")}${isHome ? "" : "Кабинет "}${esc(l.room)}</span>` : "";
    const slotControls = l.free ? [] : controls.filter(({ number }) => number === l.number);
    const controlLabel = slotControls.length && !scheduledControl(l.name)
      ? `<small class="control-label">${[...new Set(slotControls.map(({ kind }) => controlLabels[kind]))].join(" · ")}</small>` : "";
    const details = isHome
      ? `${time || room ? `<span class="lesson-meta">${time}${room}</span>` : ""}${teacher}`
      : `${time ? `<span class="teacher lesson-when">${time}</span>` : ""}${teacher}${room}${browsing && l.group ? `<span class="teacher">${esc(l.group)}</span>` : ""}`;
    const tag = !l.free && !browsing ? "button" : "div";
    const subject = scheduledControl(l.name)?.name || l.name;
    const open = tag === "button" ? ` type="button" data-action="subjectGrades" data-subject="${esc(subject)}" aria-haspopup="dialog"` : "";
    const clock = shownToday && !l.free && l.start && l.end ? ` data-start="${esc(l.start)}" data-end="${esc(l.end)}"` : "";
    html += `<${tag}${open}${clock} class="lesson ${l.free ? "free" : ""} ${slotControls.length ? "control-lesson" : ""}"><span class="num" aria-label="Пара ${l.number || i + 1}">${String(l.number || i + 1).padStart(2, "0")}</span><span class="subject"><strong>${esc(l.name)}</strong>${controlLabel}${l.free ? "" : details}</span>${l.free ? icon("coffee") : browsing ? "" : `<span class="grade ${grade.length > 1 ? "grade-mm" : ""} ${grade === "2" ? "red" : grade === "—" ? "blue" : ""}" aria-label="${esc(grade === "—" ? "Оценка отсутствует" : "Оценка " + grade)}">${esc(grade)}</span>`}</${tag}>`;
  });
  html += `${storageError ? '<p class="note">Сохранение на устройстве недоступно.</p>' : ""}</section>`;
  const week = keepWeek ? main.querySelector(".week") : null;
  if (week?.dataset.week === daykey(monday)) {
    main.querySelector(".schedule-content").innerHTML = html.slice(contentStart);
    selectWeekPill(week);
  } else {
    main.innerHTML = html + "</div>";
    const newWeek = main.querySelector(".week");
    if (newWeek) {
      selectWeekPill(newWeek);
      installPillDrag(newWeek, [...newWeek.querySelectorAll(".day")], (button) => selectScheduleDay(button.dataset.date));
    }
  }
  markLiveLessons();
}

// The lesson that is on right now gets a quiet marker and shows how much of it has passed.
function markLiveLessons() {
  const now = today();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const clock = (value) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value || "");
    return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  };
  for (const lesson of main.querySelectorAll(".lesson[data-start]")) {
    const start = clock(lesson.dataset.start);
    const end = clock(lesson.dataset.end);
    const live = end > start && minutes >= start && minutes < end;
    lesson.classList.toggle("live", live);
    if (live) lesson.style.setProperty("--progress", `${Math.round(((minutes - start) / (end - start)) * 100)}%`);
    else lesson.style.removeProperty("--progress");
  }
}
setInterval(() => {
  if (document.visibilityState === "visible") markLiveLessons();
}, 30_000);

function selectScheduleDay(day) {
  date = new Date(day + "T12:00:00");
  renderSchedule(true);
}

function shiftScheduleDay(step) {
  selectScheduleDay(daykey(add(date, step)));
  main.querySelector(".agenda")?.classList.add(step > 0 ? "agenda-next" : "agenda-prev");
}

// On the timetable a horizontal swipe over the day opens the previous or next day.
let agendaSwipe;
let suppressAgendaClick = false;
main.addEventListener("pointerdown", (event) => {
  suppressAgendaClick = false;
  agendaSwipe = tab === "schedule" && event.isPrimary && event.pointerType !== "mouse" &&
    event.target.closest(".schedule-content") ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp } : undefined;
});
main.addEventListener("pointercancel", () => { agendaSwipe = undefined; });
main.addEventListener("pointerup", (event) => {
  const start = agendaSwipe;
  agendaSwipe = undefined;
  if (!start || start.id !== event.pointerId || tab !== "schedule") return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  if (Math.abs(dx) < 64 || Math.abs(dx) < 1.6 * Math.abs(dy) || event.timeStamp - start.at > 700) return;
  suppressAgendaClick = true;
  shiftScheduleDay(dx < 0 ? 1 : -1);
});
main.addEventListener("click", (event) => {
  if (!suppressAgendaClick) return;
  suppressAgendaClick = false;
  event.preventDefault();
  event.stopPropagation();
}, true);
document.addEventListener("keydown", (event) => {
  if (tab !== "schedule" || modal.open || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
      event.target.closest?.("input, select, textarea")) return;
  event.preventDefault();
  shiftScheduleDay(event.key === "ArrowRight" ? 1 : -1);
  if (event.target.closest?.(".week")) main.querySelector(".day.active")?.focus();
});

function selectWeekPill(week) {
  const buttons = [...week.querySelectorAll(".day")];
  const index = buttons.findIndex((button) => button.dataset.date === daykey(date));
  buttons.forEach((button, i) => {
    button.classList.toggle("active", i === index);
    button.setAttribute("aria-pressed", i === index ? "true" : "false");
  });
  week.querySelector(".pill").style.setProperty("--pill-stop", `calc(${index} * (100% + var(--week-gap)))`);
}
function renderScheduleSearch() {
  const kinds = Object.entries(scheduleKinds).map(([id, name]) =>
    `<button data-kind="${id}" aria-pressed="${id === searchKind}">${name}</button>`).join("");
  const searchPlaceholder = {
    group: "Название группы", teacher: "Имя или фамилия", room: "Номер аудитории",
  }[searchKind];
  main.innerHTML = `
    <div class="schedule-kinds glass" aria-label="Вид расписания" role="group">${kinds}</div>
    <input class="input" id="schedule-search" type="search" placeholder="${searchPlaceholder}" aria-label="Поиск расписания" value="${esc(searchQuery)}">
    <p id="search-status" class="note" role="status"></p><div id="schedule-results"></div>`;
  let searchFrame = 0;
  $("#schedule-search").oninput = (event) => {
    searchQuery = event.target.value;
    if (searchFrame) return;
    const input = event.target;
    searchFrame = requestAnimationFrame(() => {
      searchFrame = 0;
      if (input.isConnected) renderScheduleResults();
    });
  };
  renderScheduleResults();
  if (liveSchedules && !scheduleCatalogs.has(searchKind)) loadScheduleCatalog(searchKind);
}

function renderScheduleResults() {
  const list = $("#schedule-results");
  if (!list) return;
  const status = $("#search-status");
  const query = subjectKey(searchQuery);
  const words = query ? query.split(" ") : [];
  const entry = scheduleCatalogs.get(searchKind);
  const matches = (name) => !words.length || words.every((word) => name.includes(word));
  const row = (label, attributes, selected = false, detail = "") =>
    `<button class="group-row" ${attributes}>${icon(searchKind === "room" ? "door" : searchKind === "teacher" ? "person" : "users")}<span>${esc(label)}${detail ? `<small class="muted catalog-detail">${esc(detail)}</small>` : ""}</span>${icon(selected ? "check" : "right")}</button>`;
  const own = searchKind === "group" ? store.groups.filter((g) => matches(subjectKey(g.name))) : [];
  list.innerHTML = own.map((g) => row(g.name, `data-group="${esc(g.id)}"`, g.id === store.group)).join("");
  if (searchKind === "group" && !query)
    list.insertAdjacentHTML("beforeend", '<button class="secondary compact add-local-group" data-action="addGroup">Добавить свою группу</button>');
  status.textContent = "";
  if (!liveSchedules) {
    if (searchKind === "group") {
      const savedNames = new Set(store.groups.map((group) => subjectKey(group.name)));
      const results = knownCollegeGroups.flatMap((item, index) =>
        matches(item.key) && !savedNames.has(subjectKey(item.name)) ? [row(item.name,
          `data-college-group="${index}"`, false, item.detail)] : []);
      if (results.length) list.insertAdjacentHTML("beforeend",
        `<h2 class="section">Группы ЕАТК · ${collegeGroups.schoolYear}</h2>${results.join("")}`);
      else if (!own.length) status.textContent = "Группы не найдены.";
    } else {
      const schedules = [...localScheduleIndex()[searchKind].values()];
      const results = schedules.flatMap((item, index) =>
        matches(item.key) ? [row(item.name, `data-local-schedule="${index}"`)] : []);
      if (results.length) list.insertAdjacentHTML("beforeend", results.join(""));
      else status.textContent = schedules.length ? "Ничего не найдено." : "Импортируй расписание, чтобы искать по преподавателям и аудиториям.";
    }
    return;
  }
  if (!entry || entry.loading) {
    status.textContent = "Загружаю список ММИС…";
    return;
  }
  if (entry.error) {
    status.textContent = "ММИС не загрузил список.";
    list.insertAdjacentHTML("beforeend", '<button class="secondary" data-action="retryCatalog">Повторить</button>');
    return;
  }
  const ownName = own.find((g) => g.id === mmisGroupId)?.name;
  const ownKey = ownName ? subjectKey(ownName) : null;
  const results = entry.items.filter((item) => matches(item.searchKey) && item.nameKey !== ownKey);
  if (!results.length && !own.length) status.textContent = "Ничего не найдено.";
  if (results.length) {
    list.insertAdjacentHTML("beforeend", '<h2 class="section">ММИС</h2>' +
      results.map((item) => row(item.name, `data-schedule-id="${item.id}" data-schedule-source="${item.source}"`, false, item.detail)).join(""));
  }
}

function localScheduleIndex() {
  if (localSchedules.has(store)) return localSchedules.get(store);
  const index = { teacher: new Map(), room: new Map() };
  const names = new Map(store.groups.map(({ id, name }) => [id, name]));
  const addLessons = (day, lessons, name) => {
    for (const lesson of lessons) {
      if (lesson.free) continue;
      for (const kind of Object.keys(index)) {
        for (const value of (lesson[kind] || "").split(" / ")) {
          const label = value.trim();
          const key = subjectKey(label);
          if (!key) continue;
          if (!index[kind].has(key)) index[kind].set(key, { name: label, key, days: {} });
          const { days } = index[kind].get(key);
          (days[day] ??= []).push({ ...lesson, group: name });
        }
      }
    }
  };
  for (const [key, lessons] of Object.entries(store.days)) {
    const [group, day] = key.split("@");
    addLessons(day, lessons, names.get(group));
  }
  for (const [day, lessons] of Object.entries(store.mmisSchedule?.days || {})) {
    if (!Object.hasOwn(store.days, mmisGroupId + "@" + day))
      addLessons(day, lessons, store.mmisSchedule.group);
  }
  localSchedules.set(store, index);
  return index;
}

function openScheduleView(name, days, source, controlDays) {
  const dates = [...new Set([...Object.keys(days), ...Object.keys(controlDays || {})])].sort();
  const currentDay = daykey(today());
  const first = dates.find((day) => day >= currentDay) || dates.at(-1);
  viewedSchedule = {
    name, days, controlDays, source, from: dates[0], to: dates.at(-1), date: new Date(first + "T12:00:00"),
  };
  navigate("schedule");
}

async function loadScheduleCatalog(kind) {
  scheduleCatalogs.set(kind, { loading: true });
  renderScheduleResults();
  try {
    const response = await fetch("/api/mmis/catalog/" + kind, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error();
    const { items } = await response.json();
    const sources = kind === "teacher" ? ["teacher", "prepod"] : [kind];
    if (!Array.isArray(items) || items.length > 2000) throw new Error();
    const valid = items.filter((item) => Number.isInteger(item.id) && item.id !== 0 &&
      typeof item.name === "string" && item.name.length <= 100 && sources.includes(item.source))
      .map((item) => {
        const detail = typeof item.detail === "string" ? item.detail.slice(0, 80) : "";
        return { ...item, detail, nameKey: subjectKey(item.name), searchKey: subjectKey([item.name, detail].join(" ")) };
      });
    valid.sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    scheduleCatalogs.set(kind, { items: valid });
  } catch {
    scheduleCatalogs.set(kind, { error: true });
  }
  if (tab === "search" && searchKind === kind) renderScheduleResults();
}

async function openFoundSchedule(item) {
  openingSchedule?.abort();
  const controller = new AbortController();
  openingSchedule = controller;
  const accountKey = storageKey;
  const timer = setTimeout(() => controller.abort(), 15_000);
  const status = $("#search-status");
  status.textContent = "Загружаю расписание…";
  try {
    const response = await fetch(`/api/mmis/view/${item.source}/${item.id}`, { signal: controller.signal });
    if (openingSchedule !== controller) return;
    if (response.status === 401) {
      status.textContent = "Войди в ММИС, чтобы открыть это расписание.";
      status.insertAdjacentHTML("beforeend", ' <button class="secondary compact" data-action="mmisAccount">Аккаунт ММИС</button>');
      return;
    }
    if (response.status === 403) {
      status.textContent = "ММИС ограничил доступ к этому расписанию.";
      return;
    }
    if (!response.ok) throw new Error();
    const { lessons, calendarEvents } = await response.json();
    if (openingSchedule !== controller || storageKey !== accountKey) return;
    const snapshot = scheduleSnapshot(item.name, lessons, new Date().toISOString(), true, calendarEvents);
    if (!snapshot) {
      status.textContent = "Для этого расписания ММИС ещё не опубликовал пары.";
      return;
    }
    openScheduleView(item.name, snapshot.days, "Расписание ММИС", snapshot.controlDays);
  } catch {
    if (openingSchedule === controller)
      status.textContent = "Не удалось открыть расписание ММИС. Попробуй ещё раз.";
  } finally {
    clearTimeout(timer);
    if (openingSchedule === controller) openingSchedule = undefined;
  }
}

function attendanceStats(journal, period) {
  if (!journal?.attendanceDays) return null;
  if (!period && attendanceCache.has(journal)) return attendanceCache.get(journal);
  const days = Object.entries({ ...journal.priorAttendanceDays, ...journal.attendanceDays })
    .filter(([date]) => !period || (date >= period.from && date <= period.to))
    .sort(([a], [b]) => a.localeCompare(b));
  let total = 0, missed = 0, duties = 0, streak = 0;
  const breakdown = { duty: 0, ok: 0, so: 0, other: 0 };
  let paused = false;
  for (const [date, day] of days) {
    if (Object.hasOwn(journal.attendanceDays, date)) {
      total += day.total;
      missed += day.duty + day.ok + day.so + day.other;
      for (const key of Object.keys(breakdown)) breakdown[key] += day[key];
      if (day.duty) duties++;
    }
    if (day.so) {
      streak = 0;
      paused = false;
    } else if (day.duty) {
      paused = true;
    } else if (day.ok + day.other < day.total) {
      streak++;
      paused = false;
    }
  }
  const stats = days.length ? { total, missed, duties, streak, paused, breakdown } : null;
  if (!period) attendanceCache.set(journal, stats);
  return stats;
}

const numberText = (value, digits = 1) =>
  value.toLocaleString("ru-RU", { maximumFractionDigits: digits });

const averageText = (value) => Number.isFinite(value) ? subjectAverage.format(value) : "—";

function plural(count, one, few, many) {
  const rest = Math.abs(count) % 100;
  const last = rest % 10;
  return rest > 10 && rest < 20 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
}

const gradeWords = {
  5: ["пятёрка", "пятёрки", "пятёрок"], 4: ["четвёрка", "четвёрки", "четвёрок"],
  3: ["тройка", "тройки", "троек"], 2: ["двойка", "двойки", "двоек"],
};
const gradeCount = (count, value) => `${count} ${plural(count, ...gradeWords[value])}`;
const toneFor = (average) => !Number.isFinite(average) ? "none" : `g${expectedGrade(average)}`;

const currentSemester = () => semesterPeriod(schoolDate.format(today()));
const inPeriod = (day, period) => !period.from || (typeof day === "string" && day >= period.from && day <= period.to);
const schoolYearOf = (day) => Number(day.slice(0, 4)) - (day.slice(5, 7) < "09" ? 1 : 0);

function profilePeriod(kind = store.profilePeriod) {
  const now = today();
  if (kind === "semester") {
    const period = semesterPeriod(schoolDate.format(now));
    const start = Number(period.from.slice(0, 4)) - (period.semester === 2 ? 1 : 0);
    return { ...period, kind, caption: `${period.semester}-й семестр · ${start}–${start + 1}` };
  }
  const start = Number(schoolYearStart(now).slice(0, 4));
  if (kind === "year")
    return { from: `${start}-09-01`, to: `${start + 1}-08-31`, kind, caption: `Учебный год · ${start}–${start + 1}` };
  return { kind: "all", caption: "Все учебные годы" };
}

function gradeSourceMarks(source) {
  if (source === "schedule") {
    const prefix = group().id + "@";
    return Object.entries(store.days).flatMap(([key, slots]) => key.startsWith(prefix) ? slots.flatMap(
      ({ grade, name, teacher, free }) => !free && /^[2-5]$/.test(grade) ?
        [{ subject: name, teacher, value: Number(grade), label: grade, date: key.slice(prefix.length) }] : []) : []);
  }
  const book = source === "imported" ? store.importedGrades : store.mmisGrades;
  return (book?.subjects ?? []).flatMap(({ subject, teacher, marks }) =>
    marks.map((mark) => ({ ...mark, subject, teacher: mark.teacher || teacher })));
}

// Lesson marks in the period without exams and credits; all time adds the archived school years.
function journalReport(period) {
  const history = store.journalHistory ?? {};
  const marks = (store.mmisJournal?.marks ?? []).filter((mark) => (mark.attendance || isClassGrade(mark)) &&
    (period.from ? inPeriod(mark.date, period) : !Object.hasOwn(history, schoolYearOf(mark.date))));
  return gradeReport(marks, period.from ? [] : Object.values(history));
}

function plannedSubjects(period) {
  const names = new Map();
  if (!period.from) return names;
  const add = (name) => {
    for (const part of name.split(/\s+\/\s+/)) {
      const label = (scheduledControl(part)?.name || part).trim();
      const key = label && subjectKey(label);
      if (key && !names.has(key)) names.set(key, label);
    }
  };
  const id = group().id;
  for (const [day, slots] of Object.entries(id === mmisGroupId ? store.mmisSchedule?.days ?? {} : {}))
    if (inPeriod(day, period)) for (const lesson of slots) if (!lesson.free) add(lesson.name);
  const prefix = id + "@";
  for (const [key, slots] of Object.entries(store.days))
    if (key.startsWith(prefix) && inPeriod(key.slice(prefix.length), period))
      for (const lesson of slots) if (!lesson.free) add(lesson.name);
  return names;
}

// The profile shows lesson marks from the MMIS journal. Without them it falls back to the
// timetable, imported grades and then the gradebook, so an average appears whenever marks exist.
function profileGrades(period) {
  if (!profileReports.has(store)) profileReports.set(store, new Map());
  const cache = profileReports.get(store);
  const cacheKey = period.kind + ":" + (period.from ?? "") + ":" + group().id;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  let result = { source: "journal", report: journalReport(period) };
  if (!result.report.count) {
    for (const source of ["schedule", "imported", "gradebook"]) {
      const report = gradeReport(gradeSourceMarks(source).filter((mark) => inPeriod(mark.date, period)));
      if (report.count) {
        result = { source, report };
        break;
      }
    }
  }
  if (result.source === "journal" && store.mmisJournal) {
    const known = result.report.subjects.map(({ key }) => key);
    for (const [key, name] of plannedSubjects(period)) {
      if (known.some((item) => item === key || item.startsWith(key + " ") || key.startsWith(item + " "))) continue;
      result.report.subjects.push({ key, name, marks: [], absences: 0, count: 0, sum: 0, average: null, planned: true });
    }
  }
  cache.set(cacheKey, result);
  return result;
}

const averageSources = {
  journal: "Журнал ММИС · оценки за занятия", schedule: "Оценки из расписания",
  imported: "Импортированные оценки", gradebook: "Зачётная книжка ММИС",
};

function subjectHint(subject) {
  if (!subject.count) return subject.planned ? "В расписании, оценок пока нет" : "Оценок пока нет";
  const target = nextGradeTarget(subject.average);
  if (target === null) return "Выходит «5»";
  const fives = marksNeeded(subject, 5, target);
  const fours = target < 4 ? marksNeeded(subject, 4, target) : null;
  const options = [fives ? `+${gradeCount(fives, 5)}` : "", fours ? `+${gradeCount(fours, 4)}` : ""].filter(Boolean);
  return `До «${expectedGrade(target)}» · ${options.join(" или ")}`;
}

function subjectCard(subject) {
  const tone = toneFor(subject.average);
  const final = expectedGrade(subject.average);
  const chips = [...subject.marks].sort((a, b) => (a.date || "").localeCompare(b.date || "")).slice(-12)
    .map((mark) => `<span class="mark-chip g${Math.round(markLabelValue(mark))}">${esc(mark.label || mark.value)}</span>`).join("");
  const meta = [
    subject.count ? `${subject.count} ${plural(subject.count, "оценка", "оценки", "оценок")}` : "",
    subject.absences ? `${subject.absences} проп.` : "",
    final ? `выходит «${final}»` : "",
    subject.archived ? "с архивом" : "",
  ].filter(Boolean).join(" · ");
  const progress = Number.isFinite(subject.average) ? Math.round((subject.average - 2) / 3 * 100) : 0;
  const body = `<span class="subject-card-head"><strong>${esc(subject.name)}</strong>
      <span class="subject-average ${tone}">${averageText(subject.average)}</span></span>
    <span class="subject-progress ${tone}" aria-hidden="true"><i style="width:${progress}%"></i></span>
    ${chips ? `<span class="mark-chips" aria-label="Последние оценки">${chips}</span>` : ""}
    <small class="subject-hint">${esc(subjectHint(subject))}</small>
    ${meta ? `<small class="muted">${esc(meta)}</small>` : ""}`;
  return subject.marks.length || subject.planned
    ? `<button type="button" class="subject-card glass" data-action="subjectGrades" data-subject="${esc(subject.name)}" aria-haspopup="dialog">${body}</button>`
    : `<div class="subject-card glass">${body}</div>`;
}

function markLabelValue(mark) {
  const values = [mark.value, ...String(mark.label ?? "").match(/[2-5]/gu) ?? []].map(Number).filter((value) => value >= 2 && value <= 5);
  return values.length ? values[0] : 0;
}

const subjectFilters = { all: "Все", risk: "Ниже 3,50", top: "На 5", empty: "Без оценок" };
const subjectSorts = { low: "Сначала низкий балл", high: "Сначала высокий балл", name: "По алфавиту" };

function drawSubjectCards(subjects) {
  const list = $("#subject-cards");
  if (!list) return;
  const words = subjectKey(profileQuery).split(" ").filter(Boolean);
  const visible = subjects.filter((subject) => {
    if (words.length && !words.every((word) => subject.key.includes(word))) return false;
    if (profileFilter === "risk") return subject.count > 0 && expectedGrade(subject.average) < 4;
    if (profileFilter === "top") return subject.count > 0 && expectedGrade(subject.average) === 5;
    if (profileFilter === "empty") return !subject.count;
    return true;
  });
  const byName = (a, b) => a.name.localeCompare(b.name, "ru");
  visible.sort((a, b) => profileSort === "name" ? byName(a, b) :
    (!a.count - !b.count) || (profileSort === "high" ? b.average - a.average : a.average - b.average) || byName(a, b));
  list.innerHTML = visible.length ? visible.map(subjectCard).join("") :
    `<p class="note">${subjects.length ? "Под этот фильтр предметов нет." : "Предметы появятся вместе с оценками."}</p>`;
  for (const button of document.querySelectorAll("[data-subject-filter]")) {
    const count = button.dataset.subjectFilter === "all" ? subjects.length :
      subjects.filter((subject) => button.dataset.subjectFilter === "empty" ? !subject.count : subject.count > 0 &&
        (button.dataset.subjectFilter === "risk" ? expectedGrade(subject.average) < 4 : expectedGrade(subject.average) === 5)).length;
    button.setAttribute("aria-pressed", String(button.dataset.subjectFilter === profileFilter));
    button.querySelector("small").textContent = count;
  }
}

function gradeDistribution(report) {
  const counts = [5, 4, 3, 2].map((value) => [value, report.distribution[value]]);
  const total = counts.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return "";
  const percent = (count) => Math.round(100 * count / total);
  const label = counts.map(([value, count]) => `${gradeCount(count, value)} (${percent(count)}%)`).join(", ");
  return `<section class="grade-distribution glass" aria-label="Распределение оценок">
    <div class="grade-bar" role="img" aria-label="${esc(label)}">${counts.map(([value, count]) => count ?
      `<span class="g${value}" style="flex:${count}"></span>` : "").join("")}</div>
    <ul class="grade-legend">${counts.map(([value, count]) =>
      `<li><i class="g${value}" aria-hidden="true"></i>${value} · <strong>${count}</strong> <small class="muted">${percent(count)}%</small></li>`).join("")}</ul>
    ${total !== report.count ? '<small class="muted">Без распределения для части архива. Обнови профиль позже.</small>' : ""}
  </section>`;
}

function renderProfile() {
  const session = currentMmisSession;
  const attendance = store.mmisJournal;
  refreshJournalHistory(session);
  const period = profilePeriod();
  const { source, report } = profileGrades(period);
  const stats = attendanceStats(attendance, period.from ? period : undefined);
  const imported = !session?.connected && !store.mmisGrades ? store.importedGrades : null;
  const gradebook = store.mmisGrades || imported;
  const gradebookMarks = (gradebook?.subjects ?? []).flatMap(({ subject, teacher, marks }) =>
    marks.map((mark) => ({ ...mark, subject, teacher: mark.teacher || teacher })))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const lessonMarks = gradebookMarks.length ? [] : attendance?.marks.filter((mark) => !mark.attendance) ?? [];
  const marks = gradebookMarks.length ? gradebookMarks : lessonMarks;
  const marksTitle = imported ? "Импортированные оценки" : lessonMarks.length ? "Оценки за занятия" : "Зачётная книжка";
  const history = store.journalHistory ?? {};
  const allTime = period.kind === "all";
  const archiveLoading = allTime && source === "journal" && Boolean(loadingJournalHistory);
  const partial = source === "journal" && (attendance?.complete === false ||
    (allTime && Object.values(history).some(({ complete }) => !complete)));
  const graded = report.subjects.filter(({ count }) => count).length;
  const official = session?.connected ? store.mmisAverage?.value ?? null : null;
  const averageNote = report.count ? [
    `${report.count} ${plural(report.count, "оценка", "оценки", "оценок")}`,
    graded > 1 ? `по предметам ${averageText(report.subjectAverage)}` : "",
    official !== null ? `ММИС ${averageText(official)}` : "",
    !partial ? "" : Number.isInteger(attendance?.loaded) && Number.isInteger(attendance?.total) && !attendance.complete
      ? `журналов ${attendance.loaded} из ${attendance.total}` : "неполные данные",
  ].filter(Boolean).join(" · ") : archiveLoading ? "Загружаю архив журнала…" :
    source === "journal" && attendance ? "Оценок за занятия пока нет" : "Оценок пока нет";
  const final = expectedGrade(report.average);
  const gradebookAverage = store.mmisGrades?.average ?? null;
  const explanation = [
    `${averageSources[source]}${source === "journal" && allTime && Object.keys(history).length ? " и архив прошлых лет" : ""}.`,
    report.count ? `${numberText(report.sum, 2)} ÷ ${report.count} = ${numberText(report.average, 4)}.` : "",
    source === "journal" ? "Экзамены, зачёты и пропуски не входят. Две оценки в одной клетке, например «5/4», считаются отдельно." : "",
    final ? `При округлении выходит «${final}».` : "",
    official !== null ? `Показатель ММИС · ${averageText(official)}.` : "",
    gradebookAverage !== null ? `Средний по зачётке · ${averageText(gradebookAverage)}.` : "",
  ].filter(Boolean);
  const metric = (name, value, note = "") => `<div class="profile-metric glass"><dt>${name}${note ? `<small class="muted metric-note">${note}</small>` : ""}</dt><dd>${value}</dd></div>`;
  const subjects = [...new Set(marks.map(({ subject }) => subject))].sort((a, b) => a.localeCompare(b, "ru"));
  if (!subjects.includes(profileSubject)) profileSubject = "";
  const canRefresh = session?.connected && session.grades;
  const absenceNote = stats?.total ? `${stats.missed} из ${stats.total} ч${attendance.complete ? "" : " по доступным данным"}${allTime ? " · этот учебный год" : ""}` : "";
  const status = profileRefresh ? "Обновляю зачётку…" : session?.expired
    ? "Войди снова, чтобы обновить данные." : profileGradeNotice || (gradebookMarks.length ? "" : gradebook
      ? "В зачётке пока нет оценок." : canRefresh ? "Зачётка ещё не загружена." : session?.connected
        ? "ММИС пока не предоставил зачётку." : "Войди в ММИС, чтобы открыть зачётку.");
  const explainOpen = main.querySelector(".average-explain")?.open;
  main.innerHTML = `
    <div class="profile-periods glass" role="group" aria-label="Период">${Object.entries(profilePeriods).map(([kind, label]) =>
      `<button type="button" data-period="${kind}" aria-pressed="${kind === period.kind}">${label}</button>`).join("")}</div>
    <p class="note profile-period-caption">${esc(period.caption)}</p>
    <dl class="profile-metrics">
      <div class="profile-metric profile-average glass"><dt>Средний балл<small class="muted metric-note">${esc(averageNote)}</small></dt>
        <dd><span class="average-value">${averageText(report.average)}</span>${final ? `<small class="final-grade ${toneFor(report.average)}" title="Итог при округлении">выходит «${final}»</small>` : ""}</dd></div>
      ${metric("Пропуски", stats?.total ? numberText(100 * stats.missed / stats.total) + "%" : "—", absenceNote)}
      ${metric("Наряды", stats?.total ? stats.duties : "—", "Дни с отметкой Д")}
    </dl>
    <details class="average-explain"${explainOpen ? " open" : ""}><summary>Как считается средний балл</summary>
      ${explanation.map((line) => `<p>${esc(line)}</p>`).join("")}</details>
    ${stats?.missed ? `<p class="note attendance-breakdown">Часы пропусков · Д ${stats.breakdown.duty} · ОК ${stats.breakdown.ok} · СО ${stats.breakdown.so}${stats.breakdown.other ? ` · другие ${stats.breakdown.other}` : ""}</p>` : ""}
    ${gradeDistribution(report)}
    ${report.subjects.length ? `<section class="profile-subjects" aria-labelledby="profile-subjects-title">
      <div class="bar"><h2 id="profile-subjects-title">Предметы</h2>
        <small class="muted">${graded} из ${report.subjects.length} с оценками</small></div>
      ${report.subjects.length > 5 ? `<input class="input subject-search" id="subject-search" type="search" placeholder="Найти предмет" aria-label="Найти предмет" value="${esc(profileQuery)}" autocomplete="off">` : ""}
      <div class="subject-tools">
        <div class="subject-filters" role="group" aria-label="Фильтр предметов">${Object.entries(subjectFilters).map(([id, label]) =>
          `<button type="button" class="chip" data-subject-filter="${id}" aria-pressed="false">${label} <small></small></button>`).join("")}</div>
        <select class="input subject-sort" id="subject-sort" aria-label="Порядок предметов">${Object.entries(subjectSorts).map(([id, label]) =>
          `<option value="${id}">${label}</option>`).join("")}</select>
      </div>
      <div class="subject-cards" id="subject-cards"></div>
    </section>` : ""}
    <button class="secondary study-entry" type="button" data-action="studyChat" aria-haspopup="dialog">${icon("book")} Помощник Diary</button>
    <section class="profile-grades" aria-labelledby="profile-grades-title">
      <div class="bar"><h2 id="profile-grades-title">${marksTitle}</h2>
        ${canRefresh ? '<button class="secondary compact" id="profile-grade-refresh">Обновить</button>' : ""}</div>
      <p class="note profile-grade-status" id="profile-grade-status" role="status">${esc(status)}</p>
      ${session?.expired ? '<button class="secondary" data-action="mmisDirectLogin">Войти в ММИС</button>' : ""}
      ${subjects.length > 1 ? `<select class="input gradebook-filter" id="profile-subject" aria-label="Дисциплина">
        <option value="">Все дисциплины</option>${subjects.map((subject) =>
          `<option value="${esc(subject)}">${esc(subject)}</option>`).join("")}</select>` : ""}
      <div class="profile-grade-list" id="profile-grade-list"></div>
      <button class="secondary gradebook-more" id="profile-grade-more" type="button" aria-controls="profile-grade-list" hidden>Показать ещё</button>
      ${!gradebook && !session?.connected ? `<div class="actions">
        ${directMmis ? '<button class="secondary" data-action="mmisDirectLogin">Войти в ММИС</button>' :
          hasMmisAccount ? '<button class="secondary" data-action="mmisAccount">Аккаунт ММИС</button>' : webLoginLink()}
        <button class="secondary" data-action="importGrades">Импорт оценок</button>
        <button class="secondary" data-action="backup">Резервная копия</button></div>` : ""}
    </section>`;
  const select = $("#profile-subject");
  const list = $("#profile-grade-list");
  const more = $("#profile-grade-more");
  const drawMarks = (start = 0) => {
    const filtered = profileSubject ? marks.filter(({ subject }) => subject === profileSubject) : marks;
    const rows = filtered.slice(start, profileMarkLimit).map((mark) => {
      const when = mark.date ? fmt(new Date(mark.date + "T12:00:00"), { day: "numeric", month: "short", year: "numeric" }) : "";
      const period = [mark.course ? `${mark.course} курс` : "", mark.session ? `${mark.session} сессия`
        : mark.semester ? `${mark.semester} семестр` : ""].filter(Boolean).join(", ");
      const details = [period, when, mark.kind, mark.teacher].filter(Boolean).join(" · ");
      const color = mark.value === 2 ? "red" : mark.value === null ? "blue" : "";
      return `<button type="button" class="profile-grade glass" data-action="subjectGrades" data-subject="${esc(mark.subject)}" aria-haspopup="dialog"><span><strong>${esc(mark.subject)}</strong>
        ${details ? `<small class="muted">${esc(details)}</small>` : ""}</span>
        <span class="grade grade-mm ${color}">${esc(mark.label || mark.value || "—")}</span></button>`;
    }).join("");
    if (start) list.insertAdjacentHTML("beforeend", rows);
    else list.innerHTML = rows;
    more.hidden = filtered.length <= profileMarkLimit;
  };
  if (select) {
    select.value = profileSubject;
    select.onchange = () => {
      profileSubject = select.value;
      profileMarkLimit = 12;
      drawMarks();
    };
  }
  more.onclick = () => {
    const from = profileMarkLimit;
    profileMarkLimit += 12;
    drawMarks(from);
  };
  drawMarks();
  const refresh = $("#profile-grade-refresh");
  if (refresh) {
    refresh.disabled = Boolean(profileRefresh);
    refresh.onclick = () => refreshProfileGradebook(session);
  }
  if (!report.subjects.length) return;
  drawSubjectCards(report.subjects);
  const sort = $("#subject-sort");
  sort.value = profileSort;
  sort.onchange = () => {
    profileSort = sort.value;
    drawSubjectCards(report.subjects);
  };
  const search = $("#subject-search");
  let searchFrame = 0;
  if (search) search.oninput = () => {
    profileQuery = search.value;
    if (searchFrame) return;
    searchFrame = requestAnimationFrame(() => {
      searchFrame = 0;
      if (search.isConnected) drawSubjectCards(report.subjects);
    });
  };
}

function selectProfilePeriod(kind) {
  if (!Object.hasOwn(profilePeriods, kind) || kind === store.profilePeriod) return;
  const next = { ...store, profilePeriod: kind };
  store = save(next) ? next : { ...store, profilePeriod: kind };
  renderProfile();
  document.querySelector(`[data-period="${kind}"]`)?.focus();
}

async function refreshProfileGradebook(session) {
  if (canReadJournal(session)) refreshMmisJournal(session).catch(() => {});
  if (session.profileAverage) refreshMmisAverage(session).catch(() => {});
  const request = refreshMmisGrades(session);
  profileRefresh = request;
  $("#profile-grade-refresh").disabled = true;
  $("#profile-grade-status").textContent = "Обновляю зачётку…";
  let notice = "";
  let saved = false;
  try {
    const result = await request;
    if (!result) notice = "Войди в ММИС, чтобы обновить зачётку.";
    else if (!result.saved) notice = "Не удалось сохранить зачётку на устройстве.";
    else saved = true;
  } catch {
    notice = "ММИС не отдал зачётку. Попробуй обновить её ещё раз.";
  } finally {
    if (profileRefresh === request) {
      profileRefresh = undefined;
      profileGradeNotice = notice;
      if (tab === "profile" && !saved) renderProfile();
    }
  }
}

function renderFlame() {
  const button = $("#flame");
  const message = $("#flame-message");
  button.hidden = hasMmisAccount && !currentMmisSession?.connected;
  if (button.hidden) message.textContent = "";
  const stats = attendanceStats(store.mmisJournal);
  const days = stats?.streak ?? 0;
  const reached = flameMilestones.findLast(([goal]) => goal <= days);
  const tier = stats?.paused ? "paused" : reached?.[1] ?? "idle";
  const description = !stats ? "Огонёк · пока нет данных" : `Огонёк · ${days} дн. без СО${stats.paused ? " · пауза" : ""}`;
  if (button.dataset.tier !== tier) button.dataset.tier = tier;
  button.classList.toggle("flame-sparkling", days >= 15 && !stats?.paused);
  if (button.getAttribute("aria-label") !== description) {
    button.querySelector("span").textContent = stats ? days : "–";
    button.setAttribute("aria-label", description);
  }
  if (message.textContent) updateFlameMessage(stats);
}

const flameMilestones = [
  [1, "warm"], [8, "rose"], [15, "violet"], [30, "aurora"], [45, "mint"],
  [60, "cobalt"], [75, "coral"], [90, "gold"], [120, "plasma"], [150, "frost"],
  [180, "jade"], [210, "ember"], [240, "prism"], [270, "nova"], [300, "diamond"],
];

function updateFlameMessage(stats) {
  const message = $("#flame-message");
  const next = stats && flameMilestones.find(([goal]) => goal > stats.streak)?.[0];
  const text = !stats ? "Огонёк появится после загрузки журнала." :
    stats.paused ? "Твой огонёк потух, но не погас" :
      next ? `${stats.streak} дн. без СО · следующий цвет на ${next}-й день` :
        `${stats.streak} дн. без СО · высший уровень`;
  if (message.textContent !== text) message.textContent = text;
}

function showFlameMessage() {
  const button = $("#flame");
  const stats = attendanceStats(store.mmisJournal);
  updateFlameMessage(stats);
  if (stats && store.motion && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const flame = button.querySelector("svg");
    for (const animation of flame.getAnimations()) animation.cancel();
    flame.animate([
      { transform: "translateY(0) scale(1)", filter: "brightness(1)" },
      { transform: "translateY(-5px) scale(.8, 1.28) rotate(-8deg)", filter: "brightness(1.7) drop-shadow(0 0 7px var(--fire-tip))" },
      { transform: "translateY(1px) scale(1.16, .86) rotate(5deg)", filter: "brightness(1.25)" },
      { transform: "translateY(0) scale(1)", filter: "brightness(1)" },
    ], { duration: 760, easing: "ease-out" });
    const sparks = flame.querySelector(".flame-sparks");
    for (const animation of sparks.getAnimations()) animation.cancel();
    sparks.animate([
      { opacity: 0, transform: "translateY(3px) scale(.65)" },
      { opacity: 1, transform: "translateY(-2px) scale(1)" },
      { opacity: 0, transform: "translateY(-8px) scale(1.25)" },
    ], { duration: 760, easing: "ease-out" });
  }
}
const notificationBridge = () => typeof globalThis.DiaryAndroid?.notificationState === "function" ? globalThis.DiaryAndroid : null;
let notificationToggleAsked = false;

function notificationSettings() {
  const android = notificationBridge();
  if (!android) return "";
  const state = android.notificationState();
  const signedIn = currentMmisSession?.connected && !currentMmisSession.expired;
  const hint = !signedIn ? "Заработают после входа в ММИС." :
    state === "permission" ? "Нажми на переключатель и разреши уведомления." :
    state === "blocked" ? "Уведомления Diary выключены в настройках телефона." :
    state === "on" ? "Diary проверяет ММИС примерно раз в 2 часа с 7:00 до 22:00." : "";
  return `<h2 class="section">Уведомления</h2>
    <div class="setting">${icon("book")}<span>Новые оценки и замены</span><button class="switch" role="switch" aria-label="Новые оценки и замены" aria-checked="${state === "on"}" data-action="notifications"></button></div>
    ${hint ? `<p class="note">${hint}</p>` : ""}`;
}

function toggleNotifications(enabled) {
  const android = notificationBridge();
  if (!android) return;
  notificationToggleAsked = true;
  android.setNotifications(enabled);
}

// On Android 13+ notifications need the student's permission; it is asked once per account.
function offerNotificationsOnce(session) {
  const android = notificationBridge();
  if (!android || !session?.connected || session.expired) return;
  const key = "diary.notifications.offered";
  const offered = () => {
    try {
      const seen = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(seen) && seen.includes(session.scope);
    } catch {
      return false;
    }
  };
  const show = () => {
    if (offered() || currentMmisSession?.scope !== session.scope) return true;
    if (android.notificationState() !== "permission") return true;
    if (modal.open || !document.getElementById("diary-intro")?.hidden) return false;
    try {
      const seen = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(key, JSON.stringify([...(Array.isArray(seen) ? seen : []), session.scope].slice(-10)));
    } catch {
      // Without storage the offer may come again next time.
    }
    showModal(`<h2>Уведомления</h2>
      <p class="note">Diary напишет, когда в журнале появится новая оценка или изменится расписание на неделю.</p>
      <div class="actions"><button type="button" class="secondary" data-action="close">Не сейчас</button>
        <button type="button" class="primary" id="enable-notifications">Включить</button></div>`);
    modal.querySelector("#enable-notifications").addEventListener("click", () => {
      modal.close();
      toggleNotifications(true);
    });
    return true;
  };
  if (!show()) modal.addEventListener("close", () => setTimeout(() => show() || offerNotificationsOnce(session), 300), { once: true });
}

function renderSettings() {
  const toggle = (id, ic, label) =>
    `<div class="setting">${icon(ic)}<span>${label}</span><button class="switch" role="switch" aria-label="${label}" aria-checked="${store[id]}" data-toggle="${id}"></button></div>`;
  const action = (ic, label, name, value) =>
    `<button class="setting setting-action" data-action="${name}">${icon(ic)}<span>${label}</span>${value ? `<small class="muted">${value}</small>` : ""}${icon("right")}</button>`;
  const link = (url, label) =>
    `<a class="setting setting-action" href="${url}" ${globalThis.DiaryAndroid ? "" : 'target="_blank"'} rel="noopener noreferrer">${icon("globe")}<span>${label}</span>${icon("external")}</a>`;
  $("#main").innerHTML = `
    <h2 class="section">Оформление</h2>
    ${toggle("dark", "moon", "Тёмная тема")}
    ${toggle("glass", "glass", "Стеклянные эффекты")}
    ${toggle("motion", "motion", "Плавные анимации")}
    <h2 class="section">Расписание</h2>
    ${toggle("windows", "coffee", "Показывать окна")}
    ${action("users", "Моя группа", "groups", esc(group().name))}
    ${notificationSettings()}
    <h2 class="section">Данные MMIS</h2>
    ${hasMmisAccount ? action("users", "Аккаунт MMIS", "mmisAccount") :
      browserApp ? link(MMIS_WEB_LOGIN, "Аккаунт ММИС") : ""}
    ${androidBrowser ? `<a class="setting setting-action" href="${apkDownload}">${icon("down")}<span>Скачать APK для Android</span>${icon("external")}</a>` :
      browserApp && !standalone() ? action("plus", "Добавить на экран домой", "installWeb") : ""}
    ${action("book", "Открыть приложение ММИС", "openMmis")}
    ${action("sync", "Синхронизация по HTTPS", "sync", store.syncUrl ? "" : "Источник не настроен")}
    ${action("calendar", "Импорт CSV", "importData")}
    ${action("book", "Импорт оценок", "importGrades")}
    ${store.importedGrades ? action("book", "Импортированные оценки", "importedGrades") : ""}
    ${store.lastSync ? `<p class="note">Последняя синхронизация · ${esc(new Date(store.lastSync).toLocaleString("ru-RU"))}</p>` : ""}
    <h2 class="section">Интернет-источники</h2>
    ${link("https://mmis.ru/programs/mmis", "ММИС Университет")}
    <h2 class="section">Данные на устройстве</h2>
    ${action("calendar", "Резервная копия", "backup")}
    ${currentMmisSession?.admin ? action("settings", "Админ-панель", "admin") : ""}
    ${action("info", "Правила Diary", "rules")}
    <div class="setting">${icon("info")}<span>Diary</span><small class="muted">${VERSION}</small></div>
    <p class="note">Diary отмечает заходы: ФИО и группу из ММИС, платформу и время. Эту статистику видит только автор приложения.</p>`;
}

function showAdminPanel() {
  if (!hostedMmis || !currentMmisSession?.admin) return;
  showModal(`<h2>Админ-панель Diary</h2>
    <a class="secondary install-link" href="${STATS_ORIGIN}/" target="_blank" rel="noopener noreferrer">Статистика посещений</a>
    <p class="note" role="status" id="admin-status">Загружаю статистику…</p>
    <div id="admin-content"></div>
    <div class="actions"><button type="button" class="secondary" data-action="close">Закрыть</button>
    <button type="button" class="primary" id="admin-refresh">Обновить</button></div>`);
  const status = $("#admin-status"), content = $("#admin-content"), refresh = $("#admin-refresh");
  const names = { gradebook: "Зачётная книжка", average: "Средний балл",
    schedule: "Расписание", attendance: "Посещаемость", login: "Вход в ММИС" };
  refresh.onclick = async () => {
    const operator = currentMmisSession.scope;
    refresh.disabled = true;
    try {
      const response = await fetch("/api/diary/admin", { cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error();
      const { startedAt, active, logins, requests, errors, events } = await response.json();
      if (!modal.open || !status.isConnected || currentMmisSession?.scope !== operator) return;
      const date = (value) => new Date(value).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
      status.textContent = `Статистика с запуска сервера · ${date(startedAt)}`;
      const cards = [["Активные аккаунты", active], ["Входы", logins], ["Запросы приложения", requests], ["Ошибки сервера", errors]];
      content.innerHTML = `<dl class="admin-metrics">${cards.map(([name, count]) =>
        `<div class="profile-metric glass"><dt>${name}</dt><dd>${esc(count)}</dd></div>`).join("")}</dl>
        <h3>Последние события</h3>${events.length ? `<ol class="admin-events">${events.map((event) =>
          `<li><span><strong>${esc(names[event.kind] || "Запрос")}</strong><small class="muted">${esc(date(event.at))}${event.kind === "login" ? "" : ` · ${esc(event.ms)} мс`}</small></span>
          <span class="admin-http ${event.status >= 400 ? "admin-error" : ""}">${esc(event.status)}</span></li>`).join("")}</ol>` :
          '<p class="note">Событий пока нет.</p>'}`;
    } catch {
      status.textContent = "Не удалось открыть статистику. Проверь вход через ММИС.";
    } finally {
      refresh.disabled = false;
    }
  };
  refresh.click();
}

function openMmis() {
  if (globalThis.DiaryAndroid?.openMmis?.()) return;
  const target = globalThis.DiaryAndroid ? "" : 'target="_blank"';
  showModal(`<h2>ММИС — Расписание</h2>
    <p class="note">Выбери учебное заведение и войди.</p>
    <a class="setting setting-action" href="${MMIS_ANDROID}" ${target} rel="noopener noreferrer"><span>Android · Google Play</span>${icon("external")}</a>
    <a class="setting setting-action" href="${MMIS_RUSTORE}" ${target} rel="noopener noreferrer"><span>Android · RuStore</span>${icon("external")}</a>
    ${globalThis.DiaryAndroid ? "" : `<a class="setting setting-action" href="${MMIS_IOS}" ${target} rel="noopener noreferrer"><span>iPhone · App Store</span>${icon("external")}</a>`}
    <div class="actions"><button type="button" class="secondary" data-action="close">Закрыть</button></div>`);
}

function installWebApp() {
  const fromEntry = modal.open && Boolean(modal.querySelector(".hosted-entry"));
  const instruction = hostedMmis
    ? 'Открой Diary в Safari. Нажми «Поделиться», выбери «На экран Домой» и включи «Открывать как веб-приложение», если этот пункт есть.'
    : 'Открой версию Diary со входом в Safari. Затем нажми «Поделиться» и «На экран Домой».';
  showModal(`<h2>Добавить Diary на экран домой</h2>
    <p class="note"><strong>iPhone.</strong> ${instruction}</p>
    ${hostedMmis ? "" : `<a class="secondary install-link" href="${MMIS_WEB_LOGIN}">Открыть веб-приложение</a>`}
    <p class="note"><strong>Android.</strong> Скачай APK и открой файл на телефоне.</p>
    <a class="secondary install-link" href="${apkDownload}">Скачать APK для Android</a>
    <div class="actions"><button class="secondary" data-action="${fromEntry ? "webEntry" : "close"}">${fromEntry ? "Назад" : "Закрыть"}</button></div>`);
}

if (browserApp) {
  window.addEventListener("beforeinstallprompt", (event) => event.preventDefault());
}

async function mmisSession() {
  const response = await fetch("/api/mmis/session", {
    cache: "no-store",
    signal: AbortSignal.timeout(directMmis ? 10_000 : 65_000),
  });
  if (!response.ok) throw new Error("Не удалось проверить вход через MMIS.");
  return activateMmisSession(await response.json());
}

function activateMmisSession(session) {
  if (session.connected && !/^[a-f0-9]{64}$/.test(session.scope || ""))
    throw new Error("Не удалось открыть хранилище аккаунта.");
  const nextKey = session.connected
    ? "diary.mmis.v1." + session.scope
    : localKey;
  const gradesChanged = session.grades !== currentMmisSession?.grades;
  const adminChanged = session.admin !== currentMmisSession?.admin;
  const accountChanged = nextKey !== storageKey;
  if (accountChanged || !session.profileAverage) {
    pendingMmisAverage?.controller.abort();
    pendingMmisAverage = undefined;
  }
  if (accountChanged || (gradesChanged && !session.grades)) {
    loadingJournalHistory?.abort();
    loadingJournalHistory = undefined;
    pendingMmisGrades?.controller.abort();
    pendingMmisGrades = undefined;
    pendingMmisSchedule?.controller.abort();
    pendingMmisSchedule = undefined;
    pendingMmisJournal?.controller.abort();
    pendingMmisJournal = undefined;
  }
  currentMmisSession = session;
  if (accountChanged) {
    $("#flame-message").textContent = "";
    if (modal.querySelector(".study-dialog") && modal.open) modal.close();
    automaticRefreshAt.clear();
    profileSubject = "";
    profileMarkLimit = 12;
    profileRefresh = undefined;
    profileGradeNotice = "";
    openingSchedule?.abort();
    openingSchedule = undefined;
    viewedSchedule = undefined;
    storageKey = nextKey;
    store = readStore();
  }
  if (gradesChanged || accountChanged || (adminChanged && tab === "settings")) render();
  if (gradesChanged || accountChanged) refreshMmisData(session);
  visitWithSession(session);
  return session;
}

function showNativeEntry() {
  showModal(`<div class="entry-intro">${icon("book")}<h2>Вход в Diary</h2></div>
    <div class="entry-actions"><button class="primary" data-action="mmisDirectLogin">Войти в ММИС</button></div>`);
}

let checkingHostedSession;
function startHostedDiary() {
  if (checkingHostedSession) return;
  const entry = new URLSearchParams(location.search).get("mmis");
  if (entry) history.replaceState(null, "", location.pathname);
  let remembered = false;
  try {
    remembered = localStorage.getItem(browserAccountKey) === "yes";
  } catch {}
  const offered = !remembered && !modal.open;
  if (offered) showHostedEntry();
  const previousScope = currentMmisSession?.scope;
  checkingHostedSession = mmisSession().then((session) => {
    if (session.connected) {
      try {
        localStorage.setItem(browserAccountKey, "yes");
      } catch {}
      if (modal.open && modal.querySelector(".hosted-entry")) modal.close();
      if (session.scope === previousScope) refreshMmisData(session);
      if (!previousScope && session.admin && document.querySelector('meta[name="diary-entry"][content="admin"]')) {
        navigate("settings");
        showAdminPanel();
      }
      return;
    }
    try { localStorage.removeItem(browserAccountKey); } catch {}
    if (!modal.open || modal.querySelector(".hosted-entry")) showHostedEntry(session.providers);
  }).catch(() => {
    if (!modal.open && !currentMmisSession?.connected) showHostedEntry(null);
  }).finally(() => {
    checkingHostedSession = undefined;
  });
}

function showHostedEntry(providers) {
  const provider = providers === undefined || (Array.isArray(providers) && providers.some((item) => item.id === "eatk"));
  const signIn = provider
    ? '<a class="primary web-login" href="/auth/mmis/start?provider=eatk">Войти в ММИС</a>'
    : '<button class="primary" data-action="webRetry">Проверить подключение</button>';
  showModal(`<div class="entry-intro hosted-entry">${icon("book")}<h2>Вход в Diary</h2>
    ${provider ? "" : '<p class="note">Не удалось проверить вход в ММИС.</p>'}</div><div class="entry-actions">${signIn}
    ${androidBrowser ? `<a class="secondary install-link" href="${apkDownload}">Скачать APK для Android</a>` :
      !standalone() ? '<button class="secondary" data-action="installWeb">Добавить на экран домой</button>' : ""}</div>`);
}

function refreshMmisData(session) {
  const currentDay = today();
  if (tab === "home" && daykey(currentDay) !== daykey(date)) {
    date = currentDay;
    renderSchedule();
  }
  const now = +currentDay;
  function refresh(section, snapshot, minutes, fetchLatest) {
    const savedAt = Date.parse(snapshot?.at) || 0;
    const lastAttempt = automaticRefreshAt.get(section) ?? -Infinity;
    if (now - savedAt < minutes * 60_000 || now - lastAttempt < 60_000) return;
    automaticRefreshAt.set(section, now);
    fetchLatest(session).catch(() => {});
  }
  if (session.profileAverage && !session.expired) refresh("average", store.mmisAverage, 30, refreshMmisAverage);
  if (!directMmis && !session.schedule) {
    if (session.grades) refreshAutomaticGradebook(session);
    return;
  }
  if (session.grades) refresh("grades", store.mmisGrades, 5, refreshAutomaticGradebook);
  if (session.schedule) {
    refresh("schedule", store.mmisSchedule, 5, refreshMmisSchedule);
  }
  if (canReadJournal(session))
    refresh("journal", store.mmisJournal?.attendanceVersion === 2 && store.mmisJournal,
      store.mmisJournal?.complete ? 15 : 5, refreshMmisJournal);
}

async function refreshAutomaticGradebook(session) {
  try {
    await refreshMmisGrades(session);
  } catch {
    if (currentMmisSession?.scope !== session.scope || profileRefresh) return;
    profileGradeNotice = "ММИС не отдал зачётку. Попробуй обновить её ещё раз.";
    updateMmisScreen("grades");
  }
}

function journalForDay(date, lessons) {
  const result = new Map();
  const journal = store.mmisJournal;
  if (!journal || !lessons.length) return result;
  if (!journalDays.has(journal)) {
    const byDate = new Map();
    for (const mark of journal.marks) {
      if (!byDate.has(mark.date)) byDate.set(mark.date, []);
      byDate.get(mark.date).push(mark);
    }
    journalDays.set(journal, byDate);
  }
  const marks = journalDays.get(journal).get(date);
  if (!marks) return result;
  const bySubject = new Map();
  for (const lesson of lessons) {
    if (lesson.free) continue;
    const subjects = new Set([lesson.name, ...lesson.name.split(/\s+\/\s+/)].map(subjectKey));
    for (const subject of subjects) {
      if (!bySubject.has(subject)) bySubject.set(subject, []);
      bySubject.get(subject).push(lesson);
    }
  }
  for (const mark of marks) {
    const subject = subjectKey(mark.subject);
    let candidates = subject && bySubject.get(subject);
    if (!candidates) continue;
    if (candidates.length > 1 && mark.teacher) {
      const surname = subjectKey(mark.teacher).split(" ")[0];
      candidates = candidates.filter((lesson) => (lesson.teacher || "").split(/\s+\/\s+/)
        .some((teacher) => subjectKey(teacher).split(" ")[0] === surname));
    }
    if (candidates.length !== 1) continue;
    const number = candidates[0].number;
    if (!result.has(number)) result.set(number, []);
    result.get(number).push(mark);
  }
  return result;
}

function journalSnapshot(data, at) {
  if (!Array.isArray(data.marks) || data.marks.length > 5000)
    throw new Error("ММИС вернул журнал в неизвестном формате.");
  // Thousands of marks share a few hundred dates, so each date is parsed once per snapshot.
  const checkedDates = new Map();
  const validDate = (day) => {
    if (!checkedDates.has(day)) checkedDates.set(day, isDayKey(day));
    return checkedDates.get(day);
  };
  const marks = data.marks.map((row) => {
    const options = [["subject", 100], ["teacher", 100], ["kind", 80], ["label", 40]];
    const clean = {};
    for (const [field, limit] of options) {
      if (typeof row[field] !== "string" || row[field].length > limit)
        throw new Error("ММИС вернул неизвестную запись журнала.");
      clean[field] = row[field].trim();
    }
    if (!validDate(row.date) || !clean.subject || !clean.label)
      throw new Error("ММИС вернул неизвестную запись журнала.");
    const attendance = row.attendance === true || /^(Д|D|[ОO][КK]|[СC][ОO])$/iu.test(clean.label);
    const value = Number.isFinite(row.value) ? row.value : /^[2-5]$/.test(clean.label) ? +clean.label : null;
    return { ...clean, date: row.date, attendance, value: !attendance && value >= 2 && value <= 5 ? value : null };
  });
  marks.sort((a, b) => b.date.localeCompare(a.date));
  const loaded = Number.isInteger(data.loaded) && data.loaded >= 0 ? data.loaded : null;
  const total = Number.isInteger(data.total) && data.total >= loaded ? data.total : null;
  const snapshot = { at, complete: data.complete === true, loaded, total, marks };
  if (data.attendanceVersion === 2) snapshot.attendanceVersion = 2;
  for (const [key, limit] of [["attendanceDays", 370], ["priorAttendanceDays", 730]]) {
    if (data[key] === undefined) continue;
    if (!data[key] || typeof data[key] !== "object" || Array.isArray(data[key]))
      throw new Error("ММИС вернул неизвестные данные о посещаемости.");
    const entries = Object.entries(data[key]);
    if (entries.length > limit) throw new Error("ММИС вернул неизвестные данные о посещаемости.");
    snapshot[key] = {};
    for (const [date, counts] of entries) {
      if (!validDate(date) || !counts)
        throw new Error("ММИС вернул неизвестный день посещаемости.");
      const { total, duty = 0, ok = 0, so = 0, other = 0 } = counts;
      if (![total, duty, ok, so, other].every((count) => Number.isInteger(count) && count >= 0) ||
          total < 1 || total > 500 || duty + ok + so + other > total)
        throw new Error("ММИС вернул неизвестный итог посещаемости.");
      snapshot[key][date] = { total, duty, ok, so, other };
    }
  }
  return snapshot;
}

function refreshMmisJournal(session) {
  if (pendingMmisJournal) return pendingMmisJournal.promise;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 65_000);
  const promise = fetchMmisJournal(session, controller.signal).finally(() => {
    clearTimeout(timeout);
    if (pendingMmisJournal?.promise === promise) pendingMmisJournal = undefined;
  });
  pendingMmisJournal = { controller, promise };
  return promise;
}

const schoolDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" });
const schoolTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function schoolYearStart(date) {
  const day = schoolDate.format(date);
  const year = Number(day.slice(0, 4));
  return `${day.slice(5, 7) < "09" ? year - 1 : year}-09-01`;
}

function isClassGrade(mark) {
  return !mark.attendance && !scheduledControl(mark.subject) && !scheduledControl(mark.kind || "") &&
    !scheduledControl(mark.label || "");
}

function archiveYear(marks, year) {
  return archiveSummary(marks.filter((mark) => (mark.attendance || isClassGrade(mark)) &&
    mark.date >= `${year}-09-01` && mark.date < `${year + 1}-09-01`));
}

function refreshJournalHistory(session) {
  if (!session?.connected || session.expired || !session.journalHistory || loadingJournalHistory) return;
  const year = Number(schoolYearStart(today()).slice(0, 4));
  const now = Date.now();
  const years = [1, 2, 3, 4].map((offset) => year - offset).filter((value) => {
    const saved = store.journalHistory?.[value];
    const attempted = automaticRefreshAt.get("journal-" + value) ?? -Infinity;
    // Records without subject totals come from older versions and are fetched once again.
    const stale = saved?.v !== 2 || now - (Date.parse(saved.at) || 0) >= 7 * 86400_000;
    return stale && now - attempted >= 15 * 60_000;
  });
  if (!years.length) return;
  const controller = new AbortController();
  loadingJournalHistory = controller;
  const accountKey = "diary.mmis.v1." + session.scope;
  void (async () => {
    await pendingMmisJournal?.promise.catch(() => {});
    for (const year of years) {
      if (controller.signal.aborted || storageKey !== accountKey || tab !== "profile") break;
      automaticRefreshAt.set("journal-" + year, Date.now());
      const request = new AbortController();
      const cancel = () => request.abort();
      const timer = setTimeout(cancel, 63_000);
      controller.signal.addEventListener("abort", cancel, { once: true });
      try {
        const response = await fetch("/api/mmis/journal/" + year, { cache: "no-store", signal: request.signal });
        if (response.status === 401 || response.status === 429) break;
        if (!response.ok || response.headers.get("X-Diary-Account") !== session.scope) continue;
        const at = new Date().toISOString();
        const { marks, complete } = journalSnapshot(await response.json(), at);
        if (controller.signal.aborted || storageKey !== accountKey) break;
        const record = archiveYear(marks, year);
        if (!complete && store.journalHistory?.[year]?.complete) continue;
        const next = {
          ...store,
          journalHistory: { ...store.journalHistory, [year]: { ...record, complete, at, v: 2 } },
        };
        if (save(next)) {
          store = next;
          if (tab === "profile") renderProfile();
        }
      } catch {
        if (controller.signal.aborted) break;
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", cancel);
      }
    }
  })().finally(() => {
    if (loadingJournalHistory === controller) loadingJournalHistory = undefined;
  });
}

async function fetchMmisJournal(session, signal) {
  const accountKey = "diary.mmis.v1." + session.scope;
  const response = await fetch("/api/mmis/journal", { cache: "no-store", signal });
  if (response.status === 401 && !signal.aborted && storageKey === accountKey) {
    await mmisSession();
    return null;
  }
  if (!response.ok) throw new Error("Не удалось получить журнал ММИС.");
  if (response.headers.get("X-Diary-Account") !== session.scope) return null;
  const data = await response.json();
  const latest = journalSnapshot({ ...data, priorAttendanceDays: undefined }, new Date().toISOString());
  if (signal.aborted || storageKey !== accountKey) return null;
  const previous = store.mmisJournal;
  const boundary = schoolYearStart(today());
  if (!latest.complete && previous?.complete && previous.attendanceDays &&
      schoolYearStart(new Date(previous.at)) === boundary)
    throw new Error("ММИС вернул только часть журналов. Показана предыдущая копия.");
  if (previous?.attendanceDays && latest.attendanceDays) {
    const history = { ...previous.priorAttendanceDays, ...previous.attendanceDays };
    const dates = Object.keys(history).filter((date) => date < boundary && !Object.hasOwn(latest.attendanceDays, date))
      .sort().slice(-730);
    if (dates.length) latest.priorAttendanceDays = Object.fromEntries(dates.map((date) => [date, history[date]]));
  }
  const next = { ...store, mmisJournal: latest };
  if (previous?.marks?.length && schoolYearStart(new Date(previous.at)) < boundary) {
    const year = Number(schoolYearStart(new Date(previous.at)).slice(0, 4));
    if (store.journalHistory?.[year]?.v !== 2) {
      next.journalHistory = {
        ...store.journalHistory,
        [year]: { ...archiveYear(previous.marks, year), complete: previous.complete, at: previous.at, v: 2 },
      };
    }
  }
  if (save(next)) {
    store = next;
    updateMmisScreen("journal");
  }
  return latest;
}

function scheduleSnapshot(group, lessons, at, browsing = false, calendarEvents = [], savedControls) {
  const days = {};
  const controlDays = {};
  const validTime = (time) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time || "") ? time : "";
  const field = (text, max) => typeof text === "string" ? text.trim().slice(0, max) : "";
  const combine = (a, b, max) => !a || a === b ? b : b ? field(a + " / " + b, max) : a;
  if (!Array.isArray(lessons) || !Array.isArray(calendarEvents) || lessons.length + calendarEvents.length > 3000)
    throw new Error("ММИС не вернул занятия.");
  const addControl = (date, row, number, control) => {
    if (!control || !isDayKey(date)) return;
    const name = field(control.name, 100);
    const start = validTime(row.start), end = validTime(row.end);
    const room = field(row.room, 40);
    const saved = controlDays[date] ??= [];
    if (saved.some((item) => item.kind === control.kind && subjectKey(item.name) === subjectKey(name) &&
      (item.number === number || (!number && item.number && (!start || !item.start || start === item.start))) &&
      (!start || !item.start || start === item.start))) return;
    saved.push({ ...control, name, ...(number ? { number } : {}), start, end, room });
  };
  for (const row of lessons) {
    const { date, number } = row;
    const parsedDate = new Date(date + "T12:00:00");
    const name = field(row.name, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || daykey(parsedDate) !== date ||
        !Number.isInteger(number) || number < 1 || number > 12 || !name)
      throw new Error("ММИС вернул расписание в неизвестном формате.");
    if (!savedControls) addControl(date, row, number, scheduledControl(name, field(row.topic, 100)));
    const slots = days[date] ??= [];
    const existing = browsing ? undefined : slots.find((lesson) => lesson.number === number);
    const teacher = field(row.teacher, 100), room = field(row.room, 40);
    if (existing) {
      existing.name = combine(existing.name, name, 100);
      existing.teacher = combine(existing.teacher, teacher, 100);
      existing.room = combine(existing.room, room, 40);
      existing.replacement ||= row.replacement === true;
    } else {
      slots.push({
        number, name, teacher, room, start: validTime(row.start), end: validTime(row.end),
        replacement: row.replacement === true,
        ...(row.semester === 1 || row.semester === 2 ? { semester: row.semester } : {}),
        ...(browsing ? { group: field(row.group, 80) } : {}),
      });
    }
  }
  for (const row of calendarEvents) {
    const name = field(row?.name, 100);
    if (name) addControl(row.date, row, undefined, scheduledControl(name, field(row.topic, 100)));
  }
  if (savedControls && typeof savedControls === "object" && !Array.isArray(savedControls)) {
    let restored = 0;
    for (const [date, events] of Object.entries(savedControls)) {
      if (!Array.isArray(events) || restored + events.length > 3000) throw Error("Неверные аттестации ММИС");
      restored += events.length;
      for (const row of events) {
        if (!row || !Object.hasOwn(controlLabels, row.kind)) continue;
        const number = days[date]?.some((slot) => slot.number === row.number) ? row.number : undefined;
        addControl(date, row, number, { kind: row.kind, name: row.name });
      }
    }
  }
  const dates = [...new Set([...Object.keys(days), ...Object.keys(controlDays)])].sort();
  if (!dates.length) {
    if (browsing) return null;
    throw new Error("ММИС не вернул занятия.");
  }
  for (const slots of Object.values(days)) slots.sort((a, b) => a.number - b.number);
  return { group: field(group, 40) || "Группа ММИС", from: dates[0], to: dates.at(-1), at, days, controlDays };
}

function refreshMmisSchedule(session) {
  if (pendingMmisSchedule) return pendingMmisSchedule.promise;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 27_000);
  const promise = fetchMmisSchedule(session, controller.signal).finally(() => {
    clearTimeout(timeout);
    if (pendingMmisSchedule?.promise === promise) pendingMmisSchedule = undefined;
  });
  pendingMmisSchedule = { controller, promise };
  return promise;
}

async function fetchMmisSchedule(session, signal) {
  const accountKey = "diary.mmis.v1." + session.scope;
  const response = await fetch("/api/mmis/schedule", { cache: "no-store", signal });
  if (response.status === 401 && !signal.aborted && storageKey === accountKey) {
    await mmisSession();
    return false;
  }
  if (!response.ok) throw new Error("Не удалось получить расписание ММИС.");
  if (response.headers.get("X-Diary-Account") !== session.scope) return false;
  const { group, lessons, calendarEvents } = await response.json();
  if (signal.aborted || storageKey !== accountKey) return false;

  const snapshot = scheduleSnapshot(group, lessons, new Date().toISOString(), false, calendarEvents);
  const groups = store.groups.filter((item) => item.id !== mmisGroupId);
  const next = {
    ...store, mmisSchedule: snapshot,
    groups: [...groups, { id: mmisGroupId, name: snapshot.group }],
    group: !store.mmisSchedule && store.group === localGroup.id ? mmisGroupId : store.group,
  };
  if (!save(next)) return false;
  store = next;
  updateMmisScreen("schedule");
  return true;
}

// Visits are reported to the owner's statistics with the student's name and group from MMIS.
const statsKey = "diary.stats.v1";
const visitInterval = 5 * 60_000;
let lastVisit = { at: 0, named: false };
let pendingStudent;

function statsState() {
  try {
    const state = JSON.parse(localStorage.getItem(statsKey));
    return state && typeof state === "object" ? state : {};
  } catch {
    return {};
  }
}

function saveStatsState(state) {
  try {
    localStorage.setItem(statsKey, JSON.stringify(state));
  } catch {
    // Without storage the visit is reported from a new device id next time.
  }
}

function statsUrl() {
  const override = statsState().url;
  if (typeof override === "string" && /^https?:\/\/[^/]+\/v$/.test(override)) return override;
  return location.protocol === "https:" && !/^(localhost|127\.|\[::1\])/.test(location.hostname) ? STATS_ORIGIN + "/v" : "";
}

function currentStudent() {
  const student = statsState().student;
  return currentMmisSession?.connected && student?.scope === currentMmisSession.scope ? student : null;
}

function reportVisit() {
  const url = statsUrl();
  if (!url || document.visibilityState === "hidden") return;
  const student = currentStudent();
  const now = Date.now();
  if (now - lastVisit.at < visitInterval && (lastVisit.named || !student)) return;
  lastVisit = { at: now, named: Boolean(student) };
  let state = statsState();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(state.device || "")) {
    state = { ...state, device: crypto.randomUUID() };
    saveStatsState(state);
  }
  // Without an MMIS sign-in only a real EATK group is reported, not a personal or imported schedule.
  const chosen = store.groups?.find((item) => item.id === store.group && !item.demo)?.name?.trim().toLowerCase();
  const collegeGroup = chosen && knownCollegeGroups.find((item) => item.name.toLowerCase() === chosen);
  const body = JSON.stringify({
    device: state.device,
    platform: globalThis.DiaryAndroid ? "android" : standalone() ? "pwa" : "web",
    version: VERSION,
    name: student?.name || "",
    group: student?.group || collegeGroup?.name || "",
  });
  const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
  try {
    if (navigator.sendBeacon?.(url, blob)) return;
  } catch {
    // Fall back to fetch below.
  }
  fetch(url, { method: "POST", body: blob, credentials: "omit", keepalive: true }).catch(() => {});
}

async function refreshStudent(session) {
  const saved = statsState().student;
  if (saved?.scope === session.scope && Date.now() - Date.parse(saved.at) < 86_400_000) return;
  const response = await fetch("/api/mmis/student", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!response.ok || response.headers.get("X-Diary-Account") !== session.scope) return;
  const { name, group } = await response.json();
  if (typeof name !== "string" || typeof group !== "string" || currentMmisSession?.scope !== session.scope) return;
  saveStatsState({ ...statsState(), student: { scope: session.scope, name: name.slice(0, 120), group: group.slice(0, 40), at: new Date().toISOString() } });
}

async function copyText(text, field) {
  const android = globalThis.DiaryAndroid;
  if (typeof android?.copyText === "function") return android.copyText(text);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    field.focus();
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}

// Classmates keep asking for the week's timetable in a chat, so it can be copied as text.
function weekTextDialog() {
  const monday = mondayFor(date);
  const browsing = tab === "schedule" && viewedSchedule;
  const title = browsing ? browsing.name : group().name;
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = add(monday, index);
    const lessons = dayLessons(day);
    return { day: daykey(day), lessons, controls: lessons ? scheduleControls(daykey(day), lessons) : [] };
  });
  const android = globalThis.DiaryAndroid;
  const canShare = typeof android?.shareText === "function" || (!android && typeof navigator.share === "function");
  showModal(`${studyHeader("Неделя текстом")}
    <p class="note">Скопируй и отправь в Telegram или другой чат.</p>
    <div class="week-text-options">
      <label class="study-ai-option"><input id="week-text-teachers" type="checkbox"> Преподаватели</label>
      <label class="study-ai-option"><input id="week-text-link" type="checkbox" checked> Ссылка на Diary</label>
    </div>
    <textarea class="input week-text" id="week-text" readonly rows="12" aria-label="Расписание недели текстом"></textarea>
    <p class="note week-text-status" id="week-text-status" role="status"></p>
    <div class="actions">
      <button type="button" class="primary" id="week-text-copy">Скопировать</button>
      ${canShare ? '<button type="button" class="secondary" id="week-text-share">Отправить</button>' : ""}
    </div>`);
  const area = modal.querySelector("#week-text");
  const status = modal.querySelector("#week-text-status");
  const teachers = modal.querySelector("#week-text-teachers");
  const link = modal.querySelector("#week-text-link");
  const buttons = modal.querySelectorAll("#week-text-copy, #week-text-share");
  const update = () => {
    const text = weekText(title, days, { teachers: teachers.checked, link: link.checked ? MMIS_WEB_LOGIN : "" });
    area.value = text || "На эту неделю расписания нет.";
    status.textContent = "";
    for (const button of buttons) button.disabled = !text;
  };
  teachers.addEventListener("change", update);
  link.addEventListener("change", update);
  update();
  modal.querySelector("#week-text-copy").addEventListener("click", async () => {
    status.textContent = await copyText(area.value, area) ? "Скопировано — вставь в чат." : "Не получилось скопировать. Выдели текст вручную.";
  });
  modal.querySelector("#week-text-share")?.addEventListener("click", () => {
    if (typeof android?.shareText === "function") android.shareText(area.value);
    else navigator.share({ text: area.value }).catch(() => {});
  });
}

function rulesDialog() {
  showModal(`<h2>Правила Diary</h2>
    <p class="note">Diary — неофициальное приложение для студентов ЕАТК. Оно читает расписание и оценки из ММИС и ничего в ММИС не меняет.</p>
    <p class="note">Чтобы автор видел, сколько людей пользуется Diary, приложение отмечает заходы: ФИО и группу из ММИС, платформу, версию приложения и время захода. Пароль от ММИС в статистику не попадает. Статистику видит только автор приложения.</p>
    <p class="note">Пользуясь Diary после входа в аккаунт, вы соглашаетесь с этими правилами.</p>
    <div class="actions"><button type="button" class="primary" data-action="close">Понятно</button></div>`);
}

// After signing in, each account sees the rules once; there is nothing to tick.
function showRulesOnce(session) {
  if (!statsUrl() || !session?.connected || session.expired) return;
  const shown = () => {
    const seen = statsState().rules;
    return Array.isArray(seen) && seen.includes(session.scope);
  };
  const show = () => {
    if (shown() || currentMmisSession?.scope !== session.scope) return true;
    if (modal.open || !document.getElementById("diary-intro")?.hidden) return false;
    const seen = statsState().rules;
    saveStatsState({ ...statsState(), rules: [...(Array.isArray(seen) ? seen : []), session.scope].slice(-10) });
    rulesDialog();
    return true;
  };
  if (!show()) modal.addEventListener("close", () => setTimeout(show, 300), { once: true });
}

function visitWithSession(session) {
  showRulesOnce(session);
  offerNotificationsOnce(session);
  if (!session?.connected || session.expired || !session.profileAverage) return reportVisit();
  pendingStudent ??= refreshStudent(session).catch(() => {}).finally(() => { pendingStudent = undefined; });
  pendingStudent.then(reportVisit);
}

// The official MMIS profile figure is shown next to the Diary calculation for comparison.
function refreshMmisAverage(session) {
  if (pendingMmisAverage) return pendingMmisAverage.promise;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  const promise = fetchMmisAverage(session, controller.signal).finally(() => {
    clearTimeout(timer);
    if (pendingMmisAverage?.promise === promise) pendingMmisAverage = undefined;
  });
  pendingMmisAverage = { controller, promise };
  return promise;
}

async function fetchMmisAverage(session, signal) {
  const accountKey = "diary.mmis.v1." + session.scope;
  const response = await fetch("/api/mmis/average", { cache: "no-store", signal });
  if (!response.ok || response.headers.get("X-Diary-Account") !== session.scope) return;
  const { average } = await response.json();
  if (signal.aborted || storageKey !== accountKey) return;
  const next = { ...store, mmisAverage: { at: new Date().toISOString(), value: normalizeGradeAverage(average) } };
  if (save(next)) {
    store = next;
    updateMmisScreen("grades");
  }
}

function refreshMmisGrades(session) {
  if (pendingMmisGrades) return pendingMmisGrades.promise;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException("MMIS timeout", "TimeoutError")),
    15_000,
  );
  const promise = fetchMmisGrades(session, controller.signal).finally(() => {
    clearTimeout(timeout);
    if (pendingMmisGrades?.promise === promise) pendingMmisGrades = undefined;
  });
  pendingMmisGrades = { controller, promise };
  return promise;
}

async function fetchMmisGrades(session, signal) {
  const accountKey = "diary.mmis.v1." + session.scope;
  const response = await fetch("/api/mmis/grades", {
    cache: "no-store",
    signal,
  });
  if (response.status === 401) {
    if (!signal.aborted && storageKey === accountKey)
      await mmisSession();
    return null;
  }
  if (!response.ok)
    throw new Error("MMIS не подтвердил выгрузку оценок для этого аккаунта.");
  if (response.headers.get("X-Diary-Account") !== session.scope) return null;
  const data = await response.json();
  if (signal.aborted || storageKey !== accountKey) return null;
  const marks = {
    at: new Date().toISOString(),
    subjects: normalizeGrades(data.subjects),
    average: normalizeGradeAverage(data.average),
  };
  const next = { ...store, mmisGrades: marks };
  const saved = save(next);
  if (saved) {
    store = next;
    profileGradeNotice = "";
    updateMmisScreen("grades");
  }
  return { marks, saved };
}

async function mmisAccountDialog() {
  showModal(`<h2>Аккаунт MMIS</h2>
    <div id="mmis-account-status" role="status"><p class="note">Проверяю вход…</p></div>
    <div id="mmis-account-actions"></div>
    <div class="actions"><button type="button" class="secondary" data-action="close">Закрыть</button></div>`);
  const status = $("#mmis-account-status");
  const actions = $("#mmis-account-actions");
  try {
    const session = await mmisSession();
    if (!status.isConnected || !modal.open) return;
    if (directMmis && (!session.connected || session.expired)) {
      status.textContent = session.expired
        ? "Сеанс ММИС истёк. Войди снова, чтобы обновить оценки."
        : "Подключи аккаунт Егорьевского АТК для загрузки зачётной книжки.";
      actions.innerHTML = `<div class="actions">
        <button type="button" class="primary" data-action="mmisDirectLogin">Войти в ММИС</button>
        ${session.expired ? '<button type="button" class="secondary" id="mmis-account-logout">Выйти из Diary</button>' : ""}
        </div>`;
      const logout = $("#mmis-account-logout");
      if (logout) logout.onclick = () => signOutMmis(status, logout);
      return;
    }
    if (!session.connected) {
      if (!session.providers.length) {
        status.textContent =
          "Вход через ММИС пока не подключён. Можно пользоваться расписанием и импортом CSV.";
        return;
      }
      status.textContent =
        "Выбери учебное заведение для входа в ММИС.";
      actions.innerHTML = session.providers
        .map(
          ({ id, name }) =>
            `<a class="setting setting-action" href="/auth/mmis/start?provider=${encodeURIComponent(id)}"><span>${esc(name)}</span>${icon("external")}</a>`,
        )
        .join("");
      return;
    }
    status.textContent =
      session.csv || session.grades
        ? `Вход выполнен · ${session.name}.`
        : `Вход выполнен · ${session.name}. Выгрузка расписания и оценок ещё не подключена.`;
    actions.innerHTML = `<div class="actions">${session.csv ? '<button type="button" class="primary" id="mmis-account-sync">Получить данные</button>' : ""}
      ${session.schedule ? '<button type="button" class="primary" id="mmis-account-schedule">Обновить расписание</button>' : ""}
      <button type="button" class="secondary" id="mmis-account-logout">Выйти из Diary</button></div>`;
    const logout = $("#mmis-account-logout");
    const sync = $("#mmis-account-sync");
    const schedule = $("#mmis-account-schedule");
    const busy = (value) => {
      logout.disabled = value;
      if (sync) sync.disabled = value;
      if (schedule) schedule.disabled = value;
    };
    logout.onclick = async () => {
      busy(true);
      await signOutMmis(status, logout);
      busy(false);
    };
    if (schedule) schedule.onclick = async () => {
      busy(true);
      status.textContent = "Получаю расписание…";
      try {
        status.textContent = await refreshMmisSchedule(session)
          ? "Расписание обновлено."
          : "Для загрузки расписания проверь сеанс ММИС.";
      } catch {
        status.textContent = "Не удалось обновить расписание. Сохранённые пары доступны.";
      } finally {
        busy(false);
      }
    };
    if (sync)
      sync.onclick = async () => {
        busy(true);
        status.textContent = "Получаю данные…";
        const signal = AbortSignal.timeout(15_000);
        try {
          const reply = await fetch("/api/mmis/csv", {
            cache: "no-store",
            signal,
          });
          if (reply.status === 401) {
            if (status.isConnected && modal.open) mmisAccountDialog();
            return;
          }
          if (
            reply.ok &&
            (reply.headers.get("X-Diary-Account") !== session.scope ||
              storageKey !== "diary.mmis.v1." + session.scope)
          ) {
            if (status.isConnected && modal.open) mmisAccountDialog();
            return;
          }
          const data = prepareImport(await readCsvResponse(reply, signal));
          if (status.isConnected && modal.open)
            previewImport(data, { viaAccount: true });
        } catch (error) {
          status.textContent =
            error instanceof TypeError || signal.aborted
              ? "Источник не ответил. Проверь подключение."
              : error.message;
        } finally {
          busy(false);
        }
      };
  } catch {
    status.textContent = "Не удалось проверить вход через MMIS.";
  }
}

async function signOutMmis(status, button) {
  button.disabled = true;
  try {
    const reply = await fetch("/auth/mmis/logout", {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    });
    if (!reply.ok) throw new Error();
    activateMmisSession({ connected: false });
    if (hostedMmis) {
      try { localStorage.removeItem(browserAccountKey); } catch {}
      if (modal.open) modal.close();
      navigate("home");
      startHostedDiary();
    } else if (directMmis) {
      navigate("home");
      showNativeEntry();
    } else if (status.isConnected && modal.open) mmisAccountDialog();
  } catch {
    status.textContent = "Не удалось завершить сеанс. Попробуй ещё раз.";
  } finally {
    button.disabled = false;
  }
}

function importedGradesDialog() {
  showModal(`<h2>Импортированные оценки</h2>
    <p class="note" role="status" id="marks-status"></p><div id="marks-list"></div>
    <div class="actions"><button type="button" class="secondary" data-action="close">Закрыть</button></div>`);
  const status = $("#marks-status");
  const list = $("#marks-list");
  const display = (data) => {
    status.textContent = data
      ? "Импортировано · " + new Date(data.at).toLocaleString("ru-RU")
      : "Оценки ещё не загружены.";
    const subjects = data?.subjects.filter((item) => item.marks.length) || [];
    if (!subjects.length) {
      list.textContent = data ? "Нет оценок для отображения." : "";
      return;
    }
    list.innerHTML = `<div class="formrow"><label for="marks-subject">Дисциплина</label>
      <select class="input" id="marks-subject">${subjects.map((item, index) => `<option value="${index}">${esc(item.subject)}</option>`).join("")}</select>
      </div><div id="marks-entries"></div>`;
    const select = $("#marks-subject");
    const entries = $("#marks-entries");
    const displaySubject = () => {
      const { teacher, marks } = subjects[Number(select.value)];
      const number = new Intl.NumberFormat("ru-RU", {
        maximumFractionDigits: 2,
      });
      entries.innerHTML = marks
        .map((mark) => {
          const label = mark.date
            ? fmt(new Date(mark.date + "T12:00:00"), {
                day: "numeric",
                month: "short",
                year: "numeric",
              })
            : "Без даты";
          const detail = mark.teacher || teacher;
          const score = mark.label || (mark.value === null ? "—" : number.format(mark.value));
          const color =
            mark.value === 2 ? "red" : mark.value === null ? "blue" : "";
          return `<div class="lesson"><div class="subject"><strong>${esc(label)}</strong>${mark.kind ? `<span class="teacher">${esc(mark.kind)}</span>` : ""}${detail ? `<span class="teacher">${esc(detail)}</span>` : ""}</div><span class="grade grade-mm ${color}">${esc(score)}</span></div>`;
        })
        .join("");
    };
    select.onchange = displaySubject;
    displaySubject();
  };
  display(store.importedGrades);
}

function syncDialog() {
  showModal(`<h2>Синхронизация MMIS</h2>
    <p class="note">Укажи адрес разрешённой HTTPS-выгрузки CSV, выданный администратором. Токен доступа используется только для этого запроса.</p>
    <form id="syncForm">
      <div class="formrow"><label for="syncUrl">HTTPS-адрес выгрузки</label><input class="input" type="url" id="syncUrl" value="${esc(store.syncUrl || "")}" maxlength="1024" placeholder="https://…" required></div>
      <div class="formrow"><label for="syncToken">Токен доступа, если требуется</label><input class="input" type="password" id="syncToken" maxlength="2048" autocomplete="off"></div>
      <p class="note" role="status" id="syncMsg"></p>
      <div class="actions"><button type="button" class="secondary" data-action="close">Отмена</button><button type="submit" class="primary">Получить данные</button></div>
    </form>`);
  const form = $("#syncForm");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const message = $("#syncMsg");
    const submit = form.querySelector('[type="submit"]');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    modal.addEventListener("close", cancel, { once: true });
    const timeout = setTimeout(cancel, 15_000);
    submit.disabled = true;
    message.textContent = "Получаю данные…";
    try {
      const url = getSyncUrl($("#syncUrl").value.trim());
      const token = $("#syncToken");
      const request = fetchCsv(url, token.value.trim(), controller.signal);
      token.value = "";
      const data = prepareImport(await request);
      if (form.isConnected && modal.open) previewImport(data, { syncUrl: url });
    } catch (error) {
      if (!modal.open) return;
      message.textContent = controller.signal.aborted
        ? "Источник не ответил за 15 секунд."
        : error instanceof TypeError
          ? "Нет соединения с источником. Проверь адрес, HTTPS и доступ CORS."
          : error.message;
    } finally {
      clearTimeout(timeout);
      modal.removeEventListener("close", cancel);
      submit.disabled = false;
    }
  };
}

function showModal(html) {
  modal.innerHTML = html;
  modal.querySelector("h2").id = "dialog-title";
  modal.setAttribute("aria-labelledby", "dialog-title");
  if (!modal.open) modal.showModal();
}

const subjectAverage = new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const studyTargets = [3, 3.5, 4, 4.5, 5];

// The store object is replaced on every change, so it is a safe cache key.
function subjectGradeSources() {
  if (!gradeSourceCache.has(store)) gradeSourceCache.set(store, collectSubjectGrades());
  return gradeSourceCache.get(store);
}

function collectSubjectGrades() {
  const subjects = new Map();
  const addMark = (subject, source, mark) => {
    const key = subjectKey(subject);
    if (!key) return;
    if (!subjects.has(key)) subjects.set(key, { name: subject, sources: {} });
    const sources = subjects.get(key).sources;
    (sources[source] ??= []).push(mark);
  };
  for (const mark of store.mmisJournal?.marks ?? []) {
    if (isClassGrade(mark)) addMark(mark.subject, "journal", mark);
  }
  for (const [gradebook, source] of [[store.mmisGrades, "gradebook"], [store.importedGrades, "imported"]]) {
    for (const { subject, teacher, marks } of gradebook?.subjects ?? []) {
      for (const mark of marks) addMark(subject, source, { ...mark, teacher: mark.teacher || teacher });
    }
  }
  const groupPrefix = group().id + "@";
  for (const [key, slots] of Object.entries(store.days)) {
    if (!key.startsWith(groupPrefix)) continue;
    for (const lesson of slots) {
      const { grade, name, teacher, free } = lesson;
      if (!free && /^[2-5]$/.test(grade))
        addMark(name, "schedule", { value: Number(grade), label: grade, teacher, date: key.slice(groupPrefix.length) });
    }
  }
  return subjects;
}

const gradeSourceNames = {
  journal: "Журнал ММИС", schedule: "Оценки из расписания", imported: "Импортированные оценки", gradebook: "Зачётка ММИС",
};

function studyHeader(title, back) {
  return `<header class="study-heading"><h2>${esc(title)}</h2>
    ${back ? '<button class="secondary compact" type="button" id="study-back">Назад</button>' :
      '<button class="secondary compact" type="button" data-action="close">Закрыть</button>'}</header>`;
}

function neededText(count) {
  return count === null ? "Не хватит" : count === 0 ? "Уже достигнут" : String(count);
}

function subjectScheduleSummary(name) {
  const now = today();
  const day = schoolDate.format(now);
  const time = schoolTime.format(now);
  const { from, to, semester } = semesterPeriod(day);
  const id = group().id;
  const snapshot = id === mmisGroupId && store.mmisSchedule;
  const prefix = id + "@";
  const ownDates = Object.keys(store.days).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  const graphDates = Object.keys(snapshot?.controlDays ?? {});
  const bookedDates = new Set([...Object.keys(snapshot?.days ?? {}), ...ownDates]);
  const dates = [...new Set([...bookedDates, ...graphDates])]
    .filter((date) => date >= from && date >= day && date <= to).sort();
  const subject = subjectKey(name);
  const matches = (label) => subjectKey(label) === subject ||
    label.split(/\s+\/\s+/).some((part) => subjectKey(part) === subject);
  const upcoming = (date, end) => date > day || !end || time < end;
  let count = 0, horizon = "", nextLesson, nextControl;
  for (const date of dates) {
    const slots = ownDayLessons(date, store) || [];
    const controls = controlsForDay(date, slots, snapshot && date >= snapshot.from && date <= snapshot.to ? snapshot : null);
    if (bookedDates.has(date)) horizon = date;
    for (const lesson of slots) {
      if (lesson.free || (lesson.semester && lesson.semester !== semester) || !matches(lesson.name) ||
        !upcoming(date, lesson.end)) continue;
      if (controls.some((control) => control.number === lesson.number && (!control.name || matches(control.name)))) continue;
      count++;
      nextLesson ??= { date, start: lesson.start };
    }
    if (!nextControl) {
      const event = controls.find((control) => control.name && matches(control.name) && upcoming(date, control.end));
      if (event) nextControl = { ...event, date };
    }
  }
  return { count, horizon, nextLesson, nextControl };
}

function subjectScheduleText(name) {
  const { count, horizon, nextLesson, nextControl } = subjectScheduleSummary(name);
  const dateText = (date) => fmt(new Date(date + "T12:00:00"), { day: "numeric", month: "short" });
  const eventText = ({ date, start }) => [dateText(date), start].filter(Boolean).join(" · ");
  return `<section class="study-term glass" aria-label="Расписание предмета">
    ${horizon ? `<div><span>Пар осталось в семестре</span><strong>${count}</strong></div><small>По расписанию до ${esc(dateText(horizon))}</small>` :
      "<small>Расписание на остаток семестра пока недоступно.</small>"}
    ${nextLesson ? `<div><span>Ближайшая пара</span><strong>${esc(eventText(nextLesson))}</strong></div>` : ""}
    ${nextControl ? `<div class="control-label"><span>${controlLabels[nextControl.kind]}</span><strong>${esc(eventText(nextControl))}</strong></div>` : ""}
  </section>`;
}

function subjectGradesDialog(name) {
  const choices = (values) => values.map((value, index) => `<option value="${index}">${esc(value)}</option>`).join("");
  showModal(`<div class="study-dialog">
    ${studyHeader(name)}
    <select class="input hidden" id="study-subject" aria-label="Предмет"></select>
    <div id="study-report"></div>
    <button class="secondary study-entry" type="button" id="study-ask">${icon("book")} Спросить помощника</button>
  </div>`);
  const report = $("#study-report");
  const picker = $("#study-subject");
  let subjects, subject;
  let source = "";
  let selectedSource = "";
  let target = 4;
  const draw = () => {
    const sources = Object.keys(gradeSourceNames).filter((key) => subject.sources[key]);
    source = sources.includes(selectedSource) ? selectedSource : sources[0] || "";
    const marks = [...(subject.sources[source] || [])].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    // A final grade is set per semester, so the journal forecast uses the current semester.
    const termMarks = source === "journal" ? marks.filter((mark) => inPeriod(mark.date, currentSemester())) : marks;
    const stats = gradeStats(termMarks);
    const yearStats = source === "journal" ? gradeStats(marks) : null;
    const final = expectedGrade(stats.average);
    const partial = source === "journal" && store.mmisJournal?.complete === false;
    const rows = marks.slice(0, 100).map((mark) => {
      const date = mark.date ? fmt(new Date(mark.date + "T12:00:00"), { day: "numeric", month: "short", year: "numeric" }) : "";
      const details = [mark.kind, mark.semester ? `${mark.semester} семестр` : "", date].filter(Boolean).join(" · ") || "Без даты";
      return `<li><span>${esc(details)}</span><strong class="grade ${mark.value === 2 ? "red" : ""}">${esc(mark.label || mark.value || "—")}</strong></li>`;
    });
    report.innerHTML = `
      ${sources.length > 1 ? `<select class="input" id="study-source" aria-label="Источник оценок">${choices(sources.map((key) => gradeSourceNames[key]))}</select>` : ""}
      ${subjectScheduleText(subject.name)}
      ${source ? `<div class="study-summary glass">
        <div><small>${yearStats ? "Средний за семестр" : "Средний балл"}</small><strong>${averageText(stats.average)}</strong>
          ${final ? `<small class="final-grade ${toneFor(stats.average)}">выходит «${final}»</small>` : ""}</div>
        <small>${sources.length === 1 ? gradeSourceNames[source] + "<br>" : ""}Числовых оценок · ${stats.count}${yearStats ?
          `<br>За учебный год · ${averageText(yearStats.average)} (${yearStats.count})` : ""}${partial ? "<br>Неполные данные" : ""}</small>
      </div>` : '<p class="note">Оценок по предмету пока нет.</p>'}
      ${source === "gradebook" ? '<p class="note">Для прогноза нужны текущие оценки.</p>' : source ? `
        <section class="study-forecast" aria-labelledby="study-goal-title">
          <div class="bar"><h3 id="study-goal-title">${yearStats ? "До среднего за семестр" : "До среднего балла"}</h3>
          <select class="input" id="study-goal" aria-label="Целевой средний балл">
            ${studyTargets.map((value) => `<option value="${value}" ${value === target ? "selected" : ""}>${subjectAverage.format(value)}</option>`).join("")}
          </select></div>
          <div class="study-forecast-results" id="study-results" aria-live="polite"></div>
          <p class="note">У оценок одинаковый вес.</p>
        </section>` : ""}
      ${rows.length ? `<ul class="study-marks" aria-label="Оценки">${rows.join("")}</ul>` : ""}
      ${marks.length > rows.length ? `<p class="note">Показано ${rows.length} последних из ${marks.length}. В расчёте все оценки.</p>` : ""}`;
    const selectSource = $("#study-source");
    if (selectSource) {
      selectSource.value = String(sources.indexOf(source));
      selectSource.onchange = () => {
        selectedSource = sources[Number(selectSource.value)];
        draw();
        $("#study-source")?.focus();
      };
    }
    const goal = $("#study-goal");
    const result = $("#study-results");
    if (goal && result) {
      const forecast = () => {
        target = Number(goal.value);
        result.innerHTML = [4, 5].map((value) => `<div class="glass">
          <small>Нужно ${value === 4 ? "четвёрок" : "пятёрок"}</small>
          <strong>${neededText(marksNeeded(stats, value, target))}</strong>
        </div>`).join("");
      };
      goal.onchange = forecast;
      forecast();
    }
  };
  picker.onchange = () => {
    subject = subjects[Number(picker.value)];
    selectedSource = "";
    draw();
  };
  $("#study-ask").onclick = () => studyChatDialog(subject, source, target, () => subjectGradesDialog(name));
  const refresh = () => {
    const all = subjectGradeSources();
    const exact = all.get(subjectKey(name));
    const parts = [...new Set(name.split(/\s+\/\s+/))];
    subjects = exact ? [exact] : parts.map((part) => all.get(subjectKey(part)) || { name: part, sources: {} });
    subject = subjects.find((item) => item.name === subject?.name) || subjects[0];
    picker.innerHTML = choices(subjects.map((item) => item.name));
    picker.value = String(subjects.indexOf(subject));
    picker.classList.toggle("hidden", subjects.length < 2);
    const focused = document.activeElement?.id;
    draw();
    if (focused === "study-source" || focused === "study-goal") document.getElementById(focused)?.focus();
  };
  report.addEventListener("diary:grades-updated", refresh);
  refresh();
}

function studyChatDialog(initial, initialSource, initialTarget = 4, back) {
  const subjects = [...subjectGradeSources().values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
  if (initial && !subjects.some(({ name }) => name === initial.name)) subjects.unshift(initial);
  const canUseAi = hostedMmis && currentMmisSession?.studyAi === true;
  showModal(`<div class="study-dialog">
    ${studyHeader("Помощник Diary", back)}
    ${subjects.length ? `<select class="input" id="study-chat-subject" aria-label="Предмет для помощника">
      ${subjects.map(({ name }, i) => `<option value="${i}">${esc(name)}</option>`).join("")}</select>` : ""}
    ${canUseAi ? '<label class="study-ai-option"><input id="study-ai" type="checkbox"> Вопрос к ИИ</label>' : ""}
    <div class="study-chat-log" role="log" aria-label="Переписка" tabindex="0"></div>
    <div class="study-prompts">
      <button class="secondary compact" type="button">Какой средний?</button>
      <button class="secondary compact" type="button">Сколько пятёрок до 4,00?</button>
    </div>
    <form class="study-chat-form">
      <input class="input" name="question" aria-label="Сообщение" placeholder="Напиши вопрос" required maxlength="900" autocomplete="off">
      <button class="primary" type="submit">Отправить</button>
    </form>
  </div>`);
  const log = modal.querySelector(".study-chat-log");
  const form = modal.querySelector(".study-chat-form");
  const input = form.elements.question;
  const submit = form.querySelector("button");
  const picker = $("#study-chat-subject");
  const ai = $("#study-ai");
  if (initial && picker) picker.value = String(subjects.findIndex(({ name }) => name === initial.name));
  let target = initialTarget;
  let history = [];
  let controller;
  const addMessage = (text, own = false) => {
    const bubble = document.createElement("p");
    bubble.className = own ? "study-message own" : "study-message";
    bubble.textContent = text;
    log.append(bubble);
    if (log.children.length > 40) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    return bubble;
  };
  if (!subjects.length) addMessage("Оценки пока не загружены.");
  if (ai) ai.onchange = () => {
    addMessage(ai.checked ? "В OpenAI отправятся только сообщения из режима ИИ. Оценки из ММИС остаются в Diary." :
      "Вернулись к расчёту по оценкам Diary.");
  };
  if (back) $("#study-back").onclick = () => {
    controller?.abort();
    back();
  };
  modal.addEventListener("close", () => controller?.abort(), { once: true });

  const answer = (question) => {
    const selected = subjects[Number(picker?.value)];
    const fresh = subjectGradeSources();
    const subject = selected ? fresh.get(subjectKey(selected.name)) || selected : undefined;
    if (!subject) return "Пока нет загруженных оценок. Когда они появятся, выбери предмет или открой пару в расписании.";
    const preferred = subject.name === initial?.name ? initialSource : undefined;
    const source = preferred && preferred !== "gradebook" ? preferred :
      ["journal", "schedule", "imported", "gradebook"].find((key) => subject.sources[key]);
    const allMarks = [...(subject.sources[source] || [])].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    if (!allMarks.length) return `По предмету «${subject.name}» пока нет оценок.`;
    const marks = source === "journal" ? allMarks.filter((mark) => inPeriod(mark.date, currentSemester())) : allMarks;
    const stats = gradeStats(marks);
    const average = stats.average === null ? source === "journal" ? "В этом семестре числовых оценок ещё нет." : "Цифровых оценок ещё нет." :
      `Средний балл ${subjectAverage.format(stats.average)}, выходит «${expectedGrade(stats.average)}». Числовых оценок: ${stats.count}.`;
    const label = `${subject.name} · ${gradeSourceNames[source]}${source === "journal" ? " · текущий семестр" : ""}.\n`;
    const goal = question.match(/(?:до|цель|балл)\s*[:=]?\s*(-?\d+(?:[.,]\d+)?)/iu);
    const kind = goal ? question.replace(goal[0], "") : question;
    const asksFours = /(?:четв[её]рок|четв[её]рки|четв[её]рку|(?:^|\s)4(?:\s|$))/iu.test(kind);
    const asksFives = /(?:пят[её]рок|пят[её]рки|пят[её]рку|(?:^|\s)5(?:\s|$))/iu.test(kind);
    if (/какие|список|последн/iu.test(question))
      return label + `Оценки: ${marks.slice(0, 20).map((mark) => mark.label || mark.value).join(", ")}. ${average}`;
    const planning = goal || /надо|нужно|поднять|хватит/iu.test(question);
    if (!planning && /сколько/iu.test(question) && /у меня|сейчас|всего|оценок/iu.test(question)) {
      if (!asksFours && !asksFives) return label + average;
      const selected = [4, 5].filter((value) => value === 4 ? asksFours : asksFives);
      return label + selected.map((value) => {
        const count = marks.filter((mark) => mark.value === value).length;
        return `${value === 4 ? "Четвёрки" : "Пятёрки"} · ${count}`;
      }).join("\n");
    }
    if (planning || asksFours || asksFives || /сколько/iu.test(question)) {
      if (goal) {
        const requested = Number(goal[1].replace(",", "."));
        if (!(requested >= 2 && requested <= 5)) return "Выбери цель от 2 до 5.";
        if (/[.,]\d{3}/u.test(goal[1])) return "Укажи цель с точностью до двух знаков после запятой.";
        target = requested;
      }
      if (source === "gradebook") return label + "В зачётке итоговые отметки. Поднять средний по урокам можно будет посчитать по текущим оценкам.";
      const values = asksFours === asksFives ? [4, 5] : asksFours ? [4] : [5];
      const estimates = values.map((value) => {
        const count = marksNeeded(stats, value, target);
        return `${value === 4 ? "Четвёрки" : "Пятёрки"} · ${count === null ? "одних таких оценок не хватит" : count === 0 ? "цель уже достигнута" : count}`;
      });
      return label + `${average}\nДо ${subjectAverage.format(target)}\n${estimates.join("\n")}`;
    }
    if (/средн|балл/iu.test(question)) return label + average;
    return "Например, спроси «Какой средний?» или «Сколько четвёрок до 3,50?»";
  };

  for (const prompt of modal.querySelectorAll(".study-prompts button")) prompt.onclick = () => {
    if (ai?.checked) {
      ai.checked = false;
      ai.onchange();
    }
    input.value = prompt.textContent;
    form.requestSubmit();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || submit.disabled) return;
    input.value = "";
    addMessage(question, true);
    if (!ai?.checked) {
      addMessage(answer(question));
      input.focus();
      return;
    }
    submit.disabled = true;
    const pending = addMessage("Думаю…");
    controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(27_000)]);
    try {
      const messages = [...history, { role: "user", content: question }];
      const response = await fetch("/api/diary/study-chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ messages }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.answer !== "string") throw new Error(data.error || "ИИ сейчас недоступен.");
      pending.textContent = data.answer;
      history = [...messages, { role: "assistant", content: data.answer.slice(0, 900) }].slice(-4);
    } catch (error) {
      if (!controller.signal.aborted) pending.textContent = error.name === "TimeoutError" ?
        "ИИ не успел ответить. Попробуй ещё раз." : error instanceof TypeError ?
          "Не удалось связаться с ИИ." : error.message;
    } finally {
      submit.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  };
}

function addGroup() {
  showModal(
    `<h2>Новая группа</h2><form id="groupForm"><div class="formrow"><label for="gname">Название группы</label><input class="input" id="gname" maxlength="40" required placeholder="Например, 101"></div><div class="actions"><button class="secondary" type="button" data-action="close">Отмена</button><button class="primary" type="submit">Добавить</button></div></form>`,
  );
  $("#groupForm").onsubmit = (e) => {
    e.preventDefault();
    let name = $("#gname").value.trim();
    if (!name) return;
    if (store.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      notify("Такая группа уже есть");
      return;
    }
    let id = "g" + cryptoId();
    selectNewGroup(id, name);
  };
}

function selectNewGroup(id, name) {
  if (store.groups.length >= 500) {
    notify("Можно сохранить до 500 групп.");
    return;
  }
  const next = {
    ...store,
    group: id,
    groups: [...store.groups, { id, name }],
  };
  if (!save(next)) return;
  store = next;
  if (modal.open) modal.close();
  navigate("home");
}

function parseCSV(input) {
  input = input.replace(/^\uFEFF/, "");
  if (!input.trim()) throw Error("Файл пуст.");
  const first = input.split(/\r?\n/, 1)[0],
    sep = first.includes(";") ? ";" : first.includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [],
    cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
      continue;
    }
    if (c === sep) {
      row.push(cell);
      cell = "";
      closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = "";
      closed = false;
    } else if (c === '"' && !cell && !closed) {
      quoted = true;
    } else {
      if (closed || c === '"') throw Error("Неверные кавычки в CSV.");
      cell += c;
    }
  }
  if (quoted) throw Error("Незакрытые кавычки в CSV.");
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
function prepareImport(input) {
  if (input.length > 2000000) throw Error("Файл больше 2 МБ.");
  const rows = parseCSV(input);
  if (rows.length < 2) throw Error("Нет строк с данными.");
  if (rows.length > 15001) throw Error("Не более 15000 строк за импорт.");
  const aliases = {
    group: ["группа", "group"],
    date: ["дата", "date"],
    number: ["пара", "номер пары", "number", "pair"],
    name: ["предмет", "дисциплина", "subject", "name"],
    teacher: ["преподаватель", "фио преподавателя", "teacher"],
    room: ["кабинет", "аудитория", "room"],
    grade: ["оценка", "grade"],
  };
  const hdr = rows.shift().map((x) => x.trim().toLowerCase());
  const cols = {};
  for (const [k, vs] of Object.entries(aliases)) {
    cols[k] = hdr.findIndex((h) => vs.includes(h));
  }
  for (const k of ["group", "date", "number", "name"])
    if (cols[k] < 0)
      throw Error(
        "Не найдены обязательные столбцы: Группа, Дата, Пара, Предмет.",
      );
  const days = new Map();
  let total = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      get = (k) => (row[cols[k]] || "").trim();
    const fail = (m) => {
      throw Error("Строка " + (i + 2) + ": " + m);
    };
    if (row.length !== hdr.length)
      fail("число столбцов не совпадает с заголовком.");
    const groupName = get("group");
    if (!groupName || groupName.length > 40)
      fail("укажи группу до 40 символов.");
    let d = get("date");
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(d)) d = d.split(".").reverse().join("-");
    const dt = new Date(d + "T12:00:00");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(+dt) || daykey(dt) !== d)
      fail("неверная дата.");
    const n = get("number"),
      name = get("name"),
      teacher = get("teacher"),
      room = get("room"),
      rawGrade = get("grade"),
      grade = rawGrade === "-" ? "—" : rawGrade;
    if (name.length > 100 || teacher.length > 100 || room.length > 40)
      fail("слишком длинный текст.");
    const noPairs = n === "0" && /^(нет пар|выходной)$/i.test(name);
    if (!noPairs && (!/^([1-9]|1[0-2])$/.test(n) || !name))
      fail("нужны номер пары 1–12 и предмет; для свободного дня: 0, Нет пар.");
    if (grade && !["2", "3", "4", "5", "—"].includes(grade))
      fail("оценка должна быть 2–5 или прочерк.");
    const k = JSON.stringify([groupName.toLowerCase(), d]);
    if (!days.has(k))
      days.set(k, { groupName, date: d, lessons: [], empty: false });
    const day = days.get(k);
    if (noPairs) {
      if (day.lessons.length || day.empty) fail("конфликт свободного дня.");
      day.empty = true;
      continue;
    }
    if (day.empty || day.lessons.some((l) => l.number === Number(n)))
      fail("повтор номера пары или конфликт свободного дня.");
    const free = /^окно$/i.test(name);
    day.lessons.push(
      free
        ? { number: Number(n), name: "Окно", free: true }
        : {
            number: Number(n),
            name,
            teacher,
            room,
            grade: grade || "—",
            gradeProvided: !!rawGrade,
          },
    );
    if (!free) total++;
  }
  for (const d of days.values()) d.lessons.sort((a, b) => a.number - b.number);
  return { days: [...days.values()], total };
}
function applyImport(prepared, { syncUrl, viaAccount } = {}) {
  const synchronized = Boolean(syncUrl || viaAccount);
  const next = structuredClone(store);
  const stamp = new Date().toISOString();
  const existing = new Map(
    next.groups.map((g) => [g.name.toLowerCase(), g]),
  );
  let firstId;
  for (const d of prepared.days) {
    const name = d.groupName.toLowerCase();
    let g = existing.get(name);
    if (!g) {
      if (next.groups.length >= 500)
        throw new Error("Слишком много групп. Допустимо до 500.");
      g = { id: "g" + cryptoId(), name: d.groupName };
      existing.set(name, g);
      next.groups.push(g);
    }
    if (!firstId) firstId = g.id;
    const k = g.id + "@" + d.date,
      old = next.days[k] || [];
    next.days[k] = d.lessons.map((l) => {
      if (l.free) return l;
      const { gradeProvided, ...clean } = l;
      if (!gradeProvided) {
        const prev = old.find(
          (v, i) => (v.number || i + 1) === l.number && v.name === l.name,
        );
        if (prev) clean.grade = prev.grade || "—";
      }
      return clean;
    });
    if (synchronized) {
      next.syncedDays[k] = stamp;
      delete next.imports[k];
    } else {
      next.imports[k] = stamp;
      delete next.syncedDays[k];
    }
  }
  if (Object.keys(next.days).length > 15_000)
    throw new Error("Слишком много дней. Допустимо до 15 000.");
  next.group = firstId;
  if (synchronized) {
    if (syncUrl) next.syncUrl = syncUrl;
    next.lastSync = stamp;
  } else next.lastImport = stamp;
  if (!save(next))
    throw new Error("Недостаточно места или локальное хранилище недоступно.");
  store = next;
  modal.close();
  tab = "schedule";
  date = new Date(prepared.days[0].date + "T12:00:00");
  render();
  window.scrollTo(0, 0);
  notify(synchronized ? "Данные синхронизированы" : "Данные импортированы");
}
function cryptoId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    Date.now().toString(36) + Math.random().toString(36).slice(2)
  );
}
function importDialog() {
  showModal(
    `<h2>Импорт расписания</h2>
    <div class="formrow"><label for="csvFile">Файл CSV</label><input id="csvFile" class="input" type="file" accept=".csv,.txt,text/csv,text/plain"></div>
    <div class="formrow"><label for="csvText">Или вставь таблицу CSV</label><textarea class="input" id="csvText" rows="5"></textarea></div>
    <details class="note import-format"><summary>Формат CSV</summary>
      <p>Сохрани таблицу как CSV UTF-8 со столбцами «Группа», «Дата», «Пара», «Предмет», «Преподаватель», «Кабинет», «Оценка».</p>
      <p>Даты в формате ГГГГ-ММ-ДД. Для окна укажи предмет «Окно». Для дня без занятий укажи пару 0 и предмет «Нет пар».</p>
    </details>
    <p class="note" id="importMsg" role="status">Импорт выполняется на устройстве.</p>
    <div class="actions"><button class="secondary" data-action="close">Отмена</button><button class="primary" id="previewImport">Проверить</button></div>`,
  );
  $("#csvFile").onchange = async (e) => {
    const f = e.target.files[0];
    const input = $("#csvText");
    const message = $("#importMsg");
    if (!f) return;
    if (f.size > 2000000) {
      message.textContent = "Файл больше 2 МБ.";
      return;
    }
    try {
      input.value = await f.text();
    } catch {
      message.textContent = "Не удалось прочитать файл.";
    }
  };
  $("#previewImport").onclick = () => {
    try {
      previewImport(prepareImport($("#csvText").value));
    } catch (e) {
      $("#importMsg").textContent = e.message;
    }
  };
}

function prepareGradeImport(text, isJson) {
  if (isJson) {
    let data;
    try {
      data = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("Не удалось прочитать JSON с оценками.");
    }
    return normalizeGrades(data?.subjects);
  }
  const [header, ...rows] = parseCSV(text);
  const fields = header.map((cell) => cell.trim().toLowerCase());
  const subjectColumn = fields.indexOf("предмет");
  const scoreColumn = fields.indexOf("оценка");
  const dateColumn = fields.indexOf("дата");
  const teacherColumn = fields.indexOf("преподаватель");
  const kindColumn = fields.indexOf("вид");
  if (subjectColumn === -1 || scoreColumn === -1)
    throw new Error("В CSV нужны столбцы «Предмет» и «Оценка».");
  if (rows.length > 2000) throw new Error("Допустимо до 2000 оценок.");
  const subjects = new Map();
  for (const [index, row] of rows.entries()) {
    const subject = row[subjectColumn]?.trim() || "";
    const score = row[scoreColumn]?.trim();
    const blank = score === "" || /^[-—–]$/.test(score);
    if (!blank && !/^[2-5](?:[.,]\d+)?$/.test(score))
      throw new Error(`Проверь оценку в строке ${index + 2}.`);
    if (!subjects.has(subject)) subjects.set(subject, { subject, marks: [] });
    const date = row[dateColumn]?.trim();
    subjects.get(subject).marks.push({
      value: blank ? null : Number(score.replace(",", ".")),
      date: date?.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, "$3-$2-$1") || null,
      teacher: row[teacherColumn]?.trim() || "",
      kind: row[kindColumn]?.trim() || "",
    });
  }
  return normalizeGrades([...subjects.values()]);
}

function importGradesDialog() {
  const accountKey = storageKey;
  showModal(`<h2>Импорт оценок</h2>
    <details class="note import-format"><summary>Формат CSV</summary>
      <p>Обязательные столбцы «Предмет» и «Оценка». Дополнительные столбцы «Дата», «Преподаватель» и «Вид».</p>
    </details>
    <form id="grades-import-form"><div class="formrow"><label for="grades-import-file">Файл оценок</label><input id="grades-import-file" class="input" type="file" accept=".csv,.json,text/csv,application/json" required></div>
    <p class="note" role="status" id="grades-import-status"></p>
    <div class="actions"><button type="button" class="secondary" data-action="close">Отмена</button><button type="submit" class="primary">Проверить</button></div></form>`);
  const form = $("#grades-import-form");
  const input = $("#grades-import-file");
  const status = $("#grades-import-status");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const file = input.files[0];
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error("Файл больше 2 МБ.");
      const subjects = prepareGradeImport(await file.text(), /\.json$/i.test(file.name));
      const count = subjects.reduce((total, item) => total + item.marks.length, 0);
      if (!count) throw new Error("В файле нет оценок.");
      if (!form.isConnected || storageKey !== accountKey) return;
      showModal(`<h2>Проверка оценок</h2>
        <p>Дисциплин · ${subjects.length} &nbsp; Оценок и прочерков · ${count}</p>
        ${store.importedGrades ? '<p class="note">Этот файл заменит предыдущую импортированную ведомость.</p>' : ""}
        <div class="actions"><button class="secondary" data-action="close">Отмена</button><button class="primary" id="save-imported-grades">Сохранить оценки</button></div>`);
      $("#save-imported-grades").onclick = () => {
        if (storageKey !== accountKey) return;
        const next = {
          ...store,
          importedGrades: { at: new Date().toISOString(), subjects },
        };
        if (!save(next)) return;
        store = next;
        render();
        importedGradesDialog();
      };
    } catch (error) {
      status.textContent = error.message;
    }
  };
}

function previewImport(data, options = {}) {
  const names = new Map(
    data.days.map((d) => [d.groupName.toLowerCase(), d.groupName]),
  );
  showModal(`<h2>Проверка данных</h2>
    <p>Группы · ${names.size} &nbsp; Дни · ${data.days.length} &nbsp; Пары · ${data.total}</p>
    <p class="note">${esc([...names.values()].slice(0, 5).join(", "))}</p>
    <p class="note">Расписание указанных групп и дат будет обновлено. Пустая ячейка сохраняет оценку по тому же предмету и номеру пары. Прочерк сбрасывает оценку.</p>
    <p class="note" role="status" id="applyMsg"></p>
    <div class="actions"><button class="secondary" data-action="close">Отмена</button><button class="primary" id="applyImport">${options.syncUrl || options.viaAccount ? "Синхронизировать" : "Импортировать"}</button></div>`);
  $("#applyImport").onclick = () => {
    try {
      applyImport(data, options);
    } catch (error) {
      $("#applyMsg").textContent = error.message;
    }
  };
}

function backupDialog() {
  showModal(
    `<h2>Резервная копия</h2><p class="note">Копия содержит личные оценки. Храни её у себя.</p><textarea id="backupText" class="input" rows="8" aria-label="Резервная копия" style="width:100%;min-height:140px"></textarea><div class="actions"><button class="secondary" id="copyBackup">Выделить</button><button class="primary" id="saveBackup">Скачать</button></div><div class="formrow"><label for="restoreFile">Загрузить резервную копию</label><input id="restoreFile" type="file" accept=".json,application/json"></div><button class="secondary" id="restoreBackup" style="width:100%">Восстановить из текста</button><p class="note" id="backupMsg" role="status"></p><button class="secondary" data-action="close" style="width:100%">Закрыть</button>`,
  );
  const t = $("#backupText");
  t.value = JSON.stringify({ format: "diary-backup-v1", data: store });
  $("#copyBackup").onclick = () => {
    t.focus();
    t.select();
  };
  $("#saveBackup").onclick = () => {
    if (globalThis.DiaryAndroid) {
      globalThis.DiaryAndroid.saveBackup(t.value);
      return;
    }
    const url = URL.createObjectURL(
      new Blob([t.value], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "Diary-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $("#restoreFile").onchange = async (e) => {
    const message = $("#backupMsg");
    try {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 5000000) throw Error("Файл больше 5 МБ");
      t.value = await f.text();
    } catch (e) {
      message.textContent = e.message;
    }
  };
  $("#restoreBackup").onclick = () => {
    try {
      const clean = validateBackup(t.value);
      showModal(
        `<h2>Восстановить данные?</h2><p>Текущие группы, оценки и настройки будут заменены резервной копией.</p><div class="actions"><button class="secondary" id="cancelRestore">Отмена</button><button class="primary" id="confirmRestore">Восстановить</button></div>`,
      );
      $("#cancelRestore").onclick = backupDialog;
      $("#confirmRestore").onclick = () => {
        if (!save(clean)) return;
        store = clean;
        modal.close();
        navigate("home");
        notify("Резервная копия восстановлена");
      };
    } catch (e) {
      $("#backupMsg").textContent = e.message;
    }
  };
}
function validateBackup(text) {
  if (text.length > 5000000) throw Error("Файл больше 5 МБ");
  const b = JSON.parse(text);
  if (b?.format !== "diary-backup-v1")
    throw Error("Неверный формат резервной копии");
  const d = b.data;
  if (
    !d ||
    !Array.isArray(d.groups) ||
    !d.groups.length ||
    d.groups.length > 500 ||
    !d.days ||
    typeof d.days !== "object" ||
    Array.isArray(d.days)
  )
    throw Error("Неверная структура данных");
  const clean = {
    ...initial,
    groups: [],
    days: {},
    imports: {},
    syncedDays: {},
  };
  const ids = new Set();
  const legacyDemo = d.groups.some((g) => g?.id === "demo" && g.demo === true);
  const migrateId = (id) => legacyDemo && id === "demo" && !d.groups.some((g) => g?.id === localGroup.id)
    ? localGroup.id : id;
  for (const g of d.groups) {
    if (
      !g ||
      typeof g.id !== "string" ||
      !/^[-a-zA-Z0-9]{1,80}$/.test(g.id) ||
      ids.has(g.id) ||
      typeof g.name !== "string" ||
      !g.name.trim() ||
      g.name.length > 40
    )
      throw Error("Неверная группа");
    ids.add(g.id);
    clean.groups.push({
      id: migrateId(g.id),
      name: legacyDemo && g.id === "demo" ? localGroup.name : g.name,
    });
  }
  clean.group = ids.has(d.group) ? migrateId(d.group) : clean.groups[0].id;
  for (const k of ["dark", "motion", "glass", "windows"])
    if (typeof d[k] === "boolean") clean[k] = d[k];
  if (Object.hasOwn(profilePeriods, d.profilePeriod)) clean.profilePeriod = d.profilePeriod;
  const entries = Object.entries(d.days);
  if (entries.length > 15000) throw Error("Слишком много дней");
  for (const [k, v] of entries) {
    const [id, day, ...rest] = k.split("@");
    const dt = new Date(day + "T12:00:00");
    if (
      rest.length ||
      !ids.has(id) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      isNaN(+dt) ||
      daykey(dt) !== day ||
      !Array.isArray(v) ||
      v.length > 12
    )
      throw Error("Неверная дата или список пар");
    const numbers = new Set();
    const destination = migrateId(id) + "@" + day;
    clean.days[destination] = v
      .map((l, i) => {
        if (!l || typeof l !== "object") throw Error("Неверная пара");
        const n = l.number || i + 1;
        if (!Number.isInteger(n) || n < 1 || n > 12 || numbers.has(n))
          throw Error("Неверный номер пары");
        numbers.add(n);
        if (l.free === true) return { name: "Окно", free: true, number: n };
        if (
          typeof l.name !== "string" ||
          !l.name.trim() ||
          l.name.length > 100 ||
          typeof (l.teacher ?? "") !== "string" ||
          (l.teacher ?? "").length > 100 ||
          typeof (l.room ?? "") !== "string" ||
          (l.room ?? "").length > 40 ||
          !["2", "3", "4", "5", "—"].includes(l.grade || "—")
        )
          throw Error("Неверная пара");
        return {
          number: n,
          name: l.name,
          teacher: l.teacher || "",
          room: l.room || "",
          grade: l.grade || "—",
        };
      })
      .sort((a, b) => a.number - b.number);
    if (typeof d.imports?.[k] === "string" && !isNaN(Date.parse(d.imports[k])))
      clean.imports[destination] = d.imports[k];
    if (
      typeof d.syncedDays?.[k] === "string" &&
      !isNaN(Date.parse(d.syncedDays[k]))
    )
      clean.syncedDays[destination] = d.syncedDays[k];
  }
  if (typeof d.lastImport === "string" && !isNaN(Date.parse(d.lastImport)))
    clean.lastImport = d.lastImport;
  if (typeof d.lastSync === "string" && !isNaN(Date.parse(d.lastSync)))
    clean.lastSync = d.lastSync;
  for (const field of ["mmisGrades", "importedGrades"]) {
    const snapshot = d[field];
    if (typeof snapshot?.at === "string" && !isNaN(Date.parse(snapshot.at))) {
      clean[field] = {
        at: snapshot.at,
        subjects: normalizeGrades(snapshot.subjects),
        average: field === "mmisGrades" ? normalizeGradeAverage(snapshot.average) : null,
      };
    }
  }
  const history = Object.entries(d.journalHistory ?? {}).flatMap(([year, record]) => {
    const totals = /^\d{4}$/.test(year) && typeof record?.at === "string" && Number.isFinite(Date.parse(record.at)) &&
      validArchiveRecord(record);
    return totals ? [[year, { ...totals, complete: record.complete === true, at: record.at,
      ...(record.v === 2 && totals.distribution ? { v: 2 } : {}) }]] : [];
  });
  if (history.length) {
    clean.journalHistory = Object.fromEntries(history.sort(([a], [b]) => b.localeCompare(a)).slice(0, 12));
  }
  if (typeof d.mmisAverage?.at === "string" && Number.isFinite(Date.parse(d.mmisAverage.at)))
    clean.mmisAverage = { at: d.mmisAverage.at, value: normalizeGradeAverage(d.mmisAverage.value) };
  if (ids.has(mmisGroupId) && typeof d.mmisSchedule?.at === "string" &&
      !isNaN(Date.parse(d.mmisSchedule.at)) && d.mmisSchedule.days &&
      typeof d.mmisSchedule.days === "object" && !Array.isArray(d.mmisSchedule.days)) {
    const lessons = [];
    for (const [date, slots] of Object.entries(d.mmisSchedule.days)) {
      if (!Array.isArray(slots) || slots.length > 12 || lessons.length + slots.length > 3000)
        throw Error("Неверное расписание ММИС");
      for (const slot of slots) lessons.push({ ...slot, date });
    }
    clean.mmisSchedule = scheduleSnapshot(d.mmisSchedule.group, lessons, d.mmisSchedule.at, false, [], d.mmisSchedule.controlDays);
  }
  if (typeof d.mmisJournal?.at === "string" && !isNaN(Date.parse(d.mmisJournal.at)))
    clean.mmisJournal = journalSnapshot(d.mmisJournal, d.mmisJournal.at);
  if (typeof d.syncUrl === "string" && d.syncUrl.length <= 1024) {
    try {
      clean.syncUrl = getSyncUrl(d.syncUrl);
    } catch {
      /* Игнорируем устаревший адрес. */
    }
  }
  return clean;
}

const navGlass = $(".nav");
const navPill = $("#pill");
const navButtons = [...navGlass.querySelectorAll("[data-tab]")];
const navItems = [
  ["home", "Главная"], ["calendar", "Расписание"], ["search", "Поиск"], ["person", "Профиль"],
];
navButtons.forEach((button, index) => {
  const [glyph, label] = navItems[index];
  button.innerHTML = icon(glyph) + label;
});
function installPillDrag(surface, buttons, select) {
  const pill = surface.querySelector(".pill");
  let gestureState;
  let suppressClick = false;

  surface.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || !event.target.closest("button.active")) return;
    const width = buttons[1].offsetLeft - buttons[0].offsetLeft;
    if (!width) return;
    const selected = buttons.findIndex((button) => button.classList.contains("active"));
    if (selected === -1) return;
    gestureState = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
      width, selected, position: selected * width, dragging: false, frame: 0,
      lastX: event.clientX, lastTime: event.timeStamp, velocity: 0 };
    surface.classList.add("nav-held");
  });

  surface.addEventListener("pointermove", (event) => {
    const gesture = gestureState;
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.startX;
    if (!gesture.dragging) {
      if (Math.abs(dx) < 8) return;
      if (Math.abs(dx) < Math.abs(event.clientY - gesture.startY)) return;
      gesture.dragging = true;
      surface.setPointerCapture(event.pointerId);
      surface.classList.add("nav-dragging");
    }
    const max = (buttons.length - 1) * gesture.width;
    const position = gesture.selected * gesture.width + dx;
    const previous = gesture.position;
    gesture.position = Math.max(0, Math.min(max, position));
    const elapsed = Math.max(8, event.timeStamp - gesture.lastTime);
    const velocity = (event.clientX - gesture.lastX) / elapsed;
    gesture.velocity = 0.6 * gesture.velocity + 0.4 * velocity;
    gesture.lastX = event.clientX;
    gesture.lastTime = event.timeStamp;
    const pull = Math.min(1, Math.abs(dx) / (gesture.width * 0.65));
    const stretch = Math.min(0.33, 0.12 + pull * 0.11 + Math.abs(gesture.velocity) * 0.07);
    const drift = Math.sign(gesture.velocity || dx) * (3 + 9 * stretch);
    const overhang = (position - gesture.position) * 0.12;
    gesture.drawAt = gesture.position + (previous !== gesture.position ? drift : 0)
      + Math.max(-7, Math.min(7, overhang));
    gesture.stretch = stretch;
    gesture.sheen = dx > 0 ? "70%" : "30%";
    if (gesture.frame) return;
    gesture.frame = requestAnimationFrame(() => {
      gesture.frame = 0;
      pill.style.setProperty("--pill-x", `${gesture.drawAt}px`);
      pill.style.setProperty("--pill-stretch", String(1 + gesture.stretch));
      pill.style.setProperty("--pill-lift", String(1.11 - gesture.stretch * 0.41));
      if (gesture.sheen !== gesture.paintedSheen) {
        gesture.paintedSheen = gesture.sheen;
        pill.style.setProperty("--pill-sheen", gesture.sheen);
      }
      const nearest = Math.round(gesture.position / gesture.width);
      if (nearest !== gesture.nearest) {
        buttons[gesture.nearest]?.classList.remove("nav-near");
        buttons[nearest].classList.add("nav-near");
        gesture.nearest = nearest;
      }
    });
  });

  function finishGesture(event, commit) {
    const gesture = gestureState;
    if (!gesture || event.pointerId !== gesture.id) return;
    gestureState = undefined;
    surface.classList.remove("nav-held", "nav-dragging");
    buttons[gesture.nearest]?.classList.remove("nav-near");
    if (pendingCalendarRender && surface.matches(".week")) {
      pendingCalendarRender = false;
      requestAnimationFrame(() => { if (tab === "schedule") renderCurrentScreen(); });
    }
    if (!gesture.dragging) return;
    if (gesture.frame) cancelAnimationFrame(gesture.frame);
    suppressClick = commit;
    if (commit) {
      const target = buttons[Math.round(gesture.position / gesture.width)];
      if (!target.classList.contains("active")) select(target);
      setTimeout(() => { suppressClick = false; }, 250);
    }
    requestAnimationFrame(() => {
      if (gestureState?.dragging) return;
      for (const property of ["--pill-x", "--pill-stretch", "--pill-lift", "--pill-sheen"])
        pill.style.removeProperty(property);
    });
  }

  surface.addEventListener("pointerup", (event) => finishGesture(event, true));
  surface.addEventListener("pointercancel", (event) => finishGesture(event, false));
  surface.addEventListener("lostpointercapture", (event) => {
    if (event.target === surface) finishGesture(event, false);
  });
  surface.addEventListener("pointerleave", (event) => {
    if (!gestureState?.dragging) finishGesture(event, false);
  });
  surface.addEventListener("click", (event) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

installPillDrag(navGlass, navButtons, (button) => navigate(button.dataset.tab));

document.addEventListener("click", (e) => {
  let b = e.target.closest("button");
  if (!b) return;
  let d = b.dataset;
  if (d.tab) {
    if (d.tab === "schedule" && tab !== "schedule" && !viewedSchedule) date = today();
    navigate(d.tab);
    return;
  }
  if (b.id === "flame") {
    showFlameMessage();
    return;
  }
  if (b.id === "settingsBtn") {
    navigate(tab === "settings" ? last : "settings");
    return;
  }
  if (d.date) {
    selectScheduleDay(d.date);
    return;
  }
  if (d.group) {
    viewedSchedule = undefined;
    const next = { ...store, group: d.group };
    if (save(next)) {
      store = next;
      navigate("home");
    }
    return;
  }
  if (d.collegeGroup !== undefined) {
    const item = knownCollegeGroups[Number(d.collegeGroup)];
    if (item) {
      const current = store.groups.find(({ name }) => subjectKey(name) === subjectKey(item.name));
      const selected = current || { id: "g" + cryptoId(), name: item.name };
      const next = { ...store, group: selected.id, groups: current ? store.groups : [...store.groups, selected] };
      if (save(next)) {
        store = next;
        viewedSchedule = undefined;
        navigate("home");
      }
    }
    return;
  }
  if (d.localSchedule !== undefined && (searchKind === "teacher" || searchKind === "room")) {
    const item = [...localScheduleIndex()[searchKind].values()][Number(d.localSchedule)];
    if (item) openScheduleView(item.name, item.days, "Локальное расписание");
    return;
  }
  if (d.kind && Object.hasOwn(scheduleKinds, d.kind)) {
    openingSchedule?.abort();
    openingSchedule = undefined;
    searchKind = d.kind;
    searchQuery = "";
    renderScheduleSearch();
    $(`[data-kind="${searchKind}"]`).focus();
    return;
  }
  if (d.scheduleId) {
    const item = scheduleCatalogs.get(searchKind)?.items?.find((row) =>
      String(row.id) === d.scheduleId && row.source === d.scheduleSource);
    if (item) openFoundSchedule(item);
    return;
  }
  if (d.period) {
    selectProfilePeriod(d.period);
    return;
  }
  if (d.subjectFilter && Object.hasOwn(subjectFilters, d.subjectFilter)) {
    profileFilter = profileFilter === d.subjectFilter ? "all" : d.subjectFilter;
    drawSubjectCards(profileGrades(profilePeriod()).report.subjects);
    return;
  }
  if (d.toggle) {
    const next = { ...store, [d.toggle]: !store[d.toggle] };
    if (save(next)) {
      store = next;
      render();
      document.querySelector(`[data-toggle="${d.toggle}"]`).focus();
    }
    return;
  }
  switch (d.action) {
    case "subjectGrades":
      subjectGradesDialog(d.subject);
      break;
    case "studyChat":
      studyChatDialog();
      break;
    case "groups":
      searchKind = "group";
      searchQuery = "";
      navigate("search");
      break;
    case "search":
      navigate("search");
      break;
    case "schedule":
    case "ownSchedule":
      viewedSchedule = undefined;
      if (d.action === "ownSchedule") date = today();
      navigate("schedule");
      break;
    case "retryCatalog":
      loadScheduleCatalog(searchKind);
      break;
    case "prev":
      date = add(mondayFor(date), -7);
      render();
      break;
    case "next":
      date = add(mondayFor(date), 7);
      render();
      break;
    case "today":
      date = today();
      render();
      break;
    case "addGroup":
      addGroup();
      break;
    case "importData":
      importDialog();
      break;
    case "importGrades":
      importGradesDialog();
      break;
    case "sync":
      syncDialog();
      break;
    case "openMmis":
      openMmis();
      break;
    case "mmisAccount":
      if (hasMmisAccount) mmisAccountDialog();
      break;
    case "admin":
      showAdminPanel();
      break;
    case "rules":
      rulesDialog();
      break;
    case "weekText":
      weekTextDialog();
      break;
    case "notifications":
      toggleNotifications(notificationBridge()?.notificationState() !== "on");
      break;
    case "webEntry":
      if (currentMmisSession?.connected) modal.close();
      else showHostedEntry();
      break;
    case "webRetry":
      modal.close();
      startHostedDiary();
      break;
    case "mmisDirectLogin":
      if (directMmis) globalThis.DiaryAndroid.signInMmis();
      break;
    case "installWeb":
      installWebApp();
      break;
    case "importedGrades":
      importedGradesDialog();
      break;
    case "backup":
      backupDialog();
      break;
    case "close":
      modal.close();
      break;
  }
});
const diaryIntro = $("#diary-intro");
let introTimer;
let introExitTimer;
let entryPending = false;

function finishDiaryIntro() {
  diaryIntro.hidden = true;
  if (entryPending) {
    entryPending = false;
    showNativeEntry();
  }
}

function dismissDiaryIntro() {
  if (!diaryIntro || diaryIntro.hidden) return false;
  clearTimeout(introTimer);
  if (!diaryIntro.classList.contains("intro-exiting")) {
    diaryIntro.classList.add("intro-exiting");
    introExitTimer = setTimeout(finishDiaryIntro, 340);
  }
  return true;
}

function startDiaryIntro() {
  if (!diaryIntro) return;
  try {
    if (localStorage.getItem(INTRO_KEY)) return;
    localStorage.setItem(INTRO_KEY, "shown");
  } catch {
    // The animation can still play when persistent storage is unavailable.
  }
  if (!store.motion || matchMedia("(prefers-reduced-motion: reduce)").matches ||
      new URLSearchParams(location.search).has("mmis")) return;
  diaryIntro.hidden = false;
  introTimer = setTimeout(dismissDiaryIntro, 1230);
  diaryIntro.addEventListener("click", dismissDiaryIntro, { once: true });
  document.addEventListener("keydown", (event) => {
    if (!diaryIntro.hidden && (event.key === "Escape" || event.key === "Tab")) {
      dismissDiaryIntro();
      clearTimeout(introExitTimer);
      finishDiaryIntro();
    }
  });
}

const entryDialogOpen = () => Boolean(modal.open && modal.querySelector(".entry-intro"));
modal.addEventListener("cancel", (event) => {
  if (entryDialogOpen()) event.preventDefault();
});

globalThis.diaryBack = () => {
  if (dismissDiaryIntro()) return true;
  if (entryDialogOpen()) return false;
  if (modal.open) modal.close();
  else if (tab === "settings") navigate(last);
  else if (tab !== "home") navigate("home");
  else return false;
  return true;
};
if (globalThis.DiaryAndroid) {
  globalThis.diaryOpenProfile = () => {
    if (modal.open && !entryDialogOpen()) modal.close();
    navigate("profile");
  };
  globalThis.diaryNotificationsChanged = (state) => {
    const asked = notificationToggleAsked;
    notificationToggleAsked = false;
    if (asked) notify(state === "on" ? "Уведомления включены" : state === "off" ? "Уведомления выключены" : "Уведомления не разрешены");
    if (tab !== "settings") return;
    renderSettings();
    if (asked) document.querySelector('[data-action="notifications"]')?.focus();
  };
  globalThis.diaryMmisSignedIn = async () => {
    currentMmisSession = undefined;
    try {
      const session = await mmisSession();
      if (!session.connected || session.expired) throw new Error();
      if (modal.open) modal.close();
      navigate("home");
    } catch {
      notify("Не удалось открыть сеанс ММИС");
    }
  };
  if (directMmis) globalThis.diaryMmisResume = () =>
    mmisSession().then(refreshMmisData).catch(() => {});
}
render();
// A visit is reported once the MMIS session is known, or after a short wait without one.
setTimeout(() => currentMmisSession || reportVisit(), 4000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !hostedMmis) visitWithSession(currentMmisSession);
});
if (!hostedMmis) startDiaryIntro();
if (hostedMmis) {
  startHostedDiary();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) startHostedDiary();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentMmisSession?.connected) startHostedDiary();
  });
} else if (hasMmisAccount) {
  const entry = new URLSearchParams(location.search).get("mmis");
  if (entry === "account") {
    history.replaceState(null, "", location.pathname);
    navigate("settings");
    mmisAccountDialog();
  } else {
    if (directMmis) {
      const chooseEntry = () => {
        if (modal.open) return;
        if (!diaryIntro.hidden) entryPending = true;
        else showNativeEntry();
      };
      mmisSession().then((session) => {
        if (!session.connected) chooseEntry();
      }).catch(chooseEntry);
    } else mmisSession().catch(() => {});
    if (entry === "cancelled") {
      history.replaceState(null, "", location.pathname);
      notify("Вход в MMIS отменён");
    }
  }
}
if (
  !globalThis.DiaryAndroid &&
  "serviceWorker" in navigator &&
  window.isSecureContext
)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
