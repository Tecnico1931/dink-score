// iCalendar writing (ics.js): escaping, folding at 75 octets, the VEVENT shape and the add-to-calendar links, checked by a strict reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeText, foldLine, utcStamp, nextDay, buildCalendar, veventLines, googleUrl, outlookUrl, webcalUrl, eventUid } from '../ics.js';
import { parseIcs } from './helpers/icsparse.js';

const T0 = Date.UTC(2026, 4, 3, 18, 30, 0); // 2026-05-03 18:30 UTC
const ev = (o = {}) => ({ uid: 'a@dink-score', stamp: T0 - 1e6, start: T0, end: T0 + 7200e3, summary: 'Game night', sequence: 3, ...o });

test('escapeText escapes backslash, semicolon, comma and newlines, and drops control characters', () => {
  assert.equal(escapeText('a,b;c\\d'), 'a\\,b\\;c\\\\d');
  assert.equal(escapeText('one\r\ntwo\nthree\rfour'), 'one\\ntwo\\nthree\\nfour');
  assert.equal(escapeText('a\u0000b\u0007c\u007Fd'), 'abcd');
  assert.equal(escapeText(null), '');
});

test('foldLine: no physical line over 75 octets, continuations start with a space, multi-byte characters are never split, and unfolding gives the original back', () => {
  assert.equal(foldLine('X'.repeat(75)), 'X'.repeat(75));
  const long = 'SUMMARY:' + 'ab, ü€😀 '.repeat(40);
  const folded = foldLine(long);
  const parts = folded.split('\r\n');
  assert.ok(parts.length > 3);
  for (const p of parts) assert.ok(new TextEncoder().encode(p).length <= 75, p);
  assert.ok(parts.slice(1).every(p => p.startsWith(' ')));
  assert.equal(parts.map((p, i) => (i ? p.slice(1) : p)).join(''), long);
  assert.ok(!folded.includes('�'));
});

test('a calendar round-trips through a strict reader: escaped text, long lines, UTC times, status and sequence', () => {
  const summary = 'Open play, level 3.0+; bring balls \\ paddles';
  const description = 'Line one\nLine two, with comma; and semicolon\n' + 'long '.repeat(60);
  const text = buildCalendar({ name: 'Club, the best; ever', events: [ev({ summary, description, location: 'West Park, Courts 1-3', status: 'CANCELLED', url: 'https://example.test/' })] });
  const cal = parseIcs(text);
  assert.equal(cal.props.PRODID, '-//Dink Score//Calendar//EN');
  assert.equal(cal.props['X-WR-CALNAME'], 'Club, the best; ever');
  assert.equal(cal.props['REFRESH-INTERVAL'], 'PT1H');
  assert.equal(cal.props['X-PUBLISHED-TTL'], 'PT1H');
  const [e] = cal.events;
  assert.equal(e.summary, summary);
  assert.equal(e.description, description);
  assert.equal(e.location, 'West Park, Courts 1-3');
  assert.equal(e.status, 'CANCELLED');
  assert.equal(e.sequence, 3);
  assert.equal(e.start, '20260503T183000Z');
  assert.equal(e.end, '20260503T203000Z');
  assert.equal(e.lastModified, utcStamp(T0 - 1e6));
});

test('all-day events use DATE values with an exclusive end, across a month and a year end', () => {
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
  assert.equal(nextDay('2028-02-28'), '2028-02-29');
  const [e] = parseIcs(buildCalendar({ name: 'x', events: [ev({ allDay: true, start: '2026-05-03', end: null })] })).events;
  assert.deepEqual([e.allDay, e.start, e.end], [true, '2026-05-03', '2026-05-04']);
  assert.ok(veventLines(ev({ allDay: true, start: '2026-05-03' })).includes('TRANSP:TRANSPARENT'));
});

test('a single downloaded event has no refresh hints, and the reader rejects the faults it exists to catch', () => {
  const one = buildCalendar({ name: 'x', events: [ev()], refresh: false });
  assert.ok(!/REFRESH-INTERVAL|X-PUBLISHED-TTL/.test(one));
  assert.throws(() => parseIcs(one.replace(/\r\n/g, '\n')), /CRLF|bare LF/);
  assert.throws(() => parseIcs(one.replace('SUMMARY:Game night', 'SUMMARY:a, b')), /unescaped/);
  assert.throws(() => parseIcs(one.replace('DTEND:20260503T203000Z', 'DTEND:20260503T173000Z')), /DTEND/);
  assert.throws(() => parseIcs(one.replace('END:VEVENT\r\n', '')), /END does not match|not closed/);
  assert.throws(() => parseIcs(one.replace('SUMMARY:Game night', 'SUMMARY:' + 'x'.repeat(90))), /75 octets/);
  assert.throws(() => parseIcs(buildCalendar({ name: 'x', events: [ev(), ev()] })), /duplicate UID/);
});

test('Google and Outlook links carry the title, UTC times, place and notes, with spaces as %20', () => {
  const e = ev({ summary: 'Game night & pizza', location: 'West Park', description: 'Bring balls' });
  const g = new URL(googleUrl(e));
  assert.equal(g.origin + g.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(g.searchParams.get('action'), 'TEMPLATE');
  assert.equal(g.searchParams.get('text'), 'Game night & pizza');
  assert.equal(g.searchParams.get('dates'), '20260503T183000Z/20260503T203000Z');
  assert.equal(g.searchParams.get('location'), 'West Park');
  const o = outlookUrl(e);
  assert.ok(o.startsWith('https://outlook.live.com/calendar/0/deeplink/compose?'));
  assert.ok(!o.includes('+') && o.includes('subject=Game%20night%20%26%20pizza'));
  const u = new URL(o);
  assert.equal(u.searchParams.get('startdt'), '2026-05-03T18:30:00Z');
  assert.equal(u.searchParams.get('enddt'), '2026-05-03T20:30:00Z');
  assert.equal(u.searchParams.get('rru'), 'addevent');
  assert.ok(outlookUrl(e, 'outlook.office.com').startsWith('https://outlook.office.com/'));
  const d = new URL(googleUrl({ summary: 'x', allDay: true, start: '2026-05-03' }));
  assert.equal(d.searchParams.get('dates'), '20260503/20260504');
  assert.equal(webcalUrl('https://dinkscore.example/cal/abc.ics'), 'webcal://dinkscore.example/cal/abc.ics');
});

test('event ids are stable, opaque, per-club and the same wherever the event is written', async () => {
  const a = await eventUid('1111aaaa', 'night', 'n1');
  assert.equal(a, await eventUid('1111aaaa', 'night', 'n1'));
  assert.match(a, /^[0-9a-f]{32}@dink-score$/);
  assert.notEqual(a, await eventUid('2222bbbb', 'night', 'n1'));
  assert.notEqual(a, await eventUid('1111aaaa', 'night', 'n2'));
  assert.notEqual(a, await eventUid('1111aaaa', 'event', 'n1'));
});

test('LOCATION is escaped and GEO written only with coordinates; the Google and Outlook links carry the same place', () => {
  const place = 'Riverside, 1 Main St; Unit 2';
  const t = unfoldIcs(buildCalendar({ name: 'x', events: [ev({ location: place, geo: { lat: 40.5, lng: -74.25 } })], refresh: false }));
  assert.ok(t.includes('LOCATION:Riverside\\, 1 Main St\\; Unit 2'));
  assert.ok(t.includes('GEO:40.500000;-74.250000'));
  assert.ok(!unfoldIcs(buildCalendar({ name: 'x', events: [ev({ location: place })], refresh: false })).includes('GEO:'));
  assert.ok(!unfoldIcs(buildCalendar({ name: 'x', events: [ev()], refresh: false })).includes('LOCATION'));
  assert.equal(new URL(googleUrl(ev({ location: place }))).searchParams.get('location'), place);
  assert.equal(new URL(outlookUrl(ev({ location: place }))).searchParams.get('location'), place);
  assert.ok(!new URL(googleUrl(ev())).searchParams.has('location') && !new URL(outlookUrl(ev())).searchParams.has('location'));
});
const unfoldIcs = t => t.replace(/\r\n /g, '');
