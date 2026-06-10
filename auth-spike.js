// auth-spike.mjs — Step 1 of the PRONOTE dashboard project.
//
// What it does:
//   1. Logs into PRONOTE (with a saved token if we have one, otherwise username + password)
//   2. Prints your name, your class and today's lessons
//   3. Saves the "next-time token" to credentials.json — your password is NEVER stored
//
// Run it with:  node auth-spike.mjs
// (Built against pawnote 1.6.x)

import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import readline from "node:readline";
import * as pronote from "pawnote";

// Pawnote needs the built-in fetch — Node 18+, ideally Node 20+ (LTS).
if (typeof fetch !== "function") {
  console.error("Your Node.js is too old. Install the LTS version from https://nodejs.org and try again.");
  process.exit(1);
}

const CREDS_PATH = new URL("./credentials.json", import.meta.url);

/* ---------- tiny helpers to ask things in the terminal ---------- */

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    })
  );
}

// Asks for the password WITHOUT showing it on screen.
function askHidden(question) {
  if (!process.stdin.isTTY) return ask(question);
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";
    const onData = (buffer) => {
      const char = buffer.toString("utf8");
      if (char === "\r" || char === "\n" || char === "\u0004") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(value);
      } else if (char === "\u0003") {
        // Ctrl+C
        stdin.setRawMode(false);
        process.stdout.write("\n");
        process.exit(1);
      } else if (char === "\u007f" || char === "\b") {
        // backspace
        value = value.slice(0, -1);
      } else {
        value += char;
      }
    };
    stdin.on("data", onData);
  });
}

/* ---------- credentials.json (token only — never the password) ---------- */

async function loadSaved() {
  try {
    return JSON.parse(await readFile(CREDS_PATH, "utf8"));
  } catch {
    return null; // first run
  }
}

async function saveForNextTime(refresh, deviceUUID) {
  // `refresh` is what Pawnote returns after EVERY login: { url, token, username, kind, navigatorIdentifier }
  // The token replaces the password from now on. It's tied to our deviceUUID, so we save that too.
  await writeFile(CREDS_PATH, JSON.stringify({ ...refresh, deviceUUID }, null, 2), "utf8");
}

function explainLoginError(error) {
  if (error instanceof pronote.BadCredentialsError) {
    console.error("\n✘ Wrong username or password. Double-check them and run the script again.");
  } else if (error instanceof pronote.SecurityError) {
    console.error("\n✘ Your school has PRONOTE's extra security step enabled (PIN / double authentification).");
    console.error("  The script needs one more step to handle that — tell Fable and we'll add it.");
  } else if (error instanceof pronote.RateLimitedError || error instanceof pronote.SuspendedIPError) {
    console.error("\n✘ PRONOTE is blocking attempts from this connection for now (too many tries).");
    console.error("  Wait a few minutes, then run it again.");
  } else {
    console.error(`\n✘ Login failed: ${error?.message ?? error}`);
    console.error("  Check the address is exactly your school's PRONOTE URL, ending in /pronote/");
  }
}

/* ---------- main ---------- */

const session = pronote.createSessionHandle();
const saved = await loadSaved();

// The token only works together with the SAME device ID, so we create it once and reuse it forever.
const deviceUUID = saved?.deviceUUID ?? randomUUID();

let refresh = null;

// 1) Try the saved token first — no password needed.
if (saved?.token) {
  console.log("Found a saved token, logging in without the password…");
  try {
    refresh = await pronote.loginToken(session, {
      url: saved.url,
      kind: saved.kind,
      username: saved.username,
      token: saved.token,
      deviceUUID,
      navigatorIdentifier: saved.navigatorIdentifier,
    });
  } catch (error) {
    console.log(`Token login didn't work (${error?.message ?? error}).`);
    console.log("No problem — type the password once and we'll get a fresh token.\n");
  }
}

// 2) First run (or expired token): ask for credentials in the terminal.
if (!refresh) {
  const url =
    saved?.url ?? (await ask("PRONOTE address (https://xxxxxxx.index-education.net/pronote/): "));
  const username = saved?.username ?? (await ask("PRONOTE username: "));
  const password = await askHidden("PRONOTE password (nothing appears while you type — that's normal): ");

  try {
    refresh = await pronote.loginCredentials(session, {
      url,
      kind: pronote.AccountKind.STUDENT,
      username,
      password,
      deviceUUID,
    });
  } catch (error) {
    explainLoginError(error);
    process.exit(1);
  }
}

// 3) PRONOTE hands back a NEW token after every login — always save the latest one.
await saveForNextTime(refresh, deviceUUID);
console.log("✔ Logged in. Fresh token saved to credentials.json (password NOT stored).\n");

// 4) Who am I?
const me = session.userResource;
console.log(`Student: ${me.name}${me.className ? ` (${me.className})` : ""}`);
console.log(`School:  ${me.establishmentName}\n`);

// 5) Today's lessons.
const startOfDay = new Date();
startOfDay.setHours(0, 0, 0, 0);
const endOfDay = new Date(startOfDay);
endOfDay.setDate(endOfDay.getDate() + 1);

const timetable = await pronote.timetableFromIntervals(session, startOfDay, endOfDay);
pronote.parseTimetable(session, timetable, {
  withSuperposedCanceledClasses: false,
  withCanceledClasses: true,
  withPlannedClasses: true,
});

const hhmm = (date) => date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const items = [...timetable.classes].sort((a, b) => a.startDate - b.startDate);

if (items.length === 0) {
  console.log("No lessons today. 🎉");
} else {
  console.log(`Today's lessons (${startOfDay.toLocaleDateString("fr-FR")}):`);
  for (const item of items) {
    const time = `${hhmm(item.startDate)}–${hhmm(item.endDate)}`;
    if (item.is === "lesson") {
      const subject = item.subject?.name ?? "(no subject)";
      const room = item.classrooms.join(", ");
      const teacher = item.teacherNames.join(", ");
      const flags = [item.canceled ? "ANNULÉ" : null, item.test ? "CONTRÔLE" : null]
        .filter(Boolean)
        .join(", ");
      console.log(
        `  ${time}  ${subject}${room ? `  salle ${room}` : ""}${teacher ? `  ${teacher}` : ""}${flags ? `  [${flags}]` : ""}`
      );
    } else {
      // detentions / activities also show up in the timetable
      console.log(`  ${time}  (${item.is}) ${item.title ?? ""}`);
    }
  }
}

console.log("\n✅ Auth spike works. Next step: the weekly timetable page.");
