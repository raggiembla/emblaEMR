import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApi } from '../../api';
import { bcPage, resourceNo } from '../../bc';
import { purchasingLink } from '../../BcPurchases';
import { Status } from '../../components';
import { useSession } from '../../session';
import { useGuide } from '../../sidebar';
import { demoRun } from '../../guideDone';

// Sidebar → Purchasing (1.12.2026). The clinic's purchasing is Business Central's Clinic Purchasing pages; the EMR
// only opens them. Two entry points without a patient first:
//   Clinic order history: every purchase line in the clinic (BC page without a job), shown inside the EMR.
//     Opening a line asks the EMR (postMessage) to go to that patient's Purchasing tab.
//   New order: pick the prescription (its BC job) to order for, then BC's New order opens in the patient's tab.
// The EMR's own purchase orders (UC-05, the Nymbl option) stay under "EMR purchase orders (Nymbl option)".

export function ClinicOrderHistory() {
  const { session } = useSession();
  const { guide } = useGuide();
  const navigate = useNavigate();
  const src = bcPage('purchasing.html', { resource: resourceNo(session.user.name), embed: '1', guide: guide ? '1' : '0', run: demoRun() }) + '#history';
  const bcOrigin = new URL(src, location.href).origin;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== bcOrigin) return;
      // BC's "New order for a patient" button: the prescription picker.
      if (e.data?.type === 'emblaemr:new-order') { navigate('/purchasing/order'); return; }
      if (e.data?.type !== 'emblaemr:open-purchasing') return;
      const { patientId, jobNo, page, line } = e.data as { patientId: string; jobNo: string; page: 'history'; line?: number };
      navigate(`${purchasingLink(patientId, jobNo, page)}${line ? `&line=${line}` : ''}`);
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, [bcOrigin, navigate]);
  return (
    <>
      <h1 className="page-title">Clinic order history</h1>
      <p className="muted small">
        Every purchase line in the clinic, from Business Central. To order, scan or see a job's summary, work from a
        prescription: click a line, then <b>Open in the patient's purchasing</b>, or use <b>New order for a patient</b>.
      </p>
      <div className="pf">
        <div className="pf-bar">
          <a className="small" href={src.replace('embed=1', 'embed=0')} target="_blank" rel="noreferrer">Open in a new window ↗</a>
          <span className="pf-bc" title="These pages are Business Central's, not the EMR's">Business Central</span>
        </div>
        <iframe className="pf-frame" src={src} title="Clinic order history (Business Central)" />
      </div>
    </>
  );
}

interface RxRow {
  id: string; orderNo: string; patientId: string; patientName: string; patientNo: number | null; description: string;
  practitioner: string | null; status: string; createdAt: string; bc: { jobNo: string | null; state: string };
}

export function NewOrderPickPrescription() {
  const { can } = useSession();
  const { data, error, loading } = useApi<RxRow[]>('/prescriptions');
  const [q, setQ] = useState('');
  const rows = useMemo(() => (data ?? [])
    .filter((r) => r.bc.jobNo && !['delivered', 'cancelled'].includes(r.status))
    .filter((r) => !q || [r.patientName, r.orderNo, r.description, r.bc.jobNo, r.practitioner, String(r.patientNo ?? '')]
      .some((v) => String(v ?? '').toLowerCase().includes(q.toLowerCase()))), [data, q]);
  if (!data) return <Status error={error} loading={loading} />;
  return (
    <>
      <h1 className="page-title">New order</h1>
      <p className="muted small">Devices are ordered against a prescription (its Business Central job). Pick one; BC's New order opens on the patient's Purchasing tab.</p>
      <div className="pick-bar">
        <input type="search" autoFocus placeholder="Patient, Rx no., device, BC job or practitioner" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="muted small">{rows.length} open prescription{rows.length === 1 ? '' : 's'} with a BC job</span>
      </div>
      <table className="grid">
        <thead><tr><th>Patient</th><th>Rx</th><th>Device</th><th>Practitioner</th><th>Status</th><th>BC job</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><Link to={`/patients/${r.patientId}`}>{r.patientName}</Link>{r.patientNo && <span className="muted small"> #{r.patientNo}</span>}</td>
              <td className="mono"><Link to={`/orders/${r.id}`}>{r.orderNo}</Link></td>
              <td>{r.description}</td>
              <td>{r.practitioner ?? '—'}</td>
              <td>{r.status}</td>
              <td className="mono">{r.bc.jobNo}</td>
              <td className="num">
                <div className="pa" style={{ justifyContent: 'flex-end' }}>
                  {can('orders.write') && <Link className="pa-btn primary" to={purchasingLink(r.patientId, r.bc.jobNo!, 'order')}>🛒 Order devices</Link>}
                  <Link className="pa-btn" to={purchasingLink(r.patientId, r.bc.jobNo!, 'history')}>☰ Orders</Link>
                </div>
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className="muted">No open prescription with a Business Central job{q ? ' matches' : ''}.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
