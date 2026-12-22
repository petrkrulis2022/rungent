# Rungent on PICO

Branch `pico`, created 2026-12-22 from `mobile` (837eb8e), for the PICO Space Program hackathon ("Build with AI", run by XR Bootcamp).

**Status: scaffold. Nothing in this folder is built yet.** This file states scope and a plan, not features. Update it as things land, and keep every claim in the Devpost description true of what is on this branch.

## What this branch is for

A Unity client for PICO in which the Rungent figure walks and reacts in the player's space. The decision brain, routing and movement stay in `services/api`; the headset app is a viewer of that server, the same way the web and iPhone clients are. See [`BRANCHES.md`](../BRANCHES.md) for why a new client costs days, not weeks.

The pitch is the AI character that knows how to travel and move, not the Rundown chase game. The chase game, GPS hunters and USDC prizes do not carry over to an indoor headset, and are out of scope here.

## Hackathon facts (from the official resources page, read 2026-12-22)

- **Deadline:** 2027-02-01, 3pm EST. Judges see this repo's **default branch** (`main`), so the PICO version has to be merged there by then.
- **Tracks:** Spatial SDK (Kotlin, no game engine) or Unity. Other engines such as Godot are judged in the Unity track. This branch targets **Unity**.
- **No headset needed:** build, test and submit in the PICO Emulator. Only the "Best XR Port: Headset" prize requires a headset app.
- **Required to submit:**
  - source, assets and build/run instructions on GitHub;
  - an APK, either as a GitHub release or a download link in the form;
  - a license file so it shows in the repo's About section;
  - if the repo is private, `@picospaceprogram-judge` as a read-only collaborator.
- **Also required:** a PICO developer account (https://developer.picoxr.com/), and registration on https://app.picospaceprogram.com by 2027-02-01 to be eligible for the finale. Use the same GitHub account on Devpost and in the portal.
- Links: [Devpost resources](https://pico-space-program.devpost.com/resources), [PICO developer resources](https://developer.picoxr.com/resources/), [Unity setup prompt](https://picospaceprogram.com/setup/unity.md).

## Plan

Proposed dates, to confirm or change.

| # | Milestone | Done when | Target |
|---|---|---|---|
| 1 | First Unity commit | A Unity project in this folder that fetches a route from the API (`/preview-route` or `/spawn`) and logs it | 29 Dec |
| 2 | Figure walks a server path | A figure moves along the server-provided path in the PICO Emulator | **10 Jan, go/no-go checkpoint** |
| 3 | Decision brain visible | The figure reacts to server intents (push, hide, feint, decoy, switch pace) | mid Jan |
| 4 | Movement quality | Poses from `rungent-rig/` ported to Unity (walk, run, crouch, vault, climb, stairs) | late Jan |
| 5 | Submission | APK as a GitHub release, license, README run instructions, Devpost entry, merged to `main` | by 29 Jan |

**Go/no-go rule:** if milestone 2 is not done on 10 Jan, drop PICO and say so in `meta/PLAN.md`. Three earlier hackathons (Shipaton, Ctrl+Space, Meta) were dropped late, and Meta's branch never got a commit.

## Open design questions

- **How does Rungent "travel" in a room?** The server routes along real streets using latitude and longitude. A headset has no streets. The cheapest path with what exists is to map a real street route into the play space (at full scale in a large open area, or as a tabletop miniature), and to treat room-aware navigation as a later step. This needs a decision before milestone 3.
- **Which server calls does the headset need?** `/spawn`, `/preview-route` and the position/ping reads are the likely set. Confirm against `services/api/src/server.ts` before writing the client.
- **License.** The repo has no root license file today (only `space/LICENSE`). The owner has to pick one. This also affects the fundraise, so it is not picked here.

## Working notes

- **Unity and the PICO Emulator run on Windows or macOS, not in WSL.** Clone this branch to a Windows folder (for example `C:\dev\rungent-pico`) and open it from there. Opening a project through `\\wsl.localhost\...` is slow and error-prone.
- **Setup:** `npm install -g @picoxr/pico-cli && pico-cli setup`, then the Unity setup prompt linked above.
- **Never commit `.env` files or keys.** The API URL for the headset client goes in a config file that is gitignored, with a checked-in `*.example`.
- **Keep what the model may do unchanged:** it picks intents and never coordinates, and never touches money. See [`rungent-agent/PLAN.md`](../rungent-agent/PLAN.md).
