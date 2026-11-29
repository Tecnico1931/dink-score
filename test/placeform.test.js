// Typing a place on the spot (src/app/locations.js): Name and Address as two fields, "Save to my club's locations" on by default,
// the saved place reaching the club's list, an unsaved one travelling as text, and an older free-text game night moving into Name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { module as mod } from './helpers/app.js';
import { cleanPlaceText, MAX_LOCATION_ADDRESS } from '../api/_locations.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLACES = [{ id: 'loc-0123456789ab', name: 'Riverside Courts', address: '12 Park Road, Springfield', mapUrl: '', lat: null, lng: null, courts: 4, note: '', isDefault: false, archived: false }];

function build({ places = [], calls = [], reply } = {}) {
  const g = {
    document: { addEventListener() {} }, esc, clubSheet: { view: 'night-form', draft: {} }, evScreen: null, lgScreen: null,
    clubData: { code: 'ABC123', locations: places }, club: { code: 'ABC123', name: 'Sunny Courts' }, store: { set() {} },
    gnCanOrg: () => true, adminCreds: () => ({}), renderClub() {}, renderEvents() {}, renderLeagues() {},
    api: async (path, o) => { const b = JSON.parse(o.body); calls.push(b); return reply ? reply(b) : { ok: true, id: 'loc-aaaaaaaaaaaa', locations: [...places, { id: 'loc-aaaaaaaaaaaa', name: b.location.name, address: b.location.address, archived: false }] }; }
  };
  const keys = Object.keys(g);
  return new Function(...keys, `${mod('locations')}\nreturn { locPickHTML, locEnsure, locPick, locDraftFor, locList };`)(...keys.map(k => g[k]));
}

test('a club with no places gets Name and Address fields at once, and Save is ticked', () => {
  const m = build();
  const html = m.locPickHTML('event-new', '', 'Location', null, {});
  assert.match(html, /<label class="lab" for="loc-new-event-new-name">Place name<\/label>/);
  assert.match(html, /<label class="lab" for="loc-new-event-new-address">Address \(street, city\)<\/label>/);
  assert.match(html, /data-loc-new="placeName"/);
  assert.match(html, /data-loc-new="placeAddress"/);
  assert.match(html, /data-loc-new="placeSave"[^>]* checked>/);
  assert.match(html, /Save to my club’s locations/);
  assert.ok(!html.includes('<select'), 'nothing to pick from yet');
});

test('with saved places the picker lists name and address, and offers a new place only on a create form', () => {
  const m = build({ places: PLACES });
  const create = m.locPickHTML('league-new', '', 'Location', null, {});
  assert.match(create, /<option value="loc-0123456789ab">Riverside Courts — 12 Park Road, Springfield<\/option>/);
  assert.match(create, /<option value="__new">\+ New place/);
  assert.ok(!create.includes('data-loc-new'), 'the fields stay hidden until New place is chosen');
  const chosen = m.locPickHTML('league-new', '', 'Location', null, { placeNew: true, placeName: 'Dome', placeAddress: '1 Main St', placeSave: false });
  assert.match(chosen, /<option value="__new" selected>/);
  assert.match(chosen, /value="Dome"/);
  assert.match(chosen, /value="1 Main St"/);
  assert.ok(!/data-loc-new="placeSave"[^>]* checked/.test(chosen), 'the choice not to save is kept');
  const change = m.locPickHTML('event-set', 'loc-0123456789ab', 'Location');
  assert.ok(!change.includes('__new') && !change.includes('data-loc-new'), 'changing an existing item does not offer a new place');
});

test('a typed place is saved to the club list and becomes the location id, once', async () => {
  const calls = [], m = build({ calls }), f = { placeName: ' Riverside Courts ', placeAddress: '12 Park Road, Springfield', placeSave: true };
  const r = await m.locEnsure(f);
  assert.deepEqual(r, { locationId: 'loc-aaaaaaaaaaaa' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'location-add');
  assert.deepEqual(calls[0].location, { name: 'Riverside Courts', address: '12 Park Road, Springfield' });
  assert.equal(f.locationId, 'loc-aaaaaaaaaaaa');
  assert.deepEqual(await m.locEnsure(f), {}, 'a retry after a later failure does not add it again');
  assert.equal(calls.length, 1);
});

test('unticked, a typed place travels as text and nothing is saved; an address needs a name', async () => {
  const calls = [], m = build({ calls });
  assert.deepEqual(await m.locEnsure({ placeNew: true, placeName: 'Dome', placeAddress: '1 Main St', placeSave: false }), { place: 'Dome, 1 Main St' });
  assert.deepEqual(await m.locEnsure({ placeNew: true, placeName: 'Dome', placeAddress: '', placeSave: false }), { place: 'Dome' });
  assert.deepEqual(await m.locEnsure({ placeName: '', placeAddress: '' }), {});
  await assert.rejects(() => m.locEnsure({ placeName: '', placeAddress: '1 Main St', placeSave: true }), /name/);
  assert.equal(calls.length, 0);
});

test('a place picked from the list is not re-saved, and a failed save is reported', async () => {
  const calls = [], m = build({ places: PLACES, calls });
  assert.deepEqual(await m.locEnsure({ placeNew: false, locationId: 'loc-0123456789ab', placeName: 'old text' }), {});
  const bad = build({ reply: () => { throw new Error('A club can keep up to 20 locations.'); } });
  await assert.rejects(() => bad.locEnsure({ placeName: 'X', placeAddress: '', placeSave: true }), /20 locations/);
});

test('choosing New place and then a saved one switches the draft and redraws', async () => {
  const seen = [], g = build({ places: PLACES });
  const m = new Function('esc', 'document', 'clubSheet', 'evScreen', 'lgScreen', 'clubData', 'renderClub', 'renderEvents', 'renderLeagues', `${mod('locations')}\nreturn { locPick };`)(esc, { addEventListener() {} },
    { draft: { locationId: 'loc-0123456789ab' } }, { form: { locationId: null } }, null, { locations: PLACES }, () => seen.push('club'), () => seen.push('events'), () => seen.push('leagues'));
  await m.locPick('event-new', '__new');
  await m.locPick('event-new', 'loc-0123456789ab');
  assert.deepEqual(seen, ['events', 'events']);
  assert.ok(g.locList().length === 1);
});

test('the server keeps a typed place as one tidy line', () => {
  assert.equal(cleanPlaceText('  Dome,\n  1 Main St '), 'Dome, 1 Main St');
  assert.equal(cleanPlaceText(undefined), '');
  assert.throws(() => cleanPlaceText('x'.repeat(MAX_LOCATION_ADDRESS + 1)), e => e.status === 400);
});

test('an older game night with only free text moves into Name when edited; a new night starts empty with Save ticked', () => {
  const g = { document: { addEventListener() {} }, esc, clubSheet: null, clubData: { locations: [] }, club: { code: 'ABC123' }, store: { set() {} }, API_OK: true, DAY: 864e5, isCreator: () => true, hasOrganizer: () => true };
  const keys = Object.keys(g);
  const m = new Function(...keys, `${mod('locations')}\n${mod('game-nights')}\nreturn { gnDefaultDraft };`)(...keys.map(k => g[k]));
  const old = m.gnDefaultDraft({ id: 'n1', title: 'Tue', startsAt: Date.now() + 864e5, location: 'West Park', locationId: null });
  assert.equal(old.placeNew, true);
  assert.equal(old.placeName, 'West Park');
  assert.equal(old.location, '');
  assert.equal(old.placeSave, true);
  const saved = m.gnDefaultDraft({ id: 'n2', title: 'Tue', startsAt: Date.now() + 864e5, location: 'Riverside Courts, 12 Park Road', locationText: 'Courts 1-3', locationId: 'loc-0123456789ab' });
  assert.ok(!saved.placeNew);
  assert.equal(saved.location, 'Courts 1-3');
  const fresh = m.gnDefaultDraft(null);
  assert.ok(!fresh.placeNew && fresh.placeSave === true && fresh.location === '');
});
