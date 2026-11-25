import { useState } from 'react';

// Nymbl-style filter funnel for a column heading: click it, type (or pick), and the table filters on that column.
// The funnel lights up while a filter is set. Used by Prescription Summary (and the same look as the Activity Log).

export default function ColumnFunnel({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options?: string[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="funnel-wrap">
      <button type="button" className={`funnel${value ? ' on' : ''}`} title={`Filter ${label}`} aria-label={`Filter ${label}`}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 4h18l-7 8v6l-4 2v-8z" /></svg>
      </button>
      {open && (
        <div className="funnel-pop" onClick={(e) => e.stopPropagation()}>
          {options ? (
            <select autoFocus value={value} onChange={(e) => onChange(e.target.value)}>
              <option value="">All</option>
              {options.map((o) => <option key={o}>{o}</option>)}
            </select>
          ) : (
            <input autoFocus placeholder="Contains…" value={value} onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') setOpen(false); }} />
          )}
          <span className="funnel-actions">
            <button type="button" className="link" onClick={() => { onChange(''); setOpen(false); }}>Clear</button>
            <button type="button" className="link" onClick={() => setOpen(false)}>Done</button>
          </span>
        </div>
      )}
    </span>
  );
}
