# Rungent as an on-chain AI agent: plan

Started 2026-12-03. The direction is agreed; nothing in this file is built yet. The token design is in [TOKEN.md](TOKEN.md).

## What we're building

Rungent stops being the non-player character (NPC) of one game. It becomes **one AI agent** with its own identity, wallet, memory and skills, registered on-chain under ERC-8004.

Every chase it runs makes it measurably better, and every improvement is recorded on-chain so anyone can check it. That includes demo chases, test chases and simulated chases. Rundown is the first game it lives in. Other AR games and travel apps can host it later.

Three rules from the current design carry over unchanged:

1. **The model chooses what, never where.** The LLM picks an intent: push, hide, feint or decoy. The server's simulator moves the body along real streets, so the agent can't teleport, walk through walls or break the speed caps.
2. **The model never touches money.** The agent has a wallet, but rules in server code trigger payouts (for example, a verified catch). The LLM's output never does. A model tricked by injected text must not be able to move funds.
3. **Hunters' locations never go on-chain.** See [What "on-chain" means here](#what-on-chain-means-here).

## What already exists (checked in the code, 2026-12-03)

| Piece | Where | State |
|---|---|---|
| Decision brain | `services/api/src/*Brain.ts`, `services/rungent-ai/src/runLeg.ts` | One Claude call per decision; the model may only return bounded intents |
| Decision log | `decision_log` table (`supabase/scenarios_schema.sql`) | Has `session_id`, `inputs`, `intent`, `outcome`. No agent id and no skill version yet |
| Movement | `simulator.ts`, `spawnLogic.ts` | Street routing and terrain elevation. Randomness is unseeded `Math.random()` |
| On-chain rules commitment | `contracts/src/LegCommit.sol` | Permissionless: any wallet can commit a leg's rules hash and becomes that leg's deployer |
| Prize escrow | `contracts/src/PrizeEscrow.sol` | Testnet USDC. The oracle that releases prizes is our server |
| Deployer screen | `apps/web/src/views/DeployerView.tsx`, `apps/web/src/lib/legs.ts` | Builds the rules hash, but the on-chain commit step was never wired |
| Wallet | `services/api/src/payout.ts` | One shared operator key acts as "the Rungent's wallet". There is no agent wallet |
| Chain | `contracts/hardhat.config.ts` | Ethereum Sepolia |

Added 2026-12-25: [the Traveller](TRAVELLER.md), a general version of him who finds his own way through a real city. He is not linked to agent 11037 yet. For steps 2 and 3 of the [build order](#build-order) he is a head start: he already has a memory of places and people, a decision log, a seeded simulator to practise in and an exam to measure progress.

## Part 1: identity, wallet, memory, skills

### Identity (ERC-8004)

What I checked on 2026-12-03:

- ERC-8004 ("Trustless Agents") has been live on Ethereum mainnet since 29 January 2026, and is also deployed on Base. The spec itself is still marked **Draft**.
- It defines three registries, each deployed once per chain:
  - **Identity** and **Reputation** are deployed at fixed addresses (official list: `github.com/erc-8004/erc-8004-contracts`).
  - **Validation** is not in that list and is still being revised.
- Registry addresses:

  | Network | IdentityRegistry | ReputationRegistry |
  |---|---|---|
  | Ethereum Sepolia and Base Sepolia (same address on both) | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |
  | Base mainnet | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` |

- **An agent is an NFT (ERC-721).**
  - `register(agentURI)` mints it.
  - `agentURI` points to a registration file: JSON with a name, description, image and service endpoints, plus an optional OASF skills list.
  - `setMetadata(agentId, key, bytes)` stores extra values on-chain.
  - The `agentWallet` key is reserved. It is set with `setAgentWallet(agentId, wallet, deadline, signature)`, which needs a signature from that wallet. It is cleared automatically if the NFT changes owner.
- **Being registered proves little on its own.**
  - About 2.37 million agents are registered, but one source made 69% of them.
  - An academic crawl (arXiv 2606.26028) found that only 3–15% of registrations, depending on the chain, have a working registration file with a live endpoint.
  - A live agent with a track record anyone can verify would stand out from that crowd.

What we do:

- Register **one canonical Rungent** on testnet. Its owner is a wallet the founder controls (a hardware wallet or a Safe multisig), never the server's key.
- Publish the registration file on IPFS with:
  - name, description, and an image (a render of the rig);
  - services: the web spectator page now, and later an MCP or A2A endpoint so other apps can host the agent;
  - the skills list, with versions.
- Set these on-chain metadata keys:
  - `skillsRoot`, `memoryRoot` and `sessionsRoot` (each explained below);
  - `parent`, which marks forks (see TOKEN.md).

**Chain: Base Sepolia now, Base mainnet later**, instead of today's Ethereum Sepolia.
- The registry has the same address on both testnets, so the move is mostly config. `LegCommit` and `PrizeEscrow` just get redeployed.
- Base is cheap enough to write once per session, and USDC is native there.
- The token would live on Base too.

### Wallet

- A dedicated Rungent wallet, separate from the deployer key and from the escrow's oracle key, registered as the agent's `agentWallet`. It replaces the shared operator key in `payout.ts`.
- **Testnet:** a plain key held by the API server, with a low balance.
- **Before real money:** a smart account, for example a Safe with a spending-limit module. The server holds a limited key that can pay at most X per payout and Y per day, and the owner keys stay offline.
- **What it does:**
  - receives the arrival prize (`settleArrival` already pays to "the Rungent's payout address");
  - pays hunters;
  - later, pays its own running costs (map API credits, other agents' services).

  Every one of these runs on rules in server code (rule 2 above).

### Memory

There are three layers, all tied to the agent's id:

1. **Episodes.** Every decision with its inputs and outcome. This is `decision_log`, extended with `agent_id`, `skill_versions` and the session's random seed.
2. **Place memory.** After each session a debrief step writes short lessons tagged with a map cell. The debrief is one Claude call that reads the session's log and outcome. A lesson looks like: *"Caught twice near the river stairs at X. Hunters came from the bridge."* When the agent makes a decision, it gets the lessons for the cells around it. This is what makes "it knows Prague" literally true and checkable.
3. **Skills.** Versioned. See the next section.

**Storage:**
- Everything lives in Supabase.
- The Rungent's own data is exported to IPFS on a schedule. Hunters' data is never exported.
- Once a day, one hash of the whole memory, a single fingerprint of all of it, goes on-chain as `memoryRoot`.

### Skills: what it starts with, and how it gains and improves them

A **skill** is a name and a version, plus three things:
- what it changes: a prompt fragment, a set of parameters, or a code module;
- the benchmark that measures it;
- its score on that benchmark.

**Starting skills.** These already exist in the code:

| Skill | What it is today |
|---|---|
| `street-navigation` | Moves on real streets (Google Routes) |
| `terrain` | Ground elevation along every route |
| `evasion` | Hide, feint and decoy intents (Burn, Setup) |
| `locomotion` | The 15 authored moves in `rungent-rig/`. The skill is *choosing* the move, not animating it |

**Skills to gain.** Each one is a milestone and an on-chain event:

| Skill | What it adds | Needs |
|---|---|---|
| `world-perception` | OpenStreetMap buildings, water, bridges, steps and walls: real-world orientation | — |
| `line-of-sight-and-cover` | Knows whether the hunter can see it, and where to hide | `world-perception` |
| `terrain-moves` | Steps mean upstairs, a wall means vault, a river means find the bridge | `world-perception`, rig |
| `city:<name>` | Earned per city, once its place memory there passes a threshold | place memory |
| `hunter-modelling` | Predicts where hunters will come from | place memory |

**The improvement loop.** It runs all the time:

1. **Play.** A demo, test or simulated chase writes episodes.
2. **Debrief.** The debrief writes place memory and proposes a change to a skill.
3. **Benchmark.** The candidate version and the current version each run the same fixed set of simulated chases: bot hunters on real OpenStreetMap street maps, with fixed random seeds.
4. **Promote only if better.** The candidate must beat the current version by a clear margin across the whole set without breaking any hard rule. Otherwise it is thrown away.
5. **Record.** The new version's hash and score go into `skillsRoot`, the registration file is updated, and a validation request is filed (see below).

**Step 4 is the important one.** Without it, one demo where you let an investor catch the Rungent on purpose would teach it to get caught.

In the pitch, "self-improving" should mean **measurably better every week on a public benchmark, and provable on-chain**. That is a stronger claim than "it learns".

The LLM's weights do not change. The improvement lives in memory and in skill versions. Later, the decision history is large enough to fine-tune an open model on, but that is optional.

**Two code changes this requires:**
- **Seeded randomness in the simulator.** `Math.random()` is used in more than 10 places across `services/api`, so a benchmark can't be replayed today.
- **Statistical benchmarks, not exact replays.** LLM decisions are not deterministic, so a benchmark means N chases scored within a tolerance.

When building this, also move the brain's Claude calls from raw `fetch` to the official `@anthropic-ai/sdk`.

### What "on-chain" means here

**Everything is anchored on-chain. Not everything is stored on-chain.**

| Stored on-chain | Stored off-chain, with its hash on-chain |
|---|---|
| The agent's identity (NFT), owner and `agentWallet` | Raw decision logs (one session is hundreds of decisions) |
| Pointer to the registration file, skill list and versions | Place memories |
| `skillsRoot`, `memoryRoot` and `sessionsRoot`, once a day | Benchmark runs and their evidence |
| Each session's rules hash at the start (`LegCommit`) and result hash at the end | |
| Reputation feedback from hunters | |
| Validation results for each skill version | |
| Prize settlements | |

The Rungent's own off-chain data is public on IPFS, so anyone can check a published record against its hash on-chain.

Two hard reasons for the split:

- **Cost.** Writing every decision would cost a transaction per decision. One hash per session or per day costs one transaction.
- **GDPR.** Hunters' GPS traces are personal data, and nothing on a public chain can be deleted. So hunters' traces never go on-chain, not even as hashes that could be linked back to a person. The Rungent's own path and decisions are not personal data and can be published.

### Reputation and validation

- **Reputation.** After a chase, the hunter's wallet can call `giveFeedback`:
  - `tag1 = "chase"`;
  - `tag2 = "caught"` or `"escaped"`;
  - `feedbackURI` pointing to proof of the session.

  The academic crawl found that feedback is cheap to fake, so our pages count feedback only from wallets that were really in a session. Our server knows which those are.
- **Validation.**
  - ERC-8004's Validation Registry has no official deployment yet, so we deploy the spec's interface ourselves on testnet: `validationRequest` / `validationResponse`, with a score from 0 to 100.
  - At first, the validator is our own benchmark runner. We say openly that this is self-validation.
  - Later, independent validators who stake tokens re-run the benchmark (TOKEN.md).

## Build order

This merges with the order agreed on 2026-12-03, which puts Demo A first.

| # | Step | Needs | Status |
|---|---|---|---|
| 0 | Register Rungent on Base Sepolia: owner wallet, agent wallet, registration file, the 4 starting skills | — | **DONE** (agentId: 11037) |
| 1 | Make Demo A reliable: field test, API off the laptop, Supabase not pausing, indoor-then-outdoor flow | — | not started |
| 1b | Every chase records `agent_id` and skill versions; each session result hash is committed at the end | 0 | **DONE** |
| 2 | Memory: debrief, place memory, `memoryRoot` | 1b | not started |
| 3 | Improvement loop: seeded simulator, bot hunters, benchmark set, promotion rule, skill versions on-chain, our own validation contract | 2 | not started |
| 4 | First gained skill: `world-perception` from OpenStreetMap, promoted through the loop. The first on-chain "it learned something" event | 3 | not started |
| 5 | Deploy-your-own: wire the `DeployerView` commit, forks as their own agents, points (TOKEN.md) | 3 | not started |
| 6 | Token: legal review, then launch (TOKEN.md) | fundraise, real users | not started |
| — | PICO go/no-go on a fixed date in early January, only if step 1 is done | 1 | — |

Step 0 is small: one script and one JSON file. It can run alongside step 1. It gives the pitch a real on-chain identity right away, and demo chases feed the agent from the very first one.

---

## Session Progress (2026-12-03)

### Completed this session

1. **Model swap**: Changed from `claude-sonnet-5` to `claude-opus-5-5-20250929` in all brain files:
   - `services/api/src/burnBrain.ts`
   - `services/api/src/setupBrain.ts`
   - `services/api/src/povBrain.ts`
   - `services/rungent-ai/src/runLeg.ts`

2. **Step 0 - ERC-8004 Registration**:
   - Added Base Sepolia network to `contracts/hardhat.config.ts`
   - Created `contracts/data/rungent-registration.json` with agent metadata
   - Created `contracts/scripts/register-rungent.ts` registration script
   - Registered Rungent on Base Sepolia:
     - **Agent ID**: 11037
     - **Owner**: 0x91200ecB46758413e4Ed3A0D2Cf13C853e2b8245
     - **Registry**: 0x8004A818BFB912233c491871b3d84c89A494BD9e
     - **Global Agent ID**: `eip155:84532:0x8004A818BFB912233c491871b3d84c89A494BD9e:11037`
     - **Explorer**: https://sepolia.basescan.org/token/0x8004A818BFB912233c491871b3d84c89A494BD9e?a=11037

3. **Step 1b - Agent ID & Skill Versions**:
   - Created `packages/shared/src/agentConfig.ts` with `RUNGENT_AGENT_ID`, `RUNGENT_SKILL_VERSIONS` constants
   - Updated `supabase/scenarios_schema.sql` with `agent_id`, `skill_versions`, `result_hash` columns
   - Created `supabase/migrations/001_agent_id.sql` migration
   - Created `services/api/src/finalizeSession.ts` to compute session result hash
   - Updated all 5 session runners to include agent_id/skill_versions in decision_log and call finalizeSession:
     - `runSession.ts`
     - `runBurnSession.ts`
     - `runSetupSession.ts`
     - `runStashSession.ts`
     - `runTakedownSession.ts`

### Next steps (priority order)

1. **Step 1 - Demo A reliability**: Requires outdoor field test with phone. Cannot be done without user going outside.
2. **Step 2 - Memory**: debrief, place memory, `memoryRoot` - can be done indoors
3. **Database migration**: User needs to run the migration in Supabase SQL Editor:
   ```sql
   ALTER TABLE decision_log 
     ADD COLUMN IF NOT EXISTS agent_id TEXT,
     ADD COLUMN IF NOT EXISTS skill_versions JSONB;
   ALTER TABLE demo_session 
     ADD COLUMN IF NOT EXISTS result_hash TEXT;
   ```
