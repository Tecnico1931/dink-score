// Checks for #259: modernized JS patterns (replaceChildren, AbortSignal.timeout,
// toSorted/toReversed, structuredClone with node:vm safety, TextEncoder/TextDecoder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { iife, module as appModule, section } from './helpers/app.js';
import { compute as computeRatings } from '../rating-engine.js';
import { teamKey } from '../api/_events.js';
import { teamId } from '../api/_schedule.js';
import { linkStandingView } from '../api/_clublinks.js';
import { reportError } from '../api/_report.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const listJs = dir => fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.js')).map(f => `${dir}/${f}`);

const appSources = ['dink-score.html', 'bracket-public.html', 'rating-engine.js', 'pb-engine.js', ...listJs('src/app')];
const allSources = [...appSources, ...listJs('api')];

test('no legacy innerHTML empty-string clearing remains in app sources', () => {
  for (const rel of appSources) {
    assert.doesNotMatch(read(rel), /\.innerHTML\s*=\s*['"`]\s*['"`]/, `${rel} should use replaceChildren()`);
  }
});

test('closing sheets invokes replaceChildren() rather than innerHTML clearing', () => {
  let cleared = 0;
  const sheet2 = { innerHTML: '<div>open</div>', replaceChildren() { cleared++; this.innerHTML = ''; } };
  const { setSheet, closeSheet } = new Function(`${section('DIALOG')}\nreturn { setSheet, closeSheet };`)();
  const runLog = new Function(
    '$', 'esc', 'seg', 'setSheet', 'closeSheet', 'TEAM_COLOR', 'TEAM_NAME', 'ICON', 'rosterNames', 'chipsHTML', 'announce', 'setup', 'live', 'club', 'pickup', 'hasOrganizer', 'logForm',
    `${appModule('log-result')}\nreturn { renderLog };`
  );
  const { renderLog } = runLog($ => ($ === '#sheet2' ? sheet2 : null), String, () => '', setSheet, closeSheet, [], [], {}, () => [], () => '', () => {}, { mode: 'doubles', target: 11 }, null, null, null, () => false, null);
  renderLog();
  assert.equal(cleared, 1);
  assert.equal(sheet2.innerHTML, '');
});

test('no manual setTimeout abort fetch timeouts remain in app or api sources', () => {
  for (const rel of allSources) {
    assert.doesNotMatch(read(rel), /setTimeout\s*\([^)]*\.abort\(/, `${rel} should use AbortSignal.timeout()`);
  }
});

test('reportError attaches an AbortSignal.timeout(3000) signal to fetch', async () => {
  const realFetch = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  const timeouts = [];
  let seenSignal = null;
  AbortSignal.timeout = ms => { timeouts.push(ms); return realTimeout.call(AbortSignal, ms); };
  globalThis.fetch = async (_u, opts) => { seenSignal = opts.signal; return {}; };
  process.env.ERROR_REPORT_URL = 'https://sink.example/in';
  try {
    assert.equal(await reportError('server', { message: 'test' }), true);
    assert.deepEqual(timeouts, [3000]);
    assert.ok(seenSignal instanceof AbortSignal);
  } finally {
    globalThis.fetch = realFetch;
    AbortSignal.timeout = realTimeout;
    delete process.env.ERROR_REPORT_URL;
  }
});

test('club-sync api() uses AbortSignal.timeout(15000) and degrades cleanly if unavailable', async () => {
  const src = appModule('club-sync');
  const start = src.indexOf('const etags = new Map();');
  const end = src.indexOf('function queueOp(');
  assert.ok(start >= 0 && end > start);
  const snippet = src.slice(start, end);

  const calls = [];
  const makeApi = AS => new Function('fetch', 'AbortSignal', 'club', 'pins', 'store', `${snippet}\nreturn api;`)(
    async (u, opts) => { calls.push(opts); return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{"ok":true}' }; },
    AS, null, {}, { set() {} }
  );

  const timeouts = [];
  const fakeAS = { timeout(ms) { timeouts.push(ms); return AbortSignal.timeout(ms); } };
  await makeApi(fakeAS)('health');
  assert.deepEqual(timeouts, [15000]);
  assert.ok(calls[0].signal instanceof AbortSignal);

  await makeApi(undefined)('health');
  assert.equal(calls[1].signal, undefined);
});

test('no legacy .slice().sort() or .slice().reverse() defensive copies remain', () => {
  for (const rel of allSources) {
    assert.doesNotMatch(read(rel), /\.slice\(\s*\)\s*\.\s*(sort|reverse)\s*\(/, `${rel} should use toSorted()/toReversed()`);
  }
});

test('toSorted/toReversed helpers return sorted/reversed results without mutating inputs', () => {
  const players = ['Di', 'Ana'];
  assert.equal(teamKey(players), 'Ana|Di');
  assert.deepEqual(players, ['Di', 'Ana']);

  assert.equal(teamId(players), 'Ana & Di');
  assert.deepEqual(players, ['Di', 'Ana']);

  const games = [
    { id: 'g2', mode: 'singles', teams: [['Ana'], ['Ben']], score: [11, 5], winner: 0, endedAt: 2000 },
    { id: 'g1', mode: 'singles', teams: [['Ana'], ['Ben']], score: [7, 11], winner: 1, endedAt: 1000 }
  ];
  computeRatings(games);
  assert.deepEqual(games.map(g => g.id), ['g2', 'g1']);

  const rows = [
    { name: 'Ben', rating: 2.1, games: 5, wins: 3, provisional: true },
    { name: 'Ana', rating: 2.5, games: 10, wins: 7, provisional: false }
  ];
  const view = linkStandingView('doubles', [], rows);
  assert.equal(view.rows[0].name, 'Ana');
  assert.equal(rows[0].name, 'Ben');
});

test('PB deep-clones with structuredClone and remains safe in a bare node:vm sandbox', () => {
  const pbCode = iife('PB');
  // In a bare vm.runInNewContext sandbox, host global structuredClone is absent.
  const bareCtx = vm.createContext({});
  assert.equal(vm.runInContext('typeof structuredClone', bareCtx), 'undefined');
  const pbBare = vm.runInContext(`${pbCode}\nPB;`, bareCtx);
  const cfg = { mode: 'doubles', scoring: 'sideout', target: 11, winBy: 2, first: 0, teams: [['Ana', 'Ben'], ['Cy', 'Di']] };
  const g0 = pbBare.newGame(cfg);
  const g1 = pbBare.rally(g0, 0);
  assert.deepEqual([...g0.score], [0, 0]);
  assert.deepEqual([...g1.score], [1, 0]);
  cfg.teams[0][0] = 'Mutated';
  assert.equal(g0.cfg.teams[0][0], 'Ana');

  // With structuredClone provided, structuredClone is actually used.
  let cloneCalls = 0;
  const hostCtx = vm.createContext({ structuredClone: v => { cloneCalls++; return structuredClone(v); } });
  const pbHost = vm.runInContext(`${pbCode}\nPB;`, hostCtx);
  const h0 = pbHost.newGame({ mode: 'singles', scoring: 'rally', target: 11, winBy: 2, first: 0, teams: [['Ana'], ['Ben']] });
  pbHost.rally(h0, 1);
  assert.equal(cloneCalls, 2);
});

test('no deprecated unescape()/escape(atob()) UTF-8 hacks remain in app sources', () => {
  for (const rel of allSources) {
    assert.doesNotMatch(read(rel), /\bunescape\s*\(|\bescape\s*\(\s*atob\(/, `${rel} should use TextEncoder/TextDecoder`);
  }
});

test('github-pages-import round-trips multi-byte UTF-8 data with TextEncoder/TextDecoder', () => {
  const src = appModule('github-pages-import');
  const game = {
    id: 'utf8-game-1', mode: 'singles', teams: [['José Muñoz'], ['明美 🏓']],
    score: [11, 8], winner: 0, scoring: 'sideout', target: 11, winBy: 2,
    rallies: 19, startedAt: 1700000000000, endedAt: 1700000600000, logged: false
  };
  const lsData = new Map([
    ['pb.games', JSON.stringify([game])],
    ['pb.roster', JSON.stringify(['José Muñoz', '明美 🏓'])]
  ]);
  let redirectedTo = '';
  const runExport = new Function('location', 'localStorage', 'SITE_URL', 'store', 'history', src);
  assert.throws(() => runExport(
    { hostname: 'example.github.io', search: '', hash: '', pathname: '/', replace(u) { redirectedTo = u; } },
    { getItem: k => lsData.get(k) ?? null, setItem: (k, v) => lsData.set(k, v) },
    'https://dinkscore.example', { get: (_k, d) => d, set() {} }, { replaceState() {} }
  ), /has moved/);

  const hash = new URL(redirectedTo).hash;
  assert.ok(hash.startsWith('#import='), 'redirect carries #import= hash');

  const saved = {};
  const runImport = new Function('location', 'localStorage', 'SITE_URL', 'store', 'history', `${src}\nreturn importedCount;`);
  const count = runImport(
    { hostname: 'dinkscore.example', search: '', hash, pathname: '/', replace() {} },
    { getItem: () => null, setItem() {} },
    'https://dinkscore.example',
    { get: (k, d) => (k in saved ? saved[k] : d), set: (k, v) => { saved[k] = v; } },
    { replaceState() {} }
  );
  assert.equal(count, 1);
  assert.deepEqual(saved['pb.games'][0].teams, [['José Muñoz'], ['明美 🏓']]);
  assert.deepEqual(saved['pb.roster'], ['José Muñoz', '明美 🏓']);
});
