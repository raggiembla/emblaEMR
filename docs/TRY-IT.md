# Try it: a guided tour

Hands-on practice before talking to the people who run the real systems. Everything is synthetic: Synthea patients, fake personnummer, simulated ClinicBuddy and Business Central.

Start everything with `npm run dev` (nine processes), then follow the tours below. Every password is `embla`.

| Open | What it stands in for |
|---|---|
| http://localhost:5174 | emblaEMR: an O&P EMR like **Nymbl** (US, EU, AU clinics) |
| http://localhost:4500 | **ClinicBuddy**, the Scandinavian EMR (simulated) |
| http://localhost:4600 | The **translator**: the Embla-owned adapter from the ClinicBuddy → BC architecture (option B) |
| http://localhost:4100 | **Business Central**: tabs for Jobs, Customers, Items and Integration (exceptions and Mapping Setup). Every table can be filtered and sorted |

## Tour 1: from a prosthesis order to a BC job (Nymbl-style)

1. Sign in at http://localhost:5174 as `cpo@boston.example` (a prosthetist in the Boston clinic).
2. **Patients** → filter on O&P patients → open one → **Orders** tab → create a new order (e.g. a below-knee prosthesis) and add items from the catalogue.
3. Move the order through the workflow: evaluation → measurement → fabrication → fitting → delivered. **Move to Delivered** opens a panel: type a serial number for each serial-tracked device (any text, e.g. `KN-2026-001`) and check the list of what goes to Business Central, then **Confirm delivery**.
4. On the order page, **scroll to the bottom**, below *History*, to the card titled **Business Central · Job J000…** (it appears once the order is created). There you see each message sent to BC (create customer, create job, post items), its status and attempts, and the BC job with item usage and invoices.
5. Open BC itself at http://localhost:4100 → **Jobs** tab, and click your job: right below the line you see the job ledger entries, the planning lines (insurer's and patient's share) and the posted invoices. Click the job's customer to see, on the **Customers** tab, what BC knows about the patient.
6. Sign in as `billing@boston.example` to see the same patient from billing's side.

**Look for:** which EMR events cause which BC calls, and how little patient data goes to BC (name and address only).

## Tour 2: when BC is down

You need two users at once. Sign-in is per browser tab, so use two tabs.

1. **Tab 1:** sign in as `billing@boston.example` (billing manages the integration; admin and CPO can't). Open **Integration** and set **Injected failures** under Business Central to **50%**. Half of BC's write calls now fail: either a 503 before BC does anything, or BC commits but answers too late and the gateway returns a 504.
2. **Tab 2:** as `cpo@boston.example`, create a new order for another patient and move it all the way to **Delivered**.
3. **Tab 1:** watch the **Outbox**: messages stay pending, attempts climb and the wait grows (2, 4, 8… s, up to 60 s). The **API Log** shows every call with its correlation id.
4. Set Injected failures back to **0%**. Everything ends up **Sent**, and the BC job (http://localhost:4100 → Jobs) still has exactly one of everything (idempotency).

The failure rate lives in BC's memory: restarting BC sets it back to 0%.

**Look for:** why a transactional outbox and an `externalId` matter. These are good questions for the real integration: what does Nymbl do today when BC is unavailable?

## Tour 3: ClinicBuddy → BC with a missing mapping

1. In ClinicBuddy (http://localhost:4500), use the buttons to play out a visit for a patient: open case, deliveries, payer share, patient fee, close.
2. In the translator (http://localhost:4600), watch the messages go to BC and the case reconcile against its BC job.
3. Back in ClinicBuddy, use the button that adds an **unmapped article** (`CB-KOM-20`) to a case.
4. The translator **parks** the case: BC answered `MAPPING_MISSING`.
5. In BC, open the **Integration** tab (http://localhost:4100/#integration; it shows "1 open"), click **Map…** on the exception, then add the missing line in **Mapping Setup** (Source Type `CLINICBUDDY`, External Value `CB-KOM-20` → a BC item).
6. Within 30 seconds the case completes by itself. Nobody touches the translator.

**Look for:** the mapping lives in BC, where Finance owns it, not in the middle. That is the main point of ADR-0001.

## Tour 4: talk to the APIs yourself with curl

Everything above is plain REST with JSON over HTTP. Run these in Git Bash. Add `-i` to see the response headers (status, `x-correlation-id`), and pipe JSON through `python -m json.tool` to pretty-print it.

### Business Central through the gateway (simulated APIM)

The EMR calls BC at `localhost:4200/bc/...` with the header `Ocp-Apim-Subscription-Key`, the same header name real Azure APIM uses. The gateway checks the key, adds a correlation id and forwards the call to BC at `localhost:4100`.

```sh
# A shortcut for the key header (emr-dev-key = emblaEMR's subscription)
KEY="Ocp-Apim-Subscription-Key: emr-dev-key"
GW=localhost:4200/bc

# 1. No key: the gateway refuses (401)
curl -s -i $GW/cliniccommercial/items | head -1

# 2. Read BC's items: price, HCPCS code, serial tracking, inventory
curl -s -H "$KEY" $GW/cliniccommercial/items | python -m json.tool

# 3. Stock for one item per location
curl -s -H "$KEY" $GW/cliniccommercial/items/PRO-1001/stock

# 4. Customers and jobs
curl -s -H "$KEY" $GW/cliniccommercial/customers | python -m json.tool
curl -s -H "$KEY" $GW/job/jobs | python -m json.tool
curl -s -H "$KEY" $GW/job/jobs/J00011 | python -m json.tool    # one job with ledger entries, planning lines, invoices
```

**Play a whole patient case yourself**, the same calls the EMR makes. Each call carries an `externalId`. Send any of them twice and BC returns what it created the first time (200 instead of 201).

```sh
H="Content-Type: application/json"

# Create Customer → note the "no" in the answer, e.g. C00010
curl -s -X POST $GW/cliniccommercial/customers -H "$KEY" -H "$H" \
  -d '{"externalId":"my-patient-1","name":"Jane Test","address":"1 Main St, Boston MA"}'

# Create Job for that customer → note the job "no", e.g. J00012
curl -s -X POST $GW/job/jobs -H "$KEY" -H "$H" \
  -d '{"externalId":"my-case-1","customerNo":"C00010","description":"My test case · prosthesis"}'

JOB=J00012   # put your job number here

# Post Item To Job: a serial-tracked prosthesis (one unit per line, serial required)
curl -s -X POST $GW/job/jobs/$JOB/itemUsage -H "$KEY" -H "$H" \
  -d '{"externalId":"my-case-1:item:1","itemNo":"PRO-1001","quantity":1,"serialNo":"SN-MY-0001"}'

# Job Reimbursement: the insurer's share (invoiced later by BC's Job Queue)
curl -s -X POST $GW/job/jobs/$JOB/reimbursement -H "$KEY" -H "$H" \
  -d '{"externalId":"my-case-1:reimbursement","billTo":"Medicare","amount":3360}'

# Co-Payment Invoice: the patient's share, invoiced at once
curl -s -X POST $GW/job/jobs/$JOB/coPaymentInvoice -H "$KEY" -H "$H" \
  -d '{"externalId":"my-case-1:co-payment","amount":840}'

# Complete Job: within 15 s BC's Job Queue invoices it and the status becomes Invoiced
curl -s -X POST $GW/job/jobs/$JOB/complete -H "$KEY" -H "$H"
curl -s -H "$KEY" $GW/job/jobs/$JOB | python -m json.tool
```

**Things to try:**
- Send the Create Customer call again with the same `externalId`: same customer, status 200.
- Post item usage **without** `serialNo` for `PRO-1001`: BC refuses (400), because the item is serial-tracked.
- Post item usage to a completed job: BC refuses, because the job is closed.
- Post `PRO-1103` until stock runs out: you get **409 Insufficient inventory**. Restock with
  `curl -s -X POST localhost:4100/admin/stock -H "$H" -d '{"itemNo":"PRO-1103","quantity":10}'`
- Use ClinicBuddy's codes instead of BC's, and let BC translate them through Mapping Setup:
  `-d '{"externalId":"my-case-1:item:2","sourceType":"CLINICBUDDY","externalItemCode":"CB-UB-301","quantity":1,"serialNo":"SN-MY-0002"}'`.
  An unknown code (e.g. `CB-NOPE`) returns **422 MAPPING_MISSING** and appears under Integration exceptions on the BC page.

### BC's own setup and the simulation controls (direct to BC, not through the gateway)

```sh
curl -s localhost:4100/setup/mappingSetup?sourceType=CLINICBUDDY | python -m json.tool   # Mapping Setup
curl -s localhost:4100/setup/integrationExceptions | python -m json.tool                 # unresolved codes
curl -s "localhost:4100/admin/apiLog?limit=10" | python -m json.tool                     # every integration call, with correlation id

# Add a mapping (what Finance does on the BC page)
curl -s -X PUT localhost:4100/setup/mappingSetup -H "$H" \
  -d '{"sourceType":"CLINICBUDDY","kind":"article","externalValue":"CB-NOPE","localValue":"ORT-2001"}'

# Make BC unreliable (0 to 1), then back to normal
curl -s -X POST localhost:4100/admin/chaos -H "$H" -d '{"failureRate":0.5}'
curl -s -X POST localhost:4100/admin/chaos -H "$H" -d '{"failureRate":0}'
```

### The EMR's FHIR API (with a sign-in token)

The EMR's own APIs need a token from the control plane, like an OAuth token from Entra ID in real life.

```sh
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login -H "$H" \
  -d '{"email":"cpo@boston.example","password":"embla"}' | python -c "import json,sys; print(json.load(sys.stdin)['token'])")

curl -s -H "Authorization: Bearer $TOKEN" "localhost:4000/fhir/r4/Patient?_count=2" | python -m json.tool
curl -s -H "Authorization: Bearer $TOKEN" localhost:4000/fhir/r4/DeviceRequest | python -m json.tool   # orders as FHIR
curl -s -H "Authorization: Bearer $TOKEN" localhost:4000/fhir/r4/metadata | python -m json.tool        # what the server supports
```

Take a patient `id` from the first call and read their diagnoses: `"localhost:4000/fhir/r4/Condition?patient=<id>"`. Then sign in as `billing@boston.example` and try the same: billing is not allowed to see clinical data (403), and the attempt lands in the audit log.

### ClinicBuddy's event feed (what the translator reads)

```sh
curl -s localhost:4500/api/reference | python -m json.tool                                  # clinics and payers, in ClinicBuddy's codes
curl -s -H "x-api-key: cb-dev-key" "localhost:4500/api/events?after=0&limit=5" | python -m json.tool
```

The translator remembers the last `seq` it has read and asks for `?after=<seq>`, so it never misses or repeats an event.

## Questions to take to Jakob and Einar Freyr

- How does ClinicBuddy (and NAV) data reach BC today? Files, manual entry, an integration?
- Which BC APIs does Nymbl call, and through APIM with which authentication?
- How is the Mapping Setup table used today, and who maintains it?
- Does a BC job always need a customer? What is the minimum patient data BC needs?
- What happens today when an integration message fails: who sees it, and who fixes it?
- Can I get a BC sandbox with demo data and API access to try the real APIs?
