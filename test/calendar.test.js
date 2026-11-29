// What goes into a calendar feed (api/_calendar.js), with fixed clocks: game nights, events, league fixtures and playoffs; the club
// feed against a player's feed; cancelled and removed items; time zones; and that nothing private reaches the text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarEvents, feedText, wallToUtc, sequenceOf, NIGHT_MS, FIXTURE_MS } from '../api/_calendar.js';
import { createLeague } from '../api/_league.js';
import { setWeekPlan, rescheduleMatch } from '../api/_leagueweeks.js';
import { createEvent } from '../api/_events.js';
import { nameKey } from '../api/_names.js';
import { parseIcs } from './helpers/icsparse.js';

const NOW = Date.UTC(2026, 4, 1, 12, 0, 0); // 2026-05-01 12:00 UTC
const SALT = 'cafe0123beef4567', ORIGIN = 'https://dinkscore.example';
const P = ['Ana', 'Ben', 'Cy', 'Di'];

const night = (id, o = {}) => ({ id, title: 'Tuesday open play', starts_at: NOW + 864e5, location: 'West Park, Courts 1-3', note: 'Bring balls; wear shoes', cap: 12, status: 'open', updated_at: new Date(NOW - 3600e3).toISOString(), ...o });
const league = (extra = {}) => {
  const L = createLeague({ name: 'Thursday league', mode: 'singles', players: P }, Object.fromEntries(P.map((p, i) => [p, 3 - i * 0.1])), NOW - 864e5, () => 0.5);
  L.id = 'L1';
  setWeekPlan(L, 1, { date: '2026-05-07', time: '18:30', courts: 2 }, NOW - 5000); // a Thursday evening in New York: 22:30 UTC
  setWeekPlan(L, 2, { date: '2026-05-14' }, NOW - 4000); // a day with no time: all day
  return Object.assign(L, extra);
};
const event = () => { const e = createEvent({ name: 'Spring open', format: 'roundrobin', players: P, courts: 2 }, NOW - 864e5); e.id = 'E1'; return e; };
const feed = (data, o = {}) => feedText({ name: 'Club', salt: SALT, zone: 'America/New_York', origin: ORIGIN, scope: { player: null }, now: NOW, data, ...o });
const parsed = async (data, o) => parseIcs(await feed(data, o));
const DATA = () => ({ nights: [night('n1')], rsvps: {}, events: [{ data: event(), deleted_at: null }], leagues: [{ data: league(), deleted_at: null }] });

test('wallToUtc turns a club wall clock into the right instant, including either side of a clock change', () => {
  assert.equal(wallToUtc('2026-05-07', '18:30', 'America/New_York'), Date.UTC(2026, 4, 7, 22, 30)); // EDT, UTC-4
  assert.equal(wallToUtc('2026-01-15', '18:30', 'America/New_York'), Date.UTC(2026, 0, 15, 23, 30)); // EST, UTC-5
  assert.equal(wallToUtc('2026-03-08', '03:30', 'America/New_York'), Date.UTC(2026, 2, 8, 7, 30)); // just after the spring-forward gap
  assert.equal(wallToUtc('2026-11-01', '12:00', 'America/New_York'), Date.UTC(2026, 10, 1, 17, 0));
  assert.equal(wallToUtc('2026-05-07', '18:30', 'Europe/London'), Date.UTC(2026, 4, 7, 17, 30));
  assert.equal(wallToUtc('2026-05-07', '18:30', 'Asia/Kolkata'), Date.UTC(2026, 4, 7, 13, 0));
  assert.equal(wallToUtc('2026-05-07', '18:30', 'UTC'), Date.UTC(2026, 4, 7, 18, 30));
});

test('the club feed is a valid calendar with game nights, an event, league fixtures with courts, and the playoffs marker', async () => {
  const d = DATA();
  const L = d.leagues[0].data;
  L.playoffs = { top: 2, field: [{ members: ['Ana'], division: 0, rank: 1 }, { members: ['Ben'], division: 0, rank: 2 }], champion: null, startedAt: NOW - 1000, updatedAt: NOW - 1000 };
  const cal = await parsed(d);
  assert.equal(cal.props['X-WR-CALNAME'], 'Club');
  const by = s => cal.events.filter(e => e.summary.includes(s));
  const [n] = by('Tuesday open play');
  assert.equal(n.startMs, NOW + 864e5);
  assert.equal(n.endMs - n.startMs, NIGHT_MS);
  assert.equal(n.location, 'West Park, Courts 1-3');
  assert.ok(n.description.includes('Bring balls; wear shoes') && n.description.includes('Player limit: 12') && n.description.includes(ORIGIN + '/'));
  assert.equal(n.url, ORIGIN + '/');
  assert.equal(n.status, 'CONFIRMED');
  assert.equal(n.lastModified, '20260501T110000Z');
  assert.equal(n.sequence, sequenceOf(NOW - 3600e3));
  const [ev] = by('Spring open');
  assert.deepEqual([ev.allDay, ev.start], [true, '2026-04-30']); // created 2026-04-30 12:00 UTC = 08:00 in New York
  assert.ok(ev.description.startsWith('Round robin'));
  const week1 = cal.events.filter(e => e.summary.startsWith('Thursday league:') && !e.allDay);
  assert.equal(week1.length, 2);
  for (const f of week1) { assert.equal(f.startMs, Date.UTC(2026, 4, 7, 22, 30)); assert.equal(f.endMs - f.startMs, FIXTURE_MS); assert.match(f.location, /^Court [12]$/); assert.match(f.summary, /^Thursday league: \w+ vs \w+$/); }
  assert.equal(cal.events.filter(e => e.allDay && e.start === '2026-05-14').length, 2); // week 2 has a day and no time
  const [po] = by('playoffs');
  assert.deepEqual([po.allDay, po.start], [true, '2026-05-01']);
  assert.equal(new Set(cal.events.map(e => e.uid)).size, cal.events.length);
});

test('the same data always gives the same text, and a changed item gets a higher SEQUENCE', async () => {
  const a = await feed(DATA()), b = await feed(DATA());
  assert.equal(a, b);
  const d = DATA(); d.nights[0].title = 'Tuesday open play (moved)'; d.nights[0].updated_at = new Date(NOW).toISOString();
  const [before] = parseIcs(a).events.filter(e => e.uid.length && e.summary === 'Tuesday open play'), [after] = (await parsed(d)).events.filter(e => e.summary.includes('moved'));
  assert.equal(before.uid, after.uid);
  assert.ok(after.sequence > before.sequence);
});

test('cancelled nights and removed events and leagues stay as STATUS:CANCELLED for a while, then drop out', async () => {
  const d = DATA();
  d.nights.push(night('n2', { status: 'cancelled', title: 'Rained off' }), night('n3', { title: 'Long ago', starts_at: NOW - 40 * 864e5 }));
  d.events[0].deleted_at = new Date(NOW - 864e5).toISOString();
  d.leagues[0].deleted_at = new Date(NOW - 864e5).toISOString();
  const cal = await parsed(d);
  assert.equal(cal.events.find(e => e.summary === 'Rained off').status, 'CANCELLED');
  assert.ok(!cal.events.some(e => e.summary === 'Long ago'));
  assert.equal(cal.events.find(e => e.summary === 'Spring open').status, 'CANCELLED');
  assert.ok(cal.events.filter(e => e.summary.startsWith('Thursday league')).every(e => e.status === 'CANCELLED'));
  d.events[0].deleted_at = new Date(NOW - 40 * 864e5).toISOString();
  assert.ok(!(await parsed(d)).events.some(e => e.summary === 'Spring open'));
});

test('a player\'s feed has their own fixtures, the events they are in and the nights they said In or Maybe to: nobody else\'s', async () => {
  const d = DATA();
  d.nights.push(night('n2', { title: 'Friday lights' }), night('n3', { title: 'Saturday social' }), night('n4', { title: 'Sunday out' }));
  d.rsvps = { n1: 'in', n2: 'maybe', n4: 'out' };
  const cal = await parsed(d, { scope: { player: nameKey('ana') } });
  const titles = cal.events.map(e => e.summary);
  assert.ok(titles.includes('Tuesday open play') && titles.includes('Friday lights'));
  assert.ok(!titles.includes('Saturday social') && !titles.includes('Sunday out'), 'no answer and Out are left out');
  assert.equal(cal.events.find(e => e.summary === 'Friday lights').status, 'TENTATIVE');
  const fixtures = cal.events.filter(e => e.summary.startsWith('Thursday league'));
  assert.equal(fixtures.length, 2, 'one match in each of the two scheduled weeks');
  for (const f of fixtures) assert.match(f.summary, /^Thursday league: vs (Ben|Cy|Di)$/, 'only the opponent is named');
  assert.ok(titles.includes('Spring open'));
  const stranger = await parsed({ ...d, rsvps: {} }, { scope: { player: nameKey('Nobody') } }); // the database only hands a player their own answers
  assert.equal(stranger.events.length, 0);
});

test('league fixtures follow a moved match and its court; ladders and unscheduled weeks have none', async () => {
  const L = league();
  const m = L.weeks[2].matches[0]; // week 3 has no day: nothing to show
  assert.equal((await parsed({ leagues: [{ data: L }] })).events.filter(e => e.description.startsWith('Week 3')).length, 0);
  const w1 = L.weeks[0].matches[0];
  rescheduleMatch(L, w1.id, { date: '2026-05-09', time: '09:00', court: 4 }, NOW - 100);
  const cal = await parsed({ leagues: [{ data: L }] });
  const moved = cal.events.find(e => e.location === 'Court 4');
  assert.equal(moved.startMs, Date.UTC(2026, 4, 9, 13, 0));
  assert.ok(moved.description.includes('moved'));
  assert.equal((await parsed({ leagues: [{ data: { ...L, kind: 'ladder' } }] })).events.length, 0);
  assert.ok(m);
});

test('the club code, PIN, tokens and other members never reach the feed text', async () => {
  const d = DATA();
  d.nights[0].note = 'Ask Ana, Ben or Cy';
  const text = await feed(d, { name: 'Club' });
  for (const secret of ['ABC123', 'pin_hash', 'owner', 'token', 'claim', 'dupr', 'rsvps']) assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), secret);
  assert.ok(text.includes(SALT) === false, 'the salt itself is not written, only hashed ids');
});

test('a feed never holds more than 600 events', async () => {
  const nights = Array.from({ length: 700 }, (_, i) => night('x' + i, { starts_at: NOW + (i + 1) * 3600e3 }));
  assert.equal((await parsed({ nights })).events.length, 600);
});
