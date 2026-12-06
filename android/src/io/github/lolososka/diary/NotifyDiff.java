package io.github.lolososka.diary;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/** Decides what is new since the last look; plain Java so it can be tested off the device. */
final class NotifyDiff {
    static final int WINDOW_DAYS = 7;
    private static final Locale RUSSIAN = new Locale("ru", "RU");
    private static final DateTimeFormatter SHORT_DAY = DateTimeFormatter.ofPattern("EE, d MMM", RUSSIAN);

    private NotifyDiff() { }

    static final class Marks {
        /** What has been seen, keyed by a short hash of subject, date and mark. */
        final Map<String, Integer> seen = new HashMap<>();
        final Map<String, List<String>> fresh = new LinkedHashMap<>();
        int freshCount;
    }

    /**
     * Compares journal marks with the ones already seen ({@code before} is null on the first look,
     * which announces nothing). A partial read ({@code whole} false) keeps marks it did not cover.
     */
    static Marks marks(JSONArray marks, Map<String, Integer> before, boolean whole) {
        Marks result = new Marks();
        for (int i = 0; i < marks.length(); i++) {
            JSONObject mark = marks.optJSONObject(i);
            if (mark == null || mark.optBoolean("attendance")) continue;
            String subject = mark.optString("subject").trim();
            String label = mark.optString("label").trim();
            if (subject.isEmpty() || label.isEmpty()) continue;
            String key = digest(subject + "\n" + mark.optString("date") + "\n" + label);
            Integer previous = result.seen.get(key);
            int count = previous == null ? 1 : previous + 1;
            result.seen.put(key, count);
            Integer known = before == null ? null : before.get(key);
            if (before != null && count > (known == null ? 0 : known)) {
                List<String> labels = result.fresh.get(subject);
                if (labels == null) {
                    labels = new ArrayList<>();
                    result.fresh.put(subject, labels);
                }
                labels.add(label);
                result.freshCount++;
            }
        }
        if (!whole && before != null) {
            for (Map.Entry<String, Integer> entry : before.entrySet()) {
                Integer count = result.seen.get(entry.getKey());
                if (count == null || count < entry.getValue()) result.seen.put(entry.getKey(), entry.getValue());
            }
        }
        return result;
    }

    static Map<String, Integer> counts(String text) {
        if (text == null) return null;
        try {
            JSONObject saved = new JSONObject(text);
            Map<String, Integer> counts = new HashMap<>();
            for (Iterator<String> keys = saved.keys(); keys.hasNext();) {
                String key = keys.next();
                counts.put(key, saved.optInt(key));
            }
            return counts;
        } catch (JSONException error) {
            return null;
        }
    }

    private static final class Slot {
        final TreeSet<String> names = new TreeSet<>();
        final TreeSet<String> rooms = new TreeSet<>();
        String time = "";
    }

    /**
     * The coming week's lessons as they are kept between checks, or null when the week is empty
     * (a holiday or a failed read; the older picture is kept either way).
     */
    static JSONObject week(JSONArray lessons, LocalDate today) {
        LocalDate last = today.plusDays(WINDOW_DAYS - 1);
        // Subgroups share a slot, and MMIS may list them in any order: names and rooms are sorted sets.
        Map<String, Map<Integer, Slot>> days = new TreeMap<>();
        String latest = "";
        for (int i = 0; i < lessons.length(); i++) {
            JSONObject lesson = lessons.optJSONObject(i);
            if (lesson == null) continue;
            String date = lesson.optString("date");
            int number = lesson.optInt("number");
            String name = lesson.optString("name").trim();
            if (!date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}") || number < 1 || name.isEmpty()) continue;
            if (date.compareTo(latest) > 0) latest = date;
            if (date.compareTo(today.toString()) < 0 || date.compareTo(last.toString()) > 0) continue;
            Map<Integer, Slot> slots = days.get(date);
            if (slots == null) {
                slots = new TreeMap<>();
                days.put(date, slots);
            }
            Slot slot = slots.get(number);
            if (slot == null) {
                slot = new Slot();
                slots.put(number, slot);
            }
            slot.names.add(name);
            String room = lesson.optString("room").trim();
            if (!room.isEmpty()) slot.rooms.add(room);
            String start = lesson.optString("start").trim();
            String end = lesson.optString("end").trim();
            if (slot.time.isEmpty() && !start.isEmpty()) slot.time = end.isEmpty() ? start : start + "–" + end;
        }
        if (days.isEmpty()) return null;
        try {
            JSONObject stored = new JSONObject();
            for (Map.Entry<String, Map<Integer, Slot>> day : days.entrySet()) {
                JSONObject slots = new JSONObject();
                for (Map.Entry<Integer, Slot> slot : day.getValue().entrySet())
                    slots.put(String.valueOf(slot.getKey()), new JSONObject()
                        .put("n", String.join(" / ", slot.getValue().names))
                        .put("r", String.join(" / ", slot.getValue().rooms))
                        .put("t", slot.getValue().time));
                stored.put(day.getKey(), slots);
            }
            return new JSONObject().put("latest", latest).put("until", last.toString()).put("days", stored);
        } catch (JSONException error) {
            return null;
        }
    }

    static final class Changes {
        final List<String> lines = new ArrayList<>();
        String firstDay;
    }

    /** Changes between two kept weeks, only for days that both readings cover. */
    static Changes schedule(JSONObject before, JSONObject now, LocalDate today) {
        Changes changes = new Changes();
        if (before == null || now == null) return changes;
        JSONObject beforeDays = before.optJSONObject("days");
        JSONObject nowDays = now.optJSONObject("days");
        if (beforeDays == null || nowDays == null) return changes;
        String coveredBefore = before.optString("latest");
        String keptUntil = before.optString("until");
        String coveredNow = now.optString("latest");
        for (int offset = 0; offset < WINDOW_DAYS; offset++) {
            LocalDate day = today.plusDays(offset);
            String key = day.toString();
            if (key.compareTo(coveredBefore) > 0 || key.compareTo(keptUntil) > 0 || key.compareTo(coveredNow) > 0)
                continue;
            List<String> dayChanges = compare(beforeDays.optJSONObject(key), nowDays.optJSONObject(key));
            if (dayChanges.isEmpty()) continue;
            if (changes.firstDay == null) changes.firstDay = key;
            String label = dayLabel(day, today);
            for (String change : dayChanges) changes.lines.add(label + ": " + change);
        }
        return changes;
    }

    private static List<String> compare(JSONObject was, JSONObject now) {
        List<String> changes = new ArrayList<>();
        TreeSet<Integer> numbers = new TreeSet<>();
        for (JSONObject slots : Arrays.asList(was, now)) {
            if (slots == null) continue;
            for (Iterator<String> keys = slots.keys(); keys.hasNext();) {
                try {
                    numbers.add(Integer.parseInt(keys.next()));
                } catch (NumberFormatException ignored) {
                    // Not a lesson number.
                }
            }
        }
        for (int number : numbers) {
            JSONObject a = was == null ? null : was.optJSONObject(String.valueOf(number));
            JSONObject b = now == null ? null : now.optJSONObject(String.valueOf(number));
            String pair = number + " пара";
            if (a == null && b != null) {
                changes.add(pair + ": " + b.optString("n") + " (новая)");
            } else if (a != null && b == null) {
                changes.add(pair + ": " + a.optString("n") + " отменена");
            } else if (a != null) {
                String name = b.optString("n");
                if (!a.optString("n").equals(name)) {
                    changes.add(pair + ": " + a.optString("n") + " → " + name);
                } else if (!a.optString("r").equals(b.optString("r"))) {
                    String from = a.optString("r").isEmpty() ? "без кабинета" : "каб. " + a.optString("r");
                    String to = b.optString("r").isEmpty() ? "без кабинета" : b.optString("r");
                    changes.add(pair + ", " + name + ": " + from + " → " + to);
                } else if (!a.optString("t").equals(b.optString("t")) && !b.optString("t").isEmpty()) {
                    changes.add(pair + ", " + name + ": время " + b.optString("t"));
                }
            }
        }
        return changes;
    }

    static String dayLabel(LocalDate day, LocalDate today) {
        if (day.equals(today)) return "Сегодня";
        if (day.equals(today.plusDays(1))) return "Завтра";
        String text = SHORT_DAY.format(day);
        return text.substring(0, 1).toUpperCase(RUSSIAN) + text.substring(1);
    }

    private static String digest(String text) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(16);
            for (int i = 0; i < 8; i++)
                hex.append(Character.forDigit((hash[i] & 0xff) >>> 4, 16)).append(Character.forDigit(hash[i] & 15, 16));
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }
}
