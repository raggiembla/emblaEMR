import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { getJson, postJson } from './api';
import { useSession } from './session';
import { useGuide, useSidebar } from './sidebar';
import DemoSteps from './DemoSteps';
import { newDemoRun } from './guideDone';
import type { PatientSummary } from './types';

// Nymbl mock-up: the search bar across the top of every page. Finds a patient of the signed-in clinic by name,
// patient #, MRN, SSN, date of birth (MMDDYYYY) or phone, while typing; Enter opens the highlighted patient.

const GENDER: Record<string, string> = { F: 'F', M: 'M' };

export default function TopBar() {
  const { can, session } = useSession();
  const { collapsed, setCollapsed } = useSidebar();
  const { guide, setGuide } = useGuide();
  const [resetting, setResetting] = useState(false);
  const [showSteps, setShowSteps] = useState(false);

  // "Reset demo": back to a clean start for the walkthrough (EMR + BC, backups first; see server/src/demo.js).
  async function resetDemo() {
    if (!confirm('Reset the demo?\n\nThis removes the prescriptions, BC jobs, purchase requests and purchase orders made '
      + 'while trying the demo (since 1 Dec), and the items BC created from Profisee. Older data stays. '
      + 'A backup of both databases is made first.')) return;
    setResetting(true);
    try {
      const r = await postJson<{ prescriptions: string[]; bc: { jobs: string[]; purchaseOrders: string[] } }>('/demo/reset', {});
      alert(`Demo reset. Removed ${r.prescriptions.length} prescription(s), ${r.bc.jobs.length} BC job(s), `
        + `${r.bc.purchaseOrders.length} purchase order(s). Start again at step 1.`);
      newDemoRun(); // every step number orange again
      navigate('/patients');
      window.location.reload();
    } catch (e) {
      alert((e as Error).message);
      setResetting(false);
    }
  }
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PatientSummary[] | null>(null);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Search 250 ms after the last keystroke; only the latest answer counts.
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setHits(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      getJson<PatientSummary[]>(`/patients?q=${encodeURIComponent(text)}&status=all`)
        .then((rows) => { if (!stale) { setHits(rows.slice(0, 8)); setActive(0); setOpen(true); } })
        .catch(() => { if (!stale) setHits([]); });
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [q]);

  // Close the list on a click outside it.
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const go = (p: PatientSummary) => { navigate(`/patients/${p.id}`); setQ(''); setHits(null); setOpen(false); };
  const seeAll = () => { navigate(`/patients?q=${encodeURIComponent(q.trim())}&status=all`); setOpen(false); };

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, (hits?.length ?? 1) - 1)); setOpen(true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (hits?.[active]) go(hits[active]); else if (q.trim()) seeAll(); }
    else if (e.key === 'Escape') { setOpen(false); }
  }

  return (
    <header className="topbar">
      <button type="button" className="sidebar-toggle" onClick={() => setCollapsed(!collapsed)}
        title={collapsed ? 'Show the menu' : 'Hide the menu'} aria-label={collapsed ? 'Show the menu' : 'Hide the menu'} aria-pressed={!collapsed}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" /><path d={collapsed ? 'M9 4v16M13 10l2 2-2 2' : 'M9 4v16M15 10l-2 2 2 2'} />
        </svg>
      </button>
      {/* Left side, next to the menu button: always on screen, whatever the window width. */}
      <button type="button" role="switch" className="demo-switch" onClick={() => setGuide(!guide)} aria-checked={guide}
        title={guide ? 'Demo on: the buttons of the purchasing walkthrough glow and show their step no. Click to turn off.'
          : 'Demo: show which button to press, step by step (docs/WALKTHROUGH-purchasing.md)'}>
        <span className="track" aria-hidden="true"><span className="knob" /></span>
        Demo {guide ? 'on' : 'off'}
      </button>
      <button type="button" className="demo-steps" onClick={() => setShowSteps(true)} title="The purchasing walkthrough, step by step">
        📋 Demo steps
      </button>
      {showSteps && <DemoSteps onClose={() => setShowSteps(false)} />}
      {guide && can('orders.write') && (
        <button type="button" className="demo-reset" onClick={resetDemo} disabled={resetting}
          title="Remove the prescriptions, BC jobs and purchase orders made while trying the demo (a backup is made first)">
          {resetting ? 'Resetting…' : '↺ Reset demo'}
        </button>
      )}
      {can('patients.read') && (
        <div className="topsearch" ref={box} data-guide="1">
          <span className="topsearch-icon" aria-hidden="true">⌕</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} onFocus={() => hits && setOpen(true)}
            placeholder="Search Patient by Name, ID, SSN, DOB (MMDDYYYY) or Phone" aria-label="Search patient"
            role="combobox" aria-expanded={open} aria-controls="topsearch-list" autoComplete="off" />
          {open && hits && (
            <ul id="topsearch-list" className="topsearch-list" role="listbox">
              {hits.map((p, i) => (
                <li key={p.id} role="option" aria-selected={i === active}>
                  <button type="button" className={i === active ? 'active' : undefined} onMouseEnter={() => setActive(i)} onClick={() => go(p)}>
                    <b># {p.patientNo ?? '—'} | {p.lastName}, {p.firstName}</b>
                    <span className="muted small">
                      DOB {p.birthDate} · {GENDER[p.gender] ?? p.gender}{p.phone ? ` · ${p.phone}` : ''} · MRN {p.mrn}
                      {p.status === 'inactive' ? ' · inactive' : ''}
                    </span>
                  </button>
                </li>
              ))}
              {!hits.length && <li className="muted small topsearch-empty">No patient matches “{q.trim()}”.</li>}
              {!!hits.length && <li><button type="button" className="topsearch-all" onClick={seeAll}>See all results in All Patients →</button></li>}
            </ul>
          )}
        </div>
      )}
      <span style={{ flex: 1 }} />
      <span className="topbar-user">
        <span className="topbar-avatar" aria-hidden="true">{session.user.name.split(' ').map((s) => s[0]).join('').slice(0, 2)}</span>
        {session.user.name}
      </span>
    </header>
  );
}
