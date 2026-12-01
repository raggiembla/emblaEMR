# Business demo: one back office for every clinic system

A click-by-click script for the business demo. About 10 minutes of live demo inside a 25-minute slot.
Slides: https://claude.ai/artifact/2qqxkMyfCxW5q7EdYxpsey (10 slides, speaker notes on each).

Everything is synthetic: Synthea patients, fake personnummer, simulated ClinicBuddy and Business Central. Say so once at the start.

## Running order

| Time | What | Where |
|---|---|---|
| 0–5 min | Slides 1–4: the problem, the idea, the nine services | Slides |
| 5–6 min | Slide 5: the three acts | Slides |
| 6–17 min | **Live demo:** acts 1, 2, 3, then a look behind the scenes (act 4, purchasing, can replace act 2 or 3) | Browser |
| 17–22 min | Slides 6–9: HIPAA/GDPR, what's proven, AI, use cases | Slides |
| 22–25 min | Slide 10: the ask, then questions | Slides |

## Before the meeting (15 minutes earlier)

1. Start everything fresh. In Git Bash: `cd ~/dev/emblaEMR && npm run dev`. Wait for `VITE ... ready` (about 30 s).
   Only acts 1, 3 and 4 (no ClinicBuddy, no EU/AU)? `npm run dev:core` starts 5 processes instead of 9 and needs far less memory.
2. Check that all nine are up: http://localhost:5174, :4100, :4500, :4600 open in the browser.
3. **Injected failures must be 0%.** A BC restart sets it back to 0, but check the Integration page anyway.
4. Make sure items have stock: in BC (http://localhost:4100/#purchasing) click **Create purchase orders for all suggestions**, then **Receive** on each order. The Items tab badge must not say "out of stock".
5. Open these tabs, in this order, and zoom the browser to 125% so the room can read it:
   1. emblaEMR, signed in as `frontdesk@boston.example` (password `embla`); you switch to `cpo@boston.example` after registering
   2. emblaEMR in a **second window** (sign-in is per tab), signed in as `billing@boston.example`
   3. Business Central: http://localhost:4100/#jobs (tabs: Jobs, Customers, Items, Integration; the Items tab shows if anything is out of stock)
   4. ClinicBuddy: http://localhost:4500
   5. Translator: http://localhost:4600
6. **Dry run once:** create an order and deliver it, so you know the clicks. That order stays as a "previous patient".
7. Close Teams/Outlook notifications. Have the slides in another window.

## Act 1: a new patient's prosthesis becomes a BC job (4 min)

**Tab 1, front desk in Boston.**

1. **Patients** → **New patient**. Fill in a made-up name, date of birth, sex, an address in Boston, insurance **Medicare**, referral reason **History of lower limb amputation**. **Register patient**.
   *Say:* "A referral comes in. The front desk registers the patient. Their data is stored in the US region only, and the registration is logged."
2. **Sign out**, sign in as `cpo@boston.example`. **Patients** → search the new name → open the patient.
   *Say:* "This is our clinician's view, like Nymbl. The front desk can't see diagnoses; the clinician can."
3. **Orders** tab → **New order**: a below-knee prosthesis, side, the diagnosis from the referral, items from the catalogue.
   *Say:* "The catalogue and stock come from Business Central. The clinic never logs into BC."
4. Move the order: evaluation → measurement → fabrication → fitting → **delivered**. The delivery panel asks for a
   serial number per serial-tracked device (type e.g. `KN-2026-001`) and lists exactly what goes to BC; **Confirm delivery**.
   *Say:* "BC opens the case the moment we order, and books the items and invoices the moment we deliver. The serial number
   the CPO reads off the knee goes with it, so the device is traceable."
   (Create order → customer + empty job in BC. Delivered → item usage, insurer share, patient invoice, job completed. About 15 s later BC's Job Queue invoices it.)
5. **Scroll to the bottom** of the order page, below *History*, to the card **Business Central · Job J000…**: the messages sent (customer, job, items, reimbursement, co-payment) and the BC job with item usage and invoices.
6. **Tab 3, BC** → **Jobs** tab → click the new job line; the details open right below it: item usage with serial numbers, the insurer's and patient's share, then the invoices (BC's Job Queue invoices within about 15 s).
   *Say:* "Finance didn't type anything. The patient case is a job, and the invoices made themselves."
7. Click the job's **customer** (a link): the **Customers** tab opens on that patient. *"This is all BC knows about the patient we registered five minutes ago: name and address. No diagnosis, no date of birth."*

## Act 2: a Stockholm visit with an unknown code (3 min)

**Tab 4, ClinicBuddy.**

1. Click **Simulate 1 visit**. A case appears with ClinicBuddy's own codes (article, payer, clinic) and a clinical note.
   *Say:* "Different system, different codes, Swedish payer. Same contract into BC."
2. **Tab 5, translator:** the case goes through and reconciles against its BC job.
3. Back in ClinicBuddy: **Simulate a visit with an unmapped article** (`CB-KOM-20`).
4. Translator: the case is **parked**. BC answered "mapping missing".
   *Say:* "BC refuses a code it doesn't know. Nothing wrong gets booked."
5. **Tab 3, BC**: the **Integration** tab now shows a red "1 open". Open it: the unknown code is under *Integration exceptions*. Click **Map…**, and in **Mapping Setup** add Source Type `CLINICBUDDY`, External Value `CB-KOM-20` → a BC item (e.g. `ORT-2001`). **Save**.
6. Wait up to 30 s: the case completes **by itself**.
   *Say:* "Finance fixed it in BC, in their own tool. Nobody touched IT. The clinical note never left ClinicBuddy."

## Act 3: Business Central goes down (3 min)

**Tab 2, billing in Boston.**

1. **Integration** → set **Injected failures** to **50%**.
   *Say:* "Now half of every call to BC fails, as on a bad day in the cloud."
2. **Tab 1, CPO:** create an order for another patient and take it all the way to **delivered**. The clinic is not blocked.
3. **Tab 3, BC** → **API Log** tab: the failed calls (503) in red, and the slow answers BC committed but the gateway cut off ("Injected slow response after commit"), each with its correlation id. **Errors only** shows just the 503s. *Say:* "Every call is traced, end to end."
4. **Tab 2:** watch the **Outbox**: messages wait, attempts climb (2, 4, 8 s…). The **API Log** shows each call with its trace id.
5. Set Injected failures back to **0%**. Everything turns **Sent**.
6. **BC** → the job: exactly one of everything.
   *Say:* "Nothing lost, nothing booked twice. That is what makes Finance trust an integration."

## Act 4: purchasing without the Purchase Module (4 min)

The point: the clinic's purchasing screens are **Business Central pages** opened from the EMR. No Purchase Module web
app and no middleware in between, and the screens are denser and more modern than the Purchase Module users complain about.

**Tab 1, CPO.** Before the meeting: run `node bc/scripts/purchasing-demo.mjs` once (adds orders in every state to the
patient with the most BC jobs, Lucie Davis in the local data; dates are relative to today). Open that patient.

1. Patient screen → tab **Purchasing** (marked BC). The BC page opens inside the patient screen for the prescription's job.
   *Say:* "This is Business Central, not the EMR. The CPO never leaves the patient, and there is no third system."
2. **New order:** search `knee` (or a vendor item no.); items with a **Profisee** tag come from Profisee's vendor price lists
   and are created in BC when ordered. Add two items, set **Requested delivery date**, **Send order**.
   *Say:* "BC routes each line: within the rules it goes to the requisition worksheet, over the limit it waits for Procurement,
   acute goes straight to a purchase order."
3. **Order history:** the cues at the top. Click **Delayed**: the microprocessor knee, promised last week, not received.
   Click the line: the side panel shows PO, vendor, and the timeline requested → ordered → confirmed → received (red).
   *Say:* "In the Purchase Module this took a tall row per line and a separate screen per job. Here it's one list for the
   patient, filtered with one click."
4. **Job summary:** what's received, ordered and not yet ordered for this job, and what was consumed from stock.
5. **Received devices:** every device the patient got, from purchase receipts and from scanning, with lot/serial, grouped by job.
   **Returns** goes to the Return app.
6. **Consume from stock:** open **Test barcodes**, click a GS1 label; the lot comes from the label. **Post to job**.
   Back on **Received devices** the item is there.
7. **Tab 3, BC** → **Purchasing** tab: Procurement's side. **Release** the line on hold or **Carry out** the worksheet;
   the CPO's Order history follows within seconds.

## Behind the scenes (1 min, optional)

- **Audit log:** sign in as the clinic admin (listed on the sign-in page) → **Audit log**: the patient's registration (`create`) at the top, then every look at patient data, including refused ones. *"The admin sees who looked, but can't open a record."*
- **Access by role:** as billing, open a patient's diagnoses → refused, and it shows up in the audit log.
- **Regions:** sign in as a Reykjavík user: different clinic, different database. EU orders are not sent to the US BC (the order history says why).

## If something goes wrong

| Problem | Fix |
|---|---|
| A page doesn't load | Check the Git Bash window. Restart with Ctrl+C, then `npm run dev` |
| Act 1 order fails with "insufficient inventory" | Restock (step 4 above) and click **Retry** on the message |
| Act 2 case doesn't complete | Check the mapping's spelling (`CB-KOM-20`) and that the BC item exists; wait 30 s |
| Messages stuck after act 3 | Make sure Injected failures is 0%; click Retry on failed messages |

Fallback: if the live demo breaks, keep talking through slide 5 and offer a one-on-one demo afterwards.

## Likely questions

- **Is this the real BC?** No, a simulation shaped like the Clinic ERP Template's APIs. The ask is a sandbox to prove it on the real one.
- **Is it HIPAA/GDPR compliant?** It's built to the core principles (minimum data, regions, roles, audit). Certification needs a security review, a DPIA and legal sign-off.
- **Are we building our own EMR?** Not now. Each region chooses its EMR. An AI-first emblaEMR is an option for later, and the contract keeps BC unchanged either way.
- **How long would the pilot take?** Depends on BC sandbox access and how ClinicBuddy data can be read. Both are open questions.
