// Demo mode: a step number turns grey (✓) once its button has been used, so the next glowing number is the one to press.
// Remembered per browser (localStorage emblaemr.guideDone). "Reset demo" starts a new run: the list is cleared, and the
// new run id goes to the embedded BC pages (?run=), which then clear theirs (bc/public/guide-done.js).
// The BC pages report their steps (4a-11c, also those done in the back office tab) to the EMR by postMessage, so the
// EMR's yellow "next" line (GuideHint.tsx) knows the whole walkthrough.
import { useEffect, useState } from 'react';
import { BC_URL } from './bc';

const DONE = 'emblaemr.guideDone';
const RUN = 'emblaemr.demoRun';
export const GUIDE_EVENT = 'emblaemr:guidedone';

const readStored = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(DONE) ?? '[]')); } catch { return new Set(); } };

/** Within one step, a later letter done means the earlier ones are behind you too (4c done → 4a, 4b done), e.g. when
 *  another item than BSP0122L was added to the basket. Same rule in bc/public/guide-done.js. */
export function withEarlierLetters(done: Set<string>): Set<string> {
  const out = new Set(done);
  for (const s of done) {
    const m = /^(\d+)([a-z])$/.exec(s);
    if (!m) continue;
    for (let c = 'a'.charCodeAt(0); c < m[2].charCodeAt(0); c++) out.add(m[1] + String.fromCharCode(c));
  }
  return out;
}

/** The steps that count as done (stored, plus earlier letters of a step). */
export const readDone = (): Set<string> => withEarlierLetters(readStored());
const write = (s: Set<string>) => {
  try { localStorage.setItem(DONE, JSON.stringify([...s])); } catch { /* private mode */ }
  window.dispatchEvent(new Event(GUIDE_EVENT));
};

/** The done steps, kept up to date (for React components). */
export function useDoneSteps(): Set<string> {
  const [done, setDone] = useState(readDone);
  useEffect(() => {
    const update = () => setDone(readDone());
    window.addEventListener(GUIDE_EVENT, update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener(GUIDE_EVENT, update); window.removeEventListener('storage', update); };
  }, []);
  return done;
}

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
  try { localStorage.setItem(RUN, Date.now().toString(36)); } catch { /* private mode */ }
  write(new Set());
}

/** Watches clicks on marked buttons while Demo is on, and steps reported by the BC pages. Returns the cleanup. */
export function watchGuideDone(): () => void {
  const apply = () => {
    const done = readDone();
    for (const e of document.querySelectorAll<HTMLElement>('[data-guide]')) e.classList.toggle('guide-done', done.has(e.dataset.guide ?? ''));
  };
  const mark = (ev: Event) => {
    const e = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-guide]');
    // data-guide-nodone: shows the step but doesn't finish it (a menu group's head, a button pressed several times).
    if (e?.hasAttribute('data-guide-nodone')) return;
    const step = e?.dataset.guide;
    const done = readDone();
    if (!step) return;
    // Create prescription (2b) starts a new walkthrough: the steps after it are orange again, here and (through a new
    // run id on their next load) in the BC pages. Without this, a second demo without Reset demo skipped step 4 on.
    if (step === '2b') {
      try { localStorage.setItem(RUN, Date.now().toString(36)); } catch { /* private mode */ }
      write(new Set(['1', '2a', '2b'])); apply();
      return;
    }
    if (done.has(step)) return;
    done.add(step); write(done); apply();
  };
  const bcOrigin = new URL(BC_URL, location.href).origin;
  const onMessage = (e: MessageEvent) => {
    if (e.origin !== bcOrigin || e.data?.type !== 'emblaemr:guide-done' || !Array.isArray(e.data.steps)) return;
    const done = readDone();
    const before = done.size;
    for (const s of e.data.steps) if (typeof s === 'string' && s.length <= 4) done.add(s);
    if (done.size !== before) { write(done); apply(); }
  };
  let queued = false;
  // React draws and redraws marked buttons: mark them as they appear.
  const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; apply(); }); } });
  obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-guide'] });
  document.addEventListener('click', mark, true);
  document.addEventListener('input', mark, true);
  window.addEventListener('message', onMessage);
  apply();
  return () => {
    obs.disconnect();
    document.removeEventListener('click', mark, true);
    document.removeEventListener('input', mark, true);
    window.removeEventListener('message', onMessage);
  };
}
