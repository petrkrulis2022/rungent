# AR switch: Rungent on the real street

How Rungent gets from the map on the screen into the real street, seen through a phone's
camera: what stays as it is, what is built, what is still missing, and how we will know that
it works.

**Where it stands (27 December 2026):** test 1 is built and can be tried outside. So far it
has only met a make-believe phone on this computer, whose camera filmed our own drawn Prague.
No real phone and no real street yet. Tests 2 and 3 are plans; what they say was checked
against the providers' documentation.

## In short

- **Same mind, same map, another picture.** He knows the streets, houses, walls and heights
  exactly as he does now. The phone just doesn't draw them. It draws him, his car, his
  bicycle, hunters and other AR objects over the camera picture.
- **The hard part is the phone, not Rungent.** It has to know where it is and where it
  points. If it is wrong by two metres, he walks two metres beside the pavement.
- **Three tests, from easy to hard:** you stand still and he walks past; you walk with him;
  he notices real people and cars.

## What stays and what changes

| | Today | In AR |
|---|---|---|
| His mind, memory, route and decisions | on the server | the same |
| Streets, houses, walls, ground heights | known and drawn | known, **not drawn** |
| Houses in front of him | hide him | the same, as invisible shapes. This already works when the demo shows Google's photos |
| His shadow on the ground | drawn | the same, also already works over the photos |
| Rungent, clothes, car, bicycle, obstacles, hunters, other agents | drawn | drawn |
| Simulated passers-by and traffic | drawn, and he avoids them | **switched off**, or he would step aside for people nobody can see |
| You, holding the phone | can join his world as a real person | the same: he notices you and walks round you |

## What is built and what is missing

| # | What | Needed for | State |
|---|---|---|---|
| 1 | **Camera view:** the camera picture below, Rungent on top, in the light of the place | test 1 | built |
| 2 | **Lining up:** lines on the house corners he knows, which you pull onto the real ones | test 1 | built |
| 3 | **A lock on the server:** the phone gets in only with a secret link, and may only watch him, call him and stop him. Phone calls, his memory and the keys stay out of reach | test 1 | built |
| 4 | **A lighter city for the phone:** only what is within 300 m, 0.2 MB instead of 2.4 MB | test 1 | built |
| 5 | **The real sun:** shadows fall the way the real ones do at that hour | test 1 | built |
| 6 | **Exact position while walking:** Google compares the camera picture with Street View and says where the phone is | test 2 | missing |
| 7 | **A real phone app** around it, because this positioning is not available to our web page | test 2 | missing |
| 8 | **Real people cover him** when they walk in front of him | test 2 or 3 | missing |
| 9 | **Real people and cars reach his mind:** the phone recognises them and reports where they are | test 3 | missing |

## Test 1: you stand still, he walks past

A web page in the phone's browser. No app, no Google, no exact GPS needed.

### At home

1. Once: `sudo ngrok update`. The installed version is too old for ngrok's free accounts.
2. `npm run traveller:street`. It builds the page for the phone, opens a public address and
   shows a square code with the link. Leave it running, and the computer awake.
3. Open the link on the phone while you are still at home, and tap **Start the camera**. If it
   asks for camera, motion and location, allow all three. Now you know that it works.

Any town will do whose houses are on OpenStreetMap. The map of a new place loads by itself when
the page opens there: that took 6 seconds in Valencia, 10 in Barcelona and 72 in Vienna. Czech
towns are the best choice: there the heights of houses and every kerb are measured, so he keeps
to the real pavement.

The link is good until you stop the program. Whoever has it can call him and stop him, so
don't post it anywhere.

### In the street

1. **Stand where you see several house corners** and stay on that spot. You may lean on a
   wall.
2. **Show on the small map where you stand.** One or two steps off is fine.
3. **Push the lines onto the houses.** Look along the street and slide a finger left or right
   until they fit roughly, then tap **Fits roughly**.
4. **Pull the yellow line onto its house corner.** Three or four times; the page says where to
   turn for the next one. While you hold a line, the picture stands still. If a line sits on
   its corner already, hold it for a moment. If you can't find the corner, tap **I can't see
   that corner** and you get another one.
5. **Check:** the next yellow line should sit on its corner by itself. If it does not, pull it
   as well. If a line went to the wrong house, the page notices, asks for one more and then
   leaves the wrong one out. It turns red; you can simply go on.
6. Tap **Walk past me** or **Come to me**. It can take up to a minute until he appears. He
   says hello when he is near, on a wide square also from a few metres further away, and
   "See you!" when he goes on.

If it is sunny, tap the sun at the top right: then he throws a shadow. If after a while he
seems to stand beside the pavement, tap the picture and pull one line back onto its corner:
the phone's sense of direction creeps a little.

### What it cannot do yet

- You have to stay where you are. A few steps already count.
- Houses hide him. Trees, lamps, parked cars and people don't.
- He sees no real people, cars or traffic lights. He crosses by the map and by lights that
  exist only in the simulation. He is a picture; nobody will brake for him.

### It works if

- the lines stay on the houses for three minutes, within about half a metre at 20 m;
- his feet stand on the pavement when he is 5, 10 and 20 m away;
- he disappears behind the right corner, within about half a metre;
- it runs smoothly (30 pictures a second or more).

Please make a screen recording: from that we can measure all four.

### What was measured without a street

No real phone and no real street yet. A simulated phone filmed the drawn city instead, with a
trembling hand, a spot on the map that was 2 to 6 m wrong, a compass up to 34° off, and a
camera picture about a tenth of a second late. A script did what the page says.

| Where | Wrong spot at first | After lining up | He appears beside his true place: middle value / 9 of 10 pictures |
|---|---|---|---|
| Old Town Square, three times | 4.6 m | 0.54 to 0.62 m | 28 to 40 / 39 to 46 cm |
| Old Town Square, put right again after the sensors had crept by 4° | 5.7 m | 0.22 m | 15 / 17 cm |
| Karlova, a narrow street with a bend | 4.0 m | 0.02 m | 31 / 51 cm |
| Celetná, with the back against a wall | 1.1 m | 0.08 m | 18 / 24 cm |
| Celetná, phone held sideways | 2.0 m | 0.08 m | 15 / 29 cm |
| Mostecká, "Come to me" | 4.3 m | 0.30 m | 39 / 50 cm |
| Nerudova, steep, compass 34° off | 2.6 m | 0.27 m | 24 / 53 cm |

He disappeared behind the right corners in all of them. A script needed 34 to 55 seconds from
opening the page until everything was lined up. People will need longer.

**When people make mistakes** (300 places in the Old Town, calculated with the page's own code):

- Nobody slips: he appears 23 cm beside his place, 12 m away; in nine of ten line-ups under
  42 cm. At about one place in thirty the page cannot be sure, mostly because too few house
  corners are in sight.
- The very first line goes to the wrong house: at 285 of the 300 places the page still ends
  with "It fits". One in twenty of all ends more than 1.2 m wrong. Before 27 December it was
  one in nine, because the page then blamed the right lines and kept the wrong one.
- Every third line goes to a wrong house: one in ten ends more than 1.2 m wrong. It was one in
  four.

**When you lean on a wall** (210 places in the Old Town, calculated): 189 could be lined up.
At four of those the page first believed that you stood inside the house, and at three the wall
then hid him nearly everywhere. Now it moves you in front of the wall, and that is gone.

**Does he really come past?** 245 walks past somebody in Prague, Barcelona, Madrid and Málaga,
calculated: he came past and said hello every time, usually at 1.2 to 1.5 m. The furthest was
9.5 m, on a wide square.

**In a smaller Czech town** (1 January 2027): the same make-believe phone was lined up to within
10 to 25 cm at three places. At one of them he was filmed coming past: 1.25 m away, and 12 cm
beside his true place (9 of 10 pictures: 16 cm). Of 2,635 quiet spots in that town, 97 % have
enough house corners in sight. In 180 calculated walks past somebody on a pavement he came by at
1.0 m (middle value); nine times he stayed more than 4 m away, mostly where that person stood at
the edge of a road without a pavement on that side.

**Not known before a real try:** how fast a real phone draws all this, how well its sensors
keep the direction, and how exactly the houses on the map match those in your street.

## Test 2: you walk with him

A phone app that uses Google's camera positioning (ARCore Geospatial).

1. **Measure first, without him.** The app shows how exact it believes it is. We compare that
   with house corners whose position we know.
2. Then he appears, and you walk beside or behind him for about 100 m.
3. While the position is poor, the app hides him and says so. A figure that slides through a
   wall is worse than no figure.

**It works if** the phone is within 1 m and 2 degrees for most of the walk, and he stays on
the pavement without jumping. For comparison: 3 degrees wrong already means 1 m to the side
at a distance of 20 m. Google's pages give no figure for how exact it is, so only this test
will tell us.

**One decision to make then: who draws him in the app?**

| Way | Good | Bad |
|---|---|---|
| **A. Our own picture as a see-through layer over the camera** (start with this) | he moves exactly as today | he may lag a moment behind when you turn the phone; real people don't cover him by themselves |
| **B. The AR library draws a model file of him** | real people can cover him | only ready-made movements: no feet placed on each step, no reaching for things |
| **C. Our own drawing inside the app** | both | the most work |

## Test 3: he notices real people and cars

The phone recognises people, cars, road and pavement in the camera picture and sends only
"a person stands here" to the server, never the picture. He then treats them like the
simulated ones today: steps aside, waits, or crosses the street.

Two honest limits:
- He knows only what a camera sees. Round the corner there is just the map.
- Real drivers don't see him. Walking and cycling will look right long before driving does.

**It works if** he makes room for a real passer-by in at least 8 of 10 tries.

## What we need from you

**For test 1**
- [ ] **The street.** Quiet, with a pavement and houses on at least one side, in any town. For
      test 2 it also needs Google Street View.
- [ ] **The phone:** exact model and system version. The older field-test notes are for an
      iPhone.
- [ ] **`sudo ngrok update`**, once, on this computer. The phone has to reach it from outside,
      and the installed version (3.22.1) is refused.
- [ ] **A second person** who watches the traffic while you look at the phone.

**For test 2 as well**
- [ ] **iPhone:** a paid Apple Developer account. Without one, an app has to be installed
      with Apple's Xcode and stops working after 7 days. **Android:** nothing; the app is
      installed from a link. Borrowing an Android phone is the cheapest way to try.
- [ ] **A Google Cloud key** with the ARCore API switched on. Please don't send it in a chat,
      and never put it into `space/app.json`: that file is public on GitHub.

## Rules to keep

- **Google has to be named.** While the positioning is used, the app must show: "To power
  this session, Google will process sensor data (e.g., camera and location)." with a "Learn
  more" link. It also needs a notice that it uses Google Play Services for AR.
- **Not for children, and no copy of Google.** The terms forbid services made for children,
  and copies of Google's own products such as Live View, the walking arrows in Google Maps.
  Remember that for the tourist guide.
- **Camera pictures of other people are not stored or sent to our server.** Only positions,
  without names.
- **He never leads anybody onto the road**, and the screen says "look around you".
- **Google's data is not used to teach him.** His map and heights stay open data.
- Before this is sold: have the terms checked. Google's AR terms say nothing about using
  them together with another map, and we did not find an answer elsewhere.

## What can go wrong

| Risk | What you would see | What we do |
|---|---|---|
| Position or direction is off | he walks in a wall or beside the pavement | lining up by hand with a check at the end (test 1), Google's positioning (test 2), hide him while it is poor |
| Height is off | he floats or sinks | count his height from the ground you stand on, never from GPS |
| The map is out of date | he walks through a scaffold | walk the street first; obstacles can already be placed by hand |
| The phone is too slow or gets hot | the picture stutters | less city, less detail |
| Bright sun, dusk | he looks pasted on | real sun direction, brightness and tint taken from the camera |
| No signal | he freezes | short tests in a place with good signal |

## For whoever builds it

**Where things are**

| What | Where |
|---|---|
| World, walls, simulated people | `services/rungent-ai/src/traveller/` (`world.ts`, `walls.ts`, `life.ts`) |
| No simulated people and traffic | `new Traveller(world, { life: QUIET })`; `QUIET` is in `life.ts` |
| A real person in his world | `POST /traveller/player` with `id`, `role`, `lat`, `lng`, `headingDeg` |
| Position stream, city, commands | `GET /traveller/stream`, `GET /traveller/scene`, `services/api/src/traveller/routes.ts` |
| Preparing another street | `services/api/src/traveller/prepare.ts "lat,lng" "lat,lng"` |
| Invisible houses and shadow | `Town` in `apps/web/src/traveller/ar/overlay.ts` |
| Camera and views | `apps/web/src/traveller/stage/rig.ts`; the light direction is `SUN_DIR` in `sky.ts` |
| The figure and how he moves | `stage/human.ts`, `stage/motion.ts` (three.js, posed bone by bone) |
| **Test 1, the page** | `apps/web/src/traveller/ar/`: `StreetApp.tsx` (the steps), `phone.ts` (camera, motion, compass), `smallmap.ts`, `lineup.ts` (the lines), `pose.ts` (from pulled corners to position, direction and angle of view), `sync.ts` (how late the camera picture is), `overlay.ts` (what is drawn) |
| **Test 1, the start** | `scripts/traveller.mjs --street`, `scripts/tunnel.mjs` (ngrok), `scripts/qr.mjs`; the page is built with `apps/web/vite.street.config.ts`, which sees no `.env` |
| **Test 1, the lock** | `services/api/src/traveller/gate.ts`, a port of its own (8790). Only this port gets a public address, never the page for the computer (5173) or the server (8787) |
| **Test 1, his walk** | `passing.ts` in his core finds a way past somebody that begins and ends out of sight; `POST /traveller/pass` starts it |
| The phone app | `space/` (Expo, ViroReact 3.0.3). It runs in iPhone Safari today; a native build has not been made |

**Things that are easy to get wrong**

- Coordinates are metres: x east, y up, z **south**. `world.map.frame` turns them into
  latitude and longitude and back.
- Our heights are above sea level. Google's AR heights are above the WGS84 ellipsoid, which
  is about 45 m more in Prague. Mix them and he is 45 m off. Use heights relative to the
  ground.
- An iPhone gives motion only over HTTPS and only after a tap.
- The angle of view of the phone's camera is not known in a web page. Lining up finds it
  too, and the page remembers it for the next time.
- Somebody who leans on a wall can stand inside the house on the map, and then the wall hides
  everything from them. `inTheOpen` in `geo.ts` moves them in front of it: on the server
  (`outside` in `world.ts`) and in the lining up (`fit` in `lineup.ts`).
- Of three pulled lines any two agree, so three cannot tell which one is wrong. That is why
  `agreeing` in `pose.ts` forgets none of them and weighs all again after every pull. As long
  as two answers are left that would put him in different places, the page asks for the corner
  that tells them apart and blames nobody.
- Camera pictures arrive about a tenth of a second late, and every phone is different. Drawn
  without that, he swims when the phone turns. `sync.ts` measures it from the picture itself.
- Data for the phone, measured: 0.4 KB per update without simulated people and cars, 5.6 KB
  with them, about 13 updates a second. That makes under 1 MB a minute without them and
  about 5 MB with them.

**What the AR library offers** (ViroReact, only in a native app)

- `getCameraGeospatialPose()`: latitude, longitude, height, direction, and how exact each is.
  Needs `provider: "arcore"` and a key with the ARCore API.
- `checkVPSAvailability(lat, lng)`: whether Google's positioning works at a place. Check the
  test street with it first.
- `occlusionMode: "peopleOnly"` or `"depthBased"`: real people or things cover him. We found
  the setting in the library, but no page that says which phones support it.
- Recognition of road, sidewalk, building, vehicle and person: outdoors only, and not on
  every phone.
- Posing single bones is not documented. That is why way B above only has ready-made
  movements.

**Sources**

- [Google: ARCore Geospatial](https://developers.google.com/ar/develop/geospatial),
  [depth](https://developers.google.com/ar/develop/depth),
  [recognition of road, people and cars](https://developers.google.com/ar/develop/scene-semantics)
- [Google: AR terms](https://developers.google.com/ar/develop/terms),
  [what users must be told](https://developers.google.com/ar/develop/privacy-requirements),
  [supported phones](https://developers.google.com/ar/devices)
- [ViroReact: geospatial](https://viro-community.readme.io/docs/geospatial),
  [set-up of the provider](https://viro-community.readme.io/docs/provider-setup),
  [web version](https://viro-community.readme.io/docs/web-setup-guide)
- [Expo: installing an app from a link](https://docs.expo.dev/build/internal-distribution/)
