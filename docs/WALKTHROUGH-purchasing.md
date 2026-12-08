# Walkthrough: from patient to device on the job

A guided test of the whole chain, about 20 minutes. You create a prescription for a patient, order a real Össur
item (from Profisee) in Business Central, let Procurement order it from the vendor, receive it, and put it on the
patient's job. Every step says **where** to click, **what** to type and **what you should see**.

Words used here:

| Word | Means |
|---|---|
| **Prescription** | the patient's case in the EMR (e.g. `ORD-00006`). Creating one opens a **job** in BC. |
| **Job** | the prescription in Business Central (e.g. `J00025`): everything ordered and used for it is booked there. |
| **Order** (in Purchasing) | ordering devices from a vendor for a job. |

With **Demo on** (switch top left), the buttons to press glow and carry the step's number. When one step needs several
clicks on the same page they are lettered in order: **4a**, then **4b**, then **4c**. A number you have used turns grey
with a ✓, so the next orange one is always the next to press. **Reset demo** makes them all orange again.

You use two browser tabs:

| Tab | You are | Address |
|---|---|---|
| **A: EMR** | Morgan Hale, CPO (clinician) | http://localhost:5174 |
| **B: BC back office** | Procurement (orders from vendors) | http://localhost:4100/#purchasing |

---

## 0. Start

1. Git Bash: `cd ~/dev/emblaEMR && npm run dev:core`. Wait until it says `VITE ... ready`.
2. **Tab A**: open http://localhost:5174. Sign in: email `regional@embla.example`, password `embla`, clinic
   **Embla Clinic Boston**. Bottom left now says **Morgan Hale, CPO (clinician)**.
3. **Tab B**: open http://localhost:4100/#purchasing. The page title is *Business Central*, tab **Purchasing** is selected.

---

## 1. Open the patient (tab A)

1. Click the search bar at the very top (*Search Patient by Name, ID, SSN…*). Type `Davis`.
2. In the list that drops down, click **# 109 | Davis, Lucie**.

**You should see:** the patient screen. On the left: her photo circle "LD", then the blue balance box, then
**Patient Prescriptions** with three old, delivered prescriptions. On the right: a dark tab bar
(*Patient Summary, Personal Information, … Purchasing BC …*).

## 2. Create a prescription (tab A)

1. **(2a)** On the left, in the **Patient Prescriptions** box, click the dark button **New Prescription** (top right of the box).
2. A form **New prescription** opens on the right. Fill in:
   - **Type**: `Prosthesis`
   - **Side**: `Left`
   - **Diagnosis**: `History of lower limb amputation (situation) ★`
   - **Practitioner**: `Morgan Hale`
3. The list below has two parts: **Billing codes (HCPCS)**, what the payer is billed for, and **Finished goods from stock**.
   In the search box above it type `L5981`, and set **Qty** `1` on the billing code **Energy-storing carbon foot**
   (HCPCS L5981). The foot itself is ordered in Purchasing (step 4); the code is what goes on the bill.
4. **(2b)** Bottom right: click **Create prescription** (once).

**You should see:** a new page with the prescription's number at the top, e.g. **ORD-00006 · Prosthesis** with a pink
*Referral* tag. Within a few seconds, on the **right side of that header**, this appears:
*Purchasing · BC job J00025* and three buttons **🛒 Order devices**, **Consume from stock**, **Orders & devices**.
(If they don't appear within 10 seconds, reload the page.) Write down your job no.: `J000__`.

5. **(2c)** Click **Move to Evaluation** (under the status steps): the CPO evaluates the patient and decides the device.
6. **(2d)** Click **Move to Measurement**: measuring, casting or a 3D scan.

**Why before ordering:** in a clinic the physician sends the referral, the clinic opens the prescription, and the CPO
orders parts only after the evaluation and the measurement, when the design and the L-codes are known (usually also
after the physician has signed the order and the payer has approved it). If you press **Order devices** while the
prescription is still in Referral or Evaluation, the EMR asks first.

## 3. Open Purchasing for this prescription (tab A)

Click the blue **🛒 Order devices** (top right of the prescription page).

**You should see:** you are back on Lucie Davis, tab **Purchasing** (white, selected). Inside it, the Business
Central page:
- a line of grey labels: **JOB** J000__ · **PAYER** Medicare · **CASE** ORD-000__ · **LOCATION** MAIN · **CPO** Morgan Hale
- below it **five tabs**: **New order** (selected, blue) · Consume from stock · Order history · Job summary · Received devices
- left: **Add products** (search and item list); right: **Basket** and **Delivery**.
- under the search box: **Devices for this prescription's billing codes:** a blue chip **L5981 · Energy-storing carbon foot**.
  The list shows the devices that carry that code (e.g. PRO-1102). **All items** removes the filter; typing in the search
  box does too.

Tip: the square button left of the top search bar hides the EMR menu and gives the page more room.

## 4. Order the device (tab A, tab New order)

1. **(4a)** Click the search box in **Add products** (*Item no., description, vendor item no. or HCPCS*). Type exactly:
   `balance foot s c1 s22`
2. **You should see** at the top **BALANCE FOOT S C1 S22 L / LBR / R / RBR** (best matches first; the words can be in
   any order and may be cut short, e.g. `foot balance s22` or `bala foot`), vendor
   **Ossur Americas Inc**, unit cost **$551.00**, each with a yellow **Profisee** tag (= from Profisee, not yet in BC).
3. **(4b)** On the row **BSP0122L** (BALANCE FOOT S C1 S22 L), click the blue **🛒 Add** button at the far right.
4. **You should see** the item in the **Basket** on the right, qty 1, total cost **$551.00**.
5. In **Delivery** (right, under the basket):
   - **Delivery**: `To clinician`
   - **Requested delivery date**: a date one week from today
   - leave **Acute** and **Already ordered on the vendor's website** unticked
6. **(4c)** Click the blue **Send order** at the bottom of **Delivery**.

**You should see:** a green bar at the top: **PR-000__ sent: 1 To Be Ordered. See it in Order history →**. The basket
is empty again; you stay on New order in case you want to order more for this job.
(If it says **1 Ordered** instead, a box in Delivery was ticked: Acute or "Already ordered on the vendor's website" make
the purchase order at once and skip Procurement. Then skip step 6 and go straight to step 7.)
Under the item list, **Purchase requests for this job** shows your line with status **To Be Ordered**.
BC has now created the item with the clinic's item no. **3100000097**.

## 5. See it in Order history (tab A)

1. Click the tab **Order history** (third of the five tabs).
2. **You should see** boxes on top (*Open lines, To be ordered, …*) and a list below with your line:
   job J000__, **BALANCE FOOT S C1 S22 L**, status **To Be Ordered** (grey), item no. **3100000097**, Ossur Americas Inc.
3. Click the line. **You should see** a panel on the right: details and a timeline where only **Requested** is green.
4. Leave tab A here.

## 6. Procurement orders it from the vendor (tab B)

1. **(6a)** Go to **tab B**: a separate browser tab, not inside the EMR. Open it with the small link **Procurement in BC ↗** at the
   top right of the purchasing page (or type http://localhost:4100/#purchasing). It has a dark green header
   *Business Central (simulated)* and the tabs *Jobs · Customers · Items · **Purchasing** · Integration · API Log*.
   If it was already open, reload it (F5).
2. Section **Purchase requests from CPOs (BC page)**: your line, item 3100000097, status **To Be Ordered**.
3. **(6b)** Just above that list: click the button **Requisition worksheet: Carry Out Action Message (1 to be ordered)**.

**You should see:** your line's status becomes **Ordered** with a PO no. (e.g. `PO-00012`). Further down, section
**Purchase orders**, the same PO is listed with status **Open**.

## 7. The vendor confirms a delivery date (tab B)

**(7)** In **Purchase orders**, on your PO's row, click **Vendor confirms** (in the last column).

**You should see:** a message "PO-000__: vendor promised <your requested date>". The **Vendor confirms** button is gone;
**Receive** remains.

Check tab A → **Order history** (it refreshes by itself every few seconds, or press F5): status **Ordered** (blue),
**Expected** = the promised date. Click the line: timeline **Requested ✓ Ordered ✓ Vendor confirmed ✓**.

## 8. The goods arrive (tab B)

**(8)** In **Purchase orders**, on your PO's row, click **Receive**.

**You should see:** "PO-000__ received: 1 × 3100000097 on stock". The PO's status is **Received**. With Demo on, a green
bar appears at the top: **✓ Procurement's part is done** and an orange **← Back to the EMR** button. It closes tab B
and takes you back to tab A (if the browser won't close the tab, it opens the EMR in it instead).

Check tab A:
- **Order history**: status **Received** (green), **Delivered** = today. The **Received** box counts 1.
- tab **Received devices**: under your job, **BALANCE FOOT S C1 S22 L**, How: **Purchase receipt**, Reference: your PO no.

## 9. Put the device on the patient's job (tab A, tab Consume from stock)

The device is now on the clinic's shelf (stock). Booking it to the patient's job is a separate step, as in a real clinic.

1. **(9a)** Click the tab **Consume from stock**.
2. **(9b)** In the box **Received for this job** you see the Balance Foot you received (its BC item no., e.g. 3100000097 for
   the L, 3100000098 for the LBR). Click **+ Add** on its row.
   (In a clinic you would scan its barcode in the big **Scan barcode…** box; typing the item no. there works too.
   With **Demo on**, *Example barcodes* under the box "scan" a plain EAN-13, a GS1 label with a lot and one with a
   serial: the lot or serial comes from the label.)
3. **You should see** a green message "<item no.> added." and on the right, under **Lines to post**, the Balance Foot,
   qty 1, "1 in stock".
4. **(9c)** Click the blue **Post to job** (right, under the line).

**You should see:** "1 line(s) posted to job J000__." The item is listed under **Items posted to this job**.
In **Received devices** there is a second row for it, How: **Scanned to job**.

## 10. Job summary (tab A)

Click the tab **Job summary**.

**You should see:** the job's header (job, case, created), **Received $551**, **Consumed from stock**, a bar that is green
(received), **Orders** on the left (1 line, Received) and **Consumed from stock** on the right (1 line).

## 11. The whole clinic (tab A)

1. **(11a)** Left menu: **Purchasing** (the number shows on the group until you open it) → **Clinic Order History BC**.
2. **You should see** "All orders in the clinic": your line, with the case no. next to the job.
3. **(11b)** Click your line → **(11c)** in the panel on the right, click **Open in the patient's purchasing →**.
   You land on Lucie Davis → Purchasing, on that line.
4. Left menu: **Purchasing** → **New Order BC** lists open prescriptions; **🛒 Order devices** on a row is the same as step 3.

## Extra: an item that isn't in the catalog (UC-06)

1. Tab A, Purchasing → **New order**: search something that doesn't exist, e.g. `softer insert` → "0 found" and a yellow bar
   **Can't find it? ＋ Request a new item**. Click it.
2. Fill in: Description `Custom socket insert, soft`, Vendor `Acme O&P`, Vendor item no. `CSI-77`, Expected cost `300`,
   Tracking `Serial no.`, Why `Patient needs a softer insert` → **Add to basket** → **Send order**.
   With **Demo on**, **Fill example → New item** (top right of the form) fills this in; **Fill example → One-time** fills a
   $12 strap bought once, which BC orders at once without approval.
3. **You should see** the line as **Pending Item Creation** (yellow) in *Purchase requests for this job* and in
   **Order history** (cue *New item pending*).
4. Tab B (BC back office, Purchasing): section **New item requests (Master data)**: your request → **Approve**.
   BC creates the item (no. `NI-00001`); the line goes on as **To Be Ordered** → continue with step 6.
   (**Reject** asks for a reason and cancels the line.)

BC decides by itself before that: a vendor item no. that BC or the catalog already has (try `BSP0122L`) uses that item;
a **One-time purchase** up to $500 is bought as a catalog item without new master data.

## 12. Optional: deliver the prescription

1. Open the prescription (tab A: Lucie Davis → left, click its name, or **Work in Progress** → the ORD no.).
2. **(12a)** Click **Move to Fabrication**, **Move to Fitting**, then **Move to Delivered** (the same button each
   time; its number turns grey after Move to Delivered). Delivery asks for a serial no. for serial-tracked items
   (type e.g. `KN-2026-001`) → **(12b)** **Confirm delivery**.
3. BC books the usage and, about 15 seconds later, invoices the payer and the patient (see DEMO.md act 1).

---

## Start again

With **Demo on**, click **↺ Reset demo** next to the Demo switch (top left) and confirm. It backs up both databases
(`bc/data/backups/`, `server/data/us/backups/`) and removes the prescriptions, BC jobs, purchase requests/orders and
items made from Profisee since 1 Dec 2026, putting stock back. Older data, payers and the Profisee catalog stay.
Then start again at step 1.

## If something is off

| Problem | Fix |
|---|---|
| After **Create prescription** no *Purchasing · BC job* appears | Wait 10 s and reload. Still nothing: menu **Maintenance → Integration (BC)**, look for a failed message |
| Search finds nothing for `balance foot s c1 s22` | BC (:4100) is down or the Profisee catalog isn't on this machine. Open http://localhost:4100: if it doesn't load, see the last row |
| You can't find **Order history** | It is the third of the five tabs right under the grey labels (JOB, PAYER …) |
| Tab B doesn't show your line | Reload tab B (F5) |
| A page looks old | Ctrl+Shift+R |
| BC pages don't load at all | BC has stopped. In Git Bash: Ctrl+C, then `npm run dev:core` |
