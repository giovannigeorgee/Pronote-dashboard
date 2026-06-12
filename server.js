// server.js — PRONOTE dashboard backend.
//
// Serves a single-page app (see ./public) and a small JSON API on top of PRONOTE:
//   • POST /api/login      log in with school + username + password
//   • POST /api/logout     forget the current session
//   • GET  /api/me         who is logged in (used to decide login vs. dashboard)
//   • GET  /api/schools    list of supported schools for the login dropdown
//   • GET  /api/timetable  weekly timetable     (?offset=0)
//   • GET  /api/grades     marks + averages for the current period
//   • GET  /api/homework   homework grouped by day (?offset=0)
//   • GET  /api/exams      upcoming exams (lessons flagged as a test)
//
// The password is used once to log in, then thrown away — only the rotating
// PRONOTE token is kept (in credentials.json) so the server survives a restart.
//
// Run it with:  npm start   (or: node server.js)

import { readFile, writeFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pronote from "pawnote";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const CREDS_PATH = path.join(__dirname, "credentials.json");
const PORT = process.env.PORT || 3000;
const CACHE_MS = 10 * 60 * 1000; // 10 minutes

/* ------------------------------------------------------------------ */
/* Schools — the login dropdown reads this. Add more entries here.      */
/* The `url` is the PRONOTE instance base, ending in /pronote/.         */
/* ------------------------------------------------------------------ */

const SCHOOLS = {
  "college-de-la-salle": {
    name: "Collège De La Salle",
    url: "https://3010014e.index-education.net/pronote/",
  },
};

/* ------------------------------------------------------------------ */
/* PRONOTE session state (one logged-in student at a time)             */
/* ------------------------------------------------------------------ */

let session = null;
let student = null; // { name, className, school, schoolKey }
let loginInFlight = null;

function studentFromSession(s, schoolKey) {
  const me = s.userResource;
  return {
    name: me?.name ?? "Élève",
    className: me?.className ?? null,
    school: me?.establishmentName ?? SCHOOLS[schoolKey]?.name ?? null,
    schoolKey: schoolKey ?? null,
  };
}

async function loadSaved() {
  try {
    return JSON.parse(await readFile(CREDS_PATH, "utf8"));
  } catch {
    return null;
  }
}

async function save(refresh, deviceUUID, schoolKey) {
  await writeFile(
    CREDS_PATH,
    JSON.stringify({ ...refresh, deviceUUID, schoolKey }, null, 2),
    "utf8"
  );
}

// Log in with a username + password (the password is never stored).
async function loginWithCredentials({ schoolKey, username, password }) {
  const school = SCHOOLS[schoolKey];
  if (!school) throw new Error("Établissement inconnu.");

  const saved = await loadSaved();
  const deviceUUID = saved?.deviceUUID ?? randomUUID();
  const s = pronote.createSessionHandle();

  const refresh = await pronote.loginCredentials(s, {
    url: school.url,
    kind: pronote.AccountKind.STUDENT,
    username,
    password,
    deviceUUID,
  });

  await save(refresh, deviceUUID, schoolKey);
  session = s;
  student = studentFromSession(s, schoolKey);
  cache.clear();
  return student;
}

// Log in again from the saved token (no password). Used on startup and to
// recover from an expired session. Returns null if there's nothing saved.
async function loginWithSavedToken() {
  if (loginInFlight) return loginInFlight;
  loginInFlight = (async () => {
    const saved = await loadSaved();
    if (!saved?.token) return null;
    const s = pronote.createSessionHandle();
    const refresh = await pronote.loginToken(s, {
      url: saved.url,
      kind: saved.kind,
      username: saved.username,
      token: saved.token,
      deviceUUID: saved.deviceUUID,
      navigatorIdentifier: saved.navigatorIdentifier,
    });
    await save(refresh, saved.deviceUUID, saved.schoolKey);
    session = s;
    student = studentFromSession(s, saved.schoolKey);
    return student;
  })();
  try {
    return await loginInFlight;
  } finally {
    loginInFlight = null;
  }
}

// Runs a PRONOTE call; if the session died, re-logs in once from the token and
// retries. Throws AuthError (401) if there's no usable session at all.
class AuthError extends Error {}

async function withSession(fn) {
  if (!session) {
    const ok = await loginWithSavedToken().catch(() => null);
    if (!ok) throw new AuthError("Non connecté.");
  }
  try {
    return await fn(session);
  } catch (firstError) {
    try {
      session = null;
      const ok = await loginWithSavedToken();
      if (!ok) throw new AuthError("Session expirée.");
      return await fn(session);
    } catch (retryError) {
      if (retryError instanceof AuthError) throw retryError;
      throw firstError;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Small formatting helpers                                            */
/* ------------------------------------------------------------------ */

const cache = new Map(); // key -> { at, payload }

const timeLabel = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const num = (n) => Number(n).toLocaleString("fr-FR", { maximumFractionDigits: 2 });

const GRADE_LABELS = {
  "-1": "Erreur",
  1: "Abs",
  2: "Disp",
  3: "N.Not",
  4: "Inapte",
  5: "Non rendu",
  8: "Félicit.",
};

// A GradeValue is { kind, points }. Turn it into something printable.
function gradeStr(gv) {
  if (!gv) return null;
  if (gv.kind === pronote.GradeKind.Grade) return num(gv.points);
  if (gv.kind === pronote.GradeKind.AbsentZero || gv.kind === pronote.GradeKind.UnreturnedZero) return "0";
  return GRADE_LABELS[gv.kind] ?? num(gv.points);
}

function weekStartFor(offset) {
  // Sunday → Saturday window so it works for Mon–Fri and Sun–Thu schools alike.
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay() + offset * 7);
  return d;
}

function stripHtml(s) {
  if (!s) return "";
  return String(s)
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|li)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------ */
/* Timetable                                                           */
/* ------------------------------------------------------------------ */

async function getWeek(offset) {
  const start = weekStartFor(offset);
  const key = `week:${dayKey(start)}`;

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payload;

  const end = new Date(start);
  end.setDate(end.getDate() + 7);

  const payload = await withSession(async (s) => {
    const timetable = await pronote.timetableFromIntervals(s, start, end);
    pronote.parseTimetable(s, timetable, {
      withSuperposedCanceledClasses: false,
      withCanceledClasses: true,
      withPlannedClasses: true,
    });

    const byDay = new Map();
    for (const item of timetable.classes) {
      const k = dayKey(item.startDate);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push({
        sort: item.startDate.getTime(),
        startLabel: timeLabel(item.startDate),
        endLabel: timeLabel(item.endDate),
        subject:
          item.is === "lesson"
            ? (item.subject?.name ?? "Cours")
            : (item.title || (item.is === "detention" ? "Retenue" : "Activité")),
        teachers: item.teacherNames ?? [],
        rooms: item.classrooms ?? [],
        canceled: item.canceled === true,
        test: item.test === true,
        status: item.status ?? null,
        color: item.backgroundColor || null,
      });
    }

    const todayKey = dayKey(new Date());
    const days = [...byDay.keys()].sort().map((k) => {
      const [y, m, d] = k.split("-").map(Number);
      const date = new Date(y, m - 1, d);
      return {
        date: k,
        label: cap(date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })),
        isToday: k === todayKey,
        items: byDay.get(k).sort((a, b) => a.sort - b.sort),
      };
    });

    const last = new Date(start);
    last.setDate(last.getDate() + 6);
    const weekLabel =
      start.toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) +
      " → " +
      last.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

    return { offset, weekLabel, days };
  });

  cache.set(key, { at: Date.now(), payload });
  return payload;
}

/* ------------------------------------------------------------------ */
/* Grades                                                              */
/* ------------------------------------------------------------------ */

function gradesPeriod(s) {
  const tab = s.userResource?.tabs?.get(pronote.TabLocation.Grades);
  if (!tab) throw new Error("L'onglet Notes n'est pas disponible pour ce compte.");
  return tab.defaultPeriod ?? tab.periods?.[0] ?? null;
}

async function getGrades() {
  const key = "grades";
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payload;

  const payload = await withSession(async (s) => {
    const period = gradesPeriod(s);
    if (!period) throw new Error("Aucune période de notes trouvée.");
    const overview = await pronote.gradesOverview(s, period);

    const subjects = (overview.subjectsAverages ?? []).map((a) => ({
      subject: a.subject?.name ?? "Matière",
      color: a.backgroundColor || null,
      student: gradeStr(a.student),
      classAverage: gradeStr(a.class_average),
      min: gradeStr(a.min),
      max: gradeStr(a.max),
      outOf: gradeStr(a.outOf),
    }));

    const grades = (overview.grades ?? [])
      .map((g) => ({
        id: g.id,
        subject: g.subject?.name ?? "Matière",
        sort: g.date instanceof Date ? g.date.getTime() : 0,
        date: g.date instanceof Date
          ? cap(g.date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" }))
          : "",
        value: gradeStr(g.value),
        outOf: gradeStr(g.outOf),
        coefficient: g.coefficient ?? 1,
        average: gradeStr(g.average),
        min: gradeStr(g.min),
        max: gradeStr(g.max),
        comment: g.comment || "",
        isBonus: g.isBonus === true,
        isOptional: g.isOptional === true,
      }))
      .sort((a, b) => b.sort - a.sort);

    return {
      period: period.name ?? "Période en cours",
      overallAverage: gradeStr(overview.overallAverage),
      classAverage: gradeStr(overview.classAverage),
      subjects,
      grades,
    };
  });

  cache.set(key, { at: Date.now(), payload });
  return payload;
}

/* ------------------------------------------------------------------ */
/* Homework                                                            */
/* ------------------------------------------------------------------ */

const DIFFICULTY = { 0: null, 1: "Facile", 2: "Moyen", 3: "Difficile" };

async function getHomework(offset) {
  const start = weekStartFor(offset);
  const key = `hw:${dayKey(start)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payload;

  const end = new Date(start);
  end.setDate(end.getDate() + 7);

  const payload = await withSession(async (s) => {
    const assignments = await pronote.assignmentsFromIntervals(s, start, end);

    const byDay = new Map();
    for (const a of assignments) {
      const due = a.deadline instanceof Date ? a.deadline : new Date(a.deadline);
      const k = dayKey(due);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push({
        id: a.id,
        subject: a.subject?.name ?? "Matière",
        color: a.backgroundColor || null,
        description: stripHtml(a.description),
        done: a.done === true,
        difficulty: DIFFICULTY[a.difficulty] ?? null,
        attachments: (a.attachments ?? []).map((at) => at.name).filter(Boolean),
        sort: due.getTime(),
      });
    }

    const todayKey = dayKey(new Date());
    const days = [...byDay.keys()].sort().map((k) => {
      const [y, m, d] = k.split("-").map(Number);
      const date = new Date(y, m - 1, d);
      return {
        date: k,
        label: cap(date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })),
        isToday: k === todayKey,
        items: byDay.get(k).sort((a, b) => a.sort - b.sort),
      };
    });

    const last = new Date(start);
    last.setDate(last.getDate() + 6);
    const weekLabel =
      start.toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) +
      " → " +
      last.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

    return { offset, weekLabel, days };
  });

  cache.set(key, { at: Date.now(), payload });
  return payload;
}

/* ------------------------------------------------------------------ */
/* Exams — lessons flagged as a test across the next few weeks         */
/* ------------------------------------------------------------------ */

async function getExams() {
  const key = "exams";
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payload;

  const weeks = await Promise.all([0, 1, 2, 3].map((o) => getWeek(o)));
  const todayKey = dayKey(new Date());

  const exams = [];
  for (const w of weeks) {
    for (const day of w.days) {
      if (day.date < todayKey) continue;
      for (const it of day.items) {
        if (!it.test || it.canceled) continue;
        exams.push({
          date: day.date,
          dayLabel: day.label,
          isToday: day.date === todayKey,
          startLabel: it.startLabel,
          endLabel: it.endLabel,
          subject: it.subject,
          teachers: it.teachers,
          rooms: it.rooms,
          color: it.color,
        });
      }
    }
  }
  exams.sort((a, b) => (a.date + a.startLabel).localeCompare(b.date + b.startLabel));

  const payload = { exams };
  cache.set(key, { at: Date.now(), payload });
  return payload;
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.join(PUBLIC_DIR, rel);
  // Stay inside public/.
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) throw new Error("dir");
    const data = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[path.extname(filePath)] || "application/octet-stream" });
    res.end(data);
  } catch {
    // Unknown path → hand back the app shell so client routing can take over.
    try {
      const data = await readFile(path.join(PUBLIC_DIR, "index.html"));
      res.writeHead(200, { "content-type": MIME[".html"] });
      res.end(data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  }
}

function explainLoginError(error) {
  if (error instanceof pronote.BadCredentialsError) return "Identifiant ou mot de passe incorrect.";
  if (error instanceof pronote.SecurityError)
    return "Votre établissement demande une étape de sécurité supplémentaire (PIN / double authentification).";
  if (error instanceof pronote.RateLimitedError || error instanceof pronote.SuspendedIPError)
    return "Trop de tentatives. Patientez quelques minutes puis réessayez.";
  return error?.message ?? "Connexion impossible.";
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const { pathname } = url;

  try {
    // ---- API ----
    if (pathname.startsWith("/api/")) {
      if (pathname === "/api/schools") {
        return sendJson(res, 200, {
          schools: Object.entries(SCHOOLS).map(([key, v]) => ({ key, name: v.name })),
        });
      }

      if (pathname === "/api/me") {
        if (!session) await loginWithSavedToken().catch(() => null);
        return sendJson(res, 200, { authenticated: Boolean(session), student });
      }

      if (pathname === "/api/login" && req.method === "POST") {
        const body = await readBody(req);
        const schoolKey = String(body.school || "").trim();
        const username = String(body.username || "").trim();
        const password = String(body.password || "");
        if (!schoolKey || !username || !password) {
          return sendJson(res, 400, { error: "Veuillez remplir tous les champs." });
        }
        try {
          const me = await loginWithCredentials({ schoolKey, username, password });
          return sendJson(res, 200, { ok: true, student: me });
        } catch (error) {
          return sendJson(res, 401, { error: explainLoginError(error) });
        }
      }

      if (pathname === "/api/logout" && req.method === "POST") {
        session = null;
        student = null;
        cache.clear();
        return sendJson(res, 200, { ok: true });
      }

      // Everything below needs a session.
      const offset = Math.max(-52, Math.min(52, parseInt(url.searchParams.get("offset") || "0", 10) || 0));
      let data;
      if (pathname === "/api/timetable") data = await getWeek(offset);
      else if (pathname === "/api/grades") data = await getGrades();
      else if (pathname === "/api/homework") data = await getHomework(offset);
      else if (pathname === "/api/exams") data = await getExams();
      else return sendJson(res, 404, { error: "Not found" });

      return sendJson(res, 200, data);
    }

    if (pathname === "/favicon.ico") {
      return serveStatic(req, res, "/favicon.svg");
    }

    // ---- Static SPA ----
    return await serveStatic(req, res, pathname);
  } catch (error) {
    if (error instanceof AuthError) return sendJson(res, 401, { error: error.message });
    return sendJson(res, 500, { error: error?.message ?? String(error) });
  }
});

// Try a silent token login on startup (nice, not required).
loginWithSavedToken()
  .then((me) => {
    if (me) console.log(`✔ Session restaurée : ${me.name}${me.className ? ` (${me.className})` : ""}`);
    else console.log("ℹ Aucune session enregistrée — connexion via la page de login.");
  })
  .catch((e) => console.log(`ℹ Pas de session restaurée (${e?.message ?? e}).`));

server.listen(PORT, () => {
  console.log(`✔ Serveur lancé sur http://localhost:${PORT}`);
});
