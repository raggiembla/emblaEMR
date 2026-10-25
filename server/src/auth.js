// Authentication and authorization for a regional API.
// Tokens come from the control plane. This API only checks them, with the control plane's public key (JWKS),
// and only accepts tenants whose data lives in this region.
import crypto from 'node:crypto';
import { permissionsFor } from '../../shared/config.js';
import { TokenError, bearer, verify } from '../../shared/jwt.js';
import { REGION, REGION_ID, REGION_TENANTS } from './region.js';

const CONTROL_URL = process.env.CONTROL_URL ?? 'http://localhost:4000';
let jwks = new Map();

export async function loadJwks() {
  const res = await fetch(`${CONTROL_URL}/.well-known/jwks.json`, { signal: AbortSignal.timeout(3000) });
  const { keys } = await res.json();
  jwks = new Map(keys.map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
}

/** Retries until the control plane is up. A key rotation is picked up by refetching on an unknown kid. */
export function startJwks() {
  loadJwks()
    .then(() => console.log(`Auth: ${jwks.size} signing key(s) from ${CONTROL_URL}`))
    .catch((e) => {
      console.log(`Auth: control plane not reachable yet (${e.cause?.code ?? e.message}); retrying in 5s`);
      setTimeout(startJwks, 5000);
    });
}

export function authenticate(req, res, next) {
  let claims;
  try {
    claims = verify(bearer(req), (kid) => jwks.get(kid));
  } catch (e) {
    if (e.message === 'Unknown signing key') loadJwks().catch(() => {});
    return res.status(401).json({ error: e instanceof TokenError ? e.message : 'Invalid token' });
  }
  // Data residency: a token for a tenant in another region is refused here, even though it is valid.
  if (claims.region !== REGION_ID || !REGION_TENANTS.some((t) => t.id === claims.tid)) {
    return res.status(421).json({ error: `This is the ${REGION.name} region. ${claims.tname}'s data is not stored here.` });
  }
  req.user = {
    id: claims.sub, email: claims.email, name: claims.name,
    tenantId: claims.tid, tenantName: claims.tname, roles: claims.roles, permissions: permissionsFor(claims.roles),
  };
  next();
}

export const can = (req, permission) => req.user?.permissions.includes(permission);

/** Middleware: the user needs at least one of the permissions. */
export const requirePermission = (...permissions) => (req, res, next) => {
  if (permissions.some((p) => can(req, p))) return next();
  res.status(403).json({ error: `Your role does not allow this (needs ${permissions.join(' or ')})` });
};
