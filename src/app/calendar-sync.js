/* ---------- calendar sync (api/_calendarfeeds.js via api/club.js; the iCalendar text and links come from ics.js, loaded on demand) ----------
   A subscribable, read-only feed per club and per player (Google Calendar, Outlook, Apple Calendar, any CalDAV client that can subscribe to a URL),
   and an "Add to calendar" menu on a game night, a league match and an event. Nothing flows back from the calendar app. */
let calMod = null, calInfoMemo = null;
const calItems = new Map(); // the Add to calendar menus on screen: 'kind:id' -> what to put in the calendar
const calBrowserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const calLoad = () => (calMod ? Promise.resolve(calMod) : import('./ics.js').then(m => (calMod = m)));
const calCreds = () => Object.assign(myName() && myToken() ? { playerName: myName(), playerToken: myToken() } : {}, adminCreds());
const calCall = body => api('club', { method: 'POST', body: JSON.stringify(Object.assign({ code: club.code }, body, calCreds())) });
// A link made the new way is asked of the server each time the screen opens (it is derived there, see _calendarfeeds.js) and only kept in
// the open sheet. Only an older feed, or a server without the secret, has a link that can be shown just once: this phone remembers that one.
const calLinkGet = scope => { try { return (store.get('pb.calLinks', {}) || {})[club.code + ':' + scope] || ''; } catch { return ''; } };
const calLinkSet = (scope, path) => { const all = Object.assign({}, store.get('pb.calLinks', {})); if (path) all[club.code + ':' + scope] = location.origin + path; else delete all[club.code + ':' + scope]; store.set('pb.calLinks', all); };
const calWebcal = https => https.replace(/^https?:\/\//, 'webcal://');

// ---- what the Calendar screen needs from the server: the club's zone, the id salt, and which links exist ----
async function calInfo() {
  if (calInfoMemo && calInfoMemo.code === club.code && Date.now() - calInfoMemo.at < 10 * 60 * 1000) return calInfoMemo.data;
  const d = await calCall({ action: 'cal-info' });
  calInfoMemo = { code: club.code, at: Date.now(), data: d };
  return d;
}

async function calOpen() {
  if (!club) { showToast('Join a club first, then its game nights and matches can go in your calendar.', false); return; }
  try { if (!calHintSeen()) { store.set('pb.calHint', true); render(); } } catch { /* the hint just shows again */ }
  clubSheet = { view: 'calendar', info: null, error: '', msg: '', busy: false, armed: null, links: {} };
  renderClub();
  const hd = $('#club-h'); if (hd) { hd.tabIndex = -1; hd.focus({ preventScroll: true }); }
  const c = clubSheet;
  try {
    calInfoMemo = null;
    let d = await calInfo();
    // League times are typed as a wall clock; the first organizer to open this screen gives the club the zone of their phone.
    if (d.canOrganize && !d.timeZoneSet && calBrowserZone()) {
      try { await calCall({ action: 'cal-zone', timeZone: calBrowserZone() }); calInfoMemo = null; d = await calInfo(); } catch { /* the zone can be set by hand below */ }
    }
    if (clubSheet !== c) return;
    c.info = d;
  } catch (err) { if (clubSheet !== c) return; c.error = err.offline ? 'You are offline. Try again when you are back online.' : err.message; }
  renderClub();
  if (c.info) { await calFetchLinks(c); if (clubSheet === c) renderClub(); }
}

// Ask for the current link of each feed that can show it: my own, and the club's for an organizer. Never another member's.
async function calFetchLinks(c) {
  c.links = c.links || {};
  for (const scope of ['player', 'club']) {
    const f = scope === 'club' ? c.info.club : c.info.player;
    if (!f || !f.active || !f.canShow || c.links[scope] || (scope === 'club' && !c.info.canOrganize)) continue;
    try {
      const d = await calCall({ action: scope === 'club' ? 'cal-club' : 'cal-player', op: 'show' });
      if (d.token) { c.links[scope] = location.origin + d.path; calLinkSet(scope, null); }
    } catch (err) { c.error = err.offline ? 'You are offline. Try again when you are back online.' : err.message; }
  }
}

function calFeedHTML(c, scope) {
  const info = c.info, mine = scope === 'player', f = (mine ? info.player : info.club) || { active: false };
  const link = (c.links || {})[scope] || calLinkGet(scope), busy = c.busy ? ' disabled' : '';
  const head = mine ? 'My calendar' : 'Club calendar';
  const what = mine ? 'Your league matches, the events you play in, and the game nights you said In or Maybe to.' : 'Every game night, event and league match in the club.';
  let body;
  if (mine && !info.player) body = `<p class="note">Choose your name in the club first, so Dink Score knows whose matches to show.</p><button type="button" class="btn btn-soft block" data-act="whoami-open">Choose my name</button>`;
  else if (!mine && !info.canOrganize) body = `<p class="note">${f.active ? 'An organizer has turned the club calendar on. Ask one for the link, or use My calendar.' : 'An organizer makes the club calendar. My calendar works for you now.'}</p>`;
  else if (c.armed === scope) body = `<p class="note" role="alert">Make a new link? The old one stops working at once, so every calendar app that uses it has to be given the new one.</p>
    <div class="btns"><button type="button" class="btn btn-line-danger" data-cal="reset" data-scope="${scope}"${busy}>Yes, make a new link</button><button type="button" class="btn btn-soft" data-cal="reset-no">Keep the old link</button></div>`;
  else if (f.active && link) body = `<div class="invite"><input readonly value="${esc(link)}" aria-label="${head} link" id="cal-${scope}"></div>
    <div class="btns cal-btns"><button type="button" class="btn btn-ink" data-cal="copy" data-scope="${scope}">Copy link</button><a class="btn btn-soft" href="${esc(calWebcal(link))}">Open in my calendar app</a></div>
    <div class="btns cal-btns"><button type="button" class="btn btn-soft" data-cal="reset-ask" data-scope="${scope}"${busy}>Reset link</button><button type="button" class="btn btn-soft" data-cal="off" data-scope="${scope}"${busy}>Turn off</button></div>`;
  else if (f.active && f.canShow) body = c.error ? `<div class="btns cal-btns"><button type="button" class="btn btn-soft" data-cal="show" data-scope="${scope}"${busy}>Show the link</button></div>` : `<p class="note" role="status">Getting the link…</p>`;
  else if (f.active) body = `<p class="note">${info.keyed ? 'This link was made the older way, so it cannot be shown again and this phone has no copy. Make a new link to see it here whenever you open this screen. The old link stops working.' : 'Links cannot be shown again on this server right now, and this phone has no copy of this one. Make a new link to see it here once. The old link stops working.'}</p>
    <div class="btns cal-btns"><button type="button" class="btn btn-soft" data-cal="reset" data-scope="${scope}"${busy}>Make a new link</button><button type="button" class="btn btn-soft" data-cal="off" data-scope="${scope}"${busy}>Turn off</button></div>`;
  else body = `<button type="button" class="btn btn-blue block" data-cal="make" data-scope="${scope}"${busy}>Make ${mine ? 'my' : 'the club'} calendar link</button>`;
  return `<section class="cal-sec" aria-labelledby="cal-h-${scope}"><h3 id="cal-h-${scope}" class="h-sub">${head}</h3><p class="note">${what}</p>${body}</section>`;
}

function calZoneHTML(c) {
  const info = c.info;
  if (!info.canOrganize) return '';
  let zones = []; try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* an older browser: type the name */ }
  return `<section class="cal-sec" aria-labelledby="cal-h-zone"><h3 id="cal-h-zone" class="h-sub">Club time zone</h3>
    <p class="note">League days and times are typed as a wall clock. This zone says which moment that is, so a 6:30 pm match is 6:30 pm on everyone's calendar.</p>
    <div class="field"><label class="lab" for="cal-zone">Time zone</label><div class="add-player"><input id="cal-zone" list="cal-zones" value="${esc(info.timeZone)}" autocomplete="off" autocapitalize="off" spellcheck="false"><datalist id="cal-zones">${zones.map(z => `<option value="${esc(z)}">`).join('')}</datalist>
    <button type="button" class="btn btn-ink" style="padding:10px 16px;border-radius:12px" data-cal="zone"${c.busy ? ' disabled' : ''}>Save</button></div></div></section>`;
}

const CAL_HOW = [
  ['Google Calendar', '<li>On a computer, open Google Calendar.</li><li>Next to <b>Other calendars</b>, choose <b>+</b>, then <b>From URL</b>.</li><li>Paste the https link and choose <b>Add calendar</b>.</li>', 'Google checks a subscribed calendar every so often (usually within a day), and your phone shows it once it is added on the web.'],
  ['Outlook', '<li>In Outlook on the web, open Calendar and choose <b>Add calendar</b>.</li><li>Choose <b>Subscribe from web</b>, paste the https link and give it a name.</li><li>Choose <b>Import</b>.</li>', 'Outlook refreshes subscribed calendars a few times a day.'],
  ['Apple Calendar', '<li>On a Mac, choose <b>File</b>, then <b>New Calendar Subscription</b>, and paste the link.</li><li>On an iPhone or iPad, tap <b>Open in my calendar app</b> above, or go to Settings, Calendar, Accounts, Add Account, Other, <b>Add Subscribed Calendar</b>.</li>', 'Pick Every hour as the refresh time if you are asked.'],
  ['Other calendar apps (CalDAV)', '<li>Thunderbird, Fantastical, Nextcloud, DAVx5 and most CalDAV apps can subscribe to a calendar URL.</li><li>Add a new calendar <b>from the network</b> or <b>by URL</b> and paste the https link.</li>', 'This is a read-only subscription, not a CalDAV account.']
];

function calHTML(c) {
  const err = c.error ? `<p class="err" role="alert">${esc(c.error)}</p>` : '', msg = c.msg ? `<p class="note" role="status">${esc(c.msg)}</p>` : '';
  const feeds = !c.info ? (c.error ? '' : skel(3)) : `${calFeedHTML(c, 'player')}${calFeedHTML(c, 'club')}${calZoneHTML(c)}`;
  const how = CAL_HOW.map(([t, steps, tip]) => `<details class="cal-how"><summary>${t}</summary><ol>${steps}</ol><p class="note">${tip}</p></details>`).join('');
  return `<h2 id="club-h">Calendar</h2>
    <p class="note">Put game nights, events and league matches in the calendar you already use. You subscribe once with a private link and your calendar app keeps it up to date. It only goes one way: changes made in your calendar app are not sent back to Dink Score, and two-way CalDAV sync is not supported.</p>
    <p class="note">Anyone with a link can see those events (names of league opponents and club members included), so keep it to yourself. If it gets out, reset it and the old one stops working.</p>
    ${err}${msg}${feeds}
    <section class="cal-sec" aria-labelledby="cal-h-how"><h3 id="cal-h-how" class="h-sub">Add the link to your calendar app</h3>${how}</section>
    <div class="btns"><button type="button" class="btn btn-soft" data-act="club-back">Back</button><button type="button" class="btn btn-soft" data-act="club-close">Done</button></div>`;
}

async function calRun(fn, done) {
  const c = clubSheet;
  if (!c || c.view !== 'calendar' || c.busy) return;
  c.busy = true; c.error = ''; c.msg = ''; c.armed = null; renderClub();
  try { await fn(); calInfoMemo = null; c.info = await calInfo(); await calFetchLinks(c); c.msg = done || ''; if (done) announce(done); }
  catch (err) { c.error = err.offline ? 'You are offline. Try again when you are back online.' : err.message; announce(c.error); }
  c.busy = false;
  if (clubSheet === c) renderClub();
}

function calAct(act, ds) {
  if (act === 'open') { calOpen(); return; }
  if (act === 'google' || act === 'outlook' || act === 'ics') { calAddNow(act, ds.key); return; }
  const c = clubSheet;
  if (!c || c.view !== 'calendar') return;
  const scope = ds.scope === 'club' ? 'club' : 'player', action = scope === 'club' ? 'cal-club' : 'cal-player';
  if (act === 'copy') { const t = (c.links || {})[scope] || calLinkGet(scope); if (t) copyText(t); return; }
  if (act === 'show') { calRun(async () => { c.links = c.links || {}; delete c.links[scope]; }, ''); return; }
  if (act === 'reset-ask') { c.armed = scope; renderClub(); return; }
  if (act === 'reset-no') { c.armed = null; renderClub(); return; }
  if (act === 'make' || act === 'reset') {
    calRun(async () => { const d = await calCall({ action, op: act }); c.links = c.links || {}; delete c.links[scope]; if (d.token && d.shownOnce) calLinkSet(scope, d.path); else if (d.token) { c.links[scope] = location.origin + d.path; calLinkSet(scope, null); } else calLinkSet(scope, null); }, act === 'reset' ? 'New link made. The old one no longer works.' : 'Link made.');
    return;
  }
  if (act === 'off') { calRun(async () => { await calCall({ action, op: 'off' }); calLinkSet(scope, null); if (c.links) delete c.links[scope]; }, 'Turned off. The link no longer works.'); return; }
  if (act === 'zone') {
    const z = ($('#cal-zone') || {}).value || '';
    calRun(() => calCall({ action: 'cal-zone', timeZone: z }), 'Time zone saved.');
  }
}

// ---- Add to calendar, on a game night, a league match and an event ----
// Where an item is, as the feed writes it: its saved place (or the text typed for it) and the place's coordinates when it has them.
const calPlace = (id, text, extra) => { const l = locById(id); return { location: [l ? locLine(l) : text, extra].filter(Boolean).join(' · '), geo: l && l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng } : null }; };
const calNightItem = n => (n && n.status !== 'cancelled' && n.startsAt ? { kind: 'night', id: n.id, summary: n.title, location: n.location || '', geo: calPlace(n.locationId).geo, description: [n.note, n.cap ? `Player limit: ${n.cap}` : ''].filter(Boolean).join('\n'), startMs: n.startsAt } : null);
const calFixtureItem = (L, m) => (m && m.when && m.when.date && Array.isArray(m.teams) ? { kind: 'league', id: `${L.id}:${m.id}`, summary: `${L.name}: ${m.teams.map(t => (t || []).join(' & ')).join(' vs ')}`, ...calPlace((((L.weeks || []).find(w => (w.matches || []).includes(m))) || {}).locationId || L.locationId, L.place, m.when.court ? `Court ${m.when.court}` : ''), description: 'League match', wall: { date: m.when.date, time: m.when.time || '' } } : null);
const calEventItem = ev => (ev && ev.id ? { kind: 'event', id: ev.id, summary: ev.name, ...calPlace(ev.locationId, ev.place), description: `${EV_FORMAT_NAME[ev.format] || 'Event'}, ${(ev.players || []).length} players`, dayMs: ev.createdAt || Date.now() } : null);

function calAddHTML(item) {
  if (!item || !club || !API_OK) return '';
  const key = item.kind + ':' + item.id;
  calItems.set(key, item);
  calLoad().catch(() => {});
  const b = (a, label) => `<button type="button" class="btn btn-soft cal-opt" data-cal="${a}" data-key="${esc(key)}">${label}</button>`;
  return `<details class="cal-add"><summary class="cal-sum"><span aria-hidden="true">📅</span> Add to calendar<span class="vh">: ${esc(item.summary)}</span></summary><div class="cal-add-menu" role="group" aria-label="Add ${esc(item.summary)} to a calendar">${b('google', 'Google Calendar')}${b('outlook', 'Outlook')}${b('ics', 'Download a file (Apple, Outlook app)')}<button type="button" class="btn btn-soft cal-opt" data-cal="open">Keep every game night and match in my calendar</button></div></details>`;
}

// The way to the Calendar screen from the Events tab: a button with an icon and a label, and a one-line hint until it was used once.
const calHintSeen = () => { try { return !!store.get('pb.calHint', false); } catch { return true; } };
function calEntryHTML() {
  if (!club || !API_OK) return '';
  return `<div class="cal-bar"><button type="button" class="btn btn-soft cal-entry" data-cal="open"><span aria-hidden="true">📅</span> Calendar</button>${calHintSeen() ? '' : '<p class="note cal-hint">Put game nights, events and your matches in Google, Outlook or Apple Calendar.</p>'}</div>`;
}

// The same event the feed has: same id, same times, same words. A league match is a wall clock until the club's zone says when.
async function calResolve(item) {
  const m = await calLoad();
  let info = { timeZone: calBrowserZone() || 'UTC', salt: 'local' };
  try { info = await calInfo(); } catch { /* offline: the phone's own zone and an id that is only this file's */ }
  const zone = info.timeZone || 'UTC', origin = location.origin;
  const ev = { summary: item.summary, location: item.location || '', geo: item.geo || null, description: [item.description, `Open Dink Score: ${origin}/`].filter(Boolean).join('\n'), url: origin + '/', status: 'CONFIRMED', stamp: Date.now(), sequence: 0 };
  if (item.startMs) { ev.start = item.startMs; ev.end = item.startMs + 2 * 3600e3; }
  else if (item.wall && item.wall.time) { ev.start = m.wallToUtc(item.wall.date, item.wall.time, zone); ev.end = ev.start + 90 * 60e3; }
  else { ev.allDay = true; ev.start = item.wall ? item.wall.date : m.localDay(item.dayMs, zone); }
  ev.uid = await m.eventUid(info.salt, item.kind, item.id);
  return { m, ev };
}

async function calAddNow(kind, key) {
  const item = calItems.get(key);
  if (!item) return;
  try {
    const { m, ev } = await calResolve(item);
    if (kind === 'google') { window.open(m.googleUrl(ev), '_blank', 'noopener'); return; }
    if (kind === 'outlook') { window.open(m.outlookUrl(ev), '_blank', 'noopener'); return; }
    const url = URL.createObjectURL(new Blob([m.buildCalendar({ name: item.summary, events: [ev], refresh: false })], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = (item.summary.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event') + '.ics';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    announce('Calendar file downloaded.');
  } catch (err) { showToast('Could not make the calendar event. Try again.', false); }
}
