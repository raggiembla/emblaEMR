// Demo data for Clinic Purchasing (1.12.2026): purchase requests in every state on one patient's BC jobs, so
// Order history, Job summary and Received devices are not empty in a demo. Uses BC's own page APIs only.
//
//   node bc/scripts/purchasing-demo.mjs [bcUrl] [patientId]
//     bcUrl      default http://localhost:4100 (hosted: https://<site>/bc)
//     patientId  default: the EMR patient with the most open BC jobs
//
// Dates are relative to today, so "Delayed" always shows. Skips a patient who already has purchase lines.
const BC = (process.argv[2] ?? 'http://localhost:4100').replace(/\/$/, '');
const wantPatient = process.argv[3];

const call = async (method, path, body) => {
  const r = await fetch(BC + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: ${j.error ?? r.status}`);
  return j;
};
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

const jobs = (await call('GET', '/job/jobs')).filter((j) => j.status === 'Open' && j.emrPatientId);
const byPatient = new Map();
for (const j of jobs) byPatient.set(j.emrPatientId, [...(byPatient.get(j.emrPatientId) ?? []), j]);
const patientId = wantPatient ?? [...byPatient.entries()].sort((a, b) => b[1].length - a[1].length)[0]?.[0];
const mine = (byPatient.get(patientId) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
if (!mine.length) { console.error('No open BC job with an EMR patient. Create a prescription in the EMR first.'); process.exit(1); }

const ws = await call('GET', `/purchasing/workspace?job=${mine[0].no}&scope=patient`);
if (ws.lines.length) { console.log(`Patient ${patientId} already has ${ws.lines.length} purchase lines; nothing added.`); process.exit(0); }

// Up to four jobs; with fewer, the stories share jobs.
const J = (i) => mine[Math.min(i, mine.length - 1)].no;
const cpo = ws.resources.filter((r) => !r.no.startsWith('TECH')).map((r) => r.no);
const R = (i) => cpo[i % cpo.length] ?? null;

// 1. Received: an acute order, confirmed and received.
const a = await call('POST', '/purchasing/requests', { jobNo: J(0), resourceNo: R(0), requestedDate: day(-20), acute: true, deliveryTo: 'To clinician',
  lines: [{ itemNo: 'PRO-1102', quantity: 1 }, { itemNo: 'PRO-1101', quantity: 2 }] });
// 2. Delayed: ordered, the vendor promised a date that has passed.
const b = await call('POST', '/purchasing/requests', { jobNo: J(1), resourceNo: R(1), requestedDate: day(-10), acute: true,
  lines: [{ itemNo: 'PRO-1103', quantity: 1 }] });
// 3. On hold (over the clinic's quantity limit) and to be ordered (requisition worksheet).
await call('POST', '/purchasing/requests', { jobNo: J(2), resourceNo: R(0), requestedDate: day(14), deliveryNote: 'Fitting appointment booked',
  lines: [{ itemNo: 'ORT-2001', quantity: 25 }, { itemNo: 'ORT-2002', quantity: 1 }] });
// 4. Ordered on the vendor's website (PO not sent), one confirmed for next week, one awaiting the vendor's date.
const d = await call('POST', '/purchasing/requests', { jobNo: J(3), resourceNo: R(2), requestedDate: day(7), orderedOnWebsite: true,
  lines: [{ itemNo: 'PRO-1001', quantity: 1 }, { itemNo: 'PRO-1201', quantity: 1 }] });

const po = (req, item) => req.lines.find((l) => l.itemNo === item)?.poNo;
await call('POST', `/purchasing/orders/${po(a, 'PRO-1102')}/confirm`, { promisedDate: day(-16) });
await call('POST', `/purchasing/orders/${po(a, 'PRO-1102')}/receive`);
await call('POST', `/purchasing/orders/${po(a, 'PRO-1101')}/receive`);
await call('POST', `/purchasing/orders/${po(b, 'PRO-1103')}/confirm`, { promisedDate: day(-6) });
await call('POST', `/purchasing/orders/${po(d, 'PRO-1001')}/confirm`, { promisedDate: day(8) });

const after = await call('GET', `/purchasing/workspace?job=${mine[0].no}&scope=patient`);
const counts = after.lines.reduce((m, l) => ({ ...m, [l.displayStatus]: (m[l.displayStatus] ?? 0) + 1 }), {});
console.log(`Patient ${patientId} (${after.job.customerName ?? ''}), jobs ${mine.slice(0, 4).map((j) => j.no).join(', ')}:`,
  Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(', '));
console.log(`Open: ${BC}/purchasing.html?job=${mine[0].no}&resource=${R(0) ?? ''}#history`);
