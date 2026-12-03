import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cookieOf, isSafeSessionOrigin, sessionAccount } from '../api/_session.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('identity.js auto-links claimed and organizer-approved names to a signed-in account', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'app', 'identity.js'), 'utf8');
  const claimBody = src.slice(src.indexOf('async function claimName('), src.indexOf('// An organizer renamed'));
  const askBody = src.slice(src.indexOf('async function askDone('), src.indexOf('async function claimName('));
  assert.match(claimBody, /acctAutoLink\(club\.code\)/, 'claimName should auto-link the claimed name when signed in');
  assert.match(askBody, /acctAutoLink\(club\.code\)/, 'askDone should auto-link an approved claim when signed in');
});

test('_session.js fast-paths with zero DB queries when no session cookie is present', async () => {
  let queried = false;
  const fakeSql = () => { queried = true; throw new Error('should not query'); };
  assert.equal(cookieOf({ headers: {} }), null);
  assert.equal(cookieOf({ headers: { cookie: 'other=1; __Host-dink_session=abc123; x=2' } }), 'abc123');
  assert.equal(await sessionAccount(fakeSql, { method: 'POST', headers: {} }), null);
  assert.equal(queried, false);
});

test('_session.js enforces origin and Sec-Fetch-Site checks for session cookies', () => {
  assert.equal(isSafeSessionOrigin({ method: 'GET', headers: {} }), true);
  assert.equal(isSafeSessionOrigin({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }), false);
  assert.equal(isSafeSessionOrigin({ method: 'POST', headers: {} }), false);
  assert.equal(isSafeSessionOrigin({ method: 'POST', headers: { origin: 'https://evil.example' } }), false);
  assert.equal(isSafeSessionOrigin({ method: 'POST', headers: { origin: 'https://dinkscore.vercel.app' } }), true);
  assert.equal(isSafeSessionOrigin({ method: 'POST', headers: { origin: 'https://dinkscore.vercel.app', 'sec-fetch-site': 'cross-site' } }), false);
});
