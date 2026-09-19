# Testing the zero-config scenario system

Covers `services/api` + `apps/web`'s six scenarios (`packages/shared/src/scenarioConfig.ts`).
Separate from the old deployer/hunter flow, which `README.md` still covers.

---

## 1. Always required (every scenario needs this)

| What | Where | Notes |
|---|---|---|
| A Supabase project | — | `services/api/.env.example`'s `SUPABASE_URL` is already pre-filled to a real project (`odnxttczxgvejbcwextz.supabase.co`) — confirm that's the one you want, or point at your own. |
| `supabase/schema.sql`, then `supabase/scenarios_schema.sql` | Supabase SQL Editor | Apply in that order — the second is additive to the first. Both `create extension if not exists postgis;` — that's the only extension needed. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | `services/api/.env` | Service role, never in `apps/web`. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | `apps/web/.env` | Anon key, client-visible by design (RLS does the work). |
| Run both processes | — | `pnpm --filter @rundown/api dev` (or `cd services/api && pnpm dev`, port 8787) and `pnpm dev` (web, port 5173). Vite proxies `/scenario-api` → `localhost:8787` in dev only. |

`GOOGLE_MAPS_SERVER_KEY` (`services/api/.env`) is optional everywhere: unset, every scenario's spawn route falls back to a straight two-point line instead of real street geometry. Every scenario is still fully playable without it — routes just won't hug actual streets.

## 2. Per-scenario extras

| Scenario | Extra credentials | If missing |
|---|---|---|
| 1. First Contact | none | — |
| 2. Takedown | `SEPOLIA_RPC_URL`, `OPERATOR_PRIVATE_KEY`, `USDC_TOKEN_ADDRESS` (services/api) + MetaMask in the browser | `/claim` still verifies the hit, just never settles on-chain. No wallet needed to *play*, only to claim. |
| 3. Burn | `ANTHROPIC_API_KEY` (services/api) | Every strategy call deterministically falls back to `push` — the Rungent walks straight there with no decoy/hide/feint ever firing. **To actually see the mechanic you're testing, you need a live key** — this is the one scenario where "missing key" isn't just a degraded payout, it's a degraded *scenario*. |
| 4. The Setup | `ANTHROPIC_API_KEY` (optional — see below), same payout trio as Takedown, `PLATFORM_TREASURY_ADDRESS` (optional), MetaMask **before** you deploy | Unlike Burn, this one has a real deterministic fallback (`evaluateBuy` in `setupLogic.ts`) — BUY/SKIP still varies sensibly by price with no key at all. Payout trio missing → purchase settlement verifies but doesn't transfer. Wallet is required up front here (not post-hoc) since the item owner's payout address has to be known before the Rungent can autonomously pay it. |
| 5. The Stash | none | — |
| 6. Through Its Eyes, tier 3 | none | Always works — no API, no coverage limit, offline-safe. |
| 6. Through Its Eyes, tiers 1/2 | `VITE_GOOGLE_MAPS_API_KEY` with **Map Tiles API** + **Street View Static API** enabled (apps/web), `VITE_ENABLE_3D_TILES=true` | Falls back to tier 2, then tier 3, automatically — nothing breaks either way. Tier 1 is untested against a live key as of this writing (see "Known gaps" below). |

## 3. Contracts (Takedown + The Setup's payouts)

Two separate wallets, two separate roles — easy to conflate:
- **Deployer wallet** (`contracts/.env`'s `DEPLOYER_PRIVATE_KEY`) — pays gas to deploy `MockUSDC`. Needs Sepolia ETH.
- **Operator wallet** (`services/api/.env`'s `OPERATOR_PRIVATE_KEY`) — the wallet every scenario's payout signs *from* ("the Rungent's wallet"). Needs Sepolia ETH for gas too, plus the minted testnet USDC.

They can be the same wallet for a demo, or different. Steps:

```bash
pnpm contracts:compile
# contracts/.env: SEPOLIA_RPC_URL=..., DEPLOYER_PRIVATE_KEY=...
OPERATOR_ADDRESS=0x<your operator wallet address> pnpm --filter @rundown/contracts deploy:sepolia
# copy the printed USDC_TOKEN_ADDRESS into services/api/.env
# put the operator wallet's private key into services/api/.env as OPERATOR_PRIVATE_KEY
# put the same SEPOLIA_RPC_URL into services/api/.env
```

This mints 1000 testnet USDC to the operator wallet — enough for many demo payouts across Takedown and The Setup.

## 4. Wallets

MetaMask (or any `window.ethereum`-injecting browser extension) is the only supported path — no WalletConnect, no Coinbase Wallet SDK. On mobile, MetaMask's own in-app browser blocks geolocation, so it can't run the AR views at all; `apps/web/src/lib/wallet.ts` has a dev-only `?wallet=0x...` query param that supplies an address without a signer, for testing the AR/gameplay half on a phone without a real wallet flow (settlement obviously won't work through that override).

## 5. Known gaps, flagged rather than silently worked around

- **Production maps/routes proxying doesn't exist yet.** `vite.config.ts`'s dev proxy comments promise this "routes through an Edge Function" in production, but `supabase/functions/` only has `adjudicate` (the old flow's takedown adjudicator) — no maps-proxy function exists. Fine for local dev (the proxy works); a production deploy of `apps/web` needs this built first, or a different routing arrangement.
- **Tier 1 (Photorealistic 3D Tiles), and the §7.2a AR occluder built from the same tiles,** are real, type-checked, unit-tested code (the coordinate math specifically — `computeTileGroupTransform`/`computeOccluderGroupTransform` in `apps/web/src/ar/tilesGeo.ts` — is round-trip tested against `geoToEnu`/`geoToScene`) that has never been run against a live, billed Google Cloud key. First live test will likely surface something to fix, most likely in the material-patching/render-order behavior rather than the coordinates themselves.

### §7.2a occlusion — what to look for once you have a live key
Both `VITE_ENABLE_3D_TILES=true` and the `tile_budget.tier1_enabled` DB row must allow it (§2's table). When eligible, every AR view (Scenarios 1/2/5, and the combat phases of 3/4) silently loads an invisible depth-only mesh of the surrounding buildings — nothing to turn on per-scenario, nothing visible if it's working *or* if it's unavailable. What you're looking for: walk the Rungent behind a real building and it should visibly disappear, the same way it would if you were looking at the real thing. If it doesn't, or if it disappears in the wrong place, the coordinate math already passed its cross-check tests — the bug is more likely in the tile model's own material handling or in `Occluder.tsx`'s render-order assumption than in the geo transform.

### §7.5 decision narration — what to look for
`through_its_eyes` sessions only (never `first_contact`). With a live `ANTHROPIC_API_KEY`, the HUD should show a short status line ~5s after starting and update roughly every 20s — mood/progress commentary by default, sharper "hunter closing" text if you also have a hunter avatar tracked nearby (e.g. via a `?spectate=<id>` link on a concurrently-running First Contact/Takedown/Burn/Setup/Stash session). Without a key, it still shows a static fallback line ("STEADY PACE — NO SIGNAL") rather than nothing.

---

## Test flows, per scenario

Every scenario in this build **collapses the deployer and hunter into the same browser session** — there is no second wallet/device required anywhere except where explicitly noted. Two roles are written out below anyway because they're two distinct *phases* of play worth testing separately, even solo.

### 1 — First Contact
No deploy step — it's spawned for you.
1. Scenarios hub → **1. First Contact** → START (grants location permission if needed).
2. **Pre-contact** (role: passive tracker): a minimap shows a delayed breadcrumb ping (~2 min stale) once one exists; walk toward the last-known position.
3. **In range** (role: observer): within 75 m, the camera AR view opens and the Rungent appears; no combat, it just ends on contact-lost or timeout.
4. Optional second device: tap **COPY SPECTATOR LINK** mid-session and open it as Scenario 6 (tier 3) on another tab/phone — watch the same session live from the Rungent's own POV while your first tab keeps playing. This is the one genuine two-device flow in this whole build.

### 2 — Takedown
1. Scenarios hub → **2. Takedown** → START.
2. **Approach** (role: hunter): Rungent spawns ~200 m out on a path that runs through your position, running at 3.3 m/s; it detours out of sight around ~40 m and reappears closer.
3. **Engage** (role: shooter): once within 45 m, hold the reticle centered on it for 1.5 s to lock, then FIRE — or close to 20 m and hold the catch button 2 s to body-block instead. One attempt only; a miss ends the session ("Target escaped").
4. **Claim** (role: payout recipient): on a hit, CONNECT WALLET TO CLAIM — needs the payout trio configured to actually settle.

### 3 — Burn
1. Scenarios hub → **3. Burn** → START.
2. **Unaware approach** (role: passive tracker): single breadcrumb marker, no AR yet.
3. **Noticed** (role: witness): once you close inside ~75 m, a haptic pulse + "IT SEES YOU" flash fires and the AR combat view opens — reticle/lock/catch work exactly like Takedown from here on.
4. **Read the tell** (role: hunter, only fires with a live `ANTHROPIC_API_KEY`): if it deploys a decoy, the breadcrumb map (when you drop back out of AR range) shows two markers labeled only by transport mode — "walking" vs "running" — the real one is always the one running. If it hides, both streams go silent for ~60 s, then it re-emerges on a bearing weighted away from you.
5. **Resolve**: catch it (Takedown-style engage/claim) or it reaches its destination and escapes.

### 4 — The Setup
1. Scenarios hub → **4. The Setup** → choose **BIKE** or **JAMMER**, set a price, **CONNECT WALLET** (this is the payout address — do this *before* deploying), then **DEPLOY** (places the item at wherever you're standing).
2. **Watch** (role: item owner, purely passive): a live, undelayed map shows the Rungent approaching from 250-400 m out — no breadcrumb delay, you always know exactly where it is.
3. **Bike branch**: on arrival (15 m), a BUY/SKIP decision resolves on screen with a one-line rationale; on BUY, a payment confirmation appears next to it and the Rungent visibly speeds off ("ON BIKE") — nothing left to do, it escapes by design. Test an intentionally high price to see SKIP fire.
4. **Jammer branch** (role: hunter, only once triggered): on arrival, a speed penalty applies and the reticle/catch combat view becomes reachable — chase and catch it like Takedown.
5. **Claim**: a jammer catch shows both the normal catch payout *and* a separate "+ hunter-side-pot credit" line for the item owner (same wallet, since deployer and hunter are the same session here).

### 5 — The Stash
1. Scenarios hub → **5. The Stash** → choose **CARRIED** / **PLACED** / **DECOY** → DEPLOY THE STASH (placed/decoy pin at your current position; carried has no location, it's wherever you are).
2. **Defend** (role: defender): watch the "AM I VISIBLE" gauge; SCOPE/CONCEAL toggle for free mid-session. Once the Rungent commits to the item, an 8-second "HOLDING THE STASH" timer starts — body-block (hold catch, tight range) or shoot it before the timer runs out.
3. **Recovery** (role: hunter, only if it stole the item): a chase begins under Takedown's own rules (wider shoot/catch range) — catch it before it delivers the item.
4. **Claim** on a successful defend or recovery.

### 6 — Through Its Eyes
No walking, camera, or GPS required at all.
1. Scenarios hub → **6. Through Its Eyes** → either type a lat/lng and tap **SEE THROUGH ITS EYES**, or open a shared link (`?scenario=through_its_eyes&lat=&lng=` auto-starts with zero clicks; `?scenario=through_its_eyes&spectate=<sessionId>` watches an *existing* session from another tab's First Contact/Takedown/Burn/Setup/Stash run — this is the one place a genuinely separate device/viewer matters).
2. **Watch** (role: spectator): machine-vision POV with a HUD (heading/mode/speed/distance/ETA/hunter contact bearing) and a tier label (TIER 1/2/3) top-right — the render tier is auto-selected per the coverage ladder in `TESTING.md` §2 above; nothing to configure per-session. A narration line appears ~5s in and updates periodically (§5's "decision narration" note) — the Rungent visibly hesitates or speeds up when it does, since the narrated decision has real (bounded) effect on its pace, not just flavor text.
