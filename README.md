# emblaEMR

A small EMR for learning, built on **synthetic patients from Synthea**. There are no real patients or real data.
The layout is loosely modelled on an O&P EMR like Nymbl: a patient list, then a patient chart with tabs.
Since phase 3 it is integrated with a simulated Business Central the way the Clinics Template C4 model describes,
and since phase 4 it is a multi-tenant SaaS: several clinics, three regions (US, EU, AU), sign-in with roles,
a PHI audit log and a FHIR API. Phase 5 adds a simulated ClinicBuddy and a thin translator into the same BC.

```
 browser ─► Control plane (control, :4000): sign-in, tenants, roles, JWT signing, edge routing by region
                 │                         │                          │
                 ▼                         ▼                          ▼
   EMR API "us" (server, :4001)   EMR API "eu" (:4002)        EMR API "au" (:4003)
   data/us/emr.db                 data/eu/emr.db              data/au/emr.db
   Boston + Worcester (pooled)    Reykjavík                   Sydney
       │ outbox                        │ item list only            │ item list only
       ▼                               ▼                           ▼
              API gateway (gateway, :4200): simulated Azure API Management ◄── Translator (:4600) ◄── ClinicBuddy (:4500)
                                       │       ▲ webhook "job invoiced" → /emr/us
                                       ▼       │
              Business Central (bc, :4100, bc/data/bc.db): simulated, with its Job Queue
```

## Documentation

All documentation is in [docs/](docs/README.md):

| | |
|---|---|
| [docs/README.md](docs/README.md) | **Overview:** what has been done (timeline), the services, the roadmap |
| [docs/services.md](docs/services.md) | How it works: features, REST API, BC integration, SaaS, roles, audit log, FHIR, ClinicBuddy → BC |
| [docs/TRY-IT.md](docs/TRY-IT.md) | Guided tours |
| [docs/demo/](docs/demo/README.md) | The business demo: slides, script, slide sources |
| [docs/deploy-azure.md](docs/deploy-azure.md) | How it would map to Azure |

## Running it

Requires Node 22.5+ (built-in `node:sqlite`). Synthea output is expected in `../synthea/output*/csv`.

```powershell
cd C:\Users\rvaldimarsson\dev\emblaEMR
npm run setup      # first time: installs packages and imports the Synthea data into the three regions
npm run dev        # starts all nine: control plane, three regional APIs, web app, gateway, Business Central,
                   # simulated ClinicBuddy and the ClinicBuddy adapter (phase 5)
```

Then open **http://localhost:5174** and sign in. The sign-in page lists the demo users; every password is `embla`.
For a guided tour of the EMR, ClinicBuddy and Business Central, see [docs/TRY-IT.md](docs/TRY-IT.md).

To load new Synthea data, generate it into `..\synthea\output*` and run `npm run import`.
The import assigns each patient to a clinic and writes `server/data/<region>/emr.db`. Orders in the old single
database (`server/data/emr.db`, before phase 4) were carried over to their patient's region; that file is no longer used.

To run it in containers instead: `docker compose run --rm import`, then `docker compose up` and open http://localhost:4000
(see `docker-compose.yml` and [docs/deploy-azure.md](docs/deploy-azure.md)). *Not yet tested: Docker is not installed on this machine.*
