// What goes into a club's or a player's calendar feed: game nights, events, league fixtures and playoffs as iCalendar events.
// Pure functions on rows already read from the database (no database, no clock of their own: `now` is passed in), so
// test/calendar.test.js covers them with fixed times. The text itself is written by ../ics.js, the same file the browser uses.
import { eventUid, buildCalendar, wallToUtc } from '../ics.js';
import { slotOf } from './_league.js';
import { nameKey } from './_names.js';
import { cleanZone, matchDate } from './_dupr_map.js';

export const NIGHT_MS = 2 * 3600e3; // a game night has a start only; calendars need an end
export const FIXTURE_MS = 90 * 60e3;
export const PAST_MS = 30 * 864e5; // how long a finished or removed item stays in the feed (a removed one as CANCELLED)
export const MAX_EVENTS = 600;
const SEQ_EPOCH = Date.UTC(2025, 0, 1);
// SEQUENCE only has to grow whenever an item changes; seconds since 2025 do, and fit comfortably in 32 bits.
export const sequenceOf = ms => Math.max(0, Math.floor((Number(ms) - SEQ_EPOCH) / 1000) || 0);

export { cleanZone };

export { wallToUtc }; // league times are a wall clock in the club's zone (ics.js: the browser converts the same way)

const FORMAT_NAMES = { roundrobin: 'Round robin', pool_knockout: 'Pool play and knockout', single_elim: 'Single elimination', double_elim: 'Double elimination' };
const title = s => FORMAT_NAMES[s] || String(s || 'Event').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const side = t => (Array.isArray(t) ? t.join(' & ') : '');
const has = (names, key) => (Array.isArray(names) ? names : []).flat().some(n => nameKey(n) === key);
const link = origin => (origin ? `Open Dink Score: ${origin}/` : '');
const describe = (...parts) => parts.filter(Boolean).join('\n');
// An item's place for LOCATION/GEO: its saved place (data.places: Map id -> { display, lat, lng }, archived ones included) else the text typed for it; `extra` (a court) follows.
const placeOf = (places, id, text, extra) => {
  const p = id && places ? places.get(id) : null;
  return { location: [p ? p.display : text, extra].filter(Boolean).join(' · '), geo: p && p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null };
};

// scope: { player: null } for the club feed, or { player: <name key> } for one player's feed.
// data: { nights: [{id,title,starts_at,location,note,cap,status,updated_at}], rsvps: {nightId: 'in'|'maybe'}, events: [{data, deleted_at}], leagues: [{data, deleted_at}], places?: Map }
export async function calendarEvents({ salt, zone, origin, scope, data, now }) {
  const z = cleanZone(zone), player = scope && scope.player ? scope.player : null, out = [];
  const keep = ms => ms >= now - PAST_MS;
  const url = origin ? origin + '/' : '';
  const common = ms => ({ stamp: ms, modified: ms, sequence: sequenceOf(ms), url });

  for (const n of data.nights || []) {
    const start = Number(n.starts_at), mine = player ? (data.rsvps || {})[n.id] : null;
    if (!keep(start) || (player && mine !== 'in' && mine !== 'maybe')) continue;
    const ms = new Date(n.updated_at).getTime();
    out.push({ ...common(ms), uid: await eventUid(salt, 'night', n.id), start, end: start + NIGHT_MS, summary: n.title, location: n.location || '', geo: n.geo || null,
      description: describe(n.note, n.cap ? `Player limit: ${n.cap}` : '', link(origin)), status: n.status === 'cancelled' ? 'CANCELLED' : mine === 'maybe' ? 'TENTATIVE' : 'CONFIRMED' });
  }

  for (const r of data.events || []) {
    const e = r.data || {}, gone = !!r.deleted_at, ms = Number(e.updatedAt) || Number(e.createdAt) || 0;
    if (gone ? new Date(r.deleted_at).getTime() < now - PAST_MS : e.status === 'done' && ms < now - PAST_MS / 2) continue;
    if (player && !has(e.players, player)) continue;
    const day = matchDate(Number(e.createdAt) || ms, z);
    out.push({ ...common(Math.max(ms, gone ? new Date(r.deleted_at).getTime() : 0)), uid: await eventUid(salt, 'event', e.id), allDay: true, start: day, end: null, summary: e.name || 'Event', ...placeOf(data.places, e.locationId, e.place),
      description: describe(`${title(e.format)}${e.status === 'done' ? ', finished' : ''}`, Array.isArray(e.players) ? `${e.players.length} players` : '', link(origin)), status: gone ? 'CANCELLED' : 'CONFIRMED' });
  }

  for (const r of data.leagues || []) {
    const L = r.data || {}, gone = !!r.deleted_at, ms = Number(L.updatedAt) || 0;
    if (L.kind !== 'league') continue;
    if (gone && new Date(r.deleted_at).getTime() < now - PAST_MS) continue;
    const stamp = Math.max(ms, gone ? new Date(r.deleted_at).getTime() : 0), status = gone ? 'CANCELLED' : 'CONFIRMED';
    for (const w of L.weeks || []) for (const m of w.matches || []) {
      const slot = slotOf(w, m);
      if (!slot.date || !Array.isArray(m.teams) || m.teams.length !== 2) continue;
      if (player && !has(m.teams, player)) continue;
      const timed = !!slot.time, start = timed ? wallToUtc(slot.date, slot.time, z) : null;
      if (timed ? !keep(start) : slot.date < matchDate(now - PAST_MS, z)) continue;
      const mineSide = player ? (has(m.teams[0], player) ? 0 : 1) : -1;
      const who = player ? `vs ${side(m.teams[1 - mineSide])}` : `${side(m.teams[0])} vs ${side(m.teams[1])}`;
      const result = m.status === 'done' && Array.isArray(m.score) ? `Result: ${m.score[0]}-${m.score[1]}${m.forfeit ? ' (forfeit)' : ''}` : '';
      out.push({ ...common(stamp), uid: await eventUid(salt, 'league', `${L.id}:${m.id}`), summary: `${L.name || 'League'}: ${who}`, ...placeOf(data.places, w.locationId || L.locationId, L.place, slot.court ? `Court ${slot.court}` : ''),
        description: describe(`${w.title || 'Week ' + w.n}${slot.moved ? ', moved' : ''}`, result, link(origin)), status,
        ...(timed ? { start, end: start + FIXTURE_MS } : { allDay: true, start: slot.date, end: null }) });
    }
    const P = L.playoffs;
    if (P && P.startedAt && (!player || (P.field || []).some(f => has(f.members, player)))) {
      const when = Number(P.startedAt);
      out.push({ ...common(Math.max(Number(P.updatedAt) || when, stamp)), uid: await eventUid(salt, 'playoffs', L.id), allDay: true, start: matchDate(when, z), end: null,
        summary: `${L.name || 'League'}: playoffs`, ...placeOf(data.places, L.locationId, L.place), description: describe(`Top ${P.top} of each division${P.champion ? `, champion ${side(P.champion)}` : ''}`, link(origin)), status });
    }
  }

  out.sort((a, b) => String(a.allDay ? a.start : new Date(a.start).toISOString()).localeCompare(String(b.allDay ? b.start : new Date(b.start).toISOString())) || a.uid.localeCompare(b.uid));
  return out.slice(0, MAX_EVENTS);
}

export async function feedText({ name, description, ...rest }) {
  return buildCalendar({ name, description, events: await calendarEvents(rest) });
}
