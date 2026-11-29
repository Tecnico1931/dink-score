/* ---------- club locations (api/_locations.js via api/club.js) ---------- */
// The club's saved venues. An organizer manages them in the club sheet (Locations); game nights, events and league fixtures pick one.
// Only a place's id is kept on those; the name, address and "Open in Maps" link are read from the club's list, so renaming a place shows everywhere.
/*LOC-PURE-START*/
// The same rules as api/_locations.js (mapsUrl, locationLine): no key, no call to any service, a plain link the phone's maps app opens. test/locations.test.js keeps the two together.
const locMapsUrl = l => {
  if (!l) return '';
  if (l.mapUrl) return l.mapUrl;
  const q = l.lat != null && l.lng != null ? l.lat + ',' + l.lng : [l.address, l.name].find(Boolean);
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
};
const locLine = l => { if (!l) return ''; const n = l.name || '', a = l.address || ''; return a && !a.toLowerCase().startsWith(n.toLowerCase()) ? n + ', ' + a : (a || n); };
/*LOC-PURE-END*/
const locList = () => (clubData && Array.isArray(clubData.locations) && clubData.locations) || [];
const locById = id => (id ? locList().find(l => l.id === id) || null : null);
const locDefaultId = () => (locList().find(l => l.isDefault && !l.archived) || {}).id || '';
const locCanOrg = () => gnCanOrg();
const locCall = body => api('club', { method: 'POST', body: JSON.stringify(Object.assign({ code: club.code }, body, adminCreds())) });
let locFilter = ''; // the Events view: '' every place, '-' no place, or a location id (this phone only, this visit)

// A saved place on a card or detail sheet: "Name, address · Open in Maps". With no saved place, an older free-text place is shown as it was typed.
function locLineHTML(id, fallback, extra) {
  const l = locById(id);
  if (!l) return fallback ? `<span class="loc-line">${esc(fallback)}</span>` : '';
  const url = locMapsUrl(l);
  return `<span class="loc-line">${esc(locLine(l))}${extra ? ' \u00b7 ' + esc(extra) : ''}${/^https:\/\//.test(url) ? ` · <a class="loc-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open in Maps</a>` : ''}</span>`;
}
// "Where" for a new item or one being changed: the club's active places, plus the one it already has. ctx says what the choice is for (see locPick).
// With a draft `f` (a create form, organizer only) the picker also offers "New place..." and a club with no places yet gets the Name and Address fields at once.
const locOptText = l => l.name + (l.address ? ' \u2014 ' + l.address : '') + (l.archived ? ' (archived)' : '');
const locNewOn = (f, list) => !!f && (f.placeNew || !(list || locList()).some(l => !l.archived));
function locPickHTML(ctx, value, label, none, f) {
  const list = locList().filter(l => !l.archived || l.id === value);
  if (!list.length && !f) return '';
  const id = 'loc-pick-' + ctx.replace(/[^a-z0-9]+/gi, '-'), isNew = locNewOn(f, list);
  const pick = list.length ? `<div class="field"><label class="lab" for="${id}">${esc(label || 'Location')}</label><select id="${id}" class="field-input loc-select" data-loc-pick="${esc(ctx)}"><option value="">${esc(none || 'No location')}</option>${list.map(l => `<option value="${esc(l.id)}"${l.id === value && !isNew ? ' selected' : ''}>${esc(locOptText(l))}</option>`).join('')}${f ? `<option value="__new"${isNew ? ' selected' : ''}>+ New place\u2026</option>` : ''}</select></div>` : '';
  return pick + (isNew ? locNewHTML(ctx, f) : '');
}
// A place typed on the spot: two fields (name, address) and whether to keep it in the club's list for next time.
function locNewHTML(ctx, f) {
  const id = 'loc-new-' + ctx.replace(/[^a-z0-9]+/gi, '-');
  return `<div class="loc-new" role="group" aria-label="New place">
    <div class="field"><label class="lab" for="${id}-name">Place name</label><input id="${id}-name" class="field-input" data-loc-new="placeName" data-loc-ctx="${esc(ctx)}" maxlength="60" autocomplete="off" placeholder="Riverside Courts" value="${esc(f.placeName || '')}"></div>
    <div class="field"><label class="lab" for="${id}-address">Address (street, city)</label><input id="${id}-address" class="field-input" data-loc-new="placeAddress" data-loc-ctx="${esc(ctx)}" maxlength="160" autocomplete="off" placeholder="12 Park Road, Springfield" value="${esc(f.placeAddress || '')}"></div>
    <div class="field"><label class="imp-check loc-save"><input type="checkbox" data-loc-new="placeSave" data-loc-ctx="${esc(ctx)}" ${f.placeSave === false ? '' : 'checked'}> Save to my club\u2019s locations</label><p class="note">Saved places are in the list next time and can be edited in the club sheet. Untick to use this place once.</p></div>
  </div>`;
}
// The draft a create form keeps its place in.
const locDraftFor = ctx => (ctx === 'night' ? clubSheet && clubSheet.draft : ctx === 'event-new' ? evScreen && evScreen.form : ctx === 'league-new' ? lgScreen && lgScreen.form : null) || null;
const locRedraw = ctx => { if (ctx === 'night') renderClub(); else if (ctx === 'event-new') renderEvents(true); else renderLeagues(true); };
const locPlaceText = (name, address) => (address ? name + ', ' + address : name);
// Before a create form is sent: a typed place is saved to the club's list (when ticked) and becomes a locationId, otherwise it travels as text.
// Returns { locationId } or { place }, or {} when nothing was typed. Throws a message to show on the form.
async function locEnsure(f) {
  if (!locNewOn(f)) return {};
  const name = String(f.placeName || '').trim(), address = String(f.placeAddress || '').trim();
  if (!name && !address) return {};
  if (!name) throw new Error('Give the place a name, or clear the address.');
  if (f.placeSave === false) return { place: locPlaceText(name, address) };
  const res = await locCall({ action: 'location-add', location: { name, address } });
  locStore(res.locations);
  f.locationId = res.id; f.placeNew = false; f.placeName = f.placeAddress = ''; // a retry after a later failure must not add it twice
  return { locationId: res.id };
}
// Just the place's name, for a card that is itself a button (a link cannot sit inside one).
const locNameHTML = (id, fallback) => { const l = locById(id); return l ? `<span class="loc-line">${esc(l.name)}</span>` : fallback ? `<span class="loc-line">${esc(fallback)}</span>` : ''; };
// A game night's place on its card: the saved place (with its link), then whatever was typed beside it; an older night shows its typed text.
const locNightHTML = n => (n.locationId || n.location ? `<div class="gn-loc">${locLineHTML(n.locationId, n.location, n.locationText)}</div>` : '');
// The top of an event or league screen: where it is, with the link, and for an organizer the way to change it.
function locDetailHTML(ctx, id, org, fallback) {
  const line = locLineHTML(id, fallback), pick = org ? locPickHTML(ctx, id || '', 'Location') : '';
  return line || pick ? `<div class="ev-card loc-card">${line ? `<div class="loc-where"><b>Where</b>${line}</div>` : ''}${pick}</div>` : '';
}
// The Events view's filter; nothing when the club has no places.
function locFilterHTML() {
  if (!locList().length) return '';
  const opts = [['', 'All locations'], ['-', 'No location'], ...locList().filter(l => !l.archived || locFilter === l.id).map(l => [l.id, l.name + (l.archived ? ' (archived)' : '')])];
  return `<div class="field loc-filter"><label class="lab" for="loc-filter">Show</label><select id="loc-filter" class="field-input loc-select" data-loc-filter>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === locFilter ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
}
const locKeep = x => !locFilter || (locFilter === '-' ? !x.locationId : x.locationId === locFilter);

// Take the club's list from an answer and draw again.
function locStore(list) {
  if (clubData && Array.isArray(list)) { clubData.locations = list; try { store.set('pb.clubCache', clubData); } catch { /* the copy on this phone is only a cache */ } }
}

// ---- the organizer's sheet: Locations ----
function locOpen(from) {
  if (!club || !locCanOrg()) return;
  clubSheet = { view: 'locations', from: from || null, error: '', msg: '', busy: false };
  renderClub();
}
const locDraftOf = l => ({ id: l ? l.id : '', name: l ? l.name : '', address: l ? l.address : '', mapUrl: l ? l.mapUrl : '', lat: l && l.lat != null ? String(l.lat) : '', lng: l && l.lng != null ? String(l.lng) : '', courts: l && l.courts != null ? String(l.courts) : '', note: l ? l.note : '', makeDefault: false });
function locSheetHTML(c) {
  const err = c.error ? `<p class="err" role="alert">${esc(c.error)}</p>` : '';
  const msg = c.msg ? `<p class="note" role="status">${esc(c.msg)}</p>` : '';
  if (c.view === 'location-form') {
    const d = c.draft, f = (id, label, key, attrs, hint) => `<label class="lab" for="${id}">${label}</label><input id="${id}" class="field-input" data-loc-in="${key}" value="${esc(d[key])}" autocomplete="off" ${attrs}>${hint ? `<span class="note">${hint}</span>` : ''}`;
    return `<h2 id="club-h">${c.editing ? 'Edit location' : 'Add a location'}</h2>
      <form class="club-form" data-form="loc-save" novalidate>
        ${f('loc-name', 'Name', 'name', 'maxlength="60" required placeholder="Riverside Courts"')}
        ${f('loc-address', 'Street address or place (optional)', 'address', 'maxlength="160" placeholder="12 Park Road, Springfield"')}
        ${f('loc-courts', 'Number of courts (optional)', 'courts', 'type="number" inputmode="numeric" min="1" max="50" placeholder="4"')}
        ${f('loc-map', 'Map link (optional, https only)', 'mapUrl', 'type="url" inputmode="url" maxlength="300" autocapitalize="off" placeholder="https://"', 'Without one, Open in Maps searches the coordinates or the address.')}
        <div class="row2"><div>${f('loc-lat', 'Latitude (optional)', 'lat', 'inputmode="decimal" placeholder="40.7128"')}</div><div>${f('loc-lng', 'Longitude (optional)', 'lng', 'inputmode="decimal" placeholder="-74.0060"')}</div></div>
        ${f('loc-note', 'Short note (optional)', 'note', 'maxlength="120" placeholder="Free parking behind the gym"', 'Every member can read this. Never put a door code or any password here.')}
        ${c.editing ? '' : `<button type="button" class="btn ${d.makeDefault ? 'btn-ink' : 'btn-soft'} loc-btn" data-loc="make-default" aria-pressed="${!!d.makeDefault}">${d.makeDefault ? '✓ ' : ''}Default for new game nights, events and leagues</button>`}
        ${err}
        <button type="submit" class="btn btn-ink block" ${c.busy ? 'disabled' : ''}>${c.busy ? 'Saving…' : c.editing ? 'Save changes' : 'Add location'}</button>
      </form>
      <div class="btns"><button type="button" class="btn btn-soft" data-loc="back" ${c.busy ? 'disabled' : ''}>Cancel</button></div>`;
  }
  const list = locList();
  const rows = list.map((l, i) => {
    const url = locMapsUrl(l);
    return `<li class="loc-row${l.archived ? ' is-off' : ''}"><div class="loc-head"><b>${esc(l.name)}</b>${l.isDefault ? ' <span class="badge hot">Default</span>' : ''}${l.archived ? ' <span class="badge prov">Archived</span>' : ''}</div>
      ${l.address ? `<span class="note">${esc(l.address)}</span>` : ''}${l.courts != null ? `<span class="note">${l.courts} court${l.courts === 1 ? '' : 's'}</span>` : ''}${l.note ? `<span class="note">${esc(l.note)}</span>` : ''}
      ${/^https:\/\//.test(url) ? `<a class="loc-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open in Maps</a>` : ''}
      <div class="loc-btns">
        <button type="button" class="btn btn-soft loc-btn" data-loc="edit" data-id="${esc(l.id)}" ${c.busy ? 'disabled' : ''} aria-label="Edit ${esc(l.name)}">Edit</button>
        ${l.archived ? `<button type="button" class="btn btn-soft loc-btn" data-loc="restore" data-id="${esc(l.id)}" ${c.busy ? 'disabled' : ''} aria-label="Restore ${esc(l.name)}">Restore</button>`
          : `${l.isDefault ? '' : `<button type="button" class="btn btn-soft loc-btn" data-loc="default" data-id="${esc(l.id)}" ${c.busy ? 'disabled' : ''} aria-label="Make default: ${esc(l.name)}">Make default</button>`}<button type="button" class="btn btn-soft loc-btn" data-loc="archive" data-id="${esc(l.id)}" ${c.busy ? 'disabled' : ''} aria-label="Archive ${esc(l.name)}">Archive</button>`}
        <button type="button" class="btn btn-soft loc-btn" data-loc="up" data-id="${esc(l.id)}" ${c.busy || i === 0 ? 'disabled' : ''} aria-label="Move ${esc(l.name)} up">↑</button>
        <button type="button" class="btn btn-soft loc-btn" data-loc="down" data-id="${esc(l.id)}" ${c.busy || i === list.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(l.name)} down">↓</button>
      </div></li>`;
  }).join('');
  return `<h2 id="club-h">Locations</h2>
    <p class="note">Where ${esc(club.name)} plays. Pick one for each game night, event or league; members see it with an Open in Maps link. These are venue addresses, so keep personal addresses out. Archiving hides a place from new picks but keeps it on what already uses it.</p>
    ${msg}${err}
    <button type="button" class="btn btn-ink block" data-loc="new" ${c.busy || list.length >= 20 ? 'disabled' : ''}>Add a location</button>
    ${list.length ? `<ul class="loc-list">${rows}</ul>` : '<div class="org-card"><p>No locations yet. Add the places your club plays, and new game nights, events and leagues can use them.</p></div>'}
    <div class="btns">${c.from === 'club' ? '<button type="button" class="btn btn-soft" data-act="club-back">Back</button>' : ''}<button type="button" class="btn btn-soft" data-act="club-close">Done</button></div>`;
}

function locSyncDraft() {
  const c = clubSheet;
  if (!c || c.view !== 'location-form' || !c.draft) return;
  document.querySelectorAll('[data-loc-in]').forEach(el => { c.draft[el.dataset.locIn] = el.value; });
}
async function locRun(body, msg, back) {
  const c = clubSheet;
  if (!c || c.busy) return;
  c.busy = true; c.error = ''; c.msg = ''; renderClub();
  try {
    const res = await locCall(body);
    locStore(res.locations);
    if (clubSheet !== c) return;
    if (back) { c.view = 'locations'; c.draft = null; c.editing = false; }
    c.busy = false; c.msg = msg || ''; renderClub(); render();
    if (msg) announce(msg);
  } catch (err) {
    if (err.status === 403) forgetPin();
    if (clubSheet === c) { c.busy = false; c.error = err.offline ? 'You are offline. Try again when you are back online.' : err.message; renderClub(); announce(c.error); }
  }
}
function locSave() {
  locSyncDraft();
  const c = clubSheet, d = c.draft;
  const location = { name: d.name, address: d.address, mapUrl: d.mapUrl, lat: d.lat, lng: d.lng, courts: d.courts, note: d.note };
  locRun(c.editing ? { action: 'location-edit', id: d.id, location } : { action: 'location-add', location, makeDefault: !!d.makeDefault }, c.editing ? 'Location saved.' : 'Location added.', true);
}
function locMove(id, dir) {
  const ids = locList().map(l => l.id), i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  locRun({ action: 'location-reorder', ids }, 'Order saved.');
}
function locAct(act, ds) {
  const c = clubSheet;
  if (act === 'open') { locOpen(ds.locFrom || null); return; }
  if (!c || (c.view !== 'locations' && c.view !== 'location-form')) return;
  if (act === 'back') { c.view = 'locations'; c.draft = null; c.editing = false; c.error = ''; renderClub(); return; }
  if (act === 'new') { c.view = 'location-form'; c.draft = locDraftOf(null); c.editing = false; c.error = ''; c.msg = ''; renderClub(); const t = $('#loc-name'); if (t) t.focus(); return; }
  if (act === 'edit') { const l = locById(ds.id); if (l) { c.view = 'location-form'; c.draft = locDraftOf(l); c.editing = true; c.error = ''; c.msg = ''; renderClub(); const t = $('#loc-name'); if (t) t.focus(); } return; }
  if (act === 'make-default') { locSyncDraft(); c.draft.makeDefault = !c.draft.makeDefault; renderClub(); const b = document.querySelector('[data-loc="make-default"]'); if (b) b.focus(); return; }
  if (act === 'archive') { locRun({ action: 'location-archive', id: ds.id }, 'Archived. It stays on what already uses it.'); return; }
  if (act === 'restore') { locRun({ action: 'location-restore', id: ds.id }, 'Restored.'); return; }
  if (act === 'default') { locRun({ action: 'location-default', id: ds.id }, 'Default saved.'); return; }
  if (act === 'up') { locMove(ds.id, -1); return; }
  if (act === 'down') { locMove(ds.id, 1); }
}

// ---- the pickers: a new game night, event or league, or changing one that exists ----
async function locPick(ctx, value) {
  const d = locDraftFor(ctx);
  if (d) { d.placeNew = value === '__new'; d.locationId = d.placeNew || !value ? null : value; locRedraw(ctx); return; }
  const id = value || null;
  if (ctx === 'event-set' && evScreen && evScreen.event) {
    const s = evScreen;
    try { const d = await evCall({ action: 'set-location', id: s.event.id, locationId: id }); if (evScreen === s) { s.event = d.event; s.error = ''; } evTab.at = 0; showToast('Location saved', false); announce('Location saved.'); }
    catch (err) { if (err.status === 403) forgetPin(); if (evScreen === s) s.error = err.offline ? 'You are offline. Try again when you are back online.' : err.message; }
    renderEvents(true); return;
  }
  if (ctx.startsWith('league-') && lgScreen && lgScreen.league) {
    const week = ctx.startsWith('league-week-') ? Number(ctx.slice(12)) : undefined;
    evTab.at = 0;
    await lgRun(Object.assign({ action: 'league-set-location', id: lgScreen.league.id, locationId: id }, week ? { week } : {}), 'Location saved');
    announce('Location saved.');
  }
}
document.addEventListener('input', e => {
  const t = e.target, d = t && t.dataset && t.dataset.locNew && t.type !== 'checkbox' ? locDraftFor(t.dataset.locCtx) : null;
  if (d) d[t.dataset.locNew] = t.value;
});
document.addEventListener('change', e => {
  const t = e.target;
  if (!t || !t.dataset) return;
  if (t.dataset.locNew === 'placeSave') { const d = locDraftFor(t.dataset.locCtx); if (d) d.placeSave = t.checked; return; }
  if (t.dataset.locPick) { locPick(t.dataset.locPick, t.value); return; }
  if (t.hasAttribute('data-loc-filter')) { locFilter = t.value; render(); renderEvents(true); renderLeagues(true); const f = $('#loc-filter'); if (f) f.focus({ preventScroll: true }); }
});
