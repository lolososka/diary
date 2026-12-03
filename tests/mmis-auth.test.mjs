import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as httpsServer } from "node:https";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createDiaryServer } from "../server/mmis.mjs";

const publicOrigin = "https://diary.example.test";
const trusted = getCACertificates("default");
const calls = [];
const resources = [];
let directory;
let upstreamOptions;
let origin;
let settings;
let wrongGradeOwner = false;

async function listen(server, scheme) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push(server);
  return scheme + "://127.0.0.1:" + server.address().port;
}

function provider(name) {
  const codes = new Set(["student-a", "student-b", "student-android"]);
  return httpsServer(upstreamOptions, (req, res) => {
    const url = new URL(req.url, "https://provider.test");
    if (url.pathname === "/api/auth/OAuth/Token") {
      const code = url.searchParams.get("code");
      const expected =
        url.searchParams.get("client_id") === name &&
        url.searchParams.get("client_secret") === "fixture-secret-" + name &&
        url.searchParams.get("redirect_uri") ===
          publicOrigin + "/auth/mmis/callback";
      if (!expected || !codes.delete(code)) {
        res.writeHead(400).end();
        return;
      }
      calls.push(name + ":" + code);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          user: { userID: code === "student-a" ? -12 : -13 },
          access_token: "fixture-token-" + name + "-" + code,
        }),
      );
      return;
    }
    if (url.pathname === "/authorized/student.csv") {
      const token = req.headers.authorization || "";
      if (!token.startsWith("Bearer fixture-token-" + name + "-")) {
        res.writeHead(401).end();
        return;
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.end(
        "Group;Date;Pair;Subject;Grade\nT1;2026-12-03;1;" +
          token.slice(-9) +
          ";5\n",
      );
      return;
    }
    if (url.pathname === "/authorized/student-grades") {
      const token = req.headers.authorization || "";
      if (!token.startsWith("Bearer fixture-token-" + name + "-")) {
        res.writeHead(401).end();
        return;
      }
      const firstStudent = token.endsWith("student-a");
      const studentId = wrongGradeOwner ? -99 : firstStudent ? -12 : -13;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          studentId,
          internalData: "discarded",
          subjects: [
            {
              subject: "Physics",
              marks: [
                {
                  value: firstStudent ? 5 : 2,
                  date: "2026-12-03",
                  kind: "Test",
                },
              ],
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "diary-auth-"));
  const key = join(directory, "fixture.key");
  const cert = join(directory, "fixture.pem");
  execFileSync(
    process.env.OPENSSL || "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  upstreamOptions = { key: await readFile(key), cert: await readFile(cert) };
  setDefaultCACertificates([...trusted, upstreamOptions.cert]);
  const first = await listen(provider("first"), "https");
  const second = await listen(provider("second"), "https");
  settings = {
    DIARY_ORIGIN: publicOrigin,
    MMIS_PROVIDERS: JSON.stringify([
      {
        id: "first",
        name: "Первое учреждение",
        origin: first,
        clientId: "first",
        clientSecret: "fixture-secret-first",
        csvPath: "/authorized/student.csv",
        gradesPath: "/authorized/student-grades",
      },
      {
        id: "second",
        name: "Второе учреждение",
        origin: second,
        clientId: "second",
        clientSecret: "fixture-secret-second",
      },
    ]),
  };
  origin = await listen(createDiaryServer(settings), "http");
});

after(async () => {
  await Promise.all(
    resources.map(
      (server) =>
        new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        }),
    ),
  );
  setDefaultCACertificates(trusted);
  if (directory) {
    await Promise.allSettled(
      ["fixture.key", "fixture.pem"].map((file) =>
        unlink(join(directory, file)),
      ),
    );
    await rmdir(directory);
  }
});

function call(path, cookie, other = {}) {
  return fetch(origin + path, {
    ...other,
    redirect: "manual",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...other.headers },
  });
}

async function begin(id) {
  const response = await call("/auth/mmis/start?provider=" + id);
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.protocol, "https:");
  assert.equal(location.pathname, "/WebApp/");
  const url = new URL(location.hash.slice(1), location.origin);
  assert.equal(url.pathname, "/Authorize");
  assert.equal(url.searchParams.get("client_id"), id);
  assert.equal(
    url.searchParams.get("redirect_uri"),
    publicOrigin + "/auth/mmis/callback",
  );
  assert.equal(url.searchParams.has("client_secret"), false);
  const set = response.headers.getSetCookie()[0];
  assert.match(set, /; Secure; HttpOnly; SameSite=Lax$/);
  return { cookie: set.split(";")[0], state: url.searchParams.get("state") };
}

async function finish(browser, code) {
  const response = await call(
    "/auth/mmis/callback?" +
      new URLSearchParams({ state: browser.state, code }),
    browser.cookie,
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/?mmis=account");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const cookie = response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("__Host-diary-session="));
  assert.match(cookie, /; Secure; HttpOnly; SameSite=Lax$/);
  assert.doesNotMatch(cookie, /fixture-token/);
  return cookie.split(";")[0];
}

test("strict HTTPS provider configuration and no open redirect", async () => {
  const providers = JSON.parse(settings.MMIS_PROVIDERS);
  for (const invalid of [
    { origin: "http://provider.test" },
    { csvPath: "//elsewhere.test/data" },
    { gradesPath: "//elsewhere.test/data" },
  ]) {
    const value = JSON.stringify([{ ...providers[0], ...invalid }]);
    assert.throws(() =>
      createDiaryServer({ ...settings, MMIS_PROVIDERS: value }),
    );
  }
  const response = await call(
    "/auth/mmis/start?provider=https://elsewhere.test",
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("location"), null);
  assert.equal(await (await call("/healthz")).text(), "ok");
});

test("Render can start before MMIS is configured, with the login endpoints closed", async () => {
  const bootstrap = {
    RENDER: "true",
    RENDER_EXTERNAL_URL: "https://diary-mmis.onrender.com",
  };
  assert.throws(() => createDiaryServer(bootstrap));
  const url = await listen(
    createDiaryServer({
      ...bootstrap,
      DIARY_ALLOW_UNCONFIGURED: "true",
    }),
    "http",
  );
  assert.equal((await fetch(url + "/healthz")).status, 200);
  assert.deepEqual(await (await fetch(url + "/api/mmis/session")).json(), {
    connected: false,
    configured: false,
    providers: [],
  });
  assert.equal(
    (await fetch(url + "/auth/mmis/start", { redirect: "manual" })).status,
    503,
  );
  assert.equal((await fetch(url + "/api/mmis/grades")).status, 401);
});

test("OAuth state is single-use, providers and student data are isolated, logout removes only its session", async () => {
  const html = await (await call("/")).text();
  assert.match(html, /name="diary-mmis-account" content="enabled"/);
  assert.doesNotMatch(html, /fixture-secret/);
  const unconnected = await (await call("/api/mmis/session")).json();
  assert.equal(unconnected.connected, false);
  assert.deepEqual(
    unconnected.providers.map(({ id }) => id),
    ["first", "second"],
  );
  assert.equal((await call("/api/mmis/csv")).status, 401);
  assert.equal((await call("/api/mmis/grades")).status, 401);

  const alice = await begin("first");
  const bob = await begin("first");
  const second = await begin("second");
  const wrong = await call(
    "/auth/mmis/callback?state=" + alice.state + "&code=student-a",
    bob.cookie,
  );
  assert.equal(wrong.status, 400);
  assert.deepEqual(calls, []);
  const firstCookie = await finish(alice, "student-a");
  const secondCookie = await finish(bob, "student-b");
  const otherCookie = await finish(second, "student-a");
  assert.deepEqual(calls, [
    "first:student-a",
    "first:student-b",
    "second:student-a",
  ]);
  assert.equal(
    (
      await call(
        "/auth/mmis/callback?state=" + alice.state + "&code=student-a",
        alice.cookie,
      )
    ).status,
    400,
  );

  const one = await (await call("/api/mmis/session", firstCookie)).json();
  const two = await (await call("/api/mmis/session", secondCookie)).json();
  const other = await (await call("/api/mmis/session", otherCookie)).json();
  assert.match(one.scope, /^[a-f0-9]{64}$/);
  assert.notEqual(one.scope, two.scope);
  assert.notEqual(one.scope, other.scope);
  assert.equal(other.csv, false);
  assert.equal(one.grades, true);
  assert.equal((await call("/api/mmis/csv", otherCookie)).status, 503);
  assert.equal((await call("/api/mmis/grades", otherCookie)).status, 503);
  for (const [cookie, scope, grade] of [
    [firstCookie, one.scope, "student-a"],
    [secondCookie, two.scope, "student-b"],
  ]) {
    const response = await call("/api/mmis/csv", cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-diary-account"), scope);
    assert.match(await response.text(), new RegExp(grade));
  }
  for (const [cookie, scope, grade] of [
    [firstCookie, one.scope, 5],
    [secondCookie, two.scope, 2],
  ]) {
    const response = await call("/api/mmis/grades", cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-diary-account"), scope);
    const result = await response.json();
    assert.deepEqual(Object.keys(result), ["subjects"]);
    assert.equal(result.subjects[0].marks[0].value, grade);
  }
  wrongGradeOwner = true;
  assert.equal((await call("/api/mmis/grades", firstCookie)).status, 403);
  wrongGradeOwner = false;
  assert.equal(
    (
      await call("/auth/mmis/logout", firstCookie, {
        method: "POST",
        headers: { Origin: "https://elsewhere.test" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call("/auth/mmis/logout", firstCookie, {
        method: "POST",
        headers: { Origin: publicOrigin },
      })
    ).status,
    204,
  );
  assert.equal((await call("/api/mmis/csv", firstCookie)).status, 401);
  assert.equal((await call("/api/mmis/csv", secondCookie)).status, 200);
});

test("the Android login belongs to the APK flow and the confirmation can be redeemed only once", async () => {
  const proof = randomBytes(32).toString("hex");
  const challenge = createHash("sha256").update(proof).digest("hex");
  const prepare = await call("/auth/mmis/apk/prepare?provider=first", "", {
    method: "POST",
    headers: { "X-Diary-Challenge": challenge },
  });
  assert.equal(prepare.status, 200);
  const { launch } = await prepare.json();
  const start = () => call("/auth/mmis/apk/start?launch=" + launch);
  const handoff = await start();
  assert.equal(handoff.status, 303);
  assert.equal((await start()).status, 400);
  const authorization = new URL(handoff.headers.get("location"));
  const { searchParams } = new URL(authorization.hash.slice(1), authorization.origin);
  assert.equal(searchParams.get("redirect_uri"), publicOrigin + "/auth/mmis/callback");
  assert.equal(authorization.href.includes(challenge), false);
  const cookie = handoff.headers.getSetCookie()[0].split(";")[0];
  const redeem = (verifier) => call("/auth/mmis/apk/redeem", "", {
    method: "POST",
    headers: { "X-Diary-Verifier": verifier },
  });
  assert.equal((await redeem(proof)).status, 404);
  const callback = await call("/auth/mmis/callback?" + new URLSearchParams({
    state: searchParams.get("state"),
    code: "student-android",
  }), cookie);
  assert.equal(callback.status, 200);
  assert.equal(callback.headers.getSetCookie().some((line) => line.startsWith("__Host-diary-session=")), false);
  const html = await callback.text();
  assert.match(html, /io\.github\.lolososka\.diary:\/\/mmis\/return/);
  assert.doesNotMatch(html, /student-android|fixture-token/);
  assert.equal((await redeem("0".repeat(64))).status, 404);
  const response = await redeem(proof);
  assert.equal(response.status, 200);
  const credentials = await response.json();
  assert.deepEqual(Object.keys(credentials), ["session"]);
  assert.match(credentials.session, /^[a-f0-9]{64}$/);
  assert.equal((await redeem(proof)).status, 404);
  assert.equal((await call("/api/mmis/grades", "__Host-diary-session=" + credentials.session)).status, 401);
  const headers = { Authorization: "Diary " + credentials.session };
  const grades = await call("/api/mmis/grades", "", { headers });
  assert.equal(grades.status, 200);
  assert.equal((await grades.json()).subjects[0].marks[0].value, 2);
  assert.equal((await call("/auth/mmis/logout", "", { method: "POST", headers })).status, 204);
  assert.equal((await call("/api/mmis/grades", "", { headers })).status, 401);
});
