// WebAuthn (passkey) relying-party logic backed by @simplewebauthn/server (no hand-rolled FIDO2 crypto).
// Supports both COSE public keys (stored as "cose:<b64u>") and legacy SPKI DER base64url keys created before
// the migration, so existing production passkeys continue signing in without interruption.
import { createPublicKey, randomBytes } from 'node:crypto';
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse
} from '@simplewebauthn/server';
import { encodeCBOR, decodeCBOR } from '@levischuck/tiny-cbor';

export const b64u = buf => Buffer.from(buf).toString('base64url');
export const unb64u = s => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
  return Buffer.from(s, 'base64url');
};
export const newChallenge = () => b64u(randomBytes(32));
export const ALGS = [-7, -257, -8]; // ES256, RS256, EdDSA

// Curated AAGUID -> friendly passkey provider names (no external network lookups).
export const AAGUID_PROVIDERS = {
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
  '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
  '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
  '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
  '531126d6-e717-415c-9320-3d9aa6981239': 'Dashlane',
  'de503f9c-21a4-4f76-b4b7-558eb55c6f89': 'Keeper',
  '2fc0579f-8113-47ea-b116-bb5a8db9202a': 'YubiKey 5',
  'cb69481e-8ff7-4039-93ec-0a2729a154a8': 'YubiKey 5',
  'ee882879-721c-4913-9775-3dfcce97072a': 'YubiKey',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain (Managed)',
  '53414d53-554e-4700-0000-000000000000': 'Samsung Pass',
  '0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6': 'KeepassXC',
  '39a5647e-1853-446c-a1f6-a79bae9f5bc7': 'IDmelon',
  'b5397666-4885-aa6b-cebf-e52262a439a2': 'Chromium Browser',
  '17290f1e-c212-34d0-1423-365d729f09d9': 'Proton Pass'
};

export function providerForAaguid(aaguid) {
  const k = String(aaguid || '').toLowerCase();
  if (!k || k === '00000000-0000-0000-0000-000000000000') return 'Passkey';
  return AAGUID_PROVIDERS[k] || 'Passkey';
}

// Convert a legacy SPKI DER base64url key (from before @simplewebauthn/server) into COSE bytes on the fly.
function spkiToCose(spkiB64u, alg) {
  const key = createPublicKey({ key: unb64u(spkiB64u), format: 'der', type: 'spki' });
  const jwk = key.export({ format: 'jwk' });
  let map;
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') {
    map = new Map([[1, 2], [3, alg || -7], [-1, 1], [-2, unb64u(jwk.x)], [-3, unb64u(jwk.y)]]);
  } else if (jwk.kty === 'RSA') {
    map = new Map([[1, 3], [3, alg || -257], [-1, unb64u(jwk.n)], [-2, unb64u(jwk.e)]]);
  } else if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    map = new Map([[1, 1], [3, alg || -8], [-1, 6], [-2, unb64u(jwk.x)]]);
  } else {
    throw new Error('unsupported key type');
  }
  return new Uint8Array(encodeCBOR(map));
}

// Verify a COSE public key parses into a valid on-curve / >=2048-bit RSA key before storing it.
function validateCoseKey(coseBytes) {
  const cose = decodeCBOR(coseBytes);
  if (!(cose instanceof Map)) throw new Error('bad COSE key');
  const kty = cose.get(1), alg = cose.get(3);
  if (!ALGS.includes(alg)) throw new Error('unsupported key algorithm');
  let jwk;
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) };
  else if (kty === 3 && alg === -257) jwk = { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) };
  else if (kty === 1 && alg === -8 && cose.get(-1) === 6) jwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(cose.get(-2)) };
  else throw new Error('unsupported key type');
  const key = createPublicKey({ key: jwk, format: 'jwk' }); // throws on an off-curve point
  if (jwk.kty === 'RSA' && (key.asymmetricKeyDetails.modulusLength || 0) < 2048) throw new Error('RSA key too small');
  return alg;
}

export function decodeStoredPublicKey(stored, alg) {
  const s = String(stored || '');
  if (s.startsWith('cose:')) return new Uint8Array(unb64u(s.slice(5)));
  return spkiToCose(s, alg);
}

const VALID_TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']);

export async function verifyRegistration({ credential, challenge, origin, rpId }) {
  const r = credential && credential.response;
  if (!r || credential.type !== 'public-key' || typeof credential.id !== 'string') throw new Error('bad credential');
  const transports = Array.isArray(r.transports) ? r.transports.filter(t => VALID_TRANSPORTS.has(t)) : [];
  const response = {
    id: credential.id,
    rawId: credential.rawId || credential.id,
    type: 'public-key',
    clientExtensionResults: credential.clientExtensionResults || {},
    response: {
      clientDataJSON: r.clientDataJSON,
      attestationObject: r.attestationObject,
      transports
    }
  };
  // Registration options specify userVerification: "preferred", so server verification sets requireUserVerification: false.
  const out = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    requireUserPresence: true,
    requireUserVerification: false
  });
  if (!out.verified || !out.registrationInfo) throw new Error('registration not verified');
  const info = out.registrationInfo;
  if (info.credential.id !== credential.id) throw new Error('credential id mismatch');
  const alg = validateCoseKey(info.credential.publicKey);
  const aaguid = info.aaguid || null;
  return {
    credId: info.credential.id,
    publicKey: 'cose:' + b64u(info.credential.publicKey),
    spki: 'cose:' + b64u(info.credential.publicKey), // kept alias for callers/tests
    alg,
    signCount: info.credential.counter,
    transports: info.credential.transports || transports,
    backedUp: !!info.credentialBackedUp,
    deviceType: info.credentialDeviceType || 'singleDevice',
    aaguid,
    provider: providerForAaguid(aaguid)
  };
}

export async function verifyAssertion({ credential, challenge, origin, rpId, spki, publicKey, alg, signCount }) {
  const r = credential && credential.response;
  if (!r || credential.type !== 'public-key' || typeof credential.id !== 'string') throw new Error('bad credential');
  const storedKey = decodeStoredPublicKey(publicKey || spki, alg);
  const response = {
    id: credential.id,
    rawId: credential.rawId || credential.id,
    type: 'public-key',
    clientExtensionResults: credential.clientExtensionResults || {},
    response: {
      clientDataJSON: r.clientDataJSON,
      authenticatorData: r.authenticatorData,
      signature: r.signature,
      ...(r.userHandle ? { userHandle: r.userHandle } : {})
    }
  };
  const prevCounter = Number(signCount) || 0;
  // Request options specify userVerification: "preferred", so server verification sets requireUserVerification: false.
  const out = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    requireUserVerification: false,
    credential: {
      id: credential.id,
      publicKey: storedKey,
      counter: prevCounter
    }
  });
  if (!out.verified || !out.authenticationInfo) throw new Error('assertion not verified');
  const newCounter = out.authenticationInfo.newCounter;
  // Counter rollback defense: authenticators that maintain a counter only ever raise it. Many synced passkeys report 0 always.
  if ((newCounter !== 0 || prevCounter !== 0) && newCounter <= prevCounter) throw new Error('sign counter went backwards');
  return {
    signCount: newCounter,
    backedUp: !!out.authenticationInfo.credentialBackedUp,
    userVerified: !!out.authenticationInfo.userVerified,
    userHandle: r.userHandle ? unb64u(r.userHandle).toString('utf8') : null
  };
}

export async function creationOptions({ rpId, rpName, userId, userName, challenge, excludeIds = [] }) {
  const opts = await generateRegistrationOptions({
    rpName,
    rpID: rpId,
    userName,
    userDisplayName: userName,
    userID: Buffer.from(userId),
    challenge,
    timeout: 120000,
    attestationType: 'none',
    supportedAlgorithmIDs: ALGS,
    excludeCredentials: excludeIds.map(id => ({ id })),
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'preferred'
    }
  });
  // Ensure challenge stays exact base64url string generated by our caller (SimpleWebAuthn base64url-encodes string challenges!).
  opts.challenge = challenge;
  return opts;
}

export async function requestOptions({ rpId, challenge }) {
  const opts = await generateAuthenticationOptions({
    rpID: rpId,
    challenge,
    timeout: 120000,
    userVerification: 'preferred',
    allowCredentials: []
  });
  opts.challenge = challenge;
  return opts;
}

// Which RP ID and origin a request may use. WEBAUTHN_ORIGINS (comma-separated origins) is an allow-list: the request's Origin header must
// be in it and the RP ID is that origin's hostname. Unset, the single legacy pair applies exactly as before (WEBAUTHN_RP_ID / WEBAUTHN_ORIGIN).
// `legacyRpId` is what a passkey with no recorded RP ID was created under. Returns null when the origin is not allowed.
export function resolveRp(env, origin) {
  const legacyRpId = env.WEBAUTHN_RP_ID || 'dinkscore.vercel.app';
  const list = String(env.WEBAUTHN_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  if (!list.length) {
    const only = env.WEBAUTHN_ORIGIN || 'https://' + legacyRpId;
    return origin === only ? { rpId: legacyRpId, origin: only, legacyRpId } : null;
  }
  if (typeof origin !== 'string' || !list.includes(origin)) return null;
  try { return { rpId: new URL(origin).hostname, origin, legacyRpId }; } catch { return null; }
}
