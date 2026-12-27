/**
 * The open-map town. It comes in square pieces: those around him are fetched and
 * built a little at a time while he walks or drives towards them, and the ones he
 * has left behind go again.
 */
import * as THREE from "three";
import type { BBox, Pieces, Scene, Steps } from "@rundown/traveller";
import { farGround, Ground, GroundPainter, type Holes } from "./ground";
import { Houses } from "./houses";
import { partBranches, Plants, sway } from "./plants";
import { discard } from "./shape";
import { HAZE, Sky } from "./sky";
import { buildBridges, buildFurniture, buildStairs, buildWalls, buildWater, softenShadows, waterTime } from "./street";
import { Surface, type Footing } from "./surface";

export interface CityOptions {
  /** 1 = everything, 0.5 = for phones */
  detail: number;
  shadowPx: number;
}

/** Where the pieces come from. */
export interface Supply {
  pieces: Pieces;
  piece(i: number, j: number): Promise<Scene>;
}

/** Puts something on the graphics card ahead of time, and says when it is there. */
export type Prepare = (o: THREE.Object3D) => () => boolean;

/** So much of the town has to stand before anybody sees it, metres around him. */
const FIRST_M = 420;
/** Beyond that there is little but haze. */
const SEE_M = 1300;
const FORGET_M = 1750;
/** Loading at the same time. */
const AT_ONCE = 3;
const AGAIN_MS = 4000;
/** Not worth drawing from two streets away. */
const SMALL = new Set(["basket", "bollard", "bench", "planter", "sign"]);
const FURNITURE_M = 230;
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** Seen by nobody, but nothing shows behind it. */
const hide = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });

/** How far a spot is from a square. 0 inside. */
const offFrom = (b: BBox, x: number, z: number) => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));

/** One piece of town. */
class Block {
  readonly group = new THREE.Group();
  /** The walls once more, for hiding what stands behind them when a photograph is the backdrop. */
  readonly mask = new THREE.Group();
  readonly own: BBox;
  readonly surface: Surface;
  readonly painter: GroundPainter;
  readonly houses = new Houses();
  private plants: Plants | null = null;
  private furniture: THREE.Group | null = null;
  private readonly far: THREE.Mesh;

  /** Pieces far apart in work, so that nobody notices when he drives past. */
  static *build(scene: Scene, detail: number, holes: Holes): Steps<Block> {
    const surface = new Surface(scene);
    yield;
    const painter = new GroundPainter(scene);
    yield;
    const b = new Block(scene, surface, painter, detail, holes);
    yield;
    yield* b.houses.raise(scene);
    b.group.add(b.houses.group);
    for (const w of b.houses.walls) {
      const m = new THREE.Mesh(w.geometry, hide);
      m.renderOrder = -10;
      b.mask.add(m);
    }
    yield;
    const stand = (meshes: THREE.Mesh[]) => {
      softenShadows(meshes);
      if (meshes.length) b.group.add(...meshes);
    };
    stand(buildStairs(surface, b.own));
    yield;
    // A bridge is longer than a piece of town. It comes with the ground and the river below all of it.
    for (const part of scene.bridges ?? [scene]) {
      const below = scene.bridges ? new Surface(part) : surface;
      yield;
      stand(buildBridges(part, below));
      yield;
    }
    stand(buildWalls(scene, surface));
    yield;
    b.plants = new Plants(scene, surface, b.own, detail);
    b.group.add(b.plants.group);
    yield;
    stand(buildWater(scene, scene.core && b.own));
    b.furniture = buildFurniture(scene);
    b.group.add(b.furniture);
    return b;
  }

  private constructor(scene: Scene, surface: Surface, painter: GroundPainter, detail: number, holes: Holes) {
    const t = surface.terrain;
    const [minX, minZ, maxX, maxZ] = scene.core ?? [t.minX, t.minZ, t.minX + (t.cols - 1) * t.step, t.minZ + (t.rows - 1) * t.step];
    this.own = { minX, minZ, maxX, maxZ };
    this.surface = surface;
    this.painter = painter;
    this.far = farGround(painter, surface, this.own, scene.core ? (detail < 1 ? 384 : 512) : 2048, holes);
    this.group.add(this.far);
  }

  /** Is there a house of this piece within this box? Some reach into the next piece. */
  near(x0: number, z0: number, x1: number, z1: number, m = 0): boolean {
    const b = this.houses.bounds;
    return b.x0 - m <= x1 && b.x1 + m >= x0 && b.z0 - m <= z1 && b.z1 + m >= z0;
  }

  update(eye: THREE.Vector3) {
    this.plants?.update(eye.x, eye.z);
    if (!this.furniture) return;
    this.furniture.visible = offFrom(this.own, eye.x, eye.z) < FURNITURE_M;
    if (!this.furniture.visible) return;
    for (const m of this.furniture.children as THREE.InstancedMesh[]) {
      const s = m.boundingSphere!;
      const d = Math.hypot(s.center.x - eye.x, s.center.z - eye.z) - s.radius;
      m.visible = d < (SMALL.has(m.name) ? 70 : FURNITURE_M);
      m.castShadow = d < 45;
    }
  }

  dispose() {
    discard(this.group);
    const m = this.far.material as THREE.MeshStandardMaterial;
    m.map?.dispose();
    m.dispose();
  }
}

interface Plot {
  i: number;
  j: number;
  box: BBox;
  off: number;
  /** nothing yet, on its way, being built, waiting for the graphics card, standing */
  state: "empty" | "asked" | "building" | "waiting" | "standing";
  again: number;
  work: Steps<Block> | null;
  block: Block | null;
  ready: (() => boolean) | null;
}

export class City {
  readonly group = new THREE.Group();
  /** Only what hides things, for whoever draws another town underneath. Not part of the group. */
  readonly masks = new THREE.Group();
  readonly sky: Sky;
  readonly ground: Ground;
  readonly surface: Footing;
  /** Set once the first pieces are on the screen. */
  prepare: Prepare | null = null;
  private readonly supply: Supply;
  private readonly detail: number;
  private readonly plots: Plot[] = [];
  private readonly blocks = new THREE.Group();
  private gone = false;

  private constructor(supply: Supply, opts: CityOptions) {
    this.supply = supply;
    this.detail = opts.detail;
    const { minX, minZ, size, cols, rows, has } = supply.pieces;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) if (has[j * cols + i] === "1") this.plots.push({ i, j, box: { minX: minX + i * size, minZ: minZ + j * size, maxX: minX + (i + 1) * size, maxZ: minZ + (j + 1) * size }, off: Infinity, state: "empty", again: 0, work: null, block: null, ready: null });
    const byPlace = new Map(this.plots.map((p) => [p.j * cols + p.i, p]));
    const at = (x: number, z: number) => {
      const i = Math.floor((x - minX) / size);
      return i >= 0 && i < cols ? (byPlace.get(Math.floor((z - minZ) / size) * cols + i)?.block ?? null) : null;
    };
    this.sky = new Sky(opts.shadowPx);
    this.ground = new Ground(minX, minZ, at, opts.detail < 1 ? 512 : 1024);
    this.surface = {
      // Where nothing is drawn yet, whoever says he stands there knows best.
      at: (x, z, near) => at(x, z)?.surface.at(x, z, near) ?? { y: near, stair: null },
      ground: (x, z) => at(x, z)?.surface.ground(x, z) ?? 0,
      deck: (x, z, near, reach) => at(x, z)?.surface.deck(x, z, near, reach) ?? null,
      onDeck: (x, z) => at(x, z)?.surface.onDeck(x, z) ?? false,
      has: (x, z) => at(x, z) !== null,
    };
    this.group.add(this.sky.dome, this.sky.sun, this.sky.sun.target, this.sky.fill, this.ground.group, this.blocks);
  }

  /** Comes back as soon as the houses around him stand. `over` says when nobody needs them any more. */
  static async open(supply: Supply, x: number, z: number, opts: CityOptions, onStep: (what: string, done: number) => void, over: () => boolean = () => false): Promise<City> {
    const city = new City(supply, opts);
    city.sort(x, z);
    const first = city.plots.filter((p) => p.off < FIRST_M);
    for (let since = 0; !over(); ) {
      const standing = first.filter((p) => p.state === "standing").length;
      if (standing === first.length) break;
      onStep(standing ? "Raising the houses" : "Paving the streets", standing / first.length);
      city.fetch(FIRST_M);
      city.build(24);
      const failed = first.some((p) => p.again);
      if (failed && !since) since = performance.now();
      if (failed && performance.now() - since > 3 * AGAIN_MS) {
        city.dispose();
        throw new Error("The map did not load.");
      }
      await breathe();
    }
    onStep("Ready", 1);
    return city;
  }

  /** Air: far things turn pale. */
  static fog() {
    return new THREE.FogExp2(HAZE, 0.00115);
  }

  update(t: number, x: number, y: number, z: number, eye: THREE.Vector3) {
    this.stream(x, z);
    this.ground.update(x, z);
    this.sky.update(t, x, y, z);
    waterTime.value = t;
    sway(t, eye.x, eye.z);
    for (const p of this.plots) p.block?.update(eye);
  }

  /** How far a straight look from a to b gets before a wall stops it, 0..1. */
  readonly sight = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): number => {
    let best = 1;
    for (const { block } of this.plots) if (block?.near(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) best = Math.min(best, block.houses.sight(ax, ay, az, bx, by, bz));
    return best;
  };

  /** Metres to the nearest archway, or street that runs through a house. Infinity if there is none around. */
  arch(x: number, z: number): number {
    let best = Infinity;
    for (const { block } of this.plots) if (block?.near(x, z, x, z, 72)) best = Math.min(best, block.houses.arch(x, z));
    return best;
  }

  /** Branches closer to the camera than this give way, so that a crown never hides him. */
  part(upTo: number) {
    partBranches(upTo);
  }

  // ------------------------------------------------------------------ coming and going

  private sort(x: number, z: number) {
    for (const p of this.plots) p.off = offFrom(p.box, x, z);
    this.plots.sort((a, b) => a.off - b.off);
  }

  /** The next bit of town, a few milliseconds of it per picture. More if he is about to run out of street. */
  private stream(x: number, z: number) {
    this.sort(x, z);
    for (const p of this.plots) if (p.off > FORGET_M && p.block) this.drop(p);
    this.fetch(SEE_M);
    const next = this.plots.find((p) => p.state !== "standing");
    this.build(!next || next.off > 600 ? 3 : next.off > 250 ? 6 : 14);
  }

  private fetch(reach: number) {
    let busy = this.plots.filter((p) => p.state === "asked").length;
    const now = performance.now();
    for (const p of this.plots) {
      if (busy >= AT_ONCE || p.off > reach) return;
      if (p.state !== "empty" || now < p.again) continue;
      p.state = "asked";
      busy++;
      this.supply.piece(p.i, p.j).then(
        (scene) => {
          if (this.gone) return;
          p.work = Block.build(scene, this.detail, this.ground.holes);
          p.state = "building";
          p.again = 0;
        },
        () => {
          p.state = "empty";
          p.again = performance.now() + AGAIN_MS;
        },
      );
    }
  }

  private build(ms: number) {
    const until = performance.now() + ms;
    for (const p of this.plots) {
      while (p.work && performance.now() < until) {
        const r = p.work.next();
        if (!r.done) continue;
        p.work = null;
        p.block = r.value;
        p.ready = this.prepare?.(r.value.group) ?? null;
        p.state = "waiting";
      }
      if (p.state === "waiting" && (!p.ready || p.ready())) {
        p.ready = null;
        p.state = "standing";
        this.blocks.add(p.block!.group);
        this.masks.add(p.block!.mask);
      }
      if (performance.now() >= until) return;
    }
  }

  private drop(p: Plot) {
    this.blocks.remove(p.block!.group);
    this.masks.remove(p.block!.mask);
    p.block!.dispose();
    p.block = p.work = p.ready = null;
    p.state = "empty";
  }

  dispose() {
    this.gone = true;
    for (const p of this.plots) if (p.block) this.drop(p);
    this.ground.dispose();
    this.sky.dispose();
  }
}
