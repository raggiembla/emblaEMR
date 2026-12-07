import { useEffect, useState } from 'react';
import { GUIDE_EVENT, readDone } from './guideDone';
import { useSession } from './session';

const DEMO_CLINIC = 'us-boston';

// Demo on: a yellow line under the top bar that says what to press next and what it does (short), following
// docs/WALKTHROUGH-purchasing.md. "Done" comes from the grey ✓ steps (guideDone.ts), the BC pages' steps included.
// Keep in step with the walkthrough and the data-guide marks.
const STEPS: [step: string, what: string, why: string][] = [
  ['1', 'Search Davis in the top search and open Lucie Davis', 'the patient is where the CPO starts'],
  ['2a', 'New Prescription (left, Patient Prescriptions)', 'starts a prescription for her'],
  ['2b', 'Create prescription (bottom right, after type, side, diagnosis and the L5981 code)', 'saves it; BC opens a job for it'],
  ['3', '🛒 Order devices on the new prescription (🛒 Order on the patient screen)','opens Business Central\'s New order for its job, inside the EMR'],
  ['4a', 'Search balance foot s c1 s22 in Add products', 'searches BC items and the Profisee catalog'],
  ['4b', 'Add on BSP0122L (or another item you want)', 'puts it in the basket; nothing is ordered yet'],
  ['4c', 'Send order (after Delivery and date)', 'sends the purchase request to BC; it waits for Procurement'],
  ['5', 'the Order history tab', 'the line\'s status, as the CPO follows it'],
  ['6a', 'Procurement in BC ↗ (top right)', 'opens BC\'s back office in a new tab: you play Procurement'],
  ['6b', 'Carry Out Action Message (tab B)', 'turns the request into a purchase order to the vendor'],
  ['7', 'Vendor confirms (tab B, on your PO)', 'simulates the vendor\'s confirmation; the CPO sees Expected'],
  ['8', 'Receive (tab B, same PO)', 'the goods arrived; on stock, the CPO sees Received'],
  ['9a', 'the Consume from stock tab', 'from the clinic\'s shelf to the patient'],
  ['9b', '+ Add on the received foot', 'puts it on the lines to post'],
  ['9c', 'Post to job', 'books the device and its cost on the patient\'s job'],
  ['10', 'the Job summary tab', 'what was received and consumed for the job'],
  ['11a', 'Purchasing → Clinic Order History BC (left menu; open Purchasing first)', 'every order in the clinic'],
  ['11b', 'your line in the list', 'shows its details and timeline'],
  ['11c', 'Open in the patient\'s purchasing →', 'back to the patient, on that line'],
  ['12a', 'open the prescription (ORD no.) and press Move to … until Move to Delivered', 'the clinical steps: evaluation, measurement, fabrication, fitting'],
  ['12b', 'Confirm delivery (type a serial no. if asked)', 'BC books the usage and then invoices the payer and the patient'],
];

export default function GuideHint() {
  const { session } = useSession();
  const [done, setDone] = useState(readDone);
  useEffect(() => {
    const update = () => setDone(readDone());
    window.addEventListener(GUIDE_EVENT, update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener(GUIDE_EVENT, update); window.removeEventListener('storage', update); };
  }, []);
  const next = STEPS.find(([s]) => !done.has(s));
  // The walkthrough's patient (Lucie Davis) and purchasing are in Boston; other clinics see other patients.
  if (session.tenant.id !== DEMO_CLINIC) {
    return (
      <div className="guide-hint" role="status">
        <b>Demo · first:</b> switch to <b>Embla Clinic Boston</b> (clinic menu, bottom left).{' '}
        <i>You are in {session.tenant.name}: each clinic sees only its own patients, and the walkthrough runs in Boston.</i>
      </div>
    );
  }
  return (
    <div className="guide-hint" role="status">
      <b>Demo · next:</b>{' '}
      {next ? (
        <><span className="gh-step">{next[0]}</span> {next[1]}: <i>{next[2]}</i>.</>
      ) : (
        <>the walkthrough is done ✓. <i>↺ Reset demo</i> starts it again.</>
      )}
      <span className="gh-small">Orange number = press next, grey ✓ = done.</span>
    </div>
  );
}
