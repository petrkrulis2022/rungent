# Branches

Set up 2026-10-11, when Ctrl+Space was dropped and Meta became the sole competition target. **Meta was itself dropped 2026-11-07** — `quest-hands` carried zero commits across its whole life. Kept, unmerged, as a clean starting point if a hands/XR opportunity comes up again with real lead time; see `meta/PLAN.md` for the full account.

| Branch | Purpose | Status |
|---|---|---|
| `v2-monorepo` | Trunk. Shared backend, docs. | active |
| `mobile` | Phone AR: the Expo + ViroReact client in `space/`. Geospatial, outdoors, GPS. | **the project**, own pace |
| `quest-hands` | Was the Meta competition build. Room-scale, hands-only, no GPS. | dormant — zero commits, not deleted |

## Why a branch split rather than two repos

Both consume the same backend. `services/api` is platform-agnostic HTTP + Supabase RPC — routing, terrain elevation, the LLM decision layer and movement simulation live there and don't care what renders them. A new client is a *viewer*, which is what made the mobile build possible in days.

So the split is at the presentation layer only, and the trunk carries what's genuinely shared.

## What is shared vs. divergent

**Shared (keep on `v2-monorepo`, merge down):**
- `services/api`, `supabase/`, `packages/shared`
- `space/src/api.ts` — the backend client
- `space/src/anchoring.ts` — geo → scene maths (mobile needs it; Quest will not, but it costs nothing)
- Docs: `meta/`, `control_space/`, this file

**Divergent (never merge across):**
- The scene and interaction layer. Mobile is a figure on a real street at real elevation; Quest is a room-scale hands-only experience with no GPS at all. These are different games, by necessity of the hardware — see `meta/PLAN.md` §1.

## Working rule

Backend or shared-client change → commit on `v2-monorepo`, merge into both. Anything touching scenes, input or platform config → commit on its own branch and leave it there.

Until Nov 18, `quest-hands` is the priority. `mobile` is the thing that outlives the competition.

## Open decision

**Which stack `quest-hands` uses is not yet settled** — ViroReact (continuing the stack just learned) or IWSDK (Meta's own, recorded as the decision in `meta/PLAN.md` §2 before the ViroReact work existed). See that section; the deciding factor is hand-tracking depth, because hands-only is the competition's pass/fail gate.
