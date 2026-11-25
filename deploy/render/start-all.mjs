// emblaEMR as ONE Render web service: starts the control plane on Render's public PORT and the regional APIs,
// the gateway and Business Central on internal ports in the same container. On the first start it copies the demo
// data (deploy/render/seed) onto the disk (DATA_DIR, Render disk at /data); after that the disk keeps what people do.
// If any service stops, everything stops, and Render restarts the container.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data-hosted'));
const SEED = path.join(root, 'deploy', 'render', 'seed');
const PORT = process.env.PORT ?? '10000';
// Internal ports 4001-4003, 4100, 4200; PORT_OFFSET moves them (to test next to a running dev stack).
const OFF = Number(process.env.PORT_OFFSET ?? 0);
const p = (n) => String(n + OFF);
const local = (port) => `http://127.0.0.1:${port}`;

// Demo data onto an empty disk, once. Existing data is never overwritten.
for (const [from, to] of [
  ['us/emr.db', 'emr/us/emr.db'], ['eu/emr.db', 'emr/eu/emr.db'], ['au/emr.db', 'emr/au/emr.db'], ['bc.db', 'bc/bc.db'],
]) {
  const target = path.join(DATA, to);
  if (fs.existsSync(target)) continue;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(SEED, from), target);
  console.log(`seed: ${to}`);
}
fs.mkdirSync(path.join(DATA, 'control'), { recursive: true });

const common = {
  API_URL_US: local(p(4001)), API_URL_EU: local(p(4002)), API_URL_AU: local(p(4003)),
  CONTROL_URL: local(PORT), GATEWAY_URL: local(p(4200)), BC_URL: local(p(4100)),
  EMR_US_URL: local(p(4001)), EMR_EU_URL: local(p(4002)), EMR_AU_URL: local(p(4003)),
  // Six Node processes share the container's memory; keep each heap small.
  NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=112',
};
// Which regional APIs run. Each Node process takes ~70 MB: all three regions (~490 MB in total) need Render's
// Standard plan; HOSTED_REGIONS=us (~340 MB) fits Starter (512 MB). Users of a region that isn't running get
// "region not reachable" from the control plane.
const REGIONS = (process.env.HOSTED_REGIONS ?? 'us,eu,au').split(',').map((r) => r.trim()).filter(Boolean);
const REGION_PORT = { us: 4001, eu: 4002, au: 4003 };
const services = [
  ['bc', ['bc/src/server.js'], { PORT: p(4100), BC_DB: path.join(DATA, 'bc', 'bc.db') }],
  ['gateway', ['gateway/src/server.js'], { PORT: p(4200) }],
  ...REGIONS.filter((r) => REGION_PORT[r]).map((r) => [`api-${r}`, ['server/src/server.js', '--region', r], { PORT: p(REGION_PORT[r]), EMR_DATA: path.join(DATA, 'emr') }]),
  ['control', ['control/src/server.js'], { PORT, CONTROL_DATA: path.join(DATA, 'control'), BC_CONSOLE_URL: local(p(4100)) }],
];

const children = [];
let stopping = false;
function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1500);
}

for (const [name, args, env] of services) {
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...common, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = (stream) => stream.on('data', (b) => process.stdout.write(b.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${name}] ${l}\n`).join('')));
  prefix(child.stdout);
  prefix(child.stderr);
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[${name}] stopped (${signal ?? code}); stopping everything so Render restarts the service`);
    stopAll(1);
  });
  children.push(child);
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => stopAll(0));
console.log(`emblaEMR: ${services.length} services, public port ${PORT}, data in ${DATA}`);
