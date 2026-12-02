# Walkthrough: from patient to device on the job

A guided test of the whole chain, about 20 minutes: pick a patient, create a prescription, order a real Össur item
(from Profisee) in Business Central, let Procurement order it, receive it, put it on the patient's job.
After each step, **You should see** says what proves it worked.

Two roles, two browser tabs:

| Tab | Who | Where |
|---|---|---|
| **A: EMR** | the CPO, Morgan Hale | http://localhost:5174 |
| **B: BC back office** | Procurement / Finance | http://localhost:4100/#purchasing |

The purchasing pages the CPO uses are Business Central pages shown inside the EMR (the selling point: no Purchase
Module web app in between). Tab B is BC's own back office.

## 0. Before you start

1. In Git Bash: `cd ~/dev/emblaEMR && npm run dev:core` (or `npm run dev`). Wait for `VITE ... ready`.
2. Tab A: sign in as `regional@embla.example`, password `embla`, clinic **Embla Clinic Boston**. You are Morgan Hale, CPO.
3. Tab B: open http://localhost:4100/#purchasing (no sign-in).
4. Real Össur items must be in BC's catalog (done 2.12.2026). Check: in tab B nothing to do; in step 4 the search finds
   "BALANCE FOOT". If it doesn't: `node bc/scripts/profisee-sync.mjs --pages 1783-2017 --size 500 --company 334` (about 10 min).

## 1. Find the patient

Top search bar → type `Davis` → pick **Lucie Davis (#109)**.

**You should see:** the patient screen. Left: profile, balances and **Patient Prescriptions**, each with a BC job no.
(green tag, e.g. `J00028`) and the buttons **🛒 Order · From stock · Orders**.

## 2. Create a prescription (this opens a job in BC)

Left: **New Prescription** (or the **Work in Progress** tab → **New order**).
Type **Prosthesis**, side **Left**, any diagnosis, practitioner `Morgan Hale`, item **Below-knee prosthesis** qty 1 → **Create order**.

**You should see:** the order page `ORD-000xx`. Within a few seconds the top right shows
**Purchasing · BC job J000xx** with **🛒 Order devices / Consume from stock / Orders & devices**. If not, reload the page:
the EMR sends "create job" to BC in the background.

## 3. Open purchasing for this prescription

Click **🛒 Order devices** (top right of the order page).

**You should see:** the patient's **Purchasing** tab, with BC's **New order** page inside it. The chips at the top say
JOB `J000xx`, PATIENT Lucie Davis, CASE `ORD-000xx`, CPO Morgan Hale. Five tabs: New order · Consume from stock ·
Order history · Job summary · Received devices. (Tip: the button left of the search bar folds the EMR menu away for more room.)

## 4. Order a device

1. Search `balance foot s c1 s22`.
2. **You should see:** "BALANCE FOOT S C1 S22 L / LBR / R / RBR", vendor **Ossur Americas Inc**, **$551.00**, tag
   **Profisee** (from Profisee, not yet a BC item). Same items and prices as in the Purchase Module.
3. **+ Add** on `BSP0122L`. It appears in the **Basket** with the total.
4. **Delivery**: requested delivery date a week from today. Leave Acute unticked.
5. **Send order**.

**You should see:** a green message `PR-000xx sent: 1 To Be Ordered`, and the line under **Purchase requests for this
job**. BC created the item from the catalog as item no. **3100000097** (the clinic's NAV code from Profisee).

*Optional, to see a rule:* add `ORT-2001` with qty **25** and send: that line goes **On Hold** (over the clinic limit of 20).

## 5. Follow it in Order history

Tab **Order history**.

**You should see:** your line with status **To Be Ordered**; the cue "To be ordered" counts it. Click the line: the side
panel shows PO (none yet), vendor, and the timeline with only **Requested** done.

## 6. Procurement orders it (tab B)

Tab B, section **Purchase requests from CPOs**: your line, **To Be Ordered**.
Click **Requisition worksheet: Carry Out Action Message**.

**You should see:** the line becomes **Ordered** and gets a PO no.; the PO is listed under **Purchase orders**.
(An On Hold line has **Release** / **Cancel** here.)
Back in tab A → Order history (wait a few seconds or reload): **Ordered**, PO no. in the side panel.

## 7. The vendor confirms a date (tab B)

**Purchase orders** → your PO → **Vendor confirms** (it takes your requested date as the promised date).

**You should see** in tab A: **Expected** = the promised date; timeline **Ordered ✓, Vendor confirmed ✓**.
(If the promised date passes without receipt the line turns **Delayed**, like the microprocessor knee on `J00026`.)

## 8. The goods arrive (tab B)

**Purchase orders** → your PO → **Receive**.

**You should see** in tab A:
- Order history: **Received**, with a **Delivered** date.
- **Received devices**: the Balance Foot under your job, "Purchase receipt", PO no.
- The item is now on the clinic's stock (BC location MAIN).

## 9. Put it on the patient's job (consume from stock)

Tab **Consume from stock** → in the big scan box type `3100000097` → Enter.
(A real clinic scans the barcode. Lot- or serial-tracked items ask for the lot/serial; try **Test barcodes** → a GS1 label.)
The line appears on the right → **Post to job**.

**You should see:** "1 line(s) posted to job J000xx", the item under **Items posted to this job**, and in
**Received devices** a second row "Scanned to job".

## 10. Job summary

Tab **Job summary**.

**You should see:** ordered, received and consumed amounts for this job, the bar (green = received), orders and
consumed items side by side.

## 11. The clinic's view

EMR menu **Purchasing → Clinic Order History**.

**You should see:** "All orders in the clinic": every line of every patient, yours included, with cues (Delayed, On hold …).
Click your line → **Open in the patient's purchasing** → you are back on Lucie Davis's Purchasing tab, on that line.
**Purchasing → New Order** lists the open prescriptions to order for.

## 12. Optional: finish the prescription

Back on the order page (tab A): **Move to …** through the steps to **Delivered** (serial numbers for serial-tracked items).
BC then books the usage and invoices the payer and the patient (see DEMO.md act 1).

## If something is off

| Problem | Fix |
|---|---|
| No **Purchasing · BC job** on the order page | Reload after a few seconds; check **Maintenance → Integration (BC)** for a failed message |
| Search finds no "BALANCE FOOT" | The Profisee sync hasn't run on this machine: step 0.4 |
| Page shows old data | Reload (tab A) or **↻ Refresh**; Order history polls every few seconds |
| BC pages don't load at all | BC (:4100) is down: in Git Bash Ctrl+C, then `npm run dev:core` |
| Old look on BC pages | Ctrl+Shift+R |
