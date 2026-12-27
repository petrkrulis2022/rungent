# Rungent: Product Requirements Document

3 December 2026. Exported from the shared Claude doc, which stays the editable copy. Its three diagrams are redrawn here in Mermaid.

## Summary

Rungent is an AI character that lives on real city streets. It thinks, decides and moves through the real world, and people see it through a phone camera in augmented reality (AR).

It is built as one reusable agent with an on-chain identity (ERC-8004), its own wallet, memory and skills. That lets other AR games and travel apps host it, not just ours.

**Rundown** is the flagship: a street-chase game where hunters track Rungent down on foot.

**The near-term goal is a fundraise, won with a live demo.** An investor drops a pin, and Rungent appears on real streets nearby for them to catch.

**The long-term business is trained characters.** Characters that have learned to read and move through real places will be licensed to the next wave of AR games, once AR glasses are good enough.

**Status on 3 December 2026 (updated):**

- **Working:** the backend, street routing, terrain elevation and the decision brain.
- **Partly working:** the mobile AR client runs on an iPhone but has not yet shown Rungent on screen.
- **Built:** ERC-8004 agent identity registered on Base Sepolia (agentId: 11037). Every chase now records agent_id and skill versions; session result hash computed at end.
- **Designed, not built:** agent wallet, memory, skills improvement loop, and the token.

The detailed plans live in the repo: [PLAN.md](PLAN.md), [TOKEN.md](TOKEN.md) and [rungent-demo-scenarios.md](../rungent-demo-scenarios.md).

## Problem and opportunity

**Characters that feel alive are the most expensive part of modern games, and they don't scale to the real world.**

- **Animations:** hand-made animations grew from about 55,000 in GTA V to about 600,000 in GTA VI ([Seznam Zprávy, 22 Nov 2026](https://www.seznamzpravy.cz/clanek/ekonomika-byznys-trendy-analyzy-posledni-lidska-hra-je-nejdrazsi-v-dejinach-dalsi-uz-mozna-nikdy-nevznikne-320596)).
- **Background characters:** the single largest labour cost was the secondary characters who fill the city. Rockstar opened a new studio of writers just for them.
- **AR makes this harder.** In AR the "level" is any real street on Earth, and nobody can hand-author behaviour for every street.

**The opportunity:** a character that reads real places by itself, with no designer authoring each one:

- streets, terrain and buildings;
- rivers, stairs and walls;
- the people chasing it.

It decides what to do and moves the way a person would. It gets better with every encounter, and that improvement is an asset that can be licensed.

**Why phones now, glasses later.** We checked every AR-glasses candidate against what Rungent needs, and none qualifies yet:

| Device | Why it doesn't work for Rungent |
| --- | --- |
| Even Realities G2 | No camera |
| Meta Ray-Ban Display | 2D display only, with no 3D rendering API |
| Xreal glasses | Too dim to use in daylight |
| RayNeo X3 Pro | Battery too small for a walking session |
| Snap Specs | The closest fit: a real AR developer platform, but expensive and battery-limited |

Phones already have a camera, GPS, a compass and enough battery. The agent is built so that a glasses client is only a new viewer: the server and the agent don't change.

**Why an on-chain identity.** An agent whose history anyone can verify is worth more to the studios that would license it, and to the people who train it.

- ERC-8004 gives AI agents a standard on-chain identity, and about 2.37 million agents are registered ([agenteconomy.to](https://agenteconomy.to/erc-8004)).
- Only 3–15% of them, depending on the chain, have anything live behind them ([arXiv 2606.26028](https://arxiv.org/html/2606.26028v1)).
- A working agent with a verifiable track record of real-world chases would stand out.

## Goals, non-goals and success metrics

**The first goal is a demo that never fails in front of an investor. Everything else builds on it.**

### Goals

1. **Demo A is reliable.** An investor drops a pin and catches Rungent live. It works without the founder's laptop and starts indoors.
2. **Rungent is one agent:** one on-chain identity, its own wallet, persistent memory and versioned skills.
3. **It improves measurably.** Skill scores rise on a fixed benchmark, and each improvement is recorded on-chain.
4. **Others can deploy and train it.** People outside the team run it in their own places and earn points.
5. **Raise a round** as equity with a token warrant, using the demo and the on-chain track record.

### Non-goals (for now)

- AR glasses clients. Phones only, until a device has a camera, a 3D display API and a full day's battery.
- Learned motion. Movement stays authored: the 15-move rig. Only decisions are learned.
- Training our own AI model. Improvement lives in memory and skill versions; the model's weights don't change.
- A public token sale, or any token launch before the product, revenue and the EU legal work (MiCA).
- Storing raw data on-chain. Only hashes and identities go on-chain.
- Room-scale headset play (Quest, PICO). The one exception is a dated go/no-go decision on the PICO hackathon.

### Success metrics (proposed targets, to agree)

| Metric | Target | How it's measured |
| --- | --- | --- |
| Demo A success rate | 9 of 10 consecutive runs | From pin drop to Rungent visible in the camera, logged per run |
| Time to first sighting | Under 3 minutes after the pin drop | Server timestamps: spawn, then first in-range position |
| AR placement error outdoors | Under 15 m | Where the hunter sees Rungent vs where the server places it |
| Demo infrastructure | No laptop, no tunnel, database never pauses | Hosted API, paid or kept-awake database |
| Skill improvement | A validated promotion at least every 2 weeks once the loop runs | Promotions recorded on-chain |
| First gained skill | `world-perception` promoted and recorded on-chain | A validation result on-chain |
| Outside deployers | 20 deployers in 5 cities during the points phase | Distinct wallets with committed chases |
| Fundraise | Amount to be set | Closed round |

## Users and personas

**Seven kinds of user, in the order we serve them. The investor comes first because Demo A comes first.**

| Persona | Who | What they need | What they get |
| --- | --- | --- | --- |
| **Investor** | A VC partner in a meeting, often indoors | To understand the agent in minutes and feel it working, not read slides | Drops a pin, watches Rungent walk real streets, then steps outside to catch it |
| **Hunter** | A player with a phone, outdoors | A chase that is fair, readable and exciting; no app-store install for the demo | AR sightings, a trail to follow, USDC prizes for a catch |
| **Spectator** | Anyone remote: investors, friends, the press | To watch a chase without standing up | A live "through its eyes" view of Rungent's position, decisions and route |
| **Deployer (trainer)** | Someone running Rungent in their own city, park or event | A simple way to set up a chase, and credit for what Rungent learns there | Committed chases on-chain, points now, tokens later; can own a fork |
| **Validator** | An independent party with compute | A clear, repeatable benchmark to re-run | Fees for honest validation; their stake is lost for false results |
| **Licensee** | An AR game studio, a travel app, an event company | A trained character with a provable record, through an API or SDK | Usage-priced access to the base agent or a specialised fork |
| **Operator (us)** | The founding team | Visibility into every decision, cost control, a kill switch | Decision logs, dashboards, spending limits, an on-chain audit trail |

## Rundown: the game experience

**Rundown has six scenarios, each 90 seconds to 3 minutes long, and Demo A chains two of them for an investor meeting.** The full beat sheets are in [rungent-demo-scenarios.md](../rungent-demo-scenarios.md).

### Demo A: the investor flow

It starts indoors because GPS is about 50 m off inside a building and there's no street to run down.

1. **Drop a pin.** In the meeting, the investor drops a pin anywhere: their office or a city they care about.
2. **Spawn.** Rungent spawns about 120 m away on a street-snapped route, in under 10 seconds.
3. **Watch it think.** On the laptop, "Through Its Eyes" shows its view, its route and its decisions as they happen.
4. **Head outside.** The investor takes a phone (Safari, nothing to install) and walks outside. A compass arrow and "last seen" trail lead the way.
5. **See it.** Within 75 m, Rungent appears in the camera on the real street.
6. **Catch it.** Aim, hold the lock, close in. The server confirms the catch and pays testnet USDC, and the transaction is shown on-chain.
7. **See what it learned.** The session's result hash is committed on-chain, and the debrief appears in Rungent's memory.

### Scenarios

| # | Scenario | Length | What it proves | Status, 3 Dec 2026 |
| --- | --- | --- | --- | --- |
| 1 | **First Contact** | 90 s | There is a thing on my actual street: GPS anchoring, human-speed pathing, delayed pings | Web: works. Mobile: spawns and tracks, but has not yet shown the figure |
| 2 | **Takedown** | 2 min | Aim, hold-to-lock, collide-as-catch, server-validated outcome, wallet payout | Web: built |
| 3 | **Burn** | 3 min | Rungent is an agent, not a waypoint follower: it sees the hunter, hides, feints, drops decoys | Web: built and field-tested |
| 4 | **The Setup** | 2 min | Players profit from geography: place a bike or a jammer; Rungent decides whether to buy or avoid it | Web: built and field-tested |
| 5 | **The Stash** | 3 min | Role reversal: Rungent hunts the player's item (carried, placed or decoy) | Web: built and field-tested |
| 6 | **Through Its Eyes** | Live | The first-person view from Rungent; the only scenario playable from a chair | Web: built, shown on Google Street View pictures, because Google's photorealistic 3D tiles are blocked for this account in the EEA |

### Game requirements

- **GR-1** Spawning needs no setup and takes under 10 seconds anywhere on Earth. If street routing fails, fall back to a straight line with a notice; never fail to spawn.
- **GR-2** The server decides every outcome from its own copy of both positions. The client only requests.
- **GR-3** Hunters see Rungent's position only as delayed pings (currently 10 s), and in AR only within the engagement range (75 m).
- **GR-4** Out of range, the hunter gets a compass arrow toward the last ping and the distance to it.
- **GR-5** Rungent always moves at human speeds (walk 1.4 m/s, run 3.3 m/s, bike 6 m/s) and only along routed paths, never through buildings or water.
- **GR-6** In The Stash, a player can only be targeted inside a designated play area during an active window. Player positions are never shown to anyone else.
- **GR-7** In Burn, once Rungent has been seen it cannot hide for a guaranteed minimum (currently 8 s), and the camera stays open until the hunter closes it.
- **GR-8** Every scenario records each decision in the decision log, and from step 1b of the roadmap, each session is linked to the agent's id.

## The agent

**Rungent has five parts:** an ERC-8004 identity, its own wallet, three layers of memory, versioned skills, and an improvement loop. The loop keeps only the changes that score better.

### Decision brain

- **AG-1** The model returns only bounded intents: push, hide, feint, deploy decoy, switch mode. The simulator moves the body, so the model chooses *what*, never *where*.
- **AG-2** Every decision logs its inputs, the chosen intent, the model's raw output and the outcome.

### Identity

- **AG-3** There is one canonical Rungent, registered in the ERC-8004 Identity Registry as an NFT. Its owner is a wallet the founder controls (a hardware wallet or a Safe multisig), never the server's key.
- **AG-4** A registration file on IPFS holds:
  - name, description and image;
  - services: the spectator page now, an MCP or A2A endpoint later;
  - every skill, with its version.
- **AG-5** These on-chain metadata keys are set: `skillsRoot`, `memoryRoot`, `sessionsRoot`, and `parent` for forks.

### Wallet

- **AG-6** A dedicated Rungent wallet is linked as the agent's `agentWallet`, which requires that wallet's own signature. It replaces the shared operator key used today.
- **AG-7** The model never starts a transfer. Rules in server code trigger payouts: a verified catch, or an arrival.
- **AG-8** Before any mainnet funds, the wallet becomes a smart account with limits per payout and per day. Owner keys stay offline.

### Memory

- **AG-9 Episodes.** `decision_log` gains `agent_id`, `skill_versions` and the session's random seed.
- **AG-10 Place memory.** After each session, a debrief writes short lessons tagged with a map cell. When Rungent makes a decision, it gets the lessons for the cells around it.
- **AG-11 Anchoring.** A hash of the whole memory goes on-chain once a day as `memoryRoot`. Rungent's own data is published to IPFS; hunters' data never is.

### Skills

A skill is a name and a version, plus:

- what it changes: a prompt fragment, a set of parameters, or a code module;
- the benchmark that measures it;
- its score on that benchmark.

| Skill | State | What it does | Needs |
| --- | --- | --- | --- |
| `street-navigation` | Has it | Moves on real streets (Google Routes) | — |
| `terrain` | Has it | Ground elevation along every route | — |
| `evasion` | Has it | Hide, feint and decoy (Burn, Setup) | — |
| `locomotion` | Has it | Chooses among the 15 authored moves | The rig |
| `world-perception` | To gain | Reads OpenStreetMap buildings, water, bridges, steps and walls | — |
| `line-of-sight-and-cover` | To gain | Knows whether a hunter can see it, and where to hide | `world-perception` |
| `terrain-moves` | To gain | Steps mean upstairs, a wall means vault, a river means find the bridge | `world-perception`, rig |
| `city:<name>` | To gain | Earned per city once its place memory there passes a threshold | Place memory |
| `hunter-modelling` | To gain | Predicts where hunters will come from | Place memory |

### Improvement loop

Rungent keeps a change only if it scores better. Sessions flagged as staged demos are left out of training.

```mermaid
flowchart LR
  play["1 · Play<br/>demo, test or simulated chase<br/>writes episodes"] --> debrief["2 · Debrief<br/>writes place memory,<br/>proposes a skill change"]
  debrief --> bench["3 · Benchmark<br/>candidate vs current on<br/>the same seeded chases"]
  bench --> better{"Better by<br/>the margin?"}
  better -- yes --> promote["4 · Promote<br/>new skill version is used<br/>in the next chases"]
  better -- no --> discard["Discard<br/>keep current"]
  promote --> record["5 · Record on-chain<br/>hash and score in<br/>skillsRoot, validated"]
  record -- next chases use it --> play
```

A candidate that doesn't beat the current version is thrown away, and the current version keeps running.

- **AG-12** A skill version is promoted only if it beats the current version by a set margin across the benchmark, and breaks no hard rule.
- **AG-13** Benchmarks are statistical: N simulated chases with bot hunters, on fixed real-map areas, with seeded randomness. Model decisions are not deterministic, so results are scored within a tolerance.
- **AG-14** Each promotion writes the version's hash and score into `skillsRoot`, updates the registration file, and files a validation request.
- **AG-15** Sessions flagged as staged demos are left out of training. An investor catching it on purpose must not teach Rungent to get caught.

## World model and movement

**Today Rungent knows where the walkable paths are and how high the ground is. It does not yet see buildings, water or walls.** OpenStreetMap closes that gap.

### What exists

- Walking routes snapped to streets by the Google Routes API, with a straight-line fallback.
- Ground elevation for every route point from the Google Elevation API. The client refreshes its own elevation after moving 30 m.
- A server movement tick once per second. Rungent walks at 1.4 m/s, runs at 3.3 m/s and rides a bike at 6 m/s.
- Google Photorealistic 3D Tiles are blocked for this account in the EEA, so Through Its Eyes falls back to Street View pictures. The `gmp-map-3d` element does work for this account; [the Traveller](TRAVELLER.md) uses it.

### Requirements

- **WM-1** Movement stays decided by the server, once per second, along routed paths only.
- **WM-2** Every route point carries a ground elevation.
- **WM-3** For every play area, the perception layer loads these OpenStreetMap features within 500 m and caches them:
  - building outlines, with heights where tagged;
  - water and bridges;
  - steps, walls, fences and other barriers;
  - parks.
- **WM-4** Line of sight: is the straight line from hunter to Rungent blocked by a building outline? Start in 2D; add building heights later.
- **WM-5** Cover: candidate hiding spots come from the map (building corners, under bridges, inside parks) and are scored per situation.
- **WM-6** Terrain decides the move:
  - steps mean upstairs or downstairs;
  - a barrier means vault or climb;
  - water can only be crossed by a bridge.
- **WM-7** If OpenStreetMap data can't be loaded, Rungent falls back to route-only behaviour. It never fails to spawn.
- **WM-8** OpenStreetMap data is licensed under the ODbL. Show "© OpenStreetMap contributors" wherever map-derived data is shown, and keep any shared derived database open.

### Body and moves

- **BD-1** Movement comes from the procedural rig in [`rungent-rig/`](../rungent-rig/): 15 moves driven by per-joint rotation. Stand, walk, run, squat, kneel, crawl, jump, vault, box, guard, shoot, kick, upstairs, downstairs and climb.
- **BD-2** Web: load the rig's GLB file and rotate its named joints every frame. It replaces the current single-clip Mixamo model.
- **BD-3** Mobile: ViroReact can't reach a model's individual joints, so the figure is built from nested primitive shapes (hip to knee, shoulder to elbow) driven by the same pose functions.
- **BD-4** Which move plays is chosen from the intent and the terrain. Motion is authored, not learned.

## Clients and platforms

**Every client is only a viewer.** Rungent lives on the server, so a new device means a new screen, not a port. The mobile client proved this: it drove the same Rungent with zero server changes.

| Client | Stack | For whom | Status, 3 Dec 2026 |
| --- | --- | --- | --- |
| **Mobile AR** (`space/`) | Expo SDK 57, React Native 0.86, ViroReact 3.0.3; runs as a web page in iPhone Safari | Hunters, investors in Demo A | Camera, compass and tracking work on iPhone. Start flow, spawn, live position, compass arrow. Has not yet shown Rungent; the compass build is untested outside |
| **Web** (`apps/web`) | React, Vite, react-three-fiber | All six scenarios, the deployer screen, MetaMask | Works; field-tested on Burn, Setup and Stash |
| **Spectator** | Through Its Eyes, in the web client | Remote investors, content | Works, on Street View pictures instead of the blocked 3D tiles |
| **AR glasses** | Viewer only, same server | Later | Waiting for a device with a camera, a 3D API and enough battery. Snap Specs is the closest |

### Requirements

- **CL-1** Demo A needs nothing installed: the mobile client runs in Safari over HTTPS. Safari is the supported iOS browser; Brave refuses location.
- **CL-2** Permissions for motion and compass are requested from a user tap, as iOS requires.
- **CL-3** Clients ask for Rungent's position and pings once per second, and draw it in AR only within 75 m.
- **CL-4** Out of range, the screen shows "searching", plus a compass arrow and the distance to the last ping.
- **CL-5** No game logic runs on the client. It requests actions; the server decides.
- **CL-6** iPhone is the reference device. Android comes after Demo A.
- **CL-7** Native app-store builds (EAS) come after Demo A. The web build is enough for the demo.

### AR anchoring

- **AN-1** Real-world coordinates are converted to the AR scene relative to the phone's position. The scene is rotated by the compass heading, and the heading is smoothed.
- **AN-2** Height is used only when both the phone's altitude and Rungent's ground elevation are known. Otherwise Rungent is placed at ground level.
- **AN-3** Rotations are in degrees, which is what ViroReact expects.
- **AN-4** Outdoors, the gap between where the hunter sees Rungent and where the server places it should be under 15 m.
- **AN-5** The build must be cleared of cached settings on every build (`npm run build:web` uses `--clear`), or the phone runs with stale settings.

## On-chain architecture

**Everything is anchored on-chain; not everything is stored there.** Identities, skill versions, scores, settlements and one hash per session go on-chain. The raw data stays off-chain, and anyone can check it against those hashes.

Rungent lives on the server, and clients only view it. Dashed boxes are planned; solid boxes exist today.

```mermaid
flowchart TB
  subgraph clients["Clients · viewers only"]
    mobile["Mobile AR<br/>space/ · iPhone Safari"]
    web["Web client<br/>apps/web · scenarios, deployer"]
    spectator["Spectator<br/>Through Its Eyes"]
  end
  subgraph api["API and agent · services/api"]
    brain["Decision brain<br/>Claude picks bounded intents,<br/>never moves"]
    movement["Movement<br/>1 Hz along streets<br/>with elevation"]
    loop["Learning loop<br/>debrief, memory,<br/>benchmark, promote"]
  end
  maps["Map data<br/>Google Routes, Google Elevation,<br/>OpenStreetMap planned"]
  supa["Supabase · private<br/>sessions, decision log,<br/>memory, points, GPS traces"]
  ipfs["IPFS · public<br/>registration file and<br/>Rungent data, no hunter data"]
  subgraph chain["Chain · Ethereum Sepolia today, Base Sepolia next, Base mainnet later"]
    erc["ERC-8004<br/>identity NFT, wallet,<br/>reputation feedback"]
    val["Validation · ours<br/>score per skill version,<br/>0 to 100"]
    leg["LegCommit<br/>rules hash at start,<br/>result hash at end"]
    esc["PrizeEscrow<br/>USDC prizes, released<br/>by the server oracle"]
  end
  clients <-->|HTTP JSON, once per second| api
  maps --> api
  api --> supa
  api --> ipfs
  api -->|one hash per session, settlements, feedback| chain
  classDef planned stroke-dasharray: 5 5
  class loop,ipfs,val planned
```

Hunters' GPS traces stay in private Supabase storage; only Rungent's own data goes to IPFS, and only hashes and settlements reach the chain.

### Chain

**Base Sepolia now, Base mainnet later.** Today's contracts are on Ethereum Sepolia.

- The ERC-8004 registries have the same address on Ethereum Sepolia and Base Sepolia, so moving is mostly configuration.
- Base is cheap enough to write once per session, and USDC is native there.

### Contracts

| Contract | Owner | Role | State |
| --- | --- | --- | --- |
| ERC-8004 IdentityRegistry | Shared standard | Rungent's identity NFT, registration file and `agentWallet`. Base Sepolia `0x8004A818BFB912233c491871b3d84c89A494BD9e`, Base mainnet `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | Deployed ([list](https://github.com/erc-8004/erc-8004-contracts)) |
| ERC-8004 ReputationRegistry | Shared standard | Feedback from hunters after a chase. Base Sepolia `0x8004B663056A597Dffe9eCcC1965A193B7388713` | Deployed |
| Validation contract | Us | Implements the spec's `validationRequest` / `validationResponse`, with a score from 0 to 100 per skill version | To build: the official one isn't deployed yet |
| `LegCommit` | Us | Anyone commits a chase's rules hash and becomes its deployer. Gains a result hash at the end of each session | Built on Ethereum Sepolia; redeploy and extend |
| `PrizeEscrow` | Us | Holds USDC prizes; pays a catcher or Rungent's wallet on the oracle's word | Built on Ethereum Sepolia; the oracle is our server |
| Points root | Us | One hash of all points balances per day | To build |
| Token and staking | Us | See the token section | After the raise and legal review |

### Stored on-chain vs anchored

| Stored on-chain | Stored off-chain, with its hash on-chain |
| --- | --- |
| Rungent's identity, owner and wallet | Raw decision logs: one session holds hundreds of decisions |
| Registration file pointer; skills and versions | Place memories |
| Daily `skillsRoot`, `memoryRoot`, `sessionsRoot` | Benchmark runs and their evidence |
| Each session's rules hash at the start and result hash at the end | |
| Reputation feedback, validation scores, prize settlements | |

### Requirements

- **OC-1** No personal data on-chain. Hunters' GPS traces are personal data under GDPR, and nothing on a public chain can be deleted. Not even hashes that could be linked back to a person go on-chain.
- **OC-2** At most one transaction per session and one per day for the roots. No transaction per decision.
- **OC-3** Rungent's own data is published on IPFS, so anyone can check a record against its on-chain hash.
- **OC-4** Our pages count reputation feedback only from wallets that really took part in a session. The registry itself accepts feedback from anyone, and that feedback is cheap to fake ([arXiv 2606.26028](https://arxiv.org/html/2606.26028v1)).
- **OC-5** At first we validate our own skill versions, and we say so publicly. Independent validators who stake come with the token.
- **OC-6** The escrow oracle is a trusted server key for now, flagged in the contract. Replacing it is a mainnet requirement.

## Token and incentives

**People who deploy and train Rungent earn the token, and companies that use the trained character create demand for it by burning it.** Points come first, then an equity raise, then the token. The token name is a placeholder, $RUN. The full proposal is in [TOKEN.md](TOKEN.md).

### Who earns, who pays

| Role | Earns | Pays or stakes |
| --- | --- | --- |
| Deployer (trainer) | Rewards for validated contribution | Stakes $RUN to deploy |
| Hunter | USDC prizes, plus small $RUN rewards for verified sessions (open decision) | Nothing |
| Validator | Validation fees | Stakes $RUN; loses it for false results |
| Fork owner | A share of licence income for their fork | Fork registration fee |
| Licensee | — | Usage credits, created by burning $RUN |

### Rules

- **TK-1 Pay for measured improvement, not activity.** Paying per chase or per kilometre gets farmed with fake GPS, as happened to Helium's location rewards. Rewards are paid for:
  - **Coverage:** the first validated chases in a map cell Rungent doesn't know yet, shrinking for each further chase there.
  - **Contribution:** the sessions behind a promoted skill version share that period's pool, weighted by a quality score.
  - **Validation:** fees for re-running benchmarks.
- **TK-2 Anti-cheat:**
  - deployers stake to deploy;
  - rewards unlock over 30–90 days and can be taken back within that window;
  - device integrity checks (App Attest, Play Integrity);
  - GPS, motion sensors and camera tracking must agree;
  - caps per wallet, per map cell and per period.
- **TK-3 Burn and mint.** Usage is priced in fixed-dollar credits, and credits exist only by burning $RUN. Rewards mint new $RUN on a fixed, falling schedule. When usage burns more than rewards mint, supply shrinks.
- **TK-4 Forks.**
  - A deployer can fork Rungent as their own ERC-8004 agent, marked with `parent` metadata.
  - Improvements the fork proposes back are rewarded if they are validated and promoted.
  - Licence income is shared between the fork owner and the treasury.
- **TK-5 Prizes stay in USDC.**

### Allocation (starting point)

| Bucket | % | How it unlocks |
| --- | --- | --- |
| Training and coverage rewards | 40 | Minted over about 8 years, falling (for example, halving every 2 years) |
| Team | 18 | 1-year cliff, then 4-year vesting |
| Ecosystem and treasury | 17 | Grants, partners, validator start-up |
| Investors | 15 | 1-year cliff, then 2–3-year vesting |
| Early players and testers | 5 | At launch, from recorded points |
| Liquidity | 5 | At launch |

### Order and legal

1. **Points now.**
   - Non-transferable, stored in Supabase, with one hash committed on-chain each day.
   - People can start training immediately, and the reward rules get tested before money is involved.
2. **Equity raise:** a SAFE plus a token warrant. No public token sale.
3. **Token launch** only after all three:
   - real users;
   - licensing revenue or signed letters of intent;
   - a MiCA white paper.

Under MiCA, offering a token to the public needs a white paper notified to the national regulator; for a Czech issuer, that is the Czech National Bank. The "offered for free" exemption probably doesn't apply, because rewards are paid for location data, which is personal data. A crypto lawyer reviews this before anyone is publicly promised that points will convert to tokens ([MiCA white paper exemptions](https://www.micacryptoalliance.com/news/when-is-a-mica-white-paper-needed)).

## Non-functional requirements

**Two hard rules cannot be traded away:** a real person's location is never published, and the model never touches money. Everything else here is a target we tune.

| ID | Area | Requirement |
| --- | --- | --- |
| NF-1 | Privacy | Hunters' locations are never shown to other players, never published and never written on-chain |
| NF-2 | Privacy | Before location is used, the start screen says what is collected and why. Hunters' raw GPS traces have a set retention period, and a hunter can have theirs deleted (GDPR) |
| NF-3 | Privacy | In The Stash, a player is targetable only inside a play area (500 m) during an active window |
| NF-4 | Security | The model can't start a payment. Payouts follow rules in server code, within per-payout and per-day limits |
| NF-5 | Security | Text supplied by deployers or players (a chase's name, story or personality) is untrusted. It may flavour Rungent's voice but can't change its tools, rules or money |
| NF-6 | Security | Server keys live in a secret store, never in the repo. The key that owns Rungent's identity stays offline |
| NF-7 | Reliability | The API runs on hosted infrastructure, not a laptop behind a tunnel |
| NF-8 | Reliability | The database never pauses. The Supabase free tier pauses after about 7 idle days, which broke a field test |
| NF-9 | Reliability | Spawning never fails: no street routing means a straight-line fallback with a notice |
| NF-10 | Latency | Movement ticks once per second whatever the model is doing. A slow decision keeps the previous intent; it never freezes Rungent |
| NF-11 | Cost | Model tokens, map API calls and gas are tracked per session, with a ceiling per session (to set after measuring). The daily budget for map tiles stays enforced |
| NF-12 | Anti-cheat | Hunters' positions are recorded at least every 2 s. The server rejects an engagement if: there is a gap over 20 s; the implied speed is over 12 m/s; or GPS accuracy is worse than 30 m |
| NF-13 | Anti-cheat | The device integrity check (App Attest, Play Integrity) runs at session start. A fake-location provider fails the session with a clear message |
| NF-14 | Observability | Every session can be replayed from its decision log, with the inputs and the model's raw output for each decision |
| NF-15 | Licensing | OpenStreetMap is credited wherever its data is shown. Google Maps Platform terms are checked before any of its data is stored in memory or benchmarks |

## Roadmap and milestones

Each phase opens only when the gate before it passes. Phases are not to scale; we are in phase 1.

```mermaid
flowchart LR
  p1["<b>1 · Demo-ready</b> (now)<br/>Register Rungent on ERC-8004 + own wallet<br/>Demo A reliable: hosted API, no pauses<br/>Sessions linked to the agent identity<br/><i>Steps 0, 1, 1b</i>"]
  gA{{"<b>Gate A</b><br/>Demo A: 9 of 10 runs<br/>PICO decision needs it"}}
  p2["<b>2 · It learns</b><br/>Debrief writes place memory<br/>Benchmark loop: keep only if better<br/>First new skill: world-perception<br/><i>Steps 2, 3, 4</i>"]
  gB{{"<b>Gate B</b><br/>world-perception<br/>promoted on-chain"}}
  p3["<b>3 · Others train it</b><br/>Deployer screen commits on-chain<br/>Forks as their own ERC-8004 agents<br/>Points, one hash on-chain per day<br/><i>Step 5</i>"]
  gC{{"<b>Gate C</b><br/>Raise closed, revenue<br/>or LOIs, MiCA paper"}}
  p4["<b>4 · Token</b><br/>Lawyer and MiCA white paper<br/>Token launch: burn and mint<br/>Validators stake and re-run benchmarks<br/><i>Step 6</i>"]
  p1 --> gA --> p2 --> gB --> p3 --> gC --> p4
```

In phase 1, registering Rungent and making Demo A reliable run side by side, so every demo chase feeds the agent from the first one. The fundraise uses the demo and the on-chain record, and the token waits for Gate C.

## Risks, open questions and decisions

**The biggest risk is not technical: it's a demo that fails in front of an investor, or attention drifting before it works.** Three hackathons were dropped in 2026, each because the next opportunity displaced the building.

### Risks

| Risk | What it would cost | Mitigation |
| --- | --- | --- |
| Demo A fails in a meeting (indoor GPS, network, paused database, tunnel) | The pitch | Indoor-first flow; hosted API; database that never pauses; 10 rehearsal runs before any meeting |
| The mobile client places Rungent badly in AR (it has never shown the figure yet) | Demo A on mobile | Field test now; the web client is the fallback |
| New opportunities displace the core build | Months, as with three dropped hackathons | One dated go/no-go per opportunity (PICO: early January); nothing open-ended |
| Rewards get farmed with fake GPS or bots | Token value and trust | Pay for validated improvement only; stakes, unlock periods, device checks (TK-1, TK-2) |
| EU crypto and privacy rules (MiCA, GDPR) | Fines, or a blocked launch | Points first; no personal data on-chain; a lawyer before any token promise |
| ERC-8004 is still a draft; its Validation Registry isn't deployed | Rework if the spec changes | A thin adapter; our own validation contract with the spec's interface |
| Map providers: Google's 3D tiles blocked in the EEA; limits on storing Google data | Features or terms | OpenStreetMap for perception; check Google's terms before storing anything |
| Mixed evidence that players want AI-made games (AI-disclosed games are 42% of Steam releases but about 12% of revenue) | Investor scepticism | Pitch a character that lives in the real world and improves verifiably, not "AI-generated content" |
| Model cost and latency as usage grows | Margin, smoothness | Cost per session tracked (NF-11); movement never waits for the model (NF-10) |

### Decisions needed

- [ ] Which wallet owns the Rungent NFT. Recommended: a hardware wallet or a Safe that the founder controls.
- [ ] Move contracts to Base Sepolia now. Recommended: yes.
- [ ] Where the API is hosted, and whether to pay for Supabase or keep it awake.
- [ ] The PICO go/no-go date in early January.
- [ ] The fundraise amount and timing.
- [ ] The retention period for hunters' raw GPS traces.
- [ ] The cost ceiling per session, after measuring.
- [ ] The token's name.
- [ ] Whether hunters earn $RUN, or only USDC prizes.

## Appendix

### The system as built, 3 Dec 2026

| Area | Path in the repo | What it is |
| --- | --- | --- |
| API | `services/api` | Node service with JSON endpoints: `/spawn`, `/engage`, `/claim`, `/equip`, `/preview-route`, `/tile-budget` and `/health`. Runs every scenario's session loop |
| Leg runner | `services/rungent-ai` | The original route simulator and decision loop |
| Shared | `packages/shared` | Constants (ranges, speeds, delays) and types |
| Database | `supabase/` | Schema, decision log, and the queries that return Rungent's position (range-gated) and delayed pings |
| Web client | `apps/web` | React and react-three-fiber; all six scenarios and the deployer screen |
| Mobile client | `space/` (branch `mobile`) | Expo and ViroReact, running in iPhone Safari |
| Contracts | `contracts/` | Hardhat project: `LegCommit`, `PrizeEscrow`, test USDC |
| Rig | `rungent-rig/` | The 15-move procedural rig, as a reference |
| Agent plan | `rungent-agent/` | `PLAN.md`, `TOKEN.md` and this PRD |

### Glossary

| Term | Meaning |
| --- | --- |
| AR | Augmented reality: digital objects drawn over the live camera view |
| ERC-8004 | An Ethereum standard giving AI agents an on-chain identity (an NFT), reputation and validation |
| `agentWallet` | The wallet linked to an ERC-8004 agent, proven by that wallet's own signature |
| Hash or root | A short fingerprint of data. Change one byte and it changes, so publishing it on-chain proves the data later revealed is the same |
| IPFS | A public file network where a file's address is derived from its content |
| Intent | One of the bounded choices the model makes: push, hide, feint, deploy decoy, switch mode |
| Ping | A delayed report of Rungent's position shown to hunters |
| Leg or session | One chase, from spawn to catch or escape |
| OSM | OpenStreetMap: a free, open world map with buildings, water, steps and barriers |
| Burn and mint | A token design where usage destroys tokens and rewards create them |
| SAFE and token warrant | An investment giving equity now and the right to tokens if a token launches |
| MiCA | The EU law on crypto-assets |

### Sources

All read 3 Dec 2026. The EIP page was read in full; the others were read from search excerpts.

- [ERC-8004: Trustless Agents](https://eips.ethereum.org/EIPS/eip-8004), the specification (status: Draft)
- [ERC-8004 contract deployments](https://github.com/erc-8004/erc-8004-contracts)
- [Can Trustless Agents Be Trusted? arXiv 2606.26028](https://arxiv.org/html/2606.26028v1)
- [agenteconomy.to: ERC-8004 registration counts](https://agenteconomy.to/erc-8004)
- [Seznam Zprávy: the last human game, 22 Nov 2026](https://www.seznamzpravy.cz/clanek/ekonomika-byznys-trendy-analyzy-posledni-lidska-hra-je-nejdrazsi-v-dejinach-dalsi-uz-mozna-nikdy-nevznikne-320596)
- [When is a MiCA white paper needed?](https://www.micacryptoalliance.com/news/when-is-a-mica-white-paper-needed)
- [MiCA regulation explained (Legal Nodes)](https://legalnodes.com/article/mica-regulation-explained)
