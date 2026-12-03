// Dev-only accessibility audit, never shipped and not run in CI (needs a local Chrome).
//   npm i --no-save puppeteer-core axe-core && node tools/a11y-check.mjs
// Starts tools/serve.cjs, then in each app state runs axe-core (WCAG 2.x A/AA + best practice) and two checks axe
// does not make: interactive controls under 44 px, and visible text under 12 px.
// Env: CHROME=/path/to/chrome, A11Y_PORT=4199. Exit 1 if anything is reported.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const axeSrc = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
if (!CHROME) { console.error('No Chrome found; set CHROME=/path/to/chrome'); process.exit(2); }
const port = process.env.A11Y_PORT || 4199, base = `http://127.0.0.1:${port}/`;
const srv = spawn('node', ['tools/serve.cjs', port], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EXTRA = scope => {
  const root = (scope && document.querySelector(scope)) || document, out = [], vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0; };
  const name = el => (el.getAttribute('aria-label') || el.textContent || el.className || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  for (const el of root.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], summary')) {
    if (!vis(el) || el.closest('[inert],[hidden]')) continue;
    if (el.matches('a') && el.closest('p, li') && getComputedStyle(el).display === 'inline') continue; // WCAG 2.5.8 inline exception
    const r = el.getBoundingClientRect();
    if (r.width < 44 - .5 || r.height < 44 - .5) out.push({ kind: 'target', name: name(el), w: Math.round(r.width), h: Math.round(r.height) });
  }
  const seen = new Set();
  for (const el of root.querySelectorAll('*')) {
    if (!vis(el)) continue;
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const px = parseFloat(getComputedStyle(el).fontSize);
    if (own && px < 12 && !el.closest('svg')) { const k = el.className + '|' + px; if (!seen.has(k)) { seen.add(k); out.push({ kind: 'text', name: name(el), px }); } }
  }
  return out;
};
async function audit(page, label, report, scope) {
  await page.evaluate(axeSrc);
  const ax = await page.evaluate(async scope => { const r = await axe.run((scope && document.querySelector(scope)) || document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }); return r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, ex: v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' :: ' + (n.any[0] || n.all[0] || n.none[0] || {}).message) })); }, scope);
  const extra = await page.evaluate(EXTRA, scope);
  report.push({ label, axe: ax, extra });
}
const states = [['light', { colorScheme: 'light' }], ['dark', { colorScheme: 'dark' }], ['outdoor', { colorScheme: 'light', outdoor: true }]];
const report = [];
for (const [mode, opt] of states) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: opt.colorScheme }]);
  await page.evaluateOnNewDocument(o => { try { if (o) localStorage.setItem('pb.display', JSON.stringify({ outdoor: 1, large: 1 })); } catch {} }, opt.outdoor);
  await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
  await audit(page, `${mode}: first-run tour`, report, '.tour');
  await page.evaluate(() => localStorage.setItem('pb.tutorialSeen', 'true')); await page.evaluate(() => localStorage.setItem('pb.newsSeen', '"2026-11-29"')); await page.reload({ waitUntil: 'networkidle0' }); await sleep(300);
  await audit(page, `${mode}: home`, report);
  for (const tab of ['leaders', 'history', 'rules']) { await page.click(`[data-tab="${tab}"]`); await sleep(250); await audit(page, `${mode}: ${tab}`, report); }
  await page.click('[data-tab="play"]'); await sleep(200);
  if (await page.$('[data-act="me-open"]')) { await page.click('[data-act="me-open"]'); await sleep(300); await audit(page, `${mode}: profile sheet`, report); await page.keyboard.press('Escape'); await sleep(200); if (await page.$('dialog.sheet-dlg[open]')) await page.evaluate(() => document.querySelector('dialog.sheet-dlg[open]')?.close()); await sleep(200); }
  if (await page.$('[data-act="new-open"]')) { await page.click('[data-act="new-open"]'); await sleep(400); await audit(page, `${mode}: new game sheet`, report, '.sheet');
    for (const [i, n] of ['Ana', 'Ben', 'Cy', 'Di'].entries()) await page.type(`#name-${i >> 1}-${i & 1}`, n);
    await page.click('[data-act="start"]'); await sleep(500); await audit(page, `${mode}: court`, report, '.court');
    if (await page.$('.half')) { for (let i = 0; i < 3; i++) { await page.click('.half[data-k="a"]'); await sleep(150); } await audit(page, `${mode}: court after rallies`, report, '.court'); } }
  // Sheets over the court: leave-game, then the winner sheet once team 1 wins.
  if (await page.$('.half')) {
    await page.click('[data-act="end"]'); await sleep(250); await audit(page, `${mode}: leave-game sheet`, report, '.sheet');
    await page.click('[data-act="keep"]'); await sleep(200);
    for (let i = 0; i < 30 && !(await page.$('.sheet h2')); i++) { await page.click('.half[data-k="a"]'); await sleep(60); }
    await sleep(300);
    const f = await page.evaluate(() => document.activeElement && (document.activeElement.closest('.sheet') ? 'sheet' : document.activeElement.tagName));
    if (f !== 'sheet') report.push({ label: `${mode}: winner sheet focus`, axe: [], extra: [{ kind: 'text', name: 'focus not inside the winner sheet: ' + f, px: 0 }] });
    await audit(page, `${mode}: winner sheet`, report, '.sheet');
    await page.click('[data-act="finish"]'); await sleep(300);
  }
  // Sheets from home: join a club, log a result.
  for (const [act, label] of [['club-open', 'club sheet'], ['log-open', 'log sheet']]) {
    if (await page.$(`[data-act="${act}"]`)) { await page.click(`[data-act="${act}"]`); await sleep(300); await audit(page, `${mode}: ${label}`, report, '.sheet'); await page.keyboard.press('Escape'); await sleep(200); }
  }
  // Reflow (WCAG 1.4.10): at 320 px and at 195 px (a 390 px phone zoomed to 200%) nothing may scroll sideways.
  for (const w of [320, 195]) {
    await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(250);
    const over = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('[style*="overflow"],.tabs,svg') && getComputedStyle(e).position !== 'fixed'; }).slice(0, 3).map(e => e.outerHTML.slice(0, 90) + ' right=' + Math.round(e.getBoundingClientRect().right)));
    if (over.length) report.push({ label: `${mode}: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
  }
  await ctx.close();
}
{ // The public bracket page's shell (its data needs a live share token, so only the page chrome is checked here).
  const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true });
  await page.goto(base + 'b.html', { waitUntil: 'networkidle0' }); await sleep(300); await audit(page, 'public bracket page (shell)', report); await ctx.close();
}
{ // The Events tab as an organizer: game nights, standings now, the event and league cards with Standings and TV (stubbed club and data, nothing is sent).
  for (const colorScheme of ['light', 'dark']) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); } catch {} });
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.evaluate(() => {
      const now = Date.now(), H = 36e5, rows = [['Ana', 3, 0, 12], ['Ben', 2, 1, 4], ['Cy', 1, 2, -6]].map(([name, wins, losses, diff], i) => ({ rank: i + 1, name, played: wins + losses, wins, losses, diff, members: [name] }));
      club = { code: 'ABC123', name: 'Check club', hasPin: true }; owners[club.code] = 'a'.repeat(48);
      clubData = Object.assign({}, clubData, { code: club.code, nights: [{ id: 'n1', title: 'Friday open play', startsAt: now + 26 * H, location: 'West Park', cap: 12, status: 'open', counts: { in: 2, maybe: 1, out: 0 }, rsvps: { in: ['Ana', 'Ben'], maybe: ['Cy'], out: [] } }] });
      evSummary = [{ id: 'e1', name: 'Saturday round robin', format: 'roundrobin', partners: 'rotating', players: 8, courts: 2, status: 'live', stage: 'rounds', round: 2, rounds: 7 }, { id: 'e2', name: 'Club cup', format: 'single_elim', partners: 'fixed', players: 8, courts: 1, status: 'live', stage: 'knockout' }];
      Object.assign(evTab, { code: club.code, at: Date.now(), tokens: {}, arm: '', err: '', leagues: [{ id: 'l1', name: 'Tuesday league', season: 'Autumn', kind: 'league', divisions: 1, mode: 'doubles', entries: 4, status: 'live', week: 2, weeks: 3, results: 2 }],
        evd: { id: 'e1', name: 'Saturday round robin', format: 'roundrobin', partners: 'rotating', status: 'live', standings: rows }, lgd: { id: 'l1', name: 'Tuesday league', status: 'live', mode: 'doubles', divisions: [{ label: 'Division A' }], tables: [{ label: 'Division A', rows }] } });
      tab = 'events'; render();
    });
    await sleep(300);
    if (!(await page.$('[data-ev="tab-tv"]')) || !(await page.$('[data-lg="tab-tv"]')) || !(await page.$('[data-gn="new"]'))) report.push({ label: `events tab (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'the Schedule a game night or TV button is missing', px: 0 }] });
    await audit(page, `events tab (${colorScheme})`, report);
    await page.evaluate(() => { evTab.arm = 'evente1'; render(); }); await sleep(200);
    await audit(page, `events tab, TV armed (${colorScheme})`, report);
    for (const w of colorScheme === 'light' ? [320, 195] : []) {
      await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(250);
      const over = await page.evaluate(() => [...document.querySelectorAll('#app *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('.tabs,svg'); }).map(e => e.tagName.toLowerCase() + '.' + e.className).slice(0, 5));
      if (over.length) report.push({ label: `events tab: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
    }
    await ctx.close();
  }
}
{ // Rewards: the Home Your Dinks tile with a worn ring and pet, and the Shop sheet (owned/unowned items, Court pets, weekly shiny toggle, mystery box), stubbed club and answers, nothing is sent.
  for (const [mode, opt] of [['light', { colorScheme: 'light' }], ['dark', { colorScheme: 'dark' }], ['outdoor', { colorScheme: 'light', outdoor: true }]]) {
    const colorScheme = mode;
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: opt.colorScheme }]);
    await page.evaluateOnNewDocument(o => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); if (o) localStorage.setItem('pb.display', JSON.stringify({ outdoor: 1, large: 1 })); } catch {} }, opt.outdoor);
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.evaluate(() => {
      club = { code: 'ABC123', name: 'Check club', hasPin: true, rewards: true, mysteryBox: true }; me[club.code] = { name: 'Ana', token: 't'.repeat(48) };
      const cat = [['frame-court', 'Court green ring', 6], ['frame-blue', 'Team blue ring', 8], ['frame-ink', 'Ink ring', 8], ['frame-double', 'Double ring', 15], ['paddle-court', 'Court green paddle', 6], ['paddle-blue', 'Team blue paddle', 8], ['paddle-ink', 'Ink paddle', 8], ['paddle-stripe', 'Striped paddle', 15], ['pet-frog', 'Court Frog', 12], ['pet-duck', 'Dink Duck', 14], ['pet-cat', 'Kitchen Cat', 18], ['pet-owl', 'Net Owl', 24], ['pet-yorkie', 'Yorkie', 20]];
      const byId = Object.fromEntries(cat.map(([id, name, price]) => [id, { id, slot: id.split('-')[0], name, price }]));
      const box = { price: 7, duplicateRefund: 4, dailyLimit: 3, openedToday: 1, tiers: [
        { id: 'common', label: 'Common', chance: 55, items: ['frame-court', 'paddle-court'].map(k => byId[k]) },
        { id: 'uncommon', label: 'Uncommon', chance: 30, items: ['frame-blue', 'frame-ink', 'paddle-blue', 'paddle-ink'].map(k => byId[k]) },
        { id: 'rare', label: 'Rare', chance: 15, items: ['frame-double', 'paddle-stripe'].map(k => byId[k]) }
      ] };
      const shinyWeek = { weekId: '2026-W20', start: 0, end: 1, petId: 'pet-frog', petName: 'Court Frog', price: 300, owned: true };
      const wornPet = { id: 'pet-frog', name: 'Court Frog', stage: 2, stageLabel: 'Grown', level: 4, xp: 12, levelXp: 10, nextXp: 15, shiny: true, shinyOwned: true, featuredShiny: true };
      const shop = { dinks: 12, earned: 40, spent: 28, pace: 1.5, boost: { active: { id: 1, from: Date.now() - 1000, until: Date.now() + 864e5, dinks: 2, xp: 2 }, upcoming: null }, worn: { frame: 'frame-double', paddle: 'paddle-stripe', pet: 'pet-frog' }, pet: wornPet, shinyWeek, share: true, box, items: cat.map(([id, name, price]) => {
        const slot = id.split('-')[0], owned = ['frame-double', 'paddle-stripe', 'frame-ink', 'pet-frog', 'pet-duck', 'pet-yorkie'].includes(id);
        if (slot !== 'pet') return { id, slot, name, price, owned };
        const featuredShiny = id === 'pet-frog';
        if (!owned) return { id, slot, name, price, owned, featuredShiny };
        if (id === 'pet-yorkie') return { id, slot, name, price, owned, featuredShiny, stage: 3, stageLabel: 'Champion', level: 8, xp: 40, levelXp: 36, nextXp: 45, shiny: false };
        return id === 'pet-frog' ? { id, slot, name, price, owned, featuredShiny, stage: 2, stageLabel: 'Grown', level: 4, xp: 12, levelXp: 10, nextXp: 15, shiny: true, shinyOwned: true }
          : { id, slot, name, price, owned, featuredShiny, stage: 1, stageLabel: 'Rookie', level: 1, xp: 2, levelXp: 0, nextXp: 3, shiny: false };
      }) };
      // Seasonal: this season's item for sale, one more from another season already owned (stays wearable), as the server lists them.
      shop.season = { id: 'autumn', name: 'Autumn Clay', dates: '1 September to 30 November (UTC)', returns: 'Autumn Clay returns every September. Anything you already have stays yours.', startsOn: '2026-09-01', endsOn: '2026-11-30' };
      shop.items.push({ id: 'frame-clay', slot: 'frame', name: 'Autumn Clay ring', price: 8, season: 'autumn', seasonal: true, owned: false, available: true },
        { id: 'frame-frost', slot: 'frame', name: 'Winter Frost ring', price: 8, season: 'winter', seasonal: true, owned: true, available: false },
        { id: 'paddle-heat', slot: 'paddle', name: 'Summer Heat paddle', price: 8, season: 'summer', seasonal: true, owned: true, available: false });
      const looks = { ana: { frame: 'frame-double', paddle: 'paddle-stripe', pet: 'pet-frog', petStage: 2, petShiny: true }, ben: { frame: 'frame-court', paddle: 'paddle-blue', pet: 'pet-yorkie', petStage: 3, petShiny: false } };
      const pass = {
        season: { id: '2026-Q4', name: 'Fall 2026', start: 0, end: 1 }, xp: 380, maxXp: 1000, tierXp: 125, level: 3, dinks: 12, worn: shop.worn, share: true, claimable: 2,
        tiers: [
          { tier: 1, xp: 125, dinks: 2, payoutDinks: 2, item: null, unlocked: true, claimed: true },
          { tier: 2, xp: 250, dinks: 3, payoutDinks: 3, item: null, unlocked: true, claimed: false },
          { tier: 3, xp: 375, dinks: 2, payoutDinks: 2, item: { id: 'frame-court', slot: 'frame', name: 'Court green ring', price: 6, owned: false }, unlocked: true, claimed: false },
          { tier: 4, xp: 500, dinks: 4, payoutDinks: 4, item: null, unlocked: false, claimed: false },
          { tier: 6, xp: 750, dinks: 2, payoutDinks: 2, item: { id: 'paddle-court', slot: 'paddle', name: 'Court green paddle', price: 6, owned: false }, unlocked: false, claimed: false }
        ]
      };
      rwSave(rwClean({ dinks: 12, streak: 1, best: 7, last: rwDayKey(Date.now()), worn: shop.worn, pet: wornPet }), club.code);
      const activity = { balance: 12, total: 4, entries: [
        { at: '2026-05-12T10:00:00Z', amount: 4, text: 'Mystery box refund: you already had Ink paddle', balance: 12 },
        { at: '2026-05-11T10:00:00Z', amount: -15, text: 'Bought Double ring', balance: 8 },
        { at: '2026-05-10T10:00:00Z', amount: 3, text: 'Earned for a play day, with a streak bonus', balance: 23 },
        { at: '2026-05-09T10:00:00Z', amount: 1, text: 'Earned for a play day', balance: 20 }] };
      store.set('pb.rewardsGoal', 'pet-owl');
      playerCall = async b => (b && b.action === 'rewards-looks' ? { looks } : b && b.action === 'rewards-pass' ? pass : b && b.action === 'rewards-activity' ? activity : shop);
      render();
    });
    await sleep(300);
    await audit(page, `Home Your Dinks tile, ring and pet worn (${colorScheme})`, report);
    await page.evaluate(() => Rewards.openPass()); await sleep(400);
    await audit(page, `Season pass sheet (${colorScheme})`, report, '.sheet');
    if (colorScheme === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Season pass sheet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
    }
    await page.evaluate(() => Rewards.openActivity()); await sleep(400);
    await audit(page, `Dinks activity sheet (${colorScheme})`, report, '.sheet');
    await page.evaluate(() => Rewards.openStore()); await sleep(400);
    await page.evaluate(() => {
      if (clubSheet && clubSheet.store) {
        clubSheet.boxResult = { openId: 'a11y0001', item: clubSheet.store.items[1], tier: { id: 'uncommon', label: 'Uncommon', chance: 30 }, duplicate: false, refund: 0, cost: 7, replayed: false };
        renderClub();
      }
    }); await sleep(200);
    await audit(page, `Shop sheet with pets and mystery box (${colorScheme})`, report, '.sheet');
    // Inventory (opened from the Shop header) and the Shop button in the bottom bar (drawn by Rewards.navSync).
    await page.evaluate(() => { clubSheet.inv = true; renderClub(); }); await sleep(200);
    await audit(page, `Inventory sheet (${colorScheme})`, report, '.sheet');
    await page.evaluate(() => { clubSheet.inv = false; renderClub(); }); await sleep(100);
    // Manage shop (organizer): the rewards switch, per-item number fields, sticky save, linked names with Release.
    await page.evaluate(() => {
      owners[club.code] = 'o'.repeat(32);
      const prev = playerCall;
      playerCall = async b => b && b.action === 'rewards-prices' ? { rewards: true, mysteryBox: true, min: 1, max: 99999, items: [{ id: 'box', name: 'Mystery box', group: 'Random item', default: 7, price: 9 }, { id: 'frame-court', name: 'Court green ring', group: 'Rings', default: 6, price: 6 }, { id: 'pet-owl', name: 'Net Owl', group: 'Pets', default: 24, price: 24 }] }
        : b && b.action === 'members' ? { members: [{ name: 'Ben', claimed: true, role: 'player' }, { name: 'Cy', claimed: true, role: 'player' }], audit: [], requests: [] } : prev(b);
      Rewards.openManage();
    }); await sleep(500);
    await audit(page, `Manage shop sheet (${colorScheme})`, report, '.sheet');
    if (colorScheme === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Manage shop sheet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
    }
    // Boost events and gifts (organizer, M11): selects, number and text fields, boost buttons, then the same with a boost running.
    await page.evaluate(() => {
      const prev = playerCall;
      playerCall = async b => b && b.action === 'rewards-boost' ? { active: null, upcoming: null }
        : b && b.action === 'rewards-prices' ? { rewards: true, mysteryBox: true, min: 1, max: 99999, items: [{ id: 'box', name: 'Mystery box', group: 'Random item', default: 7, price: 9 }, { id: 'frame-court', name: 'Court green ring', group: 'Rings', default: 6, price: 6 }, { id: 'pet-owl', name: 'Net Owl', group: 'Pets', default: 24, price: 24 }] }
        : b && b.action === 'members' ? { members: [{ name: 'Ben', claimed: true, role: 'player' }, { name: 'Cy', claimed: true, role: 'player' }], audit: [], requests: [] } : prev(b);
      Rewards.openTools();
    }); await sleep(500);
    await audit(page, `Boost events and gifts sheet (${colorScheme})`, report, '.sheet');
    await page.evaluate(() => { clubSheet.data.boost = { active: { id: 1, from: Date.now() - 1000, until: Date.now() + 864e5, dinks: 2, xp: 2 }, upcoming: null }; clubSheet.msg = 'The boost is on.'; renderClub(); }); await sleep(150);
    await audit(page, `Boost events and gifts sheet, boost running (${colorScheme})`, report, '.sheet');
    if (colorScheme === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Boost events and gifts sheet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
    }
    await page.evaluate(() => { delete owners[club.code]; clubSheet = null; renderClub(); }); await sleep(150);
    if (colorScheme === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.sheet .rw-pets, .sheet .rw-pets *, .sheet .rw-season, .sheet .rw-season *, .sheet .rw-box, .sheet .rw-box *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('svg'); }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Shop pets and mystery box: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
    }
    // Shared club looks on leaderboard rows, game cards and profile header (scoped to the rendered components, plus reflow).
    await page.evaluate(() => {
      clubSheet = null; renderClub();
      const now = Date.now();
      clubData = Object.assign({}, clubData, { code: club.code, roster: ['Ana', 'Ben', 'Cy', 'Di'], players: ['Ana', 'Ben', 'Cy', 'Di'].map(n => ({ name: n, claimed: true })), games: [{ id: 'rwg1', mode: 'doubles', scoring: 'sideout', target: 11, winBy: 2, teams: [['Ana', 'Ben'], ['Cy', 'Di']], score: [11, 7], winner: 0, startedAt: now - 9e5, endedAt: now - 3e5, rallies: 24, scoredBy: 'ana' }] });
      Rewards.syncLooks(true);
      tab = 'leaders'; render();
    });
    await sleep(300);
    if (!(await page.$('.rows .avatar-mini[data-rw-frame="double"]')) || !(await page.$('.rows .rw-pad[data-rw-skin="stripe"]')) || !(await page.$('.rows .rw-pet-club[data-pet="pet-frog"][data-pet-shiny="true"] svg[role="img"][aria-label]')) || !(await page.$('.podium .rw-pet-club'))) report.push({ label: `Leaderboard shared looks (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'shared ring, paddle badge or pet missing on leaderboard', px: 0 }] });
    else await audit(page, `Leaderboard shared looks (${colorScheme})`, report, '.rows .prow-main');
    await page.evaluate(() => { clubSheet = { view: 'members', membersData: { members: [], audit: [], requests: [] } }; renderClub(); }); await sleep(250);
    if (!(await page.$('#sheet3 .mem-who .avatar-mini[data-rw-frame="double"]')) || !(await page.$('#sheet3 .mem-who .rw-pad[data-rw-skin="stripe"]')) || !(await page.$('#sheet3 .mem-who .rw-pet-club'))) report.push({ label: `Roster shared looks (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'shared ring, paddle badge or pet missing on roster', px: 0 }] });
    else await audit(page, `Roster shared looks (${colorScheme})`, report, '#sheet3 .mem-who .avatar-mini');
    await page.evaluate(() => { clubSheet = null; renderClub(); tab = 'history'; render(); }); await sleep(250);
    if (await page.$('.game .rw-pet, .game [data-pet]')) report.push({ label: `Game card pets (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'pet shown on a game card (never allowed)', px: 0 }] });
    if (!(await page.$('.game .rw-g-av[data-rw-frame="double"]')) || !(await page.$('.game .rw-pad[data-rw-skin="stripe"]'))) report.push({ label: `Game card shared looks (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'shared ring or paddle badge missing on game card', px: 0 }] });
    else await audit(page, `Game card shared looks (${colorScheme})`, report, '.game .lines');
    await page.evaluate(() => { profile = { name: 'Ana', mode: 'doubles' }; renderProfile(); }); await sleep(250);
    if (!(await page.$('#sheet4 .pf-head .av[data-rw-frame="double"]')) || !(await page.$('#sheet4 .pf-head .rw-pad[data-rw-skin="stripe"]')) || !(await page.$('#sheet4 .pf-head .rw-pet-club'))) report.push({ label: `Profile shared looks (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'shared ring, paddle badge or pet missing on profile', px: 0 }] });
    else await audit(page, `Profile shared looks (${colorScheme})`, report, '#sheet4 .pf-head');
    // Own profile: Stats / Paddles tabs (roving tabindex, arrow keys, focus kept) and the Dinks chip; another player's profile has neither.
    {
      const bad = [];
      const st = () => page.evaluate(() => ({ tabs: [...document.querySelectorAll('#sheet4 [role="tab"]')].map(b => b.dataset.ptab + ':' + b.getAttribute('aria-selected') + ':' + b.tabIndex), chip: (document.querySelector('#sheet4 .pf-head .rw-bal') || {}).textContent || '', focus: document.activeElement && document.activeElement.dataset.ptab || '', panel: !!document.querySelector('#sheet4 [role="tabpanel"][aria-labelledby]'), pad: !!document.querySelector('#sheet4 [data-act="paddle-open"]') }));
      const saved = await page.evaluate(() => { const o = JSON.stringify(me[club.code] || null); me[club.code] = Object.assign({}, me[club.code], { name: 'Ana', token: 'tok' }); club.rewards = true; rwSave(Object.assign({}, rwCur(), { dinks: 5 })); profile = { name: 'Ana', mode: 'doubles' }; renderProfile(); return o; });
      await sleep(200);
      let s = await st();
      if (s.tabs.join() !== 'stats:true:0,paddles:false:-1' || s.chip !== '5 Dinks' || !s.panel || s.pad) bad.push('own profile starts on Stats with the chip: ' + JSON.stringify(s));
      await page.focus('#sheet4 [data-ptab="stats"]'); await page.keyboard.press('ArrowRight'); await sleep(150);
      s = await st();
      if (s.tabs.join() !== 'stats:false:-1,paddles:true:0' || s.focus !== 'paddles' || !s.pad) bad.push('ArrowRight should select Paddles and keep focus: ' + JSON.stringify(s));
      await sleep(350); // let the tab colour transition finish before axe samples it
      await audit(page, `Own profile, Paddles tab (${colorScheme})`, report, '#sheet4 .sheet');
      await page.keyboard.press('Home'); await sleep(500);
      s = await st();
      if (s.tabs[0] !== 'stats:true:0' || s.focus !== 'stats') bad.push('Home should select Stats: ' + JSON.stringify(s));
      await audit(page, `Own profile, Stats tab (${colorScheme})`, report, '#sheet4 [role="tablist"]');
      // The pet card (Level N, XP bar) and its quiet evolution note: last seen as a Rookie, now Grown.
      await page.evaluate(() => { rwSave(rwClean(Object.assign({}, rwCur(), { worn: Object.assign({}, rwCur().worn, { pet: 'pet-frog' }), pet: { id: 'pet-frog', stage: 2, level: 4, xp: 12, levelXp: 10, nextXp: 15 } }))); store.set('pb.petSeen', { [club.code + ':pet-frog']: 1 }); renderProfile(); }); await sleep(250);
      if (!(await page.$('#sheet4 .rw-petcard .rw-petbar[role="progressbar"]')) || !(await page.$('#sheet4 .rw-evolve [data-rw="petseen"]'))) bad.push('own Stats tab should show the pet card with the evolution note');
      await audit(page, `Own profile, pet card with the evolution note (${colorScheme})`, report, '#sheet4 .rw-petcard');
      await page.evaluate(() => { profile = { name: 'Ben', mode: 'doubles' }; renderProfile(); }); await sleep(150);
      s = await st();
      if (s.tabs.length || s.chip) bad.push("another player's profile must have no tabs and no Dinks chip: " + JSON.stringify(s));
      await page.evaluate(o => { if (o === 'null') delete me[club.code]; else me[club.code] = JSON.parse(o); profile = { name: 'Ana', mode: 'doubles' }; renderProfile(); }, saved);
      for (const m of bad) report.push({ label: `Profile tabs (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: m, px: 0 }] });
    }
    if (colorScheme === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('#sheet4 .pf-head, #sheet4 .pf-head *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('svg'); }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Profile pet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
      await page.evaluate(() => { profile = null; renderProfile(); tab = 'leaders'; render(); }); await sleep(250);
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.podium *, .rows .prow *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('svg'); }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Leaderboard pet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
      await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(150);
      await page.evaluate(() => { tab = 'history'; render(); });
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('.game .lines *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `Game card shared looks: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
    }
    await ctx.close();
  }
}
{ // A watch's QR or a game link opened with no club on this phone (Safari): the one-game link sheet, both ways in, at phone width and zoomed.
  const id = '0123456789abcdef0123456789abcdef';
  for (const [label, hash] of [['watch link, no club', `#watch=${id}.0420`], ['game link, no club', `#game=${id}`]]) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true });
    await page.goto(base + hash, { waitUntil: 'networkidle0' }); await sleep(500);
    if (!(await page.$('[data-form="watch-game"]'))) report.push({ label, axe: [], extra: [{ kind: 'text', name: 'the one-game link sheet did not open', px: 0 }] });
    else {
      await audit(page, label, report, '.sheet');
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(250);
        const over = await page.evaluate(() => [...document.querySelectorAll('.sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `${label}: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
    }
    await ctx.close();
  }
}
{ // The scoring screen of a game shared from a club phone: Link a watch lives in the Share sheet, not the court net (stubbed club, nothing is sent).
  for (const colorScheme of ['light', 'dark']) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); } catch {} });
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.click('[data-act="new-open"]'); await sleep(300);
    for (const [i, n] of ['Ana', 'Ben', 'Cy', 'Di'].entries()) await page.type(`#name-${i >> 1}-${i & 1}`, n);
    await page.click('[data-act="start"]'); await sleep(400);
    await page.evaluate(() => { club = { code: 'ABC123', name: 'Check club' }; live.shared = true; live.id = 'live-1'; renderCourt(); });
    if (await page.$('.net [data-act="watch-court"]')) report.push({ label: `court net without watch button (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'Link a watch should not be inside .net', px: 0 }] });
    else await audit(page, `court without watch chip (${colorScheme})`, report, '.court');
    await page.click('.court [data-act="club-share"]'); await sleep(250);
    if (!(await page.$('#sheet3 [data-act="watch-court"]'))) report.push({ label: `court share sheet with watch button (${colorScheme})`, axe: [], extra: [{ kind: 'text', name: 'the Link a watch button is missing from the Share sheet', px: 0 }] });
    else await audit(page, `court share sheet with watch button (${colorScheme})`, report, '#sheet3');
    await ctx.close();
  }
}
{ // Link a watch from the court of a game with no club: the sheet that asks first, the choice once it is shared, and an event match (nothing is sent).
  for (const colorScheme of ['light', 'dark']) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); } catch {} });
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.click('[data-act="new-open"]'); await sleep(300);
    for (const [i, n] of ['Ana', 'Ben', 'Cy', 'Di'].entries()) await page.type(`#name-${i >> 1}-${i & 1}`, n);
    await page.click('[data-act="start"]'); await sleep(400);
    const states = [['no club, not shared', () => {}, '[data-act="watch-share"]'], ['shared: scan or code', () => { live.room = 'ABCDEF'; live.shared = true; live.id = 'live-1'; }, '[data-act="watch-court-scan"]'], ['event match', () => { live.room = null; live.shared = false; live.event = { id: 'e1', name: 'Spring ladder' }; }, '[data-act="club-close"]']];
    for (const [name, set, want] of states) {
      await page.evaluate(set); await page.evaluate(() => { clubSheet = null; renderClub(); renderCourt(); }); await sleep(150);
      await page.click('.court [data-act="club-share"]'); await sleep(200);
      await page.click('#sheet3 [data-act="watch-court"]'); await sleep(250);
      const label = `court watch sheet, ${name} (${colorScheme})`;
      if (!(await page.$('#sheet3 ' + want))) report.push({ label, axe: [], extra: [{ kind: 'text', name: 'the sheet did not show ' + want, px: 0 }] });
      else await audit(page, label, report, '#sheet3');
    }
    await ctx.close();
  }
}
{ // Joined club sheet (plain member and organizer): three groups, headings, targets, contrast and reflow (stubbed club, nothing is sent).
  for (const [mode, opt] of states) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: opt.colorScheme }]);
    await page.evaluateOnNewDocument(o => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); if (o) localStorage.setItem('pb.display', JSON.stringify({ outdoor: 1, large: 1 })); } catch {} }, opt.outdoor);
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.evaluate(() => {
      club = { code: 'K7P2QX', name: 'Preview Club', hasPin: true };
      clubs = [{ code: 'K7P2QX', name: 'Preview Club' }];
      me[club.code] = { name: 'Ana', token: 't'.repeat(48) };
      delete owners[club.code]; delete pins[club.code];
      clubData = { code: 'K7P2QX', games: [], deleted: [], roster: ['Ana', 'Ben', 'Cy', 'Di'], nights: [{ id: 'n1', title: 'Friday open play', startsAt: Date.now() + 864e5, status: 'open', counts: { in: 4, maybe: 1, out: 0 } }] };
      clubSheet = { view: 'club' }; renderClub();
    });
    await sleep(300);
    await audit(page, `${mode}: club sheet (member)`, report, '#sheet3 .sheet');
    await page.evaluate(() => { owners[club.code] = 'a'.repeat(48); clubSheet = { view: 'club' }; renderClub(); });
    await sleep(300);
    await audit(page, `${mode}: club sheet (organizer)`, report, '#sheet3 .sheet');
    if (mode === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('#sheet3 .sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName.toLowerCase() + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `club sheet: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
    }
    await ctx.close();
  }
}
{ // Court theme swatch picker inside You -> Display and sound: keyboard activation, live preview, aria-pressed, 44 px targets, axe, and reflow.
  const expectMeta = { light: '#F1F4F9', dark: '#090E18', outdoor: '#000000' };
  for (const [mode, opt] of states) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: opt.colorScheme }]);
    await page.evaluateOnNewDocument(o => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); if (o) localStorage.setItem('pb.display', JSON.stringify({ outdoor: 1, large: 1 })); } catch {} }, opt.outdoor);
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.click('[data-act="me-open"]'); await sleep(250);
    await page.click('[data-act="settings-open"]'); await sleep(300);
    await audit(page, `${mode}: settings sheet & theme picker (green)`, report, '#sheet9 .sheet');
    const init = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#sheet9 [data-palette-pick]')];
      return {
        count: btns.length,
        labels: btns.map(b => b.textContent.trim()),
        greenPressed: btns.find(b => b.dataset.palettePick === 'green')?.getAttribute('aria-pressed'),
        hasAttr: document.documentElement.hasAttribute('data-palette')
      };
    });
    if (init.count !== 6 || init.greenPressed !== 'true' || init.hasAttr || init.labels.some(l => !l)) {
      report.push({ label: `${mode}: theme picker initial state`, axe: [], extra: [{ kind: 'text', name: 'bad initial state: ' + JSON.stringify(init), px: 0 }] });
    }
    // Keyboard: focus Court Green, Tab to Court Blue, press Enter; then Tab to Clay Red, press Space.
    await page.focus('#sheet9 [data-palette-pick="green"]');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await sleep(200);
    const blue = await page.evaluate(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      pressed: document.querySelector('#sheet9 [data-palette-pick="blue"]')?.getAttribute('aria-pressed'),
      focused: document.activeElement?.dataset?.palettePick || '',
      themeColor: document.querySelector('meta[name=theme-color]')?.content || '',
      live: document.getElementById('a11y-live')?.textContent || '',
      youSub: document.querySelector('#sheet3 [data-act="settings-open"] small')?.textContent || ''
    }));
    if (blue.palette !== 'blue' || blue.pressed !== 'true' || blue.focused !== 'blue' || blue.themeColor !== expectMeta[mode] || !/Court Blue/.test(blue.live) || !/Court Blue/.test(blue.youSub)) {
      report.push({ label: `${mode}: theme picker keyboard (Court Blue)`, axe: [], extra: [{ kind: 'text', name: 'keyboard check failed: ' + JSON.stringify(blue), px: 0 }] });
    }
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await sleep(200);
    const clay = await page.evaluate(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      pressed: document.querySelector('#sheet9 [data-palette-pick="clay"]')?.getAttribute('aria-pressed'),
      focused: document.activeElement?.dataset?.palettePick || ''
    }));
    if (clay.palette !== 'clay' || clay.pressed !== 'true' || clay.focused !== 'clay') {
      report.push({ label: `${mode}: theme picker keyboard (Clay Red)`, axe: [], extra: [{ kind: 'text', name: 'Space key check failed: ' + JSON.stringify(clay), px: 0 }] });
    }
    await audit(page, `${mode}: settings sheet & theme picker (clay)`, report, '#sheet9 .sheet');
    if (mode === 'light') {
      for (const w of [320, 195]) {
        await page.setViewport({ width: w, height: 700, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200);
        const over = await page.evaluate(() => [...document.querySelectorAll('#sheet9 .sheet *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.tagName.toLowerCase() + '.' + e.className).slice(0, 3));
        if (over.length) report.push({ label: `settings sheet theme picker: reflow at ${w}px`, axe: [], extra: over.map(n => ({ kind: 'text', name: 'overflows sideways: ' + n, px: 0 })) });
      }
    }
    await ctx.close();
  }
}
{ // Saved locations: the organizer's list and form, the game night picker and the Events tab with the place link and the filter (stubbed club, nothing is sent).
  for (const colorScheme of ['light', 'dark']) {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('pb.tutorialSeen', 'true'); localStorage.setItem('pb.newsSeen', '"2026-11-29"'); } catch {} });
    await page.goto(base, { waitUntil: 'networkidle0' }); await sleep(400);
    await page.evaluate(() => {
      club = { code: 'K7P2QX', name: 'Preview Club', hasPin: true };
      clubs = [{ code: 'K7P2QX', name: 'Preview Club' }];
      owners[club.code] = 'a'.repeat(48);
      const place = (n, name, extra) => Object.assign({ id: 'loc-' + String(n).repeat(12), name, address: '', mapUrl: '', lat: null, lng: null, courts: null, note: '', isDefault: false, archived: false }, extra);
      const riverside = place(1, 'Riverside Courts', { address: '12 Park Road, Springfield', courts: 4, note: 'Free parking behind the gym', isDefault: true });
      const dome = place(2, 'Dome', { lat: 40.7128, lng: -74.006, courts: 2 }), old = place(3, 'Old hall', { archived: true });
      clubData = { code: 'K7P2QX', games: [], deleted: [], roster: ['Ana', 'Ben', 'Cy', 'Di'], locations: [riverside, dome, old],
        nights: [{ id: 'n1', title: 'Friday open play', startsAt: Date.now() + 864e5, status: 'open', counts: { in: 4, maybe: 1, out: 0 }, rsvps: { in: ['Ana'], maybe: [], out: [] }, location: 'Riverside Courts, 12 Park Road, Springfield', locationId: riverside.id, locationText: '' }] };
      evSummary = [{ id: 'e1', name: 'Friday round robin', format: 'roundrobin', partners: 'rotating', status: 'live', players: 4, courts: 1, round: 1, roundsPlanned: 3, locationId: dome.id }];
      clubSheet = { view: 'locations', from: 'club', error: '', msg: '', busy: false }; renderClub();
    });
    await sleep(300);
    await audit(page, `locations list (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { locAct('new', {}); }); await sleep(250);
    await audit(page, `location form (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { const g = geoState(clubSheet.draft); clubSheet.draft.address = '12 Park Road'; Object.assign(g, { status: 'hits', hits: [{ label: '12 Park Road, Springfield, State, 12345, United States', lat: 40.712776, lng: -74.005974 }, { label: 'Riverside Park, Springfield', lat: 40.7, lng: -74 }] }); renderClub(); }); await sleep(250);
    await audit(page, `location form: Check address matches (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { geoPick('sheet', 0); }); await sleep(250);
    await audit(page, `location form: address verified on OpenStreetMap (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { clubSheet = null; renderClub(); gnFormOpen(null); }); await sleep(250);
    await audit(page, `game night form with location picker (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { clubSheet.draft.placeNew = true; renderClub(); }); await sleep(250);
    await audit(page, `game night form with a new place: Name, Address, Save (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { Object.assign(geoState(clubSheet.draft), { status: 'error', msg: 'OpenStreetMap is busy right now. Wait a minute and try again, or keep the address as typed.' }); renderClub(); }); await sleep(250);
    await audit(page, `new place: Check address error (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { Object.assign(geoState(clubSheet.draft), { status: 'none', msg: '' }); renderClub(); }); await sleep(250);
    await audit(page, `new place: Check address, no match (${colorScheme})`, report, '#sheet3 .sheet');
    await page.evaluate(() => { clubSheet = null; renderClub(); evScreen = { view: 'new', list: null, error: '', form: Object.assign(evNewForm(), { placeNew: true, players: ['Ana', 'Ben', 'Cy', 'Di'] }) }; renderEvents(true); }); await sleep(250);
    await audit(page, `new event form with a new place (${colorScheme})`, report, '#events .loc-new'); // just the new fields: the rest of that form is audited by its own states
    await page.evaluate(() => { evScreen = null; renderEvents(true); }); await sleep(150);
    await page.evaluate(() => { clubSheet = null; renderClub(); tab = 'events'; evTab.code = club.code; evTab.at = Date.now(); evTab.leagues = [{ id: 'l1', kind: 'league', name: 'Winter league', season: 'Season 1', mode: 'singles', status: 'live', entries: 4, divisions: 1, played: 0, matches: 6, locationId: 'loc-' + '1'.repeat(12) }]; render(); }); await sleep(300);
    await audit(page, `Events tab with places and filter (${colorScheme})`, report, 'main');
    await page.evaluate(() => { evScreen = { view: 'detail', id: 'e1', event: { id: 'e1', name: 'Friday round robin', format: 'roundrobin', partners: 'rotating', status: 'live', players: ['Ana', 'Ben', 'Cy', 'Di'], courts: 1, target: 11, scoring: 'sideout', winBy: 2, rounds: [], roundsPlanned: 3, locationId: 'loc-' + '2'.repeat(12), standings: [] }, error: '' }; document.querySelector('.ev-screen')?.remove(); const w = document.createElement('div'); w.innerHTML = locDetailHTML('event-set', 'loc-' + '2'.repeat(12), true); w.id = 'loc-detail'; document.body.appendChild(w); }); await sleep(150);
    await audit(page, `event place card with picker (${colorScheme})`, report, '#loc-detail');
    await ctx.close();
  }
}
await browser.close(); srv.kill();
let bad = 0;
for (const r of report) {
  console.log(`\n== ${r.label}`);
  for (const v of r.axe) { bad++; console.log(`  axe ${v.impact} ${v.id} x${v.n}`); v.ex.forEach(e => console.log('     ' + e)); }
  const t = r.extra.filter(e => e.kind === 'target'), x = r.extra.filter(e => e.kind === 'text');
  bad += t.length + x.length;
  t.forEach(e => console.log(`  target ${e.w}x${e.h} ${e.name}`)); x.forEach(e => console.log(e.px ? `  text ${e.px}px ${e.name}` : `  ${e.name}`));
  if (!r.axe.length && !r.extra.length) console.log('  clean');
}
process.exit(bad ? 1 : 0);
