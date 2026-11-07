# Meta VR Start Developer Competition 2026 — the plan

Companion to `PROGRESS.md`. That file holds **verified facts**; this one holds **decisions, schedule and scope**. Facts are not repeated here — they're cited.

> ## ⛔ DROPPED 2026-11-07 — not submitted, closes 2026-11-18.
> Formally closed rather than left to die by neglect. The `quest-hands` branch, created 2026-10-11 specifically for this build, carries **zero commits** — not one line of code in 27 days, on a track with a $100k-class prize.
>
> **What actually happened**: the single blocking question since the branch was created — *does IWSDK even run on a Quest 1 browser* — was never answered. Not because it's hard; it's an afternoon's work. It simply never got first call against the mobile build (`space/`) and, later, Ctrl+Space, which legitimately was more urgent and *was* finished to a real decision point. This is not that story: this is a deadline arriving with the plan untouched.
>
> **Why dropping now instead of a last scramble**: 11 days remain, the de-risking step was never run, and nothing in this doc below has been validated against real hardware. A scramble here repeats Ctrl+Space's actual failure mode — losing days to platform uncertainty with no fallback once they're gone — against a far less forgiving deadline (one shot, not a build week).
>
> **What's kept**: `space/src/anchoring.ts` and `space/src/api.ts` generalize to any future hands/XR client without changes — the geo math and backend contract don't know or care what renders them. If a future hands-tracking competition appears with real lead time, start there rather than from zero.
>
> Everything below is the plan as it stood when work stopped. Kept as a record, not a backlog.

> ## Verdict (2026-10-05): **GO.**
> Buildable, on the hardware we have, in the time remaining — with one unverified blocker and a deliberately narrowed design.
>
> **What** — "The Nest": a full-VR authored space, hands-only, with one Rungent in it that notices you and decides what to do about it.
> **Where** — one build for Quest 3/3S and Meta VR Glasses, shipped as a hosted WebXR link.
> **Why it's viable** — Quest 1 has hand tracking, so the hard gate is testable; IWSDK reached **1.0.1 stable**; the WebXR path sidesteps Quest 1's store block; the scaffold already exists and typechecks.
> **What could still stop it** — whether IWSDK runs in Quest 1's Feb-2023 browser. Unknown, binary, and first in the schedule.

**Clock: 6 weeks + 2 days.** Closes **Nov 18, 2026, 12:00pm PST**. *(The original plan was written 2026-09-30 with 7 weeks; week 0 and week 1 did not happen. See §8 — the schedule is now the leading risk, not the technology.)*

---

## 1. What we're building — "The Nest"

### The premise: scale inversion

A city block **in miniature**, about a metre across, floating at desk height in front of a seated player. Wet streets, blocky towers, no texture — silhouette and cold light only. One Rungent, ankle-high against the buildings, moving through it. **You are the thing above the streets.**

On the phone you walk real streets hunting it. Here the perspective flips: same creature, same brain, same fiction, viewed from above as a giant. **That inversion is the adaptation** — a far better answer to "adapted to VR" than a port, and it may support the Adapted-division claim (§5).

This premise is doing four jobs at once, which is why it was chosen over a walkable environment:

| It solves | How |
|---|---|
| **You can't walk** (seated, glasses-comfort) | The world is small and in front of you. Movement was never needed. |
| **Hands must be the whole interface** | Reaching into a diorama is the most natural hands-only interaction there is. No menus, no ray pointers, no learned gestures. |
| **Six weeks of scope** | A dozen untextured blocks with emissive edges — not a six-week art project. |
| **The AI must be *visible*** | At this scale the whole board is in view, so you watch it reason, commit, and get it wrong. In a walkable space you'd only ever see one street and the intelligence would be invisible — fatal for a 3-minute judged video. |

### The beat sheet

| Time | Beat |
|---|---|
| 0:00 | Darkness. The block resolves at desk height. |
| 0:10 | Something moves — a thin cyan figure, walking. It doesn't know you exist. It's going somewhere. |
| 0:20 | You lean in. Your hands enter view and they are **enormous** — one shadows three streets. |
| **0:30** | **The notice beat.** It stops. Turns. Looks **up**. At you. First rationale line surfaces: `SOMETHING ABOVE. NOT MOVING. YET.` |
| 0:35+ | The hunt. Reach → it bolts. Cut off an avenue → it breaks behind a tower, out of sightline. Pin the gap → it reverses: `HAND CLOSING FROM EAST. GOING BACK THROUGH THE GAP.` |
| — | Corner it and it **splits** — a second identical figure peels down a parallel street: `SPLITTING. LET IT CHASE THE OTHER ONE.` It announces the deception and you still have to read which is real. **Tell: the real one runs, the decoy walks** (same tell Rundown already uses). |

**Win** — cup it. Both hands close around it; it works the gap between your fingers looking for the opening; hold ~2s and it's caught.
**Lose** — it reaches the far edge of the block and is gone.

### Hand mechanics — the only interface

| Input | Meaning |
|---|---|
| Open palm approaching | Reads as threat; drives evasion |
| Hand in the scene | **Physically occludes** streets and blocks routes — your hand is level geometry |
| Two hands closing | The catch |
| Gaze held on it | It breaks cover. Look away and it grows bolder. |

Nothing to learn, nothing to pair, no abstraction layer. You reach for it the way you'd reach for an insect on a table — which is the strongest possible reading of *"complete the entire experience without ever pairing a controller."*

**The gaze mechanic is the glasses-native touch**: VR Glasses have **eye tracking**, so it genuinely notices being *looked at*. Degrades cleanly to head direction on Quest 3 and on our Quest 1 test rig. Per `PROGRESS.md` §2, reading as "obviously made for the glasses" is plausibly rewarded.

### Comfort envelope (non-negotiable)

Seated. Forearms at desk height. No overhead reaching, no broad or repeated swings. Comfortable for ten minutes on a 100g device — the exact device this contest is seeding a library for.

### What we compete on

**Behaviour, not polygons.** One extremely well-behaved AI creature in a sparse space beats a detailed environment with a dumb enemy, and it's the only version a solo build ships in six weeks. Do not try to out-art Unity teams.

**Award surface**: Gaming track, plus **Agentic Interaction** ($25k — strongest fit, and the thing competitors are unlikely to have), **First Five Minutes** ($25k — the notice beat lands by 0:30 with no tutorial), and **Reason to Come Back** ($25k — the brain decides differently each run on the same block).

### Build inventory

| Piece | Status |
|---|---|
| The creature | **Exists** — `ProceduralRunner` + hologram shader port near-directly |
| The brain | Port `burnBrain.ts`'s shape; intents already match (push / hide / feint / decoy) |
| Hand tracking | IWSDK ships it |
| Catch | Two-hand proximity + hold timer — `COLLIDE_HOLD_MS` logic already exists |
| Line of sight | Raycasts against ~a dozen boxes. Cheap. |
| Environment | A dozen untextured blocks, emissive edges. Tier-3 scope by design (§4). |

Featherweight on a Snapdragon 835, which matters for the test rig.

### Rejected designs, for the record

- **"Room Hunt"** (mixed reality, Rungent hiding behind your real furniture) — *was* the recommendation until the hardware answer landed. Quest 1 has greyscale passthrough and no Scene API, so it can't be built or seen on the only device we have. Shipping a mixed-reality game never once viewed in colour passthrough is not a defensible bet. **Revisit only if a Quest 3 appears.**
- **"Co-located Hunt"** (two Quests, one room) — aims at the $25k Social & Multiplayer award, but it's the only design that forces the ViroReact fork (`PROGRESS.md` §5), and it needs two headsets and two testers. Not available to us.

---

## 2. Platforms — definitive

| Platform | Role |
|---|---|
| **Quest 3 / 3S** | **The target.** What judges test on. |
| **Meta VR Glasses** (spring 2027) | **Same build, no extra work** — Horizon OS runs the same apps. |
| **Quest 1** | **Test rig only.** Hands ✓. No passthrough, no room mesh, no store distribution. |
| **Mobile — existing `apps/web`** | **Untouched, separate product.** Scores nothing here (`PROGRESS.md` §6). |
| **iPhone via WebXR** | **Not possible** — iOS Safari has no WebXR AR. |

**One build, one platform family.** Not a port matrix.

---

## 3. Schedule

Reslotted from 2026-10-05. Build is **frozen Nov 14**, leaving four days for video and submission — the video is weighted heavily in judging and is historically what gets rushed.

| Week | Dates | Goal |
|---|---|---|
| **1** | **Oct 5 – 12** | **De-risk the platform before investing in it.** Upgrade scaffold `1.0.0-rc.2` → `1.0.1`. **Answer: does IWSDK run in the Quest 1 browser?** Then prove hands-only grab end-to-end on a placeholder cube. Nothing Rundown-specific. Also: submit the Meta Developer Program registration. |
| **2** | Oct 12 – 19 | Port `ProceduralRunner` + hologram shader into `src/scene-assets/rungent.scene-asset.ts` (Three from `@iwsdk/core`). Port per-frame animation — heading ease, limb swing, shader time uniform — into an ECS `System`. **Prototype legibility at ~15cm *first*, before polishing anything** — see §8. |
| **3** | Oct 19 – 26 | Core loop playable: the space exists, the Rungent moves through it, notices the player, reacts. Hands-only catch works. |
| **4** | Oct 26 – Nov 2 | Wire the agentic brain — bounded intents with rationale, same safety shape as `burnBrain.ts` (the model picks an intent, never a position). **Surface the rationale to the player** — that's what makes it legible to a judge in a 3-minute video. |
| **5** | Nov 2 – 9 | Win/lose resolution. Audio. First-five-minutes onboarding with no text walls. |
| **6** | Nov 9 – 14 | Polish, performance, and the **hands-only audit: complete the whole experience start to finish without pairing a controller.** Fix whatever that breaks. **Freeze Nov 14.** |
| — | Nov 14 – 18 | Record and cut the video. Submission form. Submit early. |

---

## 4. Scope ladder — what gets cut, in order

One build week has already been lost. If more slips, **scope shrinks; the schedule does not compress**. Cut from the bottom.

| Tier | Contents | Rule |
|---|---|---|
| **1 — Entry exists** | The diorama; one Rungent; the **notice beat** (it looks up); evasion that uses buildings for cover; **two-hand cup-to-catch**; edge-of-block escape as the lose state | Without all of this there is no valid submission — hands-only is a pass/fail gate |
| **2 — The differentiator** | LLM-driven decisions with the **rationale visible in-world** | **Protect above everything in tier 3.** This is the Agentic Interaction award and the one thing competitors likely won't have |
| **3 — Cut first, from the bottom up** | ↑ decoy split (video gold — cut last) <br> ↑ gaze reaction (cheap: one raycast) <br> audio polish <br> environment detail <br> extra blocks / second Rungent | All desirable, none load-bearing. Cut upward from the bottom of this cell. |

---

## 5. Submission checklist (from the rules — `PROGRESS.md` §1)

- [ ] Playable build — **hosted WebXR link**
- [ ] Demo video **under 3 minutes**, public on YouTube or Vimeo
- [ ] Form: name, tagline, track, division, description, team, launch date
- [ ] Track: **Gaming**
- [ ] Division: check whether Rundown qualifies as **Adapted/Significantly Updated** — pays identically to New, possibly a lower bar
- [ ] Hands-only verified **on-device**, start to finish, not assumed

---

## 6. Only-you items

- [ ] **Submit the Meta Developer Program registration** — "Primary Development Tool" = **WebXR**. Mid-form since Sept 26, still outstanding. Blocks nothing yet; will block submission.
- [ ] **Put the Quest 1 on and load the dev URL** when it's ready — needs ngrok, since WebXR requires HTTPS and a LAN IP won't do (`PROGRESS.md` §4).
- [ ] Record the demo video (headset or simulator).
- [ ] Final Devpost submission.

---

## 7. Where the work happens

In a Claude Code session rooted at **`/home/petrunix/rundown-quest`**, not in `rundown-demo`. The scaffold ships its own IWSDK skills and they only load there (`PROGRESS.md` §4).

---

## 8. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| **Schedule slip — a week is already gone** | **High, and now the leading risk** | The technology is de-risked; the calendar isn't. Week 1 starts now. Use §4's ladder rather than letting everything slide. |
| IWSDK may not run in Quest 1's Feb-2023 browser | High | First task of week 1, before anything else. Fallback: `@meta-quest/metavr` simulator, with Quest 1 for hand-interaction checks only. |
| Building for Quest 3 while testing on Quest 1 | Medium | Stay inside the capability floor both share — no passthrough, no scene mesh, no anchors. That is exactly what "The Nest" buys. Performance headroom runs the safe direction. |
| **Rungent may not read at ~15cm** | Medium–High | The shader and walk cycle were tuned for a human-sized figure at 20–70m; at diorama scale the silhouette may turn to mush. Cheap to find out in week 2, expensive in week 5. Fixes, in order: chunkier proportions → smaller block (bigger relative figure) → stronger rim on the shader. |
| Environment art eats the schedule | Medium | Sparse and stylised by design, not by compromise. It's tier 3 on the cut ladder. |
| Video rushed at the end | Medium | Hard freeze Nov 14; four days reserved. |
| WebXR performance vs native Unity entries | Medium | Don't compete there. Compete on the creature's behaviour. |
| ~~IWSDK is a release candidate~~ | ~~Medium~~ | **Retired 2026-10-05** — 1.0.1 stable shipped. |
| Reversing to ViroReact late | High | Only cheap *before* scene code exists. The design is settled (§1); this is closed unless the design reopens. |
