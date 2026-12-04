package io.github.lolososka.diary;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

public final class ScheduleWidget extends AppWidgetProvider {
    static final String OPEN = "io.github.lolososka.diary.OPEN_SCHEDULE_WIDGET";
    static final String DAY = "schedule_day";
    private static final String DATA = "schedule";
    private static final String SCOPE = "scope";
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("d MMM", new Locale("ru", "RU"));

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        Agenda agenda = readAgenda(context, LocalDate.now());
        for (int id : ids) {
            RemoteViews views = render(context, agenda, manager.getAppWidgetOptions(id), id);
            manager.updateAppWidget(id, views);
        }
    }

    @Override public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager,
            int id, Bundle options) {
        manager.updateAppWidget(id, render(context, readAgenda(context, LocalDate.now()), options, id));
    }

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_DATE_CHANGED.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            refresh(context);
            return;
        }
        super.onReceive(context, intent);
    }

    static ComponentName component(Context context) {
        return new ComponentName(context, ScheduleWidget.class);
    }

    static void refresh(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(component(context));
        if (ids.length != 0) new ScheduleWidget().onUpdate(context, manager, ids);
    }

    private static SharedPreferences cache(Context context) {
        return context.getSharedPreferences("schedule-widget", Context.MODE_PRIVATE);
    }

    static void accountChanged(Context context) {
        SharedPreferences saved = cache(context);
        if (!MmisAccount.storedScope(context).equals(saved.getString(SCOPE, ""))) {
            saved.edit().clear().apply();
            refresh(context);
        }
    }

    static void save(Context context, String scope, String data) {
        if (scope == null || !scope.matches("[a-f0-9]{64}") || !scope.equals(MmisAccount.storedScope(context))
                || data == null || data.length() > 90_000) return;
        SharedPreferences saved = cache(context);
        if (scope.equals(saved.getString(SCOPE, "")) && data.equals(saved.getString(DATA, ""))) return;
        try {
            JSONObject snapshot = new JSONObject(data);
            if (snapshot.length() > 21) return;
            saved.edit().putString(SCOPE, scope).putString(DATA, data).apply();
            refresh(context);
        } catch (JSONException ignored) {
            // The currently displayed timetable stays available when an update is invalid.
        }
    }

    private static Agenda readAgenda(Context context, LocalDate today) {
        String scope = MmisAccount.storedScope(context);
        if (scope.isEmpty()) return new Agenda(today, null, "Войди в ММИС в приложении Diary");
        SharedPreferences saved = cache(context);
        if (scope.equals(saved.getString(SCOPE, ""))) {
            try {
                return Agenda.select(new JSONObject(saved.getString(DATA, "{}")), today);
            } catch (JSONException ignored) {
                // Open the app to replace the damaged copy.
            }
        }
        return new Agenda(today, null, "Открой Diary, чтобы загрузить пары");
    }

    private static RemoteViews render(Context context, Agenda agenda, Bundle options, int id) {
        if (Build.VERSION.SDK_INT >= 31) {
            ArrayList<SizeF> sizes = options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            if (sizes != null && !sizes.isEmpty() && sizes.size() <= 16) {
                Map<SizeF, RemoteViews> layouts = new LinkedHashMap<>();
                for (SizeF size : sizes) layouts.put(size, renderCard(context, agenda, size.getHeight(), id));
                return new RemoteViews(layouts);
            }
        }
        int landscapeHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 115);
        int portraitHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, landscapeHeight);
        RemoteViews landscape = renderCard(context, agenda, landscapeHeight, id);
        return landscapeHeight == portraitHeight ? landscape
            : new RemoteViews(landscape, renderCard(context, agenda, portraitHeight, id));
    }

    private static RemoteViews renderCard(Context context, Agenda agenda, float height, int id) {
        RemoteViews card = new RemoteViews(context.getPackageName(), R.layout.schedule_widget);
        Intent launch = new Intent(context, DiaryActivity.class).setAction(OPEN)
            .putExtra(DAY, agenda.date.toString());
        card.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, id, launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        card.removeAllViews(R.id.widget_lessons);
        card.setViewVisibility(R.id.widget_footer, View.GONE);
        card.setTextViewText(R.id.widget_heading, agenda.heading());
        card.setTextViewText(R.id.widget_chip, agenda.lessons == null
            ? context.getString(R.string.widget_timetable) : pairs(agenda.lessons.length()));
        boolean hasLessons = agenda.lessons != null;
        int color = hasLessons && agenda.lessons.length() == 4 ? R.color.widget_yellow : R.color.widget_mint;
        card.setTextColor(R.id.widget_chip, context.getColor(color));
        card.setViewVisibility(R.id.widget_message, hasLessons ? View.GONE : View.VISIBLE);
        if (!hasLessons) {
            card.setTextViewText(R.id.widget_message, agenda.message);
            return card;
        }
        int count = agenda.lessons.length();
        float scale = Math.max(1f, context.getResources().getConfiguration().fontScale);
        float effectiveHeight = height / scale;
        int limit = Math.max(1, Math.min(8, (int) ((effectiveHeight - 65) / 37)));
        if (count > limit || !agenda.message.isEmpty())
            limit = Math.max(1, Math.min(limit, (int) ((effectiveHeight - 81) / 37)));
        for (int i = 0; i < Math.min(limit, count); i++) {
            JSONObject lesson = agenda.lessons.optJSONObject(i);
            if (lesson == null) continue;
            RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.schedule_widget_lesson);
            String start = lesson.optString("start"), end = lesson.optString("end");
            row.setTextViewText(R.id.widget_lesson_time, start.isEmpty() ? "№ " + lesson.optInt("number", i + 1) : start);
            row.setTextViewText(R.id.widget_lesson_name, lesson.optString("name"));
            String room = lesson.optString("room");
            String detail = end.isEmpty() ? "" : "до " + end;
            if (!room.isEmpty()) detail = detail.isEmpty() ? room : detail + " · " + room;
            row.setTextViewText(R.id.widget_lesson_detail, detail);
            row.setViewVisibility(R.id.widget_lesson_detail, detail.isEmpty() ? View.GONE : View.VISIBLE);
            card.addView(R.id.widget_lessons, row);
        }
        String footer = count > limit ? "Ещё " + pairs(count - limit) + " в Diary" : agenda.message;
        if (!footer.isEmpty() && effectiveHeight >= 122) {
            card.setTextViewText(R.id.widget_footer, footer);
            card.setViewVisibility(R.id.widget_footer, View.VISIBLE);
        }
        return card;
    }

    private static String pairs(int count) {
        int last = count % 10, tens = count % 100;
        return count + " " + (tens >= 11 && tens <= 14 ? "пар" : last == 1 ? "пара"
            : last >= 2 && last <= 4 ? "пары" : "пар");
    }

    private static final class Agenda {
        final LocalDate date;
        final JSONArray lessons;
        final String message;

        Agenda(LocalDate date, JSONArray lessons, String message) {
            this.date = date;
            this.lessons = lessons;
            this.message = message;
        }

        static Agenda select(JSONObject schedule, LocalDate today) {
            JSONArray current = schedule.optJSONArray(today.toString());
            if (current != null && current.length() > 0) return new Agenda(today, current, "");
            for (int offset = 1; offset < 21; offset++) {
                LocalDate next = today.plusDays(offset);
                JSONArray upcoming = schedule.optJSONArray(next.toString());
                if (upcoming != null && upcoming.length() > 0)
                    return new Agenda(next, upcoming, current == null ? "" : "Сегодня пар нет");
            }
            return new Agenda(today, null, current == null ? "На сегодня нет данных. Открой Diary."
                : "Сегодня пар нет");
        }

        String heading() {
            LocalDate today = LocalDate.now();
            if (date.equals(today)) return "Сегодня · " + DATE.format(date);
            if (date.equals(today.plusDays(1))) return "Завтра · " + DATE.format(date);
            return DateTimeFormatter.ofPattern("EEE, d MMM", DATE.getLocale()).format(date);
        }
    }
}
