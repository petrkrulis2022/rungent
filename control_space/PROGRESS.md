# Ctrl+Space (Expo × ReactVision) — working notes

Living doc. This file is **what we've learned** — verified facts, so they never get re-researched. `PLAN.md` beside it is **what we're doing about it**. Same split as `../meta/`.

**Current status**: **⛔ DROPPED 2026-10-11, not submitted** — see `PLAN.md` for why. The findings below are kept because they are reusable: the Expo + ViroReact client they describe lives on and is now the mobile branch of the project.

**What was proven on real hardware before it was dropped** (don't re-research):
- Viro's **web target works on iOS Safari** — camera, DeviceOrientation heading (`hdg 30°`) and the tinyvio SLAM engine all initialised on a real iPhone, no Apple Developer account needed.
- A new client reached `services/api` with **zero server changes**.
- Live session carried real terrain elevation (`true_alt: 220m`) end to end.
- **Metro caches `EXPO_PUBLIC_*` inlining.** Always export with `--clear`; a plain export silently ships the previous value and the minifier then constant-folds against it.
- Viro web needs **two** WASM modules: the renderer (`wasm/`) and the tinyvio tracker (`slam/`). Both must be served, and the slam base declared via `slamBaseUrl` *and* `globalThis.VIRO_SLAM_ASSET_BASE`.

---

## 1. The hackathon

- **Name**: Ctrl+Space: An Expo × ReactVision Hackathon
- **Page**: https://luma.com/ctrl_space
- **Build week**: **Oct 3 – 11, 2026.** We entered on Oct 6 — two days already gone.
- **⚠ Deadline unconfirmed**: the page states the build week ends Oct 11; the submission cutoff was reported to us as Oct 12. **Verify the exact cutoff before planning the final day** — a day either way is ~20% of our remaining time.
- **Format**: global, virtual build week + in-person regional finals (San Francisco, London, Bengaluru).
- **Hosts**: ReactVision, Expo, Oli Edis.
- **Judges**: ReactVision, Expo, **Meta**, Pico.
- **Eligibility**: global, all skill levels, individuals and teams up to 4.

### Theme

"Real AR/VR experiences using React Native" — with explicit emphasis on **geospatial anchoring**, **cross-platform native builds**, and *"spatial experiences that actually work in the physical world."*

Acceptable project types include AR/VR experiences, geospatial or cloud-anchor apps, cross-platform builds, spatial training/education, **agent-built apps**, and infrastructure tools. Suggested industries: education, real estate, retail, training, enterprise.

**Target platforms**: iOS, Android, Meta Quest, Web.

### Prizes — no cash

| Place | Award |
|---|---|
| 1st | Featured case study + Expo App Awards eligibility + 1yr ReactVision Pro + Expo credits |
| 2nd | 6mo ReactVision Pro + 1yr Expo credits |
| 3rd | 1yr ReactVision Basic + 1yr Expo credits |
| **All entrants** | **Free ReactVision Studio access + Expo Starter upgrade** |

The participation tier matters more than it looks — see §4.

### Submission requirements

- Project details, screenshots, tech stack, **GitHub link**, platform details
- **A demo video, 2–4 minutes.** Verbatim: *"Submissions without a demo video will NOT be considered."* This is a pass/fail gate, exactly like Meta's hands-only rule.

---

## 2. The decisive finding — Rundown's backend is already a platform-agnostic API

Verified 2026-10-06 by reading `services/api/src/server.ts`.

- Routes: `/health`, `/spawn`, `/engage`, `/claim`, `/equip`, `/tile-budget`, `/tile-budget/consume`, `/preview-route` — all plain HTTP JSON.
- `Access-Control-Allow-Origin: "*"` (`server.ts:44`).
- Live Rungent position is polled through Supabase RPC, not a bespoke transport.

**Therefore the ViroReact app is a NEW CLIENT, not a port of Rundown.** Street-snapped routing, ground-elevation anchoring, the LLM decision brain, session lifecycle and movement simulation all stay exactly where they are and don't care what's calling them. **Zero server changes required.**

This is the single fact that makes a 5-day build realistic. It was not obvious and it reverses an earlier, more pessimistic read recorded in `../meta/PROGRESS.md` §5 — that assessment was about the *rendering layer*, and conflating the two overstated the cost in this context.

**Practical note**: a native app has no secure-context requirement (unlike WebXR), so it can reach the API over a plain LAN IP — **no ngrok needed on this side**. iOS may need an ATS exception for cleartext HTTP.

---

## 3. ViroReact technical facts (verified, don't re-research)

### Requirements

- Package: `@reactvision/react-viro`. **3.0.1+ required for Quest.**
- **Expo SDK 55+**, **React Native 0.83+**, **`newArchEnabled: true`** (Fabric / New Architecture), Node 20+.
- Library throws an actionable error on older versions. AR still works on Expo 54; **Quest VR requires 55+**.

### Build flow

- Config via `app.json` plugin; Quest needs `{"android": {"xRMode": ["QUEST"]}}`.
- `npx expo prebuild --clean` generates `android/`, native modules, `VRActivity.kt`, and the `com.oculus.intent.category.VR` manifest entry.
- APK: `cd android && ./gradlew assembleRelease` → `android/app/build/outputs/apk/release/app-release.apk`.
- Sideload: `adb install -r <apk>`. Appears under **Unknown Sources**.
- **Gotcha**: if hot reload breaks after a Viro upgrade, delete `VRActivity.kt` manually before re-running prebuild.

### Components

- **Phone AR**: `ViroARScene` (camera passthrough).
- **Quest**: `ViroXRSceneNavigator`; in 3.0 mixed reality also runs through `ViroARScene`, with passthrough/hand-tracking **requested explicitly** (nothing defaults on).
- Materials via `ViroMaterials.createMaterials()`. `ViroController` for controller + reticle.

### Anchoring

- **Geospatial anchors exist**, via ReactVision's own VPS, alongside cloud anchors.
- **Co-location is room-scale and same-family only** (*"Phone with phone. Quest with Quest."*) and **requires a paid plan**. You can geospatially anchor *content*; you cannot co-locate *multiple users* through geospatial anchors.
- Frame helpers: `parseLocationTransform`, `worldToLocation`, `locationToWorld`. Contract: *"Send location-frame coordinates. Never world coordinates."*

### What this means for porting

| From `apps/web` | Ports? |
|---|---|
| Server calls / game logic | **Not a port at all** — it's an API (§2) |
| `packages/shared` constants + types | Should import cleanly (plain TS) |
| Scenario design, fiction, beats | Carries as design, not code |
| `ProceduralRunner` (`THREE.Group`) | **No** — rebuild in Viro primitives |
| Hologram `ShaderMaterial` (raw GLSL) | **Probably not** — Viro has its own material system, not Three.js |
| r3f / React DOM view components | **No** — this is the real rewrite |

---

## 4. Why we entered despite no cash prize

1. **Thematic fit is near-exact.** "Geospatial anchoring, spatial experiences that work in the physical world" describes Rundown almost word for word — street-snapped routing and real ground-elevation anchoring, both finished the week of Sept 29.
2. **The elevation work is a genuine differentiator.** Most geospatial AR demos float content at an arbitrary height. Ours sits on the ground at a real, API-derived elevation.
3. **Meta is on the judging panel**, six weeks before we submit to Meta.
4. **It is a subsidised on-ramp to the only stack that reaches iPhone.** WebXR cannot do iOS AR; ViroReact can. Free Studio access plus Expo credits, with ReactVision's own engineers judging, answers a question Rundown has to answer eventually anyway.
5. **It is short and bounded** — which is a feature, provided scope stays capped (`PLAN.md` §3).

---

## 5. Evaluated and deferred — Google Maps 3D / EEA, and Places

Noted 2026-10-06 so neither gets reopened mid-sprint.

### Google Maps 3D

- Rundown's **Scenario 6 tier 1 (Photorealistic 3D Tiles) is dead on this Google Cloud account** — Google's EEA policy, enforced since July 8 2025, returns 403 from `tile.googleapis.com` for EEA-billed projects. Account-level, not a code bug. Verified by direct API call 2026-09-28.
- **Workaround exists**: `gmp-map-3d` / `Map3DElement` stays available in the EEA because Google renders tiles server-side. But it is a **Maps JS API web component** — a browser thing. This build is **native React Native + ViroReact**, which renders its own AR scene. There is no sensible way to compose the two, and no reason to.

**Not applicable to this track.** Main-repo item for after both hackathons; full detail in the `google-maps-eea-3d` memory.

### Places API / Places UI Kit

Considered and rejected for this build: anchoring the Rungent near real POIs would fit the hackathon's suggested industries (retail, real estate, training), but it is **scope creep against a 5-day clock with day 3 as the make-or-break line** (`PLAN.md` §4). Rundown also has no place-search UI for the Places UI Kit components to drop into. Revisit only if the build lands early, which it will not.

## 6. Still unverified

- **The exact submission cutoff** (Oct 11 vs Oct 12). Highest-value thing to confirm; it's a fifth of the remaining time.
- **Which phone is the target** — Android or iOS. Decides a day of setup friction (`PLAN.md` §5).
- Whether the hologram look can be approximated within `ViroMaterials`, or whether the creature needs a different visual treatment on this stack.
