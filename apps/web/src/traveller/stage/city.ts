/** The whole open-map town, put together step by step so the page never freezes. */
import * as THREE from "three";
import type { Scene } from "@rundown/traveller";
import { Ground } from "./ground";
import { Houses } from "./houses";
import { Plants } from "./plants";
import { HAZE, Sky } from "./sky";
import { buildBridges, buildFurniture, buildStairs, buildWalls, softenShadows, Water } from "./street";
import { Surface } from "./surface";

export interface CityOptions {
  /** 1 = everything, 0.5 = for phones */
  detail: number;
  shadowPx: number;
}

/** Not worth drawing from two streets away. */
const SMALL = new Set(["basket", "bollard", "bench", "planter", "sign"]);
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

export class City {
  readonly group = new THREE.Group();
  readonly surface: Surface;
  readonly sky: Sky;
  readonly ground: Ground;
  readonly houses: Houses;
  readonly plants: Plants;
  private readonly water: Water;
  private readonly furniture: THREE.Group;

  private constructor(p: { surface: Surface; sky: Sky; ground: Ground; houses: Houses; plants: Plants; water: Water; furniture: THREE.Group }) {
    this.surface = p.surface;
    this.sky = p.sky;
    this.ground = p.ground;
    this.houses = p.houses;
    this.plants = p.plants;
    this.water = p.water;
    this.furniture = p.furniture;
  }

  static async build(scene: Scene, opts: CityOptions, onStep: (what: string, done: number) => void): Promise<City> {
    const step = async <T>(what: string, done: number, make: () => T): Promise<T> => {
      onStep(what, done);
      await breathe();
      return make();
    };
    const surface = await step("Reading the ground", 0.1, () => new Surface(scene));
    const sky = new Sky(opts.shadowPx);
    const ground = await step("Paving the streets", 0.2, () => new Ground(scene, surface, opts.detail < 1 ? 512 : 1024));
    const houses = await step("Raising the houses", 0.45, () => new Houses(scene));
    const built = await step("Building stairs and bridges", 0.7, () => [...buildStairs(surface), ...buildBridges(scene, surface), ...buildWalls(scene, surface)]);
    softenShadows(built);
    const plants = await step("Planting the trees", 0.82, () => new Plants(scene, surface, opts.detail));
    const [water, furniture] = await step("Lighting the lamps", 0.93, () => [new Water(scene), buildFurniture(scene)] as const);
    const city = new City({ surface, sky, ground, houses, plants, water, furniture });
    city.group.add(sky.dome, sky.sun, sky.sun.target, sky.fill, ground.group, houses.group, plants.group, water.group, furniture, ...built);
    onStep("Ready", 1);
    return city;
  }

  /** Air: far things turn pale. */
  static fog() {
    return new THREE.FogExp2(HAZE, 0.00115);
  }

  update(t: number, x: number, y: number, z: number, eye: THREE.Vector3) {
    this.ground.update(x, z);
    this.sky.update(t, x, y, z);
    this.plants.update(t, eye.x, eye.z);
    this.water.update(t);
    for (const m of this.furniture.children as THREE.InstancedMesh[]) {
      const s = m.boundingSphere;
      if (!s) continue;
      const d = Math.hypot(s.center.x - eye.x, s.center.z - eye.z) - s.radius;
      m.visible = d < (SMALL.has(m.name) ? 70 : 230);
      m.castShadow = d < 45;
    }
  }

  dispose() {
    this.ground.dispose();
    this.houses.dispose();
    this.plants.dispose();
    this.sky.dispose();
    this.group.traverse((o) => o instanceof THREE.Mesh && o.geometry.dispose());
  }
}
