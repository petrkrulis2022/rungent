/** Runs only the traveller: no database, no wallet, no keys needed. `pnpm --filter @rundown/api traveller` */
import http from "node:http";
import { openGate } from "./gate.js";
import { travellerRoutes } from "./routes.js";

const PORT = Number(process.env.PORT ?? 8787);
http
  .createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
      return res.end();
    }
    if (await travellerRoutes(req, res)) return;
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end('{"error":"Not found"}');
  })
  .listen(PORT, () => console.log(`[traveller] listening on :${PORT}`));

// `npm run traveller:street`: a phone out there gets in here, and nowhere else.
const { STREET_PORT, STREET_KEY, STREET_PAGE } = process.env;
if (STREET_PORT && STREET_KEY && STREET_PAGE) {
  await openGate({ port: Number(STREET_PORT), key: STREET_KEY, dir: STREET_PAGE });
  console.log(`[traveller] the door for phones is on :${STREET_PORT}`);
}
