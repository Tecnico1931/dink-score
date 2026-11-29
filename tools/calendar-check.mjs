// Calendar sync against a throwaway in-memory Postgres (PGlite): who may make, reset or turn off a feed, what a club feed and a player's
// feed contain (checked by a strict iCalendar reader), that a link is never stored, that a reset or a removed name ends the old link,
// and that exports and deletion cover it. Same harness as rights-check.mjs; no real database.
//   npm ci && npm i --no-save @electric-sql/pglite && node tools/calendar-check.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { parseIcs } from '../test/helpers/icsparse.js';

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
async function raw(handler, method, { query = '', body, headers = {}, fixedIp } = {}) {
  const req = { method, url: '/api/x' + query, headers: { 'x-real-ip': fixedIp || '10.2.0.' + (++ip % 200), host: 'dinkscore.example', ...headers }, body };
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
const created = ok(await call(club, 'POST', { body: { name: 'Calendar check club', pin: PIN } }), 201);
const code = created.club.code, ORG = { ownerToken: created.ownerToken };
const tok = {};
for (const n of ['Ana', 'Ben', 'Cy', 'Di']) tok[n] = ok(await call(players, 'POST', { body: { code, action: 'claim', name: n, ...ORG } })).playerToken;
const C = (action, body = {}) => call(club, 'POST', { body: { code, action, ...body } });
const P = (action, body) => call(players, 'POST', { body: { code, action, ...body } });
const ME = n => ({ playerName: n, playerToken: tok[n] });

const start = Math.floor((Date.now() + 2 * 864e5) / 1000) * 1000; // calendar times have whole seconds
const night = ok(await C('night-create', { ...ORG, night: { title: 'Tuesday play, outdoors', startsAt: start, location: 'West Park; Court 1', note: 'Bring balls', cap: 8 } }), 201).night;
const night2 = ok(await C('night-create', { ...ORG, night: { title: 'Friday lights', startsAt: start + 864e5 } }), 201).night;
ok(await C('night-rsvp', { id: night.id, status: 'in', ...ME('Ana') }));
ok(await C('night-rsvp', { id: night2.id, status: 'maybe', ...ME('Ben') }));
const ev = ok(await call(events, 'POST', { body: { code, action: 'create', ...ORG, event: { name: 'Friday round robin', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['Ana', 'Ben', 'Cy', 'Di'] } } }), 201).event;
const lg = ok(await call(events, 'POST', { body: { code, action: 'league-create', ...ORG, league: { kind: 'league', name: 'Thursday league', mode: 'singles', players: ['Ana', 'Ben', 'Cy', 'Di'] } } }), 201).league;
const day = new Date(start + 3 * 864e5).toISOString().slice(0, 10);
ok(await call(events, 'POST', { body: { code, action: 'league-schedule', ...ORG, id: lg.id, week: 1, date: day, time: '18:30', courts: 2 } }));

const feedRaw = (token, extra = {}) => raw(club, 'GET', { query: `?cal=1&token=${token}`, ...extra });
const feedOf = async token => { const r = await feedRaw(token); assert.equal(r.status, 200, r.text); return { r, cal: parseIcs(r.text) }; };
const tokenFrom = r => { assert.ok(r.token && r.path === `/cal/${r.token}.ics`, JSON.stringify(r)); return r.token; };

let clubToken, anaToken;

await step('who may make a feed: the club feed is organizers only, a player feed only the phone linked to that name', async () => {
  assert.equal((await C('cal-club', { op: 'make' })).status, 403);
  assert.equal((await C('cal-club', { op: 'make', pin: '000000' })).status, 403);
  assert.equal((await C('cal-club', { op: 'make', ...ME('Ana') })).status, 403, 'a member is not an organizer');
  assert.equal((await C('cal-player', { op: 'make' })).status, 403);
  assert.equal((await C('cal-player', { op: 'make', playerName: 'Ana', playerToken: tok.Ben })).status, 403, "another player's token");
  assert.equal((await C('cal-player', { op: 'make', playerName: 'Nobody', playerToken: tok.Ana })).status, 403);
  assert.equal((await C('cal-club', { op: 'sideways', ...ORG })).status, 400);
});

await step('time zone: organizers set a real zone name; anything else is refused', async () => {
  for (const bad of ['', 'Nowhere/City', 'x'.repeat(80), '<script>']) assert.equal((await C('cal-zone', { ...ORG, timeZone: bad })).status, 400, bad);
  assert.equal((await C('cal-zone', { timeZone: 'America/New_York' })).status, 403);
  assert.equal(ok(await C('cal-zone', { ...ORG, timeZone: 'America/New_York' })).timeZone, 'America/New_York');
  const info = ok(await C('cal-info', { ...ORG, ...ME('Ana') }));
  assert.equal(info.timeZone, 'America/New_York');
  assert.match(info.salt, /^[0-9a-f]{16}$/);
  assert.deepEqual([info.canOrganize, info.club.active, info.player.active], [true, false, false]);
  assert.equal(ok(await C('cal-info', {})).canOrganize, false);
  assert.equal(ok(await C('cal-info', {})).player, null);
});

await step('the club feed: a valid calendar with the nights, the event and the league fixtures; no secrets; cache headers and a 304', async () => {
  clubToken = tokenFrom(ok(await C('cal-club', { op: 'make', ...ORG })));
  const { r, cal } = await feedOf(clubToken);
  assert.match(r.headers['content-type'], /^text\/calendar; charset=utf-8/);
  assert.match(r.headers['cache-control'], /max-age=\d+/);
  assert.match(r.headers['x-robots-tag'], /noindex/);
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.ok(r.headers.etag);
  assert.equal(cal.props['REFRESH-INTERVAL'], 'PT1H');
  assert.equal(cal.props['X-WR-CALNAME'], 'Calendar check club');
  const titles = cal.events.map(e => e.summary);
  for (const t of ['Tuesday play, outdoors', 'Friday lights', 'Friday round robin']) assert.ok(titles.includes(t), t);
  assert.equal(cal.events.filter(e => e.summary.startsWith('Thursday league: ')).length, 2, 'two matches in week 1 of a four-player league');
  const n = cal.events.find(e => e.summary === 'Tuesday play, outdoors');
  assert.equal(n.startMs, start);
  assert.equal(n.location, 'West Park; Court 1');
  assert.ok(n.description.includes('https://dinkscore.example/'));
  for (const secret of [code, PIN, created.ownerToken, tok.Ana, clubToken]) assert.ok(!r.text.includes(secret), 'the feed holds no secret');
  const again = await feedRaw(clubToken, { headers: { 'if-none-match': r.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal((await feedRaw(clubToken, { headers: { 'if-none-match': 'W/"stale"' } })).status, 200);
});

await step('only a hash of a link is stored; asking again does not replace a working link', async () => {
  const rows = (await pg.query(`SELECT scope, token_hash FROM calendar_feeds`)).rows;
  assert.deepEqual(rows.map(r => r.scope), ['club']);
  assert.ok(rows[0].token_hash !== clubToken && !rows[0].token_hash.includes(clubToken) && /^[0-9a-f]{64}$/.test(rows[0].token_hash));
  const again = ok(await C('cal-club', { op: 'make', ...ORG }));
  assert.deepEqual([again.active, again.exists, again.token], [true, true, undefined]);
  assert.equal((await feedRaw(clubToken)).status, 200, 'the old link still works');
});

await step('reset: the old link stops at once and the new one works; off removes it', async () => {
  const fresh = tokenFrom(ok(await C('cal-club', { op: 'reset', ...ORG })));
  assert.notEqual(fresh, clubToken);
  const old = await feedRaw(clubToken);
  assert.equal(old.status, 404);
  assert.equal(old.headers['cache-control'], 'no-store');
  assert.equal((await feedRaw(fresh)).status, 200);
  assert.equal(ok(await C('cal-club', { op: 'off', ...ORG })).active, false);
  assert.equal((await feedRaw(fresh)).status, 404);
  clubToken = tokenFrom(ok(await C('cal-club', { op: 'make', ...ORG })));
  for (const junk of ['', 'short', 'x'.repeat(31) + '!', '../../etc/passwd', clubToken.slice(0, 31)]) assert.equal((await feedRaw(junk)).status, 404, junk);
  assert.equal((await feedRaw(clubToken + '.ics')).status, 200, 'the .ics suffix of /cal/<token>.ics is accepted');
});

await step('a changed night changes the feed: SEQUENCE grows, a cancelled night is STATUS:CANCELLED, a deleted event too', async () => {
  const before = (await feedOf(clubToken)).cal.events.find(e => e.summary === 'Friday lights');
  await new Promise(r => setTimeout(r, 1100));
  ok(await C('night-edit', { ...ORG, id: night2.id, night: { title: 'Friday lights, late', startsAt: start + 864e5 + 3600e3 } }));
  const after = (await feedOf(clubToken)).cal.events.find(e => e.summary === 'Friday lights, late');
  assert.equal(after.uid, before.uid, 'same event, same id');
  assert.ok(after.sequence > before.sequence);
  ok(await C('night-cancel', { ...ORG, id: night2.id }));
  assert.equal((await feedOf(clubToken)).cal.events.find(e => e.uid === before.uid).status, 'CANCELLED');
  ok(await call(events, 'POST', { body: { code, action: 'delete', ...ORG, id: ev.id } }));
  assert.equal((await feedOf(clubToken)).cal.events.find(e => e.summary === 'Friday round robin').status, 'CANCELLED');
});

await step('a player feed: their fixtures (naming only the opponent) and the nights they said In or Maybe to', async () => {
  anaToken = tokenFrom(ok(await C('cal-player', { op: 'make', ...ME('Ana') })));
  const { cal, r } = await feedOf(anaToken);
  const titles = cal.events.map(e => e.summary);
  assert.ok(titles.includes('Tuesday play, outdoors'), 'a night Ana is In for');
  assert.ok(!titles.includes('Friday lights, late'), "Ben's Maybe is not Ana's");
  const mine = cal.events.filter(e => e.summary.startsWith('Thursday league: '));
  assert.equal(mine.length, 1);
  assert.match(mine[0].summary, /^Thursday league: vs (Ben|Cy|Di)$/);
  assert.match(cal.props['X-WR-CALNAME'], /^Ana at /);
  assert.ok(!r.text.includes(clubToken) && !r.text.includes(tok.Ana));
  const benToken = tokenFrom(ok(await C('cal-player', { op: 'make', ...ME('Ben') })));
  const ben = (await feedOf(benToken)).cal.events.find(e => e.summary === 'Friday lights, late');
  assert.ok(ben, 'a night Ben answered Maybe to');
  assert.equal(ben.status, 'CANCELLED', 'and it was cancelled');
  assert.notEqual(benToken, anaToken);
  const info = ok(await C('cal-info', { ...ME('Ana') }));
  assert.equal(info.player.active, true);
  assert.equal(info.club.active, true, 'whether a club feed exists is known to members; the link is not');
  assert.ok(!JSON.stringify(info).includes(clubToken));
  ok(await C('night-rsvp', { id: night.id, status: 'out', ...ME('Ana') }));
  assert.ok(!(await feedOf(anaToken)).cal.events.some(e => e.summary === 'Tuesday play, outdoors'), 'answering Out removes it from their feed');
  ok(await C('night-rsvp', { id: night.id, status: 'in', ...ME('Ana') }));
});

await step('exports say whether a feed exists and never carry a link or its hash', async () => {
  const mine = ok(await P('export', { name: 'Ana', playerToken: tok.Ana }));
  assert.equal(mine.calendarFeed.active, true);
  const all = ok(await C('export', { ...ORG }));
  assert.deepEqual(all.calendar, { timeZone: 'America/New_York', clubFeed: true, playerFeeds: 2 });
  const hashes = (await pg.query(`SELECT token_hash FROM calendar_feeds`)).rows.map(r => r.token_hash);
  for (const text of [JSON.stringify(mine), JSON.stringify(all)]) for (const s of [clubToken, anaToken, ...hashes]) assert.ok(!text.includes(s));
});

await step('a rename carries the link along; releasing a name ends it', async () => {
  ok(await P('rename', { ...ORG, name: 'Cy', newName: 'Cyrus' }));
  const cyToken = tokenFrom(ok(await call(club, 'POST', { body: { code, action: 'cal-player', op: 'make', playerName: 'Cyrus', playerToken: tok.Cy } })));
  assert.equal((await feedRaw(cyToken)).status, 200);
  assert.deepEqual((await pg.query(`SELECT scope FROM calendar_feeds WHERE scope = 'p:cyrus'`)).rows.length, 1);
  ok(await P('release', { ...ORG, name: 'Cyrus' }));
  assert.equal((await feedRaw(cyToken)).status, 404, 'a released name no longer has a calendar link');
  assert.equal((await pg.query(`SELECT 1 FROM calendar_feeds WHERE scope = 'p:cyrus'`)).rows.length, 0);
});

await step('a rename moves the feed to the new name', async () => {
  const diToken = tokenFrom(ok(await C('cal-player', { op: 'make', ...ME('Di') })));
  ok(await P('rename', { ...ORG, name: 'Di', newName: 'Diana' }));
  const { cal } = await feedOf(diToken);
  assert.match(cal.props['X-WR-CALNAME'], /^Diana at /);
  assert.equal((await pg.query(`SELECT scope FROM calendar_feeds WHERE scope IN ('p:di','p:diana')`)).rows.map(r => r.scope).join(), 'p:diana');
});

await step('anonymising a player deletes their feed; a feed link is limited per network', async () => {
  ok(await P('anonymise', { name: 'Ana', playerToken: tok.Ana }));
  assert.equal((await feedRaw(anaToken)).status, 404);
  assert.equal((await pg.query(`SELECT 1 FROM calendar_feeds WHERE scope = 'p:ana'`)).rows.length, 0);
  let last = 0;
  for (let i = 0; i < 125 && last !== 429; i++) last = (await feedRaw(clubToken, { fixedIp: '10.9.9.9' })).status;
  assert.equal(last, 429, 'more than 120 reads a minute from one network are refused');
  assert.equal((await feedRaw(clubToken)).status, 200, 'another network is not affected');
});

await step('deleting the club ends its feeds at once; the feed rows go with the club', async () => {
  ok(await C('delete-club', { ...ORG, confirm: 'Calendar check club' }));
  assert.equal((await feedRaw(clubToken)).status, 404, 'a club waiting to be deleted serves nothing');
  ok(await C('cancel-delete-club', { ...ORG }));
  assert.equal((await feedRaw(clubToken)).status, 200);
  await pg.query(`DELETE FROM clubs`);
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM calendar_feeds`)).rows[0].n, 0, 'rows cascade from the club');
});

console.log(`\n${passed} calendar checks passed.`);
server.close();
await pg.close();
