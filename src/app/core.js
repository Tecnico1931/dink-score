const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const skel = (n = 3, card = false) => `<div class="skel-wrap" role="status" aria-busy="true"><span class="vh">Loading…</span>${Array.from({ length: n }, () => `<div class="skel${card ? ' skel-card' : ''}" aria-hidden="true"><i></i><b></b><b></b></div>`).join('')}</div>`;
const store = {
  // A stored value of the wrong kind (a null or a string where an object or list belongs) counts as missing.
  get(k, d) {
    try {
      const v = localStorage.getItem(k); if (!v) return d;
      const x = JSON.parse(v), kind = a => Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
      return d !== null && d !== undefined && kind(x) !== kind(d) ? d : x;
    } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
/*DIALOG-START*/
// Native <dialog> helper: opens modal sheets with .showModal(), supports closedby="any" natively,
// falls back to backdrop click-dismiss on browsers without HTMLDialogElement.prototype.closedBy (Safari),
// reuses an open <dialog> on re-render to keep top-layer stacking and scroll position, and syncs close/cancel back to app state.
const supportsClosedBy = () => typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

function isDialogBackdropHit(dlg, e) {
  if (!dlg || e.target !== dlg) return false;
  const r = dlg.getBoundingClientRect ? dlg.getBoundingClientRect() : null;
  if (!r || (!r.width && !r.height)) return false;
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

function wireDialog(dlg, onDismiss, closedBy) {
  dlg._onDismiss = onDismiss || null;
  dlg._closedBy = closedBy || 'any';
  if (dlg._wired) return;
  dlg._wired = true;
  let downOnBackdrop = false;
  dlg.addEventListener('cancel', e => {
    if (dlg._closedBy === 'none') { e.preventDefault(); return; }
    if (dlg._onDismiss && dlg._onDismiss('cancel', e) === false) e.preventDefault();
  });
  dlg.addEventListener('close', () => {
    if (dlg._closing) return;
    if (dlg._onDismiss) dlg._onDismiss('close');
  });
  // Safari fallback: light-dismiss on backdrop click when HTMLDialogElement.prototype.closedBy is unavailable.
  if (!supportsClosedBy()) {
    dlg.addEventListener('pointerdown', e => {
      downOnBackdrop = dlg._closedBy === 'any' && isDialogBackdropHit(dlg, e);
    });
    dlg.addEventListener('click', e => {
      const hit = dlg._closedBy === 'any' && isDialogBackdropHit(dlg, e) && (downOnBackdrop || (e.clientX === 0 && e.clientY === 0));
      downOnBackdrop = false;
      if (!hit) return;
      if (typeof Event === 'function' && dlg.dispatchEvent && !dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) return;
      if (dlg.open && dlg.close) dlg.close();
      else if (dlg._onDismiss) dlg._onDismiss('close');
    });
  }
}

// Replace a sheet's HTML only when it changed. A re-render of the same open sheet reuses the open <dialog>
// in place (preserving top-layer order, scroll position, and skipping the slide-up animation).
function setSheet(root, html, key, onDismiss) {
  if (!root) return false;
  const existing = root.querySelector ? root.querySelector('dialog') : null;
  if (root._html === html && (!existing || existing.open || !existing.showModal)) {
    if (existing) wireDialog(existing, onDismiss, existing.getAttribute && existing.getAttribute('closedby'));
    return false;
  }
  const sameKey = root._key === key;
  const oldScroll = sameKey && existing ? (existing.querySelector && existing.querySelector('.sheet')) || existing : null;
  const y = oldScroll ? oldScroll.scrollTop : 0;
  let dlg = existing;
  if (existing && existing.open && typeof document !== 'undefined' && document.createElement && existing.replaceChildren) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = tpl.content.firstElementChild;
    if (next && next.tagName === 'DIALOG') {
      for (const a of [...existing.attributes]) if (a.name !== 'open' && !next.hasAttribute(a.name)) existing.removeAttribute(a.name);
      for (const a of [...next.attributes]) if (a.name !== 'open') existing.setAttribute(a.name, a.value);
      existing.replaceChildren(...next.childNodes);
    } else {
      root.innerHTML = html;
      dlg = root.querySelector ? root.querySelector('dialog') : null;
    }
  } else {
    root.innerHTML = html;
    dlg = root.querySelector ? root.querySelector('dialog') : null;
  }
  root._html = html;
  root._key = key;
  if (dlg) {
    const cb = (dlg.getAttribute && dlg.getAttribute('closedby')) || 'any';
    wireDialog(dlg, onDismiss, cb);
    if (dlg.showModal && !dlg.open) dlg.showModal();
    const sh = dlg.querySelector ? dlg.querySelector('.sheet') : null;
    if (sameKey && oldScroll) {
      if (sh && sh.style) sh.style.animation = 'none';
      const target = sh || dlg;
      if (target) target.scrollTop = y;
    }
  }
  return true;
}

function closeSheet(root) {
  if (!root) return;
  const dlg = root.querySelector ? root.querySelector('dialog') : null;
  if (dlg) {
    dlg._closing = true;
    if (dlg.open && dlg.close) { try { dlg.close(); } catch {} }
  }
  root.replaceChildren();
  root._html = '';
  root._key = '';
  root._focusKey = '';
}
/*DIALOG-END*/
// Display options live on this phone only (nothing is sent to the club): theme = auto|light|dark, outdoor = high contrast, large = bigger court numbers.
