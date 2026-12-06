package io.github.lolososka.diary;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDate;
import java.util.Arrays;
import java.util.Collections;
import java.util.Map;

/** Desktop checks for NotifyDiff; run with android/test_notify.py. */
public final class NotifyDiffTest {
    private static final LocalDate THURSDAY = LocalDate.of(2026, 12, 3);
    private static int checks;

    public static void main(String[] args) throws Exception {
        firstLookAnnouncesNothing();
        newMarksAreAnnouncedOnce();
        repeatedMarksOnOneDayCount();
        partialReadsKeepOlderMarks();
        wholeReadsForgetRemovedMarks();
        attendanceIsNotAMark();
        scheduleChangesAreDescribed();
        subgroupOrderAndDuplicatesAreNotChanges();
        newlyPublishedDaysAreNotChanges();
        emptyWeekKeepsThePicture();
        System.out.println("NotifyDiff: " + checks + " checks passed");
    }

    private static JSONObject mark(String subject, String date, String label) throws Exception {
        return new JSONObject().put("subject", subject).put("date", date).put("label", label);
    }

    private static JSONArray marks(JSONObject... items) {
        return new JSONArray(Arrays.asList(items));
    }

    private static void firstLookAnnouncesNothing() throws Exception {
        NotifyDiff.Marks first = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "5")), null, true);
        equal(0, first.freshCount);
        equal(1, first.seen.size());
    }

    private static void newMarksAreAnnouncedOnce() throws Exception {
        Map<String, Integer> seen = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "5")), null, true).seen;
        NotifyDiff.Marks next = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "5"),
            mark("Физика", "2026-12-03", "4"), mark("История", "2026-12-03", "5/4")), seen, true);
        equal(2, next.freshCount);
        equal(Arrays.asList("4"), next.fresh.get("Физика"));
        equal(Arrays.asList("5/4"), next.fresh.get("История"));
        NotifyDiff.Marks again = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "5"),
            mark("Физика", "2026-12-03", "4"), mark("История", "2026-12-03", "5/4")), next.seen, true);
        equal(0, again.freshCount);
        // A corrected mark is a new mark.
        NotifyDiff.Marks fixed = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "5"),
            mark("Физика", "2026-12-03", "5"), mark("История", "2026-12-03", "5/4")), again.seen, true);
        equal(Arrays.asList("5"), fixed.fresh.get("Физика"));
    }

    private static void repeatedMarksOnOneDayCount() throws Exception {
        Map<String, Integer> seen = NotifyDiff.marks(marks(mark("Физика", "2026-12-03", "5")), null, true).seen;
        NotifyDiff.Marks two = NotifyDiff.marks(marks(mark("Физика", "2026-12-03", "5"),
            mark("Физика", "2026-12-03", "5")), seen, true);
        equal(1, two.freshCount);
    }

    private static void partialReadsKeepOlderMarks() throws Exception {
        Map<String, Integer> seen = NotifyDiff.marks(marks(mark("Физика", "2026-10-01", "5"),
            mark("История", "2026-12-01", "4")), null, true).seen;
        // A read that misses the physics journal still remembers its mark.
        NotifyDiff.Marks partial = NotifyDiff.marks(marks(mark("История", "2026-12-01", "4")), seen, false);
        equal(0, partial.freshCount);
        NotifyDiff.Marks back = NotifyDiff.marks(marks(mark("Физика", "2026-10-01", "5"),
            mark("История", "2026-12-01", "4")), partial.seen, false);
        equal(0, back.freshCount);
    }

    private static void wholeReadsForgetRemovedMarks() throws Exception {
        Map<String, Integer> seen = NotifyDiff.marks(marks(mark("Физика", "2026-12-01", "2")), null, true).seen;
        Map<String, Integer> removed = NotifyDiff.marks(marks(), seen, true).seen;
        equal(0, removed.size());
    }

    private static void attendanceIsNotAMark() throws Exception {
        Map<String, Integer> seen = NotifyDiff.marks(marks(), null, true).seen;
        NotifyDiff.Marks absence = NotifyDiff.marks(marks(mark("Физика", "2026-12-03", "СО").put("attendance", true)),
            seen, true);
        equal(0, absence.freshCount);
    }

    private static JSONObject lesson(String date, int number, String name, String room) throws Exception {
        return new JSONObject().put("date", date).put("number", number).put("name", name).put("room", room)
            .put("start", "08:30").put("end", "10:00");
    }

    private static JSONObject week(JSONObject... lessons) {
        return NotifyDiff.week(new JSONArray(Arrays.asList(lessons)), THURSDAY);
    }

    private static void scheduleChangesAreDescribed() throws Exception {
        JSONObject before = week(lesson("2026-12-03", 1, "Физика", "305"), lesson("2026-12-04", 1, "Химия", "101"),
            lesson("2026-12-04", 2, "История", "210"), lesson("2026-12-07", 1, "Математика", "305"));
        JSONObject now = week(lesson("2026-12-03", 1, "Физика", "305"), lesson("2026-12-04", 1, "Химия", "102"),
            lesson("2026-12-04", 3, "Биология", ""), lesson("2026-12-07", 1, "Литература", "305"));
        NotifyDiff.Changes changes = NotifyDiff.schedule(before, now, THURSDAY);
        equal("2026-12-04", changes.firstDay);
        equal(Arrays.asList(
            "Завтра: 1 пара, Химия: каб. 101 → 102",
            "Завтра: 2 пара: История отменена",
            "Завтра: 3 пара: Биология (новая)",
            "Пн, 7 дек.: 1 пара: Математика → Литература"), changes.lines);
        equal(0, NotifyDiff.schedule(now, now, THURSDAY).lines.size());
        equal(0, NotifyDiff.schedule(null, now, THURSDAY).lines.size());
    }

    private static void subgroupOrderAndDuplicatesAreNotChanges() throws Exception {
        JSONObject before = week(lesson("2026-12-04", 1, "Пр. Физика", "305"), lesson("2026-12-04", 1, "Пр. Химия", "101"));
        JSONObject now = week(lesson("2026-12-04", 1, "Пр. Химия", "101"), lesson("2026-12-04", 1, "Пр. Физика", "305"),
            lesson("2026-12-04", 1, "Пр. Физика", "305"));
        equal(0, NotifyDiff.schedule(before, now, THURSDAY).lines.size());
    }

    private static void newlyPublishedDaysAreNotChanges() throws Exception {
        // The earlier reading ended on Friday; next week's lessons are new, not changed.
        JSONObject before = week(lesson("2026-12-04", 1, "Химия", "101"));
        JSONObject now = week(lesson("2026-12-04", 1, "Химия", "101"), lesson("2026-12-07", 1, "Математика", "305"),
            lesson("2026-12-08", 2, "История", "210"));
        equal(0, NotifyDiff.schedule(before, now, THURSDAY).lines.size());
        // A reading kept from an earlier week does not cover days past its own window.
        JSONObject old = NotifyDiff.week(new JSONArray(Collections.singletonList(lesson("2026-11-30", 1, "Химия", "101"))),
            LocalDate.of(2026, 11, 26));
        old.put("latest", "2026-12-20");
        equal(0, NotifyDiff.schedule(old, now, THURSDAY).lines.size());
    }

    private static void emptyWeekKeepsThePicture() {
        equal(null, NotifyDiff.week(new JSONArray(), THURSDAY));
    }

    private static void equal(Object expected, Object actual) {
        checks++;
        if (expected == null ? actual != null : !expected.equals(actual))
            throw new AssertionError("expected " + expected + " but was " + actual);
    }
}
