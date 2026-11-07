# Meta VR Start Developer Competition 2026 — working notes

Living doc. This file is **what we've learned** — facts, verified, so they never get re-researched. `PLAN.md` beside it is **what we're doing about it**. Append here as we learn things; put decisions and schedule in `PLAN.md`.

**Current status**: **⛔ DROPPED 2026-11-07**, not submitted — see `PLAN.md` for the full account. The `quest-hands` branch carried zero commits across its entire 27-day life; the plan's own de-risking question (does IWSDK run on a Quest 1 browser) was never answered. Third hackathon this project has dropped, after RevenueCat Shipaton (2026-09-30) and Ctrl+Space (2026-10-11) — unlike those two, this one wasn't actively worked and abandoned, it was simply never started.

The facts below are kept for if a future hands/XR opportunity arrives with real lead time.

---

## 1. The hackathon

- **Devpost**: https://start-developer-competition-26.devpost.com/
- **Window**: Sept 24 – **Nov 18, 2026, 12:00pm PST**.
- **Hard requirement**, verbatim: *"Your experience must be fully usable with hands, end-to-end. Controller support is welcome, but not required. The test is simple: can someone complete the entire experience without ever pairing a controller?"*
- **Submission requires**: a playable build (APK via Meta VR Developer Dashboard + invite URL, **or a hosted WebXR link**); a demo video **under 3 minutes**, public on YouTube or Vimeo; a submission form (name, tagline, track, division, description, team, launch date).
- **Eligible tooling, as named by the rules**: Unity (Meta XR SDK v81+/v207), Unreal 5.8+, Godot, Android/Native (**React Native via Expo** or Jetpack Compose), **IWSDK/WebXR** (Node v20.19.0+), and custom engines.
- **Prizes**: $1M pool. Gaming and Entertainment $100k winner / $50k runner-up; Productivity $70k / $35k. **New** and **Adapted/Significantly Updated** divisions pay *identically*.
- **Special awards**: $25k each — Social & Multiplayer, **Agentic Interaction**, Reason to Come Back, First Five Minutes, Accessibility Forward, Boldest Concept; $20k Judge's Choice ×2.
- **Hardware**: no specific device mandated for development. XR Simulator / emulators are acceptable for the demo video.

## 2. Target hardware — what the device names actually mean

Verified 2026-09-30/10-05. The naming is genuinely confusing; this settles it.

- **"Meta VR Glasses" = Project Phoenix**, announced at Meta Connect 2026 on **Sept 24 — the same day this competition opened**. $1,299.99, **ships spring 2027**, ~100g (5× lighter than Quest 3), hand *and* eye tracking.
- They run **Horizon OS and run the same Quest apps as Quest 3/3S**. **One build covers both — there is no glasses-specific port, and no second device to buy.** They also ship after the deadline, so nobody (entrants or judges) tests on them.
- They are **VR** glasses, not AR. Meta's see-through AR product is the **Ray-Ban Display** line — a different platform with a different SDK (Wearables Device Access Toolkit), **not part of this competition**.
- **Strategic read**: the contest opened on Connect day, and Meta's own developer recap frames Connect around giving developers "a head start on building for Meta VR Glasses." This is Meta seeding a launch library for a 100g, **controller-optional** device — which is almost certainly why hands-only is a *hard* requirement: **VR Glasses ship without controllers in the box.**

### Quest 1 — the only device we have to test on

| Capability | Quest 1 | Consequence |
|---|---|---|
| Hand tracking | **Yes** | The competition's hard gate is testable. The important one. |
| Passthrough **available to apps at all** | **No.** The Passthrough API was **Quest 2+ from day one** — Meta said so explicitly when asked about Quest 1. Current docs list Quest 2/3/3S/Pro; Quest 1 is absent. | **Quest 1 cannot do AR, at all.** Its greyscale passthrough is system-only (Guardian setup, double-tap) and was never exposed to developers. No app — native or WebXR — can draw over the camera feed. |
| Scene API / room mesh / spatial anchors | **No** (Quest 2+) | No room model to hide behind |
| OS updates | Last release **v50, Feb 2023**; security updates ended Aug 2024 | Browser is ~3.5 years stale |
| New store apps | **Blocked since Apr 30, 2024** | Meta's store refuses new Quest 1 support outright |

Two consequences, both load-bearing:

1. **Quest 1 is the test rig, not the target.** Judges are on Quest 3/3S. Its weakness is a backhanded asset: if it runs on a Snapdragon 835, it's comfortable on anything current.
2. **The store block makes WebXR the *better* path here, not merely the easier one.** A hosted URL never touches the store. An APK path runs straight into the block.

## 3. Decisions already made

| Question | Decision | Why |
|---|---|---|
| Meta Developer Program "Primary Development Tool" | **WebXR** | The rules name Web via IWSDK; Meta Spatial SDK is a separate native/Horizon-OS framework and would misroute us to the wrong resources. |
| Framework | **IWSDK** — upheld 2026-09-30 against ViroReact 3.0 | See §5. |
| Design | **Full VR, authored space** ("The Nest") | Forced by Quest 1: no passthrough, no room mesh. See `PLAN.md` §1. |
| Mobile | **Stays a separate codebase** | See §6. |

## 4. Technical facts already confirmed (don't re-research these)

### The scaffold

- Exists at **`/home/petrunix/rundown-quest`** — sibling to this repo, **not inside it**. Created via `npm create @iwsdk@latest rundown-quest -- -y`. Verified intact 2026-10-05, untouched since Sept 26, `node_modules` present.
- `npm run typecheck` passes clean. `@iwsdk/reference` tool cache already warmed.
- **Scripts are not plain Vite**: `dev` = `iwsdk dev restart --open --foreground`; `dev:runtime` = bare `vite`; plus `dev:down`, `dev:status`, `reference:status`, `reference:warmup`, `typecheck`, `build`, `preview`.
- **`@meta-quest/metavr` ^1.3.2 is already in devDependencies** — the Meta XR simulator path exists without a headset. This is the fallback if the Quest 1 browser can't run IWSDK.
- Ships its own Claude Code skills + `AGENTS.md` (`iwsdk-dev`, `iwsdk-build-model`, `iwsdk-compose-scene`, `iwsdk-physics`, `iwsdk-grab`, `iwsdk-ray`, `iwsdk-ui`, `iwsdk-debug`, `iwsdk-native-xr-test`, `iwsdk-pwa-packaging`, `iwsdk-hosting`) — genuinely built for agent-driven development. **These only load in a session rooted at `/home/petrunix/rundown-quest`**, so Meta work belongs in a session opened there, not in `rundown-demo`.

### Versions

- **IWSDK reached `1.0.1` stable** (npm `latest`, checked 2026-10-05). **The scaffold is still pinned at `1.0.0-rc.2` and should be upgraded.** This retires the earlier "betting a deadline on a release candidate" risk.
- **Node**: requires v20.19.0+; this machine has v20.20.0. Fine.

### Platform constraints

- **WebXR requires HTTPS (a secure context).** `localhost` is exempt, **a LAN IP is not** — so testing on the headset needs a tunnel (ngrok), exactly like the phone-testing setup already used in `rundown-demo`'s `vite.config.ts`.
- **iOS Safari has no WebXR AR.** On the IWSDK path, "mobile" means Android Chrome (WebXR AR via ARCore), never iPhone.

### What ports from `rundown-demo`, and what doesn't

- **`@iwsdk/core` re-exports Three.js — import Three from `@iwsdk/core`, never bare `three`**, or you get a duplicate instance and subtle breakage. Internally aliased to a maintained fork, `super-three`.
- **Architecture is ECS, not React.** A `System.update()` runs each frame over a typed entity query — the direct analog of `apps/web/src/ar/Rungent.tsx`'s `useFrame` (heading easing, bob, shader time uniform). Confirmed from the scaffold's own `robot.ts` / `robot-component.ts`.
- **Procedural 3D objects are first-class**, authored as `src/scene-assets/*.scene-asset.ts` — "a deterministic, parentless `Object3D` prototype," which is *exactly* what `ProceduralRunner` already is (a parentless `THREE.Group` of capsule/sphere geometry, no model file). **Strongest port candidate** — import-path changes more than logic rewrites.
- **The hologram `ShaderMaterial`** (fresnel rim + scanline shimmer, `useHologramMaterial`) is plain Three.js with no React/r3f dependency. **Second strongest port candidate.**
- **Does NOT port**: the React component tree (props, hooks, state). IWSDK composes scenes via scene JSON (`public/scenes/*.iwsdk.scene.json`) + `defineComponents()` in `src/components.ts`, not JSX. Scene composition and animation wiring is a real rewrite even though geometry and shader code carry over.

## 5. ViroReact — evaluated and rejected (don't re-litigate)

Assessed 2026-09-30 against ViroReact 3.0/3.0.1. Both are eligible under the rules, so this was a fit question, not a rules question.

| | IWSDK (chosen) | ViroReact 3.0 |
|---|---|---|
| Submission path | **Hosted WebXR link** | APK → Meta Dashboard → invite URL → sideload |
| Renderer | **Is** Three.js | Own native renderer + material system |
| Hologram shader ports? | **Yes**, raw GLSL near-direct | Likely not at all |
| `ProceduralRunner` ports? | **Yes**, it's a `THREE.Group` | Rebuild in Viro primitives |
| Hand tracking | Headline feature | Present, surfaced mainly via bugfix notes |
| Reaches iPhone | No | **Yes** (ARKit) — its strongest argument |
| Co-location | Not shipped | **Shipped** — its headline feature |

Three findings that decided it:

1. **"React Native" is not our React.** `apps/web` is React DOM + react-three-fiber + raw Three.js. Viro is React *Native* with `ViroBox`/`ViroNode`/`ViroMaterials`. JSX and hooks carry as concepts; scene code does not. **The port toward Viro is the larger rewrite** — the opposite of the intuition.
2. **Co-location doesn't do what Rundown needs.** Every *co-location* frame source is room-scale (cloud anchors, Meta spatial anchors, ARKit shared space), and it is same-family only — *"Phone with phone. Quest with Quest. Vision with Vision."* A phone hunter co-located with a Quest player is **impossible**. It also requires a paid plan, and the relay "must run on a single instance until room homing exists."
   - **Precision, added 2026-10-05**: ViroReact *does* ship **geospatial anchors** separately, via its VPS. The limitation is specifically that **you cannot co-locate multiple users through them** — shared frames are room-scale only. So "geospatially anchor content" is supported; "two players sharing a geospatially anchored world" is not.
3. **The Quest 1 store block** (§2) kills the APK path on our only test device.

**The one trigger that would reverse this**: choosing a co-located two-player design. That is the only thing Viro has and IWSDK doesn't. Reversible cheaply **only before scene code exists**.

## 6. Mobile — why it stays separate

- **It already exists and works.** `apps/web` runs in mobile browsers today with camera passthrough, GPS and all six scenarios; live-tested on a phone the week of Sept 29.
- **It's a different game regardless of codebase.** Mobile Rundown is GPS, outdoors, city-scale, walking real streets. The Quest build is room-scale, indoors, hands-only, no GPS. A shared codebase shares plumbing and assets, never the loop, input model or design. "One codebase, five platforms" solves the cheap half of the problem.
- **For this competition, mobile scores nothing.** Judges test Meta hardware; there is no mobile category.
- **Possible upside**: an existing, working mobile Rundown may qualify the Quest build for the **Adapted/Significantly Updated** division — identical money, possibly a lower bar than "New." Unconfirmed; worth checking against the rules.

## 7. Evaluated and deferred — Google Maps 3D / EEA

Noted 2026-10-06 so it isn't rediscovered mid-build.

- Rundown's **Scenario 6 tier 1 (Photorealistic 3D Tiles) is dead on this Google Cloud account** — Google's EEA policy, enforced since July 8 2025, returns 403 from `tile.googleapis.com` for EEA-billed projects. Account-level, not a code bug. Verified by direct API call 2026-09-28.
- **Workaround exists**: `gmp-map-3d` / `Map3DElement` (Maps JS API) stays available in the EEA, because Google renders tiles server-side. It is a *different integration*, not a config flip — a web component with its own camera model, content as glTF `Model3DElement`, so the custom hologram `ShaderMaterial` would not survive.

**Not applicable to this track.** "The Nest" (§`PLAN.md` §1) is a deliberately fictional sparse diorama — a dozen untextured blocks — and uses no real-world map data at all. Real geometry would also be scope creep against the explicit "compete on behaviour, not polygons" decision.

This is a **main-repo item for after both hackathons**. Full detail in the `google-maps-eea-3d` memory.

## 8. Still unverified

- **Does IWSDK 1.0.1 output run in Quest 1's Feb-2023 browser?** Binary, unknown, and everything downstream assumes an answer. First task in `PLAN.md`. Fallback if no: develop against `@meta-quest/metavr`, use Quest 1 for hand-interaction sanity checks only.
- **Registration**: the Meta Developer Program signup (the "Primary Development Tool" dropdown — answer **WebXR**) was mid-form as of Sept 26 and is **still not submitted**.
