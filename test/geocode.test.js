import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { section, module as appModule } from './helpers/app.js';
import { cleanLocationInput, formatLocation } from '../api/_locations.js';
import { veventLines } from '../ics.js';

const G = new Function(section('GEO-PURE') + '\nreturn { GEO_URL, geoOk, geoHits, geoLabel, makeGeocoder };')();
const json = body => ({ ok: true, status: 200, json: async () => body });
const NOW = { gap: 1000, sleep: async () => {}, now: () => 1e9 };
const park = { lat: '40.712776', lon: '-74.005974', display_name: 'Riverside Courts, 12, Park Road, Springfield, Some County, State, 12345, United States',
  address: { house_number: '12', road: 'Park Road', city: 'Springfield', state: 'State', postcode: '12345', country: 'United States' } };

test('a successful check lists up to 5 matches with a tidy address and coordinates, and asks Nominatim the documented way', async () => {
  const calls = [];
  const check = G.makeGeocoder(async (u, init) => { calls.push([u, init]); return json(Array.from({ length: 8 }, (_, i) => ({ ...park, address: { ...park.address, house_number: String(12 + i) } }))); }, NOW);
  const hits = await check('  12 Park   Road, Springfield ');
  assert.equal(hits.length, 5);
  assert.deepEqual(hits[0], { label: '12 Park Road, Springfield, State, 12345, United States', lat: 40.712776, lng: -74.005974 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&q=12%20Park%20Road%2C%20Springfield', 'only the typed address goes out, whitespace tidied');
  assert.ok(G.GEO_URL.startsWith('https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&q='));
});

test('no match: an empty list, so the typed address can be kept', async () => {
  assert.deepEqual(await G.makeGeocoder(async () => json([]), NOW)('Nowhere Lane 99'), []);
});

test('a place without a street keeps its display name; bad coordinates and duplicates are dropped', () => {
  const hits = G.geoHits([{ lat: '1', lon: '2', display_name: 'Riverside Park, Springfield' }, { lat: '1', lon: '2', display_name: 'Riverside Park, Springfield' },
    { lat: '91', lon: '2', display_name: 'Bad lat' }, { lat: '1', lon: '181', display_name: 'Bad lng' }, { lat: 'x', lon: '2', display_name: 'NaN' }, { lat: null, lon: null, display_name: 'Null' },
    { lat: '', lon: '', display_name: 'Blank' }, { display_name: 'No coordinates' }, { lat: '0', lon: '0', display_name: '' }, null, 5]);
  assert.deepEqual(hits, [{ label: 'Riverside Park, Springfield', lat: 1, lng: 2 }]);
  assert.deepEqual(G.geoHits({ not: 'a list' }), []);
  assert.equal(G.geoLabel({ display_name: 'a'.repeat(300) }).length, 160);
  assert.equal(G.geoLabel({ display_name: 'Park\u0000​  Road\n12' }), 'Park Road 12');
});

test('coordinate validation: latitude -90..90, longitude -180..180, finite only', () => {
  for (const [a, b] of [[0, 0], [90, 180], [-90, -180], [40.7, -74]]) assert.ok(G.geoOk(a, b), `${a},${b}`);
  for (const [a, b] of [[91, 0], [-91, 0], [0, 181], [0, -181], [NaN, 0], [0, Infinity], [undefined, 1]]) assert.ok(!G.geoOk(a, b), `${a},${b}`);
});

test('429 (and 503) say OpenStreetMap is busy; other errors and unreadable answers fail plainly', async () => {
  for (const status of [429, 503]) {
    await assert.rejects(G.makeGeocoder(async () => ({ ok: false, status }), NOW)('12 Park Road'), e => e.geo === 'rate' && /busy/.test(e.message));
  }
  await assert.rejects(G.makeGeocoder(async () => ({ ok: false, status: 500 }), NOW)('12 Park Road'), e => e.geo === 'error');
  await assert.rejects(G.makeGeocoder(async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }), NOW)('12 Park Road'), e => e.geo === 'error');
});

test('offline: the browser says so, or the request fails; nothing is sent when it is known to be offline', async () => {
  let sent = 0;
  await assert.rejects(G.makeGeocoder(async () => { sent++; return json([]); }, { ...NOW, online: () => false })('12 Park Road'), e => e.geo === 'offline');
  assert.equal(sent, 0);
  await assert.rejects(G.makeGeocoder(async () => { throw new TypeError('Failed to fetch'); }, NOW)('12 Park Road'), e => e.geo === 'offline' && /Keep the address as typed/.test(e.message));
});

test('a too-short address is refused before anything is sent', async () => {
  let sent = 0;
  const check = G.makeGeocoder(async () => { sent++; return json([]); }, NOW);
  for (const q of ['', '  ', 'ab', null, undefined]) await assert.rejects(check(q), e => e.geo === 'short');
  assert.equal(sent, 0);
});

test('successful lookups are cached for the visit, failures are not', async () => {
  let sent = 0, fail = true;
  const check = G.makeGeocoder(async () => { sent++; return fail ? { ok: false, status: 429 } : json([park]); }, NOW);
  await assert.rejects(check('12 Park Road'));
  fail = false;
  const a = await check('12 Park Road');
  const b = await check('  12 park   ROAD ');
  assert.equal(sent, 2, 'the failed call was retried once, then the answer was reused');
  assert.deepEqual(a, b);
});

test('requests are paced at least a second apart', async () => {
  let t = 1000;
  const waits = [];
  const check = G.makeGeocoder(async () => json([]), { gap: 1000, now: () => t, sleep: async ms => { waits.push(ms); t += ms; } });
  await check('first address'); // the first call goes straight out
  t += 300;
  await check('second address');
  assert.deepEqual(waits, [700]);
});

test('the server keeps verified coordinates only with coordinates, and shows the badge flag', () => {
  const ok = cleanLocationInput({ name: 'A', address: '12 Park Rd', lat: '40.712776', lng: '-74.005974', verified: true });
  assert.equal(ok.verified, true);
  assert.equal(cleanLocationInput({ name: 'A', verified: true }).verified, false, 'no coordinates, no badge');
  assert.equal(cleanLocationInput({ name: 'A', lat: 1, lng: 2, verified: 'yes' }).verified, false, 'only a real true');
  assert.throws(() => cleanLocationInput({ name: 'A', lat: 91, lng: 0, verified: true }), e => e.status === 400);
  assert.equal(formatLocation({ id: 'x', name: 'A', lat: 1, lng: 2, geo_source: 'osm' }).verified, true);
  assert.equal(formatLocation({ id: 'x', name: 'A', lat: 1, lng: 2, geo_source: null }).verified, false);
  assert.equal(formatLocation({ id: 'x', name: 'A', lat: null, lng: null, geo_source: 'osm' }).verified, false);
});

test('the calendar feed carries GEO for a place with coordinates, and nothing otherwise', () => {
  const base = { uid: 'u@dink-score', stamp: 1700000000000, start: 1700003600000, end: 1700007200000, summary: 'Night', location: 'Riverside, 12 Park Rd' };
  assert.ok(veventLines({ ...base, geo: { lat: 40.712776, lng: -74.005974 } }).includes('GEO:40.712776;-74.005974'));
  assert.ok(veventLines({ ...base, geo: { lat: 1, lng: -2 } }).includes('GEO:1.000000;-2.000000'));
  for (const geo of [undefined, null, { lat: null, lng: null }, { lat: NaN, lng: 1 }]) assert.ok(!veventLines({ ...base, geo }).some(l => l.startsWith('GEO')), JSON.stringify(geo));
});

test('the CSP lets the page call OpenStreetMap Nominatim and nothing else new', () => {
  const csp = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  const dir = n => csp.split(';').map(s => s.trim()).find(s => s.startsWith(n + ' '));
  assert.equal(dir('connect-src'), "connect-src 'self' https://nominatim.openstreetmap.org");
  assert.ok(!/nominatim/.test(csp.replace(dir('connect-src'), '')), 'only connect-src names it');
});

test('the lookup runs only from the button: nothing on input, change or load calls it', () => {
  const src = appModule('locations');
  assert.equal((src.match(/geoRun\(/g) || []).length, 2, 'declared once, called once (from geoCheck)');
  const check = src.slice(src.indexOf('async function geoCheck'), src.indexOf('function geoPick'));
  assert.match(check, /geoRun\(/);
  const input = src.slice(src.indexOf("document.addEventListener('input'"), src.indexOf("document.addEventListener('change'"));
  assert.ok(!/geoCheck|geoRun/.test(input), 'typing never triggers a lookup');
  assert.match(src, /data-loc="geo-check"/);
});

test('the form says what is sent, labels the button and the matches, and keeps 44 px targets', () => {
  const src = appModule('locations');
  assert.match(src, /Sends the address you typed to OpenStreetMap/);
  assert.match(src, /aria-describedby="\$\{b\}-note"/, 'the privacy note describes the button');
  assert.match(src, /role="group" aria-labelledby="\$\{b\}-res-h"/, 'the match list is a labelled group');
  assert.match(src, /geoRedraw\(ctx, g\.status === 'hits' \? 'res' : 'check'\)/, 'focus goes to the matches, or back to the button');
  assert.match(src, /geoRedraw\(ctx, 'addr'\)/, 'picking a match returns focus to the Address field');
  assert.match(src, /announce\(/);
  const css = readFileSync(new URL('../dink-score.html', import.meta.url), 'utf8');
  assert.match(css, /\.geo-hit \{[^}]*min-height: 44px/);
  assert.match(css, /\.loc-btn \{[^}]*min-height: 44px/);
  const privacy = readFileSync(new URL('../privacy.html', import.meta.url), 'utf8');
  assert.match(privacy, /<b>OpenStreetMap<\/b>[^<]*[\s\S]*Check address/);
  assert.match(privacy, /nominatim\.openstreetmap\.org/);
  assert.match(css, /id="rules-locations"[^>]*>[\s\S]*Check address[\s\S]*OpenStreetMap/);
});
