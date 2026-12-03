import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import reportHandler from '../api/report.js';
import accountHandler from '../api/account.js';
import clubHandler from '../api/club.js';
import gamesHandler from '../api/games.js';
import liveHandler from '../api/live.js';
import { checkFetchSite, handler } from '../api/_db.js';
import { cleanReport, cleanUrl, parseReports } from '../api/_report.js';

const root = new URL('../', import.meta.url);
const read = f => fs.readFileSync(fileURLToPath(new URL(f, root)), 'utf8');

function mockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk = '') { body += chunk; },
    get text() { return body; },
    get json() { return body ? JSON.parse(body) : null; }
  };
}

function streamReq({ method = 'POST', url = '/api/report', headers = {}, rawBody }) {
  const s = Readable.from(rawBody == null ? [] : [Buffer.from(rawBody, 'utf8')]);
  s.method = method;
  s.url = url;
  s.headers = headers;
  return s;
}

test('vercel.json emits HSTS, popup-safe COOP, CORP, Reporting-Endpoints, CSP report-to, and Report-Only Trusted Types', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const globalIdx = vercel.headers.findIndex(h => h.source === '/(.*)');
  assert.ok(globalIdx >= 0, 'global /(.*) header rule must exist');
  const map = Object.fromEntries(vercel.headers[globalIdx].headers.map(h => [h.key, h.value]));

  assert.equal(map['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains');
  assert.equal(map['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups');
  assert.equal(map['Cross-Origin-Resource-Policy'], 'same-origin');
  assert.equal(map['Reporting-Endpoints'], 'csp-endpoint="/api/report"');

  const cspDirectives = map['Content-Security-Policy'].split(';').map(s => s.trim());
  assert.ok(cspDirectives.includes('report-to csp-endpoint'), 'CSP must include report-to csp-endpoint');

  assert.equal(
    map['Content-Security-Policy-Report-Only'],
    "require-trusted-types-for 'script'; report-to csp-endpoint"
  );

  // Shared result card PNGs must override CORP to cross-origin so external link unfurlers can fetch them.
  const cardIdx = vercel.headers.findIndex(h => h.source === '/r/:token/card.png' || h.source === '/r/(.*)/card.png');
  assert.ok(cardIdx > globalIdx, 'card.png CORP rule must appear after /(.*) so Vercel overrides same-origin');
  const cardMap = Object.fromEntries(vercel.headers[cardIdx].headers.map(h => [h.key, h.value]));
  assert.equal(cardMap['Cross-Origin-Resource-Policy'], 'cross-origin');
});

test('cleanUrl and parseReports handle Reporting API, legacy CSP, and client payloads while scrubbing tokens and queries', () => {
  assert.equal(cleanUrl('https://dink.example/b/SECRET123?club=ABC#frag'), 'https://dink.example/b/[token]');
  assert.equal(cleanUrl('https://dink.example/l/SECRET123'), 'https://dink.example/l/[token]');
  assert.equal(cleanUrl('https://dink.example/r/SECRET123/card.png?v=1'), 'https://dink.example/r/[token]/card.png');

  // Reporting API batch (application/reports+json) with Trusted Types sample containing user text
  const batch = [
    {
      type: 'csp-violation',
      url: 'https://dink.example/b/TOK999?club=ABC123',
      body: {
        documentURL: 'https://dink.example/b/TOK999?club=ABC123',
        disposition: 'report',
        effectiveDirective: 'require-trusted-types-for',
        blockedURL: 'trusted-types-sink',
        sourceFile: 'https://dink.example/index.html?x=1',
        lineNumber: 42,
        columnNumber: 7,
        sample: 'Element innerHTML|<div>Private Player Name</div>'
      }
    }
  ];
  const parsed = parseReports(batch, 'application/reports+json');
  assert.equal(parsed.length, 1);
  const cleaned = cleanReport(parsed[0].kind, parsed[0].raw);
  assert.equal(cleaned.kind, 'csp');
  assert.equal(cleaned.page, 'https://dink.example/b/[token]');
  assert.equal(cleaned.source, 'https://dink.example/index.html');
  assert.equal(cleaned.line, 42);
  assert.equal(cleaned.col, 7);
  assert.match(cleaned.message, /require-trusted-types-for/);
  assert.match(cleaned.message, /sink=Element innerHTML/);
  assert.ok(!/TOK999|ABC123|Private Player Name/.test(JSON.stringify(cleaned)), 'must not leak tokens, club codes, or DOM snippets');

  // Batch size is capped so one POST cannot flood the reporting sink
  const huge = Array.from({ length: 20 }, (_, i) => ({ type: 'csp-violation', body: { effectiveDirective: 'script-src', lineNumber: i } }));
  assert.equal(parseReports(huge, 'application/reports+json').length, 5);

  // Legacy CSP report (application/csp-report)
  const legacy = {
    'csp-report': {
      'document-uri': 'https://dink.example/r/SHARE_TOK?foo=1',
      'violated-directive': 'script-src-elem',
      'blocked-uri': 'https://evil.example/x.js?secret=42',
      'source-file': 'https://dink.example/r/SHARE_TOK?bar=2',
      'line-number': 11,
      'column-number': 3
    }
  };
  const legacyParsed = parseReports(legacy, 'application/csp-report');
  assert.equal(legacyParsed.length, 1);
  const legacyClean = cleanReport(legacyParsed[0].kind, legacyParsed[0].raw);
  assert.equal(legacyClean.kind, 'csp');
  assert.equal(legacyClean.page, 'https://dink.example/r/[token]');
  assert.equal(legacyClean.source, 'https://dink.example/r/[token]');
  assert.match(legacyClean.message, /script-src-elem/);
  assert.match(legacyClean.message, /blocked=https:\/\/evil\.example\/x\.js/);
  assert.ok(!/SHARE_TOK|secret=42|foo=1/.test(JSON.stringify(legacyClean)));

  // Standard client report stays kind: 'client'
  const clientParsed = parseReports({ message: 'TypeError', page: '/?club=ZZZ' }, 'application/json');
  assert.equal(clientParsed[0].kind, 'client');
});

test('api/report.js accepts Reporting API and legacy CSP payloads, scrubs tokens, respects reportingOn and rate limits, and returns 204', async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return {}; };

  try {
    // 1. When ERROR_REPORT_URL is unset, returns 204 and forwards nothing
    delete process.env.ERROR_REPORT_URL;
    const resOff = mockRes();
    await reportHandler(streamReq({
      headers: { 'content-type': 'application/reports+json', 'x-real-ip': '203.0.113.10' },
      rawBody: JSON.stringify([{ type: 'csp-violation', body: { effectiveDirective: 'script-src' } }])
    }), resOff);
    assert.equal(resOff.statusCode, 204);
    assert.equal(sent.length, 0);

    // 2. When ERROR_REPORT_URL is set, forwards cleaned Reporting API payload (even with Sec-Fetch-Site: cross-site)
    process.env.ERROR_REPORT_URL = 'https://sink.example/reports';
    const resApi = mockRes();
    await reportHandler(streamReq({
      headers: {
        'content-type': 'application/reports+json',
        'sec-fetch-site': 'cross-site',
        'x-real-ip': '203.0.113.11'
      },
      rawBody: JSON.stringify([{
        type: 'csp-violation',
        url: 'https://dink.example/l/LEAGUE_SECRET?club=QWE123',
        body: {
          documentURL: 'https://dink.example/l/LEAGUE_SECRET?club=QWE123',
          disposition: 'report',
          effectiveDirective: 'require-trusted-types-for',
          blockedURL: 'trusted-types-sink',
          sourceFile: 'https://dink.example/index.html?v=9',
          lineNumber: 99,
          columnNumber: 2,
          sample: 'Element innerHTML|<p>Secret</p>'
        }
      }])
    }), resApi);
    assert.equal(resApi.statusCode, 204);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.kind, 'csp');
    assert.equal(sent[0].body.page, 'https://dink.example/l/[token]');
    assert.equal(sent[0].body.source, 'https://dink.example/index.html');
    assert.ok(!/LEAGUE_SECRET|QWE123|<p>Secret/.test(JSON.stringify(sent[0].body)));

    // 3. Accepts legacy application/csp-report payload (also when req.body is a Buffer)
    const resLegacy = mockRes();
    await reportHandler({
      method: 'POST',
      url: '/api/report',
      headers: { 'content-type': 'application/csp-report', 'x-real-ip': '203.0.113.12' },
      body: Buffer.from(JSON.stringify({
        'csp-report': {
          'document-uri': 'https://dink.example/b/BRACKET_TOK?x=1',
          'effective-directive': 'img-src',
          'blocked-uri': 'http://insecure.example/a.png?k=1',
          'source-file': 'https://dink.example/b/BRACKET_TOK',
          'line-number': 5,
          'column-number': 1
        }
      }), 'utf8')
    }, resLegacy);
    assert.equal(resLegacy.statusCode, 204);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].body.kind, 'csp');
    assert.equal(sent[1].body.page, 'https://dink.example/b/[token]');
    assert.ok(!/BRACKET_TOK|k=1/.test(JSON.stringify(sent[1].body)));

    // 4. Respects per-IP rate limit (10/min): 11th request from same IP returns 204 without forwarding
    const before = sent.length;
    for (let i = 0; i < 12; i++) {
      const r = mockRes();
      await reportHandler({
        method: 'POST',
        url: '/api/report',
        headers: { 'content-type': 'application/reports+json', 'x-real-ip': '203.0.113.13' },
        body: [{ type: 'csp-violation', body: { effectiveDirective: 'script-src' } }]
      }, r);
      assert.equal(r.statusCode, 204);
    }
    assert.equal(sent.length - before, 10, 'rate limit caps forwarding at 10 reports per minute per IP');

    // 5. Rejects non-POST with 405
    const resGet = mockRes();
    await reportHandler({ method: 'GET', url: '/api/report', headers: {} }, resGet);
    assert.equal(resGet.statusCode, 405);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.ERROR_REPORT_URL;
  }
});

test('Fetch Metadata check refuses Sec-Fetch-Site: cross-site on mutating methods and allows safe/non-browser requests', async () => {
  // Pure helper checks
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.throws(
      () => checkFetchSite({ method, headers: { 'sec-fetch-site': 'cross-site' } }),
      err => err.status === 403,
      `${method} cross-site must throw 403`
    );
    assert.throws(
      () => checkFetchSite({ method, headers: { 'Sec-Fetch-Site': ' Cross-Site ' } }),
      err => err.status === 403,
      `${method} mixed-case cross-site must throw 403`
    );
    for (const site of ['same-origin', 'same-site', 'none']) {
      assert.doesNotThrow(() => checkFetchSite({ method, headers: { 'sec-fetch-site': site } }), `${method} ${site} allowed`);
    }
    assert.doesNotThrow(() => checkFetchSite({ method, headers: {} }), `${method} without Sec-Fetch-Site (Apple Watch/curl) allowed`);
  }

  // Read-only methods are allowed even when cross-site
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    assert.doesNotThrow(() => checkFetchSite({ method, headers: { 'sec-fetch-site': 'cross-site' } }), `${method} cross-site allowed`);
  }

  // Wrapped handler() rejects cross-site mutations with HTTP 403 before touching DB or running route body
  let called = false;
  const wrapped = handler(async () => { called = true; });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = mockRes();
    await wrapped({ method, headers: { 'sec-fetch-site': 'cross-site' } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(called, false);
  }

  // Real mutating API route exports refuse cross-site mutations immediately with 403
  for (const [name, route] of [['account', accountHandler], ['club', clubHandler], ['games', gamesHandler], ['live', liveHandler]]) {
    const res = mockRes();
    await route({ method: 'POST', url: `/api/${name}`, headers: { 'sec-fetch-site': 'cross-site' }, body: {} }, res);
    assert.equal(res.statusCode, 403, `/api/${name} must refuse cross-site POST with 403`);
  }
});
