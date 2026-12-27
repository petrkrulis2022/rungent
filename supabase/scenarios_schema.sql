-- RUNDOWN scenario system schema — the zero-config, one-tap demo scenarios.
--
-- Additive to schema.sql: apply this AFTER schema.sql, in the same Supabase
-- project. Independently safe to re-run — the drops below are scoped only to
-- the table names introduced here, so this can never collide with or
-- truncate the deployer/hunter flow's tables (legs, rungent_state, hunters,
-- items, catches, events), which this file never touches.
--
-- SECURITY MODEL: same as schema.sql. `rungent_instance` holds the Rungent's
-- true position and has NO RLS policy at all — service-role only. Clients
-- get position exclusively via `get_rungent_instance_for_session()`, which
-- range-gates against the server's own truth, or via the delayed
-- `rungent_ping` feed.

create extension if not exists postgis; -- idempotent; already required by schema.sql

drop function if exists get_rungent_instance_for_session(uuid, double precision, double precision);
drop function if exists get_rungent_spectator_view(uuid);
drop function if exists get_rungent_stash_view(uuid, double precision, double precision);
drop function if exists get_recent_pings_for_session(uuid);
drop function if exists get_rungent_setup_view(uuid);
drop table if exists tile_budget cascade;
drop table if exists decision_log cascade;
drop table if exists engagement cascade;
drop table if exists ar_item cascade;
drop table if exists hunter_track cascade;
drop table if exists rungent_ping cascade;
drop table if exists rungent_instance cascade;
drop table if exists demo_session cascade;

-- -------------------------------------------------------- demo_session
-- One playthrough of one scenario. Created only by services/api (service
-- role) so the server is authoritative from t=0 — unlike `legs`, which
-- clients insert directly in the old flow.
create table demo_session (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,          -- client-generated anon id (localStorage), not a wallet
  scenario    text not null check (scenario in
                ('first_contact','takedown','through_its_eyes','the_stash','burn','the_setup')),
  origin_lat  double precision not null,
  origin_lng  double precision not null,
  state       text not null default 'active' check (state in ('active','ended')),
  end_reason  text check (end_reason in
                ('timeout','contact_lost','manual','resolved','escaped')),
  started_at  timestamptz not null default now(),
  ends_at     timestamptz not null,
  created_at  timestamptz not null default now(),
  agent_id      text,
  result_hash   text,
  skill_versions jsonb
);

-- ---------------------------------------------------- rungent_instance
-- NEVER exposed to clients. No RLS policy of any kind — service-role only.
create table rungent_instance (
  session_id        uuid primary key references demo_session(id) on delete cascade,
  true_lat          double precision not null,
  true_lng          double precision not null,
  true_alt          double precision not null default 0,
  -- Committed route: snapped once at spawn time (or a straight-line
  -- fallback), never recomputed per tick.
  route_polyline    jsonb not null default '[]'::jsonb,
  route_length_m    double precision not null default 0,
  route_progress_m  double precision not null default 0,
  route_direction   smallint not null default 1 check (route_direction in (1,-1)),
  heading_deg       double precision not null default 0,
  -- 'bike': Scenario 4 (The Setup) only, set once the strategy layer buys a
  -- placed bike item — a real speed-cap change (SPEED_BIKE_MS), not just a
  -- cosmetic label. Jammed movement is NOT a separate mode: it's still
  -- reported as 'walk', just slower, to avoid a second client-side mapping.
  mode              text not null default 'walk' check (mode in ('idle','walk','run','hide','bike')),
  energy            double precision not null default 100,
  state             text not null default 'roaming'
                    check (state in ('roaming','engaged','lost','occluded')),
  wallet_balance    numeric not null default 0,
  first_engaged_at  timestamptz,
  glanced           boolean not null default false,
  -- Scenario 2 (Takedown): server-accumulated continuous lock/proximity
  -- durations, maintained by the movement tick, never by the client.
  lock_ms           double precision not null default 0,
  collide_ms        double precision not null default 0,
  -- Set while the Rungent has deliberately detoured out of sight; the
  -- range-gated RPC below forces "not in range" until this passes, even if
  -- the true distance would otherwise reveal it.
  occluded_until    timestamptz,
  -- Scenario 3 (Burn): the real Rungent's own ping stream, generated once at
  -- spawn. A decoy deployment gets its own fresh id (generated in-memory in
  -- the tick loop, never stored here) — this is what lets the client tell
  -- "latest ping per stream" apart without ever learning which is real.
  ping_emitter_id   uuid not null default gen_random_uuid(),
  -- Scenario 6's own standalone strategy layer (through_its_eyes sessions
  -- only — first_contact never writes this): the latest narrated decision's
  -- rationale, shown verbatim as HUD text. Surfaced through
  -- get_rungent_spectator_view, not a new decision_log read path — this
  -- column is the only thing the client ever sees of it.
  pov_narration     text,
  updated_at        timestamptz not null default now()
);

-- -------------------------------------------------------------- rungent_ping
-- The delayed, client-visible breadcrumb.
create table rungent_ping (
  id          bigserial primary key,
  session_id  uuid not null references demo_session(id) on delete cascade,
  lat         double precision not null,
  lng         double precision not null,
  mode        text not null default 'walk' check (mode in ('idle','walk','run','hide')),
  emitted_at  timestamptz not null default now(),
  -- Scenario 3 (Burn): which stream this ping belongs to — an opaque id, not
  -- a "which one is fake" flag. is_decoy below exists for server-side/operator
  -- bookkeeping ONLY; it is deliberately never selected by any client-facing
  -- read path (see get_recent_pings_for_session), because a client that could
  -- read it would trivially solve the whole "read the tell" mechanic.
  emitter_id  uuid not null default gen_random_uuid(),
  is_decoy    boolean not null default false
);
create index rungent_ping_session_emitter_idx on rungent_ping (session_id, emitter_id, emitted_at desc);
create index rungent_ping_session_emitted_idx on rungent_ping (session_id, emitted_at desc);

-- -------------------------------------------------------------- hunter_track
-- Continuous, for later plausibility/anti-cheat checks. Written every
-- scenario from Scenario 1 onward; not read/validated until Scenario 2.
create table hunter_track (
  id           bigserial primary key,
  session_id   uuid not null references demo_session(id) on delete cascade,
  lat          double precision not null,
  lng          double precision not null,
  accuracy_m   double precision,
  -- Compass heading in degrees, 0=north. Nullable: Scenario 1 never sends
  -- one; Scenario 2 needs it to validate a shoot's bearing server-side.
  heading_deg  double precision,
  recorded_at  timestamptz not null default now()
);
create index hunter_track_session_recorded_idx on hunter_track (session_id, recorded_at desc);

-- ------------------------------------------------------------------ ar_item
-- Scenario 5 (The Stash). `lat/lng` are nullable and CHECKed against `mode`:
-- CARRIED items store NO location at all — position is the live session
-- position the game already has (§6.1's privacy argument, enforced here,
-- not just by convention).
create table ar_item (
  id                uuid primary key default gen_random_uuid(),
  session_id        uuid not null references demo_session(id) on delete cascade,
  owner_id          text,
  type              text not null default 'stash',
  mode              text not null default 'placed' check (mode in ('carried','placed','decoy')),
  lat               double precision,
  lng               double precision,
  is_bait           boolean not null default false,
  -- Verb-agnostic by design (§6.3): only 'steal' is implemented this
  -- increment, but the column and the generic committed/resolved states
  -- below mean DELIVER/PROTECT/TRADE are new transitions, not a rewrite.
  verb              text not null default 'steal' check (verb in ('steal','deliver','protect','trade')),
  state             text not null default 'available'
                    check (state in ('available','in_transit','resolved')),
  contest_state     text not null default 'idle'
                    check (contest_state in ('idle','approaching','aborted','committed','resolved')),
  commit_started_at timestamptz,
  contest_ms        double precision not null default 0,
  has_scope         boolean not null default false,
  has_concealment   boolean not null default false,
  result            text check (result in ('defended','stolen','recovered')),
  price             numeric not null default 0,
  -- Scenario 4 (The Setup) only. `owner_wallet` is collected from the player
  -- BEFORE deployment (unlike every other scenario's post-hoc claim wallet),
  -- because the Rungent's purchase settles autonomously mid-session, not on
  -- a player-initiated claim. The rest record that settlement (or the
  -- rationale for skipping it) for display, plus the jammer's own trigger +
  -- one-shot hunter-side-pot credit.
  owner_wallet          text,
  purchased_at          timestamptz,
  purchase_tx           text,
  purchase_rationale    text,
  owner_payout_amount   text,
  platform_rake_amount  text,
  jammer_triggered_at   timestamptz,
  pot_credit_tx         text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (
    (mode = 'carried' and lat is null and lng is null) or
    (mode in ('placed', 'decoy') and lat is not null and lng is not null)
  )
);

-- ---------------------------------------------------------------- engagement
create table engagement (
  id             uuid primary key default gen_random_uuid(),
  session_id     uuid not null references demo_session(id) on delete cascade,
  type           text not null check (type in ('shoot','collide','steal','defend')),
  requested_at   timestamptz not null default now(),
  -- true only for the single attempt that actually resolves the session
  -- (hit or a legitimate miss) — a request rejected for spoofing/staleness
  -- is still logged, with resolved=false, and does not consume the attempt.
  resolved       boolean not null default false,
  result         text,
  reason         text,
  -- Scenario 2 payout: set once a hunter wallet claims a hit, and again once
  -- (if) the on-chain transfer settles. Both nullable — a hit can go
  -- unclaimed, and a claim can succeed with settlement still pending/failed.
  hunter_wallet  text,
  settled_tx     text
);

-- Exactly one resolved engagement per session, enforced in the DB rather
-- than only in app code — mirrors the old flow's one-verified-catch-per-leg
-- index, so a race between two "resolving" requests cannot double-resolve.
create unique index engagement_one_resolved_per_session
  on engagement (session_id) where resolved = true;

-- -------------------------------------------------------------- decision_log
-- Scenario 3 (Burn): every strategy-layer call, with its full inputs and the
-- (validated) intent it produced — "training data and a demo artifact,"
-- reviewed directly via the Supabase SQL editor, not a player-facing feature.
create table decision_log (
  id          bigserial primary key,
  session_id  uuid not null references demo_session(id) on delete cascade,
  inputs      jsonb not null,
  intent      text not null,
  outcome     text,
  created_at  timestamptz not null default now(),
  agent_id      text,
  result_hash   text,
  skill_versions jsonb
);
create index decision_log_session_created_idx on decision_log (session_id, created_at desc);

-- ---------------------------------------------------------------- tile_budget
-- Scenario 6 tier 1's cost control (§7.2 commercial checks — Photorealistic
-- 3D Tiles is a paid Enterprise SKU past 1,000 free events/month). Not
-- session-scoped like everything else here — one row per UTC day, created
-- lazily by services/api. `tier1_enabled` is the runtime kill-switch: flip it
-- in the table editor and every client picks it up on its next check, no
-- redeploy. `tier1_requests` is a session-level counter (one increment per
-- POV session that actually uses tier 1, not per tile request) checked
-- against TIER1_DAILY_LIMIT in packages/shared/src/scenarioConfig.ts.
create table tile_budget (
  day            date primary key default current_date,
  tier1_requests integer not null default 0,
  tier1_enabled  boolean not null default true
);

-- ================================================================== RLS
alter table demo_session     enable row level security;
alter table rungent_instance enable row level security;
alter table rungent_ping     enable row level security;
alter table hunter_track     enable row level security;
alter table ar_item          enable row level security;
alter table engagement       enable row level security;
alter table decision_log     enable row level security;
alter table tile_budget      enable row level security;

-- demo_session: publicly readable (shareable/pollable session state).
create policy demo_session_public_read on demo_session
  for select to anon, authenticated using (true);

-- rungent_instance: NO policy, deliberately. DO NOT add a select policy here.

-- rungent_ping: readable only once stale. Keep the literal below hand-synced
-- with PING_DELAY_S in packages/shared/src/scenarioConfig.ts.
create policy rungent_ping_delayed_read on rungent_ping
  for select to anon, authenticated using (emitted_at < now() - interval '10 seconds');

-- hunter_track: clients write their own trail; nothing reads it back yet.
create policy hunter_track_public_write on hunter_track
  for insert to anon, authenticated with check (true);

-- ar_item: NO policy, deliberately — same reasoning as rungent_instance.
-- §6.1's privacy rule ("the item's location is never exposed to any other
-- player, in any form") is easiest to guarantee by never letting a client
-- select the row directly at all: lat/lng live on the same row as harmless
-- fields (contest_state, contest_ms), and RLS is row-level, not column-level,
-- so there's no partial-read policy that hides just the coordinates. All
-- reads go through get_rungent_stash_view() below, which redacts lat/lng
-- itself. Writes are service-role only (services/api), same as
-- rungent_instance — the client never inserts an ar_item row directly.
-- DO NOT add a select/insert policy here.

-- engagement: RLS enabled, zero policies — same as it's been since it was
-- first defined; no scenario using it needs client-side table access, only
-- POST /engage and POST /claim (service-role).

-- decision_log: NO policy, deliberately — same deny-all default as
-- rungent_instance. An operator reviews this directly (Supabase SQL editor),
-- never a player's own client.

-- tile_budget: NO policy, deliberately — same deny-all default. Clients
-- reach it only through services/api's GET /tile-budget and POST
-- /tile-budget/consume (service-role), never a direct table read.

-- ======================================================== range-gated access
-- The ONLY path by which a client learns the Rungent's live position.
-- Keep the literal radius below hand-synced with ENGAGEMENT_RADIUS_M.
create or replace function get_rungent_instance_for_session(
  p_session_id uuid,
  p_hunter_lat double precision,
  p_hunter_lng double precision
)
returns table (
  lat double precision,
  lng double precision,
  alt double precision,
  mode text,
  heading_deg double precision,
  state text,
  distance_m double precision,
  in_range boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  r rungent_instance%rowtype;
  d double precision;
  engagement_radius_m constant double precision := 75;
begin
  select * into r from rungent_instance where session_id = p_session_id;
  if not found then
    return;
  end if;

  -- Scenario 2's deliberate "cut behind a building" beat: force out-of-range
  -- while occluded, regardless of true distance. Scenario 1 rows never set
  -- this column, so their behaviour is unchanged.
  if r.occluded_until is not null and r.occluded_until > now() then
    return query select
      null::double precision, null::double precision, null::double precision,
      null::text, null::double precision, r.state, null::double precision, false;
    return;
  end if;

  -- Scenario 3's hide beat: "no pings at all" means genuinely undetectable,
  -- not just unannounced — force out-of-range while mode='hide' regardless
  -- of true distance, same reasoning as the occlusion window above. No other
  -- scenario ever sets mode='hide', so this is a no-op for them.
  if r.mode = 'hide' then
    return query select
      null::double precision, null::double precision, null::double precision,
      null::text, null::double precision, r.state, null::double precision, false;
    return;
  end if;

  d := ST_DistanceSphere(
    ST_MakePoint(r.true_lng, r.true_lat),
    ST_MakePoint(p_hunter_lng, p_hunter_lat)
  );

  if d > engagement_radius_m then
    return query select
      null::double precision, null::double precision, null::double precision,
      null::text, null::double precision, r.state, null::double precision, false;
  else
    return query select
      r.true_lat, r.true_lng, r.true_alt, r.mode, r.heading_deg, r.state, d, true;
  end if;
end;
$$;

revoke all on function get_rungent_instance_for_session from public;
grant execute on function get_rungent_instance_for_session to anon, authenticated;

-- ============================================================ spectator view
-- Scenario 6 (tier 3): streams TRUE position, unrestricted by engagement
-- radius — deliberately more than get_rungent_instance_for_session ever
-- reveals. Safe ONLY because it is scenario-gated below: it refuses any
-- session whose scenario could ever produce an adjudicated engagement (i.e.
-- ANYTHING but first_contact/through_its_eyes, both fail-state-free by
-- design). Do not widen this allow-list without re-checking that the added
-- scenario truly has no engagement path — this is what stops a hunter mid
-- Takedown from calling this RPC on their own session to see the truth.
create or replace function get_rungent_spectator_view(p_session_id uuid)
returns table (
  lat double precision,
  lng double precision,
  alt double precision,
  heading_deg double precision,
  mode text,
  route_polyline jsonb,
  route_length_m double precision,
  route_progress_m double precision,
  hunter_lat double precision,
  hunter_lng double precision,
  hunter_recorded_at timestamptz,
  pov_narration text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  s demo_session%rowtype;
  r rungent_instance%rowtype;
begin
  select * into s from demo_session where id = p_session_id;
  if not found or s.scenario not in ('first_contact', 'through_its_eyes') then
    return;
  end if;

  select * into r from rungent_instance where session_id = p_session_id;
  if not found then
    return;
  end if;

  return query
  select
    r.true_lat, r.true_lng, r.true_alt, r.heading_deg, r.mode,
    r.route_polyline, r.route_length_m, r.route_progress_m,
    h.lat, h.lng, h.recorded_at,
    r.pov_narration
  from (select 1) as _dummy
  left join lateral (
    -- hunter_track.lat/lng must be qualified: the function's own OUT
    -- parameters (returns table(lat, lng, ...)) are plpgsql variables
    -- visible in this scope too, so bare `lat`/`lng` here is ambiguous
    -- between the OUT param and the column (Postgres: "column reference
    -- \"lat\" is ambiguous").
    select hunter_track.lat, hunter_track.lng, hunter_track.recorded_at from hunter_track
    where session_id = p_session_id
    order by recorded_at desc
    limit 1
  ) h on true;
end;
$$;

revoke all on function get_rungent_spectator_view from public;
grant execute on function get_rungent_spectator_view to anon, authenticated;

-- ================================================================ stash view
-- Scenario 5 (The Stash). Three reveal rules layered on one row, deliberately
-- different from each other:
--   - true position: revealed only once contest_state is committed/resolved
--     (the "loud, unmissable 8-second timer" is meant to be fully visible),
--     or via the same distance-based AR reveal every other scenario uses.
--   - `visible`: the "AM I VISIBLE" gauge — a boolean, always computed and
--     always returned regardless of the above, because a boolean can't leak
--     a position the way a raw lat/lng would. Implements §6.2's formula
--     exactly: detected = distance <= least(current_awareness, current_signature).
--   - item lat/lng: only for placed/decoy (carried has none to reveal), and
--     only back to whoever already knows this session_id — i.e. the same
--     player who placed it. Never exposed to a third party by any path.
-- Keep the literal radii below hand-synced with scenarioConfig.ts's
-- AWARENESS_RADIUS_M / COMMIT_AWARENESS_M / CONCEAL_SIGNATURE_M / ENGAGEMENT_RADIUS_M.
create or replace function get_rungent_stash_view(
  p_session_id uuid,
  p_hunter_lat double precision,
  p_hunter_lng double precision
)
returns table (
  lat double precision,
  lng double precision,
  alt double precision,
  heading_deg double precision,
  mode text,
  contest_state text,
  contest_ms double precision,
  -- ar_item.state, not contest_state: once stolen, contest_state flips to
  -- 'resolved' immediately even though the recovery chase is still ongoing
  -- (item_state='in_transit') — the client needs both to tell "defense
  -- window, still committed" apart from "recovery chase in progress" apart
  -- from "truly done" (item_state='resolved').
  item_state text,
  visible boolean,
  item_lat double precision,
  item_lng double precision
)
language plpgsql
security definer
set search_path = public
as $$
declare
  r rungent_instance%rowtype;
  it ar_item%rowtype;
  d double precision;
  awareness_radius_m double precision;
  signature_radius_m double precision;
  reveal boolean;
  engagement_radius_m constant double precision := 75;
  base_awareness_m constant double precision := 90;
  commit_awareness_m constant double precision := 35;
  conceal_signature_m constant double precision := 40;
begin
  select * into r from rungent_instance where session_id = p_session_id;
  if not found then
    return;
  end if;

  select * into it from ar_item where session_id = p_session_id limit 1;
  if not found then
    return;
  end if;

  d := ST_DistanceSphere(
    ST_MakePoint(r.true_lng, r.true_lat),
    ST_MakePoint(p_hunter_lng, p_hunter_lat)
  );

  awareness_radius_m := case when it.contest_state = 'committed' then commit_awareness_m else base_awareness_m end;
  signature_radius_m := case when it.has_concealment then conceal_signature_m else 999999 end;
  reveal := it.contest_state in ('committed', 'resolved') or d <= engagement_radius_m;

  return query select
    case when reveal then r.true_lat end,
    case when reveal then r.true_lng end,
    case when reveal then r.true_alt end,
    case when reveal then r.heading_deg end,
    r.mode,
    it.contest_state,
    it.contest_ms,
    it.state,
    d <= least(awareness_radius_m, signature_radius_m),
    case when it.mode in ('placed', 'decoy') then it.lat end,
    case when it.mode in ('placed', 'decoy') then it.lng end;
end;
$$;

revoke all on function get_rungent_stash_view from public;
grant execute on function get_rungent_stash_view to anon, authenticated;

-- ============================================================ recent pings
-- Scenario 3 (Burn): the decoy mechanic. Returns the latest ping per distinct
-- emitter_id, among pings old enough to be revealed — deliberately does NOT
-- return is_decoy. There is nothing in this result a client could use to
-- tell which stream is real; that's the whole point of the mechanic (see the
-- emitter_id column comment on rungent_ping). Keep the literal age below
-- hand-synced with PING_DELAY_S, same caveat as rungent_ping_delayed_read.
create or replace function get_recent_pings_for_session(p_session_id uuid)
returns table (
  emitter_id uuid,
  lat double precision,
  lng double precision,
  mode text,
  emitted_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select distinct on (emitter_id) emitter_id, lat, lng, mode, emitted_at
  from rungent_ping
  where session_id = p_session_id
    and emitted_at < now() - interval '10 seconds'
  order by emitter_id, emitted_at desc;
$$;

revoke all on function get_recent_pings_for_session from public;
grant execute on function get_recent_pings_for_session to anon, authenticated;

-- ============================================================== setup view
-- Scenario 4 (The Setup): unrestricted true position, deliberately. Unlike
-- get_rungent_spectator_view, this is NOT reachable for any scenario but
-- 'the_setup' (checked below, not by convention) — the_setup's jammer branch
-- IS adjudicated (a subsequent /engage), but there is only ever one viewer
-- of this session (the player who placed the item), so there is no
-- other-party fairness concern the way a public spectator link would have.
-- The jammer's post-reveal chase still goes through the normal range-gated
-- get_rungent_instance_for_session / AR combat path, unchanged. "Live" here
-- means genuinely undelayed, not the 120s rungent_ping feed every other
-- scenario uses — this scenario's ~50s approach-to-item beat would never see
-- a single breadcrumb under that delay.
create or replace function get_rungent_setup_view(p_session_id uuid)
returns table (
  lat                   double precision,
  lng                   double precision,
  alt                   double precision,
  heading_deg           double precision,
  mode                  text,
  item_type             text,
  item_lat              double precision,
  item_lng              double precision,
  price                 text,
  purchased_at          timestamptz,
  purchase_tx           text,
  purchase_rationale    text,
  owner_payout_amount   text,
  platform_rake_amount  text,
  jammer_triggered_at   timestamptz
)
language sql
security definer
set search_path = public
as $$
  select r.true_lat, r.true_lng, r.true_alt, r.heading_deg, r.mode,
         i.type, i.lat, i.lng, i.price::text, i.purchased_at, i.purchase_tx, i.purchase_rationale,
         i.owner_payout_amount, i.platform_rake_amount, i.jammer_triggered_at
  from rungent_instance r
  join demo_session s on s.id = r.session_id
  left join ar_item i on i.session_id = r.session_id
  where r.session_id = p_session_id and s.scenario = 'the_setup';
$$;

revoke all on function get_rungent_setup_view from public;
grant execute on function get_rungent_setup_view to anon, authenticated;
