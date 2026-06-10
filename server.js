// server.mjs — Step 2 of the PRONOTE dashboard: the weekly timetable page.
//
// What it does:
//   1. Logs into PRONOTE with the saved token from credentials.json (run auth-spike.mjs once first)
//   2. Serves a web page at http://localhost:3000 showing your week, with ‹ prev / next › navigation
//   3. Caches each week for 10 minutes so we don't hammer PRONOTE
//
// Run it with:  node server.mjs
// Stop it with: Ctrl+C in the terminal

import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import * as pronote from "pawnote";

const CREDS_PATH = new URL("./credentials.json", import.meta.url);
const PORT = process.env.PORT || 3000;
const CACHE_MS = 10 * 60 * 1000; // 10 minutes

/* ------------------------------------------------------------------ */
/* PRONOTE session (token only — never the password)                   */
/* ------------------------------------------------------------------ */

let session = null;
let loginInFlight = null; // so two requests can't log in at the same time

async function login() {
  if (loginInFlight) return loginInFlight;
  loginInFlight = (async () => {
    let saved;
    try {
      saved = JSON.parse(await readFile(CREDS_PATH, "utf8"));
    } catch {
      throw new Error("credentials.json not found. Run `node auth-spike.mjs` once, then restart the server.");
    }
    const s = pronote.createSessionHandle();
    const refresh = await pronote.loginToken(s, {
      url: saved.url,
      kind: saved.kind,
      username: saved.username,
      token: saved.token,
      deviceUUID: saved.deviceUUID,
      navigatorIdentifier: saved.navigatorIdentifier,
    });
    // PRONOTE rotates the token on every login — always keep the newest one.
    await writeFile(CREDS_PATH, JSON.stringify({ ...refresh, deviceUUID: saved.deviceUUID }, null, 2), "utf8");
    session = s;
    return s;
  })();
  try {
    return await loginInFlight;
  } finally {
    loginInFlight = null;
  }
}

// Runs a PRONOTE call; if the session died (they expire), logs in again once and retries.
async function withSession(fn) {
  if (!session) await login();
  try {
    return await fn(session);
  } catch (firstError) {
    try {
      session = null;
      await login();
      return await fn(session);
    } catch {
      throw firstError;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Timetable fetching + formatting                                     */
/* ------------------------------------------------------------------ */

const cache = new Map(); // weekKey -> { at, payload }

const timeLabel = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function weekStartFor(offset) {
  // Window runs Sunday → Saturday so it works for Mon–Fri schools AND Sun–Thu schools.
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay() + offset * 7);
  return d;
}

async function getWeek(offset) {
  const start = weekStartFor(offset);
  const key = dayKey(start);

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.payload, cached: true };

  const end = new Date(start);
  end.setDate(end.getDate() + 7);

  const payload = await withSession(async (s) => {
    const timetable = await pronote.timetableFromIntervals(s, start, end);
    pronote.parseTimetable(s, timetable, {
      withSuperposedCanceledClasses: false,
      withCanceledClasses: true,
      withPlannedClasses: true,
    });

    // Group lessons by day. All labels are formatted HERE (same timezone as the
    // data itself) so the browser never has to do any date math.
    const byDay = new Map();
    for (const item of timetable.classes) {
      const k = dayKey(item.startDate);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push({
        kind: item.is,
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
  return { ...payload, cached: false };
}

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

const PAGE = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Emploi du temps</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&display=swap" rel="stylesheet">
<style>
  :root{
    --paper:#fafbfd; --rule:#c9d6ea; --ink:#1e2a3a; --faded:#5f6f85;
    --violet:#5b4fc4; --red:#c8453a; --card:#ffffff;
  }
  *{box-sizing:border-box}
  html,body{margin:0}
  body{
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
    color:var(--ink);
    /* séyès : le quadrillage des copies françaises */
    background:
      linear-gradient(90deg, transparent 2.4rem, var(--violet) 2.4rem, var(--violet) calc(2.4rem + 1.5px), transparent calc(2.4rem + 1.5px)),
      repeating-linear-gradient(to bottom, var(--paper), var(--paper) 30px, var(--rule) 30px, var(--rule) 31px);
    min-height:100vh;
  }
  header{
    display:flex; align-items:baseline; gap:1rem; flex-wrap:wrap;
    padding:1.4rem 1.5rem .6rem 3.4rem;
  }
  h1{
    font-family:"Fraunces",Georgia,serif; font-weight:700; font-size:1.9rem;
    margin:0; letter-spacing:-.02em;
  }
  #weekLabel{
    font-family:"Fraunces",Georgia,serif; font-weight:600; font-size:1.05rem;
    color:var(--violet);
  }
  nav{margin-left:auto; display:flex; gap:.4rem}
  nav button{
    font:inherit; font-size:.9rem; color:var(--ink); background:var(--card);
    border:1px solid var(--rule); border-radius:8px; padding:.4rem .8rem; cursor:pointer;
  }
  nav button:hover{border-color:var(--violet); color:var(--violet)}
  nav button:focus-visible{outline:2px solid var(--violet); outline-offset:2px}
  main{
    display:flex; gap:1rem; align-items:flex-start;
    overflow-x:auto; scroll-snap-type:x proximity;
    padding:.8rem 1.5rem 2.5rem 3.4rem;
  }
  .day{
    flex:0 0 270px; scroll-snap-align:start;
    opacity:0; transform:translateY(8px); animation:rise .35s ease forwards;
  }
  @keyframes rise{to{opacity:1; transform:none}}
  @media (prefers-reduced-motion: reduce){ .day{animation:none; opacity:1; transform:none} }
  .day h2{
    font-family:"Fraunces",Georgia,serif; font-weight:600; font-size:1.02rem;
    margin:0 0 .55rem; padding-bottom:.3rem; border-bottom:2px solid var(--rule);
  }
  .day.today h2{border-bottom-color:var(--violet)}
  .eyebrow{
    display:block; font-family:inherit; font-size:.66rem; font-weight:600;
    letter-spacing:.12em; text-transform:uppercase; color:var(--violet);
  }
  .lesson{
    display:flex; gap:.7rem; background:var(--card);
    border:1px solid var(--rule); border-left:4px solid var(--accent,var(--rule));
    border-radius:10px; padding:.55rem .7rem; margin-bottom:.55rem;
  }
  .lesson.off{opacity:.55}
  .when{
    flex:0 0 3.1rem; font-size:.78rem; color:var(--faded);
    font-variant-numeric:tabular-nums; line-height:1.5; padding-top:.1rem;
  }
  .what{min-width:0}
  .subject{font-weight:600; font-size:.95rem; line-height:1.3}
  .off .subject{text-decoration:line-through}
  .meta{font-size:.8rem; color:var(--faded); margin-top:.12rem}
  .badge{
    display:inline-block; font-size:.64rem; font-weight:700; letter-spacing:.08em;
    border-radius:99px; padding:.12rem .5rem; margin-top:.35rem; margin-right:.3rem;
  }
  .badge.cancel{color:#fff; background:var(--red)}
  .badge.test{color:#fff; background:var(--violet)}
  .empty,.error{
    margin:3rem auto; max-width:32rem; text-align:center;
    font-family:"Fraunces",Georgia,serif; font-size:1.2rem; color:var(--faded);
  }
  .error{color:var(--red); font-family:inherit; font-size:.95rem; text-align:left;
    background:var(--card); border:1px solid var(--red); border-radius:10px; padding:1rem 1.2rem}
  .error code{background:var(--paper); padding:.1rem .35rem; border-radius:5px}
</style>
</head>
<body>
<header>
  <h1>Emploi du temps</h1>
  <span id="weekLabel"></span>
  <nav>
    <button id="prev" aria-label="Semaine précédente">‹</button>
    <button id="todayBtn">Aujourd'hui</button>
    <button id="next" aria-label="Semaine suivante">›</button>
  </nav>
</header>
<main id="main"></main>
<script>
(function () {
  var offset = 0;
  var main = document.getElementById("main");
  var weekLabel = document.getElementById("weekLabel");

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function render(data) {
    weekLabel.textContent = data.weekLabel;
    main.textContent = "";

    if (!data.days.length) {
      main.appendChild(el("p", "empty", "Pas de cours cette semaine."));
      return;
    }

    var todayCol = null;
    data.days.forEach(function (day, i) {
      var col = el("section", "day" + (day.isToday ? " today" : ""));
      col.style.animationDelay = (i * 70) + "ms";

      var h2 = el("h2");
      if (day.isToday) h2.appendChild(el("span", "eyebrow", "Aujourd'hui"));
      h2.appendChild(document.createTextNode(day.label));
      col.appendChild(h2);

      day.items.forEach(function (it) {
        var card = el("article", "lesson" + (it.canceled ? " off" : ""));
        if (it.color) card.style.setProperty("--accent", it.color);

        var when = el("div", "when");
        when.appendChild(el("div", null, it.startLabel));
        when.appendChild(el("div", null, it.endLabel));
        card.appendChild(when);

        var what = el("div", "what");
        what.appendChild(el("div", "subject", it.subject));
        var metaParts = [];
        if (it.rooms.length) metaParts.push("salle " + it.rooms.join(", "));
        if (it.teachers.length) metaParts.push(it.teachers.join(", "));
        if (metaParts.length) what.appendChild(el("div", "meta", metaParts.join(" · ")));
        if (it.canceled) what.appendChild(el("span", "badge cancel", it.status || "Annulé"));
        if (it.test) what.appendChild(el("span", "badge test", "Contrôle"));
        card.appendChild(what);

        col.appendChild(card);
      });

      main.appendChild(col);
      if (day.isToday) todayCol = col;
    });

    if (todayCol && offset === 0) {
      todayCol.scrollIntoView({ inline: "start", block: "nearest" });
      window.scrollTo(0, 0);
    }
  }

  function showError(message) {
    main.textContent = "";
    var box = el("div", "error");
    box.appendChild(el("div", null, "Connexion à PRONOTE impossible."));
    var fix = el("div");
    fix.style.marginTop = ".5rem";
    fix.appendChild(document.createTextNode("Dans le terminal : lance "));
    fix.appendChild(el("code", null, "node auth-spike.mjs"));
    fix.appendChild(document.createTextNode(" puis redémarre le serveur. Détail : " + message));
    box.appendChild(fix);
    main.appendChild(box);
  }

  function load() {
    main.textContent = "";
    main.appendChild(el("p", "empty", "Chargement…"));
    fetch("/api/timetable?offset=" + offset)
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { showError(res.j.error || "erreur inconnue"); return; }
        render(res.j);
      })
      .catch(function (e) { showError(String(e)); });
  }

  document.getElementById("prev").onclick = function () { offset -= 1; load(); };
  document.getElementById("next").onclick = function () { offset += 1; load(); };
  document.getElementById("todayBtn").onclick = function () { offset = 0; load(); };

  load();
})();
</script>
</body>
</html>`;

/* ------------------------------------------------------------------ */
/* HTTP server                                                         */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
    return;
  }

  if (url.pathname === "/api/timetable") {
    try {
      const offset = Math.max(-52, Math.min(52, parseInt(url.searchParams.get("offset") || "0", 10) || 0));
      const data = await getWeek(offset);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: error?.message ?? String(error) }));
    }
    return;
  }

  if (url.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

try {
  await login();
  const me = session.userResource;
  console.log(`✔ Connecté : ${me.name}${me.className ? ` (${me.className})` : ""}`);
} catch (error) {
  console.error(`✘ ${error?.message ?? error}`);
  process.exit(1);
}

server.listen(PORT, () => {
  console.log(`✔ Serveur lancé sur le port ${PORT}`);
  console.log(`→ Dans Codespaces : clique sur la notification "Open in Browser", ou onglet PORTS → icône 🌐`);
});
