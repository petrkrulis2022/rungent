import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { BESIDE_CAR, carDoor, carExit, type Scene, type WireMe, type WirePerson } from "@rundown/traveller";
import { Crowd } from "../src/traveller/stage/crowd";
import { buildHuman, outfitLook } from "../src/traveller/stage/human";
import { Mover, type BodyState, type Ground, type Seat } from "../src/traveller/stage/motion";
import { Rig, type RigWorld, type View } from "../src/traveller/stage/rig";
import { Surface } from "../src/traveller/stage/surface";

const flat: Ground = () => ({ y: 200, stair: null });
const body = (over: Partial<BodyState> = {}): BodyState => ({ x: 0, y: 200, z: 0, h: 0, v: 0, pose: "stand", u: 0, gy: 0, gp: 0, ...over });
const walker = () => {
  const human = buildHuman(outfitLook("street"));
  return { human, mover: new Mover(human) };
};
const heel = (human: ReturnType<typeof buildHuman>, side: "L" | "R") => {
  human.root.updateMatrixWorld(true);
  return human.bones[`foot${side}`].getWorldPosition(new THREE.Vector3());
};

describe("a walking body", () => {
  /** Walks north at v for some seconds and gives the ankles of every picture. */
  const walk = (v: number, seconds: number, fps = 60) => {
    const { human, mover } = walker();
    mover.place(body({ v, pose: "walk" }), flat);
    const steps: Array<Record<"L" | "R", THREE.Vector3>> = [];
    for (let i = 1; i <= seconds * fps; i++) {
      mover.update(1 / fps, body({ z: (-v * i) / fps, v, pose: v > 2 ? "run" : "walk" }), flat);
      steps.push({ L: heel(human, "L"), R: heel(human, "R") });
    }
    return { steps, mover };
  };

  it("keeps a foot where it stands until it is lifted", () => {
    const { steps } = walk(1.35, 6);
    for (const side of ["L", "R"] as const) {
      let slid = 0;
      let stood = 0;
      for (let i = 1; i < steps.length; i++) {
        const [a, b] = [steps[i - 1][side], steps[i][side]];
        // The ankle of a flat foot is nine centimetres up; at heel strike and push-off it is higher.
        if (Math.max(a.y, b.y) > 200.095) continue;
        stood++;
        slid = Math.max(slid, Math.hypot(b.x - a.x, b.z - a.z));
      }
      expect(stood).toBeGreaterThan(60);
      expect(slid, `${side} foot, metres in one picture`).toBeLessThan(0.006);
    }
  });

  it("never puts a foot through the pavement", () => {
    for (const v of [0.6, 1.35, 3]) for (const s of walk(v, 4).steps) for (const y of [s.L.y, s.R.y]) expect(y).toBeGreaterThan(200.07);
  });

  it("swings its legs, and does not throw them", () => {
    for (const v of [0.6, 1, 1.35, 1.7]) {
      const { steps } = walk(v, 6);
      for (let i = 1; i < steps.length; i++) for (const s of ["L", "R"] as const) expect(steps[i][s].distanceTo(steps[i - 1][s]) * 60, `at ${v} m/s`).toBeLessThan(2.2 + 2.4 * v);
    }
  });

  it("takes steps as long as a person does", () => {
    const { steps } = walk(1.35, 10);
    let landings = 0;
    for (let i = 1; i < steps.length; i++) if (steps[i].L.y < 200.1 && steps[i - 1].L.y >= 200.1) landings++;
    const stride = 13.5 / landings;
    expect(stride).toBeGreaterThan(1.2);
    expect(stride).toBeLessThan(1.7);
  });

  it("is in full stride as soon as it is put somewhere", () => {
    const { human, mover } = walker();
    const at = body({ v: 1.35, pose: "walk" });
    mover.place(at, flat);
    mover.update(0, at, flat);
    expect(mover.speed).toBeCloseTo(1.35, 1);
    expect(human.root.position.x).toBeCloseTo(0, 1);
    expect(human.root.position.z).toBeCloseTo(0, 1);
    const apart = (["L", "R"] as const).map((s) => heel(human, s).z);
    expect(Math.abs(apart[0] - apart[1]) + Math.max(...(["L", "R"] as const).map((s) => heel(human, s).y - 200.09))).toBeGreaterThan(0.1);
  });

  it("stands still where it is told to stand", () => {
    const { human, mover } = walker();
    mover.place(body(), flat);
    mover.update(0, body(), flat);
    const before = heel(human, "L");
    for (let i = 0; i < 120; i++) mover.update(1 / 60, body(), flat);
    expect(mover.speed).toBeLessThan(0.02);
    expect(heel(human, "L").distanceTo(before)).toBeLessThan(0.08);
  });
});

describe("getting out of a car", () => {
  /** A car that faces north at 0, 0. Its left is west. */
  const seat = (w: number): Seat => ({ x: -0.36, y: 200.52, z: 0.16, h: 0, mid: { x: 0, y: 200, z: 0 }, kind: "car", w, crank: 0, steer: 0, roll: 0, pitch: 0 });
  /** Where a joint is, in metres to the left of the car's middle, up from the street and ahead. */
  const place = (human: ReturnType<typeof buildHuman>, bone: keyof ReturnType<typeof buildHuman>["bones"]) => {
    const p = human.bones[bone].getWorldPosition(new THREE.Vector3());
    return { left: -p.x, up: p.y - 200, ahead: -p.z };
  };
  /** The whole move, out or in, picture by picture. */
  const film = (way: "out" | "in") => {
    const { human, mover } = walker();
    const at = (u: number) => {
      const out = way === "out" ? carExit(u) : carExit(1 - u);
      mover.seat = out < 1 ? seat(1 - out) : null;
      return body({ x: -BESIDE_CAR.left * out, z: -BESIDE_CAR.ahead * out, pose: way === "out" ? "exit_car" : "enter_car", u });
    };
    mover.place(at(0), flat);
    const n = 228;
    return Array.from({ length: n + 1 }, (_, i) => {
      mover.update(1 / 60, at(i / n), flat);
      human.root.updateMatrixWorld(true);
      return { u: way === "out" ? i / n : 1 - i / n, hips: place(human, "pelvis"), head: place(human, "head"), feet: [place(human, "footL"), place(human, "footR")] };
    });
  };

  for (const way of ["out", "in"] as const) {
    it(`takes his head under the edge of the roof and his feet over the sill, on the way ${way}`, () => {
      for (const { head, feet } of film(way)) {
        // The roof ends 0.65 m left of the middle, and its edge is 1.3 m up. The head reaches 20 cm above its joint.
        if (head.left < 0.68) expect(head.up + 0.2).toBeLessThan(1.4);
        // The sill is 31 cm high, and an ankle is 9 cm above its sole.
        for (const f of feet) if (f.left > 0.76 && f.left < 0.88) expect(f.up).toBeGreaterThan(0.4);
      }
    });

    it(`moves without a jump, on the way ${way}`, () => {
      const pictures = film(way);
      for (let i = 1; i < pictures.length; i++)
        for (const part of ["hips", "head"] as const) {
          const [a, b] = [pictures[i - 1][part], pictures[i][part]];
          expect(Math.hypot(b.left - a.left, b.up - a.up, b.ahead - a.ahead), `${part} at ${pictures[i].u.toFixed(2)}`).toBeLessThan(0.045);
        }
    });

    it(`stays clear of the door, on the way ${way}`, () => {
      for (const { u, hips } of film(way)) {
        const angle = 1.15 * carDoor(u);
        // The door hangs on its front end, 0.86 m left and 0.74 m ahead, and is a metre long.
        const along = Math.min(0.99, Math.max(0, (hips.left - 0.86) * Math.sin(angle) + (0.74 - hips.ahead) * Math.cos(angle)));
        const far = Math.hypot(hips.left - 0.86 - Math.sin(angle) * along, hips.ahead - 0.74 + Math.cos(angle) * along);
        expect(far, `at ${u.toFixed(2)}`).toBeGreaterThan(0.2);
      }
    });
  }

  it("ends upright beside the back door, on both feet", () => {
    const { hips, head, feet } = film("out").at(-1)!;
    expect(hips.left).toBeCloseTo(BESIDE_CAR.left, 1);
    expect(hips.ahead).toBeCloseTo(BESIDE_CAR.ahead, 1);
    expect(head.up).toBeGreaterThan(1.5);
    for (const f of feet) {
      expect(f.up).toBeCloseTo(0.09, 2);
      expect(Math.hypot(f.left - hips.left, f.ahead - hips.ahead)).toBeLessThan(0.2);
    }
  });
});

describe("a man and his bike", () => {
  /** A bike that faces north, its middle on the ground at x, z. */
  const bike = (x: number, z: number, w: number): Seat => ({ x, y: 200.985, z: z + 0.29, h: 0, mid: { x, y: 200, z }, kind: "bike", w, crank: 0, steer: 0, roll: 0, pitch: 0 });
  const joint = (human: ReturnType<typeof buildHuman>, bone: keyof ReturnType<typeof buildHuman>["bones"]) => human.bones[bone].getWorldPosition(new THREE.Vector3());

  for (const side of [1, -1] as const) {
    it(`pushes it from the ${side > 0 ? "left" : "right"}: one hand on the handlebar, the other on the saddle, both feet on the street`, () => {
      const { human, mover } = walker();
      const at = (z: number) => {
        mover.bike = { ...bike(0, z, 1), side };
        return body({ x: -0.45 * side, z, v: 1.2, pose: "push_bike" });
      };
      mover.place(at(0), flat);
      const landed = { L: 0, R: 0 };
      for (let i = 1; i <= 240; i++) {
        const z = (-1.2 * i) / 60;
        mover.update(1 / 60, at(z), flat);
        for (const s of ["L", "R"] as const) {
          const { y } = heel(human, s);
          expect(y).toBeGreaterThan(200.07);
          if (y < 200.095) landed[s]++;
        }
        if (i < 60) continue;
        const [near, far] = side > 0 ? (["handL", "handR"] as const) : (["handR", "handL"] as const);
        // The grips are 0.27 m to each side, 1.05 m up and 0.24 m ahead of the middle; the saddle is 0.2 m behind it.
        expect(joint(human, near).distanceTo(new THREE.Vector3(-0.27 * side, 201.05, z - 0.24))).toBeLessThan(0.06);
        expect(joint(human, far).distanceTo(new THREE.Vector3(0, 201.03, z + 0.2))).toBeLessThan(0.12);
      }
      expect(Math.min(landed.L, landed.R)).toBeGreaterThan(60);
    });
  }

  it("puts one foot down while he waits, and takes it up again when he rides on", () => {
    const { human, mover } = walker();
    // It leans towards the foot on the ground, as the stage has it.
    const leaning = (z: number) => {
      const a = 0.09 * mover.rest;
      mover.seat = { ...bike(0, z, 1), x: -0.985 * Math.sin(a), y: 200 + 0.985 * Math.cos(a), roll: -a };
    };
    const wait = body({ pose: "ride" });
    leaning(0);
    mover.place(wait, flat);
    for (let i = 0; i < 90; i++) {
      leaning(0);
      mover.update(1 / 60, wait, flat);
    }
    const toes = () => (["toeL", "toeR"] as const).map((b) => joint(human, b).y - 200).sort((a, b) => a - b);
    expect(toes()[0]).toBeLessThan(0.06);
    expect(toes()[1]).toBeGreaterThan(0.08);
    for (let i = 1; i <= 60; i++) {
      const z = (-3 * i) / 60;
      leaning(z);
      mover.update(1 / 60, body({ z, v: 3, pose: "ride" }), flat);
    }
    expect(toes()[0]).toBeGreaterThan(0.06);
  });

  it("stands on both feet beside it after he got off", () => {
    const { human, mover } = walker();
    mover.seat = bike(0, 0, 1);
    mover.place(body({ pose: "ride" }), flat);
    for (let i = 0; i <= 90; i++) {
      const u = i / 90;
      mover.seat = u < 1 ? bike(0, 0, 1 - u) : null;
      mover.update(1 / 60, body({ x: -0.5 * u, pose: "dismount", u }), flat);
    }
    for (let i = 0; i < 30; i++) mover.update(1 / 60, body({ x: -0.5 }), flat);
    for (const s of ["L", "R"] as const) {
      const p = heel(human, s);
      expect(p.y).toBeCloseTo(200.09, 2);
      expect(Math.hypot(p.x + 0.5, p.z)).toBeLessThan(0.2);
    }
    expect(joint(human, "head").y - 200).toBeGreaterThan(1.5);
  });
});

describe("the people in the street", () => {
  const surface = { at: () => ({ y: 200, stair: null }) } as unknown as Surface;
  const me = { x: 0, y: 200, z: 0, pose: "stand" };
  const person = (t: number): WirePerson => ({ id: "public-1", name: "Eva", role: "public", x: 4, y: 200, z: -1.3 * t, h: 0, v: 1.3, pose: "walk", seed: 7, real: false });
  const speed = (c: Crowd) => (c as unknown as { figures: Map<string, { mover: Mover }> }).figures.get("public-1")!.mover.speed;

  it("do not break into a run because one picture came late", () => {
    const crowd = new Crowd(surface);
    let t = 0;
    let fastest = 0;
    const show = (dt: number) => {
      t += dt;
      crowd.update(dt, [person(t)], [], me, []);
      fastest = Math.max(fastest, speed(crowd));
    };
    for (let i = 0; i < 60; i++) show(1 / 60);
    for (const late of [0.4, 0.8, 1.5, 3]) {
      show(late);
      for (let i = 0; i < 20; i++) show(1 / 60);
    }
    expect(fastest).toBeLessThan(1.6);
    expect(speed(crowd)).toBeCloseTo(1.3, 1);
  });

  it("are gone from the picture when the server no longer mentions them", () => {
    const crowd = new Crowd(surface);
    crowd.update(0.02, [person(0)], [], me, []);
    expect(crowd.group.children).toHaveLength(1);
    crowd.update(0.02, [], [], me, []);
    expect(crowd.group.children).toHaveLength(0);
  });
});

describe("the ground", () => {
  it("lies deep under a river, but not where a square was built over it", () => {
    const [cols, rows] = [51, 31];
    const box = (x0: number, z0: number, x1: number, z1: number) => [x0, z0, x1, z0, x1, z1, x0, z1];
    const scene: Pick<Scene, "ground" | "ways" | "decks" | "water" | "squares"> = {
      // level ground at 200 m
      ground: { minX: 0, minZ: 0, step: 2, cols, rows, base: 200, data: btoa("\0".repeat(cols * rows * 2)) },
      ways: [],
      decks: [],
      water: [{ o: box(0, 20, 100, 40), y: 197 }],
      squares: [{ o: box(40, 10, 70, 50), s: "paving_stones" }],
    };
    const ground = new Surface(scene as Scene);
    expect(ground.at(20, 30, 200).y).toBeCloseTo(195.5);
    expect(ground.at(55, 30, 200).y).toBeCloseTo(200);
    expect(ground.at(55, 5, 200).y).toBeCloseTo(200);
  });
});

describe("the camera", () => {
  /** A street between two walls, running north and south. */
  const street = (half: number): RigWorld => ({
    ground: () => 200,
    deck: () => 1,
    sight: (ax, _ay, _az, bx) => {
      if (Math.abs(bx) <= half) return 1;
      return Math.max(0, (half - Math.sign(bx) * ax) / Math.abs(bx - ax));
    },
  });
  const film = (view: View, world: RigWorld, x = 0, seconds = 3) => {
    const { mover } = walker();
    const rig = new Rig();
    for (let i = 0; i <= seconds * 60; i++) {
      const me: WireMe = { ...body({ x, z: -1.35 * (i / 60), v: 1.35, pose: "walk" }), outfit: "street", mode: "foot" };
      mover.update(i ? 1 / 60 : 0, me, flat);
      rig.update(view, 1 / 60, me, mover, world);
    }
    const at = { x, z: -1.35 * seconds };
    const p = rig.cam.position;
    return { x: p.x, up: p.y - 200, back: p.z - at.z, far: Math.hypot(p.x - at.x, p.z - at.z), rig };
  };

  it("follows a few steps behind him", () => {
    const { back, up, far } = film("behind", street(20));
    expect(back).toBeGreaterThan(3);
    expect(far).toBeLessThan(5.5);
    expect(up).toBeGreaterThan(1.2);
  });

  it("walks beside him where the street is wide, on the side with more room", () => {
    const { x, back } = film("side", street(6), 4.5);
    expect(x).toBeLessThan(2);
    expect(Math.abs(back)).toBeLessThan(1);
  });

  it("stays between the walls of a narrow alley and keeps its distance there", () => {
    for (const view of ["behind", "side"] as const) {
      const { x, far } = film(view, street(0.75));
      expect(Math.abs(x), view).toBeLessThan(0.75);
      expect(far, view).toBeGreaterThan(1.6);
    }
  });

  /** A bridge from north to south: the camera may stand no further to the left and right than this. */
  const bridge = (left: number, right: number): RigWorld => ({
    ground: () => 200,
    sight: () => 1,
    deck: (ax, _ay, _az, bx) => Math.min(1, bx < ax ? (ax + left) / (ax - bx) : (right - ax) / Math.max(1e-6, bx - ax)),
  });

  it("films him from the road of a bridge, not from the air beside it", () => {
    // He walks near the parapet: once on the left, once on the right.
    expect(film("side", bridge(1, 8)).x).toBeGreaterThan(3);
    expect(film("side", bridge(8, 1)).x).toBeLessThan(-3);
    expect(film("side", bridge(1, 8)).up, "at the height of his chest").toBeLessThan(1.6);
  });

  it("looks over the parapet of a bridge that is too narrow for it", () => {
    const { up, x } = film("side", bridge(1.2, 1.2));
    expect(Math.abs(x), "outside of it").toBeGreaterThan(2.5);
    expect(up).toBeGreaterThan(2.2);
  });

  /** The biggest hop between two pictures while something changes: metres the camera moves, and degrees its view widens. */
  const hops = (change: (i: number, rig: Rig) => Partial<WireMe>) => {
    const { mover } = walker();
    const rig = new Rig();
    const was = { p: new THREE.Vector3(), fov: 0 };
    let far = 0;
    let wide = 0;
    for (let i = 0; i <= 360; i++) {
      const me: WireMe = { ...body({ pose: "stand" }), outfit: "street", mode: "foot", ...change(i, rig) };
      mover.update(i ? 1 / 60 : 0, me, flat);
      rig.update("behind", 1 / 60, me, mover, street(20));
      if (i > 60) {
        far = Math.max(far, rig.cam.position.distanceTo(was.p));
        wide = Math.max(wide, Math.abs(rig.cam.fov - was.fov));
      }
      was.p.copy(rig.cam.position);
      was.fov = rig.cam.fov;
    }
    return { far, wide };
  };

  it("glides when somebody looks round him", () => {
    const { far } = hops((i, rig) => ((rig.orbit.yaw = Math.max(0, i - 80) / 60), {}));
    expect(far, "four metres away it goes 7 cm a picture").toBeLessThan(0.09);
  });

  it("glides when he has got into the car", () => {
    const { far, wide } = hops((i) => (i < 120 ? {} : { mode: "car", pose: "drive" }));
    expect(far).toBeLessThan(0.09);
    expect(wide).toBeLessThan(0.3);
  });

  it("looks out of his own eyes", () => {
    const { up, far, rig } = film("eyes", street(20));
    expect(up).toBeGreaterThan(1.5);
    expect(up).toBeLessThan(1.8);
    expect(far).toBeLessThan(0.3);
    const ahead = rig.cam.getWorldDirection(new THREE.Vector3());
    expect(ahead.z).toBeLessThan(-0.9);
  });
});
