/**
 * Words over the picture. Seen from outside, only people who are really there
 * have their name over their head. Through his own eyes everything he has
 * recognised is marked, with how sure he is and why.
 */
import * as THREE from "three";
import type { WireSight } from "@rundown/traveller";
import type { Crowd } from "./crowd";

interface Tag {
  el: HTMLDivElement;
  box: HTMLDivElement;
  head: HTMLDivElement;
  sub: HTMLDivElement;
  words: HTMLDivElement;
  key: string;
}

export class Labels {
  readonly root: HTMLDivElement;
  private readonly tags = new Map<string, Tag>();
  private readonly v = new THREE.Vector3();

  constructor(host: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "tr-tags";
    host.appendChild(this.root);
  }

  /** On screen, or null when behind the camera or off to the side. */
  private spot(cam: THREE.PerspectiveCamera, x: number, y: number, z: number, w: number, h: number): { x: number; y: number } | null {
    this.v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    if (this.v.z > -0.3) return null;
    this.v.applyMatrix4(cam.projectionMatrix);
    if (Math.abs(this.v.x) > 1.05 || Math.abs(this.v.y) > 1.1) return null;
    return { x: (this.v.x * 0.5 + 0.5) * w, y: (0.5 - this.v.y * 0.5) * h };
  }

  update(o: { eyes: boolean; cam: THREE.PerspectiveCamera; w: number; h: number; sights: readonly WireSight[]; crowd: Crowd; sees: (x: number, y: number, z: number) => boolean }) {
    const used = new Set<string>();
    if (o.eyes) {
      const drawn = new Map(o.crowd.shown.map((p) => [p.id, p]));
      let marks = 0;
      const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
      const list = [...o.sights].sort((a, b) => a.dist - b.dist);
      for (const s of list) {
        if (marks >= 14) break;
        const live = s.kind === "person" ? drawn.get(s.id) : undefined;
        if (s.kind === "person" && !live) continue;
        const x = live ? live.head.x : s.x;
        const z = live ? live.head.z : s.z;
        const top = live ? live.head.y : s.kind === "landmark" ? s.y + 6 : s.y + 1.6;
        const a = this.spot(o.cam, x, top, z, o.w, o.h);
        if (!a) continue;
        if (!o.sees(x, top - 0.25, z)) continue;
        const foot = live ? this.spot(o.cam, x, top - 1.86, z, o.w, o.h) : null;
        const tall = foot ? Math.max(14, foot.y - a.y) : 0;
        // Two names on top of each other help nobody.
        const place = { x: a.x, y: a.y, w: 120, h: 30 };
        if (boxes.some((b) => Math.abs(b.x - place.x) < (b.w + place.w) / 2 - 20 && Math.abs(b.y - place.y) < 26) && !(live && s.role !== "public")) continue;
        boxes.push(place);
        marks++;
        used.add(s.id);
        const role = s.kind === "person" ? (s.role ?? "public") : s.kind;
        const why = s.role && s.role !== "public" && s.because?.length ? s.because.slice(0, 2).join(", ") : "";
        this.put(s.id, role, s.label, `${s.dist < 10 ? s.dist.toFixed(1) : Math.round(s.dist)} m${why ? ` · ${why}` : ""}`, a.x, a.y, tall, live?.say);
      }
    } else
      for (const p of o.crowd.shown) {
        if (!(p.real || p.role === "agent" || p.say) || p.dist > 60) continue;
        const a = this.spot(o.cam, p.head.x, p.head.y + 0.1, p.head.z, o.w, o.h);
        if (!a || !o.sees(p.head.x, p.head.y - 0.2, p.head.z)) continue;
        used.add(p.id);
        this.put(p.id, p.role, p.name, "", a.x, a.y, 0, p.say);
      }
    for (const [id, t] of this.tags)
      if (!used.has(id)) {
        t.el.remove();
        this.tags.delete(id);
      }
  }

  private put(id: string, role: string, head: string, sub: string, x: number, y: number, tall: number, words = "") {
    let t = this.tags.get(id);
    if (!t) {
      const el = document.createElement("div");
      const box = document.createElement("div");
      const h = document.createElement("div");
      const s = document.createElement("div");
      const say = document.createElement("div");
      box.className = "tr-tag-box";
      h.className = "tr-tag-head";
      s.className = "tr-tag-sub";
      say.className = "tr-tag-says";
      el.append(box, h, s, say);
      this.root.appendChild(el);
      t = { el, box, head: h, sub: s, words: say, key: "" };
      this.tags.set(id, t);
    }
    const key = `${role}|${head}|${sub}|${tall > 0}|${words}`;
    if (t.key !== key) {
      t.key = key;
      t.el.className = `tr-tag tr-tag-${role}`;
      t.head.textContent = head;
      t.sub.textContent = sub;
      t.sub.style.display = sub ? "" : "none";
      t.words.textContent = words;
      t.words.style.display = words ? "" : "none";
      t.box.style.display = tall > 0 ? "" : "none";
    }
    if (tall > 0) {
      t.box.style.width = `${Math.round(tall * 0.46)}px`;
      t.box.style.height = `${Math.round(tall * 1.03)}px`;
    }
    t.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  }

  dispose() {
    this.root.remove();
  }
}
