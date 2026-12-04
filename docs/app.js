import { getSyncUrl, fetchCsv, readCsvResponse } from "./sync.js";
import { normalizeGrades } from "./grades.js";
import { collegeGroups } from "./college-groups.js";
const MMIS_ANDROID =
  "https://play.google.com/store/apps/details?id=mmis.mobile";
const MMIS_RUSTORE = "https://www.rustore.ru/catalog/app/mmis.mobile";
const MMIS_IOS = "https://apps.apple.com/ru/app/id1469067207";
const MMIS_WEB_LOGIN = "https://diary-mmis.onrender.com/";
const VERSION = "1.1.16";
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
const browserGuestKey = "diary.web.guest";
const browserAccountKey = "diary.web.signed-in";
const localKey = "diary.v1";
const guestKey = "diary.guest.v1";
const guestGroupKey = "diary.guest.group";
let storageKey = localKey;
let guestMode = false;
let guestGroup;
let guestDates;
let guestDatesRequest;
let currentMmisSession;
let pendingMmisGrades;
let pendingMmisSchedule;
let pendingMmisJournal;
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
  group = () =>
    store.groups.find((g) => g.id === store.group) || store.groups[0],
  key = () => group().id + "@" + daykey(date);
let storageError = false;
function readGuestGroup() {
  try {
    const saved = JSON.parse(localStorage.getItem(guestGroupKey));
    if (Number.isSafeInteger(saved?.id) && saved.id > 0 && typeof saved.name === "string" &&
        Array.isArray(saved.dates) && saved.dates.length <= 730)
      return { id: saved.id, name: saved.name.slice(0, 40), dates: saved.dates.filter(isDayKey) };
  } catch {
    // Guest mode can be used without storage.
  }
  return null;
}

function isDayKey(day) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    daykey(new Date(day + "T12:00:00")) === day;
}

function guestPublicGroup() {
  return guestMode && guestGroup && store.group === "public-" + guestGroup.id;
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
guestGroup = readGuestGroup();
guestDates = new Set(guestGroup?.dates);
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
    const list = viewedSchedule.days[daykey(d)];
    return list || (viewedSchedule.source === "Расписание ММИС" ? [] : null);
  }
  const k = group().id + "@" + daykey(d);
  if (Object.hasOwn(store.days, k)) return store.days[k];
  if (group().id === mmisGroupId && store.mmisSchedule) {
    const { days, from, to } = store.mmisSchedule;
    const day = daykey(d);
    if (day >= from && day <= to) return days[day] || [];
  }
  return null;
}
function lessons() {
  return dayLessons(date) || [];
}
function visibleLessons(list) {
  const entries = list.map((lesson, index) => ({ lesson, index }));
  if (list.some((l, i) => (l.number || i + 1) === 4)) return entries;
  const before = list.some((l, i) => !l.free && (l.number || i + 1) < 4);
  const after = list.findIndex((l, i) => !l.free && (l.number || i + 1) > 4);
  if (before && after !== -1) {
    const gap = list.findIndex((l, i) => (l.number || i + 1) > 4);
    entries.splice(gap, 0, { lesson: { name: "Окно", free: true, number: 4 } });
  }
  return entries;
}
function dayState(d) {
  const list = dayLessons(d);
  if (list === null) {
    const listed = guestPublicGroup() && guestDates.has(daykey(d));
    return { cls: listed ? "listed" : "", label: listed ? "учебная дата ММИС" : "расписание неизвестно", count: null };
  }
  const n = list.filter((l) => !l.free).length;
  return {
    cls: n === 0 ? "off" : n <= 2 ? "short" : n === 4 ? "four" : "",
    count: n,
    label:
      n === 0
        ? "нет пар"
        : n === 1
          ? "1 пара"
          : n <= 4
            ? n + " пары"
            : n + " пар",
  };
}
function update(list) {
  const next = { ...store, days: { ...store.days } };
  next.days[key()] = list
    .map((l, i) => ({ ...l, number: l.number || i + 1 }))
    .sort((a, b) => a.number - b.number);
  if (!save(next)) return false;
  store = next;
  render();
  return true;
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
    if ((tab === "home" && (journalChanged || scheduleChanged || gradesChanged)) ||
        (tab === "schedule" && !viewedSchedule && (scheduleChanged || journalChanged)) ||
        (tab === "profile" && (journalChanged || (gradesChanged && !store.mmisJournal))) ||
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
  const journal = !guestMode && isMmisGroup ? journalForDay(daykey(date), ls) : new Map();
  const heading =
    daykey(date) === daykey(today())
      ? "Сегодня"
      : cap(fmt(date, { weekday: "long" }));
  let html = `<section class="week-panel glass" aria-label="${isHome ? "Сводка на сегодня" : "Календарь"}">
    <div class="bar ${isHome ? "" : "calendar-toolbar"}">
    <button class="groupbtn" data-action="search">${icon("search")}<span>${esc(browsing ? browsing.name : group().name)}</span>${icon("down")}</button>
    ${isHome ? '<button class="secondary compact" data-action="schedule">Вся неделя</button>'
      : '<button class="calendar-today" data-action="today">Сегодня</button>'}</div>`;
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
    html +=
      '</div><div class="weeklegend"><span><i></i>Нет пар</span><span><i></i>1–2 пары</span><span><i></i>4 пары</span></div>';
  }
  html += `</section>${browsing ? '<button class="secondary compact back-to-own" data-action="ownSchedule">Моё расписание</button>' : ""}<div class="schedule-content">`;
  const contentStart = html.length;
  html += `<section class="agenda" aria-labelledby="day-heading"><div class="bar agenda-head"><h2 id="day-heading">${esc(heading)}</h2>${!guestMode && !browsing && !isHome && ls.some((l) => !l.free) ? '<span class="muted">Оценки</span>' : ""}</div>`;
  if (!ls.some((l) => !l.free))
    html +=
      dayLessons(date) === null
        ? browsing
          ? `<div class="empty">${icon("calendar")}<p>В копии нет расписания на эту дату</p></div>`
          : guestPublicGroup()
          ? `<div class="empty">${icon("calendar")}<p>${guestDates.has(daykey(date)) ? "Учебная дата ММИС" : "Пары не загружены"}</p><p class="note">Для просмотра пар войди в ММИС или импортируй расписание.</p><div class="actions"><button class="primary" data-action="mmisDirectLogin">Войти в ММИС</button><button class="secondary" data-action="importData">Импорт CSV</button></div></div>`
          : `<div class="empty">${icon("calendar")}<p>Расписание не добавлено</p>${browserApp && isHome
            ? `<div class="actions empty-actions"><button class="primary" data-action="search">Выбрать группу</button><button class="secondary" data-action="importData">Импорт CSV</button>
                ${hasMmisAccount ? (!currentMmisSession?.connected ? '<button class="secondary" data-action="mmisAccount">Войти в ММИС</button>' : "") : webLoginLink()}</div>`
            : '<p class="note">Можно внести пары вручную или отметить день свободным.</p><button class="secondary" data-action="markFree">Нет пар</button>'}</div>`
        : `<div class="empty">${icon("coffee")}<p>Нет пар</p></div>`;
  const entries = browsing ? ls.map((lesson) => ({ lesson })) : visibleLessons(ls);
  entries.forEach(({ lesson: l, index }, i) => {
    if (l.free && !store.windows) return;
    const journalMarks = journal.get(l.number) || [];
    const supplied = journalMarks.map((mark) => mark.label).join(" · ");
    const grade = l.grade && l.grade !== "—" ? l.grade : supplied || "—";
    const editable = index !== undefined && !browsing;
    const tag = editable ? "button" : "div";
    const time = l.start && l.end ? `<span>${esc(l.start)}–${esc(l.end)}${l.replacement ? " · Замена" : ""}</span>` : "";
    const teacher = l.teacher ? `<span class="teacher">${esc(l.teacher)}</span>` : "";
    const room = l.room ? `<span class="room">${icon("door")}${isHome ? "" : "Кабинет "}${esc(l.room)}</span>` : "";
    const details = isHome
      ? `${time || room ? `<span class="lesson-meta">${time}${room}</span>` : ""}${teacher}`
      : `${time ? `<span class="teacher">${time}</span>` : ""}${teacher}${room}${browsing && l.group ? `<span class="teacher">${esc(l.group)}</span>` : ""}`;
    html += `<${tag} class="lesson ${l.free ? "free" : ""}" ${editable ? `data-lesson="${index}"` : ""}><span class="num" aria-label="Пара ${l.number || i + 1}">${String(l.number || i + 1).padStart(2, "0")}</span><span class="subject"><strong>${esc(l.name)}</strong>${l.free ? "" : details}</span>${l.free ? icon("coffee") : browsing || guestMode ? "" : `<span class="grade ${grade.length > 1 ? "grade-mm" : ""} ${grade === "2" ? "red" : grade === "—" ? "blue" : ""}" aria-label="${esc(grade === "—" ? "Оценка отсутствует" : "Оценка " + grade)}">${esc(grade)}</span>`}</${tag}>`;
  });
  const source = browsing ? "" : store.syncedDays[key()]
        ? "Источник · MMIS"
        : store.imports[key()]
          ? "Источник · CSV"
          : "";
  html += `${isMmisGroup || browsing ? "" : `<button class="secondary add-lesson" data-action="addLesson">${icon("plus")} Добавить пару</button>`}${source && (!isHome || !isMmisGroup) ? `<p class="note">${source}</p>` : ""}${storageError ? '<p class="note">Сохранение на устройстве недоступно.</p>' : ""}</section>`;
  if (!guestMode && tab === "home" && (currentMmisSession?.grades || store.mmisGrades))
    html += `<button class="setting setting-action" data-action="mmisGrades">${icon("book")}<span>${directMmis ? "Зачётная книжка" : "Оценки ММИС"}</span>${icon("right")}</button>`;
  if (!guestMode && tab === "home" && (canReadJournal() || store.mmisJournal))
    html += `<button class="setting setting-action" data-action="mmisJournal">${icon("book")}<span>Журнал занятий</span>${icon("right")}</button>`;
  if (!guestMode && tab === "home" && store.importedGrades)
    html += `<button class="setting setting-action" data-action="importedGrades">${icon("book")}<span>Импортированные оценки</span>${icon("right")}</button>`;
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
}

function selectScheduleDay(day) {
  date = new Date(day + "T12:00:00");
  renderSchedule(true);
}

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
  main.innerHTML = `
    <div class="schedule-kinds glass" aria-label="Вид расписания" role="group">${kinds}</div>
    <input class="input" id="schedule-search" type="search" placeholder="Введи название или имя" aria-label="Поиск в списке" value="${esc(searchQuery)}">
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
  if (directMmis && !scheduleCatalogs.has(searchKind)) loadScheduleCatalog(searchKind);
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
  if (!directMmis) {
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
  const ownName = own.find((g) => g.id === mmisGroupId || g.id === "public-" + guestGroup?.id)?.name;
  const ownKey = ownName ? subjectKey(ownName) : null;
  const results = entry.items.filter((item) => matches(item.searchKey) && item.searchKey !== ownKey);
  if (!results.length && !own.length) status.textContent = "Ничего не найдено.";
  if (results.length) {
    list.insertAdjacentHTML("beforeend", '<h2 class="section">ММИС</h2>' +
      results.map((item) => row(item.name, `data-schedule-id="${item.id}" data-schedule-source="${item.source}"`)).join(""));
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

function openScheduleView(name, days, source) {
  const dates = Object.keys(days).sort();
  const currentDay = daykey(today());
  const first = dates.find((day) => day >= currentDay) || dates.at(-1);
  viewedSchedule = { name, days, source, date: new Date(first + "T12:00:00") };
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
      .map((item) => ({ ...item, searchKey: subjectKey(item.name) }));
    valid.sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    scheduleCatalogs.set(kind, { items: valid });
  } catch {
    scheduleCatalogs.set(kind, { error: true });
  }
  if (tab === "search" && searchKind === kind) renderScheduleResults();
}

async function openFoundSchedule(item) {
  if (guestMode && item.source === "group" && item.id > 0) {
    await selectGuestGroup(item);
    return;
  }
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
    const { lessons } = await response.json();
    if (openingSchedule !== controller || storageKey !== accountKey) return;
    const snapshot = scheduleSnapshot(item.name, lessons, new Date().toISOString(), true);
    if (!snapshot) {
      status.textContent = "Для этого расписания ММИС ещё не опубликовал пары.";
      return;
    }
    openScheduleView(item.name, snapshot.days, "Расписание ММИС");
  } catch {
    if (openingSchedule === controller)
      status.textContent = "Не удалось открыть расписание ММИС. Попробуй ещё раз.";
  } finally {
    clearTimeout(timer);
    if (openingSchedule === controller) openingSchedule = undefined;
  }
}

function attendanceStats(journal) {
  if (!journal?.attendanceDays) return null;
  if (attendanceCache.has(journal)) return attendanceCache.get(journal);
  const days = Object.entries(journal.attendanceDays).sort(([a], [b]) => a.localeCompare(b));
  let total = 0, missed = 0, duties = 0, streak = 0;
  let paused = false;
  for (const [, day] of days) {
    total += day.total;
    missed += day.duty + day.ok + day.so;
    if (day.duty) duties++;
    if (day.so) {
      streak = 0;
      paused = false;
    } else if (day.duty) {
      paused = true;
    } else if (day.ok < day.total) {
      streak++;
      paused = false;
    }
  }
  const stats = total ? { total, missed, duties, streak, paused } : null;
  attendanceCache.set(journal, stats);
  return stats;
}

const numberText = (value, digits = 1) =>
  value.toLocaleString("ru-RU", { maximumFractionDigits: digits });

function renderProfile() {
  if (guestMode) {
    main.innerHTML = '<div class="empty"><p>Оценки, пропуски и огонёк доступны после входа.</p><button class="primary" data-action="mmisDirectLogin">Войти в ММИС</button></div>';
    return;
  }
  const journal = store.mmisJournal;
  const stats = attendanceStats(journal);
  const journalAvailable = canReadJournal();
  const imported = !currentMmisSession?.connected && !journal && store.importedGrades;
  const gradebook = !journal && !journalAvailable && (store.mmisGrades || imported);
  const marks = journal?.marks.filter((mark) => !mark.attendance) ??
    gradebook?.subjects?.flatMap(({ subject, marks }) => marks.map((mark) => ({ ...mark, subject })))
      .sort((a, b) => (b.date || "").localeCompare(a.date || "")) ?? [];
  const numeric = marks.flatMap((mark) => mark.value == null ? [] : [mark.value]);
  const average = numeric.length ? numberText(numeric.reduce((total, value) => total + value, 0) / numeric.length, 2) : "—";
  const metric = (name, value, note = "") => `<div class="profile-metric glass"><dt>${name}</dt><dd>${value}${note ? `<small class="muted metric-note">${note}</small>` : ""}</dd></div>`;
  const source = journal && !journal.complete
    ? `Загружена часть журналов${journal.total ? ` · ${journal.loaded} из ${journal.total}` : ""}.`
    : gradebook ? (gradebook === imported ? "Оценки из импорта." : "Оценки из зачётной книжки.") : "";
  main.innerHTML = `
    <dl class="profile-metrics">
      ${metric("Средний балл", average)}
      ${metric("Пропуски", stats ? numberText(100 * stats.missed / stats.total) + "%" : "—",
        stats ? `${stats.missed} из ${stats.total} ч · Д, ОК, СО` : "")}
      ${metric("Наряды", stats ? stats.duties : "—", "Дни с отметкой Д")}
    </dl>
    ${source ? `<p class="note">${source}</p>` : ""}
    <section class="profile-grades" aria-labelledby="profile-grades-title">
      <div class="bar"><h2 id="profile-grades-title">Текущие оценки</h2>
      ${journal ? '<button class="secondary compact" data-action="mmisJournal">Весь журнал</button>' :
        gradebook ? `<button class="secondary compact" data-action="${gradebook === imported ? "importedGrades" : "mmisGrades"}">Все оценки</button>` : ""}</div>
      ${marks.length ? '<div class="profile-grade-list">' + marks.slice(0, 10).map((mark) => `<div class="profile-grade glass"><span>
        <strong>${esc(mark.subject)}</strong>
        ${mark.date ? `<small class="muted">${esc(fmt(new Date(mark.date + "T12:00:00"), { day: "numeric", month: "short" }))}</small>` : ""}</span>
        <span class="grade ${mark.value === 2 ? "red" : ""}">${esc(mark.label || mark.value)}</span></div>`).join("") + "</div>" :
        `<p class="note">${journal ? "В журнале пока нет оценок." : journalAvailable ?
          "Оценки и посещаемость появятся после загрузки журнала." : hostedMmis && currentMmisSession?.connected ?
          "Загружаю оценки ММИС…" : hasMmisAccount ? "Подключи ММИС, чтобы загрузить журнал." :
          "Добавь оценки из файла или восстанови копию Diary."}</p>
        ${journalAvailable ? '<button class="secondary" data-action="mmisJournal">Журнал занятий</button>' :
          hasMmisAccount ? '<button class="secondary" data-action="mmisAccount">Аккаунт ММИС</button>' :
          `<div class="actions">${browserApp ? webLoginLink() : ""}<button class="secondary" data-action="importGrades">Импорт оценок</button><button class="secondary" data-action="backup">Резервная копия</button></div>`}`}
    </section>`;
}

function renderFlame() {
  const button = $("#flame");
  button.hidden = guestMode;
  if (guestMode) return;
  const stats = attendanceStats(store.mmisJournal);
  const days = stats?.streak ?? 0;
  const tier = stats?.paused ? "paused" : !days ? "idle" : days <= 7 ? "warm" :
    days <= 14 ? "rose" : days <= 29 ? "violet" : "aurora";
  const description = !stats ? "Огонёк · пока нет данных" : `Огонёк · ${days} дн. без СО${stats.paused ? " · пауза" : ""}`;
  if (button.dataset.tier !== tier) button.dataset.tier = tier;
  if (button.getAttribute("aria-label") !== description) {
    button.querySelector("span").textContent = stats ? days : "–";
    button.setAttribute("aria-label", description);
  }
}

function showFlameMessage() {
  const button = $("#flame");
  const message = $("#flame-message");
  const stats = attendanceStats(store.mmisJournal);
  message.textContent = !stats ? "Огонёк появится после загрузки журнала." :
    stats.paused ? "Твой огонёк потух, но не погас" : `${stats.streak} дн. без СО`;
  if (stats?.paused && store.motion && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const flame = button.querySelector("svg");
    for (const animation of flame.getAnimations()) animation.cancel();
    flame.animate([
      { transform: "translateY(0) scale(1)", filter: "brightness(1)" },
      { transform: "translateY(-5px) scale(.8, 1.28) rotate(-8deg)", filter: "brightness(1.7) drop-shadow(0 0 7px #ffb25a)" },
      { transform: "translateY(1px) scale(1.16, .86) rotate(5deg)", filter: "brightness(1.25)" },
      { transform: "translateY(0) scale(1)", filter: "brightness(1)" },
    ], { duration: 760, easing: "ease-out" });
  }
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
    <h2 class="section">Данные MMIS</h2>
    ${hasMmisAccount ? action("users", "Аккаунт MMIS", "mmisAccount") :
      browserApp ? link(MMIS_WEB_LOGIN, "Аккаунт ММИС") : ""}
    ${androidBrowser ? `<a class="setting setting-action" href="${apkDownload}">${icon("down")}<span>Скачать APK для Android</span>${icon("external")}</a>` :
      browserApp && !standalone() ? action("plus", "Добавить на экран домой", "installWeb") : ""}
    ${action("book", "Открыть приложение ММИС", "openMmis")}
    ${action("sync", "Синхронизация по HTTPS", "sync", store.syncUrl ? "" : "Источник не настроен")}
    ${action("calendar", "Импорт CSV", "importData")}
    ${guestMode ? "" : action("book", "Импорт оценок", "importGrades")}
    ${store.lastSync ? `<p class="note">Последняя синхронизация · ${esc(new Date(store.lastSync).toLocaleString("ru-RU"))}</p>` : ""}
    <h2 class="section">Интернет-источники</h2>
    ${link("https://mmis.ru/programs/mmis", "ММИС Университет")}
    <h2 class="section">Данные на устройстве</h2>
    ${action("calendar", "Резервная копия", "backup")}
    ${typeof globalThis.DiaryAndroid?.checkForUpdates === "function" ?
      action("sync", "Проверить обновления", "checkForUpdates") : ""}
    <div class="setting">${icon("info")}<span>Diary</span><small class="muted">${VERSION}</small></div>`;
}

function openMmis() {
  if (globalThis.DiaryAndroid?.openMmis?.()) return;
  const target = globalThis.DiaryAndroid ? "" : 'target="_blank"';
  showModal(`<h2>ММИС — Расписание</h2>
    <p class="note">Открой официальное приложение ММИС на телефоне. Выбери своё учебное заведение и войди, чтобы увидеть личные оценки.</p>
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
  guestMode = directMmis && !session.connected && Boolean(guestGroup);
  const nextKey = session.connected
    ? "diary.mmis.v1." + session.scope
    : guestMode ? guestKey : localKey;
  const gradesChanged = session.grades !== currentMmisSession?.grades;
  const accountChanged = nextKey !== storageKey;
  if (accountChanged || (gradesChanged && !session.grades)) {
    pendingMmisGrades?.controller.abort();
    pendingMmisGrades = undefined;
    pendingMmisSchedule?.controller.abort();
    pendingMmisSchedule = undefined;
    pendingMmisJournal?.controller.abort();
    pendingMmisJournal = undefined;
  }
  currentMmisSession = session;
  if (accountChanged) {
    automaticRefreshAt.clear();
    openingSchedule?.abort();
    openingSchedule = undefined;
    viewedSchedule = undefined;
    storageKey = nextKey;
    store = readStore();
    if (guestMode && !store.groups.some((g) => g.id === "public-" + guestGroup.id))
      saveGuestSelection();
  }
  if (gradesChanged || accountChanged) render();
  if (gradesChanged || accountChanged) refreshMmisData(session);
  if (guestMode && accountChanged) loadGuestDates(guestGroup);
  return session;
}

function showEntryChoice() {
  showModal(`<div class="entry-intro">${icon("book")}<h2>Вход в Diary</h2>
    <p class="note">Войди через ММИС, чтобы увидеть свои оценки, пропуски и огонёк.</p></div>
    <div class="entry-actions"><button class="primary" data-action="mmisDirectLogin">Войти в ММИС</button>
    <button class="secondary" data-action="guestPicker">Продолжить без аккаунта</button></div>`);
}

function startHostedDiary() {
  const entry = new URLSearchParams(location.search).get("mmis");
  if (entry) history.replaceState(null, "", location.pathname);
  let guest = false;
  let remembered = false;
  try {
    guest = localStorage.getItem(browserGuestKey) === "yes";
    remembered = localStorage.getItem(browserAccountKey) === "yes";
  } catch {}
  const needsEntry = !guest || entry === "account";
  const offered = !remembered && needsEntry && !modal.open;
  if (offered) showHostedEntry();
  mmisSession().then((session) => {
    if (session.connected) {
      try {
        localStorage.setItem(browserAccountKey, "yes");
        localStorage.removeItem(browserGuestKey);
      } catch {}
      if (modal.open && modal.querySelector(".hosted-entry")) modal.close();
      return;
    }
    try { localStorage.removeItem(browserAccountKey); } catch {}
    if (!offered && needsEntry && !modal.open) showHostedEntry(session.providers);
  }).catch(() => {
    if (!offered && needsEntry && !modal.open) showHostedEntry(null);
  });
}

function showHostedEntry(providers) {
  const provider = providers === undefined || (Array.isArray(providers) && providers.some((item) => item.id === "eatk"));
  const signIn = provider
    ? '<a class="primary web-login" href="/auth/mmis/start?provider=eatk">Войти в ММИС</a>'
    : '<button class="primary" data-action="webRetry">Проверить подключение</button>';
  const message = provider ? "Войди через ММИС ЕАТК, чтобы открыть личные оценки и расписание." :
    "Не удалось открыть вход в ММИС. Попробуй ещё раз.";
  showModal(`<div class="entry-intro hosted-entry">${icon("book")}<h2>Вход в Diary</h2>
    <p class="note">${message}</p></div><div class="entry-actions">${signIn}
    <button class="secondary" data-action="webGuest">Продолжить без аккаунта</button>
    ${androidBrowser ? `<a class="secondary install-link" href="${apkDownload}">Скачать APK для Android</a>` :
      !standalone() ? '<button class="secondary" data-action="installWeb">Добавить на экран домой</button>' : ""}</div>`);
}

async function showGuestPicker() {
  showModal(`<h2>Выбери группу</h2><p class="note">В гостевом режиме доступны учебные даты группы.</p>
    <input class="input" type="search" id="guest-query" aria-label="Поиск группы" placeholder="Название группы">
    <p id="guest-status" class="note" role="status"></p><div id="guest-groups"></div>
    <div class="actions"><button class="secondary" data-action="guestBack">Назад</button></div>`);
  const input = $("#guest-query");
  const list = $("#guest-groups");
  const status = $("#guest-status");
  status.textContent = "Загружаю группы…";
  if (!scheduleCatalogs.get("group")?.items) await loadScheduleCatalog("group");
  if (!input.isConnected || !modal.open) return;
  const groups = scheduleCatalogs.get("group")?.items;
  if (!groups) {
    status.textContent = "ММИС не загрузил список групп.";
    list.innerHTML = '<button class="secondary" data-action="guestPicker">Повторить</button>';
    return;
  }
  const display = () => {
    const query = subjectKey(input.value);
    const matches = groups.filter((item) => item.id > 0 && item.searchKey.includes(query));
    status.textContent = matches.length ? "" : "Группы не найдены.";
    list.innerHTML = matches.map(({ id, name }) =>
      `<button class="group-row" data-guest-group="${id}">${icon("users")}<span>${esc(name)}</span>${icon("right")}</button>`).join("");
  };
  input.oninput = display;
  display();
}

function saveGuestSelection() {
  const id = "public-" + guestGroup.id;
  const next = { ...store, group: id, groups: [
    ...store.groups.filter((item) => item.id !== id), { id, name: guestGroup.name },
  ] };
  if (save(next)) store = next;
}

function rememberGuestGroup() {
  try { localStorage.setItem(guestGroupKey, JSON.stringify(guestGroup)); } catch {}
}

async function selectGuestGroup(item) {
  if (currentMmisSession?.connected) {
    const response = await fetch("/auth/mmis/logout", { method: "POST",
      signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!response?.ok) {
      notify("Не удалось выйти из ММИС");
      return;
    }
  }
  const old = guestGroup;
  guestGroup = { id: item.id, name: item.name.slice(0, 40), dates: old?.id === item.id ? old.dates : [] };
  guestDates = new Set(guestGroup.dates);
  rememberGuestGroup();
  activateMmisSession({ connected: false });
  if (store.group !== "public-" + item.id) saveGuestSelection();
  if (modal.open) modal.close();
  navigate("home");
  loadGuestDates(guestGroup);
}

function loadGuestDates(selection) {
  if (guestDatesRequest?.selection === selection) return guestDatesRequest.promise;
  const promise = (async () => {
    try {
      const response = await fetch("/api/mmis/public-dates/" + selection.id, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return;
      const { dates } = await response.json();
      if (!guestMode || guestGroup !== selection || !Array.isArray(dates) || dates.length > 730) return;
      selection.dates = dates.filter(isDayKey);
      guestDates = new Set(selection.dates);
      rememberGuestGroup();
      if (tab === "home" || tab === "schedule") renderCurrentScreen();
    } catch {} finally {
      if (guestDatesRequest?.selection === selection) guestDatesRequest = undefined;
    }
  })();
  guestDatesRequest = { selection, promise };
  return promise;
}

function refreshMmisData(session) {
  const now = Date.now();
  function refresh(section, snapshot, minutes, fetchLatest) {
    const savedAt = Date.parse(snapshot?.at) || 0;
    const lastAttempt = automaticRefreshAt.get(section) ?? -Infinity;
    if (now - savedAt < minutes * 60_000 || now - lastAttempt < 60_000) return;
    automaticRefreshAt.set(section, now);
    fetchLatest(session).catch(() => {});
  }
  if (!directMmis && !session.schedule) {
    if (session.grades) refreshMmisGrades(session).catch(() => {});
    return;
  }
  if (session.grades) refresh("grades", store.mmisGrades, 5, refreshMmisGrades);
  if (session.schedule) {
    refresh("schedule", store.mmisSchedule, 5, refreshMmisSchedule);
  }
  if (canReadJournal(session))
    refresh("journal", store.mmisJournal?.attendanceDays && store.mmisJournal,
      store.mmisJournal?.complete ? 15 : 5, refreshMmisJournal);
}

function subjectKey(value) {
  return value.toLowerCase().replaceAll("ё", "е")
    .replace(/^(лек(?:ция)?|пр(?:актика)?|лаб(?:ораторная)?|сем(?:инар)?)\.?\s+/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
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
    const subject = subjectKey(lesson.name);
    if (!bySubject.has(subject)) bySubject.set(subject, []);
    bySubject.get(subject).push(lesson);
  }
  for (const mark of marks) {
    const subject = subjectKey(mark.subject);
    let candidates = subject && bySubject.get(subject);
    if (!candidates) continue;
    if (candidates.length > 1 && mark.teacher) {
      const surname = subjectKey(mark.teacher).split(" ")[0];
      candidates = candidates.filter((lesson) => subjectKey(lesson.teacher || "").split(" ")[0] === surname);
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
  const marks = data.marks.map((row) => {
    const options = [["subject", 100], ["teacher", 100], ["kind", 80], ["label", 40]];
    const clean = {};
    for (const [field, limit] of options) {
      if (typeof row[field] !== "string" || row[field].length > limit)
        throw new Error("ММИС вернул неизвестную запись журнала.");
      clean[field] = row[field].trim();
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
        daykey(new Date(row.date + "T12:00:00")) !== row.date || !clean.subject || !clean.label)
      throw new Error("ММИС вернул неизвестную запись журнала.");
    const attendance = row.attendance === true || /^(Д|D|[ОO][КK]|[СC][ОO])$/iu.test(clean.label);
    const value = Number.isFinite(row.value) ? row.value : /^[2-5]$/.test(clean.label) ? +clean.label : null;
    return { ...clean, date: row.date, attendance, value: !attendance && value >= 2 && value <= 5 ? value : null };
  });
  marks.sort((a, b) => b.date.localeCompare(a.date));
  const loaded = Number.isInteger(data.loaded) && data.loaded >= 0 ? data.loaded : null;
  const total = Number.isInteger(data.total) && data.total >= loaded ? data.total : null;
  const snapshot = { at, complete: data.complete === true, loaded, total, marks };
  if (data.attendanceDays !== undefined) {
    if (!data.attendanceDays || typeof data.attendanceDays !== "object" || Array.isArray(data.attendanceDays))
      throw new Error("ММИС вернул неизвестные данные о посещаемости.");
    const entries = Object.entries(data.attendanceDays);
    if (entries.length > 370) throw new Error("ММИС вернул неизвестные данные о посещаемости.");
    snapshot.attendanceDays = {};
    for (const [date, counts] of entries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || daykey(new Date(date + "T12:00:00")) !== date || !counts)
        throw new Error("ММИС вернул неизвестный день посещаемости.");
      const { total, duty = 0, ok = 0, so = 0 } = counts;
      if (![total, duty, ok, so].every((count) => Number.isInteger(count) && count >= 0) ||
          total < 1 || total > 500 || duty + ok + so > total)
        throw new Error("ММИС вернул неизвестный итог посещаемости.");
      snapshot.attendanceDays[date] = { total, duty, ok, so };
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

async function fetchMmisJournal(session, signal) {
  const accountKey = "diary.mmis.v1." + session.scope;
  const response = await fetch("/api/mmis/journal", { cache: "no-store", signal });
  if (response.status === 401 && !signal.aborted && storageKey === accountKey) {
    await mmisSession();
    return null;
  }
  if (!response.ok) throw new Error("Не удалось получить журнал ММИС.");
  if (response.headers.get("X-Diary-Account") !== session.scope) return null;
  const latest = journalSnapshot(await response.json(), new Date().toISOString());
  if (signal.aborted || storageKey !== accountKey) return null;
  if (!latest.complete && store.mmisJournal?.complete && store.mmisJournal.attendanceDays)
    throw new Error("ММИС вернул только часть журналов. Показана предыдущая копия.");
  const next = { ...store, mmisJournal: latest };
  if (save(next)) {
    store = next;
    updateMmisScreen("journal");
  }
  return latest;
}

function mmisJournalDialog() {
  const session = currentMmisSession;
  showModal(`<h2>Журнал занятий</h2><p class="note" role="status" id="journal-status"></p>
    <div class="actions">
    <button class="secondary" data-action="close">Закрыть</button>
    ${session?.schedule ? '<button class="primary" id="journal-refresh">Обновить</button>' : ""}
    </div><div id="journal-list"></div>`);
  const status = $("#journal-status"), list = $("#journal-list"), refresh = $("#journal-refresh");
  function display(journal) {
    const progress = journal?.loaded !== null && journal?.total !== null && journal?.loaded < journal?.total
      ? ` (${journal.loaded} из ${journal.total})` : "";
    status.textContent = journal
      ? (journal.complete ? "Обновлено · " : "Загружена часть журналов" + progress + " · ") + new Date(journal.at).toLocaleString("ru-RU")
      : "Журнал занятий ещё не загружен.";
    list.replaceChildren();
    if (!journal?.marks.length) {
      if (journal) list.textContent = "За этот учебный год нет записей.";
      return;
    }
    const subjects = [...new Set(journal.marks.map((mark) => mark.subject))].sort((a, b) => a.localeCompare(b, "ru"));
    list.innerHTML = `<div class="formrow"><label for="journal-subject">Дисциплина</label>
      <select class="input" id="journal-subject"><option value="">Все дисциплины</option>
      ${subjects.map((subject) => `<option value="${esc(subject)}">${esc(subject)}</option>`).join("")}</select></div>
      <div id="journal-entries"></div>`;
    const select = $("#journal-subject");
    const renderMarks = () => {
      $("#journal-entries").innerHTML = journal.marks.filter((mark) => !select.value || mark.subject === select.value)
        .map((mark) => `<div class="lesson"><div class="subject"><strong>${esc(mark.subject)}</strong>
          <span class="teacher">${esc(fmt(new Date(mark.date + "T12:00:00"), { day: "numeric", month: "short", year: "numeric" }))}${mark.kind ? " · " + esc(mark.kind) : ""}</span>
          ${mark.teacher ? `<span class="teacher">${esc(mark.teacher)}</span>` : ""}</div>
          <span class="grade grade-mm ${mark.label === "2" ? "red" : mark.attendance ? "blue" : ""}">${esc(mark.label)}</span></div>`).join("");
    };
    select.onchange = renderMarks;
    renderMarks();
  }
  display(store.mmisJournal);
  if (!refresh) return;
  refresh.onclick = async () => {
    refresh.disabled = true;
    status.textContent = "Загружаю журналы ММИС…";
    try {
      const latest = await refreshMmisJournal(session);
      if (status.isConnected && modal.open) {
        if (latest) display(latest);
        else status.textContent = "Войди в ММИС, чтобы обновить журнал.";
      }
    } catch (error) {
      status.textContent = error.message || "Не удалось обновить журнал.";
    } finally {
      refresh.disabled = false;
    }
  };
  if (!store.mmisJournal || pendingMmisJournal) refresh.click();
}

function scheduleSnapshot(group, lessons, at, browsing = false) {
  const days = {};
  const validTime = (time) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time || "") ? time : "";
  const field = (text, max) => typeof text === "string" ? text.trim().slice(0, max) : "";
  const combine = (a, b, max) => !a || a === b ? b : b ? field(a + " / " + b, max) : a;
  if (!Array.isArray(lessons) || lessons.length > 3000 || (!browsing && !lessons.length))
    throw new Error("ММИС не вернул занятия.");
  if (!lessons.length) return null;
  for (const row of lessons) {
    const { date, number } = row;
    const parsedDate = new Date(date + "T12:00:00");
    const name = field(row.name, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || daykey(parsedDate) !== date ||
        !Number.isInteger(number) || number < 1 || number > 12 || !name)
      throw new Error("ММИС вернул расписание в неизвестном формате.");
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
        ...(browsing ? { group: field(row.group, 80) } : {}),
      });
    }
  }
  const dates = Object.keys(days).sort();
  for (const slots of Object.values(days)) slots.sort((a, b) => a.number - b.number);
  return { group: field(group, 40) || "Группа ММИС", from: dates[0], to: dates.at(-1), at, days };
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
  const { group, lessons } = await response.json();
  if (signal.aborted || storageKey !== accountKey) return false;

  const snapshot = scheduleSnapshot(group, lessons, new Date().toISOString());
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
  };
  const next = { ...store, mmisGrades: marks };
  const saved = save(next);
  if (saved) {
    const firstGrades = !store.mmisGrades;
    store = next;
    if (firstGrades || tab === "profile") updateMmisScreen("grades");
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
        ${store.mmisGrades ? '<button type="button" class="secondary" data-action="mmisGrades">Сохранённые оценки</button>' : ""}
        ${store.mmisJournal ? '<button type="button" class="secondary" data-action="mmisJournal">Журнал занятий</button>' : ""}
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
    if (session.grades || store.mmisGrades) {
      actions.insertAdjacentHTML(
        "beforebegin",
        `<button class="setting setting-action" data-action="mmisGrades">${icon("book")}<span>${directMmis ? "Зачётная книжка" : "Оценки ММИС"}</span>${icon("right")}</button>`,
      );
    }
    if (canReadJournal(session) || store.mmisJournal)
      actions.insertAdjacentHTML("beforebegin", `<button class="setting setting-action" data-action="mmisJournal">${icon("book")}<span>Журнал занятий</span>${icon("right")}</button>`);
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
      if (guestMode) modal.close();
      else showEntryChoice();
    } else if (status.isConnected && modal.open) mmisAccountDialog();
  } catch {
    status.textContent = "Не удалось завершить сеанс. Попробуй ещё раз.";
  } finally {
    button.disabled = false;
  }
}

function mmisGradesDialog(imported = false) {
  const session = currentMmisSession;
  if (!imported && !session?.connected) {
    mmisAccountDialog();
    return;
  }
  showModal(`<h2>${imported ? "Импортированные оценки" : "Оценки ММИС"}</h2>
    <p class="note" role="status" id="marks-status"></p><div id="marks-list"></div>
    <div class="actions"><button type="button" class="secondary" data-action="close">Закрыть</button>
    ${!imported && session.grades ? '<button type="button" class="primary" id="marks-refresh">Обновить</button>' : ""}</div>`);
  const status = $("#marks-status");
  const list = $("#marks-list");
  const refresh = $("#marks-refresh");
  const display = (data) => {
    status.textContent = data
      ? (imported ? "Импортировано · " : "Обновлено · ") + new Date(data.at).toLocaleString("ru-RU")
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
  display(imported ? store.importedGrades : store.mmisGrades);
  if (!refresh) return;
  refresh.onclick = async () => {
    refresh.disabled = true;
    status.textContent = "Получаю оценки…";
    try {
      const result = await refreshMmisGrades(session);
      if (!status.isConnected || !modal.open) return;
      if (!result || currentMmisSession?.scope !== session.scope) {
        mmisAccountDialog();
        return;
      }
      display(result.marks);
      if (!result.saved)
        status.textContent =
          "Оценки загружены. Сохранение на устройстве недоступно.";
    } catch (error) {
      status.textContent =
        error instanceof TypeError || error.name === "TimeoutError"
          ? "MMIS не ответил. Проверь подключение."
          : error.message;
    } finally {
      refresh.disabled = false;
    }
  };
  if (!store.mmisGrades || pendingMmisGrades) refresh.click();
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
function editLesson(i) {
  const list = [...lessons()],
    l = list[i] || { name: "", teacher: "", room: "", grade: "—", free: false };
  let selected = l.grade || "—";
  showModal(
    `<h2>${i === list.length ? "Новая пара" : "Редактировать пару"}</h2><form id="lessonForm"><div class="formrow"><label for="lnumber">Номер пары</label><input id="lnumber" class="input" type="number" min="1" max="12" required value="${l.number || (i === list.length ? Math.max(0, ...list.map((x, j) => x.number || j + 1)) + 1 : i + 1)}"></div><div class="formrow"><label for="lname">Предмет</label><input id="lname" class="input" maxlength="100" value="${esc(l.free ? "" : l.name)}" placeholder="Название предмета"></div><div class="formrow"><label for="lteacher">ФИО преподавателя</label><input id="lteacher" class="input" maxlength="100" value="${esc(l.teacher || "")}"></div><div class="formrow"><label for="lroom">Кабинет</label><input id="lroom" class="input" maxlength="40" value="${esc(l.room || "")}"></div><div class="formrow"><label><input type="checkbox" id="lfree" ${l.free ? "checked" : ""}> Окно</label></div><div class="grades">${["2", "3", "4", "5", "—"].map((g) => `<button type="button" class="grade ${g === "2" ? "red" : g === "—" ? "blue" : ""}" data-grade="${g}" aria-pressed="${selected === g}" style="${selected === g ? "outline:2px solid var(--fg)" : ""}">${g}</button>`).join("")}</div><div class="actions"><button class="secondary" type="button" data-action="close">Отмена</button><button class="primary" type="submit">Сохранить</button></div></form>${i < list.length ? '<button class="secondary" style="width:100%;margin-top:10px" data-action="deleteLesson">Удалить пару</button>' : ""}`,
  );
  modal.querySelectorAll("[data-grade]").forEach(
    (b) =>
      (b.onclick = () => {
        selected = b.dataset.grade;
        modal.querySelectorAll("[data-grade]").forEach((x) => {
          x.style.outline = x === b ? "2px solid var(--fg)" : "";
          x.setAttribute("aria-pressed", String(x === b));
        });
      }),
  );
  $("#lessonForm").onsubmit = (e) => {
    e.preventDefault();
    const free = $("#lfree").checked,
      name = $("#lname").value.trim();
    if (!free && !name) {
      $("#lname").focus();
      return;
    }
    const number = Number($("#lnumber").value);
    if (
      !Number.isInteger(number) ||
      number < 1 ||
      number > 12 ||
      list.some((x, j) => j !== i && (x.number || j + 1) === number)
    ) {
      notify("Проверь номер пары: он уже занят или вне диапазона 1–12");
      return;
    }
    list[i] = free
      ? { name: "Окно", free: true, number }
      : {
          name,
          teacher: $("#lteacher").value.trim(),
          room: $("#lroom").value.trim(),
          grade: selected,
          number,
        };
    if (update(list)) {
      modal.close();
      notify("Сохранено");
    }
  };
  const del = modal.querySelector("[data-action=deleteLesson]");
  if (del)
    del.onclick = () => {
      list.splice(i, 1);
      if (update(list)) {
        modal.close();
        notify("Пара удалена");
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
    `<h2>Импорт из MMIS</h2><p class="note">Используй свои данные из разрешённой выгрузки. В Excel сохрани таблицу как CSV UTF-8 со столбцами: Группа;Дата;Пара;Предмет;Преподаватель;Кабинет;Оценка. Дата — ГГГГ-ММ-ДД. Для окна укажи «Окно», для свободного дня — пара 0, предмет «Нет пар».</p><div class="formrow"><label for="csvFile">Файл CSV</label><input id="csvFile" class="input" type="file" accept=".csv,.txt,text/csv,text/plain"></div><div class="formrow"><label for="csvText">Или вставь таблицу CSV</label><textarea class="input" id="csvText" rows="5" placeholder="Группа;Дата;Пара;Предмет;Преподаватель;Кабинет;Оценка"></textarea></div><p class="note" id="importMsg" role="status">Данные не отправляются в интернет.</p><div class="actions"><button class="secondary" data-action="close">Отмена</button><button class="primary" id="previewImport">Проверить</button></div>`,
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
    <p class="note">Выбери ведомость CSV или JSON. В CSV нужны столбцы «Предмет» и «Оценка». Можно добавить «Дата», «Преподаватель» и «Вид».</p>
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
        mmisGradesDialog(true);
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
    `<h2>Резервная копия</h2><p class="note">Копия содержит личные оценки. Храни её только у себя. Для восстановления вставь ранее сохранённый JSON.</p><textarea id="backupText" class="input" rows="8" aria-label="Резервная копия" style="width:100%;min-height:140px"></textarea><div class="actions"><button class="secondary" id="copyBackup">Выделить</button><button class="primary" id="saveBackup">Скачать</button></div><div class="formrow"><label for="restoreFile">Загрузить резервную копию</label><input id="restoreFile" type="file" accept=".json,application/json"></div><button class="secondary" id="restoreBackup" style="width:100%">Восстановить из текста</button><p class="note" id="backupMsg" role="status"></p><button class="secondary" data-action="close" style="width:100%">Закрыть</button>`,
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
      };
    }
  }
  if (ids.has(mmisGroupId) && typeof d.mmisSchedule?.at === "string" &&
      !isNaN(Date.parse(d.mmisSchedule.at)) && d.mmisSchedule.days &&
      typeof d.mmisSchedule.days === "object" && !Array.isArray(d.mmisSchedule.days)) {
    const lessons = [];
    for (const [date, slots] of Object.entries(d.mmisSchedule.days)) {
      if (!Array.isArray(slots) || slots.length > 12 || lessons.length + slots.length > 3000)
        throw Error("Неверное расписание ММИС");
      for (const slot of slots) lessons.push({ ...slot, date });
    }
    clean.mmisSchedule = scheduleSnapshot(d.mmisSchedule.group, lessons, d.mmisSchedule.at);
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
  if (d.guestGroup) {
    const item = scheduleCatalogs.get("group")?.items?.find((row) => row.id > 0 && String(row.id) === d.guestGroup);
    if (item) selectGuestGroup(item);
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
  if (d.toggle) {
    const next = { ...store, [d.toggle]: !store[d.toggle] };
    if (save(next)) {
      store = next;
      render();
      document.querySelector(`[data-toggle="${d.toggle}"]`).focus();
    }
    return;
  }
  if (d.lesson !== undefined) {
    editLesson(Number(d.lesson));
    return;
  }
  switch (d.action) {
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
    case "markFree":
      update([]);
      break;
    case "addLesson":
      if (group().id === mmisGroupId) break;
      editLesson(lessons().length);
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
    case "webGuest":
      try { localStorage.setItem(browserGuestKey, "yes"); } catch {}
      modal.close();
      navigate("search");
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
    case "guestPicker":
      if (directMmis) showGuestPicker();
      break;
    case "guestBack":
      if (guestMode) modal.close();
      else showEntryChoice();
      break;
    case "mmisGrades":
      if (hasMmisAccount || store.mmisGrades) mmisGradesDialog();
      break;
    case "mmisJournal":
      if (canReadJournal() || store.mmisJournal) mmisJournalDialog();
      break;
    case "installWeb":
      installWebApp();
      break;
    case "checkForUpdates":
      globalThis.DiaryAndroid?.checkForUpdates?.();
      break;
    case "importedGrades":
      mmisGradesDialog(true);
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
    showEntryChoice();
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

const entryDialogOpen = () => Boolean(modal.open && modal.querySelector(".entry-intro, #guest-query"));
modal.addEventListener("cancel", (event) => {
  if (entryDialogOpen() && !guestMode) event.preventDefault();
});

globalThis.diaryBack = () => {
  if (dismissDiaryIntro()) return true;
  if (entryDialogOpen() && !guestMode) {
    if (!$("#guest-query")) return false;
    showEntryChoice();
    return true;
  }
  if (modal.open) modal.close();
  else if (tab === "settings") navigate(last);
  else if (tab !== "home") navigate("home");
  else return false;
  return true;
};
if (globalThis.DiaryAndroid) {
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
if (!hostedMmis) startDiaryIntro();
if (hostedMmis) {
  startHostedDiary();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) startHostedDiary();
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
        if (guestMode || modal.open) return;
        if (!diaryIntro.hidden) entryPending = true;
        else showEntryChoice();
      };
      mmisSession().then((session) => {
        if (!session.connected || session.expired) chooseEntry();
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
