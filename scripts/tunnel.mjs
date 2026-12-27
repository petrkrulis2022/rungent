/**
 * A public https address for one port of this computer, through ngrok.
 *
 * Phones lend their camera to https pages only, and out in the street they are not in
 * the same network. An ngrok that already serves the port is used as it is. Otherwise
 * one is started, and it has to be stopped together with the program that asked.
 */
import { spawn } from "node:child_process";

const TOKEN = "Copy your token from https://dashboard.ngrok.com/get-started/your-authtoken and run:\n\n    ngrok config add-authtoken <your token>";
const OTHER = "Your ngrok account is already in use by another ngrok. Stop that one first.";
/** ngrok's own numbers, https://ngrok.com/docs/errors */
const WRONG = {
  105: `ngrok does not accept your token. ${TOKEN}`,
  107: `ngrok does not accept your token. ${TOKEN}`,
  108: OTHER,
  121: "Your ngrok is too old for your account. Run this once, then start again:\n\n    sudo ngrok update",
  334: OTHER,
  4018: `ngrok does not know your account yet. ${TOKEN}`,
};

/** The address of an ngrok that runs already and leads to this port. It says so on a port of its own; a second one takes the next. */
async function running(port) {
  for (const at of [4040, 4041]) {
    const list = await fetch(`http://127.0.0.1:${at}/api/tunnels`, { signal: AbortSignal.timeout(1000) })
      .then((r) => r.json())
      .catch(() => null);
    const t = list?.tunnels?.find?.((t) => String(t.config?.addr).endsWith(`:${port}`) && String(t.public_url).startsWith("https://"));
    if (t) return t.public_url;
  }
  return null;
}

/** The address, and the program behind it if it was started here. Fails with words that say what to do. */
export async function openTunnel(port, { patience = 30_000 } = {}) {
  const there = await running(port);
  if (there) return { url: there, child: null };
  // Its own page would show every request, the key included, so that is switched off.
  const child = spawn("ngrok", ["http", String(port), "--inspect=false", "--log", "stdout", "--log-format", "json"], { stdio: ["ignore", "pipe", "pipe"], detached: true });
  const end = () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // it is gone already
    }
  };
  let said = "";
  try {
    const url = await new Promise((ok, no) => {
      const fail = (text) => no(new Error(text));
      const late = setTimeout(() => fail("ngrok did not answer. Is this computer online?"), patience);
      const look = () => {
        const url = /"url":"(https:[^"]+)"/.exec(said)?.[1];
        const code = /ERR_NGROK_(\d+)/.exec(said)?.[1];
        if (url || code) clearTimeout(late);
        if (url) ok(url);
        else if (code) fail(WRONG[code] ?? `ngrok refuses: ${words(said)}\n  More about it: https://ngrok.com/docs/errors/err_ngrok_${code}`);
      };
      for (const s of [child.stdout, child.stderr])
        s.on("data", (d) => {
          said = (said + d).slice(-20_000);
          look();
        });
      child.once("error", (e) => {
        clearTimeout(late);
        fail(e.code === "ENOENT" ? "ngrok is not installed. Get it from https://ngrok.com/download, or use a tunnel of your own (see STREET_URL in scripts/traveller.mjs)." : `ngrok does not start: ${e.message}`);
      });
      child.once("exit", (code) => {
        clearTimeout(late);
        fail(`ngrok stopped by itself (code ${code}). ${words(said)}`);
      });
    });
    return { url, child };
  } catch (e) {
    if (child.pid) end();
    throw e;
  }
}

/** What ngrok said, without the wrapping. */
function words(said) {
  const own = [...said.matchAll(/"err":"((?:[^"\\]|\\.)+)"/g)].map((m) => m[1].replace(/\\[rnt]/g, " ").replace(/\\(.)/g, "$1")).filter((t) => t !== "<nil>");
  return (own.pop() ?? said).replace(/ERROR:/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
}
