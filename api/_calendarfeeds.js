// Calendar sync: a private, revocable iCalendar feed per club and per player, so game nights, events and league fixtures show up in
// Google Calendar, Outlook, Apple Calendar or any CalDAV client that can subscribe to a URL. Read-only: nothing flows back.
// Called from api/club.js (no function of its own: the hosting plan allows 12, see test/functions.test.js).
//
//   GET  /cal/<token>.ics  (rewritten to /api/club?cal=1&token=<token>) -> the feed, text/calendar. The token is the only credential.
//   POST /api/club {code, action:'cal-info', playerName?, playerToken?, pin|ownerToken?} -> {timeZone, salt, club:{active}|null, player:{active}|null, canOrganize}
//   POST /api/club {code, action:'cal-zone', timeZone, pin|ownerToken}                  -> organizer: the club's time zone (league times are wall clock)
//   POST /api/club {code, action:'cal-club',   op:'make'|'show'|'reset'|'off', pin|ownerToken} -> organizer: the club feed. make/show/reset answer {token, path}
//   POST /api/club {code, action:'cal-player', op:'make'|'show'|'reset'|'off', playerName, playerToken} -> the player's own feed (the phone linked to that name)
// A link is not stored: it is HMAC-SHA256 (server secret CALENDAR_FEED_KEY) over the feed kind, the club, the feed's random id and a version
// number, so "show" gives the same link every time and "reset" (version + 1) ends the old one at once. Only the id, the version and the
// times are kept (calendar_feeds). Feeds made before this keep a SHA-256 of their random token (legacy: they work but cannot be shown) until reset.
// Without the key (unset, or under 32 characters) nothing is derived from a default: new feeds use the hash-only scheme and "show" says it is not available. A club feed shows what every member already sees; a player's feed shows their own fixtures and the
// game nights they said In or Maybe to. Never in a feed: the club code, PIN, tokens, scores of other clubs, DUPR data, other members' answers.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, fail, requireOrganizer, tokenMatches, clientIp, purgeMarks, nameKey, pinFrom, ownerFrom } from './_db.js';
import { sessionPlayer } from './_session.js';
import { newShareToken, isShareToken } from './_share.js';
import { safeOrigin } from './_result.js';
import { feedText, PAST_MS } from './_calendar.js';
import { listLocations, locationInfo } from './_locations.js';
import { tagOf, sameTag, notModified } from './_sync.js';

// The organizer's phone knows the zone its league times are typed in: remember it the first time a week or match gets a time, unless an
// organizer already chose one. A bad name is ignored (the schedule itself must never fail over this).
export async function rememberZone(sql, code, tz) {
  const zone = String(tz || '').trim();
  if (!zone || zone.length > 64) return;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return; }
  await sql`UPDATE clubs SET time_zone = ${zone} WHERE code = ${code} AND time_zone IS NULL`;
}

export const CAL_ACTIONS = ['cal-info', 'cal-zone', 'cal-club', 'cal-player'];
const CACHE = 'private, max-age=300'; // calendar apps poll on their own schedule; a minute-old feed is fine, a revoked link must not linger in a shared cache
const hashOf = token => createHash('sha256').update('dink-score-calendar-feed|' + token).digest('hex');
const pathOf = token => `/cal/${token}.ics`;
const scopeOf = key => (key ? 'p:' + key : 'club');
const kindOf = scope => (scope === 'club' ? 'club' : 'player');

// The server secret. Never a default, never logged: missing or short means the show-again feature is off and feeds stay hash-only.
const feedKey = () => { const k = process.env.CALENDAR_FEED_KEY; return typeof k === 'string' && k.length >= 32 ? k : null; };
// Token = 8 characters of the feed's random id (finds the row) + 24 characters of a 18-byte HMAC (the proof); 32 characters like any share token.
const macOf = (key, kind, club, id, version) => createHmac('sha256', key).update(['dink-score-calendar-feed', 'v1', kind, club, id, version].join('|')).digest().subarray(0, 18).toString('base64url');
const tokenOf = (key, scope, club, id, version) => id + macOf(key, kindOf(scope), club, id, version);
const sameText = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const newFeedId = () => randomBytes(6).toString('base64url'); // 8 characters

// The feed a token opens: a legacy row by the hash of its token, else a keyed row by id + HMAC (constant-time compare). Null when neither.
async function findFeed(sql, token) {
  if (!isShareToken(token)) return null;
  const [legacy] = await sql`SELECT f.club, f.scope, f.version, c.name, c.time_zone, c.cal_salt FROM calendar_feeds f JOIN clubs c ON c.code = f.club
    WHERE f.token_hash = ${hashOf(token)} AND c.delete_at IS NULL AND NOT c.quick`;
  if (legacy) return legacy;
  const key = feedKey();
  if (!key) return null;
  const [f] = await sql`SELECT f.club, f.scope, f.feed_id, f.version, c.name, c.time_zone, c.cal_salt FROM calendar_feeds f JOIN clubs c ON c.code = f.club
    WHERE f.feed_id = ${token.slice(0, 8)} AND f.version IS NOT NULL AND c.delete_at IS NULL AND NOT c.quick`;
  return f && sameText(token, tokenOf(key, f.scope, f.club, f.feed_id, f.version)) ? f : null;
}

// Marks live in lookup_fails like the other public routes. Reading a feed: 120 a minute per network (a calendar service fetches for
// many people from a few addresses); the Calendar screen and changing links: 60 a minute (a venue's phones share one address).
async function throttle(sql, req, prefix, max) {
  await purgeMarks(sql);
  const key = prefix + clientIp(req);
  const [{ id }] = await sql`INSERT INTO lookup_fails (ip) VALUES (${key}) RETURNING id`;
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM lookup_fails WHERE ip = ${key} AND at > now() - interval '1 minute'`;
  if (Number(n) > max) { await sql`DELETE FROM lookup_fails WHERE id = ${id}`; throw fail(429, 'Too many requests. Try again in a minute.'); }
}

// A random per-club value that makes calendar event ids (UIDs) impossible to link back to the club code.
async function saltOf(sql, code) {
  const [c] = await sql`SELECT cal_salt, time_zone FROM clubs WHERE code = ${code}`;
  if (c.cal_salt) return { salt: c.cal_salt, zone: c.time_zone || 'UTC' };
  const [r] = await sql`UPDATE clubs SET cal_salt = coalesce(cal_salt, ${randomBytes(8).toString('hex')}) WHERE code = ${code} RETURNING cal_salt, time_zone`;
  return { salt: r.cal_salt, zone: r.time_zone || 'UTC' };
}

// The player whose own phone token or signed-in session checks out (and who has not been removed), as { key, name }, or null.
async function playerOf(sql, code, body, req) {
  if (body.playerName && body.playerToken) {
    const k = nameKey(body.playerName);
    const [r] = await sql`SELECT name, claim_hash FROM roster WHERE club = ${code} AND name_key = ${k} AND blocked_at IS NULL`;
    if (r && r.claim_hash && tokenMatches(r.claim_hash, body.playerToken)) return { key: k, name: r.name };
  }
  if (req) {
    const s = await sessionPlayer(sql, code, body.playerName || null, req);
    if (s) return { key: s.name_key, name: s.name };
  }
  return null;
}

// What a stored feed row shows: a keyed one gives its link again, a legacy one (or any row once the key is gone) says it cannot.
function shown(cur, code, scope) {
  const key = feedKey();
  if (cur.version == null) return { active: true, legacy: true };
  if (!key) return { active: true, available: false };
  return { active: true, token: tokenOf(key, scope, code, cur.feed_id, cur.version), path: pathOf(tokenOf(key, scope, code, cur.feed_id, cur.version)) };
}

async function feedOp(sql, code, scope, op) {
  if (op === 'off') { await sql`DELETE FROM calendar_feeds WHERE club = ${code} AND scope = ${scope}`; return { active: false }; }
  if (op !== 'make' && op !== 'reset' && op !== 'show') throw fail(400, 'Choose make, show, reset or off.');
  const [cur] = await sql`SELECT feed_id, version, token_hash FROM calendar_feeds WHERE club = ${code} AND scope = ${scope}`;
  if (op === 'show') return cur ? shown(cur, code, scope) : { active: false };
  // Asking again for a feed that exists changes nothing: a keyed one shows the same link, a legacy one says it cannot be shown.
  if (cur && op === 'make') return shown(cur, code, scope);
  const key = feedKey();
  if (!key) { // no secret on this server: the old way, a random token of which only the hash is kept
    const token = newShareToken();
    await sql`INSERT INTO calendar_feeds (club, scope, token_hash) VALUES (${code}, ${scope}, ${hashOf(token)})
      ON CONFLICT (club, scope) DO UPDATE SET token_hash = EXCLUDED.token_hash, feed_id = NULL, version = NULL, created_at = now()`;
    return { active: true, token, path: pathOf(token), shownOnce: true };
  }
  // reset: a keyed feed goes one version up; a legacy feed (or none) starts at version 1 with a fresh id, so the old link cannot match.
  const id = newFeedId();
  const [r] = await sql`INSERT INTO calendar_feeds (club, scope, token_hash, feed_id, version) VALUES (${code}, ${scope}, NULL, ${id}, 1)
    ON CONFLICT (club, scope) DO UPDATE SET token_hash = NULL, created_at = now(), last_used_at = NULL,
      feed_id = coalesce(calendar_feeds.feed_id, EXCLUDED.feed_id), version = coalesce(calendar_feeds.version, 0) + 1
    RETURNING feed_id, version`;
  return shown(r, code, scope);
}

export async function calendarAction(sql, club, body, req, res) {
  const code = club.code; // the club's permanent key
  if (res) res.setHeader('Cache-Control', 'no-store'); // the answers can carry a link
  await throttle(sql, req, 'calw:', 60);
  const action = body.action;
  if (action === 'cal-zone') {
    await requireOrganizer(club, body.pin ?? pinFrom(req), req, body.ownerToken ?? ownerFrom(req));
    const zone = String(body.timeZone || '').trim();
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { throw fail(400, 'That is not a time zone name (for example Europe/London).'); }
    if (zone.length > 64) throw fail(400, 'That is not a time zone name (for example Europe/London).');
    await sql`UPDATE clubs SET time_zone = ${zone} WHERE code = ${code}`;
    return { body: { ok: true, timeZone: zone } };
  }
  if (action === 'cal-club') {
    await requireOrganizer(club, body.pin ?? pinFrom(req), req, body.ownerToken ?? ownerFrom(req));
    return { body: { ok: true, ...(await feedOp(sql, code, 'club', String(body.op || ''))) } };
  }
  if (action === 'cal-player') {
    const me = await playerOf(sql, code, body, req);
    if (!me) throw fail(403, "This phone isn't linked to a player in this club. Pick your name in the club first.");
    return { body: { ok: true, ...(await feedOp(sql, code, scopeOf(me.key), String(body.op || ''))) } };
  }
  // cal-info: what the Calendar screen needs. Anyone in the club may ask; the answers about links are only for who they belong to.
  const { salt, zone } = await saltOf(sql, code);
  const [{ set }] = await sql`SELECT time_zone IS NOT NULL AS set FROM clubs WHERE code = ${code}`;
  let canOrganize = false;
  const creds = [body.pin ?? pinFrom(req), body.ownerToken ?? ownerFrom(req)];
  if (creds.some(Boolean)) { // a request with no organizer credential at all is just a member: nothing to check, nothing to count
    try { await requireOrganizer(club, creds[0], req, creds[1]); canOrganize = true; } catch (e) { if (e.status === 429) throw e; }
  }
  const me = await playerOf(sql, code, body, req);
  const rows = await sql`SELECT scope, created_at, version FROM calendar_feeds WHERE club = ${code} AND scope IN ('club', ${me ? scopeOf(me.key) : 'club'})`;
  const row = s => { const r = rows.find(x => x.scope === s); return r ? { active: true, createdAt: new Date(r.created_at).getTime(), canShow: r.version != null && !!feedKey() } : { active: false }; };
  return { body: { timeZone: zone, timeZoneSet: !!set, keyed: !!feedKey(), salt, canOrganize, club: row('club'), player: me ? row(scopeOf(me.key)) : null } };
}

// GET /api/club?cal=1&token=...: the feed itself.
export async function serveCalendar(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); throw fail(405, 'Method not allowed.'); }
  const url = new URL(req.url, 'http://x');
  const token = String(url.searchParams.get('token') || '').replace(/\.ics$/, '');
  const sql = db();
  await throttle(sql, req, 'cal:', 120);
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const f = await findFeed(sql, token);
  if (!f) { res.setHeader('Cache-Control', 'no-store'); throw fail(404, 'This calendar link is not active. Ask for a new one.'); }
  const code = f.club, now = Date.now(), since = now - PAST_MS;
  await sql`UPDATE calendar_feeds SET last_used_at = now() WHERE club = ${code} AND scope = ${f.scope} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 hour')`;
  const player = f.scope === 'club' ? null : f.scope.slice(2);
  const [salted, nights, rsvps, events, leagues, who, places] = await Promise.all([
    f.cal_salt ? { salt: f.cal_salt } : saltOf(sql, code),
    sql`SELECT id, title, starts_at, location, location_id, note, cap, status, updated_at FROM game_nights WHERE club = ${code} AND starts_at >= ${since} ORDER BY starts_at LIMIT 200`,
    player ? sql`SELECT night_id, status FROM game_night_rsvps WHERE club = ${code} AND name_key = ${player}` : [],
    sql`SELECT data, deleted_at FROM events WHERE club = ${code} AND (deleted_at IS NULL OR deleted_at > now() - interval '30 days') ORDER BY created_at DESC LIMIT 100`,
    sql`SELECT data, deleted_at FROM leagues WHERE club = ${code} AND (deleted_at IS NULL OR deleted_at > now() - interval '30 days') ORDER BY created_at DESC LIMIT 50`,
    player ? sql`SELECT name FROM roster WHERE club = ${code} AND name_key = ${player}` : [],
    listLocations(sql, code)
  ]);
  // A night's saved place gives LOCATION (as the app shows it) and GEO (when it has coordinates), through the same helper the app uses.
  const info = new Map(places.map(p => [p.id, locationInfo(p)]));
  const placed = nights.map(n => {
    const i = n.location_id ? info.get(n.location_id) : null;
    if (!i) return n;
    return { ...n, location: i.display + (n.location ? ' · ' + n.location : ''), geo: i.lat != null && i.lng != null ? { lat: i.lat, lng: i.lng } : null };
  });
  const label = player ? (who[0] ? who[0].name : 'Player') : '';
  const text = await feedText({
    name: player ? `${label} at ${f.name}` : f.name, description: 'Game nights, events and league fixtures from Dink Score. Read-only: changes made in your calendar app are not sent back.',
    salt: salted.salt, zone: f.time_zone || 'UTC', origin: safeOrigin(req), scope: { player }, now,
    data: { nights: placed, places: info, rsvps: Object.fromEntries(rsvps.map(r => [r.night_id, r.status])), events, leagues }
  });
  const tag = tagOf(code + ':cal:' + f.scope, text);
  if (sameTag(req, tag)) return notModified(res, tag, CACHE);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="dink-score.ics"');
  res.setHeader('Cache-Control', CACHE);
  res.setHeader('ETag', tag);
  res.end(req.method === 'HEAD' ? undefined : text);
}
