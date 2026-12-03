/* ---------- first-visit tutorial ---------- */
let tourStep = store.get('pb.tutorialSeen', false) ? null : 0;
const isStandalone = (() => { try { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { return false; } })();
const canInstall = !isStandalone && API_OK;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function tourSteps() {
  const steps = [
    { title: 'Welcome to Dink Score', art: `<div class="art-mark">${BALL_IMG('', 72)}</div><div class="art-words"><span>Score</span><span>Log</span><span>Rank</span></div>`,
      body: `<p>Keep score on court, track every result, and see who's on top. Here's a quick tour. It takes about 30 seconds.</p>` },
    { title: 'Set up a game', art: `<div class="mini-setup"><div class="mini-seg"><span>Doubles</span><span>Singles</span></div><div class="mini-team" style="--c:var(--blue)"><i></i><i></i></div><div class="mini-team" style="--c:var(--green)"><i></i><i></i></div><div class="mini-chips"><span class="on">Ana</span><span class="on">Ben</span><span>Cal</span><span>Dee</span></div></div>`,
      body: `<ul><li>Tap <b>New game</b> on <b>Play</b>, then tap <b>Edit</b> to change doubles or singles, the scoring style, or the target score.</li><li>Type player names, or tap a <b>saved player</b> to drop them into the next open spot. Names are saved for next time.</li><li>Choose who <b>serves first</b>, then tap <b>Start game</b>.</li></ul>` },
    { title: 'Tap the side that won', art: `<div class="mini-court"><div class="mh a"><span class="srv">Serving</span>4</div><div class="mcall"><span>4</span><span>2</span><span>1</span></div><div class="mh b">2</div><span class="tap"></span></div>`,
      body: `<ul><li>After each rally, tap the half of the screen for the side that <b>won the rally</b>. The app applies the serving rules for you.</li><li>The bar in the middle is the <b>score call</b> to say out loud, with the serving score in yellow. The yellow tag shows who serves, and from which side.</li><li>Mis-tap? Hit <b>Undo</b>. <b>Leave</b> lets you pause the game and come back later.</li></ul>` },
    { title: 'Log games from other courts', art: `<div class="mini-log"><span class="badge-live">Your game keeps going</span><div class="row" style="--c:var(--blue)"><i></i><b>11</b></div><div class="row" style="--c:var(--green)"><i></i><b>7</b></div><div class="save">Save result</div></div>`,
      body: `<p>Running more than one court? Tap <b>+ Log</b> while scoring, or <b>Log a result</b> on the home screen. Enter the players and final score. Your live game isn't affected, and logged games count toward the record and ratings.${API_OK ? ' With no club, results stay on this phone.' : ''}</p>` },
    { title: 'Climb the leaderboard', art: `<div class="mini-podium"><div class="p2"><b>3.82</b><small>2nd</small></div><div class="p1"><b>4.10</b><small>1st</small></div><div class="p3"><b>3.64</b><small>3rd</small></div></div>`,
      body: `<p>Every saved game updates each player's <b>Dink Rating</b>, from 2.00 to 8.00. Beat the forecast score and your rating rises, even in a loss. See the rankings, streaks and honors on <b>Leaders</b>.</p>` }
  ];
  if (API_OK) steps.push({ title: 'Play alone or with a club', art: `<div class="art-code"><b>K7P2QX</b><div class="phones"><i></i><i></i><i></i></div></div>`,
    body: `<p>You can start scoring right now, no club needed. Games stay on your phone, and after a game you can <b>Share</b> the result or <b>Save to a club</b>. To share one record with your friends, tap <b>Join a club</b> at the top and join with a code: everyone sees the same games, saved players and leaderboard. No accounts needed.</p>` });
  if (API_OK) steps.push({ title: 'Pick your name', art: `<div class="art-mark" style="background:#fff">${BALL_IMG('', 72)}</div><div class="art-words"><span>Achievements</span><span>Challenges</span></div>`,
    body: `<p>When you join a club, pick your name. Games sent from your phone count toward your <b>achievements</b> and the weekly <b>challenges</b>, and you can set your own picture.</p>` });
  if (canInstall) steps.push({ title: 'Put it on your home screen', art: `<div class="mini-phone"><i></i><i></i><i></i><i></i><i class="app"></i><i></i><i></i><i></i><i></i></div>`,
    body: isIOS
      ? `<p>In Safari, tap the <b>Share</b> button, then <b>Add to Home Screen</b>. Dink Score opens full screen like an app and works without signal at the court.</p>`
      : `<p>In Chrome, tap the <b>⋮</b> menu, then <b>Install app</b> or <b>Add to Home screen</b>. Dink Score opens full screen like an app and works without signal at the court.</p>` });
  return steps;
}
/* ---------- what's new: shown once per phone after an update. Change NEWS.id (and the items) to show a new one. ---------- */
const NEWS = { id: '2026-11-29', title: "What's new", items: [
  ['📍', 'Locations', 'Organizers can save the places the club plays. Pick one for each game night, event or league, filter the Events tab by place, and tap Open in Maps to get there.'],
  ['🎨', 'Court themes', 'Match your home court — pick Court Green, Court Blue, Clay Red, Indoor Violet, Sunset Orange or Club Slate in You → Display and sound.'],
  ['🔔', 'Bell and inbox', 'The bell in the header lists game nights to answer, games to confirm, live events and league results. It is worked out on your phone, so nothing extra is shared.'],
  ['📣', 'Pick your alerts', 'Choose which push alerts you get: game nights, events and courts, or league. New game night invites and league results now send one too.'],
  ['🙂', 'One You sheet', 'Tap your avatar for your profile, notifications, display and sound, Apple Watch, account and your data in one place. The gear is gone.'],
  ['🎟️', 'Events and game nights', 'The Events tab now holds game nights. Answer In, Maybe or Out, jump to Standings, or open the TV view from any event.'],
  ['🎨', 'A fresh court look', 'Play is shorter and wears a court-green look with a lime pickleball. The header fits small phones and the tab bar fades into the page.'],
  ['🪜', 'Ladder decay', 'Leagues can now let idle ladder players slip down a place for each stretch of days without a challenge. Organizers choose the days, or never.'],
  ['🏟️', 'Leagues and ladders', 'Organizers run leagues and ladders with weeks, courts and byes. Results save offline and sync later, and there is a public league page to share.'],
  ['🔑', 'Passkey sign-in', 'Sign in with a passkey to bring your clubs and player names to a new phone. It is optional, and there is no password to remember.'],
  ['⌚', 'Apple Watch', 'Score from your wrist with the Dink Score watch app, which you install on the watch. Scan its QR or enter a game code to link it, or tap Link a watch on a live game.']
] };
// Rewards items come from Rewards.newsItems() (only where rewards show), ahead of these.
const newsItems = () => [...(typeof Rewards !== 'undefined' && Rewards.newsItems ? Rewards.newsItems() : []), ...NEWS.items];
// Someone opening the app for the first time gets the tour instead, so they never see old news.
if (!store.get('pb.tutorialSeen', false)) store.set('pb.newsSeen', NEWS.id);
let newsOpen = store.get('pb.newsSeen', '') !== NEWS.id, newsFrom = null;
function closeNews() {
  newsOpen = false; store.set('pb.newsSeen', NEWS.id); renderTour();
  if (newsFrom && newsFrom.isConnected) { try { newsFrom.focus({ preventScroll: true }); } catch {} }
  newsFrom = null;
}
function tourSheetOpen() {
  return !!(clubSheet || logForm || newGameOpen || inboxOpen || settingsOpen
    || (typeof profile !== 'undefined' && profile)
    || (typeof shareSheet !== 'undefined' && shareSheet)
    || (typeof replay !== 'undefined' && replay)
    || (typeof ratingExplain !== 'undefined' && ratingExplain)
    || (typeof dssoUI !== 'undefined' && dssoUI)
    || (typeof evScreen !== 'undefined' && evScreen)
    || (typeof lgScreen !== 'undefined' && lgScreen));
}
let tourFrom = null;
function renderTour() {
  const root = $('#tour');
  if (!root) return;
  if (tourStep === null && newsOpen && !(live && live.open) && !tourSheetOpen()) {
    if (root.querySelector && root.querySelector('.news')) return;
    newsFrom = document.activeElement;
    setSheet(root, `<dialog class="tour-dlg" closedby="any" aria-labelledby="news-h"><div class="tour news">
      <div class="tour-body"><span class="count">New in Dink Score</span><h2 id="news-h">${NEWS.title}</h2>
        <div class="news-list">${newsItems().map(([icon, t, body]) => `<div class="news-item"><span class="news-ic" aria-hidden="true">${icon}</span><div><b>${t}</b><p>${body}</p></div></div>`).join('')}</div></div>
      <div class="tour-foot"><button class="btn btn-ball" data-news="done" id="news-ok" style="flex:1">Got it</button></div>
    </div></dialog>`, 'news', kind => { if (kind === 'close') closeNews(); });
    const btn = $('#news-ok'); if (btn) { try { btn.focus({ preventScroll: true }); } catch {} }
    announce(`${NEWS.title}. ${newsItems().length} updates. Press Got it to close.`);
    return;
  }
  if (tourStep === null) { closeSheet(root); return; }
  const steps = tourSteps();
  tourStep = Math.max(0, Math.min(tourStep, steps.length - 1));
  const s = steps[tourStep];
  const last = tourStep === steps.length - 1;
  if (!(root.querySelector && root.querySelector('.tour:not(.news)'))) tourFrom = document.activeElement;
  setSheet(root, `<dialog class="tour-dlg" closedby="any" aria-labelledby="tour-h"><div class="tour">
    <div class="tour-art">${last ? '' : '<button class="tour-skip" data-tour="done">Skip</button>'}${s.art}</div>
    <div class="tour-body"><span class="count">Step ${tourStep + 1} of ${steps.length}</span><h2 id="tour-h">${s.title}</h2>${s.body}</div>
    <div class="tour-foot"><div class="dots" aria-hidden="true">${steps.map((_, i) => `<i class="${i === tourStep ? 'on' : ''}"></i>`).join('')}</div>
      ${tourStep > 0 ? '<button class="btn btn-soft" data-tour="back">Back</button>' : ''}
      <button class="btn ${last ? 'btn-ball' : 'btn-ink'}" data-tour="${last ? 'done' : 'next'}" id="tour-next">${last ? 'Start playing' : 'Next'}</button></div>
  </div></dialog>`, 'tour:' + tourStep, kind => { if (kind === 'close') closeTour(); });
  const btn = $('#tour-next'); if (btn) { try { btn.focus({ preventScroll: true }); } catch {} }
}
function closeTour() {
  const back = tourFrom; tourFrom = null;
  tourStep = null; store.set('pb.tutorialSeen', true); renderTour();
  if (back && back.isConnected && back.focus) { try { back.focus({ preventScroll: true }); } catch {} }
}
let tourTouchX = null;
document.addEventListener('touchstart', e => { if (tourStep !== null && e.target.closest && e.target.closest('.tour')) tourTouchX = e.touches[0].clientX; }, { passive: true });
document.addEventListener('touchend', e => {
  if (tourStep === null || tourTouchX === null) return;
  const dx = e.changedTouches[0].clientX - tourTouchX; tourTouchX = null;
  if (Math.abs(dx) < 50) return;
  if (dx < 0 && tourStep < tourSteps().length - 1) tourStep++; else if (dx > 0 && tourStep > 0) tourStep--;
  renderTour();
}, { passive: true });

