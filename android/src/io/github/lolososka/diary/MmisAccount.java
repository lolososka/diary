package io.github.lolososka.diary;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class MmisAccount {
    private static final String ORIGIN = "http://82.194.246.66";
    private static final String LOGIN = "/api/tokenauth";
    private static final String GRADES = "/api/EducationalActivity/ZachBook?studentID=null";
    private static final String AVERAGE = "/api/mmis/average";
    private static final String STUDENT = "/api/mmis/student";
    private static final String RASP = "/api/Rasp?";
    private static final String JOURNAL_LIST = "/api/Journals/JournalList";
    private static final String JOURNAL = "/api/Journals/Journal?journalID=";
    private static final String CATALOG = "/api/mmis/catalog/";
    private static final String VIEW_SCHEDULE = "/api/mmis/view/";
    private static final ZoneId SCHOOL_ZONE = ZoneId.of("Europe/Moscow");
    private static final String SCHOOL = "Егорьевский АТК";
    private static final String KEY_ALIAS = "diary-mmis-direct";
    private static final String PREFERENCES = "mmis-direct";
    private static final int TIMEOUT = 6_000;
    private static final DateTimeFormatter GRADE_DATE =
        DateTimeFormatter.ofPattern("dd.MM.uuuu").withResolverStyle(ResolverStyle.STRICT);
    private final SharedPreferences preferences;
    private final Context context;
    private volatile Session active;
    private boolean restored;
    private String fingerprint;

    MmisAccount(Context context) {
        this.context = context.getApplicationContext();
        preferences = this.context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    static String storedScope(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString("scope", "");
    }

    static final class LoginFailure extends Exception {
        final boolean needsCode;

        LoginFailure(String message, boolean needsCode) {
            super(message);
            this.needsCode = needsCode;
        }
    }

    void signIn(String username, String password, String code) throws Exception {
        if (fingerprint == null) {
            Reply device = request("/api/UserInfo/Devices/RandomIdentity", null, null);
            String id = data(device.body).optString("randomIdentity");
            if (device.status != 200 || !id.matches("[!-~]{1,1024}"))
                throw new IOException("Missing MMIS device identity");
            fingerprint = id;
        }
        JSONObject form = new JSONObject().put("userName", username)
            .put("password", password).put("fingerprint", fingerprint).put("redirect", false);
        if (!code.isEmpty()) form.put("otpCode", code);
        Reply login = request(LOGIN, form, null);
        JSONObject result = data(login.body);
        if (result.optBoolean("require2FA") || login.body.optBoolean("require2FA")) {
            String message = code.isEmpty() ? "Введи код подтверждения ММИС."
                : "Проверь код подтверждения ММИС.";
            throw new LoginFailure(message, true);
        }
        if (login.status == 429)
            throw new LoginFailure("Слишком много попыток. Попробуй позже.", false);
        if (login.status >= 500) throw new IOException("MMIS unavailable");
        String token = result.optString("accessToken");
        if (login.status != 200 || login.body.optInt("state") != 1 || !token.matches("[!-~]{1,8192}"))
            throw new LoginFailure(code.isEmpty() ? "ММИС отклонил вход. Проверь логин и пароль."
                : "ММИС отклонил вход. Проверь пароль и код.", !code.isEmpty());

        Reply profile = request(LOGIN, null, token);
        JSONObject user = data(profile.body).getJSONObject("user");
        long id = user.getLong("userID");
        if (profile.status != 200 || profile.body.optInt("state") != 1 || !validStudentId(id))
            throw new LoginFailure("Эта учётная запись не является аккаунтом студента.", false);
        saveSession(id, token);
    }

    static boolean accepts(String method, String path) {
        return "GET".equals(method) && path != null && ("/api/mmis/session".equals(path)
            || "/api/mmis/grades".equals(path) || "/api/mmis/schedule".equals(path)
            || "/api/mmis/journal".equals(path) || AVERAGE.equals(path) || STUDENT.equals(path)
            || path.matches("/api/mmis/journal/[0-9]{4}")
            || path.matches(CATALOG + "(group|teacher|room)")
            || path.matches(VIEW_SCHEDULE + "(group|teacher|prepod|room)/-?[1-9][0-9]{0,9}"))
            || "POST".equals(method) && "/auth/mmis/logout".equals(path);
    }

    WebResourceResponse relay(String path) {
        try {
            if (path.startsWith(CATALOG)) return catalog(path.substring(CATALOG.length()));
            Session session = session();
            int currentYear = schoolYearStart(LocalDate.now(SCHOOL_ZONE));
            int journalYear = currentYear;
            if (path.startsWith("/api/mmis/journal/")) {
                journalYear = Integer.parseInt(path.substring("/api/mmis/journal/".length()));
                if (journalYear < currentYear - 4 || journalYear >= currentYear)
                    return response(400, null, null);
                path = "/api/mmis/journal";
            }
            if (path.startsWith(VIEW_SCHEDULE)) {
                if (session == null || session.token == null) return response(401, null, null);
                return viewSchedule(session, path.substring(VIEW_SCHEDULE.length()));
            }
            switch (path) {
                case "/api/mmis/session":
                    JSONObject info = new JSONObject().put("connected", session != null);
                    if (session != null) {
                        info.put("scope", session.scope).put("name", SCHOOL).put("csv", false)
                            .put("grades", session.token != null).put("schedule", session.token != null)
                            .put("journalHistory", session.token != null)
                            .put("profileAverage", session.token != null)
                            .put("expired", session.token == null);
                    }
                    return response(200, info, null);
                case "/auth/mmis/logout":
                    clearSession(session, false);
                    return response(200, new JSONObject(), null);
                case AVERAGE:
                    return profileAverage(session);
                case STUDENT: {
                    // The student's name and group label their visits in the owner's statistics.
                    if (session == null || session.token == null) return response(401, null, null);
                    Reply account = request(LOGIN, null, session.token);
                    if (account.status == 401 || account.status == 403) {
                        clearSession(session, true);
                        return response(401, null, null);
                    }
                    JSONObject user = data(account.body).optJSONObject("user");
                    if (account.status != 200 || account.body.optInt("state") != 1 || user == null
                            || !validStudentId(user.optLong("userID")))
                        return response(502, null, null);
                    JSONObject student = new JSONObject().put("name", field(user, "fullName", 120))
                        .put("group", field(user, "group", 40));
                    return active == session ? response(200, student, session.scope) : response(401, null, null);
                }
                case "/api/mmis/grades":
                    if (session == null || session.token == null) return response(401, null, null);
                    Reply grades = request(GRADES, null, session.token);
                    if (grades.status == 401) {
                        clearSession(session, true);
                        return response(401, null, null);
                    }
                    if (grades.status != 200 || grades.body.optInt("state") != 1) {
                        Log.w("DiaryMmis", "Gradebook unavailable (HTTP " + grades.status + ")");
                        return response(502, null, null);
                    }
                    JSONObject book = data(grades.body);
                    JSONObject marks = new JSONObject().put("subjects", subjects(book.getJSONArray("zachBook")))
                        .put("average", book.opt("avgPoint"));
                    return active == session ? response(200, marks, session.scope) : response(401, null, null);
                case "/api/mmis/schedule":
                case "/api/mmis/journal":
                    if (session == null || session.token == null) return response(401, null, null);
                    Reply profile = request(LOGIN, null, session.token);
                    if (profile.status == 401 || profile.status == 403) {
                        clearSession(session, true);
                        return response(401, null, null);
                    }
                    long id = data(profile.body).getJSONObject("user").getLong("userID");
                    if (profile.status != 200 || profile.body.optInt("state") != 1 || id >= 0
                            || id < -Integer.MAX_VALUE)
                        return response(502, null, null);
                    if (path.equals("/api/mmis/journal")) {
                        JSONObject journal = journal(session, id, journalYear, 0, 42_000);
                        if (active != session) return response(401, null, null);
                        // What the student sees in the app is not announced again later.
                        if (journalYear == currentYear) GradeNotifier.journalLoaded(context, session.scope, journal, false, true);
                        return response(200, journal, session.scope);
                    }
                    Reply schedule = request(RASP + "idStudent=" + (-id), null, session.token);
                    if (schedule.status != 200 || schedule.body.optInt("state") != 1)
                        return response(502, null, null);
                    JSONObject lessons = schedule(data(schedule.body));
                    if (active != session) return response(401, null, null);
                    GradeNotifier.scheduleLoaded(context, session.scope, lessons, false);
                    return response(200, lessons, session.scope);
                default:
                    return response(404, null, null);
            }
        } catch (IOException | JSONException | RuntimeException error) {
            Log.w("DiaryMmis", "MMIS request failed: " + error.getClass().getSimpleName());
            return response(502, null, null);
        }
    }

    private WebResourceResponse profileAverage(Session session) throws IOException, JSONException {
        if (session == null || session.token == null) return response(401, null, null);
        long id = session.studentId;
        if (!validStudentId(id)) {
            Reply profile = request(LOGIN, null, session.token);
            JSONObject user = data(profile.body).optJSONObject("user");
            id = user == null ? 0 : user.optLong("userID");
            String salt = preferences.getString("scope-salt", "");
            if (profile.status != 200 || profile.body.optInt("state") != 1 || !validStudentId(id)
                    || salt.isEmpty() || !session.scope.equals(scopeFor(salt, id)))
                return response(502, null, null);
            session.studentId = id;
        }
        if (active != session) return response(401, null, null);
        Reply reply = request("/api/EducationalActivity/StudentAvgMark?studentID=" + (-id), null, session.token);
        Object value = data(reply.body).opt("avgMark");
        if (reply.status != 200 || value == null ||
                (!(value instanceof Number) && !(value instanceof String) && value != JSONObject.NULL))
            return response(502, null, null);
        JSONObject average = new JSONObject().put("average", value);
        return active == session ? response(200, average, session.scope) : response(401, null, null);
    }

    private static boolean validStudentId(long studentId) {
        return studentId < 0 && studentId >= -Integer.MAX_VALUE;
    }

    private static String schoolYear(LocalDate today) {
        int firstYear = schoolYearStart(today);
        return firstYear + "-" + (firstYear + 1);
    }

    private static int schoolYearStart(LocalDate today) {
        return today.getYear() - (today.getMonthValue() < 9 ? 1 : 0);
    }

    private WebResourceResponse catalog(String kind) throws IOException, JSONException {
        String type;
        switch (kind) {
            case "group": type = "Group"; break;
            case "teacher": type = "Teacher"; break;
            case "room": type = "Aud"; break;
            default: throw new JSONException("Unknown schedule catalog");
        }
        Reply reply = request("/api/rasp" + type + "list?year=" + schoolYear(LocalDate.now(SCHOOL_ZONE)),
            null, null);
        JSONArray rows = reply.body.optJSONArray("data");
        if (reply.status != 200 || reply.body.optInt("state") != 1 || rows == null || rows.length() > 2000)
            return response(502, null, null);
        JSONArray items = new JSONArray();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            int id = row.optInt("id");
            String name = field(row, "name", 100);
            if (id == 0 || name.isEmpty()) continue;
            String source = kind.equals("teacher") && row.optBoolean("idFromRasp") ? "prepod" : kind;
            items.put(new JSONObject().put("id", id).put("name", name).put("source", source));
        }
        return response(200, new JSONObject().put("items", items), null);
    }

    private WebResourceResponse viewSchedule(Session session, String selection) throws IOException, JSONException {
        String[] parts = selection.split("/");
        String type;
        switch (parts[0]) {
            case "group": type = "Group"; break;
            case "teacher": type = "Teacher"; break;
            case "prepod": type = "PrepodLine"; break;
            case "room": type = "AudLine"; break;
            default: throw new JSONException("Unknown schedule type");
        }
        int id = Integer.parseInt(parts[1]);
        Reply reply = request(RASP + "id" + type + "=" + id, null, session.token);
        if (active != session || reply.status == 401 || reply.body.optInt("state") == 0)
            return response(401, null, null);
        if (reply.status == 403) return response(403, null, null);
        if (reply.status != 200 || reply.body.optInt("state") != 1) {
            Log.w("DiaryMmis", "Schedule lookup " + type + " unavailable (HTTP " + reply.status
                + ", state " + reply.body.optInt("state") + ")");
            return response(502, null, null);
        }
        JSONObject lessons = schedule(data(reply.body));
        return active == session ? response(200, lessons, session.scope) : response(401, null, null);
    }

    /** What a background check reads: the timetable and this semester's journal marks. */
    static final class Snapshot {
        final String scope;
        final JSONObject schedule;
        final JSONObject journal;

        Snapshot(String scope, JSONObject schedule, JSONObject journal) {
            this.scope = scope;
            this.schedule = schedule;
            this.journal = journal;
        }
    }

    Snapshot background(int semester) {
        try {
            Session session = session();
            if (session == null || session.token == null) return null;
            Reply profile = request(LOGIN, null, session.token);
            if (profile.status == 401 || profile.status == 403) {
                clearSession(session, true);
                return null;
            }
            JSONObject user = data(profile.body).optJSONObject("user");
            long id = user == null ? 0 : user.optLong("userID");
            if (profile.status != 200 || profile.body.optInt("state") != 1 || !validStudentId(id)) return null;
            JSONObject lessons = null;
            Reply schedule = request(RASP + "idStudent=" + (-id), null, session.token);
            if (schedule.status == 200 && schedule.body.optInt("state") == 1) lessons = schedule(data(schedule.body));
            JSONObject marks = null;
            try {
                marks = journal(session, id, schoolYearStart(LocalDate.now(SCHOOL_ZONE)), semester, 150_000);
            } catch (IOException | JSONException error) {
                Log.w("DiaryMmis", "Background journal unavailable: " + error.getClass().getSimpleName());
            }
            return active == session ? new Snapshot(session.scope, lessons, marks) : null;
        } catch (IOException | JSONException | RuntimeException error) {
            Log.w("DiaryMmis", "Background check failed: " + error.getClass().getSimpleName());
            return null;
        }
    }

    private JSONObject journal(Session session, long id, int year, int semester, long budget)
            throws IOException, JSONException {
        Set<Integer> ids = new LinkedHashSet<>();
        boolean complete = true;
        // The journal list is scoped to the logged-in user when teacher and group are unset.
        LocalDate today = LocalDate.now(SCHOOL_ZONE);
        for (int sem = 1; sem <= 2; sem++) {
            if (active != session) break;
            if (semester != 0 && sem != semester) continue;
            Reply list = request(JOURNAL_LIST + "?prepID=null&groupID=null&typeJournal=1"
                + "&year=" + year + "-" + (year + 1) + "&sem=" + sem, null, session.token);
            JSONArray entries = data(list.body).optJSONArray("returnList");
            if (list.status != 200 || list.body.optInt("state") != 1 || entries == null) {
                Log.w("DiaryMmis", "Journal list unavailable for semester " + sem
                    + " (HTTP " + list.status + ", state " + list.body.optInt("state") + ")");
                complete = false;
                continue;
            }
            for (int i = 0; i < entries.length(); i++) {
                int journalId = entries.getJSONObject(i).optInt("id");
                if (journalId > 0) ids.add(journalId);
            }
        }
        if (ids.size() > 80) throw new JSONException("Too many journals");
        JSONArray marks = new JSONArray();
        JSONObject attendance = new JSONObject();
        int loaded = 0;
        int unavailable = 0;
        long deadline = android.os.SystemClock.elapsedRealtime() + budget;
        for (int journalId : ids) {
            if (active != session || android.os.SystemClock.elapsedRealtime() >= deadline) {
                complete = false;
                break;
            }
            try {
                Reply reply = request(JOURNAL + journalId, null, session.token);
                if (reply.status != 200 || reply.body.optInt("state") != 1) {
                    Log.w("DiaryMmis", "One journal is unavailable (HTTP " + reply.status
                        + ", state " + reply.body.optInt("state") + ")");
                    complete = false;
                    unavailable++;
                    continue;
                }
                appendJournalMarks(data(reply.body), id, today, marks, attendance);
                loaded++;
            } catch (IOException | JSONException | RuntimeException error) {
                Log.w("DiaryMmis", "One journal failed to load: " + error.getClass().getSimpleName());
                complete = false;
                unavailable++;
            }
        }
        if (!complete && loaded == 0) throw new IOException("Student journals unavailable");
        Log.i("DiaryMmis", "Journals loaded " + loaded + "/" + ids.size() + ", unavailable "
            + unavailable + ", entries " + marks.length());
        return new JSONObject().put("marks", marks).put("attendanceDays", attendance).put("complete", complete)
            .put("loaded", loaded).put("total", ids.size()).put("attendanceVersion", 2);
    }

    private static void appendJournalMarks(JSONObject journal, long studentId, LocalDate today,
            JSONArray target, JSONObject attendance)
            throws JSONException {
        JSONArray students = journal.getJSONArray("journalData");
        JSONObject own = null;
        for (int i = 0; i < students.length(); i++) {
            JSONObject row = students.getJSONObject(i);
            long rowId = row.optLong("id", 0);
            if (rowId == studentId || rowId == -studentId) {
                own = row;
                break;
            }
        }
        if (own == null) return;
        JSONObject info = journal.getJSONObject("journalInfo");
        String subject = field(info, "dis", 100);
        if (subject.isEmpty()) return;
        String teacher = field(info, "teacherName", 100);
        String kind = field(info, "type", 80);
        JSONArray definitions = journal.getJSONArray("journalVal");
        Map<Integer, JSONObject> values = new HashMap<>();
        for (int i = 0; i < definitions.length(); i++) {
            JSONObject value = definitions.getJSONObject(i);
            if (value.optBoolean("isMark") || value.optBoolean("isPass") || value.optBoolean("isValidPass")
                    || !absenceCode(field(value, "value", 40)).isEmpty())
                values.put(value.getInt("id"), value);
        }
        JSONArray dates = journal.getJSONArray("journalDates");
        Set<String> seen = new LinkedHashSet<>();
        for (int i = 0; i < dates.length(); i++) {
            JSONObject item = dates.optJSONObject(i);
            if (item == null || item.optBoolean("virtual") || item.optBoolean("isVirtual")) continue;
            String dateId = item.optString("dateID");
            String rawDate = field(item, "date", 10);
            if (!dateId.matches("[0-9]+") || rawDate.isEmpty()) continue;
            LocalDate lessonDate;
            try {
                lessonDate = LocalDate.parse(rawDate);
            } catch (java.time.format.DateTimeParseException ignored) {
                continue;
            }
            if (lessonDate.isAfter(today) || !seen.add(dateId)) continue;
            String date = lessonDate.toString();
            JSONObject value = values.get(own.optInt(dateId, 0));
            String code = value == null ? "" : absenceCode(field(value, "value", 40));
            if (code.isEmpty() && value != null && (value.optBoolean("isPass") || value.optBoolean("isValidPass")))
                code = "other";
            // Actual journal columns can have a blank grade cell. Virtual schedule
            // columns are separate in MMIS and are not part of journalDates.
            if (lessonDate.isBefore(today) || item.optBoolean("confirmedTeacher") || value != null) {
                JSONObject day = attendance.optJSONObject(date);
                if (day == null) {
                    day = new JSONObject();
                    attendance.put(date, day);
                }
                day.put("total", day.optInt("total") + 1);
                if (!code.isEmpty()) day.put(code, day.optInt(code) + 1);
            }
            if (value == null) continue;
            String label = field(value, "value", 40);
            if (label.isEmpty()) continue;
            double number = value.optDouble("numberValue");
            if (!(number >= 2 && number <= 5) && label.matches("[2-5]"))
                number = Double.parseDouble(label);
            boolean absence = !code.isEmpty();
            if (target.length() >= 5000) throw new JSONException("Too many journal marks");
            target.put(new JSONObject().put("date", date)
                .put("subject", subject).put("teacher", teacher).put("kind", kind)
                .put("label", label).put("attendance", absence)
                .put("value", !absence && number >= 2 && number <= 5 ? number : JSONObject.NULL));
        }
    }

    private static String absenceCode(String label) {
        switch (label.toUpperCase(java.util.Locale.ROOT)) {
            case "Д": case "D": return "duty";
            case "ОК": case "OK": case "OК": case "ОK": return "ok";
            case "СО": case "CO": case "CО": case "СO": return "so";
            default: return "";
        }
    }

    private static JSONObject schedule(JSONObject data) throws JSONException {
        JSONArray rows = data.getJSONArray("rasp");
        if (data.optBoolean("isCyclicalSchedule") || rows.length() > 3000)
            throw new JSONException("Unsupported schedule");
        String group = "";
        JSONObject info = data.optJSONObject("info");
        if (info != null && info.optJSONObject("group") != null)
            group = field(info.getJSONObject("group"), "name", 40);
        JSONArray lessons = new JSONArray();
        JSONArray calendarEvents = new JSONArray();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            if (group.isEmpty()) group = field(row, "группа", 40);
            String date = field(row, "дата", 10);
            if (date.isEmpty()) date = field(row, "датаНачала", 10);
            int number = row.optInt("номерЗанятия", 0);
            String subject = field(row, "дисциплина", 100);
            if (date.isEmpty() || subject.isEmpty()) continue;
            LocalDate day;
            try {
                day = LocalDate.parse(date);
            } catch (java.time.format.DateTimeParseException invalidDate) {
                continue;
            }
            JSONObject entry = new JSONObject().put("date", day.toString()).put("name", subject)
                .put("room", field(row, "аудитория", 40))
                .put("start", scheduleTime(row, "начало", "датаНачала"))
                .put("end", scheduleTime(row, "конец", "датаОкончания"));
            String topic = field(row, "тема", 100);
            if (!topic.isEmpty()) entry.put("topic", topic);
            int semester = row.optInt("код_Семестра");
            if (semester == 1 || semester == 2) entry.put("semester", semester);
            if (row.optBoolean("элементГрафика")) {
                calendarEvents.put(entry);
                continue;
            }
            if (number < 1 || number > 12) continue;
            String teacher = field(row, "фиоПреподавателя", 100);
            if (teacher.isEmpty()) teacher = field(row, "преподаватель", 100);
            lessons.put(entry.put("number", number).put("teacher", teacher)
                .put("group", field(row, "группа", 80))
                .put("replacement", row.optBoolean("замена")));
        }
        JSONObject snapshot = new JSONObject().put("group", group.isEmpty() ? "Группа ММИС" : group)
            .put("lessons", lessons);
        if (calendarEvents.length() > 0) snapshot.put("calendarEvents", calendarEvents);
        return snapshot;
    }

    private static String scheduleTime(JSONObject row, String clockField, String dateField) {
        String clock = field(row, clockField, 5);
        if (!clock.isEmpty()) return clock;
        String stamp = field(row, dateField, 16);
        return stamp.length() == 16 ? stamp.substring(11) : "";
    }

    private static JSONArray subjects(JSONArray rows) throws JSONException {
        if (rows.length() > 2000) throw new JSONException("Too many marks");
        Map<String, JSONArray> bySubject = new LinkedHashMap<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            int mark = row.optInt("markNumber");
            String label = field(row, "mark", 40);
            boolean numeric = mark >= 2 && mark <= 5 && row.optDouble("markNumber") == mark;
            if (!numeric && (label.isEmpty() || label.matches("[-–—0]+"))) continue;
            String subject = field(row, "dis", 160);
            if (subject.isEmpty()) continue;
            JSONArray marks = bySubject.get(subject);
            if (marks == null) {
                if (bySubject.size() == 200) throw new JSONException("Too many disciplines");
                marks = new JSONArray();
                bySubject.put(subject, marks);
            }
            Object date = JSONObject.NULL;
            String rawDate = field(row, "date", 40);
            try {
                if (rawDate.matches("\\d{2}\\.\\d{2}\\.\\d{4}"))
                    date = LocalDate.parse(rawDate, GRADE_DATE).toString();
                else if (rawDate.matches("\\d{4}-\\d{2}-\\d{2}(?:[T ].*)?"))
                    date = LocalDate.parse(rawDate.substring(0, 10)).toString();
            } catch (java.time.format.DateTimeParseException ignored) {
                // Keep the mark when MMIS sends a missing or invalid date.
            }
            marks.put(new JSONObject()
                .put("value", numeric ? mark : JSONObject.NULL)
                .put("label", label)
                .put("date", date)
                .put("kind", field(row, "controlForm", 80))
                .put("teacher", field(row, "teacherName", 160))
                .put("course", row.optInt("course"))
                .put("semester", row.optInt("sem"))
                .put("session", row.optInt("session")));
        }
        JSONArray result = new JSONArray();
        for (Map.Entry<String, JSONArray> subject : bySubject.entrySet())
            result.put(new JSONObject().put("subject", subject.getKey()).put("marks", subject.getValue()));
        return result;
    }

    private static String field(JSONObject row, String name, int max) {
        String value = row.isNull(name) ? "" : row.optString(name).trim();
        return value.length() > max ? value.substring(0, max) : value;
    }

    private static JSONObject data(JSONObject body) {
        JSONObject data = body.optJSONObject("data");
        return data == null ? new JSONObject() : data;
    }

    private Reply request(String path, JSONObject form, String token) throws IOException, JSONException {
        HttpURLConnection conn = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(TIMEOUT);
            conn.setReadTimeout(TIMEOUT);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            if (fingerprint != null) conn.setRequestProperty("fp", fingerprint);
            if (token != null) conn.setRequestProperty("Authorization", "Bearer " + token);
            if (form != null) {
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                byte[] bytes = form.toString().getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("Unexpected redirect");
            String type = conn.getContentType();
            if (type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) {
                if (status >= 400) return new Reply(status, new JSONObject());
                throw new IOException("Expected MMIS JSON");
            }
            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            int limit = GRADES.equals(path) || path.startsWith(RASP)
                || path.startsWith(JOURNAL_LIST) || path.startsWith(JOURNAL) ? 2_000_000 : 65_536;
            try (InputStream input = stream; ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                if (input == null) return new Reply(status, new JSONObject());
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1;) {
                    if (body.size() + count > limit) throw new IOException("MMIS response too large");
                    body.write(buffer, 0, count);
                }
                return new Reply(status, new JSONObject(body.toString("UTF-8")));
            }
        } finally {
            conn.disconnect();
        }
    }

    private synchronized Session session() {
        if (!restored) {
            restored = true;
            String scope = preferences.getString("scope", "");
            if (scope.matches("[a-f0-9]{64}")) {
                String token = null;
                try {
                    String encoded = preferences.getString("token", "");
                    if (!encoded.isEmpty()) token = decrypt(encoded, scope);
                } catch (Exception ignored) {
                    // A missing or invalid device key requires a new sign-in.
                }
                active = new Session(scope, token);
            }
        }
        return active;
    }

    private static String scopeFor(String salt, long studentId) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest((salt + ":eatk:" + studentId).getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(64);
            for (byte value : digest) hex.append(Character.forDigit((value & 0xff) >>> 4, 16))
                .append(Character.forDigit(value & 15, 16));
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private synchronized void saveSession(long studentId, String token) throws Exception {
        String salt = preferences.getString("scope-salt", UUID.randomUUID().toString());
        String scope = scopeFor(salt, studentId);
        if (!preferences.edit().putString("scope-salt", salt).putString("scope", scope)
                .putString("token", encrypt(token, scope)).commit())
            throw new IOException("Could not save Diary session");
        active = new Session(scope, token);
        active.studentId = studentId;
        restored = true;
        ScheduleWidget.accountChanged(context);
        GradeNotifier.ensureScheduled(context);
    }

    private synchronized void clearSession(Session previous, boolean keepScope) throws IOException {
        if (active != previous) return;
        SharedPreferences.Editor edit = preferences.edit().remove("token");
        if (!keepScope) edit.remove("scope");
        if (!edit.commit()) throw new IOException("Could not clear Diary session");
        active = keepScope ? new Session(previous.scope, null) : null;
        if (!keepScope) {
            ScheduleWidget.accountChanged(context);
            GradeNotifier.cancel(context, true);
        }
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static String encrypt(String token, String scope) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
        byte[] sealed = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "."
            + Base64.encodeToString(sealed, Base64.NO_WRAP);
    }

    private static String decrypt(String value, String scope) throws Exception {
        String[] parts = value.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128,
            Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private static WebResourceResponse response(int status, JSONObject body, String scope) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        if (scope != null) headers.put("X-Diary-Account", scope);
        byte[] bytes = (body == null ? "{}" : body.toString()).getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("application/json", "UTF-8", status,
            status == 200 ? "OK" : "Unavailable", headers, new ByteArrayInputStream(bytes));
    }

    private static final class Reply {
        final int status;
        final JSONObject body;

        Reply(int status, JSONObject body) {
            this.status = status;
            this.body = body;
        }
    }

    private static final class Session {
        final String scope;
        final String token;
        volatile long studentId;

        Session(String scope, String token) {
            this.scope = scope;
            this.token = token;
        }
    }
}
