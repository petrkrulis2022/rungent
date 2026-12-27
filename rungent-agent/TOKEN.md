# Token design: proposal

Status: proposal, 2026-12-03. **Updated 2026-12-03**: Steps 0 and 1b from PLAN.md are complete. Rungent is now registered on Base Sepolia (agentId: 11037). The token design below remains proposal status - legal review required before any launch. This is not legal advice. Nothing here launches before a crypto lawyer reviews it against MiCA, the EU's crypto-asset law ([Legal](#legal-eu-mica)). The token name is a placeholder, written here as **$RUN**.

The agent itself, and how it improves, are described in [PLAN.md](PLAN.md).

## What the token is for

People take Rungent and deploy it in their own environment, such as their city, their park or their event. They run chases with it, and the agent gets better from those chases. **Those people earn the token.**

Companies that want to use the trained character pay for it. These are AR games, travel apps and others. **That payment is what gives the token its value.**

Without paying customers, a token is only new supply and its price only goes down. So the design starts from who pays.

## Who's in the system

| Role | What they do | What they earn | What they pay or stake |
|---|---|---|---|
| **Deployer (trainer)** | Runs the character in their area: commits legs, hosts chases | Rewards for validated contribution | Stakes $RUN to deploy |
| **Hunter (player)** | Chases it. Their play is the training data | USDC prizes (as today), plus small $RUN rewards for verified sessions | Nothing |
| **Validator** | Re-runs benchmarks on proposed skill versions | Validation fees | Stakes $RUN, which is lost for false results |
| **Fork owner** | Owns a specialised Rungent (for example "Prague expert") as its own ERC-8004 agent | A share of licence income for their fork | Fork registration fee |
| **Licensee** (studio, app) | Uses a trained character through an API or SDK | — | Pays for usage |
| **Treasury** | Funds grants, partners, validator start-up | Protocol fees | — |

## Core rule: pay for measured improvement, not activity

Paying per session or per kilometre gets farmed by bots and fake GPS.
- Helium, the best-known location-based crypto network, had hotspot owners fake their locations to collect rewards.
- Pokémon GO has fought GPS spoofing for years.

So rewards follow the improvement loop in PLAN.md:

1. **Coverage.** Paid for the first validated chases in a map cell the agent doesn't know yet. Rewards shrink for each further chase in the same cell, so the 50th chase there pays little.
2. **Contribution.** When a skill version is promoted, the sessions that went into it share that period's reward pool, weighted by a quality score.
3. **Validation.** Validators earn fees for re-running benchmarks.

**Anti-cheat:**
- Deployers stake to deploy. Their stake is lost if their sessions turn out to be faked.
- Rewards unlock over 30–90 days and can be taken back within that window.
- Device integrity checks: App Attest on iOS, Play Integrity on Android.
- Plausibility checks: GPS speed, motion sensors and the AR camera tracking must agree with each other.
- Caps per wallet, per map cell and per period.
- The server already controls the Rungent's position. A cheater can fake their own GPS, but not the agent's.

## How the token gets value: burn and mint

The suggested mechanism is the one Helium uses, where its token is burned to create fixed-price Data Credits.

- **Usage is priced in dollars.** Businesses won't hold a volatile token, so licensees pay for usage in fixed-price **credits**.
- **Credits exist only by burning $RUN.** Either the licensee pays USDC and the protocol buys $RUN on the market and burns it, or the licensee burns $RUN directly.
- **New $RUN is minted on a fixed schedule**, as the rewards above.
- **Supply follows usage.** When usage burns more than rewards mint, supply shrinks, so the token's value tracks real use of the character.

Other demand for $RUN:
- staking, to deploy and to validate;
- fork registration fees;
- a share of fork licence income, which flows to the treasury.

**Prizes stay in USDC** (`PrizeEscrow`). Players want real money, and it keeps the token out of the prize mechanics.

## Characters as assets: fork, train, upstream

- **The canonical Rungent** is one ERC-8004 agent, which this file calls `agentId N`.
- **A deployer can fork it.**
  - The fork is a new ERC-8004 agent with on-chain metadata `parent = N`.
  - The deployer owns it as an NFT.
  - It inherits the base skills, and its place memory is its own.
- **Forks can send improvements back.** A fork proposes an improvement to the base agent. If the improvement is validated and promoted, the fork owner earns the contribution reward.
- **Licensees can license the base agent or a specific fork.** Fork owners share the income, and a percentage goes to the treasury.

This is the "training characters for the next wave of AR games" business. The asset is a trained agent whose track record anyone can verify. The network of deployers is how it gets trained everywhere.

## Allocation (starting point)

| Bucket | % | How it unlocks |
|---|---|---|
| Training and coverage rewards | 40 | Minted over about 8 years on a falling schedule (for example, halving every 2 years) |
| Early players and testers (retroactive) | 5 | At launch, based on recorded points |
| Ecosystem and treasury | 17 | Grants, partners, validator start-up. Released by governance |
| Team | 18 | 1-year cliff, then 4-year vesting |
| Investors | 15 | 1-year cliff, then 2–3-year vesting |
| Liquidity | 5 | At launch |

The maximum supply is fixed at launch.

## Order: points now, token later

1. **Now: points.**
   - Non-transferable points for the same contributions, stored in Supabase.
   - Once a day, one hash of all balances is committed on-chain.
   - People can start deploying and training right away, and the reward rules get tested before real money is involved.
   - Points convert to tokens at launch. That conversion is the 5% retroactive bucket plus part of the rewards.
2. **Raise money as equity.**
   - A SAFE plus a token warrant, which is the standard crypto round.
   - Investors get equity now and the right to tokens if a token launches.
   - No public token sale.
3. **Launch the token** only after all three of these:
   - the product is live with real users;
   - there is licensing revenue or signed letters of intent;
   - the MiCA white paper is done.

Why not token first: serious investors discount a token that arrives before the product, and the live demo is what sets this project apart.

## Legal (EU: MiCA)

- **A white paper is required unless an exemption applies.** This token would be an "other crypto-asset" under MiCA. Offering it to the public in the EU needs a white paper notified to the national regulator; for a Czech issuer that is the Czech National Bank.
- **The exemptions** (MiCA Article 4(3)) include:
  - an offer to fewer than 150 people per EU country;
  - an offer under €1M over 12 months;
  - tokens offered for free.
- **The "free" exemption probably doesn't apply.** A token is **not free if the issuer gets personal data in return**, and training rewards are paid for location data.
- If US investors or users are involved, US securities law applies as well.
- **Talk to a crypto lawyer before publicly promising that points will convert to tokens.**

## Open decisions

- Token name.
- Whether hunters earn $RUN at all. The simpler option is that only deployers and validators earn it, and hunters keep USDC prizes.
- Chain: Base recommended, for the reasons in PLAN.md.
