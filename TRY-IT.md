# Try it: a guided tour

Hands-on practice before talking to the people who run the real systems. Everything is synthetic: Synthea patients, fake personnummer, simulated ClinicBuddy and Business Central.

Start everything with `npm run dev` (nine processes), then follow the tours below. Every password is `embla`.

| Open | What it stands in for |
|---|---|
| http://localhost:5174 | emblaEMR: an O&P EMR like **Nymbl** (US, EU, AU clinics) |
| http://localhost:4500 | **ClinicBuddy**, the Scandinavian EMR (simulated) |
| http://localhost:4600 | The **translator**: the Embla-owned adapter from the ClinicBuddy → BC architecture (option B) |
| http://localhost:4100 | **Business Central**: integration exceptions and Mapping Setup |

## Tour 1: from a prosthesis order to a BC job (Nymbl-style)

1. Sign in at http://localhost:5174 as `cpo@boston.example` (a prosthetist in the Boston clinic).
2. **Patients** → filter on O&P patients → open one → **Orders** tab → create a new order (e.g. a below-knee prosthesis) and add items from the catalogue.
3. Move the order through the workflow: evaluation → measurement → fabrication → fitting → delivered.
4. On the order, open **Order → Business Central**: you see each message sent to BC (create customer, create job, post items), its status and attempts, and the BC job with item usage and invoices.
5. Open BC itself at http://localhost:4100 → **Jobs**, and click your job: the job ledger entries, the planning lines (insurer's and patient's share) and the posted invoices. **Customers** shows what BC knows about the patient.
6. Sign in as `billing@boston.example` to see the same patient from billing's side.

**Look for:** which EMR events cause which BC calls, and how little patient data goes to BC (name and address only).

## Tour 2: when BC is down

1. As `admin@boston.example`, open **Integration** and switch on the option that makes BC fail on purpose.
2. Change an order. Its messages wait in the **outbox** and retry with backoff.
3. Switch BC back on. The messages go through, and the BC job still ends up with exactly one of everything (idempotency).

**Look for:** why a transactional outbox and an `externalId` matter. These are good questions for the real integration: what does Nymbl do today when BC is unavailable?

## Tour 3: ClinicBuddy → BC with a missing mapping

1. In ClinicBuddy (http://localhost:4500), use the buttons to play out a visit for a patient: open case, deliveries, payer share, patient fee, close.
2. In the translator (http://localhost:4600), watch the messages go to BC and the case reconcile against its BC job.
3. Back in ClinicBuddy, use the button that adds an **unmapped article** (`CB-KOM-20`) to a case.
4. The translator **parks** the case: BC answered `MAPPING_MISSING`.
5. In BC (http://localhost:4100), open **Integration exceptions**, then add the missing line in **Mapping Setup** (Source Type `CLINICBUDDY`, External Value `CB-KOM-20` → a BC item).
6. Within 30 seconds the case completes by itself. Nobody touches the translator.

**Look for:** the mapping lives in BC, where Finance owns it, not in the middle. That is the main point of ADR-0001.

## Questions to take to Jakob and Einar Freyr

- How does ClinicBuddy (and NAV) data reach BC today? Files, manual entry, an integration?
- Which BC APIs does Nymbl call, and through APIM with which authentication?
- How is the Mapping Setup table used today, and who maintains it?
- Does a BC job always need a customer? What is the minimum patient data BC needs?
- What happens today when an integration message fails: who sees it, and who fixes it?
- Can I get a BC sandbox with demo data and API access to try the real APIs?
