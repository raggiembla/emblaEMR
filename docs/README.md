# emblaEMR documentation: what has been done

emblaEMR is a learning EMR on synthetic Synthea patients. It is modelled on Nymbl, and next to it run a simulated
ClinicBuddy and a simulated Business Central, connected the way the Clinic ERP Template describes. Nothing touches real
patients or real systems.

## Documents

| Document | What it is for |
|---|---|
| [services.md](services.md) | **How it works:** features, REST API, the BC integration (phase 3), SaaS, roles, audit log and FHIR (phase 4), ClinicBuddy → BC (phase 5) |
| [TRY-IT.md](TRY-IT.md) | **Learn it yourself:** four guided tours, from clicking through the EMR to curl calls |
| [demo/](demo/README.md) | **The business demo:** the slide deck, the click-by-click script and a copy of the slide sources |
| [deploy-azure.md](deploy-azure.md) | How the services would map to Azure (not deployed) |
| [../README.md](../README.md) | How to install and run it |

Related notes outside this repo, in `dev/embla`:
- `emr-laering.md`: learning notes (Icelandic)
- `clinicbuddy-bc-hla.md` and `adr/0001`–`0003`: the architecture phase 5 tests
- `emr-framtid.md`: the future-EMR recommendation

## Timeline

| Date | Commit | What was done |
|---|---|---|
| 25.10.2026 | `189ab67` | **Phases 1–4.** EMR on Synthea data, O&P orders, integration with a simulated BC through a gateway, multi-tenant SaaS in three regions, roles, PHI audit log, FHIR |
| 4.11.2026 | `b176fcc` | **Phase 5.** Simulated ClinicBuddy, a thin translator, Mapping Setup and integration exceptions in BC |
| 4.11.2026 | `ee02dbb`, `0121202` | TRY-IT guided tours, later fixed, plus tour 4 with curl |
| 4.11.2026 | `4715008` | BC page shows jobs (ledger entries, planning lines, invoices) and customers |
| 11.11.2026 | `23746ba` | **Register new patients** (front desk, CPO), plus the business demo script |
| 12.11.2026 | | Documentation moved into `docs/` |

## Services

| Service | Port | Stands in for |
|---|---|---|
| Web app | 5174 | The EMR's user interface (Nymbl-style) |
| Control plane | 4000 | Sign-in (Entra ID), tenants, roles, routing by region |
| EMR APIs: US, EU, AU | 4001, 4002, 4003 | Regional hosting; patient data stays in its region |
| API gateway | 4200 | Azure API Management |
| Business Central | 4100 | BC with Embla's extensions (Job API, ClinicCommercial API, Mapping Setup) |
| ClinicBuddy | 4500 | The Scandinavian EMR |
| Translator | 4600 | The Embla-owned adapter (Azure Service Bus + Function) |

## Roadmap

1. ✅ **Phase 1: Read-only EMR.** Synthea → SQLite → REST → React.
2. 🟡 **Phase 2: O&P workflow, Nymbl-style.**
   - ✅ **Orders** for prostheses and braces (FHIR `DeviceRequest`), from referral through fitting to delivery
   - ✅ Item usage per order, and measurements registered on the order
   - ✅ Register a new patient (front desk or CPO), with insurance and referral reason
   - Book an appointment
3. ✅ **Phase 3: Integration with a SaaS ERP, like Clinics Template.**
   - ✅ A simulated **Business Central** as a separate service, with an **API gateway** in between, as in the C4 model
   - ✅ The EMR sends job (patient case), item usage, reimbursement and co-payment, and fetches the item list and prices
   - ✅ Webhooks, and error handling and retries (outbox, backoff, idempotency)
   - Later: payments (Customer Payment API), purchasing and receipts, and returns through staging (Returns API)
4. ✅ **Phase 4: SaaS concepts.**
   - ✅ Sign-in and roles, and **multi-tenancy** (four clinics, pooled within a region)
   - ✅ Data residency (US/EU/AU, one database and API per region), audit log for PHI
   - ✅ A FHIR R4 endpoint (Patient, Condition, DeviceRequest)
   - 🟡 Deployment: Dockerfile, docker-compose and an Azure mapping, not yet run or deployed
5. 🟡 **Phase 5: ClinicBuddy → BC through a thin translator** (HLA option B, ADR-0001 rev. 2).
   - ✅ Simulated ClinicBuddy with its own codes and an event feed
   - ✅ Translator: poll, minimise, order, retry, park, dead-letter, reconcile, and BC → EMR master data sync
   - ✅ Mapping Setup and integration exceptions moved into BC, which resolves the EMR's codes
   - Next: swap the simulated BC for a real BC trial (standard API v2.0, OAuth)
6. **Ideas for later.** Entra ID sign-in; Postgres with row-level security; appointment booking; payments and returns in BC;
   an ERP per region; FHIR write (`POST DeviceRequest`) and SMART on FHIR scopes; an AI scribe that drafts the note and the order.
