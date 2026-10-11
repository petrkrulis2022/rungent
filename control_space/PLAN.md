# Ctrl+Space (Expo × ReactVision) — the plan

Companion to `PROGRESS.md`. That file holds **verified facts**; this one holds **decisions, schedule and scope**. Facts are cited, not repeated.

> ## ⛔ DROPPED 2026-10-11 — not submitted.
> Abandoned two days before the deadline to put the remaining time into the Meta competition, which is worth orders of magnitude more ($100k vs software credits) and has five weeks left rather than two days.
>
> **It was not wasted.** The build produced a working Expo + ViroReact mobile AR client (`space/`) that is being kept and developed on its own branch. What it proved:
> - Viro's **web** target builds and runs on iOS Safari — camera, DeviceOrientation heading and the tinyvio SLAM engine all came up on a real iPhone, with no Apple Developer account involved.
> - `services/api` genuinely is platform-agnostic: a brand-new client reached it with **zero server changes**, confirming the simulation/presentation split holds.
> - Real elevation anchoring survives the trip to a new renderer (`true_alt: 220m` on a live session).
>
> What stopped it was not the stack. It was entering a 9-day hackathon on day 4 and then losing most of the remainder to platform debugging — iOS provisioning, Metro's env cache, a missing SLAM engine. The original plan said day 3 was the make-or-break line; that line passed with nothing built.
>
> Everything below is the plan as written, kept as a record.

> ## Verdict (2026-10-06): **GO — hard-capped.**
> **What** — a React Native + Expo + ViroReact **client** against Rundown's existing backend. One Rungent, geospatially anchored, standing at the correct ground elevation on a real street, walking a street-snapped route, hunted in AR.
> **Why it's feasible in days** — the game already exists as a platform-agnostic HTTP API (`PROGRESS.md` §2). **Zero server changes.** We are building a viewer, not a game.
> **Why bother with no cash prize** — near-exact thematic fit, Meta on the judging panel, and a subsidised on-ramp to the only stack that reaches iPhone (`PROGRESS.md` §4).
> **The condition** — it must not cost the Meta track. See §2.

**Clock: 5 days.** Build week closes **Oct 11** (⚠ cutoff unconfirmed — may be Oct 12; `PROGRESS.md` §1). We entered two days late.

---

## 1. What we're building

**One scenario — First Contact.** Spawn, track, reveal in AR. Nothing else.

The demo, in one sentence: *an AI agent walks a real street, correctly snapped to the pavement and standing at true ground elevation, and you walk up on it in AR.*

**What makes this competitive rather than generic**, in priority order for the video:

1. **It's on the ground.** Most geospatial AR demos float content at an arbitrary height. Ours queries real elevation and plants the figure on the actual street surface. This is the differentiator and it should be visually obvious — shoot from an angle where the feet meet the pavement.
2. **It walks streets, not through buildings.** Server-side Google route-snapping, already built.
3. **It's agent-driven.** The decisions come from a server-side LLM brain returning bounded intents with rationale. *"Agent-built apps"* is an accepted project category and **Meta is judging**.
4. **It's a real client on a real stack** — Expo + ViroReact, which is what the hosts actually want to see.

**What we are explicitly not doing**: six scenarios, Quest support, co-location, multiplayer, payments, the hologram shader if it fights us.

---

## 2. Relationship to the Meta track — non-negotiable

Meta (`../meta/PLAN.md`) is the larger prize by orders of magnitude: $100k track versus software credits. Two rules protect it.

1. **Run the Quest 1 IWSDK test before anything here.** It is 1–2 hours and it is the single result that could invalidate the entire Meta plan. If IWSDK won't run on that headset, we need six weeks to react, not four. Do it on day 1, first thing.
2. **Hard stop at submission.** When this is submitted, we are back on `../meta/PLAN.md` week 2 the same day. No bleed, no "just one more feature."

**If this hackathon starts eating Meta time, it loses.** That is the whole trade and it is not reopened mid-week.

---

## 3. Scope ladder — cut from the bottom

| Tier | Contents | Rule |
|---|---|---|
| **1 — There is a submission** | Viro AR scene on a real phone; one Rungent anchored at correct lat/lng **and ground elevation**; 2–4 min video; GitHub link | The video is a pass/fail gate — no video, not considered |
| **2 — It's a game, not a tech demo** | It walks its street-snapped route; distance readout; the reveal/notice beat | This is what separates us from a dot on a map |
| **3 — Cut first, from the bottom up** | ↑ hologram look (if `ViroMaterials` can approximate it) <br> ↑ catch/engage interaction <br> minimal HUD polish <br> audio | Desirable, none load-bearing |

**Contingency if day 3 fails**: fall back to a **static** geospatially anchored Rungent at correct elevation — no movement. Still on-theme, still Viro, still a valid submission. Do not fall back to demoing the existing web client; the hosts want an Expo/Viro build and the tech-stack field would give it away.

---

## 4. Schedule

| Day | Date | Goal |
|---|---|---|
| **1** | **Oct 6** | **Quest 1 IWSDK test first (§2).** Then: Expo + ViroReact scaffold → a blank `ViroARScene` running on a real phone. **Riskiest day** — prebuild, native build, device deploy. Also: confirm the actual submission cutoff. |
| **2** | Oct 7 | Wire to the existing API. `/spawn` with real GPS → poll live position → log it. Data flowing; nothing rendered yet. |
| **3** | Oct 8 | **Render the Rungent at correct geo position + ground elevation.** ← **This is the line. Past it, a submission exists.** Everything after is improvement. |
| **4** | Oct 9 | Reveal/notice beat + minimal HUD. Make it read as a game. **Shoot a backup video take today** — weather insurance for day 5. |
| **5** | Oct 10 | Polish. Shoot the real video outdoors, in daylight, on a street. |
| **6** | Oct 11 | Cut the video, write the submission, push the repo, **submit early in the day**. Then back to Meta. |

---

## 5. Open decisions

- **⚠ Android or iOS?** This decides a day of friction. **Android if there's a choice** — install the APK and go, no provisioning, no Apple account. iOS needs a dev build, and free provisioning means 7-day certificates and more setup than this timeline wants. Decide on day 1.
- **Confirm the submission cutoff** (Oct 11 vs Oct 12) before planning day 6.
- **Repo**: new repo, or a folder in `rundown-demo`? A separate public repo is cleaner for the required GitHub link and avoids exposing the whole monorepo.

---

## 6. Submission checklist

- [ ] **Demo video, 2–4 minutes** — pass/fail, no video means not considered
- [ ] GitHub link (public)
- [ ] Project details + tech stack + platform details
- [ ] Screenshots
- [ ] Submitted before the cutoff — **verify it first**

**Video must show**, in the first minute: the figure standing on real pavement at correct height, walking a real street, with the agent rationale visible or narrated.

---

## 7. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| **Expo prebuild + native Viro setup eats a whole day** | **High** | It's day 1 by design, and day 1 has no other goal. If it isn't working by end of day 1, invoke the §3 contingency early rather than pushing into day 2. |
| Scope creep beyond First Contact | **High** | §3 ladder. One scenario. The documented failure mode on every track so far. |
| Bleeding into Meta time | **High** | §2, hard stop. Non-negotiable. |
| Hologram shader doesn't port | Medium | Expected (`PROGRESS.md` §3). It's tier 3 — accept a plainer material rather than fight Viro's renderer. |
| Outdoor shoot blocked by weather/daylight | Medium | Backup take on day 4; don't leave filming to a single day. |
| iOS provisioning friction | Medium–High | Go Android if possible (§5). |
| Deadline is actually Oct 11, not 12 | Medium | Confirm day 1. Plan for Oct 11 regardless; a spare day is a gift, not a plan. |
| GPS/elevation accuracy disappoints in the field | Low–Medium | Already proven in the web client on real streets — this is a re-render, not new logic. |
