/**
 * Fetch a piece of the world ahead of time:
 *
 *   npx tsx src/traveller/prepare.ts 50.0875,14.4213 50.0897,14.3985
 *
 * Points are "lat,lng"; the area covers all of them with a margin. Add --ship to
 * put it next to the code instead of into the local data folder.
 *
 * `prepare.ts --heights` measures ground, bridges and roofs of every stored area again.
 */
import { measureStored, prepare } from "./area.js";
import { boxAround } from "./sources.js";

if (process.argv.includes("--heights")) {
  for (const line of await measureStored()) console.log(line);
  process.exit(0);
}

const points = process.argv
  .slice(2)
  .filter((a) => /^-?[\d.]+,-?[\d.]+$/.test(a))
  .map((a) => a.split(",").map(Number))
  .map(([lat, lng]) => ({ lat, lng }));
if (!points.length) {
  console.error('Give at least one point as "lat,lng".');
  process.exit(1);
}
const file = await prepare(boxAround(points, 550), process.argv.includes("--ship"), (t) => console.log(t));
console.log(`Stored ${file}`);
