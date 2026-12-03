// Session-backed account lookup and club membership helpers (api/_session.js — helper, not a serverless route).
// No-login invariant: when a request carries no __Host-dink_session cookie, every helper returns null immediately
// without touching the sessions, accounts, account_clubs or account_identities tables.
import { createHash } from 'node:crypto';
import { resolveRp } from './_webauthn.js';
import { nameKey } from './_names.js';

export const SESSION_COOKIE = '__Host-dink_session'; // __Host-: Secure, Path=/, no Domain, so no sibling host can set or read it
export const sha = s => createHash('sha256').update(s).digest('hex');

export function cookieOf(req) {
  for (const part of String((req && req.headers && req.headers.cookie) || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

// Cookie-authenticated requests must not come cross-site; mutating requests must carry an allowed Origin header.
export function isSafeSessionOrigin(req) {
  const h = (req && req.headers) || {};
  const sfs = String(h['sec-fetch-site'] || '').toLowerCase();
  if (sfs === 'cross-site') return false;
  const m = String((req && req.method) || 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') {
    return !!resolveRp(process.env, h.origin);
  }
  return true;
}

const acctCache = new WeakMap();

// Returns { id, display_name, created_at } for a valid session cookie on a safe origin, or null.
// Fast-paths to null (zero DB queries) when no session cookie is present.
export async function sessionAccount(sql, req) {
  if (!req) return null;
  if (acctCache.has(req)) return acctCache.get(req);
  const token = cookieOf(req);
  if (!token || token.length > 100 || !isSafeSessionOrigin(req)) {
    acctCache.set(req, null);
    return null;
  }
  const [row] = await sql`SELECT a.id, a.display_name, a.created_at FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id_hash = ${sha(token)} AND s.expires_at > now()`;
  const acct = row || null;
  acctCache.set(req, acct);
  return acct;
}

// Upserts an account's membership in `account_clubs`, preserving higher roles ('owner' > 'organizer' > 'member').
// When `replacePlayer` is true (e.g. after an atomic claim or proof-verified link), clears any stale link on another account
// for the same (club, playerNameKey) so the partial unique index stays satisfied.
export async function linkAccountClub(sql, accountId, clubCode, { role = 'member', playerNameKey = null, replacePlayer = false } = {}) {
  const wantRole = role === 'owner' || role === 'organizer' ? role : 'member';
  const pk = playerNameKey || null;
  if (pk && replacePlayer) {
    await sql`UPDATE account_clubs SET player_name_key = NULL,
        role = CASE WHEN role = 'owner' THEN 'owner' ELSE 'member' END,
        updated_at = now()
      WHERE club = ${clubCode} AND player_name_key = ${pk} AND account_id <> ${accountId}`;
  }
  await sql`INSERT INTO account_clubs (account_id, club, role, player_name_key)
    VALUES (${accountId}, ${clubCode}, ${wantRole}, ${pk})
    ON CONFLICT (account_id, club) DO UPDATE SET
      role = CASE
        WHEN account_clubs.role = 'owner' OR EXCLUDED.role = 'owner' THEN 'owner'
        WHEN account_clubs.role = 'organizer' OR EXCLUDED.role = 'organizer' THEN 'organizer'
        ELSE 'member'
      END,
      player_name_key = COALESCE(EXCLUDED.player_name_key, account_clubs.player_name_key),
      updated_at = now()`;
}

// Clears a player link from account_clubs when a player is released, removed, approved for another phone, leaves, or is anonymised.
// Preserves an 'owner' row (only clearing its player_name_key); downgrades co-organizers to 'member' (or deletes if dropMemberRow).
export async function unlinkAccountPlayer(sql, clubCode, key, { dropMemberRow = false } = {}) {
  if (!key) return;
  if (dropMemberRow) {
    await sql`DELETE FROM account_clubs WHERE club = ${clubCode} AND player_name_key = ${key} AND role <> 'owner'`;
  }
  await sql`UPDATE account_clubs SET player_name_key = NULL,
      role = CASE WHEN role = 'owner' THEN 'owner' ELSE 'member' END,
      updated_at = now()
    WHERE club = ${clubCode} AND player_name_key = ${key}`;
}

// Syncs a player's co-organizer promotion/demotion in account_clubs (never touches 'owner').
export async function setAccountClubRole(sql, clubCode, key, role) {
  if (!key) return;
  const next = role === 'organizer' ? 'organizer' : 'member';
  await sql`UPDATE account_clubs SET role = ${next}, updated_at = now()
    WHERE club = ${clubCode} AND player_name_key = ${key} AND role <> 'owner'`;
}

// Called when a club creator recovery code is redeemed on another phone: revokes previous owner session rights.
export async function clearClubOwnerAccounts(sql, clubCode) {
  await sql`DELETE FROM account_clubs WHERE club = ${clubCode} AND role = 'owner' AND player_name_key IS NULL`;
  await sql`UPDATE account_clubs SET role = 'member', updated_at = now() WHERE club = ${clubCode} AND role = 'owner'`;
}

// Resolves a signed-in account's live permissions in `club` from `account_clubs` (with legacy fallback to fresh `account_identities`).
// Always verifies player claims and co-organizer roles against the live `roster` row so released, blocked, or demoted users lose access at once.
export async function sessionClubAccess(sql, club, req) {
  const account = await sessionAccount(sql, req);
  if (!account) return null;
  const code = club.code;
  const [ac] = await sql`SELECT ac.role, ac.player_name_key, r.name AS player_name, r.claim_hash, r.role AS roster_role, r.blocked_at
    FROM account_clubs ac LEFT JOIN roster r ON r.club = ac.club AND r.name_key = ac.player_name_key
    WHERE ac.account_id = ${account.id} AND ac.club = ${code}`;
  let isOwner = false, isCoOrganizer = false, playerKey = null, playerName = null, claimHash = null;
  if (ac) {
    if (ac.role === 'owner') isOwner = true;
    if (ac.player_name_key && ac.claim_hash && !ac.blocked_at) {
      playerKey = ac.player_name_key;
      playerName = ac.player_name;
      claimHash = ac.claim_hash;
      if (ac.roster_role === 'organizer') isCoOrganizer = true;
    }
  }
  // Backwards-compatibility fallback for accounts linked before `account_clubs` existed: check fresh `account_identities` rows.
  if (!isOwner || !playerKey) {
    const ids = await sql`SELECT i.kind, i.name_key, i.proof, r.name AS player_name, r.claim_hash, r.role AS roster_role, r.blocked_at
      FROM account_identities i LEFT JOIN roster r ON r.club = i.club AND r.name_key = i.name_key AND i.kind = 'player'
      WHERE i.account_id = ${account.id} AND i.club = ${code}`;
    for (const r of ids) {
      if (r.kind === 'organizer' && club.owner_hash && r.proof === club.owner_hash) {
        isOwner = true;
      } else if (r.kind === 'player' && !playerKey && r.claim_hash && !r.blocked_at && r.proof === r.claim_hash) {
        playerKey = r.name_key;
        playerName = r.player_name;
        claimHash = r.claim_hash;
        if (r.roster_role === 'organizer') isCoOrganizer = true;
      }
    }
  }
  if (!isOwner && !playerKey) return null;
  return { accountId: account.id, isOwner, isCoOrganizer, playerKey, playerName, claimHash };
}

// Session-backed organizer proof matching requireOrganizer/requirePin's return shape, or null.
export async function sessionOrganizer(sql, club, req) {
  const access = await sessionClubAccess(sql, club, req);
  if (!access) return null;
  if (access.isOwner) return { by: 'owner', accountId: access.accountId };
  if (access.isCoOrganizer && access.playerName) return { by: 'organizer', name: access.playerName, accountId: access.accountId };
  return null;
}

// Session-backed player proof: verifies the signed-in account actively holds `name` (or, if `name` is omitted, any active player) in `code`.
export async function sessionPlayer(sql, code, name, req) {
  const account = await sessionAccount(sql, req);
  if (!account) return null;
  const wantKey = name ? nameKey(name) : null;
  const [ac] = await sql`SELECT ac.player_name_key, r.name, r.claim_hash, r.blocked_at
    FROM account_clubs ac JOIN roster r ON r.club = ac.club AND r.name_key = ac.player_name_key
    WHERE ac.account_id = ${account.id} AND ac.club = ${code} AND ac.player_name_key IS NOT NULL`;
  if (ac && ac.claim_hash && !ac.blocked_at && (!wantKey || ac.player_name_key === wantKey)) {
    return { name: ac.name, name_key: ac.player_name_key, claim_hash: ac.claim_hash, accountId: account.id };
  }
  // Legacy fallback to fresh `account_identities`.
  const rows = wantKey
    ? await sql`SELECT i.name_key, i.proof, r.name, r.claim_hash, r.blocked_at FROM account_identities i JOIN roster r ON r.club = i.club AND r.name_key = i.name_key
        WHERE i.account_id = ${account.id} AND i.club = ${code} AND i.kind = 'player' AND i.name_key = ${wantKey}`
    : await sql`SELECT i.name_key, i.proof, r.name, r.claim_hash, r.blocked_at FROM account_identities i JOIN roster r ON r.club = i.club AND r.name_key = i.name_key
        WHERE i.account_id = ${account.id} AND i.club = ${code} AND i.kind = 'player' LIMIT 1`;
  const r = rows[0];
  if (r && r.claim_hash && !r.blocked_at && r.proof === r.claim_hash) {
    return { name: r.name, name_key: r.name_key, claim_hash: r.claim_hash, accountId: account.id };
  }
  return null;
}
