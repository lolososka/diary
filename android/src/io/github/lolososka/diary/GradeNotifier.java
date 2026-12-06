package io.github.lolososka.diary;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/** Tells the student about new journal marks and timetable changes while Diary is closed. */
final class GradeNotifier {
    static final String OPEN_PROFILE = "io.github.lolososka.diary.OPEN_PROFILE";
    static final String PERMISSION = "android.permission.POST_NOTIFICATIONS";
    private static final String TAG = "DiaryNotify";
    private static final int JOB = 4107;
    private static final long PERIOD = 2 * 60 * 60 * 1000L;
    private static final long FLEX = 30 * 60 * 1000L;
    private static final String PREFERENCES = "diary-notifications";
    private static final String GRADES = "grades";
    private static final String SCHEDULE = "schedule";
    private static final int GRADE_NOTIFICATION = 1;
    private static final int SCHEDULE_NOTIFICATION = 2;
    private static final int MAX_FRESH_MARKS = 40;
    private static final ZoneId SCHOOL_ZONE = ZoneId.of("Europe/Moscow");
    private static final Object LOCK = new Object();

    private GradeNotifier() { }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return preferences(context).getBoolean("enabled", true);
    }

    /** "on", "off" (turned off in Diary), "permission" (Android 13+ has not allowed it) or "blocked". */
    static String state(Context context) {
        if (!enabled(context)) return "off";
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(PERMISSION) != PackageManager.PERMISSION_GRANTED)
            return "permission";
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        return manager != null && manager.areNotificationsEnabled() ? "on" : "blocked";
    }

    static void setEnabled(Context context, boolean enabled) {
        preferences(context).edit().putBoolean("enabled", enabled).apply();
        if (enabled) ensureScheduled(context);
        else cancel(context, false);
    }

    /** Starts the periodic check once a student is signed in; an existing schedule is kept. */
    static void ensureScheduled(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) createChannels(manager);
        if (!enabled(context) || MmisAccount.storedScope(context).isEmpty()) return;
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null || jobs.getPendingJob(JOB) != null) return;
        JobInfo job = new JobInfo.Builder(JOB, new ComponentName(context, GradeCheckService.class))
            .setPeriodic(PERIOD, FLEX)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setRequiresBatteryNotLow(true)
            .setPersisted(true)
            .build();
        // Notifications are extra: a refused job must never stop Diary from opening.
        try {
            if (jobs.schedule(job) != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "Could not schedule checks");
        } catch (RuntimeException error) {
            Log.w(TAG, "Checks refused: " + error.getClass().getSimpleName());
        }
    }

    /** Stops the checks; signing out also forgets what the account has already seen. */
    static void cancel(Context context, boolean forget) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs != null) jobs.cancel(JOB);
        if (!forget) return;
        synchronized (LOCK) {
            preferences(context).edit().remove("scope").remove(GRADES).remove(SCHEDULE).apply();
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancelAll();
    }

    /** One background check: the timetable and this semester's journals, never at night. */
    static void check(Context context) {
        if (!"on".equals(state(context))) return;
        int hour = LocalTime.now().getHour();
        if (hour >= 22 || hour < 7) return;
        MmisAccount.Snapshot snapshot = new MmisAccount(context)
            .background(currentSemester(LocalDate.now(SCHOOL_ZONE)));
        if (snapshot == null) return;
        if (snapshot.schedule != null) scheduleLoaded(context, snapshot.scope, snapshot.schedule, true);
        if (snapshot.journal != null) journalLoaded(context, snapshot.scope, snapshot.journal, true, false);
    }

    static int currentSemester(LocalDate day) {
        int month = day.getMonthValue();
        return month >= 2 && month <= 7 ? 2 : 1;
    }

    /**
     * Records journal marks. The app itself calls this without notifying, so marks the student
     * has opened Diary to see are not announced again by the next background check.
     */
    static void journalLoaded(Context context, String scope, JSONObject journal, boolean notify,
            boolean bothSemesters) {
        JSONArray marks = journal == null ? null : journal.optJSONArray("marks");
        if (scope == null || marks == null) return;
        NotifyDiff.Marks result;
        synchronized (LOCK) {
            SharedPreferences saved = preferences(context);
            Map<String, Integer> before = scope.equals(saved.getString("scope", ""))
                ? NotifyDiff.counts(saved.getString(GRADES, null)) : null;
            // A partial read (one semester, or a journal that failed) must not forget older marks.
            result = NotifyDiff.marks(marks, before, bothSemesters && journal.optBoolean("complete"));
            if (!owner(saved, scope).putString(GRADES, new JSONObject(result.seen).toString()).commit()) return;
        }
        if (notify && result.freshCount > 0 && result.freshCount <= MAX_FRESH_MARKS) postMarks(context, result);
    }

    /** Records the coming week's lessons and announces changes to days already seen. */
    static void scheduleLoaded(Context context, String scope, JSONObject schedule, boolean notify) {
        JSONArray lessons = schedule == null ? null : schedule.optJSONArray("lessons");
        if (scope == null || lessons == null) return;
        LocalDate today = LocalDate.now(SCHOOL_ZONE);
        JSONObject now = NotifyDiff.week(lessons, today);
        if (now == null) return;
        NotifyDiff.Changes changes;
        synchronized (LOCK) {
            SharedPreferences saved = preferences(context);
            JSONObject before = null;
            if (scope.equals(saved.getString("scope", ""))) {
                try {
                    String text = saved.getString(SCHEDULE, null);
                    if (text != null) before = new JSONObject(text);
                } catch (JSONException ignored) {
                    // A damaged copy is replaced below.
                }
            }
            changes = NotifyDiff.schedule(before, now, today);
            if (!owner(saved, scope).putString(SCHEDULE, now.toString()).commit()) return;
        }
        if (notify && !changes.lines.isEmpty()) postSchedule(context, changes);
    }

    /** Another account's marks and lessons are dropped before this account's are saved. */
    private static SharedPreferences.Editor owner(SharedPreferences saved, String scope) {
        SharedPreferences.Editor edit = saved.edit();
        if (!scope.equals(saved.getString("scope", "")))
            edit.remove(GRADES).remove(SCHEDULE).putString("scope", scope);
        return edit;
    }

    private static void postMarks(Context context, NotifyDiff.Marks result) {
        List<String> lines = new ArrayList<>();
        for (Map.Entry<String, List<String>> subject : result.fresh.entrySet())
            lines.add(subject.getKey() + " — " + String.join(", ", subject.getValue()));
        String title = result.freshCount == 1 ? "Новая оценка" : "Новые оценки: " + result.freshCount;
        Intent open = new Intent(context, DiaryActivity.class).setAction(OPEN_PROFILE);
        post(context, GRADES, GRADE_NOTIFICATION, title, String.join(" · ", lines), lines, open);
    }

    private static void postSchedule(Context context, NotifyDiff.Changes changes) {
        Intent open = new Intent(context, DiaryActivity.class).setAction(ScheduleWidget.OPEN)
            .putExtra(ScheduleWidget.DAY, changes.firstDay);
        post(context, SCHEDULE, SCHEDULE_NOTIFICATION, "Изменения в расписании", changes.lines.get(0),
            changes.lines, open);
    }

    private static void post(Context context, String channel, int id, String title, String text,
            List<String> lines, Intent open) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !"on".equals(state(context))) return;
        createChannels(manager);
        Notification.Builder builder = new Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(context.getColor(R.color.notification_accent))
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setShowWhen(true)
            .setContentIntent(PendingIntent.getActivity(context, id, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        if (lines.size() > 1) {
            Notification.InboxStyle style = new Notification.InboxStyle().setBigContentTitle(title);
            int shown = Math.min(lines.size(), 7);
            for (String line : lines.subList(0, shown)) style.addLine(line);
            if (lines.size() > shown) style.setSummaryText("и ещё " + (lines.size() - shown));
            builder.setStyle(style);
        } else {
            builder.setStyle(new Notification.BigTextStyle().bigText(text));
        }
        try {
            manager.notify(id, builder.build());
        } catch (SecurityException error) {
            Log.w(TAG, "Notifications are not allowed");
        }
    }

    private static void createChannels(NotificationManager manager) {
        NotificationChannel grades = new NotificationChannel(GRADES, "Новые оценки",
            NotificationManager.IMPORTANCE_DEFAULT);
        grades.setDescription("Когда в журнале ММИС появляется новая оценка");
        NotificationChannel schedule = new NotificationChannel(SCHEDULE, "Изменения в расписании",
            NotificationManager.IMPORTANCE_DEFAULT);
        schedule.setDescription("Замены, отмены и новые пары на ближайшую неделю");
        manager.createNotificationChannels(Arrays.asList(grades, schedule));
    }
}
