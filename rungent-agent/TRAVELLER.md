# The Traveller

Rungent as a character who finds his own way through a real city. You give him a goal; he
decides how to get there, walks real streets, deals with what stands in his way, talks to
people, and remembers how it went. You can watch from behind him or through his own eyes.

He is not tied to the hunting game. The same character can be a game figure, a guide for
visitors or a walking marker on a map.

## Start

```bash
pnpm install          # the first time only
npm run traveller     # then open the address it prints
```

No keys are needed. Prague's centre comes with the code; any other city is looked up the
first time you send him there (about a minute) and kept.

He can also cross a whole city, up to 16 km in a straight line from stop to stop. See
[Long trips](#long-trips).

In the page: `1` behind him, `2` through his eyes, `3` from the side, `4` from above, `H`
hides the panels. The small picture in the corner always shows the other view.

**In the real street:** `npm run traveller:street` gives you a link for your phone. You stand
still, show the phone which house corner is which, and he walks past you or comes up to you in
the camera picture. How to do it, and what it cannot do yet: [AR-SWITCH.md](AR-SWITCH.md).

## What he does

| | |
|---|---|
| **Travels** | On foot, by bicycle or by car, and he chooses which. He walks to the car, drives on the road, parks, and walks the rest. |
| **Stays on the ground** | Heights come from measured terrain. He uses steps, bridges, ramps and passages, and never walks through a house. In Czech towns he knows every kerb and keeps to the real pavement; see [Pavements](#pavements). Where a road has none he keeps to its edge until the next one begins. |
| **Drives like a driver** | Keeps to his lane and to one-way streets, slows down before a corner and takes it as wide as a real car has to, eases off for people who cross, and passes parked cars with some air. If the road is closed he backs out to the last corner, turns round in three goes, parks somewhere else, or pulls over and walks. A bicycle he turns round by hand, and he gets off and pushes it past what he cannot ride round, walking on the side where there is room. |
| **Gets past things** | Steps over, vaults, climbs, jumps, ducks, squeezes past, says "excuse me", waits, or takes another street. |
| **Behaves in traffic** | Waits at lights and kerbs, steps aside for a car, walks round people. Drivers stop for him and make room when he backs up or turns round, and he does the same for them. In front of a closed road the whole queue sorts itself out. |
| **Recognises others** | Guesses from looks and behaviour whether somebody is a passer-by, a hunter or another agent, and can be wrong. |
| **Deals with people** | Turns to whoever holds out a gift, takes it and carries it, reacts when somebody denounces him, greets those he knows. Another agent stops to talk, and the two tell each other what stands in the way on which street. |
| **Understands errands** | "Pick up the parcel at the Powder Tower and bring it to Charles Bridge by six." Several stops and a time limit, in English or Czech, also without Claude. A name means the place near him, and "buy a coffee" means the nearest café. He says whether he will make it, and when time gets short he hurries or takes the quicker way. |
| **Changes** | Clothes (street, courier, tourist, sport, office, tactical) and manner (stroll, courier, tourist, athlete). |
| **Talks** | Speech bubbles and a voice in the browser. He can phone people; see [Phone calls](#phone-calls). |
| **Remembers** | Places that cost time, people he met, how fast he is, and what his body can do. |

## How it works

```
open map + measured ground          area.ts, osm.ts, terrain.ts, navgraph.ts, paving.ts, kerbs.ts
        ↓
a plan: which way, by what          planner.ts, walkpath.ts, sides.ts, cornering.ts
        ↓
a step, twenty times a second       traveller.ts, traffic.ts, turning.ts, wheeling.ts, life.ts
        ↓
what he sees and who that is        perception.ts
        ↓
a question with real options        mind.ts  ← instinct, or Claude (brain.ts)
        ↓
how it turned out                   memory.ts
```

**The model chooses what, never where.** Every choice is a question with a short list of
things that are possible at that spot, each with its expected time, risk and effort. Claude
may pick one and say why. It cannot invent a place, a move or a position, so a bad answer can
never put him inside a wall. His own instinct answers at once if Claude is slow, unavailable
or not configured.

The character lives on the server. The page only shows him, so everybody who opens it sees
the same walk. If a mistake in the code ever trips him up, he stops where he is, says so, and
can be sent on again.

| Folder | What is in it |
|---|---|
| [services/rungent-ai/src/traveller](../services/rungent-ai/src/traveller) | The character himself. No network, no clock of its own: the same code runs live, in tests and in practice. |
| [services/api/src/traveller](../services/api/src/traveller) | Map and ground data, the live session, Claude, the phone, his memory on disk, practice. |
| [apps/web/src/traveller](../apps/web/src/traveller) | The page: the drawn city, Google's photos, his body and how it moves, the panels. |

### If you change something

- **The ground.** `paving.ts` presses the streets into the measured terrain, and both the
  walking and the drawing use the result. Change it there and nowhere else, or his feet leave
  the ground.
- **How long a move takes.** `moves.ts` holds the timing the server and the page share, such
  as when the car door is open. The poses are in `stage/motion.ts`, and getting in and out of
  the car in `stage/carseat.ts`.
- **What he may choose.** Every question is built in `traveller.ts` as a list of options with
  expected time, risk and effort. A new way past an obstacle goes into `MOVES` in `moves.ts`.
  Instinct and Claude pick from the same list, so neither needs to be taught separately.
- **Tests.** `npm test` in each of the three folders. They need no network and no keys.

## Pavements

OpenStreetMap draws a street as one line and often does not say whether it has a pavement. In
Czechia the regions keep a technical map with every kerb in it, and the survey office ČÚZK
shows all of them as one public plan. When a Czech town is loaded, `kerbs.ts` in the server
folder reads that plan across every street, every two metres: how far the roadway reaches to
the left and to the right, and where the pavement runs.

From that he knows which side of a street he can walk on, where he has to cross, and how wide
the road is for a car. The page draws the roads and pavements where they really are.

Measured on 1 January 2027 in a Czech town of 18 km², by comparing random walks with the same
plan: along streets he is on a pavement 82 % of the way instead of 34 %, and on the roadway
13 % instead of 57 %. What is left are streets without a pavement, and crossings.

- **Where it works:** in every Czech town you send him to for the first time, and on long
  trips. The centre of Prague that comes with the code goes by OpenStreetMap as before: there
  the map has the pavements already, and measuring them changed nothing. Places that were
  stored before this was built stay as they are, too. `npx tsx src/traveller/prepare.ts
  --heights` in `services/api` measures all stored places again.
- **Elsewhere, or when that server is down,** he goes by OpenStreetMap alone.
- It adds about 10 seconds to the first visit of a town, and up to 30 to a long trip.

## Long trips

A trip of more than about 3 km would need too much map at once. So the server loads only a
strip of city along the way, about 250 to 300 m to each side, and the page draws only what is
around him: it fetches the next streets while he drives towards them and lets go of those he
has left behind.

- **How far:** 16 km in a straight line, all stops together, and at most 34 km² of city. For
  more he says so, and you send him there in two parts.
- **The first time** a strip takes half a minute to a few minutes to load, depending on how
  busy the public map servers are. The page says what it is waiting for. It is kept in
  `services/api/.data/traveller/tiles`, so the next trip through the same streets does not
  have to wait for those servers.
- **On foot** he goes further than 8 km only if you tell him to walk.
- **The strip is not the plan.** The public route planner of OpenStreetMap is asked roughly
  which way such a trip goes, and that decides which streets are loaded. Every turn is still
  his own decision on his own map. If the planner does not answer, he gets a wider strip
  straight ahead.
- **No tunnels.** He takes the streets above or around them.

Tried from start to finish in the simulation on 27 December 2026. He arrived every time, without
a jump and without a step in height. "Minutes" are his minutes; the simulation ran faster.

| Trip | How | Distance | Minutes |
|---|---|---|---|
| Prague, Old Town Square to Budějovická | car | 6.2 km | 20 |
| The same | bicycle | 5.9 km | 28 |
| Prague, west to east | car | 15.5 km | 32 |
| Prague, north to south | car | 15.7 km | 30 |
| Prague Castle to Budějovická | on foot | 7.1 km | 108 |
| Barcelona, Sants to Badalona | car | 15.5 km | 41 |

Loading takes longest where the map knows most: the strip through Barcelona has 72,000 houses
and takes about 20 seconds even when it is already on the disk.

| Folder or file | What it does for long trips |
|---|---|
| `strip.ts`, `tiles.ts`, `course.ts` in the server folder | Which squares of the city a trip needs, fetching and keeping them |
| `scene.ts` in the server folder | Cuts the drawing into pieces of 384 m |
| `stage/city.ts` in the page folder | Builds the pieces around him, a few milliseconds per picture |

## Two ways to see the city

- **Drawn city** (always available). House outlines, streets, steps, trees, lamps and benches
  are real, from OpenStreetMap; in Czechia house heights, kerbs and pavements are measured too. Colours and
  windows are made up.
- **Google's photos** (needs `VITE_GOOGLE_MAPS_API_KEY`, and the key only accepts
  `http://localhost:5173`). Uses the `gmp-map-3d` element. Under arches the page switches to
  the drawn city, because Google lifts the camera onto the roof there. On narrow steps his
  feet can be up to half a metre off in the photos; on streets it is about 10 cm.

Every page view with Google's photos counts as one or two map loads on the owner's account.

## Learning

He starts with beliefs about himself that are too confident and corrects them by trying. A
lesson is never just a sentence: it is a number that the planner and the instinct read the
next time.

- **His body:** the chance that he manages a wall of this height, a gap of this width.
- **His pace:** level, uphill, downhill, stairs, cobbles.
- **Places:** what cost him time where, and which way is closed for how long.
- **People:** who helped him and who denounced him.

`trained.json` holds what he learned in practice, without any places or people. A new
traveller starts with it. "Forget everything" in the page makes him a real beginner again, so
you can watch him learn.

### Practice

```bash
cd services/api
npm run traveller:practice                                   # a short lesson and a small exam
npm run traveller:prepare -- 48.2084,16.3731                 # fetch another city for the exam
npm run traveller:practice -- --exercises 1000 --exam 720 --away 48.2084,16.3731 --save
```

He is put in front of one obstacle after the other in real streets where the way round is
long. The exam then uses obstacles he has never seen, in a city he has never been to.

After practising on 1000 obstacles and 100 walks in Prague, examined on 720 obstacles in
Vienna (26 December 2026):

| Practised on | Attempts that fail | Attempts per 10 obstacles | Wrong about his own chances by | Time per obstacle |
|---|---|---|---|---|
| nothing, a beginner | 25 % | 7.1 | 14 points | 64 s |
| 10 obstacles | 17 % | 6.1 | 10 points | 64 s |
| 100 | 21 % | 6.5 | 11 points | 64 s |
| 300 | 19 % | 6.4 | 7 points | 65 s |
| 1000 | 13 % | 6.0 | 4 points | 64 s |
| *if he knew his body exactly* | *13 %* | *6.1* | *0* | *63 s* |

He got to his destination every time, also as a beginner. With practice he fails half as
often, which is as good as somebody who knows this body exactly. He also judges himself well:
he believed he could climb 2.75 m and jump over 2.70 m, and now says 2.32 m and 2.09 m, where
the body really manages 2.35 m and 2.10 m. He does **not** get faster.

Use an exam of this size if you compare versions. With only 180 obstacles the share of failed
attempts moves by several points from one exam to the next.

What this does and does not show:

- The body he practises with is made up. The numbers say how well he gets to know *that*
  body, not what a person of flesh and blood can do.
- It is learning by experience, not a neural network. Every choice he makes is written to
  `decisions.jsonl` with its options and its outcome. That file is the raw material if you
  want to fine-tune a small open model later. Leave out the rows marked `"by":"claude"`:
  Anthropic does not allow its answers to train competing models.

## Data and what you may do with it

| Data | Used for | Licence and credit |
|---|---|---|
| OpenStreetMap | Streets, houses, everything on them | ODbL, "© OpenStreetMap contributors" |
| routing.openstreetmap.de | Only on long trips: roughly which way it goes. It is told the stops, nothing else | Same data and credit. A free service for light use, so not for a launch with many users |
| ČÚZK DMR 5G and DMP 1G | Ground, bridges and roofs in Czechia | "Terrain: ČÚZK". Their page names CC BY 4.0 for ZABAGED®, not for these two by name: ask them before a commercial launch |
| Technical map of the Czech regions, through ČÚZK | Kerbs and pavements in Czechia | Public part: free for any use, without login. Credited as "technical map of the Czech regions, © ČÚZK" in the page |
| AWS Terrain Tiles | Ground elsewhere | Credit list shown in the page |
| Polyfork models | Car and bicycle | CC BY 4.0, credited in the page |
| Google Maps | Only to look at | Not stored, not learned from, not used in any test |

Google's terms forbid using their maps to train or test AI and forbid keeping them. So
everything he knows and learns comes from the open data and his own walks. Keep it that way.

## Phone calls

He can ring somebody, for example to say that he has arrived. Tell him "Walk to the Estates
Theatre and call me when you are there" and give him the number in the phone card.

A call is only a rehearsal on the screen unless all three are true: a phone service is set
up, the number is in `PHONE_ALLOWED_NUMBERS`, and the person at the screen has confirmed it.
The keys go into `services/api/.env`; [.env.example](../services/api/.env.example) explains
each of them.

| Service | What he can do with it | Where it phones |
|---|---|---|
| [CALL-E](https://www.heycall-e.com) | He talks with the person and understands the answer. CALL-E records its calls, so tell whoever you have rung | 22 countries, among them Spain, Germany, Poland, the UK and the USA. **Not the Czech Republic** |
| [Twilio](https://www.twilio.com) | He says his message twice and hangs up. He cannot hear an answer | Almost everywhere, also the Czech Republic |

If both are set up, CALL-E is asked first. Twilio gets the call only after a clear no, so
nobody is rung twice. He makes at most six calls an hour.

**Tried so far (26 December 2026):** one real attempt, to a Czech number. He walked to the
theatre and took out his phone, and CALL-E declined because of the country. No real call has
come through yet. Twilio is tested only against a stand-in, not against the real service.

## Addresses

All under `/traveller/` on the API server.

| | |
|---|---|
| `GET stream` | Everything that happens, live (server-sent events) |
| `GET scene?piece=2,5` | One piece of the city he is in. `hello` in the stream says how many there are |
| `GET scene?near=lat,lng&r=300` | Only what is near that spot |
| `GET places?q=` | Places by name, first around him, then anywhere |
| `POST tell {text}` | An errand in plain words |
| `POST go {to, from?, by?, deadlineS?, tasks?}` | An errand in fields; places by name or as coordinates, the time limit in seconds from now |
| `POST obstacle {kind, aheadM}` | Put something in his way: `low_wall`, `high_wall`, `locked_gate`, `roadworks`, `scaffold`, `crowd`, `van`, `puddle`, `chain` |
| `POST gift`, `denounce`, `company`, `player` | Other people: give him something, denounce him, send somebody along, take part yourself. With the `id` of somebody who takes part (`player`), the gift comes out of that person's hand |
| `POST clothes`, `style`, `place`, `stop`, `speed`, `forget` | Change him, move him, stop him, speed up time, make him forget |
| `POST call`, `GET call?key=` | The phone |
| `POST street {lat, lng}` | Somebody watches from here through a phone: gets the right piece of the map ready |
| `POST pass {id, lat, lng, meet?}` | He walks past the person with this `id` at this spot, or with `meet` comes up to them |

Settings are explained in [services/api/.env.example](../services/api/.env.example).

## Rules this keeps

- A real player shows up to others only within 45 m of him, and only as "Player". Where they
  stand is not written to his memory, and he never calls a real player a hunter by name.
- He never touches money.
- Phone numbers are not kept. What was said on the phone is shown only to the person who
  asked for the call.

## Not done yet

- Hiding from hunters. He recognises them and can keep his distance, but he does not play
  hide and seek.
- People, traffic and obstacles are simulated. He does not see real people through a camera.
- Through a phone's camera he can be watched from one spot only, and that has not been tried
  in a real street yet. Walking beside him needs an app; see [AR-SWITCH.md](AR-SWITCH.md).
- He is not connected to the on-chain agent (id 11037). His skills and his decision log are
  the natural things to commit there.
- Google's photos were only tested in an automated browser on one computer, with one key.
- Small things you may notice: the parcel cannot be seen lying on the ground before he picks it up; about one walk in five
  crosses a line that the map calls a fence; on a few squares he takes a small detour because
  their entrances are not all joined.
