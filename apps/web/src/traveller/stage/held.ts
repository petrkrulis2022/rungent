/**
 * What he has in his right hand: a phone, a present, the parcel he delivers.
 *
 * In the hand's own space the fingers point down (-y), the thumb is in front
 * (+z) and the palm looks towards +x.
 */
import * as THREE from "three";
import type { ItemKind } from "@rundown/traveller";
import type { Human } from "./human";
import { METAL, PLAIN, Shape, solidMaterial, WOOD } from "./shape";

export type Holdable = ItemKind | "phone";

const c = (hex: string) => new THREE.Color(hex);

const MAKE: Record<Holdable, (s: Shape) => void> = {
  phone(s) {
    s.box(0.026, -0.145, 0.002, 0.008, 0.15, 0.072, 0, c("#15181b"));
    s.box(0.0305, -0.14, 0.002, 0.0012, 0.14, 0.064, 0, c("#dcecff"));
  },
  snack(s) {
    s.lathe(0.055, -0.115, 0, [[0, 0.004], [0.022, 0], [0.034, 0.018], [0.036, 0.036], [0.027, 0.058], [0.01, 0.064], [0, 0.058]], 14, c("#c9382c"));
    s.box(0.055, -0.058, 0, 0.005, 0.02, 0.005, 0, c("#4d3522"), WOOD);
  },
  umbrella(s) {
    s.lathe(0.034, -0.62, 0, [[0, 0], [0.004, 0.03], [0.03, 0.09], [0.038, 0.42], [0.012, 0.5]], 12, c("#26437a"));
    s.lathe(0.034, -0.13, 0, [[0.006, 0], [0.006, 0.1], [0.013, 0.11], [0.013, 0.2], [0, 0.205]], 10, c("#5b3d25"), WOOD);
  },
  city_map(s) {
    for (const [i, hex] of ["#f3efe2", "#dfe7d4", "#f3efe2", "#d6e3ea"].entries()) s.box(0.03 + i * 0.005, -0.2, 0.02, 0.003, 0.22, 0.11, 0, c(hex));
  },
  jacket(s) {
    s.box(0.075, -0.17, 0, 0.09, 0.07, 0.26, 0, c("#2f3b52"), PLAIN, 0.92);
    s.box(0.075, -0.105, 0, 0.085, 0.045, 0.24, 0, c("#3a4865"), PLAIN, 0.9);
  },
  bike_key(s) {
    s.box(0.03, -0.11, 0.01, 0.004, 0.05, 0.012, 0, c("#c9cdd2"), METAL);
    s.box(0.03, -0.07, 0.01, 0.007, 0.024, 0.026, 0, c("#2a7de1"));
  },
  car_key(s) {
    s.box(0.03, -0.135, 0.01, 0.004, 0.045, 0.01, 0, c("#c9cdd2"), METAL);
    s.box(0.03, -0.095, 0.01, 0.014, 0.055, 0.034, 0, c("#17191c"));
  },
  parcel(s) {
    s.box(0.115, -0.2, 0, 0.17, 0.2, 0.25, 0, c("#b58a58"));
    s.box(0.115, -0.2015, 0, 0.173, 0.203, 0.04, 0, c("#d9c08f"));
  },
  keepsake(s) {
    s.lathe(0.045, -0.13, 0, [[0.024, 0], [0.024, 0.012], [0.008, 0.02], [0.02, 0.05], [0.02, 0.062], [0, 0.085]], 12, c("#d9a62e"), METAL);
  },
};

export class Held {
  private readonly made = new Map<Holdable, THREE.Mesh>();
  private now: THREE.Mesh | null = null;

  update(human: Human, what: Holdable | null) {
    const next = what ? this.get(what) : null;
    if (next === this.now && (!next || next.parent === human.bones.handR)) return;
    this.now?.removeFromParent();
    if (next) human.bones.handR.add(next);
    this.now = next;
  }

  private get(what: Holdable): THREE.Mesh {
    let m = this.made.get(what);
    if (!m) {
      const s = new Shape();
      MAKE[what](s);
      m = new THREE.Mesh(s.geometry(), solidMaterial());
      m.castShadow = true;
      this.made.set(what, m);
    }
    return m;
  }

  dispose() {
    this.now?.removeFromParent();
    for (const m of this.made.values()) m.geometry.dispose();
    this.made.clear();
  }
}
