# emblaEMR

A small EMR for learning, built on **synthetic patients from Synthea**. There are no real patients or real data.
The layout is loosely modelled on an O&P EMR like Nymbl: a patient list, then a patient chart with tabs.
Since phase 3 it is integrated with a simulated Business Central the way the Clinics Template C4 model describes,
and since phase 4 it is a multi-tenant SaaS: several clinics, three regions (US, EU, AU), sign-in with roles,
a PHI audit log and a FHIR API.

```
 browser ─► Control plane (control, :4000): sign-in, tenants, roles, JWT signing, edge routing by region
                 │                         │                          │
                 ▼                         ▼                          ▼
   EMR API "us" (server, :4001)   EMR API "eu" (:4002)        EMR API "au" (:4003)
   data/us/emr.db                 data/eu/emr.db              data/au/emr.db
   Boston + Worcester (pooled)    Reykjavík                   Sydney
       │ outbox                        │ item list only            │ item list only
       ▼                               ▼                           ▼
              API gateway (gateway, :4200): simulated Azure API Management
                                       │       ▲ webhook "job invoiced" → /emr/us
                                       ▼       │
              Business Central (bc, :4100, bc/data/bc.db): simulated, with its Job Queue
```

## Running it

Requires Node 22.5+ (built-in `node:sqlite`). Synthea output is expected in `../synthea/output*/csv`.

```powershell
cd C:\Users\rvaldimarsson\dev\emblaEMR
npm run setup      # first time: installs packages and imports the Synthea data into the three regions
npm run dev        # starts all nine: control plane, three regional APIs, web app, gateway, Business Central,
                   # simulated ClinicBuddy and the ClinicBuddy adapter (phase 5)
```

Then open **http://localhost:5174** and sign in. The sign-in page lists the demo users; every password is `embla`.
For a guided tour of the EMR, ClinicBuddy and Business Central, see [TRY-IT.md](TRY-IT.md).

To load new Synthea data, generate it into `..\synthea\output*` and run `npm run import`.
The import assigns each patient to a clinic and writes `server/data/<region>/emr.db`. Orders in the old single
database (`server/data/emr.db`, before phase 4) were carried over to their patient's region; that file is no longer used.

To run it in containers instead: `docker compose run --rm import`, then `docker compose up` and open http://localhost:4000
(see `docker-compose.yml` and [deploy/AZURE.md](deploy/AZURE.md)). *Not yet tested: Docker is not installed on this machine.*

## What's in it

| | |
|---|---|
| **Sign-in** (phase 4) | Email and password, demo users listed. A user can belong to several clinics, with a different role in each, and switch between them |
| **Dashboard** | The clinic's patients, O&P patients, open orders, visits, billed amount and insurance share |
| **Patients** | Search by name or MRN. Filter on O&P patients (amputation, scoliosis, brace referral) |
| **New patient** | Front desk or CPO registers a patient in their clinic: name, date of birth, sex, address, insurance and the referral reason. Stored in the clinic's region, logged in the audit log |
| **Patient chart** | Header (MRN, DOB, insurance, address) + tabs: Summary · Visits · Conditions · Procedures · Measurements · Orders · Billing |
| **Orders** (phase 2) | Work queue of open prosthesis/orthosis orders. New order from the patient's Orders tab: type, side, diagnosis, items from the catalogue (HCPCS L-codes) |
| **Order** (phase 2) | Workflow referral → evaluation → measurement → fabrication → fitting → delivered (or cancelled), measurements, items with insurance/patient estimate, and a history of every change |
| **Order → Business Central** (phase 3) | The messages sent for the order (status, attempts, errors, retry) and the BC job itself: item usage with serial numbers, planning lines, invoices |
| **Integration** (phase 3) | Gateway and BC health, catalogue sync, the outbox, BC's API Log, webhooks received, and a switch that makes BC fail on purpose |
| **Audit log** (phase 4) | For clinic admins: the clinic's users, and every access to patient data, allowed or denied |

Menus, tabs and buttons follow the user's role. The APIs enforce the same rules; hiding them in the UI is only for convenience.

### REST API

Every call goes to the control plane (:4000, or :5174 through Vite) with `Authorization: Bearer <token>`.
The control plane forwards it to the region in the token. Results are limited to the clinic in the token.

| Endpoint | Returns |
|---|---|
| `POST /api/auth/login` | `{ email, password, tenantId? }` → token, user, clinic, roles, permissions, memberships |
| `POST /api/auth/switch` | `{ tenantId }` → a new token for another of the user's clinics |
| `GET /.well-known/jwks.json` | The public key that regional APIs verify tokens with |
| `GET /api/control/users` | The clinic's users (clinic admin) |
| `GET /api/health` | `{ status: "UP" }` |
| `GET /api/stats` | Totals for the dashboard |
| `GET /api/patients?q=&op=true` | Patient list (search, O&P filter) |
| `POST /api/patients` | Register a patient: `{ firstName, lastName, birthDate, gender: "F"\|"M", address?, city?, state?, zip?, payer?, referralCode? }` → `{ id, mrn }` (front desk, CPO) |
| `GET /api/registration/options` | Payers, referral reasons and sexes for the registration form |
| `GET /api/patients/:id` | One patient: demographics + insurance |
| `GET /api/patients/:id/encounters` | Visits |
| `GET /api/patients/:id/conditions` | Diagnoses (SNOMED) |
| `GET /api/patients/:id/procedures` | Procedures (SNOMED) with cost |
| `GET /api/patients/:id/observations?category=` | Measurements (LOINC), latest 1000 |
| `GET /api/patients/:id/billing` | Billed · insurance · patient responsibility per visit |
| `GET /api/catalog?type=` | Item catalogue (prosthesis / orthosis), cached from BC, with inventory |
| `GET /api/orders?open=true` | Orders, newest first |
| `GET /api/patients/:id/orders` | One patient's orders |
| `POST /api/patients/:id/orders` | New order: `{ type, side, diagnosisCode, diagnosis, practitioner, notes, items: [{ itemNo, qty }] }` |
| `GET /api/orders/:id` | One order: items, estimates, measurements, history |
| `POST /api/orders/:id/status` | `{ status, note }`: only the next step or `cancelled` |
| `POST /api/orders/:id/measurements` | `{ name, value, unit }` |
| `GET /api/integration/status` | Gateway, BC, catalogue, outbox counts, webhooks |
| `GET /api/integration/outbox?status=` | Outbox messages |
| `POST /api/integration/outbox/:id/retry` | Send a failed message again |
| `POST /api/integration/catalog/sync` | Fetch the item list from BC now |
| `POST /api/webhooks/bc` | Webhook receiver. Only accepts calls that came through the gateway |
| `GET /api/audit?patient=&user=&outcome=` | The clinic's PHI audit log (clinic admin) |
| `GET /fhir/r4/metadata` | FHIR CapabilityStatement (no sign-in needed) |
| `GET /fhir/r4/Patient?name=&birthdate=&gender=`, `/Patient/:id` | FHIR Patient |
| `GET /fhir/r4/Condition?patient=` | FHIR Condition (SNOMED) |
| `GET /fhir/r4/DeviceRequest?patient=&status=`, `/DeviceRequest/:id` | FHIR DeviceRequest: one per order line, HCPCS-coded, grouped by order number |

## Phase 3: the Business Central integration

### What the EMR sends, and when

| EMR event | BC API (C4 model name) | BC endpoint (via gateway `/bc`) |
|---|---|---|
| Order created | **Create Customer** (once per patient) | `POST /cliniccommercial/customers` |
| Order created | **Create Job** (the patient case) | `POST /job/jobs` |
| Order delivered | **Post Item To Job**: one line per unit for serial-tracked items | `POST /job/jobs/:no/itemUsage` |
| Order delivered | **Job Reimbursement** (insurer's share) | `POST /job/jobs/:no/reimbursement` |
| Order delivered | **Co-Payment Invoice** (patient's share, invoiced at once) | `POST /job/jobs/:no/coPaymentInvoice` |
| Order delivered | Complete Job | `POST /job/jobs/:no/complete` |
| Startup, every 5 min | **Get Items** (with inventory) | `GET /cliniccommercial/items` |

BC's **Job Queue** (every 15 s) invoices completed jobs (*Process Job Invoice*) and sends a webhook. The webhook goes
back through the gateway, and the EMR adds it to the order's history.

### How it holds up when things fail

- **Transactional outbox.** An order change and the BC messages it causes are saved in one database transaction
  (`integration_outbox`). If BC is down, nothing is lost. The messages wait.
- **In order, per order.** A message is only sent when all earlier messages for the same order have gone through
  (no item usage before the job exists). Different orders are sent in parallel.
- **Retries with backoff** (2, 4, 8 … 60 s, up to 8 attempts) for errors that may pass: network, timeout, 429, 5xx.
- **Business errors are not retried**, e.g. *409 Insufficient inventory*. The message is marked `failed` and the rest of the
  order waits for a person. The order history says so, and there is a Retry button.
- **Idempotency.** Every message has an `externalId` (order id, line id). If BC gets the same one twice, it returns
  what it created the first time. This matters when BC commits but the answer is lost (a gateway timeout).
- **Correlation id.** The gateway stamps every call, and BC's API Log records it.

**Try it:** on the Integration page set *Injected failures* to 30–50%, then deliver an order. Half the injected failures are
a 503 before BC does anything. The other half are a slow answer after BC has committed, which the gateway turns into a 504.
Watch the attempts climb, and the BC job still end up with exactly one of everything.

### The gateway (simulated Azure API Management)

- Callers authenticate with `Ocp-Apim-Subscription-Key`: `emr-dev-key` (emblaEMR) and `bc-dev-key` (Business Central)
- `/bc/*` → Business Central, for emblaEMR only. `/emr/<region>/*` → that region's EMR API, for Business Central only (webhooks)
- 100 requests per 10 s per caller (429 + `Retry-After`), 5 s backend timeout (504), log at `GET /gateway/log`

### Simplifications and open questions

- **PHI in the ERP:** only name and address go to BC (to create a customer). No diagnosis, and the job description is
  just the order number and type. Is that how Clinics Template does it? (HIPAA, and the "Clinical & Patient Data Constraints".)
- **Cancelled orders** leave their BC job open. What should happen to the job when a patient case is cancelled?
- **Stock** only goes down. There is no purchasing or receipt (Purchasing API, PO Receipt API), so an item that runs out
  stays out until BC is reset (delete `bc/data/bc.db`).
- **Serial numbers** are made up by the EMR at delivery. In a clinic the CPO scans them (Check Item Barcode API).
- The **insurance share** is a flat 80%. In reality it depends on the payer, the HCPCS code and the plan.
- Real BC uses OAuth (Entra ID) and OData-style API pages, not subscription keys and plain JSON routes.

## Phase 4: SaaS

### Tenants and regions

| Clinic (tenant) | Region | Database |
|---|---|---|
| Embla Clinic Boston | US | `server/data/us/emr.db` (shared with Worcester) |
| Embla Clinic Worcester | US | `server/data/us/emr.db` |
| Embla Clinic Reykjavík | EU | `server/data/eu/emr.db` |
| Embla Clinic Sydney | AU | `server/data/au/emr.db` |

- **Within a region, clinics share a database** (the "pool" model). Every row that belongs to a clinic carries its tenant id,
  and every query filters on the tenant in the token. A patient or order of another clinic is "not found" (404), the same as
  one that does not exist, so ids cannot be probed.
- **Between regions, nothing is shared** (the "silo" model). Each region has its own API and database. A token for a
  Reykjavík user sent straight to the US API is refused (421), even though the token is valid.
- **The control plane is global and holds no patient data**: users, which clinics they belong to, their roles, and the key
  that signs tokens. Regional APIs only get the public key (JWKS), so they cannot mint tokens.
- **Residency policy per region** (`shared/regions.json`): the US region may send name and address to Business Central for
  billing. EU and AU have no ERP of their own, so their orders are not sent (the order history says why); they still fetch the
  item list, which contains no patient data.
- Synthea only makes Massachusetts patients, so some are simply assigned to the EU and AU clinics.

### Roles

| | Patients, visits | Register patients | Diagnoses, procedures, measurements | Orders | Create / move orders | Billing | Integration | Audit log, users |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **CPO (clinician)** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| **Front desk** | ✓ | ✓ | | ✓ | | | | |
| **Billing** | ✓ | | | ✓ | | ✓ | ✓ manage | |
| **Clinic admin** | | | | | | | ✓ view | ✓ |

**Registering a patient** writes into the same Synthea-shaped tables as the import: a `patients` row with the clinic's
tenant, a *Registration* visit in `encounters` that carries the insurance (the app reads the payer from the latest
visit), and the referral reason as a condition or procedure, so the patient is tagged O&P and the order form offers the
diagnosis. Code in `server/src/patients.js`. A refused attempt (e.g. billing) is logged as `denied`.

The clinic admin has no access to patient records (separation of duties); the audit log shows MRNs, not names.
Roles are in `shared/roles.json`.

### Audit log

Every request that touches patient data writes a row: who, which clinic, what (read, search, create, write), which
resource and patient, the outcome (allowed, **denied**, not found), IP and a request id that the control plane also returns.
Denied attempts are logged too. The table is **append-only**: SQLite triggers reject UPDATE and DELETE. It lives in the region,
next to the data it is about.

### FHIR

```powershell
$t = (Invoke-RestMethod -Method Post http://localhost:4000/api/auth/login -ContentType application/json `
      -Body '{"email":"cpo@boston.example","password":"embla"}').token
Invoke-RestMethod http://localhost:4000/fhir/r4/Patient -Headers @{ Authorization = "Bearer $t" }
Invoke-RestMethod "http://localhost:4000/fhir/r4/DeviceRequest?status=active" -Headers @{ Authorization = "Bearer $t" }
```

Order status maps to `DeviceRequest.status`: referral → draft, evaluation…fitting → active, delivered → completed,
cancelled → revoked.

### Security basics in place

- Passwords hashed with scrypt; 5 failed sign-ins in 5 minutes locks the email out; the same error for unknown email and wrong password
- RS256 tokens, 8 hours, kept in `sessionStorage` (gone when the tab closes); signature, issuer, expiry and region checked on every call
- Every sign-in, successful or not, is logged in the control plane (`login_events`)

### Simplifications

- Own passwords instead of **Entra ID**; the demo users are listed on the sign-in page (turn off with `DEMO=false`).
- No token revocation or refresh: a token is valid until it expires.
- Tenant isolation is in the queries only. With Postgres, row-level security would be a second line of defence.
- All regions run on one machine. [deploy/AZURE.md](deploy/AZURE.md) sketches the real layout.

## Phase 5: ClinicBuddy → Business Central through a thin translator

An experiment for the Scandinavian EMR, ClinicBuddy, following the architecture in `dev/embla`:
- `clinicbuddy-bc-hla.md`: the high-level architecture (v0.2), option B
- `adr/0001` (revision 2): contract-first. BC owns the contract and the mapping; anything in the middle is thin and headless
- `adr/0002`: the shared BC contract
- `adr/0003`: the minimum patient data in BC

The real ClinicBuddy is not available, so it is simulated too. Its interface is an **assumption**, the friendliest realistic case: an authenticated, ordered event feed.

```
 ClinicBuddy (simulated, :4500)            Translator (thin, headless, :4600)             Gateway (:4200) ─► BC (:4100)
 own codes: P-1001, A-5001, CB-UB-301,  ─► poll event feed (cursor, transactional)       ─► Job API / ClinicCommercial API
 REG-STHLM, STO-01, personnummer,          minimise (ADR-0003)                              sourceType CLINICBUDDY:
 clinical notes                            → queue per case → retry / park / dead-letter     BC resolves codes in its
          ▲                                reconcile CB cases ⇄ BC jobs                      Mapping Setup; gaps become
          │                                                                                  integration exceptions
          └──── articles: price + stock ◄─ master data sync (translator-initiated) ◄────── Get Items (with CB codes)
```

| | |
|---|---|
| **ClinicBuddy (simulated)** · http://localhost:4500 | Six synthetic patients (fake personnummer with a `T` suffix, so they never match a real person) and three clinics (Stockholm, Göteborg, Oslo). Its own article, payer and clinic codes, with clinical free text on cases. Buttons simulate whole visits: open case, deliveries, payer share, patient fee, close. One button adds an **unmapped article** (`CB-KOM-20`). Integration endpoints need `x-api-key: cb-dev-key` |
| **Translator** · http://localhost:4600 | An operator view only: counts, parked messages (waiting for a mapping in BC), dead letters (retry), reconciliation, recent messages (payloads hidden) and the BC → ClinicBuddy master data sync. **No mapping and no business rules.** It calls BC through the gateway with its own key (`cb-adapter-dev-key`) |
| **BC setup** · http://localhost:4100 | Stands in for BC's own pages, where Finance works: **Integration exceptions** (codes BC could not resolve) and **Mapping Setup** (Source Type + External Value → Local Value). BC refuses a mapping to an item or location that does not exist |

**What it shows:**
- **Data minimisation (ADR-0003).**
  - The BC customer gets name, address and `CB:P:<patient id>` only. No personnummer or phone.
  - The job description is neutral (`ClinicBuddy A-5001 · STO-01`). The clinical note stays in ClinicBuddy.
  - Sent customer payloads are redacted in the adapter's own store.
- **Mapping Setup lives in BC** (ADR-0001 rev. 2).
  - The translator sends ClinicBuddy's own codes with `sourceType: CLINICBUDDY`, e.g. `externalItemCode`, `externalLocationCode` and `externalPayerCode`. BC resolves them: `CB-UB-301 → PRO-1001`, `REG-STHLM → Region Stockholm`, `STO-01 → MAIN`.
  - A missing mapping: BC answers `422 MAPPING_MISSING` and opens an **integration exception**. The translator **parks** the message, which holds back its case, and asks again every 30 s.
  - Finance adds the mapping on the BC page. The exception is resolved and the case completes **by itself**. Nobody touches the translator.
  - BC's item list can include each item's ClinicBuddy codes (`?sourceType=CLINICBUDDY`), so the master data sync needs no mapping either.
- **Order and reliability.**
  - Per-case order: customer → job → item usage → reimbursement → co-payment → complete.
  - Retries with backoff, and idempotent `externalId`s, so a full replay changes nothing in BC.
- **Reconciliation.** Every ClinicBuddy case is checked against its BC job: units, payer share, patient fee and status.
- **Two directions.** Transactions flow ClinicBuddy → BC. Master data (price, stock) flows BC → ClinicBuddy. The translator initiates both, and BC never calls the EMR.

**Findings so far:**
- **Mapping Setup must not live in the middle.** In the first version the adapter kept the mapping in its own store. When the adapter was rebuilt, a mapping added through its UI was gone and that case blocked again. With the mapping moved into BC, the same replay blocks nothing. This supports ADR-0001 rev. 2.
- **Slimming the adapter removed** its mapping table, its mapping editor and the mapping lookups: the translator no longer knows any BC values. What is left (cursor, per-case queue, links, reconciliation) is what Service Bus and a Function would do in Azure.
- **A sequential sender is slow when BC is slow.** Each gateway timeout holds the send loop for 5 s, so a bad spell in BC delays every case, not just one. A real translator would send cases in parallel (e.g. Service Bus sessions).
- **BC (simulated) requires a customer on every job**, so the adapter creates the patient as a customer when the case opens. Whether real BC needs that is an open question in ADR-0003.
- **Amounts:** ClinicBuddy charges in SEK/NOK while BC item prices are in its own currency. Currency is not modelled here.

Simulation helpers:
- `npm run dev:clinicbuddy` starts only these two services, next to a running stack.
- `POST http://localhost:4100/admin/stock {"itemNo":"PRO-1103","quantity":10}` restocks BC.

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
   an ERP per region; FHIR write (`POST DeviceRequest`) and SMART on FHIR scopes.
