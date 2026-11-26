# emblaEMR on Render (hosted demo for coworkers)

One Render web service runs the whole system: `deploy/render/start-all.mjs` starts the control plane on the public
port and the regional EMR API(s), the API gateway and the simulated Business Central inside the same container.

**Live:** https://emblaemr.onrender.com (since 26.11.2026, Starter plan, US region only), deployed from
`github.com/raggiembla/emblaEMR` (`main`).

| Address | What |
|---|---|
| `https://<service>.onrender.com/` | emblaEMR (asks for the site password once, then the demo sign-in) |
| `https://<service>.onrender.com/bc/` | Business Central's page (jobs, purchasing approvals, integration exceptions) |
| `https://<service>.onrender.com/api/health` | Health check (open, for Render) |

## Set up (once)

1. **GitHub:** a repository (today `raggiembla/emblaEMR`, public for now; private is better), and push `main` to it.
2. **Render:** New → Blueprint → pick the repository. `render.yaml` sets up the service, the 1 GB disk and the health check.
3. Render asks for **SITE_PASSWORD**: the shared password for coworkers (user name `embla`). Pick a long one.
4. Wait for the first deploy (a few minutes), open the address, type the site password, then sign in as a demo user
   (password `embla`).

After that, every `git push` to `main` deploys again. The data on the disk is kept. The demo switches
(`web/src/demo.ts`, `web/src/live.ts`) also need a push online; on localhost they show at once.

Lesson from the first deploy: `/app` is not writable on Render, so every service must write only under `/data`
(BC once made `bc/data` next to its code and stopped with EACCES).

## Plan and regions

Each Node process needs about 70 MB (measured: all regions ~490 MB, US only ~340 MB).

| Plan | `HOSTED_REGIONS` | What works |
|---|---|---|
| Starter (512 MB), ~$7/month + disk | `us` | Everything in the Boston/Worcester clinics: patients, prescriptions, purchasing, claims, BC. Reykjavík and Sydney users get "region not reachable". |
| Standard (2 GB), ~$25/month + disk | `us,eu,au` | All three regions, including the data-residency story. |

## Data

- The first start copies the demo data from `deploy/render/seed` (synthetic Synthea patients, made-up names) onto the disk.
- Refresh the seed from the local data: `node <scratchpad>/make-seed.cjs .` style script (VACUUM INTO, BC webhook
  subscriptions removed), commit, then wipe the disk (Render Shell: `rm -rf /data/*`) and restart.
- No real patient data, ever: the site password keeps strangers out, but this is not a production setup.

## Access and security

- `SITE_PASSWORD` switches on HTTP Basic in front of everything except `/api/health` and the JWKS; a cookie then lets
  the app's own calls through (they carry the user's Bearer token).
- The JWT signing key is created on the disk at first start; it is not in git.
- Ask Embla IT before inviting people outside the team: this is a prototype on a personal hosting account.

## Test locally (no Docker needed)

```bash
npm --prefix web run build
PORT=18080 PORT_OFFSET=10000 DATA_DIR=/tmp/emr-hosted SITE_PASSWORD=test HOSTED_REGIONS=us node deploy/render/start-all.mjs
# open http://localhost:18080 (user embla, password test)
```
`PORT_OFFSET` moves the internal ports so it runs next to `npm run dev`. Avoid port 10080: browsers block it.
