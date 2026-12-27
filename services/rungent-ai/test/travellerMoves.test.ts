import { beforeAll, describe, expect, it } from "vitest";
import { dist2, forward, rightOf } from "../src/traveller/geo";
import { QUIET } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import type { Question } from "../src/traveller/mind";
import { fitsIn, MOVES, OBSTACLES, opening, type MoveId, type Obstacle, type ObstacleKind } from "../src/traveller/moves";
import { Traveller, type OutfitId, type TravellerEvent } from "../src/traveller/traveller";
import type { World } from "../src/traveller/world";
import { frame, house, street, town, type Spot } from "./town";

const DT = 0.05;

let lane: World;
let bridge: World;
beforeAll(() => {
  // Between two rows of houses, 5 m apart, and a longer way round them.
  lane = town((way) => {
    way(street("Narrow Lane", { width: "5", sidewalk: "no" }), [-60, 0], [60, 0]);
    way(street("West Street"), [-160, 0], [-60, 0]);
    way(street("East Street"), [60, 0], [160, 0]);
    way(street("Long Way"), [-60, 0], [-60, 90], [60, 90], [60, 0]);
    house(way, -50, -40, 50, -2.6);
    house(way, -50, 2.6, 50, 60);
  });
  // A road and a pavement on one bridge, each on its own line of the map, two metres of the bridge between them that belong to neither.
  bridge = town(
    (way) => {
      way({ highway: "footway", footway: "sidewalk", width: "2" }, [-90, -8], [-40, -8]);
      way({ highway: "footway", footway: "sidewalk", width: "2", bridge: "yes" }, [-40, -8], [40, -8]);
      way({ highway: "footway", footway: "sidewalk", width: "2" }, [40, -8], [90, -8]);
      way({ highway: "footway" }, [-90, -8], [-90, 0]);
      way({ highway: "footway" }, [90, -8], [90, 0]);
      way({ highway: "residential", name: "Bridge Street", sidewalk: "separate", width: "6" }, [-90, 0], [-40, 0]);
      way({ highway: "residential", name: "Bridge Street", sidewalk: "separate", width: "6", bridge: "yes" }, [-40, 0], [40, 0]);
      way({ highway: "residential", name: "Bridge Street", sidewalk: "separate", width: "6" }, [40, 0], [90, 0]);
      way({ man_made: "bridge" }, [-40, -9.5], [40, -9.5], [40, 9.5], [-40, 9.5], [-40, -9.5]);
    },
    (p) => (Math.abs(p.x) < 38 ? 190 : 200),
  );
});

const spot = ([x, z]: Spot) => frame.toLatLng({ x, z });

interface Order {
  world?: World;
  from?: Spot;
  to?: Spot;
  /** how far east he is when it is put there */
  at?: number;
  outfit?: OutfitId;
  /** what he does about it, whatever he thinks of it */
  move?: MoveId;
  /** how many times it goes wrong */
  fails?: number;
  set?: Partial<Obstacle>;
}

/** He walks along a lane, something is put in his way, and every step he takes from there on is kept. */
function meet(kind: ObstacleKind, order: Order = {}) {
  const asked: Question[] = [];
  let fails = order.fails ?? 0;
  const tr: Traveller = new Traveller(order.world ?? lane, {
    seed: 4,
    life: QUIET,
    memory: new Memory(),
    brain: "outside",
    patienceS: 60,
    onQuestion: (q) => {
      asked.push(q);
      tr.answer(q.id, { option: q.options.find((o) => o.id === order.move)?.id ?? q.options[0].id });
    },
  });
  // Luck decides whether he manages it: here it is taken out of the game.
  const luck = tr as unknown as { rand: () => number; tryMove: (...a: unknown[]) => void };
  const tryMove = luck.tryMove.bind(tr);
  luck.tryMove = (...a) => {
    const { rand } = luck;
    luck.rand = () => (fails > 0 ? 0.999999 : 0.3);
    tryMove(...a);
    luck.rand = rand;
    fails--;
  };
  expect(tr.placeAt(spot(order.from ?? [-45, 0]))).toBe(true);
  if (order.outfit) tr.me.outfit = order.outfit;
  tr.startMission({ title: "Trip", goal: "Get there", style: "stroll", by: "foot", tasks: [{ verb: "go", place: { name: "there", at: spot(order.to ?? [48, 0]) } }] });
  const events: TravellerEvent[] = [];
  const step = () => {
    tr.step(DT);
    events.push(...tr.drainEvents());
  };
  while (tr.t < 90 && !(tr.me.speed > 1 && tr.t > 4 && tr.me.x > (order.at ?? -100))) step();
  const spec = OBSTACLES[kind];
  const { make } = spec;
  spec.make = (rand) => ({ ...make(rand), ...order.set });
  const o = tr.dropObstacle(kind, 10)!;
  spec.make = make;
  expect(o, kind).not.toBeNull();
  const f = forward(o.heading);
  const r = rightOf(o.heading);
  const steps: Array<{ t: number; along: number; across: number; y: number; v: number; pose: string; u: number }> = [];
  const { me } = tr;
  const beyond = () => (me.x - o.x) * f.x + (me.z - o.z) * f.z > o.depth / 2 + 2 && Math.abs((me.x - o.x) * r.x + (me.z - o.z) * r.z) < 5;
  while (tr.t < 500 && tr.mission!.state === "running" && !beyond()) {
    step();
    const [dx, dz] = [me.x - o.x, me.z - o.z];
    steps.push({ t: tr.t, along: dx * f.x + dz * f.z, across: dx * r.x + dz * r.z, y: me.y, v: me.speed, pose: me.pose, u: me.poseT });
  }
  const options = asked.filter((q) => q.kind === "obstacle").map((q) => q.options.map((x) => x.id));
  return { tr, o, steps, events, options, over: steps.filter((s) => Math.abs(s.along) < o.depth / 2 + 0.05 && Math.abs(s.across) < o.width / 2 + 3) };
}

describe("the free part of a thing", () => {
  it("lies between its posts", () => {
    for (const width of [2.4, 3.6, 5, 8]) {
      const half = width / 2;
      expect(opening({ kind: "low_wall", width })).toBe(half);
      expect(opening({ kind: "locked_gate", width }), "between the stone pillars").toBeLessThan(half - 0.4);
      for (const kind of ["chain", "scaffold"] as const) {
        expect(opening({ kind, width }), `${kind} ${width}`).toBeLessThan(half);
        expect(opening({ kind, width }), `${kind} ${width}: wide enough for a man`).toBeGreaterThan(0.6);
      }
    }
  });

  it("leaves no way round it in a lane it is wide enough for", () => {
    for (const kind of ["low_wall", "high_wall", "locked_gate", "scaffold", "roadworks", "crowd"] as const) {
      const { o } = meet(kind, { move: "climb", from: [-45, 0] });
      const [near, far] = [o.z - o.width / 2, o.z + o.width / 2];
      expect(near, `${kind}: up to the houses on this side`).toBeLessThan(-2.2);
      expect(far, `${kind}: and on the other`).toBeGreaterThan(2.2);
    }
  });

  it("is where he goes over or under it, however close to the houses he walks", () => {
    for (const [kind, move, set] of [
      ["low_wall", "vault", { height: 0.9 }],
      ["locked_gate", "climb", { height: 1.8 }],
      ["scaffold", "duck", { under: 1.35 }],
      ["chain", "step_over", { height: 0.5 }],
    ] as const) {
      const { o, over, steps } = meet(kind, { move, set });
      expect(over.length, kind).toBeGreaterThan(1);
      expect(new Set(over.map((s) => s.pose)), kind).toEqual(new Set([move]));
      // Without lining up he would go a good step further out than that.
      expect(Math.abs(steps[0].across), `${kind}: his own line`).toBeGreaterThan(1.4);
      const room = kind === "chain" ? 0.25 : 0.4;
      for (const s of over) expect(Math.abs(s.across), kind).toBeLessThan(opening(o) - room + 0.01);
    }
  });
});

describe("a box on his back", () => {
  it("does not go under low boards or through a narrow gap", () => {
    expect(fitsIn("courier", "duck", { under: 1.3 })).toBe(true);
    expect(fitsIn("courier", "duck", { under: 1.05 })).toBe(false);
    expect(fitsIn("courier", "squeeze", { gap: 0.4 })).toBe(false);
    expect(fitsIn("courier", "vault", {})).toBe(true);
    for (const outfit of ["street", "tourist"] as const) {
      expect(fitsIn(outfit, "duck", { under: 0.95 }), outfit).toBe(true);
      expect(fitsIn(outfit, "squeeze", { gap: 0.3 }), outfit).toBe(true);
    }
  });

  it("makes him go round where he would duck without it", () => {
    const low = { move: "duck", set: { under: 1.05 } } as const;
    expect(meet("scaffold", low).options[0]).toContain("duck");
    const { steps, options, over } = meet("scaffold", { ...low, outfit: "courier" });
    expect(options.flat()).not.toContain("duck");
    expect(over).toHaveLength(0);
    expect(steps[steps.length - 1].along).toBeGreaterThan(3);
  });
});

describe("a try that goes wrong", () => {
  const tries = [
    ["chain", "step_over", { height: 0.55 }],
    ["low_wall", "vault", { height: 0.95 }],
    ["high_wall", "climb", { height: 1.9 }],
    ["scaffold", "duck", { under: 1.2 }],
    ["roadworks", "squeeze", { gap: 0.4 }],
  ] as const;

  it("ends a moment later on the side he came from, with both feet on the ground, and teaches him something", () => {
    for (const [kind, move, set] of tries) {
      const { steps, events } = meet(kind, { move, set, fails: 1 });
      const first = steps.findIndex((s) => s.pose === move);
      const wrong = steps.findIndex((s) => s.pose === "stumble");
      const after = steps.findIndex((s, i) => i > wrong && s.pose !== "stumble");
      expect(wrong, kind).toBeGreaterThan(first);
      const back = steps[after - 1];
      expect(back.t - steps[wrong].t, `${kind}: seconds until he is himself again`).toBeLessThan(3.2);
      expect(Math.abs(back.along - steps[first].along), kind).toBeLessThan(0.1);
      expect(Math.abs(back.y - 200), kind).toBeLessThan(0.02);
      expect(events.some((e) => e.type === "lesson"), kind).toBe(true);
      // and the second time it works
      expect(steps.filter((s, i) => i > after && s.pose === move).length, kind).toBeGreaterThan(5);
      expect(steps[steps.length - 1].along, kind).toBeGreaterThan(0);
    }
  });

  it("goes wrong where such a thing does: at the edge of the boards, at the mouth of the gap, halfway up the wall", () => {
    for (const [kind, move, set] of tries) {
      const { o, steps } = meet(kind, { move, set, fails: 1 });
      const wrong = steps.findIndex((s) => s.pose === "stumble");
      const furthest = Math.max(...steps.slice(0, wrong + 60).map((s) => s.along));
      expect(furthest, kind).toBeLessThan(move === "duck" || move === "squeeze" ? -o.depth / 2 + 0.6 : 0);
      expect(steps[wrong].u, kind).toBeLessThan(0.1);
    }
  });

  it("ends in the water when a jump is too short, and he walks on out of it", () => {
    const { o, steps, events } = meet("puddle", { move: "jump", set: { depth: 1.8, width: 12 }, fails: 1 });
    const wrong = steps.findIndex((s) => s.pose === "stumble");
    const half = o.depth / 2;
    expect(steps[wrong].along, "into the far part of it").toBeGreaterThan(0);
    expect(steps[wrong].along).toBeLessThan(half - 0.3);
    // He flies on until he comes down, and does not stop in the air.
    const v = (i: number) => (steps[i].along - steps[i - 1].along) / DT;
    const flight = steps.slice(1, wrong).flatMap((s, i) => (s.y - 200 > 0.05 ? [v(i + 1)] : []));
    expect(Math.min(...flight), "as fast over all of the water").toBeGreaterThan(Math.max(...flight) * 0.95);
    expect(steps[wrong + 1].y - 200, "on the ground when it goes wrong").toBeLessThan(0.02);
    expect(v(wrong + 2), "his knees take the speed").toBeGreaterThan(1.5);
    const after = steps.findIndex((s, i) => i > wrong && s.pose !== "stumble");
    expect(steps[after].along, "out of it").toBeGreaterThan(half);
    expect(steps[after].t - steps[wrong].t).toBeLessThan(2);
    // He is wet, but he is across: nobody goes back for a second try.
    expect(steps.slice(after).every((s) => s.pose !== "jump")).toBe(true);
    for (let i = wrong; i < steps.length - 1; i++) expect(steps[i + 1].along, "never backwards").toBeGreaterThan(steps[i].along - 0.005);
    expect(events.some((e) => e.type === "lesson")).toBe(true);
  });

  it("goes at the pace of one that works until then", () => {
    for (const [kind, move, set] of [...tries, ["puddle", "jump", { depth: 1.4, width: 12 }]] as const) {
      const good = meet(kind, { move, set });
      const bad = meet(kind, { move, set, fails: 1 });
      const lasts = (q: typeof good) => q.steps.filter((s) => s.pose === move).length * DT;
      const until = bad.steps.findIndex((s) => s.pose === "stumble") - bad.steps.findIndex((s) => s.pose === move);
      const part = MOVES[move].failsAt ?? 0.42;
      const ready = MOVES[move].readyS ?? 0;
      expect(until * DT, kind).toBeCloseTo(ready + (lasts(good) - ready) * part, 0);
    }
  });
});

describe("the way through a move", () => {
  /** Metres a second along the street, from a moment before the move to a moment after it. */
  const speeds = (kind: ObstacleKind, move: MoveId, set: Partial<Obstacle>) => {
    const { o, steps } = meet(kind, { move, set });
    const first = steps.findIndex((s) => s.pose === move);
    let last = first;
    while (steps[last + 1]?.pose === move) last++;
    const v: number[] = [];
    for (let i = first - 12; i <= Math.min(steps.length - 1, last + 12); i++) v.push((steps[i].along - steps[i - 1].along) / DT);
    return { o, v, moving: steps.slice(first, last + 1) };
  };

  it("is one movement with the walk before and after it: he does not stop at something he just gets over", () => {
    for (const [kind, move, set, least] of [
      ["chain", "step_over", { height: 0.5 }, 0.9],
      ["puddle", "jump", { depth: 1.4, width: 12 }, 0.7],
      ["puddle", "wade", { depth: 1.4, width: 12 }, 0.8],
      ["low_wall", "vault", { height: 0.9 }, 0.5],
      ["crowd", "push_through", { depth: 4 }, 0.45],
    ] as const) {
      const { v } = speeds(kind, move, set);
      expect(Math.min(...v), `${kind}, ${move}: slowest`).toBeGreaterThan(least);
    }
  });

  it("has no jerk in it, except where his feet leave the ground and come down again", () => {
    for (const [kind, move, set, most] of [
      ["chain", "step_over", { height: 0.5 }, 2.5],
      ["puddle", "wade", { depth: 1.4, width: 12 }, 2.5],
      ["scaffold", "duck", { under: 1.2 }, 2.5],
      ["roadworks", "squeeze", { gap: 0.4 }, 3.5],
      ["crowd", "push_through", { depth: 4 }, 2.5],
      ["low_wall", "climb", { height: 1.3 }, 7],
      ["low_wall", "vault", { height: 0.9 }, 14],
      ["puddle", "jump", { depth: 1.4, width: 12 }, 22],
    ] as const) {
      const { v } = speeds(kind, move, set);
      // how much his speed changes within a tenth of a second
      const jerk = Math.max(...v.slice(2).map((x, i) => Math.abs(x - v[i]) / (2 * DT)));
      expect(jerk, `${kind}, ${move}: metres a second squared`).toBeLessThan(most);
    }
  });

  it("says as his speed what he really makes", () => {
    const { v, moving } = speeds("puddle", "jump", { depth: 1.4, width: 12 });
    const real = v.slice(12, 12 + moving.length);
    moving.forEach((s, i) => i > 0 && expect(s.v, `step ${i}`).toBeCloseTo(real[i], 1));
  });
});

describe("a narrow gap", () => {
  it("is entered only after he has turned sideways in front of it", () => {
    const { o, steps } = meet("roadworks", { move: "squeeze", set: { gap: 0.4 } });
    const first = steps.findIndex((s) => s.pose === "squeeze");
    const start = steps[first];
    expect(start.along).toBeLessThan(-o.depth / 2);
    const moves = steps.slice(first).find((s) => Math.abs(s.along - start.along) > 0.03)!;
    expect(moves.t - start.t).toBeGreaterThan(0.5);
    // Then he shuffles through the middle of it.
    const inside = steps.filter((s) => s.pose === "squeeze" && Math.abs(s.along) < o.depth / 2);
    expect(inside.length).toBeGreaterThan(40);
    for (const s of inside) expect(Math.abs(s.across - o.gapAt!)).toBeLessThan(0.08);
  });
});

describe("a thing on the pavement of a bridge", () => {
  it("is walked round over the road, as long as he is still on the bridge", () => {
    const { tr, o, over, steps, options } = meet("low_wall", { world: bridge, from: [-70, -8], to: [70, -8], at: -20 });
    expect(Math.abs(o.x)).toBeLessThan(15);
    expect(steps[0].y, "up on the bridge").toBeGreaterThan(199);
    expect(options.flat()).not.toContain("vault");
    expect(over.length).toBeGreaterThan(3);
    for (const s of over) expect(s.pose).toBe("walk");
    for (const s of steps) expect(s.y).toBeGreaterThan(199);
    // round the end that lies towards the road, never along the parapet
    expect(tr.me.z).toBeGreaterThan(-9.1);
    expect(dist2(tr.me, tr.obstacles[0])).toBeGreaterThan(1);
  });
});
