# RevenueCat Shipaton 2026 — working notes

Living doc. Append anything relevant here as we learn it, before it gets lost in chat scrollback. This is reference for *when we start building the app*, not a plan itself — see the plan file for the actual build sequence once we resume it.

**Current status**: paused the App Store build to first test the six scenarios locally and confirm they're solid before committing five days to shipping. Resume from here once that's done.

---

## 1. The hackathon

- **Devpost**: https://revenuecat-shipaton-2026.devpost.com/
- **Deadline**: Sept 30, 11:45pm PDT. Rules require *fully published*, not "in review" — real submit-for-review deadline is a day or two earlier to leave room for one rejection cycle.
- **Contact**: `shipaton@revenuecat.com` for hackathon questions; RevenueCat Support for SDK/technical questions.
- **Community**: Shipaton Discord (has a `#post-engagement-boost` channel for sharing progress); `#Shipaton` hashtag on social; RevenueCat's own accounts on Twitter/LinkedIn/Mastodon/Bluesky.
- **Product Hunt**: RevenueCat has a launch guide for listing there too, worth doing post-submission.

## 2. Decisions already made (confirmed with the user)

| Question | Decision | Why |
|---|---|---|
| Platform | **iOS only** | No usable Google Play Console account for this timeline — a personal account created after 13 Nov 2023 needs a 14-day closed test with 12 continuous testers before going live, longer than the whole deadline. An org account (D-U-N-S number) or a pre-Nov-2023 personal account would change this, but neither applies here. Apple Developer Program membership already exists. |
| Build environment | **No local Mac — CI-based** | Needs Codemagic (or an alternative, see §4) rather than local Xcode. |
| Paid feature | **Unlock Scenario 6 tier 1** (the real Photorealistic 3D Tiles POV) | Already the most naturally "premium" thing in the app — the most expensive tier to run, gating it behind a purchase needs no new game mechanic, just a new eligibility check. |
| Scope | **Full live system**, not a scoped-down offline MVP | User's explicit call, accepting the extra risk over the safer "just ship Scenario 6 tier 3 desk-mode" option. Real hosted `services/api` needed (Supabase is already live/hosted, that part's free). |

## 3. Technical facts already confirmed (don't re-research these)

- **Zero Capacitor anywhere in the repo.** Clean slate — no `capacitor.config.*`, no `@capacitor/*` deps.
- **Zero deployment config for `services/api`.** No Dockerfile, no `railway.json`/`render.yaml`/`fly.toml`/Procfile anywhere. Clean slate.
- **`services/api/src/spawnLogic.ts`'s `computeRouteGoogle` calls Google's Routes API directly from Node** (`fetch` to `https://routes.googleapis.com`, server-side, using `GOOGLE_MAPS_SERVER_KEY`). It has **zero dependency** on `apps/web/vite.config.ts`'s dev-only `/routes-api` proxy — that proxy is only used by the *old* deployer/hunter flow's client-side code (`apps/web/src/lib/maps.ts`, imported only by `DeployerView.tsx`). The new scenario system needs nothing different in production on this front.
- **`apps/web`'s `VITE_SCENARIO_API_URL` env var already exists** specifically so the client can point at a real deployed API instead of `localhost:8787` — `vite.config.ts`'s own comment says so. No client code change needed for this once `services/api` is hosted somewhere.
- **`services/api`'s CORS is already wide open** (`Access-Control-Allow-Origin: "*"`, `server.ts:44`) — a Capacitor app's origin needs no server change.
- **`services/api` is a pnpm workspace member** (`@rundown/shared`, `@rundown/rungent-ai` via `workspace:*`) — any deployment (Dockerfile or otherwise) needs the *whole monorepo* in the build context, not just `services/api/` in isolation, or the workspace deps won't resolve.
- **`services/api/package.json`'s `dev`/`start` scripts already use `tsx ... --env-file-if-exists=.env`** (fixed this session — see git history) — this was a deliberate choice because it degrades gracefully when there's no `.env` file at all, which is exactly the production case (Railway/etc. inject env vars directly into the process, no physical file). No script change needed for deployment.
- **iOS Safari/WKWebView has no Vibration API at all** — `apps/web/src/ar/feedback.ts`'s `hapticPulse()` already has a comment saying it silently no-ops on iOS today. This is a **real existing bug**, not a hypothetical — swapping it to `@capacitor/haptics` fixes a genuine gap, not just a Guideline-4.2 checkbox.
- **The "COPY SPECTATOR LINK" button uses `navigator.clipboard.writeText`** — a natural candidate to upgrade to `@capacitor/share`'s native share sheet, same "real upgrade, not just a checkbox" reasoning.

## 4. RevenueCat specifics

- **SDK**: `@revenuecat/purchases-capacitor` for the Capacitor wrap.
- **Docs**: general SDK docs + codelabs, iOS & Apple-specific guide, App Store integration guide, SDK troubleshooting, general troubleshooting, an "AI Toolkit" (skills) for the RevenueCat SDK, and product videos — all linked from the Shipaton resources page. Pull the actual iOS/Capacitor integration doc when we're ready to wire this up, not before (just-in-time, not front-loaded).
- **Test Store decouples two things we'd otherwise treat as sequential.** RevenueCat's Ship Kit milestone list defines "First Store API Call" as specifically the moment you swap a **Test Store API key** for a **real Store API key** — meaning the SDK integration and a full sandbox/test purchase flow can be built and verified *before* the Apple Paid Applications Agreement is even active. Don't block RevenueCat integration work on Apple paperwork finishing — they're independent tracks.
- **Milestone → perk unlock ladder** (perks arrive automatically by email as each is hit): Registration → RevenueCat project created → First test purchase → First Store API call (real key) → First real purchase. Bonus perk if provisioning goes through Stripe Projects.

### Perks actually worth using for this build

| Sponsor | Perk | Why it matters here |
|---|---|---|
| **Codemagic** | Free tier, 500 build min/month | The CI build path (no local Mac) — likely enough for a hackathon's worth of builds. |
| **Lance** | Free access, 3 months (worth $180) | "Ship to the App Store without Xcode or App Store Connect... handles builds, signing, IAPs, and submission." Possibly a *better* fit than Codemagic given no local Mac — compare both before committing. |
| **Tminus** | 80% off Pro | Automates App Store submission (compliance, metadata, screenshots) **and auto-resubmits on rejection** — genuinely useful given the real Guideline 4.2 rejection risk on a wrapped web app. Unlocked at "first test purchase" milestone. |
| **AppScreens** | 50% off | Turns real app screens into store-ready, correctly-sized screenshots (still needs a working build to screenshot first). Unlocked at "first test purchase." |
| **Sentry** | $100 credits | Crash/error tracking — cheap insurance during review. Unlocked at "first test purchase." |

Everything else in the Ship Kit (Replit, OneSignal, Noise, Layers, Stripe web-to-app, Paddle, Argent, Bitrig, Emergent, limrun, OpenRouter, Tenjin, Airbridge, AppFollow, AppTweak, Appstack, Fload, JetBrains/Kotlin-specific) doesn't apply to an iOS-only Capacitor-wrapped app built the way Rundown already is — not worth the integration time this week.

## 5. Bugs / UX gaps found during live testing (fix before or while going mobile)

- **First Contact's breadcrumb never shows anything.** `PING_DELAY_S = 120s` (the anti-metagaming delay before a ping becomes client-visible) is longer than First Contact's whole ~90s session pace (spawn 120m out at real 1.4 m/s walking speed). By the time any ping is old enough to reveal, the Rungent's already close enough to trigger the full AR camera view instead — so the "tracking" phase's minimap literally never shows a dot; the UI just sits on "Picking up a signal..." for the entire pre-AR phase. Confirmed live during testing on 2026-09-25 (desktop, mock geo). Same root cause likely affects Through Its Eyes' delayed-ping path and any other scenario leaning on the breadcrumb before its AR-range reveal.
  - **Fix**: lower `PING_DELAY_S` (in `packages/shared/src/scenarioConfig.ts`) to something like 15-20s so a breadcrumb genuinely appears mid-session, restoring the "something is moving nearby" tension the UI text promises. Decide the exact value once we're back on this — don't just drop it to 0, the delay itself (some anti-metagaming lag) is presumably intentional, just too long relative to these scenarios' short real-world pacing.
  - Not a regression from anything built this session — this was a known, accepted tradeoff during earlier work ("demo-scale; real legs 600-1200s" per the constant's own comment), just never surfaced as a decision until hit live in testing.

## 6. Open items for when we resume

- Compare Codemagic vs. Lance for the actual build/sign/submit path — don't just default to Codemagic.
- Pick a host for `services/api` — Railway was the default recommendation (Docker-native, fast setup, generous free tier) but not yet confirmed with the user.
- Decide RevenueCat product shape: one non-consumable one-time unlock (simplest) vs. a subscription.
- Write `services/api/Dockerfile` (repo-root build context, pnpm workspace install).
- `apps/web/src/lib/povCoverage.ts`'s `isTier1Eligible` needs a fourth condition (`hasEntitlement`) once the purchase gate goes in.
- **Pick which prize category to target** (Gaming is the obvious fit for an AR scavenger hunt — no decision recorded yet) — see §7 below on why this matters for both the submission form and the video.

## 7. Judging & submission requirements (from RevenueCat's own "How We Judge Shipaton" post)

Source: https://www.shipaton.com/blog/how-we-judge-shipaton

- **Intake filtering happens before judging** — a lot of submissions get filtered out here for missing basics: App Store link, valid bundle ID, completed required fields, a video, and marketing materials (icon, screenshots). The RevenueCat SDK being **integrated correctly** is also checked at this stage — treat it as a pass/fail gate, not just a scored dimension.
- **Scoring is category-specific**, 1-5 per category, tied to whichever prize category(ies) the submission targets — there's no single generic rubric across all categories.
- **Don't over-target categories.** Explicit advice: "don't try to jam your app into every prize category. Focus on the ones where your app makes the most sense." Only answer the category-specific questions for prizes actually being targeted — unanswered questions exclude the entry from that judging pool, so leaving a category's questions blank is a real way to opt out cleanly rather than a mistake to avoid.
- **What judges are required to do, at minimum**: read the full written description, watch at least 2 minutes of the video, and review screenshots. Downloading and testing the actual app is *encouraged*, not guaranteed for every entry — so the description/video/screenshots have to carry the case on their own, the judge may never touch the app itself.
- **Video's first two minutes must state**: (1) what the app is about, (2) the app in actual use, (3) how and why it's targeting the specific prize categories chosen. This is the single most concrete, actionable requirement here — script the demo video around exactly these three beats, in this order, inside the first two minutes.
- **Final-round accuracy check**: at least one RevenueCat developer advocate downloads the real app to confirm it matches what the video shows. Whatever the video demonstrates has to be genuinely true of the shipped build — no video-only flourishes that don't exist in the real app.
