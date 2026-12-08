"""Check the Diary UI, offline startup, and a protected CSV sync over HTTPS."""
import functools
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import tempfile
from threading import Thread
import unittest

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
CSV = """Группа;Дата;Пара;Предмет;Преподаватель;Кабинет;Оценка
Тест-101;2026-12-03;3;Физика;Иванова Анна Александровна;312;2
Тест-101;2026-12-03;5;Математика;Смирнов Павел Олегович;409;-
Тест-101;2026-12-04;0;Нет пар;;;
Тест-101;2026-12-05;4;История;Орлова Анна Петровна;211;5
"""


class Fixture(BaseHTTPRequestHandler):
    def cors(self):
        self.send_header("Access-Control-Allow-Origin", self.server.web_origin)
        self.send_header("Access-Control-Allow-Headers", "Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_GET(self):
        token = self.headers.get("Authorization")
        status = 200 if token == "Bearer fixture-token" else 401
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.end_headers()
        if status == 200:
            self.wfile.write(CSV.encode())

    def log_message(self, _format, *_args):
        pass


class TestServer(ThreadingHTTPServer):
    # Pages load many modules at once; a longer queue avoids refused connections on Windows.
    request_queue_size = 64


def start_server(handler, tls=None):
    server = TestServer(("127.0.0.1", 0), handler)
    if tls:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
    Thread(target=server.serve_forever, daemon=True).start()
    return server


class Smoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cert, key = Path(tmp.name) / "cert.pem", Path(tmp.name) / "key.pem"
        subprocess.run(
            [os.environ.get("OPENSSL", "openssl"), "req", "-x509", "-newkey", "rsa:2048",
             "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
        )
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        for server in (
            start_server(functools.partial(SimpleHTTPRequestHandler, directory=ROOT)),
            start_server(Fixture, tls),
        ):
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
            if isinstance(server.socket, ssl.SSLSocket):
                cls.source = f"https://127.0.0.1:{server.server_port}/schedule"
                server.web_origin = cls.origin
            else:
                cls.origin = f"http://127.0.0.1:{server.server_port}"
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.environ.get("CHROME_EXECUTABLE"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.context = self.browser.new_context(
            viewport={"width": 390, "height": 844}, ignore_https_errors=True, reduced_motion="reduce",
        )
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page.clock.install(time="2026-12-03T11:00:00Z")
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.goto(self.origin + "/docs/")
        expect(self.page.get_by_role("heading", name="Дневник")).to_be_visible()
        self.addCleanup(lambda: self.assertEqual(self.errors, []))

    def settings(self):
        self.page.get_by_role("button", name="Настройки", exact=True).click()

    def test_schedule_offline_and_layout(self):
        page = self.page
        expect(page.get_by_text("Расписание не добавлено")).to_be_visible()
        expect(page.locator(".lesson")).to_have_count(0)
        physics = {"name": "Физика", "grade": "—"}
        page.evaluate("""(days) => localStorage.setItem("diary.v1", JSON.stringify({
            groups: [{id: "demo", name: "Демо-группа", demo: true}], group: "demo", days
        }))""", {
            "demo@2026-11-30": [physics],
            "demo@2026-12-01": [physics, physics],
            "demo@2026-12-03": [
                {"name": "Математика", "teacher": "Иванова Елена Викторовна", "grade": "5"},
                {"name": "Английский", "grade": "2"}, physics, {"free": True},
                {"name": "Информатика", "grade": "4"},
            ],
            "demo@2026-12-05": [], "demo@2026-12-06": [],
        })
        page.reload()
        expect(page.get_by_role("button", name="Моё расписание")).to_be_visible()
        expect(page.get_by_text("Демо-группа")).to_have_count(0)
        self.assertEqual(page.locator(".lesson").count(), 5)
        expect(page.locator(".grade.red")).to_have_text("2")
        expect(page.locator(".grade.blue")).to_have_text("—")
        page.get_by_role("button", name="Вся неделя").click()
        expect(page.locator(".day.off")).to_have_count(2)
        expect(page.locator(".day.short")).to_have_count(2)
        expect(page.locator(".weeklegend")).to_have_count(0)
        expect(page.locator(".lesson.free")).to_contain_text("Окно")
        for width in (320, 390, 1080):
            page.set_viewport_size({"width": width, "height": 850})
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        page.evaluate("navigator.serviceWorker.ready")
        page.reload()
        self.assertTrue(page.evaluate("Boolean(navigator.serviceWorker.controller)"))
        self.context.set_offline(True)
        page.reload()
        expect(page.locator(".lesson")).to_have_count(5)
        expect(page.get_by_role("button", name="Добавить пару")).to_have_count(0)
        expect(page.locator("button.lesson")).to_have_count(4)
        page.locator("button.lesson").first.click()
        details = page.get_by_role("dialog")
        expect(details.get_by_role("heading", name="Математика")).to_be_visible()
        expect(details.locator(".study-summary strong")).to_have_text("5,00")
        expect(details.get_by_role("button", name="Редактировать")).to_have_count(0)
        details.get_by_role("button", name="Закрыть").click()
        expect(page.locator(".teacher").first).to_have_text("Иванова Елена Викторовна")
        self.assertTrue(page.evaluate("document.fonts.ready.then(() => document.fonts.check('700 14px Manrope', 'Дневник'))"))

    def test_drag_glass_indicator_selects_tab(self):
        page = self.page
        home = page.get_by_role("button", name="Главная", exact=True).bounding_box()
        profile = page.get_by_role("button", name="Профиль", exact=True).bounding_box()
        y = home["y"] + home["height"] / 2
        start = home["x"] + home["width"] / 2
        end = profile["x"] + profile["width"] / 2
        input = self.context.new_cdp_session(page)
        input.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
        input.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": start, "y": y}]})
        self.assertGreater(float(page.locator("#pill").evaluate(
            "(pill) => getComputedStyle(pill).getPropertyValue('--pill-stretch')"
        )), 1.08)
        for step in range(1, 9):
            input.send("Input.dispatchTouchEvent", {
                "type": "touchMove", "touchPoints": [{"x": start + (end - start) * step / 8, "y": y}],
            })
        expect(page.locator(".nav")).to_have_class("nav glass nav-held nav-dragging")
        self.assertGreater(float(page.locator("#pill").evaluate(
            "(pill) => pill.style.getPropertyValue('--pill-stretch')"
        )), 1.2)
        input.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(page.get_by_role("heading", name="Профиль", level=1, exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="Профиль", exact=True)).to_have_attribute("aria-current", "page")

    def test_intro_appears_once_and_can_be_dismissed(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="no-preference")
        self.addCleanup(context.close)
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        page.clock.pause_at("2026-12-03T11:00:01Z")
        page.goto(self.origin + "/docs/")
        intro = page.locator("#diary-intro")
        expect(intro).to_be_visible()
        page.keyboard.press("Escape")
        expect(intro).to_be_hidden()
        page.reload()
        expect(page.get_by_role("heading", name="Дневник")).to_be_visible()
        expect(intro).to_be_hidden()

    def test_calendar_lens_drag_and_week_arrows_select_monday(self):
        page = self.page
        page.evaluate("""() => localStorage.setItem("diary.v1", JSON.stringify({
            groups: [{id: "local", name: "Моя группа"}], group: "local",
            days: {"local@2026-12-05": ["Физика", "История", "Математика", "Химия"].map(name => ({name}))}
        }))""")
        page.reload()
        page.get_by_role("button", name="Вся неделя").click()
        start = page.locator('.week [data-date="2026-12-03"]')
        end = page.locator('.week [data-date="2026-12-05"]')
        expect(end).to_contain_class("four")
        a, b = start.bounding_box(), end.bounding_box()
        x, y = a["x"] + a["width"] / 2, a["y"] + a["height"] / 2
        target = b["x"] + b["width"] / 2
        input = self.context.new_cdp_session(page)
        input.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
        input.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        expect(page.locator(".week")).to_have_class("week nav-held")
        for step in range(1, 7):
            input.send("Input.dispatchTouchEvent", {
                "type": "touchMove", "touchPoints": [{"x": x + (target - x) * step / 6, "y": y}],
            })
        page.wait_for_function("""() =>
            +document.querySelector(".week .pill").style.getPropertyValue("--pill-stretch") > 1.15""")
        input.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(end).to_have_attribute("aria-pressed", "true")
        page.wait_for_function("""() => {
            const lens = document.querySelector(".week .pill").getBoundingClientRect();
            const day = document.querySelector(".week .day.active").getBoundingClientRect();
            return Math.abs(lens.x - day.x) < 2;
        }""")
        page.get_by_role("button", name="Следующая неделя").click()
        expect(page.locator('.week [data-date="2026-12-07"]')).to_have_attribute("aria-pressed", "true")
        page.get_by_role("button", name="Предыдущая неделя").click()
        expect(page.locator('.week [data-date="2026-11-30"]')).to_have_attribute("aria-pressed", "true")

    def test_swipe_and_arrow_keys_change_the_timetable_day(self):
        page = self.page
        page.get_by_role("button", name="Расписание", exact=True).click()
        expect(page.locator('[data-date="2026-12-03"].active')).to_have_count(1)
        content = page.locator(".schedule-content")

        def swipe(start, end, dy=0):
            for kind, x, y in (("pointerdown", start, 400), ("pointerup", end, 400 + dy)):
                content.dispatch_event(kind, {"pointerType": "touch", "isPrimary": True, "pointerId": 7,
                                              "clientX": x, "clientY": y, "bubbles": True})

        swipe(320, 120)
        expect(page.locator('[data-date="2026-12-04"].active')).to_have_count(1)
        swipe(320, 290)
        swipe(300, 160, dy=260)
        expect(page.locator('[data-date="2026-12-04"].active')).to_have_count(1)
        for _ in range(4):
            swipe(120, 320)
        expect(page.locator('[data-date="2026-11-30"].active')).to_have_count(1)
        page.keyboard.press("ArrowLeft")
        expect(page.locator('[data-date="2026-11-29"].active')).to_have_count(1)
        expect(page.locator(".week-range")).to_contain_text("23 нояб.")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        expect(page.locator('[data-date="2026-12-01"].active')).to_have_count(1)

    def test_android_requires_login_even_for_a_former_guest(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() { window.loginOpened = true; } };")
        context.add_init_script("""localStorage.setItem("diary.guest.group",
            JSON.stringify({id: 123, name: "Учебная группа", dates: ["2026-12-03"]}));""")
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        session = {"connected": False}
        page.route("**/api/mmis/session", lambda route: route.fulfill(json=session))
        requests = []
        page.on("request", lambda request: requests.append(request.url))
        page.goto(self.origin + "/docs/")
        entry = page.get_by_role("dialog", name="Вход в Diary")
        expect(entry).to_be_visible()
        entry.get_by_role("button", name="Войти в ММИС").click()
        self.assertTrue(page.evaluate("window.loginOpened"))
        expect(page.get_by_role("button", name="Продолжить без аккаунта")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(entry).to_be_visible()
        expect(page.locator("#flame")).to_be_hidden()
        page.reload()
        expect(entry).to_be_visible()
        self.assertFalse(any(url.endswith(("/api/mmis/journal", "/api/mmis/grades")) for url in requests))
        session.update(connected=True, scope="a" * 64)
        page.evaluate("window.diaryMmisSignedIn()")
        expect(entry).to_be_hidden()
        expect(page.get_by_role("heading", name="Дневник")).to_be_visible()
        expect(page.locator("#flame")).to_be_visible()

    def test_csv_and_backup(self):
        page = self.page
        self.settings()
        page.get_by_role("button", name="Импорт CSV").click()
        format_help = page.locator("details.import-format")
        expect(format_help.get_by_text("Даты в формате", exact=False)).to_be_hidden()
        format_help.get_by_text("Формат CSV", exact=True).click()
        expect(format_help.get_by_text("Даты в формате", exact=False)).to_be_visible()
        format_help.get_by_text("Формат CSV", exact=True).click()
        page.locator("#csvFile").set_input_files({
            "name": "sample.csv", "mimeType": "text/csv", "buffer": CSV.encode()
        })
        expect(page.locator("#csvText")).to_have_value(CSV)
        page.get_by_role("button", name="Проверить").click()
        page.get_by_role("button", name="Импортировать", exact=True).click()
        expect(page.locator(".lesson.free")).to_contain_text("Окно")
        page.locator('[data-date="2026-12-04"]').click()
        expect(page.locator(".empty")).to_have_text("Нет пар")
        page.locator('[data-date="2026-12-05"]').click()
        expect(page.locator(".lesson")).to_have_count(1)
        expect(page.locator(".lesson")).to_contain_text("История")
        self.settings()
        page.get_by_role("button", name="Резервная копия").click()
        with page.expect_download() as downloaded:
            page.get_by_role("button", name="Скачать").click()
        backup = downloaded.value.path().read_bytes()
        page.locator("#restoreFile").set_input_files({
            "name": "backup.json", "mimeType": "application/json", "buffer": backup
        })
        page.get_by_role("button", name="Восстановить из текста").click()
        page.get_by_role("button", name="Восстановить", exact=True).click()
        expect(page.locator(".teacher").first).to_have_text("Иванова Анна Александровна")

    def test_protected_https_sync(self):
        page = self.page
        self.settings()
        page.get_by_role("button", name="Синхронизация по HTTPS").click()
        page.locator("#syncUrl").fill("http://127.0.0.1:1234")
        page.get_by_role("button", name="Получить данные").click()
        expect(page.locator("#syncMsg")).to_contain_text("Нужен HTTPS")
        page.locator("#syncUrl").fill(self.source)
        page.get_by_role("button", name="Получить данные").click()
        expect(page.locator("#syncMsg")).to_contain_text("отклонил запрос")
        page.locator("#syncToken").fill("fixture-token")
        page.get_by_role("button", name="Получить данные").click()
        page.get_by_role("button", name="Синхронизировать", exact=True).click()
        expect(page.locator(".grade.red")).to_have_text("2")
        expect(page.get_by_text("Источник · MMIS")).to_have_count(0)
        page.reload()
        expect(page.locator(".teacher").first).to_have_text("Иванова Анна Александровна")
        expect(page.locator(".grade.blue")).to_have_text("—")
        self.assertNotIn("fixture-token", page.evaluate("localStorage.getItem('diary.v1')"))
        self.settings()
        expect(page.get_by_text("Последняя синхронизация")).to_be_visible()

    def test_groups_and_mmis_link(self):
        page = self.page
        page.get_by_role("button", name="Поиск", exact=True).click()
        expect(page.get_by_role("heading", name="Поиск расписания")).to_be_visible()
        page.get_by_role("button", name="Добавить свою группу").click()
        page.get_by_label("Название группы").fill("Группа-101")
        page.get_by_role("button", name="Добавить", exact=True).click()
        expect(page.get_by_role("button", name="Группа-101")).to_be_visible()
        expect(page.get_by_text("Расписание не добавлено")).to_be_visible()
        page.reload()
        expect(page.get_by_role("button", name="Группа-101")).to_be_visible()
        self.settings()
        page.get_by_role("button", name="Открыть приложение ММИС").click()
        expect(page.get_by_role("link", name="Android · Google Play")).to_have_attribute(
            "href", "https://play.google.com/store/apps/details?id=mmis.mobile"
        )

    def test_web_catalog_and_local_schedule_search_work_offline(self):
        page = self.page
        expect(page.get_by_role("link", name="Войти в ММИС")).to_have_attribute(
            "href", "https://diary-mmis.onrender.com/")
        page.evaluate("navigator.serviceWorker.ready")
        page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)")
        self.context.set_offline(True)
        page.get_by_role("button", name="Выбрать группу").click()
        page.get_by_role("searchbox").fill("б2-25")
        page.get_by_role("button", name="Б2-25 АИРЭОиБЛА").click()
        expect(page.get_by_role("button", name="Б2-25")).to_be_visible()
        page.get_by_role("button", name="Импорт CSV").click()
        page.locator("#csvFile").set_input_files({
            "name": "schedule.csv", "mimeType": "text/csv", "buffer": CSV.replace("Тест-101", "Б2-25").encode(),
        })
        page.get_by_role("button", name="Проверить").click()
        page.get_by_role("button", name="Импортировать", exact=True).click()
        page.get_by_role("button", name="Поиск", exact=True).click()
        page.get_by_role("button", name="Преподаватели", exact=True).click()
        page.get_by_role("button", name="Иванова Анна Александровна").click()
        expect(page.locator(".lesson")).to_have_count(1)
        expect(page.locator(".lesson")).to_contain_text("Физика")
        expect(page.locator(".lesson .grade")).to_have_count(0)
        page.get_by_role("button", name="Поиск", exact=True).click()
        page.get_by_role("button", name="Аудитории", exact=True).click()
        page.get_by_role("searchbox").fill("312")
        page.get_by_role("button", name="312", exact=True).click()
        expect(page.locator(".lesson")).to_contain_text("Физика")
        self.settings()
        page.get_by_role("button", name="Добавить на экран домой").click()
        expect(page.get_by_role("dialog", name="Добавить Diary на экран домой")).to_be_visible()
        expect(page.get_by_role("link", name="Открыть веб-приложение")).to_have_attribute(
            "href", "https://diary-mmis.onrender.com/")
        page.get_by_role("button", name="Закрыть", exact=True).click()
        page.get_by_role("button", name="Моя группа").click()
        expect(page.get_by_role("button", name="Группы", exact=True)).to_have_attribute("aria-pressed", "true")

    def test_android_web_uses_the_apk_download(self):
        context = self.browser.new_context(
            user_agent="Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36",
            viewport={"width": 320, "height": 640}, reduced_motion="reduce",
        )
        self.addCleanup(context.close)
        page = context.new_page()
        page.goto(self.origin + "/docs/")
        page.get_by_role("button", name="Настройки", exact=True).click()
        expect(page.get_by_role("link", name="Скачать APK для Android")).to_have_attribute(
            "href", "https://github.com/lolososka/diary/releases/latest/download/Diary.apk")
        expect(page.get_by_role("button", name="Добавить на экран домой")).to_have_count(0)

    def test_web_profile_uses_restored_gradebook_and_attendance(self):
        page = self.page
        page.get_by_role("button", name="Профиль", exact=True).click()
        page.get_by_role("button", name="Резервная копия").click()
        backup = {"format": "diary-backup-v1", "data": {
            "groups": [{"id": "local", "name": "Моя группа"}], "group": "local", "days": {},
            "mmisJournal": {"at": "2026-12-03T11:00:00Z", "complete": True,
                "marks": [{"date": "2026-12-03", "subject": "Физика", "label": "5",
                           "teacher": "", "kind": "", "value": 5}],
                "attendanceDays": {"2026-12-03": {"total": 4, "duty": 1}}},
            "mmisGrades": {"at": "2026-12-03T11:00:00Z", "subjects": [
                {"subject": "Физика", "marks": [{"label": "4", "value": 4}]},
            ]},
            "importedGrades": {"at": "2026-12-03T11:00:00Z", "subjects": [
                {"subject": "Физика", "marks": [{"label": "3", "value": 3}]},
            ]},
        }}
        page.locator("#backupText").fill(json.dumps(backup, ensure_ascii=False))
        page.get_by_role("button", name="Восстановить из текста").click()
        page.locator("#confirmRestore").click()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("5,00")
        expect(page.locator(".profile-metric dd").nth(1)).to_contain_text("25%")
        expect(page.get_by_role("region", name="Зачётная книжка").locator(".grade")).to_have_text("4")
        page.locator("button.profile-grade").click()
        details = page.get_by_role("dialog")
        details.get_by_label("Источник оценок").select_option(label="Импортированные оценки")
        expect(details.locator(".study-summary strong")).to_have_text("3,00")

    def test_profile_semester_compares_the_same_period_for_grades_and_absences(self):
        page = self.page
        marks = [{"date": "2026-11-16", "subject": "Физика", "label": str(value),
                  "teacher": "", "kind": "", "value": value}
                 for value in [5] * 19 + [4] * 20 + [3] * 8]
        marks += [
            {"date": "2026-11-17", "subject": "Физика", "label": "5", "teacher": "", "kind": "Экзамен", "value": 5},
            {"date": "2026-06-02", "subject": "Математика", "label": "2", "teacher": "", "kind": "", "value": 2},
        ]
        data = {"groups": [{"id": "local", "name": "Моя группа"}], "group": "local", "days": {},
                "mmisJournal": {"at": "2026-12-03T11:00:00Z", "complete": False, "loaded": 9, "total": 13,
                                "marks": marks, "attendanceDays": {
                                    "2026-11-16": {"total": 100, "duty": 15, "ok": 30, "so": 20},
                                    "2026-06-02": {"total": 10, "so": 5},
                                }}}
        page.evaluate('(data) => localStorage.setItem("diary.v1", JSON.stringify(data))', data)
        page.reload()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.get_by_role("button", name="Всё время")).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".average-value")).to_have_text("4,19")
        expect(page.locator(".profile-metrics dd").nth(1)).to_have_text("63,6%")
        page.get_by_role("button", name="Семестр", exact=True).click()
        expect(page.locator(".profile-period-caption")).to_have_text("1-й семестр · 2026–2027")
        expect(page.locator(".average-value")).to_have_text("4,23")
        expect(page.locator(".final-grade")).to_have_text("выходит «4»")
        expect(page.locator(".profile-metrics dd").nth(1)).to_have_text("65%")
        expect(page.locator(".profile-average .metric-note")).to_have_text("47 оценок · журналов 9 из 13")
        expect(page.locator(".grade-legend li")).to_have_text(["5 · 19 40%", "4 · 20 43%", "3 · 8 17%", "2 · 0 0%"])
        page.get_by_text("Как считается средний балл").click()
        expect(page.locator(".average-explain")).to_contain_text("199 ÷ 47 = 4,234")
        page.get_by_role("button", name="Год", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("4,23")
        page.reload()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.get_by_role("button", name="Год", exact=True)).to_have_attribute("aria-pressed", "true")

    def test_profile_subjects_show_averages_targets_and_filters(self):
        page = self.page
        mark = lambda day, subject, label, value=None, kind="": {
            "date": day, "subject": subject, "label": label, "teacher": "", "kind": kind,
            "value": value if value is not None else (int(label) if label.isdigit() else None)}
        marks = [
            *[mark("2026-11-10", "Математика", label) for label in ["4", "4", "3", "4", "4", "5", "4"]],
            *[mark("2026-11-11", "Основы автоматики", "3") for _ in range(4)],
            mark("2026-11-12", "Физика", "5/4"),
            mark("2026-11-12", "Физика", "5"),
            mark("2026-11-13", "Физика", "СО"),
            mark("2026-11-14", "История", "ОК"),
            mark("2026-11-15", "Математика", "5", kind="Экзамен"),
        ]
        data = {"groups": [{"id": "local", "name": "Моя группа"}], "group": "local", "days": {},
                "mmisJournal": {"at": "2026-12-03T11:00:00Z", "complete": True, "marks": marks,
                                "attendanceDays": {"2026-11-13": {"total": 2, "so": 1}}}}
        page.evaluate('(data) => localStorage.setItem("diary.v1", JSON.stringify(data))', data)
        page.reload()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("3,86")
        expect(page.locator(".profile-average .metric-note")).to_have_text("14 оценок · по предметам 3,89")
        cards = page.locator(".subject-card")
        expect(cards.locator(".subject-card-head strong")).to_have_text(
            ["Основы автоматики", "Математика", "Физика", "История"])
        expect(cards.locator(".subject-average")).to_have_text(["3,00", "4,00", "4,67", "—"])
        automatics = cards.filter(has_text="Основы автоматики")
        expect(automatics.locator(".subject-hint")).to_have_text("До «4» · +2 пятёрки или +4 четвёрки")
        expect(cards.filter(has_text="Математика").locator(".subject-hint")).to_have_text("До «5» · +7 пятёрок")
        physics = cards.filter(has_text="Физика")
        expect(physics.locator(".subject-hint")).to_have_text("Выходит «5»")
        expect(physics.locator(".mark-chip")).to_have_text(["5/4", "5"])
        expect(physics).to_contain_text("3 оценки · 1 проп.")
        page.get_by_role("button", name="Ниже 3,50").click()
        expect(cards).to_have_count(1)
        expect(cards).to_contain_text("Основы автоматики")
        page.get_by_role("button", name="Без оценок").click()
        expect(cards).to_have_text([re.compile("История")])
        page.get_by_role("button", name="Без оценок").click()
        page.get_by_label("Порядок предметов").select_option("high")
        expect(cards.locator(".subject-card-head strong").first).to_have_text("Физика")
        physics.click()
        details = page.get_by_role("dialog")
        expect(details.locator(".study-summary strong")).to_have_text("4,67")
        expect(details.locator(".study-summary .final-grade")).to_have_text("выходит «5»")
        expect(details.locator(".study-summary")).to_contain_text("За учебный год · 4,67 (3)")
        for width in (320, 1366):
            page.set_viewport_size({"width": width, "height": 800})
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_profile_average_falls_back_to_the_gradebook(self):
        page = self.page
        data = {"groups": [{"id": "local", "name": "Моя группа"}], "group": "local", "days": {},
                "mmisGrades": {"at": "2026-12-03T11:00:00Z", "average": "4,73", "subjects": [
                    {"subject": "Физика", "marks": [{"value": 5, "date": "2026-06-20"}, {"value": None, "label": "Зачёт"}]},
                    {"subject": "История", "marks": [{"value": 4, "date": "2026-01-20"}]},
                ]}}
        page.evaluate('(data) => localStorage.setItem("diary.v1", JSON.stringify(data))', data)
        page.reload()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("4,50")
        page.get_by_text("Как считается средний балл").click()
        expect(page.locator(".average-explain")).to_contain_text("Зачётная книжка ММИС.")
        expect(page.locator(".average-explain")).to_contain_text("Средний по зачётке · 4,73.")
        page.get_by_role("button", name="Семестр", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("—")
        expect(page.locator(".profile-average .metric-note")).to_have_text("Оценок пока нет")

    def test_flame_has_a_tier_for_300_days(self):
        page = self.page
        current = date(2026, 12, 3)
        history = {(current - timedelta(days=i)).isoformat(): {"total": 2} for i in range(1, 300)}
        page.evaluate("""(history) => localStorage.setItem("diary.v1", JSON.stringify({
            groups: [{id: "local", name: "Моя группа"}], group: "local", days: {},
            mmisJournal: {at: "2026-12-03T11:00:00Z", complete: true, marks: [],
                attendanceDays: {"2026-12-03": {total: 2}}, priorAttendanceDays: history}
        }))""", history)
        page.reload()
        flame = page.locator("#flame")
        expect(flame).to_have_attribute("data-tier", "diamond")
        expect(flame).to_have_text("300")
        flame.click()
        expect(page.get_by_text("300 дн. без СО · высший уровень")).to_be_visible()
        page.set_viewport_size({"width": 320, "height": 640})
        for screen in ("Расписание", "Поиск", "Профиль", "Настройки", "Главная"):
            page.get_by_role("button", name=screen, exact=True).click()
            expect(flame).to_have_text("300")
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_flame_keeps_its_streak_at_the_start_of_the_school_year(self):
        context = self.browser.new_context(service_workers="block", timezone_id="Europe/Berlin")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() {} };")
        page = context.new_page()
        page.clock.install(time="2026-08-31T21:15:00Z")
        scope = "d" * 64
        storage_key = "diary.mmis.v1." + scope
        previous = {
            "at": "2026-08-31T12:00:00Z", "complete": True, "marks": [],
            "attendanceDays": {f"2026-08-{day:02d}": {"total": 2} for day in range(24, 31)},
        }
        saved = {"mmisJournal": previous, "groups": [{"id": "local", "name": "Моя группа"}], "group": "local", "days": {}}
        page.add_init_script(f"localStorage.setItem({json.dumps(storage_key)}, {json.dumps(json.dumps(saved))});")
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "journal": True,
        }))
        attendance = {}
        page.route("**/api/mmis/journal", lambda route: route.fulfill(headers={"X-Diary-Account": scope}, json={
            "complete": True, "marks": [], "attendanceDays": attendance,
        }))
        page.goto(self.origin + "/docs/")
        page.wait_for_function(
            "(key) => JSON.parse(localStorage.getItem(key))?.mmisJournal?.at > '2026-08-31T21:00:00Z'",
            arg=storage_key,
        )
        flame = page.locator("#flame")
        expect(flame).to_have_text("7")
        expect(flame).to_have_attribute("data-tier", "warm")
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".profile-metric dd").nth(1)).to_have_text("—")
        flame.click()
        expect(page.locator("#flame-message")).to_contain_text("следующий цвет на 8-й день")
        self.assertTrue(flame.locator("svg").evaluate("(svg) => svg.getAnimations().length > 0"))

        page.clock.fast_forward(8 * 60 * 60_000)
        attendance["2026-09-01"] = {"total": 2, "duty": 1}
        page.evaluate("window.diaryMmisResume()")
        expect(flame).to_have_attribute("data-tier", "paused")
        expect(flame).to_have_text("7")
        expect(page.locator("#flame-message")).to_have_text("Твой огонёк потух, но не погас")
        self.assertEqual(flame.evaluate("(button) => getComputedStyle(button).getPropertyValue('--fire-base').trim()"), "#737984")

        attendance["2026-09-01"] = {"total": 2}
        page.clock.fast_forward(16 * 60_000)
        page.evaluate("window.diaryMmisResume()")
        expect(flame).to_have_attribute("data-tier", "rose")
        expect(flame).to_have_text("8")
        expect(page.locator("#flame-message")).to_contain_text("следующий цвет на 15-й день")

    def wait_for_visits(self, page, count=1):
        # The page CSP forbids eval, so wait_for_function cannot be used here.
        for _ in range(100):
            if page.evaluate("window.__visits.length") >= count:
                return
            page.wait_for_timeout(50)
        self.fail("No visit was reported")

    def test_visits_are_reported_with_the_student_name_and_group(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        page = context.new_page()
        page.add_init_script("""
            if (!localStorage.getItem("diary.stats.v1"))
                localStorage.setItem("diary.stats.v1", JSON.stringify({ url: "https://stats.test/v" }));
            window.__visits = [];
            navigator.sendBeacon = (url, data) => { data.text().then((text) => __visits.push({ url, body: JSON.parse(text) })); return true; };
        """)
        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)
        scope = "c" * 64
        page.route(self.origin + "/docs/", inject_account_page)
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "profileAverage": True,
        }))
        page.route("**/api/mmis/student", lambda route: route.fulfill(
            headers={"X-Diary-Account": scope}, json={"name": "Иванов Иван Иванович", "group": "ИС-21"}))
        page.goto(self.origin + "/docs/")
        rules = page.get_by_role("dialog", name="Правила Diary")
        expect(rules).to_contain_text("вы соглашаетесь с этими правилами")
        expect(rules.get_by_role("checkbox")).to_have_count(0)
        rules.get_by_role("button", name="Понятно").click()
        self.wait_for_visits(page)
        visit = page.evaluate("window.__visits[0]")
        self.assertEqual(visit["url"], "https://stats.test/v")
        body = visit["body"]
        self.assertRegex(body.pop("device"), r"^[0-9a-f-]{36}$")
        self.assertEqual(body, {"platform": "web", "version": "1.1.31", "name": "Иванов Иван Иванович", "group": "ИС-21"})
        device = page.evaluate("JSON.parse(localStorage.getItem('diary.stats.v1')).device")
        # Coming back within five minutes does not report another visit; the device id stays.
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(300)
        self.assertEqual(page.evaluate("window.__visits.length"), 1)
        page.reload()
        self.wait_for_visits(page)
        self.assertEqual(page.evaluate("window.__visits[0].body.device"), device)
        # The rules are shown once per account and stay available in Settings.
        expect(page.get_by_role("dialog", name="Правила Diary")).to_have_count(0)
        page.get_by_role("button", name="Настройки", exact=True).click()
        expect(page.get_by_text("Diary отмечает заходы")).to_be_visible()
        page.get_by_role("button", name="Правила Diary").click()
        expect(page.get_by_role("dialog", name="Правила Diary")).to_be_visible()

    def test_a_guest_visit_is_reported_without_a_name(self):
        page = self.page
        page.evaluate("""() => {
            localStorage.setItem("diary.stats.v1", JSON.stringify({ url: "https://stats.test/v" }));
            localStorage.setItem("diary.v1", JSON.stringify({ groups: [{ id: "local", name: "Моё расписание" }], group: "local", days: {} }));
        }""")
        page.add_init_script("""
            window.__visits = [];
            navigator.sendBeacon = (url, data) => { data.text().then((text) => __visits.push(JSON.parse(text))); return true; };
        """)
        page.reload()
        page.clock.run_for(5000)
        self.wait_for_visits(page)
        visit = page.evaluate("window.__visits[0]")
        # A personal schedule is not a group; a guest without a real EATK group reports none.
        self.assertEqual((visit["platform"], visit["name"], visit["group"]), ("web", "", ""))
        expect(page.get_by_role("dialog", name="Правила Diary")).to_have_count(0)
        page.evaluate("""() => {
            const stats = JSON.parse(localStorage.getItem("diary.stats.v1"));
            localStorage.setItem("diary.stats.v1", JSON.stringify({ url: stats.url, device: stats.device }));
            localStorage.setItem("diary.v1", JSON.stringify({ groups: [{ id: "g1", name: "б2-24" }], group: "g1", days: {} }));
        }""")
        page.reload()
        page.clock.run_for(5000)
        self.wait_for_visits(page)
        self.assertEqual(page.evaluate("window.__visits[0].group"), "Б2-24")

    def test_owner_can_open_the_admin_panel(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce",
                                           viewport={"width": 320, "height": 640})
        self.addCleanup(context.close)
        page = context.new_page()
        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)
        owner = False
        page.route(self.origin + "/docs/", inject_account_page)
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": "a" * 64, "admin": owner,
        }))
        page.route("**/api/diary/admin", lambda route: route.fulfill(json={
            "startedAt": "2026-12-03T11:00:00Z", "active": 2, "logins": 2, "requests": 3, "errors": 1,
            "events": [{"kind": "gradebook", "status": 502, "ms": 24, "at": "2026-12-03T11:00:00Z"}],
        }))
        page.goto(self.origin + "/docs/")
        page.get_by_role("button", name="Настройки", exact=True).click()
        expect(page.get_by_role("button", name="Админ-панель")).to_have_count(0)
        owner = True
        page.reload()
        page.get_by_role("button", name="Настройки", exact=True).click()
        page.get_by_role("button", name="Админ-панель").click()
        dialog = page.get_by_role("dialog", name="Админ-панель Diary")
        expect(dialog.get_by_text("Активные аккаунты")).to_be_visible()
        expect(dialog.get_by_text("502")).to_be_visible()
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        def inject_admin_page(route):
            original = route.fetch(url=self.origin + "/docs/")
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">'
                                                        '<meta name="diary-entry" content="admin">')
            route.fulfill(response=original, body=body)
        page.route(self.origin + "/docs/admin", inject_admin_page)
        page.goto(self.origin + "/docs/admin")
        expect(dialog.get_by_text("Активные аккаунты")).to_be_visible()

    def test_account_ui_keeps_imports_with_the_signed_in_student(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        account = {"scope": "a" * 64, "grades_available": True}
        grade_requests = []

        def inject_account_page(route):
            original = route.fetch()
            html = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="enabled">')
            route.fulfill(response=original, body=html)

        def session(route):
            if account["scope"]:
                route.fulfill(json={"connected": True, "scope": account["scope"], "name": "Учебное заведение", "csv": True, "grades": True})
            else:
                route.fulfill(json={"connected": False, "providers": [{"id": "test", "name": "Учебное заведение"}]})

        def logout(route):
            account["scope"] = ""
            route.fulfill(status=204, body="")

        def grades(route):
            scope = account["scope"]
            grade_requests.append(scope)
            if not account["grades_available"]:
                route.abort()
                return
            route.fulfill(
                headers={"X-Diary-Account": scope},
                json={"subjects": [{"subject": "Физика", "marks": [
                    {"value": 2 if scope.startswith("a") else 5,
                     "date": "2026-12-03", "kind": "Практика"},
                ]}]},
            )

        page.route(self.origin + "/docs/**", inject_account_page)
        page.route(self.origin + "/api/mmis/session", session)
        page.route(self.origin + "/auth/mmis/logout", logout)
        page.route(self.origin + "/api/mmis/csv", lambda route: route.fulfill(
            headers={"X-Diary-Account": "a" * 64},
            content_type="text/csv; charset=utf-8",
            body=CSV,
        ))
        page.route(self.origin + "/api/mmis/grades", grades)
        page.goto(self.origin + "/docs/?mmis=account")
        expect(page.get_by_role("dialog", name="Аккаунт MMIS")).to_be_visible()
        expect(page).to_have_url(self.origin + "/docs/")
        page.wait_for_function(
            "(scope) => JSON.parse(localStorage.getItem('diary.mmis.v1.' + scope))?.mmisGrades",
            arg=account["scope"],
        )
        page.get_by_role("button", name="Получить данные").click()
        page.get_by_role("button", name="Синхронизировать", exact=True).click()
        expect(page.get_by_role("button", name="Тест-101")).to_be_visible()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".profile-grade .grade.red")).to_have_text("2")
        self.assertEqual(grade_requests, ["a" * 64])
        page.get_by_role("button", name="Настройки", exact=True).click()
        page.get_by_role("button", name="Аккаунт MMIS").click()
        page.get_by_role("button", name="Выйти из Diary").click()
        expect(page.get_by_role("link", name="Учебное заведение")).to_have_attribute(
            "href", "/auth/mmis/start?provider=test"
        )
        page.get_by_role("button", name="Закрыть", exact=True).click()
        page.get_by_role("button", name="Главная", exact=True).click()
        expect(page.get_by_role("button", name="Моё расписание")).to_be_visible()
        account["scope"] = "b" * 64
        page.reload()
        expect(page.get_by_role("button", name="Моё расписание")).to_be_visible()
        expect(page.get_by_text("Тест-101", exact=True)).to_have_count(0)
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".profile-grade .grade")).to_have_text("5")
        self.assertEqual(grade_requests, ["a" * 64, "b" * 64])
        account["scope"] = "a" * 64
        account["grades_available"] = False
        with page.expect_event("requestfailed", predicate=lambda request: request.url.endswith("/api/mmis/grades")):
            page.reload()
        expect(page.get_by_role("button", name="Тест-101")).to_be_visible()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".profile-grade .grade.red")).to_have_text("2")
    def test_connected_web_profile_and_schedule_use_the_account_copy(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        scope = "e" * 64

        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)

        page.route(self.origin + "/docs/", inject_account_page)
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "name": "ЕАТК", "grades": True, "profileAverage": True,
            "schedule": True, "journal": True, "journalHistory": True,
        }))
        headers = {"X-Diary-Account": scope}
        page.route("**/api/mmis/schedule", lambda route: route.fulfill(headers=headers, json={
            "group": "Моя учебная группа",
            "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "История", "room": "237"},
                {"date": "2026-12-03", "number": 1, "name": "Экономика", "room": "238"},
                {"date": "2026-12-04", "number": 1, "name": "История"},
                {"date": "2026-12-05", "number": 1, "name": "История", "topic": "Дифф. зачёт"},
                {"date": "2027-02-01", "number": 1, "name": "История"},
            ],
            "calendarEvents": [
                {"date": "2026-12-06", "name": "История (Экзамен)", "start": "10:00", "room": "237"},
                {"date": "2026-12-07", "name": "День открытых дверей"},
            ],
        }))
        gradebook_value = 4
        official_average = "4,73"
        page.route("**/api/mmis/grades", lambda route: route.fulfill(headers=headers, json={
            "average": official_average,
            "subjects": [{"subject": "История", "marks": [
                {"value": gradebook_value, "date": "2026-12-03", "course": 2, "semester": 3}]},
                         {"subject": "Физика", "marks": [{"value": None, "label": "Зачёт"}]}],
        }))
        attendance = {"2026-12-03": {"total": 2}}
        journal = {
            "complete": True, "marks": [
                {"subject": "История", "label": "5", "value": 5, "teacher": "", "kind": "", "date": "2026-12-03"},
                {"subject": "История", "label": "2", "value": 2, "teacher": "", "kind": "", "date": "2026-12-02"},
                {"subject": "История", "label": "2", "value": 2, "teacher": "", "kind": "", "date": "2026-12-01"},
                {"subject": "История", "label": "5", "value": 5, "teacher": "", "kind": "Экзамен", "date": "2026-12-02"},
                {"subject": "История", "label": "СО", "attendance": True, "teacher": "", "kind": "", "date": "2026-12-02"},
            ], "attendanceDays": attendance,
        }
        pending_journal = []

        def send_journal(route):
            route.fulfill(headers=headers, json=journal)

        page.route("**/api/mmis/journal", lambda route: send_journal(route) if pending_journal else pending_journal.append(route))
        page.route("**/api/mmis/journal/*", lambda route: route.fulfill(headers=headers, json={
            "complete": True,
            "marks": [
                {"subject": "Математика", "label": "5", "value": 5, "teacher": "", "kind": "", "date": "2025-11-17"},
                {"subject": "Математика", "label": "4", "value": 4, "teacher": "", "kind": "", "date": "2025-11-18"},
                {"subject": "Математика", "label": "5", "value": 5, "teacher": "", "kind": "Зачёт", "date": "2025-11-19"},
            ] if route.request.url.endswith("/2025") else [],
        }))
        page.goto(self.origin + "/docs/")
        expect(page.get_by_role("button", name="Моя учебная группа")).to_be_visible()
        expect(page.locator(".lesson")).to_contain_text("История")
        page.locator("button.lesson").click()
        details = page.get_by_role("dialog")
        expect(details.locator(".study-marks .grade")).not_to_contain_text("5")
        self.assertEqual(len(pending_journal), 1)
        send_journal(pending_journal[0])
        expect(details.locator(".study-marks .grade")).to_have_text(["5", "2", "2"])
        details.get_by_role("button", name="Закрыть").click()
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("3,60")
        expect(page.locator(".profile-average .metric-note")).to_have_text("5 оценок · по предметам 3,75")
        expect(page.get_by_text("2 курс, 3 семестр", exact=False)).to_be_visible()
        expect(page.locator(".profile-grade .grade")).to_have_text(["4", "Зачёт"])
        expect(page.locator("#flame")).to_have_text("1")
        for width, height in [(320, 640), (430, 932), (768, 1024), (1366, 768)]:
            page.set_viewport_size({"width": width, "height": height})
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            expect(page.locator("#flame")).to_be_visible()
        page.get_by_role("button", name="Расписание", exact=True).click()
        expect(page.get_by_text("Источник · Расписание ММИС")).to_have_count(0)
        expect(page.locator(".lesson .grade")).to_have_text("5")
        expect(page.locator('[data-date="2026-12-05"].control-day')).to_have_count(1)
        expect(page.locator('[data-date="2026-12-06"][aria-label*="экзамен"]')).to_have_count(1)
        page.locator('[data-date="2026-12-06"]').click()
        expect(page.locator(".control-event")).to_contain_text("Экзамен")
        expect(page.get_by_text("Нет пар", exact=True)).to_have_count(0)
        page.locator('[data-date="2026-12-03"]').click()
        page.set_viewport_size({"width": 320, "height": 640})
        page.locator("button.lesson").click()
        details = page.get_by_role("dialog")
        self.assertTrue(details.evaluate("(el) => el.scrollWidth <= el.clientWidth"))
        expect(details.locator(".study-summary strong")).to_have_text("3,00")
        expect(details.locator(".study-term strong").first).to_have_text("2")
        expect(details.locator(".study-term")).to_contain_text("Зачёт")
        expect(details.locator(".study-marks .grade")).to_have_text(["5", "2", "2"])
        expect(details.locator(".study-forecast-results strong")).to_have_text(["Не хватит", "3"])
        details.get_by_label("Целевой средний балл").select_option("3.5")
        expect(details.locator(".study-forecast-results strong")).to_have_text(["3", "1"])
        details.get_by_label("Источник оценок").select_option("1")
        expect(details.locator(".study-summary strong")).to_have_text("4,00")
        expect(details.get_by_label("Целевой средний балл")).to_have_count(0)
        details.get_by_role("button", name="Спросить помощника").click()
        self.assertTrue(details.evaluate("(el) => el.scrollWidth <= el.clientWidth"))
        details.get_by_label("Сообщение").fill("Сколько пятёрок до 4?")
        details.get_by_role("button", name="Отправить").click()
        expect(details.get_by_role("log")).to_contain_text("Пятёрки · 3")
        details.get_by_label("Сообщение").fill("А четвёрок?")
        details.get_by_role("button", name="Отправить").click()
        expect(details.get_by_role("log")).to_contain_text("Четвёрки · одних таких оценок не хватит")
        details.get_by_label("Сообщение").fill("Сколько пятёрок до 6?")
        details.get_by_role("button", name="Отправить").click()
        expect(details.get_by_role("log")).to_contain_text("Выбери цель от 2 до 5.")
        details.get_by_label("Сообщение").fill("Сколько у меня пятёрок?")
        details.get_by_role("button", name="Отправить").click()
        expect(details.get_by_role("log").locator("p").last).to_contain_text("Пятёрки · 1")
        details.get_by_role("button", name="Назад").click()
        details.get_by_role("button", name="Закрыть").click()
        page.get_by_role("button", name="Профиль", exact=True).click()
        page.get_by_label("Дисциплина").select_option("История")
        expect(page.locator(".profile-grade .grade")).to_have_text(["4"])
        gradebook_value = 3
        official_average = "4,67"
        page.get_by_role("button", name="Обновить", exact=True).click()
        expect(page.locator(".profile-grade .grade")).to_have_text(["3"])
        expect(page.locator(".average-value")).to_have_text("3,60")
        expect(page.get_by_role("button", name="Весь журнал")).to_have_count(0)
        attendance["2026-12-03"]["so"] = 1
        page.clock.fast_forward(16 * 60_000)
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(page.locator("#flame")).to_have_text("0")
        expect(page.locator(".profile-metric dd").nth(1)).to_have_text("50%")

    def test_hosted_browser_asks_for_login_only_when_signed_out(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        connected = False
        initial_request = []

        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)

        def session(route):
            if not initial_request:
                initial_request.append(route)
                return
            route.fulfill(json={"connected": True, "scope": "a" * 64, "grades": False}
                if connected else {"connected": False, "providers": [{"id": "eatk", "name": "ЕАТК"}]})

        context.route(self.origin + "/docs/**", inject_account_page)
        context.route("**/api/mmis/session", session)
        context.add_init_script('localStorage.setItem("diary.web.guest", "yes");')
        page = context.new_page()
        with page.expect_request("**/api/mmis/session"):
            page.goto(self.origin + "/docs/")
        entry = page.get_by_role("dialog", name="Вход в Diary")
        expect(entry).to_be_visible()
        expect(entry.get_by_role("link", name="Войти в ММИС")).to_have_attribute("href", "/auth/mmis/start?provider=eatk")
        # A cold-start request may still be pending when the sign-in choice opens.
        self.assertEqual(len(initial_request), 1)
        expect(entry.get_by_role("button", name="Продолжить без аккаунта")).to_have_count(0)
        initial_request[0].fulfill(json={"connected": False, "providers": [{"id": "eatk", "name": "ЕАТК"}]})
        expect(entry).to_be_visible()
        with page.expect_response("**/api/mmis/session"):
            page.reload()
        expect(entry).to_be_visible()

        connected = True
        page.close()
        reopened = context.new_page()
        with reopened.expect_response("**/api/mmis/session"):
            reopened.goto(self.origin + "/docs/?mmis=account")
        expect(reopened).to_have_url(self.origin + "/docs/")
        expect(reopened.get_by_role("heading", name="Дневник")).to_be_visible()
        expect(reopened.locator("#modal")).to_be_hidden()

    def test_android_schedule_counts_and_links_only_unambiguous_marks(self):
        context = self.browser.new_context(service_workers="block")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() {} };")
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        scope = "e" * 64
        account_headers = {"X-Diary-Account": scope}
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "name": "ЕАТК", "schedule": True, "grades": False,
        }))
        page.route("**/api/mmis/schedule", lambda route: route.fulfill(headers=account_headers, json={
            "group": "Группа ЕАТК", "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "Пр. Физика"},
                {"date": "2026-12-03", "number": 1, "name": "Пр. Физика"},
                {"date": "2026-12-03", "number": 2, "name": "История"},
                {"date": "2026-12-03", "number": 3, "name": "История"},
                {"date": "2026-12-05", "number": 2, "name": "Химия"},
            ],
        }))
        page.route("**/api/mmis/journal", lambda route: route.fulfill(headers=account_headers, json={
            "complete": True, "marks": [
                {"date": "2026-12-03", "subject": "Физика", "teacher": "", "kind": "", "label": "5"},
                {"date": "2026-12-03", "subject": "История", "teacher": "", "kind": "", "label": "4"},
            ],
        }))
        page.goto(self.origin + "/docs/")
        expect(page.get_by_role("button", name="Группа ЕАТК")).to_be_visible()
        expect(page.get_by_role("button", name="Добавить пару")).to_have_count(0)
        expect(page.get_by_role("button", name="Вся неделя")).to_be_visible()
        expect(page.locator(".lesson").filter(has_text="Физика").locator(".grade")).to_have_text("5")
        expect(page.locator(".lesson").filter(has_text="История").locator(".grade")).to_have_text(["—", "—"])
        expect(page.get_by_role("button", name="Журнал занятий")).to_have_count(0)
        page.get_by_role("button", name="Вся неделя").click()
        expect(page.get_by_role("button", name="Добавить пару")).to_have_count(0)
        expect(page.locator('[data-date="2026-12-04"].off .pair-count')).to_have_text("0")
        expect(page.locator('[data-date="2026-12-05"].short .pair-count')).to_have_text("1")
        expect(page.locator('[data-date="2026-12-03"] .pair-count')).to_have_text("3")

    def test_android_profile_streak_and_schedule_search(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() {} };")
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        scope = "f" * 64
        account_headers = {"X-Diary-Account": scope}
        attendance = {(date(2026, 11, 25) + timedelta(days=i)).isoformat(): {"total": 4} for i in range(8)}
        attendance["2026-11-24"] = {"total": 4, "so": 1}
        attendance["2026-11-25"]["ok"] = 1
        attendance["2026-12-03"] = {"total": 4, "duty": 2}
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "schedule": True, "grades": True,
        }))
        page.route("**/api/mmis/grades", lambda route: route.fulfill(status=502))
        page.route("**/api/mmis/schedule", lambda route: route.fulfill(headers=account_headers, json={
            "group": "Моя группа", "lessons": [{"date": "2026-12-03", "number": 1, "name": "Физика"}],
        }))
        page.route("**/api/mmis/journal", lambda route: route.fulfill(headers=account_headers, json={
            "complete": False, "loaded": 9, "total": 10, "attendanceDays": attendance,
            "marks": [
                {"date": "2026-12-03", "subject": "Физика", "teacher": "", "kind": "", "label": "Д"},
                {"date": "2026-12-02", "subject": "Физика", "teacher": "", "kind": "", "label": "5"},
                {"date": "2026-12-01", "subject": "История", "teacher": "", "kind": "", "label": "4"},
            ],
        }))
        names = {"group": "Другая группа", "teacher": "Преподаватель 17", "room": "Кабинет 17"}

        def catalog(route):
            kind = route.request.url.rsplit("/", 1)[-1]
            route.fulfill(json={"items": [{"id": 17, "source": kind, "name": names[kind]}]})

        page.route("**/api/mmis/catalog/*", catalog)
        page.route("**/api/mmis/view/room/17", lambda route: route.fulfill(headers=account_headers, json={
            "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "Физика", "group": "Другая группа"},
                {"date": "2026-12-03", "number": 1, "name": "Химия", "group": "Третья группа"},
            ],
        }))
        page.goto(self.origin + "/docs/")
        flame = page.locator("#flame")
        expect(flame).to_have_attribute("data-tier", "paused")
        expect(flame).to_have_text("8")
        page.get_by_role("button", name="Профиль", exact=True).click()
        expect(page.locator(".average-value")).to_have_text("4,50")
        expect(page.locator(".profile-metric dd").nth(1)).to_contain_text("10%")
        expect(page.locator(".profile-metric dd").nth(2)).to_contain_text("1")
        expect(page.get_by_role("heading", name="Оценки за занятия")).to_be_visible()
        expect(page.get_by_role("heading", name="Зачётная книжка")).to_have_count(0)
        expect(page.get_by_text("ММИС не отдал зачётку.", exact=False)).to_be_visible()
        expect(page.locator(".profile-grade .grade")).to_have_text(["5", "4"])
        expect(page.get_by_text("по доступным данным", exact=False)).to_be_visible()
        flame.click()
        expect(page.get_by_text("Твой огонёк потух, но не погас")).to_be_visible()
        page.get_by_role("button", name="Поиск", exact=True).click()
        expect(page.get_by_role("button", name="Другая группа")).to_be_visible()
        page.get_by_role("button", name="Преподаватели", exact=True).click()
        expect(page.get_by_role("button", name="Преподаватель 17")).to_be_visible()
        page.get_by_role("button", name="Аудитории", exact=True).click()
        page.get_by_role("searchbox").fill("99")
        expect(page.get_by_text("Ничего не найдено.")).to_be_visible()
        page.get_by_role("searchbox").fill("17")
        page.get_by_role("button", name="Кабинет 17", exact=True).click()
        expect(page.locator(".lesson")).to_have_count(2)
        expect(page.locator(".lesson .grade")).to_have_count(0)
        expect(flame).to_have_text("8")
        page.get_by_role("button", name="Следующая неделя").click()
        expect(page.get_by_text("Расписание на эту дату недоступно")).to_be_visible()
        page.get_by_role("button", name="Моё расписание", exact=True).click()
        expect(page.locator(".lesson")).to_have_count(1)
        expect(page.locator(".lesson .grade")).to_have_text("Д")
        self.assertEqual(page.evaluate("getComputedStyle(document.documentElement).scrollbarWidth"), "none")
        attendance["2026-12-03"] = {"total": 4}
        for i in range(2):
            page.evaluate("(scope) => localStorage.removeItem('diary.mmis.v1.' + scope)", scope)
            page.reload()
            if i == 0:
                expect(flame).to_have_attribute("data-tier", "rose")
                attendance["2026-12-03"]["so"] = 1
            else:
                expect(flame).to_have_attribute("data-tier", "idle")
                expect(flame).to_have_text("0")

    def test_android_resume_reuses_fresh_data_and_manual_refresh_still_works(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() {} };")
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        scope = "b" * 64
        requests = []
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "schedule": True, "grades": False,
        }))

        def reply(route):
            section = route.request.url.rsplit("/", 1)[-1]
            requests.append(section)
            data = {
                "schedule": {"group": "Моя группа", "lessons": [
                    {"date": "2026-12-03", "number": 1, "name": "Физика"},
                ]},
                "journal": {"complete": True, "marks": [], "attendanceDays": {}, "attendanceVersion": 2},
            }
            route.fulfill(headers={"X-Diary-Account": scope}, json=data[section])

        page.route("**/api/mmis/schedule", reply)
        page.route("**/api/mmis/journal", reply)
        page.goto(self.origin + "/docs/")
        page.wait_for_function("""(scope) => {
            const stored = JSON.parse(localStorage.getItem('diary.mmis.v1.' + scope));
            return stored?.mmisSchedule && stored?.mmisJournal;
        }""", arg=scope)
        expect(page.get_by_role("button", name="Моя группа")).to_be_visible()
        page.evaluate("window.diaryMmisResume()")
        self.assertCountEqual(requests, ["schedule", "journal"])

        page.clock.fast_forward(6 * 60_000)
        with page.expect_response("**/api/mmis/schedule"):
            page.evaluate("window.diaryMmisResume()")
        self.assertEqual(requests.count("journal"), 1)

        page.clock.fast_forward(10 * 60_000)
        with page.expect_response("**/api/mmis/journal"):
            page.evaluate("window.diaryMmisResume()")
        self.assertEqual(requests.count("journal"), 2)
        page.clock.fast_forward(24 * 60 * 60_000)
        page.evaluate("window.diaryMmisResume()")
        expect(page.locator(".date-summary strong")).to_contain_text("4 декабря")

    def test_import_grades_without_an_mmis_account(self):
        context = self.browser.new_context(service_workers="block")
        self.addCleanup(context.close)
        page = context.new_page()
        page.goto(self.origin + "/docs/")
        page.get_by_role("button", name="Настройки", exact=True).click()
        page.get_by_role("button", name="Импорт оценок").click()
        page.get_by_label("Файл оценок").set_input_files({
            "name": "marks.csv", "mimeType": "text/csv",
            "buffer": "Предмет;Оценка;Дата;Преподаватель\nФизика;2;03.12.2026;Иванова Анна\nФизика;—;;\n".encode(),
        })
        page.get_by_role("button", name="Проверить", exact=True).click()
        expect(page.get_by_text("Оценок и прочерков · 2")).to_be_visible()
        page.get_by_role("button", name="Сохранить оценки").click()
        dialog = page.get_by_role("dialog", name="Импортированные оценки")
        expect(dialog.locator(".grade.red")).to_have_text("2")
        expect(dialog.locator(".grade.blue")).to_have_text("—")
        page.reload()
        page.get_by_role("button", name="Настройки", exact=True).click()
        page.get_by_role("button", name="Импортированные оценки").click()
        expect(dialog.get_by_text("Иванова Анна")).to_be_visible()
        page.get_by_role("button", name="Закрыть", exact=True).click()
        page.get_by_role("button", name="Импорт оценок").click()
        page.get_by_label("Файл оценок").set_input_files({
            "name": "marks.json", "mimeType": "application/json",
            "buffer": b'{"subjects":[{"subject":"History","marks":[{"value":5}]}]}',
        })
        page.get_by_role("button", name="Проверить", exact=True).click()
        expect(page.get_by_text("Этот файл заменит предыдущую импортированную ведомость.")).to_be_visible()
        page.get_by_role("button", name="Сохранить оценки").click()
        expect(dialog.locator(".grade-mm")).to_have_text("5")

    def test_the_week_can_be_copied_as_text_in_the_browser(self):
        page = self.page
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.origin)
        page.evaluate("""(days) => localStorage.setItem("diary.v1", JSON.stringify({
            groups: [{id: "g1", name: "ИС-21"}], group: "g1", days
        }))""", {
            "g1@2026-11-30": [{"name": "Физика", "room": "305", "teacher": "Петров П. П."}],
            "g1@2026-12-01": [], "g1@2026-12-02": [],
            "g1@2026-12-03": [{"name": "Математика"}, {"free": True}, {"name": "История", "room": "210"}],
            "g1@2026-12-04": [],
        })
        page.reload()
        page.get_by_role("button", name="Вся неделя").click()
        page.get_by_role("button", name="Расписание недели текстом").click()
        dialog = page.get_by_role("dialog", name="Неделя текстом")
        text = dialog.get_by_role("textbox", name="Расписание недели текстом")
        expect(text).to_have_value(
            "ИС-21 · 30 ноября — 4 декабря\n\n"
            "Понедельник, 30 ноября\n1. Физика, каб. 305\n\n"
            "Вторник, 1 декабря\nНет пар\n\nСреда, 2 декабря\nНет пар\n\n"
            "Четверг, 3 декабря\n1. Математика\n3. История, каб. 210\n\n"
            "Пятница, 4 декабря\nНет пар\n\n"
            "Расписание из Diary: https://diary-mmis.onrender.com/")
        dialog.get_by_role("checkbox", name="Преподаватели").check()
        dialog.get_by_role("checkbox", name="Ссылка на Diary").uncheck()
        expect(text).to_have_value(re.compile(r"1\. Физика, каб\. 305, Петров П\. П\."))
        self.assertNotIn("diary-mmis.onrender.com", text.input_value())
        dialog.get_by_role("button", name="Скопировать").click()
        expect(dialog.get_by_role("status")).to_have_text("Скопировано — вставь в чат.")
        # Windows keeps clipboard line breaks as CRLF.
        copied = page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n")
        self.assertEqual(copied, text.input_value())
        dialog.get_by_role("button", name="Закрыть").click()
        page.get_by_role("button", name="Следующая неделя").click()
        page.get_by_role("button", name="Расписание недели текстом").click()
        expect(dialog.get_by_role("textbox")).to_have_value("На эту неделю расписания нет.")
        expect(dialog.get_by_role("button", name="Скопировать")).to_be_disabled()
        for width in (320, 390):
            page.set_viewport_size({"width": width, "height": 700})
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_android_offers_notifications_and_shares_the_week(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        context.add_init_script("""window.notifyRequests = [];
            window.notifyState = sessionStorage.getItem("notifyState") || "permission";
            window.DiaryAndroid = {
                signInMmis() {},
                copyText(text) { window.copied = text; return true; },
                shareText(text) { window.shared = text; },
                notificationState() { return window.notifyState; },
                setNotifications(enabled) {
                    window.notifyRequests.push(enabled);
                    window.notifyState = enabled ? "on" : "off";
                    sessionStorage.setItem("notifyState", window.notifyState);
                    setTimeout(() => window.diaryNotificationsChanged(window.notifyState));
                },
            };""")
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        scope = "f" * 64
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "schedule": True, "grades": False,
        }))
        page.route("**/api/mmis/schedule", lambda route: route.fulfill(headers={"X-Diary-Account": scope}, json={
            "group": "ИС-21", "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "Физика", "room": "123",
                 "start": "08:40", "end": "10:10", "teacher": "Петров П. П."},
                {"date": "2026-12-05", "number": 2, "name": "История"},
            ],
        }))
        page.route("**/api/mmis/journal", lambda route: route.fulfill(headers={"X-Diary-Account": scope}, json={
            "complete": True, "marks": [], "attendanceDays": {},
        }))
        page.goto(self.origin + "/docs/")
        offer = page.get_by_role("dialog", name="Уведомления")
        expect(offer).to_contain_text("новая оценка")
        offer.get_by_role("button", name="Включить").click()
        expect(page.locator("#toast")).to_have_text("Уведомления включены")
        self.assertEqual(page.evaluate("window.notifyRequests"), [True])
        # The offer is made once per account.
        page.evaluate("sessionStorage.setItem('notifyState', 'permission')")
        page.reload()
        expect(page.get_by_role("button", name="ИС-21")).to_be_visible()
        page.wait_for_timeout(600)
        expect(page.get_by_role("dialog", name="Уведомления")).to_have_count(0)

        page.get_by_role("button", name="Настройки", exact=True).click()
        switch = page.get_by_role("switch", name="Новые оценки и замены")
        expect(switch).to_have_attribute("aria-checked", "false")
        expect(page.get_by_text("Нажми на переключатель и разреши уведомления.")).to_be_visible()
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "true")
        expect(page.get_by_text("раз в 2 часа")).to_be_visible()
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "false")
        self.assertEqual(page.evaluate("window.notifyRequests"), [True, False])

        page.get_by_role("button", name="Назад", exact=True).click()
        page.get_by_role("button", name="Вся неделя").click()
        page.get_by_role("button", name="Расписание недели текстом").click()
        dialog = page.get_by_role("dialog", name="Неделя текстом")
        value = dialog.get_by_role("textbox").input_value()
        self.assertIn("Четверг, 3 декабря\n1. 08:40–10:10 Физика, каб. 123", value)
        self.assertIn("Суббота, 5 декабря\n2. История", value)
        dialog.get_by_role("button", name="Скопировать").click()
        expect(dialog.get_by_role("status")).to_have_text("Скопировано — вставь в чат.")
        self.assertEqual(page.evaluate("window.copied"), value)
        dialog.get_by_role("button", name="Отправить").click()
        self.assertEqual(page.evaluate("window.shared"), value)
    def test_hosted_search_opens_any_mmis_schedule(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)
        scope = "c" * 64
        account_headers = {"X-Diary-Account": scope}

        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)

        def catalog(route):
            kind = route.request.url.rsplit("/", 1)[-1]
            items = {"group": [
                {"id": 77, "source": "group", "name": "ИС-22", "detail": "ИТ · 1 курс"},
                {"id": 5, "source": "group", "name": "ПК-11", "detail": "ИТ · 1 курс"},
            ], "teacher": [
                {"id": 17, "source": "prepod", "name": "Иванова Е. В."},
            ], "room": [
                {"id": 5, "source": "room", "name": "305"},
            ]}[kind]
            route.fulfill(json={"items": items})

        def session(route):
            route.fulfill(json={"connected": True, "scope": scope, "schedule": True,
                                "grades": False, "journal": True, "name": "ЕАТК"})

        context.route(self.origin + "/docs/", inject_account_page)
        context.route("**/api/mmis/session", session)
        context.route("**/api/mmis/catalog/*", catalog)
        context.route("**/api/mmis/schedule", lambda route: route.fulfill(headers=account_headers, json={
            "group": "ИС-21", "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "Физика", "room": "123"},
            ],
        }))
        context.route("**/api/mmis/journal", lambda route: route.fulfill(headers=account_headers, json={
            "complete": True, "marks": [], "attendanceDays": {},
        }))
        # Mark rules as seen so the rules dialog does not cover the search results.
        # Also mark the browser as previously signed in so the entry modal is skipped.
        context.add_init_script(
            'localStorage.setItem("diary.stats.v1", JSON.stringify({ rules: ["%s"] }));'
            'localStorage.setItem("diary.web.signed-in", "yes");' % scope
        )
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        opened = []

        def view(route):
            kind = route.request.url.split("/view/")[1].split("/")[0]
            opened.append(f"{kind}:{route.request.url.rsplit('/', 1)[-1]}")
            route.fulfill(headers=account_headers, json={
                "group": "ИС-22" if kind == "group" else "",
                "lessons": [
                    {"date": "2026-12-03", "number": 2, "name": "Химия", "room": "305",
                     "teacher": "Иванова Е. В."},
                    {"date": "2026-12-04", "number": 1, "name": "Математика"},
                ],
            })

        page.route("**/api/mmis/view/**", view)
        page.goto(self.origin + "/docs/")
        expect(page.get_by_role("button", name="ИС-21")).to_be_visible()
        expect(page.locator("#modal")).to_be_hidden()
        page.get_by_role("button", name="Поиск", exact=True).click()
        expect(page.get_by_role("button", name="ИС-22")).to_be_visible(timeout=20000)
        expect(page.get_by_text("ИТ · 1 курс").first).to_be_visible()
        page.get_by_role("searchbox").fill("ис-2")
        expect(page.get_by_role("button", name="ИС-22")).to_be_visible()
        expect(page.get_by_role("button", name="ПК-11")).to_have_count(0)
        page.get_by_role("searchbox").fill("")
        page.get_by_role("button", name="ИС-22").first.click()
        expect(page.locator(".lesson").first).to_contain_text("Химия")
        expect(page.get_by_role("button", name="Моё расписание", exact=True)).to_be_visible()
        page.get_by_role("button", name="Поиск", exact=True).click()
        page.get_by_role("button", name="Преподаватели", exact=True).click()
        expect(page.get_by_role("button", name="Иванова Е. В.")).to_be_visible()
        page.get_by_role("button", name="Иванова Е. В.", exact=True).click()
        expect(page.locator(".lesson").first).to_contain_text("Химия")
        page.get_by_role("button", name="Поиск", exact=True).click()
        page.get_by_role("button", name="Аудитории", exact=True).click()
        expect(page.get_by_role("button", name="305")).to_be_visible()
        page.get_by_role("button", name="305", exact=True).click()
        expect(page.locator(".lesson").first).to_contain_text("Химия")
        self.assertEqual(opened, ["group:77", "prepod:17", "room:5"])
        self.assertEqual(self.errors, [])

    def test_hosted_guest_cannot_open_an_mmis_schedule(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce")
        self.addCleanup(context.close)

        def inject_account_page(route):
            original = route.fetch()
            body = original.text().replace("<head>", '<head><meta name="diary-mmis-account" content="hosted">')
            route.fulfill(response=original, body=body)

        def session(route):
            route.fulfill(json={"connected": False, "providers": [{"id": "eatk", "name": "ЕАТК"}]})

        def catalog(route):
            kind = route.request.url.rsplit("/", 1)[-1]
            route.fulfill(json={"items": [
                {"id": 77, "source": "group", "name": "ИС-22", "detail": "ИТ · 1 курс"}]})

        context.route(self.origin + "/docs/", inject_account_page)
        context.route("**/api/mmis/session", session)
        context.route("**/api/mmis/catalog/*", catalog)
        context.route("**/api/mmis/view/**", lambda route: route.fulfill(
            status=401, body="Войди через ММИС.", content_type="text/plain; charset=utf-8"))
        page = context.new_page()
        page.clock.install(time="2026-12-03T11:00:00Z")
        context.add_init_script('localStorage.setItem("diary.web.guest", "yes");')
        page.goto(self.origin + "/docs/")
        # A guest sees the sign-in choice first; close it to reach the search tab.
        expect(page.get_by_role("dialog", name="Вход в Diary")).to_be_visible()
        page.evaluate("document.getElementById('modal').close()")
        page.get_by_role("button", name="Поиск", exact=True).click()
        expect(page.get_by_role("button", name="ИС-22")).to_be_visible(timeout=20000)
        page.get_by_role("button", name="ИС-22").first.click()
        expect(page.get_by_text("Войди в ММИС, чтобы открыть это расписание.")).to_be_visible()
        expect(page.get_by_role("button", name="Аккаунт ММИС")).to_be_visible()
        self.assertEqual(self.errors, [])


    def test_the_lesson_on_now_is_marked_and_replacements_are_tagged(self):
        context = self.browser.new_context(service_workers="block", reduced_motion="reduce",
                                           timezone_id="Europe/Moscow")
        self.addCleanup(context.close)
        context.add_init_script("window.DiaryAndroid = { signInMmis() {} };")
        page = context.new_page()
        page.clock.install(time="2026-12-03T10:40:00+03:00")
        scope = "d" * 64
        page.route("**/api/mmis/session", lambda route: route.fulfill(json={
            "connected": True, "scope": scope, "schedule": True, "grades": False,
        }))
        page.route("**/api/mmis/schedule", lambda route: route.fulfill(headers={"X-Diary-Account": scope}, json={
            "group": "ИС-21", "lessons": [
                {"date": "2026-12-03", "number": 1, "name": "Физика", "start": "08:30", "end": "10:00"},
                {"date": "2026-12-03", "number": 2, "name": "История", "start": "10:10", "end": "11:40",
                 "replacement": True},
            ],
        }))
        page.route("**/api/mmis/journal", lambda route: route.fulfill(headers={"X-Diary-Account": scope}, json={
            "complete": True, "marks": [], "attendanceDays": {},
        }))
        page.goto(self.origin + "/docs/")
        lessons = page.locator(".lesson")
        expect(lessons).to_have_count(2)
        expect(page.locator(".lesson.live")).to_have_count(1)
        expect(page.locator(".lesson.live")).to_contain_text("История")
        self.assertEqual(page.locator(".lesson.live").evaluate("(el) => el.style.getPropertyValue('--progress')"), "33%")
        expect(lessons.nth(1).locator(".lesson-tag")).to_have_text("Замена")
        page.clock.fast_forward("01:05:00")
        expect(page.locator(".lesson.live")).to_have_count(0)


if __name__ == "__main__":
    unittest.main()
