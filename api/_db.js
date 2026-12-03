// Shared helpers for the club API. Files starting with "_" are not routes.
import { neon } from '@neondatabase/serverless';
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { cleanName, nameKey } from './_names.js';
import { reportError } from './_report.js';
import { netKey, lockSeconds, waitText } from './_limits.js';
import { findDevice, parseDeviceKey, keyPart } from './_orgkeys.js';
import { sessionOrganizer, sessionPlayer, sessionClubAccess } from './_session.js';

let sql = null;
let ready = null;

export function db() {
  if (!sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw Object.assign(new Error('Database is not configured'), { status: 500 });
    sql = neon(url);
  }
  return sql;
}

// Creates the tables on first use. Safe to run repeatedly.
export function ensureSchema() {
  if (!ready) {
    const q = db();
    ready = (async () => {
      await q`CREATE TABLE IF NOT EXISTS clubs (
        code text PRIMARY KEY,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE TABLE IF NOT EXISTS games (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        data jsonb NOT NULL,
        ended_at bigint NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        PRIMARY KEY (club, id)
      )`;
      await q`CREATE TABLE IF NOT EXISTS roster (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        name_key text NOT NULL,
        name text NOT NULL,
        PRIMARY KEY (club, name_key)
      )`;
      await q`CREATE INDEX IF NOT EXISTS games_club_ended ON games (club, ended_at DESC)`;
      await q`CREATE TABLE IF NOT EXISTS lookup_fails (
        ip text NOT NULL,
        at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE INDEX IF NOT EXISTS lookup_fails_ip_at ON lookup_fails (ip, at)`;
      await q`ALTER TABLE lookup_fails ADD COLUMN IF NOT EXISTS id bigserial`;
      // Per-club counters for the game limits, updated atomically in reserveGames().
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS quick boolean NOT NULL DEFAULT false`; // a throwaway room that holds one live game for a phone with no club (api/club.js room:true)
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS window_start timestamptz NOT NULL DEFAULT now()`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS window_count int NOT NULL DEFAULT 0`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS total_count int NOT NULL DEFAULT 0`; // unused legacy lifetime counter (replaced by live games count; kept additive until manual drop)
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS pin_hash text`; // organizer PIN, salted scrypt hash
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS owner_hash text`; // hash of the creating phone's token
      // Moving to a new phone (api/transfer.js): encrypted one-time bundles, and a hashed single-use creator recovery code.
      await q`CREATE TABLE IF NOT EXISTS transfers (
        id_hash text PRIMARY KEY,
        blob text NOT NULL,
        expires_at timestamptz NOT NULL
      )`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS recovery_hash text`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS recovery_expires timestamptz`;
      // UNUSED LEGACY (old shop, levels and prestige were removed): clubs.shop, clubs.total_count, roster.equipped and roster.prestige
      // are no longer read or written. The purchases table (plus purchases_club_name) is never inserted into or read; only rename/anonymise
      // still update/delete legacy rows for data rights until the table is manually dropped. Kept additive here; roster.claim_hash/paddles/avatar/dupr/rewards_public are live.
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS shop jsonb`;
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS claim_hash text`; // hash of the token on the phone that claimed this name
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS equipped jsonb NOT NULL DEFAULT '{}'::jsonb`;
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS paddles jsonb`; // L14: {list: [{id, name, photo?}], used: {gameId: paddleId}}, private to the player's phone
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS avatar jsonb`; // {type: emoji|icon|photo, value}; none means initials
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS prestige jsonb`; // unused legacy: {count, xpAt}
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS dupr_rating numeric(4,3)`; // self-reported, display only (see _dupr.js)
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS dupr_set_at timestamptz`;
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS rewards_public boolean NOT NULL DEFAULT false`; // true: other club members see this player's worn ring and paddle colour when the club has rewards on (opt-in)
      await q`CREATE TABLE IF NOT EXISTS purchases (
        id bigserial PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        name_key text NOT NULL,
        item_id text NOT NULL,
        item_name text NOT NULL,
        price int NOT NULL,
        is_reward boolean NOT NULL DEFAULT false,
        given_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE INDEX IF NOT EXISTS purchases_club_name ON purchases (club, name_key)`;
      // Events (tournaments and rotating-partner sessions): one JSON document per event. `version` lets two phones
      // saving different matches at once take turns (see mutate() in events.js). Finished matches also become
      // ordinary rows in `games`, so the record, ratings and leaderboard need no changes.
      await q`CREATE TABLE IF NOT EXISTS events (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        data jsonb NOT NULL,
        version int NOT NULL DEFAULT 1,
        status text NOT NULL DEFAULT 'live',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        PRIMARY KEY (club, id)
      )`;
      await q`CREATE INDEX IF NOT EXISTS events_club_updated ON events (club, updated_at DESC)`;
      // The public, read-only link to an event's bracket (see _share.js and bracket.js). Null means not shared.
      await q`ALTER TABLE events ADD COLUMN IF NOT EXISTS share_token text`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS events_share_token ON events (share_token) WHERE share_token IS NOT NULL`;
      // Watch scoring (prototype): one row per live game being scored on a phone. The phone publishes
      // its state; a watch appends point/undo intents (numbered by seq) that the phone then applies.
      await q`CREATE TABLE IF NOT EXISTS live_games (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        state jsonb NOT NULL,
        intents jsonb NOT NULL DEFAULT '[]'::jsonb,
        seq int NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, id)
      )`;

      await q`ALTER TABLE live_games ADD COLUMN IF NOT EXISTS secret_hash text`; // sha256 of the per-game secret that watch intents must carry
      await q`ALTER TABLE live_games ADD COLUMN IF NOT EXISTS stack jsonb NOT NULL DEFAULT '[]'::jsonb`; // states before each server-applied rally, for server-side undo
      await q`ALTER TABLE live_games ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 0`; // bumps on every server-held change; scorers pass the version they saw
      // Apple Watch (see _watch.js). A pairing is the short-lived QR a watch shows; it has no club until a phone claims it. A link is a linked
      // watch: only a hash of its token is kept (null until the watch collects it). Links cascade from clubs; `watch_links` on a live game lists
      // the links allowed to score it and `ops` its last tap ids (a retried tap is not counted twice).
      await q`CREATE TABLE IF NOT EXISTS watch_pairings (
        id_hash text PRIMARY KEY,
        poll_hash text NOT NULL,
        short_hash text,
        confirm text NOT NULL,
        label text,
        tries int NOT NULL DEFAULT 0,
        polls int NOT NULL DEFAULT 0,
        expires_at timestamptz NOT NULL,
        claimed_link text
      )`;
      await q`CREATE INDEX IF NOT EXISTS watch_pairings_short ON watch_pairings (short_hash) WHERE short_hash IS NOT NULL`;
      await q`CREATE TABLE IF NOT EXISTS watch_links (
        id text PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        token_hash text UNIQUE,
        revoke_hash text NOT NULL,
        label text,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz
      )`;
      await q`CREATE INDEX IF NOT EXISTS watch_links_club ON watch_links (club)`;
      await q`ALTER TABLE live_games ADD COLUMN IF NOT EXISTS watch_links text[] NOT NULL DEFAULT '{}'`;
      // Single-game watch links: a link with `game_id` set may only read and score that one live game and lasts hours, not months. An offer is the
      // short code a scoring phone shows so a watch can attach to its game; a hash of it is kept, it is used once and lapses in minutes.
      await q`ALTER TABLE watch_links ADD COLUMN IF NOT EXISTS game_id text`;
      await q`CREATE TABLE IF NOT EXISTS watch_offers (
        id_hash text PRIMARY KEY,
        short_hash text NOT NULL,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        game_id text NOT NULL,
        confirm text NOT NULL,
        tries int NOT NULL DEFAULT 0,
        expires_at timestamptz NOT NULL
      )`;
      await q`CREATE INDEX IF NOT EXISTS watch_offers_short ON watch_offers (short_hash)`;
      await q`CREATE INDEX IF NOT EXISTS watch_offers_game ON watch_offers (club, game_id)`;
      await q`ALTER TABLE live_games ADD COLUMN IF NOT EXISTS ops jsonb NOT NULL DEFAULT '[]'::jsonb`;
      // Private reference data typed into an imported sheet: { "player name": "DUPR ID" }. Kept out of `data` on purpose, so no
      // event view, spectator page or export can include it. Only an organizer can read it (events.js, action 'refs').
      await q`ALTER TABLE events ADD COLUMN IF NOT EXISTS refs jsonb`;

      // Club code rotation. A club keeps its original `code` as a permanent internal key; the code people type is
      // `public_code` once one has been generated. Retired codes stay in club_aliases until `expires_at`, then stop working.
      await q`ALTER TABLE games ADD COLUMN IF NOT EXISTS rally_log text`; // who won each rally (see _rallylog.js); only for games scored live
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS public_code text`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS clubs_public_code ON clubs (public_code) WHERE public_code IS NOT NULL`;
      await q`CREATE TABLE IF NOT EXISTS club_aliases (
        code text PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL
      )`;
      // Optional accounts (passkeys; see account.js). Nothing here is read by the no-login paths.
      await q`CREATE TABLE IF NOT EXISTS accounts (
        id text PRIMARY KEY,
        display_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE TABLE IF NOT EXISTS passkeys (
        id text PRIMARY KEY,
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        public_key text NOT NULL,
        alg int NOT NULL,
        sign_count bigint NOT NULL DEFAULT 0,
        transports text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz
      )`;
      await q`CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys (account_id)`;
      // The RP ID a passkey was created under; null = the deployment's legacy RP ID (see account.js), so older passkeys keep verifying.
      await q`ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS rp_id text`;
      await q`ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS label text NOT NULL DEFAULT ''`;
      await q`ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS aaguid text`;
      await q`ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS backed_up boolean NOT NULL DEFAULT false`;
      await q`ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS device_type text`;
      // Only the SHA-256 of the session token is stored, so a copy of the table can't be used to sign in.
      await q`CREATE TABLE IF NOT EXISTS sessions (
        id_hash text PRIMARY KEY,
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`;
      await q`CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account_id)`;
      await q`CREATE TABLE IF NOT EXISTS auth_challenges (
        id text PRIMARY KEY,
        challenge text NOT NULL,
        kind text NOT NULL,
        account_id text,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      // A club identity (a claimed player name, or the club creator's phone) an account has proven it holds. `proof` is the
      // stored token hash at link time: if an organizer later releases the name, it no longer matches and the link is stale.
      await q`CREATE TABLE IF NOT EXISTS account_identities (
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        kind text NOT NULL,
        name_key text NOT NULL DEFAULT '',
        proof text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, kind, name_key)
      )`;
      await q`CREATE INDEX IF NOT EXISTS account_identities_account ON account_identities (account_id)`;
      // Durable club membership per signed-in account: allows session-backed organizer/player auth across devices without
      // rotating single-phone tokens. Cascades from both accounts and clubs; player links are still verified live against roster.
      await q`CREATE TABLE IF NOT EXISTS account_clubs (
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        role text NOT NULL DEFAULT 'member',
        player_name_key text,
        joined_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, club)
      )`;
      await q`CREATE INDEX IF NOT EXISTS account_clubs_club ON account_clubs (club)`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS account_clubs_unique_player ON account_clubs (club, player_name_key) WHERE player_name_key IS NOT NULL`;
      // Email sign-in (see account.js, _mail.js). An address is stored only because signing in by email needs it; it goes with the account.
      await q`CREATE TABLE IF NOT EXISTS account_emails (
        email text PRIMARY KEY,
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz
      )`;
      await q`CREATE INDEX IF NOT EXISTS account_emails_account ON account_emails (account_id)`;
      // A pending sign-in link: only the SHA-256 of the token is kept, the row is deleted when used, and it expires after 15 minutes.
      await q`CREATE TABLE IF NOT EXISTS email_links (
        token_hash text PRIMARY KEY,
        email text NOT NULL,
        account_id text REFERENCES accounts(id) ON DELETE CASCADE,
        name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`;
      // Where a renamed or merged player went, so a phone that still holds the old name can follow it (see players.js).
      await q`CREATE TABLE IF NOT EXISTS name_changes (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        old_key text NOT NULL,
        new_name text NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, old_key)
      )`;
      // Roles and membership (see _members.js). `role` is null for an ordinary member or 'organizer' for a co-organizer; the club's
      // creating phone and the PIN are the other ways to organize. `blocked_at` keeps a removed name from being claimed again.
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS role text`;
      await q`ALTER TABLE roster ADD COLUMN IF NOT EXISTS blocked_at timestamptz`;
      await q`CREATE TABLE IF NOT EXISTS club_audit (
        id bigserial PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        at timestamptz NOT NULL DEFAULT now(),
        actor text NOT NULL,
        actor_name text,
        action text NOT NULL,
        target text,
        detail jsonb
      )`;
      await q`CREATE INDEX IF NOT EXISTS club_audit_club_at ON club_audit (club, at DESC)`;
      // Set when an organizer undoes a logged role change or rename (see _undo.js); a row can be undone once.
      await q`ALTER TABLE club_audit ADD COLUMN IF NOT EXISTS undone_at timestamptz`;
      // Seasons ended early (see _seasons.js): each row is the moment a season was closed and the name of the one that began.
      await q`CREATE TABLE IF NOT EXISTS club_seasons (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        starts_at bigint NOT NULL,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, starts_at)
      )`;
      // Friendly clubs linked into one leaderboard (see _clublinks.js): a row is an invite until club_b accepts it, then a live link. Either club's row goes with the club.
      await q`CREATE TABLE IF NOT EXISTS club_links (
        id text PRIMARY KEY,
        club_a text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        club_b text REFERENCES clubs(code) ON DELETE CASCADE,
        invite text,
        invite_expires timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        accepted_at timestamptz
      )`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS club_links_invite ON club_links (invite) WHERE invite IS NOT NULL`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS club_links_pair ON club_links (least(club_a, club_b), greatest(club_a, club_b)) WHERE club_b IS NOT NULL`;
      await q`CREATE INDEX IF NOT EXISTS club_links_a ON club_links (club_a)`;
      await q`CREATE INDEX IF NOT EXISTS club_links_b ON club_links (club_b)`;
      // Game confirmation, duplicate marks and the audit trail (see _confirm.js and _audit.js). All additive.
      await q`ALTER TABLE games ADD COLUMN IF NOT EXISTS confirmed_by text`; // 'organizer' or the confirming player's name key
      await q`ALTER TABLE games ADD COLUMN IF NOT EXISTS confirmed_at timestamptz`;
      await q`ALTER TABLE games ADD COLUMN IF NOT EXISTS dup_ok boolean NOT NULL DEFAULT false`; // an organizer said "these are two different games"
      // Rewards ledger (_economy.js, _economysync.js): one append-only row per earn or spend, per player per club. name_key only (no display name), so
      // a rename/merge moves the rows (_rename.js), anonymise deletes them (players.js) and the club's deletion cascades. Private to the player's phone.
      await q`CREATE TABLE IF NOT EXISTS reward_ledger (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        name_key text NOT NULL,
        id text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('earn', 'spend')),
        amount int NOT NULL CHECK ((kind = 'earn' AND amount > 0) OR (kind = 'spend' AND amount < 0)),
        reason text NOT NULL,
        day text,
        streak int,
        at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, name_key, id)
      )`;
      // Rewards shop (_economyshop.js): the cosmetics a player bought, one row per item, name_key only (rename/merge moves them, anonymise deletes
      // them, the club's deletion cascades). `worn`: at most one worn item per slot, set only through the wear action.
      await q`CREATE TABLE IF NOT EXISTS reward_items (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        name_key text NOT NULL,
        item text NOT NULL,
        slot text NOT NULL,
        worn boolean NOT NULL DEFAULT false,
        at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, name_key, item)
      )`;
      await q`ALTER TABLE reward_items ADD COLUMN IF NOT EXISTS shiny boolean NOT NULL DEFAULT false`; // the pet is worn in its shiny coat (only ever true when shiny_owned)
      await q`ALTER TABLE reward_items ADD COLUMN IF NOT EXISTS shiny_owned boolean NOT NULL DEFAULT false`; // the owner bought this pet's weekly shiny coat (kept for good, keeps the pet's level)
      await q`UPDATE reward_items SET shiny_owned = true WHERE shiny AND NOT shiny_owned`; // the old free toggle: a coat already switched on stays owned
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS rewards boolean NOT NULL DEFAULT false`; // true: the club shows the daily play streak and free points (off until an organizer turns it on)
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS mystery_box boolean NOT NULL DEFAULT false`; // true: the club enables the mystery box (off by default, requires rewards too)
      // Manage shop (_economyprices.js): a club's own price for a shop item or the mystery box (item 'box'); no row = the catalogue price. No names stored; cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS club_shop_prices (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        item text NOT NULL,
        price int NOT NULL CHECK (price BETWEEN 1 AND 99999),
        PRIMARY KEY (club, item)
      )`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS require_confirmation boolean NOT NULL DEFAULT false`; // true: unconfirmed games don't count toward ratings and achievements
      await q`CREATE TABLE IF NOT EXISTS game_audit (
        id bigserial PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        game text NOT NULL DEFAULT '',
        action text NOT NULL,
        actor text NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        before jsonb,
        after jsonb,
        note text
      )`;
      await q`CREATE INDEX IF NOT EXISTS game_audit_club_at ON game_audit (club, at DESC)`;
      // Delete club (club.js): when set, the club and everything in it is removed once this time passes. Until then an organizer can undo it.
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS delete_at timestamptz`;
      // Open play court board (_courtboard.js): one row per club, the whole board as JSON; version guards concurrent changes.
      await q`CREATE TABLE IF NOT EXISTS court_boards (
        club text PRIMARY KEY REFERENCES clubs(code) ON DELETE CASCADE,
        data jsonb NOT NULL,
        version int NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
      // Public result pages (results.js, result.js). Off per club until an organizer turns it on; a link is one row, revoking deletes it.
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS public_results boolean NOT NULL DEFAULT false`;
      // Organizer-posted extras (club.js set-pay-link, set-note): an https "how to pay" link and a pinned note. Empty = none.
      // Boost events (_economyboost.js): a window in which game Dinks (and optionally XP) are doubled. No names; cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS club_boosts (
        id bigserial PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL,
        xp boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE INDEX IF NOT EXISTS club_boosts_club ON club_boosts (club, ends_at DESC)`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS pay_link text`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS pinned_note text`;
      await q`CREATE TABLE IF NOT EXISTS result_shares (
        token text PRIMARY KEY,
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        kind text NOT NULL,
        game text,
        from_ms bigint,
        to_ms bigint,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS result_shares_game ON result_shares (club, game) WHERE game IS NOT NULL`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS result_shares_session ON result_shares (club, from_ms, to_ms) WHERE game IS NULL`;
      // Pickup sessions (_sessions.js): 24 hours, their own code, no link to any club (so no club cascade or export involves them).
      // Rows are refused once expires_at has passed and deleted as the app is used; the children go with the session.
      await q`CREATE TABLE IF NOT EXISTS pickup_sessions (
        code text PRIMARY KEY,
        name text NOT NULL DEFAULT '',
        host_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`;
      await q`CREATE INDEX IF NOT EXISTS pickup_sessions_expires ON pickup_sessions (expires_at)`;
      await q`CREATE TABLE IF NOT EXISTS pickup_players (
        session text NOT NULL REFERENCES pickup_sessions(code) ON DELETE CASCADE,
        name_key text NOT NULL,
        name text NOT NULL,
        joined_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (session, name_key)
      )`;
      // Push notifications (_push.js): one row per phone that opted in for a club, tied to the claimed player name. Cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS push_subs (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        endpoint text NOT NULL,
        name_key text NOT NULL,
        p256dh text NOT NULL,
        auth text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, endpoint)
      )`;
      await q`CREATE INDEX IF NOT EXISTS push_subs_club_name ON push_subs (club, name_key)`;
      await q`ALTER TABLE push_subs ADD COLUMN IF NOT EXISTS categories text[]`; // null = every category (what a device had before categories existed); see PUSH_CATEGORIES in _push.js
      await q`ALTER TABLE push_subs ADD COLUMN IF NOT EXISTS organizer boolean NOT NULL DEFAULT false`; // a device subscribed with the creating phone's owner token, so organizer pushes (_approvals.js) reach it
      await q`CREATE TABLE IF NOT EXISTS pickup_games (
        session text NOT NULL REFERENCES pickup_sessions(code) ON DELETE CASCADE,
        id text NOT NULL,
        data jsonb NOT NULL,
        ended_at bigint NOT NULL,
        PRIMARY KEY (session, id)
      )`;
      // Dink Rating v2 (api/_rating_store.js): rebuilt from the games, so every table here can be dropped and refilled.
      await q`CREATE TABLE IF NOT EXISTS rating_state (
        club text PRIMARY KEY REFERENCES clubs(code) ON DELETE CASCADE,
        version int NOT NULL,
        digest text NOT NULL,
        built_at timestamptz NOT NULL DEFAULT now()
      )`;
      await q`CREATE TABLE IF NOT EXISTS rating_history (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        mode text NOT NULL,
        pkey text NOT NULL,
        n int NOT NULL,
        game_id text NOT NULL,
        at bigint NOT NULL,
        rating float8 NOT NULL,
        name text NOT NULL,
        PRIMARY KEY (club, mode, pkey, n)
      )`;
      await q`CREATE TABLE IF NOT EXISTS rating_changelog (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        version int NOT NULL,
        at timestamptz NOT NULL DEFAULT now(),
        moves jsonb NOT NULL,
        PRIMARY KEY (club, version)
      )`;
      // Leagues and ladders (see _leagues.js): one JSON document each, version-guarded like events. Their matches also become rows in `games`.
      await q`CREATE TABLE IF NOT EXISTS leagues (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        data jsonb NOT NULL,
        version int NOT NULL DEFAULT 1,
        status text NOT NULL DEFAULT 'live',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        PRIMARY KEY (club, id)
      )`;
      // The public, read-only link to a league or ladder (see _share.js and bracket.js). Null means not shared.
      await q`ALTER TABLE leagues ADD COLUMN IF NOT EXISTS share_token text`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS leagues_share_token ON leagues (share_token) WHERE share_token IS NOT NULL`;
      // Reactions on finished games (see _reactions.js). Cascades with both the club and the game.
      await q`CREATE TABLE IF NOT EXISTS game_reactions (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        game_id text NOT NULL,
        name_key text NOT NULL,
        name text NOT NULL,
        reaction text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, game_id, name_key, reaction),
        FOREIGN KEY (club, game_id) REFERENCES games(club, id) ON DELETE CASCADE
      )`;
      await q`CREATE INDEX IF NOT EXISTS game_reactions_club_game ON game_reactions (club, game_id)`;
      await q`CREATE INDEX IF NOT EXISTS game_reactions_club_name ON game_reactions (club, name_key)`;
      // Game nights with In / Maybe / Out RSVPs (see _gamenights.js). Cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS game_nights (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        title text NOT NULL,
        starts_at bigint NOT NULL,
        location text NOT NULL DEFAULT '',
        note text NOT NULL DEFAULT '',
        cap int,
        status text NOT NULL DEFAULT 'open',
        reminded_at timestamptz,
        reminder_count int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, id)
      )`;
      await q`CREATE INDEX IF NOT EXISTS game_nights_club_starts ON game_nights (club, starts_at)`;
      await q`CREATE TABLE IF NOT EXISTS game_night_rsvps (
        club text NOT NULL,
        night_id text NOT NULL,
        name_key text NOT NULL,
        name text NOT NULL,
        status text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, night_id, name_key),
        FOREIGN KEY (club, night_id) REFERENCES game_nights(club, id) ON DELETE CASCADE
      )`;
      await q`CREATE INDEX IF NOT EXISTS game_night_rsvps_club_name ON game_night_rsvps (club, name_key)`;
      // Saved venues for a club (see _locations.js): club venue addresses, not personal data. Archived, never deleted, so old events keep their place. Cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS club_locations (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        name text NOT NULL,
        address text NOT NULL DEFAULT '',
        map_url text NOT NULL DEFAULT '',
        lat double precision,
        lng double precision,
        courts int,
        note text NOT NULL DEFAULT '',
        position int NOT NULL DEFAULT 0,
        is_default boolean NOT NULL DEFAULT false,
        archived_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, id)
      )`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS club_locations_default ON club_locations (club) WHERE is_default`;
      await q`ALTER TABLE club_locations ADD COLUMN IF NOT EXISTS geo_source text`; // 'osm' = lat/lng were confirmed on OpenStreetMap by the organizer's own browser; null = typed or none
      await q`ALTER TABLE game_nights ADD COLUMN IF NOT EXISTS location_id text`; // a saved place (club_locations.id); null = none (the free-text `location` is what older nights show)
      // Short-lived "ask an organizer to approve" requests (see _approvals.js). Only a hash of the asking phone's key is kept. Cascades with the club.
      // Calendar sync (see _calendarfeeds.js): the club's time zone (league times are wall clock), a random salt for event ids, and one
      // subscribable feed per club ('club') or player ('p:<name key>'). Never the link's token (an old feed keeps a hash of it). Cascades with the club.
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS time_zone text`;
      await q`ALTER TABLE clubs ADD COLUMN IF NOT EXISTS cal_salt text`;
      await q`CREATE TABLE IF NOT EXISTS calendar_feeds (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        scope text NOT NULL,
        token_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, scope)
      )`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS calendar_feeds_hash ON calendar_feeds (token_hash)`;
      // Show-again links: a keyed feed has no stored token, only a random id and a version (the link is an HMAC of them, see _calendarfeeds.js);
      // a feed made before this keeps its token hash until reset.
      await q`ALTER TABLE calendar_feeds ALTER COLUMN token_hash DROP NOT NULL`;
      await q`ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS feed_id text`;
      await q`ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS version integer`;
      await q`ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS last_used_at timestamptz`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS calendar_feeds_id ON calendar_feeds (feed_id)`;
      await q`CREATE TABLE IF NOT EXISTS approval_requests (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        name_key text NOT NULL,
        token_hash text NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        decided_at timestamptz,
        PRIMARY KEY (club, id)
      )`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_pending ON approval_requests (club, name_key) WHERE status = 'pending'`;
      // One row per phone unlocked for organizer actions (see _orgkeys.js). Only a hash of the phone's random key is kept; name_key is the
      // player the phone is linked to (a label for the list, kept in step by rename and anonymise). Cascades with the club.
      await q`CREATE TABLE IF NOT EXISTS organizer_devices (
        club text NOT NULL REFERENCES clubs(code) ON DELETE CASCADE,
        id text NOT NULL,
        key_hash text NOT NULL,
        name_key text,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (club, id)
      )`;
    })().catch(err => { ready = null; throw err; });
  }
  return ready;
}

export function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export async function readBody(req) {
  if (typeof req.body === 'string') {
    if (!req.body) return {};
    try { return JSON.parse(req.body); } catch { throw fail(400, 'The request was not valid JSON.'); }
  }
  if (Buffer.isBuffer(req.body)) {
    const text = req.body.toString('utf8');
    if (!text) return {};
    try { return JSON.parse(text); } catch { throw fail(400, 'The request was not valid JSON.'); }
  }
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw fail(413, 'That upload is too large.');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw fail(400, 'The request was not valid JSON.'); }
}

// Club codes: 6 characters from a 31-letter alphabet without look-alikes (no 0/O, 1/I/L): about 887 million codes.
// Guessing is throttled per network address (see requireClub), which makes enumerating codes impractical.
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCode(len = 6) { // pickup sessions ask for 8 (see _sessions.js)
  let out = '';
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(12))) {
      if (b < 248 && out.length < len) out += ALPHA[b % 31]; // 248 = 8 x 31, so every letter is equally likely
    }
  }
  return out;
}
export function cleanCode(raw) {
  const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{6}$/.test(code)) throw fail(400, 'Club codes are 6 letters and numbers.');
  return code;
}
// The caller's address as Vercel's edge reports it. Vercel sets x-vercel-forwarded-for and x-real-ip itself and
// overwrites any value a client sends, so callers can't pick a fresh address to dodge the limits.
export function clientIp(req) {
  const h = req.headers || {};
  const raw = h['x-vercel-forwarded-for'] || h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',').pop() || 'unknown';
  return netKey(String(raw).split(',')[0]); // an IPv6 caller is limited as a whole /64, not per address
}
// Rate-limit marks live in lookup_fails and only matter for a day, so old ones are dropped now and then. The same sweep
// removes clubs whose delete-club undo window has run out (the rows that belong to a club go with it: ON DELETE CASCADE).
export async function purgeMarks(sql) {
  if (Math.random() < 0.05) {
    await sql`DELETE FROM lookup_fails WHERE at < now() - interval '1 day'`;
    await sql`DELETE FROM clubs WHERE delete_at IS NOT NULL AND delete_at <= now()`;
  }
}
// Club creation: at most 10 per network (per /64 for IPv6) per hour, and 300 per hour across the whole app.
// Attempts are recorded before counting, and a refused one takes its own mark back off.
// Quick game rooms (one per shared game with no club) have their own, higher counts: a venue's courts share one network address.
const MAX_CREATES_PER_NET = 10, MAX_CREATES_GLOBAL = 300, MAX_ROOMS_PER_NET = 120, MAX_ROOMS_GLOBAL = 3000;
export async function throttleClubCreate(req, room = false) {
  const sql = db();
  await purgeMarks(sql);
  const p = room ? 'mkroom:' : 'mkclub:';
  for (const [key, max] of [[p + clientIp(req), room ? MAX_ROOMS_PER_NET : MAX_CREATES_PER_NET], [p + '*', room ? MAX_ROOMS_GLOBAL : MAX_CREATES_GLOBAL]]) {
    const [{ id }] = await sql`INSERT INTO lookup_fails (ip) VALUES (${key}) RETURNING id`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM lookup_fails WHERE ip = ${key} AND at > now() - interval '1 hour'`;
    if (Number(n) > max) {
      await sql`DELETE FROM lookup_fails WHERE id = ${id}`;
      throw fail(429, room ? 'Too many games were shared just now. Try again in a few minutes.' : 'Too many clubs were created just now. Try again in an hour.');
    }
  }
}
const MAX_FAILS = 20; // wrong codes allowed per network address per 15 minutes
export async function requireClub(code, req) {
  const sql = db();
  const ip = clientIp(req);
  // Only wrong codes are marked. A right code costs two parallel reads and no writes, which matters because every poll from every
  // phone comes through here. A wrong code (or a request from a network already over the limit) records its mark first, then counts,
  // so simultaneous guesses all see each other; a locked network is refused, right code or wrong, and its tries keep counting.
  const miss = async () => {
    const [{ id }] = await sql`INSERT INTO lookup_fails (ip) VALUES (${ip}) RETURNING id`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM lookup_fails WHERE ip = ${ip} AND at > now() - interval '15 minutes'`;
    return { id, n };
  };
  // The code people type is the current public code (or, for a club never rotated, its original code), or a retired
  // code still inside its overlap. `code` on the returned row is always the permanent key: use it for every query.
  const [[{ n: recent }], found] = await Promise.all([
    sql`SELECT count(*)::int AS n FROM lookup_fails WHERE ip = ${ip} AND at > now() - interval '15 minutes'`,
    sql`SELECT code, name, pin_hash, owner_hash, public_code, require_confirmation, rewards, mystery_box, public_results, pay_link, pinned_note, delete_at FROM clubs WHERE coalesce(public_code, code) = ${code}`
  ]);
  if (recent >= MAX_FAILS) { await miss(); throw fail(429, 'Too many wrong club codes. Wait 15 minutes and try again.'); }
  let rows = found;
  if (!rows.length) {
    rows = await sql`SELECT c.code, c.name, c.pin_hash, c.owner_hash, c.public_code, c.require_confirmation, c.rewards, c.mystery_box, c.public_results, c.pay_link, c.pinned_note, c.delete_at, a.expires_at AS old_code_until
      FROM club_aliases a JOIN clubs c ON c.code = a.club WHERE a.code = ${code} AND a.expires_at > now()`;
  }
  // A club whose undo window has run out is gone: remove it now, and answer as for any unknown code.
  if (rows.length && rows[0].delete_at && new Date(rows[0].delete_at).getTime() <= Date.now()) {
    await sql`DELETE FROM clubs WHERE code = ${rows[0].code} AND delete_at <= now()`;
    rows = [];
  }
  await purgeMarks(sql);
  if (!rows.length) {
    const { n } = await miss();
    if (n > MAX_FAILS) throw fail(429, 'Too many wrong club codes. Wait 15 minutes and try again.');
    throw fail(404, 'No club has that code. Check it and try again.');
  }
  return rows[0]; // includes pin_hash: use publicClub() before sending a club to the app
}
// openClaim: an older club with no creator on record and no PIN yet, where any member may set the first PIN.
// `code` is the one people use now; oldCodeUntil (ms) is set when the request came in on a retired code that is about to stop working.
export const publicClub = c => ({ code: c.public_code || c.code, name: c.name, hasPin: !!c.pin_hash, openClaim: !c.pin_hash && !c.owner_hash, requireConfirmation: !!c.require_confirmation, rewards: !!c.rewards, mysteryBox: !!c.mystery_box, publicResults: !!c.public_results,
  ...(c.pay_link ? { payLink: c.pay_link } : {}), ...(c.pinned_note ? { note: c.pinned_note } : {}),
  ...(c.old_code_until ? { oldCodeUntil: new Date(c.old_code_until).getTime() } : {}),
  ...(c.delete_at ? { deleteAt: new Date(c.delete_at).getTime() } : {}) }); // deleteAt: the club is scheduled for deletion at that time

// True when `code` is already a club's key, current code, or a retired code (retired codes are never reused).
export async function codeTaken(sql, code) {
  const [r] = await sql`SELECT (EXISTS (SELECT 1 FROM clubs WHERE code = ${code} OR public_code = ${code}) OR EXISTS (SELECT 1 FROM club_aliases WHERE code = ${code})) AS taken`;
  return !!r.taken;
}

// Organizer PIN: 6 to 8 digits for a new or changed PIN. Only its salted scrypt hash is stored.
// PINs set before the 6-digit minimum (4 or 5 digits) still unlock; the app nudges their organizers to change them.
export function cleanPin(raw) {
  const pin = String(raw ?? '').trim();
  if (!/^\d{6,8}$/.test(pin)) throw fail(400, 'Organizer PINs are 6 to 8 digits.');
  return pin;
}
// A phone that has entered the right PIN is handed a device key (an HMAC of the stored hash, so it stops working when
// the PIN changes). The app keeps it with the PIN as "123456:<key>", so every place that already sends the PIN carries it.
// A phone with a valid key is never slowed down by other people's wrong guesses.
export { keyPart };
export const deviceKey = club => createHmac('sha256', String(club.pin_hash)).update('device:' + club.code).digest('hex');
function deviceKeyMatches(club, key) {
  const want = Buffer.from(deviceKey(club), 'hex'), got = Buffer.from(/^[0-9a-f]{64}$/.test(key || '') ? key : '', 'hex');
  return want.length === got.length && timingSafeEqual(want, got);
}
export function hashPin(pin) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + scryptSync(pin, salt, 32).toString('hex');
}
function pinMatches(stored, pin) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const want = Buffer.from(hash, 'hex');
  const got = scryptSync(String(pin), Buffer.from(salt, 'hex'), want.length);
  return want.length === got.length && timingSafeEqual(want, got);
}
// Allows an organizer action. Clubs without a PIN let anyone through.
// - The creating phone's private token always works (48 hex characters, not guessable): it is the recovery path
//   and lets that phone reset a forgotten PIN. A phone holding a valid device key (see deviceKey) works too.
// - Anyone else is checked against the PIN under an escalating backoff, per network (per /64) and per club:
//   the first few wrong tries are free, then each one doubles the wait (per network up to 24 hours, per club up to
//   1 hour, so a flood can pause new organizers only briefly and never the phones above). A refused request takes
//   its own mark back off, and a locked network or club refuses every PIN, right or wrong, so guessing learns nothing.
//   Marks are recorded before counting, so simultaneous guesses see each other. A right PIN removes its marks.
const PIN_LIMITS = [['pin:', 5, 30, 86400], ['pinclub:', 20, 60, 3600]]; // key prefix, free tries, base wait (s), longest wait (s)
// Returns who was let in, for the audit log: {by: 'open' | 'owner' | 'organizer' (a co-organizer, with name) | 'pin'}.
export async function requirePin(club, pin, req, ownerToken, { session = true } = {}) {
  if (!club.pin_hash) return { by: 'open' };
  if (club.owner_hash && tokenMatches(club.owner_hash, ownerToken)) return { by: 'owner' };
  const co = await coOrganizer(club, ownerToken);
  if (co) return { by: 'organizer', name: co };
  if (session) {
    const sess = await sessionOrganizer(db(), club, req);
    if (sess) return sess;
  }
  const [digits, key] = String(pin ?? '').split(':');
  if (key && deviceKeyMatches(club, key)) return { by: 'pin' };
  if (key && parseDeviceKey(key)) {
    const d = await findDevice(db(), club.code, key);
    if (d) return { by: 'pin', device: d.id };
    // A per-phone key that is not (or no longer) valid, sent without PIN digits: refused outright, without counting as a wrong PIN, so
    // a removed phone that keeps retrying can't use up the club's or its network's free tries.
    if (!digits) throw Object.assign(fail(403, 'This phone is no longer unlocked for organizer actions. Enter the organizer PIN again.'), { extra: { removed: true } });
  }
  const sql = db();
  const keys = [PIN_LIMITS[0][0] + clientIp(req), PIN_LIMITS[1][0] + club.code];
  const marks = [];
  const drop = async ids => { for (const id of ids) await sql`DELETE FROM lookup_fails WHERE id = ${id}`; };
  for (let i = 0; i < PIN_LIMITS.length; i++) {
    const [, free, base, cap] = PIN_LIMITS[i];
    const [{ id }] = await sql`INSERT INTO lookup_fails (ip) VALUES (${keys[i]}) RETURNING id`;
    marks.push(id);
    const [{ n, age }] = await sql`SELECT count(*)::int AS n, extract(epoch FROM now() - max(at)) AS age FROM lookup_fails
      WHERE ip = ${keys[i]} AND at > now() - interval '24 hours' AND id <> ${id}`;
    const wait = Number(n) ? lockSeconds(Number(n), free, base, cap) - Number(age) : 0;
    if (wait > 0) {
      await drop(marks);
      throw fail(429, i === 0
        ? `Too many wrong PINs from this network. Try again in ${waitText(wait)}.`
        : `Too many wrong PINs have been tried for this club. Organizer PINs are paused for ${waitText(wait)}, except on phones that are already unlocked and the one that created the club.`);
    }
  }
  if (!/^\d{4,8}$/.test(digits) || !pinMatches(club.pin_hash, digits)) throw fail(403, 'That organizer PIN is wrong.');
  await drop(marks);
  await sql`DELETE FROM lookup_fails WHERE ip = ${keys[0]}`; // this network proved it knows the PIN, so its earlier wrong tries are forgiven
  return { by: 'pin' };
}
// A co-organizer's credential travels where the creating phone's owner token does: "<their player token>:<their name>".
// It only counts while the name is still claimed by that token, still holds the organizer role, and isn't blocked, so
// removing or demoting someone stops it at once. Returns the member's name, or null.
export async function coOrganizer(club, cred) {
  const m = /^([0-9a-f]{48}):(.{1,60})$/s.exec(String(cred ?? ''));
  if (!m) return null;
  const [row] = await db()`SELECT name, claim_hash FROM roster WHERE club = ${club.code} AND name_key = ${cleanName(m[2]).toLowerCase()} AND role = 'organizer' AND blocked_at IS NULL`;
  return row && row.claim_hash && tokenMatches(row.claim_hash, m[1]) ? row.name : null;
}
export const ownerFrom = req => (req.headers || {})['x-club-owner'];

// Organizer-only settings (releasing names, running events) need the creating phone or, once set, the PIN.
// A club without a PIN can't hand these to anyone with the code, so it needs the creating phone.
export async function requireOrganizer(club, pin, req, ownerToken) {
  if (club.owner_hash && tokenMatches(club.owner_hash, ownerToken)) return { by: 'owner' };
  const co = await coOrganizer(club, ownerToken);
  if (co) return { by: 'organizer', name: co };
  const sess = await sessionOrganizer(db(), club, req);
  if (sess) return sess;
  if (!club.pin_hash) throw fail(403, 'Only organizers can do that. Set an organizer PIN from the phone that created the club.');
  return requirePin(club, pin, req, ownerToken, { session: false });
}

// Proof of ownership for setting a club's first PIN: a random token handed only to the phone that created the club.
export const newOwnerToken = () => randomBytes(24).toString('hex');
export const hashToken = t => scryptSync(String(t), 'dink-score-owner', 32).toString('hex');
export function tokenMatches(stored, token) {
  if (!stored || !/^[0-9a-f]{48}$/.test(String(token ?? ''))) return false;
  const a = Buffer.from(stored, 'hex'), b = Buffer.from(hashToken(token), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
export const pinFrom = req => (req.headers || {})['x-club-pin'];

// Who is sending these games: a player's name key (their phone's player token or signed-in session checks out), 'organizer' (the club
// creator's phone or owner session), or null. Never trusted from the game data itself.
export async function verifiedSender(sql, club, code, body, req) {
  if (club.owner_hash && tokenMatches(club.owner_hash, body.ownerToken)) return 'organizer';
  const tokPlayer = await verifiedPlayer(sql, code, body);
  if (tokPlayer) return tokPlayer;
  if (req) {
    const access = await sessionClubAccess(sql, club, req);
    if (access) {
      if (access.isOwner) return 'organizer';
      if (access.playerKey) return access.playerKey;
    }
  }
  return null;
}

// The name key whose own phone token or signed-in session checks out, or null. The creating phone can have one too: it is still 'organizer' for
// confirmation and achievements, and this is the extra fact that lets its own games earn Dinks for its own name.
export async function verifiedPlayer(sql, code, body, req) {
  if (body.playerName && body.playerToken) {
    const k = nameKey(body.playerName);
    const [row] = await sql`SELECT claim_hash FROM roster WHERE club = ${code} AND name_key = ${k}`;
    if (row && row.claim_hash && tokenMatches(row.claim_hash, body.playerToken)) return k;
  }
  if (req) {
    const p = await sessionPlayer(sql, code, body.playerName || body.name || null, req);
    if (p) return p.name_key;
  }
  return null;
}

// Stamps the server-side sender facts on games about to be stored: `scoredBy` (a name key, or 'organizer') and, for the creating
// phone only, `scoredByPlayer` (its verified own name key). Returns the sender.
export async function stampSender(sql, club, code, body, games, req) {
  const sender = await verifiedSender(sql, club, code, body, req);
  const player = sender === 'organizer' ? await verifiedPlayer(sql, code, body, req) : null;
  for (const g of games) {
    if (sender) g.scoredBy = sender;
    if (player) g.scoredByPlayer = player;
  }
  return sender;
}

// Reserves room for `count` new games in one atomic update: at most 1,200 per club per 10-minute window
// (enough for a phone's whole history of up to 1,000 games), 20,000 games that are not deleted, and 40,000 stored
// rows including deleted ones (so add-and-delete can't grow a club without end). Deleting games makes room again.
// The row lock on the club makes simultaneous requests take turns on the window; the stored-games counts are read
// at that moment, so at worst a few simultaneous requests overshoot by one window's worth.
// Photo avatars are the big part of a player (up to 60,000 characters each), so a club keeps at most 50 of them.
export const MAX_PHOTOS = 50;
export const MAX_LIVE_GAMES = 20000, MAX_STORED_GAMES = 40000;
export async function reserveGames(code, count) {
  const sql = db();
  const rows = await sql`UPDATE clubs SET
      window_count = CASE WHEN window_start < now() - interval '10 minutes' THEN ${count} ELSE window_count + ${count} END,
      window_start = CASE WHEN window_start < now() - interval '10 minutes' THEN now() ELSE window_start END
    WHERE code = ${code}
      AND (CASE WHEN window_start < now() - interval '10 minutes' THEN 0 ELSE window_count END) + ${count} <= 1200
      AND (SELECT count(*) FROM games WHERE club = ${code} AND deleted_at IS NULL) + ${count} <= ${MAX_LIVE_GAMES}
      AND (SELECT count(*) FROM games WHERE club = ${code}) + ${count} <= ${MAX_STORED_GAMES}
    RETURNING window_start::text AS window_key`;
  // The window this reservation was charged to, as exact text (a JS Date would drop the microseconds).
  if (rows.length) return rows[0].window_key;
  const [n] = await sql`SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS live, count(*)::int AS stored FROM games WHERE club = ${code}`;
  if (n && Number(n.live) + count > MAX_LIVE_GAMES) throw fail(400, `This club has reached its limit of ${MAX_LIVE_GAMES.toLocaleString('en-US')} games. An organizer can delete old games to make room.`);
  if (n && Number(n.stored) + count > MAX_STORED_GAMES) throw fail(400, 'This club has stored too many games, including deleted ones. Ask the app owner to clear them.');
  throw fail(429, 'Too many games were added just now. Wait a few minutes and try again.');
}
// An organizer's way out of a "too many games just now" pause: starts a fresh 10-minute window.
export async function resetAllowance(code) {
  await db()`UPDATE clubs SET window_count = 0, window_start = now() WHERE code = ${code}`;
}
// Returns unused window allowance, so the counter only ever reflects games actually stored.
// The window refund only applies if the same 10-minute window is still open; a newer window keeps its own count.
export async function releaseGames(code, count, windowStart) {
  if (count <= 0) return;
  await db()`UPDATE clubs SET
      window_count = CASE WHEN window_start::text = ${String(windowStart)} THEN GREATEST(0, window_count - ${count}) ELSE window_count END
    WHERE code = ${code}`;
}

// Player and club names: see _names.js.
// Validates one game from the app and returns a safe copy.
export function cleanGame(g) {
  if (!g || typeof g !== 'object') throw fail(400, 'A game is missing.');
  const id = String(g.id || '');
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(id)) throw fail(400, 'A game has an invalid id.');
  const mode = g.mode === 'singles' ? 'singles' : 'doubles';
  const n = mode === 'doubles' ? 2 : 1;
  if (!Array.isArray(g.teams) || g.teams.length !== 2) throw fail(400, 'A game needs two teams.');
  const teams = g.teams.map(t => {
    if (!Array.isArray(t) || t.length !== n) throw fail(400, `Each ${mode} team needs ${n} player${n > 1 ? 's' : ''}.`);
    return t.map(cleanName).map(x => { if (!x) throw fail(400, 'Every player needs a name.'); return x; });
  });
  const score = Array.isArray(g.score) ? g.score.map(v => Math.trunc(Number(v))) : [];
  if (score.length !== 2 || score.some(v => !Number.isFinite(v) || v < 0 || v > 99)) throw fail(400, 'Scores must be from 0 to 99.');
  if (score[0] === score[1]) throw fail(400, "Scores can't be tied.");
  const endedAt = Math.trunc(Number(g.endedAt));
  const startedAt = Math.trunc(Number(g.startedAt)) || endedAt;
  const now = Date.now();
  if (!Number.isFinite(endedAt) || endedAt < Date.UTC(2015, 0, 1) || endedAt > now + 864e5) throw fail(400, 'A game has an invalid date.');
  return {
    id, mode, teams, score,
    winner: score[0] > score[1] ? 0 : 1,
    scoring: g.scoring === 'rally' ? 'rally' : 'sideout',
    target: [11, 15, 21].includes(Number(g.target)) ? Number(g.target) : 11,
    winBy: Number(g.winBy) === 1 ? 1 : 2,
    rallies: Math.max(0, Math.min(999, Math.trunc(Number(g.rallies)) || 0)),
    startedAt: Math.min(startedAt, endedAt), endedAt,
    logged: !!g.logged
  };
}
export { cleanName };
export { nameKey, similarNames } from './_names.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Defense-in-depth Fetch Metadata check (Sec-Fetch-Site) on state-changing requests.
// Refuses cross-site browser requests with 403 while allowing same-origin, same-site, none,
// and non-browser clients (e.g. Apple Watch, curl) that omit Sec-Fetch-Site.
export function checkFetchSite(req) {
  const method = String((req && req.method) || '').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return;
  const headers = (req && req.headers) || {};
  const raw = headers['sec-fetch-site'] ?? headers['Sec-Fetch-Site'];
  if (raw == null) return;
  const site = String(Array.isArray(raw) ? raw[0] : raw).trim().toLowerCase();
  if (site === 'cross-site') throw fail(403, 'Cross-site requests are not allowed.');
}

export function handler(fn) {
  return async (req, res) => {
    try {
      checkFetchSite(req);
      await ensureSchema();
      await fn(req, res);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) { console.error(err); await reportError('server', { message: err && err.message, stack: err && err.stack }); }
      send(res, status, { error: status === 500 ? 'Something went wrong on the server. Try again in a moment.' : err.message, ...(status !== 500 && err.extra ? err.extra : {}) });
    }
  };
}
