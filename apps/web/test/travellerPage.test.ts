import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { CallView, Decision, Hello, MemoryView, Message, Tick, WireCar, WireMe, WirePerson } from "@rundown/traveller";
import { Live, onThePhone, useLive, type Frame } from "../src/traveller/live";
import { against, byDistance, clock, extra, far, pace, reach, span, timeLeft, trust } from "../src/traveller/words";

describe("distances in words", () => {
  it("speaks of metres nearby and of kilometres further off", () => {
    expect(far(3.4)).toBe("3 m");
    expect(far(850)).toBe("850 m");
    expect(far(2340)).toBe("2.3 km");
  });

  it("says a kilometre, not 1000 metres, and never less than nothing", () => {
    expect(far(994)).toBe("994 m");
    expect(far(999)).toBe("1.0 km");
    expect(far(-0.6)).toBe("0 m");
  });

  it("puts the nearest first", () => {
    const sight = (dist: number) => ({ id: "", kind: "car" as const, label: "", x: 0, y: 0, z: 0, dist });
    expect([40, 3, 12].map(sight).sort(byDistance).map((s) => s.dist)).toEqual([3, 12, 40]);
  });
});

describe("times in words", () => {
  it("counts seconds, then minutes, then hours and minutes", () => {
    expect(span(1)).toBe("1 s");
    expect(span(42)).toBe("42 s");
    expect(span(62)).toBe("1 min");
    expect(span(290)).toBe("5 min");
    expect(span(2 * 3600 + 5 * 60)).toBe("2 h 05 min");
  });

  it("never says 0 s, 0 min or 60 min", () => {
    expect(span(0)).toBe("1 s");
    expect(span(55)).toBe("1 min");
    expect(span(3590)).toBe("1 h 00 min");
  });

  it("says how long he still has, and when that will not be enough", () => {
    expect(timeLeft({ by: "by 18:00", leftS: 1500, late: false })).toBe("By 18:00: 25 min left");
    expect(timeLeft({ by: "in 10 minutes", leftS: 240, late: true })).toBe("In 10 minutes: 4 min left, he will be late");
    expect(timeLeft({ by: "by 18:00", leftS: -180, late: true })).toBe("By 18:00: 3 min late");
  });

  it("calls a trip as planned when it was nearly on time", () => {
    expect(against(600, 600)).toBe("as planned");
    expect(against(45, 30)).toBe("as planned");
    expect(against(3700, 3600)).toBe("as planned");
  });

  it("says how much longer or faster it went", () => {
    expect(against(720, 600)).toBe("2 min longer than planned");
    expect(against(300, 600)).toBe("5 min faster than planned");
    expect(against(65, 30)).toBe("35 s longer than planned");
  });

  it("says what a way past something costs on top", () => {
    expect(extra(480)).toBe("+8 min");
    expect(extra(6)).toBe("+6 s");
    expect(extra(0.4)).toBe("no delay");
    expect(extra(-12)).toBe("no delay");
    expect(extra(-240)).toBe("−4 min");
  });

  it("shows the time of day", () => {
    expect(clock(new Date(2026, 4, 3, 10, 7).getTime())).toMatch(/10[:.]07/);
  });
});

describe("what he has learned, in words", () => {
  const skill = (move: MemoryView["skills"][number]["move"], untrained: number, limit: number) => ({ move, label: "", limit, untrained, tries: 4, wins: 3 });

  it("tells what he dares now and what he thought before he tried", () => {
    expect(reach(skill("jump", 1.6, 2.1))).toEqual({ doing: "jump across", further: "up to", now: "2.10 m", before: "1.60 m" });
    expect(reach(skill("vault", 0.9, 0.85))).toMatchObject({ now: "0.85 m high", before: "0.90 m high" });
  });

  it("gives a lower bar and a narrower gap to someone who has got better at them", () => {
    const duck = reach(skill("duck", 0.6, 0.9));
    expect(duck.further).toBe("down to");
    expect(parseFloat(duck.now)).toBeLessThan(parseFloat(duck.before!));
    const squeeze = reach(skill("squeeze", 0.1, 0.25));
    expect(squeeze.further).toBe("down to");
    expect(parseFloat(squeeze.now)).toBeLessThan(parseFloat(squeeze.before!));
  });

  it("mentions no earlier opinion when it is still the same", () => {
    expect(reach(skill("jump", 1.601, 1.599)).before).toBeNull();
  });

  it("compares his pace with what he expected", () => {
    expect(pace("up", 0.8)).toBe("Uphill: 20% slower than he expected");
    expect(pace("stairs_down", 1.1)).toBe("Down stairs: 10% faster than he expected");
    expect(pace("level", 1.02)).toBe("On the flat: as fast as he expected");
  });

  it("tells friends from people he keeps an eye on", () => {
    expect([0.8, 0.3, 0, -0.6].map(trust)).toEqual(["trusts", "likes", "knows", "is wary of"]);
  });
});
