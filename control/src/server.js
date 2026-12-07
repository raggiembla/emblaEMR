// Control plane: the global part of the SaaS. It holds no patient data.
//   - Identity: users, which clinics (tenants) they belong to, and their roles in each
//   - Tokens: signs short-lived JWTs (RS256) that say who you are, which tenant you are working in and
//     where that tenant's data lives. Publishes the public key as a JWKS for the regional APIs.
//   - Edge routing: forwards /api and /fhir to the regional API that holds the tenant's data,
//     like Azure Front Door in front of regional deployments.
//   - In production, also serves the built web app (web/dist).
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { REGIONS, ROLES, TENANTS, permissionsFor, tenantById } from '../../shared/config.js';
import { TokenError, bearer, sign, verify } from '../../shared/jwt.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.CONTROL_DATA ?? path.join(here, '..', 'data');
const PORT = Number(process.env.PORT ?? 4000);
const TOKEN_TTL = 8 * 3600;
const DEMO = process.env.DEMO !== 'false';
const WEB_DIST = path.join(here, '..', '..', 'web', 'dist');

fs.mkdirSync(DATA, { recursive: true });

// ---- Signing key. Generated on first start; in Azure it would live in Key Vault. ----

function loadKeys() {
  const file = path.join(DATA, 'jwt-private.pem');
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(file));
  const publicKey = crypto.createPublicKey(privateKey);
  const jwk = publicKey.export({ format: 'jwk' });
  const kid = crypto.createHash('sha256').update(jwk.n).digest('base64url').slice(0, 16);
  return { privateKey, publicKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' }, kid };
}
const keys = loadKeys();

// ---- Users and memberships ----

const db = new DatabaseSync(path.join(DATA, 'control.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memberships (
    user_id TEXT NOT NULL REFERENCES users(id), tenant_id TEXT NOT NULL, roles TEXT NOT NULL,
    PRIMARY KEY (user_id, tenant_id)
  );
  -- Sign-ins, successful or not. No patient data here, so it lives in the control plane.
  CREATE TABLE IF NOT EXISTS login_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, email TEXT NOT NULL, tenant_id TEXT,
    outcome TEXT NOT NULL, ip TEXT
  );
`);

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${crypto.scryptSync(password, salt, 32).toString('base64')}`;
}

function checkPassword(password, stored) {
  const [, salt, hash] = stored.split('$');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), 32);
  return crypto.timingSafeEqual(actual, Buffer.from(hash, 'base64'));
}

// Demo users. Every password is "embla". Names are made up.
const DEMO_USERS = [
  ['cpo@boston.example', 'Dana Whitfield', { 'us-boston': ['cpo'] }],
  ['frontdesk@boston.example', 'Sam Ortega', { 'us-boston': ['front_desk'] }],
  ['billing@boston.example', 'Priya Nair', { 'us-boston': ['billing'] }],
  ['admin@boston.example', 'Alex Kim', { 'us-boston': ['admin'] }],
  ['cpo@worcester.example', 'Jordan Lee', { 'us-worcester': ['cpo'] }],
  ['cpo@reykjavik.example', 'Sigrún Jónsdóttir', { 'eu-reykjavik': ['cpo'] }],
  ['cpo@sydney.example', 'Liam Walker', { 'au-sydney': ['cpo'] }],
  ['regional@embla.example', 'Morgan Hale', {
    'us-boston': ['cpo'], 'us-worcester': ['cpo'], 'eu-reykjavik': ['front_desk'], 'au-sydney': ['admin'],
  }],
];

if (!db.prepare('SELECT COUNT(*) AS n FROM users').get().n) {
  const addUser = db.prepare('INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)');
  const addMembership = db.prepare('INSERT INTO memberships (user_id, tenant_id, roles) VALUES (?, ?, ?)');
  const hash = hashPassword('embla');
  for (const [email, name, memberships] of DEMO_USERS) {
    const id = crypto.randomUUID();
    addUser.run(id, email, name, hash);
    for (const [tenantId, roles] of Object.entries(memberships)) addMembership.run(id, tenantId, roles.join(','));
  }
}

const membershipsOf = (userId) =>
  db.prepare('SELECT tenant_id, roles FROM memberships WHERE user_id = ? ORDER BY tenant_id').all(userId)
    .map((m) => {
      const t = tenantById(m.tenant_id);
      return { tenantId: t.id, tenantName: t.name, region: t.region, roles: m.roles.split(',') };
    });

/** A token is for one user working in one tenant. Switching tenant means a new token. */
function session(user, tenantId) {
  const memberships = membershipsOf(user.id);
  // No clinic asked for: start where the user treats patients (a CPO clinic) rather than the alphabetically first
  // one. For the demo user regional@ that is Embla Clinic Boston, where the purchasing walkthrough runs, not Sydney.
  const m = memberships.find((x) => x.tenantId === tenantId)
    ?? memberships.find((x) => x.roles.includes('cpo')) ?? memberships[0];
  if (!m) throw Object.assign(new Error('This user has no clinic'), { status: 403 });
  const token = sign(
    { sub: user.id, email: user.email, name: user.name, tid: m.tenantId, tname: m.tenantName, region: m.region, roles: m.roles },
    keys.privateKey, keys.kid, TOKEN_TTL,
  );
  return {
    token,
    expiresIn: TOKEN_TTL,
    user: { id: user.id, email: user.email, name: user.name },
    tenant: { id: m.tenantId, name: m.tenantName, region: m.region, regionName: REGIONS[m.region].name, policy: REGIONS[m.region].policy },
    roles: m.roles,
    roleLabels: m.roles.map((r) => ROLES[r]?.label ?? r),
    permissions: permissionsFor(m.roles),
    memberships,
  };
}

const verifyToken = (req) => verify(bearer(req), (kid) => (kid === keys.kid ? keys.publicKey : undefined));

// Simple brute-force protection: 5 failed sign-ins per email in 5 minutes.
const failures = new Map();
const LOCKOUT = { attempts: 5, windowMs: 5 * 60_000 };

const app = express();
app.set('trust proxy', true);

app.get('/.well-known/jwks.json', (_req, res) => res.json({ keys: [keys.jwk] }));
app.get('/api/health', (_req, res) => res.json({ status: 'UP', system: 'control plane', regions: Object.keys(REGIONS) }));

// ---- Hosted demo (Render): a shared site password in front of everything except the two routes above ----
// Set SITE_PASSWORD (and optionally SITE_USER) to switch it on. The browser asks once (HTTP Basic); after that a
// cookie lets the app's own calls through, since those carry the user's Bearer token in the Authorization header.
const SITE_PASSWORD = process.env.SITE_PASSWORD;
const SITE_USER = process.env.SITE_USER ?? 'embla';
if (SITE_PASSWORD) {
  const ticket = crypto.createHmac('sha256', SITE_PASSWORD).update(`site:${SITE_USER}`).digest('hex');
  const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  app.use((req, res, next) => {
    const cookie = (req.get('cookie') ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith('emblaemr_site='));
    if (cookie && same(cookie.slice('emblaemr_site='.length), ticket)) return next();
    const basic = /^Basic (.+)$/i.exec(req.get('authorization') ?? '');
    const [user, ...pw] = basic ? Buffer.from(basic[1], 'base64').toString().split(':') : [];
    if (basic && same(user, SITE_USER) && same(pw.join(':'), SITE_PASSWORD)) {
      res.setHeader('Set-Cookie', `emblaemr_site=${ticket}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.secure ? '; Secure' : ''}`);
      return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="emblaEMR demo (password from the person who sent you the link)", charset="UTF-8"');
    res.status(401).send('emblaEMR demo: this site needs the shared password.');
  });
  console.log('Site password is on');
}

// ---- Hosted demo: Business Central's page under /bc/ on the same address (BC_CONSOLE_URL = where BC runs) ----
const BC_CONSOLE_URL = process.env.BC_CONSOLE_URL;
if (BC_CONSOLE_URL) {
  app.use('/bc', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
    // Exactly /bc (no slash): send the browser to /bc/ so the page's relative paths work. (Express also matches
    // /bc/ against a '/bc' route, so this check must look at the original URL.)
    if (req.originalUrl === '/bc') return res.redirect('/bc/');
    try {
      const upstream = await fetch(BC_CONSOLE_URL + req.url, {
        method: req.method,
        headers: { 'content-type': req.get('content-type') ?? 'application/json' },
        body: ['GET', 'HEAD'].includes(req.method) || !Buffer.isBuffer(req.body) ? undefined : req.body,
        signal: AbortSignal.timeout(15_000),
      });
      res.status(upstream.status).set('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch (e) {
      res.status(502).json({ error: `Business Central is not reachable (${e.cause?.code ?? e.name})` });
    }
  });
}

const auth = express.Router();
auth.use(express.json());

auth.get('/demo-users', (_req, res) => {
  if (!DEMO) return res.status(404).json({ error: 'Not found' });
  res.json(db.prepare('SELECT id, email, name FROM users ORDER BY email').all()
    .map((u) => ({ email: u.email, name: u.name, memberships: membershipsOf(u.id) })));
});

auth.post('/login', (req, res) => {
  const { email = '', password = '', tenantId } = req.body ?? {};
  const key = email.toLowerCase().trim();
  const recent = (failures.get(key) ?? []).filter((t) => Date.now() - t < LOCKOUT.windowMs);
  const log = (outcome) => db.prepare('INSERT INTO login_events (at, email, tenant_id, outcome, ip) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), key, tenantId ?? null, outcome, req.ip);
  if (recent.length >= LOCKOUT.attempts) {
    log('locked');
    return res.status(429).json({ error: 'Too many failed sign-ins. Try again in a few minutes.' });
  }
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(key);
  if (!user || !checkPassword(password, user.password_hash)) {
    failures.set(key, [...recent, Date.now()]);
    log('failed');
    // Same message whether the email exists or not.
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  failures.delete(key);
  try {
    const s = session(user, tenantId);
    log('success');
    res.json(s);
  } catch (e) {
    res.status(e.status ?? 500).json({ error: e.message });
  }
});

auth.post('/switch', (req, res) => {
  try {
    const claims = verifyToken(req);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(claims.sub);
    const { tenantId } = req.body ?? {};
    if (!membershipsOf(user.id).some((m) => m.tenantId === tenantId)) {
      return res.status(403).json({ error: 'You are not a member of that clinic' });
    }
    res.json(session(user, tenantId));
  } catch (e) {
    res.status(e instanceof TokenError ? 401 : 500).json({ error: e.message });
  }
});

app.use('/api/auth', auth);

// Users of the current tenant, for clinic admins.
app.get('/api/control/users', (req, res) => {
  let claims;
  try {
    claims = verifyToken(req);
  } catch (e) {
    return res.status(401).json({ error: e.message });
  }
  if (!permissionsFor(claims.roles).includes('users.read')) return res.status(403).json({ error: 'Missing permission users.read' });
  res.json(db.prepare(
    `SELECT u.email, u.name, m.roles FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = ? ORDER BY u.name`,
  ).all(claims.tid).map((u) => ({ ...u, roles: u.roles.split(',').map((r) => ROLES[r]?.label ?? r) })));
});

// ---- Edge routing: /api/* and /fhir/* go to the region that holds the tenant's data ----

async function forward(req, res) {
  let claims;
  try {
    claims = verifyToken(req);
  } catch (e) {
    // FHIR's CapabilityStatement is public.
    if (!(req.originalUrl.startsWith('/fhir/r4/metadata'))) return res.status(401).json({ error: `Not signed in (${e.message})` });
  }
  const region = REGIONS[claims?.region ?? 'us'];
  const requestId = req.get('x-request-id') ?? crypto.randomUUID();
  try {
    const upstream = await fetch(region.apiUrl + req.originalUrl, {
      method: req.method,
      headers: {
        authorization: req.get('authorization') ?? '',
        'content-type': req.get('content-type') ?? 'application/json',
        accept: req.get('accept') ?? '*/*',
        'x-request-id': requestId,
        'x-forwarded-for': req.ip,
      },
      body: ['GET', 'HEAD'].includes(req.method) || !Buffer.isBuffer(req.body) ? undefined : req.body,
      signal: AbortSignal.timeout(15_000),
    });
    res.status(upstream.status);
    res.set('content-type', upstream.headers.get('content-type') ?? 'application/json');
    res.set('x-request-id', requestId);
    res.set('x-served-by-region', region.id);
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (e) {
    res.status(502).json({ error: `The ${region.name} region is not reachable (${e.cause?.code ?? e.name})` });
  }
}

app.use(['/api', '/fhir'], express.raw({ type: '*/*', limit: '2mb' }), forward);

// ---- The web app, when built (production / docker) ----

if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST));
  app.get('/{*path}', (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`Control plane on http://localhost:${PORT}`);
  console.log(`  tenants: ${TENANTS.map((t) => `${t.id} (${t.region})`).join(', ')}`);
});
