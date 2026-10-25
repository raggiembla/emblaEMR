// Minimal JWT (RS256) with node:crypto. The control plane signs with its private key; regional APIs
// verify with the public key, which they fetch as a JWKS. Regions never hold a key that can mint tokens.
import crypto from 'node:crypto';

export const ISSUER = 'emblaemr-control';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

export function sign(payload, privateKey, kid, ttlSeconds) {
  const iat = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = b64url(JSON.stringify({ iss: ISSUER, iat, exp: iat + ttlSeconds, ...payload }));
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), privateKey);
  return `${header}.${body}.${b64url(signature)}`;
}

export class TokenError extends Error {}

/** Verifies signature, issuer and expiry. `keyFor(kid)` returns a KeyObject or undefined. */
export function verify(token, keyFor) {
  const parts = (token ?? '').split('.');
  if (parts.length !== 3) throw new TokenError('Malformed token');
  let header;
  let payload;
  try {
    header = decode(parts[0]);
    payload = decode(parts[1]);
  } catch {
    throw new TokenError('Malformed token');
  }
  if (header.alg !== 'RS256') throw new TokenError('Unsupported algorithm');
  const key = keyFor(header.kid);
  if (!key) throw new TokenError('Unknown signing key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new TokenError('Invalid signature');
  if (payload.iss !== ISSUER) throw new TokenError('Wrong issuer');
  if (payload.exp < Date.now() / 1000) throw new TokenError('Token expired');
  return payload;
}

export const bearer = (req) => req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
