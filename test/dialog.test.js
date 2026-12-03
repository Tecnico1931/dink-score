// Issue #260: native <dialog closedby="any"> modal sheets, Safari backdrop-dismiss fallback,
// removal of lockBody() scroll locking, overscroll-behavior: contain, and [popover="manual"] toasts/fx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { page, section, module as appModule } from './helpers/app.js';

const html = page();
const css = html.slice(0, html.indexOf('</style>'));

function loadDialogHelper(opts = {}) {
  const nativeClosedBy = !!opts.nativeClosedBy;
  class FakeHTMLDialogElement {}
  if (nativeClosedBy) Object.defineProperty(FakeHTMLDialogElement.prototype, 'closedBy', { get() { return 'any'; }, configurable: true });
  const src = section('DIALOG');
  return new Function('HTMLDialogElement', 'document', `${src}\nreturn { supportsClosedBy, isDialogBackdropHit, wireDialog, setSheet, closeSheet };`)(
    FakeHTMLDialogElement,
    opts.document
  );
}

function makeFakeDialog({ closedBy = 'any', rect = { left: 0, right: 390, top: 200, bottom: 780, width: 390, height: 580 } } = {}) {
  const listeners = new Map();
  const attrs = new Map([['closedby', closedBy]]);
  const dlg = {
    tagName: 'DIALOG',
    open: false,
    showModalCalls: 0,
    closeCalls: 0,
    scrollTop: 0,
    children: [],
    sheetEl: { scrollTop: 0, style: {} },
    get attributes() { return [...attrs.entries()].map(([name, value]) => ({ name, value })); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    getBoundingClientRect() { return rect; },
    querySelector(sel) { return sel === '.sheet' ? dlg.sheetEl : null; },
    replaceChildren(...nodes) { dlg.children = nodes; },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    dispatchEvent(ev) {
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
      return !ev.defaultPrevented;
    },
    showModal() { dlg.open = true; dlg.showModalCalls++; },
    close() {
      if (!dlg.open) return;
      dlg.open = false;
      dlg.closeCalls++;
      dlg.dispatchEvent({ type: 'close', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
    }
  };
  return dlg;
}

test('all modal sheets use native <dialog> and no custom div role="dialog" or sheet-bg/tour-bg remain', () => {
  assert.doesNotMatch(html, /role="dialog"/, 'no custom role="dialog" wrappers remain');
  assert.doesNotMatch(html, /aria-modal="true"/, 'no manual aria-modal="true" wrappers remain');
  assert.doesNotMatch(html, /class="sheet-bg\b/, 'no .sheet-bg wrappers remain');
  assert.doesNotMatch(html, /class="tour-bg\b/, 'no .tour-bg wrappers remain');
  assert.doesNotMatch(css, /\.sheet-bg\b|\.tour-bg\b/, 'legacy .sheet-bg and .tour-bg CSS rules are removed');

  // Every migrated sheet renders a native <dialog> with aria-labelledby and closedby.
  const expectedDialogs = [
    ['club/you (#sheet3)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="club-h">/],
    ['new game (#sheet10)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="new-h">/],
    ['winner (#overlay)', /<dialog class="sheet-dlg" closedby="none" aria-labelledby="win-h">/],
    ['leave game (#overlay)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="end-h">/],
    ['log result (#sheet2)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="log-h">/],
    ['replay (#sheet7)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="rp-h">/],
    ['share image (#sheet5)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="share-h">/],
    ['profile (#sheet4)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="pf-h">/],
    ['rating explain (#sheet8)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="exp-h">/],
    ['settings (#sheet9)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="settings-h">/],
    ['inbox (#sheet11)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="inbox-h">/],
    ['what\'s new (#tour)', /<dialog class="tour-dlg" closedby="any" aria-labelledby="news-h">/],
    ['tour (#tour)', /<dialog class="tour-dlg" closedby="any" aria-labelledby="tour-h">/],
    ['events (#events)', /<dialog class="ev-screen" closedby="any" aria-labelledby="ev-h">/],
    ['leagues (#leagues)', /<dialog class="ev-screen" closedby="any" aria-labelledby="lg-h">/],
    ['DUPR (#sheet6)', /<dialog class="sheet-dlg" closedby="any" aria-labelledby="dsso-h">/]
  ];
  for (const [label, re] of expectedDialogs) assert.match(html, re, `${label} must render a native <dialog>`);
  assert.match(appModule('year-recap'), /<dialog class="sheet-dlg" closedby="any" aria-labelledby="pf-h">/);
});

test('lockBody() is removed and scrollable dialog bodies use overscroll-behavior: contain', () => {
  assert.doesNotMatch(html, /\blockBody\b/, 'lockBody() must be completely removed');
  assert.doesNotMatch(html, /document\.body\.style\.overflow\b/, 'no JS body overflow scroll locking');
  assert.doesNotMatch(html, /document\.documentElement\.style\.overflow\b/, 'no JS html overflow scroll locking');
  assert.doesNotMatch(appModule('inbox'), /inboxBehind|inboxHeld/, 'inbox manual inert juggling removed');
  assert.doesNotMatch(appModule('events-core'), /\.inert\s*=/, 'events manual inert juggling removed');
  assert.doesNotMatch(appModule('leagues-view'), /\.inert\s*=/, 'leagues manual inert juggling removed');

  assert.match(css, /dialog\.sheet-dlg::backdrop\s*\{[^}]*backdrop-filter:/, 'native ::backdrop styled for sheets');
  assert.match(css, /dialog\.tour-dlg::backdrop\s*\{[^}]*backdrop-filter:/, 'native ::backdrop styled for tour/news');
  assert.match(css, /:root\[data-outdoor\] dialog\.sheet-dlg::backdrop, :root\[data-outdoor\] dialog\.tour-dlg::backdrop\s*\{[^}]*backdrop-filter: none;/, 'outdoor mode disables glass blur on ::backdrop');
  assert.match(css, /\.sheet \{[^}]*overscroll-behavior: contain;/, '.sheet prevents background scroll chaining');
  assert.match(css, /\.tour \{[^}]*overscroll-behavior: contain;/, '.tour prevents background scroll chaining');
  assert.match(css, /\.news \.tour-body \{[^}]*overscroll-behavior: contain;/, '.news .tour-body prevents background scroll chaining');
  assert.match(css, /dialog\.ev-screen \{[^}]*overscroll-behavior: contain;/, 'dialog.ev-screen prevents background scroll chaining');
});

test('setSheet opens with .showModal(), reuses open <dialog> in place on re-render, and closeSheet closes without double-dismiss', () => {
  const dlg = makeFakeDialog();
  const fakeDoc = {
    createElement(tag) {
      assert.equal(tag, 'template');
      return {
        set innerHTML(v) {
          this.content = {
            firstElementChild: {
              tagName: 'DIALOG',
              attributes: [{ name: 'class', value: 'sheet-dlg' }, { name: 'closedby', value: 'any' }],
              hasAttribute: n => n === 'class' || n === 'closedby',
              childNodes: [v]
            }
          };
        }
      };
    }
  };
  const { setSheet, closeSheet } = loadDialogHelper({ nativeClosedBy: true, document: fakeDoc });
  const dismissed = [];
  const root = {
    _inner: '',
    get innerHTML() { return this._inner; },
    set innerHTML(v) { this._inner = v; this._dlg = v ? dlg : null; },
    replaceChildren() { this.innerHTML = ''; },
    querySelector(sel) { return sel === 'dialog' ? this._dlg : null; }
  };

  const first = setSheet(root, '<dialog class="sheet-dlg" closedby="any"><div class="sheet">v1</div></dialog>', 'club', k => dismissed.push(k));
  assert.equal(first, true);
  assert.equal(dlg.open, true);
  assert.equal(dlg.showModalCalls, 1);

  // Re-rendering the same open dialog preserves scrollTop, skips rise animation, and does NOT call showModal() again.
  dlg.sheetEl.scrollTop = 140;
  const second = setSheet(root, '<dialog class="sheet-dlg" closedby="any"><div class="sheet">v2</div></dialog>', 'club', k => dismissed.push(k));
  assert.equal(second, true);
  assert.equal(dlg.showModalCalls, 1, 're-render must not re-call showModal() (keeps top-layer stacking order)');
  assert.equal(dlg.sheetEl.scrollTop, 140, 'same-key re-render preserves scroll position');
  assert.equal(dlg.sheetEl.style.animation, 'none', 'same-key re-render suppresses slide-up replay');

  // Programmatic closeSheet() closes the dialog and detaches it without firing onDismiss.
  closeSheet(root);
  assert.equal(dlg.open, false);
  assert.equal(dlg.closeCalls, 1);
  assert.equal(root.innerHTML, '');
  assert.deepEqual(dismissed, [], 'programmatic closeSheet must not re-trigger onDismiss');
});

test('native cancel and close events sync back to app state and allow intercepting cancel (e.g. Events back / closedby="none")', () => {
  const { wireDialog } = loadDialogHelper({ nativeClosedBy: true });

  // Normal closedby="any" dialog: Escape/backdrop close fires onDismiss('close').
  const d1 = makeFakeDialog({ closedBy: 'any' });
  d1.showModal();
  const log1 = [];
  wireDialog(d1, k => log1.push(k), 'any');
  assert.equal(d1.listenerCount('pointerdown'), 0, 'native closedBy needs no Safari pointerdown fallback');
  assert.equal(d1.listenerCount('click'), 0, 'native closedBy needs no Safari click fallback');
  const cancelEv1 = { type: 'cancel', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(d1.dispatchEvent(cancelEv1), true);
  d1.close();
  assert.deepEqual(log1, ['cancel', 'close']);

  // Multi-view dialog (Events / Leagues): returning false on cancel prevents closing.
  const d2 = makeFakeDialog({ closedBy: 'any' });
  d2.showModal();
  let backCalls = 0;
  wireDialog(d2, k => { if (k === 'cancel') { backCalls++; return false; } }, 'any');
  const cancelEv2 = { type: 'cancel', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(d2.dispatchEvent(cancelEv2), false);
  assert.equal(cancelEv2.defaultPrevented, true);
  assert.equal(backCalls, 1);
  assert.equal(d2.open, true);

  // Mandatory dialog (winner sheet): closedby="none" prevents cancel.
  const d3 = makeFakeDialog({ closedBy: 'none' });
  d3.showModal();
  wireDialog(d3, null, 'none');
  const cancelEv3 = { type: 'cancel', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(d3.dispatchEvent(cancelEv3), false);
  assert.equal(cancelEv3.defaultPrevented, true);
});

test('Safari fallback dismisses closedby="any" dialogs on backdrop click and ignores inside clicks or drags', () => {
  const { wireDialog } = loadDialogHelper({ nativeClosedBy: false });
  const dlg = makeFakeDialog({ closedBy: 'any', rect: { left: 0, right: 390, top: 240, bottom: 780, width: 390, height: 540 } });
  dlg.showModal();
  const events = [];
  wireDialog(dlg, k => events.push(k), 'any');

  // 1. Click inside the dialog bounds (even if target === dlg): ignored.
  dlg.dispatchEvent({ type: 'pointerdown', target: dlg, clientX: 120, clientY: 400 });
  dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 120, clientY: 400 });
  assert.equal(dlg.open, true, 'click inside dialog bounds must not dismiss');

  // 2. Drag starting inside dialog and ending on backdrop: ignored.
  dlg.dispatchEvent({ type: 'pointerdown', target: dlg, clientX: 120, clientY: 400 });
  dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 120, clientY: 80 });
  assert.equal(dlg.open, true, 'drag from inside dialog onto backdrop must not dismiss');

  // 3. Click on child element outside (impossible visually, but target !== dlg): ignored.
  dlg.dispatchEvent({ type: 'pointerdown', target: {}, clientX: 120, clientY: 80 });
  dlg.dispatchEvent({ type: 'click', target: {}, clientX: 120, clientY: 80 });
  assert.equal(dlg.open, true);

  // 4. Genuine backdrop tap (pointerdown + click above top=240): dispatches cancel and closes!
  dlg.dispatchEvent({ type: 'pointerdown', target: dlg, clientX: 180, clientY: 80 });
  dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 180, clientY: 80 });
  assert.equal(dlg.open, false, 'backdrop click in Safari fallback must close dialog');
  assert.deepEqual(events, ['cancel', 'close']);

  // 5. Safari fallback respects closedby="none".
  const locked = makeFakeDialog({ closedBy: 'none', rect: { left: 0, right: 390, top: 240, bottom: 780, width: 390, height: 540 } });
  locked.showModal();
  wireDialog(locked, null, 'none');
  locked.dispatchEvent({ type: 'pointerdown', target: locked, clientX: 180, clientY: 80 });
  locked.dispatchEvent({ type: 'click', target: locked, clientX: 180, clientY: 80 });
  assert.equal(locked.open, true, 'Safari fallback must not dismiss closedby="none"');
});

test('non-modal toasts and win celebrations use popover="manual" to stay above open <dialog> sheets', () => {
  assert.match(appModule('live-sync'), /el\.setAttribute\('popover', 'manual'\)/);
  assert.match(appModule('live-sync'), /if \(el\.showPopover\)/);
  assert.match(appModule('display-live'), /burst\.setAttribute\('popover', 'manual'\)/);
  assert.match(appModule('economycelebrate'), /box\.setAttribute\('popover', 'manual'\)/);
});
