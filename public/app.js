// app.js — the whole single-page app: login + dashboard (timetable, grades,
// homework, exams). No framework, just small render functions over the DOM.

const app = document.getElementById("app");

/* ---------------------------- tiny helpers ---------------------------- */

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "html") node.innerHTML = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") {
        for (const [prop, val] of Object.entries(v)) {
          if (prop.startsWith("--")) node.style.setProperty(prop, val);
          else node.style[prop] = val;
        }
      }
      else node.setAttribute(k, v);
    }
  }
  for (const c of [].concat(children ?? [])) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}
const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
const initials = (name) =>
  (name || "?").split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "?";

async function api(path, options) {
  const res = await fetch(path, options);
  let body = {};
  try { body = await res.json(); } catch {}
  if (res.status === 401) { state.student = null; renderLogin(); throw new AuthExpired(); }
  if (!res.ok) throw new Error(body.error || "Erreur réseau.");
  return body;
}
class AuthExpired extends Error {}

/* ------------------------------- icons -------------------------------- */
const icon = (paths) =>
  `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICONS = {
  calendar: icon('<rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9h18M8 2.5v4M16 2.5v4"/>'),
  grades: icon('<path d="M4 19.5V6a2 2 0 0 1 2-2h12v16H6a2 2 0 0 1-2-2z"/><path d="M9 8h6M9 12h6"/>'),
  homework: icon('<path d="M9 4h6l1 2h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3z"/><path d="M9 13l2 2 4-4"/>'),
  exams: icon('<path d="M12 3l2.4 5 5.6.6-4 3.9 1 5.5L12 16.8 6.9 18l1-5.5-4-3.9 5.6-.6z"/>'),
  logout: icon('<path d="M15 17l5-5-5-5M20 12H9M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3"/>'),
  prev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>',
  next: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 6l6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>',
};

/* ------------------------------- state -------------------------------- */
const state = {
  student: null,
  view: "timetable",
  offsets: { timetable: 0, homework: 0 },
};

/* ------------------------------- boot --------------------------------- */
(async function boot() {
  try {
    const me = await fetch("/api/me").then((r) => r.json());
    if (me.authenticated) { state.student = me.student; renderShell(); }
    else renderLogin();
  } catch {
    renderLogin();
  }
})();

/* ------------------------------- login -------------------------------- */
async function renderLogin() {
  clear(app);
  let schools = [];
  try { schools = (await api("/api/schools")).schools; } catch {}

  const card = el("div", { class: "login-card" }, [
    el("div", { class: "brand" }, [
      el("div", { class: "logo", text: "P" }),
      el("div", {}, [
        el("h1", { text: "Pronote" }),
        el("p", { text: "Votre tableau de bord scolaire" }),
      ]),
    ]),
    el("h2", { text: "Se connecter" }),
    el("p", { class: "sub", text: "Accédez à vos cours, notes et devoirs." }),
  ]);

  const form = el("form", { class: "login-form" });

  const schoolSelect = el(
    "select",
    { id: "school", required: "" },
    schools.length
      ? schools.map((s) => el("option", { value: s.key }, s.name))
      : [el("option", { value: "", disabled: "", selected: "" }, "Aucun établissement")]
  );
  form.appendChild(
    el("div", { class: "field" }, [el("label", { for: "school", text: "School" }), schoolSelect])
  );

  const userInput = el("input", { id: "username", type: "text", autocomplete: "username", placeholder: "Identifiant", required: "" });
  form.appendChild(
    el("div", { class: "field" }, [el("label", { for: "username", text: "Identifiant" }), userInput])
  );

  const passInput = el("input", { id: "password", type: "password", autocomplete: "current-password", placeholder: "Mot de passe", required: "" });
  form.appendChild(
    el("div", { class: "field" }, [el("label", { for: "password", text: "Mot de passe" }), passInput])
  );

  const errBox = el("div", { class: "login-error" });
  const submit = el("button", { class: "btn-primary", type: "submit", text: "Se connecter" });
  form.appendChild(submit);
  form.appendChild(errBox);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errBox.classList.remove("show");
    submit.disabled = true;
    submit.textContent = "Connexion…";
    try {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          school: schoolSelect.value,
          username: userInput.value,
          password: passInput.value,
        }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || "Connexion impossible.");
      state.student = body.student;
      renderShell();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.add("show");
      submit.disabled = false;
      submit.textContent = "Se connecter";
    }
  });

  card.appendChild(form);
  card.appendChild(
    el("p", { class: "login-foot", text: "Votre mot de passe sert uniquement à la connexion et n'est jamais enregistré." })
  );
  app.appendChild(el("div", { class: "login" }, card));
}

/* ------------------------------- shell -------------------------------- */
const NAV = [
  { key: "timetable", label: "Emploi du temps", icon: "calendar" },
  { key: "grades", label: "Notes", icon: "grades" },
  { key: "homework", label: "Devoirs", icon: "homework" },
  { key: "exams", label: "Évaluations", icon: "exams" },
];

function renderShell() {
  clear(app);
  const s = state.student || {};

  const nav = el("nav", { class: "nav" },
    NAV.map((n) =>
      el("button", {
        class: "nav-item" + (state.view === n.key ? " active" : ""),
        html: n.icon ? ICONS[n.icon] : "",
        onclick: () => { state.view = n.key; renderShell(); },
      }, [el("span", { text: n.label })])
    )
  );

  const sidebar = el("aside", { class: "sidebar" }, [
    el("div", { class: "workspace" }, [
      el("div", { class: "avatar", text: initials(s.name) }),
      el("div", { class: "who" }, [
        el("div", { class: "name", text: s.name || "Élève" }),
        el("div", { class: "meta", text: [s.className, s.school].filter(Boolean).join(" · ") || "Pronote" }),
      ]),
    ]),
    el("div", { class: "nav-section", text: "Espace élève" }),
    nav,
    el("div", { class: "spacer" }),
    el("button", { class: "logout", html: ICONS.logout, onclick: logout }, [el("span", { class: "lbl", text: "Déconnexion" })]),
  ]);

  const content = el("main", { class: "content", id: "content" });
  app.appendChild(el("div", { class: "shell" }, [sidebar, content]));
  renderView();
}

async function logout() {
  try { await fetch("/api/logout", { method: "POST" }); } catch {}
  state.student = null;
  state.view = "timetable";
  state.offsets = { timetable: 0, homework: 0 };
  renderLogin();
}

/* --------------------------- view dispatch ---------------------------- */
function topbar(title, rightChildren) {
  return el("header", { class: "topbar" }, [
    el("div", {}, [el("h2", { text: title })]),
    el("div", { class: "right" }, rightChildren || []),
  ]);
}

function weekNav(viewKey, labelEl) {
  const go = (delta) => { state.offsets[viewKey] += delta; renderView(); };
  return [
    labelEl,
    el("button", { class: "iconbtn", "aria-label": "Précédent", html: ICONS.prev, onclick: () => go(-1) }),
    el("button", { class: "pill", text: "Aujourd'hui", onclick: () => { state.offsets[viewKey] = 0; renderView(); } }),
    el("button", { class: "iconbtn", "aria-label": "Suivant", html: ICONS.next, onclick: () => go(1) }),
  ];
}

function renderView() {
  const content = document.getElementById("content");
  if (!content) return;
  const map = {
    timetable: viewTimetable,
    grades: viewGrades,
    homework: viewHomework,
    exams: viewExams,
  };
  (map[state.view] || viewTimetable)(content);
}

function loadingPage(content, title, right) {
  clear(content);
  content.appendChild(topbar(title, right));
  content.appendChild(
    el("div", { class: "page" }, [
      el("div", { class: "board" },
        [0, 1, 2].map(() =>
          el("div", { class: "col" }, [
            el("div", { class: "skeleton", style: { height: "20px", width: "60%", marginBottom: "14px" } }),
            ...[0, 1, 2].map(() => el("div", { class: "skeleton", style: { height: "62px", marginBottom: "9px" } })),
          ])
        )
      ),
    ])
  );
}

function errorPage(content, message) {
  const page = content.querySelector(".page") || content.appendChild(el("div", { class: "page" }));
  clear(page);
  page.appendChild(el("div", { class: "error-box", text: "Impossible de charger les données : " + message }));
}

/* ----------------------------- timetable ------------------------------ */
async function viewTimetable(content) {
  const label = el("span", { class: "week-label", text: "…" });
  loadingPage(content, "Emploi du temps", weekNav("timetable", label));
  let data;
  try { data = await api("/api/timetable?offset=" + state.offsets.timetable); }
  catch (e) { if (!(e instanceof AuthExpired)) errorPage(content, e.message); return; }

  label.textContent = data.weekLabel;
  const page = content.querySelector(".page");
  clear(page);

  if (!data.days.length) {
    page.appendChild(emptyState("🗓️", "Pas de cours cette semaine."));
    return;
  }
  const board = el("div", { class: "board" });
  data.days.forEach((day) => {
    const col = el("div", { class: "col" }, [
      el("div", { class: "col-head" + (day.isToday ? " today" : "") }, [
        el("span", { class: "d", text: day.label }),
        day.isToday ? el("span", { class: "today-dot", text: "Aujourd'hui" }) : null,
      ]),
    ]);
    day.items.forEach((it) => {
      const tags = [];
      if (it.canceled) tags.push(el("span", { class: "tag red", text: it.status || "Annulé" }));
      if (it.test) tags.push(el("span", { class: "tag blue", text: "Contrôle" }));
      const subParts = [];
      if (it.rooms.length) subParts.push("Salle " + it.rooms.join(", "));
      if (it.teachers.length) subParts.push(it.teachers.join(", "));
      col.appendChild(
        el("div", { class: "lesson" + (it.canceled ? " off" : ""), style: it.color ? { "--c": it.color } : null }, [
          el("div", { class: "time" }, [el("div", { text: it.startLabel }), el("div", { text: it.endLabel })]),
          el("div", { class: "body" }, [
            el("div", { class: "subj", text: it.subject }),
            subParts.length ? el("div", { class: "sub", text: subParts.join(" · ") }) : null,
            tags.length ? el("div", { class: "tags" }, tags) : null,
          ]),
        ])
      );
    });
    board.appendChild(col);
  });
  page.appendChild(board);
}

/* ------------------------------- grades ------------------------------- */
async function viewGrades(content) {
  loadingPage(content, "Notes", [el("span", { class: "week-label", text: "" })]);
  let data;
  try { data = await api("/api/grades"); }
  catch (e) { if (!(e instanceof AuthExpired)) errorPage(content, e.message); return; }

  clear(content);
  content.appendChild(topbar("Notes", [el("span", { class: "week-label", text: data.period || "" })]));
  const page = el("div", { class: "page" });
  content.appendChild(page);

  // Top stats
  page.appendChild(
    el("div", { class: "grade-top" }, [
      statCard("Moyenne générale", data.overallAverage, "/ 20"),
      statCard("Moyenne de classe", data.classAverage, "/ 20"),
      statCard("Notes saisies", String(data.grades.length), null, "sur la période"),
    ])
  );

  // Subject averages
  if (data.subjects.length) {
    page.appendChild(el("h3", { class: "section-title", text: "Moyennes par matière" }));
    const wrap = el("div", { class: "subjects" });
    data.subjects.forEach((sub) => {
      wrap.appendChild(
        el("div", { class: "subj-row", style: sub.color ? { "--c": sub.color } : null }, [
          el("span", { class: "dot" }),
          el("span", { class: "nm", text: sub.subject }),
          el("span", { class: "avg", html: sub.student != null ? `${sub.student}<small> / ${sub.outOf || "20"}</small>` : "—" }),
          el("span", { class: "cls", text: sub.classAverage != null ? "classe " + sub.classAverage : "" }),
        ])
      );
    });
    page.appendChild(wrap);
  }

  // Individual grades
  page.appendChild(el("h3", { class: "section-title", text: "Dernières notes" }));
  if (!data.grades.length) {
    page.appendChild(emptyState("📊", "Aucune note pour cette période."));
    return;
  }
  const list = el("div", { class: "grade-list" });
  data.grades.forEach((g) => {
    const info = [];
    if (g.date) info.push(g.date);
    if (g.coefficient && g.coefficient !== 1) info.push("coeff " + g.coefficient);
    if (g.average != null) info.push("moy. " + g.average);
    list.appendChild(
      el("div", { class: "grade-row", style: g.color ? { "--c": g.color } : null }, [
        el("span", { class: "dot" }),
        el("div", { class: "meta" }, [
          el("div", { class: "nm" }, [
            document.createTextNode(g.subject + " "),
            g.isBonus ? el("span", { class: "tag green", text: "Bonus" }) : null,
            g.isOptional ? el("span", { class: "tag gray", text: "Facultatif" }) : null,
          ]),
          g.comment ? el("div", { class: "dsc", text: g.comment }) : null,
        ]),
        el("div", { class: "info", text: info.join(" · ") }),
        el("div", { class: "mark", html: `${g.value ?? "—"}<small> / ${g.outOf || "20"}</small>` }),
      ])
    );
  });
  page.appendChild(list);
}

function statCard(k, v, unit, sub) {
  return el("div", { class: "card stat" }, [
    el("div", { class: "k", text: k }),
    el("div", { class: "v", html: (v != null && v !== "") ? `${v}${unit ? `<small> ${unit}</small>` : ""}` : "—" }),
    sub ? el("div", { class: "sub", text: sub }) : null,
  ]);
}

/* ------------------------------ homework ------------------------------ */
async function viewHomework(content) {
  const label = el("span", { class: "week-label", text: "…" });
  loadingPage(content, "Devoirs", weekNav("homework", label));
  let data;
  try { data = await api("/api/homework?offset=" + state.offsets.homework); }
  catch (e) { if (!(e instanceof AuthExpired)) errorPage(content, e.message); return; }

  label.textContent = data.weekLabel;
  const page = content.querySelector(".page");
  clear(page);

  if (!data.days.length) {
    page.appendChild(emptyState("✅", "Aucun devoir cette semaine."));
    return;
  }
  data.days.forEach((day) => {
    const list = el("div", { class: "hw-list" });
    day.items.forEach((hw) => {
      const top = [el("span", { class: "subj", text: hw.subject })];
      if (hw.difficulty) top.push(el("span", { class: "tag amber", text: hw.difficulty }));
      if (hw.done) top.push(el("span", { class: "tag green", text: "Fait" }));
      const atts = (hw.attachments || []).map((name) => el("span", { class: "tag gray", text: "📎 " + name }));
      list.appendChild(
        el("div", { class: "hw" + (hw.done ? " done" : ""), style: hw.color ? { "--c": hw.color } : null }, [
          el("div", { class: "check", html: ICONS.check }),
          el("div", { class: "body" }, [
            el("div", { class: "top" }, top),
            hw.description ? el("div", { class: "desc", text: hw.description }) : null,
            atts.length ? el("div", { class: "att" }, atts) : null,
          ]),
        ])
      );
    });
    page.appendChild(
      el("div", { class: "hw-day" + (day.isToday ? " today" : "") }, [
        el("div", { class: "h" }, [
          el("span", { class: "d", text: day.label }),
          el("span", { class: "n", text: day.items.length + (day.items.length > 1 ? " devoirs" : " devoir") }),
        ]),
        list,
      ])
    );
  });
}

/* ------------------------------- exams -------------------------------- */
async function viewExams(content) {
  loadingPage(content, "Évaluations", []);
  let data;
  try { data = await api("/api/exams"); }
  catch (e) { if (!(e instanceof AuthExpired)) errorPage(content, e.message); return; }

  clear(content);
  content.appendChild(topbar("Évaluations", [el("span", { class: "week-label", text: "4 prochaines semaines" })]));
  const page = el("div", { class: "page" });
  content.appendChild(page);

  if (!data.exams.length) {
    page.appendChild(emptyState("🎉", "Aucune évaluation prévue à venir."));
    return;
  }
  page.appendChild(el("h3", { class: "section-title", text: "Contrôles à venir" }));
  const list = el("div", { class: "exam-list" });
  data.exams.forEach((ex) => {
    const [, , dd] = ex.date.split("-");
    const monName = new Date(ex.date + "T00:00:00").toLocaleDateString("fr-FR", { month: "short" }).replace(".", "");
    const sub = [ex.startLabel + "–" + ex.endLabel];
    if (ex.rooms.length) sub.push("Salle " + ex.rooms.join(", "));
    if (ex.teachers.length) sub.push(ex.teachers.join(", "));
    list.appendChild(
      el("div", { class: "exam", style: ex.color ? { "--c": ex.color } : null }, [
        el("div", { class: "date" }, [
          el("div", { class: "day", text: String(Number(dd)) }),
          el("div", { class: "mon", text: monName }),
        ]),
        el("div", { class: "body" }, [
          el("div", { class: "subj" }, [
            document.createTextNode(ex.subject + " "),
            ex.isToday ? el("span", { class: "tag blue", text: "Aujourd'hui" }) : null,
          ]),
          el("div", { class: "sub", text: sub.join(" · ") }),
        ]),
      ])
    );
  });
  page.appendChild(list);
}

/* ----------------------------- shared bits ---------------------------- */
function emptyState(emoji, text) {
  return el("div", { class: "empty" }, [el("div", { class: "big", text: emoji }), el("div", { text })]);
}
