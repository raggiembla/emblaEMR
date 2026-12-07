// Demo mode: a step number turns grey (✓) once its button has been used, so the next glowing number is the one to press.
// Remembered per browser (localStorage bc.guideDone). The EMR passes ?run=<id> to the pages it embeds; a new id
// (after "Reset demo" in the EMR) clears the list, so a new demo starts with every number orange again.
// Same idea as web/src/guideDone.ts on the EMR side. Plain script: included by every BC page, also the back office.
(() => {
  const DONE = 'bc.guideDone';
  const RUN = 'bc.demoRun';
  // Within one step, a later letter done means the earlier ones are behind you too (4c done → 4a, 4b done).
  // Same rule as withEarlierLetters in web/src/guideDone.ts.
  const read = () => {
    let s;
    try { s = new Set(JSON.parse(localStorage.getItem(DONE) ?? '[]')); } catch { s = new Set(); }
    for (const step of [...s]) {
      const m = /^(\d+)([a-z])$/.exec(step);
      if (m) for (let c = 97; c < m[2].charCodeAt(0); c++) s.add(m[1] + String.fromCharCode(c));
    }
    return s;
  };
  const write = (s) => { try { localStorage.setItem(DONE, JSON.stringify([...s])); } catch { /* storage blocked */ } };

  const run = new URLSearchParams(location.search).get('run');
  if (run) {
    try {
      if (localStorage.getItem(RUN) !== run) { localStorage.setItem(RUN, run); localStorage.removeItem(DONE); }
    } catch { /* storage blocked */ }
  }

  let done = read();
  const apply = () => {
    for (const e of document.querySelectorAll('[data-guide]')) e.classList.toggle('guide-done', done.has(e.dataset.guide));
  };
  const mark = (ev) => {
    if (!document.body.classList.contains('guide-on')) return;
    const e = ev.target.closest?.('[data-guide]');
    if (!e || done.has(e.dataset.guide)) return;
    done = read(); done.add(e.dataset.guide); write(done); apply();
    document.dispatchEvent(new CustomEvent('guidedone', { detail: [...done] }));
    report();
  };
  // Inside the EMR: tell it which steps are done (its yellow "next" line covers the whole walkthrough), including
  // those done in the back office tab, which shares this storage.
  const report = () => {
    if (window.parent !== window) window.parent.postMessage({ type: 'emblaemr:guide-done', steps: [...read()] }, '*');
  };
  document.addEventListener('DOMContentLoaded', report);
  // For pages that react to progress (the back office's "Back to the EMR" bar).
  window.guideDone = () => read();
  document.addEventListener('click', mark, true);
  document.addEventListener('input', mark, true);
  // Pages draw their rows and buttons later (and redraw them): mark new ones as they appear.
  let queued = false;
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; apply(); }); } })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-guide'] });
  // Another tab of the same BC (e.g. the back office) marked a step.
  addEventListener('storage', (e) => { if (e.key === DONE || e.key === null) { done = read(); apply(); report(); } });
  document.addEventListener('DOMContentLoaded', apply);
})();
