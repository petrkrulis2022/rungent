# RUNDOWN / Rungent — Demo Scenario Spec & Build Prompts

**Version:** 0.2 **Purpose:** Five self-contained, location-agnostic demo scenarios that (a) you play and test first, (b) you record as pitch videos, and (c) anyone you pitch to can play themselves from their own street, anywhere in the world. **Audience for this doc:** you + co-founder + Claude Code.

---

## 0. What already exists vs. what these scenarios add

**Already built (per your note):**

- Rungent figure renders as an AR object
- User can set a start point and an end point
- User can watch the Rungent walk the route through phone camera

**What every scenario below adds on top of that:**

- Zero-config spawn (no manual start/end point — one tap, anywhere on earth)
- Server-authoritative true position, separate from what the client is shown
- An interaction verb (shoot / collide / defend / deploy)
- A resolvable outcome (win/lose state, with a payout or a loss)

**Stack assumption baked into the prompts:** existing CubePay/AgentSphere primitives (agent-with-wallet, GPS-anchored deployed objects, Supabase Realtime for position sync), device camera AR. If you're on a different AR runtime (WebXR/8th Wall vs. Unity+Lightship), swap that line at the top of each prompt — everything else holds.

**Hard rule across all five:** the client never decides an outcome. The client *requests*, the server *decides*, using its own copy of both positions. Every scenario below is written so that a spoofed client can be rejected without changing the design.

---

## 1. Shared foundation (build this ONCE, before scenario 1)

All five scenarios sit on the same base. Building this first is what makes scenarios 2–5 cheap.

### 1.1 Core objects

| Object | Key fields | Notes |
|---|---|---|
| `demo_session` | `id`, `user_id`, `scenario`, `origin_lat/lng`, `state`, `started_at`, `ends_at` | One playthrough. Self-destructs after ~10 min. |
| `rungent_instance` | `session_id`, `true_lat/lng`, `heading`, `mode` (walk/run/hide), `energy`, `state`, `wallet_balance` | `true_*` is server-only. Never sent raw to client. |
| `rungent_ping` | `session_id`, `lat/lng`, `mode`, `emitted_at`, `is_decoy` | The *delayed*, client-visible breadcrumb. |
| `hunter_track` | `session_id`, `lat/lng`, `accuracy`, `recorded_at` | Continuous, for plausibility checking. |
| `ar_item` | `session_id`, `owner_id`, `type`, `lat/lng`, `state`, `price` | Bikes, jammers, stash objects. |
| `engagement` | `session_id`, `type` (shoot/collide/steal/defend), `requested_at`, `resolved`, `result`, `reason` | Every attempt logged, resolved or rejected. |

### 1.2 Tunable constants (single config file — you will tune these live during testing)

```
SPAWN_DISTANCE_M       = 120    // how far away the Rungent starts
ENGAGEMENT_RADIUS_M    = 75     // Rungent becomes visible in AR
CATCH_RADIUS_M         = 20     // collide is possible
SHOOT_RADIUS_M         = 45     // reticle can acquire
LOCK_HOLD_MS           = 1500   // reticle must stay on target
COLLIDE_HOLD_MS        = 2000   // must hold proximity, kills drive-by
PING_DELAY_S           = 120    // demo-scale delay (real legs: 600–1200)

// --- Visibility triangle (see §6.2) ---
AWARENESS_RADIUS_M     = 90     // Rungent notices a hunter avatar
COMMIT_AWARENESS_M     = 35     // reduced awareness while committed to a steal
SCOPE_SHOOT_RADIUS_M   = 80     // with scope item equipped
CONCEAL_SIGNATURE_M    = 40     // with concealment item equipped

SPEED_WALK_MS          = 1.4
SPEED_RUN_MS           = 3.3
SPEED_BIKE_MS          = 6.0
MAX_PLAUSIBLE_SPEED_MS = 12.0   // above this = flagged
```

### 1.3 Zero-config spawn (the thing that makes the demo shareable)

This is the single most important piece of the whole demo. Anyone, anywhere, taps once and is playing in under 10 seconds.

1. Take the user's GPS.
2. Query a routing service for walkable road geometry within ~400m.
3. Pick a spawn node ≈ `SPAWN_DISTANCE_M` away with a valid path that passes within ~30m of the user.
4. Set destination ~300m past the user along that path.
5. Start the movement tick.

If routing fails (rural, no roads, offline), fall back to a straight-line path with a "limited environment" notice — never fail to spawn. A demo that won't start in a VC's office kills the pitch.

### 1.4 Movement tick (server, 1 Hz)

Advance the Rungent along its polyline at the current mode's speed. Write `true_lat/lng`. Emit a `rungent_ping` that the client will only be shown after `PING_DELAY_S`. Clamp all movement to the routed path — never let it drift into buildings, water, or motorways.

### 1.5 Anti-cheat baseline (all scenarios)

- Continuous `hunter_track` writes at ≥0.5 Hz while a session is live.
- Reject any engagement where the track has a gap >20s or an implied speed >`MAX_PLAUSIBLE_SPEED_MS`.
- Reject if reported GPS accuracy is worse than 30m.
- Device attestation (Play Integrity / App Attest) checked at session start; mock-location providers fail the session with a clear message rather than a silent reject.

---

## 2. SCENARIO 1 — "FIRST CONTACT"

### Purpose

The 90-second hook. Proves the core illusion: *there is a thing on my actual street*. This is the video thumbnail and the first 15 seconds of every pitch.

### Proves

GPS anchoring · human-speed pathing on real roads · delayed-ping tension · AR occlusion¹ · zero-config spawn

> ¹ *"AR occlusion" here is the visual goal, not a claim this scenario builds the mechanism. The actual occlusion pipeline (reusing the Scenario 6 tile mesh as an invisible depth occluder) is built in §7.2a and lands with Scenario 6 tier 1. Until then, Scenario 1's ground-level AR draws the Rungent on top of the camera feed with no real depth testing — correct GPS anchoring and scale, not literal occlusion.*

### Setup

One tap. No configuration. Spawn per §1.3.

### Beat sheet

| T | What the player sees | What the server does |
|---|---|---|
| 0:00 | "Something is moving nearby." Map shows one stale breadcrumb + distance counter. | Spawn, begin tick. |
| 0:10–0:45 | Player walks toward the breadcrumb. Counter closes. Nothing visible yet. | Tick, emit delayed pings. |
| 0:45 | Distance <75m → audio cue (low heartbeat), haptic, "RAISE CAMERA" prompt. | Cross `ENGAGEMENT_RADIUS_M`. |
| 0:50 | Camera up. The Rungent is there — jogging on the real pavement, correctly occluded by real objects. | Stream live position to client only inside engagement radius. |
| 1:00 | It passes within ~15m. Head turns toward player. Keeps going. | Trigger a single glance animation on closest approach. |
| 1:20 | Distance opens. Breadcrumb goes stale. "Contact lost." | End session, offer Scenario 2. |

### Fail states

None. This scenario cannot be lost — it is an on-ramp, not a challenge.

### Capture notes

Film over-the-shoulder: real street in frame + phone screen in frame. The single most valuable frame you will shoot is the Rungent passing a real, recognisable object (bus stop, parked car, doorway). Shoot at golden hour; the neon/glow brand reads best against dusk.

### Claude Code prompt

**CONTEXT**

We have an AR mobile app (CubePay/AgentSphere stack: agent-with-wallet, GPS-anchored deployed objects, Supabase + Realtime for position sync). We already render a "Rungent" humanoid AR figure and can move it between a manually-set start and end point while the user watches through the phone camera.

**TASK**

Build "Scenario 1: First Contact" — a zero-config, 90-second AR encounter that works from any GPS location on earth with a single tap.

**REQUIREMENTS**

1. One-tap spawn:
   - Take user GPS. Query routing for walkable geometry within 400m.
   - Choose a spawn node ~120m away whose path to a destination ~300m beyond the user passes within 30m of the user's position.
   - If routing fails, fall back to a straight-line path and surface a "limited environment" notice. Never fail to spawn.
2. Server-authoritative movement:
   - 1 Hz tick advancing the Rungent along the routed polyline at 1.4 m/s (walk).
   - Store `true_lat/true_lng` server-side ONLY.
   - Emit `rungent_ping` rows; the client may only read pings older than 120 seconds.
3. Client reveal logic:
   - Beyond 75m: client sees only the delayed breadcrumb + a live distance counter.
   - Inside 75m: server streams live position; render the figure in AR with correct anchoring (see §7.2a once Scenario 6 tier 1 exists — retrofit real occlusion then; until it does, ground anchoring + scale is the bar for this scenario).
   - On closest approach, play a one-shot "glance at player" animation.
4. Session lifecycle: auto-expire after 10 minutes or when distance exceeds 200m post-encounter. Show "Contact lost" and offer to launch Scenario 2.
5. Feedback: haptic + low heartbeat audio when crossing 75m; "RAISE CAMERA" prompt.

**CONSTRAINTS**

- Client never receives true position outside the 75m radius.
- All movement clamped to routed path — never into buildings, water, or motorways.
- Log a `hunter_track` row at >=0.5 Hz for later anti-cheat reuse.

**ACCEPTANCE**

- Cold start to visible Rungent in under 10 seconds on a mid-range Android device.
- Works standing still (Rungent routes to the player) and while walking.
- Rungent is correctly GPS-anchored and scaled at 15-30m range. (Literal non-clipping through real geometry is Scenario 6's occlusion reuse, §7.2a — not required here.)

---

## 3. SCENARIO 2 — "TAKEDOWN"

### Purpose

The money shot. 2 minutes. This is the clip you send to investors and the one that plays behind slide 1.

### Proves

Aim reticle · hold-to-lock (anti drive-by) · collide-as-catch · server-validated outcome · wallet payout

### Setup

Rungent spawns 200m out and deliberately routes through the player's position. One loaded weapon, one magazine, `LOCK_HOLD_MS` to acquire.

### Beat sheet

| T | Player | Server |
|---|---|---|
| 0:00 | "Target inbound. One shot. Make it count." | Spawn on intercept path. |
| 0:20 | Rungent appears at ~60m, running (3.3 m/s). | Mode = run. |
| 0:35 | Reticle acquires. Reticle drifts — player must hold it on target for 1.5s. | Track lock duration; reset on break. |
| 0:45 | At 40m the Rungent breaks line — cuts behind a real building, disappears. | Route detour; suspend live stream while occluded.² |
| 0:55 | Reappears at 25m, closer, faster. | Resume. |
| 1:00 | The choice: shoot a moving target now, or drop the weapon and physically intercept (collide). | Both paths open. |
| 1:10 | Resolution. | Validate; write `engagement`. |
| 1:15 | HIT → ragdoll, slow-mo, and a bounty payout notification lands on screen. MISS → it's past you, "Target escaped." | Payout tx from Rungent wallet, or forfeit. |

> ² *Same footnote as Scenario 1: "cuts behind a real building, disappears" is the beat's intent. It becomes literal (depth-occluded) once Scenario 6's tile mesh is wired in per §7.2a; until then this beat is carried by the route detour + suspended live stream, not by real occlusion.*

### Validation rules

- **Shoot:** distance ≤45m AND continuous lock ≥1500ms AND bearing within reticle cone AND lock target ID == this Rungent. Reticle must be incapable of acquiring anything other than the Rungent object.
- **Collide:** distance ≤20m held continuously for ≥2000ms AND hunter track continuous for the prior 20s.
- Either resolves the session. No second attempt.

### Capture notes

The frame that matters is **the payout number landing on screen milliseconds after the hit.** That single frame is your entire business model — real-world action → on-chain settlement — in one image. Shoot it twice: once as gameplay, once as a tight screen-only close-up for the deck.

### Claude Code prompt

**CONTEXT**

Building on Scenario 1 (zero-config spawn, server-authoritative movement, delayed pings, 75m AR reveal). Same stack.

**TASK**

Build "Scenario 2: Takedown" — a 2-minute single-engagement scenario ending in either a validated kill/catch with an on-chain payout, or an escape.

**REQUIREMENTS**

1. Intercept spawn: Rungent spawns ~200m out on a route that passes through the player's position. Mode = run (3.3 m/s).
2. Weapon + reticle:
   - One magazine, one shot.
   - Reticle can ONLY acquire the Rungent object. It must be structurally impossible to lock onto a real person or any other real-world entity.
   - Reticle drifts; requires 1500ms continuous lock to fire. Lock resets if broken.
3. Mid-engagement break: at ~40m the Rungent detours behind real geometry, live streaming suspends while occluded, and it reappears at ~25m on a different bearing.
4. Two resolution paths, both server-validated:
   - SHOOT: distance <=45m AND lock >=1500ms AND target ID matches AND bearing in cone.
   - COLLIDE: distance <=20m held continuously >=2000ms.
   - Both require continuous `hunter_track` for the preceding 20s with no gap >20s and no implied speed >12 m/s. Reject otherwise with a clear on-screen reason.
5. Outcome:
   - SUCCESS: ragdoll + slow-motion, then trigger a real payout transaction from the Rungent's wallet to the player's wallet. Render the payout notification as a prominent on-screen event (this is the hero frame for marketing).
   - FAILURE: "Target escaped", session ends, offer retry.
6. Write an `engagement` row for every attempt including rejected ones, with reason.

**ACCEPTANCE**

- A spoofed/teleported client cannot produce a successful engagement.
- Payout notification appears within 2s of a validated hit.
- Full scenario playable in under 2 minutes from cold start.

---

## 4. SCENARIO 3 — "BURN"

### Purpose

3 minutes. Proves the Rungent is an *agent*, not a waypoint follower. This is the scenario that convinces a technical investor there's a real system underneath.

### Proves

Mutual visibility · reactive AI · decoy item · transport-mode tell · information asymmetry

### Setup

Player's hunter avatar is live and visible to the Rungent. Rungent spawns 150m out, initially unaware.

### Beat sheet

| T | Player | Server / AI |
|---|---|---|
| 0:00 | Normal approach, breadcrumbs trending one way. | Rungent walking, unaware. |
| 0:40 | Player closes to 90m. **The Rungent's head turns — it has seen you.** | Awareness check: hunter avatar inside its visual cone + range. |
| 0:45 | Map now shows two conflicting pings. | Rungent drops a decoy emitting a false breadcrumb heading north; it actually goes east. |
| 1:00 | Player must read the tell: the map shows live transport mode per ping. Decoy shows "walking"; the real one shows "running". | Mode metadata attached to each ping. |
| 1:30 | If player chases the decoy → distance balloons, lost. If they read it right → still on it. | — |
| 2:00 | Rungent goes to ground: enters `hide` state behind cover for 60s. No pings at all. | State = hide; suppress emissions. |
| 2:30 | Player must guess which side it exits. | Random exit bearing, weighted away from player. |
| 3:00 | Re-emerge, sprint for destination. Player gets one interception window. | Resolve as Scenario 2. |

### The AI decision layer

Keep this genuinely model-driven, not scripted — it's the differentiator you're selling. Inputs: distance to destination, hunter positions/headings, own energy, available items, time remaining, personality prompt ("cunning, but bounded by what a human could do"). Output: an intent (`feint`, `switch_mode`, `deploy_decoy`, `hide`, `push`). A deterministic layer then executes that intent on real road geometry. Log every decision + its inputs — that log is both your training data and a genuinely compelling investor artifact.

### Capture notes

**The head turn is the shot.** The split second an AI on a real street notices you is the most uncanny, most shareable moment in the entire product. Shoot it in close-up, slow it down, use it as the loop for social. Nobody else has this frame.

### Claude Code prompt

**CONTEXT**

Building on Scenarios 1-2. Same stack. Hunter avatars are locked to the device and are visible AR objects.

**TASK**

Build "Scenario 3: Burn" — a 3-minute scenario proving the Rungent is a reactive agent, not a scripted path follower.

**REQUIREMENTS**

1. Mutual visibility: the player's hunter avatar is a first-class world object. The Rungent's AI receives nearby hunter positions and headings as input.
2. Awareness event: when a hunter avatar enters the Rungent's visual cone within 90m, trigger a "notice" event -> head-turn animation + audio sting on the player's device. This must be a discrete, filmable moment.
3. Two-layer brain:
   - STRATEGY LAYER (LLM): given {own position, distance/time to destination, nearby hunter positions + headings, energy, available items, personality prompt}, output a structured intent: one of `feint` | `switch_mode` | `deploy_decoy` | `hide` | `push`. Return strict JSON, no prose.
   - MOVEMENT LAYER (deterministic): execute that intent on real routed geometry at mode-capped human speeds. The LLM never emits coordinates.
4. Decoy mechanic: `deploy_decoy` spawns a ping emitter that broadcasts false breadcrumbs on a divergent bearing. Client shows both. Each ping carries live transport-mode metadata (walk/run/bike) — this is the tell that distinguishes real from decoy.
5. Hide state: 60s with zero ping emissions, then re-emerge on a bearing weighted away from the nearest hunter.
6. Decision logging: persist every strategy-layer call with full inputs, the returned intent, and the outcome. This is training data and a demo artifact — make it queryable and exportable.

**CONSTRAINTS**

- The LLM must never be able to place the Rungent off-road, above human speed, or outside the play area. Validate every intent against the movement layer's constraints before execution and fall back to `push` on invalid output.
- Strategy calls must be async and non-blocking; movement continues at 1 Hz regardless of model latency.

**ACCEPTANCE**

- Two runs from the same start position produce visibly different Rungent behaviour.
- The head-turn event fires reliably and is filmable.
- Chasing the decoy is a genuine, losable mistake; the mode tell makes it solvable.

---

## 5. SCENARIO 4 — "THE SETUP"

### Purpose

2 minutes. The player never chases anything — they profit from geography. This is the slide that makes crypto investors sit up, because it's CubePay/AgentSphere doing exactly what it was built for.

### Proves

Agent deployment · autonomous agent-side purchase decision · on-chain settlement · platform rake

### Setup

Before the leg starts, the player places one AR item on their real street:

- **Bike** (helps the Rungent — player charges rent), or
- **Jammer / caltrop** (hinders it — player earns from the hunter side)

### Beat sheet

| T | Player | Server / AI |
|---|---|---|
| 0:00 | Place item, set price. | Deploy `ar_item` with wallet. |
| 0:20 | Rungent routes toward the street. Live map. | Tick. |
| 0:50 | Rungent reaches the item. On-screen: its reasoning. e.g. *"bike saves 40s — renting."* | Strategy layer evaluates: time saved vs. price vs. wallet balance vs. threat proximity. |
| 1:00 | Payment lands in the player's wallet. Platform rake visible. | Rungent wallet → player wallet, minus rake. |
| 1:10 | Rungent switches mode to bike, speed jumps to 6 m/s, and it's gone. | Mode = bike. |
| — | *Jammer branch:* Rungent hits the jammer, speed drops, a nearby hunter closes, player earns from the hunter-side pot. | — |

### Capture notes

The frame: the AI's decision text next to the payment confirmation. Show the reasoning *and* the money in one screenshot. If a crypto investor only sees one image from this project, this is a strong candidate for it — an autonomous agent independently deciding to spend its own money in the physical world.

### Claude Code prompt

**CONTEXT**

Building on Scenarios 1-3. CubePay/AgentSphere gives us agent wallets, GPS-anchored deployed objects, and multi-chain payments.

**TASK**

Build "Scenario 4: The Setup" — the item economy loop, where the player earns without ever chasing the Rungent.

**REQUIREMENTS**

1. Item deployment: player places ONE `ar_item` at a chosen GPS point on their street and sets a price. Types for this demo: `bike` (speed 6.0 m/s, helps) and `jammer` (applies a speed penalty + reveals position, hinders).
2. Agent purchase decision: when the Rungent's route brings it within 15m of a `bike`, the strategy layer evaluates {price, own wallet balance, seconds saved by switching mode, distance remaining, nearest hunter distance} and returns a structured BUY / SKIP decision with a one-line human-readable rationale.
3. Settlement: on BUY, execute a real payment from the Rungent's wallet to the item owner's wallet, minus a configurable platform rake. Surface the transaction to the player as a prominent in-app event.
4. Display: render the agent's rationale text ("bike saves 40s - renting") adjacent to the payment confirmation. This pairing is the primary marketing artifact of this scenario - make it visually clean and screenshot-friendly.
5. Jammer branch: on contact, apply a speed penalty for N seconds and force a ping emission (revealing position). Credit the item owner from the hunter-side pot on a subsequent successful engagement.
6. Mode switch: on BUY, the Rungent visually switches to the bike model and its speed cap updates immediately.

**ACCEPTANCE**

- The BUY/SKIP decision genuinely varies with price: an overpriced bike gets skipped.
- Payment settles and is visible to the player within 3s.
- Rationale text and payment confirmation are legible in a single phone screenshot.

---

## 6. SCENARIO 5 — "THE STASH"

### Purpose

3 minutes. Role reversal: the AI hunts *you*. This is the one people will talk about and the one that generates organic sharing.

### Proves

Reverse-role gameplay · defense mechanic · contested object state · recovery loop

### 6.1 Three modes — the item doesn't need a fixed location

The original worry was "Rungent comes to your home." The fix isn't to remove the intrusion feeling — it's to **decouple the item from any address**. Three modes, all using the same contest code:

| Mode | Where the item lives | What it feels like |
|---|---|---|
| **5A — CARRIED** | Bound to the player's device. It goes where they go. | *"It's coming for what I'm holding."* |
| **5B — PLACED** | Player sets it at any point they can physically stand at and defend. | *"I'm guarding something."* |
| **5C — DECOY** | Player sets it as bait and withdraws to an overwatch position. | *"I'm setting a trap."* |

**Why CARRIED solves the privacy problem outright:** there is no stored address. The item's position *is* the live session position the game already has. Nothing new is retained, and nothing points at a residence.

**The one rule that keeps it safe:** the contest can only trigger inside a **designated play area during an active window**. Step outside either and the item goes **dormant** — greyed out, no approach possible, no pings. The system never needs to know what a home is, because homes aren't in the play area. The player controls exactly when they are huntable.

**Never emitted publicly, in any mode:** the item's location, its bearing, or any ping that a third party could use to infer where a player is standing. Only the Rungent (server-side) knows. This is what stops the game from broadcasting a real person's live position.

### 6.2 The visibility triangle (this is the good mechanic)

This is what makes 5C work and what creates natural demand for gear:

- The Rungent **notices** hunter avatars within `AWARENESS_RADIUS_M` (90m).
- You can only **shoot** within `SHOOT_RADIUS_M` (45m).

So by default, **to shoot it you must be inside its awareness** — it will see you coming and react. That's the base tension.

Two ways out, and both are items:

- **Scope** → extends shoot range to 80m. Still inside awareness, but you get the first move.
- **Concealment** → shrinks your signature to 40m. Now you can sit at 45m and fire unseen.

And the third way, which is the whole point of the decoy: **while the Rungent is committed to lifting the item, its awareness drops to `COMMIT_AWARENESS_M` (35m).** Bait it into commitment, and the safe firing band opens up for 8 seconds. That's the trap.

This is also why 5C is commercially useful: scope and concealment are exactly the **Enabler sponsored inventory** from the sponsored-item spec. The scenario creates demand for the ad product.

### 6.3 Mission-type rotation

The verb doesn't have to be *steal*. Rotate it per Leg to keep the format and the sponsor inventory fresh:

| Verb | Rungent's job | Player's job |
|---|---|---|
| **STEAL** | Take the item | Defend / trap |
| **DELIVER** | Carry it to a destination | Intercept |
| **PROTECT** | Keep it from hunters | Take it |
| **TRADE** | Reach a buyer and hand it over | Disrupt the handover |

### Beat sheet — 5A/5B (defend)

| T | Player | Server |
|---|---|---|
| 0:00 | Place stash object at a chosen defensible point. | Deploy contested `ar_item`. |
| 0:30 | **Warning.** ETA <10 min, bearing unknown. Player starts pacing, camera up. | Rungent spawns at a random bearing 250–400m out. |
| 1:00–2:00 | Approach lines. No pings (it's in `hide`-approach mode). Tension. | Suppress pings; route low and fast. |
| 2:10 | It appears — sprinting in from an unpredictable edge. | Enter engagement radius. |
| 2:20 | **8-second contact timer starts.** Visible, loud, on screen. | Contest state begins. |
| 2:20–2:28 | Player shoots or body-blocks. | Validate as Scenario 2 rules. |
| 2:30 | DEFENDED → stash held, bonus paid. STOLEN → item now a moving target; recovery hunt opens. | Resolve, update item state. |

### Beat sheet — 5C (decoy / ambush)

| T | Player | Server |
|---|---|---|
| 0:00 | Place the item as bait at a visible, tempting spot. | Deploy contested `ar_item`, flagged `is_bait`. |
| 0:20 | **Withdraw.** Player moves to an overwatch position — a doorway, across the road, upstairs. UI shows their current signature radius and whether they're inside the Rungent's awareness. | Compute live "am I visible" state and surface it. |
| 0:45 | Warning: something inbound. Player holds still. Moving increases signature. | Rungent spawns 250–400m out, unaware. |
| 1:30 | It arrives. **If the player is inside awareness, it aborts** — circles, waits, or leaves. Blowing the ambush is a real, losable mistake. | Awareness check on approach. |
| 1:45 | It commits. Contact timer starts. **Awareness collapses to 35m.** The firing window opens. | Commit state; reduce awareness. |
| 1:45–1:53 | Player fires from concealment. Reticle still needs the 1.5s hold — patience under pressure. | Validate as Scenario 2 rules. |
| 1:55 | HIT → clean ambush, bonus. MISS/ABORT → it takes the bait and runs; recovery hunt opens. | Resolve. |

**Why this is the best of the five for replay:** it's the only scenario where positioning *before* the engagement decides the outcome. Players will re-run it to find better overwatch spots on their own street.

### Capture notes

For 5A/5B — the shot: player alone on a dark street, camera raised, breathing audible, then the figure **sprinting in from the left edge of frame**. Shoot at night. This is your horror-trailer moment and the most likely clip to travel on its own.

For 5C — the shot: two angles cut together. Wide, from behind the player in a doorway, the item glowing alone in the street. Then the phone screen as the Rungent's head *doesn't* turn, the commit timer starts, and the reticle steadies. The tension is entirely in not being seen.

### Claude Code prompt

**CONTEXT**

Building on Scenarios 1-4. Same stack.

**TASK**

Build "Scenario 5: The Stash" — a reverse-role scenario where the Rungent is the aggressor and the player defends a contested AR object. Three modes share one contest engine: 5A CARRIED, 5B PLACED, 5C DECOY.

**REQUIREMENTS**

1. Item modes:
   - 5A CARRIED: the item is bound to the player's device and moves with them. Store NO separate location for it — its position is the live session position.
   - 5B PLACED: player pins it at a GPS point they are standing at.
   - 5C DECOY: player pins it as bait, then withdraws. Flag the item `is_bait`.

   PRIVACY RULES (non-negotiable, all modes):
   - The item's location is never exposed to any other player, in any form.
   - No public breadcrumb, ping, or map marker is emitted that would let a third party infer where a player is standing.
   - Only the server-side Rungent AI reads the item position. Purge on session end.
2. Play-area gate: the contest can only trigger inside a designated play area during an active window. Outside either, the item enters `dormant` state — greyed out, no approach, no pings, and the Rungent cannot route toward it. The system must never need to identify or store a residence; dormancy handles that implicitly.
3. Warning window: notify the player that something is inbound with an ETA (<10 min) but NO bearing. Start a visible countdown.
4. Approach: Rungent spawns 250-400m out on a random bearing, routes toward the item in a low-visibility mode (no ping emissions), at run speed.
5. VISIBILITY TRIANGLE (core mechanic):
   - The Rungent notices hunter avatars within `AWARENESS_RADIUS_M` (90m).
   - Shooting requires `SHOOT_RADIUS_M` (45m), or `SCOPE_SHOOT_RADIUS_M` (80m) with a scope.
   - A concealment item reduces the player's signature to `CONCEAL_SIGNATURE_M` (40m).
   - While committed to lifting the item, the Rungent's awareness drops to `COMMIT_AWARENESS_M` (35m) — this is the intended firing window.
   - Surface a live "AM I VISIBLE" indicator showing the player's current signature radius versus the Rungent's awareness. Movement temporarily increases signature.
   - In 5C, if the player is inside awareness on approach, the Rungent ABORTS: it circles, waits, or leaves. Blowing the ambush must be a real, losable mistake.
6. Contest mechanic: on reaching the object, the Rungent must maintain contact for 8000ms to lift it. Render a loud, unmissable on-screen 8-second timer. During this window:
   - Player may SHOOT (Scenario 2 validation rules), or
   - Player may BODY-BLOCK: enter within 5m of the object and hold for 3000ms.
   - Either interrupt resets the Rungent and it retreats.
7. Outcomes:
   - DEFENDED: player retains the item, bonus paid from the Rungent's wallet.
   - STOLEN: the item's state becomes `in_transit`; it now moves with the Rungent and appears as a delayed moving marker. A recovery hunt opens using Scenario 2 rules; a successful engagement returns the item. Recovery must ALWAYS be possible — an item can never be permanently lost.
8. Mission-verb config: the contest engine should be verb-agnostic so the same code runs STEAL / DELIVER / PROTECT / TRADE variants by config, not by forking.
9. Escalating audio/haptic as the Rungent closes. This scenario is carried by tension — invest in the audio design.

**ACCEPTANCE**

- The player always has both a warning and a viable counter-action; there is no state in which they can lose the item without a chance to act.
- No item location data is ever readable by another account, in any mode.
- Stepping outside the play area reliably dormants the item and halts any approach.
- In 5C, a player standing in the open reliably causes an abort; a well-concealed player reliably gets a firing window.
- Full loop (place -> warn -> contest -> resolve) completes in under 3 minutes.

---

## 7. SCENARIO 6 — "THROUGH ITS EYES"

### Purpose

The live first-person view from the Rungent. Not a hunter looking at it — it looking at the world.

**The strategic point that makes this the most valuable scenario in the doc:** Scenarios 1–5 all require the person you're pitching to physically walk outside. Most won't, especially in a meeting. Scenario 6 is the only one playable from a chair. A VC on a call can watch the Rungent move through their own street without standing up. That makes it your highest-conversion remote pitch asset, and your entire marketing content engine — you can generate a cinematic Tokyo chase from Teplice without travelling.

### Proves

Spectator/broadcast surface · content generation at zero marginal cost · the agent as a character with a perspective · **real AR occlusion for the ground-level scenarios (§7.2a)**

### 7.1 The technical truth you must design around

Google's Photorealistic 3D Tiles are built from **aerial photogrammetry**. That means they look excellent from above ~50m and **degrade badly at pedestrian eye level** — buildings melt, cars smear into road texture, façades turn to wax. A literal 1.7m-height "eye view" will look broken.

**Do not fight this. Make it the aesthetic.**

The Rungent is an AI. It shouldn't see like a human — it should see like a machine. Render the POV as **machine vision**: point-cloud, wireframe overlay, thermal, or scan-sweep, with a HUD (heading, speed, mode, energy, threat bearings, time-to-destination). This does three things at once:

1. Completely hides the photogrammetry mush — melted geometry reads as *intentional* in a point-cloud render.
2. Makes it unmistakably the Rungent's perspective, not a Google Earth flythrough.
3. Gives you a brand-ownable visual signature for every clip you ever cut.

**Camera placement:** don't use true eye height. Sit the camera slightly above and behind the Rungent's head (~3–5m up, tight FOV). It still reads as "its view," and it's in the height band where the tiles hold up.

### 7.2 Three render paths — pick per use case

| Path | Tech | Real-time? | Use it for |
|---|---|---|---|
| **A — Live POV** | Photorealistic 3D Tiles (OGC 3D Tiles) via CesiumJS or three.js | Yes | The spectator feature + the desk-playable demo |
| **B — Glimpse** | Street View imagery at discrete points | No (static points) | High-fidelity "it's standing right here" moments; ground-truth stills |
| **C — Cinematic** | Google Earth Studio, pre-rendered | No (offline render) | Trailer and pitch video — highest quality, zero runtime cost |

Build A for the demo. Use C for the trailer. B is a garnish.

### 7.2a AR occlusion for the ground-level scenarios *(new — the answer to Scenario 1's open gap)*

Scenarios 1, 2, and 5 all describe the Rungent being "correctly occluded by real objects" or cutting "behind a real building" — until now that was aspirational: the ground-level AR views (`getUserMedia` camera feed + GPS-placed 3D figure) have no depth information at all, so the Rungent has always rendered on top of everything, occlusion or not. Building this here, once, and reusing it everywhere:

**The mechanism.** Path A already loads the Photorealistic 3D Tiles mesh for the area around the Rungent to build its own POV. That same mesh — buildings, terrain — can be rendered into the *hunter's* AR scene too, as an **invisible depth-only occluder**: a material that writes to the depth buffer but never to color. Once it's in the scene, ordinary depth testing does the rest — ARScene's normal render pass hides the Rungent behind any building mass that sits between the hunter's camera and the Rungent's true position, with no extra per-frame logic beyond loading and positioning the mesh.

**Why this doesn't require WebXR (and why that matters).** The obvious alternative — the WebXR Depth API for true per-pixel depth against anything in frame (people, cars, your own hand) — is Android/ARCore-only, and this app deliberately avoids WebXR specifically because iOS Safari doesn't support it and the demo must run on iPhones (see `CameraFeed`'s own design note). The tile-mesh occluder is plain camera-feed-plus-Three.js, so it stays inside the existing, already-iPhone-compatible pipeline.

**The honest scope limit.** This occludes against **building and terrain mass only** — the mesh has no idea about a parked car, a lamppost, or a person walking past. "Cuts behind a real building" becomes literally true; "vanishes behind a stranger on the sidewalk" still doesn't. State this limit plainly in any pitch — it's a real, meaningful upgrade over today (nothing), not a claim of full scene understanding.

**Coverage-gated, same as the rest of §7.2/§7.3.** The occluder mesh only exists where Tier 1 (Photorealistic 3D Tiles) coverage exists — i.e. the same major-city coverage limits as the rest of Path A, including the Enterprise SKU cost line and EEA content restrictions flagged in the commercial checks below. Outside that coverage (or before Scenario 6 tier 1 ships at all), Scenarios 1/2/5 fall back to exactly today's behavior: no occlusion, GPS anchoring only. Never block a scenario on occlusion being available.

**Build order consequence.** This is explicitly *not* part of "ship tier 3 first" (§7.3) — tier 3's abstract wireframe has no real building geometry to occlude with, only a routed road graph and footprints. The occluder needs actual mesh, so it arrives with tier 1, i.e. build step 8 in §8's table, after tiers 1 & 2 are worth their cost. Scenarios 1/2/5 do not wait for it; they retrofit it once it exists.

> ⚠ **Commercial checks before you build on Path A:**
>
> - Photorealistic 3D Tiles is an **Enterprise SKU: 1,000 free events/month**, then paid. A live spectator feature at scale is a real, recurring cost line — model it before you promise sponsors a live POV feed. The occluder reuse above adds load to this same line (every hunter-side AR session in covered areas now also pulls tile data, not just spectator sessions) — factor that in when modeling cost, not just the POV feature alone.
> - **EEA terms (from 8 July 2025) apply to EEA billing addresses and restrict some Map Tiles content.** You are billing from Czechia. Confirm exactly what is withheld in your region before this becomes load-bearing.
> - Earth Studio has its own attribution and commercial-use conditions. Check them before any sponsored trailer ships.
> - Attribution requirements apply to all paths and must render on-screen.

### 7.3 Coverage fallback ladder (non-negotiable)

Coverage is limited to major cities — aerial photogrammetry is expensive, so most of the world isn't covered. Your demo must never break when someone drops a pin in a small town. Degrade in this order:

1. **3D Tiles available** → full machine-vision POV.
2. **No 3D tiles, Street View available** → stylised still-frame POV that cuts between panorama points as it moves. Reads as a surveillance feed. Still strong.
3. **Neither** → **abstract scan mode**: render only the routed road graph, building footprints and live threat bearings as glowing wireframe on black. Honestly, this sometimes looks *better* than the real thing — it's pure signal, no photogrammetry artefacts.

Ship mode 3 first. It has no API cost, no coverage limit, works offline, and is the most on-brand. Then layer 1 and 2 on top where available.

### 7.4 Beat sheet

| T | Viewer | Server |
|---|---|---|
| 0:00 | Taps "SEE THROUGH ITS EYES." No walking required. | Attach POV camera to live `true_lat/lng` + heading. |
| 0:05 | Machine-vision view boots — scan sweep resolves the street. HUD comes up: speed, mode, energy, destination distance. | Stream true position at 1 Hz, interpolated client-side to smooth. |
| 0:20 | It's moving. Real street geometry slides past. Viewer recognises their own neighbourhood rendered as machine data. | — |
| 0:40 | Threat bearings appear — hunter avatars as contacts on the HUD, with distance. One is closing. | Feed nearby hunter positions. |
| 1:00 | It reacts: mode switches to run, heading changes, HUD flashes. Viewer sees the decision from the inside. | Strategy-layer intent surfaced as HUD text. |
| 1:20 | Optional: toggle to spectator map, or back to hunter AR. | — |

### 7.5 The feature that sells it

Surface the strategy layer's reasoning in the HUD. When the LLM decides to feint, hide or buy a bike, print that intent on screen as it happens: *"HUNTER CLOSING 140M — BREAKING EAST."* Watching an AI narrate its own evasion in real time, over your actual street, is the single most compelling thing this product can show. It costs almost nothing extra — you're already logging those decisions in Scenario 3.

### 7.6 Capture notes

- The hero clip: split-screen. Left, the hunter's phone AR on a real street. Right, the same moment from the Rungent's machine-vision POV. Same instant, two realities. Nobody else has that shot.
- Use Path C (Earth Studio) for the trailer — pre-rendered means you can pick any city on earth, render overnight, and never pay runtime costs.
- The desk demo is a separate cut: 30 seconds, no gameplay, just "here's the Rungent moving through your street." Send this to anyone who won't walk outside.
- Once the §7.2a occluder exists, add a second hero clip: hunter-side AR of the Rungent visibly ducking behind a real building, cut against the same moment from its own POV.

### 7.7 Claude Code prompt

**CONTEXT**

Building on Scenarios 1-5. We have server-authoritative Rungent position (`true_lat/lng`), heading, mode, energy, and a strategy layer that emits structured intents.

**TASK**

Build "Scenario 6: Through Its Eyes" — a live first-person/chase view from the Rungent's perspective, playable WITHOUT the user leaving their desk. **Also**: expose the tile mesh this scenario loads as a reusable AR occluder for the hunter-side views built in Scenarios 1, 2, and 5.

**REQUIREMENTS**

1. Camera rig: attach a virtual camera to the Rungent's live server position and heading. Place it 3-5m above and behind the head with a tight FOV. Do NOT use true 1.7m eye height — aerial photogrammetry degrades badly at pedestrian level.
2. MACHINE-VISION RENDER (this is the core aesthetic, not a filter):
   - Render the world as point-cloud / wireframe / scan-sweep with a thermal or monochrome+accent palette. The goal is that melted photogrammetry geometry reads as intentional machine perception.
   - HUD overlay: heading, speed, transport mode, energy, distance to destination, time remaining, and threat bearings for nearby hunter avatars with distances.
3. THREE-TIER COVERAGE FALLBACK — implement in this order, ship tier 3 FIRST:
   - Tier 3 (build first): ABSTRACT SCAN MODE. Render only the routed road graph, building footprints and threat bearings as glowing wireframe on black. No external tile API, no coverage limit, works offline, zero cost.
   - Tier 2: Street View panorama points, stylised, cutting between points as it moves.
   - Tier 1: Photorealistic 3D Tiles (OGC 3D Tiles) via CesiumJS or three.js.
   - Detect coverage at session start and select the highest available tier. NEVER fail to render — a broken POV in a pitch is worse than an abstract one.
4. Position streaming: 1 Hz server updates, interpolated client-side for smooth motion. Never expose true position to a HUNTER client — this view is spectator-only and must be served through a separate, read-only spectator channel.
5. Surface strategy-layer intents as live HUD text as they occur, e.g. "HUNTER CLOSING 140M - BREAKING EAST". Reuse the decision log from Scenario 3.
6. Desk mode: a standalone entry point that takes any lat/lng (typed, or shared by the viewer) and runs a Rungent through that area with POV only, no AR and no walking. Target: viewable in under 10 seconds from a cold link.
7. Cost controls: cache tiles aggressively, cap session length, set a hard daily quota, and make the tier-1 path feature-flagged so it can be disabled instantly if spend spikes. Render required attribution on-screen in all tiers.
8. **AR occluder export (§7.2a):** when tier 1 is active, expose the loaded building/terrain mesh (positioned, not yet materialed) so a hunter-side AR view for the same area can render it as an invisible depth-only occluder. This must be additive — Scenarios 1/2/5 render exactly as they do today when no tier-1 mesh is available for their location, and this scenario's own POV rendering must not regress if nothing ever calls the export.

**CONSTRAINTS**

- Spectator channel is strictly read-only and must never leak true position into any hunter-facing endpoint.
- Tier 1 must be disableable at runtime without a redeploy.
- The occluder export writes depth only, never color, and never changes what a hunter-facing view exposes about the Rungent's position — it only hides geometry that was already going to render, using data the hunter's client did not need to receive (the mesh itself ships from a tile provider, not from `rungent_instance`).

**ACCEPTANCE**

- Works from a desk with no GPS and no camera permission.
- Gracefully renders SOMETHING in a location with zero 3D tile coverage.
- Split-screen capture (hunter AR + Rungent POV of the same moment) is possible.
- In a tier-1-covered area, a hunter-side AR session (Scenario 1 or 2) visibly hides the Rungent behind a real building it's walking behind, and falls back to today's unoccluded rendering the instant coverage or tier drops.

---

## 8. Build order & rationale

| Order | Scenario | Why here |
|---|---|---|
| 1 | Shared foundation (§1) | Everything else is cheap after this. |
| 2 | 1 — First Contact | Smallest slice that proves the illusion. |
| 3 | 2 — Takedown | Reuses ~80% of Scenario 1's code; gives you a complete pitch demo fastest. |
| 4 | 6 — Through Its Eyes (tier 3 only) | Abstract scan mode has no API cost, no coverage limit, and is the only scenario a remote investor can watch without standing up. Cheapest marketing surface you will ever build. |
| 5 | 5 — The Stash | The one that gets shared. High marketing ROI per build hour. |
| 6 | 3 — Burn | Convinces technical investors. Needs the LLM layer, so it costs more. |
| 7 | 4 — The Setup | Convinces crypto investors. Needs wallet plumbing wired end-to-end. |
| 8 | 6 — tiers 1 & 2 (+ §7.2a occluder reuse) | Photoreal tiles and Street View only after the free abstract version proves the format works and you've modelled the cost. This is also when Scenarios 1/2/5 gain real occlusion — retrofit, not a rebuild. |

**Stop-and-record checkpoint:** after Scenario 2 works reliably, record and cut the first video before building anything else. A shippable 2-minute clip beats three half-finished scenarios, and it lets you start conversations while the rest is being built.

**Second checkpoint:** once Scenario 6 tier 3 runs, cut the split-screen clip (hunter AR on one side, Rungent POV of the same moment on the other). That single asset does more pitch work than any three slides.

**Third checkpoint:** once Scenario 6 tiers 1 & 2 and the §7.2a occluder land, re-cut the Scenario 1 or 2 hero clip with real occlusion and put it next to the original — the before/after is itself a good pitch artifact.

---

## 9. Explicitly out of scope for the demo

Both belong on a roadmap slide, not in the build:

- **Hunter-vs-hunter PvP.** It's a second game, and AR "shooting" between real people in public is a materially different risk category from shooting a synthetic object. Keep the reticle structurally incapable of acquiring anything but the Rungent.
- **Rungent phoning real users.** Unsolicited AI voice calls to real phone numbers carry telecom/consent regulation in most jurisdictions. Keep all Rungent interaction in-app (in-app voice, taunts, comms channel) — you get the same "it talks to me" magic with none of the exposure.

Also parked: real named public figures in story content (Epstein/Trump framing). The *structure* you want — hunters with their own conflicting motives, morally grey Fallout-2-style dilemmas, "hate it or love it or just want the money" — is good and worth keeping. Build it on fictional figures. A fictional disgraced financier and the fixers hunting him delivers the same tension with none of the defamation surface, and it won't block a single sponsor, app store review, or grant application.

---

## 10. What to measure while you playtest

You are the first tester — capture these, they become pitch metrics:

- Cold start → first visible Rungent (target: <10s)
- % of Scenario 2 attempts that end in a hit (tune toward 30–50%)
- % of Scenario 3 players who chase the decoy (if >70%, the mode tell is too subtle; if <20%, too obvious)
- Rejected engagements and why (validates the anti-cheat story for investors)
- Scenario 4 BUY rate vs. price (proves the agent is actually reasoning, not always buying)
- Scenario 5C abort rate (how often a badly-positioned player blows the ambush — if near zero, concealment is too forgiving)
- Scenario 6: cold-link → rendered POV time, and tier distribution across the locations you test (tells you how often tier 3 is carrying the product — likely more often than you'd guess)

---

## 11. Known unknowns to resolve before building Scenario 6 tier 1

1. **EEA content restrictions.** Google Maps Platform EEA terms took effect 8 July 2025 and certain Map Tiles content is no longer returned for EEA billing addresses. You bill from Czechia. Find out exactly what's withheld before designing around it.
2. **Cost model at spectator scale.** Photorealistic 3D Tiles is an Enterprise SKU with 1,000 free events/month. Model what a single Leg with a few thousand spectators actually costs before promising a sponsor a live POV feed. Once §7.2a ships, model the *hunter-side* occluder load the same way — it's a second, larger source of tile pulls beyond spectators alone.
3. **Earth Studio commercial terms.** Check attribution and commercial-use conditions before any sponsored trailer ships.
4. **Mobile performance.** Running 3D tile streaming and camera AR simultaneously on a mid-range phone is heavy. Tier 1 may need to be desktop/spectator-only, with mobile always on tier 3. This is now doubly true once §7.2a also asks a hunter's phone to stream tile mesh for occlusion while running camera AR — profile that combined cost specifically before committing to it on mobile.
