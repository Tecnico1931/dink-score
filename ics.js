// iCalendar (RFC 5545) text for Dink Score: escaping, line folding and the VCALENDAR / VEVENT writers, plus the Google Calendar and
// Outlook on the web "add this event" links. Pure functions, no imports, no network and no storage: the API uses this for the
// subscribable feed (api/_calendar.js) and the browser loads it on demand for the single-event buttons, so both write the same
// text. Lives at the top level, like sheet-import.js, because the browser loads it directly (see build.cjs, which copies it).
//
// An event is { uid, stamp, modified, sequence, start, end, allDay, summary, description, location, url, status, transp }:
//   start / end   milliseconds since the epoch (UTC). allDay: start and end are 'YYYY-MM-DD' strings and end is the day after the last day.
//   stamp         the time the event was last changed (never "now", so the same data always gives the same text)
//   status        'CONFIRMED' (default) | 'TENTATIVE' | 'CANCELLED'
// Times are written in UTC ("...Z"), so no VTIMEZONE block is needed and every calendar app places them correctly.

export const PRODID = '-//Dink Score//Calendar//EN';
export const REFRESH = 'PT1H'; // how often a subscribed calendar is asked to re-read the feed (the hint most clients honour)
const CRLF = '\r\n';
const enc = new TextEncoder();

// TEXT values: backslash, semicolon, comma and newlines are escaped; other control characters are dropped.
export function escapeText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// A content line is at most 75 octets (UTF-8) before its CRLF; a longer one continues on the next line, which starts with one space
// (that space counts toward the 75). A multi-byte character is never split.
export function foldLine(line) {
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', size = 0, limit = 75;
  for (const ch of line) { // iterates by code point, so a surrogate pair stays whole
    const n = enc.encode(ch).length;
    if (size + n > limit) { out.push(cur); cur = ' '; size = 1; limit = 75; }
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join(CRLF);
}

const p2 = n => String(n).padStart(2, '0');
export function utcStamp(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}Z`;
}
export const dateStamp = ymd => String(ymd).replace(/-/g, '');

// The day after 'YYYY-MM-DD' (an all-day event's DTEND is exclusive).
export function nextDay(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return `${n.getUTCFullYear()}-${p2(n.getUTCMonth() + 1)}-${p2(n.getUTCDate())}`;
}

// Stable, opaque ids. `salt` is a random per-club value the server keeps (clubs.cal_salt), so one event has the same UID in the club feed, a player's feed and the
// single-event download, and two clubs never share one. Web Crypto exists in browsers and in Node 20+.
export async function sha256Hex(text) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', enc.encode(String(text)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export const eventUid = async (salt, kind, id) => (await sha256Hex(`${salt}|${kind}|${id}`)).slice(0, 32) + '@dink-score';

const STATUSES = ['CONFIRMED', 'TENTATIVE', 'CANCELLED'];

// One VEVENT as folded lines (no trailing CRLF).
export function veventLines(e) {
  const status = STATUSES.includes(e.status) ? e.status : 'CONFIRMED';
  const lines = ['BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${utcStamp(e.stamp)}`];
  if (e.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${dateStamp(e.start)}`, `DTEND;VALUE=DATE:${dateStamp(e.end || nextDay(e.start))}`);
  } else {
    lines.push(`DTSTART:${utcStamp(e.start)}`, `DTEND:${utcStamp(e.end)}`);
  }
  lines.push(`SUMMARY:${escapeText(e.summary)}`);
  if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
  if (e.geo && Number.isFinite(e.geo.lat) && Number.isFinite(e.geo.lng)) lines.push(`GEO:${e.geo.lat.toFixed(6)};${e.geo.lng.toFixed(6)}`);
  if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.url) lines.push(`URL:${e.url}`);
  lines.push(`STATUS:${status}`, `TRANSP:${e.transp || (e.allDay ? 'TRANSPARENT' : 'OPAQUE')}`, `SEQUENCE:${Math.max(0, Math.trunc(e.sequence || 0))}`, `LAST-MODIFIED:${utcStamp(e.modified == null ? e.stamp : e.modified)}`, 'END:VEVENT');
  return lines.map(foldLine);
}

// A whole calendar. opts: { name, description?, events, refresh? (false for a single downloaded event) }
export function buildCalendar({ name, description, events, refresh = true }) {
  const head = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  if (name) head.push(`X-WR-CALNAME:${escapeText(name)}`);
  if (description) head.push(`X-WR-CALDESC:${escapeText(description)}`);
  if (refresh) head.push(`REFRESH-INTERVAL;VALUE=DURATION:${REFRESH}`, `X-PUBLISHED-TTL:${REFRESH}`);
  const lines = head.map(foldLine);
  for (const e of events) lines.push(...veventLines(e));
  lines.push('END:VCALENDAR');
  return lines.join(CRLF) + CRLF;
}

const qs = q => q.toString().replace(/\+/g, '%20'); // Outlook shows a literal "+" for a space, so spaces are always %20

// "Add to Google Calendar" (calendar.google.com ... action=TEMPLATE). Dates are UTC; an all-day event uses plain dates.
export function googleUrl(e) {
  const dates = e.allDay ? `${dateStamp(e.start)}/${dateStamp(e.end || nextDay(e.start))}` : `${utcStamp(e.start)}/${utcStamp(e.end)}`;
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.summary || '', dates });
  if (e.description) q.set('details', e.description);
  if (e.location) q.set('location', e.location);
  return 'https://calendar.google.com/calendar/render?' + qs(q);
}

// "Add to Outlook on the web" (outlook.live.com compose deep link). Work and school accounts use outlook.office.com with the same query.
export function outlookUrl(e, host = 'outlook.live.com') {
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: e.summary || '' });
  if (e.allDay) { q.set('startdt', e.start); q.set('enddt', e.end || nextDay(e.start)); q.set('allday', 'true'); } else { q.set('startdt', iso(e.start)); q.set('enddt', iso(e.end)); }
  if (e.description) q.set('body', e.description);
  if (e.location) q.set('location', e.location);
  return `https://${host}/calendar/0/deeplink/compose?` + qs(q);
}

// Wall clock -> instant, for a time zone name. League weeks are typed as a day and a time with no zone; the club's zone says which instant that is.
function offsetAt(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const s = Math.floor(ms / 1000) * 1000;
  const p = Object.fromEntries(f.formatToParts(new Date(s)).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - s;
}
// ("2026-05-03", "18:30", "America/New_York") -> the instant, in ms. Two passes, so a day with a clock change still lands right.
export function wallToUtc(date, time, zone) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const t = guess - offsetAt(guess, zone);
  return guess - offsetAt(t, zone);
}
// The local 'YYYY-MM-DD' of an instant in a zone.
export const localDay = (ms, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

// The webcal:// form of an https link, which opens the subscribe dialog of Apple Calendar, Outlook and most CalDAV clients.
export const webcalUrl = https => String(https).replace(/^https?:\/\//, 'webcal://');
