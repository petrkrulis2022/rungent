// Tunables for the zero-config scenario system (RUNDOWN scenario spec §1.2).
// Additive to the old-flow constants in ./index.ts — never edit those for
// scenario work, and never repurpose these for the deployer/hunter flow.
// Single file by design: these get tuned live during playtesting.

// --- spawn ---
export const SPAWN_DISTANCE_M = 120; // how far away the Rungent starts
export const SPAWN_DESTINATION_DISTANCE_M = 300; // destination past the user along the spawn bearing
export const SPAWN_SEARCH_RADIUS_M = 400; // walkable-geometry search radius
export const SPAWN_PATH_PROXIMITY_M = 30; // candidate route must pass this close to the user
export const SPAWN_CANDIDATE_BEARINGS = 8; // bearings tried before falling back to a straight line

// --- engagement / reveal ---
export const ENGAGEMENT_RADIUS_M = 75; // Rungent becomes visible in AR
export const CATCH_RADIUS_M = 20; // collide is possible
export const SHOOT_RADIUS_M = 45; // reticle can acquire
export const LOCK_HOLD_MS = 1500; // reticle must stay on target
export const COLLIDE_HOLD_MS = 2000; // must hold proximity, kills drive-by

// --- pings ---
export const PING_DELAY_S = 10; // demo-scale; real legs 600-1200. Was 120s — too long relative to these scenarios' short realistic session length, so the breadcrumb never became visible before the AR-range reveal; lowered per shipaton.md §5.

// --- visibility triangle (Scenario 5/6) ---
export const AWARENESS_RADIUS_M = 90; // Rungent notices a hunter avatar
export const COMMIT_AWARENESS_M = 35; // reduced awareness while committed to a steal
export const SCOPE_SHOOT_RADIUS_M = 80; // with scope item equipped
export const CONCEAL_SIGNATURE_M = 40; // with concealment item equipped

// --- speeds ---
export const SPEED_WALK_MS = 1.4;
export const SPEED_RUN_MS = 3.3;
export const SPEED_BIKE_MS = 6.0;
export const MAX_PLAUSIBLE_SPEED_MS = 12.0; // above this, a hunter_track sample is flagged

// --- session lifecycle ---
export const SESSION_MAX_DURATION_MS = 10 * 60 * 1000;
export const SESSION_POST_ENGAGE_EXPIRE_M = 200; // ends the session if contact is lost by this much

// --- intercept spawn (Scenario 2) ---
export const INTERCEPT_SPAWN_DISTANCE_M = 200; // how far out the Rungent spawns
export const INTERCEPT_DESTINATION_DISTANCE_M = 300; // destination beyond the player along the spawn bearing
export const INTERCEPT_PATH_PROXIMITY_M = 15; // candidate route must pass this close to the player ("routes through")
export const INTERCEPT_DETOUR_TRIGGER_M = 40; // distance-to-player at which the route detours out of sight
export const INTERCEPT_REAPPEAR_PROXIMITY_M = 25; // the detour route must pass this close to the player
export const INTERCEPT_DETOUR_BEARING_EXCLUSION_DEG = 60; // leg-2 candidates within this of leg-1's bearing are skipped
export const INTERCEPT_OCCLUSION_WINDOW_S = 10; // how long the live stream is suppressed during the detour
export const INTERCEPT_CANDIDATE_BEARINGS = 8;

// --- takedown lock/aim (Scenario 2) ---
export const RETICLE_CONE_DEG = 15; // half-angle; hunter heading must be within this of the true bearing to lock
export const RETICLE_SCREEN_TOLERANCE_PCT = 15; // client-side cosmetic "roughly centered" proxy, not a security boundary
export const TAKEDOWN_TRACK_MAX_AGE_S = 3; // a hunter_track sample older than this can't credit a lock tick
export const TAKEDOWN_TRACK_PUSH_MS = 500; // client push interval during Takedown (tighter than Scenario 1's)
export const MAX_CLAIM_DRIFT_M = 60; // anti-spoof: claimed position vs. last observed, at /engage time

// --- payout (Scenario 2) ---
export const TAKEDOWN_PAYOUT_USDC_AMOUNT = "1.0"; // placeholder; tune live like everything else here

// --- stash approach spawn (Scenario 5) ---
export const STASH_SPAWN_MIN_DISTANCE_M = 250;
export const STASH_SPAWN_MAX_DISTANCE_M = 400;

// --- stash contest (Scenario 5) ---
export const CONTEST_HOLD_MS = 8000; // how long the Rungent must hold the item uninterrupted to steal it
export const BODY_BLOCK_RANGE_M = 5; // body-block range, tighter than Takedown's collide
export const BODY_BLOCK_HOLD_MS = 3000;
export const PLAY_AREA_RADIUS_M = 500; // outside this radius of a placed/decoy item, it goes dormant
export const COMMIT_TRIGGER_M = 8; // how close the Rungent must get to the target to begin lifting it
export const STASH_FLEE_DISTANCE_M = 300; // how far each recovery-phase flee leg runs before re-fleeing

// --- burn spawn + AI decision layer (Scenario 3) ---
export const BURN_SPAWN_DISTANCE_M = 150;
export const BURN_DESTINATION_DISTANCE_M = 350;
export const BURN_BRAIN_INTERVAL_S = 25; // how often the strategy layer is re-consulted
export const HIDE_DURATION_S = 60; // no pings at all while hiding
// The strategy layer's first decision fires immediately on notice (same
// tick as justSpotted) — if that first decision happens to be "hide," a
// hunter who just spotted it could get as little as one poll tick of
// visibility before a 60s blackout, with no real chance to react. This
// guarantees a minimum look before hide is allowed to take effect at all;
// once it elapses, a pending "hide" decision applies on the next tick.
export const BURN_MIN_EXPOSURE_S = 8;
export const FEINT_DURATION_TICKS = 3; // ticks spent hesitating at idle on a "feint" intent

// --- item economy + purchase decision layer (Scenario 4) ---
export const ITEM_INTERACT_RADIUS_M = 15; // distance at which the Rungent evaluates/triggers a placed item
export const SPEED_JAMMED_MS = 0.7; // speed while under a jammer's penalty
export const JAMMER_PENALTY_DURATION_S = 20; // how long the jammer's speed penalty lasts
export const SETUP_CONTINUE_DISTANCE_M = 300; // fresh leg length once the item encounter resolves, either branch
export const SETUP_STARTING_WALLET_USDC = "5.0"; // placeholder; tune live like everything else here
export const SETUP_TIME_VALUE_USDC_PER_S = "0.02"; // placeholder $/s used to value time saved by buying the bike
export const SETUP_PLATFORM_RAKE_BPS = 1000; // 10%, taken from the owner's payout on a bike purchase
export const SETUP_POT_CREDIT_USDC_AMOUNT = "0.5"; // placeholder; item owner's cut when their jammer leads to a catch

// --- POV coverage tiers (Scenario 6, tiers 1 & 2) ---
export const TIER1_DAILY_LIMIT = 1000; // sessions/day, conservative vs. the 1,000 free tile-API events/month
export const TIER1_POV_MAX_DURATION_S = 120; // tier 1 self-caps shorter than the global session ceiling
// Strict over-the-shoulder chase framing, distinct from tier 3's SpectatorScene
// constants. Roughly head height and close behind, not the aerial/drone
// distance an "always-good-quality-tiles" framing would use.
export const POV_CAMERA_HEIGHT_M = 1.85;
export const POV_CAMERA_BEHIND_M = 2.0;

// --- POV decision narration (Scenario 6, §7.5 — through_its_eyes only) ---
export const POV_BRAIN_INTERVAL_S = 20; // periodic, not event-triggered — no "notice" event exists in this scenario
export const POV_BRAIN_FIRST_CALL_DELAY_S = 5; // matches the beat sheet's own "0:05 HUD comes up"
export const POV_ALERT_DURATION_TICKS = 2; // ticks spent at idle on an "alert" intent
