# Delayed POV replay — design + technical findings

Status: **design note, nothing built yet.** Written up while testing Scenario 6 so the research isn't lost. Come back to this when building the real game (not the hackathon demos — see `shipaton/shipaton.md` and `meta/PROGRESS.md` for those).

---

## 1. The core idea

In the live game, hunters should be able to watch **through the Rungent's eyes** — but not live. A live POV feed discloses its exact position continuously, which collapses the hunt into "watch the screen, walk to the obvious landmark." The POV feed is the most atmospheric thing in the game and also the single biggest tracking exploit.

**The fix: serve the POV feed on a delay (~1 hour).** During the delay window:

- Hunters get only an **approximate** live location (the existing breadcrumb/ping mechanic).
- The **exact** path is revealed only as replay, an hour behind, when it's no longer directly actionable.
- The footage still builds tension and attachment to the character — it just can't be used as a tracker.

## 2. Why the delay is a feature, not a cost

This is the part worth remembering: **the delay window is exactly the compute budget needed to render smooth movement.**

Smooth Street View walking is not achievable in real time (see §4). But it *is* achievable offline, given minutes of processing per session. A one-hour delay that exists for **gameplay** reasons happens to hand us a one-hour **render window** for free. Two separate hard constraints cancel each other out:

| Constraint | Why it exists | What the delay does |
|---|---|---|
| Can't show POV live | Exact position = trivial tracking | Delay hides actionable position |
| Can't smooth POV live | Interpolation/synthesis is too slow | Delay *is* the render budget |

Design the pipeline around this and both problems are solved by the same decision.

## 3. Precedent already in the codebase (don't reinvent this)

The game **already does server-enforced delayed disclosure** — this is not a new pattern to invent:

- `packages/shared/src/scenarioConfig.ts` → `PING_DELAY_S = 120` ("demo-scale; real legs 600-1200" per its own comment).
- `supabase/scenarios_schema.sql` → the `rungent_ping_delayed_read` RLS policy enforces it **in the database**:
  ```sql
  create policy rungent_ping_delayed_read on rungent_ping
    for select to anon, authenticated using (emitted_at < now() - interval '120 seconds');
  ```
- The same delay is repeated in `get_rungent_stale_pings` (line ~536).

Key properties to preserve: the delay is enforced **server-side at the row level**, so a modified client cannot read fresh rows. Any delayed-replay feature should extend this pattern, not a client-side timer.

**Gotcha already flagged in the schema comments**: the SQL interval literal is *hand-synced* with `PING_DELAY_S` — there are at least two places in the schema hardcoding `120 seconds`. Scaling to an hour means updating all of them plus the constant. Consider deriving it properly at that point.

**Also relevant**: `rungent_instance` deliberately has **no** select policy (the exact truth table is never client-readable), and `get_rungent_spectator_view` is a `security definer` RPC scenario-gated to `first_contact` / `through_its_eyes` only — precisely because those scenarios have no engagement path to exploit. A delayed replay for *huntable* scenarios would need its own gated read path, not a widening of that one. The existing comment in the schema says this explicitly — respect it.

## 4. Technical findings on smooth movement (researched 2026-09-27)

### Street View runtime: the JS API gives us nothing
Verified against the official reference: `StreetViewPanorama` has **no** `animateTo`, no transition duration, no animation control. The smooth transition you see when clicking the nav arrows lives inside the widget, bound to its internal navigation handler, and is not exposed programmatically. (The **Android** SDK *does* have animated transitions — this is what makes most search results misleading.)

Two imperfect runtime options:
- **Step along the links graph** (`getLinks()`) instead of nearest-pano-by-distance. Linked neighbours are the closest possible next points, minimising per-step parallax. Cheap; reduces but doesn't remove the jump. **Not yet tried — best next experiment.**
- **Synthesise a click on the nav-arrow DOM element** (requires re-enabling `linksControl`). Only path that reaches Google's real transition, but depends on Google's internal markup and will break silently when they change it. Hack-grade.

### Why interpolation is hard here
Street View panoramas are ~10–15m apart. That is an enormous forward translation — buildings occlude and reveal, whole facades appear from nothing. Frame interpolators reason about pixel correspondence, not geometry, so they smear on exactly these cases.

### Tools, if we do go the offline-render route
- **FILM** — Google's "Frame Interpolation for Large Scene Motion." Purpose-built for large gaps, no optical flow needed. Best fit of this family.
- **Flowframes / RIFE** — free, open source, local GPU.
- **Topaz Video AI** — commercial; Apollo / Chronos / Aion models; strongest on complex motion.
- **SVP** — real-time playback interpolation; wrong shape for a render pipeline.

### The geometrically-correct approach
Street View panoramas ship a **depth map** (512×256, 360°×180°) — but it's a *facade approximation*, coarse. It's what Google's own client uses for its depth-warped transition. Projecting the panorama onto that depth and moving the camera gives genuine parallax. Mapillary's WebGL viewer does this kind of thing (imagery blended with point clouds, smooth panning between captures). This is real but a substantial custom WebGL build.

### The thing that already works
**Photorealistic 3D Tiles (tier 1) is geometry-based view synthesis.** It already delivers genuinely smooth movement through real streets, with no interpolation guesswork and no licensing grey area. Before investing in smoothing Street View, be honest that tier 1 already solves this problem properly — Street View's jumpiness is intrinsic to what Street View *is*. Tier 2's real job is coverage fallback, not fidelity.

### Licensing — flag before building
Pre-recording Street View imagery and generating synthetic in-between frames is a derivative-works question under Google's terms (they restrict caching and derivative use). Showing Street View in a demo video with attribution is normally fine; AI-synthesising new frames from it is murkier. Worth a real read of the ToS before this ships in a product, not just a demo.

## 5. Open questions for when we return

- **Delay length**: is one hour right? Long enough to be safe, short enough to stay engaging? Does it scale with leg duration rather than being fixed?
- **What's revealed live vs. delayed**: approximate position granularity (grid cell? radius? last-known-suburb?) versus the exact replay path.
- **Which scenarios get it**: the current spectator RPC is deliberately gated to the two fail-state-free scenarios. Extending to huntable scenarios needs its own gated read path and a fresh think about exploitability.
- **Render pipeline shape**: where does the offline render run, what triggers it, where is the output stored, how is it served? (Nothing exists for this today.)
- **Tier 1 vs tier 2 for replay**: if the replay is pre-rendered anyway, tier 1's tiles may be both smoother *and* cheaper than an interpolation pipeline — the per-session tile budget already exists (`TIER1_DAILY_LIMIT`, `tile_budget` table).
- **Does pre-rendering change the cost model?** Rendering once per session and serving a video to N spectators is very different economically from N live tile-streaming clients. This might be the strongest argument for the whole approach.
