import { getSyncUrl, fetchCsv } from "./sync.js";
import { collegeGroups } from "./college-groups.js";

const MMIS_ANDROID =
  "https://play.google.com/store/apps/details?id=mmis.mobile";
const MMIS_RUSTORE = "https://www.rustore.ru/catalog/app/mmis.mobile";
const MMIS_IOS = "https://apps.apple.com/ru/app/id1469067207";
const MMIS_ACCOUNT = "https://diary-mmis.onrender.com/?mmis=account";
const VERSION = "1.0.2";
const INTRO_KEY = "diary.intro.v1";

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
const demo = [
  {
    name: "Математика",
    teacher: "Иванова Елена Викторовна",
    room: "204",
    grade: "5",
  },
  {
    name: "Английский язык",
    teacher: "Петрова Анна Сергеевна",
    room: "312",
    grade: "2",
  },
  {
    name: "Физика",
    teacher: "Смирнов Алексей Андреевич",
    room: "108",
    grade: "—",
  },
  { name: "Окно", free: true },
  {
    name: "Информатика",
    teacher: "Соколов Дмитрий Олегович",
    room: "215",
    grade: "4",
  },
];
const initial = {
  dark: true,
  motion: true,
  glass: true,
  windows: true,
  groups: [{ id: "demo", name: "Демо-группа", demo: true }],
  group: "demo",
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
const daykey = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
  today = () => new Date(),
  fmt = (d, o) => d.toLocaleDateString("ru-RU", o),
  add = (d, n) => {
    let x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  },
  cap = (s) => s.charAt(0).toUpperCase() + s.slice(1),
  group = () =>
    store.groups.find((g) => g.id === store.group) || store.groups[0],
  key = () => group().id + "@" + daykey(date);
let storageError = false;
try {
  const saved = localStorage.getItem("diary.v1");
  store = saved
    ? validateBackup(`{"format":"diary-backup-v1","data":${saved}}`)
    : structuredClone(initial);
} catch {
  store = structuredClone(initial);
  storageError = true;
}
function save(next = store) {
  try {
    localStorage.setItem("diary.v1", JSON.stringify(next));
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
  const k = group().id + "@" + daykey(d);
  if (Object.hasOwn(store.days, k)) return store.days[k];
  if (!group().demo) return null;
  const counts = [0, 5, 2, 1, 5, 5, 0];
  return demo
    .slice(0, counts[d.getDay()])
    .map((l, i) => ({ ...l, number: i + 1 }));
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
  if (list === null) return { cls: "", label: "расписание неизвестно" };
  const n = list.filter((l) => !l.free).length;
  return {
    cls: n === 0 ? "off" : n <= 2 ? "short" : "",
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
function appearance() {
  document.documentElement.classList.toggle("light", !store.dark);
  document.documentElement.classList.toggle("no-glass", !store.glass);
  document.documentElement.classList.toggle("no-motion", !store.motion);
  document.querySelector("meta[name=theme-color]").content = store.dark
    ? "#101010"
    : "#f4f4f4";
}
function navigate(t) {
  if (t === "settings" && tab !== "settings") last = tab;
  tab = t;
  if (t === "home") date = today();
  render();
  window.scrollTo(0, 0);
}
function render() {
  appearance();
  const titles = {
    home: "Дневник",
    schedule: "Расписание",
    groups: "Группы",
    settings: "Настройки",
  };
  $("#title").textContent = titles[tab];
  $("#settingsBtn").innerHTML = icon(tab === "settings" ? "back" : "settings");
  $("#settingsBtn").setAttribute(
    "aria-label",
    tab === "settings" ? "Назад" : "Настройки",
  );
  const navs = [
    ["home", "home", "Главная"],
    ["schedule", "calendar", "Расписание"],
    ["groups", "users", "Группы"],
  ];
  navs.forEach(([id, ic, label], i) => {
    let b = document.querySelector(`[data-tab=${id}]`);
    b.innerHTML = icon(ic) + label;
    b.classList.toggle("active", tab === id);
    b.setAttribute("aria-current", tab === id ? "page" : "false");
    if (tab === id) $("#pill").style.setProperty("--pill-stop", `${i * 100}%`);
  });
  $("#pill").style.opacity = tab === "settings" ? "0" : "1";
  if (tab === "groups") renderGroups();
  else if (tab === "settings") renderSettings();
  else renderSchedule();
}
function renderSchedule() {
  const monday = add(date, -((date.getDay() + 6) % 7)),
    ls = lessons();
  const heading =
    daykey(date) === daykey(today())
      ? "Сегодня"
      : cap(fmt(date, { weekday: "long" }));
  let html = `<section class="week-panel glass" aria-label="${tab === "home" ? "Сводка на сегодня" : "Календарь"}"><div class="bar"><button class="groupbtn" data-action="groups">${icon("users")}<span>${esc(group().name)}</span>${icon("down")}</button>${tab === "home" ? '<button class="secondary compact" data-action="schedule">Вся неделя</button>' : `<div class="weeknav"><button data-action="prev" aria-label="Предыдущая неделя">${icon("left")}</button><button data-action="today">Сегодня</button><button data-action="next" aria-label="Следующая неделя">${icon("right")}</button></div>`}</div>`;
  if (tab === "home")
    html += `<div class="date-summary"><strong>${esc(fmt(date, { day: "numeric", month: "long" }))}</strong><span>${esc(cap(fmt(date, { weekday: "long" })))}</span></div>`;
  else {
    const end = add(monday, 6);
    const range = `${fmt(monday, { day: "numeric", month: "long" })} – ${fmt(end, { day: "numeric", month: "long", year: "numeric" })}`;
    html += `<p class="week-range">${esc(range)}</p><div class="week">`;
    for (let i = 0; i < 7; i++) {
      let d = add(monday, i),
        status = dayState(d);
      const selected = daykey(d) === daykey(date);
      html += `<button class="day ${status.cls} ${selected ? "active" : ""} ${daykey(d) === daykey(today()) ? "today" : ""}" data-date="${daykey(d)}" aria-pressed="${selected}" aria-label="${esc(fmt(d, { weekday: "long", day: "numeric", month: "long" }))}, ${status.label}"><small>${["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"][i]}</small>${d.getDate()}${status.cls ? '<span class="daydot" aria-hidden="true"></span>' : ""}</button>`;
    }
    html +=
      '</div><div class="weeklegend"><span><i></i>Нет пар</span><span><i></i>1–2 пары</span></div>';
  }
  html += `</section><section class="agenda" aria-labelledby="day-heading"><div class="bar agenda-head"><h2 id="day-heading">${esc(heading)}</h2>${ls.some((l) => !l.free) ? '<span class="muted">Оценки</span>' : ""}</div>`;
  if (!ls.some((l) => !l.free))
    html +=
      dayLessons(date) === null
        ? `<div class="empty">${icon("calendar")}<p>Расписание не добавлено</p><p class="note">Можно внести пары вручную или отметить день свободным.</p><button class="secondary" data-action="markFree">Нет пар</button></div>`
        : `<div class="empty">${icon("coffee")}<p>Нет пар</p></div>`;
  visibleLessons(ls).forEach(({ lesson: l, index }, i) => {
    if (l.free && !store.windows) return;
    const grade = l.grade || "—";
    const tag = index === undefined ? "div" : "button";
    html += `<${tag} class="lesson ${l.free ? "free" : ""}" style="--i:${i}" ${index === undefined ? "" : `data-lesson="${index}"`}><span class="num" aria-label="Пара ${l.number || i + 1}">${String(l.number || i + 1).padStart(2, "0")}</span><span class="subject"><strong>${esc(l.name)}</strong>${l.free ? "" : `${l.teacher ? `<span class="teacher">${esc(l.teacher)}</span>` : ""}${l.room ? `<span class="room">${icon("door")}Кабинет ${esc(l.room)}</span>` : ""}`}</span>${l.free ? icon("coffee") : `<span class="grade ${grade === "2" ? "red" : grade === "—" ? "blue" : ""}" aria-label="${grade === "—" ? "Оценка отсутствует" : "Оценка " + grade}">${esc(grade)}</span>`}</${tag}>`;
  });
  const source =
    group().demo && !Object.hasOwn(store.days, key())
      ? "Демо-данные"
      : store.syncedDays[key()]
        ? "Источник · MMIS"
        : store.imports[key()]
          ? "Источник · CSV"
          : "";
  html += `<button class="secondary add-lesson" data-action="addLesson">${icon("plus")} Добавить пару</button>${source ? `<p class="note">${source}</p>` : ""}${storageError ? '<p class="note">Сохранение на устройстве недоступно.</p>' : ""}</section>`;
  $("#main").innerHTML = html;
}
function renderGroups() {
  $("#main").innerHTML = `
    <input class="input" id="search" type="search" placeholder="Поиск группы" aria-label="Поиск группы">
    <h2 class="section">Мои группы</h2><div id="glist"></div>
    <button class="secondary add-lesson" data-action="addGroup">${icon("plus")} Добавить свою группу</button>
    <h2 class="section">Группы Егорьевского АТК</h2>
    <p class="note">Учебный год ${collegeGroups.schoolYear}. Источник · ММИС</p>
    <div id="college-list"></div>
    <button type="button" class="secondary add-lesson" id="more-groups">Показать ещё</button>`;
  const search = $("#search");
  const more = $("#more-groups");
  const saved = new Set(
    store.groups.filter((g) => !g.demo).map((g) => g.name.toLowerCase()),
  );
  let visible = 10;

  const updateLists = () => {
    const query = search.value.trim().toLowerCase();
    const own = store.groups.filter((g) =>
      g.name.toLowerCase().includes(query),
    );
    $("#glist").innerHTML = own
      .map(
        (g) =>
          `<button class="group-row" data-group="${esc(g.id)}">${icon("users")}<span>${esc(g.name)}${g.demo ? ' <small class="muted">· пример</small>' : ""}</span>${g.id === store.group ? icon("check") : icon("right")}</button>`,
      )
      .join("");
    const matches = [];
    collegeGroups.entries.forEach(([name, specialty, course], index) => {
      if (
        !saved.has(name.toLowerCase()) &&
        `${name} ${specialty} ${course}`.toLowerCase().includes(query)
      ) {
        matches.push(
          `<button class="group-row college-group" data-college-group="${index}">${icon("users")}<span><strong>${esc(name)}</strong><small class="muted">${esc([specialty, course].filter(Boolean).join(" · "))}</small></span>${icon("plus")}</button>`,
        );
      }
    });
    $("#college-list").innerHTML =
      matches.slice(0, visible).join("") ||
      '<p class="note">Подходящих групп нет.</p>';
    more.hidden = matches.length <= visible;
  };
  search.oninput = () => {
    visible = 10;
    updateLists();
  };
  more.onclick = () => {
    visible += 10;
    updateLists();
  };
  updateLists();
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
    ${link(MMIS_ACCOUNT, "Аккаунт MMIS")}
    ${action("book", "Открыть приложение ММИС", "openMmis")}
    ${action("sync", "Синхронизация по HTTPS", "sync", store.syncUrl ? "" : "Источник не настроен")}
    ${action("calendar", "Импорт CSV", "importData")}
    ${store.lastSync ? `<p class="note">Последняя синхронизация · ${esc(new Date(store.lastSync).toLocaleString("ru-RU"))}</p>` : ""}
    <h2 class="section">Интернет-источники</h2>
    ${link("http://82.194.246.66/Account/Login.aspx", "MMIS · Электронный журнал (HTTP)")}
    ${link("https://eatkga.ru/", "Сайт колледжа")}
    ${link("https://eatkga.ru/internet-rasshirenie/", "Образовательная среда")}
    <h2 class="section">Данные на устройстве</h2>
    ${action("calendar", "Резервная копия", "backup")}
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
      if (form.isConnected && modal.open) previewImport(data, url);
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
    groups: [...store.groups, { id, name, demo: false }],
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
function applyImport(prepared, syncUrl) {
  const next = structuredClone(store);
  const stamp = new Date().toISOString();
  const existing = new Map(
    next.groups.filter((g) => !g.demo).map((g) => [g.name.toLowerCase(), g]),
  );
  let firstId;
  for (const d of prepared.days) {
    const name = d.groupName.toLowerCase();
    let g = existing.get(name);
    if (!g) {
      if (next.groups.length >= 500)
        throw new Error("Слишком много групп. Допустимо до 500.");
      g = { id: "g" + cryptoId(), name: d.groupName, demo: false };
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
    if (syncUrl) {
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
  if (syncUrl) {
    next.syncUrl = syncUrl;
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
  notify(syncUrl ? "Данные синхронизированы" : "Данные импортированы");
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

function previewImport(data, syncUrl) {
  const names = new Map(
    data.days.map((d) => [d.groupName.toLowerCase(), d.groupName]),
  );
  showModal(`<h2>Проверка данных</h2>
    <p>Группы · ${names.size} &nbsp; Дни · ${data.days.length} &nbsp; Пары · ${data.total}</p>
    <p class="note">${esc([...names.values()].slice(0, 5).join(", "))}</p>
    <p class="note">Расписание указанных групп и дат будет обновлено. Пустая ячейка сохраняет оценку по тому же предмету и номеру пары. Прочерк сбрасывает оценку.</p>
    <p class="note" role="status" id="applyMsg"></p>
    <div class="actions"><button class="secondary" data-action="close">Отмена</button><button class="primary" id="applyImport">${syncUrl ? "Синхронизировать" : "Импортировать"}</button></div>`);
  $("#applyImport").onclick = () => {
    try {
      applyImport(data, syncUrl);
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
      id: g.id,
      name: g.name,
      demo: g.id === "demo" && g.demo === true,
    });
  }
  clean.group = ids.has(d.group) ? d.group : clean.groups[0].id;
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
    clean.days[k] = v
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
      clean.imports[k] = d.imports[k];
    if (
      typeof d.syncedDays?.[k] === "string" &&
      !isNaN(Date.parse(d.syncedDays[k]))
    )
      clean.syncedDays[k] = d.syncedDays[k];
  }
  if (typeof d.lastImport === "string" && !isNaN(Date.parse(d.lastImport)))
    clean.lastImport = d.lastImport;
  if (typeof d.lastSync === "string" && !isNaN(Date.parse(d.lastSync)))
    clean.lastSync = d.lastSync;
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
let navGesture;
let suppressNavClick = false;

navGlass.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || !event.target.closest("[data-tab].active")) return;
  const width = navPill.offsetWidth;
  if (!width) return;
  const buttons = [...navGlass.querySelectorAll("[data-tab]")];
  const selected = buttons.findIndex((button) => button.dataset.tab === tab);
  if (selected === -1) return;
  navGesture = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
    width, buttons, selected, position: selected * width, dragging: false,
    lastX: event.clientX, lastTime: event.timeStamp, velocity: 0 };
  navGlass.classList.add("nav-held");
});

navGlass.addEventListener("pointermove", (event) => {
  const gesture = navGesture;
  if (!gesture || event.pointerId !== gesture.id) return;
  const dx = event.clientX - gesture.startX;
  if (!gesture.dragging) {
    if (Math.abs(dx) < 8) return;
    if (Math.abs(dx) < Math.abs(event.clientY - gesture.startY)) return;
    gesture.dragging = true;
    navGlass.setPointerCapture(event.pointerId);
    navGlass.classList.add("nav-dragging");
  }
  const max = (gesture.buttons.length - 1) * gesture.width;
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
  const drawAt = gesture.position + (previous !== gesture.position ? drift : 0)
    + Math.max(-7, Math.min(7, overhang));
  navPill.style.setProperty("--pill-x", `${drawAt}px`);
  navPill.style.setProperty("--pill-stretch", String(1 + stretch));
  navPill.style.setProperty("--pill-lift", String(1.11 - stretch * 0.41));
  navPill.style.setProperty("--pill-sheen", dx > 0 ? "70%" : "30%");
  const nearest = Math.round(gesture.position / gesture.width);
  gesture.buttons.forEach((button, index) => button.classList.toggle("nav-near", index === nearest));
});

function finishNavGesture(event, commit) {
  const gesture = navGesture;
  if (!gesture || event.pointerId !== gesture.id) return;
  navGesture = undefined;
  navGlass.classList.remove("nav-held", "nav-dragging");
  gesture.buttons.forEach((button) => button.classList.remove("nav-near"));
  if (!gesture.dragging) return;
  suppressNavClick = commit;
  if (commit) {
    const target = gesture.buttons[Math.round(gesture.position / gesture.width)].dataset.tab;
    if (target !== tab) navigate(target);
    setTimeout(() => { suppressNavClick = false; }, 250);
  }
  requestAnimationFrame(() => {
    if (navGesture?.dragging) return;
    for (const property of ["--pill-x", "--pill-stretch", "--pill-lift", "--pill-sheen"])
      navPill.style.removeProperty(property);
  });
}

navGlass.addEventListener("pointerup", (event) => finishNavGesture(event, true));
navGlass.addEventListener("pointercancel", (event) => finishNavGesture(event, false));
navGlass.addEventListener("lostpointercapture", (event) => {
  if (event.target === navGlass) finishNavGesture(event, false);
});
navGlass.addEventListener("pointerleave", (event) => {
  if (!navGesture?.dragging) finishNavGesture(event, false);
});
navGlass.addEventListener("click", (event) => {
  if (!suppressNavClick || event.detail === 0) return;
  suppressNavClick = false;
  event.preventDefault();
  event.stopPropagation();
}, true);

document.addEventListener("click", (e) => {
  let b = e.target.closest("button");
  if (!b) return;
  let d = b.dataset;
  if (d.tab) {
    navigate(d.tab);
    return;
  }
  if (b.id === "settingsBtn") {
    navigate(tab === "settings" ? last : "settings");
    return;
  }
  if (d.date) {
    date = new Date(d.date + "T12:00:00");
    render();
    return;
  }
  if (d.group) {
    const next = { ...store, group: d.group };
    if (save(next)) {
      store = next;
      navigate("home");
    }
    return;
  }
  if (d.collegeGroup !== undefined) {
    const entry = collegeGroups.entries[Number(d.collegeGroup)];
    if (entry) selectNewGroup("g" + cryptoId(), entry[0]);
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
    case "groups":
      navigate("groups");
      break;
    case "schedule":
      navigate("schedule");
      break;
    case "prev":
      date = add(date, -7);
      render();
      break;
    case "next":
      date = add(date, 7);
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
      editLesson(lessons().length);
      break;
    case "addGroup":
      addGroup();
      break;
    case "importData":
      importDialog();
      break;
    case "sync":
      syncDialog();
      break;
    case "openMmis":
      openMmis();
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

function dismissDiaryIntro() {
  if (!diaryIntro || diaryIntro.hidden) return false;
  clearTimeout(introTimer);
  if (!diaryIntro.classList.contains("intro-exiting")) {
    diaryIntro.classList.add("intro-exiting");
    introExitTimer = setTimeout(() => { diaryIntro.hidden = true; }, 340);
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
      diaryIntro.hidden = true;
    }
  });
}

globalThis.diaryBack = () => {
  if (dismissDiaryIntro()) return true;
  if (modal.open) modal.close();
  else if (tab === "settings") navigate(last);
  else if (tab !== "home") navigate("home");
  else return false;
  return true;
};
render();
startDiaryIntro();
if (
  !globalThis.DiaryAndroid &&
  "serviceWorker" in navigator &&
  window.isSecureContext
)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
