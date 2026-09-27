# Meta VR Start Developer Competition 2026 — working notes

Living doc, same idea as `../shipaton/shipaton.md` — reference for *when we resume this*, not a plan itself. Append anything relevant here as we learn it.

**Current status**: paused. Priority is finishing the RevenueCat Shipaton submission first (deadline Sept 30, much sooner than this one). Resume from here once that's shipped.

---

## 1. The hackathon

- **Devpost**: https://start-developer-competition-26.devpost.com/
- **Window**: 8 weeks, Sept 24 – Nov 18, 2026, 12:00pm PST.
- **Target hardware**: "Meta VR devices — including Meta VR Glasses and Meta Quest."
- **Hard requirement**: experience must be "fully usable with hands, end-to-end" (controller support optional, hands cannot be skipped).
- **Prize pool**: $1M total. Track awards (Gaming, Entertainment, Productivity) up to $100k each for a *new* experience; special awards (Best Social & Multiplayer, Best Agentic Interaction, Best Accessibility Forward, others) at $20k–$25k.
- Must choose "New Experience" or "Adapted/Significantly Updated Experience" within one track.

## 2. Decisions already made

| Question | Decision | Why |
|---|---|---|
| Dev platform (Meta Developer Program registration) | **WebXR**, not Meta Spatial SDK | The competition's own rules never mention Meta Spatial SDK — suggested tracks are Unity, Unreal, Android, and **Web via Immersive Web SDK (IWSDK)**, plus Godot/custom engines. Meta Spatial SDK is a separate, more native/Horizon-OS-oriented framework; picking it would misroute toward the wrong Meta developer resources for what we're actually building. |
| Framework | **Immersive Web SDK (IWSDK)** | Meta's own open-source framework layered on standard WebXR. Confirmed (not assumed) to be built on **Three.js** with a high-performance ECS on top — ships hand-tracking, grab interactions, locomotion, and spatial audio out of the box, which directly satisfies the "hands, end-to-end" requirement without building it from scratch. |

## 3. Technical facts already confirmed (don't re-research these)

- **A working scaffold already exists** at `/home/petrunix/rundown-quest` (sibling to this repo, NOT inside it — a separate pnpm-workspace-rooted project, untouched by/isolated from `rundown-demo`). Created via `npm create @iwsdk@latest rundown-quest -- -y`.
- **Verified working**: `npm run typecheck` passes clean; dependencies installed; IWSDK's one-time `@iwsdk/reference` tool cache warmed up successfully. Have not yet run `npm run dev` to see it actually render.
- **Node requirement**: v20.19.0+ (this machine has v20.20.0 — satisfies it).
- **Package facts**: `@iwsdk/core` re-exports Three.js — **import Three.js from `@iwsdk/core`, never the bare `three` package**, or you get a duplicate Three.js instance and subtle breakage. Internally `three` is aliased to a maintained fork, `super-three`.
- **Architecture is ECS, not React.** A `System`'s `update()` method runs every frame over entities matching a typed query — this is the direct analog to `apps/web/src/ar/Rungent.tsx`'s `useFrame` callback (heading-easing, bob animation, hologram shader time uniform). Confirmed by reading the scaffold's own starter `robot.ts`/`robot-component.ts`.
- **Procedural (non-GLTF) 3D objects are first-class**, authored as `src/scene-assets/*.scene-asset.ts` — per the framework's own docs, "a procedural export is a deterministic, parentless `Object3D` prototype." That is *exactly* what `Rungent.tsx`'s `ProceduralRunner` already is (a parentless `THREE.Group` built from `capsuleGeometry`/`sphereGeometry`, no external model file). This is the strongest concrete port candidate — likely portable with import-path changes more than logic rewrites.
- **The custom hologram `ShaderMaterial`** (fresnel rim, scanline shimmer, in `Rungent.tsx`'s `useHologramMaterial`) is plain Three.js with no React/r3f dependency — another strong port candidate.
- **What does NOT port directly**: the React component tree itself (props, hooks, state). IWSDK composes scenes via a separate scene JSON (`public/scenes/*.iwsdk.scene.json`) + ECS component declarations (`src/components.ts` via `defineComponents()`), not JSX — this is a real rewrite of scene composition and animation wiring, even though the underlying geometry/shader code carries over.
- **The scaffold ships its own Claude Code skills and an `AGENTS.md`** (`iwsdk-dev`, `iwsdk-build-model`, `iwsdk-compose-scene`, `iwsdk-physics`, `iwsdk-grab`, `iwsdk-ray`, `iwsdk-ui`, `iwsdk-debug`, `iwsdk-native-xr-test`, `iwsdk-pwa-packaging`, `iwsdk-hosting`) — genuinely built for AI-agent-driven development. These only become available in a Claude Code session actually rooted at `/home/petrunix/rundown-quest`, not from within `rundown-demo`.
- **Registration status**: the user was mid-way through Meta's own developer program signup form (a "Primary Development Tool" dropdown) — not yet submitted as of this note.

## 4. Open items for when we resume

- Run `npm run dev` inside `/home/petrunix/rundown-quest` for the first time and confirm the starter scene actually renders (WebXR emulator or browser).
- Port `Rungent.tsx`'s hologram `ShaderMaterial` + `ProceduralRunner` geometry into a `src/scene-assets/rungent.scene-asset.ts`, importing Three.js from `@iwsdk/core`.
- Port the per-frame animation logic (heading easing, walk-cycle limb swing, hologram time uniform) into an IWSDK `System`, replacing the `useFrame` callback.
- Decide what "the game" actually is on this hardware — Rundown's core loop (GPS-driven AR scavenger hunt on a phone) doesn't map 1:1 onto Quest/glasses; needs a real design pass on what the hands-driven, walk-around-a-room-scale experience version of this is, not just a character-model port.
- Finish/submit the Meta Developer Program registration (WebXR option).
- Re-check whether IWSDK has shipped any updates between now and resuming — this is a fast-moving, recently-launched framework (rc.2 as of scaffold time).
