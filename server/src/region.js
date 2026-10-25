// Which region this API instance serves. One instance runs per region, each with its own database,
// so patient data never leaves its region: node src/server.js --region eu
import { REGIONS, TENANTS, arg } from '../../shared/config.js';

export const REGION_ID = arg('region') ?? process.env.REGION ?? 'us';
export const REGION = REGIONS[REGION_ID];
if (!REGION) throw new Error(`Unknown region "${REGION_ID}". Known: ${Object.keys(REGIONS).join(', ')}`);

/** The clinics whose data lives in this region. They share the region's database, separated by tenant id. */
export const REGION_TENANTS = TENANTS.filter((t) => t.region === REGION_ID);

export const PORT = Number(process.env.PORT ?? new URL(REGION.apiUrl).port);
