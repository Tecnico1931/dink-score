import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newChallenge, verifyRegistration, verifyAssertion, creationOptions, requestOptions, resolveRp, providerForAaguid } from '../api/_webauthn.js';
import { makeAuthenticator } from '../tools/fake-authenticator.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rpId = 'dinkscore.example', origin = 'https://dinkscore.example';
const setup = async o => {
  const a = makeAuthenticator({ rpId, origin, ...o });
  const ch = newChallenge();
  const reg = await verifyRegistration({ credential: a.create(ch), challenge: ch, origin, rpId });
  return { a, ch, reg };
};

test('registration returns credential id, COSE key, counter, and AAGUID provider hint', async () => {
  const { a, reg } = await setup({ aaguid: 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd', backedUp: true });
  assert.equal(reg.credId, a.id);
  assert.ok(reg.publicKey.startsWith('cose:'));
  assert.equal(reg.alg, -7);
  assert.equal(reg.signCount, 0);
  assert.deepEqual(reg.transports, ['internal']);
  assert.equal(reg.aaguid, 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd');
  assert.equal(reg.provider, 'iCloud Keychain');
  assert.equal(reg.backedUp, true);
  assert.equal(providerForAaguid('00000000-0000-0000-0000-000000000000'), 'Passkey');
  assert.equal(providerForAaguid('ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4'), 'Google Password Manager');
});

test('registration is refused for wrong challenge, origin, RP ID, ceremony type, or missing user presence', async () => {
  const a = makeAuthenticator({ rpId, origin }), ch = newChallenge();
  const bad = (cred, args = {}) => assert.rejects(() => verifyRegistration({ credential: cred, challenge: ch, origin, rpId, ...args }));
  await bad(a.create(ch), { challenge: newChallenge() });
  await bad(a.create(ch, { origin: 'https://evil.example' }));
  await bad(a.create(ch, { rpId: 'evil.example' }));
  await bad(makeAuthenticator({ rpId, origin, up: false }).create(ch));
  await bad({ ...a.create(ch), id: 'AAAA' }); // credential id must match the one in the attested data
  await bad({ ...a.create(ch), type: 'password' });
  await bad(null);
});

test('registration and assertion accept uv:false when options specify userVerification: "preferred"', async () => {
  const a = makeAuthenticator({ rpId, origin, uv: false, up: true }), ch = newChallenge();
  const reg = await verifyRegistration({ credential: a.create(ch), challenge: ch, origin, rpId });
  assert.equal(reg.credId, a.id);
  const ch2 = newChallenge();
  const out = await verifyAssertion({ credential: a.get(ch2), challenge: ch2, origin, rpId, publicKey: reg.publicKey, alg: reg.alg, signCount: 0 });
  assert.equal(out.userVerified, false);
});

test('registration is refused for unsupported or invalid keys', async () => {
  const ch = newChallenge(), a = makeAuthenticator({ rpId, origin }), cred = a.create(ch);
  const att = Buffer.from(cred.response.attestationObject, 'base64url');
  const flipped = Buffer.from(att); flipped[flipped.length - 3] ^= 0xff; // corrupt the public key's y coordinate
  await assert.rejects(() => verifyRegistration({ credential: { ...cred, response: { ...cred.response, attestationObject: flipped.toString('base64url') } }, challenge: ch, origin, rpId }));
});

test('a good assertion verifies (both COSE and legacy SPKI keys) and the counter must move forward', async () => {
  const { a, reg } = await setup();
  const ch = newChallenge();
  const out = await verifyAssertion({ credential: a.get(ch, { userHandle: 'acct1' }), challenge: ch, origin, rpId, publicKey: reg.publicKey, alg: reg.alg, signCount: reg.signCount });
  assert.equal(out.signCount, 1);
  assert.equal(out.userHandle, 'acct1');
  // Legacy SPKI DER base64url key stored before @simplewebauthn/server migration still verifies seamlessly.
  const chLegacy = newChallenge();
  const outLegacy = await verifyAssertion({ credential: a.get(chLegacy), challenge: chLegacy, origin, rpId, spki: a.spki, alg: -7, signCount: 1 });
  assert.equal(outLegacy.signCount, 2);
  const ch2 = newChallenge();
  a.setCounter(0); // a cloned credential replaying an old counter
  await assert.rejects(() => verifyAssertion({ credential: a.get(ch2), challenge: ch2, origin, rpId, publicKey: reg.publicKey, alg: reg.alg, signCount: 5 }), /counter/);
});

test('authenticators that always report counter 0 still sign in', async () => {
  const { a, reg } = await setup(), ch = newChallenge();
  a.setCounter(-1); // get() increments first, so it sends 0
  const out = await verifyAssertion({ credential: a.get(ch), challenge: ch, origin, rpId, publicKey: reg.publicKey, alg: reg.alg, signCount: 0 });
  assert.equal(out.signCount, 0);
});

test('an assertion is refused for the wrong challenge, origin, RP ID, ceremony type, key or a tampered signature', async () => {
  const { a, reg } = await setup(), ch = newChallenge();
  const args = { challenge: ch, origin, rpId, publicKey: reg.publicKey, alg: reg.alg, signCount: 0 };
  await assert.rejects(() => verifyAssertion({ ...args, credential: a.get(ch), challenge: newChallenge() }));
  await assert.rejects(() => verifyAssertion({ ...args, credential: a.get(ch, { over: { origin: 'https://evil.example' } }) }));
  await assert.rejects(() => verifyAssertion({ ...args, credential: a.get(ch, { over: { rpId: 'evil.example' } }) }));
  await assert.rejects(() => verifyAssertion({ ...args, credential: a.get(ch, { over: { type: 'webauthn.create' } }) }));
  const other = await setup();
  await assert.rejects(() => verifyAssertion({ ...args, credential: other.a.get(ch) }));
  const c = a.get(ch), sig = Buffer.from(c.response.signature, 'base64url'); sig[sig.length - 1] ^= 1;
  await assert.rejects(() => verifyAssertion({ ...args, credential: { ...c, response: { ...c.response, signature: sig.toString('base64url') } } }));
});

test('options ask for discoverable passkeys with userVerification: "preferred" and no attestation', async () => {
  const c = await creationOptions({ rpId, rpName: 'x', userId: 'acct1', userName: 'Ana', challenge: 'test_challenge_123', excludeIds: ['k1'] });
  assert.equal(c.attestation, 'none');
  assert.equal(c.authenticatorSelection.userVerification, 'preferred');
  assert.equal(c.authenticatorSelection.residentKey, 'required');
  assert.deepEqual(c.excludeCredentials, [{ id: 'k1', type: 'public-key' }]);
  const r = await requestOptions({ rpId, challenge: 'test_challenge_123' });
  assert.equal(r.userVerification, 'preferred');
  assert.deepEqual(r.allowCredentials, []);
});

test('resolveRp: legacy single pair when WEBAUTHN_ORIGINS is unset', () => {
  const r = resolveRp({}, 'https://dinkscore.vercel.app');
  assert.deepEqual(r, { rpId: 'dinkscore.vercel.app', origin: 'https://dinkscore.vercel.app', legacyRpId: 'dinkscore.vercel.app' });
  assert.equal(resolveRp({}, 'https://dink.raulesantos.com'), null);
  assert.equal(resolveRp({}, undefined), null);
  const custom = { WEBAUTHN_RP_ID: 'example.test', WEBAUTHN_ORIGIN: 'https://app.example.test' };
  assert.equal(resolveRp(custom, 'https://app.example.test').rpId, 'example.test'); // parent-domain RP ID kept as today
  assert.equal(resolveRp(custom, 'https://example.test'), null);
});

test('resolveRp: allow-list gives each origin its own hostname as RP ID and refuses others', () => {
  const env = { WEBAUTHN_ORIGINS: ' https://dinkscore.vercel.app , https://dink.raulesantos.com/ ' };
  assert.equal(resolveRp(env, 'https://dinkscore.vercel.app').rpId, 'dinkscore.vercel.app');
  assert.equal(resolveRp(env, 'https://dink.raulesantos.com').rpId, 'dink.raulesantos.com');
  assert.equal(resolveRp(env, 'https://dink.raulesantos.com').legacyRpId, 'dinkscore.vercel.app'); // old passkeys stay on the old address
  for (const bad of ['https://evil.example', 'http://dink.raulesantos.com', 'https://dink.raulesantos.com.evil.example', '', undefined, null]) assert.equal(resolveRp(env, bad), null);
});

test('a credential made under one RP ID does not verify under another', async () => {
  const a = makeAuthenticator({ rpId: 'dinkscore.vercel.app', origin: 'https://dinkscore.vercel.app' }), ch = newChallenge();
  const reg = await verifyRegistration({ credential: a.create(ch), challenge: ch, origin: 'https://dinkscore.vercel.app', rpId: 'dinkscore.vercel.app' });
  const ch2 = newChallenge();
  await assert.rejects(() => verifyAssertion({ credential: a.get(ch2), challenge: ch2, origin: 'https://dink.raulesantos.com', rpId: 'dink.raulesantos.com', publicKey: reg.publicKey, alg: reg.alg, signCount: 0 }));
});

test('passkey-account.js uses getClientCapabilities, Signal API, Conditional UI, and identifier form attributes', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'app', 'passkey-account.js'), 'utf8');
  assert.match(src, /getClientCapabilities\(/);
  assert.match(src, /signalUnknownCredential\(/);
  assert.match(src, /signalAllAcceptedCredentials\(/);
  assert.match(src, /signalCurrentUserDetails\(/);
  assert.match(src, /mediation:\s*'conditional'/);
  assert.doesNotMatch(src, /window\.location\.hostname/);
  assert.match(src, /id="acct-email"[^>]*name="email"[^>]*autocorrect="off"[^>]*autocapitalize="none"[^>]*spellcheck="false"[^>]*enterkeyhint="send"/);
  assert.match(src, /id="acct-code"[^>]*name="code"[^>]*autocorrect="off"[^>]*spellcheck="false"[^>]*enterkeyhint="go"/);
});
