// A small strict iCalendar (RFC 5545) reader for tests: it unfolds and parses the text the way a calendar app would and throws on
// anything an app could choke on (bare LF line ends, lines over 75 octets, an unterminated component, an unescaped comma or
// semicolon in a TEXT value, a VEVENT missing UID / DTSTAMP / DTSTART, an end before its start, a duplicate UID).
// parseIcs(text) -> { props: {name: value}, events: [{ uid, summary, start, end, allDay, status, sequence, ... }] } with TEXT values unescaped.
const TEXT = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'X-WR-CALNAME', 'X-WR-CALDESC']);
const bad = (msg, line) => { throw new Error('ICS: ' + msg + (line ? ' -> ' + line.slice(0, 80) : '')); };

export function unescapeText(v) {
  let out = '';
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\') {
      const n = v[++i];
      if (n === 'n' || n === 'N') out += '\n'; else if (n === '\\' || n === ';' || n === ',') out += n; else bad('a backslash must be followed by \\ ; , or n', v);
    } else if (c === ',' || c === ';') bad('unescaped ' + c + ' in a TEXT value', v);
    else out += c;
  }
  return out;
}

const parseTime = (v, params) => {
  if (params.VALUE === 'DATE') { if (!/^\d{8}$/.test(v)) bad('bad DATE', v); return { allDay: true, key: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`, ms: Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6)) }; }
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(v);
  if (!m) bad('a date-time must be UTC (YYYYMMDDTHHMMSSZ)', v);
  return { allDay: false, key: v, ms: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) };
};

export function parseIcs(text) {
  if (typeof text !== 'string' || !text.endsWith('\r\n')) bad('must end with CRLF');
  if (/(^|[^\r])\n/.test(text)) bad('a bare LF line end');
  const physical = text.slice(0, -2).split('\r\n');
  const lines = [];
  for (const p of physical) {
    if (new TextEncoder().encode(p).length > 75) bad('a line is longer than 75 octets', p);
    if (/^[ \t]/.test(p)) { if (!lines.length) bad('a continuation with nothing to continue', p); lines[lines.length - 1] += p.slice(1); } else lines.push(p);
  }
  const stack = [], root = { props: {}, events: [] };
  let ev = null;
  const uids = new Set();
  for (const line of lines) {
    const m = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=[^:;]*)*):(.*)$/.exec(line);
    if (!m) bad('not a content line', line);
    const name = m[1].toUpperCase(), params = Object.fromEntries(m[2].split(';').filter(Boolean).map(s => s.split('='))), value = m[3];
    if (name === 'BEGIN') { stack.push(value); if (value === 'VEVENT') ev = { raw: {} }; continue; }
    if (name === 'END') {
      if (stack.pop() !== value) bad('END does not match BEGIN', line);
      if (value === 'VEVENT') {
        for (const k of ['UID', 'DTSTAMP', 'DTSTART', 'SUMMARY']) if (!(k in ev.raw)) bad('a VEVENT without ' + k);
        if (uids.has(ev.raw.UID)) bad('duplicate UID', ev.raw.UID);
        uids.add(ev.raw.UID);
        const s = parseTime(ev.raw.DTSTART, ev.params.DTSTART), e = ev.raw.DTEND ? parseTime(ev.raw.DTEND, ev.params.DTEND) : null;
        if (e && (e.allDay !== s.allDay || e.ms <= s.ms)) bad('DTEND must come after DTSTART, in the same kind', ev.raw.UID);
        if (ev.raw.STATUS && !['CONFIRMED', 'TENTATIVE', 'CANCELLED'].includes(ev.raw.STATUS)) bad('bad STATUS', ev.raw.STATUS);
        parseTime(ev.raw.DTSTAMP, {});
        root.events.push({ uid: ev.raw.UID, summary: ev.raw.SUMMARY, description: ev.raw.DESCRIPTION || '', location: ev.raw.LOCATION || '', url: ev.raw.URL || '', status: ev.raw.STATUS || 'CONFIRMED',
          sequence: Number(ev.raw.SEQUENCE || 0), start: s.key, startMs: s.ms, end: e ? e.key : null, endMs: e ? e.ms : null, allDay: s.allDay, lastModified: ev.raw['LAST-MODIFIED'] || null, stamp: ev.raw.DTSTAMP });
        ev = null;
      }
      continue;
    }
    const v = TEXT.has(name) ? unescapeText(value) : value;
    if (ev && stack[stack.length - 1] === 'VEVENT') { if (name in ev.raw) bad('a repeated ' + name, line); ev.raw[name] = v; (ev.params ||= {})[name] = params; }
    else if (stack.length === 1) root.props[name] = v;
  }
  if (stack.length) bad('a component was not closed: ' + stack.join(','));
  if (root.props.VERSION !== '2.0') bad('VERSION must be 2.0');
  if (!root.props.PRODID) bad('PRODID is required');
  return root;
}
