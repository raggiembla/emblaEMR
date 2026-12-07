// Clinic Purchasing (1.12.2026): the header shared by the five purchasing pages. Shows the job context as chips and
// one tab row: New order · Consume from stock · Order history · Job summary · Received devices, like the Purchase
// Module's menu, but the pages are BC's. Keeps ?job=, ?resource= and ?embed=1 (opened inside the EMR) on every link.
export const BASE = location.pathname.startsWith('/bc') ? '/bc' : '';
const params = new URLSearchParams(location.search);
export const jobNo = params.get('job') ?? '';
export const resourceNo = params.get('resource') ?? '';
export const embed = params.get('embed') === '1';

// Guide mode (learning the walkthrough): the buttons to press get an orange ring and the step no. (data-guide).
// ?guide=1 / ?guide=0 from the EMR's Guide switch; remembered for pages opened without it.
export const guide = (() => {
  const g = params.get('guide');
  try { if (g !== null) localStorage.setItem('bc.guide', g === '1' ? '1' : '0'); } catch { /* storage blocked */ }
  if (g !== null) return g === '1';
  try { return localStorage.getItem('bc.guide') === '1'; } catch { return false; }
})();
// Walkthrough step per tab (docs/WALKTHROUGH-purchasing.md). A step with several clicks on one page is 9a, 9b, 9c.
const TAB_STEP = { history: '5', consume: '9a', job: '10' };

const TABS = [
  ['order', 'New order', 'purchase-request.html'],
  ['consume', 'Consume from stock', 'scan-to-job.html'],
  ['history', 'Order history', 'purchasing.html#history'],
  ['job', 'Job summary', 'purchasing.html#job'],
  ['devices', 'Received devices', 'purchasing.html#devices'],
];

/** A link to another purchasing page with the same job, resource and embed flag. */
export function link(page) {
  const [file, hash] = page.split('#');
  const p = new URLSearchParams();
  if (jobNo) p.set('job', jobNo);
  if (resourceNo) p.set('resource', resourceNo);
  if (embed) p.set('embed', '1');
  if (guide) p.set('guide', '1');
  return `${file}?${p}${hash ? `#${hash}` : ''}`;
}

const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });

export function setActive(key) {
  for (const a of document.querySelectorAll('header.shell .tab')) a.setAttribute('aria-selected', String(a.dataset.key === key));
}

export function setCount(key, n) {
  const s = document.querySelector(`header.shell .tab[data-key="${key}"] .n`);
  if (s) s.textContent = n ? String(n) : '';
}

/** Renders the header and returns the job context ({ job, deliveryTo, resources }) or { error }.
 *  clinic: true (Order history only) allows no job: the whole clinic's orders. Then there are no tabs (the other four
 *  need a job), just a title and, inside the EMR, a button to the EMR's prescription picker (New order for a patient). */
export async function renderShell(active, { clinic = false } = {}) {
  document.body.classList.toggle('embed', embed);
  document.body.classList.toggle('guide-on', guide);
  const header = el('header', '', 'shell');
  const bar = el('div', '', 'bar');
  const brand = el('div', '', 'brand');
  brand.append(el('b', 'Clinic Purchasing'), el('span', 'Business Central (simulated)'));
  const ctx = el('div', '', 'ctx');
  bar.append(brand, ctx);
  const clinicMode = clinic && !jobNo;
  if (clinicMode) {
    ctx.append(el('h2', 'All orders in the clinic', 'clinic-title'));
    if (embed) {
      const spacer = el('div', '', 'spacer');
      const go = el('button', '🛒 New order for a patient', 'btn primary');
      go.title = 'Pick the prescription to order for';
      // The EMR owns its navigation: ask it to open its prescription picker.
      go.onclick = () => parent.postMessage({ type: 'emblaemr:new-order' }, '*');
      bar.append(spacer, go);
    }
    header.append(bar);
    document.body.prepend(header);
    return { clinic: true };
  }
  const nav = el('nav', '', 'tabs');
  nav.setAttribute('role', 'tablist');
  for (const [key, label, page] of TABS) {
    const a = el('a', label, 'tab');
    a.href = link(page);
    a.dataset.key = key;
    if (TAB_STEP[key]) a.dataset.guide = TAB_STEP[key];
    a.setAttribute('role', 'tab');
    a.append(el('span', '', 'n'));
    nav.append(a);
  }
  // Simulation only: Procurement's side (BC's back office) in another browser tab, to play both roles in a test.
  const proc = el('a', 'Procurement in BC ↗', 'sim-link');
  proc.href = `${BASE}/${guide ? '?guide=1' : ''}#purchasing`;
  proc.dataset.guide = '6a';
  proc.target = '_blank';
  // Opened by script, in one named tab: the back office can then close itself and land back on the EMR tab
  // ("Back to the EMR" there), and a second click reuses that tab instead of opening another.
  proc.onclick = (ev) => {
    const w = window.open(proc.href, 'bc-backoffice');
    if (w) { ev.preventDefault(); w.focus(); }
  };
  proc.title = 'Simulation: BC\'s back office, where Procurement carries out the worksheet, confirms and receives purchase orders';
  bar.append(el('div', '', 'spacer'), proc);
  header.append(bar, nav);
  document.body.prepend(header);
  setActive(active);
  const chip = (k, v, title) => { const c = el('span', '', 'chip'); c.title = title ?? ''; c.append(el('i', k), el('b', v)); return c; };
  if (!jobNo) return { error: 'Open this page from the EMR: it needs ?job=<BC job no.>' };
  const r = await fetch(`${BASE}/purchasing/request/context?job=${encodeURIComponent(jobNo)}`);
  const body = await r.json();
  if (!r.ok) return { error: body.error ?? `Error ${r.status}` };
  const { job, resources } = body;
  const cpo = resources.find((x) => x.no === resourceNo)?.name ?? resourceNo;
  ctx.append(
    chip('Job', job.no, `${job.description ?? ''} · ${job.status}`),
    // Jakob's jobs (api v2): the customer is the payer (ADR-0003: BC holds no patient data). Older v1 jobs: the patient.
    job.api === 'v2'
      ? chip('Payer', job.customerName ?? job.customerNo, 'The job\'s customer is the payer; BC holds no patient data')
      : chip('Patient', job.customerName ?? (job.emrPatientId ?? '').slice(0, 8), job.emrPatientId ?? ''),
    chip('Case', job.emrCaseNo ?? '–'),
    chip('Location', job.locationCode ?? 'MAIN'),
    ...(cpo ? [chip('CPO', cpo)] : []),
  );
  if (job.status !== 'Open') ctx.append(chip('Status', job.status));
  return body;
}
