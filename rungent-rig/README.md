# Rungent rig — movement reference

Source material from the Claude design tool, received 2026-12-03: a procedural
humanoid rig covering 15 moves (stand, walk, run, squat, kneel, crawl, jump,
vault, box, guard, shoot, kick, upstairs, downstairs, climb), each driven by
per-joint rotation (hand curl, torso, hip L/R, knee L/R, shoulder L/R, elbow
L/R, plus ankle and finger curl computed from those).

**This folder is reference, not application code.** Nothing here is imported
by `apps/web` or `space/` directly.

## What's actually here (verified by reading the files, not assumed)

- **`Running Man.html`** — the real asset. Lines ~168–227 define `clips`, a
  plain object of `phase => pose` functions — one per move, pure math, no
  external dependency. `apply(q)` (~line 228) takes a pose and sets
  `.rotation.x/y/z` on named `THREE.Group`s (`J.hipL`, `J.kneeL`, `J.shL`,
  `J.torso`, …). **This is the entire reusable asset** — it ports to any
  renderer that can rotate named parts per frame, regardless of what those
  parts look like.
- **`three-d-stage.js`** — generic viewer/exporter shell (orbit controls,
  OBJ/GLB export). Not reusable; it's plumbing for the design-tool preview,
  not part of the rig.
- **`running-man.glb`** — a **static pose snapshot**, verified by reading the
  glTF JSON directly: `skins: 0`, `animations: []`, 155 named nodes (`L_hip`,
  `L_knee`, `L_shoulder`, `L_elbow`, …), 109 meshes. Confirms what the design
  tool itself said when asked: *"a rigid, jointed model, not a skinned
  skeleton… you'd rebuild the animations in your engine by rotating the named
  joints."* It downloads in whatever pose was on screen — not a neutral bind
  pose unless `Stand` was selected first. Far more detailed than either
  renderer's current figure (individual fingers, eyes, hair, trouser/shoe
  geometry, 3 outfit presets) — a real visual upgrade as a static mesh, but
  **has no animation of its own.**

## How each real renderer actually ports this (both checked, not assumed)

| | `apps/web/src/ar/Rungent.tsx` (`ProceduralRunner`) | `space/src/RungentScene.tsx` |
|---|---|---|
| Engine | Three.js (react-three-fiber) — **same engine this rig is built in** | ViroReact |
| Can it re-pose a loaded GLB's named nodes per frame? | **Yes.** `useGLTF` returns a real `THREE.Group`; named children are reachable exactly like the rig's own `J` object | **No** — checked directly: `Viro3DObject`'s entire prop surface is whole-object position/rotation/scale, `morphTargets` (blend shapes, unrelated), and load callbacks. No per-node access exists. A loaded model is one atomic unit from JS's side |
| Path forward | Load `running-man.glb`, map its `L_hip`/`L_knee`/… names to the ported `clips`/`apply()` (names differ slightly — `L_hip` vs the JS's `hipL` — needs a small lookup, not a rewrite), drive `p` from elapsed time × speed each `useFrame` | Keep building the figure from separate `ViroBox`/`ViroSphere` primitives (as today), but nest them into real hip→knee and shoulder→elbow pivots instead of single rigid limbs, then drive each pivot's `rotation` prop from the same ported `clips` functions |

Net effect: the pose-function library (`clips` + `apply`) is genuinely
portable to both. The GLB mesh itself is a **web-only** visual upgrade;
mobile stays primitive-based but gains the full move set using the same math.

There's also a separately-rigged, actually-animated model already in the
project: `apps/web/public/models/rungent.glb` (Mixamo, one clip, `mixamo.com`
— different asset, different folder, don't confuse the two).

## Saving more files here

Flat, alongside this README, keeping original filenames so any relative
links keep working. Not wired into any build — safe to leave untouched by
`apps/web`'s Vite config or `space`'s Metro config.
