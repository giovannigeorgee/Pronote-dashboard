# Pronote Dashboard

A clean, **Apple / Notion-style** dashboard for [PRONOTE](https://www.index-education.net/),
built with plain Node.js and [pawnote](https://www.npmjs.com/package/pawnote) — no framework.

It gives you, behind a single login:

- 🗓️ **Emploi du temps** — your weekly timetable, with ‹ prev / next › navigation
- 📊 **Notes** — marks and per-subject averages for the current period
- ✅ **Devoirs** — homework grouped by day, with difficulty and "done" status
- ⭐ **Évaluations** — upcoming exams (lessons flagged as a test) for the next 4 weeks

## Login

The app starts on a login page with three fields:

- **School** — a dropdown of supported establishments. For now the only choice is
  **Collège De La Salle**, linked to `https://3010014e.index-education.net/pronote/`.
- **Identifiant** — your PRONOTE username
- **Mot de passe** — your PRONOTE password (used once to log in, **never stored**)

After login, only the rotating PRONOTE token is kept (in `credentials.json`,
which is git-ignored) so the server survives a restart without your password.

### Adding more schools

Edit the `SCHOOLS` map at the top of `server.js`:

```js
const SCHOOLS = {
  "college-de-la-salle": {
    name: "Collège De La Salle",
    url: "https://3010014e.index-education.net/pronote/",
  },
  // "my-school": { name: "My School", url: "https://XXXXXXX.index-education.net/pronote/" },
};
```

The login dropdown is populated automatically from this map.

## Run it

```bash
npm install
npm start
```

Then open http://localhost:3000 and log in.

## Project layout

```
server.js        HTTP server + PRONOTE API (login, timetable, grades, homework, exams)
public/
  index.html     app shell
  styles.css     Apple / Notion-style design
  app.js         single-page client (login + dashboard views)
auth-spike.js    optional CLI tool to test login from the terminal
```
