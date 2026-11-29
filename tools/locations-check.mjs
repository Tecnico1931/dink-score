// Saved club locations against a throwaway in-memory Postgres (PGlite): who may manage them, the default, archive and order, what events,
// leagues and game nights keep, and that they travel with the club export. Same harness as api-check.mjs; no real database.
//   npm ci && npm i --no-save @electric-sql/pglite && node tools/locations-check.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { console.error('Install the test database first: npm i --no-save @electric-sql/pglite'); process.exit(2); }
const neon = await import('@neondatabase/serverless');

const pg = new PGlite();
const TEXT_OIDS = [16, 20, 21, 23, 25, 700, 701, 1043, 1082, 1114, 1184, 1700, 114, 3802];
const parsers = Object.fromEntries(TEXT_OIDS.map(o => [o, v => v]));
async function run(q) {
  const r = await pg.query(q.query, q.params || [], { rowMode: 'array', parsers });
  return { command: 'SELECT', rowCount: r.rows.length, rows: r.rows, fields: r.fields.map(f => ({ name: f.name, dataTypeID: f.dataTypeID, tableID: 0, columnID: 0, dataTypeSize: -1, dataTypeModifier: -1, format: 'text' })) };
}
const server = http.createServer((req, res) => {
  let data = '';
  req.on('data', c => (data += c));
  req.on('end', async () => {
    try {
      const body = JSON.parse(data);
      const out = body.queries ? await Promise.all(body.queries.map(run)) : await run(body);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body.queries ? { results: out } : out));
    } catch (err) { res.statusCode = 400; res.end(JSON.stringify({ message: String(err.message), code: err.code || '42000' })); }
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
neon.neonConfig.fetchEndpoint = () => `http://127.0.0.1:${server.address().port}/sql`;
process.env.DATABASE_URL = 'postgres://local:local@localhost/throwaway';

const load = async name => (await import(pathToFileURL(path.join(root, 'api', name + '.js')).href)).default;
const [club, events, players] = await Promise.all(['club', 'events', 'players'].map(load));
let ip = 0;
async function raw(handler, method, { query = '', body, headers = {} } = {}) {
  const req = { method, url: '/api/x' + query, headers: { 'x-real-ip': '10.1.0.' + (++ip % 200), ...headers }, body };
  const out = { status: 0, text: '', headers: {} };
  const res = { statusCode: 0, setHeader(k, v) { out.headers[k.toLowerCase()] = v; }, end(t) { out.status = res.statusCode; out.text = t; } };
  await handler(req, res);
  return out;
}
const call = async (...a) => { const r = await raw(...a); return { status: r.status, json: JSON.parse(r.text) }; };
const ok = (r, want = 200) => { assert.equal(r.status, want, JSON.stringify(r.json)); return r.json; };

let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log('ok  ' + name); };

const PIN = '246810';
const created = ok(await call(club, 'POST', { body: { name: 'Locations check club', pin: PIN } }), 201);
const code = created.club.code, owner = created.ownerToken, ORG = { ownerToken: owner };
const other = ok(await call(club, 'POST', { body: { name: 'Other club', pin: '135790' } }), 201);
const C = (action, body, who = ORG) => call(club, 'POST', { body: { code, action, ...who, ...body } });
const L = (name, extra = {}) => ({ name, address: name + ' street 1', courts: 4, ...extra });
const ids = r => r.json.locations.map(l => l.name + (l.isDefault ? '*' : '') + (l.archived ? '!' : ''));
let a, b, c;

await step('no locations to begin with; organizers only; a player-less stranger and a wrong PIN are refused', async () => {
  const g = ok(await call(club, 'GET', { query: `?code=${code}` }));
  assert.deepEqual(g.locations, []);
  assert.equal((await C('location-add', { location: L('X') }, {})).status, 403);
  assert.equal((await C('location-add', { location: L('X') }, { pin: '000000' })).status, 403);
  assert.deepEqual(ok(await call(club, 'GET', { query: `?code=${code}` })).locations, []);
});

await step('add: the first place becomes the default, ids are made by the server, a PIN works as well as the phone token', async () => {
  const r = ok(await C('location-add', { location: L('Riverside', { lat: 40.7, lng: -74, mapUrl: 'https://maps.example.com/p/1', note: 'Free parking' }) }), 201);
  a = r.id;
  assert.match(a, /^loc-[0-9a-f]{12}$/);
  assert.deepEqual(r.locations.map(l => [l.name, l.isDefault, l.courts, l.lat, l.lng, l.mapUrl, l.note]), [['Riverside', true, 4, 40.7, -74, 'https://maps.example.com/p/1', 'Free parking']]);
  b = ok(await C('location-add', { location: L('Eastside') }, { pin: PIN }), 201).id;
  c = ok(await C('location-add', { location: L('Gym') }), 201).id;
  assert.deepEqual(ids(await C('location-add', { location: L('Dome') })), ['Riverside*', 'Eastside', 'Gym', 'Dome']);
});

await step('add and edit validate: name, lengths, coordinates, map link; nothing is saved on a refusal', async () => {
  for (const bad of [{ name: '' }, { name: 'x'.repeat(61) }, L('A', { lat: 100, lng: 0 }), L('A', { lat: 1 }), L('A', { courts: 99 }), L('A', { mapUrl: 'http://x.example.com' }), L('A', { note: 'n'.repeat(121) })]) {
    assert.equal((await C('location-add', { location: bad })).status, 400, JSON.stringify(bad));
    assert.equal((await C('location-edit', { id: a, location: bad })).status, 400);
  }
  assert.equal((await C('location-edit', { id: 'loc-000000000000', location: L('A') })).status, 404);
  assert.equal((await C('location-edit', { id: "x'; DROP TABLE clubs;--", location: L('A') })).status, 404);
  assert.equal(ok(await call(club, 'GET', { query: `?code=${code}` })).locations.length, 4);
});

await step('verified: an address confirmed on OpenStreetMap by the organizer\'s browser keeps its coordinates and badge; it needs coordinates, and an edit without them clears it', async () => {
  const find = r => r.json.locations.find(l => l.id === c);
  assert.equal(find(await C('location-edit', { id: c, location: L('Gym', { lat: 40.712776, lng: -74.005974, verified: true }) })).verified, true);
  assert.equal(ok(await call(club, 'GET', { query: `?code=${code}` })).locations.find(l => l.id === c).lat, 40.712776);
  assert.equal(find(await C('location-edit', { id: c, location: L('Gym', { verified: true }) })).verified, false, 'no coordinates, no badge');
  assert.equal((await C('location-edit', { id: c, location: L('Gym', { lat: 95, lng: 0, verified: true }) })).status, 400);
  assert.equal(find(await C('location-edit', { id: c, location: L('Gym') })).verified, false);
});

await step('the club holds at most 20 places, archived ones included', async () => {
  for (let i = 5; i <= 20; i++) ok(await C('location-add', { location: L('Place ' + i) }), 201);
  assert.equal((await C('location-add', { location: L('One too many') })).status, 400);
});

await step('edit: changes the place everywhere it is used; default: one at a time, and none is allowed', async () => {
  ok(await C('location-edit', { id: b, location: L('Eastside Courts', { courts: 6 }) }));
  assert.equal(ok(await call(club, 'GET', { query: `?code=${code}` })).locations.find(l => l.id === b).courts, 6);
  assert.deepEqual(ids(await C('location-default', { id: b })).slice(0, 2), ['Riverside', 'Eastside Courts*']);
  assert.equal((await C('location-default', { id: 'loc-000000000000' })).status, 404);
  assert.equal(ids(await C('location-default', { id: null })).filter(n => n.endsWith('*')).length, 0);
  ok(await C('location-default', { id: a }));
});

await step('reorder: the listed ones first in that order; a stranger place or a repeat is refused', async () => {
  const r = ok(await C('location-reorder', { ids: [c, a] }));
  assert.deepEqual(r.locations.slice(0, 3).map(l => l.id), [c, a, b]);
  assert.equal((await C('location-reorder', { ids: [c, c] })).status, 400);
  assert.equal((await C('location-reorder', { ids: [] })).status, 400);
  assert.equal((await C('location-reorder', { ids: [c, 'loc-000000000000'] })).status, 404);
  ok(await C('location-reorder', { ids: [a, b, c] }));
});

await step('a place of another club cannot be used, and a club cannot see another club\'s places', async () => {
  const oc = other.club.code, oo = { ownerToken: other.ownerToken };
  const oid = ok(await call(club, 'POST', { body: { code: oc, action: 'location-add', location: L('Elsewhere'), ...oo } }), 201).id;
  const r = await call(events, 'POST', { body: { code, action: 'create', ...ORG, event: { name: 'X', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['A', 'B', 'C', 'D'], seed: 'r', locationId: oid } } });
  assert.equal(r.status, 400, JSON.stringify(r.json));
  assert.ok(!JSON.stringify(ok(await call(club, 'GET', { query: `?code=${code}` })).locations).includes('Elsewhere'));
});

let ev, lg, night;
await step('events: new ones take the club default; none and another place can be asked for; the list and the event carry the id', async () => {
  const mk = async extra => ok(await call(events, 'POST', { body: { code, action: 'create', ...ORG, event: { name: 'Friday', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['Ana', 'Ben', 'Cy', 'Di'], seed: 'r', ...extra } } }), 201).event;
  ev = await mk({});
  assert.equal(ev.locationId, a);
  assert.equal((await mk({ locationId: null })).locationId, undefined);
  assert.equal((await mk({ locationId: b })).locationId, b);
  const list = ok(await call(events, 'GET', { query: `?code=${code}` })).events;
  assert.deepEqual(list.map(e => e.locationId).sort(), [a, b, null].sort());
  assert.equal(ok(await call(events, 'GET', { query: `?code=${code}&id=${ev.id}` })).event.locationId, a);
});

await step('events: set-location is organizer only, can clear it, and is written to the audit history', async () => {
  assert.equal((await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: b } })).status, 403);
  assert.equal(ok(await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: b, ...ORG } })).event.locationId, b);
  assert.equal((await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: 'loc-000000000000', ...ORG } })).status, 400);
  assert.equal(ok(await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: null, ...ORG } })).event.locationId, undefined);
  ok(await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: a, ...ORG } }));
  const rows = (await pg.query(`SELECT action, actor, after FROM game_audit WHERE club = $1 AND action IN ('location-set', 'location') ORDER BY id`, [code])).rows;
  assert.ok(rows.some(r => r.action === 'location-set' && r.actor === 'creator'), 'event change audited');
  assert.ok(rows.some(r => r.action === 'location'), 'location management audited');
});

await step('an archived place stays on what has it, cannot be newly picked, and is not the default; restore brings it back', async () => {
  const r = ok(await C('location-archive', { id: a }));
  assert.equal(r.locations.find(l => l.id === a).archived, true);
  assert.equal(r.locations.find(l => l.id === a).isDefault, false);
  assert.equal(ok(await call(events, 'GET', { query: `?code=${code}&id=${ev.id}` })).event.locationId, a, 'the event keeps it');
  assert.equal((await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: b, ...ORG } })).status, 200);
  assert.equal((await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: a, ...ORG } })).status, 400);
  assert.equal((await C('location-default', { id: a })).status, 400);
  const fresh = ok(await call(events, 'POST', { body: { code, action: 'create', ...ORG, event: { name: 'After', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['Ana', 'Ben', 'Cy', 'Di'], seed: 'r' } } }), 201).event;
  assert.equal(fresh.locationId, undefined, 'no default left, so no place');
  ok(await C('location-restore', { id: a }));
  ok(await C('location-default', { id: a }));
  ok(await call(events, 'POST', { body: { code, action: 'set-location', id: ev.id, locationId: a, ...ORG } }));
});

await step('leagues: take the default and can be changed for the league or for one week', async () => {
  lg = ok(await call(events, 'POST', { body: { code, action: 'league-create', ...ORG, league: { kind: 'league', name: 'Winter', mode: 'singles', players: ['Ana', 'Ben', 'Cy', 'Di'], legs: 1 } } }), 201).league;
  assert.equal(lg.locationId, a);
  assert.equal(ok(await call(events, 'GET', { query: `?code=${code}&leagues=1` })).leagues[0].locationId, a);
  const set = body => call(events, 'POST', { body: { code, action: 'league-set-location', id: lg.id, ...ORG, ...body } });
  assert.equal(ok(await set({ week: 1, locationId: b })).league.weeks[0].locationId, b);
  assert.equal(ok(await set({ week: 1, locationId: '' })).league.weeks[0].locationId, undefined, 'back to the league\'s place');
  assert.equal(ok(await set({ locationId: c })).league.locationId, c);
  assert.equal((await set({ week: 99, locationId: c })).status, 404);
  assert.equal((await set({ locationId: 'loc-000000000000' })).status, 400);
  assert.equal((await call(events, 'POST', { body: { code, action: 'league-set-location', id: lg.id, locationId: a } })).status, 403);
  assert.equal(ok(await set({ locationId: null })).league.locationId, undefined);
});

await step('game nights: a saved place is shown by name, the default is taken when none is sent, none is allowed, older nights keep their text', async () => {
  const when = Date.now() + 864e5;
  const mk = night => C('night-create', { night: { title: 'Tuesday', startsAt: when, ...night } });
  night = ok(await mk({}), 201).night;
  assert.equal(night.locationId, a);
  assert.match(night.location, /^Riverside/);
  const none = ok(await mk({ locationId: null, location: 'Court 1' }), 201).night;
  assert.equal(none.locationId, null);
  assert.equal(none.location, 'Court 1');
  assert.equal(ok(await mk({ locationId: b }), 201).night.locationId, b);
  assert.equal((await mk({ locationId: 'loc-000000000000' })).status, 400);
  await pg.query(`INSERT INTO game_nights (club, id, title, starts_at, location) VALUES ($1, 'gn-old', 'Old night', $2, 'The old hall')`, [code, when + 1000]);
  const list = ok(await call(club, 'GET', { query: `?code=${code}&nights=1` })).nights;
  assert.equal(list.find(n => n.id === 'gn-old').location, 'The old hall');
  assert.equal(list.find(n => n.id === 'gn-old').locationId, null);
  const edited = ok(await C('night-edit', { id: night.id, night: { title: 'Tuesday', startsAt: when } })).night;
  assert.equal(edited.locationId, a, 'not sent on edit: unchanged');
  assert.equal(ok(await C('night-edit', { id: night.id, night: { title: 'Tuesday', startsAt: when, locationId: c } })).night.locationId, c);
  assert.equal(ok(await C('night-edit', { id: night.id, night: { title: 'Tuesday', startsAt: when, locationId: null } })).night.locationId, null);
  assert.equal((await C('night-edit', { id: night.id, night: { title: 'Tuesday', startsAt: when, locationId: 'loc-000000000000' } })).status, 400);
  ok(await C('night-edit', { id: night.id, night: { title: 'Tuesday', startsAt: when, locationId: a } }));
  ok(await C('location-edit', { id: a, location: L('Riverside Renamed') }));
  assert.match(ok(await call(club, 'GET', { query: `?code=${code}&nights=1` })).nights.find(n => n.id === night.id).location, /^Riverside Renamed/, 'a renamed place shows everywhere');
});

await step('a place typed on a create form: saved through location-add (organizer only) and picked by id, or kept as text on the event, league and night', async () => {
  const t = ok(await call(club, 'POST', { body: { name: 'Typed place club', pin: '864200' } }), 201), tc = t.club.code, TO = { ownerToken: t.ownerToken }; // a club with room in its list
  const C = (action, body) => call(club, 'POST', { body: { code: tc, action, ...TO, ...body } });
  const mk = event => call(events, 'POST', { body: { code: tc, action: 'create', ...TO, event: { name: 'Typed', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['Ana', 'Ben', 'Cy', 'Di'], seed: 'r', ...event } } });
  // the save-for-reuse path: name and address are two fields, the place is then in the club's list and can be picked next time
  assert.equal((await call(club, 'POST', { body: { code: tc, action: 'location-add', location: { name: 'Lakeside', address: '9 Shore Rd, Springfield' } } })).status, 403, 'a member cannot save a place');
  const added = ok(await C('location-add', { location: { name: 'Lakeside', address: '9 Shore Rd, Springfield' } }), 201);
  const saved = added.locations.find(l => l.id === added.id);
  assert.deepEqual([saved.name, saved.address], ['Lakeside', '9 Shore Rd, Springfield']);
  assert.equal(ok(await mk({ locationId: added.id }), 201).event.locationId, added.id);
  // not saved: text only, one tidy line; a saved id wins over text; none stays none
  const typed = ok(await mk({ locationId: null, place: '  Dome,\n 1 Main St ' }), 201).event;
  assert.equal(typed.place, 'Dome, 1 Main St');
  assert.equal(typed.locationId, undefined);
  assert.equal(ok(await mk({ locationId: added.id, place: 'ignored' }), 201).event.place, undefined);
  assert.equal((await mk({ locationId: null, place: 'x'.repeat(161) })).status, 400);
  assert.ok(ok(await call(events, 'GET', { query: `?code=${tc}` })).events.some(e => e.place === 'Dome, 1 Main St'), 'the list carries the typed place');
  const lgT = ok(await call(events, 'POST', { body: { code: tc, action: 'league-create', ...TO, league: { kind: 'league', name: 'Typed', mode: 'singles', players: ['Ana', 'Ben', 'Cy', 'Di'], legs: 1, locationId: null, place: 'Dome, 1 Main St' } } }), 201).league;
  assert.equal(lgT.place, 'Dome, 1 Main St');
  assert.ok(ok(await call(events, 'GET', { query: `?code=${tc}&leagues=1` })).leagues.some(l => l.place === 'Dome, 1 Main St'));
  // a game night keeps typed text in `location`, now up to 160 characters ("Name, address" plus details)
  const when = Date.now() + 864e5, long = 'Dome, 1 Main St, Springfield · ' + 'c'.repeat(100);
  const n = ok(await C('night-create', { night: { title: 'Typed', startsAt: when, location: long, locationId: null } }), 201).night;
  assert.equal(n.location, long);
  assert.equal((await C('night-create', { night: { title: 'Typed', startsAt: when, location: 'x'.repeat(161), locationId: null } })).status, 400);
});

await step('export: the organizer export lists the locations (venue addresses, no people); other clubs\' places are not in it', async () => {
  const x = ok(await C('export', {}));
  assert.ok(x.locations.length >= 16);
  assert.deepEqual(Object.keys(x.locations[0]).sort(), ['address', 'archived', 'courts', 'id', 'isDefault', 'lat', 'lng', 'mapUrl', 'name', 'note', 'verified']);
  assert.ok(!JSON.stringify(x).includes('Elsewhere'));
  assert.ok(x.events.some(e => e.event.locationId), 'events carry their place id');
});

await step('deleting the club removes its places, and nothing else\'s', async () => {
  await pg.query(`UPDATE clubs SET delete_at = now() - interval '1 minute' WHERE code = $1`, [code]);
  await call(club, 'GET', { query: `?code=${other.club.code}` }); // any request sweeps expired clubs
  await call(club, 'GET', { query: `?code=${code}` });
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM club_locations WHERE club = $1`, [code])).rows[0].n, 0);
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM club_locations WHERE club = $1`, [other.club.code])).rows[0].n, 1);
});

console.log(`\n${passed} checks passed`);
process.exit(0);
