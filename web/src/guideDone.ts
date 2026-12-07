// Demo mode: a step number turns grey (✓) once its button has been used, so the next glowing number is the one to press.
// Remembered per browser (localStorage emblaemr.guideDone). "Reset demo" starts a new run: the list is cleared, and the
// new run id goes to the embedded BC pages (?run=), which then clear theirs (bc/public/guide-done.js).

const DONE = 'emblaemr.guideDone';
const RUN = 'emblaemr.demoRun';

const read = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(DONE) ?? '[]')); } catch { return new Set(); } };
const write = (s: Set<string>) => { try { localStorage.setItem(DONE, JSON.stringify([...s])); } catch { /* private mode */ } };

/** The current demo run id, for the BC pages' ?run=. */
export function demoRun(): string {
  try {
    let r = localStorage.getItem(RUN);
    if (!r) { r = Date.now().toString(36); localStorage.setItem(RUN, r); }
    return r;
  } catch { return '0'; }
}

/** A new demo: every number orange again, here and (on their next load) in the BC pages. */
export function newDemoRun() {
  try { localStorage.setItem(RUN, Date.now().toString(36)); localStorage.removeItem(DONE); } catch { /* private mode */ }
}

/** Watches clicks on marked buttons while Demo is on. Returns the cleanup. */
export function watchGuideDone(): () => void {
  let done = read();
  const apply = () => {
    for (const e of document.querySelectorAll<HTMLElement>('[data-guide]')) e.classList.toggle('guide-done', done.has(e.dataset.guide ?? ''));
  };
  const mark = (ev: Event) => {
    const e = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-guide]');
    const step = e?.dataset.guide;
    if (!step || done.has(step)) return;
    done = read(); done.add(step); write(done); apply();
  };
  let queued = false;
  // React draws and redraws marked buttons: mark them as they appear.
  const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; apply(); }); } });
  obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-guide'] });
  document.addEventListener('click', mark, true);
  document.addEventListener('input', mark, true);
  apply();
  return () => {
    obs.disconnect();
    document.removeEventListener('click', mark, true);
    document.removeEventListener('input', mark, true);
  };
}
