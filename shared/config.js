// Configuration shared by the control plane and the regional EMR APIs.
// In a real deployment the tenant directory would live in the control plane's database and regions
// would fetch it; here the JSON files are the source of truth for both.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(here, file), 'utf8'));

export const TENANTS = read('tenants.json');
export const ROLES = read('roles.json');

// API URLs can be overridden per region, e.g. API_URL_EU=http://api-eu:4002 in docker-compose.
export const REGIONS = Object.fromEntries(
  Object.entries(read('regions.json')).map(([id, r]) => [
    id,
    { id, ...r, apiUrl: process.env[`API_URL_${id.toUpperCase()}`] ?? r.apiUrl },
  ]),
);

export const tenantById = (id) => TENANTS.find((t) => t.id === id);

export const permissionsFor = (roles) => [...new Set(roles.flatMap((r) => ROLES[r]?.permissions ?? []))].sort();

/** `--name value` from the command line, e.g. `node src/server.js --region eu`. */
export function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
