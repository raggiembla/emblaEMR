import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { getJson } from './api';
import { useSession } from './session';
import { useGuide, useSidebar } from './sidebar';
import type { PatientSummary } from './types';

// Nymbl mock-up: the search bar across the top of every page. Finds a patient of the signed-in clinic by name,
// patient #, MRN, SSN, date of birth (MMDDYYYY) or phone, while typing; Enter opens the highlighted patient.

const GENDER: Record<string, string> = { F: 'F', M: 'M' };

export default function TopBar() {
  const { can, session } = useSession();
  const { collapsed, setCollapsed } = useSidebar();
  const { guide, setGuide } = useGuide();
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
      <button type="button" role="switch" className="demo-switch" onClick={() => setGuide(!guide)} aria-checked={guide}
        title={guide ? 'Demo on: the buttons of the purchasing walkthrough glow and show their step no. Click to turn off.'
          : 'Demo: show which button to press, step by step (docs/WALKTHROUGH-purchasing.md)'}>
        <span className="track" aria-hidden="true"><span className="knob" /></span>
        Demo {guide ? 'on' : 'off'}
      </button>
      <span className="topbar-bell" title="Notifications (not in the mock-up yet)" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
      </span>
      <span className="topbar-user">
        <span className="topbar-avatar" aria-hidden="true">{session.user.name.split(' ').map((s) => s[0]).join('').slice(0, 2)}</span>
        {session.user.name}
      </span>
    </header>
  );
}
