// The Calendar screen and the Add to calendar menu (src/app/calendar-sync.js): what each state shows, that the event a button
// makes is the same one the feed holds (same id, same times), and that the file it downloads is valid iCalendar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ICS from '../ics.js';
import { calendarEvents } from '../api/_calendar.js';
import { parseIcs } from './helpers/icsparse.js';
import { page } from './helpers/app.js';

const src = readFileSync(new URL('../src/app/calendar-sync.js', import.meta.url), 'utf8');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SALT = '0123456789abcdef', ORIGIN = 'https://dinkscore.example';

const PLACES = [{ id: 'loc-aaaaaaaaaaaa', name: 'Riverside', address: '1 Main St', lat: 40.5, lng: -74.25 }, { id: 'loc-bbbbbbbbbbbb', name: 'Old Gym', address: '', lat: null, lng: null, archived: true }];
const build = (over = {}) => {
  const mem = {};
  const g = Object.assign({
    club: { code: 'K7P2QX', name: 'Preview Club' }, API_OK: true, esc, skel: n => `<i class="skel">${n}</i>`, $: () => null, announce() {}, showToast() {}, render() {}, renderClub() {}, copyText() {},
    myName: () => 'Ana', myToken: () => 'tok', adminCreds: () => ({}), EV_FORMAT_NAME: { roundrobin: 'Round robin' },
    store: { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } },
    api: async () => ({ timeZone: 'America/New_York', timeZoneSet: true, salt: SALT, canOrganize: false, club: { active: false }, player: { active: false } }),
    locById: id => PLACES.find(l => l.id === id) || null, locLine: l => (l.address ? l.name + ', ' + l.address : l.name),
    location: { origin: ORIGIN }, clubSheet: null, __ics: ICS
  }, over);
  const keys = Object.keys(g);
  return new Function(...keys, `${src}\ncalMod = __ics; return { calOpen, calEntryHTML, calHTML, calAddHTML, calResolve, calItems, calNightItem, calFixtureItem, calEventItem, calLinkSet, calLinkGet };`)(...keys.map(k => g[k]));
};

const info = (o = {}) => ({ timeZone: 'America/New_York', salt: SALT, canOrganize: false, club: { active: false }, player: { active: false }, ...o });

test('Add to calendar: one menu with Google, Outlook and a file; the title is escaped; nothing without a club', () => {
  const m = build();
  const html = m.calAddHTML(m.calNightItem({ id: 'n1', title: 'Tom & Jerry <b>night</b>', startsAt: Date.UTC(2026, 4, 3, 18, 30), status: 'open' }));
  assert.match(html, /<details class="cal-add"><summary class="cal-sum"><span aria-hidden="true">📅<\/span> Add to calendar/);
  for (const a of ['google', 'outlook', 'ics']) assert.match(html, new RegExp(`data-cal="${a}" data-key="night:n1"`));
  assert.ok(!html.includes('<b>night</b>') && html.includes('Tom &amp; Jerry &lt;b&gt;night&lt;/b&gt;'));
  assert.ok(m.calItems.has('night:n1'));
  assert.equal(m.calAddHTML(null), '');
  assert.equal(m.calNightItem({ id: 'n2', title: 'x', startsAt: 1, status: 'cancelled' }), null, 'a cancelled night has no menu');
  assert.equal(build({ club: null }).calAddHTML({ kind: 'night', id: 'n1', summary: 'x', startMs: 1 }), '');
  assert.equal(m.calFixtureItem({ id: 'L', name: 'League' }, { id: 'm', teams: [['A'], ['B']], when: { date: null } }), null, 'a match with no day has no menu');
});

test('the Calendar button: icon and label, a one-line hint until the Calendar screen was opened once, nothing without a club', async () => {
  const mem = {}, store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  const m = build({ store });
  const html = m.calEntryHTML();
  assert.match(html, /<button type="button" class="btn btn-soft cal-entry" data-cal="open"><span aria-hidden="true">📅<\/span> Calendar<\/button>/);
  assert.match(html, /<p class="note cal-hint">Put game nights, events and your matches in Google, Outlook or Apple Calendar\.<\/p>/);
  await m.calOpen();
  assert.equal(mem['pb.calHint'], true, 'opening the Calendar screen is what dismisses the hint');
  assert.ok(!m.calEntryHTML().includes('cal-hint') && m.calEntryHTML().includes('data-cal="open"'), 'the button stays, the hint goes');
  assert.equal(build({ club: null }).calEntryHTML(), '');
  assert.equal(build({ API_OK: false }).calEntryHTML(), '');
});

test('the Add to calendar menu also leads to the whole-club Calendar screen', () => {
  const html = build().calAddHTML({ kind: 'night', id: 'n1', summary: 'Tue', startMs: 1 });
  assert.match(html, /data-cal="open">Keep every game night and match in my calendar<\/button>/);
});

test('the event a button makes is the feed\'s event: same id, same times, valid file, working links', async () => {
  const m = build();
  const night = { id: 'n7', title: 'Tuesday play, outdoors', startsAt: Date.UTC(2026, 4, 5, 22, 0), location: 'West Park; Court 1', note: 'Bring balls', cap: 8, status: 'open' };
  const { ev } = await m.calResolve(m.calNightItem(night));
  const server = (await calendarEvents({ salt: SALT, zone: 'America/New_York', origin: ORIGIN, scope: { player: null }, now: Date.UTC(2026, 4, 1),
    data: { nights: [{ id: 'n7', title: night.title, starts_at: night.startsAt, location: night.location, note: night.note, cap: 8, status: 'open', updated_at: '2026-05-01T00:00:00Z' }] } }))[0];
  assert.equal(ev.uid, server.uid, 'one event, one id, wherever it is written');
  assert.equal(ev.start, server.start);
  assert.equal(ev.end, server.end);
  assert.equal(ev.description, server.description);
  const file = parseIcs(ICS.buildCalendar({ name: night.title, events: [ev], refresh: false }));
  assert.equal(file.events.length, 1);
  assert.equal(file.events[0].summary, night.title);
  assert.equal(file.events[0].location, night.location);
  const g = new URL(ICS.googleUrl(ev)), o = new URL(ICS.outlookUrl(ev));
  assert.equal(g.searchParams.get('text'), night.title);
  assert.equal(g.searchParams.get('dates'), '20260505T220000Z/20260506T000000Z');
  assert.equal(o.searchParams.get('startdt'), '2026-05-05T22:00:00Z');
});

test('a league match is a wall clock until the club\'s zone says when; an event with no time is an all-day entry on its day', async () => {
  const m = build();
  const fx = m.calFixtureItem({ id: 'L1', name: 'Thursday league' }, { id: 'w1d0m1', teams: [['Ana'], ['Ben', 'Cy']], when: { date: '2026-05-07', time: '18:30', court: 2 } });
  const { ev } = await m.calResolve(fx);
  assert.equal(ev.start, Date.UTC(2026, 4, 7, 22, 30)); // New York, daylight time
  assert.equal(ev.end - ev.start, 90 * 60e3);
  assert.equal(ev.summary, 'Thursday league: Ana vs Ben & Cy');
  assert.equal(ev.location, 'Court 2');
  const day = await m.calResolve(m.calFixtureItem({ id: 'L1', name: 'Thursday league' }, { id: 'w2d0m1', teams: [['Ana'], ['Ben']], when: { date: '2026-05-14', time: null } }));
  assert.deepEqual([day.ev.allDay, day.ev.start], [true, '2026-05-14']);
  const e = await m.calResolve(m.calEventItem({ id: 'E1', name: 'Spring open', format: 'roundrobin', players: ['a', 'b', 'c', 'd'], createdAt: Date.UTC(2026, 3, 30, 12) }));
  assert.deepEqual([e.ev.allDay, e.ev.start], [true, '2026-04-30']);
  assert.equal(e.ev.description.split('\n')[0], 'Round robin, 4 players');
  const off = build({ api: async () => { throw new Error('offline'); } });
  assert.ok((await off.calResolve(fx)).ev.uid.endsWith('@dink-score'), 'offline still makes a file');
});

test('Add to calendar carries the place and its coordinates into the event, the Google and Outlook links and the file', async () => {
  const m = build();
  const L = { id: 'L1', name: 'Thursday league', locationId: 'loc-bbbbbbbbbbbb', weeks: [] };
  const mt = { id: 'w1d0m1', teams: [['Ana'], ['Ben']], when: { date: '2026-05-07', time: '18:30', court: 2 } };
  L.weeks = [{ n: 1, locationId: 'loc-aaaaaaaaaaaa', matches: [mt] }];
  const { m: mod, ev } = await m.calResolve(m.calFixtureItem(L, mt));
  assert.equal(ev.location, 'Riverside, 1 Main St · Court 2');
  assert.deepEqual(ev.geo, { lat: 40.5, lng: -74.25 });
  assert.equal(new URL(mod.googleUrl(ev)).searchParams.get('location'), ev.location);
  assert.equal(new URL(mod.outlookUrl(ev)).searchParams.get('location'), ev.location);
  const file = mod.buildCalendar({ name: 'x', events: [ev], refresh: false });
  assert.ok(file.replace(/\r\n /g, '').includes('GEO:40.500000;-74.250000'));
  assert.ok(parseIcs(file).events[0].location.endsWith('Court 2'));
  const plain = await m.calResolve(m.calEventItem({ id: 'E1', name: 'Spring open', players: [], createdAt: 1 }));
  assert.equal(plain.ev.location, ''); assert.equal(plain.ev.geo, null);
  const typed = await m.calResolve(m.calEventItem({ id: 'E2', name: 'Typed', players: [], place: 'Back Yard, 3 Oak Ln', createdAt: 1 }));
  assert.equal(typed.ev.location, 'Back Yard, 3 Oak Ln');
  const arch = await m.calResolve(m.calEventItem({ id: 'E3', name: 'Archived', players: [], locationId: 'loc-bbbbbbbbbbbb', createdAt: 1 }));
  assert.equal(arch.ev.location, 'Old Gym', 'an archived place still shows');
  const night = await m.calResolve(m.calNightItem({ id: 'n1', title: 'Open play', startsAt: 1e12, status: 'open', location: 'Riverside, 1 Main St', locationId: 'loc-aaaaaaaaaaaa' }));
  assert.deepEqual(night.ev.geo, { lat: 40.5, lng: -74.25 });
});

test('the Calendar screen: each state offers the right buttons, and a link is only ever shown on the phone that made it', () => {
  const m = build();
  const c = (i, extra = {}) => ({ view: 'calendar', info: i, error: '', msg: '', busy: false, armed: null, ...extra });
  let h = m.calHTML(c(null));
  assert.ok(h.includes('skel'), 'a loading skeleton while the answer is on its way');
  assert.match(h, /two-way CalDAV sync is not supported/);
  for (const t of ['Google Calendar', 'Outlook', 'Apple Calendar', 'Other calendar apps (CalDAV)']) assert.ok(h.includes(`<summary>${t}</summary>`), t);
  assert.match(h, /From URL/); assert.match(h, /Subscribe from web/); assert.match(h, /New Calendar Subscription/);
  h = m.calHTML(c(info({ canOrganize: true })));
  assert.match(h, /data-cal="make" data-scope="club"/);
  assert.match(h, /data-cal="make" data-scope="player"/);
  assert.match(h, /id="cal-zone"[^>]*value="America\/New_York"/);
  h = m.calHTML(c(info({ club: { active: true } })));
  assert.match(h, /Ask one for the link/);
  assert.ok(!/data-cal="zone"/.test(h), 'only organizers see the zone');
  assert.ok(!/data-cal="(make|reset)" data-scope="club"/.test(h), 'a member cannot make or reset the club link');
  m.calLinkSet('player', '/cal/abc.ics');
  assert.equal(m.calLinkGet('player'), ORIGIN + '/cal/abc.ics');
  h = m.calHTML(c(info({ player: { active: true } })));
  assert.match(h, /value="https:\/\/dinkscore\.example\/cal\/abc\.ics"/);
  assert.match(h, /href="webcal:\/\/dinkscore\.example\/cal\/abc\.ics"/);
  for (const a of ['copy', 'reset-ask', 'off']) assert.match(h, new RegExp(`data-cal="${a}" data-scope="player"`));
  h = m.calHTML(c(info({ player: { active: true } }), { armed: 'player' }));
  assert.match(h, /role="alert"[^>]*>Make a new link\? The old one stops working at once/);
  assert.match(h, /data-cal="reset" data-scope="player"/); assert.match(h, /data-cal="reset-no"/);
  m.calLinkSet('player', null);
  h = m.calHTML(c(info({ player: { active: true } })));
  assert.ok(!/value="https/.test(h));
  assert.match(h, /cannot be shown again/);
  h = m.calHTML(c(info({ keyed: true, player: { active: true, canShow: false } })));
  assert.match(h, /made the older way/);
  assert.match(h, /data-cal="reset" data-scope="player"/);
  // a keyed feed: the link is shown (and copyable) every time the screen opens, with nothing said about seeing it once
  h = m.calHTML(c(info({ keyed: true, player: { active: true, canShow: true } }), { links: { player: ORIGIN + '/cal/K'.padEnd(38, 'x') + '.ics' } }));
  assert.match(h, /value="https:\/\/dinkscore\.example\/cal\/Kxxx/);
  for (const a of ['copy', 'reset-ask', 'off']) assert.match(h, new RegExp(`data-cal="${a}" data-scope="player"`));
  assert.ok(!/not on this phone|only once|can't see it again|cannot be shown/i.test(h));
  h = m.calHTML(c(info({ keyed: true, player: { active: true, canShow: true } })));
  assert.match(h, /Getting the link/);
  h = m.calHTML(c(info({ keyed: true, player: { active: true, canShow: true } }), { error: 'Offline' }));
  assert.match(h, /data-cal="show" data-scope="player"/);
  h = m.calHTML(c(info({ keyed: true, canOrganize: true, club: { active: true, canShow: true } }), { links: { club: ORIGIN + '/cal/Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.ics' } }));
  assert.match(h, /id="cal-club"/);
  assert.match(h, /data-cal="reset-ask" data-scope="club"/);
  h = build({ myName: () => null }).calHTML(c(info({ player: null })));
  assert.match(h, /Choose my name/);
  h = m.calHTML(c(null, { error: 'Nope' }));
  assert.match(h, /role="alert">Nope/);
});

test('the Calendar screen is reachable from the You sheet and the club sheet, and the buttons are wired', () => {
  const p = page();
  assert.match(p, /youRow\('data-cal="open"'/);
  assert.match(p, /clubRow\('data-cal="open"'/);
  assert.match(p, /c\.view === 'calendar' && club\) \{\s*body = calHTML\(c\)/);
  assert.match(p, /if \(ds\.cal\) \{ calAct\(ds\.cal, ds\); return; \}/);
  assert.match(p, /calAddHTML\(calNightItem\(n\)\)/);
  assert.match(p, /calAddHTML\(calFixtureItem\(L, m\)\)/);
  assert.match(p, /calAddHTML\(calEventItem\(ev\)\)/);
  assert.match(p, /calBrowserZone\(\), id: s\.league\.id/, 'the organizer\'s phone tells the server the zone league times are typed in');
});
