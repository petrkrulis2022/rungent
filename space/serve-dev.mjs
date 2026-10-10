// Dev host for on-device testing: serves the web export AND proxies the
// scenario API under one origin, so a single HTTPS tunnel covers both.
//
// Why same-origin rather than two tunnels: iOS Safari needs HTTPS for camera
// and DeviceMotion, an HTTPS page cannot call an HTTP API (mixed content), and
// ngrok's free tier gives one tunnel. Folding the API under /scenario-api
// solves all three at once, and removes CORS from the picture entirely.
//
// Not for production — services/api is deployed separately there.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize } from "node:path";

const PORT = Number(process.env.PORT ?? 4173);
const API_TARGET = process.env.API_TARGET ?? "http://localhost:8787";
const DIST = join(import.meta.dirname, "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
};

async function serveStatic(res, urlPath) {
  // normalize + strip leading slashes so "../" can't escape dist
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  let filePath = join(DIST, rel);
  try {
    const s = await stat(filePath);
    if (s.isDirectory()) filePath = join(filePath, "index.html");
  } catch {
    // SPA fallback for route-like paths only. A missing file that clearly
    // wants to BE a file gets a real 404: serving index.html in its place
    // turned a missing wasm engine into "loaded X but no global appeared",
    // which is a much harder error to read than "404".
    if (extname(rel)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end(`not found: /${rel}`);
    }
    filePath = join(DIST, "index.html");
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cache-Control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");

  if (url.pathname.startsWith("/scenario-api/")) {
    const target = API_TARGET + url.pathname.replace("/scenario-api", "") + url.search;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const upstream = await fetch(target, {
        method: req.method,
        headers: { "content-type": req.headers["content-type"] ?? "application/json" },
        body: ["GET", "HEAD"].includes(req.method ?? "") ? undefined : Buffer.concat(chunks),
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      });
      res.end(buf);
    } catch (e) {
      res.writeHead(502).end(JSON.stringify({ error: `proxy: ${e}` }));
    }
    return;
  }

  await serveStatic(res, url.pathname);
}).listen(PORT, "0.0.0.0", () => {
  console.log(`[space] serving dist/ on :${PORT}, proxying /scenario-api -> ${API_TARGET}`);
});
