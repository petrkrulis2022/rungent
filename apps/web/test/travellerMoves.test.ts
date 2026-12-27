/** How his body gets past the things in his way, and whether the camera sees it. The real traveller walks here; only the town is made up. */
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { forward, Memory, OBSTACLES, opening, QUIET, rightOf, Traveller, type MoveId, type Obstacle, type ObstacleKind, type OutfitId, type WireMe } from "@rundown/traveller";
import { frame, house, town } from "../../../services/rungent-ai/test/town";
import { buildHuman, outfitLook, type Human } from "../src/traveller/stage/human";
import { handled, Mover, type BodyState, type Ground } from "../src/traveller/stage/motion";
import { Rig, type RigWorld, type View } from "../src/traveller/stage/rig";

const flat: Ground = () => ({ y: 200, stair: null });
/** An alley between two houses, too narrow to walk round anything in it. */
const alley = town((way) => {
  way({ highway: "footway", name: "The Alley", width: "3" }, [0, 0], [0, -190]);
  way({ highway: "residential", name: "Long Street", sidewalk: "both", width: "7" }, [-90, 0], [0, 0], [90, 0]);
  house(way, -50, -160, -1.8, -10);
  house(way, 1.8, -160, 50, -10);
});
const at = (x: number, z: number) => frame.toLatLng({ x, z });

interface Shot {
  me: BodyState;
  human: Human;
  mover: Mover;
  /** metres past the middle of the thing */
  along: number;
}
interface Order {
  set?: Partial<Obstacle>;
  outfit?: OutfitId;
  /** he meets it from its other side */
  turned?: boolean;
  /** the first try goes wrong */
  fails?: boolean;
  /** metres he has walked before it is put there: it decides which foot he comes on */
  after?: number;
  /** 0..1: how far into a stride he is when the film begins */
  stride?: number;
  /** he stops in front of it and thinks before he does it */
  thinks?: boolean;
  /** how far behind it the film ends, metres */
  until?: number;
}

/** He gets past one thing, sixty pictures a second, and `look` is shown every one of them from two metres before it until he is well behind it. */
function film(kind: ObstacleKind, move: MoveId, { set, outfit = "street", turned, fails, after = 16, stride = 0.5, thinks, until = 2 }: Order, look: (shot: Shot, o: Obstacle) => void) {
  let answer: (() => void) | null = null;
  const tr: Traveller = new Traveller(alley, {
    seed: 2,
    life: QUIET,
    memory: new Memory(),
    brain: "outside",
    patienceS: 60,
    onQuestion: (q) => {
      answer = () => void tr.answer(q.id, { option: q.options.find((x) => x.id === move)?.id ?? q.options[0].id });
      if (!thinks) answer();
    },
  });
  const luck = tr as unknown as { rand: () => number; tryMove: (...a: unknown[]) => void };
  const tryMove = luck.tryMove.bind(tr);
  luck.tryMove = (...a) => {
    const { rand } = luck;
    luck.rand = () => (fails ? 0.999999 : 0.2);
    tryMove(...a);
    luck.rand = rand;
    fails = false;
  };
  tr.placeAt(at(0, -4));
  tr.me.outfit = outfit;
  tr.startMission({ title: "Trip", goal: "Get there", style: "stroll", by: "foot", tasks: [{ verb: "go", place: { name: "there", at: at(0, -150) } }] });
  while (tr.t < 60 && tr.me.z > -4 - after) tr.step(0.05);
  const spec = OBSTACLES[kind];
  const { make } = spec;
  spec.make = (rand) => ({ ...make(rand), ...set });
  const o = tr.dropObstacle(kind, 9)!;
  spec.make = make;
  if (turned) {
    o.heading += Math.PI;
    if (o.gapAt) o.gapAt = -o.gapAt;
  }
  const way = forward(tr.me.heading);
  const body = (): BodyState => ({ x: tr.me.x, y: tr.me.y, z: tr.me.z, h: tr.me.heading, v: tr.me.speed, pose: tr.me.pose, u: tr.me.poseT, gy: tr.me.gazeYaw, gp: tr.me.gazePitch });
  const human = buildHuman(outfitLook(outfit));
  const mover = new Mover(human);
  const dice = vi.spyOn(Math, "random").mockReturnValue(stride);
  mover.place(body(), flat);
  dice.mockRestore();
  const along = () => (tr.me.x - o.x) * way.x + (tr.me.z - o.z) * way.z;
  const poses = new Set<string>();
  let stood = 0;
  for (let i = 0; i < 6000 && along() < o.depth / 2 + until; i++) {
    tr.step(1 / 60);
    stood = tr.me.speed < 0.02 ? stood + 1 : 0;
    if (thinks && answer && stood === 60) answer();
    const me = body();
    mover.update(1 / 60, me, flat, handled(me, [o]));
    if (along() < -o.depth / 2 - 2) continue;
    poses.add(me.pose);
    look({ me, human, mover, along: along() }, o);
  }
  expect([...poses], `${kind}: how he got past it`).toContain(move);
  expect(along(), kind).toBeGreaterThan(o.depth / 2 + until - 0.1);
}

type Box = [left: number, right: number, low: number, high: number, near: number, far: number];
/** What is solid about it, in its own frame: across it, up, and along it. */
function solid(o: Obstacle): Box[] {
  const [w, d] = [o.width / 2, o.depth / 2];
  if (o.kind === "scaffold") return [[-w, w, o.under!, o.under! + 0.05, -d + 0.1, d - 0.1]];
  if (o.kind === "locked_gate") return [[-w, w, 0.07, o.height - 0.05, -0.015, 0.015]];
  if (o.kind === "chain") return [[-w, w, o.height - 0.1, o.height, -0.02, 0.02]];
  if (o.kind !== "roadworks") return [[-w, w, 0, o.height, -d, d]];
  const [from, to] = [o.gapAt! - o.gap! / 2, o.gapAt! + o.gap! / 2];
  // A barrier shorter than that is not put up: the house itself is the other side of the gap.
  return ([[-w, from, 0, o.height, -d, d], [to, w, 0, o.height, -d, d]] as Box[]).filter(([a, b]) => b - a >= 0.4);
}

const p = new THREE.Vector3();
/** How deep the skin of him, his clothes and his bag are inside it, in metres. */
function inside({ human }: Shot, o: Obstacle): number {
  const mesh = human.body;
  const f = forward(o.heading);
  const r = rightOf(o.heading);
  const boxes = solid(o);
  human.root.updateMatrixWorld(true);
  let deepest = 0;
  for (let v = 0; v < mesh.geometry.attributes.position.count; v += 2) {
    mesh.getVertexPosition(v, p).applyMatrix4(mesh.matrixWorld);
    const across = (p.x - o.x) * r.x + (p.z - o.z) * r.z;
    const along = (p.x - o.x) * f.x + (p.z - o.z) * f.z;
    const up = p.y - 200;
    for (const [x0, x1, y0, y1, z0, z1] of boxes) deepest = Math.max(deepest, Math.min(across - x0, x1 - across, up - y0, y1 - up, along - z0, z1 - along));
  }
  return deepest;
}
/** How high the lowest part of him is that crosses the line through the middle of it. It says more than a depth does about something as thin as a chain. */
function crossing({ human }: Shot, o: Obstacle): number {
  const { geometry } = human.body;
  const f = forward(o.heading);
  human.root.updateMatrixWorld(true);
  const n = geometry.attributes.position.count;
  const along = new Float32Array(n);
  const up = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    human.body.getVertexPosition(v, p).applyMatrix4(human.body.matrixWorld);
    along[v] = (p.x - o.x) * f.x + (p.z - o.z) * f.z;
    up[v] = p.y - 200;
  }
  const index = geometry.index!;
  let lowest = Infinity;
  for (let i = 0; i < index.count; i += 3)
    for (let e = 0; e < 3; e++) {
      const [a, b] = [index.getX(i + e), index.getX(i + ((e + 1) % 3))];
      if (along[a] < 0 !== along[b] < 0) lowest = Math.min(lowest, up[a] + ((up[b] - up[a]) * -along[a]) / (along[b] - along[a]));
    }
  return lowest;
}
/** The deepest of all pictures. */
function deepest(kind: ObstacleKind, move: MoveId, order: Order): number {
  let worst = 0;
  let n = 0;
  film(kind, move, order, (shot, o) => {
    if (n++ % 3 === 0) worst = Math.max(worst, inside(shot, o));
  });
  return worst;
}

describe("his body and the thing in his way", () => {
  it("goes over it without going into it, from whichever side he comes", () => {
    for (const [kind, move, height, slack] of [
      ["low_wall", "vault", 0.8, 0.08],
      ["low_wall", "vault", 1.05, 0.08],
      ["low_wall", "climb", 1.3, 0.08],
      ["high_wall", "climb", 1.9, 0.08],
    ] as const)
      for (const turned of [false, true]) expect(deepest(kind, move, { set: { height }, turned }), `${move} ${height}${turned ? ", from behind it" : ""}`).toBeLessThan(slack);
  });

  it("lifts both legs over a chain, on whichever foot he comes to it", () => {
    for (const height of [0.35, 0.5, 0.6])
      for (const order of [{ after: 16 }, { after: 16.25 }, { after: 16.5 }, { after: 16.75 }, { turned: true }, { thinks: true }, { fails: true }] as Order[]) {
        let lowest = Infinity;
        let n = 0;
        let top = 0;
        film("chain", "step_over", { ...order, set: { height } }, (shot, o) => {
          // It hangs down a little between its posts.
          top = o.height - 0.07 * opening(o) + 0.03;
          if (n++ % 2 === 0 && Math.abs(shot.along) < 0.8) lowest = Math.min(lowest, crossing(shot, o));
        });
        // When he trips his shin is right at it.
        expect(lowest - top, `${height} m high, ${JSON.stringify(order)}`).toBeGreaterThan(order.fails ? -0.05 : -0.03);
      }
  });

  it("climbs over a gate and not through it", () => {
    for (const height of [1.7, 2]) {
      let through = 0;
      let n = 0;
      film("locked_gate", "climb", { set: { height } }, (shot, o) => {
        if (n++ % 3 === 0 && Math.abs(shot.along) < 0.9 && crossing(shot, o) < o.height - 0.05) through++;
      });
      expect(through, `${height} m: pictures`).toBeLessThan(2);
    }
  });

  it("keeps under the boards with all of him and his bag", () => {
    for (const [under, outfit] of [[1.4, "street"], [1.2, "street"], [1.05, "street"], [0.95, "street"], [0.95, "tourist"], [1.15, "courier"]] as const)
      expect(deepest("scaffold", "duck", { set: { under }, outfit }), `${under} m, ${outfit}`).toBeLessThan(0.02);
  });

  it("turns sideways and makes itself thin in a narrow gap", () => {
    for (const gap of [0.42, 0.36]) for (const turned of [false, true]) expect(deepest("roadworks", "squeeze", { set: { gap }, turned }), `${gap} m${turned ? ", from behind it" : ""}`).toBeLessThan(0.08);
  });

  it("falls back on the near side when it goes wrong, and ends on its feet", () => {
    for (const [kind, move, set] of [
      ["low_wall", "vault", { height: 0.95 }],
      ["high_wall", "climb", { height: 1.9 }],
      ["scaffold", "duck", { under: 1.2 }],
      ["roadworks", "squeeze", { gap: 0.4 }],
    ] as const) {
      let worst = 0;
      let last: { hips: number; feet: number } | null = null;
      let n = 0;
      film(kind, move, { set, fails: true }, (shot, o) => {
        if (shot.me.pose !== "stumble") return;
        const y = (b: "pelvis" | "footL" | "footR") => shot.human.bones[b].getWorldPosition(p).y - 200;
        last = { hips: y("pelvis"), feet: Math.max(y("footL"), y("footR")) };
        if (n++ % 3 === 0) worst = Math.max(worst, inside(shot, o));
      });
      expect(last, kind).not.toBeNull();
      expect(last!.hips, `${kind}: upright`).toBeGreaterThan(0.85);
      expect(last!.feet, `${kind}: both feet down`).toBeLessThan(0.13);
      expect(worst, kind).toBeLessThan(0.16);
    }
  });

  it("keeps its hips up in every step of the way, on whichever foot he comes or sets off again", () => {
    for (const [kind, move, set, fails] of [
      ["chain", "step_over", { height: 0.6 }, false],
      ["chain", "step_over", { height: 0.4 }, false],
      ["crowd", "push_through", { depth: 4 }, true],
    ] as const)
      for (let stride = 0; stride < 1; stride += 1 / 12) {
        let lowest = Infinity;
        film(kind, move, { set, fails, stride }, ({ me, human }) => {
          if (me.pose !== "stumble") lowest = Math.min(lowest, human.bones.pelvis.getWorldPosition(p).y - 200);
        });
        expect(lowest, `${kind}, ${stride.toFixed(2)} into a stride`).toBeGreaterThan(0.86);
      }
  });

  it("comes down in the water when the jump is too short, and steps out of it", () => {
    for (const depth of [1.3, 1.9])
      for (const stride of [0, 0.3, 0.6, 0.9]) {
        const half = depth / 2;
        const was = { footL: 1, footR: 1 };
        const landings: number[] = [];
        let highest = 0;
        film("puddle", "jump", { set: { depth, width: 9 }, fails: true, stride }, ({ me, human, along: he }, o) => {
          const f = forward(o.heading);
          for (const b of ["footL", "footR"] as const) {
            const { x, y, z } = human.bones[b].getWorldPosition(p);
            const along = (x - o.x) * f.x + (z - o.z) * f.z;
            if (he > -0.3 && y - 200 < 0.125 && was[b] >= 0.125) landings.push(along);
            was[b] = y - 200;
          }
          if (me.pose === "stumble") highest = Math.max(highest, human.bones.pelvis.getWorldPosition(p).y - 200);
        });
        const how = `${depth} m, ${stride} into a stride: ${landings.map((a) => a.toFixed(2)).join(" ")}`;
        expect(landings[0], how).toBeLessThan(half - 0.15);
        expect(landings[0], how).toBeGreaterThan(0);
        expect(landings[2], how).toBeGreaterThan(half);
        expect(highest, "he does not hang in the air").toBeLessThan(1);
      }
  });

  it("moves its hands and feet as fast as a person can, and never from one picture to the next", () => {
    for (const [kind, move, set] of [
      ["low_wall", "vault", { height: 0.95 }],
      ["high_wall", "climb", { height: 1.9 }],
      ["scaffold", "duck", { under: 1.1 }],
      ["roadworks", "squeeze", { gap: 0.4 }],
      ["crowd", "push_through", { depth: 4 }],
      ["chain", "step_over", { height: 0.35 }],
      ["chain", "step_over", { height: 0.6 }],
      ["puddle", "wade", { depth: 1.4, width: 9 }],
      ["puddle", "jump", { depth: 1.2, width: 9 }],
      ["puddle", "jump", { depth: 1.7, width: 9 }],
    ] as const) {
      const was: Record<string, THREE.Vector3> = {};
      const top: Record<string, number> = {};
      film(kind, move, { set }, ({ human }) => {
        for (const b of ["pelvis", "head", "footL", "footR", "handL", "handR"] as const) {
          const now = human.bones[b].getWorldPosition(new THREE.Vector3());
          if (was[b]) top[b] = Math.max(top[b] ?? 0, now.distanceTo(was[b]) * 60);
          was[b] = now;
        }
      });
      // Running at five metres a second, the foot that swings goes more than twice as fast.
      for (const [b, v] of Object.entries(top)) expect(v, `${kind}, ${move}: ${b}, metres a second`).toBeLessThan(b === "pelvis" || b === "head" ? 6 : move === "jump" ? 13 : 11);
    }
  });

  it("runs out of a long jump on alternate feet, and does not sink to the ground", () => {
    for (const depth of [1.4, 2])
      for (const after of [16, 16.4, 16.8]) {
        let lowest = Infinity;
        const landings: string[] = [];
        const was = { footL: 0, footR: 0 };
        film("puddle", "jump", { set: { depth, width: 9 }, after }, ({ human, along }) => {
          const up = (b: "pelvis" | "footL" | "footR") => human.bones[b].getWorldPosition(p).y - 200;
          if (along > -1.5) lowest = Math.min(lowest, up("pelvis"));
          for (const b of ["footL", "footR"] as const) {
            const now = up(b);
            if (along > 0 && now < 0.125 && was[b] >= 0.125) landings.push(b);
            was[b] = now;
          }
        });
        expect(lowest, `${depth} m, ${after}: height of his hips`).toBeGreaterThan(0.75);
        expect(landings.length, `${depth} m, ${after}: steps`).toBeGreaterThan(2);
        landings.forEach((b, i) => i && expect(b, `${depth} m, ${after}: ${landings.join(" ")}`).not.toBe(landings[i - 1]));
      }
  });
});

describe("the camera behind him", () => {
  const open: RigWorld = { ground: () => 200, deck: () => 1, sight: () => 1 };
  /** Where the camera is in every picture: past the middle of the thing, and above the street. */
  const cameras = (kind: ObstacleKind, move: MoveId, set: Partial<Obstacle>, view: View = "behind") => {
    const rig = new Rig();
    const out: Array<{ along: number; up: number; him: number }> = [];
    film(kind, move, { set, until: 6 }, ({ me, mover, along }, o) => {
      rig.update(view, 1 / 60, { ...me, outfit: "street", mode: "foot" } as WireMe, mover, open);
      const f = forward(o.heading);
      const { x, y, z } = rig.cam.position;
      out.push({ along: (x - o.x) * f.x + (z - o.z) * f.z, up: y - 200, him: along });
    });
    return out;
  };

  it("goes under the boards with him", () => {
    const under = 1.25;
    const there = cameras("scaffold", "duck", { under, depth: 1.2 }).filter((c) => Math.abs(c.along) < 0.5);
    expect(there.length).toBeGreaterThan(10);
    for (const c of there) expect(c.up).toBeLessThan(under - 0.05);
  });

  it("rises with him, so that he does not vanish behind the wall he climbs", () => {
    const shots = cameras("high_wall", "climb", { height: 1.9 });
    const start = shots[0].up;
    const top = shots.filter((c) => Math.abs(c.him) < 0.15);
    expect(top.length).toBeGreaterThan(5);
    expect(Math.max(...top.map((c) => c.up))).toBeGreaterThan(2.4);
    // and it does so in one go
    for (let i = 1; i < shots.length; i++) expect(Math.abs(shots[i].up - shots[i - 1].up)).toBeLessThan(0.08);
    expect(start).toBeLessThan(2.2);
  });
});
