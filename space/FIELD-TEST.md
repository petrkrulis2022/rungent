# Field test checklist

Run these yourself rather than asking Claude to start them. Claude's background
processes die when its session ends, and you'll be outside for 20+ minutes —
processes you own in your own terminal survive.

Nothing needs rebuilding. `dist/` already contains the diagnostics build, and
the API path is relative (`/scenario-api`), so a new ngrok URL costs nothing.

---

## 1. Start three terminals

**Terminal 1 — the backend**
```bash
cd ~/rundown-demo/services/api && ./node_modules/.bin/tsx watch --env-file-if-exists=.env src/server.ts
```
Wait for: `[api] listening on :8787`

> **Not `npx pnpm dev`.** Corepack's cache holds stale metadata pointing at
> `bin/pnpm.cjs`, which pnpm 12.x no longer ships (it moved to `pnpm.mjs`), so
> that command dies with `Cannot find module .../pnpm.cjs`. The line above is
> exactly what the `dev` script runs, minus pnpm. Verified working.
>
> To fix pnpm itself later (not needed for the test):
> `rm -rf ~/.cache/node/corepack` — it's a cache and rebuilds on next use.

**Terminal 2 — the app + API proxy**
```bash
cd ~/rundown-demo/space && node serve-dev.mjs
```
Wait for: `[space] serving dist/ on :4173, proxying /scenario-api -> http://localhost:8787`

**Terminal 3 — the HTTPS tunnel**
```bash
ngrok http 4173
```
Copy the `Forwarding  https://xxxx-xx-xx-xx-xx.ngrok-free.app` URL.

**Sanity check before you leave the house** — paste into a browser:
`<ngrok-url>/scenario-api/health` → should print `{"ok":true}`

---

## 2. On the iPhone

1. Open the ngrok URL in **Safari** (not Brave — its shields complicate motion/location).
2. ngrok shows a warning page first → tap **Visit Site**.
3. **Go outside first.** Don't tap START indoors — the Rungent spawns relative to
   where you're standing when you tap it, and an indoor GPS fix can be 50m off.
4. Stand still ~30s with a clear view of sky so the fix settles.
5. Tap **START**.
6. Allow **motion** then **location**. Two separate prompts.
   - iOS only grants motion from inside the button press. If you miss it,
     **tap START again** — reloading the page is not enough.
7. Tap **Start AR** when the renderer asks for the camera.

---

## 3. What to capture

**Photograph the orange diagnostic line.** It's the whole point of this trip.

| Orange line says | Meaning |
|---|---|
| `d=18 rng=true pos=true` | Data is arriving. Problem is placement/rendering → turn slowly 360° |
| `d=140 rng=false pos=false` | Working correctly, just out of range → walk toward it |
| `rpc returned no row` | Session expired or wrong id |
| `ERR rpc 401/404/...` | Auth or endpoint problem — send me the number |
| `ERR Load failed` / network | Tunnel died or phone lost signal |
| `no GPS fix yet` | Location refused, or no fix |

Also note:
- **`hdg` value** — if it's stuck at `0`, motion permission didn't take.
- **`street-routed`** vs `simplified path` — confirms real routing.
- Whether a **cyan figure** appears at all.
- If it does: **walk 10 metres and watch it.** Does it stay anchored to its spot,
  or does it slide along with you? That distinguishes working AR from a
  billboard pinned to the camera.

---

## 4. Timing

- Sessions **expire after 10 minutes**. If you spend 15 minutes finding it, start a fresh one.
- The Rungent spawns ~120m out and walks a street route, so it moves while you search.
- Engagement radius is 75m — inside that it should render.

---

## 5. If it all fails

Capture the orange line anyway and come back. A clear failure message is a
successful trip; the last attempt failed with no information at all, which is
what cost the fortnight.
