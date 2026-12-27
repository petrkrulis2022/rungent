/**
 * Somebody stands in a real street and looks for him through the camera of their
 * phone. Wherever they can see him he walks in and walks out; he is never simply
 * there, or gone.
 */
import { dist2, headingOf, lineOfSight, waysPast, type Vec2, type WayPast, type World } from "@rundown/rungent-ai/traveller";

/** So near that he sets out from where he is. */
const NEAR_M = 160;
/** So near that he has to leave before he can come past. */
const BESIDE_M = 15;

export interface Visit {
  /** Where he is put down first, or null if he sets out from where he is. */
  put: Vec2 | null;
  /** Where he goes, one after the other. `null` is right up to them. */
  stops: Array<Vec2 | null>;
  /** which way they have to look to see him come, radians clockwise from north */
  bearing: number;
  /** metres of street until he is with them */
  metres: number;
  /** they cannot see him set out */
  hidden: boolean;
}

/** All the ways he could come past them, or up to them, the best one first. `facing` is where they look. */
export function visits(w: World, him: Vec2, at: Vec2, meet: boolean, facing?: number): Visit[] {
  const near = dist2(at, him) < NEAR_M;
  const seen = near && lineOfSight(w, at, him);
  const own = near ? waysPast(w, at, { facing, him })[0] : undefined;
  const ways = waysPast(w, at, { facing });
  const along = (way: WayPast, put: Vec2 | null): Visit => ({
    put,
    stops: meet ? [null] : way.turns ? [null, way.to] : [way.to],
    bearing: headingOf(way.from.x - at.x, way.from.z - at.z),
    metres: Math.round(way.from.metres),
    hidden: way.from.hidden,
  });
  if (!meet && seen && dist2(at, him) < BESIDE_M && ways.length) {
    // He is with them already: round the corner first, and then past them.
    const { from, to, turns } = ways[0];
    return [{ put: null, stops: turns ? [from, null, to] : [from, to], bearing: headingOf(from.x - at.x, from.z - at.z), metres: Math.round(from.metres * 2), hidden: false }];
  }
  if (own && (seen || meet || !own.turns)) return [along(own, null)];
  if (!seen) return ways.map((way) => along(way, way.from));
  // In sight, but a long way off: he goes to the end that lies beyond them.
  return ways.slice(0, 1).map((way) => {
    const to = dist2(way.from, him) > dist2(way.to, him) ? way.from : way.to;
    return { put: null, stops: meet ? [null] : way.turns ? [null, to] : [to], bearing: headingOf(him.x - at.x, him.z - at.z), metres: Math.round(dist2(at, him)), hidden: false };
  });
}
