import { createClient } from "@supabase/supabase-js";
import { buildRoute, sampleRoute, type SimState, type CommittedRoute } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  type LatLng,
  ITEM_INTERACT_RADIUS_M,
  SPEED_WALK_MS,
  SPEED_BIKE_MS,
  SPEED_JAMMED_MS,
  JAMMER_PENALTY_DURATION_S,
  SETUP_CONTINUE_DISTANCE_M,
  SETUP_STARTING_WALLET_USDC,
  SETUP_PLATFORM_RAKE_BPS,
} from "@rundown/shared";
import { RUNGENT_AGENT_ID, RUNGENT_SKILL_VERSIONS } from "@rundown/shared";
import { advanceIntercept, hasEscaped, tickLockState } from "./takedownPolicy.js";
import { toMicros, fromMicros, computeRake, evaluateBuy } from "./setupLogic.js";
import { finalizeSession } from "./finalizeSession.js";
import { think as setupThink } from "./setupBrain.js";
import { sendUsdc } from "./payout.js";
import { projectPoint, computeRouteGoogle, routeBetween, attachElevation, type RouteComputer } from "./spawnLogic.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

/**
 * Scenario 4's movement tick. The route's destination IS the placed item
 * (findApproachRoute already puts the Rungent on a straight shot to it, same
 * geometry Stash uses) — so "reach the item" is a plain per-tick distance
 * check, not a separate search. Once within ITEM_INTERACT_RADIUS_M, a
 * one-shot encounter fires (bike: evaluate + maybe settle; jammer: apply the
 * speed penalty), then a fresh leg carries it on toward wherever it was
 * headed — Burn's hide/re-emerge "continue past it" pattern, reused.
 *
 * Unlike every other scenario, position here is watched through a genuinely
 * live, undelayed feed (get_rungent_setup_view) rather than the 120s-delayed
 * rungent_ping breadcrumb — there's only ever one viewer (the player who
 * placed the item), and the whole point of this scenario is transparency,
 * not mystery. A triggered jammer doesn't need to additionally "reveal"
 * position through a ping stream nothing would read; its only real effects
 * are the speed penalty and making /engage's lock/collide accounting live
 * for the rest of the session, exactly like Burn's notice event does.
 */

const TICK_MS = 1000;

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const MAPS_KEY = process.env.GOOGLE_MAPS_SERVER_KEY ?? "";

function computeRouteViaEnv(): RouteComputer {
  if (!MAPS_KEY) return async () => null;
  return (from, to) => computeRouteGoogle(from, to, MAPS_KEY);
}

function sampleAsState(route: CommittedRoute, progressM: number, mode: "walk" | "run" = "walk"): SimState {
  const s = sampleRoute(route, progressM);
  return { progressM, mode, speedKmh: 0, headingDeg: s.headingDeg, lat: s.lat, lng: s.lng, alt: s.alt };
}

export async function runSetupSession(sessionId: string): Promise<void> {
  const { data: item, error: itemErr } = await supabase
    .from("ar_item")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (itemErr || !item) throw new Error(`ar_item not found for session ${sessionId}`);

  const { data: instance0, error: instanceErr } = await supabase
    .from("rungent_instance")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (instanceErr || !instance0) throw new Error(`rungent_instance not found for session ${sessionId}`);

  const itemLocation: LatLng = { lat: item.lat, lng: item.lng };
  const computeRoute = computeRouteViaEnv();

  let route: CommittedRoute = buildRoute(instance0.route_polyline);
  let state: SimState = sampleAsState(route, instance0.route_progress_m ?? 0, "walk");
  let walletBalance = String(instance0.wallet_balance ?? SETUP_STARTING_WALLET_USDC);
  let onBike = false;
  let jammedUntilMs: number | null = null;
  let jammerHit = false;
  let encountered = false;
  let lockMs = instance0.lock_ms ?? 0;
  let collideMs = instance0.collide_ms ?? 0;

  console.log(`[api] setup session ${sessionId} starting — item=${item.type}`);

  while (true) {
    const { data: session } = await supabase
      .from("demo_session")
      .select("state, ends_at")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.state !== "active") {
      console.log(`[api] setup session ${sessionId} no longer active — stopping`);
      break;
    }
    if (new Date(session.ends_at).getTime() <= Date.now()) {
      await supabase.from("demo_session").update({ state: "ended", end_reason: "timeout" }).eq("id", sessionId);
      break;
    }

    const { data: trackRow } = await supabase
      .from("hunter_track")
      .select("lat, lng, heading_deg, recorded_at")
      .eq("session_id", sessionId)
      .order("recorded_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const player: LatLng | null = trackRow ? { lat: trackRow.lat, lng: trackRow.lng } : null;
    const track = trackRow
      ? {
          lat: trackRow.lat,
          lng: trackRow.lng,
          headingDeg: trackRow.heading_deg,
          recordedAtMs: new Date(trackRow.recorded_at).getTime(),
        }
      : null;

    // Once a jammer has ever fired, /engage becomes reachable for the rest
    // of the session — same "mutual visibility begins at notice" permanence
    // as Burn's own glanced flag, using the same default Takedown radii.
    if (jammerHit) {
      const tick = tickLockState({
        rungentTrue: { lat: state.lat, lng: state.lng },
        track,
        nowMs: Date.now(),
        prevLockMs: lockMs,
        prevCollideMs: collideMs,
        tickMs: TICK_MS,
      });
      lockMs = tick.lockMs;
      collideMs = tick.collideMs;
    }

    const justEncountered = !encountered && haversineMeters(state, itemLocation) <= ITEM_INTERACT_RADIUS_M;
    if (justEncountered) {
      encountered = true;
      const nearestHunterDistanceM = player ? haversineMeters(state, player) : null;

      if (item.type === "bike") {
        const secondsSaved = SETUP_CONTINUE_DISTANCE_M * (1 / SPEED_WALK_MS - 1 / SPEED_BIKE_MS);
        // item.price crosses the wire as a JSON number (Postgres numeric via
        // PostgREST) — the one unavoidable float hop in this path. String()
        // round-trips exactly for demo-scale amounts (JS's number->string is
        // shortest-round-trip by spec), and every actual computation from
        // here on is exact bigint math via toMicros/fromMicros, never a float.
        const priceDecimalString = String(item.price);
        const apiKey = process.env.ANTHROPIC_API_KEY;
        const { decision, rationale } = apiKey
          ? await setupThink({
              priceDecimalString,
              walletBalanceDecimalString: walletBalance,
              secondsSaved,
              distanceRemainingM: SETUP_CONTINUE_DISTANCE_M,
              nearestHunterDistanceM,
              personality: "Cunning, but bounded by what a human could do.",
            })
          : evaluateBuy({ priceDecimalString, walletBalanceDecimalString: walletBalance, secondsSaved, nearestHunterDistanceM });

        await supabase.from("decision_log").insert({
          agent_id: RUNGENT_AGENT_ID,
          skill_versions: RUNGENT_SKILL_VERSIONS,
          session_id: sessionId,
          inputs: { priceDecimalString, walletBalanceDecimalString: walletBalance, secondsSaved, nearestHunterDistanceM },
          intent: decision,
          outcome: rationale,
        });

        if (decision === "buy") {
          const { ownerAmount, rakeAmount } = computeRake(priceDecimalString, SETUP_PLATFORM_RAKE_BPS);
          const payout = item.owner_wallet
            ? await sendUsdc(item.owner_wallet, ownerAmount)
            : { ok: true, txHash: undefined, message: "No owner wallet on file." };
          const treasury = process.env.PLATFORM_TREASURY_ADDRESS;
          if (treasury) await sendUsdc(treasury, rakeAmount).catch((e) => console.error(`[setup] rake transfer failed for ${sessionId}`, e));

          walletBalance = fromMicros(toMicros(walletBalance) - toMicros(priceDecimalString));
          onBike = true;

          await supabase
            .from("ar_item")
            .update({
              purchased_at: new Date().toISOString(),
              purchase_tx: payout.txHash ?? null,
              purchase_rationale: rationale,
              owner_payout_amount: ownerAmount,
              platform_rake_amount: rakeAmount,
              updated_at: new Date().toISOString(),
            })
            .eq("id", item.id);

          await supabase
            .from("rungent_instance")
            .update({ wallet_balance: walletBalance, mode: "bike", updated_at: new Date().toISOString() })
            .eq("session_id", sessionId);
        } else {
          await supabase
            .from("ar_item")
            .update({ purchase_rationale: rationale, updated_at: new Date().toISOString() })
            .eq("id", item.id);
        }
      } else if (item.type === "jammer") {
        jammedUntilMs = Date.now() + JAMMER_PENALTY_DURATION_S * 1000;
        jammerHit = true;
        await supabase
          .from("ar_item")
          .update({ jammer_triggered_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("id", item.id);
      }

      // Continue past it — the same "fresh leg from here" pattern as Burn's
      // hide/re-emerge and decoy legs, along whatever heading it was already
      // facing. No movement this tick (it just teleported onto a new
      // committed route at progress 0, which already IS its current spot).
      const continueDest = projectPoint({ lat: state.lat, lng: state.lng }, SETUP_CONTINUE_DISTANCE_M, state.headingDeg);
      const continued = await routeBetween({ lat: state.lat, lng: state.lng }, continueDest, computeRoute);
      route = buildRoute(await attachElevation(continued.polyline, MAPS_KEY));
      state = sampleAsState(route, 0, onBike ? "run" : "walk");
    } else {
      const jammedNow = jammedUntilMs !== null && Date.now() < jammedUntilMs;
      if (jammedUntilMs !== null && !jammedNow) jammedUntilMs = null; // penalty window elapsed
      const speedMs = onBike ? SPEED_BIKE_MS : jammedNow ? SPEED_JAMMED_MS : SPEED_WALK_MS;

      state = advanceIntercept(route, state, TICK_MS / 1000, speedMs, onBike ? "run" : "walk");
      if (hasEscaped(route, state)) {
        await supabase.from("demo_session").update({ state: "ended", end_reason: "escaped" }).eq("id", sessionId);
        console.log(`[api] setup session ${sessionId} reached its destination`);
        break;
      }
    }

    await supabase
      .from("rungent_instance")
      .update({
        true_lat: state.lat,
        true_lng: state.lng,
        true_alt: state.alt,
        route_progress_m: state.progressM,
        heading_deg: state.headingDeg,
        mode: onBike ? "bike" : state.mode,
        lock_ms: lockMs,
        collide_ms: collideMs,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  console.log(`[api] setup session ${sessionId} tick loop ended`);
  await finalizeSession(sessionId);
}
