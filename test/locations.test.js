import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLocationInput, cleanLocationId, mapsUrl, locationLine, locationInfo, formatLocation, MAX_LOCATION_NAME, MAX_LOCATION_ADDRESS, MAX_LOCATION_NOTE } from '../api/_locations.js';
import { formatNight } from '../api/_gamenights.js';
import { section } from './helpers/app.js';
import { publicView } from '../api/_share.js';
import { createEvent } from '../api/_events.js';

const bad = (fn, re) => assert.throws(fn, e => e.status === 400 && (!re || re.test(e.message)));

test('a location is cleaned: whitespace collapsed, control characters dropped, numbers clamped to their range', () => {
  const l = cleanLocationInput({ name: '  Riverside\u0000   Courts ', address: '12 Park Rd,\n Springfield', courts: '4', note: 'Free parking', lat: '40.7128', lng: -74.006 });
  assert.deepEqual(l, { name: 'Riverside Courts', address: '12 Park Rd, Springfield', mapUrl: '', lat: 40.7128, lng: -74.006, courts: 4, note: 'Free parking', verified: false });
  assert.equal(cleanLocationInput({ name: 'A' }).courts, null);
});

test('a location needs a name and sane lengths, coordinates and court count', () => {
  bad(() => cleanLocationInput({}), /name/);
  bad(() => cleanLocationInput({ name: 'x'.repeat(MAX_LOCATION_NAME + 1) }), /too long/);
  bad(() => cleanLocationInput({ name: 'A', address: 'x'.repeat(MAX_LOCATION_ADDRESS + 1) }), /address/);
  bad(() => cleanLocationInput({ name: 'A', note: 'x'.repeat(MAX_LOCATION_NOTE + 1) }), /note/);
  bad(() => cleanLocationInput({ name: 'A', lat: 91, lng: 0 }), /Latitude/);
  bad(() => cleanLocationInput({ name: 'A', lat: 0, lng: 181 }), /Longitude/);
  bad(() => cleanLocationInput({ name: 'A', lat: 10 }), /both/);
  bad(() => cleanLocationInput({ name: 'A', courts: 0 }), /Courts/);
  bad(() => cleanLocationInput({ name: 'A', courts: 2.5 }), /Courts/);
  bad(() => cleanLocationInput({ name: 'A', courts: 51 }), /Courts/);
});

test('a map link is an https address and nothing else', () => {
  assert.equal(cleanLocationInput({ name: 'A', mapUrl: 'https://maps.example.com/p/1' }).mapUrl, 'https://maps.example.com/p/1');
  for (const u of ['http://maps.example.com/p', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@maps.example.com/p', 'https://x.example.com/a b']) bad(() => cleanLocationInput({ name: 'A', mapUrl: u }), /map link/);
});

test('location ids are the ones the server made', () => {
  assert.equal(cleanLocationId('loc-0123456789ab'), 'loc-0123456789ab');
  for (const v of ['', null, undefined, 'loc-xyz', 'loc-0123456789abc', "loc-0123456789a'", 5]) assert.equal(cleanLocationId(v), '');
});

test('Open in Maps link: the organizer link, else coordinates, else address, else name; keyless and ours to build', () => {
  assert.equal(mapsUrl({ name: 'A', mapUrl: 'https://maps.example.com/p/1', lat: 1, lng: 2 }), 'https://maps.example.com/p/1');
  assert.equal(mapsUrl({ name: 'A', address: 'x', lat: 40.7, lng: -74 }), 'https://www.google.com/maps/search/?api=1&query=40.7%2C-74');
  assert.equal(mapsUrl({ name: 'Riverside', address: '12 Park Rd & 5th' }), 'https://www.google.com/maps/search/?api=1&query=12%20Park%20Rd%20%26%205th');
  assert.equal(mapsUrl({ name: 'Riverside' }), 'https://www.google.com/maps/search/?api=1&query=Riverside');
  assert.equal(mapsUrl({ name: '' }), '');
  assert.equal(mapsUrl(null), '');
});

test('the helper for the calendar feed: display string, coordinates and link, from a row or a formatted place', () => {
  const row = { id: 'loc-0123456789ab', name: 'Riverside', address: '12 Park Rd', map_url: '', lat: '40.7', lng: '-74', courts: 4, note: '', is_default: true, archived_at: null };
  const info = locationInfo(row);
  assert.deepEqual(info, { display: 'Riverside, 12 Park Rd', lat: 40.7, lng: -74, url: 'https://www.google.com/maps/search/?api=1&query=40.7%2C-74' });
  assert.deepEqual(locationInfo(formatLocation(row)), info);
  assert.equal(locationInfo(null), null);
  assert.equal(locationLine({ name: 'Riverside', address: 'Riverside, 12 Park Rd' }), 'Riverside, 12 Park Rd');
  assert.equal(locationLine({ name: 'Riverside', address: '' }), 'Riverside');
  assert.equal(locationInfo({ id: 'x', name: 'N', address: '', mapUrl: '', lat: null, lng: null }).lat, null);
});

test('a game night shows its saved place, and older nights keep their free text', () => {
  const base = { id: 'gn-1', title: 'Tue', starts_at: 1, location: 'Court 1', note: '', cap: null, status: 'open', reminder_count: 0 };
  const places = new Map([['loc-0123456789ab', formatLocation({ id: 'loc-0123456789ab', name: 'Riverside', address: '12 Park Rd' })]]);
  const withPlace = formatNight({ ...base, location_id: 'loc-0123456789ab' }, [], places);
  assert.equal(formatNight({ ...base, location: '', location_id: 'loc-0123456789ab' }, [], places).location, 'Riverside, 12 Park Rd');
  assert.equal(withPlace.locationId, 'loc-0123456789ab');
  const old = formatNight(base, [], places);
  assert.equal(old.location, 'Court 1');
  const both = formatNight({ ...base, location_id: 'loc-0123456789ab' }, [], places);
  assert.equal(both.location, 'Riverside, 12 Park Rd \u00b7 Court 1', 'what was typed rides beside the saved place');
  assert.equal(both.locationText, 'Court 1');
  assert.equal(old.locationId, null);
  assert.equal(formatNight({ ...base, location_id: 'loc-ffffffffffff' }, [], places).location, 'Court 1', 'a place that is gone falls back to the text');
});

test('the app builds the same link and line as the server (the block in src/app/locations.js is pinned to api/_locations.js)', () => {
  const app = new Function(section('LOC-PURE') + '\nreturn { locMapsUrl, locLine };')();
  const rows = [{ name: 'A', mapUrl: 'https://maps.example.com/p/1', lat: 1, lng: 2 }, { name: 'A', address: 'x', lat: 40.7, lng: -74 }, { name: 'Riverside', address: '12 Park Rd & 5th' },
    { name: 'Riverside' }, { name: '' }, { name: 'Riverside', address: 'Riverside, 12 Park Rd' }, { name: 'Dome', address: '', lat: 0, lng: 0 }, null];
  for (const r of rows) {
    assert.equal(app.locMapsUrl(r), mapsUrl(r), JSON.stringify(r));
    assert.equal(app.locLine(r), locationLine(r), JSON.stringify(r));
  }
});

test('the public bracket page never carries a location', () => {
  const ev = createEvent({ name: 'Cup', format: 'roundrobin', rotation: 'auto', courts: 1, players: ['Ana', 'Ben', 'Cy', 'Di'], seed: 'r' });
  ev.locationId = 'loc-0123456789ab';
  const text = JSON.stringify(publicView(ev));
  assert.ok(!text.includes('loc-0123456789ab') && !/location/i.test(text));
});
