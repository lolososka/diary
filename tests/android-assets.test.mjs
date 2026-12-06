import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// The APK serves only the files DiaryActivity lists, so a module missing there leaves a blank screen.
test("every module the page loads is packaged and served by the Android app", () => {
  const modules = new Set(["app.js"]);
  for (const file of modules)
    for (const [, name] of read(`../docs/${file}`).matchAll(/^\s*(?:import|export)\b[^;]*?from\s+"\.\/([\w-]+\.js)"/gmu))
      modules.add(name);
  const served = new Set([...read("../android/src/io/github/lolososka/diary/DiaryActivity.java")
    .matchAll(/case "([\w./-]+)":/gu)].map(([, name]) => name));
  const packaged = new Set([...read("../android/build.py").matchAll(/WEB \/ "([\w.-]+)"/gu)].map(([, name]) => name));
  for (const name of modules) {
    assert.ok(served.has(name), `${name} is not served by DiaryActivity`);
    assert.ok(packaged.has(name), `${name} is not copied by android/build.py`);
  }
  assert.ok(modules.has("grade-report.js") && modules.has("schedule.js"));
});

// Android 14 refuses a job with a network constraint, and so crashes the app, without this permission.
test("the app declares every permission its background checks need", () => {
  const manifest = read("../android/AndroidManifest.xml");
  const permissions = new Set([...manifest.matchAll(/uses-permission android:name="android\.permission\.(\w+)"/gu)]
    .map(([, name]) => name));
  const notifier = read("../android/src/io/github/lolososka/diary/GradeNotifier.java");
  if (/setRequiredNetworkType/u.test(notifier)) assert.ok(permissions.has("ACCESS_NETWORK_STATE"));
  if (/setPersisted\(true\)/u.test(notifier)) assert.ok(permissions.has("RECEIVE_BOOT_COMPLETED"));
  if (/POST_NOTIFICATIONS/u.test(notifier)) assert.ok(permissions.has("POST_NOTIFICATIONS"));
  assert.match(notifier, /catch \(RuntimeException error\)[^}]*Checks refused/su);
});
