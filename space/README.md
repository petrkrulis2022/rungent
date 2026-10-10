# Rundown Space

A geospatially anchored AR agent, built with **Expo + ViroReact** for the Ctrl+Space hackathon.

An autonomous agent — the *Rungent* — walks a **real street near you**. Not a waypoint on a map: a figure standing on the actual pavement, at the actual ground elevation, following a route snapped to the real street network. You walk until you find it.

## What makes it different from a pin on a map

Most geospatial AR drops content at an arbitrary height and lets you look at it. This doesn't.

- **It's on the ground.** The server queries real terrain elevation for every point of the agent's route and for your own position, so the figure stands *on* the street rather than floating near it. Altitude is only trusted when both ends genuinely have it — otherwise it falls back to your ground plane rather than burying the figure or launching it skyward.
- **It walks streets, not through buildings.** Routes are snapped to the real walking network server-side, with a graceful straight-line fallback only when routing genuinely fails.
- **It decides for itself.** Movement intent comes from an LLM decision layer that returns *bounded* intents — the model picks what to do, never where to be. Position is always derived from distance travelled along a committed route, which makes teleporting and wall-clipping unrepresentable rather than merely rejected.
- **It is range-gated server-side.** The client cannot ask where the agent is and get an answer unless it has genuinely earned proximity. There is no client-side trust.

## Architecture

The game itself is **not in this directory** — it lives in [`services/api`](../services/api) of this same repo. Routing, elevation anchoring, the decision brain, session lifecycle and movement simulation are an existing server-side system exposed as a plain HTTP + Supabase RPC API, built well before this hackathon.

That makes this app a **viewer**, not a port:

```
 phone (this repo)                    existing backend
 ┌──────────────────────┐             ┌────────────────────────────┐
 │ Expo + ViroReact     │  POST/spawn │  route snapping (real       │
 │                      │ ──────────> │  street network)            │
 │ GPS + compass        │             │  terrain elevation per point│
 │ geo → AR placement   │  RPC poll   │  LLM decision layer         │
 │ ViroARScene render   │ <────────── │  movement simulation        │
 └──────────────────────┘             └────────────────────────────┘
```

Zero server changes were needed to put the experience on a new platform — which is rather the point of a clean separation between simulation and presentation.

## Running it

```bash
npm install
cp .env.example .env     # fill in API + Supabase values
npx eas build --platform android --profile development
```

Install the resulting APK, then `npx expo start --tunnel`.

`EXPO_PUBLIC_*` values are inlined at build time, so changing `.env` needs a rebuild, not just a reload.

## Source map

| File | Role |
|---|---|
| `App.tsx` | Permissions, GPS/compass subscriptions, session lifecycle, HUD |
| `src/api.ts` | Client for the existing backend (plain `fetch`, no SDK) |
| `src/anchoring.ts` | Geo → AR scene placement; compass-aligned world rotation |
| `src/RungentScene.tsx` | The `ViroARScene` and the agent figure |

## Honest notes

- The web build's agent uses a custom GLSL hologram shader. Viro has its own renderer and no raw GLSL surface, so the figure here is rebuilt from Viro primitives with constant (unlit) shading — the closest honest equivalent.
- ARCore tracking drifts over long distances. The experience is designed around closing to short range, which is the game loop anyway.

## Gotcha: always build the web export with `--clear`

`EXPO_PUBLIC_*` values are inlined at build time, and **Metro caches that
inlining**. Editing `.env` does not invalidate the cache, so a plain
`expo export` will silently ship the *previous* value while reporting
success — and because the minifier constant-folds the result, a stale empty
value turns a runtime check into an unconditional error.

Use `npm run build:web` (which passes `--clear`) rather than `expo export`.
