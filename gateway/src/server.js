// A stand-in for Azure API Management: the one door between the clinic systems and Business Central.
// It does what APIM does in the Clinics Template C4 model, in miniature:
//   - authenticates callers by subscription key (Ocp-Apim-Subscription-Key)
//   - routes /bc/* to Business Central and /emr/<region>/* to that region's EMR API (for BC's webhooks)
//   - rate-limits per caller, times out slow backends, and stamps every call with a correlation id
import express from 'express';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4200);
const TIMEOUT_MS = Number(process.env.GATEWAY_TIMEOUT_MS ?? 5000);
const RATE_LIMIT = { requests: 100, windowMs: 10_000 };

// Subscription key → consumer. In APIM these are products/subscriptions; here they are fixed dev keys.
const CONSUMERS = {
  [process.env.EMR_GATEWAY_KEY ?? 'emr-dev-key']: 'emblaEMR',
  [process.env.BC_GATEWAY_KEY ?? 'bc-dev-key']: 'Business Central',
  [process.env.CB_ADAPTER_GATEWAY_KEY ?? 'cb-adapter-dev-key']: 'ClinicBuddy adapter',
};

const ROUTES = [
  { prefix: '/bc', target: process.env.BC_URL ?? 'http://localhost:4100', consumers: ['emblaEMR', 'ClinicBuddy adapter'] },
  ...Object.entries({ us: 4001, eu: 4002, au: 4003 }).map(([region, port]) => ({
    prefix: `/emr/${region}`,
    target: `${process.env[`EMR_${region.toUpperCase()}_URL`] ?? `http://localhost:${port}`}/api`,
    consumers: ['Business Central'],
  })),
];

const log = [];
const windows = new Map();

function rateLimited(consumer) {
  const t = Date.now();
  const w = windows.get(consumer);
  if (!w || t - w.start > RATE_LIMIT.windowMs) {
    windows.set(consumer, { start: t, count: 1 });
    return 0;
  }
  w.count += 1;
  return w.count > RATE_LIMIT.requests ? Math.ceil((w.start + RATE_LIMIT.windowMs - t) / 1000) : 0;
}

const app = express();

app.get('/gateway/health', (_req, res) => res.json({ status: 'UP', system: 'API gateway (simulated APIM)' }));
app.get('/gateway/log', (_req, res) => res.json(log.slice(-200).reverse()));

for (const r of ROUTES) {
  app.use(r.prefix, express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const started = Date.now();
    const correlationId = req.get('x-correlation-id') ?? randomUUID();
    const consumer = CONSUMERS[req.get('ocp-apim-subscription-key') ?? ''];
    res.set('x-correlation-id', correlationId);

    const done = (status, error) => {
      log.push({ at: new Date().toISOString(), consumer: consumer ?? null, method: req.method, path: req.originalUrl,
        status, ms: Date.now() - started, correlationId, error: error ?? null });
      if (log.length > 1000) log.splice(0, log.length - 1000);
      console.log(`${req.method} ${req.originalUrl} → ${status} ${Date.now() - started}ms [${consumer ?? 'anonymous'}]${error ? ` ${error}` : ''}`);
    };
    const fail = (status, error) => {
      done(status, error);
      res.status(status).json({ error });
    };

    if (!consumer) return fail(401, 'Access denied: missing or invalid subscription key');
    if (!r.consumers.includes(consumer)) return fail(403, `${consumer} may not call ${r.prefix}`);
    const retryAfter = rateLimited(consumer);
    if (retryAfter) {
      res.set('retry-after', String(retryAfter));
      return fail(429, `Rate limit exceeded; retry in ${retryAfter}s`);
    }

    try {
      const upstream = await fetch(r.target + req.url, {
        method: req.method,
        headers: {
          'content-type': req.get('content-type') ?? 'application/json',
          'x-correlation-id': correlationId,
          'x-consumer': consumer,
        },
        body: ['GET', 'HEAD'].includes(req.method) || !Buffer.isBuffer(req.body) ? undefined : req.body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      for (const h of ['content-type', 'x-idempotent-replay']) {
        const v = upstream.headers.get(h);
        if (v) res.set(h, v);
      }
      done(upstream.status);
      res.status(upstream.status).send(body);
    } catch (e) {
      if (e.name === 'TimeoutError') return fail(504, `Backend did not answer within ${TIMEOUT_MS / 1000}s`);
      fail(502, `Backend unreachable (${e.cause?.code ?? e.message})`);
    }
  });
}

app.listen(PORT, () => console.log(`API gateway on http://localhost:${PORT}`));
