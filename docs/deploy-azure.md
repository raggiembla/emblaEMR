# Deploying emblaEMR to Azure: how the pieces would map

Nothing here is deployed. This is the target picture the local setup (`npm run dev`, or `docker-compose.yml`) imitates.

```
                        Azure Front Door (global, WAF)
                                   │
                    ┌──────────────┴──────────────┐
                    │  Control plane (one region)  │  Container App + Azure SQL / Postgres
                    │  sign-in, tenants, routing   │  Signing key in Key Vault
                    └──────┬──────────┬────────────┘
             ┌─────────────┘          │          └──────────────┐
   ┌─────────▼─────────┐    ┌─────────▼─────────┐    ┌──────────▼────────┐
   │ Stamp: East US     │    │ Stamp: North EU    │    │ Stamp: AU East     │
   │ Container App: API │    │ Container App: API │    │ Container App: API │
   │ Postgres (PHI)     │    │ Postgres (PHI)     │    │ Postgres (PHI)     │
   │ Log Analytics      │    │ Log Analytics      │    │ Log Analytics      │
   │ (audit, immutable) │    │ (audit, immutable) │    │ (audit, immutable) │
   └─────────┬──────────┘    └────────────────────┘    └────────────────────┘
             │ private endpoint
     Azure API Management ──► Business Central (SaaS)
```

| Local (this repo) | Azure | Notes |
|---|---|---|
| `control/` on :4000 | **Container App** behind **Front Door** | Holds users and tenants (personal data, but no PHI). Pick its region deliberately. |
| Edge routing in `control/` | **Front Door** rules, or the control plane as today | Front Door can route on a header/cookie set at sign-in; the token's `region` claim is the source of truth. |
| Own passwords (scrypt) | **Microsoft Entra ID** (staff) / Entra External ID | Real SaaS would not keep passwords. The control plane would map Entra users to tenants and roles and issue its own short-lived token, or use app roles. |
| `jwt-private.pem` | **Key Vault** key, signing through Key Vault | Rotation: publish the new key in the JWKS before signing with it. Regions refetch on an unknown `kid`. |
| `server/` × 3, `--region` | One **Container Apps environment per region** ("deployment stamp") | Same image everywhere; region is configuration. Scale each stamp on its own. |
| `data/<region>/emr.db` (SQLite) | **Azure Database for PostgreSQL** (or Azure SQL) in the same region | Tenants pooled with `tenant_id` + row-level security. A large customer can get its own database (silo) in the same stamp. |
| `audit_log` table with triggers | Also export to **Log Analytics** / Storage with **immutability policy** | Keep it in-region: the audit log contains patient ids. |
| `gateway/` | **Azure API Management** | Already in the Clinics Template C4 model. Subscription keys → Entra ID (OAuth client credentials) in production. |
| `bc/` | **Business Central** online | One BC environment per legal entity/region decides whether patient data may cross borders. |
| `regions.json` policy | Azure Policy "allowed locations" + data processing agreements | The code enforces residency; Azure Policy stops anyone from creating a database in the wrong place. |

## Order of work, if this were real

1. Entra ID sign-in instead of passwords; tenant/role mapping in the control plane.
2. Postgres per region with row-level security on `tenant_id` (defence in depth behind the query filters).
3. Infrastructure as code (Bicep or Terraform): one module for a stamp, instantiated per region.
4. CI/CD: build one image, deploy stamp by stamp (US first, then EU, AU), with health checks between.
5. Audit export, alerting on denied-access spikes, backups and restore tests per region.
