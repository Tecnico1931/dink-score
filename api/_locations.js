// Saved locations for a club (venues): a name, a street address or free-text place, an optional map link or latitude/longitude,
// the number of courts and a short note. They are club venue addresses, not personal data. Never store access codes: notes are
// short and visible to every member. Reached through POST /api/club (action: 'location-*') and the `locations` list of GET /api/club.
//   location-add      {location: {name, address?, mapUrl?, lat?, lng?, courts?, note?}, makeDefault?}   -> organizer
//   location-edit     {id, location: {...}}                                                             -> organizer
//   location-archive  {id} / location-restore {id}                                                      -> organizer (an archived place stays on what already uses it)
//   location-reorder  {ids: [id, ...]}                                                                  -> organizer
//   location-default  {id | null}                                                                       -> organizer (null: no default)
// `verified: true` (with lat/lng) records that the organizer confirmed the address on OpenStreetMap from their own browser (geo_source 'osm'); the server never calls it.
// Events, leagues and game nights keep only a location id. locationInfo()/locationLine() turn a stored row into the display string,
// coordinates and an "Open in Maps" link, so other code (the calendar feed) can fill LOCATION/GEO from one place.
import { fail, requireOrganizer } from './_db.js';
import { audit, organizerActor } from './_audit.js';
import { cleanPayLink } from './_clubinfo.js';

export const LOCATION_ACTIONS = ['location-add', 'location-edit', 'location-archive', 'location-restore', 'location-reorder', 'location-default'];
export const MAX_LOCATIONS = 20; // per club, archived ones included
export const MAX_LOCATION_NAME = 60;
export const MAX_LOCATION_ADDRESS = 160;
export const MAX_LOCATION_NOTE = 120;
export const MAX_LOCATION_COURTS = 50;

const CTRL = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;
const line = (v, max, what) => {
  const s = String(v == null ? '' : v).replace(/\s/g, ' ').replace(CTRL, '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (s.length > max) throw fail(400, `${what} is too long (at most ${max} characters).`);
  return s;
};

// A place that was typed for one event or league and not saved to the club's list: one tidy line, "Name, address" (<= 160 characters).
export const cleanPlaceText = v => line(v, MAX_LOCATION_ADDRESS, 'The place');

// The ids of a saved place are made by the server: 'loc-' and 12 hex characters.
export const cleanLocationId = v => { const s = String(v == null ? '' : v).trim(); return /^loc-[0-9a-f]{12}$/.test(s) ? s : ''; };

function coord(v, lo, hi, what) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw fail(400, `${what} must be a number from ${lo} to ${hi}.`);
  return Math.round(n * 1e6) / 1e6;
}

// Checks and tidies what an organizer typed. Throws a 400 with a plain message.
export function cleanLocationInput(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const name = line(b.name, MAX_LOCATION_NAME, 'The name');
  if (!name) throw fail(400, 'Give this location a name.');
  const address = line(b.address, MAX_LOCATION_ADDRESS, 'The address');
  let mapUrl = '';
  try { mapUrl = cleanPayLink(b.mapUrl); } catch (e) { throw fail(400, e.message.replace(/^The link/, 'The map link')); }
  const lat = coord(b.lat, -90, 90, 'Latitude'), lng = coord(b.lng, -180, 180, 'Longitude');
  if ((lat === null) !== (lng === null)) throw fail(400, 'Give both latitude and longitude, or neither.');
  let courts = null;
  if (b.courts !== undefined && b.courts !== null && String(b.courts).trim() !== '') {
    const n = Number(b.courts);
    if (!Number.isInteger(n) || n < 1 || n > MAX_LOCATION_COURTS) throw fail(400, `Courts must be a whole number from 1 to ${MAX_LOCATION_COURTS}.`);
    courts = n;
  }
  const note = line(b.note, MAX_LOCATION_NOTE, 'The note');
  const verified = b.verified === true && lat !== null; // 'Verified on OpenStreetMap' needs coordinates behind it
  return { name, address, mapUrl, lat, lng, courts, note, verified };
}

// A universal maps link, no key and no call from us: the organizer's own https link, else a search by coordinates, else by address (or name).
export function mapsUrl(loc) {
  if (!loc) return '';
  if (loc.mapUrl) return loc.mapUrl;
  const q = loc.lat != null && loc.lng != null ? `${loc.lat},${loc.lng}` : [loc.address, loc.name].find(Boolean);
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
}

// The place as members see it. `loc` is a row from club_locations (or the list form below).
export function formatLocation(row) {
  return { id: row.id, name: row.name, address: row.address || '', mapUrl: row.map_url ?? row.mapUrl ?? '', lat: row.lat == null ? null : Number(row.lat), lng: row.lng == null ? null : Number(row.lng),
    courts: row.courts == null ? null : Number(row.courts), note: row.note || '', verified: (row.geo_source ?? (row.verified ? 'osm' : null)) === 'osm' && row.lat != null, isDefault: !!(row.is_default ?? row.isDefault), archived: !!(row.archived_at ?? row.archived) };
}

// Display text for a place: "Name, address" (an address that already starts with the name is not repeated).
export function locationLine(loc) {
  if (!loc) return '';
  const n = loc.name || '', a = loc.address || '';
  return a && !a.toLowerCase().startsWith(n.toLowerCase()) ? `${n}, ${a}` : (a || n);
}

// For the calendar feed and the apps: { display, lat, lng, url } or null. Pass a formatted location (formatLocation) or a raw row.
export function locationInfo(loc) {
  if (!loc) return null;
  const f = loc.map_url !== undefined || loc.archived_at !== undefined ? formatLocation(loc) : loc;
  return { display: locationLine(f), lat: f.lat == null ? null : f.lat, lng: f.lng == null ? null : f.lng, url: mapsUrl(f) };
}

// ---- database ----

export async function listLocations(sql, code) {
  const rows = await sql`SELECT id, name, address, map_url, lat, lng, courts, note, is_default, archived_at, geo_source FROM club_locations WHERE club = ${code} ORDER BY position, created_at, id`;
  return rows.map(formatLocation);
}

// Reads one place of this club for other code (the calendar feed): { display, lat, lng, url } or null.
export async function locationFor(sql, code, id) {
  const lid = cleanLocationId(id);
  if (!lid) return null;
  const [row] = await sql`SELECT id, name, address, map_url, lat, lng, courts, note, is_default, archived_at, geo_source FROM club_locations WHERE club = ${code} AND id = ${lid}`;
  return row ? locationInfo(row) : null;
}

// What an event, league or game night should store. undefined (not given) = the club's default place, '' or null = none; a
// place of another club, or one that does not exist, is a 400. An archived place can be kept but not newly picked.
export async function resolveLocationId(sql, code, raw, { keep = null } = {}) {
  if (raw === undefined) {
    const [d] = await sql`SELECT id FROM club_locations WHERE club = ${code} AND is_default AND archived_at IS NULL`;
    return d ? d.id : null;
  }
  if (raw === null || raw === '') return null;
  const id = cleanLocationId(raw);
  if (!id) throw fail(400, 'Pick one of the club\'s locations.');
  const [row] = await sql`SELECT archived_at FROM club_locations WHERE club = ${code} AND id = ${id}`;
  if (!row) throw fail(400, 'That location no longer exists.');
  if (row.archived_at && id !== keep) throw fail(400, 'That location is archived. Restore it first.');
  return id;
}

export async function locationAction(sql, club, body, req) {
  const code = club.code, action = String(body.action || '');
  const who = await requireOrganizer(club, body.pin, req, body.ownerToken);
  const actor = await organizerActor(club, body.ownerToken);
  const log = (what, loc) => audit(sql, code, '', 'location', actor, null, { what, id: loc.id, name: loc.name });
  const one = async id => {
    const lid = cleanLocationId(id);
    const [row] = lid ? await sql`SELECT id, name, is_default, archived_at FROM club_locations WHERE club = ${code} AND id = ${lid}` : [];
    if (!row) throw fail(404, 'That location no longer exists.');
    return row;
  };
  const answer = async extra => ({ body: { ok: true, locations: await listLocations(sql, code), ...extra } });

  if (action === 'location-add') {
    const input = cleanLocationInput(body.location);
    const [{ n, p }] = await sql`SELECT count(*)::int AS n, coalesce(max(position), -1) + 1 AS p FROM club_locations WHERE club = ${code}`;
    if (n >= MAX_LOCATIONS) throw fail(400, `A club can keep up to ${MAX_LOCATIONS} locations. Archived ones count; edit one instead.`);
    const id = 'loc-' + (await import('node:crypto')).randomBytes(6).toString('hex');
    const first = n === 0 || body.makeDefault === true;
    if (first) await sql`UPDATE club_locations SET is_default = false WHERE club = ${code}`;
    await sql`INSERT INTO club_locations (club, id, name, address, map_url, lat, lng, geo_source, courts, note, position, is_default)
      VALUES (${code}, ${id}, ${input.name}, ${input.address}, ${input.mapUrl}, ${input.lat}, ${input.lng}, ${input.verified ? 'osm' : null}, ${input.courts}, ${input.note}, ${Number(p)}, ${first})`;
    await log('add', { id, name: input.name });
    return { status: 201, ...(await answer({ id })) };
  }
  if (action === 'location-reorder') {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(cleanLocationId).filter(Boolean);
    if (!ids.length || new Set(ids).size !== ids.length) throw fail(400, 'Send each location once.');
    const have = new Set((await sql`SELECT id FROM club_locations WHERE club = ${code}`).map(r => r.id));
    if (ids.some(i => !have.has(i))) throw fail(404, 'A location in that list no longer exists.');
    // listed ones first in the order given, the rest after them in their old order
    await sql`UPDATE club_locations SET position = coalesce(array_position(${ids}::text[], id), 1000 + position) WHERE club = ${code}`;
    await log('reorder', { id: ids[0], name: '' });
    return answer();
  }
  if (action === 'location-default') {
    if (body.id === null || body.id === '') {
      await sql`UPDATE club_locations SET is_default = false WHERE club = ${code}`;
      await log('default-off', { id: '', name: '' });
      return answer();
    }
    const cur = await one(body.id);
    if (cur.archived_at) throw fail(400, 'Restore that location before making it the default.');
    // two statements: the one-default index is checked row by row, so a single swap fails when the new default is visited before the old one
    await sql`UPDATE club_locations SET is_default = false WHERE club = ${code} AND is_default AND id <> ${cur.id}`;
    await sql`UPDATE club_locations SET is_default = true WHERE club = ${code} AND id = ${cur.id}`;
    await log('default', cur);
    return answer();
  }
  const cur = await one(body.id);
  if (action === 'location-edit') {
    const input = cleanLocationInput(body.location);
    await sql`UPDATE club_locations SET name = ${input.name}, address = ${input.address}, map_url = ${input.mapUrl}, lat = ${input.lat}, lng = ${input.lng}, geo_source = ${input.verified ? 'osm' : null},
      courts = ${input.courts}, note = ${input.note}, updated_at = now() WHERE club = ${code} AND id = ${cur.id}`;
    await log('edit', { id: cur.id, name: input.name });
    return answer();
  }
  if (action === 'location-archive') {
    await sql`UPDATE club_locations SET archived_at = now(), is_default = false, updated_at = now() WHERE club = ${code} AND id = ${cur.id}`;
    await log('archive', cur);
    return answer();
  }
  if (action === 'location-restore') {
    await sql`UPDATE club_locations SET archived_at = NULL, updated_at = now() WHERE club = ${code} AND id = ${cur.id}`;
    await log('restore', cur);
    return answer();
  }
  throw fail(400, 'Unknown action.');
}
