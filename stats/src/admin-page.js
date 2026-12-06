// The owner's statistics page. The client below is a plain function so it stays
// ordinary, checkable JavaScript; the Worker serves its source as /admin.js.

export const adminHtml = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Diary · статистика</title>
<link rel="stylesheet" href="/admin.css">
<script src="/admin.js" defer></script>
</head>
<body>
<main id="app">
  <header class="top">
    <div><h1>Diary · статистика</h1><p class="muted" id="updated"></p></div>
    <div class="top-actions" hidden id="actions">
      <button type="button" id="refresh">Обновить</button>
      <button type="button" class="quiet" id="logout">Выйти</button>
    </div>
  </header>
  <form id="login" class="card login" hidden>
    <h2>Вход</h2>
    <p class="muted">Введи ключ доступа к статистике.</p>
    <input id="token" type="password" autocomplete="current-password" placeholder="Ключ доступа" required minlength="16">
    <button type="submit">Открыть</button>
    <p class="error" id="login-error" role="alert"></p>
  </form>
  <div id="content" hidden>
    <dl class="tiles" id="tiles" aria-label="Итоги"></dl>
    <section class="card">
      <div class="card-head"><h2>Заходы по дням</h2><span class="muted">последние 30 дней · Москва</span></div>
      <div class="chart" id="chart"></div>
      <details><summary>Таблица по дням</summary><div id="days-table"></div></details>
    </section>
    <div class="split">
      <section class="card"><h2>Платформы</h2><div id="platforms"></div></section>
      <section class="card"><h2>Версии за 30 дней</h2><div id="versions"></div></section>
    </div>
    <section class="card">
      <div class="card-head"><h2>Группы</h2><span class="muted">нажми на группу, чтобы отфильтровать людей</span></div>
      <div id="groups"></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Люди</h2><span class="muted" id="people-count"></span></div>
      <div class="filters">
        <input id="search" type="search" placeholder="Поиск по ФИО или группе">
        <button type="button" class="quiet" id="clear-group" hidden></button>
      </div>
      <div id="people"></div>
    </section>
    <section class="card"><h2>Последние заходы</h2><div id="recent"></div></section>
  </div>
  <div class="tooltip" id="tooltip" role="status" hidden></div>
</main>
</body>
</html>`;

export const adminCss = `
:root { color-scheme: light dark;
  --page: #f9f9f7; --surface: #fcfcfb; --ink: #0b0b0b; --ink-2: #52514e; --muted: #6f6d68;
  --grid: #e1e0d9; --axis: #c3c2b7; --ring: rgba(11,11,11,.10); --bar: #2a78d6; --accent: #2a78d6; --error: #b3261e; }
@media (prefers-color-scheme: dark) { :root {
  --page: #0d0d0d; --surface: #1a1a19; --ink: #f0efec; --ink-2: #c3c2b7; --muted: #9a988f;
  --grid: #2c2c2a; --axis: #383835; --ring: rgba(255,255,255,.10); --bar: #3987e5; --accent: #6aa6ef; --error: #f2b8b5; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.more { margin-top: 10px; }
body { margin: 0; background: var(--page); color: var(--ink); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 20px 16px 48px; }
h1 { font-size: 24px; margin: 0; } h2 { font-size: 17px; margin: 0 0 12px; }
.muted { color: var(--muted); margin: 0; font-size: 13px; }
.top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 16px; }
.top-actions { display: flex; gap: 8px; }
button { font: inherit; border: 0; border-radius: 10px; padding: 8px 14px; background: var(--accent); color: #fff; cursor: pointer; }
button.quiet { background: transparent; color: var(--ink-2); box-shadow: inset 0 0 0 1px var(--ring); }
button:focus-visible, input:focus-visible, th button:focus-visible, tr:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
input { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--axis); border-radius: 10px; padding: 9px 12px; width: 100%; }
.card { background: var(--surface); border-radius: 16px; box-shadow: 0 0 0 1px var(--ring); padding: 16px; margin-bottom: 16px; }
.card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.card-head h2 { margin: 0; }
.login { max-width: 380px; margin: 40px auto; display: grid; gap: 12px; }
.login h2 { margin: 0; }
.error { color: var(--error); margin: 0; min-height: 1em; font-size: 13px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
.tile { background: var(--surface); border-radius: 16px; box-shadow: 0 0 0 1px var(--ring); padding: 14px 16px; }
.tile dt { color: var(--ink-2); font-size: 13px; }
.tile dd { margin: 4px 0 0; font-size: 28px; font-weight: 650; font-variant-numeric: tabular-nums; }
.tile small { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
.chart { position: relative; height: 240px; }
.chart svg { display: block; width: 100%; height: 100%; overflow: visible; }
.chart .grid { stroke: var(--grid); stroke-width: 1; }
.chart .base { stroke: var(--axis); stroke-width: 1; }
.chart .bar { fill: var(--bar); }
.chart .hit { fill: transparent; cursor: default; }
.chart .hit:hover + .bar, .chart .hit:focus + .bar { opacity: .8; }
.chart text { fill: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.tooltip { position: fixed; z-index: 10; pointer-events: none; background: var(--surface); color: var(--ink); box-shadow: 0 0 0 1px var(--ring), 0 6px 20px rgba(0,0,0,.18);
  border-radius: 10px; padding: 8px 10px; font-size: 13px; }
.tooltip strong { display: block; }
details { margin-top: 8px; } summary { cursor: pointer; color: var(--ink-2); font-size: 13px; }
.split { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.split .card { margin-bottom: 16px; }
@media (max-width: 720px) { .split { grid-template-columns: 1fr; gap: 0; } .tile dd { font-size: 24px; } }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
td.name { white-space: normal; min-width: 180px; }
th { color: var(--ink-2); font-weight: 600; font-size: 13px; }
th button { background: none; color: inherit; padding: 0; font-weight: inherit; border-radius: 4px; }
th[aria-sort] button::after { content: " ↓"; } th[aria-sort="ascending"] button::after { content: " ↑"; }
td.num, th.num { text-align: right; }
tbody tr.pick { cursor: pointer; } tbody tr.pick:hover { background: var(--ring); }
.filters { display: flex; gap: 8px; margin-bottom: 8px; }
.filters button { white-space: nowrap; }
.anon { color: var(--muted); }
.empty { color: var(--muted); padding: 8px 0; margin: 0; }
`;

function adminClient() {
  const KEY = "diary-stats-token";
  const $ = (id) => document.getElementById(id);
  const zone = { timeZone: "Europe/Moscow" };
  const platformNames = { web: "Сайт", pwa: "Сайт на экране", android: "Android" };
  const number = new Intl.NumberFormat("ru-RU");
  let data = null;
  let sort = { key: "last", asc: false };
  let groupFilter = "";
  let timer = 0;
  const limits = { people: 100, recent: 25 };
  const more = (kind, shown, total) => total > shown
    ? '<button type="button" class="quiet more" data-more="' + kind + '">Показать ещё · ' + number.format(total - shown) + "</button>" : "";

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const when = (ms) => ms ? new Date(ms).toLocaleString("ru-RU", { ...zone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
  const dayLabel = (day) => new Date(day + "T12:00:00Z").toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
  const platformLabel = (value) => String(value || "").split(",").map((p) => platformNames[p] || p).join(", ");
  const person = (row) => row.name ? esc(row.name) : '<span class="anon">Без входа в ММИС</span>';

  function table(columns, rows, options = {}) {
    if (!rows.length) return '<p class="empty">Пока пусто.</p>';
    const head = columns.map((c) => {
      const cls = c.num ? ' class="num"' : "";
      if (!options.sortable) return "<th" + cls + ">" + esc(c.title) + "</th>";
      const active = sort.key === c.key;
      return "<th" + cls + (active ? ' aria-sort="' + (sort.asc ? "ascending" : "descending") + '"' : "") +
        '><button type="button" data-sort="' + c.key + '">' + esc(c.title) + "</button></th>";
    }).join("");
    const body = rows.map((row) => "<tr" + (options.pick ? ' class="pick" tabindex="0" data-group="' + esc(row.grp) + '"' : "") + ">" +
      columns.map((c) => "<td" + (c.num ? ' class="num"' : c.wide ? ' class="name"' : "") + ">" + c.cell(row) + "</td>").join("") + "</tr>").join("");
    return '<div class="table-wrap"><table><thead><tr>' + head + "</tr></thead><tbody>" + body + "</tbody></table></div>";
  }

  function tiles(t) {
    const items = [
      ["Людей всего", t.people, t.since ? "с " + when(t.since) : ""],
      ["Заходов всего", t.visits, ""],
      ["Сегодня", t.today, number.format(t.todayVisits) + " заходов"],
      ["За 7 дней", t.week, "разных людей"],
      ["За 30 дней", t.month, "разных людей"],
      ["Новых за 7 дней", t.newWeek, "первый заход"],
    ];
    $("tiles").innerHTML = items.map(([title, value, note]) =>
      '<div class="tile"><dt>' + esc(title) + "</dt><dd>" + number.format(value || 0) + "</dd>" + (note ? "<small>" + esc(note) + "</small>" : "") + "</div>").join("");
  }

  function lastDays() {
    const byDay = new Map(data.days.map((d) => [d.day, d]));
    const out = [];
    const end = new Date(data.today + "T12:00:00Z");
    for (let i = 29; i >= 0; i--) {
      const day = new Date(end - i * 86400000).toISOString().slice(0, 10);
      out.push(byDay.get(day) || { day, visits: 0, people: 0 });
    }
    return out;
  }

  function niceMax(value) {
    if (value <= 4) return 4;
    const power = 10 ** Math.floor(Math.log10(value));
    for (const step of [1, 2, 2.5, 5, 10]) if (step * power * 4 >= value) return step * power * 4;
    return value;
  }

  function chart() {
    const days = lastDays();
    const box = $("chart");
    const width = box.clientWidth || 600;
    const height = box.clientHeight || 240;
    const left = 36, right = 4, top = 8, bottom = 24;
    const plotW = width - left - right, plotH = height - top - bottom;
    const max = niceMax(Math.max(...days.map((d) => d.visits)));
    const band = plotW / days.length;
    const barW = Math.max(2, Math.min(24, band - 2));
    const y = (v) => top + plotH - (v / max) * plotH;
    let svg = '<svg viewBox="0 0 ' + width + " " + height + '" role="img" aria-label="Заходы по дням за 30 дней">';
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i, py = y(v);
      if (i) svg += '<line class="grid" x1="' + left + '" x2="' + (width - right) + '" y1="' + py + '" y2="' + py + '"/>';
      svg += '<text x="' + (left - 6) + '" y="' + (py + 4) + '" text-anchor="end">' + number.format(v) + "</text>";
    }
    days.forEach((d, i) => {
      const x = left + i * band + (band - barW) / 2;
      const h = (d.visits / max) * plotH;
      const label = dayLabel(d.day) + ": " + d.visits + " заходов, " + d.people + " человек";
      svg += '<rect class="hit" tabindex="0" data-i="' + i + '" x="' + (left + i * band) + '" y="' + top + '" width="' + band + '" height="' + plotH + '" aria-label="' + esc(label) + '"/>';
      if (h > 0) {
        const r = Math.min(4, barW / 2, h);
        const x2 = x + barW, yb = top + plotH, yt = yb - h;
        svg += '<path class="bar" d="M' + x + " " + yb + "V" + (yt + r) + "Q" + x + " " + yt + " " + (x + r) + " " + yt +
          "H" + (x2 - r) + "Q" + x2 + " " + yt + " " + x2 + " " + (yt + r) + "V" + yb + 'Z"/>';
      } else svg += "<g></g>";
      if (i % 5 === 4 || i === 29 && days.length < 5)
        svg += '<text x="' + (left + i * band + band / 2) + '" y="' + (height - 6) + '" text-anchor="middle">' + esc(dayLabel(d.day)) + "</text>";
    });
    svg += '<line class="base" x1="' + left + '" x2="' + (width - right) + '" y1="' + (top + plotH) + '" y2="' + (top + plotH) + '"/></svg>';
    box.innerHTML = svg;
    const tip = $("tooltip");
    const show = (event) => {
      const d = days[+event.target.dataset.i];
      if (!d) return;
      tip.innerHTML = "<strong>" + esc(dayLabel(d.day)) + "</strong>" + number.format(d.visits) + " заходов · " + number.format(d.people) + " человек";
      tip.hidden = false;
      const rect = event.target.getBoundingClientRect();
      const tw = tip.offsetWidth;
      tip.style.left = Math.min(window.innerWidth - tw - 8, Math.max(8, rect.left + rect.width / 2 - tw / 2)) + "px";
      tip.style.top = Math.max(8, rect.top + (y(d.visits) - top) - tip.offsetHeight - 6) + "px";
    };
    box.querySelectorAll(".hit").forEach((hit) => {
      hit.addEventListener("mouseenter", show);
      hit.addEventListener("focus", show);
      hit.addEventListener("mouseleave", () => { tip.hidden = true; });
      hit.addEventListener("blur", () => { tip.hidden = true; });
    });
    $("days-table").innerHTML = table([
      { title: "День", cell: (d) => esc(dayLabel(d.day)) },
      { title: "Заходов", num: true, cell: (d) => number.format(d.visits) },
      { title: "Людей", num: true, cell: (d) => number.format(d.people) },
    ], days.slice().reverse());
  }

  function people() {
    const query = $("search").value.trim().toLowerCase();
    const rows = data.people.filter((row) => (!groupFilter || row.grp.toLowerCase() === groupFilter.toLowerCase()) &&
      (!query || (row.name + " " + row.grp).toLowerCase().includes(query)));
    const dir = sort.asc ? 1 : -1;
    rows.sort((a, b) => {
      const x = a[sort.key], y = b[sort.key];
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "ru")) * dir;
    });
    $("people-count").textContent = number.format(rows.length) + " из " + number.format(data.people.length);
    $("clear-group").hidden = !groupFilter;
    $("clear-group").textContent = "Группа: " + groupFilter + " ✕";
    $("people").innerHTML = table([
      { key: "name", title: "ФИО", wide: true, cell: person },
      { key: "grp", title: "Группа", cell: (r) => esc(r.grp || "—") },
      { key: "platforms", title: "Платформа", cell: (r) => esc(platformLabel(r.platforms)) },
      { key: "version", title: "Версия", cell: (r) => esc(r.version) },
      { key: "visits", title: "Заходов", num: true, cell: (r) => number.format(r.visits) },
      { key: "first", title: "Первый заход", cell: (r) => esc(when(r.first)) },
      { key: "last", title: "Последний", cell: (r) => esc(when(r.last)) },
    ], rows.slice(0, limits.people), { sortable: true }) + more("people", limits.people, rows.length);
  }

  function recent() {
    $("recent").innerHTML = table([
      { title: "Когда", cell: (r) => esc(when(r.at)) },
      { title: "ФИО", wide: true, cell: person },
      { title: "Группа", cell: (r) => esc(r.grp || "—") },
      { title: "Где", cell: (r) => esc(platformLabel(r.platform)) },
      { title: "Версия", cell: (r) => esc(r.version) },
    ], data.recent.slice(0, limits.recent)) + more("recent", limits.recent, data.recent.length);
  }

  function render() {
    tiles(data.totals);
    chart();
    $("platforms").innerHTML = table([
      { title: "Где", cell: (r) => esc(platformLabel(r.platform)) },
      { title: "Людей", num: true, cell: (r) => number.format(r.people) },
      { title: "Заходов", num: true, cell: (r) => number.format(r.visits) },
    ], data.platforms);
    $("versions").innerHTML = table([
      { title: "Версия", cell: (r) => esc(r.version) },
      { title: "Устройств", num: true, cell: (r) => number.format(r.devices) },
    ], data.versions);
    $("groups").innerHTML = table([
      { title: "Группа", cell: (r) => esc(r.grp || "Без группы") },
      { title: "Людей", num: true, cell: (r) => number.format(r.people) },
      { title: "Заходов", num: true, cell: (r) => number.format(r.visits) },
      { title: "Последний заход", cell: (r) => esc(when(r.last)) },
    ], data.groups, { pick: true });
    people();
    recent();
    $("updated").textContent = "Обновлено " + when(data.now);
  }

  function showLogin(message) {
    clearInterval(timer);
    $("content").hidden = true;
    $("actions").hidden = true;
    $("login").hidden = false;
    $("login-error").textContent = message || "";
    $("token").focus();
  }

  async function load() {
    const token = localStorage.getItem(KEY);
    if (!token) return showLogin();
    $("refresh").disabled = true;
    try {
      const response = await fetch("/api/stats", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
      if (response.status === 401) {
        localStorage.removeItem(KEY);
        return showLogin("Ключ не подошёл.");
      }
      if (!response.ok) throw new Error(String(response.status));
      data = await response.json();
      $("login").hidden = true;
      $("content").hidden = false;
      $("actions").hidden = false;
      render();
    } catch {
      $("updated").textContent = "Не удалось загрузить статистику. Проверь интернет и нажми «Обновить».";
    } finally {
      $("refresh").disabled = false;
    }
  }

  $("login").addEventListener("submit", (event) => {
    event.preventDefault();
    localStorage.setItem(KEY, $("token").value.trim());
    $("token").value = "";
    load().then(() => { clearInterval(timer); timer = setInterval(() => document.visibilityState === "visible" && load(), 60000); });
  });
  $("refresh").addEventListener("click", load);
  $("logout").addEventListener("click", () => { localStorage.removeItem(KEY); showLogin(); });
  $("search").addEventListener("input", () => { limits.people = 100; if (data) people(); });
  $("clear-group").addEventListener("click", () => { groupFilter = ""; limits.people = 100; people(); });
  $("recent").addEventListener("click", (event) => {
    if (!event.target.closest("[data-more]")) return;
    limits.recent += 50;
    recent();
  });
  $("people").addEventListener("click", (event) => {
    if (event.target.closest("[data-more]")) {
      limits.people += 200;
      return people();
    }
    const key = event.target.closest("[data-sort]")?.dataset.sort;
    if (!key) return;
    sort = sort.key === key ? { key, asc: !sort.asc } : { key, asc: key === "name" || key === "grp" };
    people();
  });
  const pickGroup = (event) => {
    const row = event.target.closest("tr.pick");
    if (!row || event.type === "keydown" && event.key !== "Enter") return;
    groupFilter = row.dataset.group;
    limits.people = 100;
    people();
    $("people").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("groups").addEventListener("click", pickGroup);
  $("groups").addEventListener("keydown", pickGroup);
  let resize = 0;
  window.addEventListener("resize", () => { cancelAnimationFrame(resize); resize = requestAnimationFrame(() => data && chart()); });
  load().then(() => { timer = setInterval(() => document.visibilityState === "visible" && load(), 60000); });
}

// Bundlers may wrap inner functions in __name(); the page provides a no-op for it.
export const adminJs = "var __name = (target) => target;\n(" + adminClient.toString() + ")();\n";
