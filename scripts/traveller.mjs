#!/usr/bin/env node
/**
 * Starts the traveller: the server he lives in and the page to watch him on.
 *
 *   npm run traveller             (or: pnpm traveller)
 *   npm run traveller:street      the same, and a phone in the street can see him too
 *
 * No keys are needed. Ctrl-C stops everything. WEB_PORT and PORT choose the ports.
 *
 * For the phone it builds a page of its own, opens one small door for it (port 8790,
 * see services/api/src/traveller/gate.ts), gives that door a public address with
 * ngrok and shows the link. Whoever has a tunnel of their own to that port puts its
 * https address into STREET_URL.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { draw, qr } from "./qr.mjs";
import { openTunnel } from "./tunnel.mjs";

const street = process.argv.includes("--street");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The map key is usually tied to this address: only here does Google show its photos. */
const HOME = 5173;

if (!existsSync(path.join(root, "services/api/node_modules/tsx")) || !existsSync(path.join(root, "apps/web/node_modules/vite"))) {
  console.error("The packages are not installed yet. Run `pnpm install` here first.");
  process.exit(1);
}

/** Somebody may listen on one address of a port only, so knock on both. */
const answers = (port) =>
  Promise.all(
    ["127.0.0.1", "::1"].map(
      (host) =>
        new Promise((resolve) => {
          const s = net.connect({ port, host, timeout: 400 });
          const done = (yes) => (s.destroy(), resolve(yes));
          s.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
        })
    )
  ).then((r) => r.some(Boolean));

let page = Number(process.env.WEB_PORT || HOME);
if (process.env.WEB_PORT && (await answers(page))) {
  console.error(`Something is already running on port ${page}. Choose another one, or leave WEB_PORT out.`);
  process.exit(1);
}
while (await answers(page)) page++;
let port = Number(process.env.PORT || 8787);
while (port === page || (await answers(port))) port++;
let door = 8790;
while (street && (door === page || door === port || (await answers(door)))) door++;
/** New at every start and written down nowhere: without it the door stays shut. */
const key = randomBytes(18).toString("base64url");

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    try {
      process.kill(-c.pid, "SIGTERM"); // the whole group: tsx starts a program of its own
    } catch {
      // already gone
    }
  }
  setTimeout(() => process.exit(code), 300);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop());

function start(name, folder, args, env, show) {
  const c = spawn(process.execPath, args, { cwd: path.join(root, folder), env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  children.push(c);
  for (const stream of [c.stdout, c.stderr])
    stream.on("data", (d) => {
      for (const line of String(d).split("\n")) if (line.trim() && show(line)) console.log(`${name}  ${line}`);
    });
  c.on("exit", (code) => {
    if (stopping) return;
    console.error(`${name} stopped by itself (code ${code}).`);
    stop(1);
  });
}

/** Runs to its end. What it says matters only if it fails. */
function finish(folder, args) {
  return new Promise((ok, no) => {
    let said = "";
    const c = spawn(process.execPath, args, { cwd: path.join(root, folder), stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [c.stdout, c.stderr]) stream.on("data", (d) => (said += d));
    c.once("error", no).once("exit", (code) => (code ? no(new Error(said.trim())) : ok()));
  });
}

let address = null;
const env = { PORT: String(port) };
if (street) {
  console.log("Building the page for the phone and asking for a public address...");
  try {
    const [t] = await Promise.all([process.env.STREET_URL ? { url: process.env.STREET_URL, child: null } : openTunnel(door), finish("apps/web", ["node_modules/vite/bin/vite.js", "build", "-c", "vite.street.config.ts", "--logLevel", "error"])]);
    address = new URL(`#k=${key}`, t.url).href;
    if (t.child) {
      children.push(t.child);
      t.child.on("exit", () => {
        if (!stopping) console.error("ngrok has stopped, so phones cannot reach him any more.");
        stop(1);
      });
    }
  } catch (e) {
    console.error(`\n  ${e.message}\n`);
    process.exit(1);
  }
  Object.assign(env, { STREET_PORT: String(door), STREET_KEY: key, STREET_PAGE: path.join(root, "apps/web/dist-street") });
}

start("server", "services/api", ["node_modules/tsx/dist/cli.mjs", "--env-file-if-exists=.env", "src/traveller/serve.ts"], env, (l) => l.includes("[traveller]") || /error/i.test(l));
start("page  ", "apps/web", ["node_modules/vite/bin/vite.js", "--host", "--port", String(page), "--strictPort"], { RUNDOWN_API: `http://localhost:${port}` }, (l) => /error|warn/i.test(l));

console.log("Waking him up...");
const until = Date.now() + 90_000;
for (const url of [`http://localhost:${port}/traveller/places?q=x&near=1`, `http://localhost:${page}/`, ...(street ? [`http://127.0.0.1:${door}/`] : [])]) {
  while (!stopping && Date.now() < until && !(await fetch(url).then(() => true, () => false))) await new Promise((r) => setTimeout(r, 300));
}
if (!stopping && address) {
  const code = qr(address);
  if (code) console.log(`\n${draw(code).replace(/^/gm, "  ")}`);
  console.log(`
  Outside, open this on your phone${code ? " (point its camera at the square)" : ""}:

  ${address}

  ngrok may ask first whether you want to visit the page: tap "Visit Site".
  Whoever has this link can see him, call him and stop him. It is good until you stop
  this program. Next time there is a new one.`);
}
if (!stopping) console.log(`\n  ${address ? "Here on the computer, watch him at" : "Open"}  http://localhost:${page}/?scenario=traveller\n\n  Ctrl-C stops ${address ? "everything" : "both"}.\n`);
if (!stopping && page !== HOME) console.log(`  Port ${HOME} is taken by another program, so he is on ${page} today. The city is drawn there;\n  Google's photos usually need ${HOME}.\n`);
