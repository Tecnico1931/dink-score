import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('index.html places <title>, viewport-fit-sides meta, font links, and app stylesheet strictly inside <head>', () => {
  const html = read('index.html');
  const headEnd = html.indexOf('</head>');
  const bodyStart = html.indexOf('<body>');
  assert.ok(headEnd > 0 && bodyStart > headEnd, 'index.html has valid <head> before <body>');
  const head = html.slice(0, headEnd);
  const body = html.slice(bodyStart);

  for (const tag of [
    '<title>Dink Score</title>',
    '<meta name="claude:viewport-fit-sides" content="cover">',
    '<link rel="preload" href="/fonts/bricolage-grotesque-latin.woff2" as="font" type="font/woff2" crossorigin>',
    '<link rel="stylesheet" href="/fonts/fonts.css">',
    '<link rel="stylesheet" href="app.css">',
    '<script defer src="app.js"></script>'
  ]) {
    assert.ok(head.includes(tag), `missing in <head>: ${tag}`);
    assert.ok(!body.includes(tag), `must not appear in <body>: ${tag}`);
  }
  assert.ok(!/<(?:title|meta|link|style)\b/i.test(body), '<body> contains no head metadata or inline <style>');
  assert.ok(!/<script\b/i.test(body), '<body> contains no inline or external <script> tags');
});

test('/analytics.js is deferred (non-blocking) and ordered before /_vercel/insights/script.js on every page', () => {
  const files = ['index.html', 'b.html', 'l.html', 'build.cjs', 'bracket-public.html', 'league-public.html', 'api/_result.js'];
  for (const f of files) {
    const src = read(f);
    assert.match(src, /<script\s+defer\s+src="\/analytics\.js"><\/script>/, `${f} must load /analytics.js with defer`);
    assert.doesNotMatch(src, /<script\s+src="\/analytics\.js">/, `${f} must not load /analytics.js synchronously`);
    const a = src.indexOf('src="/analytics.js"');
    const b = src.indexOf('src="/_vercel/insights/script.js"');
    assert.ok(a > -1 && b > a, `${f} must keep /analytics.js before /_vercel/insights/script.js`);
  }
});

test('index.html is code-split into external app.css, app.js, and dynamically imported ES module chunks', () => {
  const html = read('index.html');
  assert.ok(html.length < 20_000, `index.html should be a small shell (< 20 KB), got ${html.length} bytes`);

  const css = read('app.css');
  assert.ok(css.length > 100_000, 'app.css contains the extracted app stylesheet');

  const appJs = read('app.js');
  assert.match(appJs, /import\('\.\/chunks\/' \+ name \+ '\.js'\)/, 'app.js loads secondary chunks via dynamic import()');

  const chunksDir = path.join(root, 'chunks');
  const chunkFiles = fs.readdirSync(chunksDir).filter(f => f.endsWith('.js')).sort();
  assert.ok(chunkFiles.length >= 10, `expected >= 10 ES module chunks, got ${chunkFiles.length}`);

  const sw = read('sw.js');
  let totalChunkBytes = 0;
  for (const f of chunkFiles) {
    const code = read('chunks/' + f);
    totalChunkBytes += code.length;
    assert.match(code, /\nexport \{ [^}]+ \};\s*$/, `chunks/${f} exports its public symbols as an ES module`);
    assert.doesNotMatch(code, /import\('\.\/(scan|sheet-import|dupr-export|ics)\.js'\)/, `chunks/${f} must rewrite root sub-imports to ../`);
    assert.ok(sw.includes(`'chunks/${f}'`), `sw.js SHELL must precache chunks/${f} for offline use`);
    const body = code.replace(/\nexport \{ [^}]+ \};\s*$/, '');
    assert.doesNotThrow(() => new Function("'use strict';\n" + body), `chunks/${f} must be valid strict-mode JS`);
  }
  assert.ok(totalChunkBytes > 300_000, `chunks/ should offload > 300 KB of secondary code, got ${totalChunkBytes} bytes`);
  assert.ok(sw.includes("'app.css'") && sw.includes("'app.js'"), 'sw.js SHELL precaches app.css and app.js');
});

test('vercel.json CSP hashes match the minimal inline scripts across index.html, b.html, and l.html', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const csp = vercel.headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  const scriptSrc = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src '));
  const indexInline = [...read('index.html').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(indexInline.length, 1, 'index.html only needs 1 inline script (the <head> FOUC display script)');

  const allInline = [...(read('index.html') + read('b.html') + read('l.html')).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  const expected = allInline.map(m => `'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  assert.equal(scriptSrc, `script-src 'self' ${expected.join(' ')}`);
});
